import type { SniffKey } from './policy.ts';

/**
 * Content sniffing of an upload (docs/MEDIA_STORAGE.md §2.1): the first matching signature wins
 * and must equal the declared type. The declared `Content-Type` is never trusted on its own.
 */

/** What the leading bytes look like; `html` is reported separately so it is refused by name. */
export type Sniffed = Exclude<SniffKey, 'mp4-video' | 'mp4-audio'> | 'mp4' | 'html' | 'unknown';

/** The number of leading bytes `sniff` needs. */
export const SNIFF_HEAD_BYTES = 1024;

const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

function startsWith(bytes: Uint8Array, signature: readonly number[], offset = 0): boolean {
  return signature.every((value, index) => bytes[offset + index] === value);
}

function ascii(bytes: Uint8Array, start: number, end: number): string {
  let text = '';
  for (let i = start; i < Math.min(end, bytes.length); i += 1) {
    text += String.fromCharCode(bytes[i] ?? 0);
  }
  return text;
}

const HTML_MARKER =
  /^(?:<!doctype\s+html|<html[\s>]|<head[\s>]|<body[\s>]|<script[\s>]|<iframe[\s>]|<meta[\s>]|<title[\s>]|<style[\s>]|<a\s|<img\s|<form[\s>]|<div[\s>]|<p[\s>]|<h[1-6][\s>])/u;

/**
 * Classifies the first `SNIFF_HEAD_BYTES` bytes of a file. A PDF signature may sit anywhere in the
 * first 1024 bytes (MEDIA_STORAGE.md §2.1); every other binary signature is at the start.
 */
export function sniff(head: Uint8Array): Sniffed {
  if (startsWith(head, PNG)) return 'png';
  if (startsWith(head, [0xff, 0xd8, 0xff])) return 'jpeg';
  if (ascii(head, 0, 4) === 'RIFF' && ascii(head, 8, 12) === 'WEBP') return 'webp';
  const gif = ascii(head, 0, 6);
  if (gif === 'GIF87a' || gif === 'GIF89a') return 'gif';
  if (ascii(head, 4, 8) === 'ftyp') return 'mp4';
  if (/%PDF-[12]\./u.test(ascii(head, 0, SNIFF_HEAD_BYTES))) return 'pdf';

  // Text formats: tolerate a UTF-8 byte order mark and leading white space.
  let start = startsWith(head, [0xef, 0xbb, 0xbf]) ? 3 : 0;
  while (start < head.length && [0x20, 0x09, 0x0a, 0x0d].includes(head[start] ?? 0)) start += 1;
  const text = ascii(head, start, start + 512).toLowerCase();
  if (HTML_MARKER.test(text)) return 'html';
  if (/^(?:<\?xml[\s?]|<svg[\s>]|<!--|<!doctype\s+svg)/u.test(text)) return 'svg';
  if (text.startsWith('<')) return 'html';
  return 'unknown';
}

/** Whether the sniffed signature is the one the declared type requires. */
export function matchesDeclared(sniffed: Sniffed, expected: SniffKey): boolean {
  if (expected === 'mp4-video' || expected === 'mp4-audio') return sniffed === 'mp4';
  return sniffed === expected;
}
