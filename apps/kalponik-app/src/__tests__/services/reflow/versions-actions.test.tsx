// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { Book } from '@/types/book';
import type { PublicBook } from '@/services/publicShelfClient';
import type { EnvConfigType } from '@/services/environment';

// A PDF and the reflowed book made from it are two books: what the user does to
// one never touches the other.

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
const { addPublicBookToLibrary, reclaimOwnBooks, usePublicShelfStore } = await import(
  '@/store/publicShelfStore'
);
const { saveBookMetadataEdit } = await import('@/services/bookMetadataEdit');
const { reflowIdentifier } = await import('@/services/reflow/bookVersions');
const { eventDispatcher } = await import('@/utils/event');
const { transformBookToDB } = await import('@/utils/transform');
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

beforeEach(() => {
  vi.clearAllMocks();
  useLibraryStore.getState().setLibrary([{ ...pdf }, { ...epub }, { ...other }]);
  usePublicShelfStore.setState({ books: [] });
});
afterEach(cleanup);

describe('editing the details of one', () => {
  it('leaves the other as it is and keeps what links them', async () => {
    const metadata = { ...epub.metadata!, title: 'Renamed' };
    await saveBookMetadataEdit(env, row(EPUB), metadata, ['tag'], false);
    expect(row(EPUB)).toMatchObject({ title: 'Renamed', tags: ['tag'] });
    expect(row(PDF)).toEqual(pdf);
    expect(row(EPUB).metadata?.reflowOf).toBe(PDF);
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

  it('shares only the book asked for', async () => {
    await confirm('public-shelf-share', row(EPUB), 'Share');
    await waitFor(() => expect(row(EPUB).shelf).toBe('public'));
    expect(row(PDF).shelf).toBeUndefined();
    expect(client.sharePublicBook.mock.calls.map(([hash]) => hash)).toEqual([EPUB]);
  });

  it('takes only the book asked for off', async () => {
    usePublicShelfStore.setState({ books: [publicEntry(pdf), publicEntry(epub)] });
    await confirm('public-shelf-unshare', row(PDF), 'Take it off');
    await waitFor(() => expect(client.unsharePublicBook).toHaveBeenCalled());
    expect(client.unsharePublicBook.mock.calls.map(([hash]) => hash)).toEqual([PDF]);
  });

  it('adds only the public book that is opened', async () => {
    useLibraryStore.getState().setLibrary([]);
    usePublicShelfStore.setState({ books: [publicEntry(pdf), publicEntry(epub)] });
    const added = await addPublicBookToLibrary(env, { ...epub, shelf: 'public' });
    expect(added.hash).toBe(EPUB);
    expect(row(PDF)).toBeUndefined();
  });

  it('gives a book back to whoever added its file when the shared copy goes', async () => {
    const own: Book = { ...pdf, shelf: 'public', ownFile: true, downloadedAt: 1 };
    const borrowed: Book = { ...other, shelf: 'public', downloadedAt: 1 };
    useLibraryStore.getState().setLibrary([own, borrowed]);
    usePublicShelfStore.setState({ books: [], loaded: true });
    await reclaimOwnBooks(env);

    expect(row(PDF)).toMatchObject({ shelf: null, uploadedAt: null });
    // An absent shelf would leave the server's row public.
    expect(transformBookToDB(row(PDF), 'u')).toHaveProperty('shelf', null);
    expect(row(OTHER).shelf).toBe('public');
  });
});
