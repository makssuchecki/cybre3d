import { version } from '../package.json';

/** Written into every picture and video: which program made it and where to find it. Nothing about the person or the scene. */
export const PROGRAM = `CYBRE3D ${version}`;
export const ORIGIN = `Made with ${PROGRAM}, https://makssuchecki.github.io/cybre3d/`;

const PNG_START = 8 + 25; // the signature and the IHDR chunk, which must come first

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

/** A PNG chunk that holds a keyword and some text. */
function textChunk(keyword: string, text: string): Uint8Array<ArrayBuffer> {
  const content = new TextEncoder().encode(`tEXt${keyword}\0${text}`);
  const chunk = new Uint8Array(content.length + 8);
  const view = new DataView(chunk.buffer);
  view.setUint32(0, content.length - 4);
  chunk.set(content, 4);
  view.setUint32(content.length + 4, crc32(content));
  return chunk;
}

/** The same picture, with its origin written into the file. */
export const markPng = (png: Blob): Blob =>
  new Blob(
    [png.slice(0, PNG_START), textChunk('Software', PROGRAM), textChunk('Comment', ORIGIN), png.slice(PNG_START)],
    { type: 'image/png' },
  );
