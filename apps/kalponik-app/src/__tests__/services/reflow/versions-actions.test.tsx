// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { Book } from '@/types/book';
import type { PublicBook } from '@/services/publicShelfClient';
import type { EnvConfigType } from '@/services/environment';

// What the user does to a book with an original and a reflowed version reaches
// the right rows: opening, editing, sharing.

const appService = vi.hoisted(() => ({
  saveLibraryBooks: vi.fn(async () => {}),
  computeCoverHash: vi.fn(async () => null),
}));
const envConfig = vi.hoisted(() => ({ getAppService: async () => appService }));
const client = vi.hoisted(() => ({
  fetchPublicShelf: vi.fn(async () => ({ books: [], isAdmin: false })),
  sharePublicBook: vi.fn(async (_hash: string) => ({ alreadyPublic: false })),
  unsharePublicBook: vi.fn(async (_hash: string) => ({ returnedToSharer: true })),
}));
vi.mock('@/context/EnvContext', () => ({ useEnv: () => ({ envConfig, appService }) }));
vi.mock('@/hooks/useTranslation', () => ({ useTranslation: () => (text: string) => text }));
vi.mock('@/services/publicShelfClient', () => client);

const { useLibraryStore } = await import('@/store/libraryStore');
const { addPublicBookToLibrary, usePublicShelfStore } = await import('@/store/publicShelfStore');
const { markVersionOpened } = await import('@/services/reflow/openVersion');
const { saveBookMetadataEdit } = await import('@/services/bookMetadataEdit');
const { collapseBookVersions, reflowIdentifier } = await import('@/services/reflow/bookVersions');
const { eventDispatcher } = await import('@/utils/event');
const { default: PublicShelfAlert } = await import('@/app/library/components/PublicShelfAlert');

const env = envConfig as unknown as EnvConfigType;
const PDF = 'a'.repeat(32);
const EPUB = 'b'.repeat(32);
const OTHER = 'c'.repeat(32);
const pdf: Book = {
  hash: PDF,
  format: 'PDF',
  title: 'Agents',
  author: 'A',
  createdAt: 1000,
  updatedAt: 1000,
  uploadedAt: 1000,
};
const epub: Book = {
  ...pdf,
  hash: EPUB,
  format: 'EPUB',
  createdAt: 2000,
  updatedAt: 2000,
  metadata: {
    title: 'Agents',
    author: 'A',
    language: 'en',
    identifier: reflowIdentifier(PDF),
    reflowOf: PDF,
  },
};
const other: Book = { ...pdf, hash: OTHER, title: 'Other' };
const row = (hash: string) => useLibraryStore.getState().getBookByHash(hash)!;
const shown = () => collapseBookVersions(useLibraryStore.getState().library).map((b) => b.hash);

beforeEach(() => {
  vi.clearAllMocks();
  useLibraryStore.getState().setLibrary([{ ...pdf }, { ...epub }, { ...other }]);
  usePublicShelfStore.setState({ books: [] });
});
afterEach(cleanup);

describe('markVersionOpened', () => {
  it('makes the opened version the one shown, without marking the book as changed', async () => {
    expect(shown()).toEqual([EPUB, OTHER]);
    await markVersionOpened(env, PDF);
    expect(shown()).toEqual([PDF, OTHER]);
    expect(row(PDF).updatedAt).toBe(1000);
    await markVersionOpened(env, EPUB);
    expect(shown()).toEqual([EPUB, OTHER]);
  });

  it('writes nothing for a book with one version, or when nothing changes', async () => {
    await markVersionOpened(env, OTHER);
    expect(appService.saveLibraryBooks).not.toHaveBeenCalled();
    await markVersionOpened(env, PDF);
    const before = row(PDF);
    await markVersionOpened(env, PDF);
    expect(row(PDF)).toBe(before);
  });
});

describe('editing the details of one version', () => {
  it('renames both and keeps what links them', async () => {
    const metadata = { ...epub.metadata!, title: 'Renamed' };
    await saveBookMetadataEdit(env, row(EPUB), metadata, ['tag'], false);
    for (const hash of [PDF, EPUB]) {
      expect(row(hash).title).toBe('Renamed');
      expect(row(hash).tags).toEqual(['tag']);
    }
    expect(row(PDF).metadata?.reflowOf).toBeUndefined();
    expect(row(EPUB).metadata?.reflowOf).toBe(PDF);
    expect(row(OTHER).title).toBe('Other');
  });
});

describe('the public shelf', () => {
  const publicEntry = (book: Book, extra: Partial<PublicBook> = {}) =>
    ({ ...book, readers: 1, sharedByMe: true, canRemove: true, ...extra }) as PublicBook;
  const upload = vi.fn(async () => true);
  const confirm = async (event: string, book: Book, label: string) => {
    render(<PublicShelfAlert handleBookUpload={upload} />);
    await act(async () => {
      await eventDispatcher.dispatch(event, { book });
    });
    fireEvent.click(screen.getByText(label));
  };

  it('shares both versions, and says so', async () => {
    render(<PublicShelfAlert handleBookUpload={upload} />);
    await act(async () => {
      await eventDispatcher.dispatch('public-shelf-share', { book: row(EPUB) });
    });
    expect(screen.getByText(/original PDF and its reflowed version are both shared/)).toBeTruthy();
    fireEvent.click(screen.getByText('Share'));
    await waitFor(() => expect(row(PDF).shelf).toBe('public'));
    expect(row(EPUB).shelf).toBe('public');
    expect(client.sharePublicBook.mock.calls.map(([hash]) => hash)).toEqual([EPUB, PDF]);
  });

  it('shares only a book that has one version', async () => {
    await confirm('public-shelf-share', row(OTHER), 'Share');
    await waitFor(() => expect(row(OTHER).shelf).toBe('public'));
    expect(client.sharePublicBook).toHaveBeenCalledTimes(1);
  });

  it('takes both off, but not a version someone else shared', async () => {
    usePublicShelfStore.setState({ books: [publicEntry(pdf), publicEntry(epub)] });
    await confirm('public-shelf-unshare', row(PDF), 'Take it off');
    await waitFor(() => expect(client.unsharePublicBook).toHaveBeenCalledTimes(2));
    cleanup();
    client.unsharePublicBook.mockClear();
    usePublicShelfStore.setState({
      books: [publicEntry(pdf, { canRemove: false, sharedByMe: false }), publicEntry(epub)],
    });
    await confirm('public-shelf-unshare', row(EPUB), 'Take it off');
    await waitFor(() => expect(client.unsharePublicBook).toHaveBeenCalled());
    expect(client.unsharePublicBook.mock.calls.map(([hash]) => hash)).toEqual([EPUB]);
  });

  it('brings the other version along when a public book is opened', async () => {
    useLibraryStore.getState().setLibrary([]);
    usePublicShelfStore.setState({ books: [publicEntry(pdf), publicEntry(epub)] });
    const added = await addPublicBookToLibrary(env, { ...epub, shelf: 'public' });
    expect(added.hash).toBe(EPUB);
    expect(row(PDF)?.deletedAt).toBeNull();
    expect(shown()).toHaveLength(1);
  });
});
