import { centreIn, mode, runRect } from './geometry';
import { buildLines, type Line } from './lines';
import type { DocStats, PageContent } from './types';

const letters = (line: Line) => line.text.replace(/\s+/g, '').length;
const round = (value: number, step: number) => Math.round(value / step) * step;

/** Share of the sampled pages on which a running header or footer must be
 *  seen at one height. Books that alternate two heights still pass. */
const RUNNING_SHARE = 0.25;
/** Space between a running line and the text, against normal line spacing. */
const RUNNING_GAP = 1.3;

const findRunningLine = (
  pages: Line[][],
  leading: number,
  bodySize: number,
  edge: 'top' | 'bottom',
): number | undefined => {
  const seen = new Map<number, number>();
  for (const lines of pages) {
    const sorted = [...lines].sort((a, b) => (edge === 'top' ? a.y - b.y : b.y - a.y));
    const outer = sorted[0];
    const inner = sorted.find((l) => outer && Math.abs(l.y - outer.y) > leading * 0.5);
    if (!outer || outer.size > bodySize * 1.2) continue;
    if (inner && Math.abs(inner.y - outer.y) < leading * RUNNING_GAP) continue;
    const y = round(outer.y, 2);
    seen.set(y, (seen.get(y) ?? 0) + 1);
  }
  const heights = [...seen]
    .filter(([y]) => {
      const near = [...seen].reduce((n, [other, c]) => n + (Math.abs(other - y) <= 2 ? c : 0), 0);
      return near >= Math.max(2, pages.length * RUNNING_SHARE);
    })
    .map(([y]) => y);
  if (heights.length === 0) return undefined;
  return edge === 'top' ? Math.max(...heights) + 2 : Math.min(...heights) - 2;
};

/** Measure body text, margins, running headers and heading sizes. */
export const surveyPages = (sample: PageContent[]): DocStats => {
  const pages = sample.map((p) =>
    buildLines(p.runs.filter((r) => !p.forms.some((form) => centreIn(form, runRect(r))))),
  );
  const all = pages.flat();
  const prose = all.filter((l) => l.mono < 0.5);
  const bodySize = mode(prose.map((l): [number, number] => [round(l.size, 0.1), letters(l)])) ?? 10;
  const isBody = (l: Line) => Math.abs(l.size - bodySize) < 0.3 && l.mono < 0.5;
  const body = prose.filter(isBody);
  const bodyFont = mode(body.map((l): [string, number] => [l.font, letters(l)])) ?? '';

  const steps = pages.flatMap((lines) =>
    lines.flatMap((line, i): [number, number][] => {
      const next = lines[i + 1];
      if (!next || !isBody(line) || !isBody(next)) return [];
      const step = next.y - line.y;
      return step > bodySize * 0.9 && step < bodySize * 3 ? [[round(step, 0.1), 1]] : [];
    }),
  );
  const leading = mode(steps) ?? bodySize * 1.3;
  const columnWidth =
    mode(body.map((l): [number, number] => [round(l.x1 - l.x0, 4), letters(l)])) ?? 0;
  const nearlyFull = body.filter((l) => l.x1 - l.x0 > columnWidth * 0.85);
  // Stretched lines share a few right edges: the page's and those of its boxes.
  const ends = new Map<number, number>();
  for (const { x1 } of nearlyFull) {
    const x = round(x1, 3);
    ends.set(x, (ends.get(x) ?? 0) + 1);
  }
  const common = [...ends.values()].sort((a, c) => c - a).slice(0, 4);
  const leftVotes = new Map<number, number>();
  for (const line of body) {
    if (line.x1 - line.x0 < columnWidth * 0.97) continue;
    const x = round(line.x0, 1);
    leftVotes.set(x, (leftVotes.get(x) ?? 0) + 1);
  }
  const votes = [...leftVotes.values()].reduce((a, b) => a + b, 0);

  const headings = new Map<number, number>();
  for (const line of all) {
    if (line.size < bodySize * 1.12 || letters(line) < 2 || letters(line) > 120) continue;
    const size = round(line.size, 0.5);
    headings.set(size, (headings.get(size) ?? 0) + 1);
  }
  return {
    bodySize,
    bodyFont,
    leading,
    columnWidth,
    justified: common.reduce((a, c) => a + c, 0) > nearlyFull.length * 0.7,
    lefts: [...leftVotes].filter(([, n]) => n > votes * 0.15).map(([x]) => x),
    headerY: findRunningLine(pages, leading, bodySize, 'top') ?? Number.NEGATIVE_INFINITY,
    footerY: findRunningLine(pages, leading, bodySize, 'bottom') ?? Number.POSITIVE_INFINITY,
    headingSizes: [...headings.keys()].sort((a, b) => b - a),
    outlineDepth: Math.max(0, ...sample.flatMap((p) => p.outline.map((o) => o.level))),
  };
};
