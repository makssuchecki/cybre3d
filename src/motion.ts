import { copyScene, type Scene, type SceneObject, type Vec3 } from './scene';

const FULL_TURN = 2 * Math.PI;
const SWAY = 0.35; // radians to each side

/** Spreads objects over the loop, so they do not all rise at the same time. */
const phaseOf = (index: number) => (index * 0.382) % 1;

const wave = (t: number) => (1 - Math.cos(FULL_TURN * t)) / 2;

function moveObject(object: SceneObject, objects: SceneObject[], t: number): SceneObject {
  const [x, y, z] = object.center;
  // Joined objects move as one.
  const family = object.group === null ? [object] : objects.filter(({ group }) => group === object.group);
  const index = objects.indexOf(family[0]!);
  switch (object.motion) {
    case 'spin': {
      const body = family.filter(({ cut }) => !cut);
      const middle = (axis: 0 | 2) =>
        (body.length > 0 ? body : family).reduce((sum, { center }, _, all) => sum + center[axis] / all.length, 0);
      const [cos, sin] = [Math.cos(FULL_TURN * t), Math.sin(FULL_TURN * t)];
      const [dx, dz] = [x - middle(0), z - middle(2)];
      const center: Vec3 = [middle(0) + cos * dx + sin * dz, y, middle(2) + cos * dz - sin * dx];
      return { ...object, center, angle: object.angle + FULL_TURN * t };
    }
    case 'float':
      return { ...object, center: [x, y + wave(t + phaseOf(index)) * Math.max(0.3, ...family.map(({ size }) => size)), z] };
    case 'circle': {
      const cos = Math.cos(FULL_TURN * t);
      const sin = Math.sin(FULL_TURN * t);
      const center: Vec3 = [cos * x + sin * z, y, cos * z - sin * x];
      return { ...object, center, angle: object.angle + FULL_TURN * t };
    }
    case 'still':
      return object;
  }
}

export const hasMotion = (scene: Scene) =>
  scene.motion.camera !== 'still' || scene.objects.some(({ motion }) => motion !== 'still');

/** The scene at a moment of its loop. t goes from 0 to 1, where everything is back at its place. */
export function sceneAt(scene: Scene, t: number): Scene {
  const moved = copyScene(scene);
  moved.objects = scene.objects.map((object) => moveObject(object, scene.objects, t));
  if (scene.motion.camera === 'around') moved.camera.yaw += FULL_TURN * t;
  if (scene.motion.camera === 'sway') moved.camera.yaw += SWAY * Math.sin(FULL_TURN * t);
  return moved;
}
