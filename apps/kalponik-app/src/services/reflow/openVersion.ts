import type { EnvConfigType } from '@/services/environment';
import { useLibraryStore } from '@/store/libraryStore';
import { findBookVersions, getCurrentVersion } from './bookVersions';

/**
 * Remembers that this version of a book is the one to show and open next. Not
 * an edit, so `updatedAt` stays: the choice is this device's own, and must
 * neither sync nor reorder the shelf.
 */
export const markVersionOpened = async (envConfig: EnvConfigType, hash: string): Promise<void> => {
  const { library, updateBook } = useLibraryStore.getState();
  const versions = findBookVersions(library, { hash });
  if (!versions) return;
  const { original, reflowed } = versions;
  const [book, other] = hash === original.hash ? [original, reflowed] : [reflowed, original];
  if (book.versionOpenedAt && getCurrentVersion(versions) === book) return;
  const versionOpenedAt = Math.max(Date.now(), (other.versionOpenedAt ?? 0) + 1);
  await updateBook(envConfig, { ...book, versionOpenedAt });
};
