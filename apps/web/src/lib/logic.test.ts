// Pure logic of the knowledge UI: diff, heading-to-section mapping, API client rules.
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  ApiError,
  NETWORK_ERROR,
  buildQuery,
  encodeHeaderText,
  ifMatch,
  request,
  revisionFromEtag,
  setCsrfToken,
} from './api.ts';
import { changedCount, diffLines, withContext } from './diff.ts';
import { alignSectionIds } from './headings.ts';
import { uuidv7 } from './uuid.ts';
import { json, mockFetch, problem } from '../test/utils.tsx';

describe('diffLines', () => {
  it('marks added and removed lines with signs, keeps equal lines as context', () => {
    const lines = diffLines('a\nb\nc', 'a\nB\nc\nd');
    expect(lines.map((l) => `${l.sign}${l.text}`)).toEqual([' a', '−b', '+B', ' c', '+d']);
    expect(changedCount(lines)).toBe(3);
  });

  it('reports no change for equal text', () => {
    expect(changedCount(diffLines('x\ny', 'x\ny'))).toBe(0);
  });

  it('trims long unchanged stretches to a context window', () => {
    const before = Array.from({ length: 30 }, (_, i) => `l${String(i)}`).join('\n');
    const after = before.replace('l15', 'changed');
    const trimmed = withContext(diffLines(before, after), 2);
    expect(trimmed.length).toBeLessThan(10);
    expect(trimmed.some((l) => l.text === 'changed' && l.sign === '+')).toBe(true);
  });

  it('treats a huge pair as one replaced block instead of freezing the page', () => {
    const big = Array.from({ length: 5000 }, (_, i) => `line ${String(i)}`).join('\n');
    const other = big.replaceAll('line', 'LINE');
    const started = Date.now();
    const lines = diffLines(big, other);
    expect(Date.now() - started).toBeLessThan(2000);
    expect(changedCount(lines)).toBeGreaterThan(0);
  });
});

describe('alignSectionIds: headings of the edited text keep their hidden section ids', () => {
  const known = [
    { sectionId: 'A', level: 1, title: 'Intro' },
    { sectionId: 'B', level: 1, title: 'Method' },
    { sectionId: 'C', level: 2, title: 'Details' },
  ];

  it('keeps ids for an unchanged outline', () => {
    expect(alignSectionIds(known, known)).toEqual(['A', 'B', 'C']);
  });

  it('a renamed heading keeps its section', () => {
    expect(
      alignSectionIds(known, [
        { level: 1, title: 'Introduction' },
        { level: 1, title: 'Method' },
        { level: 2, title: 'Details' },
      ]),
    ).toEqual(['A', 'B', 'C']);
  });

  it('a moved heading keeps its section, a new heading gets none', () => {
    expect(
      alignSectionIds(known, [
        { level: 1, title: 'Method' },
        { level: 2, title: 'Details' },
        { level: 1, title: 'Intro' },
        { level: 1, title: 'Brand new' },
      ]),
    ).toEqual(['B', 'C', 'A', null]);
  });

  it('a removed heading disappears from the result', () => {
    expect(
      alignSectionIds(known, [
        { level: 1, title: 'Intro' },
        { level: 2, title: 'Details' },
      ]),
    ).toEqual(['A', 'C']);
  });

  it('an empty outline maps to nothing', () => {
    expect(alignSectionIds([], [{ level: 1, title: 'x' }])).toEqual([null]);
    expect(alignSectionIds(known, [])).toEqual([]);
  });
});

describe('uuidv7', () => {
  it('has the version and variant bits and sorts by time', () => {
    const a = uuidv7(1_700_000_000_000);
    const b = uuidv7(1_700_000_001_000);
    expect(a).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(a < b).toBe(true);
  });
});

describe('API client', () => {
  afterEach(() => {
    setCsrfToken(undefined);
  });

  it('builds query strings: repeated keys, no empty values', () => {
    expect(
      buildQuery({ q: 'a b', tag_id: ['x', 'y'], folder_id: undefined, limit: 50, empty: '' }),
    ).toBe('?q=a+b&tag_id=x&tag_id=y&limit=50');
    expect(buildQuery(undefined)).toBe('');
  });

  it('writes carry the CSRF token and a quoted If-Match; reads carry neither', async () => {
    const http = mockFetch({
      'GET /api/v1/x': () => json({ ok: true }),
      'PATCH /api/v1/x': () => json({ ok: true }, { headers: { ETag: '"r2"' } }),
    });
    setCsrfToken('csrf-1');
    await request('/x');
    const patched = await request('/x', { method: 'PATCH', body: { a: 1 }, revision: 'r1' });
    expect(http.calls[0]?.headers.get('X-CSRF-Token')).toBeNull();
    expect(http.calls[1]?.headers.get('X-CSRF-Token')).toBe('csrf-1');
    expect(http.calls[1]?.headers.get('If-Match')).toBe('"r1"');
    expect(http.calls[1]?.headers.get('Content-Type')).toBe('application/merge-patch+json');
    expect(patched.revision).toBe('r2');
  });

  it('a 412 is thrown once, with its stable code, and is not retried', async () => {
    const http = mockFetch({
      'PATCH /api/v1/x': () =>
        problem(412, 'stale_revision', { current: { id: 'x', revision: 'r9' } }),
    });
    const error = await request('/x', { method: 'PATCH', body: {}, revision: 'r1' }).catch(
      (e: unknown) => e,
    );
    expect(error).toBeInstanceOf(ApiError);
    expect((error as ApiError).code).toBe('stale_revision');
    expect((error as ApiError).current?.revision).toBe('r9');
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(http.calls).toHaveLength(1);
  });

  it('a lost connection is the retryable network_error, and carries no text of its own', async () => {
    vi.spyOn(globalThis, 'fetch').mockRejectedValue(new TypeError('Failed to fetch'));
    const error = (await request('/x').catch((e: unknown) => e)) as ApiError;
    expect(error.code).toBe(NETWORK_ERROR);
    expect(error.retryable).toBe(true);
  });

  it('exposes the stable code, the request id and the error items', async () => {
    mockFetch({
      'POST /api/v1/x': () =>
        problem(400, 'invalid_request', {
          errors: [{ location: 'body', path: '/title', code: 'required', message: 'Required' }],
        }),
    });
    const error = (await request('/x', { method: 'POST', body: {} }).catch(
      (e: unknown) => e,
    )) as ApiError;
    expect(error.status).toBe(400);
    expect(error.requestId).toBe('req-test');
    expect(error.hasItem('required')).toBe(true);
  });

  it('percent-encodes free text for headers', () => {
    expect(encodeHeaderText("Typo: it's wrong (really)")).toBe(
      'Typo%3A%20it%27s%20wrong%20%28really%29',
    );
    expect(ifMatch('abc')).toBe('"abc"');
    expect(revisionFromEtag('W/"abc"')).toBe('abc');
    expect(revisionFromEtag(null)).toBeUndefined();
  });
});
