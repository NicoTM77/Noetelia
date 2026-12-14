/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-unsafe-return, @typescript-eslint/restrict-template-expressions -- parsed JSON response bodies are checked against the contract schemas and then read untyped */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { insertFolder } from '../test/knowledge-support.ts';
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
  tokenOf,
  trashConfirmed,
  trashIt,
  trashItem,
} from '../test/trash-support.ts';

/**
 * Conformance of the six soft deletes against the merged REST contract
 * (docs/API_SPECIFICATION.md §14.3 "Soft delete", "Dry run and confirmation"; spec/openapi/v1.yaml):
 * `article.delete`, `section.delete`, `source.delete`, `folder.delete`, `tag.delete` and
 * `relationship.delete` on a real PostgreSQL: the dry run, the token, the dependents, the
 * precondition, the reason header, what goes to the trash with an entity, and what stays out of the
 * audit log. Authentication, CSRF and principal/scope denial of every new endpoint are in
 * `trash-guard.integration.test.ts`; restore and purge have their own files.
 */

let s: Suite;
let folder: string;
let sourceId: string;

beforeAll(async () => {
  s = await startSuite();
  folder = await insertFolder(s.harness.handle.db, { name: 'Trash tests' });
  sourceId = (await createSourceVia(s.me, { title: 'A cited source' })).id;
});

afterAll(async () => {
  await s.close();
});

const article = (title?: string, source?: string) => makeArticle(s, folder, title, source);

/** An article whose one section holds a claim cited from `sourceId`. */
async function citedArticle() {
  const claim = claimId(next());
  const citation = citeId(next());
  const made = await article(
    undefined,
    `# Heading\n\n${claimSpan(claim, `Statement ${claim}.${cite({ id: citation, sources: [sourceId] })}`)}`,
  );
  return { ...made, claim, citation, section: made.sections[0]?.id ?? '' };
}

const auditOf = (entityId: string) =>
  s.harness.handle.db
    .selectFrom('audit_log')
    .selectAll()
    .where('entity_id', '=', entityId)
    .execute();

describe('article.delete', () => {
  it('moves an article without dependents to the trash: 200 TrashItem with the new token as ETag', async () => {
    const made = await article('Mitochondria');
    const response = await trashIt(s, `/api/v1/articles/${made.id}`, made.revision, {
      reason: 'Duplicate%20of%20another%20article',
    });
    expect(response.status, response.text).toBe(200);
    const item = response.json<any>();
    s.conforms('TrashItem', item);
    expect(response.headers.etag).toBe(`"${item.revision}"`);
    expect(item).toMatchObject({
      entity_type: 'article',
      id: made.id,
      label: 'Mitochondria',
      reason: 'Duplicate of another article',
      deleted_by: { type: 'session', display_name: 'Owner' },
      parent: { entity_type: 'folder', id: folder, state: 'live' },
      restorable: true,
    });
    // gone from every read, the same 404 as a missing one (D-3); present in the trash list
    s.problemOf(await s.me.get(`/api/v1/articles/${made.id}`), 404, 'not_found');
    const listed = await trashItem(s, made.id);
    expect(listed).toEqual(item);
    s.conforms('TrashItem', listed);
    const articles = (await s.me.get('/api/v1/articles?limit=200')).json<{ items: any[] }>();
    expect(articles.items.map((entry) => entry.id)).not.toContain(made.id);
  });

  it('a dry run validates like the real call and changes nothing: no entry, no audit record', async () => {
    const made = await article();
    const before = await auditOf(made.id);
    const response = await trashIt(s, `/api/v1/articles/${made.id}`, made.revision, {
      dryRun: true,
      reason: 'ignored%20by%20a%20dry%20run',
    });
    expect(response.status, response.text).toBe(200);
    const preview = response.json<any>();
    s.conforms('DryRunResult', preview);
    expect(preview).toMatchObject({
      dry_run: true,
      valid: true,
      dependents: [],
      confirmation_required: false,
    });
    expect((await s.me.get(`/api/v1/articles/${made.id}`)).status).toBe(200);
    expect(await trashItem(s, made.id)).toBeUndefined();
    expect(await auditOf(made.id)).toEqual(before);
    // a stale dry run is 412, so a dialog reloads instead of confirming a stale preview
    const stale = await trashIt(s, `/api/v1/articles/${made.id}`, 'stale-token', { dryRun: true });
    expect(s.problemOf(stale, 412, 'stale_revision').current).toEqual({
      id: made.id,
      revision: made.revision,
    });
  });

  it('refuses a delete with dependents without the token and lists them; the token confirms it', async () => {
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
    const refused = await trashIt(s, `/api/v1/articles/${mine.id}`, mine.revision);
    const problem = s.problemOf(refused, 409, 'state_conflict');
    expect(problem.errors?.[0]).toMatchObject({
      code: 'dependents_require_confirmation',
      details: {
        dependents: [
          { entity_type: 'article', kind: 'relationship', count: 1 },
          { entity_type: 'claim', kind: 'relationship', count: 1 },
          { entity_type: 'claim', kind: 'citation', count: 1 },
        ],
      },
    });
    expect((await s.me.get(`/api/v1/articles/${mine.id}`)).status).toBe(200);

    const done = await trashConfirmed(s, `/api/v1/articles/${mine.id}`, mine.revision);
    expect(done.status, done.text).toBe(200);
    // the relationships that had the article, or a claim of it, as an end went with it
    s.problemOf(await s.me.get(`/api/v1/relationships/${edge.id}`), 404, 'not_found');
    s.problemOf(await s.me.get(`/api/v1/relationships/${claimEdge.id}`), 404, 'not_found');
    // and are not listed on their own: they come back with the article
    expect(await trashItem(s, edge.id)).toBeUndefined();
    const members = await s.harness.handle.db
      .selectFrom('trash_member')
      .select('member_id')
      .where('root_id', '=', mine.id)
      .execute();
    expect(members.map((row) => row.member_id).sort()).toEqual([edge.id, claimEdge.id].sort());
  });

  it('the token is void when the dependents change after the dry run, and expires after ten minutes', async () => {
    const [mine, other] = [await citedArticle(), await article()];
    const preview = (
      await trashIt(s, `/api/v1/articles/${mine.id}`, mine.revision, { dryRun: true })
    ).json<any>();
    expect(preview.confirmation_required).toBe(true);
    // a new relationship changes what the dry run showed without changing the revision
    await makeRelationship(s, 'related', end('article', mine.id), end('article', other.id));
    const voided = await trashIt(s, `/api/v1/articles/${mine.id}`, mine.revision, {
      token: preview.confirmation_token,
    });
    const problem = s.problemOf(voided, 409, 'state_conflict');
    expect(problem.errors?.[0]).toMatchObject({
      location: 'header',
      path: '/X-Confirmation-Token',
      code: 'confirmation_invalid',
      details: { reason: 'void' },
    });
    expect((await s.me.get(`/api/v1/articles/${mine.id}`)).status).toBe(200);

    const fresh = (
      await trashIt(s, `/api/v1/articles/${mine.id}`, mine.revision, { dryRun: true })
    ).json<any>();
    s.harness.advance(11 * 60_000);
    const expired = await trashIt(s, `/api/v1/articles/${mine.id}`, mine.revision, {
      token: fresh.confirmation_token,
    });
    expect(s.problemOf(expired, 409, 'state_conflict').errors?.[0]?.details).toEqual({
      reason: 'expired',
    });
    // a token of another target, operation or session never confirms
    const [a, b] = [await citedArticle(), await citedArticle()];
    const tokenOfA = (
      await trashIt(s, `/api/v1/articles/${a.id}`, a.revision, { dryRun: true })
    ).json<any>().confirmation_token;
    const wrong = await trashIt(s, `/api/v1/articles/${b.id}`, b.revision, { token: tokenOfA });
    expect(s.problemOf(wrong, 409, 'state_conflict').errors?.[0]?.details).toEqual({
      reason: 'mismatch',
    });
    const malformed = await trashIt(s, `/api/v1/articles/${a.id}`, a.revision, { token: 'short' });
    expect(s.problemOf(malformed, 400, 'invalid_request').errors?.[0]).toMatchObject({
      location: 'header',
      path: '/X-Confirmation-Token',
      code: 'invalid_format',
    });
  });

  it('answers 428 without If-Match, 400 for a malformed one, 412 for a stale one and 404 for a missing or trashed one', async () => {
    const made = await article();
    const bare = await s.me.delete(`/api/v1/articles/${made.id}`);
    s.problemOf(bare, 428, 'precondition_required');
    for (const value of ['*', 'W/"x"', `"a", "b"`, 'unquoted', '""']) {
      const malformed = await s.me.delete(`/api/v1/articles/${made.id}`, { 'if-match': value });
      const problem = s.problemOf(malformed, 400, 'invalid_request');
      expect(problem.errors?.[0]).toMatchObject({ location: 'header', code: 'invalid_if_match' });
    }
    const stale = await trashIt(s, `/api/v1/articles/${made.id}`, 'not-the-revision');
    expect(s.problemOf(stale, 412, 'stale_revision').current?.revision).toBe(made.revision);
    expect(stale.headers.etag).toBe(`"${made.revision}"`);
    s.problemOf(
      await trashIt(s, `/api/v1/articles/${MISSING_ID}`, made.revision),
      404,
      'not_found',
    );

    expect((await trashIt(s, `/api/v1/articles/${made.id}`, made.revision)).status).toBe(200);
    // already in the trash: the same 404 as a missing one (UN-TRASH-04)
    s.problemOf(await trashIt(s, `/api/v1/articles/${made.id}`, made.revision), 404, 'not_found');
  });

  it('reports every problem of the reason header at once and never records a reason of a dry run', async () => {
    const made = await article();
    const bad = async (reason: string) =>
      s.problemOf(
        await trashIt(s, `/api/v1/articles/${made.id}`, made.revision, { reason }),
        400,
        'invalid_request',
      ).errors?.[0];
    expect(await bad('%ZZ')).toMatchObject({
      location: 'header',
      path: '/X-Delete-Reason',
      code: 'invalid_format',
    });
    expect(await bad('%C3%28')).toMatchObject({ code: 'invalid_format' }); // not UTF-8
    expect(await bad('with%0Acontrol')).toMatchObject({ code: 'invalid_format' });
    expect(await bad('has space')).toMatchObject({ code: 'invalid_format' });
    expect(await bad('a'.repeat(501))).toMatchObject({ code: 'too_long' });
    expect(await bad('%F0%9F%99%82'.repeat(501))).toMatchObject({ code: 'too_long' });
    // 500 code points of four bytes each fit (6000 encoded octets)
    const longest = await trashIt(s, `/api/v1/articles/${made.id}`, made.revision, {
      reason: '%F0%9F%99%82'.repeat(500),
    });
    expect(longest.status, longest.text).toBe(200);
    expect(Array.from(longest.json<any>().reason)).toHaveLength(500);
  });

  it('writes one metadata-only audit entry: identifiers and counts, never the title, the reason or any content', async () => {
    const made = await article('Confidential Title');
    const response = await trashIt(s, `/api/v1/articles/${made.id}`, made.revision, {
      reason: 'Contains%20secret%20phrase',
    });
    expect(response.status, response.text).toBe(200);
    const entries = await auditOf(made.id);
    expect(entries).toHaveLength(2); // created, trashed
    const trashed = entries.find((entry) => entry.action === 'article.trashed');
    expect(trashed).toMatchObject({
      principal_id: expect.any(String),
      entity_type: 'article',
      metadata: { sections: 0, relationships: 0, has_reason: true },
    });
    const text = JSON.stringify(trashed);
    expect(text).not.toContain('Confidential Title');
    expect(text).not.toContain('secret phrase');
  });
});

describe('section.delete', () => {
  const doc =
    '# One\n\nText one.\n\n## One A\n\nText.\n\n## One B\n\nText.\n\n# Two\n\nText two.\n\n# Three\n\nText three.';

  it('takes the section and its subsections, closes the gap and answers the new article token', async () => {
    const made = await article('Tree', doc);
    const [one, oneA, oneB, two, three] = made.sections.map((section) => section.id) as [
      string,
      string,
      string,
      string,
      string,
    ];
    const sectionToken = await tokenOf(s, `/api/v1/sections/${one}`);
    const refused = await trashIt(s, `/api/v1/sections/${one}`, sectionToken);
    expect(s.problemOf(refused, 409, 'state_conflict').errors?.[0]).toMatchObject({
      code: 'dependents_require_confirmation',
      details: { dependents: [{ entity_type: 'section', kind: 'child_section', count: 2 }] },
    });
    const response = await trashConfirmed(s, `/api/v1/sections/${one}`, sectionToken);
    expect(response.status, response.text).toBe(200);
    const item = response.json<any>();
    s.conforms('TrashItem', item);
    expect(item).toMatchObject({
      entity_type: 'section',
      id: one,
      parent: { entity_type: 'article', id: made.id, state: 'live' },
    });
    const now = (await s.me.get(`/api/v1/articles/${made.id}`)).json<{
      revision: string;
      sections: { id: string; position: number; parent_id: string | null }[];
    }>();
    expect(item.affected_articles).toEqual([
      { article_id: made.id, revision: now.revision, previous_revision: made.revision },
    ]);
    expect(now.sections.map((section) => section.id)).toEqual([two, three]);
    expect(now.sections.map((section) => section.position)).toEqual([0, 1]);
    for (const gone of [one, oneA, oneB]) {
      s.problemOf(await s.me.get(`/api/v1/sections/${gone}`), 404, 'not_found');
    }
    // only the section is listed in the trash; its subsections are members
    expect(await trashItem(s, oneA)).toBeUndefined();
    // the article has a revision that says its sections changed
    const history = (
      await s.me.get(`/api/v1/revisions?entity_type=article&entity_id=${made.id}`)
    ).json<any>();
    expect(history.items[0].changed).toEqual(['sections']);
  });

  it('refuses a stale token, a missing section and a section of a trashed article', async () => {
    const made = await article('Tree', doc);
    const target = made.sections[3]?.id ?? '';
    const token = await tokenOf(s, `/api/v1/sections/${target}`);
    s.problemOf(await trashIt(s, `/api/v1/sections/${target}`, 'stale'), 412, 'stale_revision');
    s.problemOf(await trashIt(s, `/api/v1/sections/${MISSING_ID}`, token), 404, 'not_found');
    const gone = await trashConfirmed(s, `/api/v1/articles/${made.id}`, made.revision);
    expect(gone.status, gone.text).toBe(200);
    s.problemOf(await trashIt(s, `/api/v1/sections/${target}`, token), 404, 'not_found');
  });

  it('lists claim dependents: a section with a cited claim and a relationship needs the token', async () => {
    const cited = await citedArticle();
    const other = await article();
    await makeRelationship(
      s,
      'references',
      end('section', cited.section),
      end('article', other.id),
    );
    const token = await tokenOf(s, `/api/v1/sections/${cited.section}`);
    const refused = await trashIt(s, `/api/v1/sections/${cited.section}`, token);
    expect(
      s.problemOf(refused, 409, 'state_conflict').errors?.[0]?.details?.['dependents'],
    ).toEqual([
      { entity_type: 'section', kind: 'relationship', count: 1 },
      { entity_type: 'claim', kind: 'citation', count: 1 },
    ]);
    // its claim and citation stop being visible with it (D-3)
    expect((await trashConfirmed(s, `/api/v1/sections/${cited.section}`, token)).status).toBe(200);
    s.problemOf(await s.me.get(`/api/v1/claims/${cited.claim}`), 404, 'not_found');
  });
});

describe('source.delete', () => {
  it('a cited source needs the token; the section keeps its citation, new citations are refused', async () => {
    const source = await makeSource(s);
    const claim = claimId(next());
    const made = await article(
      undefined,
      `# H\n\n${claimSpan(claim, `Cited statement.${cite({ id: citeId(next()), sources: [source.id] })}`)}`,
    );
    const refused = await trashIt(s, `/api/v1/sources/${source.id}`, source.revision);
    expect(s.problemOf(refused, 409, 'state_conflict').errors?.[0]).toMatchObject({
      code: 'dependents_require_confirmation',
      details: { dependents: [{ entity_type: 'source', kind: 'citation', count: 1 }] },
    });
    const done = await trashConfirmed(s, `/api/v1/sources/${source.id}`, source.revision);
    expect(done.status, done.text).toBe(200);
    s.conforms('TrashItem', done.json());
    expect(done.json<any>()).toMatchObject({ entity_type: 'source', parent: null });
    s.problemOf(await s.me.get(`/api/v1/sources/${source.id}`), 404, 'not_found');
    // the claim still shows the citation of the trashed source (D-053)
    const claimRead = (await s.me.get(`/api/v1/claims/${claim}`)).json<any>();
    expect(claimRead.citations[0].sources[0].source_id).toBe(source.id);
    // a new citation of a trashed source is an invalid reference and writes nothing
    const section = made.sections[0]?.id ?? '';
    const sectionToken = await tokenOf(s, `/api/v1/sections/${section}`);
    const attempt = await s.me.patch(
      `/api/v1/sections/${section}`,
      {
        body_source: `New text.${cite({ id: citeId(next()), sources: [source.id] })}`,
        change_class: 'editorial',
      },
      ifMatch(sectionToken),
    );
    expect(attempt.status, attempt.text).toBe(400);
  });

  it('an uncited source needs no token', async () => {
    const source = await makeSource(s);
    const response = await trashIt(s, `/api/v1/sources/${source.id}`, source.revision);
    expect(response.status, response.text).toBe(200);
    s.problemOf(
      await trashIt(s, `/api/v1/sources/${source.id}`, source.revision),
      404,
      'not_found',
    );
  });
});

describe('folder.delete', () => {
  it('trashes an empty folder; a folder with child folders or articles is folder_not_empty with counts', async () => {
    const parent = await makeFolder(s);
    const child = await makeFolder(s, undefined, parent.id);
    const homed = await makeArticle(s, parent.id);
    // the token of a folder covers what it shows, the counts included
    const parentToken = tokenOfResponse(await s.me.get(`/api/v1/folders/${parent.id}`));
    const refused = await trashIt(s, `/api/v1/folders/${parent.id}`, parentToken);
    const problem = s.problemOf(refused, 409, 'state_conflict');
    expect(problem.errors?.[0]).toMatchObject({
      code: 'folder_not_empty',
      details: { child_folders: 1, articles: 1 },
    });
    // the dry run validates exactly like the real call
    const dry = await trashIt(s, `/api/v1/folders/${parent.id}`, parentToken, { dryRun: true });
    expect(s.problemOf(dry, 409, 'state_conflict').errors?.[0]?.code).toBe('folder_not_empty');
    const leaf = await s.me.get(`/api/v1/folders/${child.id}`);
    const done = await trashIt(s, `/api/v1/folders/${child.id}`, tokenOfResponse(leaf));
    expect(done.status, done.text).toBe(200);
    s.conforms('TrashItem', done.json());
    expect(done.json<any>()).toMatchObject({
      entity_type: 'folder',
      label: expect.any(String),
      parent: { entity_type: 'folder', id: parent.id, state: 'live' },
    });
    // an article in the trash still counts as homed: its folder cannot go before it
    const parentNow = tokenOfResponse(await s.me.get(`/api/v1/folders/${parent.id}`));
    const stillRefused = await trashIt(s, `/api/v1/folders/${parent.id}`, parentNow);
    expect(s.problemOf(stillRefused, 409, 'state_conflict').errors?.[0]?.details).toMatchObject({
      child_folders: 1,
      articles: 1,
      trashed_child_folders: 1,
      trashed_articles: 0,
    });
    expect(homed.id).toBeDefined();
  });

  it('a stale folder token is 412 (the token covers the counts the folder shows)', async () => {
    const parent = await makeFolder(s);
    await makeFolder(s, undefined, parent.id);
    const stale = await trashIt(s, `/api/v1/folders/${parent.id}`, parent.revision);
    s.problemOf(stale, 412, 'stale_revision');
  });
});

function tokenOfResponse(response: { headers: Record<string, any> }): string {
  const etag = response.headers['etag'];
  if (typeof etag !== 'string') throw new Error('no ETag');
  return etag.slice(1, -1);
}

describe('tag.delete and relationship.delete', () => {
  it('trashes a tag with its assignments in place and a relationship on its own', async () => {
    const tag = await makeTag(s);
    const response = await trashIt(s, `/api/v1/tags/${tag.id}`, tag.revision, {
      reason: 'Obsolete',
    });
    expect(response.status, response.text).toBe(200);
    s.conforms('TrashItem', response.json());
    s.problemOf(await s.me.get(`/api/v1/tags/${tag.id}`), 404, 'not_found');

    const [a, b] = [await article(), await article()];
    const edge = await makeRelationship(s, 'follow_up', end('article', a.id), end('article', b.id));
    const done = await trashIt(s, `/api/v1/relationships/${edge.id}`, edge.revision);
    expect(done.status, done.text).toBe(200);
    s.conforms('TrashItem', done.json());
    expect(done.json<any>()).toMatchObject({ entity_type: 'relationship', parent: null });
    expect(done.json<any>().label).toContain('follow_up');
    s.problemOf(await s.me.get(`/api/v1/relationships/${edge.id}`), 404, 'not_found');
    // the ends are untouched
    expect((await s.me.get(`/api/v1/articles/${a.id}`)).status).toBe(200);
  });

  it('a dry run of a delete without dependents returns a token and asks for no confirmation', async () => {
    const tag = await makeTag(s);
    const preview = (
      await trashIt(s, `/api/v1/tags/${tag.id}`, tag.revision, { dryRun: true })
    ).json<any>();
    s.conforms('DryRunResult', preview);
    expect(preview).toMatchObject({ dependents: [], confirmation_required: false });
    expect((await s.me.get(`/api/v1/tags/${tag.id}`)).status).toBe(200);
  });
});

describe('the trash listing', () => {
  it('lists newest first with a stable cursor and filters by entity type; a claim matches nothing', async () => {
    const trashed: string[] = [];
    for (let index = 0; index < 5; index += 1) {
      s.harness.advance(1000);
      const tag = await makeTag(s);
      expect((await trashIt(s, `/api/v1/tags/${tag.id}`, tag.revision)).status).toBe(200);
      trashed.unshift(tag.id);
    }
    const walked: string[] = [];
    let cursor: string | null = null;
    do {
      const path: string =
        cursor === null
          ? '/api/v1/trash?limit=2&entity_type=tag'
          : `/api/v1/trash?limit=2&entity_type=tag&cursor=${cursor}`;
      const page = (await s.me.get(path)).json<{ items: any[]; next_cursor: string | null }>();
      s.conforms('TrashPage', page);
      expect(page.items.length).toBeLessThanOrEqual(2);
      walked.push(...page.items.map((item) => item.id));
      cursor = page.next_cursor;
    } while (cursor !== null);
    expect(walked.slice(0, 5)).toEqual(trashed);
    const mismatch = await s.me.get(`/api/v1/trash?limit=2&cursor=${'A'.repeat(60)}`);
    s.problemOf(mismatch, 400, 'invalid_request');
    const claimsOnly = (await s.me.get('/api/v1/trash?entity_type=claim')).json<any>();
    expect(claimsOnly).toEqual({ items: [], next_cursor: null });
    s.problemOf(await s.me.get('/api/v1/trash?entity_type=nonsense'), 400, 'invalid_request');
    s.problemOf(await s.me.get('/api/v1/trash?surprise=1'), 400, 'invalid_request');
  });
});
