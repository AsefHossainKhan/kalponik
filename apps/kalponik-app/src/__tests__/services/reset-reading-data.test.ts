// @vitest-environment happy-dom
import { beforeEach, expect, it, vi } from 'vitest';
import type { Book, BookConfig } from '@/types/book';
import type { EnvConfigType } from '@/services/environment';

const purge = vi.hoisted(() => vi.fn(async (..._args: unknown[]) => {}));
vi.mock('@/services/purgeCloudBookData', () => ({ purgeCloudBookData: purge }));

import { resetReadingData } from '@/services/resetReadingData';
import { useLibraryStore } from '@/store/libraryStore';
import { transformBookToDB } from '@/utils/transform';

const note = { id: 'n', type: 'annotation', cfi: 'x', note: '', createdAt: 1, updatedAt: 1 };
const config = {
  progress: [5, 10],
  location: 'cfi',
  xpointer: 'xp',
  viewSettings: { zoomLevel: 120 },
  booknotes: [note],
  updatedAt: 1,
} as unknown as BookConfig;
const saveBookConfig = vi.fn(async (_book: Book, _config: BookConfig) => {});
const appService = {
  loadBookConfig: vi.fn(async () => ({ ...config })),
  saveBookConfig,
  saveLibraryBooks: vi.fn(async () => {}),
};
const env = { getAppService: async () => appService } as unknown as EnvConfigType;
const book: Book = {
  hash: 'h',
  format: 'EPUB',
  title: 'T',
  author: '',
  createdAt: 1,
  updatedAt: 1,
  uploadedAt: 1,
  downloadedAt: 1,
  progress: [5, 10],
  readingStatus: 'finished',
};
const row = () => useLibraryStore.getState().getBookByHash('h')!;

beforeEach(() => {
  vi.clearAllMocks();
  useLibraryStore.getState().setLibrary([{ ...book }]);
});

it('clears the place and status everywhere, and keeps the book, settings and notes', async () => {
  await resetReadingData(env, book, { notes: false, isLoggedIn: true });

  expect(purge).toHaveBeenCalledWith('h', undefined, { keepNotes: true, keepSettings: true });
  const saved = saveBookConfig.mock.calls[0]![1];
  expect(saved.location).toBeUndefined();
  expect(saved.progress).toBeUndefined();
  expect(saved.viewSettings).toEqual({ zoomLevel: 120 });
  expect(saved.booknotes).toEqual([note]);
  expect(row()).toMatchObject({ uploadedAt: 1, downloadedAt: 1, progress: null });
  expect(row().deletedAt).toBeFalsy();
  expect(row().readingStatus).toBeUndefined();
  // Sent as null: an omitted column would keep the old place on the server.
  expect(transformBookToDB(row(), 'u').progress).toBeNull();
});

it('deletes the notes too when asked, leaving tombstones for other devices', async () => {
  await resetReadingData(env, book, { notes: true, isLoggedIn: false });

  expect(purge).not.toHaveBeenCalled();
  expect(saveBookConfig.mock.calls[0]![1].booknotes![0]!.deletedAt).toBeGreaterThan(1);
});

it('changes nothing here when the cloud could not be cleared', async () => {
  purge.mockRejectedValueOnce(new Error('offline'));
  await expect(resetReadingData(env, book, { notes: true, isLoggedIn: true })).rejects.toThrow();

  expect(saveBookConfig).not.toHaveBeenCalled();
  expect(row().progress).toEqual([5, 10]);
});
