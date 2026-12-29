import { decodeModel, encodeModel, MAX_TRIANGLES, type Model } from './model';
import { modelFromSvg } from './svg';

/** More than this would keep the browser busy for too long. */
const MAX_INPUT_TRIANGLES = 2_000_000;
const MAX_NAME = 60;

const MODEL_FILES = ['.obj', '.stl', '.glb', '.svg'];
export const isModelFile = (name: string) => MODEL_FILES.some((end) => name.toLowerCase().endsWith(end));

/** Collects corners, three numbers each. */
class Triangles {
  private numbers = new Float32Array(9 * 1024);
  private length = 0;

  add(x: number, y: number, z: number) {
    if (this.length === this.numbers.length) {
      if (this.length >= 9 * MAX_INPUT_TRIANGLES) throw new Error('the model has too many triangles');
      const larger = new Float32Array(2 * this.length);
      larger.set(this.numbers);
      this.numbers = larger;
    }
    if (!(Math.abs(x) < 1e12 && Math.abs(y) < 1e12 && Math.abs(z) < 1e12)) throw new Error('the model has a broken corner');
    this.numbers[this.length++] = x;
    this.numbers[this.length++] = y;
    this.numbers[this.length++] = z;
  }

  finish(): Float32Array {
    return this.numbers.subarray(0, this.length - (this.length % 9));
  }
}

/** Reads the shape of a model or an SVG picture, which can come from anybody. Colours and textures are left out. */
export async function importModel(file: File): Promise<Model> {
  const end = file.name.toLowerCase().slice(-4);
  const name = file.name.slice(0, -4).slice(0, MAX_NAME);
  if (end === '.svg') return modelFromSvg(name, await file.text());
  const bytes = await file.arrayBuffer();
  let positions: Float32Array;
  try {
    if (end === '.obj') positions = readObj(new TextDecoder().decode(bytes));
    else if (end === '.stl') positions = readStl(bytes);
    else positions = readGlb(bytes);
  } catch (error) {
    // Reading past the end of a file that is cut off.
    if (error instanceof RangeError || error instanceof TypeError || error instanceof SyntaxError) {
      throw new Error('the model is damaged');
    }
    throw error;
  }
  if (positions.length === 0) throw new Error('the model has no triangles');
  return decodeModel(name, encodeModel(simplify(positions)));
}

function readObj(text: string): Float32Array {
  const vertices: number[] = [];
  const triangles = new Triangles();
  const addCorner = (index: number) => triangles.add(vertices[3 * index]!, vertices[3 * index + 1]!, vertices[3 * index + 2]!);
  for (const line of text.split('\n')) {
    if (line.startsWith('v ')) {
      const [, x, y, z] = line.trim().split(/\s+/);
      vertices.push(Number(x), Number(y), Number(z));
    } else if (line.startsWith('f ')) {
      const corners = line
        .trim()
        .split(/\s+/)
        .slice(1)
        .map((corner) => {
          const index = Number.parseInt(corner, 10);
          return index < 0 ? vertices.length / 3 + index : index - 1;
        });
      for (let i = 2; i < corners.length; i++) {
        addCorner(corners[0]!);
        addCorner(corners[i - 1]!);
        addCorner(corners[i]!);
      }
    }
  }
  return triangles.finish();
}

/** STL has z pointing up. */
function readStl(bytes: ArrayBuffer): Float32Array {
  const triangles = new Triangles();
  const view = new DataView(bytes);
  const count = bytes.byteLength >= 84 ? view.getUint32(80, true) : -1;
  if (bytes.byteLength === 84 + 50 * count) {
    for (let i = 0; i < count; i++) {
      for (let corner = 0; corner < 3; corner++) {
        const at = 84 + 50 * i + 12 + 12 * corner;
        triangles.add(view.getFloat32(at, true), view.getFloat32(at + 8, true), -view.getFloat32(at + 4, true));
      }
    }
    return triangles.finish();
  }
  for (const match of new TextDecoder().decode(bytes).matchAll(/vertex[ \t]+(\S+)[ \t]+(\S+)[ \t]+(\S+)/g)) {
    triangles.add(Number(match[1]), Number(match[3]), -Number(match[2]));
  }
  return triangles.finish();
}

type Matrix = number[]; // 4 by 4, column by column

const IDENTITY: Matrix = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
const multiply = (a: Matrix, b: Matrix): Matrix =>
  a.map((_, i) => {
    const row = i % 4;
    const column = i - row;
    return a[row]! * b[column]! + a[row + 4]! * b[column + 1]! + a[row + 8]! * b[column + 2]! + a[row + 12]! * b[column + 3]!;
  });

interface GlbNode {
  mesh?: number;
  children?: number[];
  matrix?: Matrix;
  translation?: number[];
  rotation?: number[];
  scale?: number[];
}
interface Glb {
  scene?: number;
  scenes?: { nodes?: number[] }[];
  nodes?: GlbNode[];
  meshes?: { primitives: { attributes: Record<string, number>; indices?: number; mode?: number; extensions?: object }[] }[];
  accessors?: { bufferView?: number; byteOffset?: number; componentType: number; count: number; sparse?: object }[];
  bufferViews?: { buffer: number; byteOffset?: number; byteStride?: number }[];
  buffers?: { uri?: string }[];
}

function matrixOf({ matrix, translation: t = [0, 0, 0], rotation: r = [0, 0, 0, 1], scale: s = [1, 1, 1] }: GlbNode): Matrix {
  if (matrix) return matrix.length === 16 ? matrix : IDENTITY;
  const [x, y, z, w] = r as [number, number, number, number];
  const [a, b, c] = s as [number, number, number];
  return [
    a * (1 - 2 * (y * y + z * z)), a * 2 * (x * y + z * w), a * 2 * (x * z - y * w), 0,
    b * 2 * (x * y - z * w), b * (1 - 2 * (x * x + z * z)), b * 2 * (y * z + x * w), 0,
    c * 2 * (x * z + y * w), c * 2 * (y * z - x * w), c * (1 - 2 * (x * x + y * y)), 0,
    t[0]!, t[1]!, t[2]!, 1,
  ]; // prettier-ignore
}

function readGlb(bytes: ArrayBuffer): Float32Array {
  const view = new DataView(bytes);
  if (view.getUint32(0, true) !== 0x46546c67 || view.getUint32(4, true) !== 2) throw new Error('this is not a GLB model');
  const jsonLength = view.getUint32(12, true);
  const file = JSON.parse(new TextDecoder().decode(new Uint8Array(bytes, 20, jsonLength))) as Glb;
  const binaryStart = 20 + jsonLength + 8;
  const triangles = new Triangles();

  /** Where the values of an accessor are. Only data inside the file: nothing is ever loaded. */
  const locate = (index: number, size: number) => {
    const accessor = file.accessors![index]!;
    const part = file.bufferViews![accessor.bufferView!]!;
    if (part.buffer !== 0 || file.buffers?.[0]?.uri !== undefined) throw new Error('the model needs other files. Export it as one GLB');
    if (accessor.sparse) throw new Error('this kind of GLB is not supported');
    const start = binaryStart + (part.byteOffset ?? 0) + (accessor.byteOffset ?? 0);
    return { start, stride: part.byteStride ?? size, count: accessor.count, type: accessor.componentType };
  };

  let visits = 0;
  /** A damaged file could go round in circles, or name the same part again and again. */
  const visit = () => {
    if (++visits > 20_000) throw new Error('the model has too many parts');
  };

  const addMesh = (index: number, m: Matrix) => {
    for (const { attributes, indices, mode = 4, extensions } of file.meshes![index]!.primitives) {
      visit();
      if (mode !== 4) continue; // lines and points
      if (extensions && 'KHR_draco_mesh_compression' in extensions) {
        throw new Error('the model is compressed. Export it without compression');
      }
      const places = locate(attributes.POSITION!, 12);
      if (places.type !== 5126) throw new Error('the model is compressed. Export it without compression');
      const addCorner = (corner: number) => {
        const at = places.start + corner * places.stride;
        const [x, y, z] = [view.getFloat32(at, true), view.getFloat32(at + 4, true), view.getFloat32(at + 8, true)];
        triangles.add(
          m[0]! * x + m[4]! * y + m[8]! * z + m[12]!,
          m[1]! * x + m[5]! * y + m[9]! * z + m[13]!,
          m[2]! * x + m[6]! * y + m[10]! * z + m[14]!,
        );
      };
      if (indices === undefined) {
        for (let i = 0; i < places.count - (places.count % 3); i++) addCorner(i);
        continue;
      }
      const list = locate(indices, 0);
      const size = { 5121: 1, 5123: 2, 5125: 4 }[list.type];
      if (!size) throw new Error('the model is damaged');
      for (let i = 0; i < list.count - (list.count % 3); i++) {
        const at = list.start + i * size;
        addCorner(size === 1 ? view.getUint8(at) : size === 2 ? view.getUint16(at, true) : view.getUint32(at, true));
      }
    }
  };

  const addNode = (index: number, parent: Matrix, depth: number) => {
    visit();
    if (depth > 64) throw new Error('the model has too many parts');
    const node = file.nodes![index]!;
    const matrix = multiply(parent, matrixOf(node));
    if (node.mesh !== undefined) addMesh(node.mesh, matrix);
    for (const child of node.children ?? []) addNode(child, matrix, depth + 1);
  };
  for (const node of file.scenes?.[file.scene ?? 0]?.nodes ?? []) addNode(node, IDENTITY, 0);
  return triangles.finish();
}

/** Joins corners that are close together until few enough triangles are left. */
function simplify(positions: Float32Array): Float32Array {
  const low = [Infinity, Infinity, Infinity];
  let side = 0;
  for (let i = 0; i < positions.length; i++) low[i % 3] = Math.min(low[i % 3]!, positions[i]!);
  for (let i = 0; i < positions.length; i++) side = Math.max(side, positions[i]! - low[i % 3]!);

  let result = positions;
  for (let cells = 160; result.length > 9 * MAX_TRIANGLES; cells = Math.floor(cells * 0.8)) {
    if (cells < 4) throw new Error('the model has too many triangles');
    const cellOf = new Float64Array(positions.length / 3);
    /** The sum of the corners in a cell, and how many there are. */
    const sums = new Map<number, [number, number, number, number]>();
    for (let i = 0; i < cellOf.length; i++) {
      const place = [0, 1, 2].map((axis) => Math.floor(((positions[3 * i + axis]! - low[axis]!) / (side || 1)) * cells));
      const cell = place[0]! + 1024 * (place[1]! + 1024 * place[2]!);
      cellOf[i] = cell;
      const sum = sums.get(cell) ?? [0, 0, 0, 0];
      sums.set(cell, sum);
      for (let axis = 0; axis < 3; axis++) sum[axis] = sum[axis]! + positions[3 * i + axis]!;
      sum[3]++;
    }
    const kept: number[] = [];
    const seen = new Set<string>();
    for (let i = 0; i < cellOf.length; i += 3) {
      const three = [cellOf[i]!, cellOf[i + 1]!, cellOf[i + 2]!];
      if (three[0] === three[1] || three[1] === three[2] || three[2] === three[0]) continue;
      const key = three.toSorted((a, b) => a - b).join();
      if (seen.has(key)) continue;
      seen.add(key);
      for (const cell of three) {
        const [x, y, z, count] = sums.get(cell)!;
        kept.push(x / count, y / count, z / count);
      }
      if (kept.length > 9 * MAX_TRIANGLES) break;
    }
    result = Float32Array.from(kept);
  }
  return result;
}
