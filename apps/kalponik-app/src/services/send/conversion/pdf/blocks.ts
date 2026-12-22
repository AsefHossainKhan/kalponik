import type { TocEntry } from '../types';
import { stackCode } from './code';
import { joinInlines, plainText, Vocabulary } from './inline';
import { colorAt, type InkSpan, inkOf } from './inks';
import {
  endsTocEntry,
  type LineElement,
  type PageElement,
  type PageLayout,
  tocInlines,
} from './layout';
import { type Line, lineInlines } from './lines';
import type { Block, Book, DocStats, Inline, Note, OutlineEntry, Run } from './types';

type ItemBlock = Extract<Block, { type: 'item' }>;
type CodeBlock = Extract<Block, { type: 'code' }>;
type TableBlock = Extract<Block, { type: 'table' }>;

const BULLET = /^\s*([•◦▪▫‣⁃·∙●○■□–—➢➤✓✔➔*\uf0b7\uf0a7-])(?=\s|$)/;
const NUMBER = /^\s*(\d{1,3})[.)](?=\s|$)/;
const LETTER = /^\s*\(?([a-zA-Z]|[ivx]{1,4}|\d{1,2})[.)](?=\s|$)/;
const WRAP_ARROW = /^\s*[↪⤷]\s*/;

interface Marker {
  ordered: boolean;
  value?: number;
  /** A marker that a plain list can't show, kept as text. */
  label?: string;
  /** Where the marker starts; unknown for a drawn one. */
  markerX?: number;
  /** Where the item's text starts. */
  textX: number;
  /** One run holds marker and text, so `textX` is only an estimate. */
  guessed?: boolean;
  runs: Run[];
}

interface OpenList {
  markerX?: number;
  textX: number;
  block: ItemBlock;
  guessed?: boolean;
  /** The item's first line, while no other has shown where its text starts. */
  first?: LineElement;
}

/** Whether two items hang from the same list: same marker or text column. */
const sameList = (a: Pick<Marker, 'markerX' | 'textX'>, b: Pick<Marker, 'markerX' | 'textX'>) =>
  Math.abs(a.textX - b.textX) <= 3 ||
  (a.markerX !== undefined && b.markerX !== undefined && Math.abs(a.markerX - b.markerX) < 2);

/** Size of the text around inline code, which is often set smaller. */
const textSize = (line: Line) =>
  Math.max(...line.runs.filter((r) => r.text.trim()).map((r) => r.size));

/** The runs after the first `length` characters of a line. */
const dropChars = (runs: Run[], length: number): Run[] => {
  const kept: Run[] = [];
  let left = length;
  for (const run of runs) {
    if (left >= run.text.length) {
      left -= run.text.length;
      continue;
    }
    const share = left / run.text.length;
    kept.push({
      ...run,
      text: run.text.slice(left),
      x: run.x + run.width * share,
      width: run.width * (1 - share),
    });
    left = 0;
  }
  while (kept[0] && !kept[0].text.trim()) kept.shift();
  return kept;
};

const readMarker = ({ line, bullet }: LineElement): Marker | null => {
  if (bullet) return { ordered: false, textX: line.x0, runs: line.runs };
  const match = BULLET.exec(line.text) ?? NUMBER.exec(line.text) ?? LETTER.exec(line.text);
  if (!match) return null;
  const runs = dropChars(line.runs, match[0].length);
  if (runs.length === 0) return null;
  if (/^\s/.test(runs[0]!.text)) runs[0] = { ...runs[0]!, text: runs[0]!.text.trimStart() };
  const guessed = !line.runs.some((r) => r.x === runs[0]!.x);
  const at = { markerX: line.x0, textX: runs[0]!.x, guessed, runs };
  if (BULLET.test(line.text)) return { ordered: false, ...at };
  const number = NUMBER.exec(line.text);
  if (number) return { ordered: true, value: Number(number[1]), ...at };
  return { ordered: false, label: match[0].trim(), ...at };
};

/** Bold from its first word to its last. */
const allBold = (line: Line) => line.runs.every((r) => r.bold || !/[\p{L}\p{N}]/u.test(r.text));

/** Whether bold type marks a new paragraph: a title above, or a label ahead. */
const startsAfresh = (last: Line, line: Line) => {
  const isTitle = allBold(last) && !/[.,;:]\s*$/.test(last.text);
  const start = line.runs.findIndex((r) => r.text.trim());
  const first = line.runs[start]!;
  if (isTitle && !first.bold && /^\s*\p{Lu}/u.test(line.text)) return true;
  // The colon after a label can be bold or not.
  const lead = first.text + (/^\s*:/.exec(line.runs[start + 1]?.text ?? '')?.[0] ?? '');
  const label = first.bold && !allBold(line) && /^\s*\p{Lu}[^.:]{2,60}:\s*$/u.test(lead);
  return label && (isTitle || /[.!?。！？]["”’)\]]*\s*$/.test(last.text));
};

const firstWordWidth = (line: Line) => {
  const text = line.text.trimStart();
  const word = /^\S+/.exec(text)?.[0] ?? '';
  return ((line.x1 - line.x0) * word.length) / Math.max(1, text.length);
};

/** Turns pages, one at a time and in order, into the blocks of a book. */
export class BlockBuilder {
  #blocks: Block[] = [];
  #notes: Note[] = [];
  #toc: TocEntry[] = [];
  #vocabulary = new Vocabulary();
  /** The paragraph or list item that the next line may still belong to. */
  #open: { content: Inline[]; last: LineElement; left: number; item?: ItemBlock } | null = null;
  #lists: OpenList[] = [];
  /** Figures met while a paragraph was still open; they go after it. */
  #waiting: Block[] = [];
  #code: { block: CodeBlock; last: Line; inset: number; step: number } | null = null;
  #table: { block: TableBlock; page: number; columns: number[] } | null = null;
  #heading: { block: Extract<Block, { type: 'heading' }>; last: LineElement } | null = null;
  #tocOpen = false;
  #pendingIds: string[] = [];
  #page = 0;
  #inks: InkSpan[] = [];
  /** The last line ended in a hyphen. */
  #split = false;
  #boxCount = 0;
  #lastBox: number | undefined;
  /** No text of the current page has been added yet. */
  #newPage = false;

  constructor(private readonly stats: DocStats) {}

  addPage(layout: PageLayout): void {
    this.#page = layout.index;
    this.#inks = layout.inks;
    this.#newPage = true;
    const boxIds = this.#numberBoxes(layout);
    const targets = [
      ...layout.dests.map(({ id, y }) => ({ id, y })),
      ...layout.unprinted.map(({ id, y }) => ({ id, y })),
    ].sort((a, b) => a.y - b.y);
    for (const entry of layout.outline) this.#addToc(entry.id, entry.title, entry.level);
    for (const element of layout.elements) {
      while (targets[0] && targets[0].y <= element.y1 - 2)
        this.#pendingIds.push(targets.shift()!.id);
      this.#add(element, element.box === undefined ? undefined : boxIds[element.box]);
      if (element.type !== 'figure') this.#newPage = false;
    }
    for (const { id } of targets) this.#pendingIds.push(id);
    this.#addNotes(layout);
    this.#trackUnplaced(layout);
  }

  /** Contents entries whose heading hasn't turned up; look on the next page. */
  unplaced: OutlineEntry[] = [];

  #trackUnplaced(layout: PageLayout) {
    const found = new Set(
      layout.elements.flatMap((e) => (e.type === 'line' && e.heading?.id ? [e.heading.id] : [])),
    );
    const order = (id: string) => this.#toc.findIndex((t) => t.id === id);
    // The outline is in reading order: once a later entry is found, stop.
    const reached = Math.max(-1, ...[...found].map(order));
    this.unplaced = [...this.unplaced, ...layout.unprinted].filter(
      ({ id }) => !found.has(id) && order(id) > reached,
    );
  }

  /** Take back the stand-in place of a heading that has now turned up. */
  #retract(id: string) {
    this.#pendingIds = this.#pendingIds.filter((other) => other !== id);
    for (const block of [...this.#blocks, ...this.#waiting]) {
      if (block.ids.includes(id)) block.ids = block.ids.filter((other) => other !== id);
    }
  }

  finish(): Book {
    this.#close();
    if (this.#pendingIds.length > 0) this.#blocks.at(-1)?.ids.push(...this.#pendingIds);
    this.#pendingIds = [];
    this.#mergeHeadingToc();
    for (const block of this.#blocks) {
      if (block.type !== 'code') continue;
      const colored = block.inks?.some(Boolean) ? block.inks : undefined;
      Object.assign(block, stackCode(block.lines, colored));
    }
    return {
      blocks: this.#blocks,
      notes: this.#notes,
      toc: this.#toc,
      vocabulary: this.#vocabulary,
    };
  }

  #addToc(id: string, text: string, level: number) {
    this.#toc.push({ id, text, level });
  }

  /** Headings found by size name themselves once all their lines are in. */
  #mergeHeadingToc() {
    if (this.stats.outlineDepth > 0 || this.#toc.length > 0) return;
    this.#blocks.forEach((block, i) => {
      if (block.type !== 'heading') return;
      const id = `h${i}`;
      block.ids.push(id);
      this.#addToc(id, plainText(block.content), block.level);
    });
  }

  /** A box that reaches the page end goes on in one at the next page's top. */
  #numberBoxes(layout: PageLayout): number[] {
    const first = layout.elements[0];
    return layout.boxes.map((_, i) =>
      i === first?.box && this.#lastBox !== undefined ? this.#lastBox : ++this.#boxCount,
    );
  }

  #ids(): string[] {
    const ids = this.#pendingIds;
    this.#pendingIds = [];
    return ids;
  }

  #push<T extends Block>(block: T): T {
    this.#blocks.push(block);
    return block;
  }

  /** End whatever is open and put the figures that waited after it. */
  #close(keepLists = false) {
    this.#open = null;
    this.#heading = null;
    this.#code = null;
    this.#tocOpen = false;
    if (!keepLists) this.#lists = [];
    this.#blocks.push(...this.#waiting);
    this.#waiting = [];
  }

  #add(element: PageElement, box: number | undefined) {
    const base = { page: this.#page, ...(box !== undefined && { box }) };
    if (this.#open && box !== this.#lastBox && element.type !== 'figure') this.#close();
    this.#lastBox = box;
    if (element.type === 'line') {
      this.#addWords(element.line.text);
      if (element.role !== 'text') this.#endText();
      if (element.role === 'heading') this.#addHeading(element, base);
      else if (element.role === 'code') this.#addCode(element, base);
      else if (element.role === 'toc') this.#addContents(element, base);
      else this.#addText(element, base);
    } else if (element.type === 'table') {
      this.#endText();
      this.#close();
      this.#addTable(element, base);
    } else {
      const { kind, region, caption, alt, image } = element;
      const block: Block = {
        ...base,
        type: 'figure',
        ids: this.#ids(),
        kind,
        region,
        caption,
        alt,
        image,
      };
      // Hold it back while the text around it may be one paragraph.
      if (this.#open && kind === 'figure') this.#waiting.push(block);
      else {
        this.#close(true);
        this.#push(block);
      }
    }
  }

  /** Count a line's words, without the halves of one split at its ends. */
  #addWords(text: string) {
    const whole = this.#split ? text.replace(/^\s*\S+/, '') : text;
    this.#split = /\p{L}-\s*$/u.test(text);
    this.#vocabulary.add(this.#split ? whole.replace(/\S+\s*$/, '') : whole);
  }

  #endText() {
    if (this.#open || this.#lists.length > 0) {
      const { heading, code } = { heading: this.#heading, code: this.#code };
      this.#close();
      this.#heading = heading;
      this.#code = code;
    }
  }

  #addHeading(element: LineElement, base: { page: number; box?: number }) {
    const { line, heading } = element;
    const last = this.#heading;
    const sameHeading =
      last &&
      !this.#newPage &&
      last.last.heading!.id === heading!.id &&
      last.last.heading!.level === heading!.level &&
      Math.abs(last.last.line.size - line.size) < 0.5 &&
      line.y - last.last.line.y < line.size * 1.8;
    const content = lineInlines(line).map(({ bold: _, ...rest }) => rest as Inline);
    if (sameHeading) {
      joinInlines(last.block.content, content);
      last.last = element;
      return;
    }
    this.#close();
    if (this.unplaced.some(({ id }) => id === heading!.id)) this.#retract(heading!.id!);
    const ids = [...this.#ids(), ...(heading!.id ? [heading!.id] : [])];
    const block = this.#push({
      ...base,
      type: 'heading' as const,
      level: heading!.level,
      ids,
      content,
    });
    this.#heading = { block, last: element };
  }

  #addContents(element: LineElement, base: { page: number; box?: number }) {
    const { line } = element;
    const content = tocInlines(line);
    const last = this.#blocks.at(-1);
    if (this.#tocOpen && last?.type === 'toc') joinInlines(last.content, content);
    else {
      this.#close();
      this.#push({ ...base, type: 'toc', ids: this.#ids(), content });
    }
    this.#tocOpen = !endsTocEntry(line);
  }

  #addCode(element: LineElement, base: { page: number; box?: number }) {
    const { line } = element;
    const mono = line.runs.filter((r) => r.mono && r.text.trim());
    const longest = mono.reduce<Run | undefined>(
      (a, b) => (!a || b.text.length > a.text.length ? b : a),
      undefined,
    );
    const step = longest
      ? longest.width / [...longest.text].length
      : (this.#code?.step ?? line.size * 0.6);
    const code = this.#code;
    const goesOn = code && (this.#newPage || line.y - code.last.y < this.stats.leading * 3);
    if (!goesOn || code.block.box !== base.box) {
      this.#close();
      const block = this.#push({
        ...base,
        type: 'code' as const,
        ids: this.#ids(),
        lines: [],
        inks: [],
      });
      this.#code = { block, last: line, inset: line.x0 - element.left, step };
    } else if (!this.#newPage) {
      const blanks = Math.round((line.y - code.last.y) / (line.size * 1.65)) - 1;
      for (let i = 0; i < blanks; i++) code.block.lines.push('');
    }
    const open = this.#code!;
    const inset = line.x0 - element.left;
    if (inset < open.inset - step * 0.6) {
      // This line starts further left than any before: shift those right.
      const shift = Math.round((open.inset - inset) / step);
      open.block.lines = open.block.lines.map((l) => (l ? ' '.repeat(shift) + l : l));
      open.inset = inset;
    }
    const origin = element.left + open.inset;
    // Listings can set two columns side by side.
    const beside =
      !!goesOn && !this.#newPage && open.last !== line && Math.abs(line.y - open.last.y) < 2;
    let end = Number.POSITIVE_INFINITY;
    let inks: (string | undefined)[] = [];
    let text = beside ? (open.block.lines.pop() ?? '') : '';
    for (const run of line.runs) {
      if (!run.text.trim()) continue;
      const column = Math.round((run.x - origin) / step);
      const gap = text && run.x - end > step * 0.3 && !/\s$/.test(text) ? 1 : 0;
      text = text.padEnd(Math.max(column, text.length + gap)) + run.text;
      end = run.x + run.width;
      const chars = [...run.text];
      const width = run.width / chars.length;
      for (const [i, char] of chars.entries()) {
        if (char.trim()) inks.push(inkOf(colorAt(this.#inks, run.x + (i + 0.5) * width, run.y)));
      }
    }
    const wrapped = WRAP_ARROW.exec(text);
    if (wrapped && open.block.lines.length > 0) {
      const last = open.block.lines.pop()!;
      inks = inks.slice(1); // The arrow.
      open.block.lines.push(`${last.trimEnd()} ${text.slice(wrapped[0].length)}`);
    } else open.block.lines.push(text.trimEnd());
    open.block.inks!.push(...inks);
    open.last = line;
    open.step = step;
  }

  #addTable(
    element: Extract<PageElement, { type: 'table' }>,
    base: { page: number; box?: number },
  ) {
    const { rows, header, columns } = element.table;
    const open = this.#table;
    const goesOn =
      open &&
      this.#newPage &&
      open.page === this.#page - 1 &&
      this.#blocks.at(-1) === open.block &&
      open.columns.length === columns.length;
    if (goesOn) {
      const text = (row: Inline[][]) => row.map(plainText).join('|');
      const repeated =
        header > 0 && open.block.header > 0 && text(rows[0]!) === text(open.block.rows[0]!);
      open.block.rows.push(...rows.slice(repeated ? header : 0));
      open.block.ids.push(...this.#ids());
      open.page = this.#page;
    } else {
      const block = this.#push({ ...base, type: 'table' as const, ids: this.#ids(), rows, header });
      this.#table = { block, page: this.#page, columns };
    }
    if (!element.open) this.#table = null;
    for (const row of rows) for (const cell of row) this.#vocabulary.add(plainText(cell));
  }

  /** Whether a line starts a new paragraph rather than going on with one. */
  #breaks(element: LineElement): boolean {
    const open = this.#open!;
    const { last } = open;
    const { line, left } = element;
    const inCode = line.mono > 0.9 || last.line.mono > 0.9;
    const resized = Math.abs(textSize(line) - textSize(last.line)) > this.stats.bodySize * 0.08;
    if (resized && !inCode) return true;
    if (!this.#newPage && last.line.y < line.y) {
      if (line.y - last.line.y > this.stats.leading * 1.3) return true;
    }
    const room = last.right - last.line.x1;
    if (room > firstWordWidth(line) + line.size * 0.6) return true;
    // A justified line that stops short is a paragraph's last, even where the
    // next word wouldn't have fitted.
    const ends =
      /[.:!?。：！？]["”’)\]]*\s*$/.test(last.line.text) || (allBold(last.line) && !allBold(line));
    if (this.stats.justified && ends && room > line.size * 0.5) return true;
    if (!open.item && startsAfresh(last.line, line)) return true;
    const base = open.item ? open.left : left;
    return line.x0 > base + this.stats.bodySize * 0.7 && !(open.item && this.#newPage);
  }

  #addText(element: LineElement, base: { page: number; box?: number }) {
    const { line } = element;
    const marker = readMarker(element);
    const open = this.#open;
    const inList = this.#lists.length > 0;
    // A number at the start of a wrapped line isn't a list marker.
    const startsItem =
      marker &&
      (element.bullet ||
        !open ||
        this.#breaks(element) ||
        this.#lists.some((l) => sameList(l, marker)));
    if (startsItem) {
      this.#addItem(element, marker, base);
      return;
    }
    const list = this.#listAt(element);
    if (inList && list) {
      while (this.#lists.at(-1) !== list) this.#lists.pop();
      const content = lineInlines(line);
      const item = list.block;
      if (open?.item === item && !this.#breaks(element)) {
        joinInlines(open.content, content);
        open.last = element;
        return;
      }
      item.paragraphs.push(content);
      this.#open = { content, last: element, left: list.textX, item };
      return;
    }
    if (open && !open.item && !this.#breaks(element)) {
      joinInlines(open.content, lineInlines(line));
      open.last = element;
      return;
    }
    this.#close();
    const content = lineInlines(line);
    this.#push({ ...base, type: 'p', ids: this.#ids(), content });
    this.#open = { content, last: element, left: element.left };
  }

  /** The list whose text column a line is in. */
  #listAt(element: LineElement): OpenList | undefined {
    const { line } = element;
    const found = this.#lists.find((l) => Math.abs(l.textX - line.x0) < 2.5);
    const top = this.#lists.at(-1);
    if (found && !found.guessed) return found;
    if (!top?.first || this.#open?.last !== top.first || this.#breaks(element)) return undefined;
    // The item's second line shows where its text really starts: at a hanging
    // indent, or back at the margin when the item is a numbered paragraph.
    const markerX = top.markerX ?? top.textX;
    const hangs = line.x0 > markerX + 3 && Math.abs(line.x0 - top.textX) < line.size * 1.5;
    const unfinished =
      this.stats.justified ||
      !/[.:!?。：！？]["”’)\]]*\s*$/.test(top.first.line.text) ||
      /^\s*\p{Ll}/u.test(line.text);
    if (!hangs && !(line.x0 < markerX + 1 && unfinished)) return undefined;
    top.textX = line.x0;
    top.guessed = false;
    this.#open.left = line.x0;
    return top;
  }

  #addItem(element: LineElement, marker: Marker, base: { page: number; box?: number }) {
    this.#close(true);
    const sibling = this.#lists.findIndex((l) => sameList(l, marker));
    const { markerX, textX, guessed } = marker;
    let column = { textX, guessed };
    if (sibling >= 0) {
      const { textX: known, guessed: unsure } = this.#lists[sibling]!;
      if (guessed && !unsure && known > (markerX ?? known)) {
        column = { textX: known, guessed: false };
      }
      this.#lists.length = sibling;
    }
    while (this.#lists.length > 0 && this.#lists.at(-1)!.textX > marker.textX + 3)
      this.#lists.pop();
    const content = lineInlines({ runs: marker.runs });
    if (marker.label) content.unshift({ text: `${marker.label} ` });
    const block = this.#push({
      ...base,
      type: 'item' as const,
      ids: this.#ids(),
      level: this.#lists.length,
      ordered: marker.ordered,
      value: marker.value,
      paragraphs: [content],
    });
    this.#lists.push({ markerX, ...column, block, first: element });
    this.#open = { content, last: element, left: column.textX, item: block };
  }

  #addNotes(layout: PageLayout) {
    for (const { marker, id, targets, content } of layout.notes) {
      this.#vocabulary.add(plainText(content));
      const last = this.#notes.at(-1);
      if (marker && id) this.#notes.push({ id, marker, page: layout.index, targets, content });
      else if (last) joinInlines(last.content, content);
      else
        this.#notes.push({
          id: `fn-${layout.index + 1}-0`,
          marker: '',
          page: layout.index,
          content,
        });
    }
  }
}
