import type { Inline, Run } from './types';

/** Stands for a hyphen at a line end until the whole book's words are known. */
export const HYPHEN = '\uE000';

const CJK = /[\u3040-\u30ff\u3400-\u9fff\uff00-\uffef\u3000-\u303f]/;
const URL_TAIL = /(?:https?:\/\/|www\.)\S*[/.\-_?=&#%~]$/i;

const sameStyle = (a: Inline, b: Inline) =>
  a.bold === b.bold &&
  a.italic === b.italic &&
  a.code === b.code &&
  a.vert === b.vert &&
  a.href === b.href &&
  a.note === b.note;

const isPlain = (i: Inline) => sameStyle(i, { text: '' });
const isSpace = (i: Inline | undefined) => !!i && !i.text.trim();
/** Code, links and marks end with their last letter; a space after them is ordinary text. */
const isTight = (i: Inline) => !!(i.code || i.href || i.vert || i.note);

/** Append in place, merging into the last piece when it looks the same. */
export const appendInlines = (target: Inline[], more: Inline[]) => {
  for (const piece of more) {
    if (!piece.text) continue;
    const last = target.at(-1);
    const beforeSpace = target.at(-2);
    if (last && isSpace(piece)) {
      if (isTight(last)) target.push({ text: piece.text });
      else last.text += piece.text;
    } else if (last && sameStyle(last, piece)) last.text += piece.text;
    else if (
      last &&
      isSpace(last) &&
      isPlain(last) &&
      beforeSpace &&
      sameStyle(beforeSpace, piece)
    ) {
      target.pop();
      beforeSpace.text += last.text + piece.text;
    } else target.push({ ...piece });
  }
  return target;
};

const separator = (before: string, after: string): { cut: number; add: string } => {
  if (before.endsWith('\u00ad')) return { cut: 1, add: '' };
  if (/[\p{L}]-$/u.test(before) && !URL_TAIL.test(before) && /^\p{Ll}/u.test(after)) {
    return { cut: 1, add: HYPHEN };
  }
  if (/[^\s][-—/]$/u.test(before) || URL_TAIL.test(before)) return { cut: 0, add: '' };
  if (CJK.test(before.at(-1) ?? '') && CJK.test(after[0] ?? '')) return { cut: 0, add: '' };
  return { cut: 0, add: ' ' };
};

/** Join the end of one line to the start of the next, in place on `target`. */
export const joinInlines = (target: Inline[], next: Inline[]): Inline[] => {
  const last = target.at(-1);
  const first = next[0];
  if (!last || !first) return appendInlines(target, next);
  last.text = last.text.trimEnd();
  const pieces = [{ ...first, text: first.text.trimStart() }, ...next.slice(1)];
  const { cut, add } = separator(last.text, pieces[0]!.text);
  if (cut) last.text = last.text.slice(0, -cut);
  if (add === HYPHEN || (add && sameStyle(last, first))) last.text += add;
  else if (add) {
    if (!isTight(last)) last.text += add;
    else target.push({ text: add });
  }
  return appendInlines(target, pieces);
};

export const toInline = (run: Run): Inline => ({
  text: run.text,
  ...(run.bold && { bold: true }),
  ...(run.italic && { italic: true }),
  ...(run.mono && { code: true }),
  ...(run.vert && { vert: run.vert }),
  ...(run.href && { href: run.href }),
  ...(run.note && { note: run.note }),
});

export const plainText = (content: Inline[]) => content.map((i) => i.text).join('');

const WORD = new RegExp(`[\\p{L}\\p{N}${HYPHEN}]+(?:-[\\p{L}\\p{N}${HYPHEN}]+)*`, 'gu');

/** How often each word of the book appears. */
export class Vocabulary {
  #counts = new Map<string, number>();

  add(text: string) {
    for (const [word] of text.toLowerCase().matchAll(WORD)) {
      if (word.includes(HYPHEN)) continue;
      this.#counts.set(word, (this.#counts.get(word) ?? 0) + 1);
      if (word.includes('-')) {
        for (const part of word.split('-')) {
          this.#counts.set(part, (this.#counts.get(part) ?? 0) + 1);
        }
      }
    }
  }

  count(word: string) {
    return this.#counts.get(word.toLowerCase()) ?? 0;
  }
}

/** Decide for each line-end hyphen whether it belonged to the word. */
export const resolveHyphens = (text: string, vocabulary: Vocabulary): string => {
  if (!text.includes(HYPHEN)) return text;
  return text.replace(
    new RegExp(`(\\p{L}*)${HYPHEN}(\\p{L}*)`, 'gu'),
    (_match, left: string, right: string) => {
      const joined = vocabulary.count(left + right);
      const hyphenated = vocabulary.count(`${left}-${right}`);
      const bothWords =
        left.length > 2 &&
        right.length > 2 &&
        vocabulary.count(left) > 1 &&
        vocabulary.count(right) > 1;
      const keep = hyphenated > joined || (joined === 0 && bothWords);
      return keep ? `${left}-${right}` : left + right;
    },
  );
};
