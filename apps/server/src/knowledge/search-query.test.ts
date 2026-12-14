import { describe, expect, it } from 'vitest';

import { checkQueryText, parseSearchQuery, QUERY_MAX_LENGTH } from './search-query.ts';
import { snippetOf } from './search.ts';

/**
 * The query syntax of `search.query` (docs/API_SPECIFICATION.md §14.3, UN-SEARCH-03): the split of
 * a web-search query into its positive part and its exclusions, and every syntax error.
 */

const ok = (query: string) => {
  const parsed = parseSearchQuery(query);
  if (parsed.problem !== undefined) throw new Error(`unexpected ${parsed.problem}`);
  return parsed;
};
const problem = (query: string) => parseSearchQuery(query).problem;

describe('parseSearchQuery', () => {
  it('keeps a plain query as it is', () => {
    expect(ok('forgetting curve')).toEqual({
      positive: 'forgetting curve',
      relaxed: 'forgetting or curve',
      negative: undefined,
      words: 'forgetting curve',
    });
  });

  it('splits exclusions from the positive part, words and phrases alike', () => {
    expect(ok('hund -katze "graue maus" -"rote wurst" -maus')).toEqual({
      positive: 'hund "graue maus"',
      relaxed: 'hund or "graue maus"',
      negative: 'katze or "rote wurst" or maus',
      words: 'hund graue maus',
    });
  });

  it('keeps OR in the positive part and drops it from the terms of the field choice', () => {
    const parsed = ok('jumps OR sleeps or runs');
    expect(parsed.positive).toBe('jumps OR sleeps or runs');
    expect(parsed.relaxed).toBe('jumps or sleeps or runs');
  });

  it('negates only a dash that starts a term', () => {
    expect(ok('e-mail well-known x -y')).toMatchObject({
      positive: 'e-mail well-known x',
      negative: 'y',
    });
    // a dash followed by a space is plain text
    expect(ok('a - b')).toMatchObject({ positive: 'a - b', negative: undefined });
    // a quote inside a word starts a phrase
    expect(ok('foo"bar baz"')).toMatchObject({ positive: 'foo "bar baz"' });
  });

  it('treats the white space of any kind as a separator', () => {
    expect(ok('a\tb\nc\u00a0-d')).toMatchObject({ positive: 'a b c', negative: 'd' });
  });

  it.each([
    ['"open', 'unbalanced_quote'],
    ['a "b" "c', 'unbalanced_quote'],
    ['-"open', 'unbalanced_quote'],
    ['-a', 'exclusions_only'],
    ['-a -"b c"', 'exclusions_only'],
    ['or -a', 'exclusions_only'],
    ['', 'required'],
    [' \t\n ', 'required'],
    ['a'.repeat(QUERY_MAX_LENGTH + 1), 'too_long'],
    ['😀'.repeat(QUERY_MAX_LENGTH + 1), 'too_long'],
    ['a\u0000b', 'invalid_format'],
    ['a\u001bb', 'invalid_format'],
    ['a\ud800b', 'invalid_format'],
  ])('reports %j as %s', (query, code) => {
    expect(problem(query)).toBe(code);
  });

  it('accepts the longest query, counted in code points', () => {
    expect(problem('a'.repeat(QUERY_MAX_LENGTH))).toBeUndefined();
    expect(problem('😀'.repeat(QUERY_MAX_LENGTH))).toBeUndefined();
  });

  it('accepts a lone dash, lone quotes in pairs and operators as words', () => {
    expect(problem('-')).toBeUndefined();
    expect(problem('""')).toBeUndefined();
    expect(problem('or')).toBeUndefined();
    expect(problem('&|!<->:*()')).toBeUndefined();
  });

  it('checks the text of a query that is no web-search syntax (title_prefix) only for bounds', () => {
    expect(checkQueryText('"open')).toBeUndefined();
    expect(checkQueryText('-only')).toBeUndefined();
    expect(checkQueryText('')?.problem).toBe('required');
    expect(checkQueryText('a'.repeat(QUERY_MAX_LENGTH + 1))?.problem).toBe('too_long');
    expect(checkQueryText('a\u0000')?.problem).toBe('invalid_format');
  });
});

describe('snippetOf', () => {
  const marks = ['\uE000', '\uE001'] as const;

  it('turns the markers into ranges of UTF-16 code units and removes them', () => {
    const snippet = snippetOf('alpha \uE000beta\uE001 gamma \uE000delta\uE001', marks);
    expect(snippet.text).toBe('alpha beta gamma delta');
    expect(snippet.highlights).toEqual([
      { start: 6, end: 10 },
      { start: 17, end: 22 },
    ]);
  });

  it('counts a character outside the BMP as two units', () => {
    const snippet = snippetOf('😀 \uE000hit\uE001', marks);
    expect(snippet.text).toBe('😀 hit');
    expect(snippet.highlights).toEqual([{ start: 3, end: 6 }]);
    expect(snippet.text.slice(3, 6)).toBe('hit');
  });

  it('never produces an empty or unclosed range', () => {
    expect(snippetOf('a \uE000\uE001 b', marks).highlights).toEqual([]);
    expect(snippetOf('a \uE000b', marks).highlights).toEqual([]);
    expect(snippetOf('a b\uE001', marks).highlights).toEqual([]);
  });

  it('bounds the text to 600 units around the first hit and the ranges to 50', () => {
    const text = `${'x'.repeat(2000)}\uE000hit\uE001${'y'.repeat(2000)}`;
    const snippet = snippetOf(text, marks);
    expect(snippet.text.length).toBe(600);
    expect(snippet.highlights).toHaveLength(1);
    const range = snippet.highlights[0];
    expect(snippet.text.slice(range?.start, range?.end)).toBe('hit');

    const many = Array.from({ length: 80 }, () => '\uE000a\uE001 ').join('');
    const bounded = snippetOf(many, marks);
    expect(bounded.highlights).toHaveLength(50);
    for (const [index, range] of bounded.highlights.entries()) {
      expect(range.start).toBe(index * 2);
      expect(range.end).toBe(index * 2 + 1);
    }
  });

  it('does not cut a surrogate pair at the edge of the window', () => {
    const text = `${'😀'.repeat(400)}\uE000hit\uE001${'😀'.repeat(400)}`;
    const snippet = snippetOf(text, marks);
    expect(snippet.text.length).toBeLessThanOrEqual(600);
    expect(snippet.text.isWellFormed()).toBe(true);
    const range = snippet.highlights[0];
    expect(snippet.text.slice(range?.start, range?.end)).toBe('hit');
  });
});
