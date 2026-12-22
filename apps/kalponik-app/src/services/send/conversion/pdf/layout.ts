import { area, centreIn, contains, grow, intersect, isEmpty, runRect, union } from './geometry';
import { appendInlines, joinInlines, plainText } from './inline';
import { buildLines, type Line, lineInlines, mergeSplitLines } from './lines';
import { cluster, findBoxes, findRules, isBodyLine, isThin } from './regions';
import type { InkSpan } from './inks';
import { cellPieces, findColumns, type ParsedTable, parseTable } from './table';
import type {
  DocStats,
  FigureBlock,
  FigureImage,
  Inline,
  OutlineEntry,
  PageContent,
  Rect,
  Run,
  Shape,
} from './types';

interface ElementBase {
  y0: number;
  y1: number;
  /** Index in `PageLayout.boxes`. */
  box?: number;
}

export type LineElement = ElementBase & {
  type: 'line';
  line: Line;
  /** Edges of the text column, or of the box, that the line belongs to. */
  left: number;
  right: number;
  role: 'text' | 'code' | 'toc' | 'heading';
  heading?: { level: number; id?: string };
  /** A bullet drawn as a shape rather than written. */
  bullet?: boolean;
};

export type PageElement =
  | LineElement
  | (ElementBase & {
      type: 'figure';
      kind: FigureBlock['kind'];
      region: Rect;
      caption?: Inline[];
      alt?: string;
      image?: FigureImage;
    })
  | (ElementBase & {
      type: 'table';
      table: ParsedTable /** Cut off by the page end. */;
      open: boolean;
    });

interface PageNote {
  marker?: string;
  id?: string;
  /** Link targets at the note. */
  targets: string[];
  content: Inline[];
}

export interface PageLayout {
  index: number;
  elements: PageElement[];
  /** Footnotes; one without a marker continues the last of the page before. */
  notes: PageNote[];
  dests: { id: string; y: number }[];
  /** This page's contents entries. */
  outline: OutlineEntry[];
  /** Those whose title isn't printed on the page; they need an anchor. */
  unprinted: OutlineEntry[];
  boxes: Rect[];
  inks: InkSpan[];
}

const CAPTION =
  /^(?:Figure|Fig\.?|FIGURE|Abbildung|Abb\.|Figura|Рисунок|Рис\.|图|圖|図)\s*[\dA-Z]*(?:[.\-–]?\d+)+\s*(?:[:.：|—–]|$|\s\S)/;
const MARKER = /^\s*(\d{1,3}|[a-z]|[*†‡§¶]{1,2})[.)]?\s*$/;
const LEADERS = /\s*(?:\.\s*){4,}(?:\d+|[ivxlc]+)?\s*$/i;
const PAGE_NUMBER = /\s+(?:\d+|[ivxlc]+)\s*$/i;

const FIGURE_GAP = 8;
const MIN_FORM = 30;

const letters = (text: string) => text.replace(/\s+/g, '').length;
const normalize = (text: string) =>
  text
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, '');

const isFootnoteText = (line: Line, stats: DocStats) => line.size < stats.bodySize * 0.93;

/** A line that opens with a raised mark, as a footnote does. */
const isNoteStart = (line: Line) => {
  const first = line.runs.find((r) => r.text.trim())!;
  return first.vert === 'sup' && MARKER.test(first.text);
};

/** The rule above footnotes: short, at the left margin, small text below. */
const findNoteRule = (rules: Rect[], lines: Line[], left: number, stats: DocStats) =>
  rules
    .filter((r) => {
      if (Math.abs(r.x0 - left) > 4 || r.x1 - r.x0 > stats.columnWidth * 0.65) return false;
      const below = lines.filter((l) => l.y > r.y1);
      return below.length > 0 && below.every((l) => isFootnoteText(l, stats));
    })
    .sort((a, b) => a.y0 - b.y0)[0];

/** Notes set small at the page end, even where no rule sets them apart. */
const findNoteStart = (lines: Line[], rule: Rect | undefined, stats: DocStats) => {
  if (rule) return rule.y0;
  let start = Number.POSITIVE_INFINITY;
  let previous = Number.POSITIVE_INFINITY;
  for (const line of [...lines].sort((a, b) => b.y - a.y)) {
    if (!isFootnoteText(line, stats) || line.mono > 0.5) break;
    if (previous - line.y > stats.leading * 1.6 && previous !== Number.POSITIVE_INFINITY) break;
    previous = line.y;
    if (isNoteStart(line)) {
      start = line.y0 - 1;
    }
  }
  return start;
};

const readNotes = (lines: Line[], page: PageContent, count: number): PageNote[] => {
  const notes: PageNote[] = [];
  for (const line of lines) {
    const first = line.runs.findIndex((r) => r.text.trim());
    const mark = line.runs[first]!;
    const previous = notes.at(-1);
    const written = isNoteStart(line) ? null : /^\s*(\d{1,3})[.)]?\s+(?=\S)/.exec(mark.text);
    const follows =
      !!written && (!previous || Number(written[1]) === Number(previous.marker ?? Number.NaN) + 1);
    if (isNoteStart(line) || follows) {
      const marker = follows ? written[1]! : MARKER.exec(mark.text)![1]!;
      const rest = line.runs.slice(first + 1);
      const runs = follows
        ? [{ ...mark, text: mark.text.slice(written[0].length) }, ...rest]
        : rest;
      const content = lineInlines({ runs });
      if (content[0]) content[0].text = content[0].text.trimStart();
      const targets = page.dests
        .filter((d) => d.y > line.y0 - line.size && d.y < line.y1)
        .map((d) => d.id);
      const id = `fn-${page.index + 1}-${count + notes.length + 1}`;
      notes.push({ marker, id, targets, content });
    } else if (previous) joinInlines(previous.content, lineInlines(line));
    else notes.push({ targets: [], content: lineInlines(line) });
  }
  return notes;
};

const stripLeaders = (content: Inline[]): Inline[] => {
  const text = plainText(content);
  const match = LEADERS.exec(text) ?? PAGE_NUMBER.exec(text);
  if (!match) return content;
  let left = match.index;
  const kept: Inline[] = [];
  for (const piece of content) {
    if (left <= 0) break;
    appendInlines(kept, [{ ...piece, text: piece.text.slice(0, left) }]);
    left -= piece.text.length;
  }
  return kept;
};

interface FoundTable {
  region: Rect;
  open: boolean;
  table: ParsedTable | null;
}

/** Tables set between horizontal rules of one width. */
const findTables = (rules: Rect[], runs: Run[], bottom: number, stats: DocStats): FoundTable[] => {
  const found: FoundTable[] = [];
  const used = new Set<Rect>();
  for (const first of rules) {
    if (used.has(first)) continue;
    const aligned = rules.filter(
      (r) =>
        !used.has(r) &&
        r.y0 >= first.y0 &&
        Math.abs(r.x0 - first.x0) < 4 &&
        Math.abs(r.x1 - first.x1) < 4,
    );
    const within = (y0: number, y1: number) =>
      runs.filter((r) => r.y > y0 && r.y < y1 && r.x >= first.x0 - 6 && r.x <= first.x1 + 6);
    const all = cellPieces(within(first.y0, bottom), aligned[1]?.y0 ?? first.y0).sort(
      (a, c) => a.y - c.y,
    );
    const hasCells = (y0: number, y1: number) => {
      const pieces = all.filter((p) => p.y > y0 && p.y < y1);
      return pieces.some((a, i) => pieces.some((b, j) => j !== i && Math.abs(a.y - b.y) < 2));
    };
    let last = 0;
    while (last + 1 < aligned.length && hasCells(aligned[last]!.y0, aligned[last + 1]!.y0)) {
      last++;
    }
    if (last === 0) continue;

    const ys = aligned.slice(0, last + 1).map((r) => r.y0);
    let y1 = ys.at(-1)!;
    let open = false;
    if (last === 1) {
      // No closing rule: the table goes on for as long as its columns do.
      const heads = findColumns(all.filter((p) => p.y < y1));
      const below = all.filter((p) => p.y > y1);
      const fits = (p: Line) => {
        // Words start where their header does; figures often end there.
        const column = heads.findIndex(
          (h) => Math.abs(p.x0 - h.x0) < 4 || Math.abs(p.x1 - h.x1) < 4,
        );
        const next = heads[column + 1]?.x0 ?? first.x1 + 6;
        return column >= 0 && p.x1 < next && p.x0 > (heads[column - 1]?.x1 ?? 0);
      };
      const row = below.filter((p) => below[0] && Math.abs(p.y - below[0].y) < 2);
      if (row.length > 1 && row.every(fits) && row[0]!.y - y1 < stats.leading * 2) {
        for (const piece of below) {
          if (!fits(piece) || piece.y - y1 > stats.leading * 2) break;
          y1 = piece.y + stats.bodySize * 0.4;
        }
        open = true;
      }
    }
    for (const rule of aligned.slice(0, last + 1)) used.add(rule);
    const region = { x0: first.x0, y0: ys[0]!, x1: first.x1, y1 };
    found.push({
      region,
      open,
      table: parseTable(within(region.y0, region.y1 + 1), region, ys, stats.leading),
    });
  }
  return found;
};

/** Give each outline entry the line, or lines, that print its title. */
const matchHeadings = (lines: Line[], outline: OutlineEntry[]) => {
  const matched = new Map<Line, OutlineEntry>();
  const missed: OutlineEntry[] = [];
  for (const entry of outline) {
    const title = normalize(entry.title);
    const starts = lines
      .map((line, i) => ({ i, away: Math.abs(line.y0 - entry.y) }))
      .filter(({ i }) => !matched.has(lines[i]!))
      .sort((a, b) => a.away - b.away);
    let hit: Line[] | undefined;
    for (const { i } of title ? starts : []) {
      let text = '';
      for (let j = i; j < Math.min(i + 5, lines.length); j++) {
        if (j > i && Math.abs(lines[j]!.size - lines[i]!.size) > 0.5) break;
        text += normalize(lines[j]!.text);
        // Print may add "Chapter" to the title, or leave the number out.
        const extra = text.length - title.length;
        if (text === title || (text.endsWith(title) && extra <= 12 && title.length > 2)) {
          hit = lines.slice(i, j + 1);
        } else if (title.endsWith(text) && -extra <= 8 && text.length > 4)
          hit = lines.slice(i, j + 1);
        if (hit || extra > 12) break;
      }
      if (hit) break;
    }
    if (hit) for (const line of hit) matched.set(line, entry);
    else missed.push(entry);
  }
  return { matched, missed };
};

const numberingDepth = (text: string) => /^\s*(\d+(?:\.\d+)+)\s/.exec(text)?.[1]?.split('.').length;

/** A page kept as one picture, with its text as the description. */
export const layoutAsImage = (page: PageContent): PageLayout => ({
  index: page.index,
  dests: page.dests,
  inks: page.inks,
  outline: page.outline,
  unprinted: page.outline,
  notes: [],
  boxes: [],
  elements: [
    {
      type: 'figure',
      kind: 'page',
      region: { x0: 0, y0: 0, x1: page.width, y1: page.height },
      y0: 0,
      y1: page.height,
      alt: buildLines(page.runs)
        .map((l) => l.text.trim())
        .join(' '),
    },
  ],
});

/** A cover or title page: a design, not running text. */
export const isTitlePage = (page: PageContent, stats: DocStats) =>
  page.index === 0 &&
  page.outline.length === 0 &&
  buildLines(page.runs).filter((l) => l.x1 - l.x0 > stats.columnWidth * 0.8 && isBodyLine(l, stats))
    .length < 3;

/**
 * Sort out what is on a page: figures, tables, notes and lines of text.
 * `unplaced` are contents entries of earlier pages whose title wasn't there;
 * LaTeX points an unnumbered section at whatever numbered thing came before.
 */
/** Where stretched lines end; one overlong line may stick out further. */
const stretchedEnd = (lines: Line[]): number | undefined => {
  const ends = lines.map((l) => l.x1);
  const shared = ends.filter((x) => ends.filter((o) => Math.abs(o - x) < 1).length >= 3);
  return shared.length > 0 ? Math.max(...shared) : undefined;
};

export const layoutPage = (
  page: PageContent,
  stats: DocStats,
  unplaced: OutlineEntry[] = [],
): PageLayout => {
  const base = {
    index: page.index,
    dests: page.dests,
    inks: page.inks,
    outline: page.outline,
    unprinted: page.outline,
  };
  const pageArea = page.width * page.height;

  const runs = page.runs.filter((r) => r.y > stats.headerY && r.y < stats.footerY);
  const shapes = page.shapes.filter(
    (s) =>
      !(
        isThin(s) &&
        (s.y1 < stats.headerY + stats.leading || s.y0 > stats.footerY - stats.leading)
      ),
  );
  if (runs.every((r) => !r.text.trim())) {
    const drawn = shapes.some((s) => s.kind === 'image' && area(s) > pageArea * 0.05);
    return drawn || shapes.length > 8
      ? layoutAsImage(page)
      : { ...base, elements: [], notes: [], boxes: [] };
  }

  // Form XObjects are how most tools embed vector figures.
  const figures: Rect[] = [];
  const figureForms = new Set<number>();
  page.forms.forEach((form, i) => {
    if (form.x1 - form.x0 < MIN_FORM || form.y1 - form.y0 < MIN_FORM) return;
    const inside = runs.filter((r) => r.text.trim() && centreIn(form, runRect(r)));
    const prose = buildLines(inside).filter(
      (l) => isBodyLine(l, stats) && l.x1 - l.x0 > stats.columnWidth * 0.6,
    );
    const marks = shapes.filter((s) => s.form === i);
    if (prose.length > 2 || marks.length === 0) return;
    figureForms.add(i);
    figures.push(
      [...marks, ...inside.map(runRect)]
        .map((r) => intersect(r, form))
        .filter((r) => !isEmpty(r))
        .reduce(union),
    );
  });
  const loose = shapes.filter((s) => s.form === undefined || !figureForms.has(s.form));
  const inFigure = (rect: Rect) => figures.some((f) => centreIn(grow(f, 1), rect));

  let lines = buildLines(runs.filter((r) => !inFigure(runRect(r))));
  const multiColumn = stats.lefts.some((a) => stats.lefts.some((b) => b - a > stats.columnWidth));
  const inOrder = (some: Line[]) =>
    multiColumn ? some : mergeSplitLines([...some].sort((a, b) => a.y - b.y || a.x0 - b.x0));

  const bodyLefts = lines.filter((l) => l.mono < 0.5).map((l) => l.x0);
  const pageLeft = Math.min(...bodyLefts, page.width);
  const left = stats.lefts.reduce(
    (best, x) => (Math.abs(x - pageLeft) < Math.abs(best - pageLeft) ? x : best),
    stats.lefts[0] ?? pageLeft,
  );
  const rules = findRules(loose);
  const noteRule = findNoteRule(rules, lines, left, stats);
  const noteStart = findNoteStart(inOrder(lines), noteRule, stats);
  const notes = readNotes(inOrder(lines.filter((l) => l.y > noteStart)), page, 0);
  lines = lines.filter((l) => l.y <= noteStart);
  const linkMarks = () => {
    for (const run of runs) {
      if (run.vert !== 'sup' || run.math || run.y > noteStart) continue;
      const mark = run.text.trim();
      run.note = notes.find((n) => n.marker === mark)?.id;
    }
  };
  linkMarks(); // Table cells are read next, marks included.

  const elements: PageElement[] = [];
  const bottom = Math.min(noteStart, stats.footerY, page.height);
  const tables = findTables(
    rules.filter((r) => r !== noteRule && !inFigure(r)),
    runs.filter((r) => !inFigure(runRect(r))),
    bottom,
    stats,
  );
  const inTable = (rect: Rect) => tables.some((t) => centreIn(grow(t.region, 2), rect));
  lines = lines.filter((l) => !inTable(l));

  const boxes = findBoxes(
    loose.filter((s) => !inTable(s)),
    lines,
    stats,
    pageArea,
  );

  // Drawings made straight on the page: what is left once boxes, rules,
  // underlines, bullets and highlights are set aside.
  const isBullet = (s: Shape) => {
    const [w, h] = [s.x1 - s.x0, s.y1 - s.y0];
    return (
      w > 1.5 &&
      h > 1.5 &&
      w < stats.bodySize * 1.1 &&
      h < stats.bodySize * 1.1 &&
      w / h < 1.6 &&
      h / w < 1.6
    );
  };
  const bullets = loose.filter((s) => s.kind !== 'image' && isBullet(s));
  const decorates = (s: Shape) =>
    s.kind !== 'image' &&
    s.y1 - s.y0 < stats.bodySize * 1.7 &&
    lines.some((l) => s.y0 > l.y0 - 5 && s.y1 < l.y1 + 5 && s.x0 > l.x0 - 6 && s.x1 < l.x1 + 6);
  const edgeOfBox = (s: Shape) =>
    boxes.some(
      (b) =>
        contains(b, s, 3) && (isThin(s) || s.x1 - s.x0 < 8 || s.x1 - s.x0 > (b.x1 - b.x0) * 0.9),
    );
  const drawing = loose.filter(
    (s) =>
      !(noteRule && contains(noteRule, s, 1)) &&
      area(s) < pageArea * 0.85 &&
      !inTable(s) &&
      !inFigure(s) &&
      !bullets.includes(s) &&
      !decorates(s) &&
      !(s.kind !== 'image' && edgeOfBox(s)),
  );
  const captions = inOrder(lines).filter(
    (l) =>
      CAPTION.test(l.text) &&
      (l.x0 > left + 3 || !isBodyLine(l, stats) || /[:.：]/.test(l.text.slice(0, 16))),
  );
  const hasCaptionBelow = (r: Rect) =>
    captions.some((c) => c.y0 > r.y1 - 6 && c.y0 - r.y1 < stats.leading * 3);
  for (const rect of cluster(drawing, FIGURE_GAP)) {
    const wide = rect.x1 - rect.x0 >= 36 && rect.y1 - rect.y0 >= 24;
    // Rules and bars alone are decoration, unless there are enough to draw with.
    const marks = drawing.filter((s) => contains(rect, s, 1));
    if (!wide || (marks.every(isThin) && marks.length < 6)) continue;
    const prose = lines.filter(
      (l) => centreIn(rect, l) && isBodyLine(l, stats) && l.x1 - l.x0 > stats.columnWidth * 0.6,
    );
    if (prose.length > 2 && !hasCaptionBelow(rect)) continue;
    figures.push(rect);
  }

  // Parts of one figure, then the labels around it.
  let merged = cluster(figures, FIGURE_GAP * 1.5).map((rect) => {
    let grown = rect;
    for (const line of lines) {
      if (isBodyLine(line, stats) || captions.includes(line)) continue;
      if (!isEmpty(intersect(grow(grown, FIGURE_GAP), line))) grown = union(grown, line);
    }
    return grown;
  });
  lines = inOrder(lines.filter((l) => !merged.some((f) => centreIn(f, l))));

  const captionOf = new Map<Rect, Line[]>();
  const taken = new Set<Line>();
  for (const caption of captions) {
    const unclaimed = merged.filter((f) => !captionOf.has(f));
    const facing = unclaimed.filter((f) => f.x0 < caption.x1 && f.x1 > caption.x0);
    // A short caption at the margin can miss a centred figure altogether.
    const free = facing.length > 0 || multiColumn ? facing : unclaimed;
    const above = free
      .filter((f) => f.y1 <= caption.y0 + 6 && caption.y0 - f.y1 < stats.leading * 5)
      .filter((f) => !lines.some((l) => l.y0 > f.y1 && l.y1 < caption.y0 && isBodyLine(l, stats)))
      .sort((a, b) => b.y1 - a.y1);
    const below = free
      .filter((f) => f.y0 >= caption.y1 - 6 && f.y0 - caption.y1 < stats.leading * 2.5)
      .sort((a, b) => a.y0 - b.y0);
    const figure = above[0] ?? below[0];
    const at = lines.indexOf(caption);
    if (!figure || at < 0) continue;
    const text = [caption];
    for (let i = at + 1; i < lines.length; i++) {
      const [last, next] = [text.at(-1)!, lines[i]!];
      const same = Math.abs(next.size - last.size) < 0.3 && next.font === last.font;
      const close = next.y - last.y < last.size * 1.6 && next.y > last.y;
      if (!same || !close || isBodyLine(next, stats) || captions.includes(next)) break;
      text.push(next);
    }
    let region = figure;
    // Everything between the drawing and its caption belongs to the figure.
    const parts = above[0]
      ? above.filter(
          (f) => f === figure || f.y0 > figure.y0 - 4 || figure.y0 - f.y1 < stats.leading * 1.5,
        )
      : [figure];
    region = parts.reduce(union, region);
    for (const line of lines) {
      if (line.y0 >= figure.y1 - 2 && line.y1 <= caption.y0 + 1 && above[0])
        region = union(region, line);
    }
    merged = [...merged.filter((f) => !parts.includes(f)), region];
    captionOf.set(region, text);
    for (const line of text) taken.add(line);
  }
  lines = lines.filter((l) => !taken.has(l) && !merged.some((f) => centreIn(f, l)));

  // Displayed equations: maths set apart from the margin, with its fractions.
  const equations: Rect[] = [];
  const isMaths = (l: Line) => l.math > 0.45 && l.x0 > left + stats.bodySize * 2.5;
  const seeds = lines.filter(isMaths);
  for (const seed of cluster(seeds, stats.leading * 0.5)) {
    let region = seed;
    for (const near of [...lines, ...loose.filter(isThin)]) {
      if (
        near.x0 > left + stats.bodySize * 2.5 &&
        near.x1 - near.x0 < stats.columnWidth * 0.9 &&
        !isEmpty(intersect(grow(region, 3), near))
      ) {
        region = union(region, near);
      }
    }
    if (
      !lines.some((l) => !centreIn(region, l) && Math.abs(l.y - (region.y0 + region.y1) / 2) < 4)
    ) {
      equations.push(region);
    }
  }
  // Notes set at the end of a box rather than of the page.
  const boxLines = (box: Rect) => lines.filter((l) => centreIn(box, l));
  for (const box of boxes) {
    const inside = inOrder(boxLines(box));
    let start = inside.length;
    for (let i = inside.length - 1; i >= 0; i--) {
      if (!isFootnoteText(inside[i]!, stats) || inside[i]!.mono > 0.5) break;
      if (isNoteStart(inside[i]!)) start = i;
    }
    const own = inside.slice(start);
    notes.push(...readNotes(own, page, notes.length));
    lines = lines.filter((l) => !own.includes(l));
  }
  linkMarks();
  const atNotes = new Set(notes.flatMap((n) => n.targets));

  const equationText = (rect: Rect) =>
    lines
      .filter((l) => centreIn(rect, l))
      .map((l) => l.text.trim())
      .join(' ');

  const boxOf = (rect: Rect) => {
    const index = boxes.findIndex((b) => centreIn(b, rect));
    return index < 0 ? undefined : index;
  };
  const place = (rect: Rect) => ({ y0: rect.y0, y1: rect.y1, box: boxOf(rect) });
  const blocks: PageElement[] = [
    ...merged.map((region): PageElement => {
      const text = captionOf.get(region);
      const caption = text?.reduce<Inline[]>((all, l) => joinInlines(all, lineInlines(l)), []);
      const extent = (text ?? []).reduce<Rect>(union, region);
      return { type: 'figure', kind: 'figure', region, caption, ...place(extent) };
    }),
    ...equations.map(
      (region): PageElement => ({
        type: 'figure',
        kind: 'equation',
        region,
        alt: equationText(region),
        ...place(region),
      }),
    ),
    ...tables.map(({ region, table, open }): PageElement => {
      if (table) return { type: 'table', table, open, ...place(region) };
      const alt = buildLines(runs.filter((r) => centreIn(region, runRect(r))))
        .map((l) => l.text.trim())
        .join(' ');
      return { type: 'figure', kind: 'table', region, alt, ...place(region) };
    }),
  ];
  lines = lines.filter((l) => !equations.some((e) => centreIn(e, l)));

  // What each remaining line is.
  const innermost = (l: Line) => boxes.filter((b) => centreIn(b, l)).at(-1);
  const linesIn = (box: Rect) => lines.filter((l) => innermost(l) === box);
  const codeBoxes = new Set(
    boxes.filter((b) => {
      const inside = linesIn(b);
      return inside.length > 0 && inside.filter((l) => l.mono > 0.5).length >= inside.length * 0.7;
    }),
  );
  const looksLikeCode = (l: Line) => l.mono > 0.6;
  const isCode = (l: Line, i: number): boolean => {
    const box = innermost(l);
    if (box && codeBoxes.has(box)) return true;
    if (!looksLikeCode(l) && !/^\s*↪/.test(l.text)) return false;
    // A line of prose can be all inline code; one set apart is a listing.
    const before = lines[i - 1];
    const after = lines[i + 1];
    const near = (o?: Line) => !!o && Math.abs(o.y - l.y) < stats.leading * 1.2;
    if (near(before) && looksLikeCode(before!)) return true;
    if (near(after) && (looksLikeCode(after!) || /^\s*↪/.test(after!.text))) return true;
    return !near(before) || before!.x1 < left + stats.columnWidth * 0.85;
  };
  const { matched, missed } = matchHeadings(lines, [
    ...page.outline,
    ...unplaced.map((entry) => ({ ...entry, y: 0 })),
  ]);
  const dotted = lines.filter((l) => LEADERS.test(l.text)).length;
  const isTocPage = dotted >= 3 && dotted > lines.length * 0.4;

  const margins = (l: Line, box: Rect | undefined) => {
    if (box) {
      const inside = linesIn(box).filter((o) => o.mono < 0.5);
      const edge = Math.min(...inside.map((o) => o.x0), l.x0);
      const padded = box.x1 - (edge - box.x0) - 2;
      const right =
        (stats.justified ? stretchedEnd(inside) : undefined) ??
        Math.max(...inside.map((o) => o.x1), padded);
      return { left: edge, right: Math.min(right, box.x1) };
    }
    const column = multiColumn
      ? Math.max(...stats.lefts.filter((x) => x <= l.x0 + 2), stats.lefts[0]!)
      : left;
    return { left: column, right: column + stats.columnWidth };
  };
  const lineElements = lines.map((line, i): LineElement => {
    const box = innermost(line);
    const base = {
      type: 'line' as const,
      line,
      y0: line.y0,
      y1: line.y1,
      box: boxOf(line),
      ...margins(line, box && !codeBoxes.has(box) ? box : undefined),
    };
    const entry = matched.get(line);
    if (entry) return { ...base, role: 'heading', heading: entry };
    if (
      LEADERS.test(line.text) ||
      (isTocPage && !line.bold) ||
      (isTocPage && PAGE_NUMBER.test(line.text))
    ) {
      return { ...base, role: 'toc' };
    }
    if (isCode(line, i)) return { ...base, role: 'code', left: box ? box.x0 : base.left };
    const count = letters(line.text);
    if (line.size >= stats.bodySize * 1.12 && line.mono < 0.5 && count > 1 && count < 120) {
      const rank = stats.headingSizes.findIndex((s) => s <= line.size + 0.3);
      const level = stats.outlineDepth
        ? Math.max(stats.outlineDepth + 1, numberingDepth(line.text) ?? 0)
        : (rank < 0 ? stats.headingSizes.length : rank) + 1;
      return { ...base, role: 'heading', heading: { level: Math.min(level, 6) } };
    }
    const bullet = bullets.some((b) => {
      const y = (b.y0 + b.y1) / 2;
      const gap = line.x0 - b.x1;
      return y > line.y - line.size * 0.9 && y < line.y + 1 && gap > 0 && gap < line.size * 2.5;
    });
    return { ...base, role: 'text', ...(bullet && { bullet }) };
  });

  if (multiColumn) {
    elements.push(...lineElements);
    for (const block of blocks) {
      const rect = block.type === 'figure' ? block.region : undefined;
      const at = elements.findIndex(
        (e) =>
          e.type === 'line' &&
          e.y0 > block.y0 &&
          (!rect || (e.line.x0 < rect.x1 && e.line.x1 > rect.x0)),
      );
      elements.splice(at < 0 ? elements.length : at, 0, block);
    }
  } else elements.push(...[...lineElements, ...blocks].sort((a, b) => a.y0 - b.y0));

  return {
    ...base,
    dests: page.dests.filter((d) => !atNotes.has(d.id)),
    inks: page.inks,
    elements,
    notes,
    boxes,
    unprinted: missed.filter((entry) => page.outline.includes(entry)),
  };
};

/** Drop leaders and page numbers from a line of a printed contents list. */
export const tocInlines = (line: Line) => stripLeaders(lineInlines(line));
export const endsTocEntry = (line: Line) => LEADERS.test(line.text) || PAGE_NUMBER.test(line.text);
