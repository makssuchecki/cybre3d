import type { Vec3 } from './scene';

/** Larger models are simplified when they are imported. Few triangles also suit the look. */
export const MAX_TRIANGLES = 20_000;
export const MAX_MODELS = 8;
/** Characters of base64 that the largest model needs, with some room. */
const MAX_DATA = 700_000;
const HEADER = 8;
const HALF_RANGE = 32767;

/** Edges flatter than this look round, the others stay sharp. */
const CREASE = Math.cos((40 * Math.PI) / 180);
/** Where more triangles than this meet, nothing is rounded. Honest models stay far below. */
const MAX_NEIGHBOURS = 64;

const LEAF_SIZE = 4;
const BINS = 12;
/** Deeper than this the tree is split in even halves, so it never outgrows the stack in trace.wgsl. */
const FREE_DEPTH = 14;

/** Triangles from a file. The longest side of the box around them goes from -1 to 1. */
export interface Model {
  readonly name: string;
  /** Base64 of the vertex count, the triangle count, the vertices and the corners. Goes into scene files. */
  readonly data: string;
  /** Half the height compared to half the longest side. */
  readonly height: number;
  /** Three corners of three numbers for every triangle. */
  readonly corners: Float32Array;
  /** What the shader reads: a tree of boxes, then the triangles. Positions in it count from its start. */
  readonly packed: Uint32Array<ArrayBuffer>;
  /** Length of the tree in packed, in units of four numbers. */
  readonly treeLength: number;
  /** Keeps comparisons of scenes short. */
  toJSON(): number;
}

let lastId = 0;

/** Packs a list of triangles. Corners at the same place become one. Throws when nothing is left. */
export function encodeModel(positions: Float32Array): string {
  const low = [Infinity, Infinity, Infinity];
  const high = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < positions.length; i++) {
    low[i % 3] = Math.min(low[i % 3]!, positions[i]!);
    high[i % 3] = Math.max(high[i % 3]!, positions[i]!);
  }
  const reach = Math.max(...high.map((value, axis) => value - low[axis]!)) / 2;
  if (!(reach > 0) || !Number.isFinite(reach)) throw new Error('the model has no size');

  const vertices: number[] = [];
  const indices: number[] = [];
  const known = new Map<string, number>();
  for (let at = 0; at < positions.length; at += 9) {
    const triangle: number[] = [];
    for (let corner = 0; corner < 3; corner++) {
      const vertex = [0, 1, 2].map((axis) => {
        const middle = (low[axis]! + high[axis]!) / 2;
        return Math.round(((positions[at + corner * 3 + axis]! - middle) / reach + 1) * HALF_RANGE);
      });
      const key = vertex.join();
      let index = known.get(key);
      if (index === undefined) {
        index = vertices.length / 3;
        known.set(key, index);
        vertices.push(...vertex);
      }
      triangle.push(index);
    }
    if (new Set(triangle).size === 3) indices.push(...triangle);
  }
  if (indices.length === 0) throw new Error('the model has no triangles');

  // The corners go round the other way when the model is inside out.
  let volume = 0;
  for (let i = 0; i < indices.length; i += 3) {
    const [a, b, c] = [0, 1, 2].map((k) => {
      const v = indices[i + k]! * 3;
      return [vertices[v]! - HALF_RANGE, vertices[v + 1]! - HALF_RANGE, vertices[v + 2]! - HALF_RANGE];
    }) as [number[], number[], number[]];
    volume +=
      a[0]! * (b[1]! * c[2]! - b[2]! * c[1]!) + a[1]! * (b[2]! * c[0]! - b[0]! * c[2]!) + a[2]! * (b[0]! * c[1]! - b[1]! * c[0]!);
  }
  if (volume < 0) {
    for (let i = 0; i < indices.length; i += 3) [indices[i], indices[i + 1]] = [indices[i + 1]!, indices[i]!];
  }

  const bytes = new Uint8Array(HEADER + 2 * (vertices.length + indices.length));
  const view = new DataView(bytes.buffer);
  view.setUint32(0, vertices.length / 3, true);
  view.setUint32(4, indices.length / 3, true);
  [...[vertices, indices]].flat().forEach((value, i) => view.setUint16(HEADER + 2 * i, value, true));
  let binary = '';
  for (let i = 0; i < bytes.length; i += 8192) binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return btoa(binary);
}

/** Reads packed triangles, which can come from anybody. */
export function decodeModel(name: string, data: string): Model {
  const damaged = new Error('one of its models is damaged');
  if (data.length > MAX_DATA) throw new Error('one of its models is too large');
  let bytes: Uint8Array<ArrayBuffer>;
  try {
    bytes = Uint8Array.from(atob(data), (character) => character.charCodeAt(0));
  } catch {
    throw damaged;
  }
  if (bytes.length < HEADER) throw damaged;
  const view = new DataView(bytes.buffer);
  const vertexCount = view.getUint32(0, true);
  const count = view.getUint32(4, true);
  if (count < 1 || count > MAX_TRIANGLES || vertexCount > 3 * count) throw damaged;
  if (bytes.length !== HEADER + 6 * (vertexCount + count)) throw damaged;

  const indices = new Uint16Array(3 * count);
  const corners = new Float32Array(9 * count);
  let height = 0;
  for (let i = 0; i < indices.length; i++) {
    const index = view.getUint16(HEADER + 6 * vertexCount + 2 * i, true);
    if (index >= vertexCount) throw damaged;
    indices[i] = index;
    for (let axis = 0; axis < 3; axis++) {
      corners[3 * i + axis] = Math.min(1, view.getUint16(HEADER + 6 * index + 2 * axis, true) / HALF_RANGE - 1);
    }
    height = Math.max(height, Math.abs(corners[3 * i + 1]!));
  }

  const id = ++lastId;
  const { packed, treeLength } = pack(corners, normalsOf(corners, indices, vertexCount));
  return { name, data, height: Math.max(0.01, height), corners, packed, treeLength, toJSON: () => id };
}

/** One normal for every corner, rounded over flat edges. */
function normalsOf(corners: Float32Array, indices: Uint16Array, vertexCount: number): Float32Array {
  const count = indices.length / 3;
  /** As long as the triangle is large, so large ones count for more. */
  const faces = new Float32Array(3 * count);
  const lengths = new Float32Array(count);
  const around: number[][] = Array.from({ length: vertexCount }, () => []);
  for (let i = 0; i < count; i++) {
    const [ax, ay, az, bx, by, bz, cx, cy, cz] = corners.subarray(9 * i, 9 * i + 9) as unknown as number[];
    const [ux, uy, uz] = [bx! - ax!, by! - ay!, bz! - az!];
    const [vx, vy, vz] = [cx! - ax!, cy! - ay!, cz! - az!];
    const normal = [uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx];
    faces.set(normal, 3 * i);
    lengths[i] = Math.hypot(...normal) || 1e-12;
    for (let corner = 0; corner < 3; corner++) around[indices[3 * i + corner]!]!.push(i);
  }
  const normals = new Float32Array(9 * count);
  for (let i = 0; i < 3 * count; i++) {
    const own = Math.floor(i / 3);
    const neighbours = around[indices[i]!]!;
    let [x, y, z] = [0, 0, 0];
    for (const other of neighbours.length > MAX_NEIGHBOURS ? [own] : neighbours) {
      const along = faces[3 * own]! * faces[3 * other]! + faces[3 * own + 1]! * faces[3 * other + 1]! + faces[3 * own + 2]! * faces[3 * other + 2]!;
      if (other !== own && along < CREASE * lengths[own]! * lengths[other]!) continue;
      x += faces[3 * other]!;
      y += faces[3 * other + 1]!;
      z += faces[3 * other + 2]!;
    }
    const length = Math.hypot(x, y, z) || 1;
    normals.set([x / length, y / length, z / length], 3 * i);
  }
  return normals;
}

/** Puts a direction into 32 bits. Undone by unpackNormal in trace.wgsl. */
function packNormal(x: number, y: number, z: number): number {
  const sum = Math.abs(x) + Math.abs(y) + Math.abs(z) || 1;
  let [u, v] = [x / sum, y / sum];
  if (z < 0) [u, v] = [(1 - Math.abs(v)) * (u < 0 ? -1 : 1), (1 - Math.abs(u)) * (v < 0 ? -1 : 1)];
  const bits = (value: number) => Math.round(Math.min(1, Math.max(-1, value)) * 32767) & 0xffff;
  return (bits(u) | (bits(v) << 16)) >>> 0;
}

/** Builds a tree of boxes, so a ray meets only the few triangles near it. */
function pack(corners: Float32Array, normals: Float32Array) {
  const count = corners.length / 9;
  const lows = new Float32Array(3 * count).fill(Infinity);
  const highs = new Float32Array(3 * count).fill(-Infinity);
  for (let i = 0; i < corners.length; i++) {
    const at = 3 * Math.floor(i / 9) + (i % 3);
    lows[at] = Math.min(lows[at]!, corners[i]!);
    highs[at] = Math.max(highs[at]!, corners[i]!);
  }
  const middle = (triangle: number, axis: number) => (lows[3 * triangle + axis]! + highs[3 * triangle + axis]!) / 2;
  const boxOf = (triangles: number[]) => {
    const box = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
    for (const triangle of triangles) {
      for (let axis = 0; axis < 3; axis++) {
        box[axis] = Math.min(box[axis]!, lows[3 * triangle + axis]!);
        box[axis + 3] = Math.max(box[axis + 3]!, highs[3 * triangle + axis]!);
      }
    }
    return box;
  };
  const areaOf = (box: number[]) => {
    const [x, y, z] = [box[3]! - box[0]!, box[4]! - box[1]!, box[5]! - box[2]!];
    return x * y + y * z + z * x;
  };
  /** The two halves that rays are least likely to hit both. */
  const split = (triangles: number[], depth: number): [number[], number[]] => {
    let best = { cost: Infinity, axis: 0, border: 0 };
    let widest = { axis: 0, width: -1 };
    for (let axis = 0; axis < 3; axis++) {
      let [from, to] = [Infinity, -Infinity];
      for (const triangle of triangles) {
        from = Math.min(from, middle(triangle, axis));
        to = Math.max(to, middle(triangle, axis));
      }
      if (to - from > widest.width) widest = { axis, width: to - from };
      if (to - from < 1e-6 || depth > FREE_DEPTH) continue;
      const bins: number[][] = Array.from({ length: BINS }, () => []);
      for (const triangle of triangles) {
        bins[Math.min(BINS - 1, Math.floor(((middle(triangle, axis) - from) / (to - from)) * BINS))]!.push(triangle);
      }
      const boxes = bins.map(boxOf);
      const costOf = (part: number[][], some: number[][]) => {
        const box = [0, 1, 2].map((k) => Math.min(...some.map((each) => each[k]!)));
        box.push(...[3, 4, 5].map((k) => Math.max(...some.map((each) => each[k]!))));
        const size = part.reduce((sum, bin) => sum + bin.length, 0);
        return size === 0 ? Infinity : size * areaOf(box);
      };
      for (let border = 1; border < BINS; border++) {
        const cost = costOf(bins.slice(0, border), boxes.slice(0, border)) + costOf(bins.slice(border), boxes.slice(border));
        if (cost < best.cost) best = { cost, axis, border: from + ((to - from) * border) / BINS };
      }
    }
    if (best.cost < Infinity) {
      const left = triangles.filter((triangle) => middle(triangle, best.axis) < best.border);
      const right = triangles.filter((triangle) => middle(triangle, best.axis) >= best.border);
      if (left.length > 0 && right.length > 0) return [left, right];
    }
    const sorted = triangles.toSorted((a, b) => middle(a, widest.axis) - middle(b, widest.axis));
    const half = sorted.length >> 1;
    return [sorted.slice(0, half), sorted.slice(half)];
  };

  interface Node {
    box: number[];
    /** Place of the first of two children, or of the first triangle. */
    first: number;
    /** 0 when it has children. */
    count: number;
  }
  const nodes: Node[] = [];
  const order: number[] = [];
  const fill = (place: number, triangles: number[], depth: number) => {
    const node: Node = { box: boxOf(triangles), first: order.length, count: triangles.length };
    nodes[place] = node;
    if (triangles.length <= LEAF_SIZE) {
      order.push(...triangles);
      return;
    }
    const [left, right] = split(triangles, depth);
    node.first = nodes.length;
    node.count = 0;
    nodes.length += 2;
    fill(node.first, left, depth + 1);
    fill(node.first + 1, right, depth + 1);
  };
  fill(0, Array.from({ length: count }, (_, i) => i), 0);

  const treeLength = 2 * nodes.length;
  const packed = new Uint32Array(4 * (treeLength + 3 * count));
  const floats = new Float32Array(packed.buffer);
  nodes.forEach(({ box, first, count: size }, i) => {
    floats.set(box.slice(0, 3), 8 * i);
    packed[8 * i + 3] = size > 0 ? treeLength + 3 * first : 2 * first;
    floats.set(box.slice(3), 8 * i + 4);
    packed[8 * i + 7] = size;
  });
  order.forEach((triangle, i) => {
    for (let corner = 0; corner < 3; corner++) {
      const from = 9 * triangle + 3 * corner;
      const to = 4 * (treeLength + 3 * i + corner);
      floats.set(corners.subarray(from, from + 3), to);
      packed[to + 3] = packNormal(normals[from]!, normals[from + 1]!, normals[from + 2]!);
    }
  });
  return { packed, treeLength };
}

/** Every distance at which a ray in the model's own space meets a triangle, the nearest first. */
export function crossModel({ corners }: Model, o: Vec3, d: Vec3): number[] {
  const found: number[] = [];
  for (let i = 0; i < corners.length; i += 9) {
    const ax = corners[i]!;
    const ay = corners[i + 1]!;
    const az = corners[i + 2]!;
    const ux = corners[i + 3]! - ax;
    const uy = corners[i + 4]! - ay;
    const uz = corners[i + 5]! - az;
    const vx = corners[i + 6]! - ax;
    const vy = corners[i + 7]! - ay;
    const vz = corners[i + 8]! - az;
    const px = d[1] * vz - d[2] * vy;
    const py = d[2] * vx - d[0] * vz;
    const pz = d[0] * vy - d[1] * vx;
    const inverse = 1 / (ux * px + uy * py + uz * pz);
    const sx = o[0] - ax;
    const sy = o[1] - ay;
    const sz = o[2] - az;
    const a = (sx * px + sy * py + sz * pz) * inverse;
    if (!(a >= 0 && a <= 1)) continue;
    const qx = sy * uz - sz * uy;
    const qy = sz * ux - sx * uz;
    const qz = sx * uy - sy * ux;
    const b = (d[0] * qx + d[1] * qy + d[2] * qz) * inverse;
    if (!(b >= 0 && a + b <= 1)) continue;
    const t = (vx * qx + vy * qy + vz * qz) * inverse;
    if (t > 0) found.push(t);
  }
  return found.sort((a, b) => a - b);
}
