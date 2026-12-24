import { hasMotion } from './motion';
import { markPng } from './origin';
import type { CameraMotion, Look, Scene } from './scene';
import { createVideoWriter } from './video';
import type { Size, Viewer } from './viewer';

const LOOK_NAMES: { look: Look; name: string }[] = [
  { look: 'clean', name: 'Clean' },
  { look: 'vga', name: '640 × 480' },
  { look: 'colors256', name: '256 colours' },
  { look: 'film', name: 'Film' },
  { look: 'crt', name: 'Tube' },
];

const CAMERA_NAMES: { camera: CameraMotion; name: string }[] = [
  { camera: 'still', name: 'Still' },
  { camera: 'sway', name: 'Sway' },
  { camera: 'around', name: 'Around' },
];
const LENGTHS = [3, 6, 10];

interface Format extends Size {
  name: string;
}
interface Quality {
  name: string;
  samples: number;
}
interface Kind {
  name: string;
  formats: Format[];
  qualities: Quality[];
}

const PICTURE: Kind = {
  name: 'Picture',
  formats: [
    { name: 'Wide', width: 1920, height: 1080 },
    { name: 'Story', width: 1080, height: 1920 },
    { name: 'Cover', width: 3000, height: 3000 },
    { name: 'Wide 4K', width: 3840, height: 2160 },
  ],
  qualities: [
    { name: 'Quick', samples: 32 },
    { name: 'Fine', samples: 256 },
    { name: 'Finest', samples: 1024 },
  ],
};
/** Every second of video is many pictures, so each gets less time. */
const VIDEO: Kind = {
  name: 'Looping video',
  formats: [
    { name: 'Story', width: 1080, height: 1920 },
    { name: 'Wide', width: 1920, height: 1080 },
    { name: 'Square', width: 1080, height: 1080 },
    { name: 'Small', width: 720, height: 1280 },
  ],
  qualities: [
    { name: 'Quick', samples: 6 },
    { name: 'Fine', samples: 16 },
    { name: 'Finest', samples: 48 },
  ],
};
const FINE = 1;
const FPS = 30;
const SIGNATURE = 'made with CYBRE3D';

export interface Studio {
  open(): void;
  /** False during a render, which has to be cancelled first. */
  close(): boolean;
}

export function download(blob: Blob, name: string) {
  const link = document.createElement('a');
  link.href = URL.createObjectURL(blob);
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 60_000);
}

/** On these a download only reaches the Files app. Photos can be reached through the share sheet. iPads call themselves a Mac. */
const isAppleTouch = /iPhone|iPad|iPod/.test(navigator.userAgent) || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1);
const canShareFile = (file: File) =>
  matchMedia('(pointer: coarse)').matches && 'canShare' in navigator && navigator.canShare({ files: [file] });

function sign(picture: HTMLCanvasElement) {
  const context = picture.getContext('2d')!;
  const size = Math.round(Math.min(picture.width, picture.height) * 0.018);
  context.font = `${size}px Michroma, sans-serif`;
  context.textAlign = 'right';
  context.textBaseline = 'alphabetic';
  context.lineWidth = size / 5;
  context.lineJoin = 'round';
  context.strokeStyle = 'rgb(32 37 26 / 0.55)';
  context.fillStyle = '#fafbf3';
  const margin = size * 1.6;
  context.strokeText(SIGNATURE, picture.width - margin, picture.height - margin);
  context.fillText(SIGNATURE, picture.width - margin, picture.height - margin);
}

const roughTime = (seconds: number) => {
  if (seconds < 8) return 'a few seconds';
  if (seconds < 55) return `about ${Math.ceil(seconds / 10) * 10} seconds`;
  const minutes = Math.ceil(seconds / 60);
  return `about ${minutes} minute${minutes === 1 ? '' : 's'}`;
};

/** Where a picture is rendered in full quality and saved. The scene waits behind it. */
export function createStudio(
  viewer: Viewer,
  limits: { maxPixels: number; maxSide: number },
  scene: Scene,
  /** Call after changing the look or the motion of the scene. */
  onChange: () => void,
): Studio {
  const element = <T extends Element>(selector: string) => document.querySelector<T>(`#studio ${selector}`)!;
  const panel = document.querySelector<HTMLElement>('#studio')!;
  const start = element<HTMLButtonElement>('#start-render');
  const back = element<HTMLButtonElement>('#leave-studio');
  const signature = element<HTMLInputElement>('#signature');
  const progress = element<HTMLProgressElement>('progress');
  const note = element<HTMLElement>('#studio-note');

  const result = element<HTMLElement>('#result');
  const share = element<HTMLButtonElement>('#share-result');
  const keep = element<HTMLButtonElement>('#keep-result');
  /** The last picture or video, until something else is chosen. */
  let finished: File | undefined;

  /** Hands over the file. Sharing needs a fresh tap, so after a long render it waits for one. */
  const deliver = (file: File) => {
    finished = file;
    const isShareable = canShareFile(file);
    result.hidden = !isShareable;
    // After the last words are in place.
    if (isShareable) requestAnimationFrame(() => result.scrollIntoView({ block: 'center' }));
    if (isShareable && isAppleTouch) {
      const action = file.type.startsWith('video') ? 'Save Video' : 'Save Image';
      share.textContent = 'Save to Photos';
      keep.hidden = false;
      note.textContent = `Ready. Tap Save to Photos, then ${action}.`;
      return;
    }
    share.textContent = 'Share';
    keep.hidden = true;
    download(file, file.name);
    note.textContent = `Saved as ${file.name}`;
  };
  share.addEventListener('click', async () => {
    if (!finished) return;
    try {
      // Only the file: with a text next to it, the sheet may not offer to save.
      await navigator.share({ files: [finished] });
    } catch (error) {
      if (error instanceof Error && error.name === 'AbortError') return; // changed their mind
      note.textContent = 'Sharing did not work here. Save it as a file instead.';
      keep.hidden = false;
    }
  });
  keep.addEventListener('click', () => {
    if (!finished) return;
    download(finished, finished.name);
    note.textContent = `Saved as ${finished.name}`;
  });

  let isRendering = false;
  let isCancelled = false;
  const fits = ({ width, height }: Size) =>
    width * height <= limits.maxPixels && Math.max(width, height) <= limits.maxSide;
  let kind = PICTURE;
  let format = kind.formats[0]!;
  let quality = kind.qualities[FINE]!;

  const frames = () => (kind === VIDEO ? Math.round(scene.motion.seconds * FPS) : 1);
  const showEstimate = () => {
    if (kind === VIDEO && !hasMotion(scene)) {
      note.textContent = 'Nothing moves yet. Pick a camera move, or give an object a motion in the scene.';
      start.disabled = true;
      return;
    }
    start.disabled = false;
    note.textContent = `Takes ${roughTime(viewer.estimate(format, quality.samples * frames()))} on this device.`;
  };

  /** A group of buttons of which one is pressed. */
  const choice = <T>(
    selector: string,
    options: readonly T[],
    label: (option: T) => [name: string, detail?: string],
    isPicked: (option: T) => boolean,
    onPick: (option: T) => void,
    isPossible: (option: T) => boolean = () => true,
  ) => {
    const buttons = options.map((option) => {
      const button = document.createElement('button');
      const [name, more] = label(option);
      button.type = 'button';
      button.append(name);
      if (more) {
        const detail = document.createElement('small');
        detail.textContent = more;
        button.append(detail);
      }
      button.disabled = !isPossible(option);
      if (button.disabled) button.title = 'Not possible with this browser or graphics card';
      button.addEventListener('click', () => {
        onPick(option);
        showAll();
      });
      return button;
    });
    element(selector).replaceChildren(...buttons);
    return () => {
      options.forEach((option, i) => buttons[i]!.setAttribute('aria-pressed', String(isPicked(option))));
    };
  };

  const pickFormat = (option: Format) => {
    format = option;
    viewer.setProportions(format);
  };
  const showFormats = () =>
    choice(
      '#formats',
      kind.formats,
      ({ name, width, height }) => [name, `${width} × ${height}`],
      (option) => option === format,
      pickFormat,
      fits,
    );
  const showQualities = () =>
    choice(
      '#qualities',
      kind.qualities,
      ({ name, samples }) => [name, `${samples} samples`],
      (option) => option === quality,
      (option) => (quality = option),
    );
  let markFormats = showFormats();
  let markQualities = showQualities();

  const setKind = (next: Kind) => {
    kind = next;
    quality = kind.qualities[FINE]!;
    markFormats = showFormats();
    markQualities = showQualities();
    pickFormat(kind.formats.find(fits) ?? kind.formats[0]!);
    if (kind === VIDEO && !hasMotion(scene)) {
      scene.motion.camera = 'sway';
      onChange();
    }
  };
  const marks = [
    choice('#kinds', [PICTURE, VIDEO], ({ name }) => [name], (option) => option === kind, setKind, (option) =>
      option === PICTURE || 'VideoEncoder' in window,
    ),
    choice(
      '#camera-motions',
      CAMERA_NAMES,
      ({ name }) => [name],
      ({ camera }) => camera === scene.motion.camera,
      ({ camera }) => {
        scene.motion.camera = camera;
        onChange();
      },
    ),
    choice(
      '#lengths',
      LENGTHS,
      (seconds) => [`${seconds} s`],
      (seconds) => seconds === scene.motion.seconds,
      (seconds) => {
        scene.motion.seconds = seconds;
        onChange();
      },
    ),
    choice(
      '#looks',
      LOOK_NAMES,
      ({ name }) => [name],
      ({ look }) => look === scene.look,
      ({ look }) => {
        scene.look = look;
        onChange();
      },
    ),
  ];

  /** Brings the panel and the picture behind it in line with what is picked. */
  const showAll = () => {
    for (const mark of [...marks, markFormats, markQualities]) mark();
    for (const group of ['#camera-motion', '#loop-length']) element<HTMLElement>(group).hidden = kind !== VIDEO;
    if (kind === VIDEO && hasMotion(scene)) viewer.play();
    else viewer.pause();
    showEstimate();
  };

  const setRendering = (rendering: boolean) => {
    isRendering = rendering;
    panel.toggleAttribute('data-rendering', rendering);
    progress.hidden = !rendering;
    progress.value = 0;
    for (const group of panel.querySelectorAll('fieldset')) group.disabled = rendering;
    start.textContent = rendering ? 'Cancel' : 'Render and save';
    back.disabled = rendering;
  };

  const render = async () => {
    const { width, height, name } = format;
    const isVideo = kind === VIDEO;
    const startedAt = performance.now();
    const onProgress = (done: number) => {
      progress.value = done;
      const seconds = (performance.now() - startedAt) / 1000;
      if (done > 0.03) note.textContent = `Rendering, ${roughTime((seconds / done) * (1 - done))} left.`;
    };
    isCancelled = false;
    finished = undefined;
    result.hidden = true;
    setRendering(true);
    viewer.pause();
    note.textContent = 'Rendering…';
    note.scrollIntoView({ block: 'center' });
    const wakeLock = await navigator.wakeLock?.request('screen').catch(() => undefined);
    const video = { writer: undefined as Awaited<ReturnType<typeof createVideoWriter>> | undefined };
    try {
      if (signature.checked) await document.fonts.load('20px Michroma', SIGNATURE);
      if (isVideo) video.writer = await createVideoWriter(width, height, FPS);
      if (isCancelled) throw new Error('Cancelled');
      let blob: Blob | null = null;
      await viewer.export({
        width,
        height,
        samples: quality.samples,
        frames: frames(),
        onProgress,
        onFrame: async (picture) => {
          if (signature.checked) sign(picture);
          if (video.writer) await video.writer.add(picture);
          else blob = await new Promise<Blob | null>((resolve) => picture.toBlob(resolve, 'image/png'));
        },
      });
      if (video.writer) blob = await video.writer.finish();
      if (!blob) throw new Error('The browser could not make a PNG of this size. Try a smaller one.');
      const file = `cybre3d-${name.toLowerCase().replace(' ', '-')}-${width}x${height}.${isVideo ? 'mp4' : 'png'}`;
      if (!isVideo) blob = markPng(blob);
      deliver(new File([blob], file, { type: isVideo ? 'video/mp4' : 'image/png' }));
    } catch (error) {
      video.writer?.cancel();
      note.textContent = error instanceof Error ? error.message : String(error);
    } finally {
      void wakeLock?.release();
      setRendering(false);
      if (kind === VIDEO && !panel.hidden) viewer.play();
    }
  };
  start.addEventListener('click', () => {
    if (!isRendering) {
      void render();
      return;
    }
    isCancelled = true;
    viewer.cancelExport();
  });

  return {
    open() {
      document.body.dataset.studio = '';
      panel.hidden = false;
      viewer.setProportions(format);
      showAll();
      start.focus();
    },
    close() {
      if (isRendering) return false;
      delete document.body.dataset.studio;
      panel.hidden = true;
      result.hidden = true;
      finished = undefined;
      viewer.pause();
      viewer.setProportions(undefined);
      return true;
    },
  };
}
