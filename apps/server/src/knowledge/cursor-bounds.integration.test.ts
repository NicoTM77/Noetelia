import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { insertFolder } from '../test/knowledge-support.ts';
import { startSuite, type Suite } from '../test/organization-support.ts';
import { createSourceVia } from '../test/provenance-support.ts';
import { makeFolder, makeTag } from '../test/trash-support.ts';

/**
 * Every `next_cursor` of a list that sorts by user text conforms to `Cursor`
 * (`^[A-Za-z0-9_-]{1,1024}$`) and is accepted, whatever the text (docs/API_SPECIFICATION.md §7).
 * The listings put a bounded key of the text into the cursor (the first 64 code points; texts that
 * share it follow in ID order), so a title of 200 or 500 code points cannot overflow the limit.
 * Each case walks the whole listing at `limit=1`, on a real PostgreSQL, through the real REST
 * operations, and validates every page against `v1.yaml`.
 */

let s: Suite;

beforeAll(async () => {
  s = await startSuite();
});

afterAll(async () => {
  await s.close();
});

const CURSOR = /^[A-Za-z0-9_-]{1,1024}$/;

interface Page<T> {
  items: T[];
  next_cursor: string | null;
}

/** Walks every page at `limit=1`; every issued cursor must conform to `Cursor` and be accepted. */
async function fullWalk<T>(path: string, schema: string, maxPages = 40): Promise<T[]> {
  const items: T[] = [];
  let cursor: string | null = null;
  for (let pages = 0; pages < maxPages; pages += 1) {
    const url = `${path}${path.includes('?') ? '&' : '?'}limit=1${cursor === null ? '' : `&cursor=${cursor}`}`;
    const response = await s.me.get(url);
    expect(response.status, `${url}: ${response.text}`).toBe(200);
    const page = response.json<Page<T>>();
    s.conforms(schema, page);
    expect(page.items).toHaveLength(1);
    items.push(...page.items);
    cursor = page.next_cursor;
    if (cursor === null) return items;
    expect(cursor).toMatch(CURSOR);
  }
  throw new Error(`${path} did not end within ${String(maxPages)} pages`);
}

/** Texts of the maximum length of characters of 2, 3 and 4 bytes in UTF-8 and of JSON-escaped ones. */
const longTexts = (length: number): [string, string][] => [
  ['2-byte characters', 'ä'.repeat(length)],
  ['3-byte characters', '漢'.repeat(length)],
  ['4-byte characters', '😀'.repeat(length)],
  ['quotes and backslashes', '"\\'.repeat(length / 2)],
];

/** `title` with one extra character after its 20th code point, within the same maximum length. */
const variant = (title: string, maxLength: number): string => {
  const points = Array.from(title);
  return [...points.slice(0, 20), 'x', ...points.slice(20)].slice(0, maxLength).join('');
};

interface Item {
  id: string;
  title: string;
}

const byId = <T extends { id: string }>(items: readonly T[]): T[] =>
  [...items].sort((a, b) => (a.id < b.id ? -1 : 1));

describe('article.list?sort=title|-title', () => {
  it.each(longTexts(200))(
    'walks every page at limit=1 for 200-code-point titles of %s',
    async (_kind, title) => {
      expect(Array.from(title)).toHaveLength(200);
      const home = await insertFolder(s.harness.handle.db, { name: `Cursor ${_kind}` });
      const make = async (value: string): Promise<string> => {
        const response = await s.me.post('/api/v1/articles', {
          title: value,
          language: 'en',
          home_folder_id: home,
        });
        expect(response.status, response.text).toBe(201);
        return response.json<{ id: string }>().id;
      };
      // two articles with the same long title (the ID is the tiebreaker) and a third that differs
      // within the first 64 code points, so the order of the key itself is exercised too
      const first = await make(title);
      const second = await make(title);
      const other = await make(variant(title, 200));
      const ascending = await fullWalk<Item>(
        `/api/v1/articles?folder_id=${home}&sort=title`,
        'ArticleSummaryPage',
      );
      expect(new Set(ascending.map((item) => item.id))).toEqual(new Set([first, second, other]));
      expect(ascending.map((item) => item.id).filter((id) => id !== other)).toEqual(
        byId([{ id: first }, { id: second }]).map((item) => item.id),
      );
      const descending = await fullWalk<Item>(
        `/api/v1/articles?folder_id=${home}&sort=-title`,
        'ArticleSummaryPage',
      );
      expect(descending.map((item) => item.id)).toEqual(ascending.map((item) => item.id).reverse());
    },
  );

  it('orders titles that share their first 64 code points by article ID', async () => {
    const home = await insertFolder(s.harness.handle.db, { name: 'Cursor shared prefix' });
    const prefix = 'a shared prefix of exactly sixty-four code points, no more and no less.';
    const shared = Array.from(prefix).slice(0, 64).join('');
    const ids: string[] = [];
    for (const suffix of [' Z', ' A', ' M']) {
      const response = await s.me.post('/api/v1/articles', {
        title: `${shared}${suffix}`,
        language: 'en',
        home_folder_id: home,
      });
      expect(response.status, response.text).toBe(201);
      ids.push(response.json<{ id: string }>().id);
    }
    const after = await s.me.post('/api/v1/articles', {
      title: 'zzz sorts after',
      language: 'en',
      home_folder_id: home,
    });
    const afterId = after.json<{ id: string }>().id;
    for (const limit of [1, 2, 3]) {
      const walked: string[] = [];
      let cursor: string | null = null;
      do {
        const response: Awaited<ReturnType<typeof s.me.get>> = await s.me.get(
          `/api/v1/articles?folder_id=${home}&sort=title&limit=${String(limit)}${cursor === null ? '' : `&cursor=${cursor}`}`,
        );
        expect(response.status, response.text).toBe(200);
        const page = response.json<Page<Item>>();
        walked.push(...page.items.map((item) => item.id));
        cursor = page.next_cursor;
      } while (cursor !== null);
      expect(walked, `limit ${String(limit)}`).toEqual([...ids].sort().concat(afterId));
    }
  });
});

describe('source.list?sort=title|-title', () => {
  it.each(longTexts(500))(
    'walks every page at limit=1 for 500-code-point titles of %s',
    async (_kind, title) => {
      expect(Array.from(title)).toHaveLength(500);
      const tag = (await makeTag(s, `cursor-${_kind.replaceAll(' ', '-')}`)).id;
      const make = async (value: string): Promise<string> =>
        (await createSourceVia(s.me, { title: value }, { tag_ids: [tag] })).id;
      const first = await make(title);
      const second = await make(title);
      const other = await make(variant(title, 500));
      const ascending = await fullWalk<Item>(
        `/api/v1/sources?tag_id=${tag}&sort=title`,
        'SourceSummaryPage',
      );
      expect(new Set(ascending.map((item) => item.id))).toEqual(new Set([first, second, other]));
      expect(ascending.map((item) => item.id).filter((id) => id !== other)).toEqual(
        byId([{ id: first }, { id: second }]).map((item) => item.id),
      );
      const descending = await fullWalk<Item>(
        `/api/v1/sources?tag_id=${tag}&sort=-title`,
        'SourceSummaryPage',
      );
      expect(descending.map((item) => item.id)).toEqual(ascending.map((item) => item.id).reverse());
    },
  );
});

describe('folder.list and tag.list with names whose comparison key is long', () => {
  // U+FDFA normalizes (NFKC) to 18 characters, so a 56-code-point name has a key of 1008 characters
  // (the stored limit is 1024) although the name itself is far below the 64-code-point limit.
  const expanding = 'ﷺ';

  it('walks every folder page at limit=1', async () => {
    const parent = (await makeFolder(s, 'Cursor parent')).id;
    const names = [expanding.repeat(56), `${expanding.repeat(56)}a`, expanding.repeat(55), 'plain'];
    const ids: string[] = [];
    for (const name of names) ids.push((await makeFolder(s, name, parent)).id);
    const walked = await fullWalk<{ id: string }>(
      `/api/v1/folders?parent_id=${parent}`,
      'FolderPage',
    );
    expect(new Set(walked.map((item) => item.id))).toEqual(new Set(ids));
    expect(walked).toHaveLength(4);
  });

  it('walks every tag page at limit=1, by name and by article count', async () => {
    const names = [expanding.repeat(56), `${expanding.repeat(56)}a`, expanding.repeat(55)];
    const ids: string[] = [];
    for (const name of names) ids.push((await makeTag(s, name)).id);
    const byName = await fullWalk<{ id: string }>(
      `/api/v1/tags?q=${encodeURIComponent(expanding)}&sort=name`,
      'TagPage',
    );
    expect(new Set(byName.map((item) => item.id))).toEqual(new Set(ids));
    expect(byName).toHaveLength(3);
    const byCount = await fullWalk<{ id: string }>(
      `/api/v1/tags?q=${encodeURIComponent(expanding)}&sort=-article_count`,
      'TagPage',
    );
    expect(byCount.map((item) => item.id)).toEqual(byName.map((item) => item.id));
  });
});
