import type * as PDFJS from '@pdfjs/pdf.mjs';
import { type ContentItem, spellItems } from './actualText';
import { isDrawnOrder, toTypedOrder } from './bangla';
import { fontTraits } from './fonts';
import { grow, intersect } from './geometry';
import { extractGraphics } from './graphics';
import { extractInks } from './inks';
import { fitBlanks, splitRunByLinks } from './lines';
import type { LinkArea, OutlineEntry, PageContent, Rect, Run } from './types';

export interface PdfEnvironment {
  /** PDF.js worker script; may be a `blob:` URL. */
  workerSrc: string;
  /** Absolute address of PDF.js's decoders, CMaps and fonts. */
  assetsUrl: string;
  /** Phones and tablets cap how large a decoded image may get. */
  mobile: boolean;
}

/** Sharp at arm's length without straining a phone. */
const FIGURE_SCALE = 3;
/** Formulas and small drawings have fine print worth zooming in on. Twice the
 *  usual scale, as a browser fades thin type when it shrinks by odd steps. */
const DETAIL_SCALE = 6;
const MAX_SIDE = 2900;
const MAX_PIXELS = 2_500_000;
const MOBILE_IMAGE_BYTES = 4 * 2048 * 1536;
const MAX_CONCURRENT_RANGES = 6;

type OutlineNode = Awaited<ReturnType<PDFJS.PDFDocumentProxy['getOutline']>>[number];

const loadPdfjs = async () => {
  await import('@pdfjs/pdf.min.mjs');
  return (globalThis as unknown as { pdfjsLib: typeof PDFJS }).pdfjsLib;
};

/** PDF.js draws with DOM canvases unless told otherwise; a worker has none. */
class WorkerCanvasFactory {
  create(width: number, height: number) {
    const canvas = new OffscreenCanvas(width, height);
    return { canvas, context: canvas.getContext('2d') };
  }
  reset(target: { canvas: OffscreenCanvas }, width: number, height: number) {
    target.canvas.width = width;
    target.canvas.height = height;
  }
  destroy(target: { canvas: OffscreenCanvas | null; context: unknown }) {
    if (target.canvas) target.canvas.width = target.canvas.height = 0;
    target.canvas = null;
    target.context = null;
  }
}

class WorkerFilterFactory {
  addFilter = () => 'none';
  addHCMFilter = () => 'none';
  addAlphaFilter = () => 'none';
  addLuminosityFilter = () => 'none';
  addKnockoutFilter = () => 'none';
  addHighlightHCMFilter = () => 'none';
  addSelectionHCMFilter = () => 'none';
  addSelectionFilter = () => 'none';
  createSelectionStyle = () => null;
  destroy() {}
}

const workerOnlyOptions = () =>
  typeof document === 'undefined'
    ? {
        // The font set is all PDF.js needs of a document here.
        ownerDocument: self as unknown as HTMLDocument,
        CanvasFactory: WorkerCanvasFactory,
        FilterFactory: WorkerFilterFactory,
        // Fetching decoder data on this side needs a document as well.
        useWorkerFetch: true,
      }
    : {};

type Canvas = OffscreenCanvas | HTMLCanvasElement;

const createCanvas = (width: number, height: number): Canvas => {
  if (typeof OffscreenCanvas !== 'undefined') return new OffscreenCanvas(width, height);
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  return canvas;
};

const toBlob = (canvas: Canvas, type: string): Promise<Blob> => {
  // WebP keeps every pixel at full quality only.
  const quality = type === 'image/webp' ? 1 : 0.85;
  if ('convertToBlob' in canvas) return canvas.convertToBlob({ type, quality });
  return new Promise((resolve, reject) =>
    canvas.toBlob(
      (blob) => (blob ? resolve(blob) : reject(new Error('Could not encode a figure'))),
      type,
      quality,
    ),
  );
};

/** PDF.js could not start, which says nothing about the PDF. */
export class PdfWorkerError extends Error {}

/**
 * PDF.js's worker, once it listens. PDF.js greets a worker it starts itself,
 * but talks to one it is handed right away, and on phones that one is a
 * `blob:` still loading the real script: the first message would be lost.
 */
const startWorker = (src: string): Promise<Worker> =>
  new Promise((resolve, reject) => {
    const worker = new Worker(src, { type: 'module' });
    worker.onmessage = ({ data }: MessageEvent<{ action?: string }>) => {
      if (data.action !== 'ready') return;
      worker.onmessage = worker.onerror = null;
      resolve(worker);
    };
    worker.onerror = (event) => {
      worker.terminate();
      reject(new PdfWorkerError(event.message || 'The PDF.js worker failed to load'));
    };
  });

interface Target {
  id: string;
  /** Height in PDF space, or null for the top of the page. */
  top: number | null;
}

/** An open PDF, read one page at a time. */
export class PdfSource {
  #targets = new Map<number, Target[]>();
  #outline = new Map<number, { id: string; title: string; level: number; top: number | null }[]>();
  #links = new Map<number, { rect: number[]; href: string }[]>();

  private constructor(
    private readonly lib: typeof PDFJS,
    private readonly task: PDFJS.PDFDocumentLoadingTask,
    private readonly worker: Worker | null,
    readonly pdf: PDFJS.PDFDocumentProxy,
  ) {}

  static async open(file: Blob, env: PdfEnvironment): Promise<PdfSource> {
    const lib = await loadPdfjs();
    // Read the file in pieces as they are needed, never all at once.
    const transport = new lib.PDFDataRangeTransport(file.size, null);
    const queue: [number, number][] = [];
    let active = 0;
    const pump = () => {
      while (active < MAX_CONCURRENT_RANGES && queue.length > 0) {
        const [begin, end] = queue.shift()!;
        active++;
        void file
          .slice(begin, end)
          .arrayBuffer()
          .then((chunk) => transport.onDataRange(begin, new Uint8Array(chunk)))
          .finally(() => {
            active--;
            pump();
          });
      }
    };
    transport.requestDataRange = (begin: number, end: number) => {
      queue.push([begin, end]);
      pump();
    };
    // PDF.js can't start its own worker from inside one, so hand it a port.
    const nested = typeof document === 'undefined';
    const worker = nested ? await startWorker(env.workerSrc) : null;
    if (!nested && !lib.GlobalWorkerOptions.workerSrc) {
      lib.GlobalWorkerOptions.workerSrc = env.workerSrc;
    }
    const task = lib.getDocument({
      range: transport,
      disableAutoFetch: true,
      disableStream: true,
      wasmUrl: env.assetsUrl,
      cMapUrl: `${env.assetsUrl}cmaps/`,
      standardFontDataUrl: `${env.assetsUrl}standard_fonts/`,
      ...(worker && { worker: lib.PDFWorker.create({ port: worker }) }),
      ...(env.mobile && { canvasMaxAreaInBytes: MOBILE_IMAGE_BYTES, useWorkerFetch: false }),
      ...workerOnlyOptions(),
    });
    try {
      return new PdfSource(lib, task, worker, await task.promise);
    } catch (error) {
      worker?.terminate();
      throw error;
    }
  }

  async close(): Promise<void> {
    await this.task.destroy();
    this.worker?.terminate();
  }

  get pageCount() {
    return this.pdf.numPages;
  }

  /** Read the outline and every link, so that each page knows its targets. */
  async readLinks(onPage: (page: number) => void): Promise<{ outlineDepth: number }> {
    const ids = new Map<string, string | null>();
    /** The anchor id for a destination, or null when it leads nowhere. */
    const anchor = async (dest: unknown): Promise<string | null> => {
      if (!dest) return null;
      const key = typeof dest === 'string' ? dest : JSON.stringify(dest);
      if (ids.has(key)) return ids.get(key)!;
      const place = await this.#resolve(dest);
      const id = place && `d${ids.size + 1}`;
      ids.set(key, id);
      if (place && id) this.#add(this.#targets, place.page, { id, top: place.top });
      return id;
    };

    let outlineDepth = 0;
    let count = 0;
    const visit = async (nodes: OutlineNode[], level: number): Promise<void> => {
      for (const node of nodes) {
        const place = node.dest ? await this.#resolve(node.dest) : null;
        const title = node.title.replace(/\s+/g, ' ').trim();
        if (place && title) {
          outlineDepth = Math.max(outlineDepth, level);
          this.#add(this.#outline, place.page, { id: `o${++count}`, title, level, top: place.top });
        }
        await visit(node.items as OutlineNode[], level + 1);
      }
    };
    await visit(((await this.pdf.getOutline()) ?? []) as OutlineNode[], 1);

    for (let index = 0; index < this.pageCount; index++) {
      const page = await this.pdf.getPage(index + 1);
      for (const annotation of await page.getAnnotations()) {
        if (annotation.subtype !== 'Link') continue;
        const id = annotation.url ? null : await anchor(annotation.dest);
        const href: string | null = annotation.url ?? (id && `#${id}`);
        if (href) this.#add(this.#links, index, { rect: annotation.rect as number[], href });
      }
      onPage(index);
    }
    return { outlineDepth };
  }

  #add<T>(map: Map<number, T[]>, page: number, value: T) {
    const list = map.get(page);
    if (list) list.push(value);
    else map.set(page, [value]);
  }

  async #resolve(dest: unknown): Promise<{ page: number; top: number | null } | null> {
    try {
      const explicit = typeof dest === 'string' ? await this.pdf.getDestination(dest) : dest;
      if (!Array.isArray(explicit)) return null;
      const [ref, kind, ...rest] = explicit;
      const page = typeof ref === 'number' ? ref : await this.pdf.getPageIndex(ref);
      const name = (kind as { name?: string } | undefined)?.name;
      const top = name === 'XYZ' ? rest[1] : name === 'FitH' || name === 'FitBH' ? rest[0] : null;
      return { page, top: typeof top === 'number' ? top : null };
    } catch {
      return null; // A broken link stays plain text.
    }
  }

  /** How much text a page has; cheaper than reading it in full. */
  async countText(index: number): Promise<{ text: string }> {
    const page = await this.pdf.getPage(index + 1);
    const { items } = await page.getTextContent({ includeMarkedContent: true });
    page.cleanup();
    return {
      text: spellItems(items as ContentItem[])
        .map((i) => i.str)
        .join(' '),
    };
  }

  async readPage(index: number): Promise<PageContent> {
    const page = await this.pdf.getPage(index + 1);
    const viewport = page.getViewport({ scale: 1 });
    const { width, height, transform } = viewport;
    // The operator list also loads the fonts, whose names say bold or italic.
    const operators = await page.getOperatorList();
    const content = await page.getTextContent({ includeMarkedContent: true });

    const box = ([x0, y0, x1, y1]: number[]): Rect => {
      const [ax, ay] = viewport.convertToViewportPoint(x0!, y0!) as [number, number];
      const [bx, by] = viewport.convertToViewportPoint(x1!, y1!) as [number, number];
      return {
        x0: Math.min(ax, bx),
        y0: Math.min(ay, by),
        x1: Math.max(ax, bx),
        y1: Math.max(ay, by),
      };
    };
    const links: LinkArea[] = (this.#links.get(index) ?? []).map(({ rect, href }) => ({
      ...box(rect),
      href,
    }));
    const heightOf = (top: number | null) =>
      top === null ? 0 : (viewport.convertToViewportPoint(0, top) as [number, number])[1];

    const fonts = new Map<string, { name: string } & ReturnType<typeof fontTraits>>();
    const fontOf = (id: string) => {
      let font = fonts.get(id);
      if (!font) {
        const loaded = page.commonObjs.has(id)
          ? (page.commonObjs.get(id) as { name?: string } | null)
          : null;
        const name = loaded?.name ?? '';
        const traits = fontTraits(name);
        const mono = traits.mono || content.styles[id]?.fontFamily === 'monospace';
        font = { name: name.replace(/^[A-Z]{6}\+/, ''), ...traits, mono };
        fonts.set(id, font);
      }
      return font;
    };

    const runs: Run[] = [];
    let previous: Run | undefined;
    // The spelling given for a formula is its source code, as LaTeX has it.
    const items = spellItems(content.items as ContentItem[], (i) => fontOf(i.fontName).math);
    const drawnOrder = isDrawnOrder(items.map((i) => i.str).join(''));
    for (const item of items) {
      if (!item.str) continue;
      const [a, b, c, d, x, y] = this.lib.Util.transform(transform, item.transform) as number[];
      // Text turned on its side is a label in a figure or a stamp in a margin.
      if (Math.abs(b!) > Math.abs(a!) * 0.05) continue;
      const { name, ...traits } = fontOf(item.fontName);
      const run: Run = {
        text: drawnOrder ? toTypedOrder(item.str) : item.str,
        x: x!,
        y: y!,
        width: item.width,
        size: Math.round(Math.hypot(c!, d!) * 10) / 10,
        font: name,
        ...traits,
      };
      // Some programs fake bold by printing the same words twice.
      if (
        previous?.text === run.text &&
        run.text.trim() &&
        Math.abs(previous.x - run.x) < 1 &&
        Math.abs(previous.y - run.y) < 1
      ) {
        continue;
      }
      previous = run;
      runs.push(run);
    }

    return {
      index,
      width,
      height,
      runs: fitBlanks(runs).flatMap((run) => splitRunByLinks(run, links)),
      ...extractGraphics(
        operators.fnArray,
        operators.argsArray,
        this.lib.OPS as unknown as Record<string, number>,
        transform,
        width,
        height,
      ),
      inks: extractInks(
        operators.fnArray,
        operators.argsArray,
        this.lib.OPS as unknown as Record<string, number>,
        transform,
        (id) => {
          const font = page.commonObjs.has(id)
            ? (page.commonObjs.get(id) as { fontMatrix?: number[] } | null)
            : null;
          return font?.fontMatrix?.[0] || 0.001;
        },
      ),
      dests: (this.#targets.get(index) ?? []).map(({ id, top }) => ({ id, y: heightOf(top) })),
      outline: (this.#outline.get(index) ?? []).map(
        ({ top, ...entry }): OutlineEntry => ({ ...entry, y: heightOf(top) }),
      ),
    };
  }

  /** Draw part of a page. Photos become JPEG. Drawings stay crisp as lossless
   *  WebP, or as the larger PNG where the browser can't write WebP. */
  async render(index: number, region: Rect, photo: boolean): Promise<Blob> {
    const page = await this.pdf.getPage(index + 1);
    const { width: pageWidth, height: pageHeight } = page.getViewport({ scale: 1 });
    const area = intersect(grow(region, 2), { x0: 0, y0: 0, x1: pageWidth, y1: pageHeight });
    const [w, h] = [area.x1 - area.x0, area.y1 - area.y0];
    const limit = Math.min(MAX_SIDE / Math.max(w, h), Math.sqrt(MAX_PIXELS / (w * h)));
    const scale = !photo && limit >= DETAIL_SCALE ? DETAIL_SCALE : Math.min(FIGURE_SCALE, limit);
    const viewport = page.getViewport({
      scale,
      offsetX: -area.x0 * scale,
      offsetY: -area.y0 * scale,
    });
    const canvas = createCanvas(Math.ceil(w * scale), Math.ceil(h * scale));
    try {
      await page.render({
        canvas: canvas as HTMLCanvasElement,
        canvasContext: canvas.getContext('2d') as CanvasRenderingContext2D,
        viewport,
        background: '#ffffff',
        annotationMode: this.lib.AnnotationMode.DISABLE,
      }).promise;
      return await toBlob(canvas, photo ? 'image/jpeg' : 'image/webp');
    } finally {
      canvas.width = 0;
      canvas.height = 0;
    }
  }

  /** Free what a page holds; every so often also the fonts of pages past. */
  async release(index: number): Promise<void> {
    const page = await this.pdf.getPage(index + 1);
    page.cleanup();
    if (index % 32 === 31) await this.pdf.cleanup();
  }
}
