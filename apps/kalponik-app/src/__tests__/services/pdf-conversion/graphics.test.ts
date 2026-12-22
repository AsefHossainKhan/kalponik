import { describe, expect, test } from 'vitest';
import { extractGraphics } from '@/services/send/conversion/pdf/graphics';

const OPS = {
  save: 10,
  restore: 11,
  transform: 12,
  setLineWidth: 2,
  setStrokeRGBColor: 58,
  setFillRGBColor: 59,
  constructPath: 91,
  clip: 29,
  eoClip: 30,
  stroke: 20,
  closeStroke: 21,
  fill: 22,
  eoFill: 23,
  fillStroke: 24,
  eoFillStroke: 25,
  closeFillStroke: 26,
  closeEOFillStroke: 27,
  endPath: 28,
  shadingFill: 62,
  paintFormXObjectBegin: 74,
  paintFormXObjectEnd: 75,
  beginGroup: 76,
  endGroup: 77,
  paintImageXObject: 85,
  paintInlineImageXObject: 86,
  paintImageMaskXObject: 83,
};
/** Page space is y-up in the PDF; the viewport flips it. */
const FLIP = [1, 0, 0, -1, 0, 800];
const run = (ops: [number, unknown][]) =>
  extractGraphics(
    ops.map((o) => o[0]),
    ops.map((o) => o[1]),
    OPS,
    FLIP,
    600,
    800,
  );
const path = (paint: number, box: number[]) => [paint, [null], Float32Array.from(box)];

describe('extractGraphics', () => {
  test('places a path on the page through nested transforms', () => {
    const { shapes } = run([
      [OPS.save, null],
      [OPS.transform, [1, 0, 0, 1, 72, 700]],
      [OPS.setFillRGBColor, ['#ff0000']],
      [OPS.constructPath, path(OPS.fill, [0, 0, 100, 50])],
      [OPS.restore, null],
    ]);
    expect(shapes).toEqual([
      expect.objectContaining({ x0: 72, x1: 172, y0: 50, y1: 100, kind: 'fill', color: '#ff0000' }),
    ]);
  });
  test('ignores white fills and paths that only clip', () => {
    const { shapes } = run([
      [OPS.setFillRGBColor, ['#ffffff']],
      [OPS.constructPath, path(OPS.fill, [0, 0, 100, 50])],
      [OPS.constructPath, path(OPS.endPath, [0, 0, 100, 50])],
    ]);
    expect(shapes).toEqual([]);
  });
  test('cuts shapes to the clip and restores it', () => {
    const { shapes } = run([
      [OPS.save, null],
      [OPS.clip, null],
      [OPS.constructPath, path(OPS.endPath, [0, 0, 20, 20])],
      [OPS.constructPath, path(OPS.fill, [10, 10, 500, 500])],
      [OPS.restore, null],
      [OPS.constructPath, path(OPS.fill, [0, 0, 30, 30])],
    ]);
    expect(shapes.map((s) => [s.x0, s.x1])).toEqual([
      [10, 20],
      [0, 30],
    ]);
  });
  test('groups what a form XObject draws', () => {
    const { shapes, forms } = run([
      [OPS.beginGroup, [{ matrix: [1, 0, 0, 1, 0, 0], bbox: [100, 100, 300, 250] }]],
      [OPS.paintFormXObjectBegin, [[1, 0, 0, 1, 0, 0], null]],
      [OPS.constructPath, path(OPS.stroke, [120, 120, 200, 200])],
      [OPS.paintFormXObjectEnd, null],
      [OPS.endGroup, [{}]],
      [OPS.constructPath, path(OPS.stroke, [0, 0, 5, 5])],
    ]);
    expect(forms).toEqual([{ x0: 100, x1: 300, y0: 550, y1: 700 }]);
    expect(shapes.map((s) => s.form)).toEqual([0, undefined]);
  });
  test('places an image on its unit square', () => {
    const { shapes } = run([
      [OPS.transform, [200, 0, 0, 100, 50, 300]],
      [OPS.paintImageXObject, ['img', 10, 10]],
    ]);
    expect(shapes).toEqual([
      expect.objectContaining({ x0: 50, x1: 250, y0: 400, y1: 500, kind: 'image' }),
    ]);
  });
});
