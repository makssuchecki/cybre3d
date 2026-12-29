import '@fontsource/michroma';
import { createBrush } from './brush';
import { createClaude } from './claude';
import { createCommunity } from './community';
import { createDrawing } from './draw';
import { createEditor } from './editor';
import { parseScene, writeScene } from './format';
import { createHistory } from './history';
import { hasMotion } from './motion';
import { importModel, isModelFile } from './import-model';
import { isSceneLink, linkFrom, sceneFromLink } from './link';
import type { Mood } from './moods';
import { createRenderer } from './renderer';
import { copyScene, isDry, LANDS, viewFrom, WATER_LEVEL, type Land, type Mountains, type Scene, type Vec3 } from './scene';
import { SCENES } from './scenes';
import { isSkyId, SKIES, SKY_IDS, type SkyId } from './skies';
import { createStudio, download } from './studio';
import { surprise } from './surprise';
import { addDab, flatTerrain, generateTerrain, pictureForTerrain, terrainFromPicture, terrainHeight } from './terrain';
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

const heightsOf = async ({ mountains, land, shaping }: Pick<Scene, 'mountains' | 'land' | 'shaping'>) => {
  let heights;
  if (!mountains) heights = flatTerrain();
  else if ('seed' in mountains) heights = generateTerrain(mountains.seed, land);
  else heights = await terrainFromPicture(mountains.picture);
  for (const dab of shaping) addDab(heights, dab, land);
  return heights;
};

const LAND_NAMES: Record<Land, string> = {
  mountains: 'Mountains',
  islands: 'Islands',
  hills: 'Hills',
  dunes: 'Dunes',
  canyon: 'Canyon',
  craters: 'Craters',
  ice: 'Ice',
};
/** Rendered by CYBRE3D itself. */
const landPictures = import.meta.glob<string>('./lands/*.jpg', { eager: true, query: '?url', import: 'default' });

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
  // The graphics driver works on this while the land is made.
  const gettingRenderer = createRenderer(canvas);
  gettingRenderer.catch(() => {}); // reported below

  // The address can name a ready scene or a sky, for example /#moon-temple or /#night.
  const fromAddress = location.hash.slice(1);
  const opening = SCENES.find(({ id }) => id === fromAddress) ?? SCENES[0]!;
  const scene: Scene = copyScene(opening.scene);
  if (isSkyId(fromAddress)) scene.sky = SKIES[fromAddress].sky;
  let homeCamera = opening.scene.camera;
  // A small picture of what is coming.
  if (!isSceneLink(location.hash)) canvas.style.backgroundImage = `url(${opening.picture})`;
  await new Promise((resolve) => setTimeout(resolve, 60)); // shows it first
  let heights = await heightsOf(scene);
  const renderer = await gettingRenderer;

  const playButton = element<HTMLButtonElement>('#play');
  const viewer = createViewer(canvas, renderer, scene, {
    onPlaying: (isPlaying) => {
      document.body.toggleAttribute('data-playing', isPlaying);
      playButton.textContent = isPlaying ? 'Pause' : 'Play';
    },
    onPreparing: (isBusy) => {
      isPreparing = false;
      say(isBusy ? 'Preparing this scene. The first time takes a few seconds.' : waitingText || 'Ready.');
      waitingText = '';
      isPreparing = isBusy;
    },
    onFailed: (error) => {
      console.error(error);
      say('This graphics card cannot show everything in this scene.');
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
  /** What the scene needs is still on its way, so changes do not show yet. */
  let isPreparing = false;
  /** Said meanwhile. Shown once more when it is ready. */
  let waitingText = '';
  const say = (text: string) => {
    if (isPreparing) waitingText = text;
    message.textContent = isPreparing ? `${text.replace(/\.?$/, '.')} One moment, the first time takes a few seconds.` : text;
    // A small screen shows it only for a while.
    delete document.body.dataset.quiet;
    clearTimeout(quietTimer);
    quietTimer = setTimeout(() => (document.body.dataset.quiet = ''), 6000);
  };

  const brush = createBrush({
    canvas,
    scene,
    getHeights: () => heights,
    heightsChanged: () => viewer.terrainChanged(heights),
    beforeStroke: () => history.settle(),
    afterStroke: () => {
      editor.keepAboveGround();
      history.changed();
      history.settle();
    },
    onOpen: () => {
      editor.deselect();
      viewer.pause();
      showLands(false);
    },
    say,
  });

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
    brush,
    say,
  });

  const showHeights = (next: typeof heights) => {
    heights = next;
    viewer.terrainChanged(next);
    editor.keepAboveGround();
  };

  /** Shows another scene in place of this one. A broken picture throws before anything changes. */
  const showScene = async (next: Scene) => {
    if (next.mountains !== scene.mountains || next.land !== scene.land || next.shaping !== scene.shaping) heights = await heightsOf(next);
    viewer.setSky(next.sky, false);
    Object.assign(scene, copyScene(next));
    markSky();
    viewer.pause();
    viewer.lookChanged();
    markMotion();
    markLand();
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
    say('A new scene. Press it again for another one.');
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

  // Land and clouds

  const flatButton = element<HTMLButtonElement>('#flat');
  const cloudsButton = element<HTMLButtonElement>('#clouds');
  const landButtons = new Map<Land, HTMLButtonElement>();
  const markLand = () => {
    for (const [land, button] of landButtons) button.setAttribute('aria-pressed', String(land === scene.land));
    flatButton.setAttribute('aria-pressed', String(scene.mountains === null));
    cloudsButton.setAttribute('aria-pressed', String(scene.clouds));
  };
  /** Changes only the land. A broken picture throws before anything changes. */
  const showLand = async (land: Land, mountains: Mountains) => {
    // Another kind keeps what the brush made. New land starts clean.
    const shaping = mountains === scene.mountains ? scene.shaping : [];
    const next = await heightsOf({ land, mountains, shaping });
    Object.assign(scene, { land, mountains, shaping });
    showHeights(next);
    viewer.sceneChanged();
    markLand();
    history.changed();
  };
  const newSeed = () => ({ seed: Math.floor(Math.random() * 10000) });

  for (const land of LANDS) {
    const button = document.createElement('button');
    button.type = 'button';
    button.style.backgroundImage = `url(${landPictures[`./lands/${land}.jpg`]})`;
    const label = document.createElement('span');
    label.textContent = LAND_NAMES[land];
    button.append(label);
    button.addEventListener('click', async () => {
      await showLand(land, scene.mountains ?? (scene.shaping.length > 0 ? null : newSeed()));
      say(`${LAND_NAMES[land]}. New land makes another one of this kind.`);
    });
    landButtons.set(land, button);
    flatButton.before(button);
  }
  element('#new-mountains').addEventListener('click', async () => {
    const mountains = newSeed();
    await showLand(scene.land, mountains);
    say(`${LAND_NAMES[scene.land]} no. ${mountains.seed}`);
  });
  flatButton.addEventListener('click', async () => {
    const isFlat = scene.mountains === null;
    await showLand(scene.land, isFlat ? newSeed() : null);
    if (!isFlat) say(isDry(scene.land) ? 'Flat to the horizon.' : 'Only the open sea.');
  });
  onFile(
    '#heightmap',
    async (file) => {
      await showLand(scene.land, { picture: await pictureForTerrain(file) });
      say(`Land from ${file.name}`);
    },
    (file) => say(`Could not read ${file.name} as a picture. Try a PNG.`),
  );
  cloudsButton.addEventListener('click', () => {
    scene.clouds = !scene.clouds;
    viewer.sceneChanged();
    markLand();
    history.changed();
    say(scene.clouds ? 'Clouds.' : 'A clear sky.');
  });

  const landsButton = element<HTMLButtonElement>('#open-lands');
  const showLands = (isOpen: boolean) => {
    document.body.toggleAttribute('data-lands', isOpen);
    landsButton.setAttribute('aria-expanded', String(isOpen));
  };
  landsButton.addEventListener('click', () => showLands(document.body.dataset.lands === undefined));
  addEventListener('pointerdown', (event) => {
    if (!element('#land').contains(event.target as Node)) showLands(false);
  });

  // Scene files

  element('#save-scene').addEventListener('click', () => {
    download(new Blob([writeScene(scene)], { type: 'application/json' }), 'my-scene.cybre3d.json');
    say('Scene saved. Open the file here to go on with it.');
  });
  const openFile = async (file: File) => {
    if (isModelFile(file.name)) {
      say(`Reading ${file.name}…`);
      await new Promise((resolve) => setTimeout(resolve, 50)); // shows the message first
      editor.addModel(await importModel(file));
      return;
    }
    await replaceScene(parseScene(await file.text()));
    say(`Opened ${file.name}`);
  };
  const cannotOpen = (file: File, error: unknown) =>
    say(`Could not open ${file.name}: ${error instanceof Error ? error.message : String(error)}.`);
  // iPhones know few of these kinds of files and would refuse to pick the others.
  if (matchMedia('(pointer: coarse)').matches) {
    for (const input of document.querySelectorAll('#open-scene, #open-shape')) input.removeAttribute('accept');
  }
  onFile('#open-scene', openFile, cannotOpen);

  const drawing = createDrawing((model) => {
    editor.addModel(model);
    say(
      matchMedia('(pointer: coarse)').matches
        ? 'Here it is. Swipe its tools to the star to keep it for other scenes.'
        : 'Here it is. The star keeps it in your shapes, for other scenes.',
    );
  });
  element('#open-draw').addEventListener('click', () => {
    editor.deselect();
    drawing.open();
  });
  onFile(
    '#open-shape',
    async (file) => {
      drawing.close();
      if (!isModelFile(file.name)) throw new Error('it is not an SVG, OBJ, STL or GLB file');
      await openFile(file);
    },
    cannotOpen,
  );

  // Files can also be dropped anywhere on the page.
  addEventListener('dragover', (event) => event.preventDefault());
  addEventListener('drop', async (event) => {
    event.preventDefault();
    const file = event.dataTransfer?.files[0];
    if (!file || document.body.dataset.studio !== undefined) return;
    try {
      if (file.size > MAX_FILE_BYTES) throw new Error('the file is too large');
      await openFile(file);
    } catch (error) {
      console.error(error);
      cannotOpen(file, error);
    }
  });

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

  const community = createCommunity({
    scene,
    show: async (next) => {
      await replaceScene(next);
      if (hasMotion(scene)) viewer.play(true);
    },
    say,
  });

  // The optional connection to Claude, only in the editor that mcp/server.mjs opens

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
    brush.close();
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
    if (event.key === 'Escape') showLands(false);
    // On a button the space bar presses that button.
    if (document.querySelector('dialog[open]')) return;
    if (event.key === '?' && !inStudio) keys.showModal();
    if (event.key === ' ' && !inStudio && !playButton.hidden && !(event.target instanceof HTMLButtonElement)) {
      event.preventDefault();
      playButton.click();
    }
    if (event.key.toLowerCase() === 'z' && (event.ctrlKey || event.metaKey) && !event.shiftKey && !inStudio) {
      event.preventDefault();
      history.undo();
    }
  });

  const keys = element<HTMLDialogElement>('#keys');
  element('#open-keys').addEventListener('click', () => keys.showModal());
  keys.addEventListener('click', (event) => {
    if (event.target === keys) keys.close(); // a click beside it
  });

  viewer.setSky(scene.sky, false);
  markSky();
  markLand();
  showHeights(heights);
  viewer.lookChanged();
  for (const part of document.querySelectorAll('[inert]')) part.removeAttribute('inert');
  say(
    matchMedia('(pointer: coarse)').matches
      ? 'Tap an object to select it, then drag it. Use two fingers to zoom and travel.'
      : 'Drag an object to move it, or the sky to look around. New objects are below.',
  );
  await openLink();
  await community.openAddress(location.hash);
  claude.connect();
  setTimeout(() => {
    canvas.style.backgroundImage = '';
    renderer.warmUp();
  }, 4000);
  new ResizeObserver(editor.layout).observe(canvas);
}

start().catch((error: unknown) => {
  console.error(error);
  fail(error instanceof Error ? error.message : String(error));
});
