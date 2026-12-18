/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-unsafe-return, @typescript-eslint/restrict-template-expressions -- parsed JSON response bodies are checked against the contract schemas and then read untyped */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  createOpenApiValidators,
  loadOpenApi,
  type OpenApiValidators,
} from '../../../../packages/contract-tests/src/openapi-files.ts';
import {
  loginAs,
  ORIGIN,
  OWNER_PASSWORD,
  provisionOwner,
  startHarness,
  type Harness,
  type HttpResult,
  type SessionState,
} from '../test/auth-harness.ts';
import {
  AGENT_PRESET,
  asOwner,
  bearer,
  bearerRegistry,
  DEVICE_PRESET,
  insertClient,
  insertFolder,
} from '../test/knowledge-support.ts';
import {
  citeId,
  claimId,
  cite,
  claimSpan,
  createSourceVia,
  MISSING_ID,
  type NewSource,
} from '../test/provenance-support.ts';

/**
 * Conformance of the revisioned writes and the revision history against the merged REST contract
 * (docs/API_SPECIFICATION.md §14; spec/openapi/v1.yaml), end to end on a real PostgreSQL:
 * `article.update`, `section.update`, `source.update`, `revision.list`, `revision.get`,
 * `revision.revert` and `change.list` — authentication, CSRF, principal type, scope, 404, the
 * preconditions (428, 400, 412), the change-class rules, dry run and confirmation token, stale
 * edits and stale reverts, retained history and the consistency of claims, citations and pins.
 */

const registry = bearerRegistry();
let harness: Harness;
let owner: SessionState;
let me: ReturnType<typeof asOwner>;
let validators: OpenApiValidators;
let folder: string;
let agent: { token: string; caller: { principalId: string } };
let readOnlyAgent: { token: string };
let writeOnlyAgent: { token: string };
let device: { token: string };
let alice: NewSource;
let bob: NewSource;

beforeAll(async () => {
  harness = await startHarness({ bearer: registry.resolver });
  owner = await provisionOwner(harness);
  me = asOwner(harness, owner);
  validators = createOpenApiValidators(loadOpenApi());
  folder = await insertFolder(harness.handle.db, { name: 'Revisions' });
  agent = await insertClient(harness, 'agent', AGENT_PRESET, 'Curator');
  readOnlyAgent = await insertClient(harness, 'agent', ['knowledge:read']);
  writeOnlyAgent = await insertClient(harness, 'agent', ['knowledge:write']);
  device = await insertClient(harness, 'device', DEVICE_PRESET);
  for (const client of [agent, readOnlyAgent, writeOnlyAgent, device]) {
    registry.add(client as Parameters<typeof registry.add>[0]);
  }
  alice = await createSourceVia(me, {
    title: 'Plant Physiology',
    author: [{ family: 'Taiz', given: 'Lincoln' }],
    issued: { 'date-parts': [[2015]] },
  });
  bob = await createSourceVia(me, {
    title: 'The Calvin Cycle Revisited',
    author: [{ literal: 'B. Calvin' }],
    issued: { 'date-parts': [[1962]] },
  });
});

afterAll(async () => {
  await harness.close();
});

function conforms(schema: string, value: unknown): void {
  const validate = validators.compile({ $ref: `#/components/schemas/${schema}` });
  expect(validate(value), JSON.stringify(validate.errors?.slice(0, 5))).toBe(true);
}

interface Problem {
  status: number;
  code: string;
  category: string;
  current?: { id: string; revision: string };
  required_scopes?: string[];
  errors?: {
    location: string;
    path: string;
    code: string;
    details?: Record<string, any>;
  }[];
}

function problemOf(response: HttpResult, status: number, code: string): Problem {
  expect(response.status, response.text).toBe(status);
  expect(response.headers['content-type']).toContain('application/problem+json');
  const body = response.json<Problem>();
  expect(body.code).toBe(code);
  conforms('Problem', body);
  return body;
}

const match = (token: string): Record<string, string> => ({ 'if-match': `"${token}"` });
const tokenHeader = (token: string): Record<string, string> => ({ 'x-confirmation-token': token });

interface ArticleBody {
  id: string;
  revision: string;
  title: string;
  tldr: { source: string } | null;
  sections: {
    id: string;
    revision: string;
    title: string;
    depth: number;
    parent_id: string | null;
    position: number;
    body: { source: string };
  }[];
  document?: { source: string; headings: { section_id: string }[] };
  save?: {
    revision_id: string | null;
    revision_number: number | null;
    warnings: any[];
    headings: any[];
  };
}

async function newArticle(source: string, title = 'Photosynthesis'): Promise<ArticleBody> {
  const response = await me.post('/api/v1/articles', {
    title,
    language: 'en',
    home_folder_id: folder,
    document: { source },
  });
  expect(response.status, response.text).toBe(201);
  return response.json<ArticleBody>();
}

async function readArticle(id: string): Promise<ArticleBody> {
  const response = await me.get(`/api/v1/articles/${id}?include=document`);
  expect(response.status, response.text).toBe(200);
  return response.json<ArticleBody>();
}

async function readSection(id: string) {
  const response = await me.get(`/api/v1/sections/${id}`);
  expect(response.status, response.text).toBe(200);
  return response.json<any>();
}

async function readSource(id: string) {
  const response = await me.get(`/api/v1/sources/${id}`);
  expect(response.status, response.text).toBe(200);
  return response.json<any>();
}

const counts = async () => {
  const db = harness.handle.db;
  const one = async (table: 'revision' | 'audit_log' | 'claim' | 'citation') =>
    Number(
      (
        await db
          .selectFrom(table)
          .select((eb) => eb.fn.countAll<string>().as('n'))
          .executeTakeFirstOrThrow()
      ).n,
    );
  return {
    revisions: await one('revision'),
    audit: await one('audit_log'),
    claims: await one('claim'),
    citations: await one('citation'),
  };
};

async function revisionsOf(type: 'article' | 'section' | 'source', id: string) {
  const response = await me.get(`/api/v1/revisions?entity_type=${type}&entity_id=${id}`);
  expect(response.status, response.text).toBe(200);
  conforms('RevisionSummaryPage', response.json());
  return response.json<{ items: any[]; next_cursor: string | null }>();
}

// ------------------------------------------------------------- authentication, CSRF, principals

describe('authentication, CSRF, principal type, scope and 404 of the new operations', () => {
  let article: ArticleBody;
  let section: ArticleBody['sections'][number];
  let revisionId: string;

  beforeAll(async () => {
    article = await newArticle('Intro.\n\n# Heading\n\nText.');
    section = sectionOf(article, 0);
    revisionId = (await revisionsOf('section', section.id)).items[0].id;
  });

  const writes = () =>
    [
      {
        name: 'article.update',
        method: 'PATCH',
        path: `/api/v1/articles/${article.id}`,
        body: { title: 'Changed', change_class: 'editorial' },
        type: 'application/merge-patch+json',
      },
      {
        name: 'section.update',
        method: 'PATCH',
        path: `/api/v1/sections/${section.id}`,
        body: { title: 'Changed', change_class: 'editorial' },
        type: 'application/merge-patch+json',
      },
      {
        name: 'source.update',
        method: 'PATCH',
        path: `/api/v1/sources/${alice.id}`,
        body: { notes: 'n', change_class: 'editorial' },
        type: 'application/merge-patch+json',
      },
      {
        name: 'revision.revert',
        method: 'POST',
        path: `/api/v1/revisions/${revisionId}/revert`,
        body: { change_class: 'editorial' },
        type: 'application/json',
      },
    ] as const;
  const reads = () =>
    [
      {
        name: 'revision.list',
        path: `/api/v1/revisions?entity_type=section&entity_id=${section.id}`,
      },
      { name: 'revision.get', path: `/api/v1/revisions/${revisionId}` },
      { name: 'change.list', path: '/api/v1/changes' },
    ] as const;

  it.each(['article.update', 'section.update', 'source.update', 'revision.revert'])(
    '%s: a missing credential is the one uniform 401, before the body or the target is looked at',
    async (name) => {
      const endpoint = writes().find((e) => e.name === name);
      if (endpoint === undefined) throw new Error('unknown endpoint');
      const response = await harness.http(endpoint.method, endpoint.path, {
        headers: { 'content-type': endpoint.type },
        body: endpoint.body,
      });
      problemOf(response, 401, 'unauthenticated');
      expect(response.headers['www-authenticate']).toBe('Bearer realm="noetelia"');
      // the same for a missing target: no existence oracle
      const missing = await harness.http(
        endpoint.method,
        endpoint.path.replace(/[0-9a-f-]{36}/u, MISSING_ID),
        {
          headers: { 'content-type': endpoint.type },
          body: endpoint.body,
        },
      );
      problemOf(missing, 401, 'unauthenticated');
    },
  );

  it.each(['revision.list', 'revision.get', 'change.list'])(
    '%s: a missing credential is 401',
    async (name) => {
      const endpoint = reads().find((e) => e.name === name);
      if (endpoint === undefined) throw new Error('unknown endpoint');
      problemOf(await harness.http('GET', endpoint.path), 401, 'unauthenticated');
    },
  );

  it.each(['article.update', 'section.update', 'source.update', 'revision.revert'])(
    '%s: an invalid bearer token is a 401 and a valid cookie does not rescue it',
    async (name) => {
      const endpoint = writes().find((e) => e.name === name);
      if (endpoint === undefined) throw new Error('unknown endpoint');
      for (const authorization of ['Bearer unknown-token', 'Basic dXNlcjpwYXNz']) {
        const response = await harness.http(endpoint.method, endpoint.path, {
          headers: {
            authorization,
            cookie: owner.cookie,
            'x-csrf-token': owner.csrf,
            origin: ORIGIN,
            'content-type': endpoint.type,
            ...match(article.revision),
          },
          body: endpoint.body,
        });
        problemOf(response, 401, 'unauthenticated');
      }
    },
  );

  const FORGED_COOKIE = `__Host-noetelia_session=${'A'.repeat(43)}`;

  it.each(['revision.list', 'revision.get', 'change.list'])(
    '%s: an unknown bearer token, a non-Bearer scheme and a forged session cookie are 401, a valid cookie does not rescue a bad bearer',
    async (name) => {
      const endpoint = reads().find((e) => e.name === name);
      if (endpoint === undefined) throw new Error('unknown endpoint');
      const attempts: Record<string, string>[] = [
        { authorization: 'Bearer unknown-token' },
        { authorization: 'Bearer ' },
        { authorization: 'Basic dXNlcjpwYXNz' },
        { authorization: owner.cookie },
        { cookie: FORGED_COOKIE },
        { cookie: '__Host-noetelia_session=' },
        { authorization: 'Bearer unknown-token', cookie: owner.cookie },
      ];
      for (const headers of attempts) {
        const response = await harness.http('GET', endpoint.path, { headers });
        const problem = problemOf(response, 401, 'unauthenticated');
        expect(problem.errors).toBeUndefined();
        expect(response.headers['www-authenticate']).toMatch(/^Bearer realm="noetelia"/u);
      }
      // the same answer for a target that does not exist: no existence oracle
      const missing = endpoint.path.replace(/[0-9a-f]{8}-[0-9a-f-]{27}/u, MISSING_ID);
      problemOf(
        await harness.http('GET', missing, { headers: { cookie: FORGED_COOKIE } }),
        401,
        'unauthenticated',
      );
    },
  );

  it.each(['article.update', 'section.update', 'source.update', 'revision.revert'])(
    '%s: a forged session cookie is a 401, not a CSRF or a precondition answer',
    async (name) => {
      const endpoint = writes().find((e) => e.name === name);
      if (endpoint === undefined) throw new Error('unknown endpoint');
      const response = await harness.http(endpoint.method, endpoint.path, {
        headers: {
          cookie: FORGED_COOKIE,
          'x-csrf-token': owner.csrf,
          origin: ORIGIN,
          'content-type': endpoint.type,
          ...match(article.revision),
        },
        body: endpoint.body,
      });
      problemOf(response, 401, 'unauthenticated');
    },
  );

  it.each(['article.update', 'section.update', 'source.update', 'revision.revert'])(
    '%s: a cookie session needs a valid CSRF token and origin (403 csrf_failed)',
    async (name) => {
      const endpoint = writes().find((e) => e.name === name);
      if (endpoint === undefined) throw new Error('unknown endpoint');
      const base = { 'content-type': endpoint.type, ...match(article.revision) };
      const variants: Record<string, string>[] = [
        { ...base, cookie: owner.cookie, origin: ORIGIN }, // no token
        {
          ...base,
          cookie: owner.cookie,
          origin: ORIGIN,
          'x-csrf-token': 'x'.repeat(owner.csrf.length),
        },
        { ...base, cookie: owner.cookie, 'x-csrf-token': owner.csrf }, // no origin indicator
        {
          ...base,
          cookie: owner.cookie,
          'x-csrf-token': owner.csrf,
          origin: 'https://evil.example',
        },
      ];
      for (const headers of variants) {
        const response = await harness.http(endpoint.method, endpoint.path, {
          headers,
          body: endpoint.body,
        });
        problemOf(response, 403, 'csrf_failed');
      }
    },
  );

  it.each(['article.update', 'section.update', 'source.update', 'revision.revert'])(
    '%s: agents and devices are not permitted (change-class safeguard, R7); a missing scope is checked after the type',
    async (name) => {
      const endpoint = writes().find((e) => e.name === name);
      if (endpoint === undefined) throw new Error('unknown endpoint');
      const headers = (token: string) => ({
        ...bearer(token),
        'content-type': endpoint.type,
        ...match(article.revision),
      });
      for (const client of [agent, device, readOnlyAgent, writeOnlyAgent]) {
        const response = await harness.http(endpoint.method, endpoint.path, {
          headers: headers(client.token),
          body: endpoint.body,
        });
        problemOf(response, 403, 'principal_not_permitted');
      }
    },
  );

  it('the history reads need knowledge:read, which no other scope implies (R1)', async () => {
    for (const endpoint of reads()) {
      const refused = await harness.http('GET', endpoint.path, {
        headers: bearer(writeOnlyAgent.token),
      });
      expect(problemOf(refused, 403, 'insufficient_scope').required_scopes).toEqual([
        'knowledge:read',
      ]);
      const allowed = [readOnlyAgent, agent, ...(endpoint.name === 'change.list' ? [] : [device])];
      for (const client of allowed) {
        const ok = await harness.http('GET', endpoint.path, { headers: bearer(client.token) });
        expect(ok.status, `${endpoint.name} ${ok.text}`).toBe(200);
      }
    }
    // the change feed is for the owner and agents: a device is not a permitted principal
    problemOf(
      await harness.http('GET', '/api/v1/changes', { headers: bearer(device.token) }),
      403,
      'principal_not_permitted',
    );
  });

  it('404 for missing and non-visible targets, 428 before the body and 400 for a malformed ID', async () => {
    const trashed = await newArticle('# Gone\n\nText.');
    const trashedSection = trashed.sections[0]?.id ?? '';
    const trashedRevision = (await revisionsOf('section', trashedSection)).items[0].id;
    await harness.handle.db
      .updateTable('article')
      .set({ trashed_at: new Date('2026-12-09T09:30:00.000Z') })
      .where('id', '=', trashed.id)
      .execute();
    const body = { change_class: 'editorial', title: 'x' };
    const targets = [
      ['PATCH', `/api/v1/articles/${MISSING_ID}`, body],
      ['PATCH', `/api/v1/articles/${trashed.id}`, body],
      ['PATCH', `/api/v1/sections/${MISSING_ID}`, body],
      ['PATCH', `/api/v1/sections/${trashedSection}`, body], // its article is trashed
      ['PATCH', `/api/v1/sources/${MISSING_ID}`, { change_class: 'editorial', notes: 'x' }],
      ['POST', `/api/v1/revisions/${MISSING_ID}/revert`, { change_class: 'editorial' }],
      ['POST', `/api/v1/revisions/${trashedRevision}/revert`, { change_class: 'editorial' }],
    ] as const;
    for (const [method, path, payload] of targets) {
      const response =
        method === 'PATCH'
          ? await me.patch(path, payload, match('aaaaaaaaaaaaaaaa'))
          : await me.post(path, payload, match('aaaaaaaaaaaaaaaa'));
      problemOf(response, 404, 'not_found');
    }
    problemOf(await me.get(`/api/v1/revisions/${MISSING_ID}`), 404, 'not_found');
    problemOf(
      await me.get(`/api/v1/revisions?entity_type=section&entity_id=${MISSING_ID}`),
      404,
      'not_found',
    );

    // the conditional header is required before anything else of the request is evaluated
    problemOf(await me.patch(`/api/v1/articles/${article.id}`, body), 428, 'precondition_required');
    problemOf(
      await me.post(`/api/v1/revisions/${revisionId}/revert`, { change_class: 'editorial' }),
      428,
      'precondition_required',
    );
    const malformedId = await me.patch('/api/v1/sections/not-a-uuid', body, match('abc'));
    expect(problemOf(malformedId, 400, 'invalid_request').errors?.[0]).toMatchObject({
      location: 'path',
      path: '/section_id',
    });
    // a trashed entity keeps its revisions readable (D-053), only its writes are 404
    const kept = await me.get(`/api/v1/revisions?entity_type=section&entity_id=${trashedSection}`);
    expect(kept.status).toBe(200);
  });

  it('uses the media types of the contract: merge patches only on PATCH, JSON only elsewhere', async () => {
    const json = await harness.http('PATCH', `/api/v1/sections/${section.id}`, {
      headers: {
        cookie: owner.cookie,
        'x-csrf-token': owner.csrf,
        origin: ORIGIN,
        ...match(section.revision),
        'content-type': 'application/json',
      },
      body: { title: 'x', change_class: 'editorial' },
    });
    problemOf(json, 415, 'unsupported_media_type');
    const patchOnPost = await harness.http('POST', `/api/v1/revisions/${revisionId}/revert`, {
      headers: {
        cookie: owner.cookie,
        'x-csrf-token': owner.csrf,
        origin: ORIGIN,
        ...match(section.revision),
        'content-type': 'application/merge-patch+json',
      },
      body: { change_class: 'editorial' },
    });
    problemOf(patchOnPost, 415, 'unsupported_media_type');
  });
});

// ------------------------------------------------------------------------------ preconditions

describe('preconditions and request validation', () => {
  it('rejects a malformed If-Match with 400 invalid_if_match and a stale one with 412 and the current token', async () => {
    const article = await newArticle('# One\n\nText.');
    const section = sectionOf(article, 0);
    const body = { title: 'Renamed', change_class: 'editorial' };
    for (const value of ['*', 'W/"abc"', '"a", "b"', 'abc', '""', '"bad token"']) {
      const response = await me.patch(`/api/v1/sections/${section.id}`, body, {
        'if-match': value,
      });
      const problem = problemOf(response, 400, 'invalid_request');
      expect(problem.errors).toContainEqual(
        expect.objectContaining({
          location: 'header',
          path: '/If-Match',
          code: 'invalid_if_match',
        }),
      );
    }
    const stale = await me.patch(`/api/v1/sections/${section.id}`, body, match('stale_token_01'));
    const problem = problemOf(stale, 412, 'stale_revision');
    expect(problem.current).toEqual({ id: section.id, revision: section.revision });
    expect(stale.headers.etag).toBe(`"${section.revision}"`);
    // nothing was written
    expect((await readSection(section.id)).title).toBe('One');
  });

  it('reports every request problem at once and never echoes values', async () => {
    const article = await newArticle('# One\n\nText.');
    const response = await me.patch(
      `/api/v1/articles/${article.id}`,
      { title: '', language: 'fr', home_folder_id: 'x', change_class: 'maybe', extra: 1 },
      { ...match(article.revision), 'x-confirmation-token': 'short' },
    );
    const problem = problemOf(response, 400, 'invalid_request');
    const items = (problem.errors ?? []).map((e) => `${e.location}:${e.path}:${e.code}`).sort();
    expect(items).toEqual(
      [
        'body:/change_class:not_one_of',
        'body:/extra:unknown_field',
        'body:/home_folder_id:invalid_format',
        'body:/language:not_one_of',
        'body:/title:too_short',
        'header:/X-Confirmation-Token:invalid_format',
      ].sort(),
    );
    expect(response.text).not.toContain('maybe');
    // an empty patch, a missing class and a missing reason are located
    const empty = await me.patch(`/api/v1/articles/${article.id}`, {}, match(article.revision));
    expect(problemOf(empty, 400, 'invalid_request').errors?.[0]).toMatchObject({
      code: 'required',
      path: '',
    });
    const noClass = await me.patch(
      `/api/v1/articles/${article.id}`,
      { title: 'X' },
      match(article.revision),
    );
    expect(problemOf(noClass, 400, 'invalid_request').errors?.[0]).toMatchObject({
      code: 'required',
      path: '/change_class',
    });
    for (const change_class of ['refined', 'superseded']) {
      const noReason = await me.patch(
        `/api/v1/articles/${article.id}`,
        { title: 'X', change_class },
        match(article.revision),
      );
      expect(problemOf(noReason, 400, 'invalid_request').errors?.[0]).toMatchObject({
        code: 'required',
        path: '/reason',
      });
    }
    // Idempotency-Key is not supported on conditional writes
    const keyed = await me.patch(
      `/api/v1/articles/${article.id}`,
      { title: 'X', change_class: 'editorial' },
      { ...match(article.revision), 'idempotency-key': 'abcdefghijklmnopqrstuvwxyz' },
    );
    expect(problemOf(keyed, 400, 'invalid_request').errors?.[0]).toMatchObject({
      code: 'idempotency_unsupported',
    });
  });
});

// ------------------------------------------------------------------------------ article.update

describe('article.update', () => {
  it('changes the metadata in one revision with the declared class and reason, and keeps the history', async () => {
    const article = await newArticle('# One\n\nText.');
    const before = await counts();
    const response = await me.patch(
      `/api/v1/articles/${article.id}`,
      {
        title: 'Photosynthesis, revised',
        description: 'A new description.',
        change_class: 'refined',
        reason: 'Clearer title',
      },
      match(article.revision),
    );
    expect(response.status, response.text).toBe(200);
    const body = response.json<ArticleBody>();
    conforms('Article', body);
    expect(response.headers.etag).toBe(`"${body.revision}"`);
    expect(body.revision).not.toBe(article.revision);
    expect(body.title).toBe('Photosynthesis, revised');
    expect(body.save).toMatchObject({ revision_number: 2, warnings: [] });
    expect(body).toMatchObject({
      latest_revision: {
        number: 2,
        change_class: 'refined',
        reason: 'Clearer title',
        restores: null,
        principal: { type: 'session' },
      },
    });
    const history = await revisionsOf('article', article.id);
    expect(history.items.map((r) => r.number)).toEqual([2, 1]);
    expect(history.items[0].changed).toEqual(['title', 'description']);
    expect((await counts()).revisions).toBe(before.revisions + 1);
    // an old revision stays readable with its own content
    const old = (await me.get(`/api/v1/revisions/${history.items[1].id}`)).json<any>();
    conforms('Revision', old);
    expect(old.snapshot.title).toBe('Photosynthesis');
  });

  it('a patch that changes nothing creates no revision and keeps the token', async () => {
    const article = await newArticle('# One\n\nText.');
    const before = await counts();
    const response = await me.patch(
      `/api/v1/articles/${article.id}`,
      { title: article.title, change_class: 'editorial' },
      match(article.revision),
    );
    expect(response.status, response.text).toBe(200);
    const body = response.json<ArticleBody>();
    conforms('Article', body);
    expect(body.revision).toBe(article.revision);
    expect(body.save).toMatchObject({ revision_id: null, revision_number: null });
    expect(await counts()).toEqual(before);
  });

  it('refuses unknown or trashed folders and tags as invalid_reference', async () => {
    const article = await newArticle('# One\n\nText.');
    const trashedFolder = await insertFolder(harness.handle.db, { name: 'Old', trashed: true });
    const bad = await me.patch(
      `/api/v1/articles/${article.id}`,
      { home_folder_id: trashedFolder, change_class: 'editorial' },
      match(article.revision),
    );
    expect(problemOf(bad, 400, 'invalid_request').errors?.[0]).toMatchObject({
      path: '/home_folder_id',
      code: 'invalid_reference',
    });
    const tags = await me.patch(
      `/api/v1/articles/${article.id}`,
      { tag_ids: [MISSING_ID] },
      match(article.revision),
    );
    expect(problemOf(tags, 400, 'invalid_request').errors?.[0]).toMatchObject({
      path: '/tag_ids/0',
      code: 'invalid_reference',
    });
    const moved = await insertFolder(harness.handle.db, { name: 'Elsewhere' });
    const ok = await me.patch(
      `/api/v1/articles/${article.id}`,
      { home_folder_id: moved, cross_listing_folder_ids: [folder], change_class: 'editorial' },
      match(article.revision),
    );
    expect(ok.status, ok.text).toBe(200);
    expect(ok.json<any>().home_folder.id).toBe(moved);
    expect(ok.json<any>().cross_listing_folder_ids).toEqual([folder]);
  });

  it('replaces the tag set: no revision, an audit entry, trashed tags refused, unchanged sets silent', async () => {
    const article = await newArticle('# One\n\nText.');
    const mkTag = async (name: string): Promise<{ id: string }> => {
      const created = await me.post('/api/v1/tags', { name });
      expect(created.status, created.text).toBe(201);
      return created.json<{ id: string }>();
    };
    const alpha = await mkTag('Alpha-tags-update');
    const beta = await mkTag('Beta-tags-update');
    const before = await counts();
    const set = await me.patch(
      `/api/v1/articles/${article.id}`,
      { tag_ids: [alpha.id, beta.id] },
      match(article.revision),
    );
    expect(set.status, set.text).toBe(200);
    conforms('Article', set.json());
    expect(
      set
        .json<any>()
        .tags.map((tag: { id: string }) => tag.id)
        .sort(),
    ).toEqual([alpha.id, beta.id].sort());
    // tags are not a revisioned member (D-052): same token, no revision, one audit entry
    expect(set.json<any>().revision).toBe(article.revision);
    expect(set.json<any>().save).toMatchObject({ revision_id: null, revision_number: null });
    const after = await counts();
    expect(after.revisions).toBe(before.revisions);
    expect(after.audit).toBe(before.audit + 1);
    const entry = await harness.handle.db
      .selectFrom('audit_log')
      .select(['action', 'metadata'])
      .where('entity_id', '=', article.id)
      .where('action', '=', 'article.updated')
      .executeTakeFirstOrThrow();
    expect(entry.metadata).toEqual({ tags_added: 2, tags_removed: 0 });

    // the same set again writes nothing; a smaller set removes the other tag
    const same = await me.patch(
      `/api/v1/articles/${article.id}`,
      { tag_ids: [beta.id, alpha.id] },
      match(article.revision),
    );
    expect(same.status, same.text).toBe(200);
    expect((await counts()).audit).toBe(after.audit);
    const smaller = await me.patch(
      `/api/v1/articles/${article.id}`,
      { tag_ids: [beta.id] },
      match(article.revision),
    );
    expect(smaller.status, smaller.text).toBe(200);
    expect(smaller.json<any>().tags.map((tag: { id: string }) => tag.id)).toEqual([beta.id]);
    const cleared = await me.patch(
      `/api/v1/articles/${article.id}`,
      { tag_ids: [] },
      match(article.revision),
    );
    expect(cleared.json<any>().tags).toEqual([]);

    // a trashed tag is unusable; the refusal writes nothing
    await harness.handle.db
      .updateTable('tag')
      .set({ trashed_at: new Date() })
      .where('id', '=', alpha.id)
      .execute();
    const trashed = await me.patch(
      `/api/v1/articles/${article.id}`,
      { tag_ids: [alpha.id] },
      match(article.revision),
    );
    expect(problemOf(trashed, 400, 'invalid_request').errors?.[0]).toMatchObject({
      path: '/tag_ids/0',
      code: 'invalid_reference',
    });
    expect((await readArticle(article.id)).revision).toBe(article.revision);
  });

  it('applies tags together with a revisioned change, and reports a bad tag with other problems at once', async () => {
    const article = await newArticle('# One\n\nText.');
    const created = await me.post('/api/v1/tags', { name: 'Gamma-tags-update' });
    const tag = created.json<{ id: string }>();
    const both = await me.patch(
      `/api/v1/articles/${article.id}`,
      { title: 'Renamed', tag_ids: [tag.id], change_class: 'editorial' },
      match(article.revision),
    );
    expect(both.status, both.text).toBe(200);
    expect(both.json<any>().save.revision_number).toBe(2);
    expect(both.json<any>().tags.map((t: { id: string }) => t.id)).toEqual([tag.id]);
    const trashedFolder = await insertFolder(harness.handle.db, {
      name: 'Old-tags',
      trashed: true,
    });
    const bad = await me.patch(
      `/api/v1/articles/${article.id}`,
      {
        home_folder_id: trashedFolder,
        tag_ids: [MISSING_ID],
        change_class: 'editorial',
      },
      match(both.json<any>().revision),
    );
    expect(
      problemOf(bad, 400, 'invalid_request')
        .errors?.map((e) => e.path)
        .sort(),
    ).toEqual(['/home_folder_id', '/tag_ids/0']);
  });

  it('saves the whole document: headings map to section IDs, texts change, new headings create sections', async () => {
    const article = await newArticle(
      'Summary.\n\n# One\n\nFirst.\n\n## Child\n\nNested.\n\n# Two\n\nSecond.',
    );
    const [one, child, two] = article.sections as [
      ArticleBody['sections'][number],
      ArticleBody['sections'][number],
      ArticleBody['sections'][number],
    ];
    const before = await readArticle(article.id);
    const response = await me.patch(
      `/api/v1/articles/${article.id}`,
      {
        document: {
          source:
            'Summary, rewritten.\n\n# One\n\nFirst, edited.\n\n## Child\n\nNested.\n\n## Added\n\nBrand new.\n\n# Two\n\nSecond.',
          section_ids: [one.id, child.id, null, two.id],
        },
        change_class: 'editorial',
      },
      match(before.revision),
    );
    expect(response.status, response.text).toBe(200);
    const saved = response.json<ArticleBody>();
    conforms('Article', saved);
    expect(saved.tldr?.source).toBe('Summary, rewritten.');
    expect(saved.save?.revision_number).toBe(2);
    expect(saved.save?.headings.map((h: any) => h.section_id)).toEqual(
      saved.sections.map((s) => s.id),
    );
    expect(saved.sections.map((s) => [s.title, s.depth, s.position])).toEqual([
      ['One', 1, 0],
      ['Child', 2, 0],
      ['Added', 2, 1],
      ['Two', 1, 1],
    ]);
    // existing sections keep their IDs; only changed sections got a revision
    expect(saved.sections[0]?.id).toBe(one.id);
    expect(saved.sections[0]?.body.source).toBe('First, edited.');
    expect(saved.sections[1]?.revision).toBe(child.revision);
    expect(saved.sections[3]?.revision).toBe(two.revision);
    expect((await revisionsOf('section', one.id)).items.map((r) => r.number)).toEqual([2, 1]);
    expect((await revisionsOf('section', child.id)).items.map((r) => r.number)).toEqual([1]);
    const added = saved.sections[2];
    expect((await revisionsOf('section', added?.id ?? '')).items.map((r) => r.number)).toEqual([1]);
    // one article revision lists the changed members
    const history = await revisionsOf('article', article.id);
    expect(history.items[0].changed).toEqual(['tldr', 'sections']);
    // the composed document equals what was saved
    const reread = await readArticle(article.id);
    expect(reread.document?.source).toBe(
      'Summary, rewritten.\n\n# One\n\nFirst, edited.\n\n## Child\n\nNested.\n\n## Added\n\nBrand new.\n\n# Two\n\nSecond.',
    );
  });

  it('refuses to remove sections and reports bad mappings, all with the grammar rules of §14.3', async () => {
    const article = await newArticle('# One\n\nFirst.\n\n# Two\n\nSecond.');
    const [one, two] = article.sections as [
      ArticleBody['sections'][number],
      ArticleBody['sections'][number],
    ];
    const send = (document: Record<string, unknown>) =>
      me.patch(
        `/api/v1/articles/${article.id}`,
        { document, change_class: 'editorial' },
        match(article.revision),
      );
    const removal = problemOf(
      await send({ source: '# One\n\nFirst.', section_ids: [one.id] }),
      409,
      'state_conflict',
    );
    expect(removal.errors?.[0]).toMatchObject({
      code: 'section_removal_not_allowed',
      details: { section_ids: [two.id] },
    });
    const unknown = problemOf(
      await send({
        source: '# One\n\nFirst.\n\n# Two\n\nSecond.',
        section_ids: [one.id, MISSING_ID],
      }),
      400,
      'invalid_request',
    );
    expect(unknown.errors?.[0]).toMatchObject({
      path: '/document/section_ids/1',
      code: 'invalid_reference',
    });
    const missingIds = problemOf(
      await send({ source: '# One\n\nFirst.\n\n# Two\n\nSecond.' }),
      400,
      'invalid_request',
    );
    expect(missingIds.errors?.[0]).toMatchObject({
      path: '/document/section_ids',
      code: 'required',
    });
    const grammar = problemOf(
      await send({ source: '## Two\n\nx', section_ids: [one.id] }),
      400,
      'invalid_request',
    );
    expect(grammar.errors?.[0]).toMatchObject({ code: 'first_heading_level', rule: 'NDG-E001' });
    const mismatch = problemOf(
      await send({ source: '# One\n\nFirst.\n\n# Two\n\nSecond.', section_ids: [one.id] }),
      400,
      'invalid_request',
    );
    expect(mismatch.errors?.[0]).toMatchObject({ code: 'section_ids_mismatch' });
    expect((await readArticle(article.id)).revision).toBe(article.revision);
  });

  it('a concurrent section edit makes a document save a true 412: the edit is never overwritten', async () => {
    const article = await newArticle('# One\n\nFirst.');
    const section = sectionOf(article, 0);
    const edit = await me.patch(
      `/api/v1/sections/${section.id}`,
      { body_source: 'Edited elsewhere.', change_class: 'editorial' },
      match(section.revision),
    );
    expect(edit.status, edit.text).toBe(200);
    const affected = edit.json<any>().affected_articles;
    expect(affected).toHaveLength(1);
    // the response says which token it replaced: the baseline the document holder has
    expect(affected[0]).toMatchObject({
      article_id: article.id,
      previous_revision: article.revision,
    });
    const save = await me.patch(
      `/api/v1/articles/${article.id}`,
      {
        document: { source: '# One\n\nMy stale text.', section_ids: [section.id] },
        change_class: 'editorial',
      },
      match(article.revision),
    );
    const problem = problemOf(save, 412, 'stale_revision');
    expect(problem.current).toEqual({ id: article.id, revision: affected[0].revision });
    expect((await readSection(section.id)).body.source).toBe('Edited elsewhere.');
    // adopting the token that the section write returned makes the next save current
    const ok = await me.patch(
      `/api/v1/articles/${article.id}`,
      {
        document: { source: '# One\n\nMerged text.', section_ids: [section.id] },
        change_class: 'editorial',
      },
      match(affected[0].revision),
    );
    expect(ok.status, ok.text).toBe(200);
  });
});

// ------------------------------------------------------------------------------ section.update

describe('section.update', () => {
  it('edits a section: only the section token is compared, the article token changes, history is kept', async () => {
    const article = await newArticle('# One\n\nFirst.\n\n# Two\n\nSecond.');
    const [one, two] = article.sections as [
      ArticleBody['sections'][number],
      ArticleBody['sections'][number],
    ];
    const first = await me.patch(
      `/api/v1/sections/${one.id}`,
      { body_source: 'First, edited.', change_class: 'refined', reason: 'Clarified' },
      match(one.revision),
    );
    expect(first.status, first.text).toBe(200);
    const edited = first.json<any>();
    conforms('Section', edited);
    expect(first.headers.etag).toBe(`"${edited.revision}"`);
    expect(edited.body.source).toBe('First, edited.');
    expect(edited.affected_articles).toEqual([
      { article_id: article.id, revision: expect.any(String), previous_revision: article.revision },
    ]);
    // a different section is not in conflict with the edit above (D-013)
    const second = await me.patch(
      `/api/v1/sections/${two.id}`,
      { title: 'Two, renamed', change_class: 'editorial' },
      match(two.revision),
    );
    expect(second.status, second.text).toBe(200);
    expect(second.json<any>().affected_articles[0].previous_revision).toBe(
      edited.affected_articles[0].revision,
    );
    const history = await revisionsOf('section', one.id);
    expect(history.items.map((r) => [r.number, r.change_class, r.reason])).toEqual([
      [2, 'refined', 'Clarified'],
      [1, 'editorial', null],
    ]);
    expect(history.items[0].changed).toEqual(['body']);
  });

  it('answers a stale edit with 412 and writes nothing; two racing writers: exactly one wins', async () => {
    const article = await newArticle('# One\n\nFirst.');
    const section = sectionOf(article, 0);
    const win = await me.patch(
      `/api/v1/sections/${section.id}`,
      { body_source: 'Winner.', change_class: 'editorial' },
      match(section.revision),
    );
    expect(win.status).toBe(200);
    const stale = await me.patch(
      `/api/v1/sections/${section.id}`,
      { body_source: 'Loser.', change_class: 'editorial' },
      match(section.revision),
    );
    const problem = problemOf(stale, 412, 'stale_revision');
    expect(problem.current?.revision).toBe(win.json<any>().revision);
    expect((await readSection(section.id)).body.source).toBe('Winner.');

    const racing = await newArticle('# Race\n\nStart.');
    const target = sectionOf(racing, 0);
    const results = await Promise.all(
      ['A', 'B', 'C', 'D'].map((text) =>
        me.patch(
          `/api/v1/sections/${target.id}`,
          { body_source: `Racer ${text}.`, change_class: 'editorial' },
          match(target.revision),
        ),
      ),
    );
    expect(results.map((r) => r.status).sort()).toEqual([200, 412, 412, 412]);
    expect((await revisionsOf('section', target.id)).items.map((r) => r.number)).toEqual([2, 1]);
  });

  it('a write that changes nothing writes nothing', async () => {
    const article = await newArticle('# One\n\nFirst.');
    const section = sectionOf(article, 0);
    const before = await counts();
    const response = await me.patch(
      `/api/v1/sections/${section.id}`,
      { body_source: 'First.', title: 'One', change_class: 'editorial' },
      match(section.revision),
    );
    expect(response.status, response.text).toBe(200);
    const body = response.json<any>();
    conforms('Section', body);
    expect(body.revision).toBe(section.revision);
    expect(body.affected_articles).toBeUndefined();
    expect(await counts()).toEqual(before);
  });

  it('moves a section within and across articles, changing both article tokens', async () => {
    const left = await newArticle('# A\n\nAlpha.\n\n# B\n\nBeta.', 'Left');
    const right = await newArticle('# C\n\nGamma.', 'Right');
    const [a, b] = left.sections as [
      ArticleBody['sections'][number],
      ArticleBody['sections'][number],
    ];
    const moved = await me.patch(
      `/api/v1/sections/${b.id}`,
      { article_id: right.id, change_class: 'editorial' },
      match(b.revision),
    );
    expect(moved.status, moved.text).toBe(200);
    const body = moved.json<any>();
    conforms('Section', body);
    expect(body.article_id).toBe(right.id);
    expect(
      body.affected_articles.map((x: any) => [x.article_id, x.previous_revision]).sort(),
    ).toEqual(
      [
        [left.id, left.revision],
        [right.id, right.revision],
      ].sort(),
    );
    expect((await readArticle(left.id)).sections.map((s) => s.id)).toEqual([a.id]);
    const cycle = await me.patch(
      `/api/v1/sections/${a.id}`,
      { parent_id: a.id, change_class: 'editorial' },
      match(a.revision),
    );
    expect(problemOf(cycle, 409, 'state_conflict').errors?.[0]?.code).toBe('would_create_cycle');
  });

  it('warns about changed numbers and units under editorial and never classifies by itself', async () => {
    const article = await newArticle('# Facts\n\nThe lake is 12 km long and 3 m deep.');
    const section = sectionOf(article, 0);
    const before = await counts();
    const dry = await me.patch(
      `/api/v1/sections/${section.id}?dry_run=true`,
      { body_source: 'The lake is 21 km long and 3 m deep.', change_class: 'editorial' },
      match(section.revision),
    );
    expect(dry.status, dry.text).toBe(200);
    const result = dry.json<any>();
    conforms('DryRunResult', result);
    expect(result.warnings.map((w: any) => w.code)).toEqual(['numbers_changed']);
    expect(result).toMatchObject({
      dry_run: true,
      valid: true,
      dependents: [],
      affected_objectives: [],
      confirmation_required: false,
    });
    const units = await me.patch(
      `/api/v1/sections/${section.id}?dry_run=true`,
      { body_source: 'The lake is 12 mi long and 3 m deep.', change_class: 'editorial' },
      match(section.revision),
    );
    expect(units.json<any>().warnings.map((w: any) => w.code)).toEqual(['units_changed']);
    const plain = await me.patch(
      `/api/v1/sections/${section.id}?dry_run=true`,
      { body_source: 'The lake is 12 km long and 3 m deep, and calm.', change_class: 'editorial' },
      match(section.revision),
    );
    expect(plain.json<any>().warnings).toEqual([]);
    const refined = await me.patch(
      `/api/v1/sections/${section.id}?dry_run=true`,
      {
        body_source: 'The lake is 21 km long and 3 m deep.',
        change_class: 'refined',
        reason: 'Re-measured',
      },
      match(section.revision),
    );
    expect(refined.json<any>().warnings).toEqual([]);
    // a dry run writes nothing at all
    expect(await counts()).toEqual(before);
    expect((await readSection(section.id)).revision).toBe(section.revision);
    // the real write carries the warning in its own answer only through the dry run: it saves
    const saved = await me.patch(
      `/api/v1/sections/${section.id}`,
      { body_source: 'The lake is 21 km long and 3 m deep.', change_class: 'editorial' },
      match(section.revision),
    );
    expect(saved.status, saved.text).toBe(200);
  });

  it('a dry run is evaluated exactly like the real call, including the precondition and the validation', async () => {
    const article = await newArticle('# One\n\nFirst.');
    const section = sectionOf(article, 0);
    problemOf(
      await me.patch(
        `/api/v1/sections/${section.id}?dry_run=true`,
        { body_source: 'x', change_class: 'editorial' },
        match('stale_token_01'),
      ),
      412,
      'stale_revision',
    );
    problemOf(
      await me.patch(
        `/api/v1/sections/${section.id}?dry_run=true`,
        { body_source: 'See [x](noetelia:article/' + MISSING_ID + ').', change_class: 'editorial' },
        match(section.revision),
      ),
      400,
      'invalid_request',
    );
    problemOf(
      await me.patch(
        `/api/v1/sections/${section.id}?dry_run=maybe`,
        { body_source: 'x', change_class: 'editorial' },
        match(section.revision),
      ),
      400,
      'invalid_request',
    );
  });
});

// -------------------------------------------------------------- change class and confirmation

describe('superseded writes and the confirmation token', () => {
  it('needs the token of a matching dry run; the token is bound to operation, target, revision, request and session', async () => {
    const article = await newArticle('# One\n\nThe answer is 42.');
    const section = sectionOf(article, 0);
    const request = {
      body_source: 'The answer is 43.',
      change_class: 'superseded',
      reason: 'Corrected',
    };
    const path = `/api/v1/sections/${section.id}`;

    problemOf(
      await me.patch(path, request, match(section.revision)),
      409,
      'state_conflict',
    ).errors?.forEach((e) => {
      expect(e).toMatchObject({
        code: 'confirmation_required',
        location: 'header',
        path: '/X-Confirmation-Token',
      });
    });
    const dry = await me.patch(`${path}?dry_run=true`, request, match(section.revision));
    expect(dry.status, dry.text).toBe(200);
    const preview = dry.json<any>();
    conforms('DryRunResult', preview);
    expect(preview.confirmation_required).toBe(true);
    expect(new Date(preview.expires_at).getTime()).toBe(harness.now().getTime() + 600_000);
    const token: string = preview.confirmation_token;

    const invalid = (response: HttpResult, reason: string) => {
      const problem = problemOf(response, 409, 'state_conflict');
      expect(problem.errors?.[0]).toMatchObject({
        code: 'confirmation_invalid',
        location: 'header',
        path: '/X-Confirmation-Token',
        details: { reason },
      });
    };
    // another request content, another target, another operation, a forged token: all `mismatch`
    invalid(
      await me.patch(
        path,
        { ...request, reason: 'Other reason' },
        { ...match(section.revision), ...tokenHeader(token) },
      ),
      'mismatch',
    );
    invalid(
      await me.patch(
        path,
        { ...request, body_source: 'The answer is 44.' },
        { ...match(section.revision), ...tokenHeader(token) },
      ),
      'mismatch',
    );
    const other = await newArticle('# Two\n\nThe answer is 42.');
    const otherSection = sectionOf(other, 0);
    invalid(
      await me.patch(`/api/v1/sections/${otherSection.id}`, request, {
        ...match(otherSection.revision),
        ...tokenHeader(token),
      }),
      'mismatch',
    );
    invalid(
      await me.patch(path, request, {
        ...match(section.revision),
        ...tokenHeader('A'.repeat(120)),
      }),
      'mismatch',
    );
    invalid(
      await me.patch(path, request, {
        ...match(section.revision),
        ...tokenHeader(token.slice(0, -1) + (token.endsWith('A') ? 'B' : 'A')),
      }),
      'mismatch',
    );
    // another session of the same owner cannot use it
    const second = await loginAs(harness, OWNER_PASSWORD);
    invalid(
      await asOwner(harness, second).patch(path, request, {
        ...match(section.revision),
        ...tokenHeader(token),
      }),
      'mismatch',
    );
    expect((await readSection(section.id)).body.source).toBe('The answer is 42.');

    // the real write with the token succeeds and consumes it (the revision moved on)
    const ok = await me.patch(path, request, { ...match(section.revision), ...tokenHeader(token) });
    expect(ok.status, ok.text).toBe(200);
    expect((await revisionsOf('section', section.id)).items[0]).toMatchObject({
      change_class: 'superseded',
      reason: 'Corrected',
    });
    problemOf(
      await me.patch(path, request, { ...match(section.revision), ...tokenHeader(token) }),
      412,
      'stale_revision',
    );
  });

  it('a token expires after ten minutes; a dry run of a stale revision is 412 before the token is examined', async () => {
    const article = await newArticle('# One\n\nFirst.');
    const section = sectionOf(article, 0);
    const request = { body_source: 'Second.', change_class: 'superseded', reason: 'New fact' };
    const path = `/api/v1/sections/${section.id}`;
    const token = (
      await me.patch(`${path}?dry_run=true`, request, match(section.revision))
    ).json<any>().confirmation_token as string;
    harness.advance(599_000);
    const stillValid = await me.patch(`${path}?dry_run=true`, request, match(section.revision));
    expect(stillValid.status).toBe(200);
    harness.advance(2_000);
    const expired = await me.patch(path, request, {
      ...match(section.revision),
      ...tokenHeader(token),
    });
    expect(problemOf(expired, 409, 'state_conflict').errors?.[0]?.details).toEqual({
      reason: 'expired',
    });
    expect((await readSection(section.id)).body.source).toBe('First.');
  });

  it('source.update, article.update and revision.revert follow the same rule', async () => {
    const article = await newArticle('# One\n\nFirst.');
    const articleRequest = {
      title: 'Fundamentally new',
      change_class: 'superseded',
      reason: 'Rewrite',
    };
    problemOf(
      await me.patch(`/api/v1/articles/${article.id}`, articleRequest, match(article.revision)),
      409,
      'state_conflict',
    );
    const dry = await me.patch(
      `/api/v1/articles/${article.id}?dry_run=true`,
      articleRequest,
      match(article.revision),
    );
    conforms('DryRunResult', dry.json());
    const ok = await me.patch(`/api/v1/articles/${article.id}`, articleRequest, {
      ...match(article.revision),
      ...tokenHeader(dry.json<any>().confirmation_token),
    });
    expect(ok.status, ok.text).toBe(200);

    const sourceRequest = {
      csl: { title: 'Plant Physiology, 7th ed.' },
      change_class: 'superseded',
      reason: 'New edition',
    };
    const source = await createSourceVia(me, { title: 'Draft source' });
    const sourceDry = await me.patch(
      `/api/v1/sources/${source.id}?dry_run=true`,
      sourceRequest,
      match(source.revision),
    );
    conforms('DryRunResult', sourceDry.json());
    problemOf(
      await me.patch(`/api/v1/sources/${source.id}`, sourceRequest, match(source.revision)),
      409,
      'state_conflict',
    );
    const sourceOk = await me.patch(`/api/v1/sources/${source.id}`, sourceRequest, {
      ...match(source.revision),
      ...tokenHeader(sourceDry.json<any>().confirmation_token),
    });
    expect(sourceOk.status, sourceOk.text).toBe(200);
  });
});

// ---------------------------------------------------------------------------------- source.update

describe('source.update', () => {
  it('writes a new source revision with derived columns, keeps the pin of every earlier citation and handles races', async () => {
    const source = await createSourceVia(me, {
      title: 'Original title',
      author: [{ family: 'Smith', given: 'Ann' }],
      issued: { 'date-parts': [[2001]] },
    });
    const article = await newArticle(
      `# Cited\n\n${claimSpan(claimId(400), `Fact.${cite({ id: citeId(400), sources: [source.id] })}`)}`,
    );
    const section = sectionOf(article, 0);
    const response = await me.patch(
      `/api/v1/sources/${source.id}`,
      {
        csl: {
          title: 'Revised title',
          author: [{ literal: 'A. Smith' }],
          issued: { 'date-parts': [[2020]] },
        },
        notes: 'Second edition.',
        change_class: 'refined',
        reason: 'New edition',
      },
      match(source.revision),
    );
    expect(response.status, response.text).toBe(200);
    const body = response.json<any>();
    conforms('Source', body);
    expect(response.headers.etag).toBe(`"${body.revision}"`);
    expect(body).toMatchObject({
      title: 'Revised title',
      authors: ['A. Smith'],
      year: 2020,
      notes: 'Second edition.',
      citation_count: 1,
      claim_count: 1,
    });
    const history = await revisionsOf('source', source.id);
    expect(history.items.map((r) => [r.number, r.change_class])).toEqual([
      [2, 'refined'],
      [1, 'editorial'],
    ]);
    expect(history.items[0].changed).toEqual(['csl', 'notes']);
    // the section revision written before the edit still cites the revision it pinned
    const sectionRevision = (await revisionsOf('section', section.id)).items[0].id;
    const snapshot = (await me.get(`/api/v1/revisions/${sectionRevision}`)).json<any>().snapshot;
    expect(snapshot.source_pins).toEqual([
      { source_id: source.id, source_revision_id: source.revision },
    ]);
    const pinned = await me.get(`/api/v1/revisions/${source.revision}`);
    expect(pinned.json<any>().snapshot.csl.title).toBe('Original title');

    // stale: the old token is a 412 with the current one
    const stale = await me.patch(
      `/api/v1/sources/${source.id}`,
      { notes: 'x', change_class: 'editorial' },
      match(source.revision),
    );
    expect(problemOf(stale, 412, 'stale_revision').current).toEqual({
      id: source.id,
      revision: body.revision,
    });

    // racing writers on the same token: exactly one wins, the revision numbers stay contiguous
    const racing = await Promise.all(
      ['a', 'b', 'c', 'd'].map((note) =>
        me.patch(
          `/api/v1/sources/${source.id}`,
          { notes: `race ${note}`, change_class: 'editorial' },
          match(body.revision),
        ),
      ),
    );
    expect(racing.map((r) => r.status).sort()).toEqual([200, 412, 412, 412]);
    expect((await revisionsOf('source', source.id)).items.map((r) => r.number)).toEqual([3, 2, 1]);
  });

  it('replaces the tags of a source together with an edit, and a tags-only patch makes no revision', async () => {
    const source = await createSourceVia(me, { title: 'Tagged source' });
    const created = await me.post('/api/v1/tags', { name: 'Delta-tags-update' });
    const tag = created.json<{ id: string }>();
    const tagsOnly = await me.patch(
      `/api/v1/sources/${source.id}`,
      { tag_ids: [tag.id], change_class: 'editorial' },
      match(source.revision),
    );
    expect(tagsOnly.status, tagsOnly.text).toBe(200);
    expect(tagsOnly.json<any>().tags.map((t: { id: string }) => t.id)).toEqual([tag.id]);
    expect(tagsOnly.json<any>().revision).toBe(source.revision);
    expect((await revisionsOf('source', source.id)).items).toHaveLength(1);
    const edit = await me.patch(
      `/api/v1/sources/${source.id}`,
      { notes: 'with tags cleared', tag_ids: [], change_class: 'editorial' },
      match(source.revision),
    );
    expect(edit.status, edit.text).toBe(200);
    expect(edit.json<any>().tags).toEqual([]);
    expect((await revisionsOf('source', source.id)).items).toHaveLength(2);
  });

  it('validates the CSL and the media reference, and refuses unknown tags', async () => {
    const source = await createSourceVia(me, { title: 'Valid' });
    const bad = await me.patch(
      `/api/v1/sources/${source.id}`,
      { csl: { author: 'nobody' }, tag_ids: [MISSING_ID], change_class: 'editorial' },
      match(source.revision),
    );
    const problem = problemOf(bad, 400, 'invalid_request');
    // the patch is merged first: the stored title stays, only the new author is invalid; the
    // unknown tag is reported at once
    expect(problem.errors?.map((e) => e.path).sort()).toEqual(['/csl/author', '/tag_ids/0']);
    const tags = await me.patch(
      `/api/v1/sources/${source.id}`,
      { tag_ids: [MISSING_ID], notes: 'x', change_class: 'editorial' },
      match(source.revision),
    );
    expect(problemOf(tags, 400, 'invalid_request').errors?.[0]).toMatchObject({
      path: '/tag_ids/0',
    });
    const media = await me.patch(
      `/api/v1/sources/${source.id}`,
      { private_copy_media_id: MISSING_ID, change_class: 'editorial' },
      match(source.revision),
    );
    expect(problemOf(media, 400, 'invalid_request').errors?.[0]).toMatchObject({
      path: '/private_copy_media_id',
      code: 'invalid_reference',
    });
    const none = await me.patch(
      `/api/v1/sources/${source.id}`,
      { notes: null, type: 'book', change_class: 'editorial' },
      match(source.revision),
    );
    expect(none.status, none.text).toBe(200);
    expect(none.json<any>().revision).toBe(source.revision); // nothing changed: no revision
  });

  describe('csl is an RFC 7396 merge patch of the stored CSL-JSON', () => {
    const storedCsl = async (token: string) =>
      (await me.get(`/api/v1/revisions/${token}`)).json<any>().snapshot.csl;
    const patchCsl = (source: NewSource, token: string, csl: Record<string, unknown>, query = '') =>
      me.patch(
        `/api/v1/sources/${source.id}${query}`,
        { csl, change_class: 'editorial' },
        match(token),
      );
    const full = {
      title: 'Plant Physiology',
      author: [{ family: 'Taiz', given: 'Lincoln' }],
      issued: { 'date-parts': [[2015]] },
      URL: 'https://example.org/pp',
      DOI: '10.1000/pp',
      custom: { keep: 'yes', drop: 'no' },
    };

    it('keeps every member the patch does not name: a typo fix leaves authors, year, URL and DOI', async () => {
      const source = await createSourceVia(me, full);
      const response = await patchCsl(source, source.revision, { title: 'Plant Physiology, 6th' });
      expect(response.status, response.text).toBe(200);
      const body = response.json<any>();
      conforms('Source', body);
      expect(body).toMatchObject({
        title: 'Plant Physiology, 6th',
        authors: ['Lincoln Taiz'],
        year: 2015,
        url: 'https://example.org/pp',
      });
      expect(await storedCsl(body.revision)).toEqual({ ...full, title: 'Plant Physiology, 6th' });
      // the revision records one changed member and the earlier one keeps the earlier title
      expect((await revisionsOf('source', source.id)).items[0].changed).toEqual(['csl']);
      expect((await storedCsl(source.revision)).title).toBe('Plant Physiology');
    });

    it('null deletes a member, nested objects merge and an array replaces the stored one', async () => {
      const source = await createSourceVia(me, full);
      const response = await patchCsl(source, source.revision, {
        DOI: null,
        URL: null,
        custom: { drop: null, add: 'x' },
        author: [{ literal: 'B. Calvin' }],
      });
      expect(response.status, response.text).toBe(200);
      const body = response.json<any>();
      expect(body).toMatchObject({ title: 'Plant Physiology', authors: ['B. Calvin'], url: null });
      expect(await storedCsl(body.revision)).toEqual({
        title: 'Plant Physiology',
        author: [{ literal: 'B. Calvin' }],
        issued: { 'date-parts': [[2015]] },
        custom: { keep: 'yes', add: 'x' },
      });
      // deleting an absent member and patching a value to itself change nothing
      const same = await patchCsl(source, body.revision, { DOI: null, title: 'Plant Physiology' });
      expect(same.status, same.text).toBe(200);
      expect(same.json<any>().revision).toBe(body.revision);
    });

    it('validates the merged result as a whole, with the paths of the request', async () => {
      const source = await createSourceVia(me, full);
      const before = await counts();
      for (const [patch, path] of [
        [{ title: null }, '/csl/title'],
        [{ URL: 'javascript:alert(1)' }, '/csl/URL'],
        [{ issued: { 'date-parts': [['x']] } }, '/csl/issued/date-parts/0/0'],
      ] as const) {
        const response = await patchCsl(source, source.revision, patch);
        expect(problemOf(response, 400, 'invalid_request').errors?.[0]).toMatchObject({ path });
      }
      // the patch itself is bounded before it is merged
      const notObject = await me.patch(
        `/api/v1/sources/${source.id}`,
        { csl: ['title'], change_class: 'editorial' },
        match(source.revision),
      );
      expect(problemOf(notObject, 400, 'invalid_request').errors?.[0]).toMatchObject({
        path: '/csl',
        code: 'invalid_type',
      });
      let deep: Record<string, unknown> = { leaf: 'x' };
      for (let level = 0; level < 12; level += 1) deep = { nested: deep };
      const tooDeep = await patchCsl(source, source.revision, deep);
      expect(problemOf(tooDeep, 400, 'invalid_request').errors?.[0]).toMatchObject({
        path: '/csl',
        code: 'too_deep',
      });
      expect(await counts()).toEqual(before);
      expect((await readSource(source.id)).revision).toBe(source.revision);
    });

    it('a dry run merges and validates like the real call, writes nothing, and a revert restores the whole CSL', async () => {
      const source = await createSourceVia(me, full);
      const before = await counts();
      const dry = await patchCsl(source, source.revision, { title: 'Dry' }, '?dry_run=true');
      expect(dry.status, dry.text).toBe(200);
      conforms('DryRunResult', dry.json());
      problemOf(
        await patchCsl(source, source.revision, { title: null }, '?dry_run=true'),
        400,
        'invalid_request',
      );
      expect(await counts()).toEqual(before);

      const changed = await patchCsl(source, source.revision, { title: 'Real', DOI: null });
      const restored = await me.post(
        `/api/v1/revisions/${source.revision}/revert`,
        { change_class: 'editorial' },
        match(changed.json<any>().revision),
      );
      expect(restored.status, restored.text).toBe(200);
      expect(await storedCsl(restored.json<any>().entity_revision)).toEqual(full);
    });
  });
});

// ------------------------------------------------------------------- claims, citations, dependents

describe('claim removal and moves through section writes (D-014, §14.3 "Claim removal")', () => {
  const cited = (n: number, text: string, source = alice.id) =>
    claimSpan(claimId(n), `${text}${cite({ id: citeId(n), sources: [source] })}`);

  it('refuses a write that removes a claim with citations until a matching dry run confirmed it', async () => {
    const article = await newArticle(`# Cited\n\n${cited(500, 'Plants fix carbon.')} Own words.`);
    const section = sectionOf(article, 0);
    const path = `/api/v1/sections/${section.id}`;
    const request = { body_source: 'Own words only.', change_class: 'editorial' };
    const before = await counts();

    const refused = await me.patch(path, request, match(section.revision));
    const problem = problemOf(refused, 409, 'state_conflict');
    expect(problem.errors?.[0]).toMatchObject({
      code: 'dependents_require_confirmation',
      location: 'body',
      path: '',
      details: {
        claim_ids: [claimId(500)],
        dependents: [{ entity_type: 'claim', kind: 'citation', count: 1 }],
      },
    });
    expect(await counts()).toEqual(before);

    const dry = await me.patch(`${path}?dry_run=true`, request, match(section.revision));
    expect(dry.status, dry.text).toBe(200);
    const preview = dry.json<any>();
    conforms('DryRunResult', preview);
    expect(preview.dependents).toEqual([{ entity_type: 'claim', kind: 'citation', count: 1 }]);
    expect(preview.confirmation_required).toBe(true);
    expect(await counts()).toEqual(before); // the dry run wrote nothing

    const ok = await me.patch(path, request, {
      ...match(section.revision),
      ...tokenHeader(preview.confirmation_token),
    });
    expect(ok.status, ok.text).toBe(200);
    problemOf(await me.get(`/api/v1/claims/${claimId(500)}`), 404, 'not_found');
    // the claim, its citation and its pin remain in the retained revision
    const earlier = (await revisionsOf('section', section.id)).items[1];
    const snapshot = (await me.get(`/api/v1/revisions/${earlier.id}`)).json<any>().snapshot;
    expect(snapshot.body.source).toContain(`id=${claimId(500)}`);
    expect(snapshot.source_pins).toHaveLength(1);
  });

  it('counts a live relationship on the removed claim as a dependent (kind relationship, card v0.2-8)', async () => {
    const article = await newArticle(
      `# Linked\n\n${claimSpan(claimId(520), 'Water boils.')} Own words.`,
    );
    const other = await newArticle(`# Other\n\n${claimSpan(claimId(521), 'Water never boils.')}`);
    const section = sectionOf(article, 0);
    const edge = await me.post('/api/v1/relationships', {
      type: 'disputes',
      source: { entity_type: 'claim', id: claimId(521) },
      target: { entity_type: 'claim', id: claimId(520) },
    });
    expect(edge.status, edge.text).toBe(201);
    expect(other.id).not.toBe(article.id);
    const path = `/api/v1/sections/${section.id}`;
    const request = { body_source: 'Own words only.', change_class: 'editorial' };
    const before = await counts();

    const refused = await me.patch(path, request, match(section.revision));
    expect(problemOf(refused, 409, 'state_conflict').errors?.[0]).toMatchObject({
      code: 'dependents_require_confirmation',
      details: {
        claim_ids: [claimId(520)],
        dependents: [{ entity_type: 'claim', kind: 'relationship', count: 1 }],
      },
    });
    expect(await counts()).toEqual(before);

    const dry = await me.patch(`${path}?dry_run=true`, request, match(section.revision));
    expect(dry.status, dry.text).toBe(200);
    expect(dry.json<any>().dependents).toEqual([
      { entity_type: 'claim', kind: 'relationship', count: 1 },
    ]);
    const ok = await me.patch(path, request, {
      ...match(section.revision),
      ...tokenHeader(dry.json<any>().confirmation_token),
    });
    expect(ok.status, ok.text).toBe(200);
    // the relationship went to the trash with the claim, as an entry of its own (§14.6.5)
    const trashedEdge = await harness.handle.db
      .selectFrom('relationship as r')
      .innerJoin('trash_entry as e', 'e.entity_id', 'r.id')
      .select(['r.trashed_at', 'e.entity_type'])
      .where('r.id', '=', edge.json<any>().id)
      .executeTakeFirstOrThrow();
    expect(trashedEdge.trashed_at).not.toBeNull();
    expect(trashedEdge.entity_type).toBe('relationship');
  });

  it('a token whose dependents changed without a new revision is void', async () => {
    const article = await newArticle(`# Cited\n\n${cited(510, 'A claim.')}`);
    const section = sectionOf(article, 0);
    const path = `/api/v1/sections/${section.id}`;
    const request = { body_source: 'Nothing left.', change_class: 'editorial' };
    const dry = await me.patch(`${path}?dry_run=true`, request, match(section.revision));
    const token = dry.json<any>().confirmation_token as string;
    // a new dependent appears without touching the section token (here: a row inserted directly)
    await harness.handle.db
      .insertInto('citation')
      .values({
        id: citeId(511),
        section_id: section.id,
        claim_id: claimId(510),
        ordinal: 99,
        kind: 'paraphrase',
        stance: 'supports',
        passage: null,
        note: null,
        ast_position: JSON.stringify({ pointer: '/children/0', start: 0, end: 1 }),
      })
      .execute();
    const before = await counts();
    const voided = await me.patch(path, request, {
      ...match(section.revision),
      ...tokenHeader(token),
    });
    expect(problemOf(voided, 409, 'state_conflict').errors?.[0]).toMatchObject({
      code: 'confirmation_invalid',
      details: { reason: 'void' },
    });
    expect(await counts()).toEqual(before); // rolled back: nothing of the write remains
    expect((await readSection(section.id)).body.source).toContain('A claim.');
  });

  it('a document save moves a claim between sections in one write and keeps its ID and creation time', async () => {
    const article = await newArticle(
      `# First\n\n${cited(520, 'Moving claim.')}\n\n# Second\n\nPlain.`,
    );
    const [first, second] = article.sections as [
      ArticleBody['sections'][number],
      ArticleBody['sections'][number],
    ];
    const claimBefore = (await me.get(`/api/v1/claims/${claimId(520)}`)).json<any>();
    expect(claimBefore.section_id).toBe(first.id);
    harness.advance(5_000);
    const doc = await readArticle(article.id);
    const save = await me.patch(
      `/api/v1/articles/${article.id}`,
      {
        document: {
          source: `# First\n\nNow plain.\n\n# Second\n\n${cited(520, 'Moving claim.')}`,
          section_ids: [first.id, second.id],
        },
        change_class: 'editorial',
      },
      match(doc.revision),
    );
    expect(save.status, save.text).toBe(200);
    const claimAfter = (await me.get(`/api/v1/claims/${claimId(520)}`)).json<any>();
    expect(claimAfter.section_id).toBe(second.id);
    expect(claimAfter.created_at).toBe(claimBefore.created_at);
    expect(claimAfter.citations).toHaveLength(1);
    expect(claimAfter.citations[0].id).toBe(citeId(520));
  });

  it('a claim ID owned by a section outside the write is still an id_conflict, located at the text', async () => {
    const owner1 = await newArticle(`# Owner\n\n${cited(530, 'Owned.')}`);
    const target = await newArticle('# Target\n\nPlain.');
    const section = sectionOf(target, 0);
    const doc = await readArticle(target.id);
    const conflict = await me.patch(
      `/api/v1/articles/${target.id}`,
      {
        document: { source: `# Target\n\n${cited(530, 'Owned.')}`, section_ids: [section.id] },
        change_class: 'editorial',
      },
      match(doc.revision),
    );
    expect(problemOf(conflict, 400, 'invalid_request').errors?.[0]?.code).toBe('id_conflict');
    expect((await readSection(owner1.sections[0]?.id ?? '')).body.source).toContain(claimId(530));
    expect((await readArticle(target.id)).revision).toBe(target.revision);
  });

  it('a document save that removes a claim with dependents needs the confirmation too', async () => {
    const article = await newArticle(`# Cited\n\n${cited(540, 'Claim.')}`);
    const section = sectionOf(article, 0);
    const request = {
      document: { source: '# Cited\n\nGone.', section_ids: [section.id] },
      change_class: 'editorial',
    };
    const path = `/api/v1/articles/${article.id}`;
    const refused = await me.patch(path, request, match(article.revision));
    expect(problemOf(refused, 409, 'state_conflict').errors?.[0]).toMatchObject({
      code: 'dependents_require_confirmation',
      details: { claim_ids: [claimId(540)] },
    });
    const dry = await me.patch(`${path}?dry_run=true`, request, match(article.revision));
    const ok = await me.patch(path, request, {
      ...match(article.revision),
      ...tokenHeader(dry.json<any>().confirmation_token),
    });
    expect(ok.status, ok.text).toBe(200);
    problemOf(await me.get(`/api/v1/claims/${claimId(540)}`), 404, 'not_found');
  });
});

// --------------------------------------------------------------------------------- history reads

describe('revision.list, revision.get and change.list', () => {
  it('lists newest first with keyset paging bound to the entity, and validates every parameter', async () => {
    const article = await newArticle('# One\n\nText.', 'Paged');
    let token = article.revision;
    for (const title of ['Paged 2', 'Paged 3', 'Paged 4', 'Paged 5']) {
      const response = await me.patch(
        `/api/v1/articles/${article.id}`,
        { title, change_class: 'editorial' },
        match(token),
      );
      expect(response.status, response.text).toBe(200);
      token = response.json<any>().revision;
    }
    const url = (extra: string) =>
      `/api/v1/revisions?entity_type=article&entity_id=${article.id}${extra}`;
    const first = (await me.get(url('&limit=2'))).json<any>();
    conforms('RevisionSummaryPage', first);
    expect(first.items.map((r: any) => r.number)).toEqual([5, 4]);
    const second = (await me.get(url(`&limit=2&cursor=${first.next_cursor}`))).json<any>();
    expect(second.items.map((r: any) => r.number)).toEqual([3, 2]);
    const third = (await me.get(url(`&limit=2&cursor=${second.next_cursor}`))).json<any>();
    expect(third.items.map((r: any) => r.number)).toEqual([1]);
    expect(third.next_cursor).toBeNull();
    // a cursor of another entity is refused, not misread
    const other = await newArticle('# Other\n\nText.');
    const mismatch = await me.get(
      `/api/v1/revisions?entity_type=article&entity_id=${other.id}&cursor=${first.next_cursor}`,
    );
    expect(problemOf(mismatch, 400, 'invalid_request').errors?.[0]?.code).toBe(
      'cursor_parameter_mismatch',
    );

    const invalid = await me.get('/api/v1/revisions?entity_type=folder&limit=0&extra=1');
    expect(
      (problemOf(invalid, 400, 'invalid_request').errors ?? [])
        .map((e) => `${e.path}:${e.code}`)
        .sort(),
    ).toEqual(
      [
        '/entity_id:required',
        '/entity_type:not_one_of',
        '/extra:unknown_parameter',
        '/limit:out_of_range',
      ].sort(),
    );
  });

  it('serves the full snapshot of an article (manifest with section snapshots), a section and a source', async () => {
    const article = await newArticle(
      `Intro.\n\n# One\n\n${claimSpan(claimId(600), `Fact.${cite({ id: citeId(600), sources: [bob.id] })}`)}`,
    );
    const section = sectionOf(article, 0);
    const articleRevision = (await revisionsOf('article', article.id)).items[0];
    const full = (await me.get(`/api/v1/revisions/${articleRevision.id}`)).json<any>();
    conforms('Revision', full);
    expect(full).toMatchObject({
      entity_type: 'article',
      entity_id: article.id,
      number: 1,
      principal: { type: 'session', display_name: 'Owner' },
      snapshot: { title: 'Photosynthesis', tldr: { source: 'Intro.' } },
    });
    expect(full.snapshot.sections).toHaveLength(1);
    expect(full.snapshot.sections[0].section_id).toBe(section.id);
    expect(full.snapshot.sections[0].snapshot.body.source).toContain('Fact.');
    expect(full.snapshot.sections[0].snapshot.source_pins).toEqual([
      { source_id: bob.id, source_revision_id: bob.revision },
    ]);
    const sectionRevision = (await revisionsOf('section', section.id)).items[0];
    conforms('Revision', (await me.get(`/api/v1/revisions/${sectionRevision.id}`)).json());
    conforms('Revision', (await me.get(`/api/v1/revisions/${bob.revision}`)).json());
  });

  it('feeds the recent changes with principal, class, entity and period filters, and pages them', async () => {
    const start = new Date(harness.now().getTime());
    harness.advance(1_000);
    const article = await newArticle('# Feed\n\nText.', 'Feed article');
    const section = sectionOf(article, 0);
    harness.advance(1_000);
    const edit = await me.patch(
      `/api/v1/sections/${section.id}`,
      { body_source: 'Edited.', change_class: 'refined', reason: 'Feed test' },
      match(section.revision),
    );
    expect(edit.status).toBe(200);
    harness.advance(1_000);
    const byAgent = await harness.http('POST', '/api/v1/articles', {
      headers: bearer(agent.token),
      body: {
        title: 'Agent made',
        language: 'en',
        home_folder_id: folder,
        document: { source: 'Written by the agent.' },
      },
    });
    expect(byAgent.status, byAgent.text).toBe(201);
    harness.advance(1_000);
    const end = new Date(harness.now().getTime());
    const feed = async (query: string) => {
      const response = await me.get(
        `/api/v1/changes?from=${start.toISOString()}&to=${end.toISOString()}${query}`,
      );
      expect(response.status, response.text).toBe(200);
      conforms('ChangePage', response.json());
      return response.json<{ items: any[]; next_cursor: string | null }>();
    };

    const all = await feed('');
    expect(all.items.length).toBeGreaterThanOrEqual(5);
    // newest first, each with the entity it changed
    expect(all.items[0]).toMatchObject({
      entity_type: 'article',
      principal: { type: 'agent', display_name: 'Curator' },
      entity: { entity_type: 'article', title: 'Agent made', state: 'live' },
    });
    const times = all.items.map((i) => i.created_at);
    expect(times).toEqual([...times].sort().reverse());

    const agents = await feed('&principal_type=agent');
    expect(agents.items.map((i) => i.principal.type)).toEqual(['agent']);
    const owners = await feed('&principal_type=session');
    expect(owners.items.every((i) => i.principal.type === 'session')).toBe(true);
    expect(owners.items.map((i) => i.entity.title)).toContain('Feed article');
    const refined = await feed('&change_class=refined');
    // a section write records its class and reason on the section and on the article manifest
    expect(refined.items.map((i) => i.entity_type).sort()).toEqual(['article', 'section']);
    expect(refined.items.every((i) => i.reason === 'Feed test')).toBe(true);
    const sections = await feed('&entity_type=section&entity_type=source');
    expect(sections.items.every((i) => ['section', 'source'].includes(i.entity_type))).toBe(true);
    const period = (
      await me.get(
        `/api/v1/changes?from=${new Date(start.getTime() + 1_500).toISOString()}&to=${new Date(start.getTime() + 2_500).toISOString()}`,
      )
    ).json<any>();
    expect(period.items.map((i: any) => i.reason)).toEqual(['Feed test', 'Feed test']);

    // `from` is inclusive and `to` exclusive: the change made at exactly T is in [T, T+1 ms) and
    // not in [T-1 s, T)
    const at = new Date(agents.items[0].created_at);
    const window = async (from: number, to: number) =>
      (
        await me.get(
          `/api/v1/changes?principal_type=agent&from=${new Date(at.getTime() + from).toISOString()}&to=${new Date(at.getTime() + to).toISOString()}`,
        )
      ).json<any>().items as any[];
    expect(await window(-1_000, 0)).toEqual([]);
    expect((await window(-1_000, 1)).map((i) => i.id)).toEqual([agents.items[0].id]);
    expect((await window(0, 1_000)).map((i) => i.id)).toEqual([agents.items[0].id]);
    expect(await window(1, 1_000)).toEqual([]);

    // paging by (created_at, id) is complete and without repeats
    const seen: string[] = [];
    let cursor: string | null = null;
    do {
      const page = await feed(cursor === null ? '&limit=2' : `&limit=2&cursor=${cursor}`);
      seen.push(...page.items.map((i) => i.id));
      cursor = page.next_cursor;
    } while (cursor !== null);
    expect(seen).toEqual(all.items.map((i) => i.id));
    expect(new Set(seen).size).toBe(seen.length);

    // a trashed entity stays in the feed with its state; a bad period is a validation error
    await harness.handle.db
      .updateTable('article')
      .set({ trashed_at: new Date('2026-12-09T09:30:00.000Z') })
      .where('id', '=', article.id)
      .execute();
    const trashed = await feed('&entity_type=article');
    expect(trashed.items.find((i) => i.entity_id === article.id)?.entity.state).toBe('trashed');
    const backwards = await me.get(
      `/api/v1/changes?from=${end.toISOString()}&to=${start.toISOString()}`,
    );
    expect(problemOf(backwards, 400, 'invalid_request').errors?.[0]).toMatchObject({
      path: '/to',
      code: 'out_of_range',
    });
    const garbage = await me.get('/api/v1/changes?from=yesterday&principal_type=device&x=1');
    expect(
      (problemOf(garbage, 400, 'invalid_request').errors ?? []).map((e) => e.path).sort(),
    ).toEqual(['/from', '/principal_type', '/x']);
  });
});

// ---------------------------------------------------------------------------------- revision.revert

describe('revision.revert', () => {
  const revert = (
    revisionId: string,
    token: string,
    body: Record<string, unknown> = { change_class: 'editorial' },
    extra: Record<string, string> = {},
    query = '',
  ) =>
    me.post(`/api/v1/revisions/${revisionId}/revert${query}`, body, { ...match(token), ...extra });

  const cited = (n: number, text: string, source: string) =>
    claimSpan(claimId(n), `${text}${cite({ id: citeId(n), sources: [source] })}`);

  async function edit(sectionId: string, token: string, body: string): Promise<string> {
    const response = await me.patch(
      `/api/v1/sections/${sectionId}`,
      { body_source: body, change_class: 'editorial' },
      match(token),
    );
    expect(response.status, response.text).toBe(200);
    return response.json<any>().revision;
  }

  it('creates a restoring revision, keeps every revision, and never overwrites a newer edit silently', async () => {
    const article = await newArticle('# One\n\nv1 text.');
    const section = sectionOf(article, 0);
    const first = (await revisionsOf('section', section.id)).items[0];
    const t2 = await edit(section.id, section.revision, 'v2 text.');
    const t3 = await edit(section.id, t2, 'v3 text.');

    // a stale revert (the history page was read at v2) is a 412 and writes nothing
    const before = await counts();
    const stale = await revert(first.id, t2);
    expect(problemOf(stale, 412, 'stale_revision').current).toEqual({
      id: section.id,
      revision: t3,
    });
    expect(await counts()).toEqual(before);
    expect((await readSection(section.id)).body.source).toBe('v3 text.');

    const articleToken = (await readArticle(article.id)).revision;
    const response = await revert(first.id, t3, {
      change_class: 'refined',
      reason: 'Back to the original',
    });
    expect(response.status, response.text).toBe(200);
    const body = response.json<any>();
    conforms('Revision', body);
    expect(body).toMatchObject({
      entity_type: 'section',
      entity_id: section.id,
      number: 4,
      change_class: 'refined',
      reason: 'Back to the original',
      restores: { id: first.id, number: 1 },
      principal: { type: 'session' },
    });
    expect(body.snapshot.body.source).toBe('v1 text.');
    expect(response.headers.etag).toBe(`"${body.entity_revision}"`);
    expect(body.affected_articles).toEqual([
      { article_id: article.id, revision: expect.any(String), previous_revision: articleToken },
    ]);
    const current = await readSection(section.id);
    expect(current.body.source).toBe('v1 text.');
    expect(current.revision).toBe(body.entity_revision);
    // nothing was erased: all four revisions remain, with their own content
    const history = await revisionsOf('section', section.id);
    expect(history.items.map((r) => r.number)).toEqual([4, 3, 2, 1]);
    const snapshots = await Promise.all(
      history.items.map(
        async (r) => (await me.get(`/api/v1/revisions/${r.id}`)).json<any>().snapshot.body.source,
      ),
    );
    expect(snapshots).toEqual(['v1 text.', 'v3 text.', 'v2 text.', 'v1 text.']);

    // the content is already current: nothing to restore
    const again = await revert(first.id, body.entity_revision);
    expect(problemOf(again, 409, 'state_conflict').errors?.[0]).toMatchObject({
      code: 'domain_rule',
    });

    // a newer edit after the revert makes the next revert with the old token stale again
    const t5 = await edit(section.id, body.entity_revision, 'v5 text.');
    problemOf(await revert(first.id, body.entity_revision), 412, 'stale_revision');
    expect((await readSection(section.id)).revision).toBe(t5);
    expect((await revisionsOf('section', section.id)).items).toHaveLength(5);
  });

  it('validates the request and applies the class rules; superseded needs a matching dry run', async () => {
    const article = await newArticle('# One\n\nv1 text.');
    const section = sectionOf(article, 0);
    const first = (await revisionsOf('section', section.id)).items[0];
    const token = await edit(section.id, section.revision, 'v2 text.');
    const noClass = await revert(first.id, token, {});
    expect(problemOf(noClass, 400, 'invalid_request').errors?.[0]).toMatchObject({
      path: '/change_class',
    });
    const noReason = await revert(first.id, token, { change_class: 'superseded' });
    expect(problemOf(noReason, 400, 'invalid_request').errors?.[0]).toMatchObject({
      path: '/reason',
    });
    const extra = await revert(first.id, token, {
      change_class: 'editorial',
      article_id: MISSING_ID,
    });
    expect(problemOf(extra, 400, 'invalid_request').errors?.[0]).toMatchObject({
      code: 'unknown_field',
    });

    const request = { change_class: 'superseded', reason: 'The earlier text was right' };
    problemOf(await revert(first.id, token, request), 409, 'state_conflict');
    const before = await counts();
    const dry = await revert(first.id, token, request, {}, '?dry_run=true');
    expect(dry.status, dry.text).toBe(200);
    conforms('DryRunResult', dry.json());
    expect(dry.json<any>().confirmation_required).toBe(true);
    expect(await counts()).toEqual(before);
    expect((await readSection(section.id)).body.source).toBe('v2 text.');
    const ok = await revert(
      first.id,
      token,
      request,
      tokenHeader(dry.json<any>().confirmation_token),
    );
    expect(ok.status, ok.text).toBe(200);
    expect(ok.json<any>()).toMatchObject({
      change_class: 'superseded',
      reason: 'The earlier text was right',
    });
  });

  it('re-derives claims and citations and pins the sources in force at the restoring revision', async () => {
    const source = await createSourceVia(me, { title: 'Evolving source' });
    const article = await newArticle(`# C\n\n${cited(700, 'Original claim.', source.id)} Tail.`);
    const section = sectionOf(article, 0);
    const first = (await revisionsOf('section', section.id)).items[0];
    // the source gets a new revision after the first section revision
    const sourceEdit = await me.patch(
      `/api/v1/sources/${source.id}`,
      { csl: { title: 'Evolving source, 2nd ed.' }, change_class: 'editorial' },
      match(source.revision),
    );
    const sourceToken = sourceEdit.json<any>().revision as string;
    // the claim is removed with confirmation, then restored by a revert
    const removal = { body_source: 'Tail only.', change_class: 'editorial' };
    const dry = await me.patch(
      `/api/v1/sections/${section.id}?dry_run=true`,
      removal,
      match(section.revision),
    );
    const removed = await me.patch(`/api/v1/sections/${section.id}`, removal, {
      ...match(section.revision),
      ...tokenHeader(dry.json<any>().confirmation_token),
    });
    expect(removed.status, removed.text).toBe(200);
    problemOf(await me.get(`/api/v1/claims/${claimId(700)}`), 404, 'not_found');

    const restored = await revert(first.id, removed.json<any>().revision);
    expect(restored.status, restored.text).toBe(200);
    const claim = (await me.get(`/api/v1/claims/${claimId(700)}`)).json<any>();
    conforms('Claim', claim);
    expect(claim.section_id).toBe(section.id);
    expect(claim.citations.map((c: any) => c.id)).toEqual([citeId(700)]);
    expect(claim.citations[0].sources).toEqual([{ source_id: source.id, locator: null }]);
    // the first revision pins the source as it was; the restoring one pins the revision in force now
    const pinsOf = async (id: string) =>
      (await me.get(`/api/v1/revisions/${id}`)).json<any>().snapshot.source_pins;
    expect(await pinsOf(first.id)).toEqual([
      { source_id: source.id, source_revision_id: source.revision },
    ]);
    expect(await pinsOf(restored.json<any>().id)).toEqual([
      { source_id: source.id, source_revision_id: sourceToken },
    ]);
    expect((await readSource(source.id)).citation_count).toBe(1);
  });

  it('a revert that removes a claim with dependents needs the confirmation; one that needs unavailable payload is refused', async () => {
    const source = await createSourceVia(me, { title: 'Soon trashed' });
    const article = await newArticle('# One\n\nPlain v1.');
    const section = sectionOf(article, 0);
    const plain = (await revisionsOf('section', section.id)).items[0];
    const t2 = await edit(
      section.id,
      section.revision,
      cited(710, 'Claim added later.', source.id),
    );

    const refused = await revert(plain.id, t2);
    expect(problemOf(refused, 409, 'state_conflict').errors?.[0]).toMatchObject({
      code: 'dependents_require_confirmation',
      details: { claim_ids: [claimId(710)] },
    });
    expect((await readSection(section.id)).revision).toBe(t2);
    const dry = await revert(plain.id, t2, { change_class: 'editorial' }, {}, '?dry_run=true');
    expect(dry.json<any>().dependents).toEqual([
      { entity_type: 'claim', kind: 'citation', count: 1 },
    ]);
    const ok = await revert(
      plain.id,
      t2,
      { change_class: 'editorial' },
      tokenHeader(dry.json<any>().confirmation_token),
    );
    expect(ok.status, ok.text).toBe(200);
    expect((await readSection(section.id)).body.source).toBe('Plain v1.');

    // the claim comes back through a revert of the revision that cited the source ... until the
    // source is trashed: a restoration needing it is refused and nothing is written
    const citing = (await revisionsOf('section', section.id)).items.find((r) => r.number === 2);
    await harness.handle.db
      .updateTable('source')
      .set({ trashed_at: new Date('2026-12-09T09:30:00.000Z') })
      .where('id', '=', source.id)
      .execute();
    const before = await counts();
    const unavailable = await revert(citing.id, ok.json<any>().entity_revision);
    expect(problemOf(unavailable, 400, 'invalid_request').errors?.[0]).toMatchObject({
      code: 'invalid_reference',
    });
    expect(await counts()).toEqual(before);
  });

  it('restores an article: its own members and the content of the sections of that revision, keeping later sections', async () => {
    const article = await newArticle(
      'Intro v1.\n\n# One\n\nOne v1.\n\n# Two\n\nTwo v1.',
      'Title v1',
    );
    const [one, two] = article.sections as [
      ArticleBody['sections'][number],
      ArticleBody['sections'][number],
    ];
    const first = (await revisionsOf('article', article.id)).items[0];
    const renamed = await me.patch(
      `/api/v1/articles/${article.id}`,
      { title: 'Title v2', description: 'Later description', change_class: 'editorial' },
      match(article.revision),
    );
    const saved = await me.patch(
      `/api/v1/articles/${article.id}`,
      {
        document: {
          source: 'Intro v2.\n\n# One\n\nOne v2.\n\n# Two\n\nTwo v1.\n\n# Three\n\nAdded later.',
          section_ids: [one.id, two.id, null],
        },
        change_class: 'editorial',
      },
      match(renamed.json<any>().revision),
    );
    expect(saved.status, saved.text).toBe(200);
    const current = saved.json<ArticleBody>();

    const response = await revert(first.id, current.revision, { change_class: 'editorial' });
    expect(response.status, response.text).toBe(200);
    const body = response.json<any>();
    conforms('Revision', body);
    expect(body).toMatchObject({
      entity_type: 'article',
      entity_id: article.id,
      number: 4,
      restores: { id: first.id, number: 1 },
    });
    expect(response.headers.etag).toBe(`"${body.entity_revision}"`);
    const restored = await readArticle(article.id);
    expect(restored.revision).toBe(body.entity_revision);
    expect(restored.title).toBe('Title v1');
    expect(restored.tldr?.source).toBe('Intro v1.');
    expect((restored as any).description).toBe('');
    expect(restored.sections.map((s) => [s.title, s.body.source])).toEqual([
      ['One', 'One v1.'],
      ['Two', 'Two v1.'],
      ['Three', 'Added later.'], // a revert never deletes a section added since
    ]);
    // the restored section's new revision restores the section revision of that manifest
    const oneHistory = await revisionsOf('section', one.id);
    expect(oneHistory.items.map((r) => r.number)).toEqual([3, 2, 1]);
    expect(oneHistory.items[0].restores).toEqual({ id: oneHistory.items[2].id, number: 1 });
    // the unchanged section got no revision
    expect((await revisionsOf('section', two.id)).items).toHaveLength(1);
    expect((await revisionsOf('article', article.id)).items.map((r) => r.number)).toEqual([
      4, 3, 2, 1,
    ]);
    // a stale article revert is a 412
    problemOf(await revert(first.id, article.revision), 412, 'stale_revision');
  });

  describe('article revert restores the structure of the manifest (D-052)', () => {
    const save = (article: ArticleBody, token: string, source: string, ids: (string | null)[]) =>
      me.patch(
        `/api/v1/articles/${article.id}`,
        { document: { source, section_ids: ids }, change_class: 'editorial' },
        match(token),
      );
    const shape = (article: ArticleBody) =>
      article.sections.map(
        (s) => `${s.title}:${s.parent_id === null ? '-' : 'child'}:${s.position}`,
      );
    const titles = (article: ArticleBody) => article.sections.map((s) => s.title);

    it('puts reordered sections back, with new revisions that restore the manifest ones', async () => {
      const article = await newArticle('# A\n\nAlpha.\n\n# B\n\nBeta.');
      const [a, b] = article.sections as [
        ArticleBody['sections'][number],
        ArticleBody['sections'][number],
      ];
      const first = (await revisionsOf('article', article.id)).items[0];
      const reordered = await save(article, article.revision, '# B\n\nBeta.\n\n# A\n\nAlpha.', [
        b.id,
        a.id,
      ]);
      expect(reordered.status, reordered.text).toBe(200);
      const current = reordered.json<ArticleBody>();
      expect(titles(current)).toEqual(['B', 'A']);

      const response = await revert(first.id, current.revision, { change_class: 'editorial' });
      expect(response.status, response.text).toBe(200);
      const restored = await readArticle(article.id);
      expect(restored.revision).toBe(response.json<any>().entity_revision);
      expect(shape(restored)).toEqual(['A:-:0', 'B:-:1']);
      expect(restored.sections.map((s) => s.body.source)).toEqual(['Alpha.', 'Beta.']);
      // the manifest of the restoring revision lists the sections in the restored order
      const manifest = (await me.get(`/api/v1/revisions/${response.json<any>().id}`)).json<any>()
        .snapshot.sections;
      expect(manifest.map((m: any) => m.section_id)).toEqual([a.id, b.id]);
      // every section that moved got a revision that names the manifest revision it restores
      const aHistory = await revisionsOf('section', a.id);
      expect(aHistory.items.map((r) => r.number)).toEqual([3, 2, 1]);
      expect(aHistory.items[0].restores).toEqual({ id: aHistory.items[2].id, number: 1 });
      expect(aHistory.items[0].changed).toEqual(['position']);
      // reverting again finds nothing to restore, structure included
      problemOf(
        await revert(first.id, restored.revision, { change_class: 'editorial' }),
        409,
        'state_conflict',
      );
    });

    it('restores parents, keeps a section added since where it is, and moves nothing it need not', async () => {
      const article = await newArticle(
        '# A\n\nAlpha.\n\n## A1\n\nChild.\n\n# B\n\nBeta.',
        'Structure',
      );
      const [a, a1, b] = article.sections as [
        ArticleBody['sections'][number],
        ArticleBody['sections'][number],
        ArticleBody['sections'][number],
      ];
      const first = (await revisionsOf('article', article.id)).items[0];
      // A1 leaves A, the order changes and a section N is added at the top and at the end
      const changed = await save(
        article,
        article.revision,
        '# N\n\nNew.\n\n# B\n\nBeta.\n\n# A1\n\nChild.\n\n# A\n\nAlpha.\n\n# M\n\nMore.',
        [null, b.id, a1.id, a.id, null],
      );
      expect(changed.status, changed.text).toBe(200);
      const current = changed.json<ArticleBody>();
      expect(shape(current)).toEqual(['N:-:0', 'B:-:1', 'A1:-:2', 'A:-:3', 'M:-:4']);

      const response = await revert(first.id, current.revision, { change_class: 'editorial' });
      expect(response.status, response.text).toBe(200);
      const restored = await readArticle(article.id);
      // A, its child A1 and B come back in order; N and M keep their parent and their slot
      expect(shape(restored)).toEqual(['N:-:0', 'A:-:1', 'A1:child:0', 'B:-:2', 'M:-:3']);
      expect(restored.sections.find((s) => s.title === 'A1')?.parent_id).toBe(a.id);
      const n = restored.sections[0];
      const m = restored.sections[4];
      // N was at the top and stayed there, so it got no revision from the revert
      expect((await revisionsOf('section', n?.id ?? '')).items).toHaveLength(1);
      expect(m?.position).toBe(3);
    });

    it('does not restore a section that left the article or was trashed, and restores the rest', async () => {
      const other = await newArticle('# Z\n\nElsewhere.', 'Other');
      const article = await newArticle('# A\n\nAlpha.\n\n# B\n\nBeta.\n\n# C\n\nGamma.', 'Source');
      const [a, b, c] = article.sections as [
        ArticleBody['sections'][number],
        ArticleBody['sections'][number],
        ArticleBody['sections'][number],
      ];
      const first = (await revisionsOf('article', article.id)).items[0];
      // C leaves for another article and B is trashed; N is added in front of A and A is edited
      const moved = await me.patch(
        `/api/v1/sections/${c.id}`,
        { article_id: other.id, change_class: 'editorial' },
        match(c.revision),
      );
      expect(moved.status, moved.text).toBe(200);
      await harness.handle.db
        .updateTable('section')
        .set({ trashed_at: new Date('2026-12-09T09:30:00.000Z') })
        .where('id', '=', b.id)
        .execute();
      const edited = await save(
        await readArticle(article.id),
        (await readArticle(article.id)).revision,
        '# N\n\nNew.\n\n# A\n\nAlpha, edited.',
        [null, a.id],
      );
      expect(edited.status, edited.text).toBe(200);
      const current = edited.json<ArticleBody>();
      expect(shape(current)).toEqual(['N:-:0', 'A:-:1']);

      const response = await revert(first.id, current.revision, { change_class: 'editorial' });
      expect(response.status, response.text).toBe(200);
      const restored = await readArticle(article.id);
      // A got its text back and N kept its slot; B and C are not brought back by a revert
      expect(shape(restored)).toEqual(['N:-:0', 'A:-:1']);
      expect(restored.sections.map((s) => s.body.source)).toEqual(['New.', 'Alpha.']);
      expect((await readSection(c.id)).article_id).toBe(other.id);
      const trashed = await harness.handle.db
        .selectFrom('section')
        .select('trashed_at')
        .where('id', '=', b.id)
        .executeTakeFirstOrThrow();
      expect(trashed.trashed_at).not.toBeNull();
      // nothing deeper happened to the section that left: its history has no restoring revision
      expect((await revisionsOf('section', c.id)).items.map((r) => r.restores)).toEqual([
        null,
        null,
      ]);
    });

    it('is a dry run that reports the same restoration and writes nothing', async () => {
      const article = await newArticle('# A\n\nAlpha.\n\n# B\n\nBeta.');
      const [a, b] = article.sections as [
        ArticleBody['sections'][number],
        ArticleBody['sections'][number],
      ];
      const first = (await revisionsOf('article', article.id)).items[0];
      const reordered = await save(article, article.revision, '# B\n\nBeta.\n\n# A\n\nAlpha.', [
        b.id,
        a.id,
      ]);
      const token = reordered.json<ArticleBody>().revision;
      const before = await counts();
      const dry = await revert(first.id, token, { change_class: 'editorial' }, {}, '?dry_run=true');
      expect(dry.status, dry.text).toBe(200);
      conforms('DryRunResult', dry.json());
      expect(await counts()).toEqual(before);
      expect(titles(await readArticle(article.id))).toEqual(['B', 'A']);
    });

    it('refuses, and writes nothing, when the restored structure would nest too deeply', async () => {
      // A is at depth 5 in the manifest
      const article = await newArticle(
        '# P1\n\nx\n\n## P2\n\nx\n\n### P3\n\nx\n\n#### P4\n\nx\n\n##### A\n\nAlpha.',
        'Deep',
      );
      const ids = article.sections.map((s) => s.id);
      const first = (await revisionsOf('article', article.id)).items[0];
      // now A is top level and has two levels of new children below it
      const rebuilt = await save(
        article,
        article.revision,
        '# A\n\nAlpha.\n\n## N1\n\nx\n\n### N2\n\nx\n\n# P1\n\nx\n\n## P2\n\nx\n\n### P3\n\nx\n\n#### P4\n\nx',
        [
          ids[4] ?? null,
          null,
          null,
          ids[0] ?? null,
          ids[1] ?? null,
          ids[2] ?? null,
          ids[3] ?? null,
        ],
      );
      expect(rebuilt.status, rebuilt.text).toBe(200);
      const current = rebuilt.json<ArticleBody>();
      const before = await counts();
      // A back at depth 5 would put N2 at depth 7
      const refused = await revert(first.id, current.revision, { change_class: 'editorial' });
      const problem = problemOf(refused, 409, 'state_conflict');
      expect(problem.errors?.[0]).toMatchObject({
        code: 'domain_rule',
        location: 'body',
        path: '',
      });
      expect(problem.errors?.[0]?.details).toBeUndefined();
      expect(await counts()).toEqual(before);
      expect((await readArticle(article.id)).revision).toBe(current.revision);
    });
  });

  describe('racing writers on one article token: exactly one wins, nothing is overwritten', () => {
    const racers = ['A', 'B', 'C', 'D'];

    it('document saves', async () => {
      const article = await newArticle('# One\n\nStart.\n\n# Two\n\nStart.', 'Doc race');
      const [one, two] = article.sections as [
        ArticleBody['sections'][number],
        ArticleBody['sections'][number],
      ];
      const results = await Promise.all(
        racers.map((text) =>
          me.patch(
            `/api/v1/articles/${article.id}`,
            {
              document: {
                source: `# One\n\nRacer ${text}.\n\n# Two\n\nStart.`,
                section_ids: [one.id, two.id],
              },
              change_class: 'editorial',
            },
            match(article.revision),
          ),
        ),
      );
      expect(results.map((r) => r.status).sort()).toEqual([200, 412, 412, 412]);
      for (const loser of results.filter((r) => r.status === 412)) {
        const problem = problemOf(loser, 412, 'stale_revision');
        expect(problem.current?.id).toBe(article.id);
      }
      const winner = racers[results.findIndex((r) => r.status === 200)];
      expect((await readSection(one.id)).body.source).toBe(`Racer ${winner}.`);
      expect((await revisionsOf('article', article.id)).items.map((r) => r.number)).toEqual([2, 1]);
      expect((await revisionsOf('section', one.id)).items.map((r) => r.number)).toEqual([2, 1]);
    });

    it('metadata patches', async () => {
      const article = await newArticle('# One\n\nStart.', 'Meta race');
      const results = await Promise.all(
        racers.map((text) =>
          me.patch(
            `/api/v1/articles/${article.id}`,
            { title: `Title ${text}`, change_class: 'editorial' },
            match(article.revision),
          ),
        ),
      );
      expect(results.map((r) => r.status).sort()).toEqual([200, 412, 412, 412]);
      const winner = racers[results.findIndex((r) => r.status === 200)];
      expect((await readArticle(article.id)).title).toBe(`Title ${winner}`);
      expect((await revisionsOf('article', article.id)).items.map((r) => r.number)).toEqual([2, 1]);
    });

    it('article reverts', async () => {
      const article = await newArticle('# One\n\nStart.', 'Revert race');
      const section = sectionOf(article, 0);
      const first = (await revisionsOf('article', article.id)).items[0];
      const saved = await me.patch(
        `/api/v1/articles/${article.id}`,
        {
          title: 'Changed',
          document: { source: '# One\n\nChanged.', section_ids: [section.id] },
          change_class: 'editorial',
        },
        match(article.revision),
      );
      const token = saved.json<ArticleBody>().revision;
      const results = await Promise.all(
        racers.map((reason) =>
          me.post(
            `/api/v1/revisions/${first.id}/revert`,
            { change_class: 'refined', reason: `Racer ${reason}` },
            match(token),
          ),
        ),
      );
      expect(results.map((r) => r.status).sort()).toEqual([200, 412, 412, 412]);
      expect((await readArticle(article.id)).title).toBe('Revert race');
      // one restoring revision, so the numbers stay contiguous: 1 create, 2 change, 3 revert
      expect((await revisionsOf('article', article.id)).items.map((r) => r.number)).toEqual([
        3, 2, 1,
      ]);
      expect((await revisionsOf('section', section.id)).items.map((r) => r.number)).toEqual([
        3, 2, 1,
      ]);
    });

    it('a revert racing a section edit: the loser is a 412, no edit is lost', async () => {
      const article = await newArticle('# One\n\nStart.', 'Mixed race');
      const section = sectionOf(article, 0);
      const first = (await revisionsOf('article', article.id)).items[0];
      const saved = await me.patch(
        `/api/v1/articles/${article.id}`,
        {
          document: { source: '# One\n\nChanged.', section_ids: [section.id] },
          change_class: 'editorial',
        },
        match(article.revision),
      );
      const current = saved.json<ArticleBody>();
      const [revertResult, editResult] = await Promise.all([
        me.post(
          `/api/v1/revisions/${first.id}/revert`,
          { change_class: 'editorial' },
          match(current.revision),
        ),
        me.patch(
          `/api/v1/sections/${section.id}`,
          { body_source: 'Edited meanwhile.', change_class: 'editorial' },
          match(sectionOf(current, 0).revision),
        ),
      ]);
      // whichever lands second sees the other one's token: never both silently
      expect([revertResult.status, editResult.status].sort()).toEqual([200, 412]);
      const body = (await readSection(section.id)).body.source;
      expect(body).toBe(revertResult.status === 200 ? 'Start.' : 'Edited meanwhile.');
    });
  });

  it('restores a source from its snapshot, with the derived columns', async () => {
    const source = await createSourceVia(me, {
      title: 'Source v1',
      author: [{ literal: 'First Author' }],
    });
    const changed = await me.patch(
      `/api/v1/sources/${source.id}`,
      {
        csl: { title: 'Source v2', author: [{ literal: 'Second Author' }] },
        notes: 'later',
        change_class: 'editorial',
      },
      match(source.revision),
    );
    const response = await revert(source.revision, changed.json<any>().revision);
    expect(response.status, response.text).toBe(200);
    conforms('Revision', response.json());
    expect(response.json<any>()).toMatchObject({
      entity_type: 'source',
      number: 3,
      restores: { id: source.revision, number: 1 },
      changed: ['csl', 'notes'],
    });
    const restored = await readSource(source.id);
    expect(restored).toMatchObject({ title: 'Source v1', authors: ['First Author'], notes: null });
    expect(restored.revision).toBe(response.json<any>().entity_revision);
    problemOf(await revert(source.revision, changed.json<any>().revision), 412, 'stale_revision');
  });

  it('has no bulk revert: only the revert of one revision exists', async () => {
    for (const path of ['/api/v1/revisions', '/api/v1/revisions/revert', '/api/v1/revert']) {
      const response = await me.post(
        path,
        { change_class: 'editorial' },
        match('aaaaaaaaaaaaaaaa'),
      );
      expect([404, 405]).toContain(response.status);
      expect(response.headers['content-type']).toContain('application/problem+json');
    }
    // the history reads accept exactly one entity, never a list of them
    const many = await me.get(
      `/api/v1/revisions?entity_type=section&entity_id=${MISSING_ID}&entity_id=${MISSING_ID}`,
    );
    expect(problemOf(many, 400, 'invalid_request').errors?.[0]?.code).toBe('duplicate_parameter');
  });
});

// ------------------------------------------------------------------------------------------ audit

describe('audit of revisioned writes (D-048)', () => {
  it('records updates and reverts with principal and revision, never content, a dry run or a failed write', async () => {
    const article = await newArticle('# Audited\n\nSecret body words.');
    const section = sectionOf(article, 0);
    const first = (await revisionsOf('section', section.id)).items[0];
    const source = await createSourceVia(me, { title: 'Audit source' });
    const db = harness.handle.db;
    const actions = ['article.updated', 'section.updated', 'source.updated', 'revision.reverted'];
    const rows = () =>
      db
        .selectFrom('audit_log')
        .select(['action', 'principal_id', 'entity_type', 'entity_id', 'revision_id', 'metadata'])
        .where('action', 'in', actions)
        .where('entity_id', 'in', [article.id, section.id, source.id])
        .orderBy('occurred_at')
        .orderBy('id')
        .execute();
    expect(await rows()).toEqual([]);

    // failed and dry writes leave no audit entry
    await me.patch(
      `/api/v1/sections/${section.id}`,
      { body_source: 'x', change_class: 'editorial' },
      match('stale_token_01'),
    );
    await me.patch(
      `/api/v1/sections/${section.id}?dry_run=true`,
      { body_source: 'x', change_class: 'editorial' },
      match(section.revision),
    );
    expect(await rows()).toEqual([]);

    const t2 = await edit(section.id, section.revision, 'Changed secret words.');
    await me.patch(
      `/api/v1/articles/${article.id}`,
      { title: 'Audited 2', change_class: 'editorial' },
      match((await readArticle(article.id)).revision),
    );
    await me.patch(
      `/api/v1/sources/${source.id}`,
      { notes: 'n', change_class: 'editorial' },
      match(source.revision),
    );
    const reverted = await me.post(
      `/api/v1/revisions/${first.id}/revert`,
      { change_class: 'editorial' },
      match(t2),
    );
    expect(reverted.status, reverted.text).toBe(200);

    const written = await rows();
    expect(written.map((r) => [r.action, r.entity_type])).toEqual([
      ['section.updated', 'section'],
      ['article.updated', 'article'],
      ['source.updated', 'source'],
      ['section.updated', 'section'],
      ['revision.reverted', 'section'],
    ]);
    const principal = (
      await db
        .selectFrom('principal')
        .select('id')
        .where('kind', '=', 'session')
        .executeTakeFirstOrThrow()
    ).id;
    expect(written.every((r) => r.principal_id === principal && r.revision_id !== null)).toBe(true);
    expect(written[4]?.revision_id).toBe(reverted.json<any>().id);
    expect(written[4]?.metadata).toMatchObject({ restores: first.id, change_class: 'editorial' });
    expect(JSON.stringify(written)).not.toContain('secret');
  });
});

async function edit(sectionId: string, token: string, body: string): Promise<string> {
  const response = await me.patch(
    `/api/v1/sections/${sectionId}`,
    { body_source: body, change_class: 'editorial' },
    match(token),
  );
  expect(response.status, response.text).toBe(200);
  return response.json<any>().revision;
}

function sectionOf(article: ArticleBody, index: number): ArticleBody['sections'][number] {
  const section = article.sections[index];
  if (section === undefined) throw new Error(`the article has no section ${String(index)}`);
  return section;
}
