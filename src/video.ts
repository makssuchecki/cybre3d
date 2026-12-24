import { ORIGIN, PROGRAM } from './origin';

/** Collects frames and writes them as an MP4 file, on the device itself. */
export interface VideoWriter {
  add(picture: HTMLCanvasElement): Promise<void>;
  finish(): Promise<Blob>;
  cancel(): void;
}

const TIMESCALE = 90_000;
const BITS_PER_PIXEL = 0.25;
const KEYFRAME_SECONDS = 1;
/** H.264, from the best profile to the one that every device knows. */
const CODECS = ['avc1.640028', 'avc1.4d0028', 'avc1.42e028'];

interface Chunk {
  data: Uint8Array<ArrayBuffer>;
  isKey: boolean;
  timestamp: number; // microseconds
}

export async function createVideoWriter(width: number, height: number, fps: number): Promise<VideoWriter> {
  const config = await findConfig(width, height, fps);
  const chunks: Chunk[] = [];
  let decoderSettings: Uint8Array<ArrayBuffer> | undefined;
  let colors: VideoColorSpaceInit | undefined;
  let failure: Error | undefined;
  let count = 0;

  const encoder = new VideoEncoder({
    output(chunk, metadata) {
      const data = new Uint8Array(chunk.byteLength);
      chunk.copyTo(data);
      chunks.push({ data, isKey: chunk.type === 'key', timestamp: chunk.timestamp });
      colors ??= metadata?.decoderConfig?.colorSpace;
      const description = metadata?.decoderConfig?.description;
      if (description) {
        decoderSettings = ArrayBuffer.isView(description)
          ? new Uint8Array(description.buffer, description.byteOffset, description.byteLength).slice()
          : new Uint8Array(description).slice();
      }
    },
    error: (error) => (failure = error),
  });
  encoder.configure(config);

  return {
    async add(picture) {
      if (failure) throw failure;
      const time = (index: number) => Math.round((index * 1e6) / fps);
      const frame = new VideoFrame(picture, { timestamp: time(count), duration: time(count + 1) - time(count) });
      encoder.encode(frame, { keyFrame: count % (fps * KEYFRAME_SECONDS) === 0 });
      frame.close();
      count++;
      while (encoder.encodeQueueSize > 4 && encoder.state === 'configured') {
        await new Promise((resolve) => {
          encoder.addEventListener('dequeue', resolve, { once: true });
          setTimeout(resolve, 100); // in case it fails and never calls
        });
      }
    },
    async finish() {
      if (failure) throw failure;
      await encoder.flush();
      encoder.close();
      if (!decoderSettings) throw new Error('The browser made a video without its settings.');
      return new Blob(writeMp4(chunks, decoderSettings, colorBox(colors), width, height, fps), { type: 'video/mp4' });
    },
    cancel() {
      if (encoder.state !== 'closed') encoder.close();
    },
  };
}

async function findConfig(width: number, height: number, fps: number): Promise<VideoEncoderConfig> {
  if ('VideoEncoder' in window) {
    for (const codec of CODECS) {
      const config: VideoEncoderConfig = {
        codec,
        width,
        height,
        framerate: fps,
        bitrate: Math.round(width * height * fps * BITS_PER_PIXEL),
        avc: { format: 'avc' },
      };
      const { supported } = await VideoEncoder.isConfigSupported(config).catch(() => ({ supported: false }));
      if (supported) return config;
    }
  }
  throw new Error('This browser cannot make MP4 videos. Try a current Chrome, Edge or Safari.');
}

// MP4 is a tree of boxes: size, four letters, content. Numbers are big-endian.

type Part = Uint8Array<ArrayBuffer>;

const ascii = (text: string): Part => Uint8Array.from(text, (letter) => letter.charCodeAt(0));
const u16 = (...values: number[]): Part => Uint8Array.from(values.flatMap((v) => [(v >> 8) & 255, v & 255]));
const u32 = (...values: number[]): Part =>
  Uint8Array.from(values.flatMap((v) => [(v >>> 24) & 255, (v >>> 16) & 255, (v >>> 8) & 255, v & 255]));
const zeros = (count: number): Part => new Uint8Array(count);

function box(name: string, ...parts: Part[]): Part {
  const size = 8 + parts.reduce((sum, part) => sum + part.length, 0);
  const result = new Uint8Array(size);
  let at = 0;
  for (const part of [u32(size), ascii(name), ...parts]) {
    result.set(part, at);
    at += part.length;
  }
  return result;
}

const MATRIX = u32(0x10000, 0, 0, 0, 0x10000, 0, 0, 0, 0x40000000); // no rotation

/** Tells players which formula turns the video back into red, green and blue. The numbers come from ISO 23091-2. */
function colorBox(colors: VideoColorSpaceInit | undefined): Part {
  const primaries = { bt709: 1, bt470bg: 5, smpte170m: 6 } as Record<string, number>;
  const transfers = { bt709: 1, smpte170m: 6, 'iec61966-2-1': 13 } as Record<string, number>;
  const matrices = { rgb: 0, bt709: 1, bt470bg: 5, smpte170m: 6 } as Record<string, number>;
  return box(
    'colr',
    ascii('nclx'),
    u16(primaries[colors?.primaries ?? ''] ?? 1, transfers[colors?.transfer ?? ''] ?? 1, matrices[colors?.matrix ?? ''] ?? 1),
    Uint8Array.of(colors?.fullRange ? 0x80 : 0),
  );
}

/** A text in the list that players show as information about the file. */
const textTag = (name: string, text: string): Part => box(name, box('data', u32(1, 0), ascii(text)));

function writeMp4(chunks: Chunk[], decoderSettings: Part, colors: Part, width: number, height: number, fps: number): Part[] {
  const step = TIMESCALE / fps;
  const duration = chunks.length * step;
  const fileType = box('ftyp', ascii('isom'), u32(0x200), ascii('isomiso2avc1mp41'));
  const dataSize = chunks.reduce((sum, { data }) => sum + data.length, 0);
  const firstByte = fileType.length + 8;

  // How much later than its turn each frame is shown. Only encoders that reorder frames need it.
  const delays = chunks.map(({ timestamp }, i) => Math.round((timestamp * TIMESCALE) / 1e6) - i * step);
  const isReordered = delays.some((delay) => Math.abs(delay) > 1);
  const keys = chunks.flatMap(({ isKey }, i) => (isKey ? [i + 1] : []));

  const sampleEntry = box(
    'avc1',
    zeros(6),
    u16(1),
    zeros(16),
    u16(width, height),
    u32(0x480000, 0x480000, 0), // 72 dpi
    u16(1),
    zeros(32),
    u16(24, 0xffff),
    box('avcC', decoderSettings),
    colors,
  );
  const samples = box(
    'stbl',
    box('stsd', u32(0, 1), sampleEntry),
    box('stts', u32(0, 1, chunks.length, step)),
    ...(isReordered ? [box('ctts', u32(0x1000000, chunks.length, ...delays.flatMap((delay) => [1, delay])))] : []),
    box('stss', u32(0, keys.length, ...keys)),
    box('stsc', u32(0, 1, 1, chunks.length, 1)),
    box('stsz', u32(0, 0, chunks.length, ...chunks.map(({ data }) => data.length))),
    box('stco', u32(0, 1, firstByte)),
  );
  const media = box(
    'mdia',
    box('mdhd', u32(0, 0, 0, TIMESCALE, duration), u16(0x55c4, 0)), // no language
    box('hdlr', u32(0, 0), ascii('vide'), zeros(12), ascii('Video\0')),
    box(
      'minf',
      box('vmhd', u32(1), zeros(8)),
      box('dinf', box('dref', u32(0, 1), box('url ', u32(1)))),
      samples,
    ),
  );
  const track = box(
    'trak',
    box('tkhd', u32(3, 0, 0, 1, 0, duration), zeros(8), u16(0, 0, 0, 0), MATRIX, u32(width << 16, height << 16)),
    media,
  );
  const movie = box(
    'moov',
    box('mvhd', u32(0, 0, 0, TIMESCALE, duration, 0x10000), u16(0x100, 0), zeros(8), MATRIX, zeros(24), u32(2)),
    track,
    box(
      'udta',
      box(
        'meta',
        u32(0),
        box('hdlr', u32(0, 0), ascii('mdirappl'), zeros(9)),
        box('ilst', textTag('\xa9too', PROGRAM), textTag('\xa9cmt', ORIGIN)),
      ),
    ),
  );
  return [fileType, u32(dataSize + 8), ascii('mdat'), ...chunks.map(({ data }) => data), movie];
}
