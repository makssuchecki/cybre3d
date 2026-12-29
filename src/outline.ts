import { decodeModel, encodeModel, MAX_TRIANGLES, type Model } from './model';

export type Point = readonly [number, number];

/** Closed lines that are filled together. y points down, as on the screen. */
export interface Part {
  loops: Point[][];
  /** Whether a loop inside another one is always a hole. Otherwise only when it goes round the other way. */
  isEvenOdd: boolean;
}

/** Steps along the longest side. Points move onto this grid, so the pieces of a shape fit without gaps. */
const GRID = 4096;
const MAX_EDGES = 4000;
/** Corners sharper than this stay corners when a drawn line is smoothed. */
const CORNER = Math.cos((50 * Math.PI) / 180);

const distance = (a: Point, b: Point) => Math.hypot(a[0] - b[0], a[1] - b[1]);

/** How far a point is from the line between two others. */
function distanceToLine(p: Point, a: Point, b: Point): number {
  const length = distance(a, b);
  if (length === 0) return distance(p, a);
  const along = ((p[0] - a[0]) * (b[0] - a[0]) + (p[1] - a[1]) * (b[1] - a[1])) / length ** 2;
  const t = Math.min(1, Math.max(0, along));
  return distance(p, [a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1])]);
}

/** Leaves out the points of a closed line that change it by less than the tolerance. */
export function simplifyLoop(loop: Point[], tolerance: number): Point[] {
  if (loop.length < 4) return loop;
  const farthestFrom = (from: Point) =>
    loop.reduce((best, point, i) => (distance(point, from) > distance(loop[best]!, from) ? i : best), 0);
  // Starts at two points that surely belong to it.
  const start = farthestFrom(loop[0]!);
  const points = [...loop.slice(start), ...loop.slice(0, start), loop[start]!];
  const other = (farthestFrom(loop[start]!) - start + loop.length) % loop.length;
  const kept = new Set([0, other]);
  const waiting: [number, number][] = [
    [0, other],
    [other, points.length - 1],
  ];
  for (let range = waiting.pop(); range; range = waiting.pop()) {
    const [from, to] = range;
    let farthest = { at: 0, away: tolerance };
    for (let i = from + 1; i < to; i++) {
      const away = distanceToLine(points[i]!, points[from]!, points[to]!);
      if (away > farthest.away) farthest = { at: i, away };
    }
    if (farthest.at === 0) continue;
    kept.add(farthest.at);
    waiting.push([from, farthest.at], [farthest.at, to]);
  }
  return [...kept].sort((a, b) => a - b).map((i) => points[i]!);
}

/** Rounds a closed line everywhere but at its corners. */
export function smoothLoop(loop: Point[]): Point[] {
  let points = loop.map((at, i) => {
    const [before, after] = [loop.at(i - 1)!, loop[(i + 1) % loop.length]!];
    const turn =
      ((at[0] - before[0]) * (after[0] - at[0]) + (at[1] - before[1]) * (after[1] - at[1])) /
      (distance(before, at) * distance(at, after) || 1);
    return { at, isCorner: turn < CORNER };
  });
  const between = (a: Point, b: Point, t: number): Point => [a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1])];
  for (let round = 0; round < 2; round++) {
    points = points.flatMap((point, i) => {
      if (point.isCorner) return [point];
      const [before, after] = [points.at(i - 1)!, points[(i + 1) % points.length]!];
      return [
        { at: between(point.at, before.at, 0.25), isCorner: false },
        { at: between(point.at, after.at, 0.25), isCorner: false },
      ];
    });
  }
  return points.map(({ at }) => at);
}

interface Edge {
  /** y0 is below y1. */
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  part: number;
  direction: 1 | -1;
}
/** A piece with a flat top and bottom: where its left and right side are at both. */
interface Piece {
  low: [number, number];
  high: [number, number];
  left: Edge;
  right: Edge;
  /** The level it starts at. */
  from: number;
}

const xAt = ({ x0, y0, x1, y1 }: Edge, y: number) => (y === y0 ? x0 : y === y1 ? x1 : x0 + ((y - y0) * (x1 - x0)) / (y1 - y0));

/** The sides of all parts on the grid, with y pointing up. Undefined when there are too many. */
function edgesOf(parts: Part[], tolerance: number): Edge[] | undefined {
  const all = parts.flatMap(({ loops }) => loops.flat());
  const reachOf = (axis: 0 | 1) => all.reduce(([low, high], p) => [Math.min(low!, p[axis]), Math.max(high!, p[axis])], [Infinity, -Infinity]);
  const [left, right] = reachOf(0) as [number, number];
  const [top, bottom] = reachOf(1) as [number, number];
  const side = Math.max(right - left, bottom - top);
  if (!(side > 0) || !Number.isFinite(side)) throw new Error('the shape has no size');

  const edges: Edge[] = [];
  for (const [part, { loops }] of parts.entries()) {
    for (const loop of loops) {
      const points = simplifyLoop(loop, tolerance * side).map(([x, y]) => [
        Math.round(((x - left) / side) * GRID),
        Math.round(((bottom - y) / side) * GRID),
      ]);
      points.forEach(([ax, ay], i) => {
        const [bx, by] = points[(i + 1) % points.length]! as [number, number];
        if (ay === by) return;
        edges.push(
          ay! < by
            ? { x0: ax!, y0: ay!, x1: bx, y1: by, part, direction: 1 }
            : { x0: bx, y0: by, x1: ax!, y1: ay!, part, direction: -1 },
        );
      });
      if (edges.length > MAX_EDGES) return undefined;
    }
  }
  return edges;
}

/** Every height where something begins, ends or crosses. */
function levelsOf(edges: Edge[]): number[] {
  const levels = new Set(edges.flatMap(({ y0, y1 }) => [y0, y1]));
  for (const [i, a] of edges.entries()) {
    for (let j = i + 1; j < edges.length; j++) {
      const b = edges[j]!;
      const low = Math.max(a.y0, b.y0);
      const high = Math.min(a.y1, b.y1);
      if (low >= high) continue;
      const before = xAt(a, low) - xAt(b, low);
      const after = xAt(a, high) - xAt(b, high);
      if (before * after < 0) levels.add(Math.round(low + ((high - low) * before) / (before - after)));
    }
  }
  return [...levels].sort((a, b) => a - b);
}

/** Cuts the filled area between two levels into pieces, from left to right. */
function piecesBetween(low: number, high: number, edges: Edge[], parts: Part[], isAnyEnough: boolean): Piece[] {
  const middle = (low + high) / 2;
  const crossed = edges
    .filter(({ y0, y1 }) => y0 <= low && y1 >= high)
    .map((edge) => ({ edge, x: xAt(edge, middle) }))
    .sort((a, b) => a.x - b.x);
  const windings = new Map<number, number>();
  const isFilled = () => {
    let count = 0;
    for (const [part, winding] of windings) if (parts[part]!.isEvenOdd ? winding % 2 !== 0 : winding !== 0) count++;
    return isAnyEnough ? count > 0 : count % 2 === 1;
  };
  const pieces: Piece[] = [];
  let start: Edge | undefined;
  for (const { edge } of crossed) {
    windings.set(edge.part, (windings.get(edge.part) ?? 0) + edge.direction);
    if (isFilled()) {
      start ??= edge;
    } else if (start) {
      const ends = (y: number): [number, number] => [xAt(start!, y), Math.max(xAt(start!, y), xAt(edge, y))];
      pieces.push({ low: ends(low), high: ends(high), left: start, right: edge, from: low });
      start = undefined;
    }
  }
  return pieces;
}

/** Gives a flat shape a thickness, compared to its longest side. The surface is closed. */
function thicken(parts: Part[], edges: Edge[], isAnyEnough: boolean, thickness: number): Float32Array | undefined {
  const half = (thickness * GRID) / 2;
  const numbers: number[] = [];
  /** Four corners, against the clock when seen from outside. */
  const addSide = (...corners: [number, number, number][]) => {
    for (const i of [0, 1, 2, 0, 2, 3]) numbers.push(...corners[i]!);
  };
  const levels = levelsOf(edges);
  let below: Piece[] = [];
  for (const [i, low] of levels.entries()) {
    const high = levels[i + 1];
    const pieces = high === undefined ? [] : piecesBetween(low, high, edges, parts, isAnyEnough);
    for (const piece of below) {
      // One that goes on between the same two edges stays in one piece.
      const next = pieces.find(({ left, right }) => left === piece.left && right === piece.right);
      if (next) {
        next.low = piece.low;
        next.from = piece.from;
        continue;
      }
      const { low: [a, b], high: [d, c], from } = piece;
      addSide([a, from, half], [b, from, half], [c, low, half], [d, low, half]);
      addSide([b, from, -half], [a, from, -half], [d, low, -half], [c, low, -half]);
      addSide([a, from, -half], [a, from, half], [d, low, half], [d, low, -half]);
      addSide([b, from, half], [b, from, -half], [c, low, -half], [c, low, half]);
    }
    // Flat sides, where there is something only above or only below this level.
    const ends = [
      ...below.flatMap(({ high: [from, to] }) => [{ x: from, below: 1, above: 0 }, { x: to, below: -1, above: 0 }]),
      ...pieces.flatMap(({ left, right }) => {
        const from = xAt(left, low);
        return [{ x: from, below: 0, above: 1 }, { x: Math.max(from, xAt(right, low)), below: 0, above: -1 }];
      }),
    ].sort((a, b) => a.x - b.x);
    let isBelow = 0;
    let isAbove = 0;
    ends.forEach((end, k) => {
      isBelow += end.below;
      isAbove += end.above;
      const next = ends[k + 1]?.x ?? end.x;
      if (next <= end.x || isBelow > 0 === isAbove > 0) return;
      const [from, to] = isBelow > 0 ? [end.x, next] : [next, end.x];
      addSide([from, low, half], [to, low, half], [to, low, -half], [from, low, -half]);
    });
    below = pieces;
    if (numbers.length > 9 * MAX_TRIANGLES) return undefined;
  }
  return Float32Array.from(numbers);
}

/**
 * Makes a solid of a flat shape. Where parts overlap there is a hole, unless isAnyEnough.
 * Throws when nothing is left of it.
 */
export function modelFromParts(name: string, parts: Part[], thickness: number, isAnyEnough: boolean): Model {
  // Leaves out more and more until the rest is small enough.
  for (let tolerance = 0.0015; tolerance < 0.1; tolerance *= 1.7) {
    const edges = edgesOf(parts, tolerance);
    const positions = edges && thicken(parts, edges, isAnyEnough, thickness);
    if (!positions) continue;
    if (positions.length === 0) throw new Error(tolerance > 0.002 ? 'the shape is too complicated' : 'there is no shape in it');
    return decodeModel(name, encodeModel(positions));
  }
  throw new Error('the shape is too complicated');
}
