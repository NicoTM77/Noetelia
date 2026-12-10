// Source-mapped text, character classes and escape/reference decoding (noetelia-markdown-1.md §2, §4.1).

import type { ErrorCode, ErrorDetails } from './types.ts';

/**
 * A piece of text for the inline grammar together with, for every UTF-16 unit, the index of that
 * unit in the normalized source. Errors are located through `map`, so labels, table cells and
 * paragraphs (whose lines lost their container prefixes) report exact source positions.
 */
export interface InText {
  readonly text: string;
  readonly map: Int32Array;
  /** Source index where an empty text would stand (used for empty spans). */
  readonly origin: number;
}

export function identityText(source: string, start: number, end: number): InText {
  const map = new Int32Array(end - start);
  for (let i = 0; i < map.length; i += 1) map[i] = start + i;
  return { text: source.slice(start, end), map, origin: start };
}

export function sliceText(t: InText, a: number, b: number): InText {
  const origin = a < t.map.length ? (t.map[a] ?? t.origin) : srcEnd(t, t.text.length);
  return { text: t.text.slice(a, b), map: t.map.subarray(a, b), origin };
}

/** Source index of the unit at `i` (for `i` at the end: just after the last unit). */
export function srcStart(t: InText, i: number): number {
  const v = t.map[i];
  if (v !== undefined) return v;
  return t.map.length > 0 ? (t.map[t.map.length - 1] ?? t.origin) + 1 : t.origin;
}

/** Source index just after the unit at `e - 1` (end of a half-open range ending at `e`). */
export function srcEnd(t: InText, e: number): number {
  if (e <= 0) return t.origin;
  const v = t.map[Math.min(e, t.map.length) - 1];
  return v === undefined ? t.origin : v + 1;
}

// ---------------------------------------------------------------- character classes

export const ASCII_PUNCT = '!"#$%&\'()*+,-./:;<=>?@[\\]^_`{|}~';

export function isAsciiPunct(ch: string | undefined): boolean {
  return ch?.length === 1 && ASCII_PUNCT.includes(ch);
}

const UNICODE_WS = /^[\p{Zs}\t\n\f\r]$/u;
const UNICODE_PUNCT = /^[\p{P}\p{S}]$/u;

export function isUnicodeWhitespace(ch: string): boolean {
  return UNICODE_WS.test(ch);
}
export function isUnicodePunct(ch: string): boolean {
  return UNICODE_PUNCT.test(ch);
}

/** Code point (as a string) ending just before UTF-16 index `i`; `'\n'` at the start. */
export function charBefore(s: string, i: number): string {
  if (i <= 0) return '\n';
  const lo = s.charCodeAt(i - 1);
  if (lo >= 0xdc00 && lo <= 0xdfff && i >= 2) {
    const hi = s.charCodeAt(i - 2);
    if (hi >= 0xd800 && hi <= 0xdbff) return s.slice(i - 2, i);
  }
  return s.charAt(i - 1);
}

/** Code point (as a string) starting at UTF-16 index `i`; `'\n'` past the end. */
export function charAfter(s: string, i: number): string {
  if (i >= s.length) return '\n';
  const hi = s.charCodeAt(i);
  if (hi >= 0xd800 && hi <= 0xdbff && i + 1 < s.length) {
    const lo = s.charCodeAt(i + 1);
    if (lo >= 0xdc00 && lo <= 0xdfff) return s.slice(i, i + 2);
  }
  return s.charAt(i);
}

export function isSpaceOrTab(ch: string | undefined): boolean {
  return ch === ' ' || ch === '\t';
}

/** Number of Unicode code points. */
export function cpLength(s: string): number {
  let n = 0;
  for (let i = 0; i < s.length; i += 1) {
    const c = s.charCodeAt(i);
    if (c >= 0xd800 && c <= 0xdbff) {
      const d = s.charCodeAt(i + 1);
      if (d >= 0xdc00 && d <= 0xdfff) i += 1;
    }
    n += 1;
  }
  return n;
}

/** `Cc` characters other than TAB and LF, and lone surrogates, as raw source characters (§2.3). */
export function isForbiddenRaw(code: number): boolean {
  if (code === 9 || code === 10) return false;
  return code <= 0x1f || (code >= 0x7f && code <= 0x9f) || (code >= 0xd800 && code <= 0xdfff);
}

/** Forbidden as the target of a numeric character reference: `Cc`, surrogates, non-characters. */
export function isForbiddenCodePoint(code: number): boolean {
  if (isForbiddenRaw(code)) return true;
  if (code >= 0xfdd0 && code <= 0xfdef) return true;
  return (code & 0xfffe) === 0xfffe && code <= 0x10ffff;
}

// ---------------------------------------------------------------- character references (§4.1)

const NAMED: Readonly<Record<string, string>> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
};

export interface CharRef {
  /** Decoded text (the literal reference text when it is forbidden). */
  value: string;
  /** Length of the reference in UTF-16 units, including `&` and `;`. */
  length: number;
  /** True when the reference denotes a character that must not occur (§2.3). */
  forbidden: boolean;
}

/** Parses a character reference at `s[i]` (`&`), or returns null when there is none. */
export function parseCharRef(s: string, i: number): CharRef | null {
  if (s.charCodeAt(i) !== 38) return null;
  let semi = -1;
  for (let j = i + 2; j <= i + 10 && j < s.length; j += 1) {
    if (s.charCodeAt(j) === 59) {
      semi = j;
      break;
    }
  }
  if (semi < 0) return null;
  const body = s.slice(i + 1, semi);
  const length = semi - i + 1;
  const named = NAMED[body];
  if (named !== undefined && Object.hasOwn(NAMED, body)) {
    return { value: named, length, forbidden: false };
  }
  let code: number;
  if (/^#[0-9]{1,7}$/.test(body)) code = Number.parseInt(body.slice(1), 10);
  else if (/^#[xX][0-9a-fA-F]{1,6}$/.test(body)) code = Number.parseInt(body.slice(2), 16);
  else return null;
  if (isForbiddenCodePoint(code)) return { value: s.slice(i, semi + 1), length, forbidden: true };
  if (code > 0x10ffff) return { value: '\uFFFD', length, forbidden: false };
  return { value: String.fromCodePoint(code), length, forbidden: false };
}

export type Report = (code: ErrorCode, start: number, end: number, details?: ErrorDetails) => void;

/**
 * Decodes backslash escapes and character references of `t[a, b)` (link destinations, §4.5).
 * A forbidden numeric reference is reported (`invalid_character`) and kept literally so that it
 * "never hides or causes another error" (§2.3).
 */
export function decodeEscapes(t: InText, a: number, b: number, report: Report): string {
  const s = t.text;
  let out = '';
  let i = a;
  while (i < b) {
    const c = s.charAt(i);
    if (c === '\\' && i + 1 < b && isAsciiPunct(s.charAt(i + 1))) {
      out += s.charAt(i + 1);
      i += 2;
    } else if (c === '&') {
      const ref = parseCharRef(s, i);
      if (ref !== null && i + ref.length <= b) {
        if (ref.forbidden) report('invalid_character', srcStart(t, i), srcEnd(t, i + ref.length));
        out += ref.value;
        i += ref.length;
      } else {
        out += c;
        i += 1;
      }
    } else {
      out += c;
      i += 1;
    }
  }
  return out;
}
