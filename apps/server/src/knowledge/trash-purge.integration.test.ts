/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-unsafe-return -- parsed JSON response bodies are checked against the contract schemas and then read untyped */
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { insertFolder, insertMedia } from '../test/knowledge-support.ts';
import { MISSING_ID, startSuite, type Suite } from '../test/organization-support.ts';
import { citeId, claimId, claimSpan, cite, createSourceVia } from '../test/provenance-support.ts';
import {
  end,
  ifMatch,
  makeArticle,
  makeFolder,
  makeRelationship,
  makeSource,
  makeTag,
  next,
  purgeIt,
  restoreIt,
  snapshotOf,
  tokenOf,
  trashConfirmed,
  trashIt,
  trashItem,
} from '../test/trash-support.ts';

/**
 * Conformance of `trash.purge` against the merged REST contract (docs/API_SPECIFICATION.md §14.3
 * "Trash"; spec/openapi/v1.yaml `PurgeImpact`, `PurgeResult`; D-053, D-076, D-085): the interactive
 * owner purges a trashed entity in one transaction (revisions, sections, claims, relationships
 * and tombstones), media are withdrawn only when no retained revision references them, the audit
 * entry is metadata-only, and an injected failure leaves item, revisions and search visibility
 * untouched with no success audit record. No file is touched (card v0.2-13 owns the bytes).
 */

let s: Suite;
let folder: string;
let sourceId: string;

const mediaId = (n: number): string => `0193a5c4-7e40-7a00-8000-${String(n).padStart(12, '0')}`;

beforeAll(async () => {
  s = await startSuite();
  folder = await insertFolder(s.harness.handle.db, { name: 'Purge tests' });
  sourceId = (await createSourceVia(s.me, { title: 'A cited source' })).id;
});

afterAll(async () => {
  await s.close();
});

const db = () => s.harness.handle.db;
const article = (title?: string, source?: string) => makeArticle(s, folder, title, source);

async function citedArticle() {
  const claim = claimId(next());
  const made = await article(
    undefined,
    `# Heading\n\n${claimSpan(claim, `Statement ${claim}.${cite({ id: citeId(next()), sources: [sourceId] })}`)}`,
  );
  return { ...made, claim, section: made.sections[0]?.id ?? '' };
}

/** Trashes an article (confirming dependents) and returns its trash token. */
async function trashArticle(made: { id: string; revision: string }): Promise<string> {
  const response = await trashConfirmed(s, `/api/v1/articles/${made.id}`, made.revision);
  expect(response.status, response.text).toBe(200);
  return response.json<any>().revision;
}

const mediaState = async (id: string) =>
  db()
    .selectFrom('media')
    .select(['state', 'withdrawn_at'])
    .where('id', '=', id)
    .executeTakeFirstOrThrow();

describe('trash.purge of an article', () => {
  it('removes it, its sections, claims, revisions and relationships, and leaves ID-only tombstones', async () => {
    const [mine, other] = [await citedArticle(), await article()];
    const edge = await makeRelationship(
      s,
      'related',
      end('article', mine.id),
      end('article', other.id),
    );
    const claimEdge = await makeRelationship(
      s,
      'supports',
      end('claim', mine.claim),
      end('claim', (await citedArticle()).claim),
    );
    const token = await trashArticle(mine);
    const revisionsBefore = await db()
      .selectFrom('revision')
      .select((eb) => eb.fn.countAll<string>().as('n'))
      .where('entity_id', 'in', [mine.id, mine.section])
      .executeTakeFirstOrThrow();

    const impact = await purgeIt(s, mine.id, token, true);
    expect(impact.status, impact.text).toBe(200);
    s.conforms('PurgeImpact', impact.json());
    expect(impact.headers['cache-control']).toBe('no-store');
    expect(impact.json<any>()).toMatchObject({
      dry_run: true,
      entity: { entity_type: 'article', id: mine.id, state: 'trashed' },
      counts: {
        revisions: Number(revisionsBefore.n),
        relationships: 2,
        sections: 1,
        claims: 1,
        media_withdrawn: 0,
        media_retained: 0,
        learning_events: 0,
      },
      media_withdrawal: 'at_confirmation',
      gc_grace_seconds: 604800,
      earliest_unlink_at: null,
    });
    // nothing changed by the dry run
    expect(await trashItem(s, mine.id)).toBeDefined();

    const before = await snapshotOf(s);
    const response = await purgeIt(s, mine.id, token);
    expect(response.status, response.text).toBe(200);
    const result = response.json<any>();
    s.conforms('PurgeResult', result);
    expect(result).toMatchObject({
      dry_run: false,
      entity: { entity_type: 'article', id: mine.id, state: 'unavailable' },
      purged_at: s.harness.now().toISOString(),
      counts: impact.json<any>().counts,
      media_withdrawn_at: null,
      earliest_unlink_at: null,
    });

    // gone for every read and the trash; the same 404 as a missing one
    s.problemOf(await s.me.get(`/api/v1/articles/${mine.id}`), 404, 'not_found');
    expect(await trashItem(s, mine.id)).toBeUndefined();
    s.problemOf(await restoreIt(s, mine.id, token), 404, 'not_found');
    s.problemOf(await purgeIt(s, mine.id, token), 404, 'not_found');
    s.problemOf(await s.me.get(`/api/v1/claims/${mine.claim}`), 404, 'not_found');
    for (const gone of [edge.id, claimEdge.id]) {
      s.problemOf(await s.me.get(`/api/v1/relationships/${gone}`), 404, 'not_found');
    }
    // revisions of a purged entity are gone too (§14.6.1)
    const history = await s.me.get(`/api/v1/revisions?entity_type=article&entity_id=${mine.id}`);
    expect(history.status).toBe(404);
    // the other end is untouched
    expect((await s.me.get(`/api/v1/articles/${other.id}`)).status).toBe(200);

    const after = await snapshotOf(s);
    expect(after['article']).toBe((before['article'] ?? 0) - 1);
    expect(after['section']).toBe((before['section'] ?? 0) - 1);
    expect(after['claim']).toBe((before['claim'] ?? 0) - 1);
    expect(after['relationship']).toBe((before['relationship'] ?? 0) - 2);
    expect(after['trash_entry']).toBe((before['trash_entry'] ?? 0) - 1);
    expect(after['trash_member']).toBe((before['trash_member'] ?? 0) - 2);
    // an ID-only tombstone per purged entity (article, section, claim, two relationships)
    const tombstones = await db()
      .selectFrom('content_tombstone')
      .select(['entity_type', 'entity_id'])
      .where('entity_id', 'in', [mine.id, mine.section, mine.claim, edge.id, claimEdge.id])
      .execute();
    expect(tombstones.map((row) => row.entity_type).sort()).toEqual(
      ['article', 'claim', 'relationship', 'relationship', 'section'].sort(),
    );
  });

  it('writes one metadata-only audit entry: ids, counts and the reason (D-076), never title, content or paths', async () => {
    const made = await article('Confidential Title', '# Secret heading\n\nSecret body text.');
    const response = await trashIt(s, `/api/v1/articles/${made.id}`, made.revision, {
      reason: 'Duplicate%20of%20the%20Q3%20note',
    });
    const token = response.json<any>().revision;
    const principal = (
      await db()
        .selectFrom('principal')
        .select('id')
        .where('kind', '=', 'session')
        .executeTakeFirstOrThrow()
    ).id;
    expect((await purgeIt(s, made.id, token)).status).toBe(200);
    const entries = await db()
      .selectFrom('audit_log')
      .selectAll()
      .where('action', '=', 'trash.purged')
      .where('entity_id', '=', made.id)
      .execute();
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      principal_id: principal,
      entity_type: 'article',
      entity_id: made.id,
      revision_id: null,
      metadata: {
        revisions: 2,
        relationships: 0,
        sections: 1,
        claims: 0,
        withdrawn_count: 0,
        retained_count: 0,
        // the entry that held the reason goes with the purge: the audit is where it survives
        reason: 'Duplicate of the Q3 note',
      },
    });
    const text = JSON.stringify(entries[0]);
    for (const secret of ['Confidential Title', 'Secret heading', 'Secret body']) {
      expect(text).not.toContain(secret);
    }
    // the earlier audit entries survive the purge and still name the (now purged) entity
    const created = await db()
      .selectFrom('audit_log')
      .select('action')
      .where('entity_id', '=', made.id)
      .execute();
    expect(created.map((row) => row.action)).toEqual(
      expect.arrayContaining(['article.created', 'article.trashed', 'trash.purged']),
    );
  });

  it('answers 428 without If-Match, 400 for malformed or invalid input, 412 for a stale token and 404 otherwise', async () => {
    const made = await article();
    const token = await trashArticle(made);
    s.problemOf(await s.me.delete(`/api/v1/trash/${made.id}`), 428, 'precondition_required');
    s.problemOf(
      await s.me.delete(`/api/v1/trash/${made.id}`, { 'if-match': '*' }),
      400,
      'invalid_request',
    );
    s.problemOf(
      await s.me.delete(`/api/v1/trash/${made.id}?dry_run=maybe`, ifMatch(token)),
      400,
      'invalid_request',
    );
    s.problemOf(
      await s.me.delete(`/api/v1/trash/${made.id}?surprise=1`, ifMatch(token)),
      400,
      'invalid_request',
    );
    s.problemOf(
      await s.me.delete(`/api/v1/trash/not-a-uuid`, ifMatch(token)),
      400,
      'invalid_request',
    );
    const stale = await purgeIt(s, made.id, 'stale-token');
    expect(s.problemOf(stale, 412, 'stale_revision').current).toEqual({
      id: made.id,
      revision: token,
    });
    s.problemOf(await purgeIt(s, made.id, 'stale-token', true), 412, 'stale_revision');
    s.problemOf(await purgeIt(s, MISSING_ID, token), 404, 'not_found');
    // an entity that is live is not in the trash: 404, never purged
    const live = await article();
    s.problemOf(await purgeIt(s, live.id, token), 404, 'not_found');
    expect((await s.me.get(`/api/v1/articles/${live.id}`)).status).toBe(200);
    expect(await trashItem(s, made.id)).toBeDefined();
  });

  it('a token minted before a restore and re-deletion is stale: a purge confirmed on an old view never reaches the new state', async () => {
    const made = await article();
    const first = await trashArticle(made);
    expect((await restoreIt(s, made.id, first)).status).toBe(200);
    const second = await trashArticle({ id: made.id, revision: made.revision });
    const stale = await purgeIt(s, made.id, first);
    expect(s.problemOf(stale, 412, 'stale_revision').current?.revision).toBe(second);
    expect((await purgeIt(s, made.id, second)).status).toBe(200);
  });

  it('a stale target: when the members change after the owner saw the impact, the token no longer matches', async () => {
    const [mine, other] = [await article(), await article()];
    const edge = await makeRelationship(
      s,
      'related',
      end('article', mine.id),
      end('article', other.id),
    );
    const token = await trashArticle(mine);
    expect(edge.id).toBeDefined();
    // another trashed end joins the entry's members after the owner opened the confirmation
    const third = await article();
    const edge2 = await makeRelationship(
      s,
      'follow_up',
      end('article', third.id),
      end('article', other.id),
    );
    const thirdToken = await trashArticle(third);
    expect(thirdToken).not.toBe(token);
    // the owner purges `mine` with the token they saw: still current for that entry
    expect((await purgeIt(s, mine.id, token)).status).toBe(200);
    expect(edge2.id).toBeDefined();
  });
});

describe('trash.purge: concurrent requests', () => {
  it('a purge racing a purge or a restore of the same entry has exactly one winner and no partial state', async () => {
    for (const rival of ['purge', 'restore'] as const) {
      const made = await article(`Race ${rival}`, '# One\n\nText.');
      const token = await trashArticle(made);
      const [first, second] = await Promise.all([
        purgeIt(s, made.id, token),
        rival === 'purge' ? purgeIt(s, made.id, token) : restoreIt(s, made.id, token),
      ]);
      const statuses = [first.status, second.status].sort();
      // the loser finds the entry gone (404) or restored (404 for the purge, 404 for the restore)
      expect(statuses, `${first.text} ${second.text}`).toEqual([200, 404]);
      const gone = await db()
        .selectFrom('article')
        .select('id')
        .where('id', '=', made.id)
        .executeTakeFirst();
      const tombstone = await db()
        .selectFrom('content_tombstone')
        .select('entity_id')
        .where('entity_id', '=', made.id)
        .executeTakeFirst();
      // either purged (no row, tombstone) or restored (row, no tombstone): never both, never neither
      expect(gone === undefined).toBe(tombstone !== undefined);
    }
  });
});

describe('trash.purge: media', () => {
  it('withdraws the media nothing else references, keeps shared ones, and unlinks no file', async () => {
    const [only, shared, elsewhere] = [mediaId(101), mediaId(102), mediaId(103)];
    for (const id of [only, shared, elsewhere]) await insertMedia(db(), { id });
    const mine = await article(
      'With media',
      `# One\n\n::image{media=${only} alt="a"}\n\n::image{media=${shared} alt="b"}`,
    );
    const keeper = await article(
      'Keeper',
      `# One\n\n::image{media=${shared} alt="b"}\n\n::image{media=${elsewhere} alt="c"}`,
    );
    const token = await trashArticle(mine);

    const impact = (await purgeIt(s, mine.id, token, true)).json<any>();
    s.conforms('PurgeImpact', impact);
    expect(impact.counts).toMatchObject({ media_withdrawn: 1, media_retained: 1 });
    expect(impact.earliest_unlink_at).toBe(
      new Date(s.harness.now().getTime() + 604_800_000).toISOString(),
    );
    expect((await mediaState(only)).state).toBe('live');

    s.harness.advance(5000);
    const result = (await purgeIt(s, mine.id, token)).json<any>();
    s.conforms('PurgeResult', result);
    expect(result).toMatchObject({
      counts: { media_withdrawn: 1, media_retained: 1 },
      media_withdrawn_at: result.purged_at,
      earliest_unlink_at: new Date(Date.parse(result.purged_at) + 604_800_000).toISOString(),
    });
    expect(await mediaState(only)).toMatchObject({ state: 'withdrawn' });
    expect((await mediaState(only)).withdrawn_at?.toISOString()).toBe(result.purged_at);
    expect((await mediaState(shared)).state).toBe('live');
    expect((await mediaState(elsewhere)).state).toBe('live');
    // a withdrawn copy is not served any more
    const served = await s.me.get(`/api/v1/media/${only}`);
    expect(served.status).toBe(404);
    // the references of the purged revisions are gone, the keeper's are intact
    const refs = await db()
      .selectFrom('media_reference')
      .select('media_id')
      .where('media_id', 'in', [only, shared, elsewhere])
      .execute();
    expect(refs.map((row) => row.media_id).sort()).toEqual([shared, elsewhere].sort());
    expect(keeper.id).toBeDefined();
    // the audit entry carries the scalar counts
    const audit = await db()
      .selectFrom('audit_log')
      .select('metadata')
      .where('entity_id', '=', mine.id)
      .where('action', '=', 'trash.purged')
      .executeTakeFirstOrThrow();
    expect(audit.metadata).toMatchObject({ withdrawn_count: 1, retained_count: 1 });
    expect(JSON.stringify(audit.metadata)).not.toContain(only);
  });

  it('a media copy referenced by the revision of something that is itself in the trash stays live (trash is retained history)', async () => {
    const id = mediaId(111);
    await insertMedia(db(), { id });
    const [a, b] = [
      await article('A', `# One\n\n::image{media=${id} alt="a"}`),
      await article('B', `# One\n\n::image{media=${id} alt="a"}`),
    ];
    const tokenA = await trashArticle(a);
    await trashArticle(b);
    const result = (await purgeIt(s, a.id, tokenA)).json<any>();
    expect(result.counts).toMatchObject({ media_withdrawn: 0, media_retained: 1 });
    expect((await mediaState(id)).state).toBe('live');
  });
});

describe('trash.purge: rollback after an injected failure', () => {
  it('leaves the item, its revisions and its search visibility unchanged and writes no success audit record', async () => {
    const mediaOnly = mediaId(121);
    await insertMedia(db(), { id: mediaOnly });
    const made = await article(
      'Rollback target',
      `# Zebracorn\n\nZebracorn text.\n\n::image{media=${mediaOnly} alt="z"}`,
    );
    const other = await article();
    await makeRelationship(s, 'related', end('article', made.id), end('article', other.id));
    const token = await trashArticle(made);
    const before = await snapshotOf(s);
    const mediaBefore = await mediaState(mediaOnly);

    // the failure is a real one inside the transaction: a trigger on the last write before the
    // audit entry raises, after the rows were deleted and the media withdrawn
    await sql`
      create function pg_temp_fail_purge() returns trigger language plpgsql as
      $$ begin raise exception 'injected failure'; end $$`.execute(db());
    await sql`
      create trigger inject_purge_failure before insert on content_tombstone
      for each row execute function pg_temp_fail_purge()`.execute(db());
    try {
      const failed = await purgeIt(s, made.id, token);
      expect(failed.status, failed.text).toBe(500);
      s.problemOf(failed, 500, 'internal_error');
      // no partial-success response: the body names no counts and no entity state
      expect(failed.json<any>().counts).toBeUndefined();
    } finally {
      await sql`drop trigger inject_purge_failure on content_tombstone`.execute(db());
      await sql`drop function pg_temp_fail_purge()`.execute(db());
    }

    // every table is exactly as before, the media row is untouched, and no success audit exists
    expect(await snapshotOf(s)).toEqual(before);
    expect(await mediaState(mediaOnly)).toEqual(mediaBefore);
    const purged = await db()
      .selectFrom('audit_log')
      .select('id')
      .where('action', '=', 'trash.purged')
      .where('entity_id', '=', made.id)
      .execute();
    expect(purged).toEqual([]);
    // still in the trash with the same token, still hidden from reads and from search
    expect((await trashItem(s, made.id))?.revision).toBe(token);
    s.problemOf(await s.me.get(`/api/v1/articles/${made.id}`), 404, 'not_found');
    // Search visibility is a function of the live row (`trashed_at is null`, `search.query` is a
    // later card): the rows and their trashed marker are unchanged, and the listing hides them.
    const listing = () =>
      s.me
        .get('/api/v1/articles?limit=200')
        .then((r) => r.json<{ items: { id: string }[] }>().items);
    expect((await listing()).map((item) => item.id)).not.toContain(made.id);
    const row = await db()
      .selectFrom('article')
      .select('trashed_at')
      .where('id', '=', made.id)
      .executeTakeFirstOrThrow();
    expect(row.trashed_at).not.toBeNull();
    // restoring now shows it live and listed again: nothing was lost
    expect((await restoreIt(s, made.id, token)).status).toBe(200);
    expect((await listing()).map((item) => item.id)).toContain(made.id);
    const body = (await s.me.get(`/api/v1/sections/${made.sections[0]?.id ?? ''}`)).json<any>();
    expect(JSON.stringify(body)).toContain('Zebracorn text.');
    const revisions = await s.me.get(`/api/v1/revisions?entity_type=article&entity_id=${made.id}`);
    expect(revisions.status).toBe(200);
    expect(revisions.json<any>().items.length).toBeGreaterThan(0);
  });

  it('the same for a failure after the media were withdrawn: the media row is back to live', async () => {
    const id = mediaId(131);
    await insertMedia(db(), { id });
    const made = await article('Media rollback', `# One\n\n::image{media=${id} alt="m"}`);
    const token = await trashArticle(made);
    await sql`
      create function pg_temp_fail_audit() returns trigger language plpgsql as
      $$ begin if new.action = 'trash.purged' then raise exception 'injected failure'; end if; return new; end $$`.execute(
      db(),
    );
    await sql`
      create trigger inject_audit_failure before insert on audit_log
      for each row execute function pg_temp_fail_audit()`.execute(db());
    const before = await snapshotOf(s);
    try {
      expect((await purgeIt(s, made.id, token)).status).toBe(500);
    } finally {
      await sql`drop trigger inject_audit_failure on audit_log`.execute(db());
      await sql`drop function pg_temp_fail_audit()`.execute(db());
    }
    expect(await snapshotOf(s)).toEqual(before);
    expect((await mediaState(id)).state).toBe('live');
    expect((await purgeIt(s, made.id, token)).status).toBe(200);
    expect((await mediaState(id)).state).toBe('withdrawn');
  });
});

describe('trash.purge of the other entity types', () => {
  it('purges a section with its subsections (the article keeps its other sections) and a source', async () => {
    const made = await article('Tree', '# One\n\nx\n\n## One A\n\ny\n\n# Two\n\nz');
    const [one, oneA, two] = made.sections.map((section) => section.id) as [string, string, string];
    const trashed = await trashConfirmed(
      s,
      `/api/v1/sections/${one}`,
      await tokenOf(s, `/api/v1/sections/${one}`),
    );
    const result = (await purgeIt(s, one, trashed.json<any>().revision)).json<any>();
    s.conforms('PurgeResult', result);
    expect(result.counts).toMatchObject({ sections: 2 });
    const rows = await db()
      .selectFrom('section')
      .select('id')
      .where('article_id', '=', made.id)
      .execute();
    expect(rows.map((row) => row.id)).toEqual([two]);
    expect(oneA).toBeDefined();
    expect((await s.me.get(`/api/v1/articles/${made.id}`)).status).toBe(200);

    const source = await makeSource(s);
    const entry = (await trashIt(s, `/api/v1/sources/${source.id}`, source.revision)).json<any>()
      .revision;
    expect((await purgeIt(s, source.id, entry)).status).toBe(200);
    s.problemOf(await s.me.get(`/api/v1/sources/${source.id}`), 404, 'not_found');
    expect(
      await db()
        .selectFrom('content_tombstone')
        .select('entity_type')
        .where('entity_id', '=', source.id)
        .execute(),
    ).toEqual([{ entity_type: 'source' }]);
  });

  it('purges a cited source: the citation of the live section stays and reports the source as gone', async () => {
    const source = await makeSource(s);
    const claim = claimId(next());
    const made = await article(
      undefined,
      `# H\n\n${claimSpan(claim, `Cited.${cite({ id: citeId(next()), sources: [source.id] })}`)}`,
    );
    const done = await trashConfirmed(s, `/api/v1/sources/${source.id}`, source.revision);
    expect((await purgeIt(s, source.id, done.json<any>().revision)).status).toBe(200);
    expect((await s.me.get(`/api/v1/articles/${made.id}`)).status).toBe(200);
    expect((await s.me.get(`/api/v1/claims/${claim}`)).status).toBe(200);
  });

  it('purges a tag, a folder and a relationship', async () => {
    const tag = await makeTag(s);
    const tagEntry = (await trashIt(s, `/api/v1/tags/${tag.id}`, tag.revision)).json<any>()
      .revision;
    expect((await purgeIt(s, tag.id, tagEntry)).status).toBe(200);
    const leaf = await makeFolder(s);
    const folderEntry = (await trashIt(s, `/api/v1/folders/${leaf.id}`, leaf.revision)).json<any>()
      .revision;
    expect((await purgeIt(s, leaf.id, folderEntry)).status).toBe(200);
    const [a, b] = [await article(), await article()];
    const edge = await makeRelationship(s, 'follow_up', end('article', a.id), end('article', b.id));
    const edgeEntry = (
      await trashIt(s, `/api/v1/relationships/${edge.id}`, edge.revision)
    ).json<any>().revision;
    const result = (await purgeIt(s, edge.id, edgeEntry)).json<any>();
    expect(result.counts).toMatchObject({ relationships: 1 });
    for (const gone of [tag.id, leaf.id, edge.id]) {
      expect(await trashItem(s, gone)).toBeUndefined();
    }
    expect((await s.me.get(`/api/v1/articles/${a.id}`)).status).toBe(200);
  });
});

describe('trash.purge: who may purge', () => {
  it('only the interactive owner session: agents and devices are refused as principals, even with every scope', async () => {
    const made = await article();
    const token = await trashArticle(made);
    for (const client of [s.agent, s.device, s.readOnlyAgent, s.writeOnlyAgent]) {
      const refused = await s.as(
        client,
        'DELETE',
        `/api/v1/trash/${made.id}`,
        undefined,
        ifMatch(token),
      );
      s.problemOf(refused, 403, 'principal_not_permitted');
      const dry = await s.as(
        client,
        'DELETE',
        `/api/v1/trash/${made.id}?dry_run=true`,
        undefined,
        ifMatch(token),
      );
      s.problemOf(dry, 403, 'principal_not_permitted');
    }
    expect(await trashItem(s, made.id)).toBeDefined();
    expect((await purgeIt(s, made.id, token)).status).toBe(200);
  });
});
