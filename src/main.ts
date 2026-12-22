import { createRenderer } from './renderer';

const MAX_SAMPLES = 256;

const canvas = document.querySelector<HTMLCanvasElement>('#view')!;
const status = document.querySelector<HTMLParagraphElement>('#status')!;

async function start() {
  const renderer = await createRenderer(canvas);
  let stopped = false;
  let frameRequest = 0;

  const stop = (message: string) => {
    stopped = true;
    cancelAnimationFrame(frameRequest);
    status.textContent = message;
  };
  renderer.device.addEventListener('uncapturederror', (event) => {
    console.error(event.error);
    stop(`Rendering failed: ${event.error.message}`);
  });
  void renderer.device.lost.then((info) => {
    stop(`The graphics card stopped responding. Reload the page to try again. ${info.message}`);
  });

  const frame = () => {
    renderer.renderSample();
    status.textContent = `${canvas.width}×${canvas.height}, sample ${renderer.samples}/${MAX_SAMPLES}`;
    if (renderer.samples < MAX_SAMPLES) frameRequest = requestAnimationFrame(frame);
  };

  // Also fires once at the start, which begins the first render.
  new ResizeObserver(() => {
    if (stopped) return;
    cancelAnimationFrame(frameRequest);
    renderer.resize(
      Math.round(canvas.clientWidth * devicePixelRatio),
      Math.round(canvas.clientHeight * devicePixelRatio),
    );
    frameRequest = requestAnimationFrame(frame);
  }).observe(canvas);
}

start().catch((error: unknown) => {
  console.error(error);
  status.textContent = error instanceof Error ? error.message : String(error);
});
