import { joinInlines } from './inline';
import { buildLines, finishLine, type Line, lineInlines, splitRunAt } from './lines';
import type { Inline, Rect, Run } from './types';

export interface ParsedTable {
  rows: Inline[][][];
  /** How many of the rows are header rows. */
  header: number;
  /** Left edge of each column. */
  columns: number[];
}

/** Blank space this wide, in ems, separates two cells. */
const CELL_GAP = 1;
/** Narrowest empty strip, in points, between two columns. */
const GUTTER = 3;
/** Lines that must start at one place for it to count as a column. */
const MIN_COLUMN_LINES = 3;

/** Where at least a few lines start, from left to right. */
const columnStarts = (pieces: Line[]): number[] => {
  const starts: number[] = [];
  for (const { x0 } of [...pieces].sort((a, b) => a.x0 - b.x0)) {
    const lines = pieces.filter((p) => Math.abs(p.x0 - x0) < 1.5).length;
    if (lines >= MIN_COLUMN_LINES && x0 > (starts.at(-1) ?? -10) + 3) starts.push(x0);
  }
  return starts;
};

/** Cut a piece where a run on it starts at one of the given columns. */
const cutAt = (piece: Line, starts: number[], reach = 1.5): Line[] => {
  const cuts = piece.runs.flatMap((run, i) =>
    i > 0 &&
    run.text.trim() &&
    run.x > piece.x0 + run.size &&
    starts.some((x) => Math.abs(run.x - x) < reach)
      ? [i]
      : [],
  );
  return [0, ...cuts]
    .map((from, i) => piece.runs.slice(from, cuts[i]))
    .map((runs) => runs.slice(0, runs.findLastIndex((r) => r.text.trim()) + 1))
    .filter((runs) => runs.length > 0)
    .map((runs) => runs.with(-1, { ...runs.at(-1)!, text: runs.at(-1)!.text.trimEnd() }))
    .map(finishLine);
};

/** The pieces of text in a table's cells. Cells that nearly touch are told
 *  apart by the columns that several other lines start at, most of all in the
 *  header, which ends at `headerEnd`. */
export const cellPieces = (runs: Run[], headerEnd: number): Line[] => {
  const drawn = buildLines(runs, CELL_GAP);
  // Short header cells can come as a single run, blanks and all.
  const starts = columnStarts(drawn);
  const body = drawn.filter((p) => p.y > headerEnd);
  return drawn.flatMap((piece) => {
    if (piece.y > headerEnd) return cutAt(piece, starts);
    // Cut a header only where it stands above two columns, not one.
    const places = starts.filter((x) =>
      body.some((p) => p.x0 >= piece.x0 - GUTTER && p.x1 + GUTTER < x),
    );
    const cut = finishLine(piece.runs.flatMap((r) => splitRunAt(r, places)));
    return cutAt(cut, places);
  });
};

/** The x ranges that text occupies; empty strips between them split columns. */
export const findColumns = (pieces: Line[]): { x0: number; x1: number }[] => {
  const columns: { x0: number; x1: number }[] = [];
  for (const { x0, x1 } of [...pieces].sort((a, b) => a.x0 - b.x0)) {
    const last = columns.at(-1);
    if (last && x0 < last.x1 + GUTTER) last.x1 = Math.max(last.x1, x1);
    else columns.push({ x0, x1 });
  }
  return columns;
};

type Row = Line[][];
const rowExtent = (row: Row) => {
  const ys = row.flat().map((l) => l.y);
  return { top: Math.min(...ys), bottom: Math.max(...ys) };
};

const toCells = (row: Row): Inline[][] =>
  row.map((lines) =>
    lines.reduce<Inline[]>((cell, line) => joinInlines(cell, lineInlines(line)), []),
  );

/**
 * Read the text between a table's rules as rows and cells. PDFs draw a table
 * cell by cell, so a step back to an earlier column starts a new row even
 * where cells wrap and no rule separates the rows. Returns null when the
 * result isn't trustworthy; the caller then shows the table as an image.
 */
export const parseTable = (
  runs: Run[],
  region: Rect,
  rules: number[],
  leading: number,
): ParsedTable | null => {
  const inside = runs.filter((r) => r.y > region.y0 && r.y < region.y1 + 1);
  const pieces = cellPieces(inside, rules[1] ?? Number.NEGATIVE_INFINITY);
  let columns = findColumns(pieces);
  // A word too long for its cell can bridge the gap to the next column.
  const starts = columnStarts(pieces);
  const aligned = pieces.every((p) => starts.some((x) => Math.abs(p.x0 - x) < 3));
  if (aligned && starts.length > columns.length) {
    columns = starts.map((x0, i) => ({ x0, x1: (starts[i + 1] ?? region.x1 + 6) - 3 }));
  }
  if (columns.length < 2) return null;
  const columnOf = (piece: Line) => columns.findIndex((c) => piece.x0 < c.x1);
  const emptyRow = (): Row => columns.map(() => []);

  const headerRule = rules.length > 2 || region.y1 > rules.at(-1)! + 1 ? rules[1]! : undefined;
  const innerRules = rules.slice(headerRule ? 1 : 0).filter((y) => y < region.y1 - 1);
  const rows: Row[] = [];
  let header = 0;

  if (headerRule) {
    const row = emptyRow();
    const headerPieces = pieces.filter((p) => p.y < headerRule).sort((a, b) => a.y - b.y);
    for (const piece of headerPieces) row[columnOf(piece)]!.push(piece);
    if (headerPieces.length > 0) header = rows.push(row);
  }

  const bodyPieces = pieces.filter((p) => !headerRule || p.y > headerRule);
  const bandOf = (piece: Line) => innerRules.filter((y) => y < piece.y).length;
  const ruled = innerRules.length > (headerRule ? 2 : 1);
  let current: Row | undefined;
  let column = -1;
  let band = -1;
  let y = 0;
  for (const piece of bodyPieces) {
    const next = columnOf(piece);
    const newRow = ruled
      ? bandOf(piece) !== band
      : next < column ||
        bandOf(piece) !== band ||
        (next === column && piece.y - y > leading * 1.35);
    if (!current || newRow) {
      current = emptyRow();
      rows.push(current);
    }
    current[next]!.push(piece);
    column = next;
    band = bandOf(piece);
    y = piece.y;
  }

  if (rows.length < 2) return null;
  let bottom = Number.NEGATIVE_INFINITY;
  for (const row of rows) {
    const extent = rowExtent(row);
    if (extent.top <= bottom) return null;
    bottom = extent.bottom;
    if (row.some((cell) => cell.some((line, i) => i > 0 && line.y < cell[i - 1]!.y - 1)))
      return null;
  }
  return { rows: rows.map(toCells), header, columns: columns.map((c) => c.x0) };
};
