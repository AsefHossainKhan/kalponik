import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { beforeAll, describe, expect, test } from 'vitest';
import { BlockBuilder } from '@/services/send/conversion/pdf/blocks';
import { plainText } from '@/services/send/conversion/pdf/inline';
import { layoutPage } from '@/services/send/conversion/pdf/layout';
import { PdfSource } from '@/services/send/conversion/pdf/pdfSource';
import { surveyPages } from '@/services/send/conversion/pdf/survey';

const vendor = pathToFileURL(join(process.cwd(), 'public/vendor/pdfjs/')).href;

/** The paragraphs of a PDF's first page, as the converter reads them. */
const paragraphs = async (pdf: BlobPart): Promise<string[]> => {
  const source = await PdfSource.open(new File([pdf], 'a.pdf', { type: 'application/pdf' }), {
    workerSrc: `${vendor}pdf.worker.min.mjs`,
    assetsUrl: vendor,
    mobile: false,
  });
  try {
    const page = await source.readPage(0);
    const stats = surveyPages([page]);
    const builder = new BlockBuilder(stats);
    builder.addPage(layoutPage(page, stats));
    return builder
      .finish()
      .blocks.flatMap((b) => (b.type === 'p' || b.type === 'heading' ? [plainText(b.content)] : []))
      .map((text) => text.replace(/\s+/g, ' ').trim().normalize());
  } finally {
    await source.close();
  }
};

const hex = (codes: number[]) => `<${codes.map((c) => c.toString(16).padStart(4, '0')).join('')}>`;
const utf16 = (text: string) => hex([...text].map((c) => c.codePointAt(0)!));

/** One glyph per character. NUL stands for a glyph shape without a character,
 *  as Chrome writes for the second form of a vowel sign. */
const GLYPHS = [...' \0আমত\u09dfভলবাসিে', 'প্র'];
const show = (glyphs: Iterable<string>) =>
  `${hex([...glyphs].map((g) => GLYPHS.indexOf(g) + 1))} Tj`;
/** Glyphs in the order they are drawn, tagged with what they spell. */
const spelled = (glyphs: string, text: string) =>
  `/Span <</ActualText <FEFF${utf16(text).slice(1)} >> BDC ${show(glyphs)} EMC`;

/** A PDF of lines set in a font whose glyphs map to `GLYPHS`. */
const makePdf = (lines: string[]): string => {
  const content = lines
    .map((line, i) => `BT /F1 12 Tf 1 0 0 1 57 ${760 - i * 60} Tm ${line} ET`)
    .join('\n');
  const map = [
    '/CIDInit /ProcSet findresource begin 12 dict begin begincmap',
    '/CMapName /Adobe-Identity-UCS def /CMapType 2 def',
    '1 begincodespacerange <0000> <FFFF> endcodespacerange',
    `${GLYPHS.length} beginbfchar`,
    ...GLYPHS.map((g, i) => `${hex([i + 1])} ${utf16(g)}`),
    'endbfchar endcmap CMapName currentdict /CMap defineresource pop end end',
  ].join('\n');
  const stream = (body: string) => `<< /Length ${body.length} >>\nstream\n${body}\nendstream`;
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Count 1 /Kids [3 0 R] >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    stream(content),
    '<< /Type /Font /Subtype /Type0 /BaseFont /Sample /Encoding /Identity-H /DescendantFonts [6 0 R] /ToUnicode 7 0 R >>',
    '<< /Type /Font /Subtype /CIDFontType2 /BaseFont /Sample /CIDSystemInfo << /Registry (Adobe) /Ordering (Identity) /Supplement 0 >> /DW 600 /W [1 [300 200]] /FontDescriptor 8 0 R >>',
    stream(map),
    '<< /Type /FontDescriptor /FontName /Sample /Flags 4 /FontBBox [0 -200 1000 900] /ItalicAngle 0 /Ascent 900 /Descent -200 /CapHeight 700 /StemV 80 >>',
  ];
  let pdf = '%PDF-1.4\n';
  const offsets = objects.map((body, i) => {
    const at = pdf.length;
    pdf += `${i + 1} 0 obj\n${body}\nendobj\n`;
    return at;
  });
  const xref = pdf.length;
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const at of offsets) pdf += `${String(at).padStart(10, '0')} 00000 n \n`;
  return `${pdf}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`;
};

describe('text read from a PDF', () => {
  beforeAll(async () => {
    // In Node, PDF.js picks its own worker rather than the one the app ships.
    await import('@pdfjs/pdf.min.mjs');
    const { pdfjsLib } = globalThis as unknown as {
      pdfjsLib: { GlobalWorkerOptions: { workerSrc: string } };
    };
    pdfjsLib.GlobalWorkerOptions.workerSrc = `${vendor}pdf.worker.min.mjs`;
  });

  test('Bangla printed from Chrome is spelled as it was typed', async () => {
    const line = [
      show('আ'),
      spelled('িম', 'মি'),
      show(' '),
      spelled('\0তা', 'তো'),
      spelled('মা', 'মা'),
      show('য় '),
      spelled('ভা', 'ভা'),
      spelled('েলা', 'লো'),
      spelled('বা', 'বা'),
      spelled('িস', 'সি'),
    ].join('\n');
    expect(await paragraphs(makePdf([line]))).toEqual(['আমি তোমায় ভালোবাসি'.normalize()]);
  });

  test('Bangla drawn in visual order, without its spelling, is put in order', async () => {
    const line = show('আিম েতামায় ভােলাবািস');
    expect(await paragraphs(makePdf([line]))).toEqual(['আমি তোমায় ভালোবাসি'.normalize()]);
  });

  test('a joined letter takes up its width, so no space follows it', async () => {
    const line = `${show(['আ', 'প্র'])} 14.4 0 Td ${show('বাস')}`;
    expect(await paragraphs(makePdf([line]))).toEqual(['আপ্রবাস']);
  });

  test('Bangla typed as usual is left alone', async () => {
    // Set the way Word does it: letters as typed, whatever is drawn first.
    const line = show('আমি তবে সে বাতাস');
    expect(await paragraphs(makePdf([line]))).toEqual(['আমি তবে সে বাতাস']);
  });

  test('a spelling in plain letters replaces what is drawn, spaces kept', async () => {
    const line = [show('আমি '), '/Span <</ActualText (abc)>> BDC', show('তম'), 'EMC', show(' বল')];
    expect(await paragraphs(makePdf([line.join('\n')]))).toEqual(['আমি abc বল']);
  });

  test('a widely spaced justified line stays in its paragraph', async () => {
    const paper = readFileSync(resolve(__dirname, '../../fixtures/data/sample-paper.pdf'));
    const found = await paragraphs(new Uint8Array(paper));
    expect(found.find((p) => p.startsWith('These guidelines include'))).toMatch(
      /^These guidelines include complete descriptions of the fonts, spacing, and related information for producing your proceedings manuscripts\. Please follow them and if you have any questions, direct them/,
    );
  });
});
