import type { Book } from '@/types/book';
import type { AppService } from '@/types/system';
import type { EnvConfigType } from '@/services/environment';
import { useLibraryStore } from '@/store/libraryStore';
import { useReaderStore } from '@/store/readerStore';
import { useBookDataStore } from '@/store/bookDataStore';
import { useSettingsStore } from '@/store/settingsStore';
import {
  isConversionRunning,
  type PdfConversionFailure,
  usePdfConversionStore,
} from '@/store/pdfConversionStore';
import { buildBookLookupIndex } from '@/services/bookService';
import { ingestFile, queueImportUpload } from '@/services/ingestService';
import { convertPdfToEpubWithWorker } from '@/services/send/conversion/pdf/pdfConversionWorker';
import { ConversionError } from '@/services/send/conversion/types';
import { findBookVersions, linkReflowedVersion } from './bookVersions';

export interface PdfConversionDeps {
  envConfig: EnvConfigType;
  isLoggedIn: boolean;
  /** Fetches the PDF if this device lacks it; false when it can't be had. */
  ensureAvailable: (book: Book) => Promise<boolean>;
  convert?: typeof convertPdfToEpubWithWorker;
}

class UnavailableError extends Error {}

let controller: AbortController | null = null;

/** Stops the running conversion. Nothing has reached the library by then. */
export const cancelPdfConversion = () => controller?.abort();

/** Replacing a book's file under an open reader would lose what it saves next. */
const untilClosed = (hash: string, signal: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    const isOpen = () =>
      Object.keys(useReaderStore.getState().viewStates).some((key) => key.startsWith(hash));
    if (!isOpen()) {
      resolve();
      return;
    }
    const settle = (done: () => void) => {
      unsubscribe();
      signal.removeEventListener('abort', onAbort);
      done();
    };
    const onAbort = () => settle(() => reject(signal.reason));
    const unsubscribe = useReaderStore.subscribe(() => {
      if (!isOpen()) settle(resolve);
    });
    signal.addEventListener('abort', onAbort);
  });

/** A cover the user chose for the PDF is the book's cover, so both versions get it. */
const copyChosenCover = async (appService: AppService, original: Book, reflowed: Book) => {
  if (!original.coverUpdatedAt) return;
  try {
    const url = await appService.generateCoverImageUrl(original);
    if (!url) return;
    await appService.updateCoverImage(reflowed, url);
    reflowed.coverHash = await appService.computeCoverHash(reflowed);
    reflowed.coverUpdatedAt = Date.now();
    reflowed.coverImageUrl = await appService.generateCoverImageUrl(reflowed);
  } catch (error) {
    console.warn('Failed to copy the cover to the reflowed version:', error);
  }
};

const convertBook = async (book: Book, deps: PdfConversionDeps, signal: AbortSignal) => {
  const { envConfig, isLoggedIn, ensureAvailable, convert = convertPdfToEpubWithWorker } = deps;
  const { updateJob } = usePdfConversionStore.getState();
  const appService = await envConfig.getAppService();
  const getOriginal = () => {
    const row = useLibraryStore.getState().getBookByHash(book.hash);
    return row && !row.deletedAt ? row : undefined;
  };

  if (!(await ensureAvailable(getOriginal() ?? book))) throw new UnavailableError();
  signal.throwIfAborted();
  const source = getOriginal();
  if (!source) throw new UnavailableError();

  let pdf: File;
  try {
    const { file } = await appService.loadBookContent(source);
    // A native or remote file reads on demand, which doesn't survive the trip
    // to the worker. The name becomes the title of a PDF that has none, and
    // the import knows a new conversion of a book by its title.
    const name = source.originalFilename || `${source.title}.pdf`;
    pdf = new File([await file.arrayBuffer()], name, { type: 'application/pdf' });
  } catch (error) {
    console.warn('Failed to read the PDF to convert:', error);
    throw new UnavailableError();
  }
  signal.throwIfAborted();

  updateJob({ status: 'converting' });
  const converted = await convert(pdf, { signal, onProgress: (progress) => updateJob(progress) });
  signal.throwIfAborted();

  const previous = findBookVersions(useLibraryStore.getState().library, book)?.reflowed;
  if (previous) {
    await untilClosed(previous.hash, signal);
    useBookDataStore.getState().clearBookData(previous.hash);
  }
  // Deleted while it was being converted: there is no book to add a version to.
  if (!getOriginal()) throw new DOMException('The PDF was deleted', 'AbortError');

  updateJob({ status: 'saving' });
  const { library, updateBooks } = useLibraryStore.getState();
  const { settings } = useSettingsStore.getState();
  const previousHash = previous?.hash;
  const imported = await ingestFile(
    {
      file: converted.file,
      books: library,
      lookupIndex: buildBookLookupIndex(library, appService.osPlatform),
    },
    // Uploaded below, once it is linked: a peer must not meet it as a stranger.
    { appService, settings, isLoggedIn: false },
  );
  if (!imported) throw new Error('The converted book could not be imported');
  const reflowed = linkReflowedVersion(getOriginal() ?? source, imported);
  // A new file starts out private, even if it replaces one on the public shelf.
  if (previousHash && previousHash !== reflowed.hash) delete reflowed.shelf;
  await copyChosenCover(appService, source, reflowed);
  await updateBooks(envConfig, [reflowed]);
  queueImportUpload(reflowed, { settings, isLoggedIn });
  return { reflowed, lettersLost: converted.lettersLost };
};

const toFailure = (error: unknown): PdfConversionFailure => {
  if (error instanceof UnavailableError) return 'unavailable';
  if (error instanceof ConversionError) {
    if (error.code === 'no_text_layer' || error.code === 'password_required') return error.code;
  }
  return 'parse_failed';
};

/**
 * Converts a PDF of the library to its reflowed version, reporting through
 * `usePdfConversionStore`. Runs one at a time: asking again while it runs
 * brings its progress back into view. The library is only touched once the
 * EPUB is complete, so a cancel, failure or closed app leaves no trace in it.
 */
export const startPdfConversion = async (book: Book, deps: PdfConversionDeps): Promise<void> => {
  const { job, setJob, updateJob } = usePdfConversionStore.getState();
  if (isConversionRunning(job)) {
    updateJob({ hidden: false });
    return;
  }
  const { signal } = (controller = new AbortController());
  setJob({ book, status: 'downloading', page: 0, total: 0, fraction: 0, hidden: false });
  markStarted(book);
  try {
    const { reflowed, lettersLost } = await withLiveLock(() => convertBook(book, deps, signal));
    updateJob({ status: 'done', resultHash: reflowed.hash, lettersLost, hidden: false });
  } catch (error) {
    if (signal.aborted || (error as Error)?.name === 'AbortError') {
      setJob(null);
    } else {
      console.warn('PDF conversion failed:', error);
      updateJob({ status: 'error', failure: toFailure(error), hidden: false });
    }
  } finally {
    controller = null;
    clearStarted();
  }
};

// A closed tab or an app the system stops takes the job with it. The next
// start says so, rather than leaving the user waiting for a book. The lock
// tells a conversion that died from one still running in another window.
type StartedBook = Pick<Book, 'hash' | 'title'>;

const STARTED_KEY = 'kalponik.pdfConversion';
const LOCK = 'kalponik-pdf-conversion';

const markStarted = (book: Book) => {
  try {
    localStorage.setItem(
      STARTED_KEY,
      JSON.stringify({ hash: book.hash, title: book.title } satisfies StartedBook),
    );
  } catch {
    // Storage blocked: only the notice after a restart is lost.
  }
};

const clearStarted = () => {
  try {
    localStorage.removeItem(STARTED_KEY);
  } catch {
    // As above.
  }
};

const withLiveLock = <T>(run: () => Promise<T>): Promise<T> =>
  navigator.locks ? navigator.locks.request(LOCK, { mode: 'shared' }, run) : run();

/** The PDF whose conversion the app was closed on, told once. */
export const takeInterruptedConversion = async (): Promise<StartedBook | null> => {
  try {
    const started = localStorage.getItem(STARTED_KEY);
    if (!started) return null;
    const { held } = navigator.locks ? await navigator.locks.query() : { held: [] };
    if (held?.some((lock) => lock.name === LOCK)) return null;
    clearStarted();
    return JSON.parse(started) as StartedBook;
  } catch {
    return null;
  }
};
