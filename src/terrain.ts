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

/** Fractal mountains: ridged noise, where every octave is strongest on the ridges of the one before. */
export function generateTerrain(seed: number): Float32Array<ArrayBuffer> {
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

/** Height of the terrain below a point of the world, or -Infinity outside the map. */
export function terrainHeight(heights: Float32Array, x: number, z: number): number {
  const column = Math.round(((x - TERRAIN_CORNER.x) / TERRAIN_SIZE) * TERRAIN_CELLS);
  const row = Math.round(((z - TERRAIN_CORNER.z) / TERRAIN_SIZE) * TERRAIN_CELLS);
  if (column < 0 || row < 0 || column > TERRAIN_CELLS || row > TERRAIN_CELLS) return -Infinity;
  return heights[row * TERRAIN_POINTS + column]!;
}
