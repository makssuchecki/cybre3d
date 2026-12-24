import type { Mood } from './moods';
import {
  add,
  dot,
  isOnFloor,
  lowestHeight,
  MATERIALS,
  MAX_OBJECTS,
  normalize,
  pickObject,
  project,
  rayThrough,
  scale,
  viewFrom,
  WATER_LEVEL,
  type Camera,
  type CameraView,
  type ObjectMaterial,
  type Ray,
  type Scene,
  type SceneObject,
  type Shape,
  type Vec3,
} from './scene';
import { thumbnail } from './thumbnails';

const MATERIAL_NAMES: Record<ObjectMaterial, string> = {
  chrome: 'Chrome',
  gold: 'Gold',
  glass: 'Glass',
  red: 'Red',
  checker: 'Checkerboard',
  marble: 'Marble',
  wood: 'Wood',
  alien: 'Alien',
  lava: 'Lava',
};

const CLICK_DISTANCE = 5; // pixels a pointer may move and still count as a click
const NEAREST_DRAG = 2;
const FARTHEST_DRAG = 25;
const MIN_SIZE = 0.15;
const MAX_SIZE = 2.5;
const SIZE_STEP = 1.15;
const KEY_STEP = 0.25;
const NEAREST_CAMERA = 2.5;
const FARTHEST_CAMERA = 14;
const FLY_SPEED = 6; // world units per second
/** The camera stays this far above the water and the mountains. */
const WATER_CLEARANCE = 0.4;
const LAND_CLEARANCE = 1.2;
/** The camera target stays inside this area, so nobody gets lost at sea. */
const WORLD = { minX: -50, maxX: 50, maxY: 30, minZ: -100, maxZ: 25 };

const clamp = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value));

export interface EditorHost {
  canvas: HTMLCanvasElement;
  scene: Scene;
  /** Where Reset view goes back to. */
  getHomeCamera(): Camera;
  getMood(): Mood;
  setLightDir(dir: Vec3): void;
  /** Call after every change to the scene. */
  sceneChanged(): void;
  /** Between start and end the picture is rendered small, to follow the hand. */
  startMoving(): void;
  endMoving(): void;
  groundHeight(x: number, z: number): number;
  say(message: string): void;
}

const element = <T extends Element>(selector: string) => document.querySelector<T>(selector)!;

export interface Editor {
  layout(): void;
  keepAboveGround(): void;
  deselect(): void;
  /** Call after replacing the whole scene. */
  sceneReplaced(): void;
}

/** Everything is edited in the picture itself: grab an object, the sun, or the view around them. */
export function createEditor(host: EditorHost): Editor {
  const { canvas, scene } = host;
  /** While a picture is being made, the scene waits. */
  const isLocked = () => document.body.dataset.studio !== undefined;
  const tray = element<HTMLElement>('#objects');
  const overlay = element<SVGSVGElement>('#selection');
  const outlines = document.querySelectorAll<SVGCircleElement>('#selection .outline');
  const stem = element<SVGLineElement>('#selection .stem');
  const lift = element<SVGGElement>('#selection .lift');
  const resetView = element<HTMLButtonElement>('#reset-view');
  const menu = element<HTMLElement>('#object-menu');
  const materialButtons = new Map<ObjectMaterial, HTMLButtonElement>();

  const shapeButtons = document.querySelectorAll<HTMLButtonElement>('#shapes button');
  const floorButton = element<HTMLButtonElement>('#floor');

  let selected: SceneObject | undefined;
  /** Where the floor was clicked, while it is selected. */
  let floorSpot: Vec3 | undefined;
  let trayShape: Shape = 'sphere';
  let floorMaterial: ObjectMaterial = 'checker'; // the one that comes back with the floor button

  const view = (): CameraView => viewFrom(scene.camera, canvas.clientWidth / canvas.clientHeight);
  /** Page pixels to the units of rayThrough. */
  const toPicture = (x: number, y: number) => ({
    x: (2 * x - canvas.clientWidth) / canvas.clientHeight,
    y: (canvas.clientHeight - 2 * y) / canvas.clientHeight,
  });
  const rayAt = (x: number, y: number) => {
    const point = toPicture(x, y);
    return rayThrough(view(), point.x, point.y);
  };
  const toPage = (point: Vec3) => {
    const p = project(view(), point);
    const half = canvas.clientHeight / 2;
    return { x: canvas.clientWidth / 2 + p.x * half, y: half - p.y * half, depth: p.depth };
  };
  /** World length of one page pixel at the given depth. */
  const pixelSize = (depth: number) => (2 * depth * Math.hypot(...view().up)) / canvas.clientHeight;

  /** Beside a circle in the picture, on the side that has room. */
  const placeMenu = (x: number, y: number, radius: number, shape: Shape, material: ObjectMaterial) => {
    for (const [each, button] of materialButtons) {
      button.setAttribute('aria-pressed', String(each === material));
      const source = thumbnail(shape, each);
      const image = button.querySelector('img')!;
      if (!image.src.endsWith(source)) image.src = source;
    }
    const { offsetWidth: width, offsetHeight: height } = menu;
    let left = x + radius + 12;
    if (left + width > innerWidth - 8) left = x - radius - 12 - width;
    menu.style.left = `${Math.min(innerWidth - width - 8, Math.max(8, left))}px`;
    menu.style.top = `${Math.max(8, Math.min(innerHeight - height - 150, y - height / 2))}px`;
  };

  const layout = () => {
    floorButton.setAttribute('aria-pressed', String(scene.floor !== null));
    const center = selected ? toPage(selected.center) : floorSpot && toPage(floorSpot);
    const visible = center !== undefined && center.depth > 0.1;
    overlay.toggleAttribute('hidden', !visible || !selected);
    menu.hidden = !visible;
    menu.classList.toggle('for-floor', !selected);
    if (!center || !visible) return;
    if (!selected) {
      placeMenu(center.x, center.y, 0, 'cube', scene.floor ?? floorMaterial);
      return;
    }

    const reach = selected.size * (selected.shape === 'cube' ? 1.5 : 1);
    const radius = reach / pixelSize(center.depth) + 6;
    for (const outline of outlines) {
      outline.setAttribute('cx', String(center.x));
      outline.setAttribute('cy', String(center.y));
      outline.setAttribute('r', String(radius));
    }
    const top = center.y - radius;
    const knob = Math.max(16, top - 36);
    stem.setAttribute('x1', String(center.x));
    stem.setAttribute('x2', String(center.x));
    stem.setAttribute('y1', String(top));
    stem.setAttribute('y2', String(knob));
    lift.setAttribute('transform', `translate(${center.x} ${knob})`);
    placeMenu(center.x, center.y, radius, selected.shape, selected.material);
  };

  const select = (object: SceneObject | undefined) => {
    selected = object;
    floorSpot = undefined;
    layout();
  };
  const selectFloor = (spot: Vec3) => {
    selected = undefined;
    floorSpot = spot;
    layout();
  };
  const changed = () => {
    host.sceneChanged();
    layout();
  };

  /** Lowest height the camera may have where it is now. */
  const cameraFloor = () => {
    const [x, , z] = view().position;
    return Math.max(WATER_LEVEL + WATER_CLEARANCE, host.groundHeight(x, z) + LAND_CLEARANCE);
  };
  /** Turning and zooming keep the target, so the camera climbs around it to clear the ground. */
  const cameraTurned = () => {
    const { camera } = scene;
    const lowestPitch = Math.asin(clamp((cameraFloor() - camera.target[1]) / camera.distance, -1, 1));
    camera.pitch = clamp(camera.pitch, Math.max(-1.2, lowestPitch), 1.45);
    keepAboveGround();
  };
  const cameraMoved = (target: Vec3) => {
    scene.camera.target = [
      clamp(target[0], WORLD.minX, WORLD.maxX),
      Math.min(WORLD.maxY, target[1]),
      clamp(target[2], WORLD.minZ, WORLD.maxZ),
    ];
    keepAboveGround();
  };
  /** Lifts the camera and its target together when they are too low. */
  const keepAboveGround = () => {
    const { camera } = scene;
    const missing = cameraFloor() - view().position[1];
    if (missing > 0) camera.target = add(camera.target, [0, missing, 0]);
    resetView.hidden = false;
    changed();
  };

  const place = (object: SceneObject, x: number, y: number, z: number) => {
    object.center = [x, Math.max(lowestHeight(object, scene.floor), y), z];
  };

  const create = (shape: Shape, material: ObjectMaterial): SceneObject | undefined => {
    if (scene.objects.length >= MAX_OBJECTS) {
      host.say(`The scene is full. Remove one of the ${MAX_OBJECTS} objects first.`);
      return undefined;
    }
    const object: SceneObject = { shape, material, center: [0, 0, 0], size: 0.5, angle: shape === 'cube' ? 0.4 : 0 };
    place(object, 0, 0, 0);
    slideTo(object, canvas.clientWidth / 2, canvas.clientHeight * 0.62);
    scene.objects.push(object);
    return object;
  };
  const setFloor = (floor: ObjectMaterial | null) => {
    if (floor) floorMaterial = floor;
    else floorSpot = undefined;
    scene.floor = floor;
    for (const object of scene.objects) place(object, ...object.center); // up onto the floor
    changed();
  };
  const remove = (object: SceneObject) => {
    scene.objects.splice(scene.objects.indexOf(object), 1);
    select(undefined);
    changed();
  };

  /** Puts the object's lowest point under a page position, at the height it already has. */
  const slideTo = (object: SceneObject, x: number, y: number) => {
    const ray = rayAt(x, y);
    const distance = (object.center[1] - object.size - ray.origin[1]) / ray.dir[1];
    if (!(distance > NEAREST_DRAG && distance < FARTHEST_DRAG)) return; // above the horizon, too close or too far
    const point = add(ray.origin, scale(ray.dir, distance));
    place(object, point[0], object.center[1], point[2]);
    changed();
  };

  let stopFollowing: (() => void) | undefined;
  /** Follows one pointer until it is released. A press that does not move is a click. */
  const follow = (
    start: PointerEvent,
    onMove: (event: PointerEvent) => void,
    onClick?: () => void,
    onCancel?: () => void,
  ) => {
    let moving = false;
    const move = (event: PointerEvent) => {
      if (event.pointerId !== start.pointerId) return;
      if (!moving) {
        if (Math.hypot(event.clientX - start.clientX, event.clientY - start.clientY) < CLICK_DISTANCE) return;
        moving = true;
        host.startMoving();
      }
      onMove(event);
    };
    const end = (event: PointerEvent) => {
      if (event.pointerId !== start.pointerId) return;
      stop();
      if (event.type === 'pointercancel') onCancel?.();
      else if (!moving) onClick?.();
    };
    const stop = () => {
      removeEventListener('pointermove', move);
      removeEventListener('pointerup', end);
      removeEventListener('pointercancel', end);
      stopFollowing = undefined;
      if (moving) host.endMoving();
    };
    stopFollowing = stop;
    addEventListener('pointermove', move);
    addEventListener('pointerup', end);
    addEventListener('pointercancel', end);
  };

  /** Two fingers: spread to zoom, move together to travel. */
  const fingers = new Map<number, { x: number; y: number }>();
  const readFingers = () => {
    const [a, b] = [...fingers.values()];
    if (!a || !b) return undefined;
    return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, spread: Math.max(1, Math.hypot(a.x - b.x, a.y - b.y)) };
  };
  let pinch: { x: number; y: number; spread: number; distance: number; target: Vec3 } | undefined;
  const trackFinger = (event: PointerEvent) => {
    if (!fingers.has(event.pointerId)) return;
    fingers.set(event.pointerId, { x: event.clientX, y: event.clientY });
    const now = readFingers();
    if (!pinch || !now) return;
    scene.camera.distance = clamp((pinch.distance * pinch.spread) / now.spread, NEAREST_CAMERA, FARTHEST_CAMERA);
    const { right, up } = view();
    const perPixel = (2 * scene.camera.distance) / canvas.clientHeight;
    cameraMoved(
      add(
        pinch.target,
        add(scale(right, (pinch.x - now.x) * perPixel), scale(up, (now.y - pinch.y) * perPixel)),
      ),
    );
  };
  const liftFinger = (event: PointerEvent) => {
    if (!fingers.delete(event.pointerId) || !pinch) return;
    pinch = undefined;
    host.endMoving();
  };
  addEventListener('pointermove', trackFinger);
  addEventListener('pointerup', liftFinger);
  addEventListener('pointercancel', liftFinger);

  const floorPoint = ({ origin, dir }: Ray): Vec3 => add(origin, scale(dir, -origin[1] / dir[1]));

  const isOnSun = (dir: Vec3) => {
    const { lightDir, discRadius } = host.getMood();
    return dot(dir, normalize(lightDir)) > Math.cos(Math.atan(discRadius) * 1.2);
  };

  canvas.addEventListener('pointerdown', (event) => {
    if (event.button !== 0 || isLocked()) return;
    if (event.pointerType === 'touch') {
      fingers.set(event.pointerId, { x: event.clientX, y: event.clientY });
      const start = fingers.size === 2 && readFingers();
      if (start) {
        stopFollowing?.();
        pinch = { ...start, distance: scene.camera.distance, target: scene.camera.target };
        host.startMoving();
      }
      if (fingers.size > 1) return;
    }
    const ray = rayAt(event.clientX, event.clientY);
    const object = pickObject(ray, scene.objects);

    if (object) {
      select(object);
      const base = toPage([object.center[0], object.center[1] - object.size, object.center[2]]);
      const offsetX = base.x - event.clientX;
      const offsetY = base.y - event.clientY;
      follow(event, (move) => slideTo(object, move.clientX + offsetX, move.clientY + offsetY));
    } else if (isOnSun(ray.dir)) {
      follow(event, (move) => {
        const [x, y, z] = rayAt(move.clientX, move.clientY).dir;
        host.setLightDir(normalize([x, Math.max(0.02, y), z]));
      });
    } else {
      const { yaw, pitch } = scene.camera;
      follow(
        event,
        (move) => {
          const turn = 3 / canvas.clientHeight; // radians per pixel
          scene.camera.yaw = yaw - (move.clientX - event.clientX) * turn;
          scene.camera.pitch = pitch + (move.clientY - event.clientY) * turn;
          cameraTurned();
        },
        () => {
          if (scene.floor !== null && isOnFloor(ray)) selectFloor(floorPoint(ray));
          else select(undefined);
        },
      );
    }
  });

  canvas.addEventListener('pointermove', (event) => {
    if (event.buttons) return;
    if (isLocked()) {
      canvas.style.cursor = '';
      return;
    }
    const ray = rayAt(event.clientX, event.clientY);
    canvas.style.cursor = pickObject(ray, scene.objects) || isOnSun(ray.dir) ? 'grab' : 'move';
  });

  let wheelTimer = 0;
  canvas.addEventListener(
    'wheel',
    (event) => {
      event.preventDefault();
      if (isLocked()) return;
      if (wheelTimer) clearTimeout(wheelTimer);
      else host.startMoving();
      wheelTimer = setTimeout(() => {
        wheelTimer = 0;
        host.endMoving();
      }, 250);
      const distance = scene.camera.distance * Math.exp(event.deltaY * 0.001);
      scene.camera.distance = clamp(distance, NEAREST_CAMERA, FARTHEST_CAMERA);
      cameraTurned();
    },
    { passive: false },
  );

  lift.addEventListener('pointerdown', (event) => {
    const object = selected;
    if (event.button !== 0 || !object) return;
    const [x, y, z] = object.center;
    const perPixel = pixelSize(toPage(object.center).depth);
    follow(event, (move) => {
      place(object, x, y + (event.clientY - move.clientY) * perPixel, z);
      changed();
    });
  });

  const resize = (factor: number) => {
    if (!selected) return;
    const bottom = selected.center[1] - selected.size;
    selected.size = Math.min(MAX_SIZE, Math.max(MIN_SIZE, selected.size * factor));
    place(selected, selected.center[0], bottom + selected.size, selected.center[2]);
    changed();
  };

  const trayButtons = new Map<ObjectMaterial, HTMLButtonElement>();
  const setTrayShape = (shape: Shape) => {
    trayShape = shape;
    for (const button of shapeButtons) button.setAttribute('aria-pressed', String(button.dataset.shape === shape));
    for (const [material, button] of trayButtons) {
      const name = `${MATERIAL_NAMES[material]} ${shape}`;
      button.title = `${name}: drag it into the picture`;
      button.setAttribute('aria-label', `Add ${name.toLowerCase()}`);
      button.querySelector('img')!.src = thumbnail(shape, material);
    }
  };
  for (const material of MATERIALS) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'lens';
    const image = document.createElement('img');
    image.alt = '';
    image.draggable = false;
    button.append(image);

    const addInMiddle = () => {
      const object = create(trayShape, material);
      if (!object) return;
      select(object);
      changed();
    };
    button.addEventListener('pointerdown', (event) => {
      if (event.button !== 0) return;
      let object: SceneObject | undefined;
      let isFull = false;
      follow(
        event,
        (move) => {
          // A sideways finger is about to scroll the tray.
          const isSideways = Math.abs(move.clientX - event.clientX) > Math.abs(move.clientY - event.clientY);
          if (!object && move.pointerType === 'touch' && isSideways) return;
          if (!object && !isFull) {
            object = create(trayShape, material);
            isFull = !object;
            select(object);
          }
          if (object) slideTo(object, move.clientX, move.clientY + 24);
        },
        addInMiddle,
        // The finger is scrolling the tray after all.
        () => object && remove(object),
      );
    });
    // Pointers are handled above. A click without a pointer comes from the keyboard.
    button.addEventListener('click', (event) => {
      if (event.detail === 0) addInMiddle();
    });
    trayButtons.set(material, button);
    tray.append(button);
  }
  for (const button of shapeButtons) {
    button.addEventListener('click', () => setTrayShape(button.dataset.shape === 'cube' ? 'cube' : 'sphere'));
  }
  setTrayShape(trayShape);
  floorButton.addEventListener('click', () => setFloor(scene.floor === null ? floorMaterial : null));

  const materials = element<HTMLElement>('#object-menu .materials');
  for (const material of MATERIALS) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'lens';
    button.title = MATERIAL_NAMES[material];
    button.setAttribute('aria-label', `Change to ${MATERIAL_NAMES[material].toLowerCase()}`);
    const image = document.createElement('img');
    image.alt = '';
    image.draggable = false;
    button.append(image);
    button.addEventListener('click', () => {
      if (selected) {
        selected.material = material;
        changed();
      } else if (floorSpot) {
        setFloor(material);
      }
    });
    materialButtons.set(material, button);
    materials.append(button);
  }
  element('#smaller').addEventListener('click', () => resize(1 / SIZE_STEP));
  element('#larger').addEventListener('click', () => resize(SIZE_STEP));
  element('#remove').addEventListener('click', () => {
    if (selected) remove(selected);
    else setFloor(null);
  });

  // Flying: W A S D along the view, Q and E down and up, for as long as a key is held.
  const flyKeys: Record<string, Vec3> = {
    KeyW: [0, 0, 1],
    KeyS: [0, 0, -1],
    KeyA: [-1, 0, 0],
    KeyD: [1, 0, 0],
    KeyQ: [0, -1, 0],
    KeyE: [0, 1, 0],
  };
  const held = new Set<string>();
  let lastFlight = 0;
  const fly = (now: number) => {
    if (held.size === 0) {
      host.endMoving();
      return;
    }
    const seconds = Math.min(0.1, (now - lastFlight) / 1000);
    lastFlight = now;
    let step: Vec3 = [0, 0, 0];
    for (const code of held) step = add(step, flyKeys[code]!);
    const { right, forward } = view();
    const along = add(scale(normalize(right), step[0]), scale(forward, step[2]));
    cameraMoved(add(scene.camera.target, scale(add(along, [0, step[1], 0]), FLY_SPEED * seconds)));
    requestAnimationFrame(fly);
  };
  addEventListener('keydown', (event) => {
    if (isLocked() || !(event.code in flyKeys) || event.ctrlKey || event.metaKey || event.altKey) return;
    const isFlying = held.size > 0;
    held.add(event.code);
    if (isFlying) return;
    lastFlight = performance.now();
    host.startMoving();
    requestAnimationFrame(fly);
  });
  addEventListener('keyup', (event) => held.delete(event.code));
  addEventListener('blur', () => held.clear());

  resetView.addEventListener('click', () => {
    scene.camera = { ...host.getHomeCamera() };
    changed();
    resetView.hidden = true;
  });

  addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && floorSpot) select(undefined);
    if (!selected || event.ctrlKey || event.metaKey || event.altKey) return;
    // Arrows follow the camera, snapped to the nearest side of the board.
    const quarter = Math.round(scene.camera.yaw / (Math.PI / 2)) * (Math.PI / 2);
    const right: Vec3 = [Math.cos(quarter) * KEY_STEP, 0, -Math.sin(quarter) * KEY_STEP];
    const away: Vec3 = [-Math.sin(quarter) * KEY_STEP, 0, -Math.cos(quarter) * KEY_STEP];
    const steps: Record<string, Vec3> = {
      ArrowRight: right,
      ArrowLeft: scale(right, -1),
      ArrowUp: away,
      ArrowDown: scale(away, -1),
      PageUp: [0, KEY_STEP, 0],
      PageDown: [0, -KEY_STEP, 0],
    };
    const step = steps[event.key];
    if (step) {
      place(selected, ...add(selected.center, step));
      changed();
    } else if (event.key === 'Delete' || event.key === 'Backspace') {
      remove(selected);
    } else if (event.key === 'Escape') {
      select(undefined);
    } else {
      return;
    }
    event.preventDefault();
  });

  layout();
  return {
    layout,
    deselect: () => select(undefined),
    sceneReplaced: () => {
      select(undefined);
      resetView.hidden = true;
      if (scene.floor) floorMaterial = scene.floor;
    },
    keepAboveGround: () => {
      const wasHidden = resetView.hidden;
      const before = scene.camera.target;
      keepAboveGround();
      resetView.hidden = wasHidden && before === scene.camera.target;
    },
  };
}
