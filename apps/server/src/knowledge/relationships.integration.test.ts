/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-unsafe-return, @typescript-eslint/restrict-template-expressions -- parsed JSON response bodies are checked against the contract schemas and then read untyped */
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
import { ApiError } from '../http/problem.ts';
import {
  citeId,
  claimId,
  claimSpan,
  cite,
  createSourceVia,
  prepareBody,
} from '../test/provenance-support.ts';
import { saveSectionChange } from './save.ts';

/**
 * Conformance of `relationship.list|get|create` against the merged REST contract
 * (docs/API_SPECIFICATION.md §14; spec/openapi/v1.yaml): the typed edges between articles,
 * sections and claims, their invalid and missing ends, uniqueness, acyclicity of essential
 * prerequisites, `specializes` and `part_of` (D-031), the disputed state of a claim (D-079) and
 * the order of authentication, authorization and validation, on a real PostgreSQL.
 */

let s: Suite;
let folder: string;
let sourceId: string;

beforeAll(async () => {
  s = await startSuite();
  folder = await insertFolder(s.harness.handle.db, { name: 'Linked' });
  sourceId = (await createSourceVia(s.me, { title: 'A source' })).id;
});

afterAll(async () => {
  await s.close();
});

interface Created {
  id: string;
  sections: { id: string }[];
}

let counter = 100;
const next = (): number => (counter += 1);

async function article(title = `Article ${String(next())}`, source?: string): Promise<Created> {
  const response = await s.me.post('/api/v1/articles', {
    title,
    language: 'en',
    home_folder_id: folder,
    ...(source === undefined ? {} : { document: { source } }),
  });
  expect(response.status, response.text).toBe(201);
  return response.json<Created>();
}

/** An article with one section that holds a claim; returns the three IDs. */
async function withClaim(citation?: string) {
  const claim = claimId(next());
  const made = await article(
    undefined,
    `# Heading\n\n${claimSpan(claim, `Statement ${claim}.${citation === undefined ? '' : cite({ id: citation, sources: [sourceId] })}`)}`,
  );
  return { article: made.id, section: made.sections[0]?.id ?? '', claim };
}

const end = (entityType: string, id: string) => ({ entity_type: entityType, id });

async function link(
  type: string,
  source: { entity_type: string; id: string },
  target: { entity_type: string; id: string },
  extra: Record<string, unknown> = {},
  headers: Record<string, string> = {},
) {
  return s.me.post('/api/v1/relationships', { type, source, target, ...extra }, headers);
}

async function linked(
  type: string,
  source: { entity_type: string; id: string },
  target: { entity_type: string; id: string },
  extra: Record<string, unknown> = {},
) {
  const response = await link(type, source, target, extra);
  expect(response.status, response.text).toBe(201);
  return response.json<any>();
}

const art = (id: string) => end('article', id);

describe('relationship.create', () => {
  it('creates an edge: 201 with Location, ETag and a contract-conformant body with live ends', async () => {
    const [a, b] = [await article('Calculus'), await article('Analysis')];
    const response = await link('prerequisite_of', art(a.id), art(b.id), {
      strength: 'essential',
      note: 'Limits first.',
    });
    expect(response.status, response.text).toBe(201);
    const body = response.json<any>();
    s.conforms('Relationship', body);
    expect(response.headers.location).toBe(`/api/v1/relationships/${body.id}`);
    expect(response.headers.etag).toBe(`"${body.revision}"`);
    expect(body).toMatchObject({
      type: 'prerequisite_of',
      strength: 'essential',
      note: 'Limits first.',
      citation_id: null,
      source: { entity_type: 'article', id: a.id, title: 'Calculus', state: 'live' },
      target: { entity_type: 'article', id: b.id, title: 'Analysis', state: 'live' },
      created_by: { type: 'session', display_name: 'Owner' },
    });
  });

  it('accepts every core type between articles, and sections, and claims for disputes and supports', async () => {
    const [a, b] = [await article(), await article('Two', '# S1\n\nText.\n\n# S2\n\nText.')];
    const [s1, s2] = [b.sections[0]?.id ?? '', b.sections[1]?.id ?? ''];
    const plain = [
      'follow_up',
      'related',
      'specializes',
      'part_of',
      'example_of',
      'contrasts_with',
      'references',
    ];
    for (const type of plain) {
      s.conforms('Relationship', await linked(type, art(a.id), art(b.id)));
      s.conforms('Relationship', await linked(type, end('section', s1), end('section', s2)));
    }
    s.conforms(
      'Relationship',
      await linked('prerequisite_of', art(a.id), art(b.id), { strength: 'helpful' }),
    );
    // between an article and a section too: the ends need not have the same type
    s.conforms('Relationship', await linked('references', art(a.id), end('section', s1)));
    const [one, two] = [await withClaim(), await withClaim()];
    for (const type of ['disputes', 'supports']) {
      const edge = await linked(type, end('claim', one.claim), end('claim', two.claim));
      s.conforms('Relationship', edge);
      expect(edge.source).toMatchObject({ entity_type: 'claim', id: one.claim, state: 'live' });
      expect(edge.source.title).toContain('Statement');
    }
  });

  it('records the citation and the acting agent; the audit entry holds identifiers only', async () => {
    const citation = citeId(next());
    const [a, claimed] = [await article(), await withClaim(citation)];
    const response = await s.as(s.agent, 'POST', '/api/v1/relationships', {
      type: 'references',
      source: art(a.id),
      target: art(claimed.article),
      note: 'Secret note text',
      citation_id: citation,
    });
    expect(response.status, response.text).toBe(201);
    const body = response.json<any>();
    s.conforms('Relationship', body);
    expect(body).toMatchObject({
      citation_id: citation,
      created_by: { type: 'agent', display_name: 'Curator' },
    });
    const entry = await s.harness.handle.db
      .selectFrom('audit_log')
      .selectAll()
      .where('entity_id', '=', body.id)
      .executeTakeFirstOrThrow();
    expect(entry).toMatchObject({
      action: 'relationship.created',
      principal_id: s.agent.caller.principalId,
      entity_type: 'relationship',
    });
    expect(JSON.stringify(entry)).not.toContain('Secret note text');
  });

  it('refuses a self-loop, a missing or foreign strength and a claim outside disputes and supports', async () => {
    const [a, b] = [await article(), await article()];
    const self = s.problemOf(await link('related', art(a.id), art(a.id)), 400, 'invalid_request');
    expect(self.errors?.[0]).toMatchObject({ path: '/target/id', code: 'self_relationship' });

    const noStrength = s.problemOf(
      await link('prerequisite_of', art(a.id), art(b.id)),
      400,
      'invalid_request',
    );
    expect(noStrength.errors?.[0]).toMatchObject({ path: '/strength', code: 'domain_rule' });
    const foreign = s.problemOf(
      await link('follow_up', art(a.id), art(b.id), { strength: 'helpful' }),
      400,
      'invalid_request',
    );
    expect(foreign.errors?.[0]).toMatchObject({ path: '/strength', code: 'domain_rule' });

    const claim = await withClaim();
    const claimInRelated = s.problemOf(
      await link('related', end('claim', claim.claim), art(a.id)),
      400,
      'invalid_request',
    );
    expect(claimInRelated.errors?.[0]).toMatchObject({
      path: '/source/entity_type',
      code: 'invalid_endpoint_type',
    });
    // disputes and supports link claims: an article is not a valid end, each end is reported
    const articleDispute = s.problemOf(
      await link('disputes', art(a.id), art(b.id)),
      400,
      'invalid_request',
    );
    expect((articleDispute.errors ?? []).map((e) => `${e.path}:${e.code}`)).toEqual([
      '/source/entity_type:invalid_endpoint_type',
      '/target/entity_type:invalid_endpoint_type',
    ]);
    const mixed = s.problemOf(
      await link('supports', end('claim', claim.claim), art(b.id)),
      400,
      'invalid_request',
    );
    expect(mixed.errors?.map((e) => e.path)).toEqual(['/target/entity_type']);
    // the same claim cannot dispute itself
    s.problemOf(
      await link('disputes', end('claim', claim.claim), end('claim', claim.claim)),
      400,
      'invalid_request',
    );
  });

  it('reports every shape problem at once and never echoes values', async () => {
    const response = await s.me.post('/api/v1/relationships', {
      type: 'friend_of',
      source: { entity_type: 'folder', id: 'x', extra: 1 },
      target: 5,
      strength: 'maybe',
      note: 'n'.repeat(1001),
      citation_id: 'x',
      extra: 1,
    });
    const problem = s.problemOf(response, 400, 'invalid_request');
    expect((problem.errors ?? []).map((e) => `${e.path}:${e.code}`).sort()).toEqual([
      '/citation_id:invalid_format',
      '/extra:unknown_field',
      '/note:too_long',
      '/source/entity_type:not_one_of',
      '/source/extra:unknown_field',
      '/source/id:invalid_format',
      '/strength:not_one_of',
      '/target:invalid_type',
      '/type:not_one_of',
    ]);
    expect(response.text).not.toContain('friend_of');
    s.problemOf(await s.me.post('/api/v1/relationships', {}), 400, 'invalid_request');
    s.problemOf(await s.me.post('/api/v1/relationships', []), 400, 'invalid_request');
  });

  it('answers a missing, trashed or purged end with invalid_reference and writes nothing', async () => {
    const [a, b] = [await article(), await article('Gone', '# S\n\nText.')];
    const db = s.harness.handle.db;
    const trashedSection = b.sections[0]?.id ?? '';
    const claim = await withClaim();
    const other = await withClaim();
    const before = (await s.me.get('/api/v1/relationships?limit=200')).json<{ items: unknown[] }>()
      .items.length;

    const missing = s.problemOf(
      await link('related', art(MISSING_ID), art(a.id)),
      400,
      'invalid_request',
    );
    expect(missing.errors?.map((e) => `${e.path}:${e.code}`)).toEqual([
      '/source/id:invalid_reference',
    ]);
    const both = s.problemOf(
      await link('related', end('section', MISSING_ID), art(MISSING_ID)),
      400,
      'invalid_request',
    );
    expect(both.errors?.map((e) => e.path)).toEqual(['/source/id', '/target/id']);

    const stamp = new Date('2026-12-09T09:30:00.000Z');
    await db.updateTable('article').set({ trashed_at: stamp }).where('id', '=', b.id).execute();
    // an article, a section of a trashed article and a claim of a trashed article are not live
    for (const target of [art(b.id), end('section', trashedSection)]) {
      const problem = s.problemOf(await link('related', art(a.id), target), 400, 'invalid_request');
      expect(problem.errors?.[0]).toMatchObject({ path: '/target/id', code: 'invalid_reference' });
    }
    await db
      .updateTable('article')
      .set({ trashed_at: stamp })
      .where('id', '=', claim.article)
      .execute();
    s.problemOf(
      await link('supports', end('claim', claim.claim), end('claim', other.claim)),
      400,
      'invalid_request',
    );
    // a trashed section of a live article
    const live = await article('Live', '# S\n\nText.');
    await db
      .updateTable('section')
      .set({ trashed_at: stamp })
      .where('id', '=', live.sections[0]?.id ?? '')
      .execute();
    s.problemOf(
      await link('related', art(a.id), end('section', live.sections[0]?.id ?? '')),
      400,
      'invalid_request',
    );
    // an unknown or foreign citation
    const citation = s.problemOf(
      await link('related', art(a.id), art(live.id), { citation_id: MISSING_ID }),
      400,
      'invalid_request',
    );
    expect(citation.errors?.[0]).toMatchObject({ path: '/citation_id', code: 'invalid_reference' });
    expect(
      (await s.me.get('/api/v1/relationships?limit=200')).json<{ items: unknown[] }>().items.length,
    ).toBe(before);
  });

  it('refuses a duplicate edge (relationship_exists); the reverse of a directed type is another edge', async () => {
    const [a, b] = [await article(), await article()];
    const first = await linked('follow_up', art(a.id), art(b.id));
    const dup = s.problemOf(await link('follow_up', art(a.id), art(b.id)), 409, 'state_conflict');
    expect(dup.errors?.[0]).toMatchObject({
      code: 'relationship_exists',
      details: { relationship_id: first.id },
    });
    // directed: the reverse and other types are different edges
    await linked('follow_up', art(b.id), art(a.id));
    await linked('references', art(a.id), art(b.id));
    // symmetric: related and contrasts_with read the same in both directions
    await linked('related', art(a.id), art(b.id));
    s.problemOf(await link('related', art(b.id), art(a.id)), 409, 'state_conflict');
    await linked('contrasts_with', art(b.id), art(a.id));
    s.problemOf(await link('contrasts_with', art(a.id), art(b.id)), 409, 'state_conflict');
  });

  it('keeps the essential prerequisites acyclic and names the cycle and an alternative (D-031)', async () => {
    const [a, b, c, d] = [await article(), await article(), await article(), await article()];
    await linked('prerequisite_of', art(a.id), art(b.id), { strength: 'essential' });
    await linked('prerequisite_of', art(b.id), art(c.id), { strength: 'essential' });
    const closing = s.problemOf(
      await link('prerequisite_of', art(c.id), art(a.id), { strength: 'essential' }),
      409,
      'state_conflict',
    );
    expect(closing.errors?.[0]).toMatchObject({
      location: 'body',
      path: '/target/id',
      code: 'would_create_cycle',
      details: { cycle: [c.id, a.id, b.id, c.id], suggested_type: 'related' },
    });
    // a direct two-cycle
    const two = s.problemOf(
      await link('prerequisite_of', art(b.id), art(a.id), { strength: 'essential' }),
      409,
      'state_conflict',
    );
    expect(two.errors?.[0]?.details).toMatchObject({ cycle: [b.id, a.id, b.id] });
    // helpful prerequisites may form cycles; they are not part of the essential graph
    await linked('prerequisite_of', art(c.id), art(a.id), { strength: 'helpful' });
    await linked('prerequisite_of', art(a.id), art(c.id), { strength: 'helpful' });
    await linked('prerequisite_of', art(c.id), art(b.id), { strength: 'helpful' });
    // a helpful edge does not count towards the essential cycle either
    await linked('prerequisite_of', art(c.id), art(d.id), { strength: 'essential' });
    s.problemOf(
      await link('prerequisite_of', art(d.id), art(a.id), { strength: 'essential' }),
      409,
      'state_conflict',
    );
    // the graphs of different types are independent
    await linked('specializes', art(c.id), art(a.id));
    await linked('part_of', art(c.id), art(a.id));
    // nothing was written by the refusals: a -> b (essential), c -> a and a -> c (helpful)
    expect(
      (
        await s.me.get(`/api/v1/relationships?entity_id=${a.id}&type=prerequisite_of&limit=200`)
      ).json<{ items: unknown[] }>().items,
    ).toHaveLength(3);
  });

  it('keeps specializes and part_of acyclic, also over longer chains, and ignores containment', async () => {
    const chain = [
      await article(),
      await article(),
      await article(),
      await article(),
      await article(),
    ];
    for (const type of ['specializes', 'part_of']) {
      for (let i = 0; i < chain.length - 1; i += 1) {
        await linked(type, art(chain[i]?.id ?? ''), art(chain[i + 1]?.id ?? ''));
      }
      const problem = s.problemOf(
        await link(type, art(chain[4]?.id ?? ''), art(chain[0]?.id ?? '')),
        409,
        'state_conflict',
      );
      // the new edge c4 -> c0 closes the existing path c0 -> c1 -> c2 -> c3 -> c4
      expect((problem.errors?.[0]?.details as any).cycle).toEqual([
        chain[4]?.id,
        ...chain.map((entry) => entry.id),
      ]);
    }
    // sections: a section is part of its own article (containment), which is no cycle by itself
    const whole = await article('Whole', '# S\n\nText.');
    const part = whole.sections[0]?.id ?? '';
    await linked('part_of', end('section', part), art(whole.id));
    // but the link graph is judged as it is: the article cannot be part of its own section
    s.problemOf(await link('part_of', art(whole.id), end('section', part)), 409, 'state_conflict');
    // sections and articles of unrelated chains do not interfere
    await linked('part_of', art(chain[0]?.id ?? ''), end('section', part));
  });

  it('serializes edges that would close a cycle together: exactly one of them is created', async () => {
    const [a, b, c] = [await article(), await article(), await article()];
    const results = await Promise.all([
      link('specializes', art(a.id), art(b.id)),
      link('specializes', art(b.id), art(c.id)),
      link('specializes', art(c.id), art(a.id)),
    ]);
    const statuses = results.map((response) => response.status).sort();
    expect(statuses).toEqual([201, 201, 409]);
    const refused = results.find((response) => response.status === 409);
    expect(refused?.json<any>().errors[0].code).toBe('would_create_cycle');
    const edges = (await s.me.get(`/api/v1/relationships?type=specializes&limit=200`)).json<{
      items: any[];
    }>().items;
    const ours = edges.filter((edge) => [a.id, b.id, c.id].includes(edge.source.id));
    expect(ours).toHaveLength(2);
  });

  it('is idempotent per key and enforces the format of the key', async () => {
    const [a, b] = [await article(), await article()];
    const body = { type: 'references', source: art(a.id), target: art(b.id) };
    const key = 'relationship-key-0001';
    const first = await s.me.post('/api/v1/relationships', body, { 'idempotency-key': key });
    expect(first.status).toBe(201);
    const second = await s.me.post('/api/v1/relationships', body, { 'idempotency-key': key });
    expect(second.status).toBe(201);
    expect(second.headers['idempotent-replayed']).toBe('true');
    expect(second.json<any>().id).toBe(first.json<any>().id);
    const reused = s.problemOf(
      await s.me.post(
        '/api/v1/relationships',
        { ...body, type: 'example_of' },
        { 'idempotency-key': key },
      ),
      409,
      'idempotency_key_reused',
    );
    expect(reused.status).toBe(409);
    const bad = s.problemOf(
      await s.me.post('/api/v1/relationships', body, { 'idempotency-key': 'short' }),
      400,
      'invalid_request',
    );
    expect(bad.errors?.[0]).toMatchObject({ location: 'header', code: 'invalid_idempotency_key' });
    // a refused request records nothing: the key is free for the corrected request
    const refused = await s.me.post(
      '/api/v1/relationships',
      { ...body, target: art(MISSING_ID) },
      { 'idempotency-key': 'relationship-key-0002' },
    );
    expect(refused.status).toBe(400);
    const corrected = await s.me.post(
      '/api/v1/relationships',
      { ...body, type: 'follow_up' },
      { 'idempotency-key': 'relationship-key-0002' },
    );
    expect(corrected.status).toBe(201);
  });
});

describe('relationship.get', () => {
  it('serves a strong ETag and 304; ends carry title and state, also when trashed or gone', async () => {
    const [a, b] = [await article('Source end'), await article('Target end', '# S\n\nText.')];
    const { claim, article: claimArticle } = await withClaim();
    const edge = await linked('references', art(a.id), art(b.id));
    const response = await s.me.get(`/api/v1/relationships/${edge.id}`);
    expect(response.status).toBe(200);
    expect(response.headers.etag).toBe(`"${edge.revision}"`);
    s.conforms('Relationship', response.json());
    expect(
      (
        await s.me.get(`/api/v1/relationships/${edge.id}`, {
          'if-none-match': `"${edge.revision}"`,
        })
      ).status,
    ).toBe(304);

    const db = s.harness.handle.db;
    await db
      .updateTable('article')
      .set({ trashed_at: new Date('2026-12-09T09:30:00.000Z') })
      .where('id', '=', b.id)
      .execute();
    const trashed = (await s.me.get(`/api/v1/relationships/${edge.id}`)).json<any>();
    s.conforms('Relationship', trashed);
    expect(trashed.target).toMatchObject({ id: b.id, title: 'Target end', state: 'trashed' });
    // a claim that no longer exists is an unavailable end, not an error
    const second = await linked('references', art(a.id), art(claimArticle));
    const other = await withClaim();
    const dispute = await linked('disputes', end('claim', claim), end('claim', other.claim));
    await db.deleteFrom('claim').where('id', '=', other.claim).execute();
    const gone = (await s.me.get(`/api/v1/relationships/${dispute.id}`)).json<any>();
    s.conforms('Relationship', gone);
    expect(gone.target).toEqual({ entity_type: 'claim', id: other.claim, state: 'unavailable' });
    expect(second.id).toBeDefined();
  });

  it('is 404 for a missing and for a trashed relationship, the same answer for both; a malformed ID is 400', async () => {
    const [a, b] = [await article(), await article()];
    const edge = await linked('related', art(a.id), art(b.id));
    await s.harness.handle.db
      .updateTable('relationship')
      .set({ trashed_at: new Date('2026-12-09T09:30:00.000Z') })
      .where('id', '=', edge.id)
      .execute();
    for (const id of [MISSING_ID, edge.id]) {
      s.problemOf(await s.me.get(`/api/v1/relationships/${id}`), 404, 'not_found');
    }
    expect(
      s.problemOf(await s.me.get('/api/v1/relationships/nope'), 400, 'invalid_request').errors?.[0],
    ).toMatchObject({
      location: 'path',
      path: '/relationship_id',
    });
    // a trashed relationship does not block the pair: the edge can be created again
    await linked('related', art(a.id), art(b.id));
  });
});

describe('relationship.list', () => {
  it('lists newest first, ending with the ID, paged by keyset, and excludes trashed edges', async () => {
    const [a, b, c] = [await article(), await article(), await article()];
    const edges = [
      await linked('references', art(a.id), art(b.id)),
      await linked('references', art(a.id), art(c.id)),
      await linked('example_of', art(b.id), art(c.id)),
    ];
    const hidden = await linked('follow_up', art(a.id), art(b.id));
    await s.harness.handle.db
      .updateTable('relationship')
      .set({ trashed_at: new Date('2026-12-09T09:30:00.000Z') })
      .where('id', '=', hidden.id)
      .execute();
    const page = await s.me.get(`/api/v1/relationships?entity_id=${a.id}&limit=200`);
    expect(page.status, page.text).toBe(200);
    s.conforms('RelationshipPage', page.json());
    expect(page.json<{ items: any[] }>().items.map((edge) => edge.id)).toEqual([
      edges[1]?.id,
      edges[0]?.id,
    ]);
    const walked = await walkPages<{ id: string }>(s, '/api/v1/relationships?limit=2', 2);
    const seen = walked.items.map((edge) => edge.id);
    expect(new Set(seen).size).toBe(seen.length);
    expect(seen.indexOf(edges[2]?.id ?? '')).toBeLessThan(seen.indexOf(edges[1]?.id ?? ''));
    expect(seen).not.toContain(hidden.id);
  });

  it('selects the relationships of one entity by direction and by type', async () => {
    const [a, b, c] = [await article(), await article(), await article()];
    const out = await linked('references', art(a.id), art(b.id));
    const incoming = await linked('references', art(c.id), art(a.id));
    const typed = await linked('example_of', art(a.id), art(c.id));
    const ids = async (query: string) =>
      (await s.me.get(`/api/v1/relationships?entity_id=${a.id}&${query}&limit=200`))
        .json<{ items: any[] }>()
        .items.map((edge) => edge.id)
        .sort();
    expect(await ids('direction=both')).toEqual([out.id, incoming.id, typed.id].sort());
    expect(await ids('direction=outgoing')).toEqual([out.id, typed.id].sort());
    expect(await ids('direction=incoming')).toEqual([incoming.id]);
    expect(await ids('type=example_of')).toEqual([typed.id]);
    expect(await ids('type=example_of&type=references&direction=outgoing')).toEqual(
      [out.id, typed.id].sort(),
    );
    // an unknown entity has no relationships: an empty page, not an error
    expect((await s.me.get(`/api/v1/relationships?entity_id=${MISSING_ID}`)).json()).toEqual({
      items: [],
      next_cursor: null,
    });
  });

  it('validates every parameter at once and binds a cursor to its filters', async () => {
    const problem = s.problemOf(
      await s.me.get('/api/v1/relationships?direction=both&type=friend&limit=0&zzz=1&entity_id=x'),
      400,
      'invalid_request',
    );
    expect((problem.errors ?? []).map((e) => `${e.path}:${e.code}`).sort()).toEqual([
      '/entity_id:invalid_format',
      '/limit:out_of_range',
      '/type:not_one_of',
      '/zzz:unknown_parameter',
    ]);
    const needs = s.problemOf(
      await s.me.get('/api/v1/relationships?direction=outgoing'),
      400,
      'invalid_request',
    );
    expect(needs.errors?.[0]).toMatchObject({
      location: 'query',
      path: '/direction',
      code: 'domain_rule',
    });
    const [a, b] = [await article(), await article()];
    await linked('references', art(a.id), art(b.id));
    await linked('example_of', art(a.id), art(b.id));
    const first = (await s.me.get(`/api/v1/relationships?entity_id=${a.id}&limit=1`)).json<{
      next_cursor: string;
    }>();
    const mismatch = s.problemOf(
      await s.me.get(
        `/api/v1/relationships?entity_id=${a.id}&type=references&limit=1&cursor=${first.next_cursor}`,
      ),
      400,
      'invalid_request',
    );
    expect(mismatch.errors?.[0]?.code).toBe('cursor_parameter_mismatch');
  });
});

describe('disputed claims (D-018, D-079)', () => {
  it('marks the target of a disputes edge as disputed; supports and the source do not', async () => {
    const [one, two, three] = [await withClaim(), await withClaim(), await withClaim()];
    const disputed = async (claim: string) =>
      (await s.me.get(`/api/v1/claims/${claim}`)).json<any>();
    const before = await disputed(two.claim);
    expect(before.disputed).toBe(false);
    await linked('supports', end('claim', one.claim), end('claim', three.claim));
    expect((await disputed(three.claim)).disputed).toBe(false);
    const edge = await linked('disputes', end('claim', one.claim), end('claim', two.claim));
    const after = await disputed(two.claim);
    expect(after.disputed).toBe(true);
    expect(after.revision).not.toBe(before.revision); // the token follows the representation
    expect((await disputed(one.claim)).disputed).toBe(false);
    const listed = (await s.me.get(`/api/v1/claims?article_id=${two.article}`)).json<{
      items: any[];
    }>().items;
    expect(listed[0]?.disputed).toBe(true);
    await s.harness.handle.db
      .updateTable('relationship')
      .set({ trashed_at: new Date('2026-12-09T09:30:00.000Z') })
      .where('id', '=', edge.id)
      .execute();
    expect((await disputed(two.claim)).disputed).toBe(false);
  });
});

describe('claim removal with relationship dependents (API_SPECIFICATION.md §14.3)', () => {
  it('refuses to drop a claim that is the end of a live relationship until confirmed', async () => {
    const [one, two] = [await withClaim(), await withClaim()];
    const edge = await linked('supports', end('claim', one.claim), end('claim', two.claim));
    const principalId = (
      await s.harness.handle.db
        .selectFrom('principal')
        .select('id')
        .where('kind', '=', 'session')
        .executeTakeFirstOrThrow()
    ).id;
    const removeClaim = (confirm: boolean) =>
      s.harness.handle.db.transaction().execute(async (trx) =>
        saveSectionChange(trx, { now: s.harness.now(), principalId }, two.section, {
          body: await prepareBody(trx, two.section, 'The claim marker is gone.'),
          meta: { changeClass: 'editorial', reason: null },
          confirmClaimRemoval: confirm,
        }),
      );
    const error = await removeClaim(false).then(
      () => undefined,
      (caught: unknown) => caught,
    );
    expect(error).toBeInstanceOf(ApiError);
    expect((error as ApiError).errors).toEqual([
      expect.objectContaining({
        code: 'dependents_require_confirmation',
        details: {
          claim_ids: [two.claim],
          dependents: [{ entity_type: 'claim', kind: 'relationship', count: 1 }],
        },
      }),
    ]);
    expect((await s.me.get(`/api/v1/claims/${two.claim}`)).status).toBe(200);
    await removeClaim(true);
    expect((await s.me.get(`/api/v1/claims/${two.claim}`)).status).toBe(404);
    // the edge went to the trash with the claim: never left dangling, restorable once the claim
    // exists again (trash-integrity.integration.test.ts)
    expect((await s.me.get(`/api/v1/relationships/${edge.id}`)).status).toBe(404);
    const entry = await s.harness.handle.db
      .selectFrom('trash_entry')
      .select('entity_type')
      .where('entity_id', '=', edge.id)
      .executeTakeFirst();
    expect(entry?.entity_type).toBe('relationship');
  });
});

describe('relationship creation and claim removal are ordered by the article lock', () => {
  it('waits for a section write that holds the article, then refuses the removed claim (no bypass of the confirmation)', async () => {
    const [one, two] = [await withClaim(), await withClaim()];
    const db = s.harness.handle.db;
    const principalId = (
      await db
        .selectFrom('principal')
        .select('id')
        .where('kind', '=', 'session')
        .executeTakeFirstOrThrow()
    ).id;
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let held: () => void = () => undefined;
    const holding = new Promise<void>((resolve) => {
      held = resolve;
    });
    // The section writer: locks the article, reads no dependents (none exist yet), and deletes
    // the claim only after the relationship request has started.
    const write = db.transaction().execute(async (trx) => {
      await trx
        .selectFrom('article')
        .select('id')
        .where('id', '=', two.article)
        .forUpdate()
        .execute();
      held();
      await gate;
      return saveSectionChange(trx, { now: s.harness.now(), principalId }, two.section, {
        body: await prepareBody(trx, two.section, 'The claim marker is gone.'),
        meta: { changeClass: 'editorial', reason: null },
        confirmClaimRemoval: false,
      });
    });
    await holding;
    const create = s.me.post('/api/v1/relationships', {
      type: 'supports',
      source: end('claim', one.claim),
      target: end('claim', two.claim),
    });
    const early = await Promise.race([
      create.then(() => 'finished'),
      new Promise<string>((resolve) => {
        setTimeout(() => {
          resolve('waiting');
        }, 600);
      }),
    ]);
    expect(early).toBe('waiting'); // the share lock on the article waits for the writer
    release();
    await write; // nothing linked the claim when the writer read the dependents
    const response = await create;
    expect(response.status, response.text).toBe(400);
    expect(response.json<any>().errors).toEqual([
      expect.objectContaining({ code: 'invalid_reference', path: '/target/id' }),
    ]);
    const stored = await db
      .selectFrom('relationship')
      .select('id')
      .where('target_id', '=', two.claim)
      .execute();
    expect(stored).toEqual([]);
  });

  it('rejects a related edge that names a claim at the database, whatever the application checks', async () => {
    const [one, two] = [await withClaim(), await withClaim()];
    const principalId = (
      await s.harness.handle.db
        .selectFrom('principal')
        .select('id')
        .where('kind', '=', 'session')
        .executeTakeFirstOrThrow()
    ).id;
    const insert = (type: string, sourceType: string, targetType: string) =>
      s.harness.handle.db
        .insertInto('relationship')
        .values({
          type: type as never,
          source_type: sourceType as never,
          source_id: one.claim,
          target_type: targetType as never,
          target_id: two.article,
          strength: null,
          note: null,
          citation_id: null,
          created_by: principalId,
          revision: 'rev-direct',
          created_at: s.harness.now(),
          updated_at: s.harness.now(),
          trashed_at: null,
        })
        .execute();
    await expect(insert('related', 'claim', 'article')).rejects.toThrow(/check/);
    await expect(insert('supports', 'claim', 'article')).rejects.toThrow(/check/);
    await expect(insert('supports', 'article', 'claim')).rejects.toThrow(/check/);
  });
});

describe('authentication, CSRF, principal type and scopes of every relationship operation', () => {
  let target: string;
  let ends: [string, string];

  beforeAll(async () => {
    const [a, b] = [await article(), await article()];
    ends = [a.id, b.id];
    target = (await linked('follow_up', art(a.id), art(b.id))).id;
  });

  const endpoints = (): readonly GuardEndpoint[] => [
    {
      name: 'relationship.list',
      method: 'GET',
      path: () => '/api/v1/relationships',
      agent: true,
      scopes: ['knowledge:read'],
    },
    {
      name: 'relationship.get',
      method: 'GET',
      path: () => `/api/v1/relationships/${target}`,
      agent: true,
      scopes: ['knowledge:read'],
    },
    {
      name: 'relationship.create',
      method: 'POST',
      path: () => '/api/v1/relationships',
      body: () => ({ type: 'example_of', source: art(ends[0]), target: art(ends[1]) }),
      agent: true,
      scopes: ['knowledge:write', 'knowledge:read'],
    },
  ];

  guardTests(() => s, endpoints);
});
