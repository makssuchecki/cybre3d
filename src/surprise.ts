import { FLOOR_GAP, LANDS, reachDown, type FloorSize, type ObjectMaterial, type Scene, type SceneObject, type Shape } from './scene';
import { SKIES, SKY_IDS } from './skies';

const between = (low: number, high: number) => low + Math.random() * (high - low);
const oneOf = <T>(choices: readonly T[]): T => choices[Math.floor(Math.random() * choices.length)]!;

const HEROES: Shape[] = ['sphere', 'sphere', 'ring', 'gem', 'pyramid', 'cube'];
const HERO_MATERIALS: ObjectMaterial[] = ['chrome', 'chrome', 'gold', 'glass', 'marble', 'alien'];
const EXTRAS: Shape[] = ['sphere', 'sphere', 'cube', 'cone', 'cylinder', 'pyramid', 'gem', 'ring'];
const EXTRA_MATERIALS: ObjectMaterial[] = ['red', 'red', 'chrome', 'gold', 'glass', 'checker', 'marble', 'wood', 'lava'];
const FLOORS: (ObjectMaterial | null)[] = ['checker', 'checker', 'checker', 'marble', 'wood', null];
const FLOOR_SIZES: FloorSize[] = [6, 6, 6, 10, 16, 'endless'];
const COLORS = ['#ff291a', '#ffb01f', '#19c8b9', '#2f5dff', '#a259ff', '#f4f4f8', '#ff6fb5', '#8fd14f'];

/** A random scene that still looks composed: one large object, smaller ones around it, a matching sky. */
export function surprise(): Scene {
  const floor = oneOf(FLOORS);
  const objects: SceneObject[] = [];
  const put = (shape: Shape, material: ObjectMaterial, size: number, x: number, z: number, lift: number) => {
    const color = material === 'red' ? oneOf(COLORS) : null;
    const object: SceneObject = {
      shape,
      material,
      center: [x, 0, z],
      size,
      angle: between(-0.8, 0.8),
      tilt: 0,
      halfLength: 1,
      color,
      motion: 'still',
      cut: false,
      group: null,
    };
    object.center = [x, reachDown(object) + FLOOR_GAP + lift, z];
    objects.push(object);
  };

  const heroSize = between(0.8, 1.25);
  put(oneOf(HEROES), oneOf(HERO_MATERIALS), heroSize, between(-0.6, 0.6), between(-1.2, -0.4), Math.random() < 0.25 ? 0.6 : 0);
  const count = Math.floor(between(3, 7));
  const start = between(0, Math.PI);
  for (let i = 0; i < count; i++) {
    // Around the large one, so nothing overlaps.
    const angle = start + (i * 2 * Math.PI) / count;
    const size = between(0.22, 0.5);
    const away = Math.min(2.4, heroSize + size + between(0.35, 0.9));
    const lift = Math.random() < 0.2 ? between(0.6, 1.8) : 0;
    put(oneOf(EXTRAS), oneOf(EXTRA_MATERIALS), size, Math.cos(angle) * away, Math.sin(angle) * away * 0.8 - 0.3, lift);
  }

  return {
    camera: { target: [0, between(0.9, 1.3), 0], yaw: between(-0.5, 0.5), pitch: between(0.06, 0.3), distance: between(6.5, 8.5) },
    floor,
    floorSize: oneOf(FLOOR_SIZES),
    objects,
    sky: SKIES[oneOf(SKY_IDS)].sky,
    land: oneOf(LANDS),
    mountains: Math.random() < 0.85 ? { seed: Math.floor(Math.random() * 10000) } : null,
    shaping: [],
    clouds: Math.random() < 0.5,
    look: 'clean',
    motion: { camera: 'still', seconds: 6 },
  };
}
