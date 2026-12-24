import { mixMoods, type Mood } from './moods';
import { sceneAt } from './motion';
import { createPace } from './pace';
import type { Renderer } from './renderer';
import { viewFrom, type Camera, type Scene } from './scene';

/** Enough for clean edges on screen. Only an exported picture gets more, so editing leaves the graphics card alone. */
/** Every pixel of an export gets this many, like LEAST_SAMPLES in trace.wgsl. */
const SURE_SAMPLES = 24;
const PREVIEW_SAMPLES = 16;
const TRANSITION_MS = 2500;
/** Work for one frame: longer keeps the graphics card busier, shorter keeps the page quicker. */
const FRAME_MS = 50;
/** The longest time that one picture may take in each situation. A slower graphics card gets a smaller picture. */
const PREVIEW_MS = 3000;
const MOVING_MS = 24;
const TRANSITION_FRAME_MS = 60;
const PLAYING_MS = 40;
const SCALES = [1, 3 / 4, 1 / 2, 1 / 3, 1 / 4, 1 / 6];
/** Jobs the graphics card may have waiting. Two keep it busy, more would lag behind the hand. */
const MAX_WAITING = 2;

export interface Size {
  width: number;
  height: number;
}

export interface ExportOptions extends Size {
  samples: number;
  /** 1 for a picture of the scene as it is, more for its whole loop. */
  frames: number;
  onProgress(done: number): void;
  /** Gets every finished frame, on the same canvas each time. The next one waits for it. */
  onFrame(picture: HTMLCanvasElement): Promise<void> | void;
}

interface Job extends ExportOptions {
  picture: HTMLCanvasElement;
  finished: number;
  /** While onFrame works on the last frame. */
  isWaiting: boolean;
  resolve(): void;
  reject(reason: Error): void;
}

export interface Viewer {
  sceneChanged(): void;
  /** Shows scene.look without rendering again. */
  lookChanged(): void;
  terrainChanged(heights: Float32Array<ArrayBuffer>): void;
  /** Replaces scene.sky, blending from the sky that is visible now when animate is true. */
  setSky(sky: Mood, animate: boolean): void;
  /** The sky that is visible now, also halfway through a blend. */
  visibleSky(): Mood;
  /** While something moves the picture is small, so it can follow the hand. */
  setMoving(moving: boolean): void;
  /** Shows the picture in these proportions instead of those of the window. */
  setProportions(proportions: Size | undefined): void;
  /** Plays the loop of the scene, over and over or once. */
  play(once?: boolean): void;
  pause(): void;
  /** Renders pictures in full quality. Rejects when it is cancelled. */
  export(options: ExportOptions): Promise<void>;
  cancelExport(): void;
  /** Seconds that an export will take, judged by the work so far. */
  estimate(size: Size, samples: number, frames: number): number;
  stop(): void;
}

export function createViewer(
  canvas: HTMLCanvasElement,
  renderer: Renderer,
  scene: Scene,
  host: {
    onPlaying(isPlaying: boolean): void;
    /** Lifts the camera out of the ground. */
    clearGround(camera: Camera): void;
    /** Called when the scene has to wait for the graphics driver, and again when it is there. */
    onPreparing(isPreparing: boolean): void;
    onFailed(error: unknown): void;
  },
): Viewer {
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
  let playing: { startedAt: number; once: boolean } | undefined;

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
    if (playing) affordable = pace.pixelsIn(PLAYING_MS);
    if (isMoving) affordable = Math.min(pace.pixelsIn(MOVING_MS), (width * height) / 4);
    return SCALES.find((scale) => width * height * scale * scale <= affordable) ?? SCALES.at(-1)!;
  };
  const resize = () => {
    needsResize = false;
    if (job) {
      renderer.resize(job.width, job.height, true);
      return;
    }
    const { width, height } = shownSize();
    scaleInUse = bestScale();
    renderer.resize(Math.max(1, Math.round(width * scaleInUse)), Math.max(1, Math.round(height * scaleInUse)));
  };

  const sampleLimit = () => job?.samples ?? PREVIEW_SAMPLES;
  const hasWork = () => {
    if (stopped) return false;
    if (job) return !job.isWaiting;
    return transition !== undefined || playing !== undefined || renderer.samples < sampleLimit();
  };

  let isPreparing = false;
  let isCancelled = false; // an export that still waits
  const prepare = async () => {
    if (isPreparing) return;
    isPreparing = true;
    host.onPreparing(true);
    try {
      while (!renderer.isReady) await renderer.ready();
      host.onPreparing(false);
      if (!stopped) updateView();
    } catch (error) {
      host.onFailed(error);
    } finally {
      isPreparing = false;
    }
  };

  /** Sends the scene to the graphics card the way it is at this moment of its loop. */
  const showMoment = () => {
    const { width, height } = job ?? shownSize();
    let now = scene;
    if (job && job.frames > 1) now = sceneAt(scene, job.finished / job.frames);
    else if (!job && playing) now = sceneAt(scene, ((performance.now() - playing.startedAt) / 1000 / scene.motion.seconds) % 1);
    if (now !== scene) host.clearGround(now.camera);
    renderer.setScene(viewFrom(now.camera, width / height), now);
    if (!renderer.isReady) void prepare();
  };

  const frame = () => {
    frameRequest = 0;
    if (stopped || job?.isWaiting || waiting >= MAX_WAITING) return; // continues when the others have caught up
    // Resizing clears the canvas, so it happens right before drawing.
    if (needsResize) resize();
    if (transition) {
      renderer.setMood(visibleSky());
      if (performance.now() - transition.startedAt >= TRANSITION_MS) {
        transition = undefined;
        needsResize = true;
      }
    }

    if (playing && !job) {
      if (playing.once && performance.now() - playing.startedAt > scene.motion.seconds * 1000) setPlaying(undefined);
      else showMoment();
    }

    const rows = Math.min(4 * canvas.height, pace.pixelsIn(FRAME_MS) / canvas.width);
    const traced = renderer.render(rows, sampleLimit());
    if (job) {
      job.onProgress((job.finished + renderer.samples / job.samples) / job.frames);
      if (renderer.samples >= job.samples) void finishFrame(job);
    }

    waiting++;
    void pace.measure(traced).then(() => {
      waiting--;
      // The first pictures are small, until it is clear what the graphics card can do.
      if (!job && !isMoving && !transition && !playing && bestScale() > scaleInUse) needsResize = true;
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

  const updateLook = () => {
    renderer.setLook(scene.look);
    requestFrame();
  };
  const updateView = () => {
    showMoment();
    requestFrame();
  };
  const setPlaying = (next: typeof playing) => {
    if (!playing && !next) return;
    playing = next;
    needsResize = true;
    canvas.classList.toggle('moving', isMoving || next !== undefined);
    host.onPlaying(next !== undefined);
    updateView();
  };
  const endJob = () => {
    job = undefined;
    needsResize = true;
    renderer.setLook(scene.look);
    updateView();
  };
  const finishFrame = async (current: Job) => {
    current.isWaiting = true;
    try {
      const context = current.picture.getContext('2d');
      if (!context) throw new Error('There is not enough memory for a picture of this size.');
      context.drawImage(canvas, 0, 0); // right after drawing, before the browser clears it
      await current.onFrame(current.picture);
      if (job !== current) return; // cancelled meanwhile
      current.finished++;
      if (current.finished === current.frames) {
        endJob();
        current.resolve();
        return;
      }
      current.isWaiting = false;
      renderer.setLook(scene.look, current.finished);
      updateView();
      if (document.hidden && waiting === 0) frame();
    } catch (error) {
      if (job !== current) return;
      endJob();
      current.reject(error instanceof Error ? error : new Error(String(error)));
    }
  };

  new ResizeObserver(() => {
    if (job) return; // its size does not depend on the window
    needsResize = true;
    updateView();
  }).observe(canvas);

  return {
    sceneChanged: updateView,
    lookChanged: updateLook,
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
      canvas.classList.toggle('moving', moving || playing !== undefined);
      requestFrame();
    },
    setProportions(next) {
      proportions = next;
      needsResize = true;
      updateView();
    },
    play(once = false) {
      setPlaying({ startedAt: performance.now(), once });
    },
    pause: () => setPlaying(undefined),
    export: async (options) => {
      transition = undefined;
      isCancelled = false;
      await renderer.ready();
      if (isCancelled) throw new Error('Cancelled');
      const forget = pace.remember(); // skipped pixels make the graphics card look faster than it is
      await new Promise<void>((resolve, reject) => {
        transition = undefined;
        renderer.setMood(scene.sky);
        const picture = document.createElement('canvas');
        picture.width = options.width;
        picture.height = options.height;
        job = { ...options, picture, finished: 0, isWaiting: false, resolve, reject };
        needsResize = true;
        updateView();
        if (document.hidden && waiting === 0) frame();
      }).finally(forget);
    },
    cancelExport() {
      isCancelled = true;
      const cancelled = job;
      if (!cancelled) return;
      endJob();
      cancelled.reject(new Error('Cancelled'));
    },
    estimate: ({ width, height }, samples, frames) => {
      // About half of the pixels are done early. See isSettled in trace.wgsl.
      const needed = Math.min(samples, SURE_SAMPLES) + Math.max(0, samples - SURE_SAMPLES) / 2;
      return (width * height * needed * frames) / pace.pixelsIn(1000);
    },
    stop() {
      stopped = true;
      cancelAnimationFrame(frameRequest);
    },
  };
}
