import type { Book } from '@/types/book';
import type { BookMetadata } from '@/libs/document';

// Kalponik: a PDF and the reflowable EPUB made from it are two books. Each has
// its own file, position, highlights, status and sync, and is shared, edited and
// deleted on its own. What is kept here is only the link between them, so the
// shelf can tell them apart and the reader can jump from one to the other.
//
// The EPUB carries the link, twice: as its own `dc:identifier`, so a file that
// is exported, backed up or imported again still finds its PDF, and as
// `metadata.reflowOf`, because the identifier can be edited or replaced by an
// online lookup. Both live in the synced metadata, so no database column is
// needed.
//
// The rows must never share a `metaHash`: rows with the same one share progress
// and notes, and a PDF position means nothing in an EPUB.

const REFLOW_IDENTIFIER_PREFIX = 'kalponik:pdf:';
const HASH = /^[0-9a-f]{32}$/;

export interface BookVersions {
  original: Book;
  reflowed: Book;
}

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

/** The PDF and its reflowed book, from either one; null when there is only one. */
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
 * The imported EPUB as the reflowed book of `original`: linked to it, and
 * starting out named, tagged and grouped like it.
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
      ...reflowed.metadata!,
      ...known,
      // These name the file rather than the work.
      identifier: reflowed.metadata?.identifier,
      altIdentifier: reflowed.metadata?.altIdentifier,
      title: original.title,
      author: original.author,
      reflowOf: original.hash,
    },
    metadataUpdatedAt: now,
    updatedAt: now,
  };
};

export type ReflowBadge = 'pdf' | 'reflowed';

/** What tells the two apart on the shelf, by hash; a book without a counterpart has none. */
export const indexReflowBadges = (books: Book[]): Map<string, ReflowBadge> => {
  const badges = new Map<string, ReflowBadge>();
  const reflowed = indexReflowed(books);
  if (!reflowed.size) return badges;
  for (const book of books) {
    if (book.deletedAt) continue;
    if (book.format === 'PDF' && reflowed.has(book.hash)) badges.set(book.hash, 'pdf');
    else if (getReflowSourceHash(book)) badges.set(book.hash, 'reflowed');
  }
  return badges;
};
