import { describe, expect, it } from 'vitest';

import { decodeCursor, encodeCursor, type CursorBinding } from './pagination.ts';
import { ApiError } from './problem.ts';
import { parseQueryInto, type QuerySpec } from './query.ts';
import { Issues } from './validate.ts';

const ID = '0193a5c4-7e10-7a3b-8c2d-4f5e6a7b8c9d';
const spec = {
  limit: { kind: 'integer', min: 1, max: 200 },
  cursor: { kind: 'string', maxLength: 16, pattern: /^[A-Za-z0-9_-]+$/u },
  flag: { kind: 'boolean' },
  one: { kind: 'uuid' },
  mode: { kind: 'enum', values: ['a', 'b'] },
  ids: { kind: 'uuid_list', maxItems: 2 },
  include: { kind: 'enum_list', values: ['document'], maxItems: 1 },
} as const satisfies QuerySpec;

function run(query: string) {
  const issues = new Issues();
  const values = parseQueryInto(`/x${query}`, spec, issues);
  return { values, items: issues.items.map((item) => `${item.path}:${item.code}`).sort() };
}

describe('parseQueryInto', () => {
  it('returns typed values of valid parameters', () => {
    expect(
      run(`?limit=5&flag=true&one=${ID}&mode=b&ids=${ID}&include=document&cursor=abc_-`),
    ).toEqual({
      values: {
        limit: 5,
        flag: true,
        one: ID,
        mode: 'b',
        ids: [ID],
        include: ['document'],
        cursor: 'abc_-',
      },
      items: [],
    });
    expect(run('')).toEqual({ values: {}, items: [] });
  });

  it('reports every problem at once and never clamps', () => {
    expect(
      run(`?limit=201&flag=1&one=x&mode=c&ids=${ID}&ids=${ID}&ids=${ID}&cursor=a.b&nope=1`).items,
    ).toEqual(
      [
        '/limit:out_of_range',
        '/flag:invalid_format',
        '/one:invalid_format',
        '/mode:not_one_of',
        '/ids:too_many_items',
        '/cursor:invalid_format',
        '/nope:unknown_parameter',
      ].sort(),
    );
  });

  it('rejects repeated single-valued parameters, non-canonical integers and repeated list values', () => {
    expect(run('?limit=1&limit=2').items).toEqual(['/limit:duplicate_parameter']);
    for (const limit of ['01', '+1', '1.0', ' 1', '1e1', '']) {
      expect(run(`?limit=${encodeURIComponent(limit)}`).items, limit).toEqual([
        '/limit:invalid_format',
      ]);
    }
    expect(run(`?ids=${ID}&ids=${ID}`).items).toEqual(['/ids:invalid_format']);
  });
});

describe('cursors', () => {
  const key = Buffer.from('k'.repeat(32));
  const binding: CursorBinding = {
    operation: 'article.list',
    params: { sort: 'title' },
    principalId: 'p1',
  };

  const problemOf = (action: () => unknown) => {
    try {
      action();
    } catch (error) {
      if (error instanceof ApiError) return error.errors?.[0];
      throw error;
    }
    return undefined;
  };

  it('round-trips a position bound to operation, parameters and principal', () => {
    const cursor = encodeCursor(key, binding, ['x', 3]);
    expect(cursor).toMatch(/^[A-Za-z0-9_-]+$/u);
    expect(decodeCursor(key, binding, cursor)).toEqual(['x', 3]);
  });

  it('refuses other parameters, another principal and another operation as a mismatch', () => {
    const cursor = encodeCursor(key, binding, ['x']);
    for (const other of [
      { ...binding, params: { sort: '-title' } },
      { ...binding, principalId: 'p2' },
      { ...binding, operation: 'section.list' },
    ]) {
      expect(problemOf(() => decodeCursor(key, other, cursor))?.code).toBe(
        'cursor_parameter_mismatch',
      );
    }
  });

  it('refuses tampered, truncated, foreign-key and undecodable cursors as invalid', () => {
    const cursor = encodeCursor(key, binding, ['x']);
    const forged = encodeCursor(Buffer.from('z'.repeat(32)), binding, ['x']);
    for (const bad of [
      `${cursor.slice(0, -1)}${cursor.endsWith('A') ? 'B' : 'A'}`,
      cursor.slice(5),
      forged,
      'x',
      '',
      '!!!',
    ]) {
      expect(problemOf(() => decodeCursor(key, binding, bad))?.code, bad).toBe('invalid_cursor');
    }
  });
});
