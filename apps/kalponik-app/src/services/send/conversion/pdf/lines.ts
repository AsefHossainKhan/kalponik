import { mode, runRect } from './geometry';
import { appendInlines, toInline } from './inline';
import type { Inline, LinkArea, Rect, Run } from './types';

export interface Line extends Rect {
  runs: Run[];
  text: string;
  /** Baseline of the main text. */
  y: number;
  size: number;
  font: string;
  bold: boolean;
  /** Share of the characters set in a fixed-width font. */
  mono: number;
  /** Share of the characters set in a maths font. */
  math: number;
}

const visible = (text: string) => text.replace(/\s+/g, '');

/** Rough relative widths, enough to tell which word of a run a link covers. */
const charWeight = (char: string) => {
  if (/[iljI.,:;'’|!]/.test(char)) return 0.28;
  if (/[ftr()[\]\- ]/.test(char)) return 0.34;
  if (/[mwMW—]/.test(char)) return 0.85;
  return /\p{Lu}/u.test(char) ? 0.68 : 0.5;
};

/** Where each character of a run starts, and where the last one ends. */
const charEdges = (run: Run): number[] => {
  const edges = [0];
  for (const char of run.text) edges.push(edges.at(-1)! + (run.mono ? 1 : charWeight(char)));
  const scale = run.width / edges.at(-1)!;
  return edges.map((edge) => run.x + edge * scale);
};

/** Give each blank the width it has on the page. PDF.js measures the blanks it
 *  finds between words in the font's own units, which can be 20 times off. */
export const fitBlanks = (runs: Run[]): Run[] =>
  runs.map((run, i) => {
    const next = runs[i + 1];
    if (run.text.trim() || !next || next.x < run.x) return run;
    if (Math.abs(next.y - run.y) > Math.max(next.size, run.size) * 0.6) return run;
    return { ...run, width: next.x - run.x };
  });

/** Cut a run at the words that start close to one of the given places. */
export const splitRunAt = (run: Run, places: number[]): Run[] => {
  const chars = [...run.text];
  const edges = charEdges(run);
  const cuts = chars.flatMap((char, i) =>
    i > 0 &&
    /\s/.test(chars[i - 1]!) &&
    /\S/.test(char) &&
    places.some((x) => Math.abs(edges[i]! - x) < run.size * 0.6)
      ? [i]
      : [],
  );
  // The place is known; where the word starts is only an estimate.
  const placeOf = (i: number) => places.find((x) => Math.abs(edges[i]! - x) < run.size * 0.6)!;
  return [0, ...cuts].map((from, i) => {
    const to = cuts[i] ?? chars.length;
    const text = chars.slice(from, to).join('');
    const x = i > 0 ? placeOf(from) : edges[from]!;
    const end = to < chars.length ? placeOf(to) - run.size * 0.4 : edges[to]!;
    return { ...run, text, x, width: end - x };
  });
};

/** Cut a run where link annotations begin and end, on word boundaries. */
export const splitRunByLinks = (run: Run, areas: LinkArea[]): Run[] => {
  const middle = run.y - run.size * 0.3;
  const right = run.x + run.width;
  const over = areas
    .filter((a) => middle > a.y0 && middle < a.y1 && a.x0 < right - 0.5 && a.x1 > run.x + 0.5)
    .sort((a, b) => a.x0 - b.x0);
  if (over.length === 0 || run.width <= 0) return [run];

  const chars = [...run.text];
  const edges = charEdges(run);
  const xAt = (i: number) => edges[i]!;

  const isWordChar = (char: string | undefined) => !!char && /[\p{L}\p{N}]/u.test(char);
  const nearest = (x: number, isBoundary: (i: number) => boolean) => {
    let best = -1;
    for (let i = 0; i <= chars.length; i++) {
      if (isBoundary(i) && (best < 0 || Math.abs(xAt(i) - x) < Math.abs(xAt(best) - x))) best = i;
    }
    return best;
  };
  // Footnote marks can stand side by side, as in "³⁴" for notes 3 and 4.
  const marks = over.length > 1 && /^[\d*†‡]+$/.test(run.text.trim());
  const startsWord = (i: number) => marks || (isWordChar(chars[i]) && !isWordChar(chars[i - 1]));
  const endsWord = (i: number) => marks || (isWordChar(chars[i - 1]) && !isWordChar(chars[i]));
  // Leader dots are spaced wider than words, so widths say little there; the
  // link of a contents entry covers its title.
  const title = run.text.search(/\s*(?:\.\s*){4,}/);
  const titleEnd = title > 0 ? [...run.text.slice(0, title)].length : undefined;
  const pieces: Run[] = [];
  const push = (from: number, to: number, href?: string) => {
    if (to <= from) return;
    pieces.push({
      ...run,
      text: chars.slice(from, to).join(''),
      x: xAt(from),
      width: xAt(to) - xAt(from),
      ...(href && { href }),
    });
  };
  let done = 0;
  for (const link of over) {
    const from = link.x0 <= run.x + 1 ? 0 : nearest(link.x0, startsWord);
    let to = link.x1 >= right - 1 ? chars.length : nearest(link.x1, endsWord);
    if (titleEnd && from === 0 && to < chars.length) to = titleEnd;
    if (from < done || to <= from) continue;
    push(done, from);
    push(from, to, link.href);
    done = to;
  }
  push(done, chars.length);
  return pieces;
};

/** Main size, baseline and style of a line from the runs on it. */
export const finishLine = (runs: Run[]): Line => {
  const inked = runs.filter((r) => r.text.trim());
  const weigh = <T>(key: (r: Run) => T) =>
    mode(inked.map((r): [T, number] => [key(r), visible(r.text).length]))!;
  const size = weigh((r) => r.size);
  const y = weigh((r) => (r.size === size ? r.y : Number.NaN));
  const baseline = Number.isNaN(y) ? inked.find((r) => r.size === size)!.y : y;
  // Inline code is set smaller, so go by the largest type on the line.
  const largest = Math.max(...inked.map((r) => r.size));
  for (const run of inked) {
    if (run.size >= largest * 0.85) continue;
    const raised = baseline - run.y;
    if (raised > size * 0.15) run.vert = 'sup';
    else if (raised < -size * 0.08) run.vert = 'sub';
  }
  const total = inked.reduce((n, r) => n + visible(r.text).length, 0);
  const share = (test: (r: Run) => boolean) =>
    inked.reduce((n, r) => n + (test(r) ? visible(r.text).length : 0), 0) / total;
  const rects = inked.map(runRect);
  return {
    runs,
    text: runs.map((r) => r.text).join(''),
    y: baseline,
    size,
    font: weigh((r) => r.font),
    bold: share((r) => r.bold) > 0.9,
    mono: share((r) => r.mono),
    math: share((r) => r.math),
    x0: Math.min(...rects.map((r) => r.x0)),
    x1: Math.max(...rects.map((r) => r.x1)),
    y0: Math.min(...rects.map((r) => r.y0)),
    y1: Math.max(...rects.map((r) => r.y1)),
  };
};

/** A gap this wide, in ems, separates two pieces of text on one baseline. */
const MAX_GAP = 3;
const WORD_GAP = 0.15;

const spaceRun = (x: number, width: number, like: Run): Run => ({
  text: ' ',
  x,
  y: like.y,
  width,
  size: like.size,
  font: like.font,
  bold: false,
  italic: false,
  mono: false,
  math: false,
});

/** Group runs, in the order the PDF draws them, into lines. With `cellGap`
 *  (in ems), a wider gap or blank also ends a line, as between table cells. */
export const buildLines = (runs: Run[], cellGap?: number): Line[] => {
  const maxGap = cellGap ?? MAX_GAP;
  const lines: Line[] = [];
  let current: Run[] = [];
  let main: Run | undefined;
  let right = 0;
  const flush = () => {
    if (current.some((r) => r.text.trim())) lines.push(finishLine(current));
    current = [];
    main = undefined;
  };
  for (const run of runs) {
    if (!run.text) continue;
    const blank = !run.text.trim();
    if (main) {
      const size = Math.max(run.size, main.size);
      const sameBaseline = Math.abs(run.y - main.y) <= size * 0.6;
      const gap = run.x - right;
      if (!sameBaseline || gap < -size * 0.4 || gap > size * maxGap) flush();
      else if (gap > size * WORD_GAP && !blank && !/\s$/.test(current.at(-1)!.text)) {
        if (!/^\s/.test(run.text)) current.push(spaceRun(right, gap, run));
      }
    }
    if (blank && cellGap && run.width > run.size * cellGap) flush();
    if (blank && !main) continue;
    current.push(run);
    if (!blank && (!main || run.size > main.size)) main = run;
    right = Math.max(current.length > 1 ? right : 0, run.x + run.width);
  }
  flush();
  return lines;
};

export const lineInlines = (line: Pick<Line, 'runs'>): Inline[] =>
  appendInlines([], line.runs.map(toInline));

/** Merge pieces of one printed line that the PDF draws apart (such as a
 *  bullet and its text). Expects lines sorted from top to bottom. */
export const mergeSplitLines = (lines: Line[]): Line[] => {
  const merged: Line[] = [];
  for (const line of lines) {
    const last = merged.at(-1);
    if (last && Math.abs(last.y - line.y) < 2) {
      const [a, b] = last.x0 <= line.x0 ? [last, line] : [line, last];
      const gap = b.x0 - a.x1;
      if (gap > -1 && gap < Math.max(a.size, b.size) * MAX_GAP) {
        const space = gap > a.size * WORD_GAP && !/\s$/.test(a.text);
        merged[merged.length - 1] = finishLine([
          ...a.runs,
          ...(space ? [spaceRun(a.x1, gap, a.runs.at(-1)!)] : []),
          ...b.runs,
        ]);
        continue;
      }
    }
    merged.push(line);
  }
  return merged;
};
