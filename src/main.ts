import '@fontsource/michroma';
import { createEditor } from './editor';
import { parseScene, writeScene } from './format';
import { createHistory } from './history';
import type { Mood } from './moods';
import { createRenderer } from './renderer';
import { copyScene, type Mountains, type Scene, type Vec3 } from './scene';
import { SCENES } from './scenes';
import { isSkyId, SKIES, SKY_IDS, type SkyId } from './skies';
import { createStudio, download } from './studio';
import { flatTerrain, generateTerrain, pictureForTerrain, terrainFromPicture, terrainHeight } from './terrain';
import { createViewer } from './viewer';

/** Files larger than this are refused before they are read. */
const MAX_FILE_BYTES = 40_000_000;

const element = <T extends Element>(selector: string) => document.querySelector<T>(selector)!;

const canvas = element<HTMLCanvasElement>('#view');
const message = element<HTMLElement>('#message');

const cssColor = (color: Vec3) => `rgb(${color.map((value) => Math.round(Math.min(1, value) * 255)).join(' ')})`;

function fail(reason: string) {
  document.body.dataset.failed = '';
  // Loaded only when it is needed.
  document.body.style.backgroundImage = `url(${new URL('./example.jpg', import.meta.url).href})`;
  message.textContent = reason;
}

const heightsOf = async (mountains: Mountains) => {
  if (!mountains) return flatTerrain();
  return 'seed' in mountains ? generateTerrain(mountains.seed) : terrainFromPicture(mountains.picture);
};

/** Calls onPick with every file that the person picks. */
function onFile(selector: string, onPick: (file: File) => Promise<void>, onError: (file: File, error: unknown) => void) {
  const input = element<HTMLInputElement>(selector);
  input.addEventListener('change', async () => {
    const file = input.files?.[0];
    input.value = ''; // so the same file can be picked again
    if (!file) return;
    try {
      if (file.size > MAX_FILE_BYTES) throw new Error('the file is too large');
      await onPick(file);
    } catch (error) {
      console.error(error);
      onError(file, error);
    }
  });
}

async function start() {
  const renderer = await createRenderer(canvas);

  // The address can name a ready scene or a sky, for example /#moon-temple or /#night.
  const fromAddress = location.hash.slice(1);
  const opening = SCENES.find(({ id }) => id === fromAddress) ?? SCENES[0]!;
  const scene: Scene = copyScene(opening.scene);
  if (isSkyId(fromAddress)) scene.sky = SKIES[fromAddress].sky;
  let homeCamera = opening.scene.camera;
  let heights = await heightsOf(scene.mountains);

  const viewer = createViewer(canvas, renderer, scene);
  const stop = (reason: string) => {
    viewer.stop();
    fail(reason);
  };
  renderer.device.addEventListener('uncapturederror', (event) => {
    console.error(event.error);
    stop(`Rendering failed: ${event.error.message}`);
  });
  void renderer.device.lost.then((info) => {
    stop(`The graphics card stopped responding. Reload the page to try again. ${info.message}`);
  });

  const say = (text: string) => {
    message.textContent = text;
  };

  const editor = createEditor({
    canvas,
    scene,
    getHomeCamera: () => homeCamera,
    getMood: viewer.visibleSky,
    setLightDir: (lightDir) => {
      viewer.setSky({ ...viewer.visibleSky(), lightDir }, false);
      markSky();
      history.changed();
    },
    sceneChanged: () => {
      viewer.sceneChanged();
      history.changed();
    },
    startMoving: () => viewer.setMoving(true),
    endMoving: () => viewer.setMoving(false),
    groundHeight: (x, z) => terrainHeight(heights, x, z),
    say,
  });

  const showHeights = (next: typeof heights) => {
    heights = next;
    viewer.terrainChanged(next);
    editor.keepAboveGround();
  };

  /** Shows another scene in place of this one. A broken picture throws before anything changes. */
  const showScene = async (next: Scene) => {
    if (next.mountains !== scene.mountains) heights = await heightsOf(next.mountains);
    viewer.setSky(next.sky, false);
    Object.assign(scene, copyScene(next));
    markSky();
    editor.sceneReplaced();
    showHeights(heights);
  };

  const undoButton = element<HTMLButtonElement>('#undo');
  const history = createHistory(
    scene,
    (previous) => void showScene(previous).then(() => say('Undone')),
    (canUndo) => {
      undoButton.disabled = !canUndo;
    },
  );
  const replaceScene = async (next: Scene) => {
    const cameraBefore = scene.camera;
    history.settle();
    await showScene(next);
    homeCamera = { ...scene.camera };
    history.replaced(cameraBefore);
  };
  undoButton.addEventListener('click', history.undo);

  // Skies

  const skyButtons = new Map<SkyId, HTMLButtonElement>();
  const markSky = () => {
    for (const [id, button] of skyButtons) button.setAttribute('aria-pressed', String(SKIES[id].sky === scene.sky));
  };
  const showSky = (sky: Mood) => {
    viewer.setSky(sky, !matchMedia('(prefers-reduced-motion: reduce)').matches);
    markSky();
    history.changed();
  };
  for (const id of SKY_IDS) {
    const { name, sky } = SKIES[id];
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'lens';
    button.style.backgroundImage = `linear-gradient(${[sky.zenith, sky.horizon, sky.haze].map(cssColor).join(', ')})`;
    const label = document.createElement('span');
    label.textContent = name;
    button.append(label);
    button.addEventListener('click', () => showSky(sky));
    skyButtons.set(id, button);
    element('#moods').append(button);
  }

  // Ready scenes

  for (const { id, name, picture, scene: ready } of SCENES) {
    const button = document.createElement('button');
    button.type = 'button';
    button.style.backgroundImage = `url(${picture})`;
    const label = document.createElement('span');
    label.textContent = name;
    button.append(label);
    button.addEventListener('click', async () => {
      await replaceScene(ready);
      window.history.replaceState(null, '', `#${id}`);
      say(`${name}. Change anything you like.`);
    });
    element('#scenes').append(button);
  }

  // Mountains

  element('#new-mountains').addEventListener('click', async () => {
    const seed = Math.floor(Math.random() * 10000);
    scene.mountains = { seed };
    showHeights(await heightsOf(scene.mountains));
    history.changed();
    say(`Mountains no. ${seed}`);
  });
  onFile(
    '#heightmap',
    async (file) => {
      const mountains = { picture: await pictureForTerrain(file) };
      const next = await heightsOf(mountains);
      scene.mountains = mountains;
      showHeights(next);
      history.changed();
      say(`Mountains from ${file.name}`);
    },
    (file) => say(`Could not read ${file.name} as a picture. Try a PNG.`),
  );

  // Scene files

  element('#save-scene').addEventListener('click', () => {
    download(new Blob([writeScene(scene)], { type: 'application/json' }), 'my-scene.cybre3d.json');
    say('Scene saved. Open the file here to go on with it.');
  });
  onFile(
    '#open-scene',
    async (file) => {
      await replaceScene(parseScene(await file.text()));
      say(`Opened ${file.name}`);
    },
    (file, error) => say(`Could not open ${file.name}: ${error instanceof Error ? error.message : String(error)}.`),
  );

  // Pictures

  const studio = createStudio(viewer, renderer);
  element('#open-studio').addEventListener('click', () => {
    editor.deselect();
    studio.open();
  });
  const closeStudio = () => {
    if (studio.close()) element<HTMLButtonElement>('#open-studio').focus();
  };
  element('#leave-studio').addEventListener('click', closeStudio);

  addEventListener('keydown', (event) => {
    const inStudio = document.body.dataset.studio !== undefined;
    if (event.key === 'Escape' && inStudio) closeStudio();
    if (event.key.toLowerCase() === 'z' && (event.ctrlKey || event.metaKey) && !event.shiftKey && !inStudio) {
      event.preventDefault();
      history.undo();
    }
  });

  viewer.setSky(scene.sky, false);
  markSky();
  showHeights(heights);
  say(
    matchMedia('(pointer: coarse)').matches
      ? 'Drag an object to move it. Use two fingers to zoom and travel.'
      : 'Drag an object to move it. Drag the sky to look around, press W A S D to fly.',
  );
  new ResizeObserver(editor.layout).observe(canvas);
}

start().catch((error: unknown) => {
  console.error(error);
  fail(error instanceof Error ? error.message : String(error));
});
