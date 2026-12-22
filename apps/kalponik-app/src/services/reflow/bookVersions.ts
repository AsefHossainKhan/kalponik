import type { Book } from '@/types/book';
import type { BookMetadata } from '@/libs/document';
import type { DeleteAction } from '@/types/system';

// Kalponik: a PDF and the reflowable EPUB made from it are two library rows,
// each with its own file, position, highlights and notes, shown as one book.
//
// The EPUB carries the link, twice: as its own `dc:identifier`, so a file that
// is exported, backed up or imported again still finds its PDF, and as
// `metadata.reflowOf`, because the identifier can be edited or replaced by an
// online lookup. Both live in the synced metadata, so no database column is
// needed and an app that knows nothing of this shows two ordinary books.
//
// The rows must never share a `metaHash` to express this: rows with the same
// one share progress and notes, and a PDF position means nothing in an EPUB.

const REFLOW_IDENTIFIER_PREFIX = 'kalponik:pdf:';
const HASH = /^[0-9a-f]{32}$/;

export interface BookVersions {
  original: Book;
  reflowed: Book;
}

/** 'entry' acts on the book as shown, so on both versions; 'version' on one file. */
export type VersionScope = 'entry' | 'version';

/** The `dc:identifier` of the EPUB made from the PDF with this `Book.hash`. */
export const reflowIdentifier = (pdfHash: string) => `${REFLOW_IDENTIFIER_PREFIX}${pdfHash}`;

/** The hash of the PDF this book was converted from. */
export const getReflowSourceHash = (book: Book): string | undefined => {
  if (book.format !== 'EPUB' || !book.metadata) return undefined;
  const { reflowOf, identifier } = book.metadata;
  const hash =
    reflowOf ??
    (typeof identifier === 'string' && identifier.startsWith(REFLOW_IDENTIFIER_PREFIX)
      ? identifier.slice(REFLOW_IDENTIFIER_PREFIX.length)
      : undefined);
  return hash && HASH.test(hash) ? hash : undefined;
};

/** Newest first, with the hash as tie-break so that every device picks the same one. */
const isNewer = (a: Book, b: Book) =>
  a.createdAt !== b.createdAt ? a.createdAt > b.createdAt : a.hash > b.hash;

/** The live reflowed version of each PDF, by the PDF's hash. */
const indexReflowed = (books: Book[]) => {
  const reflowed = new Map<string, Book>();
  for (const book of books) {
    if (book.deletedAt) continue;
    const source = getReflowSourceHash(book);
    if (!source) continue;
    const known = reflowed.get(source);
    if (!known || isNewer(book, known)) reflowed.set(source, book);
  }
  return reflowed;
};

/** Both versions of a book, from either one; null when it has only one. */
export const findBookVersions = (books: Book[], book: Pick<Book, 'hash'>): BookVersions | null => {
  const row = books.find((b) => b.hash === book.hash);
  if (!row || row.deletedAt) return null;
  const originalHash = row.format === 'PDF' ? row.hash : getReflowSourceHash(row);
  if (!originalHash) return null;
  const original = books.find((b) => b.hash === originalHash);
  if (!original || original.deletedAt || original.format !== 'PDF') return null;
  const reflowed = indexReflowed(books).get(originalHash);
  if (!reflowed || (row !== original && row !== reflowed)) return null;
  return { original, reflowed };
};

/**
 * The version the library shows and opens: the one last open on this device,
 * else the one read last on any device.
 */
export const getCurrentVersion = ({ original, reflowed }: BookVersions): Book => {
  const opened = (reflowed.versionOpenedAt ?? 0) - (original.versionOpenedAt ?? 0);
  if (opened !== 0) return opened > 0 ? reflowed : original;
  return reflowed.updatedAt > original.updatedAt ? reflowed : original;
};

/** One entry per book: of two versions, only the current one is kept. */
export const collapseBookVersions = (books: Book[]): Book[] => {
  const reflowed = indexReflowed(books);
  if (!reflowed.size) return books;
  const hidden = new Set<string>();
  for (const original of books) {
    if (original.deletedAt || original.format !== 'PDF') continue;
    const version = reflowed.get(original.hash);
    if (!version) continue;
    const current = getCurrentVersion({ original, reflowed: version });
    hidden.add(current === original ? version.hash : original.hash);
  }
  return hidden.size ? books.filter((book) => !hidden.has(book.hash)) : books;
};

/** The book and its other version, if it has one. */
export const getBookVersionGroup = (books: Book[], book: Book): Book[] => {
  const versions = findBookVersions(books, book);
  if (!versions) return [book];
  const { original, reflowed } = versions;
  return [book, book.hash === original.hash ? reflowed : original];
};

/** Adds the other version of every selected book; ids that are no book pass through. */
export const expandVersionHashes = (books: Book[], ids: string[]): string[] => {
  const byHash = new Map(books.map((book) => [book.hash, book]));
  const expanded = ids.flatMap((id) => {
    const book = byHash.get(id);
    return book ? getBookVersionGroup(books, book).map((b) => b.hash) : [id];
  });
  return [...new Set(expanded)];
};

/**
 * The rows a delete covers. The reflowed version goes first: should the second
 * delete fail, what remains is the original.
 */
export const getDeletionTargets = (
  library: Book[],
  book: Book,
  action: DeleteAction,
  scope: VersionScope,
): Book[] => {
  const group = scope === 'entry' ? getBookVersionGroup(library, book) : [book];
  if (group.length === 1) return group;
  const ordered = group.sort((a, b) => Number(a.format === 'PDF') - Number(b.format === 'PDF'));
  // Freeing the device must not lose a file that exists nowhere else.
  return action === 'local' ? ordered.filter((b) => b.downloadedAt && b.uploadedAt) : ordered;
};

/** Metadata that names the file rather than the work: never copied between versions. */
const OWN_FIELDS = ['identifier', 'altIdentifier', 'reflowOf'] as const;

/** `metadata` as edited on one version, for the other version `book`. */
export const withVersionMetadata = (book: Book, metadata: BookMetadata): BookMetadata => {
  const result: BookMetadata = { ...metadata };
  for (const field of OWN_FIELDS) delete result[field];
  const own = book.metadata;
  if (own?.identifier !== undefined) result.identifier = own.identifier;
  if (own?.altIdentifier !== undefined) result.altIdentifier = own.altIdentifier;
  if (own?.reflowOf !== undefined) result.reflowOf = own.reflowOf;
  return result;
};

/**
 * The imported EPUB as the reflowed version of `original`: named, tagged and
 * grouped like it, linked to it, and the version to open next.
 */
export const linkReflowedVersion = (original: Book, reflowed: Book, now = Date.now()): Book => {
  const known = Object.fromEntries(
    Object.entries(original.metadata ?? {}).filter(([, value]) => value),
  ) as Partial<BookMetadata>;
  return {
    ...reflowed,
    title: original.title,
    author: original.author,
    tags: original.tags && [...original.tags],
    groupId: original.groupId,
    groupName: original.groupName,
    groupUpdatedAt: now,
    metadata: {
      ...withVersionMetadata(reflowed, { ...reflowed.metadata!, ...known }),
      title: original.title,
      author: original.author,
      reflowOf: original.hash,
    },
    metadataUpdatedAt: now,
    updatedAt: now,
    versionOpenedAt: now,
  };
};
