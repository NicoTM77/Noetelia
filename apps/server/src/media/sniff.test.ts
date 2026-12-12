import { describe, expect, it } from 'vitest';

import { MARKER, SVG_PLAIN, gif, jpeg, mp4, H264, pdf, png, webp } from '../test/media-fixtures.ts';
import { matchesDeclared, sniff, SNIFF_HEAD_BYTES, type Sniffed } from './sniff.ts';

/** Declared type versus actual bytes: the first matching signature wins (MEDIA_STORAGE.md §2.1). */

const head = (bytes: Uint8Array | string): Uint8Array =>
  Uint8Array.from(Buffer.from(bytes).subarray(0, SNIFF_HEAD_BYTES));

describe('sniff', () => {
  it('names each allow-listed format by its signature', async () => {
    expect(sniff(head(await png()))).toBe('png');
    expect(sniff(head(await jpeg()))).toBe('jpeg');
    expect(sniff(head(await webp()))).toBe('webp');
    expect(sniff(head(gif()))).toBe('gif');
    expect(sniff(head(SVG_PLAIN))).toBe('svg');
    expect(sniff(head(`\ufeff  \n<?xml version="1.0"?><svg/>`))).toBe('svg');
    expect(sniff(head(mp4({ tracks: [H264] })))).toBe('mp4');
    expect(sniff(head(pdf()))).toBe('pdf');
  });

  it('finds a PDF signature anywhere in the first 1024 bytes, not later', () => {
    expect(sniff(head(`${'x'.repeat(1000)}%PDF-1.7`))).toBe('pdf');
    expect(sniff(head(`${'x'.repeat(1100)}%PDF-1.7`))).toBe('unknown');
    expect(sniff(head('%PDF-3.0'))).toBe('unknown');
  });

  it('calls HTML by name, including the shapes that hide behind an SVG type', () => {
    for (const html of [
      '<!DOCTYPE html><html></html>',
      '<html><body></body></html>',
      '  \n<script>alert(1)</script>',
      '<HTML>',
      '<iframe src="x">',
      '<img src=x onerror=alert(1)>',
      '<b>bold</b>',
    ]) {
      expect(sniff(head(html)), html).toBe('html');
    }
  });

  it('knows nothing it cannot name', () => {
    for (const other of ['', 'GIF', 'plain text', '{"json": true}', '\u0000\u0000\u0000']) {
      expect(sniff(head(other)), other).toBe('unknown');
    }
  });

  it('does not let a polyglot choose its type: the first signature wins', async () => {
    // A PNG followed by HTML is a PNG; an HTML page that mentions a PNG signature later is HTML.
    expect(sniff(head(Buffer.concat([await png(), Buffer.from(`<html>${MARKER}`)])))).toBe('png');
    expect(sniff(head(`<html>\u0089PNG</html>`))).toBe('html');
  });
});

describe('matchesDeclared', () => {
  const kinds: [Sniffed, string[]][] = [
    ['png', ['png']],
    ['jpeg', ['jpeg']],
    ['webp', ['webp']],
    ['gif', ['gif']],
    ['svg', ['svg']],
    ['pdf', ['pdf']],
    ['mp4', ['mp4-video', 'mp4-audio']],
  ];
  const expectations = [
    'png',
    'jpeg',
    'webp',
    'gif',
    'svg',
    'pdf',
    'mp4-video',
    'mp4-audio',
  ] as const;

  it.each(kinds)('%s satisfies only its own declared type', (found, accepted) => {
    for (const expected of expectations) {
      expect(matchesDeclared(found, expected), `${found} vs ${expected}`).toBe(
        accepted.includes(expected),
      );
    }
  });

  it('never satisfies a declared type with html or unknown bytes', () => {
    for (const expected of expectations) {
      expect(matchesDeclared('html', expected)).toBe(false);
      expect(matchesDeclared('unknown', expected)).toBe(false);
    }
  });
});
