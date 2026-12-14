import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import type { HttpResult } from '../test/auth-harness.ts';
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
 * Conformance of `folder.list|get|create|update` against the merged REST contract
 * (docs/API_SPECIFICATION.md §14; spec/openapi/v1.yaml), end to end on a real PostgreSQL:
 * authentication, CSRF, principal type, scope, `404`, validation, preconditions, hierarchy,
 * cycle prevention, sibling names, counts, descendants filters, idempotency and audit.
 */

let s: Suite;

beforeAll(async () => {
  s = await startSuite();
});

afterAll(async () => {
  await s.close();
});

const ifMatch = (revision: string): Record<string, string> => ({ 'if-match': `"${revision}"` });

interface Folder {
  id: string;
  revision: string;
  name: string;
  parent_id: string | null;
  path: { id: string; name: string }[];
  child_count: number;
  article_count: number;
  article_count_with_descendants: number;
}

let counter = 0;
const unique = (prefix: string): string => `${prefix} ${String((counter += 1))}`;

async function mk(name: string, parentId?: string | null): Promise<Folder> {
  const response = await s.me.post('/api/v1/folders', {
    name,
    ...(parentId === undefined ? {} : { parent_id: parentId }),
  });
  expect(response.status, response.text).toBe(201);
  return response.json<Folder>();
}

const read = async (id: string): Promise<Folder> => {
  const response = await s.me.get(`/api/v1/folders/${id}`);
  expect(response.status, response.text).toBe(200);
  return response.json<Folder>();
};

async function patch(
  folder: Folder,
  body: unknown,
  revision: string = folder.revision,
): Promise<ReturnType<Suite['me']['patch']>> {
  return s.me.patch(`/api/v1/folders/${folder.id}`, body, ifMatch(revision));
}

describe('folder.create', () => {
  it('creates a top-level folder: 201 with Location, ETag and a contract-conformant body', async () => {
    const name = unique('Biology');
    const response = await s.me.post('/api/v1/folders', { name });
    expect(response.status, response.text).toBe(201);
    const body = response.json<Folder>();
    s.conforms('Folder', body);
    expect(response.headers.location).toBe(`/api/v1/folders/${body.id}`);
    expect(response.headers.etag).toBe(`"${body.revision}"`);
    expect(body).toMatchObject({
      name,
      parent_id: null,
      path: [{ id: body.id, name }],
      child_count: 0,
      article_count: 0,
      article_count_with_descendants: 0,
    });
  });

  it('nests folders arbitrarily; the breadcrumb runs from the root to the folder', async () => {
    const root = await mk(unique('Science'));
    const child = await mk(unique('Biology'), root.id);
    const grandchild = await mk(unique('Botany'), child.id);
    s.conforms('Folder', grandchild);
    expect(grandchild.parent_id).toBe(child.id);
    expect(grandchild.path.map((entry) => entry.id)).toEqual([root.id, child.id, grandchild.id]);
    expect((await read(root.id)).child_count).toBe(1);
    expect((await read(child.id)).child_count).toBe(1);
  });

  it('stores names in the display form of names-1.md and keeps their case', async () => {
    const response = await s.me.post('/api/v1/folders', {
      name: '  Linear \u2003 Algebra\t'.trim(),
    });
    const body = response.json<Folder>();
    expect(body.name).toBe('Linear Algebra');
    const composed = await mk('Ångström'.normalize('NFD'));
    expect(composed.name).toBe('Ångström'.normalize('NFC'));
  });

  it('refuses a sibling with the same name, case-insensitively, but not under another parent', async () => {
    const root = await mk(unique('Languages'));
    const other = await mk(unique('Other'));
    await mk('Grammar', root.id);
    for (const name of ['Grammar', 'GRAMMAR', 'grammar', 'ＧＲＡＭＭＡＲ']) {
      const problem = s.problemOf(
        await s.me.post('/api/v1/folders', { name, parent_id: root.id }),
        409,
        'state_conflict',
      );
      expect(problem.errors?.[0]).toMatchObject({
        location: 'body',
        path: '/name',
        code: 'name_taken',
      });
    }
    // the same name under another parent and at the top level is free
    expect((await mk('Grammar', other.id)).name).toBe('Grammar');
    const top = unique('Grammar');
    await mk(top);
    s.problemOf(
      await s.me.post('/api/v1/folders', { name: top.toUpperCase() }),
      409,
      'state_conflict',
    );
  });

  it('rejects invalid names with item invalid_name and its reason, and reports all problems at once', async () => {
    const cases: [unknown, string][] = [
      ['   ', 'empty'],
      ['', 'empty'],
      ['tab\there', 'control_character'],
      ['x'.repeat(121), 'too_long'],
    ];
    for (const [name, reason] of cases) {
      const problem = s.problemOf(
        await s.me.post('/api/v1/folders', { name }),
        400,
        'invalid_request',
      );
      expect(problem.errors?.[0]).toMatchObject({
        path: '/name',
        code: 'invalid_name',
        details: { reason },
      });
    }
    const response = await s.me.post('/api/v1/folders', { name: 5, parent_id: 'x', extra: 1 });
    const problem = s.problemOf(response, 400, 'invalid_request');
    expect((problem.errors ?? []).map((e) => `${e.path}:${e.code}`).sort()).toEqual([
      '/extra:unknown_field',
      '/name:invalid_type',
      '/parent_id:invalid_format',
    ]);
    expect(response.text).not.toContain('"x"');
    s.problemOf(await s.me.post('/api/v1/folders', {}), 400, 'invalid_request');
  });

  it('answers a missing or trashed parent with invalid_reference, never with 404', async () => {
    const trashed = await insertFolder(s.harness.handle.db, {
      name: unique('Gone'),
      trashed: true,
    });
    for (const parent of [MISSING_ID, trashed]) {
      const problem = s.problemOf(
        await s.me.post('/api/v1/folders', { name: unique('X'), parent_id: parent }),
        400,
        'invalid_request',
      );
      expect(problem.errors?.[0]).toMatchObject({ path: '/parent_id', code: 'invalid_reference' });
    }
  });

  it('limits the nesting to the 32 levels of the breadcrumb', async () => {
    let parent: Folder | undefined;
    for (let level = 1; level <= 32; level += 1) parent = await mk(`L${String(level)}`, parent?.id);
    expect(parent?.path).toHaveLength(32);
    s.conforms('Folder', parent);
    const problem = s.problemOf(
      await s.me.post('/api/v1/folders', { name: 'L33', parent_id: parent?.id }),
      400,
      'invalid_request',
    );
    expect(problem.errors?.[0]).toMatchObject({ path: '/parent_id', code: 'domain_rule' });
  });

  it('is idempotent per key: the replay carries the original answer and creates nothing again', async () => {
    const key = 'folder-create-key-0001';
    const name = unique('Replayed');
    const first = await s.me.post('/api/v1/folders', { name }, { 'idempotency-key': key });
    expect(first.status).toBe(201);
    const second = await s.me.post('/api/v1/folders', { name }, { 'idempotency-key': key });
    expect(second.status).toBe(201);
    expect(second.headers['idempotent-replayed']).toBe('true');
    expect(second.json<Folder>().id).toBe(first.json<Folder>().id);
    expect(second.headers.location).toBe(first.headers.location);
    problemOf409(
      await s.me.post('/api/v1/folders', { name: unique('Different') }, { 'idempotency-key': key }),
    );
    const listed = await s.me.get('/api/v1/folders?limit=200');
    expect(
      listed.json<{ items: Folder[] }>().items.filter((folder) => folder.name === name),
    ).toHaveLength(1);
  });

  it('lets an agent with knowledge:write and knowledge:read create, attributed in the audit log', async () => {
    const name = unique('By agent');
    const response = await s.as(s.agent, 'POST', '/api/v1/folders', { name });
    expect(response.status, response.text).toBe(201);
    const id = response.json<Folder>().id;
    const entry = await s.harness.handle.db
      .selectFrom('audit_log')
      .selectAll()
      .where('entity_id', '=', id)
      .executeTakeFirstOrThrow();
    expect(entry).toMatchObject({
      action: 'folder.created',
      principal_id: s.agent.caller.principalId,
      entity_type: 'folder',
    });
    // identifiers only: no folder name in the audit log (D-076)
    expect(JSON.stringify(entry)).not.toContain(name);
  });

  it('refuses a body that is not JSON with 415', async () => {
    const response = await s.harness.http('POST', '/api/v1/folders', {
      headers: {
        cookie: s.owner.cookie,
        'x-csrf-token': s.owner.csrf,
        origin: 'https://noetelia.example',
        'content-type': 'text/plain',
      },
      rawBody: 'name=x',
    });
    s.problemOf(response, 415, 'unsupported_media_type');
  });
});

function problemOf409(response: HttpResult): void {
  expect(response.status, response.text).toBe(409);
  expect(response.json<{ code: string }>().code).toBe('idempotency_key_reused');
}

describe('folder.get', () => {
  it('serves a strong ETag and answers a matching If-None-Match with 304 and no body', async () => {
    const folder = await mk(unique('Cached'));
    const response = await s.me.get(`/api/v1/folders/${folder.id}`);
    expect(response.status).toBe(200);
    expect(response.headers.etag).toBe(`"${folder.revision}"`);
    expect(response.headers['cache-control']).toBe('private, no-cache');
    const cached = await s.me.get(`/api/v1/folders/${folder.id}`, {
      'if-none-match': `"${folder.revision}"`,
    });
    expect(cached.status).toBe(304);
    expect(cached.text).toBe('');
    // the token covers what the representation shows: a new child changes it
    await mk(unique('Child'), folder.id);
    const after = await s.me.get(`/api/v1/folders/${folder.id}`, {
      'if-none-match': `"${folder.revision}"`,
    });
    expect(after.status).toBe(200);
    expect(after.json<Folder>().child_count).toBe(1);
    expect(after.json<Folder>().revision).not.toBe(folder.revision);
  });

  it('is 404 for a missing and for a trashed folder, the same answer for both; a malformed ID is 400', async () => {
    const trashed = await insertFolder(s.harness.handle.db, {
      name: unique('Trashed'),
      trashed: true,
    });
    for (const id of [MISSING_ID, trashed]) {
      s.problemOf(await s.me.get(`/api/v1/folders/${id}`), 404, 'not_found');
      s.problemOf(await patch({ id } as Folder, { name: 'X' }, 'abc'), 404, 'not_found');
    }
    const malformed = s.problemOf(
      await s.me.get('/api/v1/folders/not-a-uuid'),
      400,
      'invalid_request',
    );
    expect(malformed.errors?.[0]).toMatchObject({ location: 'path', path: '/folder_id' });
    const query = s.problemOf(
      await s.me.get(`/api/v1/folders/${MISSING_ID}?x=1`),
      400,
      'invalid_request',
    );
    expect(query.errors?.[0]).toMatchObject({ location: 'query', code: 'unknown_parameter' });
  });
});

describe('folder.list', () => {
  it('lists a flat page ordered by parent (top level first), name and ID, paged by keyset', async () => {
    const tag = unique('List');
    const top = await Promise.all([mk(`${tag} b`), mk(`${tag} A`), mk(`${tag} c`)]);
    const child = await mk(`${tag} child`, top[0].id);
    const all = await s.me.get('/api/v1/folders?limit=200');
    expect(all.status).toBe(200);
    s.conforms('FolderPage', all.json());
    const items = all.json<{ items: Folder[] }>().items;
    const mine = items.filter((folder) => folder.name.startsWith(tag));
    // top level (null parent) first, ordered case-insensitively by name; then the child
    expect(mine.map((folder) => folder.name)).toEqual([
      `${tag} A`,
      `${tag} b`,
      `${tag} c`,
      `${tag} child`,
    ]);
    expect(items.findIndex((f) => f.id === child.id)).toBeGreaterThan(
      items.findIndex((f) => f.id === top[2].id),
    );

    // paging with a tiny limit visits every folder once, in the same order
    const walked = await walkPages<Folder>(s, '/api/v1/folders?limit=2', 2);
    const seen = walked.items.map((folder) => folder.id);
    expect(walked.pages).toBeGreaterThan(1);
    expect(seen).toEqual(items.map((folder) => folder.id));
    expect(new Set(seen).size).toBe(seen.length);
  });

  it('filters the direct children of a parent and the top level; both together are refused', async () => {
    const root = await mk(unique('Filter'));
    const [a, b] = [await mk('Alpha', root.id), await mk('Beta', root.id)];
    await mk('Deep', a.id);
    const children = await s.me.get(`/api/v1/folders?parent_id=${root.id}`);
    expect(children.json<{ items: Folder[] }>().items.map((f) => f.id)).toEqual([a.id, b.id]);
    const roots = (await s.me.get('/api/v1/folders?root=true&limit=200')).json<{
      items: Folder[];
    }>();
    expect(roots.items.every((folder) => folder.parent_id === null)).toBe(true);
    expect(roots.items.some((folder) => folder.id === root.id)).toBe(true);
    const both = s.problemOf(
      await s.me.get(`/api/v1/folders?root=true&parent_id=${root.id}`),
      400,
      'invalid_request',
    );
    expect(both.errors?.[0]).toMatchObject({ location: 'query', code: 'domain_rule' });
    // an unknown parent has no children: an empty page, not an error
    const none = await s.me.get(`/api/v1/folders?parent_id=${MISSING_ID}`);
    expect(none.json()).toEqual({ items: [], next_cursor: null });
  });

  it('excludes trashed folders and binds a cursor to its filters and principal', async () => {
    const root = await mk(unique('Binding'));
    await mk('One', root.id);
    await mk('Two', root.id);
    await insertFolder(s.harness.handle.db, { name: 'Gone', parentId: root.id, trashed: true });
    const first = (await s.me.get(`/api/v1/folders?parent_id=${root.id}&limit=1`)).json<{
      items: Folder[];
      next_cursor: string;
    }>();
    expect(first.items).toHaveLength(1);
    const rest = (
      await s.me.get(`/api/v1/folders?parent_id=${root.id}&limit=1&cursor=${first.next_cursor}`)
    ).json<{ items: Folder[]; next_cursor: string | null }>();
    expect(rest.items.map((f) => f.name)).toEqual(['Two']);
    expect(rest.next_cursor).toBeNull();
    const mismatch = s.problemOf(
      await s.me.get(`/api/v1/folders?limit=1&cursor=${first.next_cursor}`),
      400,
      'invalid_request',
    );
    expect(mismatch.errors?.[0]?.code).toBe('cursor_parameter_mismatch');
    const forged = s.problemOf(
      await s.as(
        s.agent,
        'GET',
        `/api/v1/folders?parent_id=${root.id}&limit=1&cursor=${first.next_cursor}`,
      ),
      400,
      'invalid_request',
    );
    expect(forged.errors?.[0]?.code).toBe('cursor_parameter_mismatch');
    s.problemOf(await s.me.get('/api/v1/folders?cursor=garbage-garbage'), 400, 'invalid_request');
  });

  it('validates every parameter and reports all problems at once', async () => {
    const problem = s.problemOf(
      await s.me.get('/api/v1/folders?limit=0&parent_id=x&root=maybe&zzz=1&limit=2'),
      400,
      'invalid_request',
    );
    expect((problem.errors ?? []).map((e) => `${e.path}:${e.code}`).sort()).toEqual([
      '/limit:duplicate_parameter',
      '/parent_id:invalid_format',
      '/root:invalid_format',
      '/zzz:unknown_parameter',
    ]);
  });
});

describe('folder.update', () => {
  it('renames a folder under If-Match: new ETag, updated path of its descendants', async () => {
    const created = await mk(unique('Root'));
    const child = await mk('Child', created.id);
    // the child changed what the root shows (its counts), so its token is the one read now
    const root = await read(created.id);
    const response = await patch(root, { name: '  Renamed   root ' });
    expect(response.status, response.text).toBe(200);
    const body = response.json<Folder>();
    s.conforms('Folder', body);
    expect(body.name).toBe('Renamed root');
    expect(body.revision).not.toBe(root.revision);
    expect(response.headers.etag).toBe(`"${body.revision}"`);
    const moved = await read(child.id);
    expect(moved.path.map((entry) => entry.name)).toEqual(['Renamed root', 'Child']);
    // a case-only change of the own name is a rename, not a collision
    const upper = await patch(body, { name: 'RENAMED ROOT' });
    expect(upper.status, upper.text).toBe(200);
  });

  it('moves a folder with its subtree, to another parent and to the top level', async () => {
    const a = await mk(unique('A'));
    const b = await mk(unique('B'));
    const created = await mk('Sub', a.id);
    const leaf = await mk('Leaf', created.id);
    const sub = await read(created.id);
    const moved = await patch(sub, { parent_id: b.id });
    expect(moved.status, moved.text).toBe(200);
    expect(moved.json<Folder>().path.map((entry) => entry.id)).toEqual([b.id, sub.id]);
    expect((await read(leaf.id)).path.map((entry) => entry.id)).toEqual([b.id, sub.id, leaf.id]);
    expect((await read(a.id)).child_count).toBe(0);
    expect((await read(b.id)).child_count).toBe(1);
    const top = await patch(await read(sub.id), { parent_id: null });
    expect(top.status, top.text).toBe(200);
    expect(top.json<Folder>()).toMatchObject({ parent_id: null, path: [{ id: sub.id }] });
  });

  it('requires If-Match: 428 without it, 400 invalid_if_match when malformed, 412 with current when stale', async () => {
    const folder = await mk(unique('Conditional'));
    const url = `/api/v1/folders/${folder.id}`;
    s.problemOf(await s.me.patch(url, { name: 'X' }), 428, 'precondition_required');
    for (const value of ['*', `W/"${folder.revision}"`, folder.revision, `"a", "b"`, '""']) {
      const problem = s.problemOf(
        await s.me.patch(url, { name: 'X' }, { 'if-match': value }),
        400,
        'invalid_request',
      );
      expect(problem.errors?.[0]).toMatchObject({ location: 'header', code: 'invalid_if_match' });
    }
    const renamed = await patch(folder, { name: unique('Fresh') });
    expect(renamed.status).toBe(200);
    const stale = await patch(folder, { name: unique('Lost update') });
    const problem = s.problemOf(stale, 412, 'stale_revision');
    expect(problem.current).toEqual({ id: folder.id, revision: renamed.json<Folder>().revision });
    expect(stale.headers.etag).toBe(`"${renamed.json<Folder>().revision}"`);
    // header problems are reported together with body problems, before the target is resolved
    const both = s.problemOf(
      await s.me.patch(`/api/v1/folders/${MISSING_ID}`, { name: 5 }, { 'if-match': '*' }),
      400,
      'invalid_request',
    );
    expect((both.errors ?? []).map((e) => e.path).sort()).toEqual(['/If-Match', '/name']);
  });

  it('is stale when anything the representation shows changed: a new child, an article, a rename above', async () => {
    const created = await mk(unique('Shown'));
    const child = await mk('Kid', created.id);
    const root = await read(created.id);
    const token = child.revision;
    // a new child changed what the root shows: its old token is refused
    s.problemOf(await patch(created, { name: unique('Too early') }), 412, 'stale_revision');
    const renamed = await patch(root, { name: unique('Renamed above') });
    expect(renamed.status, renamed.text).toBe(200);
    // the path of the child changed with its ancestor
    s.problemOf(await patch(child, { name: 'Other' }, token), 412, 'stale_revision');
  });

  it('refuses a move below the folder itself or one of its descendants (would_create_cycle)', async () => {
    const a = await mk(unique('Cycle'));
    const b = await mk('B', a.id);
    const c = await mk('C', b.id);
    const fresh = await read(a.id);
    const below = s.problemOf(await patch(fresh, { parent_id: c.id }), 409, 'state_conflict');
    expect(below.errors?.[0]).toMatchObject({
      location: 'body',
      path: '/parent_id',
      code: 'would_create_cycle',
      details: { cycle: [a.id, b.id, c.id, a.id] },
    });
    const self = s.problemOf(await patch(fresh, { parent_id: a.id }), 409, 'state_conflict');
    expect(self.errors?.[0]).toMatchObject({
      code: 'would_create_cycle',
      details: { cycle: [a.id, a.id] },
    });
    // nothing changed
    expect((await read(a.id)).parent_id).toBeNull();
    expect((await read(c.id)).path.map((entry) => entry.id)).toEqual([a.id, b.id, c.id]);
  });

  it('keeps the tree acyclic when two moves race for the same folders', async () => {
    const a = await mk(unique('Race A'));
    const b = await mk(unique('Race B'));
    const [first, second] = await Promise.all([
      patch(a, { parent_id: b.id }),
      patch(b, { parent_id: a.id }),
    ]);
    const statuses = [first.status, second.status].sort();
    // one wins; the other sees a changed representation (412) or the cycle (409)
    expect(statuses[0]).toBe(200);
    expect([409, 412]).toContain(statuses[1]);
    const [ra, rb] = [await read(a.id), await read(b.id)];
    expect(ra.path.length + rb.path.length).toBe(3);
  });

  it('refuses a sibling name on rename and on move, and an unknown parent, with all-or-nothing writes', async () => {
    const root = await mk(unique('Names'));
    const other = await mk(unique('Elsewhere'));
    await mk('Taken', root.id);
    const mine = await mk('Mine', other.id);
    const rename = await patch(await read(root.id), { name: unique('Fine') });
    expect(rename.status, rename.text).toBe(200);
    const clash = await mk('Taken', other.id);
    const moving = s.problemOf(await patch(clash, { parent_id: root.id }), 409, 'state_conflict');
    expect(moving.errors?.[0]).toMatchObject({ path: '/parent_id', code: 'name_taken' });
    const renaming = s.problemOf(await patch(mine, { name: 'TAKEN' }), 409, 'state_conflict');
    expect(renaming.errors?.[0]).toMatchObject({ code: 'name_taken' });
    const unknown = s.problemOf(
      await patch(await read(mine.id), { parent_id: MISSING_ID }),
      400,
      'invalid_request',
    );
    expect(unknown.errors?.[0]).toMatchObject({ path: '/parent_id', code: 'invalid_reference' });
    const after = await read(mine.id);
    expect(after.parent_id).toBe(other.id);
    expect(after.name).toBe('Mine');
  });

  it('refuses a move that pushes the subtree beyond 32 levels', async () => {
    let deep: Folder | undefined;
    for (let level = 1; level <= 30; level += 1) deep = await mk(`D${String(level)}`, deep?.id);
    const sub = await mk(unique('Sub'));
    await mk('SubChild', sub.id);
    await mk(
      'SubGrandchild',
      (await s.me.get(`/api/v1/folders?parent_id=${sub.id}`)).json<{ items: Folder[] }>().items[0]
        ?.id,
    );
    const problem = s.problemOf(
      await patch(await read(sub.id), { parent_id: deep?.id }),
      400,
      'invalid_request',
    );
    expect(problem.errors?.[0]).toMatchObject({ path: '/parent_id', code: 'domain_rule' });
  });

  it('validates the merge patch strictly and treats an unchanged patch as a no-op', async () => {
    const folder = await mk(unique('Strict'));
    for (const body of [{}, { name: 5 }, { parent_id: 'x' }, { extra: 1 }, [], 'x']) {
      s.problemOf(await patch(folder, body), 400, 'invalid_request');
    }
    s.problemOf(
      await s.me.patch(
        `/api/v1/folders/${folder.id}`,
        { name: 'X' },
        { ...ifMatch(folder.revision), 'content-type': 'application/json' },
      ),
      415,
      'unsupported_media_type',
    );
    const before = await s.harness.handle.db.selectFrom('audit_log').select('id').execute();
    const same = await patch(folder, { name: folder.name, parent_id: null });
    expect(same.status).toBe(200);
    expect(same.json<Folder>()).toEqual(folder);
    const after = await s.harness.handle.db.selectFrom('audit_log').select('id').execute();
    expect(after).toHaveLength(before.length);
  });

  it('audit-logs renames and moves with the principal and identifiers only', async () => {
    const root = await mk(unique('Audited'));
    const target = await mk(unique('Target'));
    const name = unique('Secret name');
    const renamed = (await patch(root, { name })).json<Folder>();
    const moved = await s.as(
      s.agent,
      'PATCH',
      `/api/v1/folders/${root.id}`,
      { parent_id: target.id },
      ifMatch(renamed.revision),
    );
    expect(moved.status, moved.text).toBe(200);
    const entries = await s.harness.handle.db
      .selectFrom('audit_log')
      .selectAll()
      .where('entity_id', '=', root.id)
      .orderBy('occurred_at')
      .orderBy('id')
      .execute();
    expect(entries.map((entry) => entry.action)).toEqual([
      'folder.created',
      'folder.updated',
      'folder.updated',
    ]);
    expect(entries[1]?.metadata).toMatchObject({ changed: ['name'] });
    expect(entries[2]).toMatchObject({ principal_id: s.agent.caller.principalId });
    expect(entries[2]?.metadata).toMatchObject({
      changed: ['parent_id'],
      parent_id: target.id,
      previous_parent_id: null,
    });
    expect(JSON.stringify(entries)).not.toContain(name);
  });
});

describe('counts and descendants filters', () => {
  const article = async (title: string, home: string, cross: string[] = []) => {
    const response = await s.me.post('/api/v1/articles', {
      title,
      language: 'en',
      home_folder_id: home,
      cross_listing_folder_ids: cross,
    });
    expect(response.status, response.text).toBe(201);
    return response.json<{ id: string }>();
  };

  it('counts homed articles and, with descendants and cross-listings, each article once', async () => {
    const root = await mk(unique('Counts'));
    const bio = await mk('Bio', root.id);
    const zoo = await mk('Zoo', bio.id);
    const other = await mk(unique('Other'));
    await article('Cells', bio.id);
    await article('Animals', zoo.id, [bio.id, other.id]); // listed twice below root: counted once
    const trashed = await article('Gone', zoo.id);
    await s.harness.handle.db
      .updateTable('article')
      .set({ trashed_at: new Date('2026-12-09T09:30:00.000Z') })
      .where('id', '=', trashed.id)
      .execute();
    const [r, b, z, o] = [
      await read(root.id),
      await read(bio.id),
      await read(zoo.id),
      await read(other.id),
    ];
    expect([r.article_count, r.article_count_with_descendants, r.child_count]).toEqual([0, 2, 1]);
    expect([b.article_count, b.article_count_with_descendants]).toEqual([1, 2]);
    expect([z.article_count, z.article_count_with_descendants]).toEqual([1, 1]);
    // cross-listed here: it does not add a homed article, but it is in the folder's scope
    expect([o.article_count, o.article_count_with_descendants]).toEqual([0, 1]);
    s.conforms('Folder', r);
  });

  it('filters articles by folder with descendants and follows moves of the subtree', async () => {
    const a = await mk(unique('Scope A'));
    const b = await mk(unique('Scope B'));
    const sub = await mk('Sub', a.id);
    const inSub = await article('In sub', sub.id);
    const inA = await article('In A', a.id);
    const ids = async (folder: string, query = '') =>
      (await s.me.get(`/api/v1/articles?folder_id=${folder}${query}&limit=200`))
        .json<{ items: { id: string }[] }>()
        .items.map((item) => item.id)
        .sort();
    expect(await ids(a.id)).toEqual([inSub.id, inA.id].sort());
    expect(await ids(a.id, '&descendants=false')).toEqual([inA.id]);
    expect(await ids(sub.id)).toEqual([inSub.id]);
    const moved = await patch(await read(sub.id), { parent_id: b.id });
    expect(moved.status, moved.text).toBe(200);
    expect(await ids(a.id)).toEqual([inA.id]);
    expect(await ids(b.id)).toEqual([inSub.id]);
    expect(await ids(b.id, '&home_only=true')).toEqual([inSub.id]);
  });
});

describe('authentication, CSRF, principal type and scopes of every folder operation', () => {
  let target: Folder;

  beforeAll(async () => {
    target = await mk(unique('Guarded'));
  });

  const endpoints = (): readonly GuardEndpoint[] => [
    {
      name: 'folder.list',
      method: 'GET',
      path: () => '/api/v1/folders',
      agent: true,
      scopes: ['knowledge:read'],
    },
    {
      name: 'folder.get',
      method: 'GET',
      path: () => `/api/v1/folders/${target.id}`,
      agent: true,
      scopes: ['knowledge:read'],
    },
    {
      name: 'folder.create',
      method: 'POST',
      path: () => '/api/v1/folders',
      body: () => ({ name: unique('Created') }),
      agent: true,
      scopes: ['knowledge:write', 'knowledge:read'],
    },
    {
      name: 'folder.update',
      method: 'PATCH',
      path: () => `/api/v1/folders/${target.id}`,
      body: () => ({ name: unique('Updated') }),
      headers: () => ifMatch(target.revision),
      agent: true,
      scopes: ['knowledge:write', 'knowledge:read'],
    },
  ];

  guardTests(() => s, endpoints);
});
