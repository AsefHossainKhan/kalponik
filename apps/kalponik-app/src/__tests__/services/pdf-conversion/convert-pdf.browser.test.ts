import { describe, expect, test, vi } from 'vitest';
import { convertPdfToEpubWithWorker } from '@/services/send/conversion/pdf/pdfConversionWorker';
import { DocumentLoader } from '@/libs/document';

/** A PDF with the given page contents, in Helvetica (F1) and its bold (F2). */
const makePdf = (pages: string[], outline?: string, font = '/Type1 /BaseFont /Helvetica'): File => {
  const first = 7;
  const objects = [
    `<< /Type /Catalog /Pages 2 0 R ${outline ? '/Outlines 5 0 R' : ''} >>`,
    `<< /Type /Pages /Count ${pages.length} /Kids [${pages.map((_, i) => `${first + i * 2} 0 R`).join(' ')}] >>`,
    `<< /Type /Font /Subtype ${font} >>`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >>',
    '<< /Type /Outlines /First 6 0 R /Last 6 0 R /Count 1 >>',
    `<< /Title (${outline ?? ''}) /Parent 5 0 R /Dest [${first} 0 R /XYZ 57 760 0] >>`,
    ...pages.flatMap((content, i) => [
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents ${first + 1 + i * 2} 0 R /Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> >>`,
      `<< /Length ${content.length} >>\nstream\n${content}\nendstream`,
    ]),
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
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`;
  return new File([pdf], 'Sample.pdf', { type: 'application/pdf' });
};

const line = (text: string, y: number, size = 10, font = 'F1') =>
  `BT /${font} ${size} Tf 57 ${y} Td (${text}) Tj ET`;
const prose = (y: number, last: string) =>
  [
    ...Array.from({ length: 12 }, (_, i) =>
      line(
        'The sensors report a value every second and the server stores each for later review by',
        y - i * 14,
      ),
    ),
    line(last, y - 12 * 14),
  ].join('\n');
const drawing = '0.2 0.4 0.8 rg 150 330 120 60 re f 0.8 0.3 0.2 rg 275 330 120 60 re f';

const book = makePdf(
  [
    [
      line('Opening Chapter', 760, 18, 'F2'),
      prose(730, 'the team.'),
      drawing,
      line('Figure 1: Two boxes', 312, 9, 'F2'),
    ].join('\n'),
    prose(760, 'everyone.'),
    prose(760, 'nobody.'),
  ],
  'Opening Chapter',
);

const open = async (file: File) => (await new DocumentLoader(file).open()).book;

describe('PDF to EPUB, end to end', () => {
  // There PDF.js's worker is a `blob:` that loads the real one, and what is
  // sent to it before that is done is lost.
  test('converts in the worker on a phone', async () => {
    const warn = vi.spyOn(console, 'warn');
    const agent = vi
      .spyOn(navigator, 'userAgent', 'get')
      .mockReturnValue('Mozilla/5.0 (Linux; Android 14) Chrome/140 Mobile Safari/537.36');
    try {
      const { title } = await convertPdfToEpubWithWorker(book, {
        signal: AbortSignal.timeout(10_000),
      });
      expect(title).toBe('Sample');
      expect(warn).not.toHaveBeenCalled();
    } finally {
      agent.mockRestore();
      warn.mockRestore();
    }
  }, 20_000);

  test('makes a book the reader opens, with contents, text and figures', async () => {
    const seen: number[] = [];
    const { file, title, lettersLost } = await convertPdfToEpubWithWorker(book, {
      onProgress: ({ fraction }) => seen.push(fraction),
    });
    expect(file.name).toBe('Sample.epub');
    expect(title).toBe('Sample');
    expect(lettersLost).toBe(false);
    expect(seen.at(-1)).toBe(1);
    expect([...seen].sort((a, b) => a - b)).toEqual(seen);

    const epub = await open(file);
    expect(epub.toc?.map((entry) => entry.label)).toEqual(['Opening Chapter']);
    const doc = await epub.sections![0]!.createDocument();
    expect(doc.querySelector('h1')!.textContent).toBe('Opening Chapter');
    expect(doc.querySelector('figure img')!.getAttribute('src')).toMatch(/\.webp$/);
    expect(doc.querySelector('figcaption')!.textContent).toBe('Figure 1: Two boxes');
    expect([...doc.querySelectorAll('body > p')]).toHaveLength(3);
  });

  test('says so when letters had no character to them', async () => {
    const { lettersLost } = await convertPdfToEpubWithWorker(
      // A code that the font says nothing about.
      makePdf([prose(760, 'e\\001d.')], undefined, '/TrueType /BaseFont /Arial'),
    );
    expect(lettersLost).toBe(true);
  });

  test('says so when a PDF has no text layer', async () => {
    const scan = makePdf([drawing, drawing]);
    await expect(convertPdfToEpubWithWorker(scan)).rejects.toMatchObject({ code: 'no_text_layer' });
  });

  test('stops when cancelled', async () => {
    const controller = new AbortController();
    const conversion = convertPdfToEpubWithWorker(book, {
      signal: controller.signal,
      onProgress: () => controller.abort(),
    });
    await expect(conversion).rejects.toMatchObject({ name: 'AbortError' });
  });
});
