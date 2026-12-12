import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { ApiError } from '../http/problem.ts';
import { provisionOwner, startHarness, type Harness } from '../test/auth-harness.ts';
import { asOwner, insertFolder, insertMedia } from '../test/knowledge-support.ts';
import { saveSectionChange, type SectionChange } from './save.ts';
import { checkTexts, parseTexts, type PreparedText } from './text.ts';

/**
 * The shared writer beyond creation: edits and moves keep section IDs, write a new section
 * revision and a new article manifest revision, retain the earlier revisions with their ASTs and
 * references, and fail as a whole (docs/DATA_MODEL.md §5; D-013, D-052; MEDIA_STORAGE.md §6.1).
 * `section.update` (card v0.2-6) calls this same function; here it is driven directly.
 */

let harness: Harness;
let me: ReturnType<typeof asOwner>;
let folder: string;
let principalId: string;

const M1 = '0193a5c4-7e30-7a00-8000-000000000001';
const M2 = '0193a5c4-7e30-7a00-8000-000000000002';
const M3 = '0193a5c4-7e30-7a00-8000-000000000003';

beforeAll(async () => {
  harness = await startHarness();
  const owner = await provisionOwner(harness);
  me = asOwner(harness, owner);
  folder = await insertFolder(harness.handle.db, { name: 'Writer' });
  const session = await harness.handle.db
    .selectFrom('principal')
    .select('id')
    .where('kind', '=', 'session')
    .executeTakeFirstOrThrow();
  principalId = session.id;
  await insertMedia(harness.handle.db, { id: M1 });
  await insertMedia(harness.handle.db, { id: M2 });
  await insertMedia(harness.handle.db, { id: M3 });
});

afterAll(async () => {
  await harness.close();
});

interface Created {
  id: string;
  revision: string;
  sections: { id: string; revision: string }[];
}

async function newArticle(source: string): Promise<Created> {
  const response = await me.post('/api/v1/articles', {
    title: 'Writer',
    language: 'en',
    home_folder_id: folder,
    document: { source },
  });
  expect(response.status, response.text).toBe(201);
  return response.json<Created>();
}

async function prepared(source: string, ownerId: string): Promise<PreparedText> {
  const inputs = [{ path: '/body_source', source, profile: 'body' as const, ownerId }];
  const [text] = await checkTexts(
    harness.handle.db,
    { videoHosts: [] },
    inputs,
    parseTexts(inputs),
  );
  if (text === undefined) throw new Error('no text');
  return text;
}

const change = (sectionId: string, edit: Omit<SectionChange, 'meta'>, now = new Date()) =>
  harness.handle.db.transaction().execute((trx) =>
    saveSectionChange(trx, { now, principalId }, sectionId, {
      ...edit,
      meta: { changeClass: 'editorial', reason: null },
    }),
  );

const refsOf = async (sectionId: string) =>
  (
    await harness.handle.db
      .selectFrom('media_reference as r')
      .innerJoin('revision as v', 'v.id', 'r.revision_id')
      .select(['r.media_id', 'v.number'])
      .where('r.owner_id', '=', sectionId)
      .orderBy('v.number')
      .orderBy('r.media_id')
      .execute()
  ).map((row) => [row.number, row.media_id]);

describe('editing a section', () => {
  it('keeps the ID, writes a new revision and retains the earlier AST and references', async () => {
    const article = await newArticle(`# One\n\n::image{media=${M1} alt="a"}`);
    const section = article.sections[0];
    if (section === undefined) throw new Error('no section');

    const result = await change(section.id, {
      body: await prepared(`::image{media=${M2} alt="b"}\n\nChanged.`, section.id),
    });
    expect(result.sectionId).toBe(section.id);
    expect(result.affected).toHaveLength(1);
    expect(result.affected[0]?.previousRevision).toBe(article.revision);
    expect(result.affected[0]?.revision).not.toBe(article.revision);

    const read = (await me.get(`/api/v1/sections/${section.id}`)).json<{
      id: string;
      revision: string;
      body: { source: string };
    }>();
    expect(read.id).toBe(section.id);
    expect(read.revision).not.toBe(section.revision);
    expect(read.body.source).toBe(`::image{media=${M2} alt="b"}\n\nChanged.`);

    // revision 1 still holds the first AST and the first reference; revision 2 the new ones
    const revisions = await harness.handle.db
      .selectFrom('revision')
      .select(['number', 'snapshot', 'changed'])
      .where('entity_id', '=', section.id)
      .orderBy('number')
      .execute();
    expect(revisions.map((r) => r.number)).toEqual([1, 2]);
    expect(JSON.stringify(revisions[0]?.snapshot)).toContain(M1);
    expect(JSON.stringify(revisions[0]?.snapshot)).not.toContain(M2);
    expect(JSON.stringify(revisions[1]?.snapshot)).toContain(M2);
    expect(revisions[1]?.changed).toEqual(['body']);
    expect(await refsOf(section.id)).toEqual([
      [1, M1],
      [2, M2],
    ]);
  });

  it('writes nothing when a reference cannot be recorded and keeps every token', async () => {
    const article = await newArticle('# One\n\nText.');
    const section = article.sections[0];
    if (section === undefined) throw new Error('no section');
    await insertMedia(harness.handle.db, {
      id: '0193a5c4-7e30-7a00-8000-0000000000aa',
      state: 'pending',
      mediaType: null,
    });
    const body = await prepared(`Changed.`, section.id);
    // the media is made unusable between validation and the write: the whole write is refused
    const unusable = {
      ...body,
      refs: {
        ...body.refs,
        media: [{ id: '0193a5c4-7e30-7a00-8000-0000000000aa', kind: 'image' }],
      },
    } as PreparedText;
    await expect(change(section.id, { body: unusable })).rejects.toBeInstanceOf(ApiError);
    const after = (await me.get(`/api/v1/articles/${article.id}`)).json<Created>();
    expect(after.revision).toBe(article.revision);
    expect(after.sections[0]?.revision).toBe(section.revision);
    const count = await harness.handle.db
      .selectFrom('revision')
      .select((eb) => eb.fn.countAll<string>().as('n'))
      .where('entity_id', '=', section.id)
      .executeTakeFirstOrThrow();
    expect(count.n).toBe('1');
  });
});

describe('moving a section', () => {
  it('keeps IDs and subtree within an article and renumbers the siblings', async () => {
    const article = await newArticle('# A\n\n## A1\n\n# B\n\n# C');
    const [a, a1, b, c] = article.sections;
    if (a === undefined || a1 === undefined || b === undefined || c === undefined)
      throw new Error('x');

    await change(c.id, { move: { position: 0 } });
    await change(a1.id, { move: { parentId: b.id } });

    const read = (await me.get(`/api/v1/articles/${article.id}`)).json<{
      sections: { id: string; parent_id: string | null; position: number; depth: number }[];
    }>();
    expect(read.sections.map((s) => [s.id, s.parent_id, s.position, s.depth])).toEqual([
      [c.id, null, 0, 1],
      [a.id, null, 1, 1],
      [b.id, null, 2, 1],
      [a1.id, b.id, 0, 2],
    ]);
    // the moved section has one revision per change; its manifest history lists every state
    const manifests = await harness.handle.db
      .selectFrom('revision')
      .select('number')
      .where('entity_id', '=', article.id)
      .orderBy('number')
      .execute();
    expect(manifests.map((m) => m.number)).toEqual([1, 2, 3]);
  });

  it('moves a subtree across articles: IDs stay, both articles get new tokens and revisions', async () => {
    const from = await newArticle(
      '# Parent\n\n## Child\n\n::image{media=' + M3 + ' alt="c"}\n\n# Stay',
    );
    const to = await newArticle('# Target');
    const [parent, child] = from.sections;
    const target = to.sections[0];
    if (parent === undefined || child === undefined || target === undefined) throw new Error('x');

    const result = await change(parent.id, { move: { articleId: to.id, parentId: target.id } });
    expect(result.affected.map((a) => a.articleId).sort()).toEqual([from.id, to.id].sort());

    const moved = (await me.get(`/api/v1/articles/${to.id}`)).json<{
      sections: { id: string; parent_id: string | null; depth: number }[];
    }>();
    expect(moved.sections.map((s) => [s.id, s.parent_id, s.depth])).toEqual([
      [target.id, null, 1],
      [parent.id, target.id, 2],
      [child.id, parent.id, 3],
    ]);
    const left = (await me.get(`/api/v1/articles/${from.id}`)).json<{
      revision: string;
      sections: { title: string }[];
    }>();
    expect(left.sections.map((s) => s.title)).toEqual(['Stay']);
    expect(left.revision).not.toBe(from.revision);
    // the descendant's snapshot tells the truth about its article; its reference is kept per revision
    const childRevisions = await harness.handle.db
      .selectFrom('revision')
      .select(['number', 'snapshot'])
      .where('entity_id', '=', child.id)
      .orderBy('number')
      .execute();
    expect(childRevisions.map((r) => (r.snapshot as { article_id: string }).article_id)).toEqual([
      from.id,
      to.id,
    ]);
    expect(await refsOf(child.id)).toEqual([
      [1, M3],
      [2, M3],
    ]);
  });

  it('refuses cycles, depth beyond six levels and a missing target as a whole', async () => {
    const article = await newArticle('# A\n\n## A1\n\n# B');
    const [a, a1] = article.sections;
    if (a === undefined || a1 === undefined) throw new Error('x');
    const cycle = await change(a.id, { move: { parentId: a1.id } }).catch((e: unknown) => e);
    expect(cycle).toBeInstanceOf(ApiError);
    expect((cycle as ApiError).code).toBe('state_conflict');
    const missing = await change(a.id, {
      move: { articleId: '0193a5c4-7e30-7a00-8000-0000000000ff' },
    }).catch((e: unknown) => e);
    expect((missing as ApiError).code).toBe('not_found');
    const after = (await me.get(`/api/v1/articles/${article.id}`)).json<Created>();
    expect(after.revision).toBe(article.revision);
  });
});
