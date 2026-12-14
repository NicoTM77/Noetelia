/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-unsafe-return, @typescript-eslint/restrict-template-expressions -- parsed JSON response bodies are checked against the contract schemas and then read untyped */
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { insertFolder } from '../test/knowledge-support.ts';
import { startSuite, type Suite } from '../test/organization-support.ts';
import { claimId, claimSpan } from '../test/provenance-support.ts';
import {
  end,
  ifMatch,
  makeArticle,
  makeFolder,
  makeRelationship,
  next,
  purgeIt,
  restoreIt,
  tokenOf,
  trashConfirmed,
  trashIt,
  trashItem,
} from '../test/trash-support.ts';

/**
 * What trash, restore and purge must never leave behind (review round 1 of card v0.2-9): a section
 * tree that stays consistent under moves and restores, the relationships of a removed claim in the
 * trash, the reason of a purge in its audit entry (D-076), a folder that is never trashed while
 * something is filed under it, and the guards the earlier mutants showed untested (the 500-section
 * limit of a restore, the idempotency records of a purge, the folder lock against article creation).
 */

let s: Suite;
let folder: string;

beforeAll(async () => {
  s = await startSuite();
  folder = await insertFolder(s.harness.handle.db, { name: 'Integrity tests' });
});

afterAll(async () => {
  await s.close();
});

const db = () => s.harness.handle.db;
const article = (title?: string, source?: string) => makeArticle(s, folder, title, source);
const sectionPath = (id: string) => `/api/v1/sections/${id}`;

interface ArticleView {
  revision: string;
  sections: { id: string; parent_id: string | null; position: number }[];
}
const articleView = async (id: string): Promise<ArticleView> =>
  (await s.me.get(`/api/v1/articles/${id}`)).json<ArticleView>();

async function trashSection(id: string): Promise<string> {
  const response = await trashConfirmed(s, sectionPath(id), await tokenOf(s, sectionPath(id)));
  expect(response.status, response.text).toBe(200);
  return response.json<any>().revision;
}

const move = async (id: string, body: Record<string, unknown>) =>
  s.me.patch(
    sectionPath(id),
    { ...body, change_class: 'editorial' },
    ifMatch(await tokenOf(s, sectionPath(id))),
  );

describe('the section tree stays consistent under moves and restores', () => {
  const parentAndChild = '# S\n\nx\n\n## C\n\ny';

  it('a trashed subsection moves with its parent to another article and restores there', async () => {
    const [a, b] = [
      await article('Source article', parentAndChild),
      await article('Target', '# T\n\nz'),
    ];
    const [parent, child] = a.sections.map((section) => section.id) as [string, string];
    const token = await trashSection(child);

    const moved = await move(parent, { article_id: b.id });
    expect(moved.status, moved.text).toBe(200);
    // the trashed child followed its parent: same article, same parent, never left behind
    const row = await db()
      .selectFrom('section')
      .select(['article_id', 'parent_section_id', 'trashed_at'])
      .where('id', '=', child)
      .executeTakeFirstOrThrow();
    expect(row.article_id).toBe(b.id);
    expect(row.parent_section_id).toBe(parent);
    expect(row.trashed_at).not.toBeNull();
    expect(await trashItem(s, child)).toMatchObject({
      restorable: true,
      parent: { entity_type: 'section', id: parent, state: 'live' },
    });

    const restored = await restoreIt(s, child, token);
    expect(restored.status, restored.text).toBe(200);
    const target = await articleView(b.id);
    expect(target.sections.map((section) => [section.id, section.parent_id])).toEqual([
      [b.sections[0]?.id, null],
      [parent, null],
      [child, parent],
    ]);
    expect((await articleView(a.id)).sections).toEqual([]);
    expect((await s.me.get(sectionPath(child))).status).toBe(200);
    // the restore wrote the new token of the article it landed in
    expect(restored.json<any>().affected_articles[0].article_id).toBe(b.id);
  });

  it('counts subsections in the trash in the depth of a move (the cap of six levels cannot be dodged)', async () => {
    const chain =
      '# L1\n\nx\n\n## L2\n\nx\n\n### L3\n\nx\n\n#### L4\n\nx\n\n##### L5\n\nx\n\n# X\n\nx\n\n## Xc\n\nx';
    const made = await article('Deep', chain);
    const ids = made.sections.map((section) => section.id);
    const [l4, l5, x, xc] = [ids[3], ids[4], ids[5], ids[6]] as [string, string, string, string];
    const token = await trashSection(xc);

    // X with its trashed child is two levels high: below L5 (depth 5) the child would be level 7
    const refused = await move(x, { parent_id: l5 });
    expect(refused.status, refused.text).toBe(400);
    expect(s.problemOf(refused, 400, 'invalid_request').errors?.[0]?.path).toBe('/parent_id');
    // below L4 it fits exactly, and the restore finds the cap respected
    const moved = await move(x, { parent_id: l4 });
    expect(moved.status, moved.text).toBe(200);
    const restored = await restoreIt(s, xc, token);
    expect(restored.status, restored.text).toBe(200);
    const depthOf = async (id: string): Promise<number> => {
      const result = await sql<{ depth: number }>`
        with recursive up (id, parent_section_id, depth) as (
          select id, parent_section_id, 1 from section where id = ${id}::uuid
          union all
          select s.id, s.parent_section_id, up.depth + 1 from section s join up on s.id = up.parent_section_id
        ) select max(depth)::int as depth from up`.execute(db());
      return result.rows[0]?.depth ?? 0;
    };
    expect(await depthOf(xc)).toBe(6);
  });

  it('a restore that would exceed the depth cap is a 409 domain_rule and changes nothing', async () => {
    const chain =
      '# L1\n\nx\n\n## L2\n\nx\n\n### L3\n\nx\n\n#### L4\n\nx\n\n##### L5\n\nx\n\n# X\n\nx\n\n## Xc\n\nx';
    const made = await article('Deep restore', chain);
    const ids = made.sections.map((section) => section.id);
    const [l5, x, xc] = [ids[4], ids[5], ids[6]] as [string, string, string];
    const token = await trashSection(xc);
    // a structure restore of an article revision places live sections only: reproduce its result
    await db().updateTable('section').set({ parent_section_id: l5 }).where('id', '=', x).execute();

    const refused = await restoreIt(s, xc, token);
    expect(s.problemOf(refused, 409, 'state_conflict').errors?.[0]?.code).toBe('domain_rule');
    expect(await trashItem(s, xc)).toBeDefined();
    s.problemOf(await s.me.get(sectionPath(xc)), 404, 'not_found');
  });

  it('a restore that waited for the article lock while its parent moved away is refused, not misplaced', async () => {
    const [a, b] = [await article('Raced', parentAndChild), await article('Landing', '# T\n\nz')];
    const [parent, child] = a.sections.map((section) => section.id) as [string, string];
    const token = await trashSection(child);

    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let held: () => void = () => undefined;
    const holding = new Promise<void>((resolve) => {
      held = resolve;
    });
    // A move of the parent in flight: it holds both articles and has not committed.
    const mover = db()
      .transaction()
      .execute(async (trx) => {
        await trx
          .selectFrom('article')
          .select('id')
          .where('id', 'in', [a.id, b.id])
          .orderBy('id')
          .forUpdate()
          .execute();
        held();
        await gate;
        await trx
          .updateTable('section')
          .set({ article_id: b.id })
          .where('id', 'in', [parent, child])
          .execute();
      });
    await holding;
    const restoring = restoreIt(s, child, token);
    const early = await Promise.race([
      restoring.then(() => 'finished'),
      new Promise<string>((resolve) => {
        setTimeout(() => {
          resolve('waiting');
        }, 600);
      }),
    ]);
    expect(early).toBe('waiting');
    release();
    await mover;
    const refused = await restoring;
    expect(s.problemOf(refused, 409, 'state_conflict').errors?.[0]?.code).toBe('domain_rule');
    expect(await trashItem(s, child)).toBeDefined();
    s.problemOf(await s.me.get(sectionPath(child)), 404, 'not_found');
  });

  it('a move counts only the live sections against the 500-section limit of the target', async () => {
    const [a, b] = [
      await article('Heavy move', parentAndChild),
      await article('Nearly full', '# T\n\nz'),
    ];
    const [parent, child] = a.sections.map((section) => section.id) as [string, string];
    await trashSection(child);
    const first = b.sections[0]?.id ?? '';
    await sql`
      insert into section (article_id, parent_section_id, position, title, body_source, body_ast,
                           dialect_version, revision, created_at, updated_at)
      select s.article_id, null, g, 'Filler', s.body_source, s.body_ast, s.dialect_version,
             'filler' || g, now(), now()
        from section s, generate_series(1, 498) as g
       where s.id = ${first}::uuid`.execute(db());
    // 499 live sections: the parent fits (500); its subsection in the trash is not counted
    const moved = await move(parent, { article_id: b.id });
    expect(moved.status, moved.text).toBe(200);
    const full = await article('One more', parentAndChild);
    const refused = await move(full.sections[0]?.id ?? '', { article_id: b.id });
    expect(s.problemOf(refused, 409, 'state_conflict').errors?.[0]?.code).toBe('domain_rule');
  });

  it('a restore beyond the 500-section limit of its article is refused', async () => {
    const made = await article('Full', '# Only\n\nx');
    const only = made.sections[0]?.id ?? '';
    const token = await trashSection(only);
    await sql`
      insert into section (article_id, parent_section_id, position, title, body_source, body_ast,
                           dialect_version, revision, created_at, updated_at)
      select s.article_id, null, g, 'Filler', s.body_source, s.body_ast, s.dialect_version,
             'filler' || g, now(), now()
        from section s, generate_series(1, 500) as g
       where s.id = ${only}::uuid`.execute(db());
    const refused = await restoreIt(s, only, token);
    expect(s.problemOf(refused, 409, 'state_conflict').errors?.[0]).toMatchObject({
      code: 'domain_rule',
    });
    expect(await trashItem(s, only)).toBeDefined();
  });
});

describe('a confirmed claim removal takes its relationships to the trash (§14.3 "Claim removal"; P-2)', () => {
  async function linked() {
    const [one, two] = [claimId(next()), claimId(next())];
    const a = await article('Claim A', `# A\n\n${claimSpan(one, 'Water boils.')} Own words.`);
    const b = await article('Claim B', `# B\n\n${claimSpan(two, 'Water never boils.')}`);
    const edge = await makeRelationship(s, 'disputes', end('claim', two), end('claim', one));
    const sectionId = a.sections[0]?.id ?? '';
    return { a, b, one, two, edge, sectionId };
  }

  const request = { body_source: 'Own words only.', change_class: 'editorial' };

  it('soft-deletes the edge as an entry of its own, blocks its restore while the claim is gone, and restores it after a revert', async () => {
    const { one, edge, sectionId } = await linked();
    const path = sectionPath(sectionId);
    const token = await tokenOf(s, path);

    // a dry run changes nothing: the edge stays live and has no entry
    const dry = await s.me.patch(`${path}?dry_run=true`, request, ifMatch(token));
    expect(dry.status, dry.text).toBe(200);
    expect(dry.json<any>().dependents).toEqual([
      { entity_type: 'claim', kind: 'relationship', count: 1 },
    ]);
    expect((await s.me.get(`/api/v1/relationships/${edge.id}`)).status).toBe(200);
    expect(await trashItem(s, edge.id)).toBeUndefined();

    const removed = await s.me.patch(path, request, {
      ...ifMatch(token),
      'x-confirmation-token': dry.json<any>().confirmation_token,
    });
    expect(removed.status, removed.text).toBe(200);

    // never left dangling and never silently kept: it is in the trash, listed on its own
    s.problemOf(await s.me.get(`/api/v1/relationships/${edge.id}`), 404, 'not_found');
    const item = await trashItem(s, edge.id);
    expect(item).toMatchObject({
      entity_type: 'relationship',
      reason: null,
      restorable: false,
      restore_blocked: [
        {
          code: 'endpoint_trashed',
          details: {
            parent: { entity_type: 'claim', id: one, state: 'unavailable' },
            end: 'target',
          },
        },
      ],
    });
    s.conforms('TrashItem', item);
    const blocked = await restoreIt(s, edge.id, item.revision);
    expect(s.problemOf(blocked, 409, 'state_conflict').errors?.[0]?.code).toBe('endpoint_trashed');
    s.problemOf(await s.me.get(`/api/v1/relationships/${edge.id}`), 404, 'not_found');

    // the audit names the edge, the principal and the cause: identifiers and a scalar only
    const audit = await db()
      .selectFrom('audit_log')
      .selectAll()
      .where('action', '=', 'relationship.trashed')
      .where('entity_id', '=', edge.id)
      .execute();
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({
      principal_id: expect.any(String),
      metadata: { cause: 'claim_removal' },
    });

    // the revert of the section brings the claim back (same ID); then the edge can follow
    const history = (
      await s.me.get(`/api/v1/revisions?entity_type=section&entity_id=${sectionId}`)
    ).json<{ items: { id: string }[] }>();
    const original = history.items[history.items.length - 1]?.id ?? '';
    const reverted = await s.me.post(
      `/api/v1/revisions/${original}/revert`,
      { change_class: 'editorial' },
      ifMatch(await tokenOf(s, path)),
    );
    expect(reverted.status, reverted.text).toBe(200);
    expect((await s.me.get(`/api/v1/claims/${one}`)).status).toBe(200);
    const ready = await trashItem(s, edge.id);
    expect(ready.restorable).toBe(true);
    const restored = await restoreIt(s, edge.id, ready.revision);
    expect(restored.status, restored.text).toBe(200);
    const back = await s.me.get(`/api/v1/relationships/${edge.id}`);
    expect(back.status, back.text).toBe(200);
    expect(back.json<any>().target).toMatchObject({ entity_type: 'claim', id: one, state: 'live' });
    expect(await trashItem(s, edge.id)).toBeUndefined();
  });

  it('a purge of the edge removes it for good and a rejected removal (no token) trashes nothing', async () => {
    const { edge, sectionId } = await linked();
    const path = sectionPath(sectionId);
    const token = await tokenOf(s, path);
    const refused = await s.me.patch(path, request, ifMatch(token));
    expect(s.problemOf(refused, 409, 'state_conflict').errors?.[0]?.code).toBe(
      'dependents_require_confirmation',
    );
    expect(await trashItem(s, edge.id)).toBeUndefined();
    expect((await s.me.get(`/api/v1/relationships/${edge.id}`)).status).toBe(200);

    const dry = await s.me.patch(`${path}?dry_run=true`, request, ifMatch(token));
    expect(
      (
        await s.me.patch(path, request, {
          ...ifMatch(token),
          'x-confirmation-token': dry.json<any>().confirmation_token,
        })
      ).status,
    ).toBe(200);
    const item = await trashItem(s, edge.id);
    const purged = await purgeIt(s, edge.id, item.revision);
    expect(purged.status, purged.text).toBe(200);
    expect(purged.json<any>().counts.relationships).toBe(1);
    expect(await trashItem(s, edge.id)).toBeUndefined();
  });
});

describe('the audit entry of a purge carries the reason (D-076)', () => {
  const purgeAudit = (id: string) =>
    db()
      .selectFrom('audit_log')
      .select('metadata')
      .where('action', '=', 'trash.purged')
      .where('entity_id', '=', id)
      .executeTakeFirstOrThrow();

  it('is null when the owner gave none, and the text of the entry otherwise', async () => {
    const [plain, reasoned] = [await article(), await article()];
    const plainToken = (
      await trashIt(s, `/api/v1/articles/${plain.id}`, plain.revision)
    ).json<any>().revision;
    const reasonedToken = (
      await trashIt(s, `/api/v1/articles/${reasoned.id}`, reasoned.revision, {
        reason: 'Wrong%20topic%20%E2%80%93%20moved',
      })
    ).json<any>().revision;
    expect((await purgeIt(s, plain.id, plainToken)).status).toBe(200);
    expect((await purgeIt(s, reasoned.id, reasonedToken)).status).toBe(200);
    expect((await purgeAudit(plain.id)).metadata).toMatchObject({ reason: null });
    expect((await purgeAudit(reasoned.id)).metadata).toMatchObject({
      reason: 'Wrong topic – moved',
    });
  });
});

describe('folders and the records of a purge', () => {
  it('a folder with a live article cross-listed under it is not trashed, so a purge never drops the listing', async () => {
    const target = await makeFolder(s);
    const response = await s.me.post('/api/v1/articles', {
      title: 'Cross-listed',
      language: 'en',
      home_folder_id: folder,
      cross_listing_folder_ids: [target.id],
    });
    expect(response.status, response.text).toBe(201);
    // the token of a folder covers what it shows: read the current one
    const current = await tokenOf(s, `/api/v1/folders/${target.id}`);
    const refused = await trashIt(s, `/api/v1/folders/${target.id}`, current);
    expect(s.problemOf(refused, 409, 'state_conflict').errors?.[0]).toMatchObject({
      code: 'folder_not_empty',
      details: { cross_listed_articles: 1 },
    });
    const listing = await db()
      .selectFrom('article_cross_listing')
      .select('folder_id')
      .where('folder_id', '=', target.id)
      .execute();
    expect(listing).toHaveLength(1);
  });

  it('a purge removes the idempotency record that names the purged entity (a replay never returns it)', async () => {
    const key = `purge-replay-${String(next())}`;
    const first = await s.me.post(
      '/api/v1/articles',
      { title: 'Replayed', language: 'en', home_folder_id: folder },
      { 'idempotency-key': key },
    );
    expect(first.status, first.text).toBe(201);
    const id = first.json<any>().id;
    const trashed = await trashIt(s, `/api/v1/articles/${id}`, first.json<any>().revision);
    expect((await purgeIt(s, id, trashed.json<any>().revision)).status).toBe(200);
    const records = await db().selectFrom('idempotency_record').select('response').execute();
    expect(JSON.stringify(records)).not.toContain(id);
    // the same key is a new request now: a new article, not a replay of the purged one
    const replay = await s.me.post(
      '/api/v1/articles',
      { title: 'Replayed', language: 'en', home_folder_id: folder },
      { 'idempotency-key': key },
    );
    expect(replay.status, replay.text).toBe(201);
    expect(replay.json<any>().id).not.toBe(id);
    expect(replay.headers['idempotent-replayed']).toBeUndefined();
  });

  it('creating an article waits for a folder that is being trashed and then refuses it', async () => {
    const target = await makeFolder(s);
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let held: () => void = () => undefined;
    const holding = new Promise<void>((resolve) => {
      held = resolve;
    });
    // The folder trash in flight: the row is locked and marked, not yet committed.
    const trashing = db()
      .transaction()
      .execute(async (trx) => {
        await trx
          .updateTable('folder')
          .set({ trashed_at: new Date() })
          .where('id', '=', target.id)
          .execute();
        held();
        await gate;
      });
    await holding;
    const create = s.me.post('/api/v1/articles', {
      title: 'Racing',
      language: 'en',
      home_folder_id: target.id,
    });
    const early = await Promise.race([
      create.then(() => 'finished'),
      new Promise<string>((resolve) => {
        setTimeout(() => {
          resolve('waiting');
        }, 600);
      }),
    ]);
    expect(early).toBe('waiting'); // the share lock on the folder waits for the trash
    release();
    await trashing;
    const response = await create;
    expect(response.status, response.text).toBe(400);
    expect(response.json<any>().errors?.[0]?.code).toBe('invalid_reference');
  });
});
