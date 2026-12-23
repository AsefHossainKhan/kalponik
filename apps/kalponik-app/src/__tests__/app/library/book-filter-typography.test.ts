import { describe, expect, it } from 'vitest';

import { createBookFilter } from '@/app/library/utils/libraryUtils';
import type { Book } from '@/types/book';

const book = (title: string, author = 'Someone'): Book => ({
  hash: title,
  format: 'EPUB',
  title,
  author,
  createdAt: 1,
  updatedAt: 1,
});

describe('createBookFilter', () => {
  it.each([
    ['a curly apostrophe from a phone keyboard', 'alice\u2019s adv', "Alice's Adventures"],
    ['a straight apostrophe against a curly title', "alice's adv", 'Alice\u2019s Adventures'],
    ['brackets, taken literally', 'Dune (2)', 'Dune (2)'],
    ['a question mark, taken literally', 'who?', 'Guess Who? Again'],
    ['letters typed without their accents', 'les miserables', 'Les Mis\u00e9rables'],
    ['a trailing space', 'dune ', 'Dune'],
  ])('finds a title with %s', (_name, query, title) => {
    expect(createBookFilter(query)(book(title))).toBe(true);
  });

  it('finds an author typed without accents', () => {
    expect(createBookFilter('garcia')(book('Solitude', 'Gabriel Garc\u00eda M\u00e1rquez'))).toBe(
      true,
    );
  });

  it('still takes a regular expression, and still leaves out other books', () => {
    expect(createBookFilter('^dune|emma$')(book('Emma'))).toBe(true);
    expect(createBookFilter('dune')(book('Emma'))).toBe(false);
    expect(createBookFilter('কলম')(book('কালাম'))).toBe(false);
  });
});
