import type { TocEntry } from '../types';
import type { Vocabulary } from './inline';
import type { InkSpan } from './inks';

/** Page coordinates throughout: PDF points, origin top left, y downwards. */
export interface Rect {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

/** A piece of text in one font on one baseline. */
export interface Run {
  text: string;
  x: number;
  /** Baseline. */
  y: number;
  width: number;
  size: number;
  font: string;
  bold: boolean;
  italic: boolean;
  mono: boolean;
  math: boolean;
  /** `#id` inside the book, or an external URL. */
  href?: string;
  vert?: 'sup' | 'sub';
  /** Id of the footnote this mark refers to. */
  note?: string;
}

/** Something drawn that isn't text. */
export interface Shape extends Rect {
  kind: 'fill' | 'stroke' | 'image';
  color?: string;
  /** Index in `PageContent.forms` of the form XObject that draws it. */
  form?: number;
}

export interface LinkArea extends Rect {
  href: string;
}

/** An outline (bookmark) entry on the page it points to. */
export interface OutlineEntry {
  id: string;
  title: string;
  level: number;
  y: number;
}

export interface PageContent {
  /** Zero-based. */
  index: number;
  width: number;
  height: number;
  runs: Run[];
  shapes: Shape[];
  forms: Rect[];
  /** Link targets on this page. */
  dests: { id: string; y: number }[];
  outline: OutlineEntry[];
  /** The colours that text is drawn in. */
  inks: InkSpan[];
}

export interface Inline {
  text: string;
  bold?: boolean;
  italic?: boolean;
  code?: boolean;
  vert?: 'sup' | 'sub';
  href?: string;
  note?: string;
}

interface BlockBase {
  ids: string[];
  page: number;
  /** Consecutive blocks with the same number share one box. */
  box?: number;
}

export interface FigureImage {
  path: string;
  /** Width in ems of the book's body text. */
  ems: number;
}

export type FigureBlock = BlockBase & {
  type: 'figure';
  kind: 'figure' | 'equation' | 'table' | 'page';
  region: Rect;
  caption?: Inline[];
  /** Text of an equation or table that is shown as an image. */
  alt?: string;
  image?: FigureImage;
};

export type Block =
  | (BlockBase & { type: 'p' | 'toc'; content: Inline[] })
  | (BlockBase & { type: 'heading'; level: number; content: Inline[] })
  | (BlockBase & {
      type: 'item';
      level: number;
      ordered: boolean;
      value?: number;
      paragraphs: Inline[][];
    })
  | (BlockBase & {
      type: 'code';
      lines: string[];
      /** The printed colour of each character that isn't a space, in order. */
      inks?: (string | undefined)[];
    })
  | (BlockBase & { type: 'table'; rows: Inline[][][]; header: number })
  | FigureBlock;

export interface Note {
  id: string;
  marker: string;
  page: number;
  /** Link targets that lead to this note. */
  targets?: string[];
  content: Inline[];
}

export interface Book {
  blocks: Block[];
  notes: Note[];
  toc: TocEntry[];
  vocabulary: Vocabulary;
}

/** What a book's body text looks like, measured on a sample of its pages. */
export interface DocStats {
  bodySize: number;
  bodyFont: string;
  leading: number;
  columnWidth: number;
  /** Lines are stretched to end at the right margin. */
  justified: boolean;
  /** Left edges the text column is seen at (odd and even pages can differ). */
  lefts: number[];
  /** Text at or above this baseline is a running header. */
  headerY: number;
  /** Text at or below this baseline is a running footer. */
  footerY: number;
  /** Heading sizes, largest first; used when the PDF has no outline. */
  headingSizes: number[];
  /** Deepest level of the PDF's outline; 0 when it has none. */
  outlineDepth: number;
}

export interface Chapter {
  title: string;
  xhtml: string;
  toc: TocEntry[];
}
