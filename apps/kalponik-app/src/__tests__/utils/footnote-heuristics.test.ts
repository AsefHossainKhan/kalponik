import { describe, it, expect } from 'vitest';
import { shouldCheckAsFootnote } from '@/app/reader/utils/footnoteHeuristics';

const parseHtml = (html: string) => {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  return doc.body;
};

const getAnchorByText = (root: Element, text: string) => {
  for (const a of Array.from(root.querySelectorAll('a'))) {
    if ((a.textContent || '').trim() === text) return a as HTMLAnchorElement;
  }
  throw new Error(`anchor with text "${text}" not found`);
};

describe('shouldCheckAsFootnote', () => {
  it('returns false for non-numeric link text', () => {
    const body = parseHtml('<p>Body text<a href="#x">go here</a> more text</p>');
    const a = getAnchorByText(body, 'go here');
    expect(shouldCheckAsFootnote(a)).toBe(false);
  });

  it('returns true for an isolated short-numeric link in body text', () => {
    const body = parseHtml(
      '<p>The quick brown fox<a href="#n1">1</a> jumps over the lazy dog.</p>',
    );
    const a = getAnchorByText(body, '1');
    expect(shouldCheckAsFootnote(a)).toBe(true);
  });

  it('returns false when the link is part of an inline verse-number list (OSB v2 layout)', () => {
    // Mirrors the in-book "Verses in Chapter 32" TOC layout: a flat list of
    // numeric verse links wrapped in nested spans, separated by commas.
    const body = parseHtml(`
      <p class="calibre34"><span class="calibre6">
        <span><a href="../split_067.html#filepos416575">1</a></span>,
        <span><a href="../split_067.html#filepos416915">2</a></span>,
        <span><a href="../split_067.html#filepos417015">3</a></span>,
        <span><a href="../split_067.html#filepos417238">4</a></span>,
        <span><a href="../split_067.html#filepos417377">5</a></span>
      </span></p>
    `);
    const a = getAnchorByText(body, '1');
    expect(shouldCheckAsFootnote(a)).toBe(false);
  });

  it('returns false when the link is part of a pipe-separated chapter list (OSB v4 layout)', () => {
    // Mirrors the in-book chapter index: <a>1</a> | <a>2</a> | ... | <a>34</a>
    const body = parseHtml(`
      <p>
        <a href="part0030.xhtml">1</a> |
        <a href="part0030.xhtml#a2D14">2</a> |
        <a href="part0030.xhtml#a2D15">3</a> |
        <a href="part0030.xhtml#a1W36">4</a> |
        <a href="part0030.xhtml#a2CPZ">32</a>
      </p>
    `);
    const a = getAnchorByText(body, '32');
    expect(shouldCheckAsFootnote(a)).toBe(false);
  });

  it('still recognises a real footnote marker even when one other footnote sits in the same paragraph', () => {
    // A single body paragraph with two footnote markers is plausible; only
    // 2+ *additional* numeric siblings should disqualify.
    const body = parseHtml(
      '<p>First reference<a href="#n1">1</a> and a second sentence<a href="#n2">2</a> finishes.</p>',
    );
    const a = getAnchorByText(body, '1');
    expect(shouldCheckAsFootnote(a)).toBe(true);
  });

  it('returns false when 2+ sibling numeric links share the container', () => {
    const body = parseHtml('<p>Refs: <a href="#a">1</a> <a href="#b">2</a> <a href="#c">3</a></p>');
    const a = getAnchorByText(body, '1');
    expect(shouldCheckAsFootnote(a)).toBe(false);
  });

  describe('bracketed markers', () => {
    const note = (n: number) =>
      `<a href="chapter_016.html#id_C0016_0${n}" class="text_1">[${n}]</a>`;

    it('recognises a bracketed marker in body text', () => {
      const body = parseHtml(`<p class="block_5">Of child, thou art evermore ${note(1)}.</p>`);
      expect(shouldCheckAsFootnote(getAnchorByText(body, '[1]'))).toBe(true);
    });

    it('recognises a bracketed marker whose text sits in a span', () => {
      const body = parseHtml(
        '<p>He bowed <a href="chapter_002.html#id_C0002" class="calibre5"><span class="text_1">[1]</span></a> and left.</p>',
      );
      expect(shouldCheckAsFootnote(getAnchorByText(body, '[1]'))).toBe(true);
    });

    it('recognises round and full-width brackets', () => {
      const body = parseHtml(
        '<div><p>One <a href="#a">(1)</a></p><p>x</p><p>二<a href="#b">〔2〕</a></p></div>',
      );
      expect(shouldCheckAsFootnote(getAnchorByText(body, '(1)'))).toBe(true);
      expect(shouldCheckAsFootnote(getAnchorByText(body, '〔2〕'))).toBe(true);
    });

    it('recognises every marker of a chapter with three or more notes', () => {
      const body = parseHtml(`
        <h1>Chapter 756</h1>
        <p>The first line of the chant ${note(1)}.</p>
        <p>The crowd listened in silence.</p>
        <p>The second line ${note(2)}!</p>
        <p>The third line ${note(3)} went on, and so did the fourth ${note(4)}.</p>
        <ol><li id="id_C0016_01">Adapted from a poem.</li></ol>
      `);
      for (const text of ['[1]', '[2]', '[3]', '[4]']) {
        expect(shouldCheckAsFootnote(getAnchorByText(body, text)), text).toBe(true);
      }
    });

    it('recognises markers that end neighbouring paragraphs of prose', () => {
      const body = parseHtml(`<p>First ${note(1)}</p><p>Second ${note(2)}</p><p>Third.</p>`);
      expect(shouldCheckAsFootnote(getAnchorByText(body, '[1]'))).toBe(true);
    });

    it.each([
      ['separated by punctuation', '<p>Pages: [L1], [L2] | [L3]</p>'],
      ['one per cell', '<table><tr><td>[L1]</td><td>[L2]</td><td>[L3]</td></tr></table>'],
      [
        'numbers before the titles',
        '<ul><li>[L1] The Fool</li><li>[L2] The Seer</li><li>[L3] The Clown</li></ul>',
      ],
      [
        'numbers after the titles',
        '<div><p>The Fool [L1]</p><p>The Seer [L2]</p><p>The Clown [L3]</p></div>',
      ],
    ])('returns false for a bracketed navigation list, %s', (_name, html) => {
      const body = parseHtml(html.replace(/\[L(\d)\]/g, '<a href="c$1.html">[$1]</a>'));
      for (const text of ['[1]', '[2]', '[3]']) {
        expect(shouldCheckAsFootnote(getAnchorByText(body, text)), text).toBe(false);
      }
    });

    it('returns false for the backlink that starts a note', () => {
      const body = parseHtml('<p>Text</p><p id="n1"><a href="#ref1">[1]</a> Adapted from.</p>');
      expect(shouldCheckAsFootnote(getAnchorByText(body, '[1]'))).toBe(false);
    });
  });

  it('returns false for verse numbers set into the running text', () => {
    const body = parseHtml(
      '<p><a href="i.html#1">1</a> In the beginning. <a href="i.html#2">2</a> And the earth. <a href="i.html#3">3</a> And God said.</p>',
    );
    for (const text of ['1', '2', '3']) {
      expect(shouldCheckAsFootnote(getAnchorByText(body, text)), text).toBe(false);
    }
  });
});
