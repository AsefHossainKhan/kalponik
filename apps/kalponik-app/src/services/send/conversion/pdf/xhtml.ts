import type { TocEntry } from '../types';
import { inkRule } from './inks';
import { plainText, resolveHyphens } from './inline';
import type { Block, Book, Chapter, Inline, Note } from './types';

/** Everything XML 1.0 has no place for, which PDF text can contain. */
const FORBIDDEN =
  /[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]|[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g;

/** What stands for a letter that the PDF doesn't identify. */
const UNREAD = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffd\uffff]/;

/** Whether text of the book is missing letters the PDF doesn't identify.
 *  Pictures don't count: they still show theirs. */
export const losesLetters = ({ blocks, notes }: Book): boolean => {
  const unread = (content: Inline[] = []) => content.some((i) => UNREAD.test(i.text));
  return (
    notes.some((note) => unread(note.content)) ||
    blocks.some((block) => {
      switch (block.type) {
        case 'figure':
          return unread(block.caption);
        case 'item':
          return block.paragraphs.some(unread);
        case 'table':
          return block.rows.some((row) => row.some(unread));
        case 'code':
          return block.lines.some((line) => UNREAD.test(line));
        default:
          return unread(block.content);
      }
    })
  );
};

export const escapeXml = (text: string): string =>
  text
    // PDF.js's mark for a glyph the PDF gives no character for.
    .replace(/\uffff/g, '□')
    .replace(FORBIDDEN, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

export const STYLE = `
body { line-height: 1.5; }
h1, h2, h3, h4, h5, h6 { line-height: 1.3; text-align: start; }
h1 { font-size: 1.7em; }
h2 { font-size: 1.35em; }
h3 { font-size: 1.18em; }
h4, h5, h6 { font-size: 1.05em; }
p { margin: 0.6em 0; }
ul, ol { margin: 0.5em 0 0.8em; padding-inline-start: 1.5em; }
li { margin: 0.3em 0; }
li > p { margin: 0.3em 0; }
figure { margin: 1em 0; text-align: center; }
figure img { max-width: 100%; height: auto; }
figcaption { font-size: 0.9em; margin-top: 0.4em; }
pre { white-space: pre-wrap; overflow-wrap: anywhere; font-size: 0.8em; line-height: 1.4;
  text-align: start; padding: 0.6em 0.8em; background: rgba(128, 128, 128, 0.07);
  border: 1px solid rgba(128, 128, 128, 0.3); border-radius: 3px; }
code { font-family: monospace; font-size: 0.9em; overflow-wrap: anywhere; }
pre code { font-size: 1em; }
table { border-collapse: collapse; width: 100%; font-size: 0.85em; }
th, td { padding: 0.35em 0.4em; vertical-align: top; text-align: start;
  border-bottom: 1px solid rgba(128, 128, 128, 0.4); }
th.number, td.number { text-align: end; }
td.number { white-space: nowrap; }
table.wide { table-layout: fixed; font-size: 0.72em; }
table.wide th, table.wide td { padding: 0.35em 0.3em; hyphens: auto; -webkit-hyphens: auto; }
.box { border-inline-start: 3px solid rgba(128, 128, 128, 0.6); padding-inline-start: 0.8em; margin: 1em 0; }
.toc { margin: 0.2em 0; text-align: start; }
.note { font-size: 0.85em; }
`;

/** Characters of table text that fit side by side on a phone. */
const PHONE_CHARS = 56;
/** A table that needs more than this scrolls sideways rather than being squeezed. */
const MAX_CHARS = 90;
const CELL_PADDING = 1.5;
/** How much wider bold type runs. */
const BOLD = 1.2;

/**
 * Column widths, in percent, for a table that would run off a phone's screen;
 * nothing for one that fits or that would only turn into splinters. Words can
 * be hyphenated, but a number cut in two reads as another number, so columns
 * get room for their longest number first and share the rest.
 */
const columnWidths = (rows: Inline[][][], header: number): number[] | undefined => {
  const count = Math.max(...rows.map((row) => row.length));
  const needs = Array.from({ length: count }, (_, i) => {
    const need = { word: 0, number: 0, text: 0 };
    rows.forEach((row, r) => {
      const cell = row[i] ?? [];
      const wide = r < header || cell.some((piece) => piece.bold) ? BOLD : 1;
      const text = plainText(cell);
      need.text = Math.max(need.text, text.length);
      for (const token of text.split(/\s+/)) {
        const isNumber = /\d/.test(token) && !/\p{L}{3}/u.test(token);
        const parts = isNumber ? [token] : token.split(/[/-]+/);
        const length = Math.max(...parts.map((p) => p.length)) * wide + CELL_PADDING;
        need.word = Math.max(need.word, length);
        if (isNumber) need.number = Math.max(need.number, length);
      }
    });
    return need;
  });
  const sum = (values: number[]) => values.reduce((a, b) => a + b, 0);
  const words = sum(needs.map((n) => n.word));
  if (words <= PHONE_CHARS || words > MAX_CHARS) return undefined;
  const room = PHONE_CHARS - sum(needs.map((n) => n.number));
  if (room < PHONE_CHARS * 0.3) return undefined;
  // A little for the length of the text; its root keeps one wordy column from taking all.
  const wants = needs.map((n) => n.word - n.number + Math.sqrt(n.text) * 0.4);
  const total = sum(wants);
  return needs.map((n, i) => {
    const width = n.number + (wants[i]! / total) * room;
    return Math.round((width / PHONE_CHARS) * 1000) / 10;
  });
};

/** Which columns hold only numbers below the header; print lines those up. */
const numberColumns = (rows: Inline[][][], header: number): boolean[] =>
  (rows[0] ?? []).map((_, i) => {
    const cells = rows.slice(header).map((row) => plainText(row[i] ?? []).trim());
    const isNumber = (text: string) => /^[~≈<>±+\-−$€£¥]*\d[\d.,]*\s*[%×xKMB]?$/.test(text);
    return cells.some(isNumber) && cells.every((c) => /^[-–—]?$/.test(c) || isNumber(c));
  });

const fileName = (chapter: number) => `chapter${chapter + 1}.xhtml`;

class Renderer {
  constructor(
    private readonly book: Book,
    /** Which chapter each link target ended up in. */
    private readonly homes: Map<string, number>,
    private readonly notes: Map<string, Note>,
    private readonly chapter: number,
  ) {}

  readonly usedNotes: Note[] = [];
  readonly usedInks = new Set<string>();

  text(text: string): string {
    return escapeXml(resolveHyphens(text, this.book.vocabulary).replace(/\s+/g, ' '));
  }

  #href(href: string | undefined): string | undefined {
    if (!href?.startsWith('#')) return href;
    const home = this.homes.get(href.slice(1));
    if (home === undefined) return undefined;
    return home === this.chapter ? href : fileName(home) + href;
  }

  /** The note a mark leads to, by its number or by the PDF's own link. */
  #noteOf(piece: Inline): Note | undefined {
    if (piece.note) return this.notes.get(piece.note);
    return piece.vert === 'sup' && piece.href ? this.notes.get(piece.href) : undefined;
  }

  #styled(piece: Inline): string {
    let html = this.text(piece.text);
    // Stars and the like only come from a fixed-width font.
    if (piece.code && !/^[\s\p{So}]+$/u.test(piece.text)) html = `<code>${html}</code>`;
    if (piece.italic) html = `<em>${html}</em>`;
    if (piece.bold) html = `<strong>${html}</strong>`;
    if (piece.vert) html = `<${piece.vert}>${html}</${piece.vert}>`;
    return html;
  }

  inlines(content: Inline[]): string {
    const last = content.length - 1;
    const pieces = content.map((piece, i) => ({
      ...piece,
      text:
        i === 0 && i === last
          ? piece.text.trim()
          : i === 0
            ? piece.text.trimStart()
            : i === last
              ? piece.text.trimEnd()
              : piece.text,
    }));
    let html = '';
    for (let i = 0; i < pieces.length; i++) {
      const piece = pieces[i]!;
      const note = this.#noteOf(piece);
      if (note) {
        if (!this.usedNotes.includes(note)) this.usedNotes.push(note);
        html += `<a epub:type="noteref" role="doc-noteref" href="#${note.id}">${this.#styled(piece)}</a>`;
        continue;
      }
      const href = this.#href(piece.href);
      if (!href) {
        html += this.#styled(piece);
        continue;
      }
      let inner = this.#styled(piece);
      while (pieces[i + 1]?.href === piece.href && !this.#noteOf(pieces[i + 1]!)) {
        inner += this.#styled(pieces[++i]!);
      }
      html += `<a href="${escapeXml(href)}">${inner}</a>`;
    }
    return html;
  }

  /** Code with its printed colours; spaces take that of the text before. */
  #code(lines: string[], inks: (string | undefined)[] | undefined): string {
    const text = lines.join('\n');
    if (!inks) return escapeXml(text);
    const parts: { ink?: string; text: string }[] = [{ text: '' }];
    let i = 0;
    for (const char of text) {
      const last = parts.at(-1)!;
      const ink = char.trim() ? inks[i++] : last.ink;
      if (ink === last.ink) last.text += char;
      else parts.push({ ink, text: char });
    }
    return parts
      .map(({ ink, text: part }) => {
        if (!ink) return escapeXml(part);
        this.usedInks.add(ink);
        const end = part.trimEnd().length;
        return `<span class="ink-${ink}">${escapeXml(part.slice(0, end))}</span>${escapeXml(part.slice(end))}`;
      })
      .join('');
  }

  /** The first id goes on the element, any others on empty anchors in it. */
  #ids(block: Block): { attribute: string; anchors: string } {
    const [first, ...rest] = [...new Set(block.ids)];
    return {
      attribute: first ? ` id="${escapeXml(first)}"` : '',
      anchors: rest.map((id) => `<span id="${escapeXml(id)}"></span>`).join(''),
    };
  }

  block(block: Exclude<Block, { type: 'item' }>): string {
    const { attribute, anchors } = this.#ids(block);
    switch (block.type) {
      case 'heading': {
        const tag = `h${Math.min(6, block.level)}`;
        return `<${tag}${attribute}>${anchors}${this.inlines(block.content)}</${tag}>`;
      }
      case 'p':
        return `<p${attribute}>${anchors}${this.inlines(block.content)}</p>`;
      case 'toc':
        return `<p class="toc"${attribute}>${anchors}${this.inlines(block.content)}</p>`;
      case 'code':
        return `<pre${attribute}>${anchors}<code>${this.#code(block.lines, block.inks)}</code></pre>`;
      case 'table': {
        const widths = columnWidths(block.rows, block.header);
        const numbers = numberColumns(block.rows, block.header);
        const cell = (content: Inline[]) => {
          const html = this.inlines(content);
          // Let a narrow column break after a slash; tags stay as they are.
          return widths
            ? html.replace(/<[^>]*>|(?<=\p{L})\/(?=\p{L})/gu, (m) => (m === '/' ? '/<wbr/>' : m))
            : html;
        };
        const columns =
          widths &&
          `<colgroup>${widths.map((w) => `<col style="width: ${w}%"/>`).join('')}</colgroup>`;
        const row = (cells: Inline[][], tag: string) =>
          `<tr>${cells
            .map((c, i) => `<${tag}${numbers[i] ? ' class="number"' : ''}>${cell(c)}</${tag}>`)
            .join('')}</tr>`;
        const head = block.rows.slice(0, block.header).map((r) => row(r, 'th'));
        const body = block.rows.slice(block.header).map((r) => row(r, 'td'));
        return (
          (anchors && `<div>${anchors}</div>`) +
          `<table${attribute}${widths ? ' class="wide"' : ''}>${columns ?? ''}${head.length ? `<thead>${head.join('')}</thead>` : ''}` +
          `<tbody>${body.join('\n')}</tbody></table>`
        );
      }
      case 'figure': {
        const caption = block.caption ? this.inlines(block.caption) : '';
        const alt = this.text((block.caption ? plainText(block.caption) : block.alt) ?? '').trim();
        const image = block.image
          ? `<img src="${escapeXml(block.image.path)}" alt="${alt}" style="width: ${block.image.ems}em"/>`
          : '';
        return (
          `<figure${attribute}>${anchors}${image}` +
          `${caption && `<figcaption>${caption}</figcaption>`}</figure>`
        );
      }
    }
  }

  /** Consecutive items as nested lists; `level` is the depth being opened. */
  list(items: Extract<Block, { type: 'item' }>[], level: number): string {
    let html = '';
    for (let i = 0; i < items.length; ) {
      const { ordered } = items[i]!;
      const tag = ordered ? 'ol' : 'ul';
      html += `<${tag}>`;
      while (i < items.length && (items[i]!.level > level || items[i]!.ordered === ordered)) {
        const item = items[i++]!;
        const { attribute, anchors } = this.#ids(item);
        const value = item.value === undefined ? '' : ` value="${item.value}"`;
        const text = item.paragraphs.map((p) => this.inlines(p));
        const inner = text.length === 1 ? text[0]! : text.map((t) => `<p>${t}</p>`).join('');
        const from = i;
        while (i < items.length && items[i]!.level > level) i++;
        const nested = i > from ? this.list(items.slice(from, i), level + 1) : '';
        html += `<li${attribute}${value}>${anchors}${inner}${nested}</li>`;
      }
      html += `</${tag}>`;
    }
    return html;
  }

  blocks(blocks: Block[]): string {
    const parts: string[] = [];
    // A listing has a background of its own, so a box around only code adds nothing.
    const framed = new Set(blocks.filter((b) => b.type !== 'code').map((b) => b.box));
    // One with a heading in it is a section of the book, not an aside.
    for (const block of blocks) if (block.type === 'heading') framed.delete(block.box);
    const boxOf = (block: Block) => (framed.has(block.box) ? block.box : undefined);
    let box: number | undefined;
    for (let i = 0; i < blocks.length; ) {
      const block = blocks[i]!;
      if (boxOf(block) !== box) {
        if (box !== undefined) parts.push('</div>');
        if (boxOf(block) !== undefined) parts.push('<div class="box">');
        box = boxOf(block);
      }
      if (block.type === 'item') {
        const from = i;
        while (blocks[i]?.type === 'item' && boxOf(blocks[i]!) === box) i++;
        const items = blocks.slice(from, i) as Extract<Block, { type: 'item' }>[];
        parts.push(this.list(items, Math.min(...items.map((item) => item.level))));
      } else {
        parts.push(this.block(block));
        i++;
      }
    }
    if (box !== undefined) parts.push('</div>');
    return parts.join('\n');
  }
}

/** Cut the book at its top-level contents entries and write each part. */
export const renderChapters = (
  book: Book,
  { title, language }: { title: string; language: string },
): Chapter[] => {
  const topLevel = Math.min(...book.toc.map((t) => t.level));
  const starts = new Set(book.toc.filter((t) => t.level === topLevel).map((t) => t.id));
  const parts: Block[][] = [[]];
  for (const block of book.blocks) {
    if (block.ids.some((id) => starts.has(id)) && parts.at(-1)!.length > 0) parts.push([]);
    parts.at(-1)!.push(block);
  }
  const homes = new Map<string, number>();
  parts.forEach((blocks, chapter) => {
    for (const block of blocks) for (const id of block.ids) homes.set(id, chapter);
  });
  const notes = new Map(
    book.notes.flatMap((n) =>
      [n.id, ...(n.targets ?? []).map((t) => `#${t}`)].map((key) => [key, n] as const),
    ),
  );
  const everUsed = new Set<Note>();

  const rendered = parts.map((blocks, chapter) => {
    const renderer = new Renderer(book, homes, notes, chapter);
    const body = renderer.blocks(blocks);
    for (const note of renderer.usedNotes) everUsed.add(note);
    return { renderer, blocks, body };
  });
  // Readers hide footnote asides, so a note no mark leads to is shown as text.
  const orphans = book.notes.filter((n) => !everUsed.has(n));

  return rendered.map(({ renderer, blocks, body }, chapter) => {
    const toc: TocEntry[] = book.toc
      .filter((t) => homes.get(t.id) === chapter)
      .map((t) => ({ ...t, text: resolveHyphens(t.text, book.vocabulary) }));
    const [from, to] = [
      blocks[0]?.page ?? 0,
      parts[chapter + 1]?.[0]?.page ?? Number.POSITIVE_INFINITY,
    ];
    const asides = [...renderer.usedNotes].map(
      (n) =>
        `<aside epub:type="footnote" role="doc-footnote" id="${n.id}"><p>${renderer.inlines(n.content)}</p></aside>`,
    );
    const shown = orphans
      .filter((n) => (n.page >= from || chapter === 0) && n.page < to)
      .map(
        (n) =>
          `<p class="note" id="${n.id}">${escapeXml(n.marker)} ${renderer.inlines(n.content)}</p>`,
      );
    const first = blocks.find((b) => b.ids.some((id) => starts.has(id)));
    const name = toc.find((t) => first?.ids.includes(t.id))?.text ?? title;
    const lang = escapeXml(language);
    const inks = [...renderer.usedInks].sort().map(inkRule);
    const style = inks.length > 0 ? `<style type="text/css">\n${inks.join('\n')}\n</style>` : '';
    return {
      title: name,
      toc,
      xhtml: `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" lang="${lang}" xml:lang="${lang}">
<head><title>${escapeXml(name)}</title><link rel="stylesheet" type="text/css" href="style.css"/>${style}</head>
<body>
${[body, ...shown, ...asides].join('\n')}
</body>
</html>`,
    };
  });
};
