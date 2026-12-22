/**
 * A PDF's text layer holds one span per line with a <br> between them, and
 * only a real engine builds it (jsdom has no canvas context). Search must read
 * the end of one line and the start of the next as separate words.
 */
import { describe, expect, it } from 'vitest';

import {
  createLibrarySearchSession,
  resolveSearchResultCfis,
  searchLibraryBooks,
} from '@/services/librarySearchService';
import type { Book, LibrarySearchMatch, SearchMode } from '@/types/book';

const PDF_URL = new URL('../fixtures/data/sample-paper.pdf', import.meta.url).href;

const book: Book = {
  hash: 'paper',
  format: 'PDF',
  title: 'Paper',
  author: '',
  createdAt: 1,
  updatedAt: 1,
  primaryLanguage: 'en',
};

describe('searching a real PDF', () => {
  it('finds phrases and whole words over line ends', async () => {
    const blob = await (await fetch(PDF_URL)).blob();
    const file = new File([blob], 'paper.pdf', { type: 'application/pdf' });
    const service = {
      getBookFileSize: async () => file.size,
      loadBookContent: async () => ({ book, file }),
      resolveNativeBookFilePath: async () => null,
      loadBookNav: async () => null,
      databaseExists: async () => false,
      deleteDatabase: async () => {},
      openDatabase: async () => {
        throw new Error('no index in this test');
      },
    } as unknown as Parameters<typeof createLibrarySearchSession>[0];
    const session = createLibrarySearchSession(service);

    const search = async (query: string, mode: SearchMode) => {
      const matches: LibrarySearchMatch[] = [];
      for await (const event of searchLibraryBooks(service, [book], query, {
        config: { mode },
        session,
      })) {
        if (event.type === 'book-error') throw new Error(event.error);
        if (event.type === 'result') matches.push(...event.result.subitems);
      }
      return matches;
    };

    // "... of the left- hand column / of text, about 0.5 inch ..."
    for (const mode of ['contains', 'whole-words'] as const) {
      const [match] = await search('column of text', mode);
      expect(match?.excerpt.match).toBe('column of text');
      const [resolved] = await resolveSearchResultCfis(session, book, [match!.locator]);
      expect(resolved?.cfi).toMatch(/,.*,/);
    }
    await session.close();
  }, 30_000);
});
