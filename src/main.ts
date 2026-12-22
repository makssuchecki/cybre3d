import { mixMoods, MOODS, type Mood, type MoodName } from './moods';
import { createRenderer } from './renderer';
import { generateTerrain, terrainFromImage } from './terrain';

const MAX_SAMPLES = 256;
const TRANSITION_MS = 4000;
const FIRST_TERRAIN_SEED = 6;

const canvas = document.querySelector<HTMLCanvasElement>('#view')!;
const status = document.querySelector<HTMLParagraphElement>('#status')!;
const newMountains = document.querySelector<HTMLButtonElement>('#new-mountains')!;
const heightmapInput = document.querySelector<HTMLInputElement>('#heightmap')!;
const buttons = document.querySelectorAll<HTMLButtonElement>('#moods button');

function isMoodName(name: string | undefined): name is MoodName {
  return name !== undefined && Object.hasOwn(MOODS, name);
}

async function start() {
  const renderer = await createRenderer(canvas);
  let stopped = false;
  let frameRequest = 0;
  let notice = '';
  let mood: Mood = MOODS.day;
  let transition: { from: Mood; to: Mood; startedAt: number } | undefined;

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

  const setMood = (next: Mood) => {
    mood = next;
    renderer.setMood(next);
  };

  const frame = () => {
    if (transition) {
      const t = Math.min(1, (performance.now() - transition.startedAt) / TRANSITION_MS);
      const eased = t * t * (3 - 2 * t);
      setMood(t < 1 ? mixMoods(transition.from, transition.to, eased) : transition.to);
      if (t === 1) transition = undefined;
    }
    renderer.renderSample();
    status.textContent = `${canvas.width}×${canvas.height}, sample ${renderer.samples}/${MAX_SAMPLES}${notice}`;
    if (transition || renderer.samples < MAX_SAMPLES) frameRequest = requestAnimationFrame(frame);
  };
  const restart = () => {
    if (stopped) return;
    cancelAnimationFrame(frameRequest);
    frameRequest = requestAnimationFrame(frame);
  };

  const markPressed = (name: MoodName) => {
    for (const button of buttons) button.setAttribute('aria-pressed', String(button.dataset.mood === name));
  };
  for (const button of buttons) {
    button.addEventListener('click', () => {
      const name = button.dataset.mood;
      if (!isMoodName(name)) return;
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

  const growMountains = (seed: number) => {
    renderer.setTerrain(generateTerrain(seed));
    notice = `, mountains no. ${seed}`;
  };
  growMountains(FIRST_TERRAIN_SEED);
  newMountains.addEventListener('click', () => {
    growMountains(Math.floor(Math.random() * 10000));
    restart();
  });
  heightmapInput.addEventListener('change', async () => {
    const file = heightmapInput.files?.[0];
    heightmapInput.value = ''; // so the same file can be picked again
    if (!file) return;
    try {
      renderer.setTerrain(await terrainFromImage(file));
      notice = `, terrain from ${file.name}`;
    } catch (error) {
      console.error(error);
      notice = `. Could not read ${file.name} as a picture`;
    }
    restart();
  });

  // Also fires once at the start, which begins the first render.
  new ResizeObserver(() => {
    if (stopped) return;
    renderer.resize(
      Math.round(canvas.clientWidth * devicePixelRatio),
      Math.round(canvas.clientHeight * devicePixelRatio),
    );
    restart();
  }).observe(canvas);
}

start().catch((error: unknown) => {
  console.error(error);
  status.textContent = error instanceof Error ? error.message : String(error);
});
