// Only for development: open /tools/pictures.html while `npm run dev` runs.
import { createRenderer } from '../src/renderer';
import { MATERIALS, pickObject, rayThrough, SHAPES, viewFrom, type CameraView, type Scene } from '../src/scene';
import { SCENES } from '../src/scenes';
import { SKIES } from '../src/skies';
import { flatTerrain, generateTerrain } from '../src/terrain';

const SAMPLES = 256;
const OBJECT_SIDE = 144;
const SCENE_SIZE = { width: 320, height: 200 };

const canvas = document.createElement('canvas');
const renderer = await createRenderer(canvas);

async function render(scene: Scene, view: CameraView, width: number, height: number) {
  renderer.resize(width, height);
  renderer.setTerrain(scene.mountains && 'seed' in scene.mountains ? generateTerrain(scene.mountains.seed) : flatTerrain());
  renderer.setMood(scene.sky);
  renderer.setScene(view, scene);
  while (renderer.samples < SAMPLES - 1) {
    renderer.render(height * 16, SAMPLES - 1);
    await renderer.device.queue.onSubmittedWorkDone();
  }
  renderer.render(height, SAMPLES);
  const copy = document.createElement('canvas');
  copy.width = width;
  copy.height = height;
  const context = copy.getContext('2d')!;
  context.drawImage(canvas, 0, 0); // right after drawing, before the browser clears it
  return { copy, context };
}

function show(picture: HTMLCanvasElement, path: string, type: string) {
  const link = document.createElement('a');
  link.href = picture.toDataURL(type, 0.86);
  link.download = path.split('/').at(-1)!;
  link.dataset.path = path;
  const image = new Image();
  image.src = link.href;
  link.append(image);
  const figure = document.createElement('figure');
  figure.append(link, path);
  document.querySelector('main')!.append(figure);
}

for (const shape of SHAPES) {
  for (const material of MATERIALS) {
    const isRound = shape === 'sphere' || shape === 'ring';
    const isBar = shape === 'bar';
    const scene: Scene = {
      camera: { target: [0, 0.5, 0], yaw: 0, pitch: isRound || isBar ? 0.2 : 0.42, distance: isRound ? 1.62 : isBar ? 1.9 : shape === 'cube' ? 2.35 : 2 },
      floor: 'checker',
      objects: [{ shape, material, center: [0, 0.51, 0], size: isBar ? 0.15 : 0.5, angle: isRound || isBar ? 0 : 0.6, tilt: isBar ? 0.8 : 0, halfLength: 0.62, color: null, motion: 'still' }],
      sky: SKIES.day.sky,
      mountains: { seed: 6 },
      look: 'clean',
      motion: { camera: 'still', seconds: 6 },
    };
    const view = viewFrom(scene.camera, 1.3); // closer than a square window would be
    const { copy, context } = await render(scene, view, OBJECT_SIDE, OBJECT_SIDE);

    // Cut out everything but the object, with a soft edge.
    const image = context.getImageData(0, 0, OBJECT_SIDE, OBJECT_SIDE);
    for (let i = 0; i < OBJECT_SIDE ** 2; i++) {
      let inside = 0;
      for (let part = 0; part < 16; part++) {
        const x = (i % OBJECT_SIDE) + ((part % 4) + 0.5) / 4;
        const y = Math.floor(i / OBJECT_SIDE) + (Math.floor(part / 4) + 0.5) / 4;
        const ray = rayThrough(view, (2 * x) / OBJECT_SIDE - 1, 1 - (2 * y) / OBJECT_SIDE);
        if (pickObject(ray, scene.objects)) inside++;
      }
      image.data[i * 4 + 3] = (inside / 16) * 255;
    }
    context.putImageData(image, 0, 0);
    show(copy, `src/thumbnails/${shape}-${material}.webp`, 'image/webp');
  }
}

for (const { id, scene } of SCENES) {
  const { width, height } = SCENE_SIZE;
  const { copy } = await render(scene, viewFrom(scene.camera, width / height), width, height);
  show(copy, `src/presets/scenes/${id}.jpg`, 'image/jpeg');
}
document.body.dataset.done = '';
