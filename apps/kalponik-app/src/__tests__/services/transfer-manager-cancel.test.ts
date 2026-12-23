// @vitest-environment happy-dom
import { beforeEach, expect, test, vi } from 'vitest';
import type { Book } from '@/types/book';
import type { AppService } from '@/types/system';
import type { SystemSettings } from '@/types/settings';
import { useSettingsStore } from '@/store/settingsStore';
import { useTransferStore } from '@/store/transferStore';

vi.mock('@/utils/event', () => ({ eventDispatcher: { dispatch: vi.fn() } }));

const isAlreadyOnline = vi.hoisted(() => vi.fn(async (_hash: string) => false));
vi.mock('@/store/publicShelfStore', () => ({ isAlreadyOnline }));

import { transferManager } from '@/services/transferManager';
import { eventDispatcher } from '@/utils/event';

const deleteUploadedBookFiles = vi.fn(async () => {});
const deleteBook = vi.fn(async () => {});
const updateBook = vi.fn(async () => {});
let library: Book[] = [];

// Runs until it is cancelled, as a large file does.
const uploadBook = vi.fn(
  (_book: Book, _onProgress: unknown, signal: AbortSignal) =>
    new Promise<void>((_, reject) => signal.addEventListener('abort', () => reject(signal.reason))),
);

const makeBook = (overrides: Partial<Book> = {}): Book => ({
  hash: 'h',
  format: 'PDF',
  title: 'Big book',
  author: '',
  createdAt: 1,
  updatedAt: 1,
  ...overrides,
});

const startUpload = async (book: Book) => {
  library = [book];
  const id = transferManager.queueUpload(book)!;
  await vi.waitFor(() => expect(uploadBook).toHaveBeenCalled());
  return id;
};

beforeEach(async () => {
  vi.clearAllMocks();
  useTransferStore.setState({ transfers: {}, isQueuePaused: false, activeCount: 0 });
  useSettingsStore.setState({ settings: { version: 1 } as unknown as SystemSettings });
  await transferManager.initialize(
    { uploadBook, deleteBook, deleteUploadedBookFiles } as unknown as AppService,
    () => library,
    updateBook,
    (key: string) => key,
  );
});

test('cancelling stops the upload, cleans up and leaves the book unmarked', async () => {
  const book = makeBook();
  const id = await startUpload(book);
  transferManager.cancelTransfer(id);

  await vi.waitFor(() => expect(deleteUploadedBookFiles).toHaveBeenCalledWith(book));
  expect(book.uploadedAt).toBeUndefined();
  expect(updateBook).not.toHaveBeenCalled();
  expect(useTransferStore.getState().transfers[id]!.status).toBe('cancelled');
});

test('cancelling a repeated upload keeps the copy already in the cloud', async () => {
  const id = await startUpload(makeBook({ uploadedAt: 5 }));
  transferManager.cancelTransfer(id);

  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(deleteUploadedBookFiles).not.toHaveBeenCalled();
});

test('removing a book from the cloud stops its running upload first', async () => {
  const book = makeBook();
  const id = await startUpload(book);
  transferManager.queueDelete(book);

  expect(useTransferStore.getState().transfers[id]!.status).toBe('cancelled');
  await vi.waitFor(() => expect(deleteBook).toHaveBeenCalledWith(book, 'cloud'));
});

test('a book over the size limit is not retried, and the reader is told it stays here', async () => {
  uploadBook.mockImplementationOnce(async () => {
    throw new Error('File too large');
  });
  const book = makeBook();
  const id = await startUpload(book);

  await vi.waitFor(() => expect(useTransferStore.getState().transfers[id]!.status).toBe('failed'));
  expect(uploadBook).toHaveBeenCalledTimes(1);
  expect(eventDispatcher.dispatch).toHaveBeenCalledWith(
    'toast',
    expect.objectContaining({ type: 'info', message: expect.stringContaining('too big') }),
  );
});

test('a book the online library has is linked to it instead of uploaded', async () => {
  isAlreadyOnline.mockResolvedValueOnce(true);
  const book = makeBook();
  library = [book];
  const id = transferManager.queueUpload(book)!;

  await vi.waitFor(() =>
    expect(useTransferStore.getState().transfers[id]!.status).toBe('completed'),
  );
  expect(uploadBook).not.toHaveBeenCalled();
  expect(book).toMatchObject({ shelf: 'public', ownFile: true });
  expect(updateBook).toHaveBeenCalledWith(book);
  expect(eventDispatcher.dispatch).toHaveBeenCalledWith(
    'toast',
    expect.objectContaining({ message: expect.stringContaining('Already in the online library') }),
  );
});
