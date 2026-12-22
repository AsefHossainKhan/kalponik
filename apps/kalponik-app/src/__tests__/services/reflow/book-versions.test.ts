// @vitest-environment node
import { describe, expect, it } from 'vitest';
import type { Book } from '@/types/book';
import {
  collapseBookVersions,
  expandVersionHashes,
  findBookVersions,
  getBookVersionGroup,
  getDeletionTargets,
  getReflowSourceHash,
  linkReflowedVersion,
  reflowIdentifier,
  withVersionMetadata,
} from '@/services/reflow/bookVersions';

const PDF = 'a'.repeat(32);
const EPUB = 'b'.repeat(32);
const OTHER = 'c'.repeat(32);

const book = (over: Partial<Book>): Book => ({
  hash: OTHER,
  format: 'EPUB',
  title: 'Other',
  author: '',
  createdAt: 1000,
  updatedAt: 1000,
  ...over,
});
const pdf = (over: Partial<Book> = {}) =>
  book({
    hash: PDF,
    format: 'PDF',
    title: 'Agents',
    author: 'Ada',
    metadata: { title: 'draft.docx', author: '', language: '' },
    ...over,
  });
const epub = (over: Partial<Book> = {}) =>
  book({
    hash: EPUB,
    title: 'Agents',
    author: 'Ada',
    metadata: {
      title: 'Agents',
      author: 'Ada',
      language: 'en',
      identifier: reflowIdentifier(PDF),
      reflowOf: PDF,
    },
    createdAt: 2000,
    updatedAt: 2000,
    ...over,
  });

const hashes = (books: Book[]) => books.map((b) => b.hash);

describe('the link from a reflowed book to its PDF', () => {
  it('reads the link from the metadata field', () => {
    expect(getReflowSourceHash(epub())).toBe(PDF);
  });

  it('falls back to the identifier inside the EPUB, as after a plain re-import', () => {
    const metadata = { title: 'A', author: '', language: 'en', identifier: reflowIdentifier(PDF) };
    expect(getReflowSourceHash(epub({ metadata }))).toBe(PDF);
  });

  it('keeps the link when the identifier was edited or looked up online', () => {
    const metadata = { ...epub().metadata!, identifier: '9780000000000' };
    expect(getReflowSourceHash(epub({ metadata }))).toBe(PDF);
  });

  it('ignores other books, other formats and malformed identifiers', () => {
    expect(getReflowSourceHash(book({}))).toBeUndefined();
    expect(getReflowSourceHash(pdf({ metadata: epub().metadata }))).toBeUndefined();
    const metadata = { title: 'A', author: '', language: 'en', identifier: 'kalponik:pdf:nope' };
    expect(getReflowSourceHash(epub({ metadata }))).toBeUndefined();
  });
});

describe('findBookVersions', () => {
  it('pairs the two from either side', () => {
    const library = [pdf(), book({}), epub()];
    for (const from of [library[0]!, library[2]!]) {
      const versions = findBookVersions(library, from);
      expect(versions?.original.hash).toBe(PDF);
      expect(versions?.reflowed.hash).toBe(EPUB);
    }
    expect(findBookVersions(library, library[1]!)).toBeNull();
  });

  it('is no pair when either version is missing or deleted', () => {
    expect(findBookVersions([epub()], epub())).toBeNull();
    expect(findBookVersions([pdf({ deletedAt: 5 }), epub()], epub())).toBeNull();
    expect(findBookVersions([pdf(), epub({ deletedAt: 5 })], pdf())).toBeNull();
  });

  it('takes the newest conversion when two exist, whatever their order', () => {
    const newer = epub({ hash: OTHER, createdAt: 3000 });
    for (const library of [
      [pdf(), epub(), newer],
      [newer, epub(), pdf()],
    ]) {
      expect(findBookVersions(library, pdf())?.reflowed.hash).toBe(OTHER);
      // The older one is a book of its own: visible, and deletable.
      expect(findBookVersions(library, epub())).toBeNull();
    }
  });
});

describe('collapseBookVersions', () => {
  it('shows one entry: the version last opened on this device', () => {
    const readingPdf = [pdf({ versionOpenedAt: 9000 }), epub({ versionOpenedAt: 8000 }), book({})];
    expect(hashes(collapseBookVersions(readingPdf))).toEqual([PDF, OTHER]);
    const readingEpub = [pdf({ versionOpenedAt: 9000 }), epub({ versionOpenedAt: 9500 })];
    expect(hashes(collapseBookVersions(readingEpub))).toEqual([EPUB]);
  });

  it('shows the version read last anywhere when this device opened neither', () => {
    expect(hashes(collapseBookVersions([pdf({ updatedAt: 9000 }), epub()]))).toEqual([PDF]);
    expect(hashes(collapseBookVersions([pdf(), epub()]))).toEqual([EPUB]);
  });

  it('returns library rows themselves, and the same array when nothing pairs', () => {
    const rows = [pdf(), epub()];
    expect(collapseBookVersions(rows)[0]).toBe(rows[1]);
    const alone = [pdf(), book({})];
    expect(collapseBookVersions(alone)).toBe(alone);
  });

  it('shows the reflowed book on its own once the PDF is gone', () => {
    expect(hashes(collapseBookVersions([pdf({ deletedAt: 5 }), epub()]))).toEqual([PDF, EPUB]);
    expect(hashes(collapseBookVersions([epub()]))).toEqual([EPUB]);
  });
});

describe('actions on the entry', () => {
  const library = [pdf(), epub(), book({})];

  it('expands selected hashes to both versions and leaves group ids alone', () => {
    expect(expandVersionHashes(library, [EPUB, OTHER, 'group-id'])).toEqual([
      EPUB,
      PDF,
      OTHER,
      'group-id',
    ]);
    expect(expandVersionHashes(library, [PDF, EPUB])).toEqual([PDF, EPUB]);
  });

  it('lists the group with the given version first', () => {
    expect(hashes(getBookVersionGroup(library, library[0]!))).toEqual([PDF, EPUB]);
    expect(hashes(getBookVersionGroup(library, library[2]!))).toEqual([OTHER]);
  });
});

describe('getDeletionTargets', () => {
  const synced = { uploadedAt: 1, downloadedAt: 1 };

  it('deletes both versions with the entry, the reflowed one first', () => {
    const library = [pdf(), epub()];
    expect(hashes(getDeletionTargets(library, library[0]!, 'both', 'entry'))).toEqual([EPUB, PDF]);
    expect(hashes(getDeletionTargets(library, library[1]!, 'purge', 'entry'))).toEqual([EPUB, PDF]);
  });

  it('deletes only the version asked for', () => {
    const library = [pdf(), epub()];
    expect(hashes(getDeletionTargets(library, library[1]!, 'both', 'version'))).toEqual([EPUB]);
    expect(hashes(getDeletionTargets(library, library[0]!, 'both', 'version'))).toEqual([PDF]);
  });

  it('frees the device of both files, but never of a file with no cloud copy', () => {
    const both = [pdf(synced), epub(synced)];
    expect(hashes(getDeletionTargets(both, both[0]!, 'local', 'entry'))).toEqual([EPUB, PDF]);
    const pending = [pdf(synced), epub({ downloadedAt: 1 })];
    expect(hashes(getDeletionTargets(pending, pending[0]!, 'local', 'entry'))).toEqual([PDF]);
  });

  it('passes a book with one version through as it is', () => {
    const single = book({});
    expect(getDeletionTargets([single], single, 'both', 'entry')).toEqual([single]);
    // A public-shelf stub is not in the library at all.
    expect(getDeletionTargets([], single, 'local', 'entry')).toEqual([single]);
  });
});

describe('linkReflowedVersion', () => {
  const fresh = () =>
    epub({
      title: 'Info Title',
      author: 'Info Author',
      metadata: {
        title: 'Info Title',
        author: 'Info Author',
        language: 'en',
        identifier: reflowIdentifier(PDF),
      },
    });

  it("takes the PDF's name, author, tags and group, and keeps its own identity", () => {
    const original = pdf({ tags: ['ai'], groupId: 'g', groupName: 'Work' });
    const linked = linkReflowedVersion(original, fresh(), 5000);
    expect(linked).toMatchObject({
      hash: EPUB,
      title: 'Agents',
      author: 'Ada',
      tags: ['ai'],
      groupId: 'g',
      groupName: 'Work',
      groupUpdatedAt: 5000,
      metadataUpdatedAt: 5000,
      versionOpenedAt: 5000,
    });
    expect(linked.metadata).toMatchObject({
      title: 'Agents',
      author: 'Ada',
      language: 'en',
      identifier: reflowIdentifier(PDF),
      reflowOf: PDF,
    });
  });

  it('links by Book.hash even if the EPUB names another file hash', () => {
    const row = fresh();
    row.metadata!.identifier = reflowIdentifier(OTHER);
    expect(getReflowSourceHash(linkReflowedVersion(pdf(), row, 5000))).toBe(PDF);
  });
});

describe('withVersionMetadata', () => {
  it("copies an edit but not the other file's identity", () => {
    const edited = {
      title: 'New',
      author: 'Bo',
      language: 'en',
      identifier: reflowIdentifier(PDF),
      reflowOf: PDF,
      series: 'S',
    };
    const original = pdf({ metadata: { title: 'Old', author: '', language: '', identifier: 'x' } });
    expect(withVersionMetadata(original, edited)).toEqual({
      title: 'New',
      author: 'Bo',
      language: 'en',
      identifier: 'x',
      series: 'S',
    });
  });
});
