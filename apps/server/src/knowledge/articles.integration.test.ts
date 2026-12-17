/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-call -- parsed JSON response bodies are checked against the contract schemas and then read untyped */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  createOpenApiValidators,
  loadOpenApi,
  type OpenApiValidators,
} from '../../../../packages/contract-tests/src/openapi-files.ts';
import { idempotencyLockName } from '../http/idempotency.ts';
import {
  browserHeaders,
  ORIGIN,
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
  insertMedia,
} from '../test/knowledge-support.ts';

/**
 * Conformance of `article.list|get|create` and `section.list|get|create` against the merged REST
 * contract (docs/API_SPECIFICATION.md §14; spec/openapi/v1.yaml), end to end on a real
 * PostgreSQL: authentication, CSRF, principal type, scope, 404, validation, idempotency,
 * pagination and the response schemas of the contract itself.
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

const MEDIA_LIVE = '0193a5c4-7e10-7a3b-8c2d-4f5e6a7b8c01';
const MEDIA_PENDING = '0193a5c4-7e10-7a3b-8c2d-4f5e6a7b8c02';
const MEDIA_AUDIO = '0193a5c4-7e10-7a3b-8c2d-4f5e6a7b8c03';
const MISSING_ID = '0193a5c4-7e10-7a3b-8c2d-4f5e6a7b8cff';

beforeAll(async () => {
  harness = await startHarness({ bearer: registry.resolver });
  owner = await provisionOwner(harness);
  me = asOwner(harness, owner);
  validators = createOpenApiValidators(loadOpenApi());
  folder = await insertFolder(harness.handle.db, { name: 'Biology' });
  agent = await insertClient(harness, 'agent', AGENT_PRESET, 'Curator');
  readOnlyAgent = await insertClient(harness, 'agent', ['knowledge:read']);
  writeOnlyAgent = await insertClient(harness, 'agent', ['knowledge:write']);
  device = await insertClient(harness, 'device', DEVICE_PRESET);
  for (const client of [agent, readOnlyAgent, writeOnlyAgent, device]) {
    registry.add(client as Parameters<typeof registry.add>[0]);
  }
  await insertMedia(harness.handle.db, { id: MEDIA_LIVE, mediaType: 'image/png' });
  await insertMedia(harness.handle.db, { id: MEDIA_PENDING, state: 'pending', mediaType: null });
  await insertMedia(harness.handle.db, { id: MEDIA_AUDIO, mediaType: 'audio/mp4' });
});

afterAll(async () => {
  await harness.close();
});

function conforms(schema: string, value: unknown): void {
  const validate = validators.compile({ $ref: `#/components/schemas/${schema}` });
  const ok = validate(value);
  expect(ok, JSON.stringify(validate.errors?.slice(0, 5))).toBe(true);
}

interface Problem {
  status: number;
  code: string;
  category: string;
  errors?: { location: string; path: string; code: string; rule?: string; span?: unknown }[];
  required_scopes?: string[];
  attachments?: { id: string; reason: string }[];
}

function problemOf(response: HttpResult, status: number, code: string): Problem {
  expect(response.status, response.text).toBe(status);
  expect(response.headers['content-type']).toContain('application/problem+json');
  const body = response.json<Problem>();
  expect(body.code).toBe(code);
  conforms('Problem', body);
  return body;
}

async function newArticle(
  extra: Record<string, unknown> = {},
  headers: Record<string, string> = {},
) {
  const response = await me.post(
    '/api/v1/articles',
    { title: 'Photosynthesis', language: 'en', home_folder_id: folder, ...extra },
    headers,
  );
  expect(response.status, response.text).toBe(201);
  return response.json<{
    id: string;
    revision: string;
    sections: {
      id: string;
      revision: string;
      depth: number;
      parent_id: string | null;
      position: number;
      title: string;
    }[];
  }>();
}

describe('article.create', () => {
  it('creates an empty article: 201 with Location, ETag and a contract-conformant body', async () => {
    const response = await me.post('/api/v1/articles', {
      title: 'Photosynthesis',
      description: 'How plants turn light into sugar.',
      language: 'en',
      home_folder_id: folder,
    });
    expect(response.status, response.text).toBe(201);
    const body = response.json<Record<string, any>>();
    conforms('Article', body);
    expect(response.headers.location).toBe(`/api/v1/articles/${String(body['id'])}`);
    expect(response.headers.etag).toBe(`"${String(body['revision'])}"`);
    expect(body['home_folder']).toEqual({
      id: folder,
      name: 'Biology',
      path: [{ id: folder, name: 'Biology' }],
    });
    expect(body['sections']).toEqual([]);
    expect(body['tldr']).toBeNull();
    expect(body['coverage']).toMatchObject({ state: 'no_eligible_content', eligible: 0 });
    // a title-only article is a shell: it has no revision until it first has text (card t_af343a84)
    expect(body['latest_revision']).toBeNull();
    expect(body['save']).toMatchObject({
      revision_id: null,
      revision_number: null,
      warnings: [],
      headings: [],
    });
  });

  it('turns the headings of the first document into sections with stable IDs and a tree', async () => {
    const source = [
      'Plants make sugar from light.',
      '',
      '# Light reactions',
      '',
      'Light is absorbed by chlorophyll.',
      '',
      '## Chlorophyll',
      '',
      'A green pigment.',
      '',
      '## Carotenoids',
      '',
      '# Calvin cycle',
      '',
      'Carbon dioxide is fixed.',
    ].join('\n');
    const response = await me.post('/api/v1/articles', {
      title: 'Photosynthesis',
      language: 'en',
      home_folder_id: folder,
      document: { source },
    });
    expect(response.status, response.text).toBe(201);
    const article = response.json<Record<string, any>>();
    conforms('Article', article);
    expect(article['tldr'].source).toBe('Plants make sugar from light.');
    const sections = article['sections'] as {
      id: string;
      parent_id: string | null;
      position: number;
      depth: number;
      title: string;
    }[];
    expect(sections.map((s) => [s.title, s.depth, s.position])).toEqual([
      ['Light reactions', 1, 0],
      ['Chlorophyll', 2, 0],
      ['Carotenoids', 2, 1],
      ['Calvin cycle', 1, 1],
    ]);
    expect(sections[1]?.parent_id).toBe(sections[0]?.id);
    expect(sections[3]?.parent_id).toBeNull();
    expect(new Set(sections.map((s) => s.id)).size).toBe(4);
    expect(
      article['save'].headings.map((h: { section_id: string; level: number; line: number }) => [
        h.section_id,
        h.level,
        h.line,
      ]),
    ).toEqual([
      [sections[0]?.id, 1, 3],
      [sections[1]?.id, 2, 7],
      [sections[2]?.id, 2, 11],
      [sections[3]?.id, 1, 13],
    ]);

    // include=document returns the composed document and the hidden heading mapping
    const read = await me.get(`/api/v1/articles/${String(article['id'])}?include=document`);
    expect(read.status).toBe(200);
    const withDocument = read.json<Record<string, any>>();
    conforms('Article', withDocument);
    expect(withDocument['document'].source).toBe(
      source.replace('## Carotenoids\n\n# Calvin', '## Carotenoids\n\n# Calvin'),
    );
    expect(withDocument['document'].headings).toEqual(article['save'].headings);
  });

  it('stores canonical source and AST per section and reports coverage and revisions', async () => {
    const article = await newArticle({
      document: { source: '# One\r\n\r\nFirst paragraph.\r\n' },
    });
    const section = article.sections[0];
    expect(section).toBeDefined();
    const read = await me.get(`/api/v1/sections/${String(section?.id)}`);
    const body = read.json<Record<string, any>>();
    expect(body['body'].source).toBe('First paragraph.');
    expect(body['body'].ast).toEqual({
      type: 'document',
      dialect_version: '1.0',
      profile: 'body',
      children: [{ type: 'paragraph', children: [{ type: 'text', value: 'First paragraph.' }] }],
    });
    expect(body['coverage']).toMatchObject({
      eligible: 1,
      cited: 0,
      state: 'uncited',
      uncited_percent: 100,
    });
  });

  it('reports every validation problem at once with pointers and never echoes values', async () => {
    const response = await me.post('/api/v1/articles', {
      title: '',
      language: 'fr',
      home_folder_id: 'not-a-uuid',
      cross_listing_folder_ids: [folder, folder],
      extra: 1,
      document: { source: 5, unknown: true },
    });
    const problem = problemOf(response, 400, 'invalid_request');
    const paths = (problem.errors ?? []).map((e) => `${e.path}:${e.code}`).sort();
    expect(paths).toEqual(
      [
        '/title:too_short',
        '/language:not_one_of',
        '/home_folder_id:invalid_format',
        '/cross_listing_folder_ids:invalid_format',
        '/extra:unknown_field',
        '/document/source:invalid_type',
        '/document/unknown:unknown_field',
      ].sort(),
    );
    expect(response.text).not.toContain('not-a-uuid');
    const missing = await me.post('/api/v1/articles', {});
    expect(
      problemOf(missing, 400, 'invalid_request')
        .errors?.map((e) => e.path)
        .sort(),
    ).toEqual(['/home_folder_id', '/language', '/title']);
  });

  it('rejects unknown, trashed or non-existing folders as invalid_reference', async () => {
    const trashed = await insertFolder(harness.handle.db, { name: 'Gone', trashed: true });
    const response = await me.post('/api/v1/articles', {
      title: 'X',
      language: 'de',
      home_folder_id: MISSING_ID,
      cross_listing_folder_ids: [trashed],
    });
    const problem = problemOf(response, 400, 'invalid_request');
    expect(problem.errors?.map((e) => [e.path, e.code])).toEqual([
      ['/home_folder_id', 'invalid_reference'],
      ['/cross_listing_folder_ids/0', 'invalid_reference'],
    ]);
  });

  it('reports named, located document-grammar errors', async () => {
    const response = await me.post('/api/v1/articles', {
      title: 'X',
      language: 'en',
      home_folder_id: folder,
      document: { source: 'Intro\n\n## Starts deep\n\n#### Jumps\n\n# ' },
    });
    const problem = problemOf(response, 400, 'invalid_request');
    expect(problem.errors?.map((e) => [e.code, e.rule, e.path])).toEqual([
      ['first_heading_level', 'NDG-E001', '/document/source'],
      ['heading_level_jump', 'NDG-E002', '/document/source'],
      ['empty_heading', 'NDG-E006', '/document/source'],
    ]);
    expect(problem.errors?.[0]?.span).toEqual({
      start: { line: 3, column: 1, offset: 7 },
      end: { line: 3, column: 15, offset: 21 },
    });
  });

  it('reports Markdown errors of a section text with spans relative to the document', async () => {
    const source = '# One\n\nGood text.\n\n# Two\n\nBad <b>html</b> here.';
    const response = await me.post('/api/v1/articles', {
      title: 'X',
      language: 'en',
      home_folder_id: folder,
      document: { source },
    });
    const problem = problemOf(response, 400, 'invalid_request');
    const first = problem.errors?.[0];
    expect(first).toMatchObject({ code: 'raw_html', rule: 'NMD-E005', path: '/document/source' });
    // "<b>" starts at line 7, column 5 of the document: offset of line 7 plus 4
    const offset = source.indexOf('<b>');
    expect(first?.span).toMatchObject({ start: { line: 7, column: 5, offset } });
  });

  it('refuses references to unknown media (invalid_reference) and unusable media (409) and writes nothing', async () => {
    const before = await harness.handle.db
      .selectFrom('article')
      .select((eb) => eb.fn.countAll<string>().as('n'))
      .executeTakeFirstOrThrow();
    const unknown = await me.post('/api/v1/articles', {
      title: 'X',
      language: 'en',
      home_folder_id: folder,
      document: { source: `# One\n\n::image{media=${MISSING_ID} alt="x"}` },
    });
    const unknownProblem = problemOf(unknown, 400, 'invalid_request');
    expect(unknownProblem.errors?.[0]).toMatchObject({
      code: 'invalid_reference',
      rule: 'NMD-E035',
    });

    const pending = await me.post('/api/v1/articles', {
      title: 'X',
      language: 'en',
      home_folder_id: folder,
      document: {
        source: `# One\n\n::image{media=${MEDIA_PENDING} alt="a"}\n\n::image{media=${MEDIA_LIVE} alt="b"}`,
      },
    });
    const conflict = problemOf(pending, 409, 'attachment_unavailable');
    expect(conflict.attachments).toEqual([{ id: MEDIA_PENDING, reason: 'not_published' }]);

    const mismatch = await me.post('/api/v1/articles', {
      title: 'X',
      language: 'en',
      home_folder_id: folder,
      document: { source: `# One\n\n::audio{media=${MEDIA_LIVE} title="t"}` },
    });
    expect(problemOf(mismatch, 400, 'invalid_request').errors?.[0]?.code).toBe(
      'media_kind_mismatch',
    );

    const after = await harness.handle.db
      .selectFrom('article')
      .select((eb) => eb.fn.countAll<string>().as('n'))
      .executeTakeFirstOrThrow();
    expect(after.n).toBe(before.n);
  });

  it('refuses tags and sources, which do not exist before their cards, as invalid_reference', async () => {
    const tag = await me.post('/api/v1/articles', {
      title: 'X',
      language: 'en',
      home_folder_id: folder,
      tag_ids: [MISSING_ID],
    });
    expect(problemOf(tag, 400, 'invalid_request').errors?.[0]).toMatchObject({
      path: '/tag_ids/0',
      code: 'invalid_reference',
    });
    const source = await me.post('/api/v1/articles', {
      title: 'X',
      language: 'en',
      home_folder_id: folder,
      document: { source: `# One\n\nText [S](noetelia:source/${MISSING_ID}).` },
    });
    expect(problemOf(source, 400, 'invalid_request').errors?.[0]?.code).toBe('invalid_reference');
  });

  it('rejects an existing section ID on create and mismatching or repeated section_ids', async () => {
    const response = await me.post('/api/v1/articles', {
      title: 'X',
      language: 'en',
      home_folder_id: folder,
      document: { source: '# A\n\n# B', section_ids: [MISSING_ID, MISSING_ID, null] },
    });
    const problem = problemOf(response, 400, 'invalid_request');
    expect(problem.errors?.map((e) => [e.code, e.path])).toEqual([
      ['section_ids_mismatch', '/document/section_ids'],
      ['duplicate_section_id', '/document/section_ids/1'],
      ['invalid_reference', '/document/section_ids/0'],
      ['invalid_reference', '/document/section_ids/1'],
    ]);
  });

  it('refuses non-JSON bodies with 415', async () => {
    const response = await harness.http('POST', '/api/v1/articles', {
      headers: browserHeaders(owner, { 'content-type': 'text/plain' }),
      rawBody: 'title=x',
    });
    problemOf(response, 415, 'unsupported_media_type');
  });
});

describe('authentication, CSRF, principal type and scopes of every operation', () => {
  let articleId: string;
  let sectionId: string;

  beforeAll(async () => {
    const article = await newArticle({ document: { source: '# Heading\n\nText.' } });
    articleId = article.id;
    sectionId = article.sections[0]?.id ?? '';
  });

  const endpoints = () =>
    [
      { name: 'article.list', method: 'GET', path: '/api/v1/articles' },
      { name: 'article.get', method: 'GET', path: `/api/v1/articles/${articleId}` },
      { name: 'section.list', method: 'GET', path: `/api/v1/articles/${articleId}/sections` },
      { name: 'section.get', method: 'GET', path: `/api/v1/sections/${sectionId}` },
      {
        name: 'article.create',
        method: 'POST',
        path: '/api/v1/articles',
        body: { title: 'T', language: 'en', home_folder_id: folder },
      },
      {
        name: 'section.create',
        method: 'POST',
        path: `/api/v1/articles/${articleId}/sections`,
        body: { title: 'S', body_source: 'x', change_class: 'editorial' },
      },
    ] as const;

  it.each([
    'article.list',
    'article.get',
    'section.list',
    'section.get',
    'article.create',
    'section.create',
  ])('%s: a missing credential is the one uniform 401', async (name) => {
    const endpoint = endpoints().find((e) => e.name === name);
    if (endpoint === undefined) throw new Error('unknown endpoint');
    const response = await harness.http(endpoint.method, endpoint.path, {
      ...('body' in endpoint ? { body: endpoint.body } : {}),
    });
    problemOf(response, 401, 'unauthenticated');
    expect(response.headers['www-authenticate']).toBe('Bearer realm="noetelia"');
  });

  it.each([
    'article.list',
    'article.get',
    'section.list',
    'section.get',
    'article.create',
    'section.create',
  ])(
    '%s: an invalid or unknown bearer token is a 401, and a valid cookie does not rescue it',
    async (name) => {
      const endpoint = endpoints().find((e) => e.name === name);
      if (endpoint === undefined) throw new Error('unknown endpoint');
      for (const authorization of ['Bearer unknown-token', 'Basic dXNlcjpwYXNz']) {
        const response = await harness.http(endpoint.method, endpoint.path, {
          headers: {
            authorization,
            cookie: owner.cookie,
            'x-csrf-token': owner.csrf,
            origin: ORIGIN,
          },
          ...('body' in endpoint ? { body: endpoint.body } : {}),
        });
        problemOf(response, 401, 'unauthenticated');
        expect(response.headers['www-authenticate']).toContain(
          authorization.startsWith('Bearer') ? 'error="invalid_token"' : 'Bearer realm="noetelia"',
        );
      }
    },
  );

  it.each(['article.create', 'section.create'])(
    '%s: a cookie session needs a valid CSRF token and origin (403 csrf_failed)',
    async (name) => {
      const endpoint = endpoints().find((e) => e.name === name);
      if (endpoint === undefined || !('body' in endpoint)) throw new Error('unknown endpoint');
      const variants: Record<string, string>[] = [
        { cookie: owner.cookie, origin: ORIGIN }, // no token
        { cookie: owner.cookie, origin: ORIGIN, 'x-csrf-token': 'x'.repeat(owner.csrf.length) }, // wrong token
        { cookie: owner.cookie, 'x-csrf-token': owner.csrf }, // no origin indicator
        { cookie: owner.cookie, 'x-csrf-token': owner.csrf, origin: 'https://evil.example' },
      ];
      for (const headers of variants) {
        const response = await harness.http('POST', endpoint.path, {
          headers,
          body: endpoint.body,
        });
        problemOf(response, 403, 'csrf_failed');
      }
    },
  );

  it('answers authentication and CSRF before principal, scope, validation or existence', async () => {
    // an unauthenticated request to a missing article is 401, not 404 (no existence oracle)
    problemOf(await harness.http('GET', `/api/v1/articles/${MISSING_ID}`), 401, 'unauthenticated');
    // a device with an invalid body is refused as a principal before the body is read
    const response = await harness.http('POST', '/api/v1/articles', {
      headers: bearer(device.token),
      body: { nonsense: true },
    });
    problemOf(response, 403, 'principal_not_permitted');
    // an agent without write scope is refused before the (missing) article is looked up
    const scoped = await harness.http('POST', `/api/v1/articles/${MISSING_ID}/sections`, {
      headers: bearer(readOnlyAgent.token),
      body: {},
    });
    problemOf(scoped, 403, 'principal_not_permitted');
  });

  it('article.create: devices are not permitted; scopes are an explicit AND-set', async () => {
    const body = { title: 'T', language: 'en', home_folder_id: folder };
    problemOf(
      await harness.http('POST', '/api/v1/articles', { headers: bearer(device.token), body }),
      403,
      'principal_not_permitted',
    );
    for (const client of [readOnlyAgent, writeOnlyAgent]) {
      const response = await harness.http('POST', '/api/v1/articles', {
        headers: bearer(client.token),
        body,
      });
      const problem = problemOf(response, 403, 'insufficient_scope');
      expect(problem.required_scopes).toEqual(['knowledge:write', 'knowledge:read']);
      expect(response.headers['www-authenticate']).toBe(
        'Bearer realm="noetelia", error="insufficient_scope", scope="knowledge:write knowledge:read"',
      );
    }
    const ok = await harness.http('POST', '/api/v1/articles', {
      headers: bearer(agent.token),
      body: { ...body, document: { source: 'Written by the agent.' } },
    });
    expect(ok.status, ok.text).toBe(201);
    const created = ok.json<{ id: string }>();
    // authored revisions identify the acting principal (D-037, D-048)
    const read = await harness.http('GET', `/api/v1/articles/${created.id}`, {
      headers: bearer(agent.token),
    });
    expect(read.json<Record<string, any>>()['latest_revision'].principal).toMatchObject({
      id: agent.caller.principalId,
      type: 'agent',
      display_name: 'Curator',
    });
  });

  it('section.create: only the interactive session is permitted (change-class safeguard, R7)', async () => {
    const response = await harness.http('POST', `/api/v1/articles/${articleId}/sections`, {
      headers: bearer(agent.token),
      body: { title: 'S', body_source: 'x', change_class: 'editorial' },
    });
    problemOf(response, 403, 'principal_not_permitted');
    problemOf(
      await harness.http('POST', `/api/v1/articles/${articleId}/sections`, {
        headers: bearer(device.token),
        body: {},
      }),
      403,
      'principal_not_permitted',
    );
  });

  it('the read operations need knowledge:read, which no other scope implies (R1)', async () => {
    for (const endpoint of endpoints().filter((e) => e.method === 'GET')) {
      const refused = await harness.http('GET', endpoint.path, {
        headers: bearer(writeOnlyAgent.token),
      });
      const problem = problemOf(refused, 403, 'insufficient_scope');
      expect(problem.required_scopes).toEqual(['knowledge:read']);
      for (const allowed of [readOnlyAgent, device]) {
        const ok = await harness.http('GET', endpoint.path, { headers: bearer(allowed.token) });
        expect(ok.status, `${endpoint.name} ${ok.text}`).toBe(200);
      }
    }
  });

  it('404 for missing and trashed resources, with the same answer for both', async () => {
    const article = await newArticle({ document: { source: '# Heading\n\nText.' } });
    const trashedSection = article.sections[0]?.id ?? '';
    await harness.handle.db
      .updateTable('article')
      .set({ trashed_at: new Date('2026-12-09T09:30:00.000Z') })
      .where('id', '=', article.id)
      .execute();
    const missing = [
      `/api/v1/articles/${MISSING_ID}`,
      `/api/v1/articles/${MISSING_ID}/sections`,
      `/api/v1/sections/${MISSING_ID}`,
      `/api/v1/articles/${article.id}`, // trashed
      `/api/v1/articles/${article.id}/sections`,
      `/api/v1/sections/${trashedSection}`, // its article is trashed
    ];
    for (const path of missing) {
      const response = await me.get(path);
      problemOf(response, 404, 'not_found');
    }
    for (const path of [
      `/api/v1/articles/${MISSING_ID}/sections`,
      `/api/v1/articles/${article.id}/sections`,
    ]) {
      const response = await me.post(path, {
        title: 'S',
        body_source: 'x',
        change_class: 'editorial',
      });
      problemOf(response, 404, 'not_found');
    }
    // a malformed ID is a validation error, not a 404
    const malformed = await me.get('/api/v1/articles/not-a-uuid');
    expect(problemOf(malformed, 400, 'invalid_request').errors?.[0]).toMatchObject({
      location: 'path',
      path: '/article_id',
    });
  });
});

describe('article.get', () => {
  it('serves strong ETags and answers a matching If-None-Match with 304 and no body', async () => {
    const article = await newArticle();
    const first = await me.get(`/api/v1/articles/${article.id}`);
    expect(first.status).toBe(200);
    expect(first.headers.etag).toBe(`"${article.revision}"`);
    expect(first.headers['cache-control']).toBe('private, no-cache');
    for (const header of [
      `"${article.revision}"`,
      `W/"${article.revision}"`,
      `"other", "${article.revision}"`,
      '*',
    ]) {
      const cached = await me.get(`/api/v1/articles/${article.id}`, { 'if-none-match': header });
      expect(cached.status).toBe(304);
      expect(cached.text).toBe('');
      expect(cached.headers.etag).toBe(`"${article.revision}"`);
    }
    const stale = await me.get(`/api/v1/articles/${article.id}`, { 'if-none-match': '"other"' });
    expect(stale.status).toBe(200);
  });

  it('rejects unknown query parameters and bad include values', async () => {
    const article = await newArticle();
    const unknown = await me.get(`/api/v1/articles/${article.id}?sort=title`);
    expect(problemOf(unknown, 400, 'invalid_request').errors?.[0]).toMatchObject({
      location: 'query',
      path: '/sort',
      code: 'unknown_parameter',
    });
    const include = await me.get(`/api/v1/articles/${article.id}?include=everything`);
    expect(problemOf(include, 400, 'invalid_request').errors?.[0]?.code).toBe('not_one_of');
    const keyed = await me.get(`/api/v1/articles/${article.id}`, {
      'idempotency-key': 'k'.repeat(20),
    });
    expect(problemOf(keyed, 400, 'invalid_request').errors?.[0]).toMatchObject({
      location: 'header',
      path: '/Idempotency-Key',
      code: 'idempotency_unsupported',
    });
  });

  it('resolves link targets and available media; broken references are stable markers', async () => {
    const target = await newArticle({ title: 'Target', document: { source: '# Part\n\nText.' } });
    const targetSection = target.sections[0]?.id ?? '';
    const holder = await newArticle({
      document: {
        source: [
          `# Links`,
          '',
          `See [the article](noetelia:article/${target.id}) and [the part](noetelia:section/${targetSection}).`,
          '',
          `::image{media=${MEDIA_LIVE} alt="A diagram"}`,
        ].join('\n'),
      },
    });
    const read = (await me.get(`/api/v1/articles/${holder.id}`)).json<Record<string, any>>();
    conforms('Article', read);
    expect(read['included'].link_targets).toEqual([
      { entity_type: 'article', id: target.id, title: 'Target', state: 'live' },
      { entity_type: 'section', id: targetSection, title: 'Part', state: 'live' },
    ]);
    expect(read['included'].media).toEqual([
      expect.objectContaining({
        id: MEDIA_LIVE,
        media_type: 'image/png',
        kind: 'raster',
        byte_size: 1024,
      }),
    ]);

    // the target is trashed and the media withdrawn later: markers, not errors
    await harness.handle.db
      .updateTable('article')
      .set({ trashed_at: new Date('2026-12-09T09:30:00.000Z') })
      .where('id', '=', target.id)
      .execute();
    await insertMedia(harness.handle.db, {
      id: '0193a5c4-7e10-7a3b-8c2d-4f5e6a7b8c10',
      state: 'withdrawn',
    });
    const after = (await me.get(`/api/v1/articles/${holder.id}`)).json<Record<string, any>>();
    expect(after['included'].link_targets.map((t: { state: string }) => t.state)).toEqual([
      'trashed',
      'trashed',
    ]);
  });
});

describe('idempotency of the creating operations (§9)', () => {
  const body = () => ({ title: 'Once', language: 'en', home_folder_id: folder });
  const key = () => `key-${Math.random().toString(36).slice(2)}-${'x'.repeat(16)}`;

  it('replays the recorded outcome for the same key and request, and creates nothing again', async () => {
    const k = key();
    const first = await me.post('/api/v1/articles', body(), { 'idempotency-key': k });
    expect(first.status).toBe(201);
    expect(first.headers['idempotent-replayed']).toBeUndefined();
    const second = await me.post('/api/v1/articles', body(), { 'idempotency-key': k });
    expect(second.status).toBe(201);
    expect(second.headers['idempotent-replayed']).toBe('true');
    expect(second.headers.location).toBe(first.headers.location);
    expect(second.headers.etag).toBe(first.headers.etag);
    expect(second.json()).toEqual(first.json());
    const count = await harness.handle.db
      .selectFrom('article')
      .select((eb) => eb.fn.countAll<string>().as('n'))
      .where('id', '=', first.json<{ id: string }>().id)
      .executeTakeFirstOrThrow();
    expect(count.n).toBe('1');
    const articles = await harness.handle.db
      .selectFrom('article')
      .select('id')
      .where('title', '=', 'Once')
      .execute();
    expect(articles.filter((a) => a.id === first.json<{ id: string }>().id)).toHaveLength(1);
  });

  it('refuses the key with a different request (409) and leaves the key free after a failure', async () => {
    const k = key();
    const failed = await me.post(
      '/api/v1/articles',
      { ...body(), language: 'xx' },
      { 'idempotency-key': k },
    );
    problemOf(failed, 400, 'invalid_request');
    const ok = await me.post('/api/v1/articles', body(), { 'idempotency-key': k }); // only 2xx is recorded
    expect(ok.status).toBe(201);
    const different = await me.post(
      '/api/v1/articles',
      { ...body(), title: 'Other' },
      { 'idempotency-key': k },
    );
    problemOf(different, 409, 'idempotency_key_reused');
    // member order does not matter (RFC 8785)
    const reordered = await me.post(
      '/api/v1/articles',
      { home_folder_id: folder, language: 'en', title: 'Once' },
      { 'idempotency-key': k },
    );
    expect(reordered.headers['idempotent-replayed']).toBe('true');
  });

  it('scopes keys to the principal and the operation', async () => {
    const k = key();
    const asOwnerResponse = await me.post('/api/v1/articles', body(), { 'idempotency-key': k });
    const asAgent = await harness.http('POST', '/api/v1/articles', {
      headers: { ...bearer(agent.token), 'idempotency-key': k },
      body: { ...body(), title: 'By the agent' },
    });
    expect(asOwnerResponse.status).toBe(201);
    expect(asAgent.status, asAgent.text).toBe(201);
    expect(asAgent.headers['idempotent-replayed']).toBeUndefined();
  });

  it('retains a record for 24 hours; from then on the key is free again', async () => {
    const k = key();
    const first = await me.post('/api/v1/articles', body(), { 'idempotency-key': k });
    expect(first.status).toBe(201);
    const age = async (milliseconds: number) =>
      harness.handle.db
        .updateTable('idempotency_record')
        .set({ completed_at: new Date(harness.now().getTime() - milliseconds) })
        .where('key', '=', k)
        .execute();
    await age(86_400_000 - 1000); // one second before the end of the retention period
    const inside = await me.post('/api/v1/articles', body(), { 'idempotency-key': k });
    expect(inside.headers['idempotent-replayed']).toBe('true');
    await age(86_400_000); // exactly at the end of the period
    const other = { ...body(), title: 'After the retention period' };
    const after = await me.post('/api/v1/articles', other, { 'idempotency-key': k });
    expect(after.status, after.text).toBe(201);
    expect(after.headers['idempotent-replayed']).toBeUndefined();
    expect(after.json<{ id: string }>().id).not.toBe(first.json<{ id: string }>().id);
  });

  it('validates the key format', async () => {
    const response = await me.post('/api/v1/articles', body(), { 'idempotency-key': 'short' });
    expect(problemOf(response, 400, 'invalid_request').errors?.[0]).toMatchObject({
      location: 'header',
      path: '/Idempotency-Key',
      code: 'invalid_idempotency_key',
    });
  });

  it('answers 409 idempotency_in_progress with Retry-After while the first request is executing', async () => {
    const k = key();
    const owner0 = await harness.handle.db
      .selectFrom('principal')
      .select('id')
      .where('kind', '=', 'session')
      .executeTakeFirstOrThrow();
    const name = idempotencyLockName({
      principalId: owner0.id,
      operation: 'article.create',
      key: k,
    });
    // Another transaction holds the key's lock, as a request that is still executing does.
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => void (release = resolve));
    let locked: () => void = () => undefined;
    const lockTaken = new Promise<void>((resolve) => void (locked = resolve));
    const holder = harness.handle.pool.connect().then(async (client) => {
      try {
        await client.query('begin');
        await client.query('select pg_advisory_xact_lock(hashtextextended($1, 0))', [name]);
        locked();
        await held;
        await client.query('rollback');
      } finally {
        client.release();
      }
    });
    await lockTaken;
    const response = await me.post('/api/v1/articles', body(), { 'idempotency-key': k });
    release();
    await holder;
    const problem = problemOf(response, 409, 'idempotency_in_progress');
    expect(problem.category).toBe('conflict');
    expect(response.headers['retry-after']).toBe('1');
    // once the first request is gone the key is free
    const retry = await me.post('/api/v1/articles', body(), { 'idempotency-key': k });
    expect(retry.status).toBe(201);
  });
});

describe('article.list', () => {
  let nested: { root: string; child: string; grandchild: string; other: string };

  beforeAll(async () => {
    const root = await insertFolder(harness.handle.db, { name: 'List root' });
    const child = await insertFolder(harness.handle.db, { name: 'List child', parentId: root });
    const grandchild = await insertFolder(harness.handle.db, {
      name: 'List grandchild',
      parentId: child,
    });
    const other = await insertFolder(harness.handle.db, { name: 'List other' });
    nested = { root, child, grandchild, other };
  });

  const create = async (title: string, home: string, extra: Record<string, unknown> = {}) =>
    (await newArticle({ title, home_folder_id: home, ...extra })).id;

  it('pages by keyset in the documented orders, each ending with the ID', async () => {
    const home = await insertFolder(harness.handle.db, { name: 'Paging' });
    const ids = [];
    for (const title of ['Delta', 'alpha', 'Charlie', 'Bravo', 'echo']) {
      ids.push(await create(title, home));
    }
    const walk = async (query: string, limit: number) => {
      const titles: string[] = [];
      let cursor: string | null = null;
      for (let page = 0; page < 10; page += 1) {
        const response: HttpResult = await me.get(
          `/api/v1/articles?folder_id=${home}&limit=${String(limit)}&${query}${cursor === null ? '' : `&cursor=${cursor}`}`,
        );
        expect(response.status, response.text).toBe(200);
        const body = response.json<{ items: { title: string }[]; next_cursor: string | null }>();
        conforms('ArticleSummaryPage', body);
        titles.push(...body.items.map((item) => item.title));
        cursor = body.next_cursor;
        if (cursor === null) break;
      }
      return titles;
    };
    const ascending = await walk('sort=title', 2);
    // the order of the title is the one of the database collation, ending with the ID
    const expected = await harness.handle.db
      .selectFrom('article')
      .select('title')
      .where('home_folder_id', '=', home)
      .orderBy('title')
      .execute();
    expect(ascending).toEqual(expected.map((row) => row.title));
    expect(ascending).toHaveLength(5);
    expect(await walk('sort=-title', 2)).toEqual([...ascending].reverse());
    // newest first by default; every article exactly once
    const newest = await walk('sort=-updated_at', 3);
    expect(newest).toHaveLength(5);
    expect(newest).toEqual(['echo', 'Bravo', 'Charlie', 'alpha', 'Delta']);
    expect(await walk('sort=updated_at', 4)).toEqual([...newest].reverse());
  });

  it('answers an empty library or folder with an empty page, not an error', async () => {
    const empty = await insertFolder(harness.handle.db, { name: 'Empty' });
    const response = await me.get(`/api/v1/articles?folder_id=${empty}`);
    expect(response.status).toBe(200);
    expect(response.json()).toEqual({ items: [], next_cursor: null });
    conforms('ArticleSummaryPage', response.json());
    // unknown tags and unknown folders match nothing
    expect((await me.get(`/api/v1/articles?tag_id=${MISSING_ID}`)).json()).toEqual({
      items: [],
      next_cursor: null,
    });
    expect((await me.get(`/api/v1/articles?folder_id=${MISSING_ID}`)).json()).toEqual({
      items: [],
      next_cursor: null,
    });
  });

  it('filters by folder with descendants, home-only and cross-listings, counting each article once', async () => {
    const inRoot = await create('Homed in root', nested.root);
    const inChild = await create('Homed in child', nested.child);
    const inGrandchild = await create('Homed in grandchild', nested.grandchild);
    const crossed = await create('Cross-listed into child', nested.other, {
      cross_listing_folder_ids: [nested.child, nested.grandchild],
    });
    const titles = async (query: string) => {
      const response = await me.get(`/api/v1/articles?${query}`);
      expect(response.status, response.text).toBe(200);
      const items = response.json<{ items: { id: string; cross_listed?: boolean }[] }>().items;
      return items.map((item) => [item.id, item.cross_listed] as const);
    };
    const all = await titles(`folder_id=${nested.root}`);
    expect(all.map(([id]) => id).sort()).toEqual([crossed, inChild, inGrandchild, inRoot].sort());
    expect(Object.fromEntries(all)).toEqual({
      [inRoot]: false,
      [inChild]: false,
      [inGrandchild]: false,
      [crossed]: true,
    });
    const homeOnly = await titles(`folder_id=${nested.root}&home_only=true`);
    expect(homeOnly.map(([id]) => id).sort()).toEqual([inChild, inGrandchild, inRoot].sort());
    const direct = await titles(`folder_id=${nested.child}&descendants=false`);
    expect(direct.map(([id]) => id).sort()).toEqual([crossed, inChild].sort());
    const directHome = await titles(`folder_id=${nested.child}&descendants=false&home_only=true`);
    expect(directHome.map(([id]) => id)).toEqual([inChild]);
  });

  it('filters by language', async () => {
    const home = await insertFolder(harness.handle.db, { name: 'Languages' });
    const german = await create('Photosynthese', home, { language: 'de' });
    await create('Photosynthesis', home, { language: 'en' });
    const response = await me.get(`/api/v1/articles?folder_id=${home}&language=de`);
    expect(response.json<{ items: { id: string }[] }>().items.map((item) => item.id)).toEqual([
      german,
    ]);
  });

  it('binds a cursor to its filters, sort and principal and rejects tampering', async () => {
    const home = await insertFolder(harness.handle.db, { name: 'Binding' });
    for (const title of ['One', 'Two', 'Three']) await create(title, home);
    const page = (await me.get(`/api/v1/articles?folder_id=${home}&limit=1`)).json<{
      next_cursor: string;
    }>();
    expect(page.next_cursor).toMatch(/^[A-Za-z0-9_-]+$/u);
    const mismatched = await me.get(
      `/api/v1/articles?folder_id=${home}&limit=1&sort=title&cursor=${page.next_cursor}`,
    );
    expect(problemOf(mismatched, 400, 'invalid_request').errors?.[0]).toMatchObject({
      location: 'query',
      path: '/cursor',
      code: 'cursor_parameter_mismatch',
    });
    const tampered = `${page.next_cursor.slice(0, -2)}AA`;
    const bad = await me.get(`/api/v1/articles?folder_id=${home}&limit=1&cursor=${tampered}`);
    expect(problemOf(bad, 400, 'invalid_request').errors?.[0]?.code).toBe('invalid_cursor');
    const foreign = await harness.http(
      'GET',
      `/api/v1/articles?folder_id=${home}&limit=1&cursor=${page.next_cursor}`,
      {
        headers: bearer(agent.token),
      },
    );
    expect(problemOf(foreign, 400, 'invalid_request').errors?.[0]?.code).toBe(
      'cursor_parameter_mismatch',
    );
    expect(
      problemOf(await me.get('/api/v1/articles?cursor=abc'), 400, 'invalid_request').errors?.[0]
        ?.code,
    ).toBe('invalid_cursor');
  });

  it('validates every parameter and reports all problems at once', async () => {
    const response = await me.get(
      '/api/v1/articles?limit=0&limit=1&sort=random&language=fr&descendants=yes&folder_id=1&bogus=1&tag_id=x',
    );
    const problem = problemOf(response, 400, 'invalid_request');
    expect(problem.errors?.map((e) => `${e.path}:${e.code}`).sort()).toEqual(
      [
        '/limit:duplicate_parameter',
        '/sort:not_one_of',
        '/language:not_one_of',
        '/descendants:invalid_format',
        '/folder_id:invalid_format',
        '/bogus:unknown_parameter',
        '/tag_id:invalid_format',
      ].sort(),
    );
    for (const limit of ['0', '201', '-1', '01', '1.5', 'x']) {
      expect((await me.get(`/api/v1/articles?limit=${limit}`)).status, limit).toBe(400);
    }
    expect((await me.get('/api/v1/articles?limit=200')).status).toBe(200);
  });

  it('excludes trashed articles', async () => {
    const home = await insertFolder(harness.handle.db, { name: 'Trash filter' });
    const kept = await create('Kept', home);
    const gone = await create('Gone', home);
    await harness.handle.db
      .updateTable('article')
      .set({ trashed_at: new Date('2026-12-09T09:30:00.000Z') })
      .where('id', '=', gone)
      .execute();
    const response = await me.get(`/api/v1/articles?folder_id=${home}`);
    expect(response.json<{ items: { id: string }[] }>().items.map((i) => i.id)).toEqual([kept]);
  });
});

describe('sections: create, read and list', () => {
  it('creates sections at positions and under parents; every write changes the article token', async () => {
    const article = await newArticle({ document: { source: '# A\n\nText A.\n\n# B\n\nText B.' } });
    const [a, b] = article.sections;
    expect([a?.position, b?.position]).toEqual([0, 1]);

    const created = await me.post(`/api/v1/articles/${article.id}/sections`, {
      title: 'Inserted first',
      body_source: 'Inserted text.',
      position: 0,
      change_class: 'editorial',
    });
    expect(created.status, created.text).toBe(201);
    const section = created.json<Record<string, any>>();
    conforms('Section', section);
    expect(created.headers.location).toBe(`/api/v1/sections/${String(section['id'])}`);
    expect(created.headers.etag).toBe(`"${String(section['revision'])}"`);
    expect(section['position']).toBe(0);
    expect(section['depth']).toBe(1);
    expect(section['affected_articles']).toEqual([
      {
        article_id: article.id,
        revision: expect.any(String),
        previous_revision: article.revision,
      },
    ]);
    const newToken = (section['affected_articles'] as { revision: string }[])[0]?.revision;
    expect(newToken).not.toBe(article.revision);
    const reread = await me.get(`/api/v1/articles/${article.id}`);
    expect(reread.headers.etag).toBe(`"${String(newToken)}"`);
    // the older siblings moved down; their IDs did not change
    const sections = reread.json<{ sections: { id: string; position: number; title: string }[] }>()
      .sections;
    expect(sections.map((s) => [s.title, s.position])).toEqual([
      ['Inserted first', 0],
      ['A', 1],
      ['B', 2],
    ]);
    expect(sections.map((s) => s.id).slice(1)).toEqual([a?.id, b?.id]);

    const nested = await me.post(`/api/v1/articles/${article.id}/sections`, {
      title: 'Under B',
      summary_source: 'Short summary.',
      body_source: 'Nested.',
      parent_id: b?.id,
      language: 'de',
      change_class: 'refined',
      reason: 'Added the detail.',
    });
    expect(nested.status, nested.text).toBe(201);
    const nestedBody = nested.json<Record<string, any>>();
    conforms('Section', nestedBody);
    expect(nestedBody).toMatchObject({ depth: 2, parent_id: b?.id, position: 0, language: 'de' });
    expect(nestedBody['summary'].source).toBe('Short summary.');
    expect(nestedBody['affected_articles'][0].previous_revision).toBe(newToken);

    // the manifest revision of the article and the section revision were written
    const revisions = await harness.handle.db
      .selectFrom('revision')
      .select(['entity_type', 'number', 'change_class', 'reason'])
      .where((eb) =>
        eb.or([eb('entity_id', '=', article.id), eb('entity_id', '=', String(nestedBody['id']))]),
      )
      .orderBy('entity_type')
      .orderBy('number')
      .execute();
    expect(revisions).toEqual([
      { entity_type: 'article', number: 1, change_class: 'editorial', reason: null },
      { entity_type: 'article', number: 2, change_class: 'editorial', reason: null },
      { entity_type: 'article', number: 3, change_class: 'refined', reason: 'Added the detail.' },
      { entity_type: 'section', number: 1, change_class: 'refined', reason: 'Added the detail.' },
    ]);
  });

  it('enforces the change-class rules of D-051 and the placement rules', async () => {
    const article = await newArticle({ document: { source: '# A\n\nText.' } });
    const other = await newArticle({ document: { source: '# Elsewhere\n\nText.' } });
    const post = (body: Record<string, unknown>) =>
      me.post(`/api/v1/articles/${article.id}/sections`, {
        title: 'S',
        body_source: 'x',
        change_class: 'editorial',
        ...body,
      });

    expect(
      problemOf(await post({ change_class: 'superseded', reason: 'r' }), 400, 'invalid_request')
        .errors?.[0],
    ).toMatchObject({
      path: '/change_class',
      code: 'change_class_not_applicable',
    });
    expect(
      problemOf(await post({ change_class: 'refined' }), 400, 'invalid_request').errors?.[0],
    ).toMatchObject({
      path: '/reason',
      code: 'required',
    });
    expect(
      problemOf(await post({ parent_id: other.sections[0]?.id }), 400, 'invalid_request')
        .errors?.[0],
    ).toMatchObject({ path: '/parent_id', code: 'invalid_reference' });
    expect(
      problemOf(await post({ position: 5 }), 400, 'invalid_request').errors?.[0],
    ).toMatchObject({
      path: '/position',
      code: 'out_of_range',
    });
    expect(problemOf(await post({ title: ' ' }), 400, 'invalid_request').errors?.[0]?.code).toBe(
      'too_short',
    );
    const unknown = await post({ body: 'x' });
    expect(problemOf(unknown, 400, 'invalid_request').errors?.[0]?.code).toBe('unknown_field');
    // nothing was written by any refusal
    const after = (await me.get(`/api/v1/articles/${article.id}`)).json<{ sections: unknown[] }>();
    expect(after.sections).toHaveLength(1);
  });

  it('limits the nesting to the six heading levels the document view maps to', async () => {
    const article = await newArticle({
      document: { source: ['# 1', '## 2', '### 3', '#### 4', '##### 5', '###### 6'].join('\n\n') },
    });
    const deepest = article.sections[5];
    expect(deepest?.depth).toBe(6);
    const response = await me.post(`/api/v1/articles/${article.id}/sections`, {
      title: 'Too deep',
      body_source: 'x',
      parent_id: deepest?.id,
      change_class: 'editorial',
    });
    expect(problemOf(response, 400, 'invalid_request').errors?.[0]).toMatchObject({
      path: '/parent_id',
      code: 'domain_rule',
    });
  });

  it('keeps the references of the text it saves in one transaction and refuses unusable media', async () => {
    const article = await newArticle();
    const refused = await me.post(`/api/v1/articles/${article.id}/sections`, {
      title: 'With media',
      body_source: `::image{media=${MEDIA_PENDING} alt="a"}\n\n::audio{media=${MEDIA_AUDIO} title="t"}`,
      change_class: 'editorial',
    });
    expect(problemOf(refused, 409, 'attachment_unavailable').attachments).toEqual([
      { id: MEDIA_PENDING, reason: 'not_published' },
    ]);
    const read = await me.get(`/api/v1/articles/${article.id}`);
    expect(read.headers.etag).toBe(`"${article.revision}"`); // nothing changed, not even the token
    expect(read.json<{ sections: unknown[] }>().sections).toEqual([]);
  });

  it('reads and lists sections depth-first with keyset paging', async () => {
    const article = await newArticle({
      document: { source: '# A\n\n## A1\n\n## A2\n\n### A2a\n\n# B\n\n## B1' },
    });
    const response = await me.get(`/api/v1/articles/${article.id}/sections?limit=3`);
    expect(response.status).toBe(200);
    const first = response.json<{ items: { title: string }[]; next_cursor: string | null }>();
    conforms('SectionPage', first);
    expect(first.items.map((s) => s.title)).toEqual(['A', 'A1', 'A2']);
    const second = (
      await me.get(
        `/api/v1/articles/${article.id}/sections?limit=3&cursor=${String(first.next_cursor)}`,
      )
    ).json<{
      items: { title: string; depth: number }[];
      next_cursor: string | null;
    }>();
    expect(second.items.map((s) => [s.title, s.depth])).toEqual([
      ['A2a', 3],
      ['B', 1],
      ['B1', 2],
    ]);
    expect(second.next_cursor).toBeNull();
    const mismatch = await me.get(
      `/api/v1/articles/${(await newArticle()).id}/sections?limit=3&cursor=${String(first.next_cursor)}`,
    );
    expect(problemOf(mismatch, 400, 'invalid_request').errors?.[0]?.code).toBe(
      'cursor_parameter_mismatch',
    );

    const one = await me.get(`/api/v1/sections/${article.sections[2]?.id ?? ''}`);
    expect(one.status).toBe(200);
    conforms('Section', one.json());
    expect(one.json<{ title: string; depth: number }>()).toMatchObject({ title: 'A2', depth: 2 });
    const notModified = await me.get(`/api/v1/sections/${article.sections[2]?.id ?? ''}`, {
      'if-none-match': String(one.headers.etag),
    });
    expect(notModified.status).toBe(304);
  });

  it('creating a section is idempotent per key and the replay carries the original answer', async () => {
    const article = await newArticle();
    const k = `section-${Math.random().toString(36).slice(2)}-${'z'.repeat(16)}`;
    const body = { title: 'Once', body_source: 'x', change_class: 'editorial' };
    const first = await me.post(`/api/v1/articles/${article.id}/sections`, body, {
      'idempotency-key': k,
    });
    const replay = await me.post(`/api/v1/articles/${article.id}/sections`, body, {
      'idempotency-key': k,
    });
    expect(first.status).toBe(201);
    expect(replay.headers['idempotent-replayed']).toBe('true');
    expect(replay.json()).toEqual(first.json());
    const sections = (await me.get(`/api/v1/articles/${article.id}/sections`)).json<{
      items: unknown[];
    }>();
    expect(sections.items).toHaveLength(1);
    // a missing article is 404 before the key is looked at
    problemOf(
      await me.post(`/api/v1/articles/${MISSING_ID}/sections`, body, { 'idempotency-key': k }),
      404,
      'not_found',
    );
  });
});

describe('audit of content writes (D-048)', () => {
  it('records article and section creation with principal and revision, never content or a failed write', async () => {
    const before = await harness.handle.db
      .selectFrom('audit_log')
      .select((eb) => eb.fn.countAll<string>().as('n'))
      .where('action', 'in', ['article.created', 'section.created'])
      .executeTakeFirstOrThrow();
    const created = await newArticle({
      title: 'Audited secret title',
      document: { source: '# One\n\nSecret body text.' },
    });
    const added = await me.post(`/api/v1/articles/${created.id}/sections`, {
      title: 'Added',
      body_source: 'Also secret.',
      change_class: 'refined',
      reason: 'because',
    });
    expect(added.status, added.text).toBe(201);
    // refused writes leave no entry
    await me.post('/api/v1/articles', { title: '' });
    const entries = await harness.handle.db
      .selectFrom('audit_log')
      .selectAll()
      .where('action', 'in', ['article.created', 'section.created'])
      .where('entity_id', 'in', [created.id, added.json<{ id: string }>().id])
      .orderBy('occurred_at')
      .orderBy('id')
      .execute();
    expect(entries.map((e) => [e.action, e.entity_type, e.entity_id])).toEqual([
      ['article.created', 'article', created.id],
      ['section.created', 'section', added.json<{ id: string }>().id],
    ]);
    const sessionPrincipal = await harness.handle.db
      .selectFrom('principal')
      .select('id')
      .where('kind', '=', 'session')
      .executeTakeFirstOrThrow();
    for (const entry of entries) {
      expect(entry.principal_id).toBe(sessionPrincipal.id);
      expect(entry.revision_id).not.toBeNull();
    }
    expect(entries.map((e) => e.metadata)).toEqual([{ sections: 1 }, { change_class: 'refined' }]);
    expect(JSON.stringify(entries)).not.toMatch(/secret/iu);
    const after = await harness.handle.db
      .selectFrom('audit_log')
      .select((eb) => eb.fn.countAll<string>().as('n'))
      .where('action', 'in', ['article.created', 'section.created'])
      .executeTakeFirstOrThrow();
    expect(Number(after.n) - Number(before.n)).toBe(2);
    // the revision the entry points at is the one the write created
    const revision = await harness.handle.db
      .selectFrom('revision')
      .select(['entity_type', 'entity_id'])
      .where('id', '=', entries[0]?.revision_id ?? '')
      .executeTakeFirstOrThrow();
    expect(revision).toEqual({ entity_type: 'article', entity_id: created.id });
  });
});
