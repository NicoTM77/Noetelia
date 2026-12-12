/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-assignment -- parsed JSON response bodies are checked against the contract schemas and then read untyped */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  createOpenApiValidators,
  loadOpenApi,
  type OpenApiValidators,
} from '../../../../packages/contract-tests/src/openapi-files.ts';
import { ApiError } from '../http/problem.ts';
import {
  provisionOwner,
  startHarness,
  type Harness,
  type HttpResult,
  type SessionState,
} from '../test/auth-harness.ts';
import { asOwner, insertFolder, insertMedia } from '../test/knowledge-support.ts';
import {
  cite,
  citeId,
  claimId,
  claimSpan,
  createSourceVia,
  MISSING_ID,
  prepareBody,
  type NewSource,
} from '../test/provenance-support.ts';
import { historicalProvenance } from './provenance.ts';
import { saveSectionChange } from './save.ts';
import { saveSourceChange } from './source-save.ts';
import { checkCsl } from './source-input.ts';

/**
 * Persistence and retrieval of claims, citations and their provenance, end to end on a real
 * PostgreSQL (card v0.2-5; D-014, D-015, D-052; docs/SOURCE_PROVENANCE.md; spec/markdown/
 * provenance-1.md): the rows derived from the body in the revision's transaction, the source pins
 * of every section revision, historical provenance after later source edits, validation of
 * citations at write time, and the removal rule of claims with dependents. Expected values are
 * written out by hand and read back through the REST contract and the database.
 */

let harness: Harness;
let owner: SessionState;
let me: ReturnType<typeof asOwner>;
let validators: OpenApiValidators;
let folder: string;
let principalId: string;
let alice: NewSource;
let bob: NewSource;

beforeAll(async () => {
  harness = await startHarness();
  owner = await provisionOwner(harness);
  me = asOwner(harness, owner);
  validators = createOpenApiValidators(loadOpenApi());
  folder = await insertFolder(harness.handle.db, { name: 'Provenance' });
  principalId = (
    await harness.handle.db
      .selectFrom('principal')
      .select('id')
      .where('kind', '=', 'session')
      .executeTakeFirstOrThrow()
  ).id;
  alice = await createSourceVia(me, {
    title: 'Plant Physiology',
    author: [{ family: 'Taiz', given: 'Lincoln' }],
    issued: { 'date-parts': [[2015]] },
  });
  bob = await createSourceVia(me, {
    title: 'The Calvin Cycle Revisited',
    author: [{ literal: 'B. Calvin' }],
    issued: { 'date-parts': [[1962]] },
    URL: 'https://example.org/calvin',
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
  errors?: {
    path: string;
    code: string;
    rule?: string;
    span?: unknown;
    details?: Record<string, any>;
  }[];
}

function problemOf(response: HttpResult, status: number, code: string): Problem {
  expect(response.status, response.text).toBe(status);
  const body = response.json<Problem>();
  expect(body.code).toBe(code);
  conforms('Problem', body);
  return body;
}

async function newArticle(document: string) {
  const response = await me.post('/api/v1/articles', {
    title: 'Photosynthesis',
    language: 'en',
    home_folder_id: folder,
    document: { source: document },
  });
  expect(response.status, response.text).toBe(201);
  return response.json<{
    id: string;
    sections: { id: string; revision: string; title: string }[];
  }>();
}

const counts = async () => {
  const db = harness.handle.db;
  const one = async (table: 'claim' | 'citation' | 'citation_source' | 'revision') =>
    Number(
      (
        await db
          .selectFrom(table)
          .select((eb) => eb.fn.countAll<string>().as('n'))
          .executeTakeFirstOrThrow()
      ).n,
    );
  return {
    claims: await one('claim'),
    citations: await one('citation'),
    citationSources: await one('citation_source'),
    revisions: await one('revision'),
  };
};

describe('claims and citations are derived from the body in the revision transaction', () => {
  it('stores an unsupported claim as a claim without citations; claims are explicit and never inferred', async () => {
    const article = await newArticle(
      [
        '# Light reactions',
        '',
        `${claimSpan(claimId(1), 'Chlorophyll absorbs red and blue light.')} This is the author's own sentence.`,
        '',
        'A paragraph with no marker at all.',
      ].join('\n'),
    );
    const section = article.sections[0]?.id ?? '';
    const rows = await harness.handle.db
      .selectFrom('claim')
      .selectAll()
      .where('section_id', '=', section)
      .execute();
    expect(rows.map((row) => [row.id, row.ordinal, row.text])).toEqual([
      [claimId(1), 0, 'Chlorophyll absorbs red and blue light.'],
    ]);
    const citations = await harness.handle.db
      .selectFrom('citation')
      .select('id')
      .where('section_id', '=', section)
      .execute();
    expect(citations).toEqual([]);
  });

  it('derives every kind of citation of a section body exactly as written', async () => {
    const body = [
      `${claimSpan(
        claimId(10),
        `Water boils at 100 °C.${cite({ id: citeId(10), sources: [`${alice.id}#pages=12..14`] })}`,
      )} The author adds a remark.`,
      '',
      `Sentence.${cite({ id: citeId(11), kind: 'synthesis', stance: 'qualifies', sources: [alice.id, `${bob.id}#chapter=3&figure=2b`], note: 'Two views.' })}`,
      '',
      `A :cite[wrapped quote]{${[
        `id=${citeId(12)}`,
        'kind=quote',
        `src="noetelia:source/${bob.id}#timestamp=61.5..90"`,
        'passage="The exact words."',
        'stance=contradicts',
      ].join(' ')}} inside prose.`,
      '',
      '::cite{' +
        [
          `id=${citeId(13)}`,
          'kind=quote',
          `src="noetelia:source/${alice.id}#paragraph=4"`,
          'passage="Line one."',
        ].join(' ') +
        '}',
    ].join('\n');
    const article = await newArticle(`# Evidence\n\n${body}`);
    const section = article.sections[0]?.id ?? '';

    const claims = await harness.handle.db
      .selectFrom('claim')
      .selectAll()
      .where('section_id', '=', section)
      .execute();
    expect(claims.map((c) => [c.id, c.ordinal, c.text])).toEqual([
      [claimId(10), 0, 'Water boils at 100 °C.'],
    ]);

    const citations = await harness.handle.db
      .selectFrom('citation')
      .selectAll()
      .where('section_id', '=', section)
      .orderBy('ordinal')
      .execute();
    expect(
      citations.map((c) => [c.id, c.claim_id, c.kind, c.stance, c.passage, c.note, c.ordinal]),
    ).toEqual([
      [citeId(10), claimId(10), 'paraphrase', 'supports', null, null, 0],
      [citeId(11), null, 'synthesis', 'qualifies', null, 'Two views.', 1],
      [citeId(12), null, 'quote', 'contradicts', 'The exact words.', null, 2],
      [citeId(13), null, 'quote', 'supports', 'Line one.', null, 3],
    ]);

    const sources = await harness.handle.db
      .selectFrom('citation_source')
      .selectAll()
      .where(
        'citation_id',
        'in',
        citations.map((c) => c.id),
      )
      .orderBy('citation_id')
      .orderBy('position')
      .execute();
    expect(sources.map((s) => [s.citation_id, s.position, s.source_id, s.locator_json])).toEqual([
      [citeId(10), 0, alice.id, { pages: { from: '12', to: '14' } }],
      [citeId(11), 0, alice.id, null],
      [citeId(11), 1, bob.id, { chapter: '3', figure: '2b' }],
      [citeId(12), 0, bob.id, { timestamp: { start: 61.5, end: 90 } }],
      [citeId(13), 0, alice.id, { paragraph: '4' }],
    ]);

    // ast_position points at the citation node of the STORED AST, with its sibling anchor
    const stored = await harness.handle.db
      .selectFrom('section')
      .select('body_ast')
      .where('id', '=', section)
      .executeTakeFirstOrThrow();
    for (const citation of citations) {
      const position = citation.ast_position as unknown as {
        pointer: string;
        start: number;
        end: number;
      };
      let node: any = stored.body_ast;
      for (const part of position.pointer.split('/').slice(1)) node = node[part];
      expect(node.id).toBe(citation.id);
      expect(node.anchor).toEqual({ start: position.start, end: position.end });
    }
  });

  it('pins the source revision in force on every section revision, sorted by source ID', async () => {
    const article = await newArticle(
      `# Pins\n\nOne.${cite({ id: citeId(20), sources: [bob.id] })} Two.${cite({ id: citeId(21), sources: [alice.id] })}\n\nOwn words.`,
    );
    const revision = await harness.handle.db
      .selectFrom('revision')
      .select('snapshot')
      .where('entity_type', '=', 'section')
      .where('entity_id', '=', article.sections[0]?.id ?? '')
      .executeTakeFirstOrThrow();
    const pins = [
      { source_id: alice.id, source_revision_id: alice.revision },
      { source_id: bob.id, source_revision_id: bob.revision },
    ].sort((a, b) => (a.source_id < b.source_id ? -1 : 1));
    expect((revision.snapshot as any).source_pins).toEqual(pins);
    expect((revision.snapshot as any).body.source).toContain('noetelia:source/');

    // a section that cites nothing pins nothing
    const plain = await newArticle('# Plain\n\nNo citations here.');
    const plainRevision = await harness.handle.db
      .selectFrom('revision')
      .select('snapshot')
      .where('entity_id', '=', plain.sections[0]?.id ?? '')
      .executeTakeFirstOrThrow();
    expect((plainRevision.snapshot as any).source_pins).toEqual([]);
  });

  it('serves claim.get and claim.list with the citations, kinds, stances, passages and locators', async () => {
    const article = await newArticle(
      `# Read model\n\n${claimSpan(claimId(30), `Plants fix carbon.${cite({ id: citeId(30), sources: [`${alice.id}#pages=7`] })}${cite({ id: citeId(31), kind: 'quote', stance: 'contradicts', passage: 'Not always.', sources: [`${bob.id}#section=Intro`] })}`)} Own text.`,
    );
    const section = article.sections[0]?.id ?? '';
    const response = await me.get(`/api/v1/claims/${claimId(30)}`);
    expect(response.status, response.text).toBe(200);
    const claim = response.json<Record<string, any>>();
    conforms('Claim', claim);
    expect(claim).toMatchObject({
      id: claimId(30),
      article_id: article.id,
      section_id: section,
      text: 'Plants fix carbon.',
      disputed: true, // a contradicts citation disputes the claim (D-015)
    });
    expect(claim['citations']).toEqual([
      {
        id: citeId(30),
        kind: 'paraphrase',
        stance: 'supports',
        passage: null,
        note: null,
        sources: [{ source_id: alice.id, locator: { pages: { from: '7', to: null } } }],
      },
      {
        id: citeId(31),
        kind: 'quote',
        stance: 'contradicts',
        passage: 'Not always.',
        note: null,
        sources: [{ source_id: bob.id, locator: { section: 'Intro' } }],
      },
    ]);
    expect(response.headers.etag).toBe(`"${String(claim['revision'])}"`);

    const list = await me.get(`/api/v1/claims?section_id=${section}`);
    const page = list.json<Record<string, any>>();
    conforms('ClaimPage', page);
    expect((page['items'] as { id: string }[]).map((c) => c.id)).toEqual([claimId(30)]);
  });

  it('the claim token changes when the claim changes and not when other text does', async () => {
    const article = await newArticle(
      `# Token\n\n${claimSpan(claimId(40), 'First wording.')} Rest.`,
    );
    const section = article.sections[0]?.id ?? '';
    const first = (await me.get(`/api/v1/claims/${claimId(40)}`)).json<{
      revision: string;
      updated_at: string;
      created_at: string;
    }>();

    // editing text outside the claim leaves the claim, its token and its updated_at unchanged
    harness.advance(60_000);
    await harness.handle.db.transaction().execute(async (trx) => {
      await saveSectionChange(trx, { now: harness.now(), principalId }, section, {
        body: await prepareBody(
          trx,
          section,
          `${claimSpan(claimId(40), 'First wording.')} Rest, edited.`,
        ),
        meta: { changeClass: 'editorial', reason: null },
      });
    });
    const unchanged = (await me.get(`/api/v1/claims/${claimId(40)}`)).json<typeof first>();
    expect(unchanged.revision).toBe(first.revision);
    expect(unchanged.updated_at).toBe(first.updated_at);

    // changing the claim's own text changes the token and updated_at, not created_at
    harness.advance(60_000);
    await harness.handle.db.transaction().execute(async (trx) => {
      await saveSectionChange(trx, { now: harness.now(), principalId }, section, {
        body: await prepareBody(trx, section, `${claimSpan(claimId(40), 'Second wording.')} Rest.`),
        meta: { changeClass: 'editorial', reason: null },
      });
    });
    const changed = (await me.get(`/api/v1/claims/${claimId(40)}`)).json<
      typeof first & { text: string }
    >();
    expect(changed.text).toBe('Second wording.');
    expect(changed.revision).not.toBe(first.revision);
    expect(changed.updated_at).not.toBe(first.updated_at);
    expect(changed.created_at).toBe(first.created_at);
  });
});

describe('historical provenance (D-052, provenance-1.md §5)', () => {
  it('a section revision keeps citing the source revision in force when it was written', async () => {
    const original = await createSourceVia(me, {
      title: 'Original Title',
      author: [{ family: 'Writer', given: 'First' }],
      issued: { 'date-parts': [[2001]] },
    });
    const article = await newArticle(
      `# History\n\nA statement.${cite({ id: citeId(50), sources: [`${original.id}#pages=5`] })}`,
    );
    const section = article.sections[0]?.id ?? '';
    const firstRevision = article.sections[0]?.revision ?? '';

    // the source is edited: a new revision with other bibliographic data
    harness.advance(60_000);
    const derived = checkCsl(
      { title: 'Corrected Title', issued: { 'date-parts': [[2002]] } },
      '/csl',
      [],
    );
    expect(derived).toBeDefined();
    const edited = await harness.handle.db.transaction().execute((trx) =>
      saveSourceChange(trx, { now: harness.now(), principalId }, original.id, {
        csl: { title: 'Corrected Title', issued: { 'date-parts': [[2002]] } },
        ...(derived === undefined ? {} : { derived }),
        meta: { changeClass: 'refined', reason: 'Corrected the title.' },
      }),
    );
    expect(edited.revisionId).not.toBe(original.revision);

    // source.get serves the new data and a new ETag; the section is untouched
    const current = (await me.get(`/api/v1/sources/${original.id}`)).json<Record<string, any>>();
    expect(current['title']).toBe('Corrected Title');
    expect(current['revision']).toBe(edited.revisionId);
    expect(current['citation_count']).toBe(1);

    // historical rendering of the first section revision still resolves to the first source revision
    const historic = await historicalProvenance(harness.handle.db, firstRevision);
    expect(historic?.sources).toEqual([
      {
        source_id: original.id,
        source_revision_id: original.revision,
        pinned: true,
        csl: {
          title: 'Original Title',
          author: [{ family: 'Writer', given: 'First' }],
          issued: { 'date-parts': [[2001]] },
        },
      },
    ]);
    expect(historic?.citations.map((c) => [c.id, c.sources[0]?.locator])).toEqual([
      [citeId(50), { pages: { from: '5', to: null } }],
    ]);

    // a new revision of the section pins the new source revision; the old revision does not change
    harness.advance(60_000);
    const second = await harness.handle.db.transaction().execute(async (trx) =>
      saveSectionChange(trx, { now: harness.now(), principalId }, section, {
        body: await prepareBody(
          trx,
          section,
          `A statement, reworded.${cite({ id: citeId(50), sources: [`${original.id}#pages=5`] })}`,
        ),
        meta: { changeClass: 'editorial', reason: null },
      }),
    );
    const latest = await historicalProvenance(harness.handle.db, second.revisionId);
    expect(latest?.sources).toMatchObject([
      { source_revision_id: edited.revisionId, pinned: true, csl: { title: 'Corrected Title' } },
    ]);
    const again = await historicalProvenance(harness.handle.db, firstRevision);
    expect(again?.sources[0]?.source_revision_id).toBe(original.revision);
  });

  it('pins the revision in force when a source edit overlaps the section write (no stale pin)', async () => {
    const source = await createSourceVia(me, { title: 'Contended source' });
    const article = await newArticle('# Contended\n\nPlain.');

    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let held: () => void = () => undefined;
    const holding = new Promise<void>((resolve) => {
      held = resolve;
    });
    // a source edit holds the row lock and commits only after the section write has started
    const edit = harness.handle.db.transaction().execute(async (trx) => {
      await trx.selectFrom('source').select('id').where('id', '=', source.id).forUpdate().execute();
      held();
      await gate;
      return saveSourceChange(trx, { now: harness.now(), principalId }, source.id, {
        notes: 'Edited while a section was being written.',
        meta: { changeClass: 'editorial', reason: null },
      });
    });
    await holding;
    const write = me.post(`/api/v1/articles/${article.id}/sections`, {
      title: 'Cites it',
      body_source: `Statement.${cite({ id: citeId(55), sources: [source.id] })}`,
      change_class: 'editorial',
    });
    const early = await Promise.race([
      write.then(() => 'finished'),
      new Promise<string>((resolve) => {
        setTimeout(() => {
          resolve('waiting');
        }, 600);
      }),
    ]);
    expect(early).toBe('waiting'); // the pin waits for the edit that holds the row
    release();
    const edited = await edit;
    const response = await write;
    expect(response.status, response.text).toBe(201);
    const section = response.json<{ revision: string }>();
    const snapshot = (await snapshotOf(section.revision)) as { source_pins: unknown };
    expect(snapshot.source_pins).toEqual([
      { source_id: source.id, source_revision_id: edited.revisionId },
    ]);
    const current = await harness.handle.db
      .selectFrom('source')
      .select('revision')
      .where('id', '=', source.id)
      .executeTakeFirstOrThrow();
    expect(current.revision).toBe(edited.revisionId);
  });

  it('falls back to the current revision, flagged, when a pinned revision is purged or never pinned', async () => {
    const source = await createSourceVia(me, { title: 'Soon Purged' });
    const article = await newArticle(
      `# Purge\n\nClaim.${cite({ id: citeId(60), sources: [source.id] })}`,
    );
    const revisionId = article.sections[0]?.revision ?? '';
    harness.advance(60_000);
    const edited = await harness.handle.db.transaction().execute((trx) =>
      saveSourceChange(trx, { now: harness.now(), principalId }, source.id, {
        notes: 'A note.',
        meta: { changeClass: 'editorial', reason: null },
      }),
    );

    // explicit purge of the pinned source revision (D-053): the pin is unavailable
    await harness.handle.db.deleteFrom('revision').where('id', '=', source.revision).execute();
    const purged = await historicalProvenance(harness.handle.db, revisionId);
    expect(purged?.sources).toMatchObject([
      {
        source_id: source.id,
        source_revision_id: edited.revisionId,
        pinned: false,
        reason: 'pin_unavailable',
      },
    ]);

    // a revision whose snapshot lacks the pin of a cited source: `not_pinned`
    await harness.handle.db
      .updateTable('revision')
      .set({ snapshot: JSON.stringify({ ...(await snapshotOf(revisionId)), source_pins: [] }) })
      .where('id', '=', revisionId)
      .execute();
    const unpinned = await historicalProvenance(harness.handle.db, revisionId);
    expect(unpinned?.sources).toMatchObject([
      { source_revision_id: edited.revisionId, pinned: false, reason: 'not_pinned' },
    ]);

    expect(await historicalProvenance(harness.handle.db, MISSING_ID)).toBeUndefined();
    expect(await historicalProvenance(harness.handle.db, edited.revisionId)).toBeUndefined(); // a source revision
  });
});

async function snapshotOf(revisionId: string): Promise<Record<string, unknown>> {
  const row = await harness.handle.db
    .selectFrom('revision')
    .select('snapshot')
    .where('id', '=', revisionId)
    .executeTakeFirstOrThrow();
  return row.snapshot as Record<string, unknown>;
}

describe('validation of citations at write time (§7; provenance-1.md §2)', () => {
  const sectionBody = (text: string) => `# Section\n\n${text}`;
  const post = (document: string) =>
    me.post('/api/v1/articles', {
      title: 'Invalid',
      language: 'en',
      home_folder_id: folder,
      document: { source: document },
    });

  it('rejects a citation of an unknown source and writes nothing', async () => {
    const before = await counts();
    const response = await post(
      sectionBody(`Text.${cite({ id: citeId(70), sources: [MISSING_ID] })}`),
    );
    const problem = problemOf(response, 400, 'invalid_request');
    expect(problem.errors).toMatchObject([
      { code: 'invalid_reference', rule: expect.stringMatching(/^NMD-E/), span: expect.anything() },
    ]);
    expect(await counts()).toEqual(before);
  });

  it('rejects a citation of a trashed source', async () => {
    const trashed = await createSourceVia(me, { title: 'Trashed' });
    await harness.handle.db
      .updateTable('source')
      .set({ trashed_at: harness.now() })
      .where('id', '=', trashed.id)
      .execute();
    const response = await post(
      sectionBody(`Text.${cite({ id: citeId(71), sources: [trashed.id] })}`),
    );
    // located like every other unresolved reference: the parser's layer 2 refuses it, with its span
    expect(problemOf(response, 400, 'invalid_request').errors).toMatchObject([
      {
        code: 'invalid_reference',
        rule: expect.stringMatching(/^NMD-E/u),
        span: expect.anything(),
      },
    ]);
  });

  it('refuses a source that is trashed between layer 2 and the pin, and writes nothing', async () => {
    const racing = await createSourceVia(me, { title: 'Trashed in between' });
    const article = await newArticle('# Racing\n\nPlain.');
    const section = article.sections[0]?.id ?? '';
    const before = await counts();
    const body = await prepareBody(
      harness.handle.db,
      section,
      `Text.${cite({ id: citeId(72), sources: [racing.id] })}`,
    );
    await harness.handle.db
      .updateTable('source')
      .set({ trashed_at: harness.now() })
      .where('id', '=', racing.id)
      .execute();
    await expect(
      harness.handle.db.transaction().execute(async (trx) =>
        saveSectionChange(trx, { now: harness.now(), principalId }, section, {
          body,
          meta: { changeClass: 'editorial', reason: null },
        }),
      ),
    ).rejects.toMatchObject({ code: 'invalid_request' });
    expect(await counts()).toEqual(before);
  });

  it.each([
    [
      'an unknown locator key',
      `src="noetelia:source/SRC#line=3"`,
      'invalid_locator',
      { reason: 'unknown_key' },
    ],
    [
      'a duplicate locator key',
      `src="noetelia:source/SRC#pages=1&pages=2"`,
      'invalid_locator',
      { reason: 'duplicate_key' },
    ],
    [
      'a reversed timestamp range',
      `src="noetelia:source/SRC#timestamp=9..3"`,
      'invalid_locator',
      { reason: 'range_order' },
    ],
    ['an empty fragment', `src="noetelia:source/SRC#"`, 'invalid_locator', { reason: 'empty' }],
    [
      'a source reference that is not a source',
      `src="noetelia:article/SRC"`,
      'invalid_source_reference',
      undefined,
    ],
  ])('reports %s as a located error', async (_name, attribute, code, details) => {
    const source = attribute.replace('SRC', alice.id);
    const response = await post(
      sectionBody(`Text.:cite{id=${citeId(72)} kind=paraphrase ${source}}`),
    );
    const problem = problemOf(response, 400, 'invalid_request');
    expect(problem.errors?.[0]).toMatchObject({ code, span: expect.anything() });
    if (details !== undefined) expect(problem.errors?.[0]?.details).toMatchObject(details);
  });

  it('requires the verbatim passage of a quote, the single source of a paraphrase and an anchor', async () => {
    const quote = await post(
      sectionBody(`Text.:cite{id=${citeId(73)} kind=quote src="noetelia:source/${alice.id}"}`),
    );
    expect(problemOf(quote, 400, 'invalid_request').errors?.[0]?.code).toBe('citation_passage');
    const two = await post(
      sectionBody(
        `Text.${cite({ id: citeId(74), kind: 'paraphrase', sources: [alice.id, bob.id] })}`,
      ),
    );
    expect(problemOf(two, 400, 'invalid_request').errors?.[0]?.code).toBe('citation_sources_count');
    const anchorless = await post(sectionBody(cite({ id: citeId(75), sources: [alice.id] })));
    expect(problemOf(anchorless, 400, 'invalid_request').errors?.[0]?.code).toBe(
      'citation_missing_anchor',
    );
  });

  it('refuses a claim or citation ID that belongs to another section', async () => {
    const first = await newArticle(
      sectionBody(
        claimSpan(claimId(80), `Claimed.${cite({ id: citeId(80), sources: [alice.id] })}`),
      ),
    );
    const before = await counts();
    const claimClash = await post(sectionBody(claimSpan(claimId(80), 'Same claim ID elsewhere.')));
    expect(problemOf(claimClash, 400, 'invalid_request').errors?.[0]).toMatchObject({
      code: 'id_conflict',
      details: { entity: 'claim', id: claimId(80) },
    });
    const citationClash = await post(
      sectionBody(`Elsewhere.${cite({ id: citeId(80), sources: [bob.id] })}`),
    );
    expect(problemOf(citationClash, 400, 'invalid_request').errors?.[0]).toMatchObject({
      code: 'id_conflict',
      details: { entity: 'citation', id: citeId(80) },
    });
    expect(await counts()).toEqual(before);
    // the first section still owns them
    const owner0 = await harness.handle.db
      .selectFrom('claim')
      .select('section_id')
      .where('id', '=', claimId(80))
      .executeTakeFirstOrThrow();
    expect(owner0.section_id).toBe(first.sections[0]?.id);
  });

  it('accepts 100 citations on one claim and refuses the 101st, located, so Claim.citations stays within its maxItems', async () => {
    const claimWith = (id: string, base: number, total: number): string =>
      claimSpan(
        id,
        Array.from(
          { length: total },
          (_value, index) =>
            `Text ${String(index)}.${cite({ id: citeId(base + index), sources: [alice.id] })}`,
        ).join(' '),
      );
    const before = await counts();
    const refused = problemOf(
      await post(sectionBody(claimWith(claimId(95), 2000, 101))),
      400,
      'invalid_request',
    );
    expect(refused.errors).toHaveLength(1);
    expect(refused.errors?.[0]).toMatchObject({
      path: '/document/source',
      code: 'too_many_items',
      details: { claim_id: claimId(95) },
    });
    expect(JSON.stringify(refused)).not.toContain('Text 5');
    expect(await counts()).toEqual(before);

    const article = await newArticle(sectionBody(claimWith(claimId(96), 3000, 100)));
    const claim = await me.get(`/api/v1/claims/${claimId(96)}`);
    expect(claim.status, claim.text).toBe(200);
    conforms('Claim', claim.json());
    expect(claim.json<{ citations: unknown[] }>().citations).toHaveLength(100);
    const page = await me.get(`/api/v1/claims?section_id=${article.sections[0]?.id ?? ''}`);
    expect(page.status, page.text).toBe(200);
    conforms('ClaimPage', page.json());
  });

  it('turns a race for the same new claim ID into one success and one id_conflict, never a 500', async () => {
    const make = (suffix: string) =>
      me.post('/api/v1/articles', {
        title: `Race ${suffix}`,
        language: 'en',
        home_folder_id: folder,
        document: { source: sectionBody(claimSpan(claimId(90), `Racing ${suffix}.`)) },
      });
    const results = await Promise.all([make('a'), make('b'), make('c')]);
    const statuses = results.map((r) => r.status).sort();
    expect(statuses.filter((s) => s === 201)).toHaveLength(1);
    for (const result of results.filter((r) => r.status !== 201)) {
      expect(problemOf(result, 400, 'invalid_request').errors?.[0]?.code).toBe('id_conflict');
    }
    const owners = await harness.handle.db
      .selectFrom('claim')
      .select('section_id')
      .where('id', '=', claimId(90))
      .execute();
    expect(owners).toHaveLength(1);
  });
});

describe('removing claims with dependents (D-014; API_SPECIFICATION.md §14.3)', () => {
  it('refuses a body that drops a cited claim until the removal is confirmed; history keeps the claim', async () => {
    const article = await newArticle(
      `# Removal\n\n${claimSpan(claimId(100), `Cited claim.${cite({ id: citeId(100), sources: [alice.id] })}`)}\n\n${claimSpan(claimId(101), 'Uncited claim.')}`,
    );
    const section = article.sections[0]?.id ?? '';
    const firstRevision = article.sections[0]?.revision ?? '';

    // dropping an uncited claim is fine
    harness.advance(1000);
    await harness.handle.db.transaction().execute(async (trx) =>
      saveSectionChange(trx, { now: harness.now(), principalId }, section, {
        body: await prepareBody(
          trx,
          section,
          claimSpan(claimId(100), `Cited claim.${cite({ id: citeId(100), sources: [alice.id] })}`),
        ),
        meta: { changeClass: 'editorial', reason: null },
      }),
    );
    expect((await me.get(`/api/v1/claims/${claimId(101)}`)).status).toBe(404);

    // dropping the cited claim: 409 with the claims and their dependents, nothing written
    const before = await counts();
    const refuse = async (confirm: boolean) =>
      harness.handle.db.transaction().execute(async (trx) =>
        saveSectionChange(trx, { now: harness.now(), principalId }, section, {
          body: await prepareBody(trx, section, 'The claim marker is gone.'),
          meta: { changeClass: 'editorial', reason: null },
          confirmClaimRemoval: confirm,
        }),
      );
    const error = await refuse(false).then(
      () => undefined,
      (caught: unknown) => caught,
    );
    expect(error).toBeInstanceOf(ApiError);
    expect((error as ApiError).code).toBe('state_conflict');
    expect((error as ApiError).errors).toEqual([
      expect.objectContaining({
        code: 'dependents_require_confirmation',
        location: 'body',
        path: '',
        details: {
          claim_ids: [claimId(100)],
          dependents: [{ entity_type: 'claim', kind: 'citation', count: 1 }],
        },
      }),
    ]);
    expect(await counts()).toEqual(before);
    expect((await me.get(`/api/v1/claims/${claimId(100)}`)).status).toBe(200);

    // confirmed: the claim and its derived rows are gone, the first revision still has them
    await refuse(true);
    expect((await me.get(`/api/v1/claims/${claimId(100)}`)).status).toBe(404);
    const remaining = await harness.handle.db
      .selectFrom('citation')
      .select('id')
      .where('section_id', '=', section)
      .execute();
    expect(remaining).toEqual([]);
    const historic = await historicalProvenance(harness.handle.db, firstRevision);
    expect(historic?.claims.map((c) => c.id)).toEqual([claimId(100), claimId(101)]);
    expect(historic?.citations.map((c) => c.id)).toEqual([citeId(100)]);
  });

  it('keeps the claim IDs and their citations when a section moves to another article', async () => {
    const source = await newArticle(
      `# Mover\n\n${claimSpan(claimId(110), `Moving claim.${cite({ id: citeId(110), sources: [bob.id] })}`)}`,
    );
    const target = await newArticle('# Target\n\nText.');
    const section = source.sections[0]?.id ?? '';
    await harness.handle.db.transaction().execute((trx) =>
      saveSectionChange(trx, { now: harness.now(), principalId }, section, {
        move: { articleId: target.id },
        meta: { changeClass: 'editorial', reason: null },
      }),
    );
    const claim = (await me.get(`/api/v1/claims/${claimId(110)}`)).json<Record<string, any>>();
    expect(claim['article_id']).toBe(target.id);
    expect(claim['section_id']).toBe(section);
    expect(claim['citations']).toHaveLength(1);
  });
});

describe('a failed or hostile write leaves no provenance behind', () => {
  it('rolls back the derived rows and the pins with the whole write', async () => {
    const article = await newArticle('# Atomic\n\nText.');
    const before = await counts();
    // a missing media reference in the same body makes the revision writer fail after the citation
    // rows were derived: nothing may remain
    const response = await me.post(`/api/v1/articles/${article.id}/sections`, {
      title: 'Broken',
      body_source: `Text.${cite({ id: citeId(120), sources: [alice.id] })}\n\n::image{media=${MISSING_ID} alt="x"}`,
      change_class: 'editorial',
    });
    expect(response.status).toBe(400);
    expect(await counts()).toEqual(before);
    await insertMedia(harness.handle.db, {
      id: '0193a5c4-7e10-7a3b-8c2d-4f5e6a7b8c77',
      state: 'pending',
      mediaType: null,
    });
    const pending = await me.post(`/api/v1/articles/${article.id}/sections`, {
      title: 'Pending media',
      body_source: `Text.${cite({ id: citeId(121), sources: [alice.id] })}\n\n::image{media=0193a5c4-7e10-7a3b-8c2d-4f5e6a7b8c77 alt="x"}`,
      change_class: 'editorial',
    });
    expect(pending.status, pending.text).toBe(409);
    expect(await counts()).toEqual(before);
    const orphans = await harness.handle.db
      .selectFrom('citation')
      .select('id')
      .where('id', 'in', [citeId(120), citeId(121)])
      .execute();
    expect(orphans).toEqual([]);
  });
});
