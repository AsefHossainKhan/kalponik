import { describe, expect, test } from 'vitest';
import { colorAt, extractInks, inkRule, inkOf } from '@/services/send/conversion/pdf/inks';

const OPS = {
  save: 10,
  restore: 11,
  transform: 12,
  setFillRGBColor: 59,
  setFillColorN: 55,
  paintFormXObjectBegin: 74,
  paintFormXObjectEnd: 75,
  beginText: 31,
  setCharSpacing: 33,
  setWordSpacing: 34,
  setHScale: 35,
  setLeading: 36,
  setFont: 37,
  setTextRise: 39,
  moveText: 40,
  setLeadingMoveText: 41,
  setTextMatrix: 42,
  nextLine: 43,
  showText: 44,
};
const FLIP = [1, 0, 0, -1, 0, 800];
const glyphs = (text: string) => [...text].map((c) => ({ width: 600, isSpace: c === ' ' }));
const inks = (ops: [number, unknown][]) =>
  extractInks(
    ops.map((o) => o[0]),
    ops.map((o) => o[1]),
    OPS,
    FLIP,
    () => 0.001,
  );

describe('extractInks', () => {
  test('says which colour each stretch of text has', () => {
    const found = inks([
      [OPS.setFont, ['f', 10]],
      [OPS.setTextMatrix, [Float32Array.from([1, 0, 0, 1, 50, 700])]],
      [OPS.setFillRGBColor, ['#ff5500']],
      [OPS.showText, [glyphs('from')]],
      [OPS.setFillRGBColor, ['#000000']],
      [OPS.showText, [[...glyphs(' '), -600, ...glyphs('os')]]],
    ]);
    // Six points a character; the number moves on by six more.
    expect(found).toEqual([
      expect.objectContaining({ x0: 50, x1: 74, y: 100, color: '#ff5500' }),
      expect.objectContaining({ x0: 74, x1: 98, y: 100, color: '#000000' }),
    ]);
    expect(colorAt(found, 60, 100)).toBe('#ff5500');
    expect(colorAt(found, 60, 114)).toBeUndefined();
  });
  test('follows line moves, saved states and forms', () => {
    const found = inks([
      [OPS.setFont, ['f', 10]],
      [OPS.setTextMatrix, [[1, 0, 0, 1, 50, 700]]],
      [OPS.setFillRGBColor, ['#aa0000']],
      [OPS.save, null],
      [OPS.setFillRGBColor, ['#00aa00']],
      [OPS.showText, [glyphs('ab')]],
      [OPS.restore, null],
      [OPS.setLeadingMoveText, [0, -14]],
      [OPS.showText, [glyphs('c')]],
      [OPS.nextLine, null],
      [OPS.showText, [glyphs('d')]],
      [OPS.paintFormXObjectBegin, [[1, 0, 0, 1, 100, 0], null]],
      [OPS.showText, [glyphs('e')]],
      [OPS.paintFormXObjectEnd, null],
    ]);
    expect(found.map((i) => [i.x0, i.y, i.color])).toEqual([
      [50, 100, '#00aa00'],
      [50, 114, '#aa0000'],
      [50, 128, '#aa0000'],
      [156, 128, '#aa0000'],
    ]);
  });
});

test('starts each text object at the origin', () => {
  const block: [number, unknown][] = [
    [OPS.beginText, null],
    [OPS.setFont, ['f', 10]],
    [OPS.moveText, [50, 700]],
    [OPS.showText, [glyphs('a')]],
  ];
  expect(inks([...block, ...block]).map((i) => [i.x0, i.y])).toEqual([
    [50, 100],
    [50, 100],
  ]);
});

describe('inkOf', () => {
  test.each([
    '#000000',
    '#222222',
    '#24292e',
    '#ffffff',
    undefined,
    'nonsense',
  ])('leaves %s to the reader', (color) => expect(inkOf(color)).toBeUndefined());
  test.each(['#bb0000', '#888888', '#ff5500'])('keeps %s', (color) =>
    expect(inkOf(color)).toBe(color.slice(1)));
});

describe('inkRule', () => {
  test('keeps the printed colour on a light page and lifts it on a dark one', () => {
    const [, light, dark] = /light-dark\((#\w+), (#\w+)\)/.exec(inkRule('bb0000'))!;
    expect(light).toBe('#bb0000');
    expect(Number.parseInt(dark!.slice(3, 5), 16)).toBeGreaterThan(0x40);
  });
  test('darkens a colour made for a dark listing', () => {
    expect(inkRule('ffff99')).not.toContain('light-dark(#ffff99');
  });
});
