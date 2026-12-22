import type { FoliateView } from '@/types/view';

// Heuristically classify a link as a possible footnote marker based on its
// text content. The bare numeric pattern matches things like `1`, `12`, `a1`,
// `[1`, which are common when a book formats footnotes as plain digits.
const NUMERIC_MARKER_RE = /^.{0,2}\d+$/;
// A number closed in brackets, `[1]` or `(1)`: how converted books mark notes
// when they drop the superscript.
const BRACKETED_MARKER_RE = /^[[({［（【〔]\s*\d+\s*[\])}］）】〕]$/;

const isBracketedMarkerText = (text: string | null | undefined) =>
  text != null && BRACKETED_MARKER_RE.test(text.trim());

const isNumericMarkerText = (text: string | null | undefined) =>
  text != null && (NUMERIC_MARKER_RE.test(text.trim()) || BRACKETED_MARKER_RE.test(text.trim()));

// Books with in-book navigation (TOC, chapter/verse indexes) often render a
// flat list of short numeric links: `<a>1</a>, <a>2</a>, ...`. Those should
// not be treated as footnote candidates. We detect that context by looking
// at the anchor's ancestors for sibling links that also match the numeric
// pattern. A single paragraph rarely has more than one or two real footnote
// markers, so a low threshold is safe.
const NAV_LIST_SIBLING_THRESHOLD = 2;
const MAX_ANCESTOR_DEPTH = 3;

const countNumericSiblings = (container: Element, anchor: HTMLAnchorElement) => {
  let count = 0;
  for (const link of Array.from(container.querySelectorAll('a'))) {
    if (link === anchor) continue;
    if (isNumericMarkerText(link.textContent)) {
      count++;
      if (count >= NAV_LIST_SIBLING_THRESHOLD) return count;
    }
  }
  return count;
};

const isInNumericList = (anchor: HTMLAnchorElement) => {
  let container: Element | null = anchor.parentElement;
  for (let depth = 0; depth < MAX_ANCESTOR_DEPTH && container; depth++) {
    if (countNumericSiblings(container, anchor) >= NAV_LIST_SIBLING_THRESHOLD) return true;
    container = container.parentElement;
  }
  return false;
};

const BLOCK_SELECTOR =
  'p, li, dt, dd, td, th, div, section, article, blockquote, h1, h2, h3, h4, h5, h6, body';
const hasWords = (text: string) => /[\p{L}\p{N}]/u.test(text);

const getTextAround = (block: Element, anchor: Element) => {
  const range = block.ownerDocument.createRange();
  range.selectNodeContents(block);
  range.setEndBefore(anchor);
  const before = range.toString();
  range.selectNodeContents(block);
  range.setStartAfter(anchor);
  return { before, after: range.toString() };
};

// A row of a contents list with its number after the title: `The Fool [1]`.
const endsWithNumericLink = (block: Element | null) => {
  const link = Array.from(block?.querySelectorAll('a') ?? []).at(-1);
  return (
    !!block &&
    !!link &&
    isNumericMarkerText(link.textContent) &&
    !hasWords(getTextAround(block, link).after)
  );
};

const countRowsBeside = (block: Element, side: 'previous' | 'next') => {
  let count = 0;
  let row = block[`${side}ElementSibling`];
  while (count < NAV_LIST_SIBLING_THRESHOLD && endsWithNumericLink(row)) {
    count++;
    row = row![`${side}ElementSibling`];
  }
  return count;
};

// Brackets already say "note", and a chapter can hold any number of notes a few
// paragraphs apart, so counting the links nearby would reject real markers.
// Tell the two apart by the text around the link instead: a note marker follows
// the words it annotates, while the links of a list start their row, stand with
// only punctuation between them, or end one row after another.
const isBracketedNoteMarker = (anchor: HTMLAnchorElement) => {
  const block = anchor.parentElement?.closest(BLOCK_SELECTOR);
  if (!block) return false;
  const { before, after } = getTextAround(block, anchor);
  if (!hasWords(before)) return false;

  const links = Array.from(block.querySelectorAll('a'));
  const index = links.indexOf(anchor);
  let run = 0;
  for (const step of [-1, 1]) {
    let from: Element = anchor;
    let next = links[index + step];
    while (next && isNumericMarkerText(next.textContent)) {
      const [first, second] = step < 0 ? [next, from] : [from, next];
      const gap = block.ownerDocument.createRange();
      gap.setStartAfter(first);
      gap.setEndBefore(second);
      if (hasWords(gap.toString())) break;
      run++;
      from = next;
      next = links[links.indexOf(next) + step];
    }
  }
  if (run >= NAV_LIST_SIBLING_THRESHOLD) return false;

  return (
    hasWords(after) ||
    countRowsBeside(block, 'previous') + countRowsBeside(block, 'next') < NAV_LIST_SIBLING_THRESHOLD
  );
};

export const shouldCheckAsFootnote = (anchor: HTMLAnchorElement): boolean => {
  if (isBracketedMarkerText(anchor.textContent)) return isBracketedNoteMarker(anchor);
  return isNumericMarkerText(anchor.textContent) && !isInNumericList(anchor);
};

// The reader hides inline footnote bodies in `getLayoutStyles`
// (`.duokan-footnote-content`, `.epubtype-footnote`, `aside[epub|type~=note]`
// and friends), so a link pointing at one leads to a spot the reader cannot
// see. Report whether a link target is somewhere worth being taken to, so the
// footnote popup can withhold its jump button (#5766).
export const isLinkTargetVisible = (view: FoliateView, href: string): boolean => {
  try {
    const { index, anchor } = view.resolveNavigation(href);
    const doc = view.renderer.getContents().find((content) => content.index === index)?.doc;
    // An inline footnote body always sits beside its reference, so it is always
    // in a rendered section. Anything else is a real destination, and loading
    // its section just to measure would stall the popup.
    if (!doc || !anchor) return true;
    const resolved = anchor(doc) as unknown;
    if (!resolved || typeof resolved === 'number') return true;
    const node =
      typeof resolved === 'object' && 'startContainer' in resolved
        ? (resolved as Range).startContainer
        : (resolved as Node);
    let element = node.nodeType === 1 ? (node as Element) : node.parentElement;
    // Walk the ancestors rather than measuring boxes: footnote targets are
    // often empty inline anchors that have no box of their own even when the
    // paragraph around them is on the page.
    const window = doc.defaultView;
    while (element && window) {
      const { display, visibility } = window.getComputedStyle(element);
      if (display === 'none' || visibility === 'hidden') return false;
      element = element.parentElement;
    }
    return true;
  } catch {
    return true;
  }
};
