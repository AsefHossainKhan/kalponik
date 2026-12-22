import { BlobWriter, TextReader, ZipWriter } from '@zip.js/zip.js';

const CONTAINER = `<?xml version="1.0"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
<rootfiles><rootfile full-path="content.opf" media-type="application/oebps-package+xml"/></rootfiles>
</container>`;

const SENTENCE =
  'The lamp on the corner burned with a steady yellow light while the rain kept falling on the empty street.';

const paragraph = (chapter: number, index: number, note = '') =>
  `<p class="block_5" id="c${chapter}p${index}">Paragraph ${index} of chapter ${chapter}. ${SENTENCE} ${SENTENCE}${note}</p>`;

export const NOTES_PER_CHAPTER = 4;
export const PARAGRAPHS_PER_CHAPTER = 60;

/**
 * One chapter with its notes at the end, marked up like a book converted by
 * calibre: a bracketed marker in a plain link (no <sup>, no epub:type, no
 * superscript style) that points at an <li> of an <ol> in the same file.
 */
const chapterHtml = (chapter: number) => {
  const file = `chapter_${chapter}.html`;
  const paragraphs = Array.from({ length: PARAGRAPHS_PER_CHAPTER }, (_, i) => {
    const note = i % 10 === 5 ? (i - 5) / 10 + 1 : 0;
    const hasNote = note >= 1 && note <= NOTES_PER_CHAPTER;
    const text = note === 2 ? `<span class="text_1">[${note}]</span>` : `[${note}]`;
    const marker = ` <a href="${file}#id_C${chapter}_0${note}" class="text_1">${text}</a>.`;
    return paragraph(chapter, i, hasNote ? marker : '');
  });
  const notes = Array.from(
    { length: NOTES_PER_CHAPTER },
    (_, i) =>
      `<li id="id_C${chapter}_0${i + 1}" class="block_7">Note ${i + 1} of chapter ${chapter}, adapted from an old poem.</li>`,
  );
  return `<?xml version="1.0" encoding="utf-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" lang="en"><head><title>Chapter ${chapter}</title></head>
<body class="calibre3"><h1>Chapter ${chapter}</h1>
${paragraphs.join('\n')}
<ol class="list_">${notes.join('\n')}</ol></body></html>`;
};

/** A small synthetic EPUB whose chapters carry bracketed notes. */
export const makeNotesEpub = async (chapters = 3): Promise<File> => {
  const numbers = Array.from({ length: chapters }, (_, i) => i + 1);
  const opf = `<?xml version="1.0"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id">
<metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="id">kalponik-notes-fixture</dc:identifier>
<dc:title>Bracketed Notes</dc:title><dc:language>en</dc:language></metadata>
<manifest><item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>
${numbers.map((n) => `<item id="c${n}" href="chapter_${n}.html" media-type="application/xhtml+xml"/>`).join('')}
</manifest><spine>${numbers.map((n) => `<itemref idref="c${n}"/>`).join('')}</spine></package>`;
  const nav = `<?xml version="1.0"?>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><head><title>Contents</title></head>
<body><nav epub:type="toc"><ol>${numbers.map((n) => `<li><a href="chapter_${n}.html">Chapter ${n}</a></li>`).join('')}</ol></nav></body></html>`;

  const writer = new ZipWriter(new BlobWriter('application/epub+zip'), { useWebWorkers: false });
  await writer.add('mimetype', new TextReader('application/epub+zip'), { level: 0 });
  await writer.add('META-INF/container.xml', new TextReader(CONTAINER));
  await writer.add('content.opf', new TextReader(opf));
  await writer.add('nav.xhtml', new TextReader(nav));
  for (const n of numbers) {
    await writer.add(`chapter_${n}.html`, new TextReader(chapterHtml(n)));
  }
  return new File([await writer.close()], 'bracketed-notes.epub', { type: 'application/epub+zip' });
};
