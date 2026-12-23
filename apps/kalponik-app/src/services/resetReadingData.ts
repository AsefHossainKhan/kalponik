import type { Book } from '@/types/book';
import type { EnvConfigType } from '@/services/environment';
import { useLibraryStore } from '@/store/libraryStore';
import { useBookDataStore } from '@/store/bookDataStore';
import { useSettingsStore } from '@/store/settingsStore';
import { purgeCloudBookData } from '@/services/purgeCloudBookData';

export interface ResetReadingDataOptions {
  /** Also deletes highlights, notes and bookmarks. */
  notes: boolean;
  isLoggedIn: boolean;
}

/**
 * Kalponik: starts a book over. Its place and status go, on every device, while
 * the book, its file and its reading settings stay.
 *
 * The cloud goes first: were it to fail after this device was cleared, the next
 * open would pull the old place straight back.
 */
export const resetReadingData = async (
  envConfig: EnvConfigType,
  book: Book,
  { notes, isLoggedIn }: ResetReadingDataOptions,
): Promise<void> => {
  if (isLoggedIn) {
    await purgeCloudBookData(book.hash, undefined, { keepNotes: !notes, keepSettings: true });
  }

  const appService = await envConfig.getAppService();
  const { settings } = useSettingsStore.getState();
  const config = await appService.loadBookConfig(book, settings);
  const now = Date.now();
  await appService.saveBookConfig(
    book,
    {
      ...config,
      progress: undefined,
      location: undefined,
      xpointer: undefined,
      rsvpPosition: undefined,
      // Tombstones, so that a peer's older copy doesn't bring them back.
      booknotes: notes
        ? config.booknotes?.map((note) =>
            note.deletedAt ? note : { ...note, deletedAt: now, updatedAt: now },
          )
        : config.booknotes,
      updatedAt: now,
    },
    settings,
  );
  // An earlier read left a copy in memory, which the next open would use.
  useBookDataStore.getState().clearBookData(book.hash);

  const { getBookByHash, updateBook } = useLibraryStore.getState();
  const current = getBookByHash(book.hash) ?? book;
  await updateBook(envConfig, {
    ...current,
    // null, not undefined, which JSON drops: it clears the synced row too.
    progress: null,
    readingStatus: undefined,
    readingStatusUpdatedAt: now,
    updatedAt: Math.max(now, (current.updatedAt ?? 0) + 1),
  });
};
