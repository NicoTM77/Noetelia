import { describe, expect, it } from 'vitest';

import { ApiError, type ValidationItem } from './problem.ts';
import { jsonDepth, parseBody, parseQuery, parseUuidParam } from './validate.ts';

const shape = {
  username: { type: 'string', required: true, minLength: 1, maxLength: 5 },
  secret: { type: 'string', required: true, minLength: 2 },
  flag: { type: 'boolean', required: false },
} as const;

function issues(run: () => unknown): ValidationItem[] {
  try {
    run();
  } catch (error) {
    if (error instanceof ApiError && error.code === 'invalid_request')
      return [...(error.errors ?? [])];
    throw error;
  }
  throw new Error('expected a validation error');
}

describe('request bodies are strict and closed', () => {
  it('accepts a valid body and keeps optional members optional', () => {
    expect(parseBody({ username: 'owner', secret: 'xy' }, shape)).toEqual({
      username: 'owner',
      secret: 'xy',
    });
    expect(parseBody({ username: 'o', secret: 'xy', flag: true }, shape).flag).toBe(true);
  });

  it('reports all problems at once, with paths', () => {
    expect(
      issues(() => parseBody({ username: '', secret: 1, flag: 'yes', extra: 1 }, shape)),
    ).toEqual([
      { location: 'body', path: '/extra', code: 'unknown_field', message: 'Unknown member.' },
      {
        location: 'body',
        path: '/username',
        code: 'too_short',
        message: 'Must have at least 1 characters.',
      },
      { location: 'body', path: '/secret', code: 'invalid_type', message: 'Expected a string.' },
      { location: 'body', path: '/flag', code: 'invalid_type', message: 'Expected a boolean.' },
    ]);
  });

  it('requires members and a body', () => {
    expect(issues(() => parseBody({}, shape)).map((item) => `${item.path}:${item.code}`)).toEqual([
      '/username:required',
      '/secret:required',
    ]);
    expect(issues(() => parseBody(undefined, shape))).toEqual([
      { location: 'body', path: '', code: 'required', message: 'A request body is required.' },
    ]);
  });

  it('rejects non-object bodies', () => {
    for (const body of [[], 'text', 3, null]) {
      expect(issues(() => parseBody(body, shape))[0]).toMatchObject({
        path: '',
        code: 'invalid_type',
      });
    }
  });

  it('accepts an absent body for operations without members, but no members', () => {
    expect(parseBody(undefined, {})).toEqual({});
    expect(issues(() => parseBody({ x: 1 }, {}))).toMatchObject([
      { code: 'unknown_field', path: '/x' },
    ]);
  });

  it('counts code points and rejects lone surrogates', () => {
    expect(parseBody({ username: '🔐🔐🔐🔐🔐', secret: 'xy' }, shape).username).toBe('🔐🔐🔐🔐🔐');
    expect(
      issues(() => parseBody({ username: '🔐🔐🔐🔐🔐🔐', secret: 'xy' }, shape))[0],
    ).toMatchObject({
      code: 'too_long',
    });
    expect(issues(() => parseBody({ username: 'a\ud800', secret: 'xy' }, shape))[0]).toMatchObject({
      code: 'invalid_format',
    });
  });

  it('never echoes a rejected value', () => {
    const items = issues(() => parseBody({ username: 'toolongvalue-SECRET', secret: 'xy' }, shape));
    expect(JSON.stringify(items)).not.toContain('SECRET');
  });

  it('is not fooled by a prototype-polluting key', () => {
    const body = JSON.parse('{"username":"o","secret":"xy","__proto__":{"admin":true}}') as unknown;
    expect(issues(() => parseBody(body, shape))).toMatchObject([
      { code: 'unknown_field', path: '/__proto__' },
    ]);
  });
});

describe('query parameters', () => {
  const query = {
    limit: { type: 'integer', min: 1, max: 200 },
    cursor: { type: 'string', maxLength: 10, pattern: /^[a-z]+$/u },
  } as const;

  it('parses canonical integers and strings', () => {
    expect(parseQuery('/x?limit=50&cursor=abc', query)).toEqual({ limit: 50, cursor: 'abc' });
    expect(parseQuery('/x', query)).toEqual({});
  });

  it('rejects unknown and repeated parameters', () => {
    expect(issues(() => parseQuery('/x?nope=1', query))).toMatchObject([
      { location: 'query', path: '/nope', code: 'unknown_parameter' },
    ]);
    expect(issues(() => parseQuery('/x?limit=1&limit=2', query))).toMatchObject([
      { path: '/limit', code: 'duplicate_parameter' },
    ]);
  });

  it('rejects non-canonical and out-of-range integers instead of clamping', () => {
    for (const bad of ['01', '+5', '5.0', ' 5', '1e2', 'x', '']) {
      expect(
        issues(() => parseQuery(`/x?limit=${encodeURIComponent(bad)}`, query))[0],
      ).toMatchObject({
        code: 'invalid_format',
      });
    }
    expect(issues(() => parseQuery('/x?limit=0', query))[0]).toMatchObject({
      code: 'out_of_range',
    });
    expect(issues(() => parseQuery('/x?limit=201', query))[0]).toMatchObject({
      code: 'out_of_range',
    });
  });

  it('enforces string length and pattern', () => {
    expect(issues(() => parseQuery('/x?cursor=ABC', query))[0]).toMatchObject({
      code: 'invalid_format',
    });
    expect(issues(() => parseQuery('/x?cursor=abcdefghijk', query))[0]).toMatchObject({
      code: 'too_long',
    });
  });
});

describe('identifiers', () => {
  it('accepts lowercase canonical UUIDv7 only', () => {
    const id = '0190a2b4-7c5d-7e3f-8a1b-2c3d4e5f6a7b';
    expect(parseUuidParam(id, 'id')).toBe(id);
    for (const bad of [
      id.toUpperCase(),
      '0190a2b4-7c5d-4e3f-8a1b-2c3d4e5f6a7b',
      'not-a-uuid',
      `${id} `,
    ]) {
      expect(issues(() => parseUuidParam(bad, 'id'))[0]).toMatchObject({
        location: 'path',
        path: '/id',
        code: 'invalid_format',
      });
    }
  });
});

describe('JSON depth', () => {
  it('measures nesting without recursion', () => {
    expect(jsonDepth(1)).toBe(0);
    expect(jsonDepth({})).toBe(1);
    expect(jsonDepth({ a: [{ b: 1 }] })).toBe(3);
    let deep: unknown = 1;
    for (let index = 0; index < 100_000; index += 1) deep = [deep];
    expect(jsonDepth(deep)).toBeGreaterThan(32);
  });
});
