import type { Mood } from './moods';

export type Vec3 = readonly [number, number, number];

export const SHAPES = ['sphere', 'cube'] as const;
export type Shape = (typeof SHAPES)[number];
/** In the order of the tray. */
export const MATERIALS = ['chrome', 'gold', 'glass', 'red', 'checker', 'marble', 'wood', 'alien', 'lava'] as const;
export type ObjectMaterial = (typeof MATERIALS)[number];

export interface SceneObject {
  shape: Shape;
  material: ObjectMaterial;
  center: Vec3;
  /** Radius of a sphere, half the edge of a cube. */
  size: number;
  /** Turn around the vertical axis, in radians. */
  angle: number;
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

export const MAX_OBJECTS = 16; // matches the array in trace.wgsl
export const SCENE_BYTES = 64 + MAX_OBJECTS * 32;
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
  return { ...scene, camera: { ...scene.camera }, objects: scene.objects.map((object) => ({ ...object })) };
}

/** The lowest an object may be: on the floor, or sunk halfway into the water. */
export const lowestHeight = (object: SceneObject, floor: Scene['floor']): number =>
  floor === null ? WATER_LEVEL : object.size + FLOOR_GAP;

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
  const cos = Math.cos(object.angle);
  const sin = Math.sin(object.angle);
  const turnBack = (v: Vec3): Vec3 => [cos * v[0] - sin * v[2], v[1], cos * v[2] + sin * v[0]];
  const o = turnBack(origin);
  const d = turnBack(ray.dir);
  let enter = 0;
  let leave = Infinity;
  for (let axis = 0; axis < 3; axis++) {
    const inverse = 1 / (d[axis]! || 1e-9);
    const a = (-object.size - o[axis]!) * inverse;
    const b = (object.size - o[axis]!) * inverse;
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

/** The layout of the Scene struct in trace.wgsl. */
export function packScene(view: CameraView, { objects, floor }: Pick<Scene, 'objects' | 'floor'>): ArrayBuffer {
  const buffer = new ArrayBuffer(SCENE_BYTES);
  const floats = new Float32Array(buffer);
  const integers = new Uint32Array(buffer);
  floats.set(view.position, 0);
  integers[3] = objects.length;
  floats.set(view.right, 4);
  integers[7] = floor === null ? NO_FLOOR : MATERIAL_INDEX[floor];
  floats.set(view.up, 8);
  floats.set(view.forward, 12);
  objects.forEach((object, i) => {
    const at = 16 + i * 8;
    floats.set([...object.center, object.size, Math.cos(object.angle), Math.sin(object.angle)], at);
    integers[at + 6] = SHAPES.indexOf(object.shape);
    integers[at + 7] = MATERIAL_INDEX[object.material];
  });
  return buffer;
}
