/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-assignment -- parsed JSON response bodies are checked against the contract schemas and then read untyped */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { insertFolder } from '../test/knowledge-support.ts';
import {
  guardTests,
  MISSING_ID,
  startSuite,
  walkPages,
  type GuardEndpoint,
  type Suite,
} from '../test/organization-support.ts';

/**
 * Conformance of `tag.list|get|create|update` and of the tag assignments of `article.create` and
 * `source.create` against the merged REST contract (docs/API_SPECIFICATION.md §14;
 * spec/openapi/v1.yaml; spec/markdown/names-1.md): the one namespace of names and aliases, case
 * insensitivity, renaming, filters by tag (AND), counts and audit, on a real PostgreSQL.
 */

let s: Suite;
let folder: string;

beforeAll(async () => {
  s = await startSuite();
  folder = await insertFolder(s.harness.handle.db, { name: 'Tagged' });
});

afterAll(async () => {
  await s.close();
});

const ifMatch = (revision: string): Record<string, string> => ({ 'if-match': `"${revision}"` });

interface Tag {
  id: string;
  revision: string;
  name: string;
  aliases: string[];
  article_count: number;
}

let counter = 0;
const unique = (prefix: string): string => `${prefix} ${String((counter += 1))}`;

async function mk(name: string, aliases?: string[]): Promise<Tag> {
  const response = await s.me.post('/api/v1/tags', {
    name,
    ...(aliases === undefined ? {} : { aliases }),
  });
  expect(response.status, response.text).toBe(201);
  return response.json<Tag>();
}

const read = async (id: string): Promise<Tag> => {
  const response = await s.me.get(`/api/v1/tags/${id}`);
  expect(response.status, response.text).toBe(200);
  return response.json<Tag>();
};

const patch = (tag: Tag, body: unknown, revision: string = tag.revision) =>
  s.me.patch(`/api/v1/tags/${tag.id}`, body, ifMatch(revision));

async function article(title: string, tagIds: string[] = []) {
  const response = await s.me.post('/api/v1/articles', {
    title,
    language: 'en',
    home_folder_id: folder,
    tag_ids: tagIds,
  });
  expect(response.status, response.text).toBe(201);
  return response.json<{ id: string; tags: { id: string; name: string }[] }>();
}

describe('tag.create', () => {
  it('creates a tag with aliases: 201, Location, ETag and a contract-conformant body', async () => {
    const name = unique('Linear Algebra');
    const response = await s.me.post('/api/v1/tags', {
      name,
      aliases: ['LinAlg', 'Lineare Algebra'],
    });
    expect(response.status, response.text).toBe(201);
    const body = response.json<Tag>();
    s.conforms('Tag', body);
    expect(response.headers.location).toBe(`/api/v1/tags/${body.id}`);
    expect(response.headers.etag).toBe(`"${body.revision}"`);
    // aliases are listed by comparison key, in code point order (names-1.md §2.9)
    expect(body).toMatchObject({ name, aliases: ['LinAlg', 'Lineare Algebra'], article_count: 0 });
  });

  it('stores the display form of names-1.md: NFC, collapsed spaces, case kept', async () => {
    const tag = await mk('  Ångström\u2003 units '.replace('Å', 'A\u030a'));
    expect(tag.name).toBe('Ångström units');
    const response = await s.me.post('/api/v1/tags', { name: 'x'.repeat(64) });
    expect(response.status).toBe(201);
  });

  it('is unique case-insensitively, also under compatibility folding, and says who owns the name', async () => {
    const first = await mk(unique('Calculus'));
    for (const name of [
      first.name.toUpperCase(),
      first.name.toLowerCase(),
      first.name.replace('Calculus', 'ＣＡＬＣＵＬＵＳ'),
    ]) {
      const problem = s.problemOf(await s.me.post('/api/v1/tags', { name }), 409, 'state_conflict');
      expect(problem.errors?.[0]).toMatchObject({
        location: 'body',
        path: '/name',
        code: 'name_taken',
        details: { with: { kind: 'tag', id: first.id } },
      });
    }
    // `ß` is not expanded: Straße and STRASSE are different tags (names-1.md §1)
    await mk(unique('Straße'));
  });

  it('shares one namespace between names and aliases of all tags', async () => {
    const owner = await mk(unique('Owner'), ['Shortcut']);
    const byAlias = s.problemOf(
      await s.me.post('/api/v1/tags', { name: 'SHORTCUT' }),
      409,
      'state_conflict',
    );
    expect(byAlias.errors?.[0]).toMatchObject({
      path: '/name',
      code: 'name_taken',
      details: { with: { kind: 'alias', tag_id: owner.id } },
    });
    const aliasOfName = s.problemOf(
      await s.me.post('/api/v1/tags', {
        name: unique('Other'),
        aliases: ['fine', owner.name.toLowerCase()],
      }),
      409,
      'state_conflict',
    );
    expect(aliasOfName.errors?.[0]).toMatchObject({
      path: '/aliases/1',
      code: 'name_taken',
      details: { with: { kind: 'tag', id: owner.id } },
    });
    // nothing was created by the refused requests
    expect((await s.me.get('/api/v1/tags?q=fine')).json<{ items: Tag[] }>().items).toEqual([]);
    // two aliases with the same key in one request collide with each other
    const twice = s.problemOf(
      await s.me.post('/api/v1/tags', { name: unique('Twice'), aliases: ['Same', 'SAME'] }),
      409,
      'state_conflict',
    );
    expect(twice.errors?.[0]).toMatchObject({ path: '/aliases/1', code: 'name_taken' });
  });

  it('rejects an alias that equals the name of its own tag (alias_equals_target)', async () => {
    const problem = s.problemOf(
      await s.me.post('/api/v1/tags', { name: 'Graphs', aliases: ['graphs '] }),
      400,
      'invalid_request',
    );
    expect(problem.errors?.[0]).toMatchObject({ path: '/aliases/0', code: 'alias_equals_target' });
  });

  it('rejects invalid names and aliases with invalid_name and its reason, all problems at once', async () => {
    const cases: [unknown, string][] = [
      ['', 'empty'],
      ['   ', 'empty'],
      ['new\nline', 'control_character'],
      ['x'.repeat(65), 'too_long'],
    ];
    for (const [name, reason] of cases) {
      const problem = s.problemOf(
        await s.me.post('/api/v1/tags', { name }),
        400,
        'invalid_request',
      );
      expect(problem.errors?.[0]).toMatchObject({
        path: '/name',
        code: 'invalid_name',
        details: { reason },
      });
    }
    const aliases = s.problemOf(
      await s.me.post('/api/v1/tags', { name: 'Ok', aliases: ['', 'good', 'x'.repeat(65)] }),
      400,
      'invalid_request',
    );
    expect((aliases.errors ?? []).map((e) => `${e.path}:${e.code}`)).toEqual([
      '/aliases/0:invalid_name',
      '/aliases/2:invalid_name',
    ]);
    const shape = s.problemOf(
      await s.me.post('/api/v1/tags', { name: 5, aliases: 'x', extra: 1 }),
      400,
      'invalid_request',
    );
    expect((shape.errors ?? []).map((e) => `${e.path}:${e.code}`).sort()).toEqual([
      '/aliases:invalid_type',
      '/extra:unknown_field',
      '/name:invalid_type',
    ]);
    const many = s.problemOf(
      await s.me.post('/api/v1/tags', {
        name: 'Many',
        aliases: Array.from({ length: 21 }, (_, i) => `a${String(i)}`),
      }),
      400,
      'invalid_request',
    );
    expect(many.errors?.[0]).toMatchObject({ path: '/aliases', code: 'too_many_items' });
    const dup = s.problemOf(
      await s.me.post('/api/v1/tags', { name: 'Dup', aliases: ['a', 'a'] }),
      400,
      'invalid_request',
    );
    expect(dup.errors?.[0]).toMatchObject({ path: '/aliases', code: 'invalid_format' });
    s.problemOf(await s.me.post('/api/v1/tags', {}), 400, 'invalid_request');
  });

  it('is idempotent per key and attributed in the audit log, without the name', async () => {
    const key = 'tag-create-key-00000001';
    const name = unique('Replayed tag');
    const first = await s.as(s.agent, 'POST', '/api/v1/tags', { name }, { 'idempotency-key': key });
    expect(first.status, first.text).toBe(201);
    const second = await s.as(
      s.agent,
      'POST',
      '/api/v1/tags',
      { name },
      { 'idempotency-key': key },
    );
    expect(second.headers['idempotent-replayed']).toBe('true');
    expect(second.json<Tag>().id).toBe(first.json<Tag>().id);
    const entries = await s.harness.handle.db
      .selectFrom('audit_log')
      .selectAll()
      .where('entity_id', '=', first.json<Tag>().id)
      .execute();
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      action: 'tag.created',
      principal_id: s.agent.caller.principalId,
    });
    expect(JSON.stringify(entries)).not.toContain(name);
  });
});

describe('tag.get', () => {
  it('serves a strong ETag and 304; the token changes with the article count it shows', async () => {
    const tag = await mk(unique('Cached tag'));
    const response = await s.me.get(`/api/v1/tags/${tag.id}`);
    expect(response.headers.etag).toBe(`"${tag.revision}"`);
    expect(
      (await s.me.get(`/api/v1/tags/${tag.id}`, { 'if-none-match': `"${tag.revision}"` })).status,
    ).toBe(304);
    await article('Tagged article', [tag.id]);
    const after = await s.me.get(`/api/v1/tags/${tag.id}`, {
      'if-none-match': `"${tag.revision}"`,
    });
    expect(after.status).toBe(200);
    expect(after.json<Tag>().article_count).toBe(1);
  });

  it('is 404 for a missing and for a trashed tag, the same answer for both', async () => {
    const trashed = await mk(unique('Trashed tag'));
    await s.harness.handle.db
      .updateTable('tag')
      .set({ trashed_at: new Date('2026-12-09T09:30:00.000Z') })
      .where('id', '=', trashed.id)
      .execute();
    for (const id of [MISSING_ID, trashed.id]) {
      s.problemOf(await s.me.get(`/api/v1/tags/${id}`), 404, 'not_found');
      s.problemOf(
        await s.me.patch(`/api/v1/tags/${id}`, { name: 'x' }, ifMatch('abc')),
        404,
        'not_found',
      );
    }
    s.problemOf(await s.me.get('/api/v1/tags/not-a-uuid'), 400, 'invalid_request');
  });
});

describe('tag.list', () => {
  it('lists by name, case-insensitively, with aliases and counts, paged by keyset', async () => {
    const prefix = unique('Lst');
    const [b, a, c] = [
      await mk(`${prefix} b`),
      await mk(`${prefix} A`, [`${prefix} alias`]),
      await mk(`${prefix} C`),
    ];
    const response = await s.me.get(
      `/api/v1/tags?q=${encodeURIComponent(prefix.toLowerCase())}&limit=200`,
    );
    expect(response.status, response.text).toBe(200);
    s.conforms('TagPage', response.json());
    expect(response.json<{ items: Tag[] }>().items.map((tag) => tag.id)).toEqual([
      a.id,
      b.id,
      c.id,
    ]);
    const walked = await walkPages<Tag>(
      s,
      `/api/v1/tags?q=${encodeURIComponent(prefix)}&limit=2`,
      2,
    );
    expect(walked.pages).toBe(2);
    expect(walked.items.map((tag) => tag.id)).toEqual([a.id, b.id, c.id]);
  });

  it('matches a prefix of the name or of an alias, literally and case-insensitively', async () => {
    const tag = await mk(unique('Prefix'), ['Zebra%_x']);
    const byAlias = (await s.me.get('/api/v1/tags?q=zEbRa')).json<{ items: Tag[] }>().items;
    expect(byAlias.map((item) => item.id)).toEqual([tag.id]);
    expect(
      (await s.me.get(`/api/v1/tags?q=${encodeURIComponent('zebra%')}`)).json<{ items: Tag[] }>()
        .items,
    ).toHaveLength(1);
    expect(
      (await s.me.get(`/api/v1/tags?q=${encodeURIComponent('%')}`)).json<{ items: Tag[] }>().items,
    ).toEqual([]);
    expect((await s.me.get('/api/v1/tags?q=nomatchatall')).json()).toEqual({
      items: [],
      next_cursor: null,
    });
    s.problemOf(
      await s.me.get(`/api/v1/tags?q=${encodeURIComponent('   ')}`),
      400,
      'invalid_request',
    );
    s.problemOf(await s.me.get(`/api/v1/tags?q=${'x'.repeat(65)}`), 400, 'invalid_request');
  });

  it('sorts by the number of live articles, then name, then ID', async () => {
    const prefix = unique('Cnt');
    const [none, one, two] = [
      await mk(`${prefix} none`),
      await mk(`${prefix} one`),
      await mk(`${prefix} two`),
    ];
    await article('A1', [one.id, two.id]);
    const trashed = await article('A2', [two.id]);
    await article('A3', [two.id]);
    await s.harness.handle.db
      .updateTable('article')
      .set({ trashed_at: new Date('2026-12-09T09:30:00.000Z') })
      .where('id', '=', trashed.id)
      .execute();
    const q = `q=${encodeURIComponent(prefix)}&sort=-article_count`;
    const page = (await s.me.get(`/api/v1/tags?${q}&limit=200`)).json<{ items: Tag[] }>();
    expect(page.items.map((tag) => [tag.id, tag.article_count])).toEqual([
      [two.id, 2],
      [one.id, 1],
      [none.id, 0],
    ]);
    const first = (await s.me.get(`/api/v1/tags?${q}&limit=1`)).json<{
      items: Tag[];
      next_cursor: string;
    }>();
    const second = (await s.me.get(`/api/v1/tags?${q}&limit=1&cursor=${first.next_cursor}`)).json<{
      items: Tag[];
    }>();
    expect([first.items[0]?.id, second.items[0]?.id]).toEqual([two.id, one.id]);
    s.problemOf(
      await s.me.get(
        `/api/v1/tags?q=${encodeURIComponent(prefix)}&limit=1&cursor=${first.next_cursor}`,
      ),
      400,
      'invalid_request',
    );
  });

  it('excludes trashed tags and validates every parameter at once', async () => {
    const gone = await mk(unique('Hidden'));
    await s.harness.handle.db
      .updateTable('tag')
      .set({ trashed_at: new Date('2026-12-09T09:30:00.000Z') })
      .where('id', '=', gone.id)
      .execute();
    expect(
      (await s.me.get(`/api/v1/tags?q=${encodeURIComponent(gone.name)}`)).json<{ items: Tag[] }>()
        .items,
    ).toEqual([]);
    const problem = s.problemOf(
      await s.me.get('/api/v1/tags?sort=size&limit=500&zzz=1'),
      400,
      'invalid_request',
    );
    expect((problem.errors ?? []).map((e) => `${e.path}:${e.code}`).sort()).toEqual([
      '/limit:out_of_range',
      '/sort:not_one_of',
      '/zzz:unknown_parameter',
    ]);
  });
});

describe('tag.update', () => {
  it('renames a tag under If-Match; the old name is free again and not kept as an alias', async () => {
    const tag = await mk(unique('Before'));
    const response = await patch(tag, { name: '  After   rename ' });
    expect(response.status, response.text).toBe(200);
    const body = response.json<Tag>();
    s.conforms('Tag', body);
    expect(body).toMatchObject({ name: 'After rename', aliases: [] });
    expect(body.revision).not.toBe(tag.revision);
    expect(response.headers.etag).toBe(`"${body.revision}"`);
    await mk(tag.name); // the previous name is free
    const upper = await patch(body, { name: 'AFTER RENAME' }); // case-only change of the own name
    expect(upper.status, upper.text).toBe(200);
  });

  it('replaces the aliases as a whole and consumes an alias the tag is renamed to', async () => {
    const tag = await mk(unique('Aliased'), ['One', 'Two']);
    const replaced = (await patch(tag, { aliases: ['Three'] })).json<Tag>();
    expect(replaced.aliases).toEqual(['Three']);
    await mk('One'); // released with the replacement
    const consumed = await patch(replaced, { name: 'three' });
    expect(consumed.status, consumed.text).toBe(200);
    expect(consumed.json<Tag>()).toMatchObject({ name: 'three', aliases: [] });
    const cleared = await patch(consumed.json<Tag>(), { aliases: [] });
    expect(cleared.json<Tag>().aliases).toEqual([]);
  });

  it('refuses a name or alias owned by another tag, and an alias equal to the new name', async () => {
    const [a, b] = [await mk(unique('Alpha'), ['Aleph']), await mk(unique('Beta'))];
    const byName = s.problemOf(
      await patch(b, { name: a.name.toUpperCase() }),
      409,
      'state_conflict',
    );
    expect(byName.errors?.[0]).toMatchObject({
      path: '/name',
      code: 'name_taken',
      details: { with: { kind: 'tag', id: a.id } },
    });
    const byAlias = s.problemOf(await patch(b, { name: 'ALEPH' }), 409, 'state_conflict');
    expect(byAlias.errors?.[0]).toMatchObject({
      details: { with: { kind: 'alias', tag_id: a.id } },
    });
    const aliasClash = s.problemOf(await patch(b, { aliases: ['aleph'] }), 409, 'state_conflict');
    expect(aliasClash.errors?.[0]).toMatchObject({ path: '/aliases/0', code: 'name_taken' });
    const equal = s.problemOf(
      await patch(b, { name: 'Gamma', aliases: ['gamma'] }),
      400,
      'invalid_request',
    );
    expect(equal.errors?.[0]).toMatchObject({ path: '/aliases/0', code: 'alias_equals_target' });
    const own = await read(b.id);
    expect(own.name).toBe(b.name); // nothing changed
  });

  it('requires If-Match: 428, 400 invalid_if_match, 412 with current', async () => {
    const tag = await mk(unique('Conditional tag'));
    const url = `/api/v1/tags/${tag.id}`;
    s.problemOf(await s.me.patch(url, { name: 'X' }), 428, 'precondition_required');
    for (const value of ['*', `W/"${tag.revision}"`, tag.revision]) {
      const problem = s.problemOf(
        await s.me.patch(url, { name: 'X' }, { 'if-match': value }),
        400,
        'invalid_request',
      );
      expect(problem.errors?.[0]).toMatchObject({ location: 'header', code: 'invalid_if_match' });
    }
    const renamed = await patch(tag, { name: unique('Fresh') });
    const stale = await patch(tag, { name: unique('Lost') });
    const problem = s.problemOf(stale, 412, 'stale_revision');
    expect(problem.current).toEqual({ id: tag.id, revision: renamed.json<Tag>().revision });
    expect(stale.headers.etag).toBe(`"${renamed.json<Tag>().revision}"`);
    // stale as soon as an article carries the tag: the token covers the count
    const fresh = renamed.json<Tag>();
    await article('Counts', [tag.id]);
    s.problemOf(await patch(fresh, { name: unique('Too late') }), 412, 'stale_revision');
  });

  it('validates the merge patch strictly; an unchanged patch is a no-op without audit entry', async () => {
    const tag = await mk(unique('Strict tag'), ['Keep']);
    for (const body of [{}, { name: 5 }, { aliases: [5] }, { extra: 1 }, [], { name: '' }]) {
      s.problemOf(await patch(tag, body), 400, 'invalid_request');
    }
    s.problemOf(
      await s.me.patch(
        `/api/v1/tags/${tag.id}`,
        { name: 'X' },
        { ...ifMatch(tag.revision), 'content-type': 'application/json' },
      ),
      415,
      'unsupported_media_type',
    );
    const before = await s.harness.handle.db
      .selectFrom('audit_log')
      .select('id')
      .where('entity_id', '=', tag.id)
      .execute();
    const same = await patch(tag, { name: tag.name, aliases: ['Keep'] });
    expect(same.status).toBe(200);
    expect(same.json<Tag>()).toEqual(tag);
    const after = await s.harness.handle.db
      .selectFrom('audit_log')
      .select('id')
      .where('entity_id', '=', tag.id)
      .execute();
    expect(after).toHaveLength(before.length);
  });

  it('audit-logs the change with the principal and the changed members, never names', async () => {
    const tag = await mk(unique('Audited tag'));
    const secret = unique('Secret tag name');
    const response = await s.as(
      s.agent,
      'PATCH',
      `/api/v1/tags/${tag.id}`,
      { name: secret, aliases: [unique('audit alias')] },
      ifMatch(tag.revision),
    );
    expect(response.status, response.text).toBe(200);
    const entries = await s.harness.handle.db
      .selectFrom('audit_log')
      .selectAll()
      .where('entity_id', '=', tag.id)
      .orderBy('occurred_at')
      .orderBy('id')
      .execute();
    expect(entries.map((entry) => entry.action)).toEqual(['tag.created', 'tag.updated']);
    expect(entries[1]).toMatchObject({ principal_id: s.agent.caller.principalId });
    expect(entries[1]?.metadata).toEqual({ changed: ['name', 'aliases'], aliases: 1 });
    expect(JSON.stringify(entries)).not.toContain(secret);
  });

  it('keeps names unique when two requests race for the same name', async () => {
    const [a, b] = [await mk(unique('Race one')), await mk(unique('Race two'))];
    const name = unique('Contested');
    const [first, second] = await Promise.all([
      patch(a, { name }),
      patch(b, { name: name.toUpperCase() }),
    ]);
    expect([first.status, second.status].sort()).toEqual([200, 409]);
    const [x, y] = await Promise.all([
      s.me.get(`/api/v1/tags/${a.id}`),
      s.me.get(`/api/v1/tags/${b.id}`),
    ]);
    const names = [x.json<Tag>().name, y.json<Tag>().name].map((value) => value.toLowerCase());
    expect(names.filter((value) => value === name.toLowerCase())).toHaveLength(1);
  });
});

describe('tag assignments of articles and sources', () => {
  it('assigns tags when an article is created; they appear in the summaries, ordered by name', async () => {
    const [zeta, alpha] = [await mk(unique('Zeta')), await mk(unique('Alpha'))];
    const created = await s.me.post('/api/v1/articles', {
      title: 'Tagged',
      language: 'en',
      home_folder_id: folder,
      tag_ids: [zeta.id, alpha.id],
    });
    expect(created.status, created.text).toBe(201);
    const body = created.json<{ id: string; tags: { id: string }[] }>();
    s.conforms('Article', body);
    expect(body.tags.map((tag: { id: string }) => tag.id)).toEqual([alpha.id, zeta.id]);
    const list = (await s.me.get(`/api/v1/articles?tag_id=${alpha.id}`)).json<{ items: any[] }>();
    s.conforms('ArticleSummaryPage', { items: list.items, next_cursor: null });
    expect(list.items[0].tags).toHaveLength(2);
    const audit = await s.harness.handle.db
      .selectFrom('audit_log')
      .select('metadata')
      .where('entity_id', '=', body.id)
      .executeTakeFirstOrThrow();
    expect(audit.metadata).toMatchObject({ tags: 2 });
    expect((await read(alpha.id)).article_count).toBe(1);
  });

  it('refuses unknown and trashed tags as invalid_reference together with unknown folders, and writes nothing', async () => {
    const trashed = await mk(unique('Trashed assignment'));
    await s.harness.handle.db
      .updateTable('tag')
      .set({ trashed_at: new Date('2026-12-09T09:30:00.000Z') })
      .where('id', '=', trashed.id)
      .execute();
    const before = (await s.me.get('/api/v1/articles?limit=200')).json<{ items: unknown[] }>().items
      .length;
    const response = await s.me.post('/api/v1/articles', {
      title: 'X',
      language: 'en',
      home_folder_id: MISSING_ID,
      tag_ids: [trashed.id, MISSING_ID],
    });
    const problem = s.problemOf(response, 400, 'invalid_request');
    expect((problem.errors ?? []).map((e) => `${e.path}:${e.code}`)).toEqual([
      '/home_folder_id:invalid_reference',
      '/tag_ids/0:invalid_reference',
      '/tag_ids/1:invalid_reference',
    ]);
    expect(
      (await s.me.get('/api/v1/articles?limit=200')).json<{ items: unknown[] }>().items.length,
    ).toBe(before);
    // the same refusal for sources
    const source = await s.me.post('/api/v1/sources', {
      type: 'book',
      csl: { title: 'S' },
      tag_ids: [MISSING_ID],
    });
    expect(s.problemOf(source, 400, 'invalid_request').errors?.[0]).toMatchObject({
      path: '/tag_ids/0',
      code: 'invalid_reference',
    });
  });

  it('filters articles by every given tag (AND); an unknown or trashed tag matches nothing', async () => {
    const [x, y] = [await mk(unique('Filter X')), await mk(unique('Filter Y'))];
    const [onlyX, both] = [await article('Only X', [x.id]), await article('Both', [x.id, y.id])];
    const ids = async (query: string) =>
      (await s.me.get(`/api/v1/articles?${query}&limit=200`))
        .json<{ items: { id: string }[] }>()
        .items.map((item) => item.id);
    expect((await ids(`tag_id=${x.id}`)).sort()).toEqual([onlyX.id, both.id].sort());
    expect(await ids(`tag_id=${x.id}&tag_id=${y.id}`)).toEqual([both.id]);
    expect(await ids(`tag_id=${MISSING_ID}`)).toEqual([]);
    expect(await ids(`tag_id=${x.id}&tag_id=${MISSING_ID}`)).toEqual([]);
    await s.harness.handle.db
      .updateTable('tag')
      .set({ trashed_at: new Date('2026-12-09T09:30:00.000Z') })
      .where('id', '=', y.id)
      .execute();
    expect(await ids(`tag_id=${y.id}`)).toEqual([]);
    // a trashed tag disappears from the summaries
    const fresh = (await s.me.get(`/api/v1/articles/${both.id}`)).json<{
      tags: { id: string }[];
    }>();
    expect(fresh.tags.map((tag: { id: string }) => tag.id)).toEqual([x.id]);
  });

  it('assigns tags to sources and filters the source library by them', async () => {
    const [x, y] = [await mk(unique('Source X')), await mk(unique('Source Y'))];
    const created = await s.me.post('/api/v1/sources', {
      type: 'book',
      csl: { title: 'Tagged source' },
      tag_ids: [x.id, y.id],
    });
    expect(created.status, created.text).toBe(201);
    const body = created.json<{ id: string; tags: { id: string }[] }>();
    s.conforms('Source', body);
    expect(body.tags.map((tag: { id: string }) => tag.id).sort()).toEqual([x.id, y.id].sort());
    const plain = await s.me.post('/api/v1/sources', {
      type: 'book',
      csl: { title: 'Plain source' },
    });
    expect(plain.status).toBe(201);
    const ids = async (query: string) =>
      (await s.me.get(`/api/v1/sources?${query}`))
        .json<{ items: { id: string }[] }>()
        .items.map((item) => item.id);
    expect(await ids(`tag_id=${x.id}&tag_id=${y.id}`)).toEqual([body.id]);
    expect(await ids(`tag_id=${MISSING_ID}`)).toEqual([]);
    const read = (await s.me.get(`/api/v1/sources/${body.id}`)).json<any>();
    expect(read.tags).toHaveLength(2);
    // tags on sources do not count as articles
    expect((await s.me.get(`/api/v1/tags/${x.id}`)).json<Tag>().article_count).toBe(0);
  });
});

describe('authentication, CSRF, principal type and scopes of every tag operation', () => {
  let target: Tag;

  beforeAll(async () => {
    target = await mk(unique('Guarded tag'));
  });

  const endpoints = (): readonly GuardEndpoint[] => [
    {
      name: 'tag.list',
      method: 'GET',
      path: () => '/api/v1/tags',
      agent: true,
      scopes: ['knowledge:read'],
    },
    {
      name: 'tag.get',
      method: 'GET',
      path: () => `/api/v1/tags/${target.id}`,
      agent: true,
      scopes: ['knowledge:read'],
    },
    {
      name: 'tag.create',
      method: 'POST',
      path: () => '/api/v1/tags',
      body: () => ({ name: unique('Created tag') }),
      agent: true,
      scopes: ['knowledge:write', 'knowledge:read'],
    },
    {
      name: 'tag.update',
      method: 'PATCH',
      path: () => `/api/v1/tags/${target.id}`,
      body: () => ({ name: unique('Updated tag') }),
      headers: () => ifMatch(target.revision),
      agent: true,
      scopes: ['knowledge:write', 'knowledge:read'],
    },
  ];

  guardTests(() => s, endpoints);
});
