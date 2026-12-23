import type { Book } from '@/types/book';
import type { PublicBook } from '@/services/publicShelfClient';
import { isOnlineOnly } from '@/utils/book';
import { DEFAULT_BOOKSHELF_ID } from '@/services/bookshelves/definitions';

// Kalponik: the library's three sections are Currently reading, My books
// (on this device) and Available online (built-in shelves `recent`, `default` and `public`). This file
// holds the rules that feed them, kept free of React so they can be tested.

/** The filter chips under the library header. */
export type FinishedFilter = 'all' | 'hide' | 'only';
export const FINISHED_FILTERS: FinishedFilter[] = ['all', 'hide', 'only'];

export const isFinishedFilter = (value: unknown): value is FinishedFilter =>
  FINISHED_FILTERS.includes(value as FinishedFilter);

export const applyFinishedFilter = (books: Book[], filter: FinishedFilter | undefined): Book[] => {
  if (filter === 'hide') return books.filter((b) => b.readingStatus !== 'finished');
  if (filter === 'only') return books.filter((b) => b.readingStatus === 'finished');
  return books;
};

/** A public book not yet in your library: shown under Available online. */
export const publicBookStub = (book: PublicBook): Book => {
  const sharedAt = Date.parse(book.sharedAt) || 0;
  return {
    hash: book.hash,
    format: book.format as Book['format'],
    title: book.title,
    author: book.author ?? '',
    metadata: (book.metadata ?? undefined) as Book['metadata'],
    shelf: 'public',
    coverImageUrl: book.coverUrl,
    createdAt: sharedAt,
    updatedAt: sharedAt,
    uploadedAt: sharedAt,
    downloadedAt: null,
    coverDownloadedAt: null,
  };
};

/** A public book whose file this device had before it met the shared copy. */
export const hasOwnFile = (book: Book) => !!book.ownFile && !!book.downloadedAt;

/**
 * The books the library page shows: your library, with public books you
 * haven't opened yet added from the public list. A public book in your
 * library that is no longer on the shelf (taken off) is hidden; your progress
 * and notes stay, and it comes back if someone shares it again. Until the
 * list has loaded once (never online), nothing is hidden. A book whose file you
 * added yourself is never hidden: you don't need the shared copy to read it.
 */
export const mergePublicShelf = (
  library: Book[],
  publicBooks: PublicBook[],
  publicLoaded: boolean,
): Book[] => {
  const onShelf = new Set(publicBooks.map((b) => b.hash));
  const inLibrary = new Set<string>();
  const books: Book[] = [];
  for (const book of library) {
    if (!book.deletedAt) inLibrary.add(book.hash);
    if (book.shelf === 'public' && publicLoaded && !onShelf.has(book.hash) && !hasOwnFile(book)) {
      continue;
    }
    books.push(book);
  }
  for (const book of publicBooks) {
    if (!inLibrary.has(book.hash)) books.push(publicBookStub(book));
  }
  return books;
};

/** Search keeps the sections: matches on this device first, then online ones. */
export const splitSearchResults = (books: Book[]) => ({
  mine: books.filter((b) => !isOnlineOnly(b)),
  publicBooks: books.filter(isOnlineOnly),
});

/** The section that takes the import tile: My books, where imports land, else the last one. */
export const importSectionIndex = (sections: { definition: { id: string } }[]): number => {
  const mine = sections.findIndex((s) => s.definition.id === DEFAULT_BOOKSHELF_ID);
  return mine < 0 ? sections.length - 1 : mine;
};
