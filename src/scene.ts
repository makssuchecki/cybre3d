import type { Mood } from './moods';

export type Vec3 = readonly [number, number, number];

/** In the order of the constants in trace.wgsl. */
export const SHAPES = ['sphere', 'cube', 'bar', 'cylinder', 'cone', 'pyramid', 'gem', 'ring'] as const;
export type Shape = (typeof SHAPES)[number];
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
  /** Radius of a sphere or ring, half the thickness of a bar, half the height and width of the rest. */
  size: number;
  /** Turn around the vertical axis, in radians. */
  angle: number;
  /** Lean to the side, in radians. A bar without tilt lies flat. */
  tilt: number;
  /** Half the length of a bar, from tip to tip. Other shapes ignore it. */
  halfLength: number;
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

/** Where the mountains come from: a random seed, a picture as a data URL, or nowhere. */
export type Mountains = { seed: number } | { picture: string } | null;

export interface Scene {
  camera: Camera;
  /** What the floor is made of, or null for open water. */
  floor: ObjectMaterial | null;
  objects: SceneObject[];
  sky: Mood;
  mountains: Mountains;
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
export const SCENE_BYTES = 64 + MAX_OBJECTS * 48;
/** Length of the points of a bar, compared to its thickness. The same as in trace.wgsl. */
export const BAR_POINT = 1.3;
/** Radius to the middle of the tube of a ring, compared to its size. The same as in trace.wgsl. */
const RING_RADIUS = 0.72;
/** Objects stay this far above the floor, so the surfaces of glass and floor never coincide. */
export const FLOOR_GAP = 0.01;

/** Half the side of the floor. The same as FLOOR in trace.wgsl, as are the two values below. */
const FLOOR_REACH = 3;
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
export function reachDown({ shape, size, tilt, halfLength }: SceneObject): number {
  const steep = Math.abs(Math.sin(tilt));
  const flat = Math.abs(Math.cos(tilt));
  if (shape === 'sphere' || shape === 'gem' || shape === 'ring') return size;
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
export const lowestHeight = (object: SceneObject, floor: Scene['floor']): number =>
  floor === null ? WATER_LEVEL : reachDown(object) + FLOOR_GAP;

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

export function pickObject(ray: Ray, objects: readonly SceneObject[]): SceneObject | undefined {
  let nearest = Infinity;
  let picked: SceneObject | undefined;
  for (const object of objects) {
    const distance = hitObject(ray, object);
    if (distance !== undefined && distance < nearest) {
      nearest = distance;
      picked = object;
    }
  }
  return picked;
}

/** Whether the ray comes down on the floor. */
export function isOnFloor(ray: Ray): boolean {
  const distance = -ray.origin[1] / ray.dir[1];
  const [x, , z] = add(ray.origin, scale(ray.dir, distance));
  return distance > 0 && Math.abs(x) < FLOOR_REACH && Math.abs(z) < FLOOR_REACH;
}

/** For unpack4x8unorm: red in the lowest byte, and a full highest byte so that black is not 0. */
function packColor(color: string): number {
  const value = parseInt(color.slice(1), 16);
  return ((0xff << 24) | ((value & 0xff) << 16) | (value & 0xff00) | (value >> 16)) >>> 0;
}

/** The layout of the Scene struct in trace.wgsl. */
export function packScene(view: CameraView, { objects, floor }: Pick<Scene, 'objects' | 'floor'>): ArrayBuffer {
  const buffer = new ArrayBuffer(SCENE_BYTES);
  const floats = new Float32Array(buffer);
  const integers = new Uint32Array(buffer);
  // From inside an object there would be nothing to see but its dark inner side.
  const visible = objects.filter((object) => !isInside(view.position, object));
  floats.set(view.position, 0);
  integers[3] = visible.length;
  floats.set(view.right, 4);
  integers[7] = floor === null ? NO_FLOOR : MATERIAL_INDEX[floor];
  floats.set(view.up, 8);
  floats.set(view.forward, 12);
  visible.forEach((object, i) => {
    const { center, size, angle, tilt, halfLength, shape, material, color } = object;
    const at = 16 + i * 12;
    floats.set([...center, size, Math.cos(angle), Math.sin(angle), Math.cos(tilt), Math.sin(tilt), halfLength], at);
    integers[at + 9] = SHAPES.indexOf(shape);
    integers[at + 10] = MATERIAL_INDEX[material];
    integers[at + 11] = color && canBeColored(material) ? packColor(color) : 0;
  });
  return buffer;
}
