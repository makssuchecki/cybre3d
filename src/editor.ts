import type { Brush } from './brush';
import type { Mood } from './moods';
import {
  add,
  BAR_POINT,
  BASIC_SHAPES,
  canBeColored,
  dot,
  FLOOR_SIZES,
  findNearest,
  floorReach,
  isOnFloor,
  isTouching,
  lowestHeight,
  MATERIALS,
  MAX_OBJECTS,
  modelsOf,
  MOTIONS,
  normalize,
  pickObject,
  project,
  rayThrough,
  reachDown,
  scale,
  tipsOf,
  viewFrom,
  WATER_LEVEL,
  type Camera,
  type CameraView,
  type Motion,
  type ObjectMaterial,
  type Ray,
  type Scene,
  type SceneObject,
  type Shape,
  type Vec3,
} from './scene';
import { MAX_MODELS, type Model } from './model';
import { drawShape, forgetShape, keepShape, readShelf, type OwnShape } from './shelf';
import { thumbnail } from './thumbnails';

const MATERIAL_NAMES: Record<ObjectMaterial, string> = {
  chrome: 'Chrome',
  gold: 'Gold',
  glass: 'Glass',
  red: 'Plastic',
  checker: 'Checkerboard',
  marble: 'Marble',
  wood: 'Wood',
  alien: 'Alien',
  lava: 'Lava',
};

const SHAPE_NAMES: Record<Shape, string> = {
  sphere: 'sphere',
  cube: 'cube',
  bar: 'bar',
  cylinder: 'cylinder',
  cone: 'cone',
  pyramid: 'pyramid',
  gem: 'gem',
  ring: 'ring',
  model: 'model',
};
/** What the buttons show, drawn on 24 by 24. */
const SHAPE_ICONS: Record<Shape, string> = {
  sphere: 'M12 3a9 9 0 1 0 .01 0z',
  cube: 'M12 2 21 7v10l-9 5-9-5V7zM5.2 8.2 12 12l6.8-3.8M12 12v8',
  bar: 'M3 21l1.5-6L15 4.500 21 3l-1.500 6L9 19.500z',
  cylinder: 'M4 6.500a8 3.500 0 0 1 16 0v11a8 3.500 0 0 1-16 0zM4 6.500a8 3.500 0 0 0 16 0',
  cone: 'M12 2 20 18.500a8 3.500 0 0 1-16 0z',
  pyramid: 'M12 3 22 17l-8 5L2 17zM12 3l2 19',
  gem: 'M12 2 21 12 12 22 3 12zM3 12l7 2.500L21 12M12 2l-2 12.500L12 22',
  ring: 'M12 2a10 10 0 1 0 .01 0zM12 8a4 4 0 1 1-.01 0z',
  model: '',
};
/** The colour that the picker starts with for a material that still has its own. */
const OWN_COLORS: Partial<Record<ObjectMaterial, string>> = {
  chrome: '#f0f2fa',
  gold: '#ffbd47',
  glass: '#e6fcf7',
  red: '#ff291a',
};

const MOTION_NAMES: Record<Motion, string> = {
  still: 'It stands still.',
  spin: 'It spins.',
  float: 'It floats up and down.',
  circle: 'It circles around the middle.',
};

/** As in Blender, where Z points up and Y away from the viewer. */
const AXES: Record<string, Vec3> = { x: [1, 0, 0], y: [0, 0, -1], z: [0, 1, 0] };
const AXIS_REACH = 40; // how far the line that shows an axis goes

const CLICK_DISTANCE = 5; // pixels a pointer may move and still count as a click
const TAP_DISTANCE = 12; // the same for a finger
const FINGER_REACH = 16; // pixels a finger may miss an object by
const SNAP_DISTANCE = 14; // pixels from which the tip of a bar jumps to another tip
const QUARTER = Math.PI / 2;
const TURN_STEP = Math.PI / 12;
const NEAREST_DRAG = 2;
const FARTHEST_DRAG = 60;
const MIN_SIZE = 0.15;
const MAX_SIZE = 2.5;
const MIN_THICKNESS = 0.05; // of a bar
const SIZE_STEP = 1.15;
const KEY_STEP = 0.25;
const NEAREST_CAMERA = 1.5;
const FARTHEST_CAMERA = 40;
const FLY_SPEED = 6; // world units per second
/** The camera stays this far above the water and the mountains. */
const WATER_CLEARANCE = 0.4;
const LAND_CLEARANCE = 1.2;
/** The camera target stays inside this area, so nobody gets lost at sea. */
const WORLD = { minX: -50, maxX: 50, maxY: 30, minZ: -100, maxZ: 25 };

const clamp = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value));

interface Snapshot {
  object: SceneObject;
  before: SceneObject;
}

type TransformKind = 'move' | 'turn' | 'scale';
/** An object that follows the mouse until it is dropped. */
interface Transform {
  kind: TransformKind;
  object: SceneObject;
  /** The object and everything joined to it, as they were. */
  before: SceneObject;
  family: Snapshot[];
  start: { x: number; y: number };
  last: { x: number; y: number };
  /** Started by dragging, so it ends with the mouse button. */
  isDrag: boolean;
  /** Moves along this axis only, or with exclude along the other two. */
  lock: { axis: string; exclude: boolean } | undefined;
  /** An exact amount, while it is being typed. */
  typed: string;
}

export interface EditorHost {
  canvas: HTMLCanvasElement;
  scene: Scene;
  /** Where Reset view goes back to. */
  getHomeCamera(): Camera;
  getMood(): Mood;
  setLightDir(dir: Vec3): void;
  /** Call after every change to the scene. */
  sceneChanged(): void;
  /** Call before a change that takes a while and can be cancelled. */
  beforeTransform(): void;
  /** Between start and end the picture is rendered small, to follow the hand. */
  startMoving(): void;
  endMoving(): void;
  groundHeight(x: number, z: number): number;
  /** Call when an object got another motion, to show it. */
  motionChanged(): void;
  /** Takes over the pointer while it is open. */
  brush: Brush;
  say(message: string): void;
}

const element = <T extends Element>(selector: string) => document.querySelector<T>(selector)!;

export interface Editor {
  layout(): void;
  keepAboveGround(): void;
  deselect(): void;
  /** Puts a model from a file into the scene. */
  addModel(model: Model): void;
  /** Call after replacing the whole scene. */
  sceneReplaced(): void;
}

/** Everything is edited in the picture itself: grab an object, the sun, or the view around them. */
export function createEditor(host: EditorHost): Editor {
  const { canvas, scene } = host;
  /** While a picture is being made, the scene waits. */
  const isLocked = () =>
    document.body.dataset.studio !== undefined || document.querySelector('dialog[open]') !== null;
  const overlay = element<SVGSVGElement>('#selection');
  const outlines = document.querySelectorAll<SVGCircleElement>('#selection .outline');
  const stem = element<SVGLineElement>('#selection .stem');
  const lift = element<SVGGElement>('#selection .lift');
  const resetView = element<HTMLButtonElement>('#reset-view');
  const menu = element<HTMLElement>('#object-menu');
  const materialButtons = new Map<ObjectMaterial, HTMLButtonElement>();

  const tips = [...document.querySelectorAll<SVGGElement>('#selection .tip')];
  const axis = element<SVGLineElement>('#selection .axis');
  const colorInput = element<HTMLInputElement>('#color');
  const shapeButtons = new Map<Shape, HTMLButtonElement>();
  const floorButton = element<HTMLButtonElement>('#floor');
  const smaller = element<HTMLButtonElement>('#smaller');
  const larger = element<HTMLButtonElement>('#larger');

  let selected: SceneObject | undefined;
  /** Where the floor was clicked, while it is selected. */
  let floorSpot: Vec3 | undefined;
  let trayShape: Shape | OwnShape = 'sphere';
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
      const source = thumbnail(shape === 'model' ? 'sphere' : shape, each);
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
    document.body.toggleAttribute('data-selected', visible);
    menu.classList.toggle('for-floor', !selected);
    smaller.title = selected ? 'Smaller (S: scale with the mouse)' : 'Smaller floor';
    larger.title = selected ? 'Larger' : 'Larger floor, up to the horizon';
    if (!center || !visible) return;
    if (!selected) {
      placeMenu(center.x, center.y, 0, 'cube', scene.floor ?? floorMaterial);
      return;
    }

    const isBar = selected.shape === 'bar';
    const isRound = selected.shape === 'sphere' || selected.shape === 'ring' || selected.shape === 'gem';
    let radius = (selected.size * (isRound ? 1 : 1.5)) / pixelSize(center.depth) + 6;
    let top = center.y - radius;
    overlay.classList.toggle('for-bar', isBar);
    if (isBar) {
      const [a, b] = tipsOf(selected).map(toPage) as [ReturnType<typeof toPage>, ReturnType<typeof toPage>];
      tips[0]!.setAttribute('transform', `translate(${a.x} ${a.y})`);
      tips[1]!.setAttribute('transform', `translate(${b.x} ${b.y})`);
      axis.setAttribute('x1', String(a.x));
      axis.setAttribute('y1', String(a.y));
      axis.setAttribute('x2', String(b.x));
      axis.setAttribute('y2', String(b.y));
      top = Math.min(a.y, b.y, top);
      radius = Math.max(radius, Math.abs(a.x - b.x) / 2 + 20);
    }
    for (const outline of outlines) {
      outline.setAttribute('cx', String(center.x));
      outline.setAttribute('cy', String(center.y));
      outline.setAttribute('r', String(radius));
    }
    const knob = Math.max(16, top - 36);
    stem.setAttribute('x1', String(center.x));
    stem.setAttribute('x2', String(center.x));
    stem.setAttribute('y1', String(top));
    stem.setAttribute('y2', String(knob));
    lift.setAttribute('transform', `translate(${center.x} ${knob})`);
    element('#motion').setAttribute('aria-pressed', String(selected.motion !== 'still'));
    element('#cut').setAttribute('aria-pressed', String(selected.cut));
    element('#join').setAttribute('aria-pressed', String(selected.group !== null));
    colorInput.parentElement!.hidden = !canBeColored(selected.material);
    colorInput.value = selected.color ?? OWN_COLORS[selected.material] ?? '#ffffff';
    colorInput.parentElement!.style.setProperty('--picked', colorInput.value);
    placeMenu(center.x, center.y, radius, selected.shape, selected.material);
  };

  let wasExplained = false;
  const select = (object: SceneObject | undefined) => {
    selected = object;
    floorSpot = undefined;
    layout();
    if (!object || wasExplained) return;
    wasExplained = true;
    host.say(
      matchMedia('(pointer: coarse)').matches
        ? 'Drag it to move it. Its tools are below, swipe them for more.'
        : 'Drag it to move it. Press X, Y or Z meanwhile to stay on one axis.',
    );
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

  // Joined objects

  const familyOf = (object: SceneObject): SceneObject[] =>
    object.group === null ? [object] : scene.objects.filter(({ group }) => group === object.group);
  const remember = (objects: SceneObject[]): Snapshot[] => objects.map((object) => ({ object, before: { ...object } }));
  /** Lifts them together until none is too low. Joined ones that cut may sink into the floor. */
  const settle = (objects: SceneObject[]) => {
    const bodies = objects.filter(({ cut }) => !cut);
    const missing = (bodies.length > 0 ? bodies : objects).map((each) => lowestHeight(each, scene.floor) - each.center[1]);
    const lift = Math.max(0, ...missing);
    if (lift > 0) for (const each of objects) each.center = add(each.center, [0, lift, 0]);
  };
  const moveFamily = (family: Snapshot[], step: Vec3) => {
    for (const { object, before } of family) object.center = add(before.center, step);
    settle(family.map(({ object }) => object));
  };
  const turnFamily = (family: Snapshot[], around: Vec3, angle: number) => {
    const [cos, sin] = [Math.cos(angle), Math.sin(angle)];
    for (const { object, before } of family) {
      const x = before.center[0] - around[0];
      const z = before.center[2] - around[2];
      object.center = [around[0] + cos * x + sin * z, before.center[1], around[2] + cos * z - sin * x];
      object.angle = before.angle + angle;
    }
  };
  /** Keeps the object's lowest point where it is. */
  const scaleFamily = (family: Snapshot[], main: SceneObject, wanted: number) => {
    const low = Math.max(...family.map(({ before }) => (before.shape === 'bar' ? MIN_THICKNESS : MIN_SIZE) / before.size));
    const high = Math.min(...family.map(({ before }) => MAX_SIZE / before.size));
    const factor = clamp(wanted, Math.min(1, low), Math.max(1, high));
    const from: Vec3 = [main.center[0], main.center[1] - reachDown(main), main.center[2]];
    for (const { object, before } of family) {
      object.size = before.size * factor;
      object.halfLength = Math.max(object.size * BAR_POINT, Math.min(50, before.halfLength * factor));
      object.center = add(from, scale(add(before.center, scale(from, -1)), factor));
    }
    settle(family.map(({ object }) => object));
  };
  const freeGroup = () => {
    let group = 1;
    while (scene.objects.some((object) => object.group === group)) group++;
    return group;
  };
  /** Joins an object with everything it touches, or takes a joined one apart. */
  const join = (object: SceneObject) => {
    if (object.group !== null) {
      for (const each of familyOf(object)) each.group = null;
      host.say('Taken apart.');
    } else {
      const family = new Set([object]);
      // Grows while something touches it.
      for (const member of family) {
        for (const other of scene.objects) {
          if (!family.has(other) && isTouching(member, other)) for (const each of familyOf(other)) family.add(each);
        }
      }
      if (family.size === 1) {
        host.say('Nothing to join. Move it into another object first.');
        return;
      }
      const group = freeGroup();
      for (const each of family) each.group = group;
      host.say(`${family.size} objects joined. They move together now.`);
    }
    changed();
  };
  const toggleCut = (object: SceneObject) => {
    object.cut = !object.cut;
    if (!object.cut) settle(familyOf(object));
    const isUsed = scene.objects.some((other) => other !== object && !other.cut && isTouching(object, other));
    if (!object.cut) host.say('It is solid again.');
    else if (isUsed) host.say('It cuts a hole now. Drag the hole to move it.');
    else host.say('It cuts a hole into whatever you move it into.');
    changed();
  };

  const isFull = (count = 1) => {
    if (scene.objects.length + count <= MAX_OBJECTS) return false;
    host.say(`There is no room. A scene holds ${MAX_OBJECTS} objects.`);
    return true;
  };
  const create = (shape: Shape, material: ObjectMaterial, model?: Model): SceneObject | undefined => {
    if (isFull()) return undefined;
    const isBar = shape === 'bar';
    const object: SceneObject = {
      shape,
      material,
      center: [0, 0, 0],
      size: isBar ? 0.15 : 0.5,
      angle: scene.camera.yaw + (isBar ? 0 : shape === 'ring' ? 0.5 : 0.4),
      tilt: isBar ? 0.9 : 0,
      halfLength: 1,
      color: null,
      motion: 'still',
      cut: false,
      group: null,
      ...(model && { model, size: 1 }),
    };
    place(object, 0, 0, 0);
    slideTo(object, canvas.clientWidth / 2, canvas.clientHeight * 0.62);
    scene.objects.push(object);
    return object;
  };
  /** Puts one of the person's own shapes in front of the camera, as it was kept or all in one material. */
  const createOwn = ({ objects, yaw }: OwnShape, material: ObjectMaterial | undefined): SceneObject | undefined => {
    if (isFull(objects.length)) return undefined;
    // A model that the scene already holds is not needed twice.
    const known = modelsOf(scene.objects);
    const sameAs = (model: Model) => known.find(({ data }) => data === model.data) ?? model;
    const group = objects.length > 1 ? freeGroup() : null;
    const copies = objects.map(
      (each): SceneObject => ({
        ...each,
        group,
        ...(each.model && { model: sameAs(each.model) }),
        ...(material && !each.cut && { material, color: null }),
      }),
    );
    if (new Set([...known, ...modelsOf(copies)]).size > MAX_MODELS) {
      host.say(`There is no room. A scene holds ${MAX_MODELS} different models.`);
      return undefined;
    }
    const main = copies[0]!;
    turnFamily(remember(copies), main.center, scene.camera.yaw - yaw);
    const bodies = copies.filter(({ cut }) => !cut);
    const lowest = Math.min(...(bodies.length > 0 ? bodies : copies).map((each) => each.center[1] - reachDown(each)));
    for (const each of copies) each.center = add(each.center, [0, -lowest, 0]);
    settle(copies);
    slideFamily(copies, main, canvas.clientWidth / 2, canvas.clientHeight * 0.62);
    scene.objects.push(...copies);
    return main;
  };
  const createFromTray = (material: ObjectMaterial | undefined) =>
    typeof trayShape === 'string' ? create(trayShape, material ?? 'chrome') : createOwn(trayShape, material);
  /** How much of these objects the camera sees past all the others, from 0 to 1. */
  const visiblePart = (family: SceneObject[], middle: Vec3, reach: number): number => {
    const { position, right, up } = view();
    const [across, upward] = [normalize(right), normalize(up)];
    let seen = 0;
    let all = 0;
    for (let row = -3; row <= 3; row++) {
      for (let column = -3; column <= 3; column++) {
        const point = add(middle, add(scale(across, (column / 3.5) * reach), scale(upward, (row / 3.5) * reach)));
        const ray = { origin: position, dir: normalize(add(point, scale(position, -1))) };
        if (!findNearest(ray, family)) continue;
        all++;
        const nearest = findNearest(ray, scene.objects);
        if (nearest && family.includes(nearest.object)) seen++;
      }
    }
    return all > 0 ? seen / all : 0;
  };
  /**
   * Moves a new object to the nearest place where it touches no other and is in full view.
   * Without such a place it goes where most of it shows, and the answer is false.
   */
  const moveToFreeSpot = (object: SceneObject): boolean => {
    const edge = floorReach(scene.floorSize) - 0.5;
    const isBeyondFloor = ([x, , z]: Vec3) => scene.floor !== null && Math.max(Math.abs(x), Math.abs(z)) > edge;
    // A low camera meets the ground far behind the floor. Then the search starts where the camera looks.
    const { target } = scene.camera;
    const within = (value: number) => Math.max(-edge, Math.min(edge, value));
    const start: Vec3 = isBeyondFloor(object.center) ? [within(target[0]), object.center[1], within(target[2])] : object.center;
    const family = familyOf(object);
    const widthOf = (each: SceneObject) => (each.shape === 'bar' ? each.halfLength : each.size);
    // How wide it is around its centre, with everything joined to it.
    const reach = Math.max(
      ...family.map((each) => Math.hypot(each.center[0] - object.center[0], each.center[2] - object.center[2]) + widthOf(each)),
    );
    const others = scene.objects.filter((other) => !family.includes(other));
    const margin = Math.min(160, canvas.clientWidth / 5);
    const moveTo = (spot: Vec3) => {
      const step = add(spot, scale(object.center, -1));
      for (const each of family) each.center = add(each.center, step);
    };
    let best: { spot: Vec3; score: number } | undefined;
    for (let away = 0; away < 5; away += 0.5) {
      for (let step = 0; step < (away === 0 ? 1 : 16); step++) {
        const angle = scene.camera.yaw + (step * Math.PI) / 8;
        const spot: Vec3 = [start[0] + Math.sin(angle) * away, start[1], start[2] + Math.cos(angle) * away];
        const { x, y, depth } = toPage(spot);
        const isInPicture = depth > 2 && x > margin && x < canvas.clientWidth - margin && y > 0 && y < canvas.clientHeight * 0.78;
        if (isBeyondFloor(spot) || !isInPicture) continue;
        const touches = others.some(
          (other) => Math.hypot(other.center[0] - spot[0], other.center[2] - spot[2]) <= widthOf(other) + reach,
        );
        moveTo(spot);
        const score = visiblePart(family, spot, reach) * (touches ? 0.6 : 1);
        if (!best || score > best.score) best = { spot, score };
        if (score > 0.9) return true;
      }
    }
    moveTo(best?.spot ?? start);
    return false;
  };
  const setFloor = (floor: ObjectMaterial | null) => {
    if (floor) floorMaterial = floor;
    else floorSpot = undefined;
    scene.floor = floor;
    for (const object of scene.objects) settle(familyOf(object)); // up onto the floor
    changed();
  };
  const resizeFloor = (step: 1 | -1) => {
    // The next one up or down, also from a size that a file brought along.
    const reach = floorReach(scene.floorSize);
    const others = FLOOR_SIZES.filter((size) => (floorReach(size) - reach) * step > 0);
    const next = step > 0 ? others[0] : others.at(-1);
    if (next === undefined) return;
    scene.floorSize = next;
    host.say(next === 'endless' ? 'The floor goes on to the horizon.' : `A floor of ${next} by ${next} tiles.`);
    changed();
  };
  const duplicate = (object: SceneObject) => {
    const family = familyOf(object);
    if (isFull(family.length)) return;
    const group = object.group === null ? null : freeGroup();
    const step = scale(normalize(view().right), 2.2 * Math.max(...family.map(({ size }) => size)));
    const copies = family.map((each) => ({ ...each, group, center: add(each.center, step) }));
    settle(copies);
    scene.objects.push(...copies);
    select(copies[family.indexOf(object)]);
    changed();
  };
  const turn = (object: SceneObject) => {
    turnFamily(remember(familyOf(object)), object.center, TURN_STEP);
    changed();
  };
  const nextMotion = (object: SceneObject) => {
    const next = MOTIONS[(MOTIONS.indexOf(object.motion) + 1) % MOTIONS.length]!;
    for (const each of familyOf(object)) each.motion = next;
    changed();
    host.motionChanged();
    host.say(MOTION_NAMES[object.motion]);
  };
  const remove = (object: SceneObject) => {
    const family = familyOf(object);
    scene.objects = scene.objects.filter((each) => !family.includes(each));
    select(undefined);
    changed();
  };

  /** Puts the object's lowest point under a page position, at the height it already has. */
  const slideTo = (object: SceneObject, x: number, y: number) => {
    const ray = rayAt(x, y);
    const distance = (object.center[1] - reachDown(object) - ray.origin[1]) / ray.dir[1];
    if (!(distance > NEAREST_DRAG && distance < FARTHEST_DRAG)) return; // above the horizon, too close or too far
    const point = add(ray.origin, scale(ray.dir, distance));
    place(object, point[0], object.center[1], point[2]);
  };

  /** The same for an object and all that is joined to it. */
  const slideFamily = (family: SceneObject[], main: SceneObject, x: number, y: number) => {
    const before = remember(family);
    const from = main.center;
    slideTo(main, x, y);
    moveFamily(before, add(main.center, scale(from, -1)));
  };

  // Moving, turning and scaling with the keyboard, as in Blender

  let transform: Transform | undefined;
  let mouse = { x: innerWidth / 2, y: innerHeight / 2 };
  const axisLines = [...document.querySelectorAll<SVGGElement>('#axes g')];

  const lockedAxes = (): string[] => {
    const lock = transform?.lock;
    if (!lock) return [];
    return lock.exclude ? Object.keys(AXES).filter((axis) => axis !== lock.axis) : [lock.axis];
  };
  const showAxes = () => {
    const names = lockedAxes();
    const center = transform?.object.center ?? [0, 0, 0];
    axisLines.forEach((group, i) => {
      const name = names[i];
      group.toggleAttribute('hidden', !name);
      if (!name) return;
      const axis = AXES[name]!;
      // Only the part in front of the camera can be drawn.
      const depth = toPage(center).depth;
      const slope = dot(axis, view().forward);
      const toCamera = (0.1 - depth) / slope;
      const from = slope > 0 ? Math.max(-AXIS_REACH, toCamera) : -AXIS_REACH;
      const to = slope < 0 ? Math.min(AXIS_REACH, toCamera) : AXIS_REACH;
      const a = toPage(add(center, scale(axis, from)));
      const b = toPage(add(center, scale(axis, to)));
      for (const line of group.querySelectorAll('line')) {
        line.setAttribute('x1', String(a.x));
        line.setAttribute('y1', String(a.y));
        line.setAttribute('x2', String(b.x));
        line.setAttribute('y2', String(b.y));
      }
      const spot = toPage(add(center, scale(axis, 1.6 * (transform?.object.size ?? 1) + 0.4)));
      const label = group.querySelector('text')!;
      label.textContent = name.toUpperCase();
      label.setAttribute('x', String(spot.x + 10));
      label.setAttribute('y', String(spot.y - 10));
    });
  };
  const describeTransform = () => {
    if (!transform) return;
    const { kind, typed, lock, isDrag } = transform;
    if (isDrag && !lock) return;
    const what = { move: 'Moving', turn: 'Turning', scale: 'Scaling' }[kind];
    const names = lockedAxes().map((name) => name.toUpperCase());
    const along = names.length > 0 && kind !== 'scale' ? ` ${kind === 'move' ? 'along' : 'around'} ${names.join(' and ')}` : '';
    const amount = typed ? `: ${typed}` : '';
    const end = isDrag ? 'Let go to place it.' : 'Click to place it, Esc to cancel.';
    host.say(`${what}${along}${amount}. ${end}`);
  };

  /** How far the mouse has gone along the locked axis or plane, in the world. */
  const lockedMove = ({ before, start, last, lock, typed }: Transform): Vec3 | undefined => {
    const axis = AXES[lock?.axis ?? 'x']!;
    const amount = Number.parseFloat(typed);
    if (typed) return Number.isFinite(amount) && !lock?.exclude ? scale(axis, amount) : [0, 0, 0];
    const from = rayAt(start.x, start.y);
    const to = rayAt(last.x, last.y);
    if (lock?.exclude) {
      const onPlane = ({ origin, dir }: Ray): Vec3 | undefined => {
        const distance = dot(add(before.center, scale(origin, -1)), axis) / dot(dir, axis);
        return distance > 0 && distance < FARTHEST_DRAG ? add(origin, scale(dir, distance)) : undefined;
      };
      const a = onPlane(from);
      const b = onPlane(to);
      return a && b && add(b, scale(a, -1));
    }
    /** The place on the axis that is nearest to the ray. */
    const onAxis = ({ origin, dir }: Ray): number | undefined => {
      const along = dot(dir, axis);
      const apart = 1 - along * along;
      if (apart < 1e-3) return undefined; // looking along the axis
      const gap = add(origin, scale(before.center, -1));
      return (dot(gap, axis) - along * dot(gap, dir)) / apart;
    };
    const a = onAxis({ ...from, dir: normalize(from.dir) });
    const b = onAxis({ ...to, dir: normalize(to.dir) });
    if (a === undefined || b === undefined) return undefined;
    return scale(axis, clamp(b - a, -FARTHEST_DRAG, FARTHEST_DRAG));
  };

  const applyTransform = () => {
    if (!transform) return;
    const { kind, object, before, family, start, last, lock, typed } = transform;
    const center = toPage(before.center);
    const amount = typed ? Number.parseFloat(typed) : Number.NaN;
    if (kind === 'move') {
      if (lock || typed) {
        const step = lockedMove(transform);
        if (step) moveFamily(family, step);
      } else {
        const base = toPage([before.center[0], before.center[1] - reachDown(before), before.center[2]]);
        Object.assign(object, { center: before.center });
        slideTo(object, last.x + base.x - start.x, last.y + base.y - start.y);
        moveFamily(family, add(object.center, scale(before.center, -1)));
      }
    } else if (kind === 'turn') {
      const angleOf = (point: { x: number; y: number }) => Math.atan2(point.y - center.y, point.x - center.x);
      let change = angleOf(start) - angleOf(last);
      if (typed) change = Number.isFinite(amount) ? (amount * Math.PI) / 180 : 0;
      const isLeaning = lock !== undefined && lock.axis !== 'z' && !lock.exclude;
      if (isLeaning && family.length > 1) {
        host.say('Joined objects only turn around Z. Take them apart to lean one of them.');
        return;
      }
      // From behind, leaning goes the other way round.
      const side = Math.sign(Math.cos(scene.camera.yaw - before.angle)) || 1;
      object.tilt = isLeaning ? before.tilt + change * (typed ? 1 : side) : before.tilt;
      turnFamily(family, before.center, isLeaning ? 0 : change);
      settle(family.map((each) => each.object));
    } else {
      const reach = (point: { x: number; y: number }) => Math.max(8, Math.hypot(point.x - center.x, point.y - center.y));
      let factor = reach(last) / reach(start);
      if (typed) factor = Number.isFinite(amount) && amount > 0 ? amount : 1;
      scaleFamily(family, before, factor);
    }
    changed();
    showAxes();
  };

  const startTransform = (kind: TransformKind, object: SceneObject, start: { x: number; y: number }, isDrag: boolean) => {
    host.beforeTransform();
    const family = remember(familyOf(object));
    transform = { kind, object, before: { ...object }, family, start, last: start, isDrag, lock: undefined, typed: '' };
    if (!isDrag) host.startMoving();
    document.body.dataset.transform = '';
    describeTransform();
  };
  const endTransform = (keep: boolean) => {
    if (!transform) return;
    const { family, isDrag, lock } = transform;
    transform = undefined;
    delete document.body.dataset.transform;
    if (!isDrag) host.endMoving();
    if (!keep) for (const { object, before } of family) Object.assign(object, before);
    if (!isDrag || lock || !keep) host.say(keep ? 'Placed.' : 'Back where it was.');
    showAxes();
    changed();
  };

  addEventListener('pointermove', (event) => {
    mouse = { x: event.clientX, y: event.clientY };
    if (!transform || transform.isDrag) return;
    transform.last = mouse;
    applyTransform();
  });
  // While an object follows the mouse, every click is about that object.
  addEventListener(
    'pointerdown',
    (event) => {
      if (!transform || transform.isDrag) return;
      event.preventDefault();
      event.stopPropagation();
      endTransform(event.button !== 2);
    },
    true,
  );
  // Runs before all other shortcuts, so X can never remove an object that is being moved.
  addEventListener(
    'keydown',
    (event) => {
      if (!transform || event.ctrlKey || event.metaKey || event.altKey) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      const key = event.key.toLowerCase();
      if (key in AXES) {
        if (event.repeat) return;
        const { lock } = transform;
        // The same key again sets it free.
        const isSame = lock?.axis === key && lock.exclude === event.shiftKey;
        transform.lock = isSame ? undefined : { axis: key, exclude: event.shiftKey };
      } else if (/^[0-9.-]$/.test(key)) {
        transform.typed = (transform.typed + key).slice(0, 8);
        // A number needs to know where to go.
        if (transform.kind === 'move') transform.lock ??= { axis: 'x', exclude: false };
      } else if (key === 'backspace') {
        transform.typed = transform.typed.slice(0, -1);
      } else if (key === 'enter' || key === ' ') {
        endTransform(true);
        return;
      } else if (key === 'escape') {
        endTransform(false);
        return;
      } else {
        return;
      }
      applyTransform();
      describeTransform();
    },
    true,
  );
  addEventListener('blur', () => endTransform(true));

  /** Moves one tip of a bar to a page position. The other tip stays where it is. */
  const dragTip = (bar: SceneObject, index: number, x: number, y: number) => {
    const ends = tipsOf(bar);
    const fixed = ends[1 - index]!;
    let tip: Vec3 | undefined;
    for (const other of scene.objects) {
      if (other === bar || other.shape !== 'bar') continue;
      tip ??= tipsOf(other).find((each) => {
        const spot = toPage(each);
        return spot.depth > 0 && Math.hypot(spot.x - x, spot.y - y) < SNAP_DISTANCE;
      });
    }
    if (!tip) {
      // Moves in an upright plane that faces the camera, or flat when seen from above.
      const { yaw, pitch } = scene.camera;
      const facing: Vec3 = Math.abs(pitch) > 1 ? [0, 1, 0] : [Math.sin(yaw), 0, Math.cos(yaw)];
      const ray = rayAt(x, y);
      const distance = dot(add(ends[index]!, scale(ray.origin, -1)), facing) / dot(ray.dir, facing);
      if (!(distance > 0.5 && distance < FARTHEST_DRAG)) return;
      tip = add(ray.origin, scale(ray.dir, distance));
      const lowest = scene.floor === null ? WATER_LEVEL : bar.size * 0.6;
      tip = [tip[0], Math.max(lowest, tip[1]), tip[2]];
    }
    const [from, to] = index === 0 ? [tip, fixed] : [fixed, tip];
    const along = add(to, scale(from, -1));
    const length = Math.hypot(...along);
    if (length < 2 * BAR_POINT * bar.size) return;
    bar.halfLength = length / 2;
    bar.angle = Math.atan2(-along[2], along[0]);
    bar.tilt = Math.asin(clamp(along[1] / length, -1, 1));
    place(bar, ...scale(add(from, to), 0.5));
    changed();
  };

  type Press = Pick<PointerEvent, 'pointerId' | 'pointerType' | 'clientX' | 'clientY'>;
  let stopFollowing: (() => void) | undefined;
  /** Follows one pointer until it is released. A press that does not move is a click. */
  const follow = (
    start: Press,
    onMove: (event: PointerEvent) => void,
    onClick?: () => void,
    onCancel?: () => void,
    onEnd?: () => void,
  ) => {
    let moving = false;
    const still = start.pointerType === 'touch' ? TAP_DISTANCE : CLICK_DISTANCE;
    const move = (event: PointerEvent) => {
      if (event.pointerId !== start.pointerId) return;
      if (!moving) {
        if (Math.hypot(event.clientX - start.clientX, event.clientY - start.clientY) < still) return;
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
      onEnd?.();
    };
    stopFollowing = stop;
    addEventListener('pointermove', move);
    addEventListener('pointerup', end);
    addEventListener('pointercancel', end);
  };

  /** Turns the camera around its target. */
  const orbit = (start: Press, onClick?: () => void) => {
    const { yaw, pitch } = scene.camera;
    const perPixel = 3 / Math.min(canvas.clientWidth, canvas.clientHeight); // radians
    follow(
      start,
      (move) => {
        scene.camera.yaw = yaw - (move.clientX - start.clientX) * perPixel;
        scene.camera.pitch = pitch + (move.clientY - start.clientY) * perPixel;
        cameraTurned();
      },
      onClick,
    );
  };
  /** Moves the camera so that the target follows the hand, by so many pixels from where it was. */
  const pan = (from: Vec3, x: number, y: number) => {
    const { right, up } = view();
    const perPixel = (2 * scene.camera.distance) / canvas.clientHeight;
    cameraMoved(add(from, add(scale(right, -x * perPixel), scale(up, y * perPixel))));
  };
  const zoomTo = (distance: number) => {
    scene.camera.distance = clamp(distance, NEAREST_CAMERA, FARTHEST_CAMERA);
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
    zoomTo((pinch.distance * pinch.spread) / now.spread);
    pan(pinch.target, now.x - pinch.x, now.y - pinch.y);
  };
  const liftFinger = (event: PointerEvent) => {
    if (!fingers.delete(event.pointerId) || !pinch) return;
    pinch = undefined;
    host.endMoving();
    // The finger that stays goes on looking around.
    const [left] = fingers;
    if (left) orbit({ pointerId: left[0], pointerType: 'touch', clientX: left[1].x, clientY: left[1].y });
  };
  addEventListener('pointermove', trackFinger);
  addEventListener('pointerup', liftFinger);
  addEventListener('pointercancel', liftFinger);

  const floorPoint = ({ origin, dir }: Ray): Vec3 => add(origin, scale(dir, -origin[1] / dir[1]));

  const isOnSun = (dir: Vec3) => {
    const { lightDir, discRadius } = host.getMood();
    return dot(dir, normalize(lightDir)) > Math.cos(Math.atan(discRadius) * 1.2);
  };

  /** A finger may land beside an object and still get it. */
  const pickAt = (x: number, y: number, isTouch: boolean) => {
    const hit = pickObject(rayAt(x, y), scene.objects);
    for (let i = 0; !hit && isTouch && i < 8; i++) {
      const angle = (i * Math.PI) / 4;
      const near = rayAt(x + Math.cos(angle) * FINGER_REACH, y + Math.sin(angle) * FINGER_REACH);
      const object = pickObject(near, scene.objects);
      if (object) return object;
    }
    return hit;
  };

  /** Like Blender: the wheel button turns the view, with Shift it travels, with Ctrl it zooms. */
  const navigate = (event: PointerEvent) => {
    const { target, distance } = scene.camera;
    if (event.button === 2 || event.shiftKey) {
      follow(event, (move) => pan(target, move.clientX - event.clientX, move.clientY - event.clientY));
    } else if (event.ctrlKey || event.metaKey) {
      follow(event, (move) => {
        zoomTo(distance * Math.exp((move.clientY - event.clientY) * 0.006));
        cameraTurned();
      });
    } else {
      orbit(event);
    }
  };

  canvas.addEventListener('pointerdown', (event) => {
    if (isLocked()) return;
    if (event.button === 1 || event.button === 2 || (event.button === 0 && event.altKey)) {
      navigate(event);
      return;
    }
    if (event.button !== 0) return;
    const isTouch = event.pointerType === 'touch';
    if (isTouch) {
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
    if (host.brush.isOpen) {
      if (!host.brush.start(ray, isTouch)) {
        orbit(event);
        return;
      }
      host.startMoving();
      follow(event, (move) => host.brush.move(rayAt(move.clientX, move.clientY)), undefined, undefined, () => {
        host.brush.end();
        host.endMoving();
      });
      return;
    }
    const object = pickAt(event.clientX, event.clientY, isTouch);

    // Objects fill a small screen. There, only the selected one follows the finger, so there is room to look around.
    if (object && (!isTouch || object === selected)) {
      select(object);
      startTransform('move', object, { x: event.clientX, y: event.clientY }, true);
      follow(
        event,
        (move) => {
          if (!transform) return; // cancelled with Esc
          transform.last = { x: move.clientX, y: move.clientY };
          applyTransform();
        },
        undefined,
        undefined,
        () => endTransform(true),
      );
    } else if (!object && isOnSun(ray.dir)) {
      follow(event, (move) => {
        const [x, y, z] = rayAt(move.clientX, move.clientY).dir;
        host.setLightDir(normalize([x, Math.max(0.02, y), z]));
      });
    } else {
      orbit(event, () => {
        if (object) select(object);
        else if (scene.floor !== null && isOnFloor(ray, scene.floorSize)) selectFloor(floorPoint(ray));
        else select(undefined);
      });
    }
  });
  // No scrolling with the wheel button, and no menu on the button that travels.
  addEventListener('mousedown', (event) => {
    if (event.button === 1) event.preventDefault();
  });
  canvas.addEventListener('contextmenu', (event) => event.preventDefault());
  // Safari zooms the whole page with two fingers unless it is told not to.
  document.addEventListener('gesturestart', (event) => event.preventDefault());

  canvas.addEventListener('pointermove', (event) => {
    if (event.buttons || transform) return;
    if (host.brush.isOpen) {
      canvas.style.cursor = 'crosshair';
      host.brush.hover(rayAt(event.clientX, event.clientY));
      return;
    }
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
      const pixels = event.deltaY * (event.deltaMode === WheelEvent.DOM_DELTA_LINE ? 33 : 1);
      // Two fingers on a trackpad arrive as small steps with Ctrl.
      const step = event.ctrlKey ? clamp(pixels, -20, 20) * 0.01 : clamp(pixels, -300, 300) * 0.001;
      zoomTo(scene.camera.distance * Math.exp(step));
      cameraTurned();
    },
    { passive: false },
  );

  lift.addEventListener('pointerdown', (event) => {
    const object = selected;
    if (event.button !== 0 || !object) return;
    const family = remember(familyOf(object));
    const perPixel = pixelSize(toPage(object.center).depth);
    follow(event, (move) => {
      moveFamily(family, [0, (event.clientY - move.clientY) * perPixel, 0]);
      changed();
    });
  });

  tips.forEach((tip, index) => {
    tip.addEventListener('pointerdown', (event) => {
      const bar = selected;
      if (event.button !== 0 || !bar) return;
      const spot = toPage(tipsOf(bar)[index]!);
      const offsetX = spot.x - event.clientX;
      const offsetY = spot.y - event.clientY;
      follow(event, (move) => dragTip(bar, index, move.clientX + offsetX, move.clientY + offsetY));
    });
  });

  const resize = (factor: number) => {
    if (!selected) return;
    if (selected.shape === 'bar' && selected.group === null) {
      const bottom = selected.center[1] - reachDown(selected);
      // Only thicker or thinner. The tips set the length.
      selected.size = clamp(selected.size * factor, MIN_THICKNESS, selected.halfLength / (2 * BAR_POINT));
      place(selected, selected.center[0], bottom + reachDown(selected), selected.center[2]);
    } else {
      scaleFamily(remember(familyOf(selected)), { ...selected }, factor);
    }
    changed();
  };

  const trayButtons = new Map<ObjectMaterial, HTMLButtonElement>();
  const ownButtons = new Map<OwnShape, HTMLButtonElement>();
  const asKept = element<HTMLButtonElement>('#as-kept');
  const forget = element<HTMLButtonElement>('#forget');
  const setTrayShape = (shape: Shape | OwnShape) => {
    trayShape = shape;
    for (const [each, button] of [...shapeButtons, ...ownButtons]) button.setAttribute('aria-pressed', String(each === shape));
    const own = typeof shape === 'string' ? undefined : shape;
    asKept.hidden = forget.hidden = !own;
    delete forget.dataset.sure;
    if (own) {
      asKept.title = `${own.name} as you kept it: drag it into the picture`;
      asKept.setAttribute('aria-label', `Add ${own.name}`);
      asKept.querySelector('canvas')!.getContext('2d')!.clearRect(0, 0, 96, 96);
      drawShape(own, asKept.querySelector('canvas')!);
    }
    for (const [material, button] of trayButtons) {
      const name = `${MATERIAL_NAMES[material]} ${own ? own.name : SHAPE_NAMES[shape as Shape]}`;
      button.title = `${name}: drag it into the picture`;
      button.setAttribute('aria-label', `Add ${name.toLowerCase()}`);
      button.querySelector('img')!.src = thumbnail(own ? 'sphere' : (shape as Shape), material);
    }
  };
  /** A tap on the button adds an object, and dragging takes it into the picture. */
  const addsObjects = (button: HTMLButtonElement, material: ObjectMaterial | undefined) => {
    const addInMiddle = () => {
      const object = createFromTray(material);
      if (!object) return;
      moveToFreeSpot(object);
      select(object);
      changed();
    };
    button.addEventListener('pointerdown', (event) => {
      if (event.button !== 0) return;
      let object: SceneObject | undefined;
      let refused = false;
      follow(
        event,
        (move) => {
          // A sideways finger is about to scroll the tray.
          const isSideways = Math.abs(move.clientX - event.clientX) > Math.abs(move.clientY - event.clientY);
          if (!object && move.pointerType === 'touch' && isSideways) return;
          if (!object && !refused) {
            object = createFromTray(material);
            refused = !object;
            select(object);
            if (object) {
              slideFamily(familyOf(object), object, move.clientX, move.clientY + 24);
              startTransform('move', object, { x: move.clientX, y: move.clientY }, true);
            }
          }
          if (!transform) return;
          transform.last = { x: move.clientX, y: move.clientY };
          applyTransform();
        },
        addInMiddle,
        // The finger is scrolling the tray after all.
        () => object && remove(object),
        () => endTransform(true),
      );
    });
    // Pointers are handled above. A click without a pointer comes from the keyboard.
    button.addEventListener('click', (event) => {
      if (event.detail === 0) addInMiddle();
    });
  };
  for (const material of MATERIALS) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'lens';
    const image = document.createElement('img');
    image.alt = '';
    image.draggable = false;
    button.append(image);
    addsObjects(button, material);
    trayButtons.set(material, button);
    forget.before(button);
  }
  addsObjects(asKept, undefined);
  for (const shape of BASIC_SHAPES) {
    const button = document.createElement('button');
    const icon = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    icon.setAttribute('viewBox', '0 0 24 24');
    icon.setAttribute('aria-hidden', 'true');
    path.setAttribute('d', SHAPE_ICONS[shape]);
    icon.append(path);
    button.type = 'button';
    button.title = `${SHAPE_NAMES[shape][0]!.toUpperCase()}${SHAPE_NAMES[shape].slice(1)}`;
    button.setAttribute('aria-label', button.title);
    button.append(icon);
    button.addEventListener('click', () => setTrayShape(shape));
    shapeButtons.set(shape, button);
    element('#open-draw').before(button);
  }

  // The person's own shapes

  const addOwnButton = (own: OwnShape) => {
    const button = document.createElement('button');
    const picture = document.createElement('canvas');
    picture.width = picture.height = 56;
    button.type = 'button';
    button.title = own.name;
    button.setAttribute('aria-label', own.name);
    button.append(picture);
    button.addEventListener('click', () => setTrayShape(own));
    ownButtons.set(own, button);
    element('#shapes').append(button);
    // One at a time, so many of them never hold up the page.
    setTimeout(() => drawShape(own, picture));
    return button;
  };
  setTrayShape(trayShape);
  readShelf().then(
    (shapes) => shapes.forEach(addOwnButton),
    (error: unknown) => console.warn('This browser keeps no shapes.', error),
  );

  const keepDialog = element<HTMLDialogElement>('#keep-shape');
  const keepName = element<HTMLInputElement>('#shape-name');
  const keepNote = element<HTMLElement>('#keep-note');
  const askToKeep = (object: SceneObject) => {
    keepName.value = object.model && object.group === null ? object.model.name.slice(0, 40) : `Shape ${ownButtons.size + 1}`;
    keepNote.textContent = '';
    keepDialog.showModal();
    if (!matchMedia('(pointer: coarse)').matches) keepName.select();
  };
  element('#keep-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    const name = keepName.value.trim();
    if (!selected || !name) return;
    try {
      const own = await keepShape(name, familyOf(selected), scene);
      const button = addOwnButton(own);
      setTrayShape(own);
      button.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      keepDialog.close();
      host.say(`${name} is in your shapes now.`);
    } catch (error) {
      console.error(error);
      const isFullShelf = error instanceof Error && error.message.startsWith('there is only room');
      keepNote.textContent = isFullShelf ? `${error.message}.` : 'This browser does not let the page keep anything. Is this a private window?';
    }
  });
  forget.addEventListener('click', async () => {
    if (typeof trayShape === 'string') return;
    const own = trayShape;
    // It cannot be undone, so it takes two.
    if (forget.dataset.sure === undefined) {
      forget.dataset.sure = '';
      host.say(`Press it again to remove ${own.name} from your shapes. Your scenes keep it.`);
      return;
    }
    await forgetShape(own.id);
    ownButtons.get(own)?.remove();
    ownButtons.delete(own);
    setTrayShape('sphere');
    host.say(`${own.name} is gone from your shapes.`);
  });
  floorButton.addEventListener('click', () => {
    setFloor(scene.floor === null ? floorMaterial : null);
    if (scene.floor) host.say('Click the floor to change its size and what it is made of.');
  });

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
        selected.color = null;
        changed();
      } else if (floorSpot) {
        setFloor(material);
      }
    });
    materialButtons.set(material, button);
    materials.append(button);
  }
  smaller.addEventListener('click', () => (selected ? resize(1 / SIZE_STEP) : resizeFloor(-1)));
  larger.addEventListener('click', () => (selected ? resize(SIZE_STEP) : resizeFloor(1)));
  element('#turn').addEventListener('click', () => selected && turn(selected));
  element('#motion').addEventListener('click', () => selected && nextMotion(selected));
  element('#cut').addEventListener('click', () => selected && toggleCut(selected));
  element('#join').addEventListener('click', () => selected && join(selected));
  element('#duplicate').addEventListener('click', () => selected && duplicate(selected));
  element('#keep').addEventListener('click', () => selected && askToKeep(selected));
  element('#deselect').addEventListener('click', () => select(undefined));
  colorInput.addEventListener('input', () => {
    if (!selected) return;
    selected.color = colorInput.value;
    changed();
  });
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
    if (selected && event.code === 'KeyS') return; // scales it
    if (isLocked() || !(event.code in flyKeys) || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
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

  /** Views along an axis on the number pad, and a closer look at the selected object, as in Blender. */
  addEventListener('keydown', (event) => {
    if (isLocked() || event.ctrlKey || event.metaKey || event.altKey) return;
    const { camera } = scene;
    if ((event.code === 'KeyF' || event.code === 'NumpadDecimal') && selected) {
      camera.target = selected.center;
      zoomTo(6 * (selected.shape === 'bar' ? selected.halfLength : selected.size));
    } else if (event.code === 'Numpad1') {
      camera.yaw = 0;
      camera.pitch = 0;
    } else if (event.code === 'Numpad3') {
      camera.yaw = QUARTER;
      camera.pitch = 0;
    } else if (event.code === 'Numpad7') {
      camera.pitch = QUARTER;
    } else {
      return;
    }
    event.preventDefault();
    cameraTurned();
  });

  addEventListener('keydown', (event) => {
    if (isLocked()) return;
    if (event.key === 'Escape' && floorSpot) select(undefined);
    if (!selected || event.ctrlKey || event.metaKey || event.altKey) return;
    // Arrows follow the camera, snapped to the nearest side of the board.
    const quarter = Math.round(scene.camera.yaw / QUARTER) * QUARTER;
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
      moveFamily(remember(familyOf(selected)), step);
      changed();
    } else if (event.key === 'Delete' || event.key === 'Backspace' || event.code === 'KeyX') {
      // A key that is still held from placing an object must not remove it.
      if (!event.repeat) remove(selected);
    } else if (event.code === 'KeyG') {
      startTransform('move', selected, mouse, false);
    } else if (event.code === 'KeyR') {
      startTransform('turn', selected, mouse, false);
    } else if (event.code === 'KeyS') {
      startTransform('scale', selected, mouse, false);
    } else if (event.code === 'KeyC') {
      toggleCut(selected);
    } else if (event.code === 'KeyJ') {
      join(selected);
    } else if (event.code === 'KeyK') {
      askToKeep(selected);
    } else if (event.code === 'KeyM') {
      nextMotion(selected);
    } else if (event.code === 'KeyD' && event.shiftKey) {
      duplicate(selected);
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
    addModel(model) {
      if (new Set(modelsOf(scene.objects)).size >= MAX_MODELS) {
        throw new Error(`the scene already has ${MAX_MODELS} models`);
      }
      const object = create('model', 'gold', model);
      if (!object) return;
      // Smaller when there is little room.
      for (const size of [1, 0.75, 0.55]) {
        object.size = size;
        place(object, object.center[0], 0, object.center[2]);
        if (moveToFreeSpot(object)) break;
      }
      select(object);
      changed();
      host.say(`${model.name}, made of ${(model.corners.length / 9).toLocaleString('en')} triangles.`);
    },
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
