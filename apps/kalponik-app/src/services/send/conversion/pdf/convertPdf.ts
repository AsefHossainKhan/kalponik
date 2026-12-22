import { detectLanguage } from '@/utils/lang';
import { partialMD5 } from '@/utils/md5';
import { reflowIdentifier } from '@/services/reflow/bookVersions';
import { ConversionError, type ConvertedBook } from '../types';
import { BlockBuilder } from './blocks';
import { EpubWriter } from './epubWriter';
import { area, intersect, isEmpty } from './geometry';
import { isTitlePage, layoutAsImage, layoutPage } from './layout';
import { type PdfEnvironment, PdfSource, PdfWorkerError } from './pdfSource';
import { surveyPages } from './survey';
import type { FigureImage, PageContent, Rect } from './types';
import { losesLetters, renderChapters } from './xhtml';

export interface PdfProgress {
  /** Pages done, out of `total`. */
  page: number;
  total: number;
  /** Overall share done, from 0 to 1. */
  fraction: number;
}

export interface PdfConversionOptions {
  onProgress?: (progress: PdfProgress) => void;
  signal?: AbortSignal;
}

/** Sampled pages come in short runs, so that repeated headers show up. */
const SAMPLE_RUNS = 12;
const SAMPLE_RUN_LENGTH = 4;
/** A page with fewer characters than this has no text worth the name. */
const MIN_PAGE_TEXT = 40;
const MIN_TEXT_PAGES = 0.1;
/** Share of the progress bar for reading links, then for the survey. */
const LINKS_SHARE = 0.05;
const SURVEY_SHARE = 0.15;

const samplePages = (total: number): number[] => {
  if (total <= SAMPLE_RUNS * SAMPLE_RUN_LENGTH) return Array.from({ length: total }, (_, i) => i);
  const step = (total - SAMPLE_RUN_LENGTH) / (SAMPLE_RUNS - 1);
  const picked = Array.from({ length: SAMPLE_RUNS }, (_, i) => Math.round(i * step)).flatMap(
    (start) => Array.from({ length: SAMPLE_RUN_LENGTH }, (_, j) => start + j),
  );
  return [...new Set(picked)];
};

const isPhoto = (page: PageContent, region: Rect) =>
  page.shapes.some((s) => {
    if (s.kind !== 'image') return false;
    const shown = intersect(s, region);
    return !isEmpty(shown) && area(shown) > area(region) * 0.4;
  });

const baseName = (file: File) => file.name.replace(/\.pdf$/i, '').trim() || 'Untitled';

/**
 * Convert a PDF that has a text layer into a reflowable EPUB. Runs in a
 * worker or on the main thread and reads, lays out and lets go of one page
 * at a time; only the text and small bookkeeping stay in memory.
 */
export const convertPdfToEpub = async (
  file: File,
  env: PdfEnvironment,
  { onProgress, signal }: PdfConversionOptions = {},
): Promise<ConvertedBook> => {
  signal?.throwIfAborted();
  let source: PdfSource;
  try {
    source = await PdfSource.open(file, env);
  } catch (error) {
    if (error instanceof PdfWorkerError) throw error;
    if ((error as Error).name === 'PasswordException') {
      throw new ConversionError('This PDF is protected by a password', 'password_required');
    }
    throw new ConversionError(
      `Could not open the PDF: ${(error as Error).message}`,
      'parse_failed',
    );
  }
  try {
    const total = source.pageCount;
    const report = (page: number, fraction: number) => {
      signal?.throwIfAborted();
      onProgress?.({ page, total, fraction });
    };

    const sample = samplePages(total);
    const texts: string[] = [];
    for (const index of sample) {
      signal?.throwIfAborted();
      texts.push((await source.countText(index)).text);
    }
    const withText = texts.filter((t) => t.replace(/\s+/g, '').length >= MIN_PAGE_TEXT);
    if (withText.length === 0 || withText.length < texts.length * MIN_TEXT_PAGES) {
      throw new ConversionError('This PDF has no text layer; it looks scanned', 'no_text_layer');
    }

    const { outlineDepth } = await source.readLinks((index) =>
      report(0, (LINKS_SHARE * (index + 1)) / total),
    );
    const sampled = new Map<number, PageContent>();
    for (const [i, index] of sample.entries()) {
      sampled.set(index, await source.readPage(index));
      await source.release(index);
      report(0, LINKS_SHARE + ((SURVEY_SHARE - LINKS_SHARE) * (i + 1)) / sample.length);
    }
    const stats = { ...surveyPages([...sampled.values()]), outlineDepth };

    const info = (await source.pdf.getMetadata()).info as Record<string, unknown>;
    const field = (name: string) =>
      typeof info[name] === 'string' ? (info[name] as string).trim() : '';
    const title = field('Title') || baseName(file);
    const author = field('Author');
    const language =
      field('Language') || detectLanguage(withText[Math.floor(withText.length / 2)] ?? '');
    const writer = await EpubWriter.create({
      title,
      author,
      language,
      identifier: reflowIdentifier(await partialMD5(file)),
    });

    const cover = 'images/cover.jpg';
    let images = 0;
    const draw = async (page: PageContent, region: Rect): Promise<FigureImage> => {
      const photo = isPhoto(page, region);
      const image = await source.render(page.index, region, photo);
      const extension = image.type.replace('image/', '').replace('jpeg', 'jpg');
      const path = `images/p${page.index + 1}-${++images}.${extension}`;
      await writer.addImage(path, image, image.type);
      return { path, ems: Math.round(((region.x1 - region.x0) / stats.bodySize) * 10) / 10 };
    };

    const builder = new BlockBuilder(stats);
    for (let index = 0; index < total; index++) {
      const page = sampled.get(index) ?? (await source.readPage(index));
      sampled.delete(index);
      const whole = { x0: 0, y0: 0, x1: page.width, y1: page.height };
      const titlePage = total > 2 && isTitlePage(page, stats);
      if (index === 0) {
        const image = await source.render(0, whole, true);
        await writer.addImage(cover, image, image.type, true);
      }
      const layout = titlePage ? layoutAsImage(page) : layoutPage(page, stats, builder.unplaced);
      for (const element of layout.elements) {
        if (element.type !== 'figure') continue;
        element.image = titlePage
          ? { path: cover, ems: Math.round((page.width / stats.bodySize) * 10) / 10 }
          : await draw(page, element.region);
        signal?.throwIfAborted();
      }
      builder.addPage(layout);
      await source.release(index);
      report(index + 1, SURVEY_SHARE + ((1 - SURVEY_SHARE) * (index + 1)) / total);
    }

    const book = builder.finish();
    const epub = await writer.finish(renderChapters(book, { title, language }));
    signal?.throwIfAborted();
    return {
      file: new File([epub], `${baseName(file)}.epub`, { type: 'application/epub+zip' }),
      title,
      author,
      lettersLost: losesLetters(book),
    };
  } finally {
    await source.close();
  }
};
