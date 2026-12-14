import { describe, expect, it } from 'vitest';

import type { ValidationItem } from '../http/problem.ts';
import { likePattern } from './read-provenance.ts';
import { applyCslPatch, checkCsl, mergeCslPatch, readSourceCreate } from './source-input.ts';

/**
 * The CSL profile of sources (docs/SOURCE_PROVENANCE.md §2; card v0.2-5): which CSL-JSON is
 * accepted, what the relational columns derive from it, and that nothing a hostile client sends
 * is echoed, stored as a dangerous URL or left unbounded.
 */

function check(value: unknown) {
  const issues: ValidationItem[] = [];
  const derived = checkCsl(value, '/csl', issues);
  return { derived, issues: issues.map((item) => `${item.path} ${item.code}`) };
}

describe('derivation from the CSL-JSON', () => {
  it('derives title, authors, year, URL and language', () => {
    expect(
      check({
        title: ' A Title ',
        author: [
          { family: 'Taiz', given: 'Lincoln' },
          { literal: 'WHO' },
          { family: 'Only-Family' },
          { given: 'Only-Given' },
        ],
        issued: { 'date-parts': [[1999, 12, 31]] },
        URL: 'https://example.org/a?b=c#d',
        language: 'de',
      }),
    ).toEqual({
      derived: {
        title: 'A Title',
        authors: ['Lincoln Taiz', 'WHO', 'Only-Family', 'Only-Given'],
        year: 1999,
        url: 'https://example.org/a?b=c#d',
        language: 'de',
      },
      issues: [],
    });
  });

  it('takes the year of a date range from its first part, or from a raw or literal date', () => {
    expect(check({ title: 't', issued: { 'date-parts': [[2001], [2003]] } }).derived?.year).toBe(
      2001,
    );
    expect(check({ title: 't', issued: { raw: '2015-06-01' } }).derived?.year).toBe(2015);
    expect(check({ title: 't', issued: { literal: 'Spring 2015' } }).derived?.year).toBeNull();
    expect(check({ title: 't', issued: { 'date-parts': [[0]] } }).derived?.year).toBe(0);
    expect(check({ title: 't' }).derived).toEqual({
      title: 't',
      authors: [],
      year: null,
      url: null,
      language: null,
    });
  });

  it('keeps variables it does not interpret', () => {
    const csl = { title: 't', 'container-title': 'J', custom: { nested: [1, true, null] } };
    expect(check(csl).issues).toEqual([]);
  });
});

describe('refusals', () => {
  it.each([
    ['javascript:alert(1)'],
    ['data:text/html,x'],
    ['ftp://example.org/file'],
    ['file:///etc/passwd'],
    ['https://user:pass@example.org/'],
    ['//example.org/x'],
    ['example.org'],
    [`https://example.org/${'a'.repeat(2100)}`],
  ])('the URL %s', (url) => {
    const result = check({ title: 't', URL: url });
    expect(result.derived).toBeUndefined();
    expect(result.issues.length).toBeGreaterThan(0);
    expect(result.issues[0]).toMatch(/^\/csl\/URL /u);
  });

  it.each([
    ['a non-object', 'text'],
    ['an array', [{ title: 't' }]],
    ['null', null],
    ['a missing title', {}],
    ['a numeric title', { title: 5 }],
    ['a title of control characters', { title: '\u0000' }],
    ['an unpaired surrogate', { title: 'x\ud800y' }],
    ['a long title', { title: 'x'.repeat(501) }],
    ['a bad date part', { title: 't', issued: { 'date-parts': [[10000]] } }],
    ['a month of 0', { title: 't', issued: { 'date-parts': [[2020, 0]] } }],
    ['too many date parts', { title: 't', issued: { 'date-parts': [[1], [2], [3]] } }],
    ['a string date part', { title: 't', issued: { 'date-parts': [['2020']] } }],
    ['authors that are not an array', { title: 't', author: 'Someone' }],
    ['a name with a number', { title: 't', author: [{ family: 3 }] }],
    [
      'too many authors',
      { title: 't', author: Array.from({ length: 101 }, () => ({ literal: 'a' })) },
    ],
    ['an invalid language', { title: 't', language: '1x' }],
    ['a non-finite number', { title: 't', volume: Number.POSITIVE_INFINITY }],
  ])('%s', (_name, value) => {
    const result = check(value);
    expect(result.derived).toBeUndefined();
    expect(result.issues.length).toBeGreaterThan(0);
  });

  it('bounds the derived "given family" name to 200 characters, as SourceSummary.authors does', () => {
    const over = check({
      title: 't',
      author: [{ given: 'G'.repeat(150), family: 'F'.repeat(150) }],
    });
    expect(over.derived).toBeUndefined();
    expect(over.issues).toEqual(['/csl/author/0 too_long']);
    const oneOver = check({
      title: 't',
      author: [{ given: 'G'.repeat(100), family: 'F'.repeat(100) }],
    });
    expect(oneOver.issues).toEqual(['/csl/author/0 too_long']);
    const exact = check({
      title: 't',
      author: [{ given: 'G'.repeat(100), family: 'F'.repeat(99) }],
    });
    expect(exact.issues).toEqual([]);
    expect(exact.derived?.authors[0]).toHaveLength(200);
    const literal = check({ title: 't', author: [{ literal: 'L'.repeat(200) }] });
    expect(literal.derived?.authors[0]).toHaveLength(200);
  });

  it('never echoes the offending value', () => {
    const issues: ValidationItem[] = [];
    checkCsl({ title: 't', URL: 'javascript:steal(document.cookie)' }, '/csl', issues);
    expect(JSON.stringify(issues)).not.toContain('steal');
  });

  it('reports a bad member name and does not accept an empty one', () => {
    expect(check(JSON.parse('{"title":"t","":1}')).derived).toBeUndefined();
    expect(check({ title: 't', ['k'.repeat(101)]: 1 }).derived).toBeUndefined();
  });
});

describe('the csl merge patch of a source update (RFC 7396)', () => {
  const stored = {
    title: 'Plant Physiology',
    author: [{ family: 'Taiz' }],
    issued: { 'date-parts': [[2015]] },
    custom: { keep: 1, drop: 2, deep: { a: 1 } },
  };

  it('keeps members the patch does not name, merges objects, replaces arrays, null deletes', () => {
    expect(mergeCslPatch(stored, { title: 'New' })).toEqual({ ...stored, title: 'New' });
    expect(mergeCslPatch(stored, { custom: { drop: null, deep: { b: 2 } } })).toEqual({
      ...stored,
      custom: { keep: 1, deep: { a: 1, b: 2 } },
    });
    expect(mergeCslPatch(stored, { author: [{ literal: 'X' }] })).toEqual({
      ...stored,
      author: [{ literal: 'X' }],
    });
    expect(mergeCslPatch(stored, { issued: null, nothing: null })).toEqual({
      title: stored.title,
      author: stored.author,
      custom: stored.custom,
    });
  });

  it('merges into a non-object by dropping the null members of the patch (RFC 7396 §2)', () => {
    expect(mergeCslPatch({ a: 'text' }, { a: { b: 1, c: null } })).toEqual({ a: { b: 1 } });
    expect(mergeCslPatch({ a: { b: 1 } }, { a: 'text' })).toEqual({ a: 'text' });
    expect(mergeCslPatch({ a: [1, 2] }, { a: [3] })).toEqual({ a: [3] });
  });

  it('does not modify its input and keeps a __proto__ member as plain data', () => {
    const before = JSON.stringify(stored);
    mergeCslPatch(stored, { title: 'x', custom: { drop: null } });
    expect(JSON.stringify(stored)).toBe(before);
    const patch = JSON.parse('{"__proto__":{"polluted":"yes"}}') as object;
    const merged = mergeCslPatch({ title: 't' }, patch) as Record<string, unknown>;
    expect(Object.keys(merged).sort()).toEqual(['__proto__', 'title']);
    expect(Object.getPrototypeOf(merged)).toBe(Object.prototype);
    expect(({} as Record<string, unknown>)['polluted']).toBeUndefined();
  });

  it('validates the merged result and derives the columns from it', () => {
    const issues: ValidationItem[] = [];
    const ok = applyCslPatch(stored, { title: 'New' }, issues);
    expect(ok?.derived).toMatchObject({ title: 'New', authors: ['Taiz'], year: 2015 });
    expect(issues).toEqual([]);
    const bad = applyCslPatch(stored, { title: null }, issues);
    expect(bad).toBeUndefined();
    expect(issues.map((item) => `${item.path} ${item.code}`)).toEqual(['/csl/title required']);
  });
});

describe('readSourceCreate', () => {
  it('reads a complete request', () => {
    const issues: ValidationItem[] = [];
    const input = readSourceCreate(
      {
        type: 'book',
        csl: { title: 'T' },
        notes: 'n',
        private_copy_media_id: '0193a5c4-7e10-7a3b-8c2d-4f5e6a7b8d01',
        tag_ids: [],
      },
      issues,
    );
    expect(issues).toEqual([]);
    expect(input).toMatchObject({
      type: 'book',
      notes: 'n',
      privateCopyMediaId: '0193a5c4-7e10-7a3b-8c2d-4f5e6a7b8d01',
      tagIds: [],
      derived: { title: 'T' },
    });
  });

  it('refuses everything else with located issues', () => {
    for (const body of [null, [], 'x', 5, { type: 'book' }, { csl: {} }, { type: 'x', csl: {} }]) {
      const issues: ValidationItem[] = [];
      expect(readSourceCreate(body, issues)).toBeUndefined();
      expect(issues.length).toBeGreaterThan(0);
    }
  });
});

describe('likePattern', () => {
  it('matches the text literally: backslash, percent and underscore are escaped', () => {
    expect(likePattern('plain')).toBe('%plain%');
    expect(likePattern('50%_off\\')).toBe('%50\\%\\_off\\\\%');
    expect(likePattern("a'b")).toBe("%a'b%");
  });
});
