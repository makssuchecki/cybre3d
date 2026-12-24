import { mixMoods, type Mood } from './moods';
import { createPace } from './pace';
import type { Renderer } from './renderer';
import { viewFrom, type Scene } from './scene';

/** Enough for clean edges on screen. Only an exported picture gets more, so editing leaves the graphics card alone. */
const PREVIEW_SAMPLES = 16;
const TRANSITION_MS = 2500;
/** Work for one frame: longer keeps the graphics card busier, shorter keeps the page quicker. */
const FRAME_MS = 50;
/** The longest time that one picture may take in each situation. A slower graphics card gets a smaller picture. */
const PREVIEW_MS = 3000;
const MOVING_MS = 24;
const TRANSITION_FRAME_MS = 60;
const SCALES = [1, 3 / 4, 1 / 2, 1 / 3, 1 / 4, 1 / 6];
/** Jobs the graphics card may have waiting. Two keep it busy, more would lag behind the hand. */
const MAX_WAITING = 2;

export interface Size {
  width: number;
  height: number;
}

interface Job extends Size {
  samples: number;
  onProgress(done: number): void;
  resolve(picture: HTMLCanvasElement): void;
  reject(reason: Error): void;
}

export interface Viewer {
  sceneChanged(): void;
  terrainChanged(heights: Float32Array<ArrayBuffer>): void;
  /** Replaces scene.sky, blending from the sky that is visible now when animate is true. */
  setSky(sky: Mood, animate: boolean): void;
  /** The sky that is visible now, also halfway through a blend. */
  visibleSky(): Mood;
  /** While something moves the picture is small, so it can follow the hand. */
  setMoving(moving: boolean): void;
  /** Shows the picture in these proportions instead of those of the window. */
  setProportions(proportions: Size | undefined): void;
  /** Renders a picture in full quality. Rejects when it is cancelled. */
  exportPicture(size: Size, samples: number, onProgress: (done: number) => void): Promise<HTMLCanvasElement>;
  cancelExport(): void;
  /** Seconds that an export will take, judged by the work so far. */
  estimate(size: Size, samples: number): number;
  stop(): void;
}

export function createViewer(canvas: HTMLCanvasElement, renderer: Renderer, scene: Scene): Viewer {
  const pace = createPace(renderer.device);
  let stopped = false;
  let frameRequest = 0;
  let waiting = 0;
  let isMoving = false;
  let needsResize = true;
  let scaleInUse = 1;
  let proportions: Size | undefined;
  let transition: { from: Mood; startedAt: number } | undefined;
  let job: Job | undefined;

  const visibleSky = () => {
    if (!transition) return scene.sky;
    const t = Math.min(1, (performance.now() - transition.startedAt) / TRANSITION_MS);
    return t < 1 ? mixMoods(transition.from, scene.sky, t * t * (3 - 2 * t)) : scene.sky;
  };

  /** The size on the screen, in screen pixels. */
  const shownSize = (): Size => {
    const width = Math.max(1, canvas.clientWidth * devicePixelRatio);
    const height = Math.max(1, canvas.clientHeight * devicePixelRatio);
    if (!proportions) return { width, height };
    const fit = Math.min(width / proportions.width, height / proportions.height);
    return { width: proportions.width * fit, height: proportions.height * fit };
  };
  const bestScale = () => {
    const { width, height } = shownSize();
    let affordable = pace.pixelsIn(PREVIEW_MS) / PREVIEW_SAMPLES;
    if (transition) affordable = pace.pixelsIn(TRANSITION_FRAME_MS);
    if (isMoving) affordable = Math.min(pace.pixelsIn(MOVING_MS), (width * height) / 4);
    return SCALES.find((scale) => width * height * scale * scale <= affordable) ?? SCALES.at(-1)!;
  };
  const resize = () => {
    needsResize = false;
    if (job) {
      renderer.resize(job.width, job.height);
      return;
    }
    const { width, height } = shownSize();
    scaleInUse = bestScale();
    renderer.resize(Math.max(1, Math.round(width * scaleInUse)), Math.max(1, Math.round(height * scaleInUse)));
  };

  const sampleLimit = () => job?.samples ?? PREVIEW_SAMPLES;
  const hasWork = () => !stopped && (transition !== undefined || renderer.samples < sampleLimit());

  const frame = () => {
    frameRequest = 0;
    if (stopped || waiting >= MAX_WAITING) return; // continues when the graphics card has caught up
    // Resizing clears the canvas, so it happens right before drawing.
    if (needsResize) resize();
    if (transition) {
      renderer.setMood(visibleSky());
      if (performance.now() - transition.startedAt >= TRANSITION_MS) {
        transition = undefined;
        needsResize = true;
      }
    }

    const rows = Math.min(4 * canvas.height, pace.pixelsIn(FRAME_MS) / canvas.width);
    const traced = renderer.render(rows, sampleLimit());
    if (job) {
      job.onProgress(renderer.samples / job.samples);
      if (renderer.samples >= job.samples) finishJob(job);
    }

    waiting++;
    void pace.measure(traced).then(() => {
      waiting--;
      // The first pictures are small, until it is clear what the graphics card can do.
      if (!job && !isMoving && !transition && bestScale() > scaleInUse) needsResize = true;
      if (!hasWork() && !needsResize) return;
      if (job && document.hidden) {
        cancelAnimationFrame(frameRequest);
        frame(); // the browser gives hidden pages no animation frames
      } else {
        requestFrame();
      }
    });
    if (hasWork()) requestFrame();
  };
  const requestFrame = () => {
    if (!stopped) frameRequest ||= requestAnimationFrame(frame);
  };
  document.addEventListener('visibilitychange', () => {
    if (job && document.hidden && waiting === 0) frame();
  });

  const updateView = () => {
    const { width, height } = job ?? shownSize();
    renderer.setScene(viewFrom(scene.camera, width / height), scene);
    requestFrame();
  };
  const endJob = () => {
    job = undefined;
    needsResize = true;
    updateView();
  };
  const finishJob = (finished: Job) => {
    const picture = document.createElement('canvas');
    picture.width = canvas.width;
    picture.height = canvas.height;
    const context = picture.getContext('2d');
    context?.drawImage(canvas, 0, 0); // right after drawing, before the browser clears it
    endJob();
    if (context) finished.resolve(picture);
    else finished.reject(new Error('There is not enough memory for a picture of this size.'));
  };

  new ResizeObserver(() => {
    if (job) return; // its size does not depend on the window
    needsResize = true;
    updateView();
  }).observe(canvas);

  return {
    sceneChanged: updateView,
    terrainChanged(heights) {
      renderer.setTerrain(heights);
      requestFrame();
    },
    setSky(sky, animate) {
      const from = visibleSky();
      if (transition || animate) needsResize = true;
      transition = animate ? { from, startedAt: performance.now() } : undefined;
      scene.sky = sky;
      renderer.setMood(visibleSky());
      requestFrame();
    },
    visibleSky,
    setMoving(moving) {
      isMoving = moving;
      needsResize = true;
      canvas.classList.toggle('moving', moving);
      requestFrame();
    },
    setProportions(next) {
      proportions = next;
      needsResize = true;
      updateView();
    },
    exportPicture: ({ width, height }, samples, onProgress) =>
      new Promise((resolve, reject) => {
        transition = undefined;
        renderer.setMood(scene.sky);
        job = { width, height, samples, onProgress, resolve, reject };
        needsResize = true;
        updateView();
      }),
    cancelExport() {
      const cancelled = job;
      if (!cancelled) return;
      endJob();
      cancelled.reject(new Error('Cancelled'));
    },
    estimate: ({ width, height }, samples) => (width * height * samples) / pace.pixelsIn(1000),
    stop() {
      stopped = true;
      cancelAnimationFrame(frameRequest);
    },
  };
}
