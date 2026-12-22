import type * as PDFJS from '@pdfjs/pdf.mjs';

type PdfItem = Awaited<ReturnType<PDFJS.PDFPageProxy['getTextContent']>>['items'][number];
type TextItem = Extract<PdfItem, { str: string }>;
type TextMarkedContent = Exclude<PdfItem, TextItem>;

/** `actualText` is our addition to PDF.js: scripts/patch-pdfjs-worker.mjs. */
export type ContentItem = TextItem | (TextMarkedContent & { actualText?: string | null });

/** A PDF string: UTF-16 or UTF-8 when it says so, else close to Latin-1. */
const decode = (bytes: string): string => {
  const encoding = bytes.startsWith('\xfe\xff')
    ? 'utf-16be'
    : bytes.startsWith('\xef\xbb\xbf')
      ? 'utf-8'
      : null;
  if (!encoding) return bytes;
  return new TextDecoder(encoding).decode(Uint8Array.from(bytes, (c) => c.charCodeAt(0)));
};

/** Put the given spelling in place of the glyphs, if they stand on one line. */
const respell = (items: TextItem[], spelling: string): TextItem[] => {
  const inked = items.filter((item) => item.str.trim());
  const [first, last] = [inked[0], inked.at(-1)];
  if (!first || !last || !spelling.trim()) return items;
  const [x, y] = [first.transform[4] as number, first.transform[5] as number];
  if (inked.some((item) => Math.abs(item.transform[5] - y) > item.height * 0.5)) return items;
  // PDF.js finds the space before a glyph only when it gets to the glyph.
  const space = /^\s*/.exec(first.str)![0];
  const end = Math.max(...inked.map((item) => item.transform[4] + item.width));
  return [
    ...items.slice(0, items.indexOf(first)),
    { ...first, str: space + spelling.trimStart(), width: end - x },
    ...items.slice(items.lastIndexOf(last) + 1),
  ];
};

/**
 * The text items of a page, spelled the way the PDF says they are. Glyphs come
 * in the order they are drawn, and ones for a joined or reshaped letter may
 * have no character at all; PDFs that care, such as Chrome's, note what such
 * glyphs spell. `keep` tells which glyphs to leave alone.
 */
export const spellItems = (
  items: ContentItem[],
  keep: (item: TextItem) => boolean = () => false,
): TextItem[] => {
  const spelled: TextItem[] = [];
  let depth = 0;
  let open: { depth: number; from: number; spelling: string } | undefined;
  for (const item of items) {
    if ('str' in item) {
      spelled.push(item);
    } else if (item.type !== 'endMarkedContent') {
      depth++;
      // The outermost spelling covers whatever is inside.
      if (!open && item.actualText) {
        open = { depth, from: spelled.length, spelling: decode(item.actualText) };
      }
    } else {
      if (open?.depth === depth) {
        const covered = spelled.splice(open.from);
        spelled.push(...(covered.some(keep) ? covered : respell(covered, open.spelling)));
        open = undefined;
      }
      depth--;
    }
  }
  return spelled;
};
