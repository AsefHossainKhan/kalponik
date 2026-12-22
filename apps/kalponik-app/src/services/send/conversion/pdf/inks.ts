import { multiply } from './graphics';

type Matrix = readonly number[];
type Color = readonly [number, number, number];

/** A stretch of text drawn in one colour, on one baseline. */
export interface InkSpan {
  x0: number;
  x1: number;
  y: number;
  color: string;
}

interface Glyph {
  width: number;
  isSpace?: boolean;
}

/**
 * Walk a PDF.js operator list and say in which colour text is drawn where.
 * PDF.js's text content leaves colours out, so this keeps count of the text
 * position the way its canvas does.
 */
export const extractInks = (
  fnArray: ArrayLike<number>,
  argsArray: ArrayLike<unknown>,
  OPS: Record<string, number>,
  viewportTransform: Matrix,
  /** What a font's glyph widths are multiplied by; 0.001 for most. */
  widthScale: (font: string) => number,
): InkSpan[] => {
  const spans: InkSpan[] = [];
  let state = {
    ctm: viewportTransform,
    color: '#000000' as string | undefined,
    text: [1, 0, 0, 1, 0, 0] as Matrix,
    x: 0,
    y: 0,
    lineX: 0,
    lineY: 0,
    leading: 0,
    size: 0,
    unit: 0.001,
    char: 0,
    word: 0,
    stretch: 1,
    rise: 0,
  };
  const stack: (typeof state)[] = [];
  const move = (x: number, y: number) => {
    state.x = state.lineX += x;
    state.y = state.lineY += y;
  };
  const show = (glyphs: (Glyph | number)[]) => {
    let advance = 0;
    for (const glyph of glyphs) {
      advance +=
        typeof glyph === 'number'
          ? (-glyph * state.size) / 1000
          : glyph.width * state.size * state.unit + state.char + (glyph.isSpace ? state.word : 0);
    }
    const place = multiply(state.ctm, state.text);
    const at = (x: number) =>
      [
        place[0]! * x + place[2]! * (state.y + state.rise) + place[4]!,
        place[1]! * x + place[3]! * (state.y + state.rise) + place[5]!,
      ] as const;
    const [x0, y] = at(state.x);
    state.x += advance * state.stretch;
    const [x1, y1] = at(state.x);
    if (state.color && Math.abs(y1 - y) < 1 && x1 > x0) {
      spans.push({ x0, x1, y, color: state.color });
    }
  };

  for (let i = 0; i < fnArray.length; i++) {
    const fn = fnArray[i]!;
    const args = (argsArray[i] ?? []) as unknown[];
    const [a, b] = args as number[];
    if (fn === OPS['save']) stack.push({ ...state });
    else if (fn === OPS['restore'] || fn === OPS['paintFormXObjectEnd']) {
      state = stack.pop() ?? state;
    } else if (fn === OPS['transform']) state.ctm = multiply(state.ctm, args as number[]);
    else if (fn === OPS['paintFormXObjectBegin']) {
      stack.push({ ...state });
      if (args[0]) state.ctm = multiply(state.ctm, args[0] as number[]);
    } else if (fn === OPS['setFillRGBColor']) state.color = args[0] as string;
    else if (fn === OPS['setFillColorN']) state.color = undefined;
    else if (fn === OPS['setFont']) {
      state.size = b!;
      state.unit = widthScale(args[0] as string);
    } else if (fn === OPS['setTextMatrix']) {
      state.text = Array.from(args[0] as ArrayLike<number>);
      state.x = state.y = state.lineX = state.lineY = 0;
    } else if (fn === OPS['beginText']) {
      state.text = [1, 0, 0, 1, 0, 0];
      state.x = state.y = state.lineX = state.lineY = 0;
    } else if (fn === OPS['moveText']) move(a!, b!);
    else if (fn === OPS['setLeadingMoveText']) {
      state.leading = b!;
      move(a!, b!);
    } else if (fn === OPS['setLeading']) state.leading = -a!;
    else if (fn === OPS['nextLine']) move(0, state.leading);
    else if (fn === OPS['setCharSpacing']) state.char = a!;
    else if (fn === OPS['setWordSpacing']) state.word = a!;
    else if (fn === OPS['setHScale']) state.stretch = a! / 100;
    else if (fn === OPS['setTextRise']) state.rise = a!;
    else if (fn === OPS['showText']) show(args[0] as (Glyph | number)[]);
  }
  return spans;
};

export const colorAt = (spans: InkSpan[], x: number, y: number): string | undefined =>
  // What is drawn last lies on top.
  spans.findLast((s) => Math.abs(s.y - y) < 1 && x >= s.x0 && x < s.x1)?.color;

const parse = (ink: string): Color => [
  Number.parseInt(ink.slice(0, 2), 16),
  Number.parseInt(ink.slice(2, 4), 16),
  Number.parseInt(ink.slice(4, 6), 16),
];
const print = (color: Color) =>
  `#${color.map((c) => Math.round(c).toString(16).padStart(2, '0')).join('')}`;

/** The colour as six hex digits, or nothing for plain black or white text,
 *  which takes the colour of the reader's theme. */
export const inkOf = (color: string | undefined): string | undefined => {
  if (!color || !/^#[\da-f]{6}$/i.test(color)) return undefined;
  const ink = color.slice(1).toLowerCase();
  const channels = parse(ink);
  const [low, high] = [Math.min(...channels), Math.max(...channels)];
  const isPlain = high - low < 0x20 && (high < 0x60 || low > 0xe0);
  return isPlain ? undefined : ink;
};

const luminance = (color: Color) => {
  const [r, g, b] = color.map((c) => {
    const share = c / 255;
    return share <= 0.04045 ? share / 12.92 : ((share + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
};
const contrast = (a: Color, b: Color) => {
  const [x, y] = [luminance(a), luminance(b)];
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
};

const LIGHT_PAGE: Color = [255, 255, 255];
const DARK_PAGE: Color = [34, 34, 34];

/** Mix a colour with black or white until it can be read on a page. */
const legible = (color: Color, page: Color, wanted: number): Color => {
  const towards = luminance(page) > 0.5 ? 0 : 255;
  let mixed = color;
  for (let share = 0; share <= 1 && contrast(mixed, page) < wanted; share += 0.05) {
    const mix = (c: number) => c + (towards - c) * share;
    mixed = [mix(color[0]), mix(color[1]), mix(color[2])];
  }
  return mixed;
};

/** Print chooses pale greys freely, so ask less of a colour on a light page. */
const LIGHT_CONTRAST = 2.5;
const DARK_CONTRAST = 4.5;

/** A style rule for text in this colour, on light and on dark pages. */
export const inkRule = (ink: string): string => {
  const light = print(legible(parse(ink), LIGHT_PAGE, LIGHT_CONTRAST));
  const dark = print(legible(parse(ink), DARK_PAGE, DARK_CONTRAST));
  // Without `light-dark`, lean towards the theme's own text colour.
  return (
    `.ink-${ink} { color: color-mix(in srgb, ${light} 60%, currentColor); ` +
    `color: light-dark(${light}, ${dark}); }`
  );
};
