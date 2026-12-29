import { copyScene, type Camera, type Scene } from './scene';

const MAX_STEPS = 50;
/** Changes closer together than this, such as a drag, are one step. */
const PAUSE_MS = 400;

interface Step {
  scene: Scene;
  /** Only set when the step replaced the whole scene. Otherwise undo leaves the camera where it is. */
  camera?: Camera;
}

/** Everything that undo brings back. Large things, such as the picture of the mountains, are compared by reference. */
const isSame = (a: Scene, b: Scene) =>
  a.mountains === b.mountains &&
  a.shaping === b.shaping &&
  a.land === b.land &&
  a.clouds === b.clouds &&
  a.sky === b.sky &&
  a.floor === b.floor &&
  a.floorSize === b.floorSize &&
  a.look === b.look &&
  JSON.stringify([a.objects, a.motion]) === JSON.stringify([b.objects, b.motion]);

export interface History {
  /** Call after every change. */
  changed(): void;
  /** Call before the whole scene is replaced, so a change that is still fresh gets its own step. */
  settle(): void;
  /** Call right after the whole scene was replaced. */
  replaced(cameraBefore: Camera): void;
  undo(): void;
}

export function createHistory(
  scene: Scene,
  restore: (scene: Scene) => void,
  onAvailable: (canUndo: boolean) => void,
): History {
  const steps: Step[] = [];
  let current = copyScene(scene);
  let timer = 0;

  const record = (camera?: Camera) => {
    clearTimeout(timer);
    if (isSame(current, scene) && !camera) return;
    steps.push({ scene: current, ...(camera && { camera }) });
    if (steps.length > MAX_STEPS) steps.shift();
    current = copyScene(scene);
    onAvailable(true);
  };
  return {
    changed() {
      clearTimeout(timer);
      timer = setTimeout(() => record(), PAUSE_MS);
    },
    settle: () => record(),
    replaced: record,
    undo() {
      record(); // a change that is still fresh
      const step = steps.pop();
      if (!step) return;
      const next = copyScene({ ...step.scene, camera: step.camera ?? scene.camera });
      current = copyScene(next);
      onAvailable(steps.length > 0);
      restore(next);
    },
  };
}
