export interface FontTraits {
  bold: boolean;
  italic: boolean;
  mono: boolean;
  math: boolean;
}

/** PDF fonts carry no reliable style flags, so the PostScript name decides.
 *  The `CM…`/`SF…` patterns are TeX's Computer Modern families. */
export const fontTraits = (postScriptName: string): FontTraits => {
  const name = postScriptName.replace(/^[A-Z]{6}\+/, '');
  return {
    bold: /bold|black|heavy|semibold|demi|-medi|^(CM|SF)BX|^(CM|SF)SSBX/i.test(name),
    italic: /ital|obli|slanted|^(CM|SF)(BX)?(TI|SL)/i.test(name),
    mono: /mono|courier|menlo|consol|typewriter|inconsolata|sourcecode|firacode|^(CM|SF)TT|^(CM|SF)(SL|IT)TT/i.test(
      name,
    ),
    math: /math|^CM(MI|SY|EX|MIB|BSY)\d|^MS[AB]M\d|^EU[FSR]M\d/i.test(name),
  };
};
