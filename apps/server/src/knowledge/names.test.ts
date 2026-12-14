import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

import { escapeLike, normalizeName } from './names.ts';

/**
 * The server's name normalization against the shared vectors of `spec/markdown/vectors/names.json`
 * (names-1.md §1; D-018). The tag and alias limit is 64 code points; the `apply` vectors belong to
 * the alias/tag-set rules and are exercised end to end by `tags.integration.test.ts`.
 */

interface NormalizeCase {
  id: string;
  op: 'normalize' | 'apply';
  input: { name: string };
  expected: { display?: string; key?: string; error?: { details: { reason: string } } };
}

const vectors = JSON.parse(
  readFileSync(new URL('../../../../spec/markdown/vectors/names.json', import.meta.url), 'utf8'),
) as { cases: NormalizeCase[] };

describe('normalizeName', () => {
  for (const vector of vectors.cases.filter((candidate) => candidate.op === 'normalize')) {
    it(`vector ${vector.id}`, () => {
      const result = normalizeName(vector.input.name, 64);
      if (vector.expected.error !== undefined) {
        expect(result).toEqual({ ok: false, reason: vector.expected.error.details.reason });
      } else {
        expect(result).toEqual({
          ok: true,
          display: vector.expected.display,
          key: vector.expected.key,
        });
      }
    });
  }

  it('counts code points, not UTF-16 units, against the limit', () => {
    const astral = '\u{1F9E0}'.repeat(64);
    expect(normalizeName(astral, 64)).toMatchObject({ ok: true });
    expect(normalizeName(`${astral}\u{1F9E0}`, 64)).toEqual({ ok: false, reason: 'too_long' });
  });

  it('measures the display form, so a decomposed name is not longer than its composition', () => {
    const decomposed = 'A\u030a'.repeat(64);
    expect(normalizeName(decomposed, 64)).toMatchObject({ ok: true });
  });

  it('accepts a longer folder name and keeps format characters', () => {
    expect(normalizeName('x'.repeat(120), 120)).toMatchObject({ ok: true });
    expect(normalizeName('x'.repeat(121), 120)).toEqual({ ok: false, reason: 'too_long' });
    expect(normalizeName('a\u200Db', 64)).toMatchObject({ ok: true, display: 'a\u200Db' });
  });
});

describe('escapeLike', () => {
  it('escapes the pattern characters so that a prefix search is literal', () => {
    expect(escapeLike('100%_done\\')).toBe('100\\%\\_done\\\\');
    expect(escapeLike('plain')).toBe('plain');
  });
});
