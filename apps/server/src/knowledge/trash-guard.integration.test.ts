import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { browserHeaders, ORIGIN } from '../test/auth-harness.ts';
import { insertFolder } from '../test/knowledge-support.ts';
import { MISSING_ID, startSuite, type Client, type Suite } from '../test/organization-support.ts';
import {
  end,
  ifMatch,
  makeArticle,
  makeFolder,
  makeRelationship,
  makeSource,
  makeTag,
  trashIt,
} from '../test/trash-support.ts';

/**
 * The operation-independent checks of card v0.2-14 for every endpoint of card v0.2-9 (the six
 * deletes, `trash.list`, `trash.restore`, `trash.purge`), table-driven from the operation matrix
 * (`spec/openapi/scope-matrix.json`, pinned against `OPERATIONS` by `authorize.test.ts`): a missing
 * or invalid credential is the uniform 401; an invalid CSRF token or origin on a session write is
 * `403 csrf_failed`; authentication and CSRF are answered before principal, scope, validation or
 * existence; an agent or device is refused as a principal where the matrix lists session only, and
 * a principal without the operation's scopes gets `insufficient_scope` naming all of them; a
 * missing or non-visible resource is 404.
 */

let s: Suite;
let folder: string;

beforeAll(async () => {
  s = await startSuite();
  folder = await insertFolder(s.harness.handle.db, { name: 'Guard tests' });
});

afterAll(async () => {
  await s.close();
});

interface Endpoint {
  readonly name: string;
  readonly method: 'GET' | 'POST' | 'DELETE';
  readonly path: string;
  readonly headers: Record<string, string>;
  readonly principals: readonly ('session' | 'agent' | 'device')[];
  readonly scopes: readonly string[];
}

/** The token inside the quotes of an `ETag` header value. */
function tokenFrom(etag: string | string[] | undefined): string {
  if (typeof etag !== 'string') throw new Error('no ETag');
  return etag.slice(1, -1);
}

/** One fresh target per endpoint: live for the deletes, trashed for restore and purge. */
async function endpoints(): Promise<Endpoint[]> {
  const live = async <T extends { id: string; revision: string }>(make: Promise<T>) => make;
  const article = await live(makeArticle(s, folder));
  const section = (await makeArticle(s, folder, undefined, '# One\n\nx')).sections[0]?.id ?? '';
  const sectionToken = tokenFrom((await s.me.get(`/api/v1/sections/${section}`)).headers.etag);
  const source = await live(makeSource(s));
  const leaf = await live(makeFolder(s));
  const tag = await live(makeTag(s));
  const [a, b] = [await makeArticle(s, folder), await makeArticle(s, folder)];
  const edge = await live(
    makeRelationship(s, 'follow_up', end('article', a.id), end('article', b.id)),
  );
  const trashedTag = await live(makeTag(s));
  const entry = (await trashIt(s, `/api/v1/tags/${trashedTag.id}`, trashedTag.revision)).json<{
    id: string;
    revision: string;
  }>();
  const deleteOnly = ['knowledge:delete', 'knowledge:read'];
  const del = (name: string, path: string, revision: string): Endpoint => ({
    name,
    method: 'DELETE',
    path,
    headers: ifMatch(revision),
    principals: ['session'],
    scopes: deleteOnly,
  });
  return [
    del('article.delete', `/api/v1/articles/${article.id}`, article.revision),
    del('section.delete', `/api/v1/sections/${section}`, sectionToken),
    del('source.delete', `/api/v1/sources/${source.id}`, source.revision),
    del('folder.delete', `/api/v1/folders/${leaf.id}`, leaf.revision),
    del('tag.delete', `/api/v1/tags/${tag.id}`, tag.revision),
    del('relationship.delete', `/api/v1/relationships/${edge.id}`, edge.revision),
    {
      name: 'trash.list',
      method: 'GET',
      path: '/api/v1/trash',
      headers: {},
      principals: ['session', 'agent'],
      scopes: ['knowledge:read'],
    },
    {
      name: 'trash.restore',
      method: 'POST',
      path: `/api/v1/trash/${entry.id}/restore`,
      headers: ifMatch(entry.revision),
      principals: ['session', 'agent'],
      scopes: deleteOnly,
    },
    {
      name: 'trash.purge',
      method: 'DELETE',
      path: `/api/v1/trash/${entry.id}`,
      headers: ifMatch(entry.revision),
      principals: ['session'],
      scopes: ['admin'],
    },
  ];
}

const isWrite = (endpoint: Endpoint): boolean => endpoint.method !== 'GET';
const missingOf = (path: string): string =>
  path.replaceAll(/[0-9a-f]{8}-[0-9a-f-]{27}/gu, MISSING_ID);

const call = (endpoint: Endpoint, headers: Record<string, string>, path = endpoint.path) =>
  s.harness.http(endpoint.method, path, { headers: { ...endpoint.headers, ...headers } });

const bearerCall = (client: Client, endpoint: Endpoint, path = endpoint.path) =>
  s.as(client, endpoint.method, path, undefined, endpoint.headers);

describe('trash endpoints: authentication and CSRF', () => {
  it('a missing credential is the one uniform 401 on every endpoint', async () => {
    for (const endpoint of await endpoints()) {
      const response = await call(endpoint, {});
      s.problemOf(response, 401, 'unauthenticated');
      expect(response.headers['www-authenticate'], endpoint.name).toBe('Bearer realm="noetelia"');
    }
  });

  it('an invalid or unknown credential is 401, and a valid cookie does not rescue a bad bearer token', async () => {
    for (const endpoint of await endpoints()) {
      for (const authorization of ['Bearer unknown-token', 'Basic dXNlcjpwYXNz']) {
        const response = await call(endpoint, {
          authorization,
          cookie: s.owner.cookie,
          'x-csrf-token': s.owner.csrf,
          origin: ORIGIN,
        });
        s.problemOf(response, 401, 'unauthenticated');
      }
    }
    // a revoked-looking cookie (garbage) is 401 too
    for (const endpoint of await endpoints()) {
      s.problemOf(
        await call(endpoint, {
          cookie: 'noetelia_session=garbage',
          'x-csrf-token': 'x',
          origin: ORIGIN,
        }),
        401,
        'unauthenticated',
      );
    }
  });

  it('a cookie session needs a valid CSRF token and origin on every write (403 csrf_failed)', async () => {
    const { cookie, csrf } = s.owner;
    const variants: Record<string, string>[] = [
      { cookie, origin: ORIGIN },
      { cookie, origin: ORIGIN, 'x-csrf-token': 'x'.repeat(csrf.length) },
      { cookie, 'x-csrf-token': csrf },
      { cookie, 'x-csrf-token': csrf, origin: 'https://evil.example' },
    ];
    for (const endpoint of (await endpoints()).filter(isWrite)) {
      for (const headers of variants) {
        s.problemOf(await call(endpoint, headers), 403, 'csrf_failed');
      }
    }
  });

  it('answers authentication and CSRF before the principal, scope, validation or existence of the target', async () => {
    for (const endpoint of await endpoints()) {
      const missing = missingOf(endpoint.path);
      // unauthenticated to a missing target: 401, never 404 (no existence oracle)
      s.problemOf(await call({ ...endpoint, headers: {} }, {}, missing), 401, 'unauthenticated');
      if (isWrite(endpoint)) {
        // a session write without CSRF to a missing target with a malformed If-Match: csrf_failed
        const response = await s.harness.http(endpoint.method, missing, {
          headers: { cookie: s.owner.cookie, origin: ORIGIN, 'if-match': '*' },
        });
        s.problemOf(response, 403, 'csrf_failed');
      }
    }
  });
});

describe('trash endpoints: principal and scope denial', () => {
  it('session-only operations refuse agents and devices as principals before the scope, the header or the target', async () => {
    for (const endpoint of (await endpoints()).filter((e) => !e.principals.includes('agent'))) {
      for (const client of [s.agent, s.readOnlyAgent, s.device]) {
        const bare = { ...endpoint, headers: {} };
        s.problemOf(await bearerCall(client, bare), 403, 'principal_not_permitted');
        s.problemOf(
          await bearerCall(client, bare, missingOf(endpoint.path)),
          403,
          'principal_not_permitted',
        );
      }
    }
  });

  it('devices are no principal of any trash operation', async () => {
    for (const endpoint of await endpoints()) {
      s.problemOf(await bearerCall(s.device, endpoint), 403, 'principal_not_permitted');
    }
  });

  it('an agent without the scopes of the operation gets insufficient_scope naming all of them', async () => {
    const noDelete = [s.agent, s.readOnlyAgent, s.writeOnlyAgent];
    for (const endpoint of (await endpoints()).filter((e) => e.principals.includes('agent'))) {
      const lacking = endpoint.name === 'trash.list' ? [s.writeOnlyAgent] : noDelete;
      for (const client of lacking) {
        const problem = s.problemOf(await bearerCall(client, endpoint), 403, 'insufficient_scope');
        expect(problem.required_scopes, endpoint.name).toEqual([...endpoint.scopes]);
      }
    }
  });

  it('knowledge:delete alone does not imply knowledge:read, nor admin knowledge:delete (R1)', async () => {
    const [restore, purge] = (await endpoints()).slice(-2) as [Endpoint, Endpoint];
    const deleteOnly = await s.client('agent', ['knowledge:delete']);
    const problem = s.problemOf(await bearerCall(deleteOnly, restore), 403, 'insufficient_scope');
    expect(problem.required_scopes).toEqual(['knowledge:delete', 'knowledge:read']);
    // an agent holding every scope is still no principal of the purge
    const everything = await s.client('agent', [
      'admin',
      'knowledge:read',
      'knowledge:write',
      'knowledge:delete',
    ]);
    s.problemOf(await bearerCall(everything, purge), 403, 'principal_not_permitted');
  });

  it('an agent with knowledge:delete and knowledge:read lists and restores (R5) but cannot purge or delete', async () => {
    const all = await endpoints();
    const [list, restore, purge, firstDelete] = [all[6], all[7], all[8], all[0]] as [
      Endpoint,
      Endpoint,
      Endpoint,
      Endpoint,
    ];
    const curator = await s.client('agent', ['knowledge:read', 'knowledge:delete']);
    expect((await bearerCall(curator, list)).status).toBe(200);
    const restored = await bearerCall(curator, restore);
    expect(restored.status, restored.text).toBe(200);
    s.conforms('RestoreResult', restored.json());
    s.problemOf(await bearerCall(curator, purge), 403, 'principal_not_permitted');
    s.problemOf(await bearerCall(curator, firstDelete), 403, 'principal_not_permitted');
  });
});

describe('trash endpoints: missing and non-visible resources', () => {
  it('a missing target is 404 on every endpoint that has one (with a valid precondition)', async () => {
    for (const endpoint of (await endpoints()).filter((e) => e.name !== 'trash.list')) {
      s.problemOf(await ownerCall(endpoint, missingOf(endpoint.path)), 404, 'not_found');
    }
  });

  it('a live entity is not in the trash: restore and purge answer 404, and a trashed one is 404 to delete again', async () => {
    const live = await makeArticle(s, folder);
    const tokenOfLive = live.revision;
    s.problemOf(
      await s.me.post(`/api/v1/trash/${live.id}/restore`, undefined, ifMatch(tokenOfLive)),
      404,
      'not_found',
    );
    s.problemOf(
      await s.me.delete(`/api/v1/trash/${live.id}`, ifMatch(tokenOfLive)),
      404,
      'not_found',
    );
    const first = await trashIt(s, `/api/v1/articles/${live.id}`, live.revision);
    expect(first.status, first.text).toBe(200);
    s.problemOf(await trashIt(s, `/api/v1/articles/${live.id}`, live.revision), 404, 'not_found');
    // a trashed entity is invisible to the ordinary delete route of another type, too
    s.problemOf(await trashIt(s, `/api/v1/sections/${live.id}`, live.revision), 404, 'not_found');
  });

  it('every path parameter must be a UUID (400, reported with the others)', async () => {
    for (const path of [
      '/api/v1/articles/nope',
      '/api/v1/sections/nope',
      '/api/v1/sources/nope',
      '/api/v1/folders/nope',
      '/api/v1/tags/nope',
      '/api/v1/relationships/nope',
      '/api/v1/trash/nope',
    ]) {
      const response = await s.me.delete(path, ifMatch('x'));
      expect(response.status, path).toBe(400);
    }
    expect((await s.me.post('/api/v1/trash/nope/restore', undefined, ifMatch('x'))).status).toBe(
      400,
    );
  });
});

async function ownerCall(endpoint: Endpoint, path: string) {
  const headers = browserHeaders(s.owner, endpoint.headers);
  return s.harness.http(endpoint.method, path, { headers });
}
