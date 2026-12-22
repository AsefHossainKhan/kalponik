import { configureZip } from '@/utils/zip';
import type { EpubBuildMetadata, TocEntry } from '../types';
import { CONTAINER_XML, zipWriteOptions } from '../buildEpub';
import type { Chapter } from './types';
import { escapeXml, STYLE } from './xhtml';

interface TocNode {
  href: string;
  text: string;
  children: TocNode[];
}

/** Nest a flat contents list by level. */
const nestToc = (entries: (TocEntry & { href: string })[]): TocNode[] => {
  const root: TocNode[] = [];
  const open: { level: number; node: TocNode }[] = [];
  for (const { href, text, level } of entries) {
    while (open.length > 0 && open.at(-1)!.level >= level) open.pop();
    const node = { href, text, children: [] };
    (open.at(-1)?.node.children ?? root).push(node);
    open.push({ level, node });
  }
  return root;
};

const navList = (nodes: TocNode[]): string =>
  nodes.length === 0
    ? ''
    : `<ol>${nodes
        .map(
          (n) =>
            `<li><a href="${escapeXml(n.href)}">${escapeXml(n.text)}</a>${navList(n.children)}</li>`,
        )
        .join('')}</ol>`;

/**
 * Writes an EPUB 3 as its parts become ready. Unlike `buildEpub`, which takes
 * the whole book at once, images go into the archive one by one, so a phone
 * never holds a book's worth of them.
 */
export class EpubWriter {
  #images: { path: string; mime: string; cover: boolean }[] = [];

  private constructor(
    private readonly zip: import('@zip.js/zip.js').ZipWriter<Blob>,
    private readonly lib: typeof import('@zip.js/zip.js'),
    private readonly metadata: EpubBuildMetadata,
  ) {}

  static async create(metadata: EpubBuildMetadata): Promise<EpubWriter> {
    await configureZip();
    const lib = await import('@zip.js/zip.js');
    const zip = new lib.ZipWriter(new lib.BlobWriter('application/epub+zip'), {
      extendedTimestamp: false,
    });
    const writer = new EpubWriter(zip, lib, metadata);
    await zip.add('mimetype', new lib.TextReader('application/epub+zip'), {
      ...zipWriteOptions,
      level: 0,
    });
    await writer.#addText('META-INF/container.xml', CONTAINER_XML('OEBPS/content.opf'));
    await writer.#addText('OEBPS/style.css', STYLE);
    return writer;
  }

  async #addText(path: string, text: string) {
    await this.zip.add(path, new this.lib.TextReader(text), zipWriteOptions);
  }

  /** Images are compressed already, so they are stored as they are. */
  async addImage(path: string, image: Blob, mime: string, cover = false): Promise<void> {
    const bytes = new Uint8Array(await image.arrayBuffer());
    await this.zip.add(`OEBPS/${path}`, new this.lib.Uint8ArrayReader(bytes), {
      ...zipWriteOptions,
      level: 0,
    });
    this.#images.push({ path, mime, cover });
  }

  async finish(chapters: Chapter[]): Promise<Blob> {
    const { title, author, language, identifier } = this.metadata;
    for (const [i, chapter] of chapters.entries()) {
      await this.#addText(`OEBPS/chapter${i + 1}.xhtml`, chapter.xhtml);
    }
    const entries = chapters.flatMap((chapter, i) =>
      chapter.toc.map((t) => ({ ...t, href: `chapter${i + 1}.xhtml#${t.id}` })),
    );
    const fallback = chapters.map((c, i) => ({
      href: `chapter${i + 1}.xhtml`,
      text: c.title,
      children: [],
    }));
    const lang = escapeXml(language);
    await this.#addText(
      'OEBPS/nav.xhtml',
      `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" lang="${lang}" xml:lang="${lang}">
<head><title>${escapeXml(title)}</title></head>
<body><nav epub:type="toc" id="toc">${navList(entries.length > 0 ? nestToc(entries) : fallback)}</nav></body>
</html>`,
    );
    const items = [
      ...chapters.map(
        (_, i) =>
          `<item id="chapter${i + 1}" href="chapter${i + 1}.xhtml" media-type="application/xhtml+xml"/>`,
      ),
      ...this.#images.map(
        ({ path, mime, cover }, i) =>
          `<item id="image${i + 1}" href="${escapeXml(path)}" media-type="${mime}"${cover ? ' properties="cover-image"' : ''}/>`,
      ),
    ];
    await this.#addText(
      'OEBPS/content.opf',
      `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" unique-identifier="book-id" version="3.0" xml:lang="${lang}">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="book-id">${escapeXml(identifier)}</dc:identifier>
    <dc:title>${escapeXml(title)}</dc:title>
    <dc:language>${lang}</dc:language>
    ${author ? `<dc:creator>${escapeXml(author)}</dc:creator>` : ''}
    <meta property="dcterms:modified">1970-01-01T00:00:00Z</meta>
  </metadata>
  <manifest>
    <item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>
    <item id="css" href="style.css" media-type="text/css"/>
    ${items.join('\n    ')}
  </manifest>
  <spine>
    ${chapters.map((_, i) => `<itemref idref="chapter${i + 1}"/>`).join('\n    ')}
  </spine>
</package>`,
    );
    return this.zip.close();
  }
}
