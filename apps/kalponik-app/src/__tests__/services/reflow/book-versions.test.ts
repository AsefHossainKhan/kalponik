// @vitest-environment node
import { describe, expect, it } from 'vitest';
import type { Book } from '@/types/book';
import {
  findBookVersions,
  getReflowSourceHash,
  indexReflowBadges,
  linkReflowedVersion,
  reflowIdentifier,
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

describe('indexReflowBadges', () => {
  it('names each of the two, and leaves other books alone', () => {
    expect([...indexReflowBadges([pdf(), epub(), book({})])]).toEqual([
      [PDF, 'pdf'],
      [EPUB, 'reflowed'],
    ]);
  });

  it('drops the PDF badge once the reflowed book is gone', () => {
    expect(indexReflowBadges([pdf(), epub({ deletedAt: 1 })]).size).toBe(0);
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
