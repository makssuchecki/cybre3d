import { project, viewFrom, WATER_LEVEL, type Ray, type Scene, type Vec3 } from './scene';
import {
  addDab,
  canShape,
  MAX_DAB_HEIGHT,
  MAX_DAB_RADIUS,
  MAX_DABS,
  MIN_DAB_RADIUS,
  terrainHeight,
  type Dab,
} from './terrain';

const SPEED = 5; // height per second
const HIGHEST = 18;
const LOWEST = -1.2;
const REACH = 200; // how far away land can still be shaped
const STEP = 0.12; // along the ray, to find the land
const FINGER_DELAY = 140; // ms in which a second finger can still come down to zoom
const RING_POINTS = 48;

export interface BrushHost {
  canvas: HTMLCanvasElement;
  scene: Scene;
  /** The heights that show now. The brush changes them in place. */
  getHeights(): Float32Array<ArrayBuffer>;
  /** Call after changing the heights. */
  heightsChanged(): void;
  beforeStroke(): void;
  afterStroke(): void;
  onOpen(): void;
  say(message: string): void;
}

export interface Brush {
  readonly isOpen: boolean;
  /** Starts a stroke where the ray meets the land. Returns whether it does. */
  start(ray: Ray, isTouch: boolean): boolean;
  move(ray: Ray): void;
  end(): void;
  /** Shows where the brush would work. */
  hover(ray: Ray | undefined): void;
  close(): void;
}

const element = <T extends Element>(selector: string) => document.querySelector<T>(selector)!;

/** Raises and lowers the land under the pointer for as long as it is held. */
export function createBrush(host: BrushHost): Brush {
  const { canvas, scene } = host;
  const ring = element<SVGPathElement>('#brush-ring path');
  const raiseButton = element<HTMLButtonElement>('#raise');
  const lowerButton = element<HTMLButtonElement>('#lower');
  let isOpen = false;
  let isLowering = false;
  let isShift = false;
  let radius = 5;
  let spot: Vec3 | undefined;
  let stroke: { dabs: Dab[]; first: number; frame: number; last: number } | undefined;

  const heightAt = (x: number, z: number) => Math.max(WATER_LEVEL, terrainHeight(host.getHeights(), x, z));

  const findLand = ({ origin, dir }: Ray): Vec3 | undefined => {
    for (let t = 0; t < REACH; t += STEP) {
      const [x, y, z] = [origin[0] + dir[0] * t, origin[1] + dir[1] * t, origin[2] + dir[2] * t];
      if (y <= heightAt(x, z)) return canShape(x, z) ? [x, y, z] : undefined;
      if (y > 40 && dir[1] >= 0) return undefined;
    }
    return undefined;
  };

  const drawRing = () => {
    if (!spot || !isOpen) {
      ring.setAttribute('d', '');
      return;
    }
    const view = viewFrom(scene.camera, canvas.clientWidth / canvas.clientHeight);
    const half = canvas.clientHeight / 2;
    let path = '';
    for (let i = 0; i <= RING_POINTS; i++) {
      const angle = (2 * Math.PI * i) / RING_POINTS;
      const x = spot[0] + Math.cos(angle) * radius;
      const z = spot[2] + Math.sin(angle) * radius;
      const p = project(view, [x, heightAt(x, z) + 0.05, z]);
      if (p.depth <= 0) continue;
      path += `${path ? 'L' : 'M'}${(canvas.clientWidth / 2 + p.x * half).toFixed(1)} ${(half - p.y * half).toFixed(1)}`;
    }
    ring.setAttribute('d', path);
  };

  const mark = () => {
    const isDown = isLowering !== isShift;
    raiseButton.setAttribute('aria-pressed', String(!isDown));
    lowerButton.setAttribute('aria-pressed', String(isDown));
  };

  const work = (now: number) => {
    if (!stroke) return;
    stroke.frame = requestAnimationFrame(work);
    const seconds = Math.min(0.1, (now - stroke.last) / 1000);
    if (seconds < 0.03 || !spot) return;
    stroke.last = now;
    const sign = isLowering === isShift ? 1 : -1;
    const height = terrainHeight(host.getHeights(), spot[0], spot[2]);
    if (sign > 0 ? height > HIGHEST : height < LOWEST) return;
    const amount = Math.round(sign * SPEED * seconds * 100) / 100;
    const [x, z] = [Math.round(spot[0] * 10) / 10, Math.round(spot[2] * 10) / 10];

    // Close to the last place, that one only gets higher. This keeps the list short.
    const { dabs, first } = stroke;
    const last = dabs[dabs.length - 1];
    const goesOn =
      last !== undefined &&
      dabs.length > first &&
      last[2] === radius &&
      Math.hypot(last[0] - x, last[1] - z) < radius * 0.3 &&
      Math.abs(last[3] + amount) <= MAX_DAB_HEIGHT;
    if (!goesOn && dabs.length >= MAX_DABS) {
      host.say('This land has all the shaping it can hold. New land starts again.');
      end();
      return;
    }
    const at: Dab = goesOn ? last : [x, z, radius, 0];
    if (goesOn) dabs[dabs.length - 1] = [at[0], at[1], radius, Math.round((at[3] + amount) * 100) / 100];
    else dabs.push([x, z, radius, amount]);
    addDab(host.getHeights(), [at[0], at[1], radius, amount], scene.land);
    host.heightsChanged();
    drawRing();
  };

  const start = (ray: Ray, isTouch: boolean) => {
    spot = findLand(ray);
    drawRing();
    if (!spot) return false;
    const dabs = [...scene.shaping];
    stroke = { dabs, first: dabs.length, frame: 0, last: performance.now() + (isTouch ? FINGER_DELAY : 0) };
    stroke.frame = requestAnimationFrame(work);
    return true;
  };

  const end = () => {
    if (!stroke) return;
    const { dabs, first, frame } = stroke;
    cancelAnimationFrame(frame);
    stroke = undefined;
    if (dabs.length === first) return;
    host.beforeStroke();
    scene.shaping = dabs;
    host.afterStroke();
  };

  const show = (open: boolean) => {
    if (open === isOpen) return;
    end();
    isOpen = open;
    document.body.toggleAttribute('data-brush', open);
    spot = undefined;
    drawRing();
    mark();
    if (!open) return;
    host.onOpen();
    host.say('Hold on the land to raise it. The sky still turns the view.');
  };
  const resize = (factor: number) => {
    radius = Math.round(Math.min(MAX_DAB_RADIUS, Math.max(MIN_DAB_RADIUS, radius * factor)) * 10) / 10;
    drawRing();
  };

  element('#shape-land').addEventListener('click', () => show(true));
  element('#brush-done').addEventListener('click', () => show(false));
  element('#brush-smaller').addEventListener('click', () => resize(1 / 1.3));
  element('#brush-larger').addEventListener('click', () => resize(1.3));
  raiseButton.addEventListener('click', () => {
    isLowering = false;
    mark();
  });
  lowerButton.addEventListener('click', () => {
    isLowering = true;
    mark();
  });
  addEventListener('keydown', (event) => {
    if (document.body.dataset.studio !== undefined || document.querySelector('dialog[open]')) return;
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    if (event.code === 'KeyB' && !event.repeat && document.body.dataset.transform === undefined) show(!isOpen);
    if (!isOpen) return;
    if (event.key === 'Escape') show(false);
    if (event.code === 'BracketLeft') resize(1 / 1.15);
    if (event.code === 'BracketRight') resize(1.15);
    if (event.key === 'Shift') {
      isShift = true;
      mark();
    }
  });
  addEventListener('keyup', (event) => {
    if (event.key !== 'Shift') return;
    isShift = false;
    mark();
  });
  addEventListener('blur', () => {
    isShift = false;
    mark();
    end();
  });

  return {
    get isOpen() {
      return isOpen;
    },
    start,
    move(ray) {
      // Off the land it waits at the last place.
      spot = findLand(ray) ?? spot;
      drawRing();
    },
    end,
    hover(ray) {
      if (stroke) return;
      spot = ray && findLand(ray);
      drawRing();
    },
    close: () => show(false),
  };
}
