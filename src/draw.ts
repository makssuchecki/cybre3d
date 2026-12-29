import type { Model } from './model';
import { modelFromParts, simplifyLoop, smoothLoop, type Part, type Point } from './outline';

const SIDE = 400; // of the drawing area, in its own units
const MIN_STEP = 3;
/** How much a drawn line is cleaned up. */
const TOLERANCES = { smooth: 3, straight: 14 };
const THICKNESSES = { thin: 0.08, medium: 0.22, thick: 0.5 };

const element = <T extends Element>(selector: string) => document.querySelector<T>(selector)!;

/** The other half of a line in the mirror. A line that comes back to its start gets a twin instead. */
function mirrorLine(line: Point[]): Point[][] {
  const twin = line.map(([x, y]): Point => [SIDE - x, y]).reverse();
  const [first, last] = [line[0]!, line.at(-1)!];
  const farthest = Math.max(...line.map((point) => Math.hypot(point[0] - first[0], point[1] - first[1])));
  const isClosed = Math.hypot(last[0] - first[0], last[1] - first[1]) < 0.25 * farthest;
  return isClosed ? [line, twin] : [[...line, ...twin]];
}

/** The window where a person draws the outline of a solid. */
export function createDrawing(onDone: (model: Model) => void) {
  const dialog = element<HTMLDialogElement>('#draw');
  const pad = element<SVGSVGElement>('#pad');
  const filled = element<SVGPathElement>('#pad .filled');
  const live = element<SVGPathElement>('#pad .live');
  const note = element<HTMLElement>('#draw-note');
  const mirror = element<HTMLInputElement>('#mirror');
  const done = element<HTMLButtonElement>('#draw-done');
  const undo = element<HTMLButtonElement>('#draw-undo');

  let lines: Point[][] = [];
  let edge: keyof typeof TOLERANCES = 'smooth';
  let thickness: keyof typeof THICKNESSES = 'medium';

  const partsNow = (): Part[] =>
    lines.map((line) => ({
      isEvenOdd: false,
      loops: (mirror.checked ? mirrorLine(line) : [line]).map((loop) => {
        const simple = simplifyLoop(loop, TOLERANCES[edge]);
        return edge === 'smooth' ? smoothLoop(simple) : simple;
      }),
    }));
  const pathOf = (points: Point[]) => `M${points.map(([x, y]) => `${x.toFixed(1)} ${y.toFixed(1)}`).join('L')}`;
  const show = () => {
    const loops = partsNow().flatMap((part) => part.loops);
    filled.setAttribute('d', loops.map((loop) => `${pathOf(loop)}Z`).join(''));
    live.setAttribute('d', '');
    pad.classList.toggle('mirrored', mirror.checked);
    done.disabled = undo.disabled = lines.length === 0;
    note.textContent =
      lines.length === 0 ? 'Draw an outline in one go. It closes by itself.' : 'Draw inside it for a hole, or beside it for another piece.';
  };

  /** One of several buttons that stays pressed. */
  const choose = <T extends string>(selector: string, start: T, onChoose: (value: T) => void) => {
    const buttons = [...document.querySelectorAll<HTMLButtonElement>(`${selector} button`)];
    const mark = (value: string) => buttons.forEach((each) => each.setAttribute('aria-pressed', String(each.value === value)));
    for (const button of buttons) {
      button.addEventListener('click', () => {
        onChoose(button.value as T);
        mark(button.value);
        show();
      });
    }
    mark(start);
  };
  choose<typeof edge>('#draw-edges', edge, (value) => (edge = value));
  choose<typeof thickness>('#draw-thickness', thickness, (value) => (thickness = value));
  mirror.addEventListener('change', show);

  let line: Point[] | undefined;
  let pointer = -1;
  pad.addEventListener('pointerdown', (event) => {
    if (event.button !== 0 || line) return;
    event.preventDefault();
    pad.setPointerCapture(event.pointerId);
    pointer = event.pointerId;
    line = [];
    extend(event);
  });
  const extend = (event: PointerEvent) => {
    if (!line || event.pointerId !== pointer) return;
    const box = pad.getBoundingClientRect();
    // Safari and Chrome group fast movements into one event.
    const events = event.getCoalescedEvents?.() ?? [];
    for (const { clientX, clientY } of events.length > 0 ? events : [event]) {
      const place = (at: number, from: number, length: number) => Math.min(SIDE, Math.max(0, ((at - from) / length) * SIDE));
      const point: Point = [place(clientX, box.left, box.width), place(clientY, box.top, box.height)];
      const last = line.at(-1);
      if (!last || Math.hypot(point[0] - last[0], point[1] - last[1]) >= MIN_STEP) line.push(point);
    }
    live.setAttribute('d', line.length > 1 ? pathOf(line) : '');
  };
  pad.addEventListener('pointermove', extend);
  const finish = (event: PointerEvent) => {
    if (!line || event.pointerId !== pointer) return;
    const drawn = line;
    line = undefined;
    const spread = (axis: 0 | 1) => Math.max(...drawn.map((point) => point[axis])) - Math.min(...drawn.map((point) => point[axis]));
    if (event.type === 'pointerup' && drawn.length > 4 && spread(0) + spread(1) > 24) lines.push(drawn);
    show();
  };
  pad.addEventListener('pointerup', finish);
  pad.addEventListener('pointercancel', finish);

  undo.addEventListener('click', () => {
    lines.pop();
    show();
  });
  done.addEventListener('click', () => {
    let model: Model;
    try {
      model = modelFromParts('My shape', partsNow(), THICKNESSES[thickness], false);
    } catch {
      note.textContent = 'There is nothing left of it. Try a larger outline.';
      return;
    }
    dialog.close();
    lines = [];
    onDone(model);
  });
  dialog.addEventListener('click', (event) => {
    if (event.target === dialog && lines.length === 0) dialog.close(); // a click beside it
  });

  return {
    open() {
      show();
      dialog.showModal();
    },
    close: () => dialog.close(),
  };
}
