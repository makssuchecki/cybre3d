import type { Land } from './scene';

/** Cells along one side of the heightmap. A power of two, so the max-height pyramid divides evenly. */
export const TERRAIN_CELLS = 1024;
/** Heights sit on the corners of the cells. */
export const TERRAIN_POINTS = TERRAIN_CELLS + 1;

/** Where the map lies in the world, the same as in trace.wgsl. */
const TERRAIN_CORNER = { x: -40, z: -92 };
const TERRAIN_SIZE = 80;

/** The edges of the map sink to this height, below the water, so the terrain has no visible border. */
const SEA_FLOOR = -1;
const PEAK_HEIGHT = 15;
const IMPORT_HEIGHT = 12;

const smoothstep = (from: number, to: number, x: number) => {
  const t = Math.min(1, Math.max(0, (x - from) / (to - from)));
  return t * t * (3 - 2 * t);
};

/** Small seeded random generator (mulberry32). */
function randomFrom(seed: number): () => number {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** 2D gradient noise, roughly -1 to 1. */
function createNoise(seed: number): (x: number, y: number) => number {
  const random = randomFrom(seed);
  const order = Uint8Array.from({ length: 256 }, (_, i) => i);
  for (let i = 255; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [order[i], order[j]] = [order[j]!, order[i]!];
  }
  const gradientX = new Float32Array(256);
  const gradientY = new Float32Array(256);
  for (let i = 0; i < 256; i++) {
    const angle = random() * Math.PI * 2;
    gradientX[i] = Math.cos(angle);
    gradientY[i] = Math.sin(angle);
  }
  const corner = (ix: number, iy: number, dx: number, dy: number) => {
    const g = order[(order[ix & 255]! + iy) & 255]!;
    return gradientX[g]! * dx + gradientY[g]! * dy;
  };
  return (x, y) => {
    const ix = Math.floor(x);
    const iy = Math.floor(y);
    const fx = x - ix;
    const fy = y - iy;
    const u = fx * fx * fx * (fx * (fx * 6 - 15) + 10);
    const v = fy * fy * fy * (fy * (fy * 6 - 15) + 10);
    const top = corner(ix, iy, fx, fy) * (1 - u) + corner(ix + 1, iy, fx - 1, fy) * u;
    const bottom = corner(ix, iy + 1, fx, fy - 1) * (1 - u) + corner(ix + 1, iy + 1, fx - 1, fy - 1) * u;
    return (top * (1 - v) + bottom * v) * 1.5;
  };
}

/** 1 inside the map, falling to 0 at its edges. */
function edgeMask(x: number, y: number): number {
  return smoothstep(0, 0.12, Math.min(x, y, 1 - x, 1 - y));
}

/** Land of a kind. The same seed always gives the same land. */
export function generateTerrain(seed: number, land: Land = 'mountains'): Float32Array<ArrayBuffer> {
  if (land === 'mountains') return generateMountains(seed);
  const noise = createNoise(seed);
  const fractal = (x: number, y: number, octaves: number) => {
    let sum = 0;
    let strength = 0.5;
    for (let i = 0; i < octaves; i++) {
      sum += strength * noise(x + i * 13, y);
      x *= 2.03;
      y *= 2.03;
      strength *= 0.5;
    }
    return sum;
  };
  const shape = { islands, hills, dunes, canyon, craters: plains, ice }[land](noise, fractal, randomFrom(seed + 1));
  const heights = new Float32Array(TERRAIN_POINTS * TERRAIN_POINTS);
  for (let row = 0; row < TERRAIN_POINTS; row++) {
    for (let column = 0; column < TERRAIN_POINTS; column++) {
      heights[row * TERRAIN_POINTS + column] = shape(column / TERRAIN_CELLS, row / TERRAIN_CELLS);
    }
  }
  if (land === 'craters') digCraters(heights, randomFrom(seed + 2));
  for (let i = 0; i < heights.length; i++) {
    const x = (i % TERRAIN_POINTS) / TERRAIN_CELLS;
    const y = Math.floor(i / TERRAIN_POINTS) / TERRAIN_CELLS;
    heights[i] = SEA_FLOOR + (heights[i]! - SEA_FLOOR) * edgeMask(x, y);
  }
  return heights;
}

// The kinds of land. Each gets a place on the map from 0 to 1, and y = 1 is nearest to the viewer.

type Noise = (x: number, y: number) => number;
type Fractal = (x: number, y: number, octaves: number) => number;
type LandShape = (noise: Noise, fractal: Fractal, random: () => number) => (x: number, y: number) => number;

/** Round green islands with bays between them. */
const islands: LandShape = (noise, fractal) => (x, y) => {
  const spots = noise(x * 5.5 + 3, y * 5.5) + 0.35 * noise(x * 11, y * 11 + 9);
  const land = smoothstep(0.02, 0.75, spots);
  return -0.9 + land * (6.5 + 5 * fractal(x * 14, y * 14, 6)) + 0.5 * smoothstep(-0.05, 0.12, spots);
};

/** Soft meadows, one behind the other. */
const hills: LandShape = (noise, fractal) => (x, y) => {
  const waves = 0.5 + 0.5 * noise(x * 5, y * 7);
  const further = 0.45 + 0.75 * (1 - y); // higher at the back, so all of them can be seen
  return -0.3 + further * (5.5 * waves * waves + 1.6 * fractal(x * 12, y * 12, 3) + 0.6);
};

/** The wind pushes sand up a long slope and lets it fall down a short one. */
const dunes: LandShape = (noise, fractal) => {
  const crest = (at: number) => {
    const place = at - Math.floor(at);
    return place < 0.72 ? smoothstep(-0.25, 0.72, place) : 1 - smoothstep(0, 1, (place - 0.72) / 0.28);
  };
  return (x, y) => {
    const bend = 0.9 * noise(x * 3.5, y * 3.5) + 0.25 * noise(x * 9, y * 9 + 5);
    const large = crest(y * 7 + x * 2.2 + bend) * (0.55 + 0.6 * noise(x * 4 + 20, y * 4));
    const small = crest(y * 19 + x * 7 + 2.5 * bend) * 0.35;
    return -0.2 + (0.6 + 0.6 * (1 - y)) * (5 * Math.max(0, large) + small) + 0.4 * fractal(x * 5, y * 5, 2);
  };
};

/** Flat-topped rocks that stand on steps. */
const canyon: LandShape = (noise, fractal) => (x, y) => {
  const rough = 0.09 * fractal(x * 28, y * 28, 5);
  const level = 0.5 + 0.62 * noise(x * 6 + 7, y * 6) + 0.2 * noise(x * 13, y * 13) + rough;
  const step = (from: number) => smoothstep(from, from + 0.035, level);
  const slope = 0.6 * smoothstep(0.3, 0.9, level);
  return -0.35 + 1.1 * step(0.46) + 1.9 * step(0.56) + 2.6 * step(0.66) + 2.2 * step(0.8) + slope + 2.2 * rough;
};

const plains: LandShape = (_, fractal) => (x, y) => 0.35 + 1.5 * fractal(x * 6, y * 6, 7);

/** Sheets of ice that broke and tilted. */
const ice: LandShape = (noise, fractal, random) => {
  const across = 13;
  const sheets = Array.from({ length: (across + 2) ** 2 }, () => ({
    x: random(),
    y: random(),
    height: random() < 0.55 ? 0.6 + 6 * random() ** 2.2 : -0.6,
    leanX: (random() - 0.5) * 3,
    leanY: (random() - 0.5) * 3,
  }));
  return (x, y) => {
    const u = x * across + 0.12 * noise(x * 30, y * 30);
    const v = y * across + 0.12 * noise(x * 30 + 9, y * 30);
    let [nearest, second] = [9, 9];
    let sheet = sheets[0]!;
    let [offsetX, offsetY] = [0, 0];
    for (let row = Math.floor(v) - 1; row <= Math.floor(v) + 1; row++) {
      for (let column = Math.floor(u) - 1; column <= Math.floor(u) + 1; column++) {
        const each = sheets[Math.min(across + 1, Math.max(0, row + 1)) * (across + 2) + Math.min(across + 1, Math.max(0, column + 1))]!;
        const [dx, dy] = [u - column - each.x, v - row - each.y];
        const away = Math.hypot(dx, dy);
        if (away < nearest) {
          second = nearest;
          nearest = away;
          sheet = each;
          [offsetX, offsetY] = [dx, dy];
        } else if (away < second) second = away;
      }
    }
    const wall = smoothstep(0.02, 0.13, second - nearest);
    const top = sheet.height * (1 + sheet.leanX * 0.25 * offsetX + sheet.leanY * 0.25 * offsetY) + 0.35 * fractal(x * 22, y * 22, 4);
    return -0.6 + (Math.max(-0.6, top) + 0.6) * wall;
  };
};

/** Adds round holes with a raised rim, the large ones first. */
function digCraters(heights: Float32Array, random: () => number) {
  for (let i = 0; i < 230; i++) {
    const radius = 7 + 88 * random() ** 5 + (i < 5 ? 45 : 0); // in cells
    const centerX = random() * TERRAIN_CELLS;
    const centerY = random() * TERRAIN_CELLS;
    const depth = 0.022 * radius ** 0.95;
    const reach = Math.ceil(radius * 1.7);
    for (let row = Math.max(0, Math.floor(centerY) - reach); row <= Math.min(TERRAIN_CELLS, centerY + reach); row++) {
      for (let column = Math.max(0, Math.floor(centerX) - reach); column <= Math.min(TERRAIN_CELLS, centerX + reach); column++) {
        const away = Math.hypot(column - centerX, row - centerY) / radius;
        if (away >= 1.7) continue;
        const at = row * TERRAIN_POINTS + column;
        const change = away < 1 ? depth * (1.45 * away ** 3 - 0.95) : depth * 0.5 * (1 - smoothstep(1, 1.7, away));
        heights[at] = heights[at]! + change;
      }
    }
  }
}

/** Fractal mountains: ridged noise, where every octave is strongest on the ridges of the one before. */
function generateMountains(seed: number): Float32Array<ArrayBuffer> {
  const noise = createNoise(seed);
  const heights = new Float32Array(TERRAIN_POINTS * TERRAIN_POINTS);
  for (let row = 0; row < TERRAIN_POINTS; row++) {
    for (let column = 0; column < TERRAIN_POINTS; column++) {
      const x = column / TERRAIN_CELLS;
      const y = row / TERRAIN_CELLS;
      const warpX = x * 4 + 0.35 * noise(x * 5 + 40, y * 5);
      const warpY = y * 4 + 0.35 * noise(x * 5, y * 5 + 40);

      let ridges = 0;
      let amplitude = 0.5;
      let frequency = 1;
      let previous = 1;
      for (let octave = 0; octave < 9; octave++) {
        const ridge = 1 - Math.abs(noise(warpX * frequency + octave * 17, warpY * frequency));
        const sharp = ridge * ridge * previous;
        ridges += sharp * amplitude;
        previous = Math.min(1, sharp * 1.6);
        amplitude *= 0.5;
        frequency *= 2.03;
      }

      // One massif near the middle, low islands around it.
      const distance = Math.hypot((x - 0.53) * 1.15, y - 0.5);
      const massif = 0.22 + 0.98 * Math.exp(-((distance / 0.23) ** 2));
      const land = ridges ** 1.3 * massif - 0.12;
      heights[row * TERRAIN_POINTS + column] = SEA_FLOOR + (land * PEAK_HEIGHT - SEA_FLOOR) * edgeMask(x, y);
    }
  }
  return heights;
}

/** No mountains, only sea. */
export const flatTerrain = (): Float32Array<ArrayBuffer> =>
  new Float32Array(TERRAIN_POINTS * TERRAIN_POINTS).fill(SEA_FLOOR);

/** Shrinks a picture to a greyscale PNG with one pixel per height, small enough to keep in a scene file. */
export async function pictureForTerrain(file: Blob): Promise<string> {
  const { canvas, context } = await drawPicture(file);
  const image = context.getImageData(0, 0, TERRAIN_POINTS, TERRAIN_POINTS);
  const { data } = image;
  for (let i = 0; i < data.length; i += 4) {
    data.fill(0.2126 * data[i]! + 0.7152 * data[i + 1]! + 0.0722 * data[i + 2]!, i, i + 3);
  }
  context.putImageData(image, 0, 0);
  const blob = await canvas.convertToBlob({ type: 'image/png' });
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}

async function drawPicture(file: Blob) {
  const bitmap = await createImageBitmap(file);
  const canvas = new OffscreenCanvas(TERRAIN_POINTS, TERRAIN_POINTS);
  const context = canvas.getContext('2d', { willReadFrequently: true });
  if (!context) throw new Error('Could not open a canvas to read the picture.');
  context.fillStyle = '#000'; // transparent parts count as black
  context.fillRect(0, 0, TERRAIN_POINTS, TERRAIN_POINTS);
  context.imageSmoothingQuality = 'high';
  context.drawImage(bitmap, 0, 0, TERRAIN_POINTS, TERRAIN_POINTS);
  bitmap.close();
  return { canvas, context };
}

/** Reads the result of pictureForTerrain: black is just below the water, white is the highest peak. */
export async function terrainFromPicture(picture: string): Promise<Float32Array<ArrayBuffer>> {
  let letters = '';
  try {
    letters = atob(picture.slice(picture.indexOf(',') + 1));
  } catch {
    // Too short for the check below.
  }
  const bytes = Uint8Array.from(letters, (letter) => letter.charCodeAt(0));
  // A PNG starts with its size. A small file can claim a huge picture, which would fill the memory.
  const header = new DataView(bytes.buffer);
  if (bytes.length < 24 || header.getUint32(16) !== TERRAIN_POINTS || header.getUint32(20) !== TERRAIN_POINTS) {
    throw new Error('the picture of its mountains is damaged');
  }
  const { context } = await drawPicture(new Blob([bytes], { type: 'image/png' }));
  const { data } = context.getImageData(0, 0, TERRAIN_POINTS, TERRAIN_POINTS);

  let levels = new Float32Array(TERRAIN_POINTS * TERRAIN_POINTS);
  for (let i = 0; i < levels.length; i++) {
    levels[i] = data[i * 4]! / 255;
  }
  // The browser gives 256 grey levels, which would show up as terraces.
  for (let pass = 0; pass < 3; pass++) levels = blur(levels);

  return levels.map((level, i) => {
    const x = (i % TERRAIN_POINTS) / TERRAIN_CELLS;
    const y = Math.floor(i / TERRAIN_POINTS) / TERRAIN_CELLS;
    return SEA_FLOOR + (level * IMPORT_HEIGHT - 0.4 - SEA_FLOOR) * edgeMask(x, y);
  });
}

/** Averages every point with its eight neighbours. */
function blur(source: Float32Array): Float32Array<ArrayBuffer> {
  const result = new Float32Array(source.length);
  const last = TERRAIN_POINTS - 1;
  for (let row = 0; row <= last; row++) {
    for (let column = 0; column <= last; column++) {
      let sum = 0;
      for (let dy = -1; dy <= 1; dy++) {
        const y = Math.min(last, Math.max(0, row + dy));
        for (let dx = -1; dx <= 1; dx++) {
          sum += source[y * TERRAIN_POINTS + Math.min(last, Math.max(0, column + dx))]!;
        }
      }
      result[row * TERRAIN_POINTS + column] = sum / 9;
    }
  }
  return result;
}

/**
 * The highest point in every cell, then in every 2x2 group of cells, up to one
 * value for the whole map. Rays use it to skip the empty air above the terrain.
 */
export function buildMaxPyramid(heights: Float32Array): Float32Array<ArrayBuffer>[] {
  let size = TERRAIN_CELLS;
  let level = new Float32Array(size * size);
  for (let row = 0; row < size; row++) {
    for (let column = 0; column < size; column++) {
      const i = row * TERRAIN_POINTS + column;
      level[row * size + column] = Math.max(
        heights[i]!,
        heights[i + 1]!,
        heights[i + TERRAIN_POINTS]!,
        heights[i + TERRAIN_POINTS + 1]!,
      );
    }
  }
  const pyramid = [level];
  while (size > 1) {
    const half = size / 2;
    const next = new Float32Array(half * half);
    for (let row = 0; row < half; row++) {
      for (let column = 0; column < half; column++) {
        const i = row * 2 * size + column * 2;
        next[row * half + column] = Math.max(level[i]!, level[i + 1]!, level[i + size]!, level[i + size + 1]!);
      }
    }
    pyramid.push(next);
    level = next;
    size = half;
  }
  return pyramid;
}

// Shaping by hand

/** Raises the land around a point, or lowers it: x, z, radius and height. */
export type Dab = readonly [x: number, z: number, radius: number, height: number];

export const MAX_DABS = 1000;
export const MIN_DAB_RADIUS = 1;
export const MAX_DAB_RADIUS = 12;
export const MAX_DAB_HEIGHT = 20;
const TOP = 25;

/** How rough the shaped land gets. Sand and meadows stay soft. */
const ROUGHNESS: Record<Land, number> = {
  mountains: 1,
  islands: 0.8,
  hills: 0.2,
  dunes: 0.08,
  canyon: 0.7,
  craters: 0.5,
  ice: 0.35,
};

let grain: Float32Array | undefined;
/** The same rough pattern for all shaped land, from -0.5 to 0.5. Made when it is first needed. */
function getGrain(): Float32Array {
  if (grain) return grain;
  grain = new Float32Array(TERRAIN_POINTS * TERRAIN_POINTS);
  const noise = createNoise(77);
  for (let i = 0; i < grain.length; i++) {
    let x = ((i % TERRAIN_POINTS) / TERRAIN_CELLS) * 14;
    let y = (Math.floor(i / TERRAIN_POINTS) / TERRAIN_CELLS) * 14;
    let strength = 0.5;
    let sum = 0;
    for (let octave = 0; octave < 5; octave++) {
      sum += strength * (1 - 2 * Math.abs(noise(x, y)));
      x = x * 2.03 + 5;
      y *= 2.03;
      strength *= 0.5;
    }
    grain[i] = Math.min(0.5, Math.max(-0.5, sum - 0.35));
  }
  return grain;
}

/** Whether a point of the world lies where the land can be shaped. The edges always stay low. */
export const canShape = (x: number, z: number): boolean =>
  edgeMask((x - TERRAIN_CORNER.x) / TERRAIN_SIZE, (z - TERRAIN_CORNER.z) / TERRAIN_SIZE) > 0.2;

/** Changes the heights around one place. */
export function addDab(heights: Float32Array, [x, z, radius, height]: Dab, land: Land) {
  const scale = TERRAIN_CELLS / TERRAIN_SIZE;
  const centerX = (x - TERRAIN_CORNER.x) * scale;
  const centerY = (z - TERRAIN_CORNER.z) * scale;
  const reach = radius * scale;
  const rough = ROUGHNESS[land];
  const pattern = getGrain();
  for (let row = Math.max(0, Math.ceil(centerY - reach)); row <= Math.min(TERRAIN_CELLS, centerY + reach); row++) {
    for (let column = Math.max(0, Math.ceil(centerX - reach)); column <= Math.min(TERRAIN_CELLS, centerX + reach); column++) {
      const away = ((column - centerX) ** 2 + (row - centerY) ** 2) / reach ** 2;
      if (away >= 1) continue;
      const at = row * TERRAIN_POINTS + column;
      const change = height * (1 - away) ** 2 * (1 + rough * pattern[at]!) * edgeMask(column / TERRAIN_CELLS, row / TERRAIN_CELLS);
      heights[at] = Math.min(TOP, Math.max(SEA_FLOOR, heights[at]! + change));
    }
  }
}

/** Height of the terrain below a point of the world, or -Infinity outside the map. */
export function terrainHeight(heights: Float32Array, x: number, z: number): number {
  const column = Math.round(((x - TERRAIN_CORNER.x) / TERRAIN_SIZE) * TERRAIN_CELLS);
  const row = Math.round(((z - TERRAIN_CORNER.z) / TERRAIN_SIZE) * TERRAIN_CELLS);
  if (column < 0 || row < 0 || column > TERRAIN_CELLS || row > TERRAIN_CELLS) return -Infinity;
  return heights[row * TERRAIN_POINTS + column]!;
}
