import type { PageContent, Rect, Run, Shape } from '@/services/send/conversion/pdf/types';

export const WIDTH = 595;
export const HEIGHT = 842;
export const LEFT = 57;
export const RIGHT = 539;
export const LEADING = 14.3;

/** A run whose width is `chars * size * 0.5` unless given. */
export const run = (text: string, x: number, y: number, extra: Partial<Run> = {}): Run => {
  const size = extra.size ?? 10;
  return {
    text,
    x,
    y,
    size,
    width: text.length * size * 0.5,
    font: 'Body-Regular',
    bold: false,
    italic: false,
    mono: false,
    math: false,
    ...extra,
  };
};

/** A justified line: reaches the right margin. */
export const full = (text: string, y: number, extra: Partial<Run> = {}, x = LEFT): Run =>
  run(text, x, y, { width: RIGHT - x, ...extra });

export const shape = (
  rect: [number, number, number, number],
  extra: Partial<Shape> = {},
): Shape => ({
  x0: rect[0],
  y0: rect[1],
  x1: rect[2],
  y1: rect[3],
  kind: 'fill',
  color: '#cccccc',
  ...extra,
});

export const page = (runs: Run[], extra: Partial<PageContent> = {}): PageContent => ({
  index: 0,
  width: WIDTH,
  height: HEIGHT,
  runs,
  shapes: [],
  forms: [] as Rect[],
  dests: [],
  outline: [],
  inks: [],
  ...extra,
});

/** Filler paragraph lines, so that statistics have a body text to measure. */
export const body = (from: number, count: number): Run[] =>
  Array.from({ length: count }, (_, i) =>
    full(
      'lorem ipsum dolor sit amet consectetur adipiscing elit sed do eiusmod tempor',
      from + i * LEADING,
    ),
  );
