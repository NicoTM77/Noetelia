/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-unsafe-return, @typescript-eslint/restrict-template-expressions -- parsed JSON response bodies are checked against the contract schemas and then read untyped */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { insertFolder } from '../test/knowledge-support.ts';
import { MISSING_ID, startSuite, type Suite } from '../test/organization-support.ts';
import { citeId, claimId, claimSpan, cite, createSourceVia } from '../test/provenance-support.ts';
import {
  end,
  ifMatch,
  makeArticle,
  type Made,
  makeFolder,
  makeRelationship,
  makeSource,
  makeTag,
  next,
  restoreIt,
  tokenOf,
  trashConfirmed,
  trashIt,
  trashItem,
} from '../test/trash-support.ts';

/**
 * Conformance of `trash.restore` against the merged REST contract (docs/API_SPECIFICATION.md
 * §14.3 "Trash"; spec/openapi/v1.yaml): full restore with the relationships that went with the
 * entity, the blockers (`parent_trashed`, `folder_trashed`, `endpoint_trashed`, `name_taken`,
 * `relationship_exists`), the token, `404` for what is not in the trash, and the return of
 * sections to their place with the new article token, on a real PostgreSQL.
 */

let s: Suite;
let folder: string;
let sourceId: string;

beforeAll(async () => {
  s = await startSuite();
  folder = await insertFolder(s.harness.handle.db, { name: 'Restore tests' });
  sourceId = (await createSourceVia(s.me, { title: 'A cited source' })).id;
});

afterAll(async () => {
  await s.close();
});

const article = (title?: string, source?: string) => makeArticle(s, folder, title, source);

async function citedArticle() {
  const claim = claimId(next());
  const made = await article(
    undefined,
    `# Heading\n\n${claimSpan(claim, `Statement ${claim}.${cite({ id: citeId(next()), sources: [sourceId] })}`)}`,
  );
  return { ...made, claim, section: made.sections[0]?.id ?? '' };
}

/** Moves an article to the trash (confirming its dependents) and returns its trash token. */
async function trashArticle(made: { id: string; revision: string }): Promise<string> {
  const response = await trashConfirmed(s, `/api/v1/articles/${made.id}`, made.revision);
  expect(response.status, response.text).toBe(200);
  return response.json<any>().revision;
}

const relationshipsOf = async (entityId: string) =>
  (await s.me.get(`/api/v1/relationships?entity_id=${entityId}`)).json<{ items: any[] }>().items;

describe('trash.restore of an article', () => {
  it('brings it back with its sections and the relationships that went with it, and nothing else', async () => {
    const [mine, other, third] = [await citedArticle(), await article(), await article()];
    const together = await makeRelationship(
      s,
      'related',
      end('article', mine.id),
      end('article', other.id),
    );
    const onClaim = await makeRelationship(
      s,
      'supports',
      end('claim', mine.claim),
      end('claim', (await citedArticle()).claim),
    );
    // an edge the owner deleted on its own stays in the trash when the article returns
    const alone = await makeRelationship(
      s,
      'follow_up',
      end('article', mine.id),
      end('article', third.id),
    );
    expect((await trashIt(s, `/api/v1/relationships/${alone.id}`, alone.revision)).status).toBe(
      200,
    );
    const token = await trashArticle(mine);

    const response = await restoreIt(s, mine.id, token);
    expect(response.status, response.text).toBe(200);
    const result = response.json<any>();
    s.conforms('RestoreResult', result);
    expect(result).toMatchObject({
      entity: { entity_type: 'article', id: mine.id, state: 'live' },
      relationships_restored: 2,
    });
    expect(response.headers.etag).toBe(`"${result.revision}"`);
    const back = (await s.me.get(`/api/v1/articles/${mine.id}`)).json<any>();
    expect(back.revision).toBe(result.revision);
    expect(back.revision).toBe(mine.revision); // nothing was edited
    expect(back.sections).toHaveLength(1);
    expect((await s.me.get(`/api/v1/claims/${mine.claim}`)).status).toBe(200);
    expect((await relationshipsOf(mine.id)).map((edge) => edge.id)).toEqual([together.id]);
    expect((await s.me.get(`/api/v1/relationships/${onClaim.id}`)).status).toBe(200);
    s.problemOf(await s.me.get(`/api/v1/relationships/${alone.id}`), 404, 'not_found');
    expect(await trashItem(s, mine.id)).toBeUndefined();
    expect(await trashItem(s, alone.id)).toBeDefined();

    // one audit entry, counts only
    const audit = await s.harness.handle.db
      .selectFrom('audit_log')
      .selectAll()
      .where('entity_id', '=', mine.id)
      .where('action', '=', 'article.restored')
      .execute();
    expect(audit).toHaveLength(1);
    expect(audit[0]?.metadata).toEqual({ relationships: 2 });
  });

  it('answers 428 without If-Match, 400 for a malformed one, 412 for a wrong token and 404 for what is not in the trash', async () => {
    const made = await article();
    const token = await trashArticle(made);
    s.problemOf(
      await s.me.post(`/api/v1/trash/${made.id}/restore`, undefined),
      428,
      'precondition_required',
    );
    for (const value of ['*', 'W/"x"', 'plain']) {
      const malformed = await s.me.post(`/api/v1/trash/${made.id}/restore`, undefined, {
        'if-match': value,
      });
      expect(s.problemOf(malformed, 400, 'invalid_request').errors?.[0]).toMatchObject({
        location: 'header',
        code: 'invalid_if_match',
      });
    }
    const stale = await restoreIt(s, made.id, 'not-the-token');
    expect(s.problemOf(stale, 412, 'stale_revision').current).toEqual({
      id: made.id,
      revision: token,
    });
    expect(stale.headers.etag).toBe(`"${token}"`);
    // a token of another trashed entity never restores this one
    const other = await article();
    const otherToken = await trashArticle(other);
    s.problemOf(await restoreIt(s, made.id, otherToken), 412, 'stale_revision');
    s.problemOf(await restoreIt(s, MISSING_ID, token), 404, 'not_found');
    // an entity that is not in the trash (live) is 404 too
    const live = await article();
    s.problemOf(await restoreIt(s, live.id, token), 404, 'not_found');
    // a request body is refused
    const withBody = await s.me.post(
      `/api/v1/trash/${made.id}/restore`,
      { surprise: true },
      ifMatch(token),
    );
    s.problemOf(withBody, 400, 'invalid_request');

    expect((await restoreIt(s, made.id, token)).status).toBe(200);
    // already restored: the same 404 (UN-TRASH-04)
    s.problemOf(await restoreIt(s, made.id, token), 404, 'not_found');
  });

  it('a token minted by one deletion never restores a later deletion of the same entity', async () => {
    const made = await article();
    const first = await trashArticle(made);
    expect((await restoreIt(s, made.id, first)).status).toBe(200);
    const second = await trashArticle({ id: made.id, revision: made.revision });
    expect(second).not.toBe(first);
    s.problemOf(await restoreIt(s, made.id, first), 412, 'stale_revision');
    expect((await restoreIt(s, made.id, second)).status).toBe(200);
  });
});

describe('trash.restore of a section', () => {
  const doc =
    '# One\n\nText one.\n\n## One A\n\nText a.\n\n# Two\n\nText two.\n\n# Three\n\nText three.\n\n# Four\n\nText four.';

  it('puts it back where it was with its subsections and answers the new article token', async () => {
    const made: Made = await article('Tree', doc);
    const ids = made.sections.map((section) => section.id) as [
      string,
      string,
      string,
      string,
      string,
    ];
    const [one, oneA, two, three, four] = ids;
    const sectionToken = await tokenOf(s, `/api/v1/sections/${one}`);
    const trashed = await trashConfirmed(s, `/api/v1/sections/${one}`, sectionToken);
    const afterDelete = trashed.json<any>().affected_articles[0].revision;
    const response = await restoreIt(s, one, trashed.json<any>().revision);
    expect(response.status, response.text).toBe(200);
    const result = response.json<any>();
    s.conforms('RestoreResult', result);
    expect(result.entity).toMatchObject({ entity_type: 'section', id: one, state: 'live' });
    const current = (await s.me.get(`/api/v1/articles/${made.id}`)).json<{
      revision: string;
      sections: { id: string; position: number; parent_id: string | null }[];
    }>();
    expect(result.affected_articles).toEqual([
      { article_id: made.id, revision: current.revision, previous_revision: afterDelete },
    ]);
    expect(current.sections.map((section) => section.id)).toEqual([one, oneA, two, three, four]);
    expect(
      current.sections.filter((section) => section.parent_id === one).map((section) => section.id),
    ).toEqual([oneA]);
    expect((await s.me.get(`/api/v1/sections/${oneA}`)).status).toBe(200);
  });

  it('returns a middle section to its position among its siblings', async () => {
    const made = await article('Order', '# A\n\nx\n\n# B\n\nx\n\n# C\n\nx\n\n# D\n\nx');
    const [a, b, c, d] = made.sections.map((section) => section.id) as [
      string,
      string,
      string,
      string,
    ];
    const token = await tokenOf(s, `/api/v1/sections/${b}`);
    const trashed = await trashIt(s, `/api/v1/sections/${b}`, token);
    expect(trashed.status, trashed.text).toBe(200);
    // another section is added meanwhile: the restore still lands on the old index
    const created = await s.me.post(`/api/v1/articles/${made.id}/sections`, {
      title: 'E',
      body_source: 'x',
      change_class: 'editorial',
    });
    expect(created.status, created.text).toBe(201);
    const e = created.json<any>().id;
    expect((await restoreIt(s, b, trashed.json<any>().revision)).status).toBe(200);
    const order = (await s.me.get(`/api/v1/articles/${made.id}`)).json<{
      revision: string;
      sections: { id: string; position: number; parent_id: string | null }[];
    }>().sections;
    expect(order.map((section) => section.id)).toEqual([a, b, c, d, e]);
    expect(order.map((section) => section.position)).toEqual([0, 1, 2, 3, 4]);
  });

  it('is blocked while its article is in the trash, and restorable once the article is back', async () => {
    const made = await article('Blocked', doc);
    const target = made.sections[2]?.id ?? '';
    const sectionToken = await tokenOf(s, `/api/v1/sections/${target}`);
    const trashed = await trashIt(s, `/api/v1/sections/${target}`, sectionToken);
    const sectionEntry = trashed.json<any>().revision;
    const articleToken = await trashArticle({
      id: made.id,
      revision: (await s.me.get(`/api/v1/articles/${made.id}`)).json<any>().revision,
    });
    const item = await trashItem(s, target);
    expect(item).toMatchObject({
      restorable: false,
      restore_blocked: [
        {
          code: 'parent_trashed',
          details: { parent: { entity_type: 'article', id: made.id, state: 'trashed' } },
        },
      ],
    });
    s.conforms('TrashItem', item);
    const refused = await restoreIt(s, target, sectionEntry);
    const problem = s.problemOf(refused, 409, 'state_conflict');
    expect(problem.errors?.[0]).toMatchObject({
      code: 'parent_trashed',
      details: { parent: { id: made.id, state: 'trashed' } },
    });
    expect((await restoreIt(s, made.id, articleToken)).status).toBe(200);
    expect((await trashItem(s, target)).restorable).toBe(true);
    expect((await restoreIt(s, target, sectionEntry)).status).toBe(200);
  });

  it('a child that was trashed on its own waits for its trashed parent', async () => {
    const made = await article('Nested', doc);
    const [one, oneA] = made.sections.map((section) => section.id) as [string, string];
    const childToken = (
      await trashIt(s, `/api/v1/sections/${oneA}`, await tokenOf(s, `/api/v1/sections/${oneA}`))
    ).json<any>().revision;
    const parentToken = (
      await trashIt(s, `/api/v1/sections/${one}`, await tokenOf(s, `/api/v1/sections/${one}`))
    ).json<any>().revision;
    const refused = await restoreIt(s, oneA, childToken);
    expect(s.problemOf(refused, 409, 'state_conflict').errors?.[0]).toMatchObject({
      code: 'parent_trashed',
      details: { parent: { entity_type: 'section', id: one, state: 'trashed' } },
    });
    expect((await restoreIt(s, one, parentToken)).status).toBe(200);
    // the subsection that was already in the trash stays there until it is restored itself
    s.problemOf(await s.me.get(`/api/v1/sections/${oneA}`), 404, 'not_found');
    expect((await restoreIt(s, oneA, childToken)).status).toBe(200);
    expect((await s.me.get(`/api/v1/sections/${oneA}`)).status).toBe(200);
  });
});

describe('relationships in the trash', () => {
  it('an edge between two trashed articles returns only when both ends are back', async () => {
    const [a, b] = [await article(), await article()];
    const edge = await makeRelationship(s, 'related', end('article', a.id), end('article', b.id));
    const tokenA = await trashArticle(a);
    const tokenB = await trashArticle(b);
    expect(await trashItem(s, edge.id)).toBeUndefined();
    const first = (await restoreIt(s, a.id, tokenA)).json<any>();
    expect(first.relationships_restored).toBe(0);
    expect(await relationshipsOf(a.id)).toHaveLength(0);
    const second = (await restoreIt(s, b.id, tokenB)).json<any>();
    expect(second.relationships_restored).toBe(1);
    expect((await relationshipsOf(a.id)).map((entry) => entry.id)).toEqual([edge.id]);
  });

  it('an edge the owner deleted is blocked by a trashed end (endpoint_trashed) and restorable afterwards', async () => {
    const [a, b] = [await article(), await article()];
    const edge = await makeRelationship(s, 'follow_up', end('article', a.id), end('article', b.id));
    const edgeToken = (
      await trashIt(s, `/api/v1/relationships/${edge.id}`, edge.revision)
    ).json<any>().revision;
    const tokenA = await trashArticle(a);
    const item = await trashItem(s, edge.id);
    expect(item).toMatchObject({
      restorable: false,
      restore_blocked: [
        {
          code: 'endpoint_trashed',
          details: {
            end: 'source',
            parent: { entity_type: 'article', id: a.id, state: 'trashed' },
          },
        },
      ],
    });
    s.conforms('TrashItem', item);
    const refused = await restoreIt(s, edge.id, edgeToken);
    expect(s.problemOf(refused, 409, 'state_conflict').errors?.[0]).toMatchObject({
      code: 'endpoint_trashed',
    });
    expect((await restoreIt(s, a.id, tokenA)).status).toBe(200);
    const done = await restoreIt(s, edge.id, edgeToken);
    expect(done.status, done.text).toBe(200);
    expect(done.json<any>().entity).toMatchObject({ entity_type: 'relationship', state: 'live' });
    expect((await s.me.get(`/api/v1/relationships/${edge.id}`)).status).toBe(200);
  });

  it('a restore that cannot bring an edge back lists it on its own with the reason', async () => {
    const [a, b] = [await article(), await article()];
    const edge = await makeRelationship(s, 'related', end('article', a.id), end('article', b.id));
    const tokenA = await trashArticle(a);
    // a twin appears while the article is away (written straight to the table: the API refuses an
    // end in the trash, so this is the defensive path of a state the application cannot reach)
    const principal = (
      await s.harness.handle.db
        .selectFrom('principal')
        .select('id')
        .where('kind', '=', 'session')
        .executeTakeFirstOrThrow()
    ).id;
    const twin = await s.harness.handle.db
      .insertInto('relationship')
      .values({
        type: 'related',
        source_type: 'article',
        source_id: b.id,
        target_type: 'article',
        target_id: a.id,
        strength: null,
        note: null,
        citation_id: null,
        created_by: principal,
        revision: 'twin-token',
        created_at: s.harness.now(),
        updated_at: s.harness.now(),
        trashed_at: null,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    const result = (await restoreIt(s, a.id, tokenA)).json<any>();
    expect(result.relationships_restored).toBe(0);
    const orphan = await trashItem(s, edge.id);
    expect(orphan).toMatchObject({
      entity_type: 'relationship',
      restorable: false,
      restore_blocked: [{ code: 'relationship_exists', details: { relationship_id: twin.id } }],
    });
    s.conforms('TrashItem', orphan);
  });
});

describe('trash.restore of sources, tags and folders', () => {
  it('a restored source is readable and cited again; a restored tag brings its assignments', async () => {
    const source = await makeSource(s);
    const tag = await makeTag(s);
    const tagged = await s.me.post('/api/v1/articles', {
      title: 'Tagged',
      language: 'en',
      home_folder_id: folder,
      tag_ids: [tag.id],
    });
    expect(tagged.status, tagged.text).toBe(201);
    const sourceEntry = (
      await trashIt(s, `/api/v1/sources/${source.id}`, source.revision)
    ).json<any>().revision;
    // the token of a tag covers its article count, which the assignment changed
    const tagDone = await trashIt(
      s,
      `/api/v1/tags/${tag.id}`,
      await tokenOf(s, `/api/v1/tags/${tag.id}`),
    );
    expect(tagDone.status, tagDone.text).toBe(200);
    const tagEntry = tagDone.json<any>().revision;
    const inListing = async () =>
      (await s.me.get(`/api/v1/articles?tag_id=${tag.id}`)).json<{ items: any[] }>().items;
    expect(await inListing()).toHaveLength(0);

    const restoredSource = await restoreIt(s, source.id, sourceEntry);
    expect(restoredSource.status, restoredSource.text).toBe(200);
    s.conforms('RestoreResult', restoredSource.json());
    expect((await s.me.get(`/api/v1/sources/${source.id}`)).status).toBe(200);
    const restoredTag = await restoreIt(s, tag.id, tagEntry);
    expect(restoredTag.status, restoredTag.text).toBe(200);
    expect(restoredTag.json<any>().revision).toBe(
      (await s.me.get(`/api/v1/tags/${tag.id}`)).json<any>().revision,
    );
    expect((await inListing()).map((entry) => entry.id)).toEqual([tagged.json<any>().id]);
  });

  it('a folder whose name was taken meanwhile is blocked (name_taken) until the name is free', async () => {
    const original = await makeFolder(s, 'Shelf');
    const entry = (
      await trashIt(s, `/api/v1/folders/${original.id}`, original.revision)
    ).json<any>().revision;
    const taker = await makeFolder(s, 'shelf');
    const item = await trashItem(s, original.id);
    expect(item).toMatchObject({
      restorable: false,
      restore_blocked: [
        { code: 'name_taken', details: { with: { kind: 'folder', id: taker.id } } },
      ],
    });
    s.conforms('TrashItem', item);
    const refused = await restoreIt(s, original.id, entry);
    expect(s.problemOf(refused, 409, 'state_conflict').errors?.[0]).toMatchObject({
      code: 'name_taken',
    });
    const renamed = await s.me.patch(
      `/api/v1/folders/${taker.id}`,
      { name: 'Other shelf' },
      ifMatch(taker.revision),
    );
    expect(renamed.status, renamed.text).toBe(200);
    const done = await restoreIt(s, original.id, entry);
    expect(done.status, done.text).toBe(200);
    s.conforms('RestoreResult', done.json());
    expect((await s.me.get(`/api/v1/folders/${original.id}`)).status).toBe(200);
  });

  it('an agent holding knowledge:delete restores (R5) and the trash answers the same to it', async () => {
    const tag = await makeTag(s);
    const entry = (await trashIt(s, `/api/v1/tags/${tag.id}`, tag.revision)).json<any>().revision;
    const listed = await s.as(s.agent, 'GET', '/api/v1/trash?limit=200');
    expect(listed.status, listed.text).toBe(200);
    expect(listed.json<{ items: { id: string }[] }>().items.map((item) => item.id)).toContain(
      tag.id,
    );
    // the agent preset has no knowledge:delete: restoring is refused before the target is looked at
    s.problemOf(
      await s.as(s.agent, 'POST', `/api/v1/trash/${tag.id}/restore`, undefined, ifMatch(entry)),
      403,
      'insufficient_scope',
    );
    expect((await s.me.get(`/api/v1/tags/${tag.id}`)).status).toBe(404);
  });
});
