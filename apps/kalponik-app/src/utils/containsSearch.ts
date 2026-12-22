interface ContainsSearchOptions {
  matchCase: boolean;
  matchDiacritics: boolean;
}

interface FoldedText {
  value: string;
  starts?: number[];
  ends?: number[];
}

const endsBeforeCombiningMark = (text: string, end: number) =>
  /^\p{M}/u.test(text.slice(end, end + 2));

// Characters a reader cannot see: soft hyphens, zero-width spaces/joiners, BOM.
const INVISIBLE = /\u00AD|\u200B|\u200C|\u200D|\u2060|\uFEFF/g;
// A word hyphenated at a line end. The next line starting in lower case tells
// it from a dash that merely ends a line.
const LINE_END_HYPHEN = /(?<=\p{L})[-\u2010]\s*\n\s*(?=\p{Ll})/gu;
// Anything whose folding can move offsets even when the total length happens
// to stay the same.
const MOVES_OFFSETS =
  /\u00AD|\u200B|\u200C|\u200D|\u2060|\uFEFF|[\uFB00-\uFB06]|\s\s|\p{L}[-\u2010]\s*\n/u;
// Accents, but not the marks that spell a word: the vowel signs of Indic and
// Southeast Asian scripts are marks too, and dropping them makes কলম match কালাম.
const DIACRITICS =
  /(?=\p{M})[\p{Script=Inherited}\p{Script=Latin}\p{Script=Greek}\p{Script=Cyrillic}\p{Script=Hebrew}\p{Script=Arabic}\p{Script=Syriac}]/gu;

// Spellings that look the same on the page but differ from what a keyboard
// types. Applied under every option, "match case" and "match diacritics" too.
const foldTypography = (value: string) =>
  value
    .replace(INVISIBLE, '')
    .replace(/[\u2018\u2019\u201B\u02BC]/g, "'")
    .replace(/[\u201C\u201D\u201F]/g, '"')
    .replace(/[\u2010\u2011]/g, '-')
    .replace(/[\uFB00-\uFB06]/g, (ligature) => ligature.normalize('NFKD'));

/**
 * The form text is compared in. Runs of white space become one space, as on
 * the page, and a word split over a line end is joined.
 */
export const foldValue = (
  value: string,
  { matchCase, matchDiacritics }: ContainsSearchOptions,
  locale?: string,
): string => {
  value = foldTypography(value.replace(LINE_END_HYPHEN, '')).replace(/\s+/g, ' ');
  if (!matchCase) {
    try {
      value = value.toLocaleLowerCase(locale);
    } catch {
      value = value.toLowerCase();
    }
  }
  return matchDiacritics ? value : value.normalize('NFD').replace(DIACRITICS, '');
};

const foldText = (value: string, options: ContainsSearchOptions, locale?: string): FoldedText => {
  const folded = foldValue(value, options, locale);
  // Equal lengths mean aligned offsets only if nothing was dropped: a removed
  // character can cancel out a fold that lengthens (İ -> i + U+0307).
  if (folded.length === value.length && !MOVES_OFFSETS.test(value)) return { value: folded };

  const starts: number[] = [];
  const ends: number[] = [];
  const foldedChars = new Map<string, string>();
  const joins = [...value.matchAll(LINE_END_HYPHEN)].map((match) => ({
    start: match.index,
    end: match.index + match[0].length,
  }));
  let joinIndex = 0;
  let sourceOffset = 0;
  let afterSpace = false;
  for (const source of value) {
    const start = sourceOffset;
    sourceOffset += source.length;
    while (joinIndex < joins.length && start >= joins[joinIndex]!.end) joinIndex++;
    // Inside a line-end hyphenation: no output, and the letters around it keep
    // their own offsets.
    if (joinIndex < joins.length && start >= joins[joinIndex]!.start) continue;

    let transformed = foldedChars.get(source);
    if (transformed === undefined) {
      transformed = foldValue(source, options, locale);
      foldedChars.set(source, transformed);
    }
    if (transformed === ' ') {
      if (afterSpace) transformed = '';
      afterSpace = true;
    } else if (transformed) {
      afterSpace = false;
    }
    for (let index = 0; index < transformed.length; index++) {
      starts.push(start);
      ends.push(sourceOffset);
    }
    if (!transformed && ends.length) {
      for (let index = ends.length - 1; index >= 0 && ends[index] === start; index--) {
        ends[index] = sourceOffset;
      }
    }
  }
  return { value: folded, starts, ends };
};

/**
 * What to look for: the query, plus its hyphen-less form when it has hyphens,
 * because a compound broken at its hyphen ("left-/hand") folds to "lefthand".
 */
export const foldNeedles = (
  query: string,
  options: ContainsSearchOptions,
  locale?: string,
): string[] => {
  const needle = foldValue(query.trim(), options, locale);
  if (!needle) return [];
  const joined = needle.replace(/(?<=\p{L})-(?=\p{L})/gu, '');
  return joined === needle ? [needle] : [needle, joined];
};

const keepLineEndHyphens = (value: string) => value.replace(/([-\u2010])\s*\n\s*/g, '$1');

export function* findContainsMatches(
  text: string,
  query: string,
  options: ContainsSearchOptions,
  locale?: string,
) {
  const [needle, joinedNeedle] = foldNeedles(query, options, locale);
  if (!needle) return;
  const haystack = foldText(text, options, locale);
  const find = (value: string | undefined, from: number) =>
    value ? haystack.value.indexOf(value, from) : -1;

  let plain = find(needle, 0);
  let joined = find(joinedNeedle, 0);
  while (plain >= 0 || joined >= 0) {
    const isPlain = plain >= 0 && (joined < 0 || plain <= joined);
    const index = isPlain ? plain : joined;
    const length = isPlain ? needle.length : joinedNeedle!.length;
    if (isPlain) plain = find(needle, index + 1);
    else joined = find(joinedNeedle, index + 1);

    const start = haystack.starts?.[index] ?? index;
    const end = haystack.ends?.[index + length - 1] ?? index + length;
    if (options.matchDiacritics && endsBeforeCombiningMark(text, end)) continue;
    // The hyphen-less form only counts where the hyphens really end lines.
    if (
      !isPlain &&
      foldValue(keepLineEndHyphens(text.slice(start, end)), options, locale) !== needle
    ) {
      continue;
    }
    yield { start, end };
  }
}
