import { area, intersect, isEmpty } from './geometry';
import type { Rect, Shape } from './types';

type Matrix = readonly number[];

export const multiply = (m: Matrix, n: Matrix): Matrix => [
  m[0]! * n[0]! + m[2]! * n[1]!,
  m[1]! * n[0]! + m[3]! * n[1]!,
  m[0]! * n[2]! + m[2]! * n[3]!,
  m[1]! * n[2]! + m[3]! * n[3]!,
  m[0]! * n[4]! + m[2]! * n[5]! + m[4]!,
  m[1]! * n[4]! + m[3]! * n[5]! + m[5]!,
];

const transformBox = (m: Matrix, box: ArrayLike<number>): Rect => {
  const xs: number[] = [];
  const ys: number[] = [];
  for (const x of [box[0]!, box[2]!]) {
    for (const y of [box[1]!, box[3]!]) {
      xs.push(m[0]! * x + m[2]! * y + m[4]!);
      ys.push(m[1]! * x + m[3]! * y + m[5]!);
    }
  }
  return {
    x0: Math.min(...xs),
    y0: Math.min(...ys),
    x1: Math.max(...xs),
    y1: Math.max(...ys),
  };
};

const UNIT_SQUARE = [0, 0, 1, 1];
/** A form covering this much of the page wraps the page; it isn't a figure. */
const PAGE_FORM_SHARE = 0.85;

const isMatrix = (value: unknown): value is number[] =>
  !!value && (value as ArrayLike<number>).length === 6;
const isBox = (value: unknown): value is ArrayLike<number> =>
  !!value && (value as ArrayLike<number>).length === 4;

const isWhite = (color: string | undefined) => !!color && /^#f[d-f]f[d-f]f[d-f]$/i.test(color);

/**
 * Walk a PDF.js operator list and say where on the page anything but text is
 * drawn. Only bounding boxes are kept: that is enough to find figures, boxes
 * and rules, and it stays small for a page with thousands of paths.
 */
export const extractGraphics = (
  fnArray: ArrayLike<number>,
  argsArray: ArrayLike<unknown>,
  OPS: Record<string, number>,
  viewportTransform: Matrix,
  width: number,
  height: number,
): { shapes: Shape[]; forms: Rect[] } => {
  const shapes: Shape[] = [];
  const forms: Rect[] = [];
  const pageArea = width * height;

  let state = {
    ctm: viewportTransform,
    clip: { x0: 0, y0: 0, x1: width, y1: height } as Rect,
    fill: '#000000' as string | undefined,
    stroke: '#000000' as string | undefined,
    form: undefined as number | undefined,
  };
  const stack: (typeof state)[] = [];
  const save = () => stack.push({ ...state });
  const restore = () => {
    state = stack.pop() ?? state;
  };
  let clipNext = false;

  const add = (rect: Rect, kind: Shape['kind'], color?: string) => {
    const visible = intersect(rect, state.clip);
    if (isEmpty(visible)) return;
    shapes.push({ ...visible, kind, color, ...(state.form !== undefined && { form: state.form }) });
  };
  const enterForm = (box: unknown) => {
    if (!isBox(box)) return;
    state.clip = intersect(state.clip, transformBox(state.ctm, box));
    if (state.form === undefined && area(state.clip) < PAGE_FORM_SHARE * pageArea) {
      state.form = forms.push(state.clip) - 1;
    }
  };

  const strokes = new Set([OPS['stroke'], OPS['closeStroke']]);
  const fills = new Set([OPS['fill'], OPS['eoFill']]);
  const images = new Set(
    [
      'paintImageXObject',
      'paintInlineImageXObject',
      'paintImageMaskXObject',
      'paintSolidColorImageMask',
    ].map((name) => OPS[name]),
  );

  for (let i = 0; i < fnArray.length; i++) {
    const fn = fnArray[i]!;
    const args = argsArray[i] as unknown[] | null;
    if (fn === OPS['save']) save();
    else if (fn === OPS['restore']) restore();
    else if (fn === OPS['transform']) state.ctm = multiply(state.ctm, args as number[]);
    else if (fn === OPS['setFillRGBColor']) state.fill = args![0] as string;
    else if (fn === OPS['setStrokeRGBColor']) state.stroke = args![0] as string;
    else if (fn === OPS['setFillColorN']) state.fill = undefined;
    else if (fn === OPS['setStrokeColorN']) state.stroke = undefined;
    else if (fn === OPS['beginGroup']) {
      save();
      const group = args![0] as { matrix?: unknown; bbox?: unknown };
      const { ctm } = state;
      if (isMatrix(group.matrix)) state.ctm = multiply(ctm, group.matrix);
      enterForm(group.bbox);
      state.ctm = ctm;
    } else if (fn === OPS['paintFormXObjectBegin']) {
      save();
      if (isMatrix(args![0])) state.ctm = multiply(state.ctm, args![0]);
      enterForm(args![1]);
    } else if (fn === OPS['endGroup'] || fn === OPS['paintFormXObjectEnd']) restore();
    else if (fn === OPS['clip'] || fn === OPS['eoClip']) clipNext = true;
    else if (fn === OPS['constructPath']) {
      const [paint, , box] = args as [number, unknown, unknown];
      const rect = isBox(box) ? transformBox(state.ctm, box) : null;
      if (rect && paint !== OPS['endPath']) {
        if (strokes.has(paint)) add(rect, 'stroke', state.stroke);
        else if (!isWhite(state.fill)) add(rect, 'fill', state.fill);
        else if (!fills.has(paint)) add(rect, 'stroke', state.stroke);
      }
      if (clipNext) {
        if (rect) state.clip = intersect(state.clip, rect);
        clipNext = false;
      }
    } else if (images.has(fn)) add(transformBox(state.ctm, UNIT_SQUARE), 'image');
    else if (fn === OPS['paintImageXObjectRepeat']) {
      const [, scaleX, scaleY, positions] = args as [unknown, number, number, ArrayLike<number>];
      for (let j = 0; j < positions.length; j += 2) {
        const placed = multiply(state.ctm, [
          scaleX,
          0,
          0,
          scaleY,
          positions[j]!,
          positions[j + 1]!,
        ]);
        add(transformBox(placed, UNIT_SQUARE), 'image');
      }
    } else if (fn === OPS['paintImageMaskXObjectGroup']) {
      for (const { transform } of args![0] as { transform: number[] }[]) {
        add(transformBox(multiply(state.ctm, transform), UNIT_SQUARE), 'image');
      }
    } else if (fn === OPS['shadingFill']) add(state.clip, 'fill');
  }
  return { shapes, forms };
};
