import type { Rect, Run } from './types';

export const area = (r: Rect) => Math.max(0, r.x1 - r.x0) * Math.max(0, r.y1 - r.y0);

export const union = (a: Rect, b: Rect): Rect => ({
  x0: Math.min(a.x0, b.x0),
  y0: Math.min(a.y0, b.y0),
  x1: Math.max(a.x1, b.x1),
  y1: Math.max(a.y1, b.y1),
});

export const intersect = (a: Rect, b: Rect): Rect => ({
  x0: Math.max(a.x0, b.x0),
  y0: Math.max(a.y0, b.y0),
  x1: Math.min(a.x1, b.x1),
  y1: Math.min(a.y1, b.y1),
});

export const isEmpty = (r: Rect) => r.x1 < r.x0 || r.y1 < r.y0;

export const grow = (r: Rect, by: number): Rect => ({
  x0: r.x0 - by,
  y0: r.y0 - by,
  x1: r.x1 + by,
  y1: r.y1 + by,
});

export const contains = (outer: Rect, inner: Rect, slack = 0) =>
  inner.x0 >= outer.x0 - slack &&
  inner.x1 <= outer.x1 + slack &&
  inner.y0 >= outer.y0 - slack &&
  inner.y1 <= outer.y1 + slack;

export const centreIn = (outer: Rect, inner: Rect) => {
  const x = (inner.x0 + inner.x1) / 2;
  const y = (inner.y0 + inner.y1) / 2;
  return x >= outer.x0 && x <= outer.x1 && y >= outer.y0 && y <= outer.y1;
};

/** Typical ascent and descent; close enough to tell which text is where. */
export const runRect = (run: Pick<Run, 'x' | 'y' | 'width' | 'size'>): Rect => ({
  x0: run.x,
  y0: run.y - run.size * 0.75,
  x1: run.x + run.width,
  y1: run.y + run.size * 0.25,
});

/** The most frequent value, weighted. */
export const mode = <T>(entries: Iterable<[T, number]>): T | undefined => {
  const totals = new Map<T, number>();
  for (const [key, weight] of entries) totals.set(key, (totals.get(key) ?? 0) + weight);
  let best: T | undefined;
  let most = 0;
  for (const [key, total] of totals) {
    if (total > most) {
      best = key;
      most = total;
    }
  }
  return best;
};
