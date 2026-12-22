import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Book } from '@/types/book';
import type { EnvConfigType } from '@/services/environment';
import type { PdfConversionOptions } from '@/services/send/conversion/pdf/convertPdf';
import { ConversionError, type ConvertedBook } from '@/services/send/conversion/types';

const queueUpload = vi.hoisted(() => vi.fn());
vi.mock('@/services/transferManager', () => ({ transferManager: { queueUpload } }));
vi.mock('@/services/sync/cloudSyncProvider', () => ({ isKalponikCloudStorageActive: () => true }));
vi.mock('@/services/send/conversion/pdf/pdfConversionWorker', () => ({
  convertPdfToEpubWithWorker: vi.fn(),
}));

import {
  cancelPdfConversion,
  startPdfConversion,
  takeInterruptedConversion,
} from '@/services/reflow/convertPdfBook';
import { findBookVersions, reflowIdentifier } from '@/services/reflow/bookVersions';
import { useLibraryStore } from '@/store/libraryStore';
import { useReaderStore } from '@/store/readerStore';
import { usePdfConversionStore } from '@/store/pdfConversionStore';

const PDF = 'a'.repeat(32);
const EPUB = 'b'.repeat(32);
const NEWER = 'd'.repeat(32);

const pdf: Book = {
  hash: PDF,
  format: 'PDF',
  title: 'Agents',
  originalFilename: 'agents-en.pdf',
  author: '',
  createdAt: 1,
  updatedAt: 1,
  uploadedAt: 1,
  downloadedAt: 1,
};
const importedEpub = (hash = EPUB): Book => ({
  hash,
  format: 'EPUB',
  title: 'agents-en',
  author: '',
  createdAt: Date.now(),
  updatedAt: Date.now(),
  downloadedAt: 1,
  metadata: {
    title: 'agents-en',
    author: '',
    language: 'en',
    identifier: reflowIdentifier(PDF),
  },
});

const appService = {
  osPlatform: 'linux',
  loadBookContent: vi.fn(),
  importBook: vi.fn(),
  saveLibraryBooks: vi.fn(async () => {}),
  generateCoverImageUrl: vi.fn(async (book: Book) => `blob:${book.hash}`),
  updateCoverImage: vi.fn(async () => {}),
  computeCoverHash: vi.fn(async () => 'cover'),
};
const envConfig = { getAppService: async () => appService } as unknown as EnvConfigType;
const converted = { file: new File(['epub'], 'agents-en.epub'), title: 'agents-en', author: '' };
const convert = vi.fn(
  async (_file: File, _options?: PdfConversionOptions): Promise<ConvertedBook> => converted,
);
const ensureAvailable = vi.fn(async (_book: Book) => true);
const start = (book = pdf) =>
  startPdfConversion(book, { envConfig, isLoggedIn: true, ensureAvailable, convert });
const job = () => usePdfConversionStore.getState().job;
const library = () => useLibraryStore.getState().library;

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  usePdfConversionStore.setState({ job: null });
  useReaderStore.setState({ viewStates: {} });
  useLibraryStore.getState().setLibrary([{ ...pdf }]);
  appService.loadBookContent.mockImplementation(async (book: Book) => ({
    book,
    file: new File(['pdf'], `${book.hash}.pdf`),
  }));
  appService.importBook.mockImplementation(async () => importedEpub());
  convert.mockImplementation(async () => converted);
  ensureAvailable.mockImplementation(async () => true);
});

describe('startPdfConversion', () => {
  it('adds the EPUB as a second version, then uploads it, and keeps the PDF', async () => {
    await start();
    expect(job()).toMatchObject({ status: 'done', resultHash: EPUB });
    const versions = findBookVersions(library(), pdf);
    expect(versions?.original).toMatchObject({ hash: PDF, title: 'Agents', uploadedAt: 1 });
    expect(versions?.reflowed).toMatchObject({ hash: EPUB, title: 'Agents' });
    expect(appService.saveLibraryBooks).toHaveBeenCalled();
    expect(queueUpload).toHaveBeenCalledTimes(1);
    expect(queueUpload.mock.calls[0]![0].metadata.reflowOf).toBe(PDF);
  });

  it('names the file after the original one, so a new conversion is recognised', async () => {
    await start();
    expect(convert.mock.calls[0]![0].name).toBe('agents-en.pdf');
  });

  it('passes on that some letters could not be read', async () => {
    await start();
    expect(job()!.lettersLost).toBeFalsy();
    convert.mockResolvedValue({ ...converted, lettersLost: true });
    await start();
    expect(job()).toMatchObject({ status: 'done', lettersLost: true });
  });

  it('fetches a PDF that is not on this device first', async () => {
    const steps: string[] = [];
    ensureAvailable.mockImplementation(async () => {
      steps.push(job()!.status);
      return true;
    });
    convert.mockImplementation(async () => {
      steps.push(job()!.status);
      return converted;
    });
    await start();
    expect(steps).toEqual(['downloading', 'converting']);
  });

  it.each([
    ['no_text_layer', new ConversionError('scan', 'no_text_layer')],
    ['password_required', new ConversionError('locked', 'password_required')],
    ['parse_failed', new ConversionError('broken', 'parse_failed')],
    ['parse_failed', new Error('boom')],
  ])('reports %s and leaves the library as it was', async (failure, error) => {
    convert.mockRejectedValue(error);
    await start();
    expect(job()).toMatchObject({ status: 'error', failure });
    expect(appService.importBook).not.toHaveBeenCalled();
    expect(library().map((b) => b.hash)).toEqual([PDF]);
  });

  it('reports a PDF that could not be fetched', async () => {
    ensureAvailable.mockResolvedValue(false);
    await start();
    expect(job()).toMatchObject({ status: 'error', failure: 'unavailable' });
    expect(convert).not.toHaveBeenCalled();
  });

  it('leaves nothing behind when cancelled', async () => {
    convert.mockImplementation(async (_file, options) => {
      cancelPdfConversion();
      options!.signal!.throwIfAborted();
      return converted;
    });
    await start();
    expect(job()).toBeNull();
    expect(appService.importBook).not.toHaveBeenCalled();
    expect(await takeInterruptedConversion()).toBeNull();
  });

  it('adds nothing when the book is deleted meanwhile', async () => {
    convert.mockImplementation(async () => {
      useLibraryStore.getState().setLibrary([{ ...pdf, deletedAt: 5 }]);
      return converted;
    });
    await start();
    expect(job()).toBeNull();
    expect(appService.importBook).not.toHaveBeenCalled();
  });

  it('runs one at a time; asking again shows the one that runs', async () => {
    let finish = () => {};
    convert.mockImplementation(() => new Promise((resolve) => (finish = () => resolve(converted))));
    const first = start();
    await vi.waitFor(() => expect(convert).toHaveBeenCalled());
    usePdfConversionStore.getState().updateJob({ hidden: true });
    await start({ ...pdf, hash: NEWER });
    expect(job()).toMatchObject({ hidden: false, book: { hash: PDF } });
    finish();
    await first;
    expect(convert).toHaveBeenCalledTimes(1);
  });

  it('converts again without replacing the file of a book that is open', async () => {
    await start();
    appService.importBook.mockImplementation(async () => importedEpub(NEWER));
    useReaderStore.setState({ viewStates: { [`${EPUB}-x`]: {} } } as never);
    const again = start();
    await vi.waitFor(() => expect(convert).toHaveBeenCalledTimes(2));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(appService.importBook).toHaveBeenCalledTimes(1);
    useReaderStore.setState({ viewStates: {} });
    await again;
    expect(appService.importBook).toHaveBeenCalledTimes(2);
    expect(job()).toMatchObject({ status: 'done', resultHash: NEWER });
  });

  it('gives both versions a cover the user chose', async () => {
    useLibraryStore.getState().setLibrary([{ ...pdf, coverUpdatedAt: 5 }]);
    await start();
    expect(appService.updateCoverImage).toHaveBeenCalledWith(
      expect.objectContaining({ hash: EPUB }),
      `blob:${PDF}`,
    );
  });
});

describe('takeInterruptedConversion', () => {
  it('names the conversion the app was closed on, once', async () => {
    convert.mockImplementation(() => new Promise(() => {}));
    void start();
    await vi.waitFor(() => expect(convert).toHaveBeenCalled());
    // jsdom has no Web Locks, like a restarted app that holds none.
    expect(await takeInterruptedConversion()).toEqual({ hash: PDF, title: 'Agents' });
    expect(await takeInterruptedConversion()).toBeNull();
    cancelPdfConversion();
  });
});
