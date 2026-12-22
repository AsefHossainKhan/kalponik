// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { renderHook, waitFor } from '@testing-library/react';
import type { Book } from '@/types/book';
import type { DBBook } from '@/types/records';

// The link between a PDF and its reflowed EPUB travels in the `books` row's
// metadata, so it needs no column of its own and old clients carry it along.

const appService = vi.hoisted(() => ({
  saveLibraryBooks: vi.fn(async () => {}),
  generateCoverImageUrl: vi.fn(async () => 'blob:cover'),
  downloadBookCovers: vi.fn(async () => {}),
}));
const syncState = vi.hoisted(() => ({
  useSyncInited: true,
  syncedBooks: null as Book[] | null,
  syncBooks: vi.fn(async (_books?: Book[], _op?: string, _since?: number) => 0),
  lastSyncedAtBooks: 1000,
}));
vi.mock('@/context/AuthContext', () => ({ useAuth: () => ({ user: { id: 'user-1' } }) }));
vi.mock('@/context/EnvContext', () => ({ useEnv: () => ({ envConfig: {}, appService }) }));
vi.mock('@/context/SyncContext', () => ({ useSyncContext: () => ({ syncClient: {} }) }));
vi.mock('@/hooks/useTranslation', () => ({ useTranslation: () => (text: string) => text }));
vi.mock('@/hooks/useSync', () => ({ useSync: () => syncState }));
vi.mock('@/services/sync/cloudSyncProvider', () => ({
  isKalponikCloudEnabled: () => true,
  getActiveFileSyncBackends: () => [],
}));
vi.mock('@/services/sync/file/runLibrarySync', () => ({
  runFileLibrarySyncPass: vi.fn(async () => ({ booksSynced: 0 })),
}));

const { useBooksSync } = await import('@/app/library/hooks/useBooksSync');
const { useLibraryStore } = await import('@/store/libraryStore');
const { transformBookFromDB, transformBookToDB } = await import('@/utils/transform');
const { stripDeviceLocalFields } = await import('@/services/sync/file/wire');
const { collapseBookVersions, findBookVersions, reflowIdentifier } = await import(
  '@/services/reflow/bookVersions'
);

const PDF = 'a'.repeat(32);
const EPUB = 'b'.repeat(32);
const pdf: Book = {
  hash: PDF,
  format: 'PDF',
  title: 'Agents',
  author: '',
  createdAt: 1000,
  updatedAt: 1000,
  uploadedAt: 1000,
};
const epub: Book = {
  ...pdf,
  hash: EPUB,
  format: 'EPUB',
  metadata: {
    title: 'Agents',
    author: '',
    language: 'en',
    identifier: reflowIdentifier(PDF),
    reflowOf: PDF,
  },
  versionOpenedAt: 7000,
  updatedAt: 2000,
};

/** What a peer reads after this device pushed the book. */
const overTheWire = (book: Book): Book =>
  transformBookFromDB(JSON.parse(JSON.stringify(transformBookToDB(book, 'user-1'))) as DBBook);

beforeEach(() => {
  vi.clearAllMocks();
  syncState.syncedBooks = null;
  useLibraryStore.setState({ library: [], libraryLoaded: false, isSyncing: false });
});

describe('syncing a book with two versions', () => {
  it('pairs the two on a device that has never seen them', async () => {
    useLibraryStore.getState().setLibrary([]);
    syncState.syncedBooks = [overTheWire(pdf), overTheWire(epub)];
    renderHook(() => useBooksSync());
    await waitFor(() => expect(useLibraryStore.getState().library).toHaveLength(2));
    const { library } = useLibraryStore.getState();
    expect(findBookVersions(library, library[0]!)).toMatchObject({
      original: { hash: PDF },
      reflowed: { hash: EPUB },
    });
  });

  it("keeps this device's last-open version when a peer reads the other one", async () => {
    useLibraryStore.getState().setLibrary([{ ...pdf, versionOpenedAt: 8000 }, epub]);
    syncState.syncedBooks = [overTheWire({ ...epub, updatedAt: 9000 })];
    renderHook(() => useBooksSync());
    await waitFor(() =>
      expect(useLibraryStore.getState().getBookByHash(EPUB)?.updatedAt).toBe(9000),
    );
    expect(collapseBookVersions(useLibraryStore.getState().library)[0]!.hash).toBe(PDF);
  });

  it('never publishes which version was open here', () => {
    expect(transformBookToDB(epub, 'user-1')).not.toHaveProperty('version_opened_at');
    expect(overTheWire(epub).versionOpenedAt).toBeUndefined();
    expect(stripDeviceLocalFields(epub).versionOpenedAt).toBeUndefined();
    expect(stripDeviceLocalFields(epub).metadata?.reflowOf).toBe(PDF);
  });

  it('leaves the PDF as an ordinary book when a peer deletes the reflowed version', async () => {
    useLibraryStore.getState().setLibrary([pdf, epub]);
    syncState.syncedBooks = [overTheWire({ ...epub, deletedAt: 9000, updatedAt: 9000 })];
    renderHook(() => useBooksSync());
    await waitFor(() =>
      expect(useLibraryStore.getState().getBookByHash(EPUB)?.deletedAt).toBe(9000),
    );
    expect(findBookVersions(useLibraryStore.getState().library, pdf)).toBeNull();
    expect(
      useLibraryStore
        .getState()
        .getVisibleLibrary()
        .map((b) => b.hash),
    ).toEqual([PDF]);
  });
});
