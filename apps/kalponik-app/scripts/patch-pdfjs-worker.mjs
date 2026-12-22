// Fixes to what PDF.js's worker says about text, for the PDF to EPUB converter.
// They apply only to `getTextContent({ includeMarkedContent: true })`, which
// the reader itself doesn't use.
//
// 1. PDF.js reads the spelling that a PDF gives for a piece of text
//    (/ActualText) but doesn't pass it on. Chrome's PDFs need it: many of
//    their Bangla glyphs have no character of their own.
// 2. It takes a glyph for a joined letter, such as Bangla "pra", for a mark
//    without a width, because there is a mark among its characters.
import { readFileSync, writeFileSync } from 'node:fs';

const PATCHES = [
  [
    /(async getTextContent\(\{[^}]*?includeMarkedContent:(\w+)=[^}]*\}\)\{)/g,
    (_match, before, marked) => `${before}const markedContent=${marked};`,
  ],
  [
    /((\w+)\[1\]instanceof (\w+)\?\2\[1\]\.get\("MCID"\):null;\w+\.items\.push\(\{type:"beginMarkedContentProps",id:[^{}]*\$\{[^{}]*\}[^{}]*\$\{[^{}]*\}[^{}]*)\}\)/g,
    (_match, before, args, dict) =>
      `${before},actualText:(t=>"string"==typeof t?t:null)(${args}[1]instanceof ${dict}?${args}[1].get("ActualText"):null)})`,
  ],
  [
    /(\{category:(\w+),originalCharCode:\w+\}=(\w+);)/g,
    (_match, before, category, glyph) =>
      `${before}const zeroWidth=${category}.isZeroWidthDiacritic&&!(markedContent&&/^\\P{Mn}/u.test(${glyph}.unicode));`,
  ],
  [/!\w+\.isZeroWidthDiacritic(?=&&!compareWithLastPosition)/g, () => '!zeroWidth'],
  [/\w+\.isZeroWidthDiacritic(?=&&\(\w+=0\))/g, () => 'zeroWidth'],
];

const path = process.argv[2];
let source = readFileSync(path, 'utf8');
if (source.includes('const markedContent=')) process.exit();
for (const [pattern, replacement] of PATCHES) {
  const found = source.match(pattern)?.length ?? 0;
  // A new PDF.js may be written differently: say so instead of losing text.
  if (found !== 1) throw new Error(`Found ${found} places, not 1, in ${path} for ${pattern}`);
  source = source.replace(pattern, replacement);
}
writeFileSync(path, source);
