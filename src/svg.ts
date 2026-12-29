import type { Model } from './model';
import { modelFromParts, type Part, type Point } from './outline';

const MAX_TEXT = 3_000_000;
const MAX_POINTS = 200_000;
const THICKNESS = 0.2;

/** a, b, c, d, e, f as in the matrix() of SVG. */
type Matrix = readonly [number, number, number, number, number, number];
const IDENTITY: Matrix = [1, 0, 0, 1, 0, 0];
const multiply = (m: Matrix, n: Matrix): Matrix => [
  m[0] * n[0] + m[2] * n[1],
  m[1] * n[0] + m[3] * n[1],
  m[0] * n[2] + m[2] * n[3],
  m[1] * n[2] + m[3] * n[3],
  m[0] * n[4] + m[2] * n[5] + m[4],
  m[1] * n[4] + m[3] * n[5] + m[5],
];

const NUMBER = /[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?/gi;
const numbersIn = (text: string) => (text.match(NUMBER) ?? []).map(Number);

function matrixOf(transform: string): Matrix {
  let result = IDENTITY;
  for (const [, name, values] of transform.matchAll(/(\w+)\s*\(([^)]*)\)/g)) {
    const [a = 0, b, c, d = 0, e = 0, f = 0] = numbersIn(values!);
    const angle = (a * Math.PI) / 180;
    const [cos, sin] = [Math.cos(angle), Math.sin(angle)];
    if (name === 'matrix') result = multiply(result, [a, b ?? 0, c ?? 0, d, e, f]);
    else if (name === 'translate') result = multiply(result, [1, 0, 0, 1, a, b ?? 0]);
    else if (name === 'scale') result = multiply(result, [a, 0, 0, b ?? a, 0, 0]);
    else if (name === 'skewX') result = multiply(result, [1, 0, Math.tan(angle), 1, 0, 0]);
    else if (name === 'skewY') result = multiply(result, [1, Math.tan(angle), 0, 1, 0, 0]);
    else if (name === 'rotate') {
      const [x, y] = [b ?? 0, c ?? 0];
      result = multiply(result, [cos, sin, -sin, cos, x - cos * x + sin * y, y - sin * x - cos * y]);
    }
  }
  return result;
}

/** Points along an elliptical arc, as the SVG specification describes it. */
function arc(from: Point, rx: number, ry: number, turn: number, isLarge: boolean, isSweep: boolean, to: Point): Point[] {
  if (rx === 0 || ry === 0 || (from[0] === to[0] && from[1] === to[1])) return [to];
  const [cos, sin] = [Math.cos((turn * Math.PI) / 180), Math.sin((turn * Math.PI) / 180)];
  const [dx, dy] = [(from[0] - to[0]) / 2, (from[1] - to[1]) / 2];
  const [x, y] = [cos * dx + sin * dy, cos * dy - sin * dx];
  // Too small a radius grows until the arc reaches both ends.
  const grow = Math.max(1, Math.sqrt((x / rx) ** 2 + (y / ry) ** 2));
  const [a, b] = [Math.abs(rx) * grow, Math.abs(ry) * grow];
  const rest = (a * b) ** 2 - (a * y) ** 2 - (b * x) ** 2;
  const factor = Math.sqrt(Math.max(0, rest / ((a * y) ** 2 + (b * x) ** 2))) * (isLarge === isSweep ? -1 : 1);
  const [cx, cy] = [(factor * a * y) / b, (-factor * b * x) / a];
  const start = Math.atan2((y - cy) / b, (x - cx) / a);
  let sweep = Math.atan2((-y - cy) / b, (-x - cx) / a) - start;
  if (isSweep && sweep < 0) sweep += 2 * Math.PI;
  if (!isSweep && sweep > 0) sweep -= 2 * Math.PI;
  const steps = Math.max(2, Math.ceil(Math.abs(sweep) / 0.12));
  return Array.from({ length: steps }, (_, i): Point => {
    if (i === steps - 1) return to;
    const angle = start + (sweep * (i + 1)) / steps;
    const [px, py] = [a * Math.cos(angle) + cx, b * Math.sin(angle) + cy];
    return [cos * px - sin * py + (from[0] + to[0]) / 2, sin * px + cos * py + (from[1] + to[1]) / 2];
  });
}

/** The two flags of an arc may stand right next to the number behind them. */
function arcNumbers(text: string): number[] {
  const number = /[\s,]*([+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)/iy;
  const flag = /[\s,]*([01])/y;
  const values: number[] = [];
  for (let at = 0; ; ) {
    const pattern = [3, 4].includes(values.length % 7) ? flag : number;
    pattern.lastIndex = at;
    const found = pattern.exec(text);
    if (!found) return values;
    values.push(Number(found[1]));
    at = pattern.lastIndex;
  }
}

/** How many numbers each command takes. */
const COUNTS: Record<string, number> = { M: 2, L: 2, H: 1, V: 1, C: 6, S: 4, Q: 4, T: 2, A: 7, Z: 0 };
const CURVE_STEPS = 14;

/** The closed lines of a path. Curves become short straight pieces. */
function loopsOf(path: string): Point[][] {
  const loops: Point[][] = [];
  let loop: Point[] = [];
  let at: Point = [0, 0];
  let start: Point = [0, 0];
  /** The last control point, which S and T mirror. */
  let control: Point | undefined;
  let last = '';
  const finish = () => {
    if (loop.length > 2) loops.push(loop);
    loop = [];
  };
  const curve = (points: Point[]) => {
    const all = [at, ...points];
    for (let step = 1; step <= CURVE_STEPS; step++) {
      const t = step / CURVE_STEPS;
      let rest: Point[] = all;
      while (rest.length > 1) {
        const before = rest;
        rest = before.slice(1).map((p, i): Point => [before[i]![0] + t * (p[0] - before[i]![0]), before[i]![1] + t * (p[1] - before[i]![1])]);
      }
      loop.push(rest[0]!);
    }
  };

  for (const [, letter, text] of path.matchAll(/([MLHVCSQTAZ])([^MLHVCSQTAZ]*)/gi)) {
    let command = letter!.toUpperCase();
    const isRelative = letter !== command;
    const count = COUNTS[command]!;
    const values = command === 'A' ? arcNumbers(text!) : numbersIn(text!);
    if (command === 'Z') {
      finish();
      at = start;
      last = 'Z';
      continue;
    }
    for (let i = 0; i + count <= values.length; i += count) {
      const v = values.slice(i, i + count);
      const [ox, oy] = isRelative ? at : [0, 0];
      const point = (k: number): Point => [ox + v[k]!, oy + v[k + 1]!];
      const mirrored = (after: string): Point =>
        control && after.includes(last) ? [2 * at[0] - control[0], 2 * at[1] - control[1]] : at;
      let next: Point;
      let nextControl: Point | undefined;
      if (command === 'M') {
        finish();
        next = point(0);
        start = next;
        loop.push(next);
      } else {
        if (loop.length === 0) loop.push(at); // goes on after a Z
        if (command === 'H') loop.push((next = [ox + v[0]!, at[1]]));
        else if (command === 'V') loop.push((next = [at[0], oy + v[0]!]));
        else if (command === 'C') curve([point(0), (nextControl = point(2)), (next = point(4))]);
        else if (command === 'S') curve([mirrored('CS'), (nextControl = point(0)), (next = point(2))]);
        else if (command === 'Q') curve([(nextControl = point(0)), (next = point(2))]);
        else if (command === 'T') curve([(nextControl = mirrored('QT')), (next = point(0))]);
        else if (command === 'A') loop.push(...arc(at, v[0]!, v[1]!, v[2]!, v[3] === 1, v[4] === 1, (next = point(5))));
        else loop.push((next = point(0)));
      }
      at = next;
      control = nextControl;
      last = command;
      if (command === 'M') command = 'L'; // more points behind an M are lines
    }
  }
  finish();
  return loops;
}

/** Every basic shape as a path. */
function pathOf(tag: string, attributes: Map<string, string>): string {
  const value = (name: string) => numbersIn(attributes.get(name) ?? '')[0] ?? 0;
  const oval = (cx: number, cy: number, rx: number, ry: number) =>
    rx > 0 && ry > 0 ? `M${cx - rx} ${cy}A${rx} ${ry} 0 1 1 ${cx + rx} ${cy}A${rx} ${ry} 0 1 1 ${cx - rx} ${cy}Z` : '';
  switch (tag) {
    case 'path':
      return attributes.get('d') ?? '';
    case 'polygon':
    case 'polyline':
      return `M${attributes.get('points') ?? ''}Z`;
    case 'circle':
      return oval(value('cx'), value('cy'), value('r'), value('r'));
    case 'ellipse':
      return oval(value('cx'), value('cy'), value('rx'), value('ry'));
    case 'rect': {
      const [x, y, width, height] = [value('x'), value('y'), value('width'), value('height')];
      const rx = Math.min(width / 2, value('rx') || value('ry'));
      const ry = Math.min(height / 2, value('ry') || value('rx'));
      if (!(rx > 0 && ry > 0)) return `M${x} ${y}h${width}v${height}h${-width}Z`;
      const round = (dx: number, dy: number) => `a${rx} ${ry} 0 0 1 ${dx} ${dy}`;
      return `M${x + rx} ${y}h${width - 2 * rx}${round(rx, ry)}v${height - 2 * ry}${round(-rx, ry)}h${2 * rx - width}${round(-rx, -ry)}v${2 * ry - height}${round(rx, -ry)}Z`;
    }
    default:
      return '';
  }
}

/** Has nothing to show by itself. */
const HIDDEN = ['defs', 'clipPath', 'mask', 'symbol', 'pattern', 'marker', 'metadata', 'title', 'desc', 'style', 'script', 'foreignObject'];

interface Tag {
  name: string;
  attributes: Map<string, string>;
  /** Opens an element, closes one, or both at once. */
  opens: boolean;
  closes: boolean;
}

/** The tags of an XML text, in their order. Only reads: the browser never gets to see the file as a page. */
function* tagsOf(text: string): Generator<Tag> {
  // Each of them only looks at one place, so no text can keep them busy for long.
  const start = /<(\/?)([\w:.-]+)/y;
  const attribute = /\s*([\w:.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/y;
  const end = /\s*(\/?)>/y;
  const readAt = (pattern: RegExp, at: number) => {
    pattern.lastIndex = at;
    return pattern.exec(text);
  };
  for (let at = text.indexOf('<'); at >= 0; at = text.indexOf('<', at)) {
    const skipped = [['<!--', '-->'], ['<![CDATA[', ']]>'], ['<!', '>'], ['<?', '>']].find(([from]) => text.startsWith(from!, at));
    if (skipped) {
      const until = text.indexOf(skipped[1]!, at);
      if (until < 0) return;
      at = until + 1;
      continue;
    }
    const opening = readAt(start, at);
    if (!opening) throw new Error('the picture is damaged');
    at = start.lastIndex;
    const attributes = new Map<string, string>();
    for (let found = readAt(attribute, at); found; found = readAt(attribute, at)) {
      attributes.set(found[1]!, found[2] ?? found[3] ?? '');
      at = attribute.lastIndex;
    }
    const ending = readAt(end, at);
    if (!ending) throw new Error('the picture is damaged');
    at = end.lastIndex;
    yield { name: opening[2]!.replace(/^svg:/, ''), attributes, opens: !opening[1], closes: Boolean(opening[1] || ending[1]) };
  }
}

/** Makes a solid of the filled shapes in an SVG file, which can come from anybody. Nothing in it is run, shown or loaded. */
export function modelFromSvg(name: string, text: string): Model {
  if (text.length > MAX_TEXT) throw new Error('the file is too large');
  const parts: Part[] = [];
  let count = 0;
  const open = [{ name: '', matrix: IDENTITY, isFilled: true, isEvenOdd: false, isHidden: false }];
  for (const { name: tag, attributes, opens, closes } of tagsOf(text)) {
    if (opens) {
      if (open.length === 1 && tag !== 'svg') throw new Error('this is not an SVG picture');
      if (open.length > 200) throw new Error('the picture is too complicated');
      const outer = open.at(-1)!;
      const style = (property: string) =>
        new RegExp(`(?:^|;)\\s*${property}\\s*:\\s*([^;]+)`).exec((attributes.get('style') ?? '').slice(0, 1000))?.[1]?.trim() ?? attributes.get(property);
      const fill = style('fill') ?? 'inherit';
      const rule = style('fill-rule') ?? 'inherit';
      const inner = {
        name: tag,
        matrix: multiply(outer.matrix, matrixOf((attributes.get('transform') ?? '').slice(0, 1000))),
        isFilled: fill === 'inherit' ? outer.isFilled : fill !== 'none' && fill !== 'transparent',
        isEvenOdd: rule === 'inherit' ? outer.isEvenOdd : rule === 'evenodd',
        isHidden: outer.isHidden || HIDDEN.includes(tag) || style('display') === 'none',
      };
      open.push(inner);
      if (inner.isFilled && !inner.isHidden) {
        const m = inner.matrix;
        const loops = loopsOf(pathOf(tag, attributes)).map((loop) =>
          loop.map(([x, y]): Point => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]]),
        );
        count += loops.reduce((sum, loop) => sum + loop.length, 0);
        if (count > MAX_POINTS) throw new Error('the picture is too complicated');
        if (loops.flat(2).some((number) => !(Math.abs(number) < 1e9))) throw new Error('the picture is damaged');
        if (loops.length > 0) parts.push({ loops, isEvenOdd: inner.isEvenOdd });
      }
    }
    if (closes && open.length > 1 && open.at(-1)!.name === tag) open.pop();
  }
  const visible = withoutBackground(parts);
  if (visible.length === 0) throw new Error('it has no filled shapes. Turn its lines into outlines first');
  return modelFromParts(name, visible, THICKNESS, true);
}

/** A plain rectangle behind everything else would hide the shape. */
function withoutBackground(parts: Part[]): Part[] {
  const boxOf = (some: Part[]) => {
    const box = [Infinity, Infinity, -Infinity, -Infinity];
    for (const [x, y] of some.flatMap(({ loops }) => loops.flat())) {
      box[0] = Math.min(box[0]!, x);
      box[1] = Math.min(box[1]!, y);
      box[2] = Math.max(box[2]!, x);
      box[3] = Math.max(box[3]!, y);
    }
    return box;
  };
  const whole = boxOf(parts);
  const isBackground = (part: Part) =>
    part.loops.length === 1 &&
    part.loops[0]!.length <= 5 &&
    boxOf([part]).every((value, i) => value === whole[i]) &&
    part.loops[0]!.every(([x, y]) => (x === whole[0] || x === whole[2]) && (y === whole[1] || y === whole[3]));
  const rest = parts.filter((part) => !isBackground(part));
  return rest.length > 0 ? rest : parts;
}
