import { describe, expect, test } from 'vitest';
import { fontTraits } from '@/services/send/conversion/pdf/fonts';
import { buildLines, splitRunByLinks } from '@/services/send/conversion/pdf/lines';
import {
  HYPHEN,
  joinInlines,
  resolveHyphens,
  Vocabulary,
} from '@/services/send/conversion/pdf/inline';
import { stackCode, stackColumns } from '@/services/send/conversion/pdf/code';
import { LEFT, run } from './fixtures';

describe('fontTraits', () => {
  test.each([
    ['GMJSMQ+TeXGyrePagella-Bold', { bold: true, italic: false, mono: false }],
    ['AIUDKL+TeXGyrePagella-Italic', { bold: false, italic: true, mono: false }],
    ['NimbusRomNo9L-MediItal', { bold: true, italic: true, mono: false }],
    ['CMTT10', { bold: false, italic: false, mono: true }],
    ['ABCDEF+CMBX12', { bold: true, italic: false, mono: false }],
    ['CMTI10', { bold: false, italic: true, mono: false }],
    ['Menlo-Regular', { bold: false, italic: false, mono: true }],
    ['CourierNewPS-BoldMT', { bold: true, italic: false, mono: true }],
    ['Georgia', { bold: false, italic: false, mono: false }],
  ])('%s', (name, traits) => {
    expect(fontTraits(name)).toMatchObject(traits);
  });
  test('marks maths fonts', () => {
    expect(fontTraits('TeXGyrePagellaMath-Regular').math).toBe(true);
    expect(fontTraits('CMMI10').math).toBe(true);
  });
});

describe('buildLines', () => {
  test('joins runs on one baseline and marks a raised small run as superscript', () => {
    const [line, ...rest] = buildLines([
      run('interface', 57, 100),
      run('1', 102, 96.5, { size: 7.4, width: 3.7 }),
      run('. This', 106, 100),
      run('next', 57, 114.3),
    ]);
    expect(rest).toHaveLength(1);
    expect(line!.runs.map((r) => [r.text, r.vert])).toEqual([
      ['interface', undefined],
      ['1', 'sup'],
      ['. This', undefined],
    ]);
    expect(line!.y).toBe(100);
  });
  test('marks a lowered small run as subscript', () => {
    const [line] = buildLines([
      run('H', 57, 100),
      run('2', 62, 102, { size: 7 }),
      run('O', 66, 100),
    ]);
    expect(line!.runs[1]!.vert).toBe('sub');
  });
  test('adds the space a gap between runs stands for', () => {
    const [line] = buildLines([run('one', 57, 100), run('two', 76, 100)]);
    expect(line!.text).toBe('one two');
  });
});

describe('splitRunByLinks', () => {
  test('links only the words under the annotation', () => {
    const parts = splitRunByLinks(
      run('Figure 9-4 shows the orchard in summer', 68, 552, { width: 195 }),
      [{ x0: 68, y0: 542, x1: 119, y1: 555, href: '#fig4' }],
    );
    expect(parts.map((p) => [p.text, p.href])).toEqual([
      ['Figure 9-4', '#fig4'],
      [' shows the orchard in summer', undefined],
    ]);
  });
  test('leaves punctuation after the link out of it', () => {
    const [link] = splitRunByLinks(run('Chapter 30, which describes', 68, 552, { width: 128 }), [
      { x0: 68, y0: 542, x1: 121, y1: 555, href: '#c' },
    ]);
    expect(link!.text).toBe('Chapter 30');
  });
  test('links the whole title of a contents entry, however wide its leaders', () => {
    const entry = `How to Prune an Apple${' .'.repeat(46)}`;
    const [link] = splitRunByLinks(run(entry, 72, 170, { width: 445.8 }), [
      { x0: 72, y0: 162, x1: 176, y1: 172, href: '#how' },
    ]);
    expect(link!.text).toBe('How to Prune an Apple');
  });
  test('keeps footnote marks that stand side by side apart', () => {
    const areas = [100, 104, 108].map((x, i) => ({
      x0: x,
      y0: 292,
      x1: x + 4,
      y1: 300,
      href: `#n${i}`,
    }));
    const parts = splitRunByLinks(run('345', 100, 299, { size: 7, width: 12 }), areas);
    expect(parts.map((p) => [p.text, p.href])).toEqual([
      ['3', '#n0'],
      ['4', '#n1'],
      ['5', '#n2'],
    ]);
  });
  test('leaves a run alone when no annotation covers it', () => {
    expect(
      splitRunByLinks(run('plain', 57, 100), [{ x0: 57, y0: 300, x1: 90, y1: 312, href: '#x' }]),
    ).toHaveLength(1);
  });
});

const join = (a: string, b: string, extra = {}) =>
  joinInlines([{ text: a, ...extra }], [{ text: b, ...extra }])
    .map((i) => i.text)
    .join('');

describe('joinInlines', () => {
  test.each([
    ['the end', 'of it', 'the end of it'],
    ['deploy-', 'ment', `deploy${HYPHEN}ment`],
    ['Production-', 'Grade', 'Production-Grade'],
    ['example/000-0-', '00-000000-1', 'example/000-0-00-000000-1'],
    ['see https://example.com/a/', 'b', 'see https://example.com/a/b'],
    ['the apple—', 'which', 'the apple—which'],
    ['中文', '文字', '中文文字'],
    ['soft\u00ad', 'ware', 'software'],
  ])('%s + %s', (a, b, expected) => {
    expect(join(a, b)).toBe(expected);
  });
  test('merges neighbours that look the same', () => {
    expect(joinInlines([{ text: 'a', bold: true }], [{ text: 'b', bold: true }])).toEqual([
      { text: 'a b', bold: true },
    ]);
  });
});

describe('resolveHyphens', () => {
  const vocabulary = new Vocabulary();
  vocabulary.add(
    'The deployment is cost-sensitive. A long run of a long horizon run. Horizon again.',
  );
  test('drops a line-break hyphen when the joined word is known', () => {
    expect(resolveHyphens(`deploy${HYPHEN}ment`, vocabulary)).toBe('deployment');
  });
  test('keeps it when the hyphenated word is known', () => {
    expect(resolveHyphens(`cost${HYPHEN}sensitive`, vocabulary)).toBe('cost-sensitive');
  });
  test('keeps it between two known words that never appear joined', () => {
    expect(resolveHyphens(`long${HYPHEN}horizon`, vocabulary)).toBe('long-horizon');
  });
  test('drops it for an unknown word', () => {
    expect(resolveHyphens(`archi${HYPHEN}tecture`, vocabulary)).toBe('architecture');
  });
});

describe('raised marks', () => {
  test('are seen on a line that is mostly smaller inline code', () => {
    const mark = run('a', 160, 96.4, { size: 7.4, width: 3 });
    buildLines([
      run('run_the_command_now()', LEFT, 100, { size: 8.5, mono: true, width: 95 }),
      run('.', 157, 100, { width: 3 }),
      mark,
    ]);
    expect(mark.vert).toBe('sup');
  });
});

describe('primes', () => {
  test('are raised like any other mark, as readers preferred', () => {
    const [line] = buildLines([
      run('state s', LEFT, 100, { math: true }),
      run('′', LEFT + 35, 96, { size: 7, math: true }),
      run('t', LEFT + 38, 96, { size: 7, math: true }),
    ]);
    expect(line!.runs.map((r) => r.vert)).toEqual([undefined, 'sup', 'sup']);
  });
});

describe('stackColumns', () => {
  const side = (left: string, right: string) => (right ? left.padEnd(40) + right : left);
  test('puts listings set side by side one after the other', () => {
    const lines = [
      side('Part 1: Gather apples', 'Part 2: The baker makes a pie'),
      side('fruit: [{', 'the_baker: {'),
      side('  name: "sweet_apple",', '  fillings: [{'),
      side('}]', '}'),
      '',
      'done()',
    ];
    expect(stackColumns(lines)).toEqual([
      'Part 1: Gather apples',
      'fruit: [{',
      '  name: "sweet_apple",',
      '}]',
      '',
      'Part 2: The baker makes a pie',
      'the_baker: {',
      '  fillings: [{',
      '}',
      '',
      'done()',
    ]);
  });
  test('parts them where one line fills its side, and evens out the first', () => {
    const lines = [
      'Part 3: Pastry goes in a warm oven    Part 4: Dinner is eaten',
      'oven: {                               the_baker: {',
      '  baking_sheet: "tray_1",               comment: "Quite tasty"',
      `  comment: '{"heat":19,"pie":"apple"}' }`,
      '}                                     }',
    ];
    expect(stackColumns(lines)).toEqual([
      'Part 3: Pastry goes in a warm oven',
      'oven: {',
      '  baking_sheet: "tray_1",',
      `  comment: '{"heat":19,"pie":"apple"}'`,
      '}',
      '',
      'Part 4: Dinner is eaten',
      'the_baker: {',
      '  comment: "Quite tasty"',
      '}',
      '}',
    ]);
  });
  test('drops the stray space before the second title', () => {
    const lines = [
      side('Step 1', ' Step 2'),
      side('fruit: [{', 'call: {'),
      side('  a', '  b'),
      side('}]', '}'),
    ];
    expect(stackColumns(lines).slice(5)).toEqual(['Step 2', 'call: {', '  b', '}']);
  });
  test('moves the colours along with the text', () => {
    const lines = [side('ab', 'cd'), side('  e', '  f'), side('g', 'h')];
    expect(stackCode(lines, ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'])).toEqual({
      lines: ['ab', '  e', 'g', '', 'cd', '  f', 'h'],
      inks: ['a', 'b', 'e', 'g', 'c', 'd', 'f', 'h'],
    });
  });
  test.each([
    [
      'trailing comments',
      [
        side('a = 1', '// one'),
        side('if (a) {', '// two'),
        side('  b()', '//   three'),
        side('}', '// four'),
      ],
    ],
    [
      'tabular output',
      [side('NAME', 'SIZE'), side('a.txt', '12'), side('b.txt', '7'), side('c.txt', '9')],
    ],
    ['ordinary code', ['if x:', '    return 1', '    y = 2', 'done()']],
  ])('leaves %s alone', (_, lines) => {
    expect(stackColumns(lines)).toEqual(lines);
  });
});
