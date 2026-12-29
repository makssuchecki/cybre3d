import { parseScene, writeScene } from './format';
import { add, findNearest, normalize, reachDown, rayThrough, scale, viewFrom, type Scene, type SceneObject, type Vec3 } from './scene';

/** A shape that the person keeps: one object, or several that are joined. The first one stands lowest. */
export interface OwnShape {
  id: number;
  name: string;
  objects: SceneObject[];
  /** Where the camera was, so the shape can show the same side again. */
  yaw: number;
}

const MAX_SHAPES = 24;
/** Kept this high, so reading them back never lifts single parts out of the floor. */
const HEIGHT = 50;
const STORE = 'shapes';

/** What the browser remembers. The shape itself is the text of a scene. */
interface Entry {
  id?: number;
  name: string;
  scene: string;
}

const answerOf = <T>(request: IDBRequest<T>) =>
  new Promise<T>((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });

const openStore = async (mode: IDBTransactionMode) => {
  const opening = indexedDB.open('cybre3d', 1);
  opening.onupgradeneeded = () => opening.result.createObjectStore(STORE, { keyPath: 'id', autoIncrement: true });
  const database = await answerOf(opening);
  const transaction = database.transaction(STORE, mode);
  transaction.oncomplete = () => database.close();
  return transaction.objectStore(STORE);
};

/** Everything that was kept in this browser. Nothing of it ever leaves it. */
export async function readShelf(): Promise<OwnShape[]> {
  const entries = await answerOf((await openStore('readonly')).getAll() as IDBRequest<Entry[]>);
  return entries.flatMap(({ id, name, scene }) => {
    try {
      const { objects, camera } = parseScene(scene);
      return [{ id: id!, name, objects, yaw: camera.yaw }];
    } catch {
      return []; // from a newer version
    }
  });
}

export async function keepShape(name: string, objects: SceneObject[], scene: Scene): Promise<OwnShape> {
  if ((await answerOf((await openStore('readonly')).count())) >= MAX_SHAPES) {
    throw new Error(`there is only room for ${MAX_SHAPES} shapes. Remove one first`);
  }
  const lowest = (object: SceneObject) => object.center[1] - reachDown(object) + (object.cut ? 1000 : 0);
  const sorted = objects.toSorted((a, b) => lowest(a) - lowest(b));
  const away = scale(sorted[0]!.center, -1);
  const moved = sorted.map((object) => ({ ...object, center: add(add(object.center, away), [0, HEIGHT, 0] as Vec3) }));
  const text = writeScene({ ...scene, objects: moved, floor: null, mountains: null, shaping: [] });
  const id = Number(await answerOf((await openStore('readwrite')).add({ name, scene: text })));
  // Asks the browser not to clear it when space runs out. It may say no.
  void navigator.storage?.persist?.().catch(() => {});
  return { id, name, objects: moved, yaw: scene.camera.yaw };
}

export async function forgetShape(id: number): Promise<void> {
  await answerOf((await openStore('readwrite')).delete(id));
}

const INK = [32, 37, 26];
const SHINE = [250, 251, 243];
const LIGHT = normalize([-0.5, 0.8, 0.6]);

/** A small picture of a shape in the colours of the interface, without the graphics card. */
export function drawShape({ objects, yaw }: OwnShape, canvas: HTMLCanvasElement) {
  const size = canvas.width;
  const radiusOf = ({ shape, size: own, halfLength }: SceneObject) => (shape === 'bar' ? halfLength : own * (shape === 'sphere' ? 1 : 1.25));
  let low: Vec3 = [Infinity, Infinity, Infinity];
  let high: Vec3 = [-Infinity, -Infinity, -Infinity];
  for (const object of objects) {
    const reach = radiusOf(object);
    low = low.map((value, i) => Math.min(value, object.center[i]! - reach)) as unknown as Vec3;
    high = high.map((value, i) => Math.max(value, object.center[i]! + reach)) as unknown as Vec3;
  }
  const radius = Math.max(...high.map((value, i) => value - low[i]!)) / 2;
  const view = viewFrom({ target: scale(add(low, high), 0.5), yaw, pitch: 0.25, distance: 6 * radius }, 1.3);
  const zoom = 1 / (6 * 0.4); // the radius fills the picture
  const spots: (Vec3 | undefined)[] = [];
  for (let i = 0; i < size * size; i++) {
    const x = (2 * ((i % size) + 0.5)) / size - 1;
    const y = 1 - (2 * (Math.floor(i / size) + 0.5)) / size;
    const ray = rayThrough(view, x * zoom * 1.05, y * zoom * 1.05);
    const found = findNearest(ray, objects);
    spots.push(found && add(ray.origin, scale(ray.dir, found.distance)));
  }
  const context = canvas.getContext('2d')!;
  const image = context.createImageData(size, size);
  spots.forEach((spot, i) => {
    if (!spot) return;
    // The slope between neighbours that are both on the shape.
    const slope = (step: number): Vec3 | undefined => {
      const isSameRow = Math.abs(step) > 1 || Math.floor((i + step) / size) === Math.floor(i / size);
      const other = isSameRow ? spots[i + step] : undefined;
      return other && scale(add(other, scale(spot, -1)), step === 1 || step === -size ? 1 : -1); // to the right, or up
    };
    const a = slope(1) ?? slope(-1);
    const b = slope(-size) ?? slope(size);
    let light = 0.5;
    if (a && b) {
      const [u, v] = [a, b];
      const normal = normalize([u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]]);
      light = Math.max(0, normal[0] * LIGHT[0] + normal[1] * LIGHT[1] + normal[2] * LIGHT[2]);
    }
    const isEdge = [1, -1, size, -size].some((step) => !spots[i + step]);
    const bright = isEdge ? 0 : 0.25 + 0.75 * light;
    image.data.set([0, 1, 2].map((k) => INK[k]! + bright * (SHINE[k]! - INK[k]!)).concat(255), 4 * i);
  });
  context.putImageData(image, 0, 0);
}
