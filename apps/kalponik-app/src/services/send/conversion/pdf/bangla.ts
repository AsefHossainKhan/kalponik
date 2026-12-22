const CONSONANT = '[\\u0995-\\u09b9\\u09ce\\u09dc-\\u09df\\u09f0\\u09f1]\\u09bc?';
/** Vowel signs that are written before the letter they are typed after. */
const LEADING_SIGN = '[\\u09bf\\u09c7\\u09c8]';

const SIGNS = new RegExp(LEADING_SIGN, 'g');
/** A sign with no letter before it to belong to: never so in typed text. */
const STRAY_SIGNS = new RegExp(`(?<!${CONSONANT})${LEADING_SIGN}`, 'g');
const DRAWN_CLUSTER = new RegExp(
  `(${LEADING_SIGN})(${CONSONANT}(?:\\u09cd${CONSONANT})*)([\\u09be\\u09d7]?)`,
  'g',
);
/** Share of stray signs that gives away drawing order. Words that start with
 *  such a sign show it, and most others look fine either way. */
const STRAY_SHARE = 0.25;

const count = (text: string, pattern: RegExp) => text.match(pattern)?.length ?? 0;

/** Whether Bangla text comes in the order it is drawn, not typed. */
export const isDrawnOrder = (text: string): boolean => {
  const stray = count(text, STRAY_SIGNS);
  return stray > 0 && stray >= count(text, SIGNS) * STRAY_SHARE;
};

/** Move vowel signs from where they are drawn to where they are typed, and
 *  join the two halves of \u09cb and \u09cc. */
export const toTypedOrder = (text: string): string =>
  text.replace(
    DRAWN_CLUSTER,
    (_match, sign: string, letters: string, after: string) =>
      // The halves compose; a sign that isn't one half of a pair stays apart.
      `${letters}${`${sign}${after}`.normalize('NFC')}`,
  );
