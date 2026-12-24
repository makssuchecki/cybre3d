import '@fontsource/michroma';
import { createEditor } from './editor';
import { mixMoods, MOODS, type Mood, type MoodName } from './moods';
import { createRenderer } from './renderer';
import { firstScene, viewFrom, type Vec3 } from './scene';
import { generateTerrain, terrainFromImage, terrainHeight } from './terrain';

const MAX_SAMPLES = 256;
const TRANSITION_MS = 4000;
const FIRST_TERRAIN_SEED = 6;
/** Picture size while something moves, as a fraction of the full size. */
const MOVING_SCALE = 1 / 3;

const canvas = document.querySelector<HTMLCanvasElement>('#view')!;
const message = document.querySelector<HTMLParagraphElement>('#message')!;
const progressText = document.querySelector<HTMLElement>('#progress-text')!;
const progressBar = document.querySelector<HTMLProgressElement>('#progress')!;
const newMountains = document.querySelector<HTMLButtonElement>('#new-mountains')!;
const heightmapInput = document.querySelector<HTMLInputElement>('#heightmap')!;
const moodButtons = document.querySelectorAll<HTMLButtonElement>('#moods button');

function isMoodName(name: string | undefined): name is MoodName {
  return name !== undefined && Object.hasOwn(MOODS, name);
}

const cssColor = (color: Vec3) => `rgb(${color.map((value) => Math.round(Math.min(1, value) * 255)).join(' ')})`;

function fail(reason: string) {
  document.body.dataset.failed = '';
  // Loaded only when it is needed.
  document.body.style.backgroundImage = `url(${new URL('./example.jpg', import.meta.url).href})`;
  message.textContent = reason;
}

async function start() {
  const renderer = await createRenderer(canvas);
  const scene = firstScene();
  let stopped = false;
  let frameRequest = 0;
  let isMoving = false;
  let needsResize = true;
  let mood: Mood = MOODS.day;
  let heights = generateTerrain(FIRST_TERRAIN_SEED);
  let transition: { from: Mood; to: Mood; startedAt: number } | undefined;

  const stop = (reason: string) => {
    stopped = true;
    cancelAnimationFrame(frameRequest);
    fail(reason);
  };
  renderer.device.addEventListener('uncapturederror', (event) => {
    console.error(event.error);
    stop(`Rendering failed: ${event.error.message}`);
  });
  void renderer.device.lost.then((info) => {
    stop(`The graphics card stopped responding. Reload the page to try again. ${info.message}`);
  });

  const showProgress = () => {
    const progress = Math.floor((renderer.samples / MAX_SAMPLES) * 100);
    progressBar.value = progress;
    progressText.textContent = progress < 100 ? `${progress}%` : 'Done';
  };
  const say = (text: string) => {
    message.textContent = text;
  };

  const setMood = (next: Mood) => {
    mood = next;
    renderer.setMood(next);
  };

  const frame = () => {
    // Resizing clears the canvas, so it happens right before drawing.
    if (needsResize) {
      const pixels = devicePixelRatio * (isMoving ? MOVING_SCALE : 1);
      renderer.resize(Math.round(canvas.clientWidth * pixels), Math.round(canvas.clientHeight * pixels));
      needsResize = false;
    }
    if (transition) {
      const t = Math.min(1, (performance.now() - transition.startedAt) / TRANSITION_MS);
      const eased = t * t * (3 - 2 * t);
      setMood(t < 1 ? mixMoods(transition.from, transition.to, eased) : transition.to);
      if (t === 1) transition = undefined;
    }
    renderer.renderSample();
    showProgress();
    if (transition || renderer.samples < MAX_SAMPLES) frameRequest = requestAnimationFrame(frame);
  };
  const restart = () => {
    if (stopped) return;
    cancelAnimationFrame(frameRequest);
    frameRequest = requestAnimationFrame(frame);
  };

  const sceneChanged = () => {
    renderer.setScene(viewFrom(scene.camera, canvas.clientWidth / canvas.clientHeight), scene.objects);
    restart();
  };
  const setMoving = (moving: boolean) => {
    isMoving = moving;
    needsResize = true;
    canvas.classList.toggle('moving', moving);
    restart();
  };

  const editor = createEditor({
    canvas,
    scene,
    getMood: () => mood,
    setLightDir: (lightDir) => {
      transition = undefined;
      setMood({ ...mood, lightDir });
      restart();
    },
    sceneChanged,
    startMoving: () => setMoving(true),
    endMoving: () => setMoving(false),
    groundHeight: (x, z) => terrainHeight(heights, x, z),
    say,
  });

  const markPressed = (name: MoodName) => {
    for (const button of moodButtons) button.setAttribute('aria-pressed', String(button.dataset.mood === name));
  };
  for (const button of moodButtons) {
    const name = button.dataset.mood;
    if (!isMoodName(name)) continue;
    const { zenith, horizon, haze } = MOODS[name];
    button.style.backgroundImage = `linear-gradient(${[zenith, horizon, haze].map(cssColor).join(', ')})`;
    button.addEventListener('click', () => {
      markPressed(name);
      history.replaceState(null, '', `#${name}`);
      if (matchMedia('(prefers-reduced-motion: reduce)').matches) {
        transition = undefined;
        setMood(MOODS[name]);
      } else {
        transition = { from: mood, to: MOODS[name], startedAt: performance.now() };
      }
      restart();
    });
  }

  // The address can name a mood, for example /#night.
  const fromAddress = location.hash.slice(1);
  const first = isMoodName(fromAddress) ? fromAddress : 'day';
  markPressed(first);
  setMood(MOODS[first]);

  const setTerrain = (next: typeof heights) => {
    heights = next;
    renderer.setTerrain(next);
    editor.keepAboveGround();
    restart();
  };
  setTerrain(heights);
  say(
    matchMedia('(pointer: coarse)').matches
      ? 'Drag an object to move it. Use two fingers to zoom and travel.'
      : 'Drag an object to move it. Drag the sky to look around, press W A S D to fly.',
  );
  newMountains.addEventListener('click', () => {
    const seed = Math.floor(Math.random() * 10000);
    setTerrain(generateTerrain(seed));
    say(`Mountains no. ${seed}`);
  });
  heightmapInput.addEventListener('change', async () => {
    const file = heightmapInput.files?.[0];
    heightmapInput.value = ''; // so the same file can be picked again
    if (!file) return;
    try {
      setTerrain(await terrainFromImage(file));
      say(`Mountains from ${file.name}`);
    } catch (error) {
      console.error(error);
      say(`Could not read ${file.name} as a picture. Try a PNG.`);
    }
  });

  // Also fires once at the start, which begins the first render.
  new ResizeObserver(() => {
    needsResize = true;
    sceneChanged();
    editor.layout();
  }).observe(canvas);
}

start().catch((error: unknown) => {
  console.error(error);
  fail(error instanceof Error ? error.message : String(error));
});
