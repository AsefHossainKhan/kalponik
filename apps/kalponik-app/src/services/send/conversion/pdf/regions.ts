import { area, contains, grow, intersect, isEmpty, union } from './geometry';
import type { Line } from './lines';
import type { DocStats, Rect, Shape } from './types';

export const isBodyLine = (line: Line, stats: DocStats) =>
  Math.abs(line.size - stats.bodySize) < 0.3 && line.font === stats.bodyFont;

const inkRect = (line: Line): Rect => ({ ...line });
export const isThin = (s: Rect) => s.y1 - s.y0 < 2 || s.x1 - s.x0 < 2;

/** Shaded or framed boxes that hold running text or code, not diagrams. */
export const findBoxes = (
  shapes: Shape[],
  lines: Line[],
  stats: DocStats,
  pageArea: number,
): Rect[] => {
  const minWidth = stats.columnWidth * 0.55;
  const boxes: Rect[] = [];
  const candidates = shapes
    .filter(
      (s) =>
        s.kind !== 'image' &&
        s.x1 - s.x0 >= minWidth &&
        s.y1 - s.y0 >= stats.bodySize * 1.2 &&
        area(s) < pageArea * 0.85,
    )
    .sort((a, b) => area(b) - area(a));
  for (const box of candidates) {
    if (boxes.some((b) => contains(b, box, 2) && area(box) > area(b) * 0.9)) continue;
    const inside = lines.filter((l) => contains(box, inkRect(l), 4));
    if (inside.length === 0) continue;
    // Labels side by side, or many shapes among the text, make a diagram.
    const sideBySide = inside.some((a, i) =>
      inside.some((b, j) => j > i && Math.abs(a.y - b.y) < 2 && Math.abs(a.x0 - b.x0) > 40),
    );
    const parts = shapes.filter(
      (s) => s !== box && !isThin(s) && contains(box, s, 1) && area(s) < area(box) * 0.8,
    );
    const drawn = parts.filter((s) => s.x1 - s.x0 < minWidth && s.y1 - s.y0 > stats.bodySize * 1.7);
    if (sideBySide || drawn.length > 3) continue;
    boxes.push({ x0: box.x0, y0: box.y0, x1: box.x1, y1: box.y1 });
  }
  // A bar down the left side marks a box just as well as a frame does.
  const bars = cluster(
    shapes.filter((s) => s.x1 - s.x0 < 6 && s.y1 - s.y0 >= stats.bodySize * 1.2),
    2,
  );
  for (const bar of bars) {
    if (bar.x1 - bar.x0 > 8 || boxes.some((b) => contains(b, bar, 3))) continue;
    const beside = lines.filter(
      (l) => l.y > bar.y0 && l.y < bar.y1 && l.x0 >= bar.x1 && l.x0 < bar.x1 + stats.bodySize * 5,
    );
    const across = lines.some(
      (l) => l.y > bar.y0 && l.y < bar.y1 && l.x0 < bar.x0 - 2 && l.x1 > bar.x1 + 2,
    );
    if (across || !beside.some((l) => l.x0 < bar.x1 + stats.bodySize * 2.5)) continue;
    const right = Math.max(bar.x0 + stats.columnWidth, ...beside.map((l) => l.x1));
    boxes.push({ x0: bar.x0, y0: bar.y0, x1: right, y1: bar.y1 });
  }
  return boxes;
};

/** Merge rectangles that touch or nearly touch. */
export const cluster = (rects: Rect[], gap: number): Rect[] => {
  let clusters: Rect[] = [];
  for (const rect of rects) {
    let merged: Rect = { x0: rect.x0, y0: rect.y0, x1: rect.x1, y1: rect.y1 };
    for (;;) {
      const near = clusters.filter((c) => !isEmpty(intersect(grow(merged, gap), c)));
      if (near.length === 0) break;
      merged = near.reduce(union, merged);
      clusters = clusters.filter((c) => !near.includes(c));
    }
    clusters.push(merged);
  }
  return clusters;
};

/** Horizontal rules, with the pieces of a rule drawn cell by cell joined up. */
export const findRules = (shapes: Shape[]): Rect[] => {
  const rules: Rect[] = [];
  const thin = shapes
    .filter((s) => s.y1 - s.y0 < 2 && s.x1 - s.x0 > 8 && s.kind !== 'image')
    .sort((a, b) => a.y0 - b.y0 || a.x0 - b.x0);
  for (const s of thin) {
    const same = rules.find(
      (r) => Math.abs(r.y0 - s.y0) < 1.5 && s.x0 <= r.x1 + 2 && s.x1 >= r.x0 - 2,
    );
    if (same) Object.assign(same, union(same, s));
    else rules.push({ x0: s.x0, y0: s.y0, x1: s.x1, y1: s.y1 });
  }
  return rules.filter((r) => r.x1 - r.x0 > 60);
};
