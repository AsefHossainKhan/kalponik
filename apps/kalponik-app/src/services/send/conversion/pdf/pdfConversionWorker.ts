import { configurePDFWorker, isMobileWebView } from '@/libs/document';
import { withBasePath } from '@/utils/basePath';
import { getOSPlatform } from '@/utils/misc';
import { ConversionError, type ConvertedBook } from '../types';
import { convertPdfToEpub, type PdfConversionOptions } from './convertPdf';
import type { PdfWorkerRequest, PdfWorkerResponse } from './pdf-worker-protocol';
import type { PdfEnvironment } from './pdfSource';

/** A page that takes longer than this means the worker is stuck. */
const STALL_MS = 120_000;

const convertInWorker = (
  file: File,
  env: PdfEnvironment,
  { onProgress, signal }: PdfConversionOptions,
): Promise<ConvertedBook> =>
  new Promise((resolve, reject) => {
    const worker = new Worker(
      new URL('../../../../workers/pdf-conversion.worker.ts', import.meta.url),
      {
        type: 'module',
      },
    );
    let timer: ReturnType<typeof setTimeout>;
    const finish = (settle: () => void) => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      worker.terminate();
      settle();
    };
    const fail = (message: string) => finish(() => reject(new Error(message)));
    const onAbort = () => finish(() => reject(signal!.reason));
    const watch = () => {
      clearTimeout(timer);
      timer = setTimeout(() => fail('PDF conversion stalled'), STALL_MS);
    };

    worker.onmessage = ({ data }: MessageEvent<PdfWorkerResponse>) => {
      if (data.type === 'progress') {
        watch();
        onProgress?.(data.progress);
      } else if (data.type === 'success') {
        const { epub, name, title, author, lettersLost } = data;
        finish(() =>
          resolve({
            file: new File([epub], name, { type: epub.type }),
            title,
            author,
            lettersLost,
          }),
        );
      } else if (data.code) {
        const { message, code } = data;
        finish(() => reject(new ConversionError(message, code as ConversionError['code'])));
      } else fail(data.message);
    };
    worker.onerror = (event) => fail(event.message || 'PDF conversion worker failed');
    worker.onmessageerror = () => fail('PDF conversion worker sent an unreadable message');
    signal?.addEventListener('abort', onAbort);
    watch();
    worker.postMessage({ file, env } satisfies PdfWorkerRequest);
  });

/**
 * Convert a PDF to EPUB off the main thread. Falls back to the main thread
 * when workers or off-screen canvases are missing or the worker breaks; a
 * verdict on the PDF itself (such as `no_text_layer`) is final.
 */
export const convertPdfToEpubWithWorker = async (
  file: File,
  options: PdfConversionOptions = {},
): Promise<ConvertedBook> => {
  options.signal?.throwIfAborted();
  const env: PdfEnvironment = {
    workerSrc: await configurePDFWorker(),
    assetsUrl: new URL(withBasePath('/vendor/pdfjs/'), location.href).href,
    mobile: isMobileWebView(),
  };
  // On iOS, PDF.js's worker can't fetch the app's own files, and only a page,
  // not a worker, can fetch them for it (see configurePDFWorker).
  const pageOnly = env.mobile && getOSPlatform() !== 'android';
  if (pageOnly || typeof Worker === 'undefined' || typeof OffscreenCanvas === 'undefined') {
    return convertPdfToEpub(file, env, options);
  }
  try {
    return await convertInWorker(file, env, options);
  } catch (error) {
    if (error instanceof ConversionError || options.signal?.aborted) throw error;
    console.warn('PDF conversion worker failed, falling back to main thread:', error);
    return convertPdfToEpub(file, env, options);
  }
};
