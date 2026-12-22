import { describe, expect, test } from 'vitest';
import { EpubWriter } from '@/services/send/conversion/pdf/epubWriter';
import { losesLetters, renderChapters } from '@/services/send/conversion/pdf/xhtml';
import { Vocabulary } from '@/services/send/conversion/pdf/inline';
import type { Block, Book } from '@/services/send/conversion/pdf/types';
import { configureZip } from '@/utils/zip';

const p = (text: string, extra: Partial<Block> = {}): Block =>
  ({ type: 'p', ids: [], page: 0, content: [{ text }], ...extra }) as Block;
const book = (blocks: Block[], extra: Partial<Book> = {}): Book => ({
  blocks,
  notes: [],
  toc: [],
  vocabulary: new Vocabulary(),
  ...extra,
});
const parse = (xhtml: string) => {
  const doc = new DOMParser().parseFromString(xhtml, 'application/xhtml+xml');
  expect(doc.getElementsByTagName('parsererror')).toHaveLength(0);
  return doc;
};

describe('losesLetters', () => {
  const lost = 'a\0b';
  test.each<[string, Partial<Book>]>([
    ['a paragraph', { blocks: [p(lost)] }],
    ['a glyph shown as a box', { blocks: [p('a\uffffb')] }],
    [
      'a list item',
      {
        blocks: [
          p('', {
            type: 'item',
            level: 0,
            ordered: false,
            paragraphs: [[{ text: lost }]],
          } as never),
        ],
      },
    ],
    ['a table', { blocks: [p('', { type: 'table', rows: [[[{ text: lost }]]] } as never)] }],
    ['code', { blocks: [p('', { type: 'code', lines: [lost] } as never)] }],
    ['a note', { notes: [{ id: 'n', marker: '1', page: 0, content: [{ text: lost }] }] }],
  ])('sees them in %s', (_where, extra) => {
    expect(losesLetters(book([], extra))).toBe(true);
  });
  test('passes text that is whole, and pictures that still show theirs', () => {
    const picture = { type: 'figure', kind: 'equation', alt: lost } as never;
    expect(losesLetters(book([p('আমি\ttext\n'), p('', picture)]))).toBe(false);
  });
});

describe('renderChapters', () => {
  test('starts a chapter at each top-level contents entry and links across files', () => {
    const chapters = renderChapters(
      book(
        [
          p('Front'),
          { type: 'heading', level: 1, ids: ['o1'], page: 1, content: [{ text: 'One' }] },
          {
            type: 'p',
            ids: [],
            page: 1,
            content: [
              { text: 'See ' },
              { text: 'Two', href: '#o2' },
              { text: ' and ' },
              { text: 'gone', href: '#nowhere' },
            ],
          },
          { type: 'heading', level: 1, ids: ['o2'], page: 2, content: [{ text: 'Two' }] },
        ],
        {
          toc: [
            { id: 'o1', text: 'One', level: 1 },
            { id: 'o2', text: 'Two', level: 1 },
          ],
        },
      ),
      { title: 'Book', language: 'en' },
    );
    expect(chapters.map((c) => c.title)).toEqual(['Book', 'One', 'Two']);
    const links = [...parse(chapters[1]!.xhtml).querySelectorAll('a')];
    expect(links.map((a) => a.getAttribute('href'))).toEqual(['chapter3.xhtml#o2']);
    expect(chapters[1]!.toc).toEqual([{ id: 'o1', text: 'One', level: 1 }]);
  });
  test('colours code as printed', () => {
    const code = { type: 'code', ids: [], page: 0, lines: ['if (x <', '  1)'] };
    const inks = ['aa0000', 'aa0000', undefined, undefined, '00aa00', '00aa00', undefined];
    const [chapter] = renderChapters(book([{ ...code, inks } as Block]), {
      title: 'T',
      language: 'en',
    });
    const doc = parse(chapter!.xhtml);
    expect(doc.querySelector('pre')!.textContent).toBe('if (x <\n  1)');
    const spans = [...doc.querySelectorAll('pre span')];
    expect(spans.map((s) => [s.className, s.textContent])).toEqual([
      ['ink-aa0000', 'if'],
      ['ink-00aa00', '<\n  1'],
    ]);
    const css = doc.querySelector('style')!.textContent!;
    expect(css).toContain('.ink-aa0000');
    expect(css).toContain('.ink-00aa00');
  });
  test('gives a table too wide for a phone set column widths, and leaves others alone', () => {
    const table = (rows: string[][]) =>
      ({
        type: 'table',
        ids: [],
        page: 0,
        header: 1,
        rows: rows.map((r) => r.map((c) => [{ text: c }])),
      }) as Block;
    const wide = table([
      [
        'Bakeryhouse/Storefront',
        'Main Specialisation',
        'Refrigeration',
        'Ingredients',
        'Customers',
      ],
      ['Rye', 'Wood-fired loaves for the whole village', 'Underground', 'Home-grown', 'Walkers'],
    ]);
    const small = table([
      ['Name', 'Size'],
      ['a', '1'],
    ]);
    const [chapter] = renderChapters(book([wide, small]), { title: 'T', language: 'en' });
    const [first, second] = [...parse(chapter!.xhtml).querySelectorAll('table')];
    const widths = [...first!.querySelectorAll('colgroup > col')].map((c) =>
      Number.parseFloat(/width: ([\d.]+)%/.exec(c.getAttribute('style')!)![1]!),
    );
    expect(widths).toHaveLength(5);
    expect(widths.reduce((a, b) => a + b)).toBeCloseTo(100, 0);
    expect(first!.querySelector('th')!.innerHTML).toContain('/<wbr');
    expect(first!.querySelector('th')!.textContent).toBe('Bakeryhouse/Storefront');
    expect(second!.querySelector('colgroup')).toBeNull();
  });
  test('never squeezes a number to less than its own width', () => {
    const cells = [
      ['Configuration', 'Characteristics', 'Infrastructure', 'Responsibilities', 'Cost'],
      ['No sugar, no raisins', 'Straightforward', 'Commodity', 'Teams', '$0.001234'],
    ];
    const rows = cells.map((r) => r.map((c) => [{ text: c }]));
    const table = { type: 'table', ids: [], page: 0, header: 1, rows } as Block;
    const [chapter] = renderChapters(book([table]), { title: 'T', language: 'en' });
    const last = [...parse(chapter!.xhtml).querySelectorAll('col')].at(-1)!;
    const width = Number.parseFloat(/width: ([\d.]+)%/.exec(last.getAttribute('style')!)![1]!);
    expect((width / 100) * 56).toBeGreaterThan('$0.001234'.length + 1);
  });
  test('lines numbers up at the right, but not text', () => {
    const cells = [
      ['Setup', 'Cost', 'Step'],
      ['plain', '$0.003', '1 of 2'],
      ['cached', '—', '2'],
    ];
    const rows = cells.map((r) => r.map((c) => [{ text: c }]));
    const table = { type: 'table', ids: [], page: 0, header: 1, rows } as Block;
    const [chapter] = renderChapters(book([table]), { title: 'T', language: 'en' });
    const marked = [...parse(chapter!.xhtml).querySelectorAll('.number')];
    expect(marked.map((c) => c.textContent)).toEqual(['Cost', '$0.003', '—']);
  });
  test('draws no frame around a section, only around asides', () => {
    const heading = { type: 'heading', level: 2, ids: [], page: 0, content: [{ text: 'Q' }] };
    const blocks = [
      p('label', { box: 1 }),
      { ...heading, box: 1 } as Block,
      p('question', { box: 1 }),
      p('aside', { box: 2 }),
    ];
    const [chapter] = renderChapters(book(blocks), { title: 'T', language: 'en' });
    const boxes = [...parse(chapter!.xhtml).querySelectorAll('.box')];
    expect(boxes.map((b) => b.textContent!.trim())).toEqual(['aside']);
  });
  test('does not call stars code', () => {
    const block = { type: 'p', ids: [], page: 0, content: [{ text: '★★', code: true }] } as Block;
    const [chapter] = renderChapters(book([block]), { title: 'T', language: 'en' });
    expect(parse(chapter!.xhtml).querySelector('code')).toBeNull();
  });
  test('shows a box for a character the PDF has no name for', () => {
    const [chapter] = renderChapters(book([p('\uffff\uffff智能')]), { title: 'T', language: 'zh' });
    expect(parse(chapter!.xhtml).querySelector('p')!.textContent).toBe('□□智能');
  });
  test('escapes text and drops characters XML forbids', () => {
    const [chapter] = renderChapters(book([p('a < b & "c"\u0002')]), {
      title: 'T',
      language: 'en',
    });
    expect(parse(chapter!.xhtml).querySelector('p')!.textContent).toBe('a < b & "c"');
  });
  test('nests lists and keeps numbering', () => {
    const item = (text: string, level: number, value?: number): Block =>
      ({
        type: 'item',
        ids: [],
        page: 0,
        level,
        ordered: value !== undefined,
        value,
        paragraphs: [[{ text }]],
      }) as Block;
    const [chapter] = renderChapters(book([item('a', 0, 3), item('b', 1), item('c', 0, 4)]), {
      title: 'T',
      language: 'en',
    });
    const doc = parse(chapter!.xhtml);
    expect(doc.querySelectorAll('ol')).toHaveLength(1);
    expect(doc.querySelector('ol > li[value="3"] > ul > li')!.textContent).toBe('b');
    expect(doc.querySelectorAll('ol > li')).toHaveLength(2);
  });
  test('marks footnotes for the reader popup', () => {
    const [chapter] = renderChapters(
      book(
        [
          {
            type: 'p',
            ids: [],
            page: 0,
            content: [{ text: 'x' }, { text: '1', vert: 'sup', note: 'n1' }],
          },
        ],
        {
          notes: [{ id: 'n1', marker: '1', page: 0, content: [{ text: 'The note' }] }],
        },
      ),
      { title: 'T', language: 'en' },
    );
    const doc = parse(chapter!.xhtml);
    const OPS = 'http://www.idpf.org/2007/ops';
    expect(doc.querySelector('a')!.getAttributeNS(OPS, 'type')).toBe('noteref');
    expect(doc.querySelector('a')!.getAttribute('href')).toBe('#n1');
    expect(doc.querySelector('aside#n1')!.getAttributeNS(OPS, 'type')).toBe('footnote');
  });
  test('follows a link to a note on another page', () => {
    const [chapter] = renderChapters(
      book(
        [
          {
            type: 'p',
            ids: [],
            page: 0,
            content: [{ text: 'x' }, { text: 'a', vert: 'sup', href: '#d9' }],
          },
        ],
        {
          notes: [
            { id: 'n1', marker: 'a', page: 1, targets: ['d9'], content: [{ text: 'The note' }] },
          ],
        },
      ),
      { title: 'T', language: 'en' },
    );
    expect(parse(chapter!.xhtml).querySelector('a')!.getAttribute('href')).toBe('#n1');
  });
  test('shows a note nothing refers to, since readers hide footnote asides', () => {
    const [chapter] = renderChapters(
      book([p('x')], { notes: [{ id: 'n1', marker: '1', page: 0, content: [{ text: 'Lost' }] }] }),
      { title: 'T', language: 'en' },
    );
    const doc = parse(chapter!.xhtml);
    expect(doc.querySelector('aside')).toBeNull();
    expect(doc.body.textContent).toContain('Lost');
  });
  test('a box around nothing but code is only the listing', () => {
    const code: Block = { type: 'code', ids: [], page: 0, box: 1, lines: ['x = 1'] };
    const [chapter] = renderChapters(book([code, p('a', { box: 2 }), { ...code, box: 2 }]), {
      title: 'T',
      language: 'en',
    });
    const doc = parse(chapter!.xhtml);
    expect(doc.querySelectorAll('pre')).toHaveLength(2);
    expect(doc.querySelectorAll('div.box')).toHaveLength(1);
    expect(doc.querySelectorAll('div.box > pre')).toHaveLength(1);
  });
  test('wraps consecutive boxed blocks once', () => {
    const [chapter] = renderChapters(book([p('a', { box: 1 }), p('b', { box: 1 }), p('c')]), {
      title: 'T',
      language: 'en',
    });
    expect(parse(chapter!.xhtml).querySelectorAll('div.box > p')).toHaveLength(2);
  });
});

describe('EpubWriter', () => {
  const write = async () => {
    const writer = await EpubWriter.create({
      title: 'T & U',
      author: 'A',
      language: 'en',
      identifier: 'pdf:1',
    });
    await writer.addImage('images/a.png', new Blob([new Uint8Array([1, 2])]), 'image/png');
    return writer.finish([
      {
        title: 'One',
        xhtml: '<html/>',
        toc: [
          { id: 'a', text: 'One', level: 1 },
          { id: 'b', text: 'Sub', level: 2 },
        ],
      },
      { title: 'Two', xhtml: '<html/>', toc: [{ id: 'c', text: 'Two', level: 1 }] },
    ]);
  };
  test('writes a nested contents list and a manifest', async () => {
    await configureZip();
    const { BlobReader, TextWriter, ZipReader } = await import('@zip.js/zip.js');
    const entries = await new ZipReader(new BlobReader(await write())).getEntries();
    expect(entries[0]!.filename).toBe('mimetype');
    const read = async (name: string) => {
      const entry = entries.find((e) => e.filename === name);
      if (!entry || entry.directory) throw new Error(`${name} missing`);
      return entry.getData(new TextWriter());
    };
    const nav = parse(await read('OEBPS/nav.xhtml'));
    expect(
      [...nav.querySelectorAll('nav > ol > li > a')].map((a) => a.getAttribute('href')),
    ).toEqual(['chapter1.xhtml#a', 'chapter2.xhtml#c']);
    expect(nav.querySelector('li li a')!.textContent).toBe('Sub');
    const opf = await read('OEBPS/content.opf');
    expect(opf).toContain('T &amp; U');
    expect(opf).toContain('href="images/a.png"');
  });
  test('gives the same bytes every time', async () => {
    const [a, b] = await Promise.all([write(), write()]);
    expect(new Uint8Array(await a.arrayBuffer())).toEqual(new Uint8Array(await b.arrayBuffer()));
  });
});
