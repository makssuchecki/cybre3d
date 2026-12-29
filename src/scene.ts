import type { Dab } from './terrain';
import { crossModel, type Model } from './model';
import type { Mood } from './moods';

export type Vec3 = readonly [number, number, number];

/** In the order of the constants in trace.wgsl. */
export const SHAPES = ['sphere', 'cube', 'bar', 'cylinder', 'cone', 'pyramid', 'gem', 'ring', 'model'] as const;
export type Shape = (typeof SHAPES)[number];
/** The shapes that need no file. */
export const BASIC_SHAPES = SHAPES.filter((shape) => shape !== 'model');
/** In the order of the tray. */
export const MATERIALS = [
  'chrome',
  'gold',
  'glass',
  'red',
  'checker',
  'marble',
  'wood',
  'alien',
  'lava',
] as const;
export type ObjectMaterial = (typeof MATERIALS)[number];
/** Materials without a pattern, which can have any colour. */
export const canBeColored = (material: ObjectMaterial) => ['chrome', 'gold', 'glass', 'red'].includes(material);

/** How the finished picture is shown. In the order of the constants in present.wgsl. */
export const LOOKS = ['clean', 'vga', 'colors256', 'film', 'crt'] as const;
export type Look = (typeof LOOKS)[number];

/** What an object does during the loop of an animation. */
export const MOTIONS = ['still', 'spin', 'float', 'circle'] as const;
export type Motion = (typeof MOTIONS)[number];
export const CAMERA_MOTIONS = ['still', 'sway', 'around'] as const;
export type CameraMotion = (typeof CAMERA_MOTIONS)[number];

export interface SceneObject {
  shape: Shape;
  material: ObjectMaterial;
  center: Vec3;
  /** Radius of a sphere or ring, half the thickness of a bar, half the height and width of the rest, half the longest side of a model. */
  size: number;
  /** Turn around the vertical axis, in radians. */
  angle: number;
  /** Lean to the side, in radians. A bar without tilt lies flat. */
  tilt: number;
  /** Half the length of a bar, from tip to tip. Other shapes ignore it. */
  halfLength: number;
  /** The triangles of an object with the shape 'model'. */
  model?: Model;
  /** Takes its shape out of the objects it touches, instead of showing. */
  cut: boolean;
  /** Objects with the same number belong together, or null. */
  group: number | null;
  /** Like #c0ffee, or null for the colour of the material itself. */
  color: string | null;
  motion: Motion;
}

/** Looks at target from a point on a sphere around it. Angles are in radians. */
export interface Camera {
  target: Vec3;
  yaw: number;
  pitch: number;
  distance: number;
}

/** What the land is made of and how it is shaped. The order is the same as in trace.wgsl. */
export const LANDS = ['mountains', 'islands', 'hills', 'dunes', 'canyon', 'craters', 'ice'] as const;
export type Land = (typeof LANDS)[number];
/** Whether the land goes on to the horizon instead of standing in the sea. */
export const isDry = (land: Land): boolean => LANDS.indexOf(land) > LANDS.indexOf('islands');

/** Where the mountains come from: a random seed, a picture as a data URL, or nowhere, for flat land or open sea. */
export type Mountains = { seed: number } | { picture: string } | null;

/** The side of the floor in tiles. Even, so its edge never cuts a tile. */
export type FloorSize = number | 'endless';
export const FLOOR_SIZES: readonly FloorSize[] = [2, 4, 6, 10, 16, 26, 40, 80, 'endless'];
export const USUAL_FLOOR = 6;
/** From its middle to its edge. An endless one ends too far away to see. */
export const floorReach = (size: FloorSize): number => (size === 'endless' ? 1e5 : size / 2);

export interface Scene {
  camera: Camera;
  /** What the floor is made of, or null for open water. */
  floor: ObjectMaterial | null;
  floorSize: FloorSize;
  objects: SceneObject[];
  sky: Mood;
  land: Land;
  mountains: Mountains;
  /** What the brush did to the land. Never changed in place, because undo compares it by reference. */
  shaping: readonly Dab[];
  clouds: boolean;
  look: Look;
  /** The loop of the animation. It ends where it starts. */
  motion: { camera: CameraMotion; seconds: number };
}

/** The camera as the shader needs it. right and up reach the edges of the shorter picture side. */
export interface CameraView {
  position: Vec3;
  right: Vec3;
  up: Vec3;
  forward: Vec3;
}

export interface Ray {
  origin: Vec3;
  dir: Vec3;
}

export const MAX_OBJECTS = 32; // matches the array in trace.wgsl
/** Values before the first object, and values of every object. */
const HEADER = 20;
const OBJECT = 16;
export const SCENE_BYTES = 4 * (HEADER + MAX_OBJECTS * OBJECT);
/** Objects that can cut or join one object. One less than MAX_OTHERS in trace.wgsl. */
const MAX_OTHERS = 8;
/** Length of the points of a bar, compared to its thickness. The same as in trace.wgsl. */
export const BAR_POINT = 1.3;
/** Radius to the middle of the tube of a ring, compared to its size. The same as in trace.wgsl. */
const RING_RADIUS = 0.72;
/** Objects stay this far above the floor, so the surfaces of glass and floor never coincide. */
export const FLOOR_GAP = 0.01;

/** The same as in trace.wgsl, as is the value below. */
export const WATER_LEVEL = -0.25;
const NO_FLOOR = 255;
/** Place in the MATERIALS array of trace.wgsl. */
const MATERIAL_INDEX: Record<ObjectMaterial, number> = {
  chrome: 2,
  gold: 3,
  glass: 4,
  red: 5,
  checker: 6,
  marble: 7,
  wood: 8,
  alien: 9,
  lava: 10,
};
const TAN_HALF_FOV = 0.4;
/** Narrower windows than this see more height instead of cutting off the sides. */
const MIN_ASPECT = 1.3;

/** A copy that can be changed without changing the original. */
export function copyScene(scene: Scene): Scene {
  return {
    ...scene,
    camera: { ...scene.camera },
    objects: scene.objects.map((object) => ({ ...object })),
    motion: { ...scene.motion },
  };
}

/** How far an object reaches below its centre. */
export function reachDown({ shape, size, tilt, halfLength, model }: SceneObject): number {
  const steep = Math.abs(Math.sin(tilt));
  const flat = Math.abs(Math.cos(tilt));
  if (shape === 'sphere' || shape === 'gem' || shape === 'ring') return size;
  if (model) return size * (steep + flat * model.height);
  if (shape !== 'bar') return size * (steep + flat);
  return Math.max(halfLength * steep, (halfLength - BAR_POINT * size) * steep + size * flat);
}

/** The two tips of a bar. */
export function tipsOf({ center, angle, tilt, halfLength }: SceneObject): [Vec3, Vec3] {
  const along = Math.cos(tilt) * halfLength;
  const reach: Vec3 = [Math.cos(angle) * along, Math.sin(tilt) * halfLength, -Math.sin(angle) * along];
  return [subtract(center, reach), add(center, reach)];
}

/** The lowest an object may be: on the floor, or sunk halfway into the water. */
export const lowestHeight = (object: SceneObject, floor: Scene['floor']): number => {
  if (object.cut) return -object.size; // so it can cut right through the bottom
  return floor === null ? WATER_LEVEL : reachDown(object) + FLOOR_GAP;
};

export const add = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
export const scale = (a: Vec3, s: number): Vec3 => [a[0] * s, a[1] * s, a[2] * s];
const subtract = (a: Vec3, b: Vec3): Vec3 => add(a, scale(b, -1));
export const dot = (a: Vec3, b: Vec3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const normalize = (a: Vec3): Vec3 => scale(a, 1 / Math.hypot(...a));

export function viewFrom(camera: Camera, aspect: number): CameraView {
  const { yaw, pitch, distance, target } = camera;
  const back: Vec3 = [Math.sin(yaw) * Math.cos(pitch), Math.sin(pitch), Math.cos(yaw) * Math.cos(pitch)];
  const zoom = TAN_HALF_FOV * Math.max(1, MIN_ASPECT / aspect);
  return {
    position: add(target, scale(back, distance)),
    right: scale([Math.cos(yaw), 0, -Math.sin(yaw)], zoom),
    up: scale([-Math.sin(yaw) * Math.sin(pitch), Math.cos(pitch), -Math.cos(yaw) * Math.sin(pitch)], zoom),
    forward: scale(back, -1),
  };
}

/** The ray through a point of the picture. x and y are in units of half the picture height, from its centre. */
export function rayThrough(view: CameraView, x: number, y: number): Ray {
  return { origin: view.position, dir: normalize(add(view.forward, add(scale(view.right, x), scale(view.up, y)))) };
}

/** The reverse of rayThrough. depth is the distance along the view direction, negative behind the camera. */
export function project(view: CameraView, point: Vec3): { x: number; y: number; depth: number } {
  const offset = subtract(point, view.position);
  const depth = dot(offset, view.forward);
  return {
    x: dot(offset, view.right) / dot(view.right, view.right) / depth,
    y: dot(offset, view.up) / dot(view.up, view.up) / depth,
    depth,
  };
}

/**
 * Pairs of parallel planes around a shape: their normal, and how far they are from the centre along it.
 * A third value is the distance the other way, when it differs.
 */
function facesOf({ shape, size, halfLength }: SceneObject): [Vec3, number, number?][] {
  if (shape === 'pyramid') {
    return [
      [[0, -1, 0], size],
      [[2, 1, 0], size, 1e6],
      [[-2, 1, 0], size, 1e6],
      [[0, 1, 2], size, 1e6],
      [[0, 1, -2], size, 1e6],
    ];
  }
  if (shape === 'gem') {
    return [
      [[1, 0.75, 1], 0.75 * size],
      [[1, 0.75, -1], 0.75 * size],
      [[1, -0.75, 1], 0.75 * size],
      [[1, -0.75, -1], 0.75 * size],
    ];
  }
  if (shape !== 'bar') {
    return [
      [[1, 0, 0], size],
      [[0, 1, 0], size],
      [[0, 0, 1], size],
    ];
  }
  const point = BAR_POINT;
  return [
    [[0, 1, 1], size],
    [[0, 1, -1], size],
    [[1, point, point], halfLength],
    [[1, point, -point], halfLength],
    [[1, -point, point], halfLength],
    [[1, -point, -point], halfLength],
  ];
}

/** Negative inside a round shape, positive outside, and never more than the real distance. */
function distanceTo(shape: Shape, size: number, [x, y, z]: Vec3): number {
  if (shape === 'ring') return Math.hypot(Math.hypot(x, y) - RING_RADIUS * size, z) - (1 - RING_RADIUS) * size;
  const side = Math.hypot(x, z);
  if (shape === 'cylinder') return Math.max(side - size, Math.abs(y) - size);
  return Math.max((2 * side + y - size) / Math.sqrt(5), -y - size);
}

/** From the world to the object's own space, without its place. */
function turnBack({ angle, tilt }: SceneObject, v: Vec3): Vec3 {
  const x = Math.cos(angle) * v[0] - Math.sin(angle) * v[2];
  const z = Math.cos(angle) * v[2] + Math.sin(angle) * v[0];
  return [Math.cos(tilt) * x + Math.sin(tilt) * v[1], Math.cos(tilt) * v[1] - Math.sin(tilt) * x, z];
}

const isRoundShape = (shape: Shape) => shape === 'ring' || shape === 'cylinder' || shape === 'cone';

function isInside(point: Vec3, object: SceneObject): boolean {
  const offset = subtract(point, object.center);
  if (object.shape === 'sphere') return Math.hypot(...offset) < object.size;
  const o = turnBack(object, offset);
  if (object.model) return crossModel(object.model, scale(o, 1 / object.size), [0.36, 0.48, 0.8]).length % 2 === 1;
  if (isRoundShape(object.shape)) return distanceTo(object.shape, object.size, o) < 0;
  return facesOf(object).every(([normal, reach, back = reach]) => dot(o, normal) < reach && dot(o, normal) > -back);
}

/** Distance to the object, or undefined when the ray misses it. */
function hitObject(ray: Ray, object: SceneObject): number | undefined {
  const origin = subtract(ray.origin, object.center);
  if (object.shape === 'sphere') {
    const along = -dot(origin, ray.dir);
    const offset = add(origin, scale(ray.dir, along));
    const h2 = object.size ** 2 - dot(offset, offset);
    const distance = along - Math.sqrt(Math.max(0, h2));
    return h2 >= 0 && distance > 0 ? distance : undefined;
  }
  const o = turnBack(object, origin);
  const d = turnBack(object, ray.dir);
  if (object.model) {
    const { size, model } = object;
    const nearest = add(o, scale(d, -dot(o, d)));
    if (dot(nearest, nearest) > 3 * size * size) return undefined;
    const [distance] = crossModel(model, scale(o, 1 / size), d);
    return distance && distance * size;
  }
  if (isRoundShape(object.shape)) {
    let distance = 0;
    for (let i = 0; i < 200 && distance < 1000; i++) {
      const gap = distanceTo(object.shape, object.size, add(o, scale(d, distance)));
      if (gap < 1e-3) return distance > 0 ? distance : undefined;
      distance += gap;
    }
    return undefined;
  }
  let enter = 0;
  let leave = Infinity;
  for (const [normal, reach, back = reach] of facesOf(object)) {
    const inverse = 1 / (dot(d, normal) || 1e-9);
    const a = (-back - dot(o, normal)) * inverse;
    const b = (reach - dot(o, normal)) * inverse;
    enter = Math.max(enter, Math.min(a, b));
    leave = Math.min(leave, Math.max(a, b));
  }
  return enter > 0 && enter <= leave ? enter : undefined;
}

/** How far an object reaches from its centre at most. */
function radiusOf({ shape, size, halfLength }: SceneObject): number {
  if (shape === 'bar') return halfLength;
  return shape === 'sphere' || shape === 'ring' || shape === 'gem' ? size : size * Math.sqrt(3);
}

/** Whether two objects share some space. Looks at points spread over the smaller one. */
export function isTouching(a: SceneObject, b: SceneObject): boolean {
  const away = Math.hypot(...subtract(a.center, b.center));
  if (away >= radiusOf(a) + radiusOf(b)) return false;
  // Testing many points against many triangles would take too long.
  if (a.model || b.model) return true;
  const [small, large] = radiusOf(a) < radiusOf(b) ? [a, b] : [b, a];
  const reach = radiusOf(small);
  const steps = 8;
  for (let i = 0; i < (steps + 1) ** 3; i++) {
    const spot = [i % (steps + 1), Math.floor(i / (steps + 1)) % (steps + 1), Math.floor(i / (steps + 1) ** 2)];
    const point = add(small.center, spot.map((step) => ((2 * step) / steps - 1) * reach) as [number, number, number]);
    if (isInside(point, large) && isInside(point, small)) return true;
  }
  return false;
}

/** The objects that cut a hole into this one. A joined one cuts only what it is joined to. */
const cuttersOf = (object: SceneObject, objects: readonly SceneObject[]): SceneObject[] =>
  object.cut
    ? []
    : objects.filter((other) => other.cut && (other.group === null || other.group === object.group) && isTouching(object, other));

/** Whether a point at some distance along the ray is inside an object. */
function insideAlong(ray: Ray, object: SceneObject): (distance: number) => boolean {
  if (!object.model) return (distance) => isInside(add(ray.origin, scale(ray.dir, distance)), object);
  const o = scale(turnBack(object, subtract(ray.origin, object.center)), 1 / object.size);
  const crossings = crossModel(object.model, o, turnBack(object, ray.dir));
  return (distance) => crossings.filter((each) => each * object.size < distance).length % 2 === 1;
}

/** The object at the end of a ray. In a hole, that is the one that cuts it. */
export const pickObject = (ray: Ray, objects: readonly SceneObject[]): SceneObject | undefined => findNearest(ray, objects)?.object;

export function findNearest(ray: Ray, objects: readonly SceneObject[]): { object: SceneObject; distance: number } | undefined {
  let nearest = Infinity;
  let picked: SceneObject | undefined;
  const busy = new Set<SceneObject>();
  for (const object of objects) {
    if (object.cut) continue;
    const cutters = cuttersOf(object, objects);
    for (const cutter of cutters) busy.add(cutter);
    const distance = hitObject(ray, object);
    if (distance === undefined || distance >= nearest) continue;
    if (cutters.length === 0) {
      nearest = distance;
      picked = object;
      continue;
    }
    const isInObject = insideAlong(ray, object);
    const holes = cutters.map((cutter) => ({ cutter, isIn: insideAlong(ray, cutter) }));
    const step = object.size / 50;
    let last: SceneObject | undefined;
    for (let t = distance + step / 2; t < Math.min(nearest, distance + 2 * radiusOf(object)); t += step) {
      const hole = holes.find(({ isIn }) => isIn(t));
      if (!hole && isInObject(t)) {
        nearest = t;
        picked = last ?? object;
        break;
      }
      last = isInObject(t) ? hole?.cutter : undefined;
    }
  }
  // One that cuts nothing shows itself. One that does can still be found where nothing else is.
  for (const object of objects) {
    if (!object.cut || (busy.has(object) && picked)) continue;
    const distance = hitObject(ray, object);
    if (distance !== undefined && distance < nearest) {
      nearest = distance;
      picked = object;
    }
  }
  return picked && { object: picked, distance: nearest };
}

/** Whether the ray comes down on the floor. */
export function isOnFloor(ray: Ray, size: FloorSize): boolean {
  const distance = -ray.origin[1] / ray.dir[1];
  const [x, , z] = add(ray.origin, scale(ray.dir, distance));
  return distance > 0 && Math.max(Math.abs(x), Math.abs(z)) < floorReach(size);
}

/** For unpack4x8unorm: red in the lowest byte, and a full highest byte so that black is not 0. */
function packColor(color: string): number {
  const value = parseInt(color.slice(1), 16);
  return ((0xff << 24) | ((value & 0xff) << 16) | (value & 0xff00) | (value >> 16)) >>> 0;
}

/** The different models of a scene, each once. */
export const modelsOf = (objects: readonly SceneObject[]): Model[] => [
  ...new Set(objects.flatMap(({ model }) => (model ? [model] : []))),
];

/** The parts of a scene that packScene needs. */
export type SceneToDraw = Pick<Scene, 'objects' | 'floor' | 'floorSize' | 'land' | 'clouds'>;

/** The layout of the Scene struct in trace.wgsl. placeOf tells where a model starts in the buffer of models. */
export function packScene(
  view: CameraView,
  { objects, floor, floorSize, land, clouds }: SceneToDraw,
  placeOf: (model: Model) => number,
): ArrayBuffer {
  const buffer = new ArrayBuffer(SCENE_BYTES);
  const floats = new Float32Array(buffer);
  const integers = new Uint32Array(buffer);
  const cutters = new Map(objects.map((object) => [object, cuttersOf(object, objects)]));
  const busy = new Set([...cutters.values()].flat());
  // From inside an object there would be nothing to see but its dark inner side.
  const visible = objects.filter(
    (object) =>
      !busy.has(object) &&
      (!isInside(view.position, object) || cutters.get(object)!.some((cutter) => isInside(view.position, cutter))),
  );
  const packed = [...visible, ...busy];
  const bitsOf = (some: SceneObject[]) =>
    some.slice(0, MAX_OTHERS).reduce((bits, object) => (bits | (1 << packed.indexOf(object))) >>> 0, 0);
  floats.set(view.position, 0);
  integers[3] = visible.length;
  floats.set(view.right, 4);
  integers[7] = floor === null ? NO_FLOOR : MATERIAL_INDEX[floor];
  floats.set(view.up, 8);
  integers[11] = LANDS.indexOf(land);
  floats.set(view.forward, 12);
  integers[15] = Number(clouds);
  floats[16] = floorReach(floorSize);
  packed.forEach((object, i) => {
    const { center, size, angle, tilt, halfLength, shape, material, color, model, group } = object;
    const at = HEADER + i * OBJECT;
    floats.set([...center, size, Math.cos(angle), Math.sin(angle), Math.cos(tilt), Math.sin(tilt)], at);
    floats[at + 8] = model ? placeOf(model) : halfLength;
    integers[at + 9] = SHAPES.indexOf(shape);
    integers[at + 10] = MATERIAL_INDEX[material];
    integers[at + 11] = color && canBeColored(material) ? packColor(color) : 0;
    const holes = cutters.get(object)!;
    integers[at + 12] = bitsOf(holes);
    // Only in glass can one see where two joined objects overlap.
    if (group === null || material !== 'glass') return;
    const peers = visible.filter((o) => o !== object && o.group === group && o.material === 'glass' && isTouching(o, object));
    integers[at + 13] = bitsOf(peers.slice(0, Math.max(0, MAX_OTHERS - holes.length)));
  });
  return buffer;
}

/** Whether any object in a packed scene is cut or joined. */
export function hasPartners(packed: ArrayBuffer): boolean {
  const integers = new Uint32Array(packed);
  for (let at = HEADER; at < integers.length; at += OBJECT) if (integers[at + 12]! | integers[at + 13]!) return true;
  return false;
}
