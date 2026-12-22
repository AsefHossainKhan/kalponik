// @vitest-environment node
import { describe, expect, it } from 'vitest';

import { findContainsMatches } from '@/utils/containsSearch';
import { stripSoftHyphens } from '@/utils/textSearch';

const loose = { matchCase: false, matchDiacritics: false };
const strict = { matchCase: true, matchDiacritics: true };

const matched = (text: string, query: string, options = loose, locale = 'en') =>
  [...findContainsMatches(text, query, options, locale)].map(({ start, end }) =>
    text.slice(start, end),
  );

describe('findContainsMatches on text as books store it', () => {
  it.each([
    ['a line break', 'the quick\n    brown fox', 'quick brown', 'quick\n    brown'],
    ['a no-break space', 'the quick\u00a0brown fox', 'quick brown', 'quick\u00a0brown'],
    ['a curly apostrophe', 'I don\u2019t know', "don't", 'don\u2019t'],
    ['curly quotes', 'said \u201chello\u201d to', '"hello"', '\u201chello\u201d'],
    ['a no-break hyphen', 'a well\u2011known fox', 'well-known', 'well\u2011known'],
    ['a zero-width space', 'the qu\u200bick fox', 'quick', 'qu\u200bick'],
    ['a ligature', 'an of\ufb01ce job', 'office', 'of\ufb01ce'],
  ])('matches across %s', (_name, text, query, expected) => {
    expect(matched(text, query)).toEqual([expected]);
    expect(matched(text, query, strict)).toEqual([expected]);
  });

  it('matches a straight-quoted text from a curly query', () => {
    expect(matched("I don't know", 'don\u2019t')).toEqual(["don't"]);
  });

  it('ignores spaces around the query', () => {
    expect(matched('Be quick.', 'quick ')).toEqual(['quick']);
    expect(matched('Be quick.', '   ')).toEqual([]);
  });

  it('joins a word hyphenated over a line break, and keeps real compounds', () => {
    expect(matched('an inter-\nnational fox', 'international')).toEqual(['inter-\nnational']);
    expect(matched('the left-\nhand column', 'left-hand')).toEqual(['left-\nhand']);
    expect(matched('the lefthand column', 'left-hand')).toEqual([]);
    expect(matched('Paris -\nand Rome', 'Paris - and')).toEqual(['Paris -\nand']);
  });

  it('maps offsets correctly after collapsed runs', () => {
    expect(matched('a  \n b\u00adc   d\ufb01  needle end', 'needle')).toEqual(['needle']);
  });

  it('keeps vowel signs of Indic scripts significant when ignoring diacritics', () => {
    expect(matched('কলম কালাম', 'কলম', loose, 'bn')).toEqual(['কলম']);
    expect(matched('café', 'cafe')).toEqual(['café']);
  });
});

describe('stripSoftHyphens', () => {
  it('drops the line break a soft hyphen hid', () => {
    const text = 'inter\u00ad\nnational';
    const stripped = stripSoftHyphens(text)!;
    expect(stripped.text).toBe('international');
    expect(stripped.toSource({ start: 0, end: 13 })).toEqual({ start: 0, end: text.length });
  });
});
