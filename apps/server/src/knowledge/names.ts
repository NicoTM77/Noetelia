/**
 * Names of folders, tags and aliases: display form and comparison key (spec/markdown/names-1.md
 * §1, D-018). The same function defines "case-insensitive" for tag names, aliases, tag lookup and
 * the sibling names of folders; `spec/markdown/vectors/names.json` pins its observable behaviour.
 *
 * Only `Cc` is rejected. Format characters (zero-width joiners, bidirectional controls) are kept
 * on purpose (names-1.md §1): consumers render names as isolated plain text.
 */

export type NameFailure = 'control_character' | 'empty' | 'too_long';

export type NormalizedName =
  | { readonly ok: true; readonly display: string; readonly key: string }
  | { readonly ok: false; readonly reason: NameFailure };

const SPACE_RUN = /[\p{Zs}\p{Zl}\p{Zp}]+/gu;
const CONTROL = /\p{Cc}/u;

function collapse(value: string): string {
  return value.replace(SPACE_RUN, ' ').replace(/^ +| +$/gu, '');
}

/** Display form (stored and shown) and key (uniqueness and lookup identity) of `input`. */
export function normalizeName(input: string, maxLength: number): NormalizedName {
  if (CONTROL.test(input)) return { ok: false, reason: 'control_character' };
  const display = collapse(input.normalize('NFC'));
  if (display === '') return { ok: false, reason: 'empty' };
  if (Array.from(display).length > maxLength) return { ok: false, reason: 'too_long' };
  return { ok: true, display, key: collapse(input.normalize('NFKC').toLowerCase()) };
}

/** Escapes `\`, `%` and `_` so that `like … escape '\'` matches the text literally. */
export function escapeLike(text: string): string {
  return text.replaceAll('\\', '\\\\').replaceAll('%', '\\%').replaceAll('_', '\\_');
}
