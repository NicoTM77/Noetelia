import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { provisionOwner, startHarness, type Harness } from '../test/auth-harness.ts';
import { asOwner, insertFolder, insertMedia } from '../test/knowledge-support.ts';
import { saveSectionChange } from './save.ts';
import { checkTexts, parseTexts, type PreparedText } from './text.ts';

/**
 * The media rules of a save, each pinned by the behaviour it forbids or requires
 * (MEDIA_STORAGE.md §2.1, §6.1, §8; noetelia-markdown-1.md §7.3):
 *
 * - a live copy of a type that no directive embeds (PDF, unknown type) is refused as
 *   `media_kind_mismatch`, whatever the directive, and nothing is written;
 * - a save touches the media rows it references (`unreferenced_since` is cleared), but never adds a
 *   reference to a withdrawn or retiring copy, nor to a live copy whose file is missing;
 * - a save that keeps a reference its predecessor revision already had may keep a missing file.
 */

let harness: Harness;
let me: ReturnType<typeof asOwner>;
let folder: string;
let principalId: string;

const id = (n: number): string => `0193a5c4-7e40-7a00-8000-${String(n).padStart(12, '0')}`;
const PDF = id(1);
const UNTYPED = id(2);
const WITHDRAWN = id(3);
const RETIRING = id(4);
const MISSING = id(5);
const LIVE = id(6);
const KEPT = id(7);
const NEW_MISSING = id(8);
const SINCE = new Date('2026-12-09T08:00:00.000Z');

beforeAll(async () => {
  harness = await startHarness();
  me = asOwner(harness, await provisionOwner(harness));
  folder = await insertFolder(harness.handle.db, { name: 'Media rules' });
  principalId = (
    await harness.handle.db
      .selectFrom('principal')
      .select('id')
      .where('kind', '=', 'session')
      .executeTakeFirstOrThrow()
  ).id;
  const db = harness.handle.db;
  await insertMedia(db, { id: PDF, mediaType: 'application/pdf' });
  await insertMedia(db, { id: UNTYPED, mediaType: null });
  await insertMedia(db, { id: WITHDRAWN, state: 'withdrawn', unreferencedSince: SINCE });
  await insertMedia(db, { id: RETIRING, state: 'retiring', unreferencedSince: SINCE });
  await insertMedia(db, { id: MISSING, missing: true });
  await insertMedia(db, { id: LIVE, unreferencedSince: SINCE });
  await insertMedia(db, { id: KEPT });
  await insertMedia(db, { id: NEW_MISSING, missing: true });
});

afterAll(async () => {
  await harness.close();
});

interface Problem {
  code: string;
  errors?: { code: string; rule?: string; message: string }[];
  attachments?: { id: string; reason: string }[];
}

const article = async (source = '# One\n\nText.') => {
  const response = await me.post('/api/v1/articles', {
    title: 'Rules',
    language: 'en',
    home_folder_id: folder,
    document: { source },
  });
  expect(response.status, response.text).toBe(201);
  return response.json<{ id: string; revision: string; sections: { id: string }[] }>();
};

const countOf = async (table: 'media_reference' | 'section' | 'revision'): Promise<number> => {
  const row = await harness.handle.db
    .selectFrom(table)
    .select((eb) => eb.fn.countAll<string>().as('n'))
    .executeTakeFirstOrThrow();
  return Number(row.n);
};

const rowOf = (mediaId: string) =>
  harness.handle.db
    .selectFrom('media')
    .select(['unreferenced_since'])
    .where('id', '=', mediaId)
    .executeTakeFirstOrThrow();

const refsOf = async (sectionId: string) =>
  (
    await harness.handle.db
      .selectFrom('media_reference as r')
      .innerJoin('revision as v', 'v.id', 'r.revision_id')
      .select(['v.number', 'r.media_id'])
      .where('r.owner_id', '=', sectionId)
      .orderBy('v.number')
      .orderBy('r.media_id')
      .execute()
  ).map((row) => [row.number, row.media_id]);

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

describe('copies that no directive can embed', () => {
  const directives = (mediaId: string): [string, string][] => [
    ['image', `::image{media=${mediaId} alt="x"}`],
    ['audio', `::audio{media=${mediaId} title="x"}`],
    ['video', `::video{media=${mediaId} title="x"}`],
  ];

  for (const [label, mediaId] of [
    ['a PDF', PDF],
    ['a copy without a type', UNTYPED],
  ] as const) {
    for (const [name, directive] of directives(mediaId)) {
      it(`refuses ::${name} on ${label} through section.create and writes nothing`, async () => {
        const target = await article();
        const before = [
          await countOf('media_reference'),
          await countOf('section'),
          await countOf('revision'),
        ];
        const response = await me.post(`/api/v1/articles/${target.id}/sections`, {
          title: 'Embed',
          body_source: directive,
          change_class: 'editorial',
        });
        expect(response.status, response.text).toBe(400);
        const problem = response.json<Problem>();
        expect(problem.code).toBe('invalid_request');
        expect(problem.errors?.map((e) => [e.code, e.rule])).toEqual([
          ['media_kind_mismatch', 'NMD-E036'],
        ]);
        expect([
          await countOf('media_reference'),
          await countOf('section'),
          await countOf('revision'),
        ]).toEqual(before);
        const read = await me.get(`/api/v1/articles/${target.id}`);
        expect(read.headers.etag).toBe(`"${target.revision}"`);
      });
    }

    it(`refuses ${label} in the document of article.create`, async () => {
      const before = await countOf('media_reference');
      const response = await me.post('/api/v1/articles', {
        title: 'Rules',
        language: 'en',
        home_folder_id: folder,
        document: { source: `# One\n\n::image{media=${mediaId} alt="x"}` },
      });
      expect(response.status, response.text).toBe(400);
      expect(response.json<Problem>().errors?.[0]?.code).toBe('media_kind_mismatch');
      expect(await countOf('media_reference')).toBe(before);
    });
  }
});

describe('the media rows a save references (MEDIA_STORAGE.md §6.1)', () => {
  it('touches a live copy: the grace clock of an unreferenced copy is cleared', async () => {
    expect((await rowOf(LIVE)).unreferenced_since).toEqual(SINCE);
    const target = await article();
    const response = await me.post(`/api/v1/articles/${target.id}/sections`, {
      title: 'Uses media',
      body_source: `::image{media=${LIVE} alt="x"}`,
      change_class: 'editorial',
    });
    expect(response.status, response.text).toBe(201);
    expect((await rowOf(LIVE)).unreferenced_since).toBeNull();
  });

  for (const [state, mediaId] of [
    ['withdrawn', WITHDRAWN],
    ['retiring', RETIRING],
  ] as const) {
    it(`refuses a ${state} copy as retired, writes nothing and leaves its row alone`, async () => {
      const target = await article();
      const before = [
        await countOf('media_reference'),
        await countOf('section'),
        await countOf('revision'),
      ];
      const response = await me.post(`/api/v1/articles/${target.id}/sections`, {
        title: 'Uses media',
        body_source: `::image{media=${mediaId} alt="x"}`,
        change_class: 'editorial',
      });
      expect(response.status, response.text).toBe(409);
      const problem = response.json<Problem>();
      expect(problem.code).toBe('attachment_unavailable');
      expect(problem.attachments).toEqual([{ id: mediaId, reason: 'retired' }]);
      expect([
        await countOf('media_reference'),
        await countOf('section'),
        await countOf('revision'),
      ]).toEqual(before);
      expect((await rowOf(mediaId)).unreferenced_since).toEqual(SINCE);
    });
  }

  it('refuses a new reference to a live copy whose file is missing', async () => {
    const target = await article();
    const before = await countOf('media_reference');
    const response = await me.post(`/api/v1/articles/${target.id}/sections`, {
      title: 'Uses media',
      body_source: `::image{media=${MISSING} alt="x"}`,
      change_class: 'editorial',
    });
    expect(response.status, response.text).toBe(409);
    const problem = response.json<Problem>();
    expect(problem.code).toBe('attachment_unavailable');
    expect(problem.attachments).toEqual([{ id: MISSING, reason: 'file_missing' }]);
    expect(await countOf('media_reference')).toBe(before);
  });

  it('lets an edit keep an inherited reference whose file went missing, but not add one', async () => {
    const created = await article(`# One\n\n::image{media=${KEPT} alt="k"}`);
    const section = created.sections[0];
    if (section === undefined) throw new Error('no section');
    await harness.handle.db
      .updateTable('media')
      .set({ missing_since: SINCE })
      .where('id', '=', KEPT)
      .execute();

    const edit = (body: PreparedText) =>
      harness.handle.db.transaction().execute((trx) =>
        saveSectionChange(trx, { now: new Date(), principalId }, section.id, {
          body,
          meta: { changeClass: 'editorial', reason: null },
        }),
      );

    // adding a second reference to a missing copy while keeping the inherited one is refused whole
    const refused = await edit(
      await prepared(
        `::image{media=${KEPT} alt="k"}\n\n::image{media=${NEW_MISSING} alt="n"}`,
        section.id,
      ),
    ).catch((error: unknown) => error);
    expect(refused).toMatchObject({
      code: 'attachment_unavailable',
      members: { attachments: [{ id: NEW_MISSING, reason: 'file_missing' }] },
    });
    expect(await refsOf(section.id)).toEqual([[1, KEPT]]);

    // keeping only the inherited reference succeeds and is recorded for the new revision
    await edit(await prepared(`Changed.\n\n::image{media=${KEPT} alt="k"}`, section.id));
    expect(await refsOf(section.id)).toEqual([
      [1, KEPT],
      [2, KEPT],
    ]);
  });
});
