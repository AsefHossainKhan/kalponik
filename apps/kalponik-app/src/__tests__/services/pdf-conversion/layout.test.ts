import { describe, expect, test } from 'vitest';
import { BlockBuilder } from '@/services/send/conversion/pdf/blocks';
import { layoutPage } from '@/services/send/conversion/pdf/layout';
import { surveyPages } from '@/services/send/conversion/pdf/survey';
import type { Block, Inline, PageContent } from '@/services/send/conversion/pdf/types';
import { body, full, LEADING, LEFT, page, RIGHT, run, shape } from './fixtures';

const text = (content: Inline[]) => content.map((i) => i.text).join('');
const convert = (pages: PageContent[], sample = pages) => {
  const stats = surveyPages(sample);
  const builder = new BlockBuilder(stats);
  pages.forEach((p, index) =>
    builder.addPage(layoutPage({ ...p, index }, stats, builder.unplaced)),
  );
  return builder.finish();
};
const kinds = (blocks: Block[]) => blocks.map((b) => b.type);
const paragraphs = (blocks: Block[]) =>
  blocks.flatMap((b) => (b.type === 'p' ? [text(b.content)] : []));
/** Pages that only teach the survey what body text looks like. */
const filler = [page(body(100, 30)), page(body(100, 30))];

describe('running headers and page numbers', () => {
  const pages = Array.from({ length: 8 }, (_, i) =>
    page([
      run(i % 2 ? '1.1 Section' : 'Chapter One', 400, 57),
      ...body(90, 20),
      run(String(i + 1), 295, 804, { size: 9 }),
    ]),
  );
  test('are left out', () => {
    const all = paragraphs(convert(pages).blocks).join(' ');
    expect(all).toContain('lorem ipsum');
    expect(all).not.toMatch(/Section|Chapter One|\b\d\b/);
  });
  test('body text that starts at the same height on every page stays', () => {
    const plain = Array.from({ length: 8 }, () => page(body(90, 20)));
    expect(paragraphs(convert(plain).blocks).join(' ').match(/lorem/g)).toHaveLength(160);
  });
});

describe('paragraphs', () => {
  const at = (n: number) => 100 + n * LEADING;
  test('an indented line starts a new one', () => {
    const { blocks } = convert(
      [
        page([
          full('First line', at(0)),
          full('ends here full', at(1)),
          full('Second one', at(2), {}, 76),
          run('tail.', LEFT, at(3)),
        ]),
      ],
      filler,
    );
    expect(paragraphs(blocks)).toEqual(['First line ends here full', 'Second one tail.']);
  });
  test('a short line ends one even without an indent', () => {
    const { blocks } = convert(
      [
        page([
          full('First line', at(0)),
          run('needs.', LEFT, at(1)),
          full('GPT is a mature', at(2)),
          run('example.', LEFT, at(3)),
        ]),
      ],
      filler,
    );
    expect(paragraphs(blocks)).toEqual(['First line needs.', 'GPT is a mature example.']);
  });
  test('extra space starts a new one', () => {
    const { blocks } = convert([page([full('One', at(0)), full('Two', at(2))])], filler);
    expect(paragraphs(blocks)).toEqual(['One', 'Two']);
  });
  test('one continues on the next page, past a figure at its top', () => {
    const { blocks } = convert(
      [
        page([full('Runs over the', at(0))]),
        page(
          [
            run('Figure 1: A box', 200, 260, { size: 9, bold: true }),
            full('page break', 300),
            run('here.', LEFT, 314.3),
          ],
          {
            shapes: [shape([100, 100, 400, 240])],
          },
        ),
      ],
      filler,
    );
    expect(kinds(blocks)).toEqual(['p', 'figure']);
    expect(paragraphs(blocks)).toEqual(['Runs over the page break here.']);
  });
});

describe('headings', () => {
  test('come from the outline, with its level and id, across two lines', () => {
    const { blocks, toc } = convert(
      [
        page(
          [
            run('1.1 Orchards and Hedges, Meadows: Thee', LEFT, 100, { size: 12, bold: true }),
            run('Riverbank', LEFT, 116, { size: 12, bold: true }),
            full('Body', 140),
          ],
          {
            outline: [
              {
                id: 'o1',
                title: '1.1 Orchards and Hedges, Meadows: Thee Riverbank',
                level: 2,
                y: 88,
              },
            ],
          },
        ),
      ],
      filler,
    );
    expect(blocks[0]).toMatchObject({ type: 'heading', level: 2, ids: ['o1'] });
    expect(toc).toEqual([
      { id: 'o1', text: '1.1 Orchards and Hedges, Meadows: Thee Riverbank', level: 2 },
    ]);
  });
  test('match a printed title that adds "Chapter"', () => {
    const { blocks } = convert(
      [
        page(
          [run('Chapter 1 Planting Apples', 150, 100, { size: 17, bold: true }), full('Body', 140)],
          {
            outline: [{ id: 'o1', title: '1 Planting Apples', level: 1, y: 85 }],
          },
        ),
      ],
      filler,
    );
    expect(blocks[0]).toMatchObject({ type: 'heading', level: 1 });
    expect(text((blocks[0] as { content: Inline[] }).content)).toBe('Chapter 1 Planting Apples');
  });
  test('fall back to font size when there is no outline', () => {
    const pages = [
      page([
        run('Big', LEFT, 100, { size: 18, bold: true }),
        ...body(130, 10),
        run('Small', LEFT, 300, { size: 13, bold: true }),
        ...body(320, 10),
      ]),
    ];
    const { blocks, toc } = convert(pages);
    expect(
      blocks.filter((b) => b.type === 'heading').map((b) => (b as { level: number }).level),
    ).toEqual([1, 2]);
    expect(toc.map((t) => t.text)).toEqual(['Big', 'Small']);
  });
  test('an outline entry with no matching line still lands in the contents', () => {
    const { blocks, toc } = convert(
      [page([full('Body', 140)], { outline: [{ id: 'o1', title: 'Hidden', level: 1, y: 100 }] })],
      filler,
    );
    expect(toc).toHaveLength(1);
    expect(blocks[0]!.ids).toEqual(['o1']);
  });
});

describe('outline entries that point to an earlier page', () => {
  test('still find their heading further on', () => {
    const { blocks, toc } = convert(
      [
        page([run('Structure', LEFT, 100, { size: 14, bold: true }), full('Body', 140)], {
          outline: [
            { id: 'o1', title: 'Structure', level: 2, y: 88 },
            { id: 'o2', title: 'Prerequisites', level: 2, y: 88 },
          ],
        }),
        page([
          full('More', 100),
          run('Prerequisites', LEFT, 140, { size: 14, bold: true }),
          full('Text', 170),
        ]),
      ],
      filler,
    );
    const headings = blocks.filter((b) => b.type === 'heading');
    expect(headings.map((h) => [text((h as { content: Inline[] }).content), h.ids])).toEqual([
      ['Structure', ['o1']],
      ['Prerequisites', ['o2']],
    ]);
    expect(toc.map((t) => t.id)).toEqual(['o1', 'o2']);
  });
});

describe('boxes', () => {
  test('a bar beside the text marks a box, and a rule near its end adds no figure', () => {
    const { blocks } = convert(
      [
        page(
          [
            full('Outside', 100),
            full('Beside the bar', 130, {}, 68),
            run('still.', 68, 144.3),
            run('1', 57, 700, { size: 6 }),
            run('A note', 61, 703, { size: 8 }),
          ],
          {
            shapes: [
              shape([58, 118, 58, 690], { kind: 'stroke' }),
              shape([57, 693, 249, 693.4], { kind: 'stroke' }),
            ],
          },
        ),
      ],
      filler,
    );
    expect(kinds(blocks)).toEqual(['p', 'p']);
    expect(blocks.map((b) => b.box !== undefined)).toEqual([false, true]);
  });
});

describe('lists', () => {
  test('text bullets with hanging lines', () => {
    const { blocks } = convert(
      [
        page([
          run('•', 70, 100, { width: 4 }),
          full('First item goes', 100, {}, 81),
          run('on.', 81, 114.3),
          run('•', 70, 128.6, { width: 4 }),
          run('Second', 81, 128.6),
          full('After the list', 160),
        ]),
      ],
      filler,
    );
    expect(kinds(blocks)).toEqual(['item', 'item', 'p']);
    expect(blocks[0]).toMatchObject({ ordered: false, level: 0 });
    expect(text((blocks[0] as { paragraphs: Inline[][] }).paragraphs[0]!)).toBe(
      'First item goes on.',
    );
  });
  test('a marker written in one run with its text', () => {
    // Justified spacing makes the place where the text starts a guess.
    const item = [
      full('1. First, we compare three WWWW MMMM paradigms', 100, {}, 69),
      full('and more of it', 114.3, {}, 85),
      run('to the end.', 85, 128.6),
      run('2. Next', 69, 142.9),
    ];
    const { blocks } = convert([page(item)], filler);
    expect(kinds(blocks)).toEqual(['item', 'item']);
    expect((blocks[0] as { paragraphs: Inline[][] }).paragraphs.map(text)).toEqual([
      'First, we compare three WWWW MMMM paradigms and more of it to the end.',
    ]);
  });
  test('a numbered paragraph whose lines go back to the margin', () => {
    const { blocks } = convert(
      [
        page([
          full('3. Watch the status bar, since the test gave a', 100, {}, 77),
          full('striking result that', 114.3),
          run('went on.', LEFT, 128.6),
          run('New paragraph.', 77, 150),
        ]),
      ],
      filler,
    );
    expect(kinds(blocks)).toEqual(['item', 'p']);
    expect((blocks[0] as { paragraphs: Inline[][] }).paragraphs.map(text)).toEqual([
      'Watch the status bar, since the test gave a striking result that went on.',
    ]);
  });
  test('an indented paragraph after a list is not part of its last item', () => {
    const { blocks } = convert(
      [
        page([
          run('1. One thing', 69, 100),
          run('2. Two things', 69, 114.3),
          full('This closes the list and goes', 136, {}, 77),
          run('on here.', LEFT, 150.3),
        ]),
      ],
      filler,
    );
    expect(kinds(blocks)).toEqual(['item', 'item', 'p']);
    expect(paragraphs(blocks)).toEqual(['This closes the list and goes on here.']);
  });
  test('bullets that are drawn, not written', () => {
    const { blocks } = convert(
      [
        page(
          [full('First item goes', 100, {}, 81), run('on.', 81, 114.3), run('Second', 81, 128.6)],
          {
            shapes: [shape([70, 95, 74, 99]), shape([70, 123, 74, 127])],
          },
        ),
      ],
      filler,
    );
    expect(kinds(blocks)).toEqual(['item', 'item']);
  });
  test('numbered items keep their numbers and nest', () => {
    const { blocks } = convert(
      [
        page([
          run('3.', 67, 100, { width: 7 }),
          run('Three', 81, 100),
          run('a.', 90, 114.3, { width: 7 }),
          run('inner', 104, 114.3),
          run('4.', 67, 128.6, { width: 7 }),
          run('Four', 81, 128.6),
        ]),
      ],
      filler,
    );
    expect(blocks.map((b) => (b.type === 'item' ? [b.level, b.ordered, b.value] : null))).toEqual([
      [0, true, 3],
      [1, false, undefined],
      [0, true, 4],
    ]);
  });
});

describe('paragraphs without indents or space between them', () => {
  test('split where a justified line stops short of the margin', () => {
    const { blocks } = convert(
      [
        page([
          full('The model must decide which words matter', 100),
          full('for understanding the question at hand.', 114.3, { width: RIGHT - LEFT - 15 }),
          full('Table 2-1 sums up what each of them does', 128.6),
          run('for it.', LEFT, 142.9),
        ]),
      ],
      filler,
    );
    expect(paragraphs(blocks)).toHaveLength(2);
  });
  test('first-line indents are not taken for a second column', () => {
    const indented = page([
      ...body(100, 10),
      ...Array.from({ length: 10 }, (_, i) =>
        full('An indented first line of text', 260 + i * 20, {}, 77),
      ),
    ]);
    expect(surveyPages([indented, indented]).lefts).toEqual([LEFT]);
  });
  test('a label opens a paragraph when its colon is not bold', () => {
    const { blocks } = convert(
      [
        page([
          full('The baker leaves half the dough to a friend and goes home.', 100),
          run('Kneading', LEFT, 114.3, { bold: true, width: 48 }),
          full(': mix a dough that wants several turns of', 114.3, {}, LEFT + 48),
          run('flour.', LEFT, 128.6),
        ]),
      ],
      filler,
    );
    expect(paragraphs(blocks)).toHaveLength(2);
  });
  test('a line with a long bold phrase is not a title', () => {
    const { blocks } = convert(
      [
        page([
          run(
            'The gardener sorts “the pears are ripe” into two separate little baskets that sit on the same shelf.',
            LEFT,
            100,
            { bold: true, width: 410 },
          ),
          full('One bin is', 100, {}, LEFT + 415),
          run('NAMED for what it holds..', LEFT, 114.3),
        ]),
      ],
      filler,
    );
    expect(paragraphs(blocks)).toHaveLength(1);
  });
  test('a numbered paragraph may end a sentence at the margin', () => {
    const { blocks } = convert(
      [
        page([
          full('I. Sending parcels. One baker writes to another baker..', 100, {}, LEFT + 20),
          full('That works well in a small town of bakers and few of', 114.3),
          run('them.', LEFT, 128.6),
        ]),
      ],
      filler,
    );
    expect(blocks).toHaveLength(1);
  });
  test('one line that sticks out does not widen its box', () => {
    const shaded = page(
      [
        full('A boxed paragraph whose lines all end at one edge', 100),
        full('this one, except for a single line that sticks out into', 114.3),
        full('the margin because the word it ends with is a long', 128.6),
        run('name, and so on, until the text is over.', LEFT, 142.9),
        run('A second paragraph with something_that_cannot_be_split', LEFT, 171.5, { width: 520 }),
        run('follows it.', LEFT, 185.8),
      ],
      { shapes: [shape([LEFT - 10, 80, 600, 200])] },
    );
    const { blocks } = convert([shaded], filler);
    expect(paragraphs(blocks)).toHaveLength(2);
  });
  test('split at a bold title or label, even after a full line', () => {
    const { blocks } = convert(
      [
        page([
          full('Recipe 5-1: Handing the dough from one baker to another', 100, { bold: true }),
          full('The baker leaves half the dough to a friend and goes home.', 114.3),
          run('Kneading:', LEFT, 128.6, { bold: true, width: 50 }),
          full('Mix a dough that wants several turns of', 128.6, {}, 110),
          run('flour.', LEFT, 142.9),
        ]),
      ],
      filler,
    );
    expect(paragraphs(blocks)).toHaveLength(3);
  });
});

describe('code', () => {
  const mono = (s: string, x: number, y: number) =>
    run(s, x, y, { size: 8.5, width: s.length * 5.1, mono: true, font: 'Menlo' });
  test('keeps lines, indentation and blank lines', () => {
    const { blocks } = convert(
      [page([mono('if x:', 69, 100), mono('return 1', 89.4, 114), mono('done()', 69, 142)])],
      filler,
    );
    expect(blocks).toMatchObject([
      { type: 'code', lines: ['if x:', '    return 1', '', 'done()'] },
    ]);
  });
  test('keeps the printed colours, one for each character', () => {
    const inks = [
      { x0: 69, x1: 79.2, y: 100, color: '#ff5500' },
      { x0: 79.2, x1: 200, y: 100, color: '#000000' },
      { x0: 90, x1: 200, y: 114, color: '#bb0000' },
    ];
    const { blocks } = convert(
      [
        page(
          [
            mono('if x', 69, 100),
            run('↪', 69, 114, { size: 8, math: true, width: 5 }),
            mono('"y"', 90, 114),
          ],
          { inks },
        ),
      ],
      filler,
    );
    const [red, orange] = ['bb0000', 'ff5500'];
    expect(blocks).toMatchObject([
      { type: 'code', lines: ['if x "y"'], inks: [orange, orange, undefined, red, red, red] },
    ]);
  });
  test('rejoins a wrapped line at its arrow', () => {
    const { blocks } = convert(
      [
        page([
          mono('a long', 69, 100),
          run('↪', 69, 114, { size: 8, math: true, width: 5 }),
          mono('line', 90, 114),
        ]),
      ],
      filler,
    );
    expect(blocks).toMatchObject([{ type: 'code', lines: ['a long line'] }]);
  });
  test('continues over a page break', () => {
    const box = [shape([57, 90, 539, 780], { color: '#f5f5f5' })];
    const { blocks } = convert(
      [
        page([mono('{', 69, 100), mono('  a', 69, 114)], { shapes: box }),
        page([mono('  b', 69, 100), mono('}', 69, 114)], { shapes: box }),
      ],
      filler,
    );
    expect(blocks).toMatchObject([{ type: 'code', lines: ['{', '  a', '  b', '}'] }]);
  });
  test('keeps text set side by side on one line', () => {
    const at = (s: string, column: number, row: number) =>
      mono(s, 69 + column * 5.1, 100 + row * 14);
    const { blocks } = convert(
      [page([at('Step 1', 0, 0), at('Step 2', 30, 0), at('tools: [', 0, 1), at('call: {', 30, 1)])],
      filler,
    );
    expect(blocks).toMatchObject([
      {
        type: 'code',
        lines: [`Step 1${' '.repeat(24)}Step 2`, `tools: [${' '.repeat(22)}call: {`],
      },
    ]);
  });
  test('a line that is mostly inline code goes on with its paragraph', () => {
    const { blocks } = convert(
      [
        page([
          full('The baker then goes on and calls', 100),
          mono('run_the_long_command(first, second, third)', LEFT, 114.3),
          run('to finish', 275, 114.3, { width: RIGHT - 275 }),
          run('the work.', LEFT, 128.6),
        ]),
      ],
      filler,
    );
    expect(paragraphs(blocks)).toEqual([
      'The baker then goes on and calls run_the_long_command(first, second, third) to finish the work.',
    ]);
  });
  test('never runs two words together', () => {
    const { blocks } = convert(
      [
        page([
          mono('# Milk jugs:', 69, 100),
          mono('once', 69 + 12.4 * 5.1, 100),
          mono('end', 69, 114),
        ]),
      ],
      filler,
    );
    expect(blocks).toMatchObject([{ type: 'code', lines: ['# Milk jugs: once', 'end'] }]);
  });
  test('inline code stays in its paragraph', () => {
    const { blocks } = convert(
      [
        page([
          run('Call', LEFT, 100, { width: 20 }),
          run('foo()', 80, 100, { size: 8.5, mono: true, font: 'Menlo' }),
          run('now.', 108, 100),
        ]),
      ],
      filler,
    );
    expect((blocks[0] as { content: Inline[] }).content).toEqual([
      { text: 'Call ' },
      { text: 'foo()', code: true },
      { text: ' now.' },
    ]);
  });
});

describe('figures', () => {
  test('take the drawing and its labels, and the caption below', () => {
    const { blocks } = convert(
      [
        page(
          [
            full('Before', 100),
            run('Label', 150, 200, { size: 7, font: 'Arial' }),
            run('Figure 1-2: Two', 200, 330, { size: 9, bold: true }),
            run('lines', 260, 341, { size: 9, bold: true }),
            full('After', 370),
          ],
          {
            forms: [{ x0: 100, y0: 150, x1: 480, y1: 310 }],
            shapes: [
              shape([110, 160, 300, 240], { form: 0 }),
              shape([320, 160, 470, 300], { form: 0, kind: 'stroke' }),
            ],
            dests: [{ id: 'fig', y: 320 }],
          },
        ),
      ],
      filler,
    );
    expect(kinds(blocks)).toEqual(['p', 'figure', 'p']);
    const figure = blocks[1] as Extract<Block, { type: 'figure' }>;
    expect(text(figure.caption!)).toBe('Figure 1-2: Two lines');
    expect(figure.ids).toEqual(['fig']);
    expect(figure.region.x0).toBeLessThanOrEqual(110);
    expect(figure.region.y1).toBeLessThan(322);
    expect(JSON.stringify(blocks)).not.toContain('Label');
  });
  test('sit inside a shaded box without the box becoming one', () => {
    const { blocks } = convert(
      [
        page(
          [
            full('Boxed text', 110, {}, 68),
            run('ends.', 68, 124.3),
            run('Figure 1: X', 200, 330, { size: 9, bold: true }),
            full('Outside', 400),
          ],
          {
            shapes: [
              shape([57, 90, 539, 350], { color: '#f0f2f8' }),
              shape([110, 160, 300, 300], { form: 0 }),
            ],
            forms: [{ x0: 100, y0: 150, x1: 480, y1: 310 }],
          },
        ),
      ],
      filler,
    );
    expect(kinds(blocks)).toEqual(['p', 'figure', 'p']);
    expect(blocks[0]!.box).toBeDefined();
    expect(blocks[1]!.box).toBe(blocks[0]!.box);
    expect(blocks[2]!.box).toBeUndefined();
  });
  test('rules, underlines and tiny marks are not figures', () => {
    const { blocks } = convert(
      [
        page([full('Text', 100)], {
          shapes: [
            shape([57, 102, 200, 102.5]),
            shape([57, 300, 539, 300.4]),
            shape([60, 400, 66, 406]),
          ],
        }),
      ],
      filler,
    );
    expect(kinds(blocks)).toEqual(['p']);
  });
  test('a displayed equation becomes an image', () => {
    const { blocks } = convert(
      [
        page([
          full('like this:', 100),
          run('R = O + B', 267, 130, { math: true, width: 61 }),
          full('where', 160),
        ]),
      ],
      filler,
    );
    expect(blocks[1]).toMatchObject({ type: 'figure', kind: 'equation' });
  });
});

describe('tables', () => {
  const rule = (y: number) => shape([57, y, 539, y + 0.8], { color: '#000000', kind: 'stroke' });
  const cells = [
    run('Metric', 57, 100, { font: 'B' }),
    run('Meaning', 200, 100),
    run('Recall at', 57, 125),
    run('k', 57, 139.3),
    run('How many were', 200, 125),
    run('found', 200, 139.3),
    run('MRR', 57, 153.6),
    run('Size of the crate', 200, 153.6),
  ];
  test('ruled tables become rows and cells, wrapped cells included', () => {
    const { blocks } = convert([page(cells, { shapes: [rule(88), rule(108), rule(165)] })], filler);
    const table = blocks[0] as Extract<Block, { type: 'table' }>;
    expect(table.type).toBe('table');
    expect(table.header).toBe(1);
    expect(table.rows.map((r) => r.map(text))).toEqual([
      ['Metric', 'Meaning'],
      ['Recall at k', 'How many were found'],
      ['MRR', 'Size of the crate'],
    ]);
  });
  test('header cells the PDF writes as one run split at the columns below', () => {
    const fused = [
      run('Bakery/Storefront Main Speciality', 57, 100, { width: 172 }),
      run('Alpha', 57, 125),
      run('General use', 155.5, 125),
      run('and more', 155.5, 139.3),
      run('Beta', 57, 153.6),
      run('Low code', 155.5, 153.6),
    ];
    const { blocks } = convert([page(fused, { shapes: [rule(88), rule(108)] })], filler);
    expect(kinds(blocks)).toEqual(['table']);
    expect((blocks[0] as Extract<Block, { type: 'table' }>).rows[0]!.map(text)).toEqual([
      'Bakery/Storefront',
      'Main Speciality',
    ]);
  });
  test('columns of figures set flush right stay under their headers', () => {
    const right = (s: string, end: number, y: number) =>
      run(s, end - s.length * 5, y, { width: s.length * 5 });
    const sums = [
      run('Setup', 57, 100),
      run('Whole', 200, 100, { width: 24 }),
      run(' ', 224, 100, { width: 3 }),
      run('Loaves', 227, 100, { width: 33 }),
      right('Cost', 340, 100),
      ...['None', 'Cache', 'Both'].flatMap((name, i) => [
        run(name, 57, 125 + i * 14.3),
        right('123456', 260, 125 + i * 14.3),
        right('0.5', 340, 125 + i * 14.3),
      ]),
    ];
    const { blocks } = convert([page(sums, { shapes: [rule(88), rule(108)] })], filler);
    expect(kinds(blocks)).toEqual(['table']);
    expect((blocks[0] as Extract<Block, { type: 'table' }>).rows.map((r) => r.map(text))).toEqual([
      ['Setup', 'Whole Loaves', 'Cost'],
      ['None', '123456', '0.5'],
      ['Cache', '123456', '0.5'],
      ['Both', '123456', '0.5'],
    ]);
  });
  test('cells set close together still split where the columns start', () => {
    const tight = [
      run('Bakery/Storefront', 57, 100, { width: 138 }),
      run(' ', 195, 100, { width: 5 }),
      run('Specialties', 200, 100),
      run('Alpha', 57, 125),
      run('General use', 200, 125),
      run('and more', 200, 139.3),
      run('Beta', 57, 153.6),
      run('Low code', 200, 153.6),
    ];
    // No rule closes the table: it goes on overleaf.
    const { blocks } = convert([page(tight, { shapes: [rule(88), rule(108)] })], filler);
    expect(kinds(blocks)).toEqual(['table']);
    expect((blocks[0] as Extract<Block, { type: 'table' }>).rows.map((r) => r.map(text))).toEqual([
      ['Bakery/Storefront', 'Specialties'],
      ['Alpha', 'General use and more'],
      ['Beta', 'Low code'],
    ]);
  });
  test('one that runs over the page is joined and its header not repeated', () => {
    const next = [
      run('Metric', 57, 100),
      run('Meaning', 200, 100),
      run('nDCG', 57, 125),
      run('Order', 200, 125),
    ];
    const { blocks } = convert(
      [
        page(cells, { shapes: [rule(88), rule(108)] }),
        page(next, { shapes: [rule(88), rule(108), rule(140)] }),
      ],
      filler,
    );
    expect(kinds(blocks)).toEqual(['table']);
    expect((blocks[0] as Extract<Block, { type: 'table' }>).rows).toHaveLength(4);
  });
  test('one whose rows cannot be told apart becomes an image', () => {
    const muddled = [
      run('A', 57, 100),
      run('B', 200, 100),
      run('one', 57, 125),
      run('two', 200, 160),
      run('three', 57, 130),
      run('four', 200, 128),
    ];
    const { blocks } = convert(
      [page(muddled, { shapes: [rule(88), rule(108), rule(175)] })],
      filler,
    );
    expect(blocks[0]).toMatchObject({ type: 'figure', kind: 'table' });
  });
});

describe('footnotes', () => {
  test('leave the text, linked from their mark', () => {
    const { blocks, notes } = convert(
      [
        page(
          [
            full('See the source', 100),
            run('here', LEFT, 114.3, { width: 20 }),
            run('1', 77, 110.8, { size: 7, width: 3.5 }),
            run('1', 57, 700, { size: 6, width: 3 }),
            run('A book, 2019, see', 61, 703, { size: 8, width: 478 }),
            run('page 4.', 57, 712.5, { size: 8 }),
          ],
          { shapes: [shape([57, 690, 249, 690.4])] },
        ),
      ],
      filler,
    );
    expect(kinds(blocks)).toEqual(['p']);
    expect(notes).toHaveLength(1);
    expect(text(notes[0]!.content)).toBe('A book, 2019, see page 4.');
    const mark = (blocks[0] as { content: Inline[] }).content.at(-1)!;
    expect(mark).toMatchObject({ text: '1', vert: 'sup', note: notes[0]!.id });
  });
});

describe('footnotes in a box', () => {
  const box = [shape([57, 90, 539, 300], { color: '#eeeeee' })];
  const mark = run('a', 113, 110.8, { size: 7, width: 3.5, italic: true, href: '#d1' });
  const note = [run('a', 68, 260, { size: 6, width: 3 }), run('Boxed note.', 72, 263, { size: 8 })];
  test('are notes as well', () => {
    const { blocks, notes } = convert(
      [
        page(
          [
            full('See the', 100, {}, 68),
            run('source', 68, 114.3, { width: 45 }),
            mark,
            ...note,
            full('After', 330),
          ],
          { shapes: box, dests: [{ id: 'd1', y: 253 }] },
        ),
      ],
      filler,
    );
    expect(kinds(blocks)).toEqual(['p', 'p']);
    expect(notes).toMatchObject([{ marker: 'a', targets: ['d1'] }]);
    expect(blocks.flatMap((b) => b.ids)).toEqual([]);
  });
});

describe('line-end hyphens', () => {
  test('fragments they leave do not count as words', () => {
    const { vocabulary } = convert(
      [page([full('it character-', 100), full('izes the izes', 114.3), run('end', LEFT, 128.6)])],
      filler,
    );
    expect(vocabulary.count('izes')).toBe(1);
    expect(vocabulary.count('character')).toBe(0);
  });
});

describe('contents pages', () => {
  test('lose their dot leaders and page numbers but keep links', () => {
    const { blocks } = convert(
      [
        page([
          run('Orchard Layout . . . . . . . . . . . .', 72, 100, { width: 440, href: '#s1' }),
          run('3', RIGHT - 5, 100, { width: 5, href: '#s1' }),
        ]),
      ],
      filler,
    );
    expect(blocks).toMatchObject([
      { type: 'toc', content: [{ text: 'Orchard Layout', href: '#s1' }] },
    ]);
  });
});
