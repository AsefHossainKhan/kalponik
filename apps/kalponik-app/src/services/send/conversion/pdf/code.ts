/** Text to the right of a wide gap that has text before it. */
const RIGHT_PART = /\S {4,}(?=\S)/;
const COMMENT = /^\s*(?:\/\/|#|--|;|\/\*|<!--|←|%)/;
const MIN_ROWS = 3;

/** Part of a line, by its first and last column; without a line, a blank. */
interface Slice {
  line?: number;
  from: number;
  to?: number;
}

const BLANK: Slice = { from: 0 };

/** The order to read a group of lines in, `offset` lines into the listing. */
const stackGroup = (lines: string[], offset: number): Slice[] => {
  const whole = lines.map((_, i) => ({ line: offset + i, from: 0 }));
  const starts = lines.flatMap((line) => {
    const match = RIGHT_PART.exec(line);
    return match ? [match.index + match[0].length] : [];
  });
  if (starts.length < MIN_ROWS || starts.length < lines.length * 0.6) return whole;
  const column = Math.min(...starts);
  // A line can fill its side, or run a character or two into the other one.
  const parted = lines.map((line) => {
    if (!line[column - 1]?.trim()) return column;
    const space = line.indexOf(' ', column);
    return space >= 0 && space < column + 3 ? space + 1 : undefined;
  });
  const full = lines.filter((line) => line.slice(column - 3, column).trim());
  if (full.length > lines.length * 0.25) return whole;
  if (parted.includes(undefined)) return whole;
  const right = lines.map((line, i) => line.slice(parted[i])).filter((part) => part.trim());
  // Code indents; the columns of a table line up. Comments belong to their line.
  if (!right.some((part) => part.startsWith(' ')) || right.every((part) => COMMENT.test(part))) {
    return whole;
  }
  const lefts = whole.filter((_, i) => lines[i]!.slice(0, parted[i]).trim());
  const rights = whole.filter((_, i) => lines[i]!.slice(parted[i]).trim());
  // A title above the code can be off by a space, which means nothing there.
  const lead = /^ ?(?! )/.exec(lines[rights[0]!.line - offset]!.slice(column))?.[0].length ?? 0;
  return [
    ...lefts.map((slice) => ({ ...slice, to: parted[slice.line - offset] })),
    BLANK,
    ...rights.map((slice, i) => ({
      ...slice,
      from: parted[slice.line - offset]! + (i === 0 ? lead : 0),
    })),
  ];
};

const readingOrder = (lines: string[]): Slice[] => {
  const out: Slice[] = [];
  let start = 0;
  const flush = (end: number) => {
    if (end > start) out.push(...stackGroup(lines.slice(start, end), start));
  };
  lines.forEach((line, i) => {
    if (line.trim()) return;
    flush(i);
    out.push(BLANK);
    start = i + 1;
  });
  flush(lines.length);
  return out;
};

const inked = (text: string) => [...text.replace(/\s+/g, '')].length;

/**
 * A listing can set two pieces of code side by side. A narrow screen wraps
 * such lines and mixes the two up, so put one after the other instead. The
 * colours, one for each character that isn't a space, move with the text.
 */
export const stackCode = <T>(
  lines: string[],
  inks: T[] | undefined,
): { lines: string[]; inks: T[] | undefined } => {
  const order = readingOrder(lines);
  let total = 0;
  const before = lines.map((line) => {
    const count = total;
    total += inked(line);
    return count;
  });
  return {
    lines: order.map(({ line, from, to }) =>
      line === undefined ? '' : lines[line]!.slice(from, to).trimEnd(),
    ),
    inks:
      inks &&
      order.flatMap(({ line, from, to }) => {
        if (line === undefined) return [];
        const start = before[line]! + inked(lines[line]!.slice(0, from));
        return inks.slice(start, start + inked(lines[line]!.slice(from, to)));
      }),
  };
};

export const stackColumns = (lines: string[]): string[] => stackCode(lines, undefined).lines;
