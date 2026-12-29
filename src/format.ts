import { MAX_DAB_HEIGHT, MAX_DAB_RADIUS, MAX_DABS, MIN_DAB_RADIUS, type Dab } from './terrain';
import { isSkyId, SKIES } from './skies';
import { MOOD_SCALARS, MOOD_VECTORS, type Mood } from './moods';
import { decodeModel, MAX_MODELS, type Model } from './model';
import {
  BAR_POINT,
  CAMERA_MOTIONS,
  copyScene,
  LANDS,
  LOOKS,
  lowestHeight,
  MATERIALS,
  MAX_OBJECTS,
  modelsOf,
  MOTIONS,
  SHAPES,
  USUAL_FLOOR,
  type FloorSize,
  type Mountains,
  type Scene,
  type SceneObject,
  type Vec3,
} from './scene';

// Scene files, described in docs/format.md. Raise the version when an older
// CYBRE3D could no longer read a new file correctly.
const SCENE_FORMAT = 'cybre3d-scene';
const VERSION = 1;

const PICTURE_START = 'data:image/png;base64,';

type Fields = Record<string, unknown>;

/** Every message is shown to the person who opened the file. */
function fieldsOf(value: unknown, where: string): Fields {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new Error(`${where} is missing`);
  return value as Fields;
}

function numberOf(value: unknown, where: string, low = -1000, high = 1000): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) throw new Error(`${where} is not a number`);
  return Math.min(high, Math.max(low, value));
}

function vectorOf(value: unknown, where: string, low?: number, high?: number): Vec3 {
  if (!Array.isArray(value) || value.length !== 3) throw new Error(`${where} is not a list of three numbers`);
  const [x, y, z] = value.map((part) => numberOf(part, where, low, high));
  return [x!, y!, z!];
}

function choiceOf<T extends string>(value: unknown, choices: readonly T[], where: string): T {
  const choice = choices.find((one) => one === value);
  if (choice === undefined) throw new Error(`${where} is "${String(value).slice(0, 40)}", which this version does not know`);
  return choice;
}

function colorOf(value: unknown, where: string): string | null {
  if (value === null) return null;
  if (typeof value !== 'string' || !/^#[0-9a-f]{6}$/i.test(value)) throw new Error(`${where} is not like #c0ffee`);
  return value;
}

function skyOf(value: unknown): Mood {
  if (typeof value === 'string') {
    if (!isSkyId(value)) throw new Error(`the sky is "${value.slice(0, 40)}", which this version does not know`);
    return SKIES[value].sky;
  }
  const fields = fieldsOf(value, 'the sky');
  const sky: Record<string, number | Vec3> = {};
  for (const key of MOOD_VECTORS) sky[key] = vectorOf(fields[key], `sky ${key}`, -10, 10);
  for (const key of MOOD_SCALARS) sky[key] = numberOf(fields[key], `sky ${key}`, 0, 1000);
  // Values that the renderer divides by, or that must point somewhere.
  if (Math.hypot(...(sky.lightDir as Vec3)) < 1e-3) throw new Error('sky lightDir has no direction');
  for (const key of ['discRadius', 'hazeHeight', 'skyCurve']) sky[key] = Math.max(1e-3, sky[key] as number);
  return sky as unknown as Mood;
}

function mountainsOf(value: unknown): Mountains {
  if (value === null) return null;
  const fields = fieldsOf(value, 'the list of mountains');
  // Only pictures inside the file: opening a scene must never fetch anything.
  if (typeof fields.picture === 'string' && fields.picture.startsWith(PICTURE_START)) {
    return { picture: fields.picture };
  }
  return { seed: Math.round(numberOf(fields.seed, 'the seed of the mountains', 0, 2 ** 31)) };
}

function floorSizeOf(value: unknown): FloorSize {
  if (value === 'endless') return value;
  return 2 * Math.round(numberOf(value, 'the size of the floor', 2, 200) / 2);
}

function shapingOf(value: unknown): Dab[] {
  if (!Array.isArray(value)) throw new Error('the shaping of the land is not a list');
  if (value.length > MAX_DABS) throw new Error(`the land is shaped in more than ${MAX_DABS} places`);
  return value.map((each: unknown, i) => {
    const where = `place ${i + 1} of the shaped land`;
    if (!Array.isArray(each) || each.length !== 4) throw new Error(`${where} needs four numbers`);
    return [
      numberOf(each[0], where, -200, 200),
      numberOf(each[1], where, -200, 200),
      numberOf(each[2], where, MIN_DAB_RADIUS, MAX_DAB_RADIUS),
      numberOf(each[3], where, -MAX_DAB_HEIGHT, MAX_DAB_HEIGHT),
    ];
  });
}

function readModels(value: unknown): Model[] {
  if (!Array.isArray(value)) throw new Error('the list of models is missing');
  if (value.length > MAX_MODELS) throw new Error(`it has more than ${MAX_MODELS} models`);
  return value.map((each) => {
    const { name, data } = fieldsOf(each, 'one of its models');
    if (typeof data !== 'string') throw new Error('one of its models is missing');
    return decodeModel(String(name ?? '').slice(0, 60), data);
  });
}

function objectOf(value: unknown, floor: Scene['floor'], models: Model[], index: number): SceneObject {
  const where = `object ${index + 1}`;
  const fields = fieldsOf(value, where);
  const object: SceneObject = {
    shape: choiceOf(fields.shape, SHAPES, `the shape of ${where}`),
    material: choiceOf(fields.material, MATERIALS, `the material of ${where}`),
    center: vectorOf(fields.center, `the place of ${where}`, -200, 200),
    size: numberOf(fields.size, `the size of ${where}`, 0.02, 10),
    angle: numberOf(fields.angle ?? 0, `the angle of ${where}`),
    tilt: numberOf(fields.tilt ?? 0, `the tilt of ${where}`),
    halfLength: numberOf(fields.halfLength ?? 1, `the length of ${where}`, 0.05, 50),
    color: colorOf(fields.color ?? null, `the colour of ${where}`),
    motion: choiceOf(fields.motion ?? 'still', MOTIONS, `the motion of ${where}`),
    cut: fields.cut === true,
    group: fields.group == null ? null : Math.round(numberOf(fields.group, `the group of ${where}`, 1, 999)),
  };
  if (object.shape === 'model') {
    object.model = models[numberOf(fields.model, `the model of ${where}`)];
    if (!object.model) throw new Error(`the model of ${where} is missing`);
  }
  object.halfLength = Math.max(object.halfLength, object.size * BAR_POINT);
  const [x, y, z] = object.center;
  object.center = [x, Math.max(lowestHeight(object, floor), y), z];
  return object;
}

/** Reads a scene that is already parsed. Throws an Error that says what is wrong with it. */
export function readScene(file: unknown): Scene {
  const fields = fieldsOf(file, 'the scene');
  if (fields.format !== SCENE_FORMAT) throw new Error('this is not a CYBRE3D scene');
  if (numberOf(fields.version, 'the version') > VERSION) throw new Error('it was made with a newer CYBRE3D');

  const camera = fieldsOf(fields.camera, 'the camera');
  const motion = fieldsOf(fields.motion ?? {}, 'the motion');
  const floor = fields.floor === null ? null : choiceOf(fields.floor, MATERIALS, 'the floor');
  if (!Array.isArray(fields.objects)) throw new Error('the list of objects is missing');
  if (fields.objects.length > MAX_OBJECTS) throw new Error(`it has more than ${MAX_OBJECTS} objects`);
  const models = readModels(fields.models ?? []);
  return {
    camera: {
      target: vectorOf(camera.target, 'the camera target', -200, 200),
      yaw: numberOf(camera.yaw, 'the camera yaw'),
      pitch: numberOf(camera.pitch, 'the camera pitch', -1.5, 1.5),
      distance: numberOf(camera.distance, 'the camera distance', 0.1, 200),
    },
    floor,
    floorSize: floorSizeOf(fields.floorSize ?? USUAL_FLOOR),
    objects: fields.objects.map((object, i) => objectOf(object, floor, models, i)),
    sky: skyOf(fields.sky),
    land: choiceOf(fields.land ?? 'mountains', LANDS, 'the land'),
    mountains: mountainsOf(fields.mountains),
    shaping: shapingOf(fields.shaping ?? []),
    clouds: fields.clouds === true,
    look: choiceOf(fields.look ?? 'clean', LOOKS, 'the look'),
    motion: {
      camera: choiceOf(motion.camera ?? 'still', CAMERA_MOTIONS, 'the motion of the camera'),
      seconds: numberOf(motion.seconds ?? 6, 'the length of the loop', 2, 12),
    },
  };
}

/** Reads the text of a scene file from anywhere. Throws an Error that says what is wrong with it. */
export function parseScene(text: string): Scene {
  let file: unknown;
  try {
    file = JSON.parse(text);
  } catch {
    throw new Error('this is not a CYBRE3D scene');
  }
  return readScene(file);
}

export function writeScene(scene: Scene): string {
  const models = modelsOf(scene.objects);
  const file = {
    format: SCENE_FORMAT,
    version: VERSION,
    ...copyScene(scene),
    objects: scene.objects.map((object) => (object.model ? { ...object, model: models.indexOf(object.model) } : object)),
    ...(models.length > 0 && { models: models.map(({ name, data }) => ({ name, data })) }),
  };
  return `${JSON.stringify(file, null, 2)}\n`;
}
