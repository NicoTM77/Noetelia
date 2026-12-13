/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-assignment -- parsed JSON response bodies are checked against the contract schemas and then read untyped */
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  createOpenApiValidators,
  loadOpenApi,
  type OpenApiValidators,
} from '../../../../packages/contract-tests/src/openapi-files.ts';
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
import { cite, citeId, claimId, claimSpan, MISSING_ID } from '../test/provenance-support.ts';

/**
 * Conformance of `source.list|get|create` and `claim.list|get` against the merged REST contract
 * (docs/API_SPECIFICATION.md §14; spec/openapi/v1.yaml), end to end on a real PostgreSQL:
 * authentication, CSRF, principal type, scope, 404, validation, idempotency, pagination, ETags and
 * the response schemas of the contract itself (card v0.2-5).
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

const MEDIA_LIVE = '0193a5c4-7e10-7a3b-8c2d-4f5e6a7b8d01';
const MEDIA_PENDING = '0193a5c4-7e10-7a3b-8c2d-4f5e6a7b8d02';
const MEDIA_PDF = '0193a5c4-7e10-7a3b-8c2d-4f5e6a7b8d03';

beforeAll(async () => {
  harness = await startHarness({ bearer: registry.resolver });
  owner = await provisionOwner(harness);
  me = asOwner(harness, owner);
  validators = createOpenApiValidators(loadOpenApi());
  folder = await insertFolder(harness.handle.db, { name: 'Sources' });
  agent = await insertClient(harness, 'agent', AGENT_PRESET, 'Curator');
  readOnlyAgent = await insertClient(harness, 'agent', ['knowledge:read']);
  writeOnlyAgent = await insertClient(harness, 'agent', ['knowledge:write']);
  device = await insertClient(harness, 'device', DEVICE_PRESET);
  for (const client of [agent, readOnlyAgent, writeOnlyAgent, device]) {
    registry.add(client as Parameters<typeof registry.add>[0]);
  }
  await insertMedia(harness.handle.db, { id: MEDIA_LIVE, mediaType: 'image/png' });
  await insertMedia(harness.handle.db, { id: MEDIA_PENDING, state: 'pending', mediaType: null });
  await insertMedia(harness.handle.db, { id: MEDIA_PDF, mediaType: 'application/pdf' });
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
  errors?: { location: string; path: string; code: string; details?: Record<string, any> }[];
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

const csl = (title: string, extra: Record<string, unknown> = {}) => ({ title, ...extra });

async function newSource(
  body: Record<string, unknown> = {},
  headers: Record<string, string> = {},
): Promise<Record<string, any>> {
  const response = await me.post(
    '/api/v1/sources',
    { type: 'book', csl: csl('A Book'), ...body },
    headers,
  );
  expect(response.status, response.text).toBe(201);
  return response.json<Record<string, any>>();
}

async function newArticle(document: string) {
  const response = await me.post('/api/v1/articles', {
    title: 'Claims',
    language: 'en',
    home_folder_id: folder,
    document: { source: document },
  });
  expect(response.status, response.text).toBe(201);
  return response.json<{ id: string; sections: { id: string; title: string }[] }>();
}

describe('source.create', () => {
  it('creates a source: 201 with Location, ETag and a contract-conformant body derived from the CSL', async () => {
    const response = await me.post('/api/v1/sources', {
      type: 'scientific_paper',
      csl: {
        id: 'ext-1',
        type: 'article-journal',
        title: '  Light Harvesting  ',
        author: [{ family: 'Blankenship', given: 'Robert' }, { literal: 'The Consortium' }],
        issued: { 'date-parts': [[2014, 3, 9]] },
        URL: 'https://example.org/paper',
        DOI: '10.1000/example',
        language: 'en-US',
        'container-title': 'Journal of Examples',
      },
      notes: 'Read in 2026.',
    });
    expect(response.status, response.text).toBe(201);
    const body = response.json<Record<string, any>>();
    conforms('Source', body);
    expect(response.headers.location).toBe(`/api/v1/sources/${String(body['id'])}`);
    expect(response.headers.etag).toBe(`"${String(body['revision'])}"`);
    expect(body).toMatchObject({
      type: 'scientific_paper',
      title: 'Light Harvesting',
      authors: ['Robert Blankenship', 'The Consortium'],
      year: 2014,
      url: 'https://example.org/paper',
      language: 'en-US',
      tags: [],
      notes: 'Read in 2026.',
      private_copy_media_id: null,
      citation_count: 0,
      claim_count: 0,
    });
    // the CSL is stored as supplied, including variables the server does not interpret
    expect(body['csl']['container-title']).toBe('Journal of Examples');
    expect(body['csl'].DOI).toBe('10.1000/example');

    // its first revision is a full snapshot that conforms to the contract and names the principal
    const revision = await harness.handle.db
      .selectFrom('revision')
      .selectAll()
      .where('entity_type', '=', 'source')
      .where('entity_id', '=', body['id'])
      .executeTakeFirstOrThrow();
    expect(revision.id).toBe(body['revision']);
    expect(revision.number).toBe(1);
    expect(revision.change_class).toBe('editorial');
    expect(revision.principal_id).toBe(
      (
        await harness.handle.db
          .selectFrom('principal')
          .select('id')
          .where('kind', '=', 'session')
          .executeTakeFirstOrThrow()
      ).id,
    );
    conforms('SourceSnapshot', revision.snapshot);
    expect(revision.snapshot).toMatchObject({
      entity_type: 'source',
      type: 'scientific_paper',
      notes: 'Read in 2026.',
      private_copy_media_id: null,
    });

    // an audit entry names the acting principal and the revision, and holds no content
    const audit = await harness.handle.db
      .selectFrom('audit_log')
      .selectAll()
      .where('action', '=', 'source.created')
      .where('entity_id', '=', body['id'])
      .executeTakeFirstOrThrow();
    expect(audit).toMatchObject({
      entity_type: 'source',
      revision_id: body['revision'],
      metadata: { source_type: 'scientific_paper' },
    });
    expect(JSON.stringify(audit.metadata)).not.toContain('Light Harvesting');
  });

  it('lets an agent with write and read scope create a source and records it as the author', async () => {
    const response = await harness.http('POST', '/api/v1/sources', {
      headers: bearer(agent.token),
      body: { type: 'web_page', csl: csl('Agent page') },
    });
    expect(response.status, response.text).toBe(201);
    const created = response.json<{ id: string }>();
    const revision = await harness.handle.db
      .selectFrom('revision')
      .select('principal_id')
      .where('entity_id', '=', created.id)
      .executeTakeFirstOrThrow();
    expect(revision.principal_id).toBe(agent.caller.principalId);
  });

  it('never fetches the URL or the DOI of a source (no outbound request, no link preview)', async () => {
    const connections: string[] = [];
    const listener = createServer((request, response) => {
      connections.push(`${request.method ?? '?'} ${request.url ?? '?'}`);
      response.end('x');
    });
    await new Promise<void>((resolve) => listener.listen(0, '127.0.0.1', resolve));
    const { port } = listener.address() as AddressInfo;
    const fetched: unknown[] = [];
    const realFetch = globalThis.fetch;
    globalThis.fetch = (...args: unknown[]) => {
      fetched.push(args);
      return Promise.reject(new Error('no outbound fetch allowed'));
    };
    try {
      const body = await newSource({
        type: 'online_video',
        csl: csl('Local only', {
          URL: `http://127.0.0.1:${String(port)}/watch?v=1`,
          DOI: '10.1000/never-resolved',
        }),
      });
      await me.get(`/api/v1/sources/${String(body['id'])}`);
      await me.get('/api/v1/sources');
      // every response is JSON data: no rendered HTML, no preview member
      expect(body['url']).toBe(`http://127.0.0.1:${String(port)}/watch?v=1`);
      expect(Object.keys(body)).not.toContain('preview');
    } finally {
      globalThis.fetch = realFetch;
      await new Promise((resolve) => listener.close(resolve));
    }
    expect(connections).toEqual([]);
    expect(fetched).toEqual([]);
  });

  it.each([
    ['no title', { type: 'book', csl: {} }, [['/csl/title', 'required']]],
    ['a blank title', { type: 'book', csl: { title: '   ' } }, [['/csl/title', 'too_short']]],
    [
      'a javascript: URL',
      { type: 'web_page', csl: { title: 'x', URL: 'javascript:alert(1)' } },
      [['/csl/URL', 'invalid_format']],
    ],
    [
      'a data: URL',
      { type: 'web_page', csl: { title: 'x', URL: 'data:text/html,<b>x</b>' } },
      [['/csl/URL', 'invalid_format']],
    ],
    [
      'a URL with credentials',
      { type: 'web_page', csl: { title: 'x', URL: 'https://user:secret@example.org/' } },
      [['/csl/URL', 'invalid_format']],
    ],
    [
      'a relative URL',
      { type: 'web_page', csl: { title: 'x', URL: '/relative' } },
      [['/csl/URL', 'invalid_format']],
    ],
    [
      'a control character in the title',
      { type: 'book', csl: { title: 'bad\u0007title' } },
      [['/csl/title', 'invalid_format']],
    ],
    [
      'a line break in the title',
      { type: 'book', csl: { title: 'two\nlines' } },
      [['/csl/title', 'invalid_format']],
    ],
    [
      'authors that are not names',
      { type: 'book', csl: { title: 'x', author: [{}, 'Plain'] } },
      [
        ['/csl/author/0', 'required'],
        ['/csl/author/1', 'invalid_type'],
      ],
    ],
    [
      'a date part out of range',
      { type: 'book', csl: { title: 'x', issued: { 'date-parts': [[2020, 13]] } } },
      [['/csl/issued/date-parts/0/1', 'out_of_range']],
    ],
    [
      'a language that is no tag',
      { type: 'book', csl: { title: 'x', language: 'not a tag' } },
      [['/csl/language', 'invalid_format']],
    ],
    ['a CSL that is not an object', { type: 'book', csl: ['title'] }, [['/csl', 'invalid_type']]],
    ['a type outside the set', { type: 'podcast', csl: { title: 'x' } }, [['/type', 'not_one_of']]],
    [
      'unknown members and a missing type and csl',
      { extra: true },
      [
        ['/extra', 'unknown_field'],
        ['/type', 'required'],
        ['/csl', 'required'],
      ],
    ],
    [
      'a "given family" name over 200 characters',
      {
        type: 'book',
        csl: { title: 'x', author: [{ given: 'G'.repeat(150), family: 'F'.repeat(150) }] },
      },
      [['/csl/author/0', 'too_long']],
    ],
    [
      'notes that are too long',
      { type: 'book', csl: { title: 'x' }, notes: 'n'.repeat(4001) },
      [['/notes', 'too_long']],
    ],
    [
      'an ID that is not a UUID for the private copy',
      { type: 'book', csl: { title: 'x' }, private_copy_media_id: 'nope' },
      [['/private_copy_media_id', 'invalid_format']],
    ],
  ])(
    'reports %s as a located validation error and writes nothing',
    async (_name, body, expected) => {
      const before = await harness.handle.db
        .selectFrom('source')
        .select((eb) => eb.fn.countAll<string>().as('n'))
        .executeTakeFirstOrThrow();
      const problem = problemOf(await me.post('/api/v1/sources', body), 400, 'invalid_request');
      expect(problem.errors?.map((e) => [e.path, e.code]).sort()).toEqual([...expected].sort());
      for (const item of problem.errors ?? []) expect(item.location).toBe('body');
      const after = await harness.handle.db
        .selectFrom('source')
        .select((eb) => eb.fn.countAll<string>().as('n'))
        .executeTakeFirstOrThrow();
      expect(after.n).toBe(before.n);
      // the offending values are never echoed back
      expect(JSON.stringify(problem)).not.toContain('secret');
      expect(JSON.stringify(problem)).not.toContain('alert(1)');
    },
  );

  it('bounds the CSL: size, depth and number of members', async () => {
    const deep: Record<string, unknown> = { title: 'x' };
    let at = deep;
    for (let level = 0; level < 12; level += 1) {
      const next: Record<string, unknown> = {};
      at['nested'] = next;
      at = next;
    }
    problemOf(
      await me.post('/api/v1/sources', { type: 'book', csl: deep }),
      400,
      'invalid_request',
    );
    const many = Object.fromEntries(
      Array.from({ length: 2100 }, (_value, index) => [`k${String(index)}`, index]),
    );
    expect(
      problemOf(
        await me.post('/api/v1/sources', { type: 'book', csl: { title: 'x', ...many } }),
        400,
        'invalid_request',
      ).errors?.[0]?.code,
    ).toBe('too_long');
    const huge = { title: 'x', abstract: 'a'.repeat(9000), note: 'b'.repeat(9000) };
    const blocks = Array.from({ length: 6 }, (_value, index) => [`b${String(index)}`, huge]);
    expect(
      problemOf(
        await me.post('/api/v1/sources', {
          type: 'book',
          csl: { title: 'x', ...Object.fromEntries(blocks) },
        }),
        400,
        'invalid_request',
      ).errors?.[0]?.code,
    ).toBe('too_long');
    const accepted = await newSource({ csl: csl('ok', { abstract: 'a'.repeat(9999) }) });
    expect(accepted['id']).toBeDefined();
    // a name of exactly 200 characters derived from two parts is read back within the contract
    const long = await newSource({
      csl: csl('Long name', { author: [{ given: 'G'.repeat(100), family: 'F'.repeat(99) }] }),
    });
    expect(long['authors'][0]).toHaveLength(200);
    const got = await me.get(`/api/v1/sources/${String(long['id'])}`);
    expect(got.status, got.text).toBe(200);
    conforms('Source', got.json());
  });

  it('refuses tags until the tag card exists (invalid_reference)', async () => {
    const problem = problemOf(
      await me.post('/api/v1/sources', { type: 'book', csl: csl('x'), tag_ids: [MISSING_ID] }),
      400,
      'invalid_request',
    );
    expect(problem.errors).toMatchObject([{ path: '/tag_ids/0', code: 'invalid_reference' }]);
  });

  it('records the private copy as a media reference of the source revision, and refuses unusable media', async () => {
    const unknown = await me.post('/api/v1/sources', {
      type: 'book',
      csl: csl('x'),
      private_copy_media_id: MISSING_ID,
    });
    expect(problemOf(unknown, 400, 'invalid_request').errors).toMatchObject([
      { path: '/private_copy_media_id', code: 'invalid_reference' },
    ]);
    const pending = await me.post('/api/v1/sources', {
      type: 'book',
      csl: csl('x'),
      private_copy_media_id: MEDIA_PENDING,
    });
    const refused = problemOf(pending, 409, 'attachment_unavailable');
    expect(refused.attachments).toEqual([{ id: MEDIA_PENDING, reason: 'not_published' }]);

    const body = await newSource({ csl: csl('With a copy'), private_copy_media_id: MEDIA_PDF });
    expect(body['private_copy_media_id']).toBe(MEDIA_PDF);
    const references = await harness.handle.db
      .selectFrom('media_reference')
      .selectAll()
      .where('owner_id', '=', body['id'])
      .execute();
    expect(references).toEqual([
      {
        media_id: MEDIA_PDF,
        owner_type: 'source',
        owner_id: body['id'],
        revision_id: body['revision'],
      },
    ]);
    const media = await harness.handle.db
      .selectFrom('media')
      .select('unreferenced_since')
      .where('id', '=', MEDIA_PDF)
      .executeTakeFirstOrThrow();
    expect(media.unreferenced_since).toBeNull();
  });

  it('supports the Idempotency-Key of a creating operation (§9)', async () => {
    const key = 'source-key-0123456789';
    const body = { type: 'book', csl: csl('Idempotent') };
    const first = await me.post('/api/v1/sources', body, { 'idempotency-key': key });
    expect(first.status, first.text).toBe(201);
    const second = await me.post('/api/v1/sources', body, { 'idempotency-key': key });
    expect(second.status).toBe(201);
    expect(second.headers['idempotent-replayed']).toBe('true');
    expect(second.json<{ id: string }>().id).toBe(first.json<{ id: string }>().id);
    expect(second.headers.location).toBe(first.headers.location);
    const different = await me.post(
      '/api/v1/sources',
      { type: 'book', csl: csl('Other') },
      { 'idempotency-key': key },
    );
    problemOf(different, 409, 'idempotency_key_reused');
    const count = await harness.handle.db
      .selectFrom('source')
      .select((eb) => eb.fn.countAll<string>().as('n'))
      .where('title', '=', 'Idempotent')
      .executeTakeFirstOrThrow();
    expect(count.n).toBe('1');
    const unsupported = await me.get('/api/v1/sources', { 'idempotency-key': key });
    expect(problemOf(unsupported, 400, 'invalid_request').errors?.[0]?.code).toBe(
      'idempotency_unsupported',
    );
  });

  it('refuses non-JSON bodies with 415', async () => {
    const response = await harness.http('POST', '/api/v1/sources', {
      headers: browserHeaders(owner, { 'content-type': 'text/plain' }),
      rawBody: 'title=x',
    });
    problemOf(response, 415, 'unsupported_media_type');
  });
});

describe('source.get', () => {
  it('returns the source with its ETag, answers 304 for a matching If-None-Match and counts its usage', async () => {
    const source = await newSource({ csl: csl('Counted') });
    const article = await newArticle(
      `# One\n\n${claimSpan(claimId(1), `Claim.${cite({ id: citeId(1), sources: [source['id']] })}${cite({ id: citeId(2), sources: [source['id']] })}`)}\n\nPlain.${cite({ id: citeId(3), sources: [source['id']] })}`,
    );
    const response = await me.get(`/api/v1/sources/${String(source['id'])}`);
    expect(response.status, response.text).toBe(200);
    const body = response.json<Record<string, any>>();
    conforms('Source', body);
    // two citations of one claim and one section citation: three citations, one claim
    expect(body).toMatchObject({ citation_count: 3, claim_count: 1, title: 'Counted' });
    expect(response.headers.etag).toBe(`"${String(source['revision'])}"`);
    expect(response.headers['cache-control']).toBe('private, no-cache');

    const notModified = await me.get(`/api/v1/sources/${String(source['id'])}`, {
      'if-none-match': `"${String(source['revision'])}"`,
    });
    expect(notModified.status).toBe(304);
    expect(notModified.text).toBe('');
    const modified = await me.get(`/api/v1/sources/${String(source['id'])}`, {
      'if-none-match': '"other"',
    });
    expect(modified.status).toBe(200);

    // usage ignores citations of a trashed article
    await harness.handle.db
      .updateTable('article')
      .set({ trashed_at: harness.now() })
      .where('id', '=', article.id)
      .execute();
    const afterTrash = (await me.get(`/api/v1/sources/${String(source['id'])}`)).json<
      Record<string, any>
    >();
    expect(afterTrash).toMatchObject({ citation_count: 0, claim_count: 0 });
  });

  it('answers 404 for a missing and a trashed source, and 400 for a malformed ID', async () => {
    const source = await newSource({ csl: csl('Trashed soon') });
    await harness.handle.db
      .updateTable('source')
      .set({ trashed_at: harness.now() })
      .where('id', '=', source['id'])
      .execute();
    for (const id of [MISSING_ID, String(source['id'])]) {
      problemOf(await me.get(`/api/v1/sources/${id}`), 404, 'not_found');
    }
    const malformed = problemOf(await me.get('/api/v1/sources/not-a-uuid'), 400, 'invalid_request');
    expect(malformed.errors?.[0]).toMatchObject({ location: 'path', path: '/source_id' });
    problemOf(await me.get(`/api/v1/sources/${MISSING_ID}?x=1`), 400, 'invalid_request');
  });
});

describe('source.list', () => {
  let ids: Record<string, string>;

  beforeAll(async () => {
    // an isolated set: every title starts with "ZL " so other tests cannot interfere
    const specs: [string, string, Record<string, unknown>][] = [
      ['alpha', 'book', csl('ZL alpha Atlas', { author: [{ family: 'Zimmer', given: 'Ann' }] })],
      ['bravo', 'web_page', csl('ZL Bravo guide', { author: [{ literal: '100% Honest_Inc' }] })],
      ['charlie', 'book', csl('ZL charlie notes', { author: [{ family: 'Young', given: 'Yan' }] })],
      ['delta', 'online_video', csl('ZL Delta talk')],
      ['echo', 'book', csl('ZL echo 50% off_sale')],
    ];
    ids = {};
    for (const [name, type, body] of specs) {
      harness.advance(1000);
      ids[name] = String((await newSource({ type, csl: body }))['id']);
    }
  });

  const titles = (page: { items: { title: string }[] }): string[] =>
    page.items.map((item) => item.title);

  it('lists summaries in case-insensitive title order and conforms to the page schema', async () => {
    const response = await me.get('/api/v1/sources?q=ZL');
    expect(response.status, response.text).toBe(200);
    const page = response.json<{ items: { title: string }[]; next_cursor: string | null }>();
    conforms('SourceSummaryPage', page);
    expect(titles(page)).toEqual([
      'ZL alpha Atlas',
      'ZL Bravo guide',
      'ZL charlie notes',
      'ZL Delta talk',
      'ZL echo 50% off_sale',
    ]);
    expect(page.next_cursor).toBeNull();
    expect(Object.keys(page.items[0] ?? {})).not.toContain('csl'); // summaries only
    expect(response.headers['cache-control']).toBe('private, no-cache');
  });

  it('pages by cursor without gaps or repeats in every sort order', async () => {
    for (const sort of ['title', '-title', '-updated_at']) {
      const seen: string[] = [];
      let cursor: string | null = null;
      for (let guard = 0; guard < 10; guard += 1) {
        const response = await me.get(
          `/api/v1/sources?q=ZL&limit=2&sort=${sort}${cursor === null ? '' : `&cursor=${cursor}`}`,
        );
        expect(response.status, response.text).toBe(200);
        const page = response.json<{ items: { title: string }[]; next_cursor: string | null }>();
        seen.push(...titles(page));
        cursor = page.next_cursor;
        if (cursor === null) break;
      }
      const expected = {
        title: [
          'ZL alpha Atlas',
          'ZL Bravo guide',
          'ZL charlie notes',
          'ZL Delta talk',
          'ZL echo 50% off_sale',
        ],
        '-title': [
          'ZL echo 50% off_sale',
          'ZL Delta talk',
          'ZL charlie notes',
          'ZL Bravo guide',
          'ZL alpha Atlas',
        ],
        // created one second apart, so the most recently updated is `echo`
        '-updated_at': [
          'ZL echo 50% off_sale',
          'ZL Delta talk',
          'ZL charlie notes',
          'ZL Bravo guide',
          'ZL alpha Atlas',
        ],
      }[sort];
      expect(seen, sort).toEqual(expected);
    }
  });

  it('filters by a case-insensitive substring of the title or an author, matching % and _ literally', async () => {
    const q = async (text: string) =>
      titles((await me.get(`/api/v1/sources?q=${encodeURIComponent(text)}`)).json());
    expect(await q('bravo')).toEqual(['ZL Bravo guide']);
    expect(await q('zimmer')).toEqual(['ZL alpha Atlas']);
    expect(await q('ann')).toContain('ZL alpha Atlas');
    expect(await q('100% honest_inc')).toEqual(['ZL Bravo guide']);
    // `%` and `_` are not wildcards: "50%" matches only the title that contains it
    expect(await q('50%')).toEqual(['ZL echo 50% off_sale']);
    expect(await q('off_sale')).toEqual(['ZL echo 50% off_sale']);
    expect(await q('off.sale')).toEqual([]);
    // a wildcard would let `5%off` match "50% off" and `o_f_sale` match "off_sale"
    expect(await q('5%off')).toEqual([]);
    expect(await q('o_f_sale')).toEqual([]);
    expect(await q('\\')).toEqual([]);
    expect(await q("' or 1=1 --")).toEqual([]);
  });

  it('filters by one or several types and matches nothing for tags (no tag exists yet)', async () => {
    const t = async (query: string) =>
      titles((await me.get(`/api/v1/sources?q=ZL&${query}`)).json());
    expect(await t('type=web_page')).toEqual(['ZL Bravo guide']);
    expect(await t('type=web_page&type=online_video')).toEqual(['ZL Bravo guide', 'ZL Delta talk']);
    expect(await t(`tag_id=${MISSING_ID}`)).toEqual([]);
    const empty = await me.get(`/api/v1/sources?q=nothing-matches-this&tag_id=${MISSING_ID}`);
    expect(empty.json()).toEqual({ items: [], next_cursor: null });
  });

  it('reports invalid parameters at once, and binds a cursor to its filters and sort', async () => {
    const problem = problemOf(
      await me.get('/api/v1/sources?limit=0&sort=author&type=podcast&q=&unknown=1&tag_id=x'),
      400,
      'invalid_request',
    );
    expect(problem.errors?.map((e) => `${e.location}:${e.path}:${e.code}`).sort()).toEqual(
      [
        'query:/limit:out_of_range',
        'query:/sort:not_one_of',
        'query:/type:not_one_of',
        'query:/q:invalid_format',
        'query:/unknown:unknown_parameter',
        'query:/tag_id:invalid_format',
      ].sort(),
    );
    const page = (await me.get('/api/v1/sources?q=ZL&limit=1')).json<{ next_cursor: string }>();
    const mismatch = await me.get(
      `/api/v1/sources?q=ZL&limit=1&sort=-title&cursor=${page.next_cursor}`,
    );
    expect(problemOf(mismatch, 400, 'invalid_request').errors?.[0]?.code).toBe(
      'cursor_parameter_mismatch',
    );
    const tampered = await me.get(
      `/api/v1/sources?q=ZL&limit=1&cursor=${page.next_cursor.slice(0, -2)}AA`,
    );
    expect(problemOf(tampered, 400, 'invalid_request').errors?.[0]?.code).toBe('invalid_cursor');
  });

  it('does not list a trashed source', async () => {
    harness.advance(1000);
    const gone = await newSource({ csl: csl('ZL gone soon') });
    expect(titles((await me.get('/api/v1/sources?q=gone%20soon')).json())).toEqual([
      'ZL gone soon',
    ]);
    await harness.handle.db
      .updateTable('source')
      .set({ trashed_at: harness.now() })
      .where('id', '=', gone['id'])
      .execute();
    expect(titles((await me.get('/api/v1/sources?q=gone%20soon')).json())).toEqual([]);
  });
});

describe('claim.list and claim.get', () => {
  let alpha: string;
  let beta: string;
  let article: { id: string; sections: { id: string; title: string }[] };
  let other: { id: string; sections: { id: string }[] };

  beforeAll(async () => {
    alpha = String((await newSource({ csl: csl('Claim source alpha') }))['id']);
    beta = String((await newSource({ csl: csl('Claim source beta') }))['id']);
    // depth-first section order: One, One.1 (nested), Two; the claims are written out of order
    article = await newArticle(
      [
        '# One',
        '',
        `${claimSpan(claimId(202), 'Second claim of One.')} ${claimSpan(claimId(201), `First claim of One.${cite({ id: citeId(201), sources: [alpha] })}`)}`,
        '',
        '## One point one',
        '',
        claimSpan(claimId(203), `Nested claim.${cite({ id: citeId(203), sources: [beta] })}`),
        '',
        '# Two',
        '',
        claimSpan(claimId(204), 'Claim of Two.'),
      ].join('\n'),
    );
    other = await newArticle(`# Other\n\n${claimSpan(claimId(205), 'Claim of another article.')}`);
  });

  const idsOf = (page: { items: { id: string }[] }): string[] => page.items.map((c) => c.id);

  it('lists the claims of an article in section order, then body position, then ID', async () => {
    const response = await me.get(`/api/v1/claims?article_id=${article.id}`);
    expect(response.status, response.text).toBe(200);
    const page = response.json<{ items: { id: string }[]; next_cursor: string | null }>();
    conforms('ClaimPage', page);
    // body position decides within a section: 202 stands first in the text, 201 second
    expect(idsOf(page)).toEqual([claimId(202), claimId(201), claimId(203), claimId(204)]);
    expect(page.next_cursor).toBeNull();
  });

  it('pages without gaps or repeats and keeps the order across articles', async () => {
    const all: string[] = [];
    let cursor: string | null = null;
    for (let guard = 0; guard < 50; guard += 1) {
      const response = await me.get(
        `/api/v1/claims?limit=2${cursor === null ? '' : `&cursor=${cursor}`}`,
      );
      expect(response.status, response.text).toBe(200);
      const page = response.json<{ items: { id: string }[]; next_cursor: string | null }>();
      all.push(...idsOf(page));
      cursor = page.next_cursor;
      if (cursor === null) break;
    }
    const ours = all.filter((id) => [201, 202, 203, 204, 205].some((n) => id === claimId(n)));
    // articles in creation order (UUIDv7), each in section order
    expect(ours).toEqual([claimId(202), claimId(201), claimId(203), claimId(204), claimId(205)]);
    expect(new Set(all).size).toBe(all.length);
  });

  it('filters by section and by cited source, and binds the cursor to the filters', async () => {
    const nested = article.sections.find((s) => s.title === 'One point one');
    const bySection = await me.get(`/api/v1/claims?section_id=${String(nested?.id)}`);
    expect(idsOf(bySection.json())).toEqual([claimId(203)]);
    const bySource = await me.get(`/api/v1/claims?source_id=${alpha}`);
    expect(idsOf(bySource.json())).toEqual([claimId(201)]);
    expect(idsOf((await me.get(`/api/v1/claims?source_id=${beta}`)).json())).toEqual([
      claimId(203),
    ]);
    // a section of another article, a missing article or section: an empty page, not an error
    for (const query of [
      `article_id=${other.id}&section_id=${String(nested?.id)}`,
      `section_id=${MISSING_ID}`,
      `article_id=${MISSING_ID}`,
      `source_id=${MISSING_ID}`,
    ]) {
      expect((await me.get(`/api/v1/claims?${query}`)).json()).toEqual({
        items: [],
        next_cursor: null,
      });
    }
    const page = (await me.get(`/api/v1/claims?article_id=${article.id}&limit=1`)).json<{
      next_cursor: string;
    }>();
    const mismatch = await me.get(
      `/api/v1/claims?article_id=${other.id}&limit=1&cursor=${page.next_cursor}`,
    );
    expect(problemOf(mismatch, 400, 'invalid_request').errors?.[0]?.code).toBe(
      'cursor_parameter_mismatch',
    );
    const invalid = problemOf(
      await me.get('/api/v1/claims?article_id=x&limit=999&sort=title'),
      400,
      'invalid_request',
    );
    expect(invalid.errors?.map((e) => e.path).sort()).toEqual(['/article_id', '/limit', '/sort']);
  });

  it('returns one claim with its ETag, 304 for a matching If-None-Match and 404 once its article is trashed', async () => {
    const response = await me.get(`/api/v1/claims/${claimId(201)}`);
    expect(response.status, response.text).toBe(200);
    const claim = response.json<Record<string, any>>();
    conforms('Claim', claim);
    expect(claim).toMatchObject({
      id: claimId(201),
      article_id: article.id,
      text: 'First claim of One.',
      disputed: false,
    });
    expect(response.headers['cache-control']).toBe('private, no-cache');
    const notModified = await me.get(`/api/v1/claims/${claimId(201)}`, {
      'if-none-match': String(response.headers.etag),
    });
    expect(notModified.status).toBe(304);

    await harness.handle.db
      .updateTable('article')
      .set({ trashed_at: harness.now() })
      .where('id', '=', other.id)
      .execute();
    problemOf(await me.get(`/api/v1/claims/${claimId(205)}`), 404, 'not_found');
    expect(idsOf((await me.get('/api/v1/claims?limit=200')).json())).not.toContain(claimId(205));
    problemOf(await me.get(`/api/v1/claims/${MISSING_ID}`), 404, 'not_found');
    problemOf(await me.get('/api/v1/claims/not-a-uuid'), 400, 'invalid_request');
  });

  it('gives plain text, never markup, for a claim written with formatting', async () => {
    await newArticle(
      `# Formatting\n\n${claimSpan(claimId(210), 'It is **very** `plain` and [linked](https://example.org/).')}`,
    );
    const claim = (await me.get(`/api/v1/claims/${claimId(210)}`)).json<{ text: string }>();
    expect(claim.text).toBe('It is very plain and linked.');
  });
});

describe('article reads include the cited sources (UN-READ-06)', () => {
  it('returns the summaries of the cited sources and resolves source links, without HTML', async () => {
    const cited = await newSource({
      csl: csl('Cited source', { author: [{ family: 'Doe', given: 'J' }] }),
    });
    const linked = await newSource({ csl: csl('Linked source') });
    const article = await newArticle(
      `# Included\n\nText.${cite({ id: citeId(301), sources: [cited['id']] })} See [the source](noetelia:source/${String(linked['id'])}).`,
    );
    const response = await me.get(`/api/v1/articles/${article.id}`);
    expect(response.status, response.text).toBe(200);
    const body = response.json<Record<string, any>>();
    conforms('Article', body);
    expect(body['included'].sources).toHaveLength(1);
    expect(body['included'].sources[0]).toMatchObject({
      id: cited['id'],
      title: 'Cited source',
      authors: ['J Doe'],
      revision: cited['revision'],
    });
    expect(body['included'].link_targets).toContainEqual({
      entity_type: 'source',
      id: linked['id'],
      title: 'Linked source',
      state: 'live',
    });
    expect(response.text).not.toMatch(/<(a|b|i|em|strong|p|span|div)[ >]/u);
  });
});

describe('authentication, CSRF, principal type and scopes of every operation', () => {
  let sourceId: string;

  beforeAll(async () => {
    sourceId = String((await newSource({ csl: csl('Guarded') }))['id']);
  });

  const endpoints = () =>
    [
      { name: 'source.list', method: 'GET', path: '/api/v1/sources' },
      { name: 'source.get', method: 'GET', path: `/api/v1/sources/${sourceId}` },
      { name: 'claim.list', method: 'GET', path: '/api/v1/claims' },
      { name: 'claim.get', method: 'GET', path: `/api/v1/claims/${claimId(201)}` },
      {
        name: 'source.create',
        method: 'POST',
        path: '/api/v1/sources',
        body: { type: 'book', csl: { title: 'T' } },
      },
    ] as const;
  const names = ['source.list', 'source.get', 'claim.list', 'claim.get', 'source.create'];

  it.each(names)('%s: a missing credential is the one uniform 401', async (name) => {
    const endpoint = endpoints().find((e) => e.name === name);
    if (endpoint === undefined) throw new Error('unknown endpoint');
    const response = await harness.http(endpoint.method, endpoint.path, {
      ...('body' in endpoint ? { body: endpoint.body } : {}),
    });
    problemOf(response, 401, 'unauthenticated');
    expect(response.headers['www-authenticate']).toBe('Bearer realm="noetelia"');
  });

  it.each(names)(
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

  it('source.create: a cookie session needs a valid CSRF token and origin (403 csrf_failed)', async () => {
    const variants: Record<string, string>[] = [
      { cookie: owner.cookie, origin: ORIGIN }, // no token
      { cookie: owner.cookie, origin: ORIGIN, 'x-csrf-token': 'x'.repeat(owner.csrf.length) }, // wrong token
      { cookie: owner.cookie, 'x-csrf-token': owner.csrf }, // no origin indicator
      { cookie: owner.cookie, 'x-csrf-token': owner.csrf, origin: 'https://evil.example' },
    ];
    for (const headers of variants) {
      const before = await harness.handle.db
        .selectFrom('source')
        .select((eb) => eb.fn.countAll<string>().as('n'))
        .executeTakeFirstOrThrow();
      problemOf(
        await harness.http('POST', '/api/v1/sources', {
          headers,
          body: { type: 'book', csl: { title: 'CSRF' } },
        }),
        403,
        'csrf_failed',
      );
      const after = await harness.handle.db
        .selectFrom('source')
        .select((eb) => eb.fn.countAll<string>().as('n'))
        .executeTakeFirstOrThrow();
      expect(after.n).toBe(before.n);
    }
  });

  it('answers authentication and CSRF before principal, scope, validation or existence', async () => {
    problemOf(await harness.http('GET', `/api/v1/sources/${MISSING_ID}`), 401, 'unauthenticated');
    problemOf(await harness.http('GET', `/api/v1/claims/${MISSING_ID}`), 401, 'unauthenticated');
    // a device with an invalid body is refused as a principal before the body is read
    const refused = await harness.http('POST', '/api/v1/sources', {
      headers: bearer(device.token),
      body: { nonsense: true },
    });
    problemOf(refused, 403, 'principal_not_permitted');
    // an agent without read scope is refused on a missing resource before it is looked up
    problemOf(
      await harness.http('GET', `/api/v1/sources/${MISSING_ID}`, {
        headers: bearer(writeOnlyAgent.token),
      }),
      403,
      'insufficient_scope',
    );
    problemOf(
      await harness.http('GET', `/api/v1/claims/${MISSING_ID}`, {
        headers: bearer(writeOnlyAgent.token),
      }),
      403,
      'insufficient_scope',
    );
  });

  it('source.create: devices are not permitted; scopes are an explicit AND-set', async () => {
    const body = { type: 'book', csl: { title: 'Scoped' } };
    problemOf(
      await harness.http('POST', '/api/v1/sources', { headers: bearer(device.token), body }),
      403,
      'principal_not_permitted',
    );
    for (const client of [readOnlyAgent, writeOnlyAgent]) {
      const response = await harness.http('POST', '/api/v1/sources', {
        headers: bearer(client.token),
        body,
      });
      const problem = problemOf(response, 403, 'insufficient_scope');
      expect(problem.required_scopes).toEqual(['knowledge:write', 'knowledge:read']);
      expect(response.headers['www-authenticate']).toBe(
        'Bearer realm="noetelia", error="insufficient_scope", scope="knowledge:write knowledge:read"',
      );
    }
    const ok = await harness.http('POST', '/api/v1/sources', {
      headers: bearer(agent.token),
      body,
    });
    expect(ok.status, ok.text).toBe(201);
  });

  it('the read operations need knowledge:read, which no other scope implies (R1), and serve devices and agents', async () => {
    for (const endpoint of endpoints().filter((e) => e.method === 'GET')) {
      const refused = await harness.http('GET', endpoint.path, {
        headers: bearer(writeOnlyAgent.token),
      });
      const problem = problemOf(refused, 403, 'insufficient_scope');
      expect(problem.required_scopes).toEqual(['knowledge:read']);
      for (const allowed of [readOnlyAgent, device, agent]) {
        const ok = await harness.http('GET', endpoint.path, { headers: bearer(allowed.token) });
        expect(ok.status, `${endpoint.name} ${ok.text}`).toBe(200);
      }
    }
  });

  it('claims have no write operations: the methods are not routed', async () => {
    for (const [method, path] of [
      ['POST', '/api/v1/claims'],
      ['PATCH', `/api/v1/claims/${claimId(201)}`],
      ['DELETE', `/api/v1/claims/${claimId(201)}`],
      ['PUT', `/api/v1/claims/${claimId(201)}`],
    ] as const) {
      const response = await harness.http(method, path, {
        headers: {
          ...browserHeaders(owner),
          // a PATCH body is a merge patch; the unrouted claim path answers before any handler
          ...(method === 'PATCH' ? { 'content-type': 'application/merge-patch+json' } : {}),
        },
        body: {},
      });
      expect([404, 405], `${method} ${path} → ${String(response.status)}`).toContain(
        response.status,
      );
    }
  });

  it('404 for missing and trashed resources, with the same answer for both', async () => {
    const trashedSource = String((await newSource({ csl: csl('Gone') }))['id']);
    await harness.handle.db
      .updateTable('source')
      .set({ trashed_at: harness.now() })
      .where('id', '=', trashedSource)
      .execute();
    for (const path of [
      `/api/v1/sources/${MISSING_ID}`,
      `/api/v1/sources/${trashedSource}`,
      `/api/v1/claims/${MISSING_ID}`,
    ]) {
      const response = await me.get(path);
      const problem = problemOf(response, 404, 'not_found');
      expect(JSON.stringify(problem)).not.toContain(trashedSource);
    }
  });
});
