import '@fontsource/michroma';
import { createClaude } from './claude';
import { createEditor } from './editor';
import { parseScene, writeScene } from './format';
import { createHistory } from './history';
import { hasMotion } from './motion';
import { isSceneLink, linkFrom, sceneFromLink } from './link';
import type { Mood } from './moods';
import { createRenderer } from './renderer';
import { copyScene, viewFrom, WATER_LEVEL, type Mountains, type Scene, type Vec3 } from './scene';
import { SCENES } from './scenes';
import { isSkyId, SKIES, SKY_IDS, type SkyId } from './skies';
import { createStudio, download } from './studio';
import { surprise } from './surprise';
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

  const playButton = element<HTMLButtonElement>('#play');
  const viewer = createViewer(canvas, renderer, scene, {
    onPlaying: (isPlaying) => {
      document.body.toggleAttribute('data-playing', isPlaying);
      playButton.textContent = isPlaying ? 'Pause' : 'Play';
    },
    clearGround: (camera) => {
      const [x, y, z] = viewFrom(camera, 1).position;
      const missing = Math.max(WATER_LEVEL + 0.4, terrainHeight(heights, x, z) + 1.2) - y;
      if (missing > 0) camera.target = [camera.target[0], camera.target[1] + missing, camera.target[2]];
    },
  });
  const markMotion = () => {
    playButton.hidden = !hasMotion(scene);
    if (playButton.hidden) viewer.pause();
  };
  playButton.addEventListener('click', () => {
    if (document.body.dataset.playing === undefined) viewer.play();
    else viewer.pause();
  });
  // Changing something needs the scene as it really is.
  canvas.addEventListener('pointerdown', () => document.body.dataset.studio === undefined && viewer.pause(), true);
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

  let quietTimer = 0;
  const say = (text: string) => {
    message.textContent = text;
    // A small screen shows it only for a while.
    delete document.body.dataset.quiet;
    clearTimeout(quietTimer);
    quietTimer = setTimeout(() => (document.body.dataset.quiet = ''), 6000);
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
      markMotion();
      // An object that still follows the mouse is one step, and only once it is placed.
      if (document.body.dataset.transform === undefined) history.changed();
    },
    beforeTransform: () => history.settle(),
    motionChanged: () => {
      if (hasMotion(scene)) viewer.play(true);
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
    viewer.pause();
    viewer.lookChanged();
    markMotion();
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

  element('#surprise').addEventListener('click', async () => {
    await replaceScene(surprise());
    window.history.replaceState(null, '', location.pathname + location.search);
    say('A new scene. Click again for another one.');
  });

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

  // On a small screen one tray shows at a time

  const tabs = [...document.querySelectorAll<HTMLButtonElement>('#tabs button')];
  const showTab = (name: string) => {
    document.body.dataset.tab = name;
    for (const tab of tabs) tab.setAttribute('aria-pressed', String(tab.dataset.for === name));
  };
  for (const tab of tabs) tab.addEventListener('click', () => showTab(tab.dataset.for!));
  showTab('objects');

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

  // Scenes in links

  const openLink = async () => {
    if (!isSceneLink(location.hash)) return;
    try {
      await replaceScene(await sceneFromLink(location.hash));
      say('This scene came with the link. Change anything you like.');
    } catch (error) {
      say(`Could not open the scene in the link: ${error instanceof Error ? error.message : String(error)}.`);
    }
  };
  addEventListener('hashchange', () => void openLink());
  element('#share').addEventListener('click', async () => {
    try {
      window.history.replaceState(null, '', await linkFrom(scene));
    } catch (error) {
      say(`${error instanceof Error ? error.message : String(error)}.`);
      return;
    }
    try {
      if (matchMedia('(pointer: coarse)').matches && 'share' in navigator) {
        await navigator.share({ title: 'CYBRE3D', url: location.href });
        say('The link holds the whole scene.');
      } else {
        await navigator.clipboard.writeText(location.href);
        say('Link copied. It holds the whole scene.');
      }
    } catch {
      // Not allowed, or the person changed their mind.
      say('The link is in the address bar. It holds the whole scene.');
    }
  });

  // Scenes from Claude

  const claude = createClaude({
    scene,
    show: replaceScene,
    takePicture: async () => {
      let picture = '';
      await viewer.export({
        width: 800,
        height: 450,
        samples: 16,
        frames: 1,
        onProgress: () => {},
        onFrame: (canvas) => {
          picture = canvas.toDataURL('image/jpeg', 0.85);
        },
      });
      return picture.slice(picture.indexOf(',') + 1);
    },
    say,
  });

  // Pictures

  const studio = createStudio(viewer, renderer, scene, () => {
    viewer.lookChanged();
    markMotion();
    history.changed();
  });
  element('#open-studio').addEventListener('click', () => {
    editor.deselect();
    viewer.pause();
    studio.open();
  });
  const closeStudio = () => {
    if (studio.close()) element<HTMLButtonElement>('#open-studio').focus();
  };
  element('#leave-studio').addEventListener('click', closeStudio);

  addEventListener('keydown', (event) => {
    const inStudio = document.body.dataset.studio !== undefined;
    if (event.key === 'Escape' && inStudio) closeStudio();
    // On a button the space bar presses that button.
    if (document.querySelector('dialog[open]')) return;
    if (event.key === ' ' && !inStudio && !playButton.hidden && !(event.target instanceof HTMLButtonElement)) {
      event.preventDefault();
      playButton.click();
    }
    if (event.key.toLowerCase() === 'z' && (event.ctrlKey || event.metaKey) && !event.shiftKey && !inStudio) {
      event.preventDefault();
      history.undo();
    }
  });

  viewer.setSky(scene.sky, false);
  markSky();
  showHeights(heights);
  viewer.lookChanged();
  say(
    matchMedia('(pointer: coarse)').matches
      ? 'Tap an object to select it, then drag it. Use two fingers to zoom and travel.'
      : 'Drag objects to move them, with X, Y or Z along one axis. Hold the wheel to look around.',
  );
  await openLink();
  claude.connect();
  new ResizeObserver(editor.layout).observe(canvas);
}

start().catch((error: unknown) => {
  console.error(error);
  fail(error instanceof Error ? error.message : String(error));
});
