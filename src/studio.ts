import type { Size, Viewer } from './viewer';

const FORMATS = [
  { name: 'Cover', width: 3000, height: 3000 },
  { name: 'Wide', width: 1920, height: 1080 },
  { name: 'Wide 4K', width: 3840, height: 2160 },
  { name: 'Story', width: 1080, height: 1920 },
];
const QUALITIES = [
  { name: 'Quick', samples: 32 },
  { name: 'Fine', samples: 256 },
  { name: 'Finest', samples: 1024 },
];
const FINE = 1;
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
export function createStudio(viewer: Viewer, limits: { maxPixels: number; maxSide: number }): Studio {
  const element = <T extends Element>(selector: string) => document.querySelector<T>(`#studio ${selector}`)!;
  const panel = document.querySelector<HTMLElement>('#studio')!;
  const start = element<HTMLButtonElement>('#start-render');
  const back = element<HTMLButtonElement>('#leave-studio');
  const signature = element<HTMLInputElement>('#signature');
  const progress = element<HTMLProgressElement>('progress');
  const note = element<HTMLElement>('#studio-note');

  let isRendering = false;
  const fits = ({ width, height }: Size) =>
    width * height <= limits.maxPixels && Math.max(width, height) <= limits.maxSide;
  let format = FORMATS.find(({ name }) => name === 'Wide')!;
  let quality = QUALITIES[FINE]!;

  const showEstimate = () => {
    note.textContent = `Takes ${roughTime(viewer.estimate(format, quality.samples))} on this device.`;
  };

  /** A row of buttons of which one is pressed. */
  const choice = <T>(
    group: Element,
    options: readonly T[],
    label: (option: T) => [string, string],
    first: T,
    onPick: (option: T) => void,
  ) => {
    const buttons = options.map((option) => {
      const button = document.createElement('button');
      const detail = document.createElement('small');
      const [name, more] = label(option);
      detail.textContent = more;
      button.type = 'button';
      button.append(name, detail);
      button.setAttribute('aria-pressed', String(option === first));
      button.addEventListener('click', () => {
        for (const each of buttons) each.setAttribute('aria-pressed', String(each === button));
        onPick(option);
        showEstimate();
      });
      return button;
    });
    group.append(...buttons);
    return buttons;
  };
  const formatButtons = choice(
    element('#formats'),
    FORMATS,
    ({ name, width, height }) => [name, `${width} × ${height}`],
    format,
    (option) => {
      format = option;
      viewer.setProportions(format);
    },
  );
  FORMATS.forEach((option, i) => {
    if (fits(option)) return;
    formatButtons[i]!.disabled = true;
    formatButtons[i]!.title = 'Too large for this graphics card';
  });
  choice(
    element('#qualities'),
    QUALITIES,
    ({ name, samples }) => [name, `${samples} samples`],
    quality,
    (option) => {
      quality = option;
    },
  );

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
    const startedAt = performance.now();
    setRendering(true);
    note.textContent = 'Rendering…';
    try {
      const picture = await viewer.exportPicture({ width, height }, quality.samples, (done) => {
        progress.value = done;
        const seconds = (performance.now() - startedAt) / 1000;
        if (done > 0.05) note.textContent = `Rendering, ${roughTime((seconds / done) * (1 - done))} left.`;
      });
      if (signature.checked) {
        await document.fonts.load('20px Michroma', SIGNATURE);
        sign(picture);
      }
      const blob = await new Promise<Blob | null>((resolve) => picture.toBlob(resolve, 'image/png'));
      if (!blob) throw new Error('The browser could not make a PNG of this size. Try a smaller one.');
      const file = `cybre3d-${name.toLowerCase().replace(' ', '-')}-${width}x${height}.png`;
      download(blob, file);
      note.textContent = `Saved as ${file}`;
    } catch (error) {
      note.textContent = error instanceof Error ? error.message : String(error);
    } finally {
      setRendering(false);
    }
  };
  start.addEventListener('click', () => {
    if (isRendering) viewer.cancelExport();
    else void render();
  });

  return {
    open() {
      document.body.dataset.studio = '';
      panel.hidden = false;
      viewer.setProportions(format);
      showEstimate();
      start.focus();
    },
    close() {
      if (isRendering) return false;
      delete document.body.dataset.studio;
      panel.hidden = true;
      viewer.setProportions(undefined);
      return true;
    },
  };
}
