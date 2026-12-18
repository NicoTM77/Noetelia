/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-unsafe-return, @typescript-eslint/restrict-template-expressions -- parsed JSON response bodies are checked against the contract schemas and then read untyped */
import { composeDocument, parseDocument } from '@noetelia/content';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  createOpenApiValidators,
  loadOpenApi,
  type OpenApiValidators,
} from '../../../../packages/contract-tests/src/openapi-files.ts';
import { provisionOwner, startHarness, type Harness } from '../test/auth-harness.ts';
import { asOwner, insertFolder } from '../test/knowledge-support.ts';

/**
 * Authoring workflows end to end on a real PostgreSQL (card t_af343a84; FR-REV-001/002/006,
 * FR-KB-003/009/010; KNOWLEDGE_MAINTENANCE.md §7–8, API_SPECIFICATION.md §14.3):
 *
 * - Revision numbering: a title-only article has no revision, the first save with text is
 *   Revision 1 and History exposes the initial text; creating with a document is Revision 1.
 * - A save that changes nothing writes nothing; every real change, also one with an empty text
 *   diff, writes exactly one revision.
 * - A whole-article document is read back exactly as submitted (normalized line endings), also
 *   from the snapshots of its revisions, across section writes, reverts and legacy rows.
 */

let harness: Harness;
let me: ReturnType<typeof asOwner>;
let validators: OpenApiValidators;
let folder: string;
let other: string;

beforeAll(async () => {
  harness = await startHarness();
  me = asOwner(harness, await provisionOwner(harness));
  validators = createOpenApiValidators(loadOpenApi());
  folder = await insertFolder(harness.handle.db, { name: 'Authoring' });
  other = await insertFolder(harness.handle.db, { name: 'Elsewhere' });
});

afterAll(async () => {
  await harness.close();
});

const match = (token: string): Record<string, string> => ({ 'if-match': `"${token}"` });

function conforms(schema: string, value: unknown): void {
  const validate = validators.compile({ $ref: `#/components/schemas/${schema}` });
  expect(validate(value), JSON.stringify(validate.errors?.slice(0, 5))).toBe(true);
}

interface ArticleBody {
  id: string;
  revision: string;
  title: string;
  latest_revision: { id: string; number: number; changed: string[] } | null;
  tldr: { source: string } | null;
  sections: { id: string; revision: string; title: string; body: { source: string } }[];
  document?: { source: string; headings: { section_id: string; level: number }[] };
  save?: { revision_id: string | null; revision_number: number | null; headings: any[] };
}

async function create(
  extra: Record<string, unknown> = {},
  title = 'Authoring',
): Promise<ArticleBody> {
  const response = await me.post('/api/v1/articles', {
    title,
    language: 'en',
    home_folder_id: folder,
    ...extra,
  });
  expect(response.status, response.text).toBe(201);
  const body = response.json<ArticleBody>();
  conforms('Article', body);
  expect(response.headers.etag).toBe(`"${body.revision}"`);
  return body;
}

async function read(id: string): Promise<ArticleBody> {
  const response = await me.get(`/api/v1/articles/${id}?include=document`);
  expect(response.status, response.text).toBe(200);
  return response.json<ArticleBody>();
}

/** `article.update` with a whole document; the section IDs default to the article's own. */
async function save(
  article: ArticleBody,
  source: string,
  extra: Record<string, unknown> = {},
  ids?: (string | null)[],
) {
  const sectionIds = ids ?? article.document?.headings.map((heading) => heading.section_id) ?? [];
  const response = await me.patch(
    `/api/v1/articles/${article.id}`,
    { document: { source, section_ids: sectionIds }, change_class: 'editorial', ...extra },
    match(article.revision),
  );
  return response;
}

async function revisions(entityType: 'article' | 'section', id: string) {
  const response = await me.get(`/api/v1/revisions?entity_type=${entityType}&entity_id=${id}`);
  expect(response.status, response.text).toBe(200);
  return response.json<{ items: { id: string; number: number; changed: string[] }[] }>().items;
}

async function revisionOf(id: string) {
  const response = await me.get(`/api/v1/revisions/${id}`);
  expect(response.status, response.text).toBe(200);
  const body = response.json<any>();
  conforms('Revision', body);
  return body;
}

/** The document of an article revision composed from its snapshot, as the History view does. */
function composeSnapshot(snapshot: any): string {
  const sections = snapshot.sections as { section_id: string; snapshot: any }[];
  const known = new Set(sections.map((section) => section.section_id));
  const children = new Map<string | null, typeof sections>();
  for (const section of sections) {
    const parent =
      section.snapshot.parent_id !== null && known.has(section.snapshot.parent_id)
        ? section.snapshot.parent_id
        : null;
    children.set(parent, [...(children.get(parent) ?? []), section]);
  }
  const ordered: {
    level: number;
    title: string;
    body: string;
    layout: any;
  }[] = [];
  const visit = (parent: string | null, level: number): void => {
    const group = [...(children.get(parent) ?? [])].sort(
      (a, b) => a.snapshot.position - b.snapshot.position,
    );
    for (const section of group) {
      ordered.push({
        level,
        title: section.snapshot.title,
        body: section.snapshot.body.source,
        layout: section.snapshot.layout ?? null,
      });
      visit(section.section_id, level + 1);
    }
  };
  visit(null, 1);
  return composeDocument({
    tldr: snapshot.tldr?.source ?? null,
    layout: snapshot.layout ?? null,
    sections: ordered,
  });
}

async function auditOf(action: string, entityId: string) {
  return harness.handle.db
    .selectFrom('audit_log')
    .select(['action', 'revision_id'])
    .where('action', '=', action as any)
    .where('entity_id', '=', entityId)
    .execute();
}

const articleRevisionCount = async (id: string): Promise<number> =>
  Number(
    (
      await harness.handle.db
        .selectFrom('revision')
        .select((eb) => eb.fn.countAll<string>().as('n'))
        .where('entity_type', '=', 'article')
        .where('entity_id', '=', id)
        .executeTakeFirstOrThrow()
    ).n,
  );

// ----------------------------------------------------------------------------- initial save

describe('an article without text', () => {
  it('has no revision, a valid ETag and an audit entry: the creation consumes no number', async () => {
    const shell = await create();
    expect(shell.latest_revision).toBeNull();
    expect(shell.save).toMatchObject({ revision_id: null, revision_number: null });
    expect(await articleRevisionCount(shell.id)).toBe(0);
    expect(await revisions('article', shell.id)).toEqual([]);
    const created = await auditOf('article.created', shell.id);
    expect(created).toEqual([{ action: 'article.created', revision_id: null }]);

    const again = await read(shell.id);
    expect(again.revision).toBe(shell.revision);
    expect(again.latest_revision).toBeNull();
    expect(again.document?.source).toBe('');
    // the token is a valid, stable ETag: a conditional GET is `304`
    const conditional = await me.get(`/api/v1/articles/${shell.id}`, {
      'if-none-match': `"${shell.revision}"`,
    });
    expect(conditional.status).toBe(304);
  });

  it('is two shells, two tokens', async () => {
    const [a, b] = [await create(), await create()];
    expect(a.revision).not.toBe(b.revision);
  });

  it('makes the first save with text Revision 1, and History exposes the initial text', async () => {
    const shell = await create();
    const response = await save(shell, '# Intro\nFirst text.\n\n## Sub\n\nMore.', {}, [null, null]);
    expect(response.status, response.text).toBe(200);
    const saved = response.json<ArticleBody>();
    conforms('Article', saved);
    expect(saved.save?.revision_number).toBe(1);
    expect(saved.latest_revision?.number).toBe(1);
    expect(saved.revision).not.toBe(shell.revision);
    expect(response.headers.etag).toBe(`"${saved.revision}"`);
    // stable IDs: the sections the save created are the ones read back
    const read1 = await read(shell.id);
    expect(read1.sections.map((section) => section.id)).toEqual(
      saved.save?.headings.map((heading) => heading.section_id),
    );

    const list = await revisions('article', shell.id);
    expect(list.map((revision) => revision.number)).toEqual([1]);
    const first = await revisionOf(list[0]?.id ?? '');
    expect(first.snapshot.sections.map((s: any) => s.snapshot.body.source)).toEqual([
      'First text.',
      'More.',
    ]);
    expect(composeSnapshot(first.snapshot)).toBe('# Intro\nFirst text.\n\n## Sub\n\nMore.');
    // each section starts at its own Revision 1
    const sectionId = read1.sections[0]?.id ?? '';
    expect((await revisions('section', sectionId)).map((r) => r.number)).toEqual([1]);

    // the token of the shell is spent: a save that still holds it is stale
    const stale = await save(shell, '# Intro\nOverwrite.', {}, [read1.sections[0]?.id ?? '']);
    expect(stale.status).toBe(412);
    expect(stale.json<any>().code).toBe('stale_revision');
    // the creation audit entry is unchanged; the save is audited as an update with its revision
    expect(await auditOf('article.created', shell.id)).toHaveLength(1);
    expect(await auditOf('article.updated', shell.id)).toEqual([
      { action: 'article.updated', revision_id: saved.save?.revision_id },
    ]);
  });

  it('makes a TL;DR-only first save, and the seeded heading of the editor, Revision 1', async () => {
    const tldrOnly = await create();
    const first = await save(tldrOnly, 'Only a summary.');
    expect(first.json<ArticleBody>().save?.revision_number).toBe(1);

    const seeded = await create({}, 'Seeded');
    const heading = await save(seeded, '# Seeded\n\n', {}, [null]);
    expect(heading.status, heading.text).toBe(200);
    expect(heading.json<ArticleBody>().save?.revision_number).toBe(1);
    const next = await read(seeded.id);
    const typed = await save(next, '# Seeded\n\nNow with text.');
    expect(typed.json<ArticleBody>().save?.revision_number).toBe(2);
  });

  it('keeps Revision 1 for creating with a document, and for the first section.create', async () => {
    const withDocument = await create({ document: { source: '# One\n\nText.' } });
    expect(withDocument.save?.revision_number).toBe(1);
    expect(withDocument.latest_revision?.number).toBe(1);
    expect((await revisions('article', withDocument.id)).map((r) => r.number)).toEqual([1]);

    const shell = await create();
    const section = await me.post(`/api/v1/articles/${shell.id}/sections`, {
      title: 'Added',
      body_source: 'Body.',
      change_class: 'editorial',
    });
    expect(section.status, section.text).toBe(201);
    const affected = section.json<any>().affected_articles;
    expect(affected).toEqual([
      { article_id: shell.id, revision: expect.any(String), previous_revision: shell.revision },
    ]);
    expect((await read(shell.id)).latest_revision?.number).toBe(1);
  });

  it('treats a document without text like a title only', async () => {
    const blank = await create({ document: { source: '\n  \n' } });
    expect(blank.latest_revision).toBeNull();
    expect(await articleRevisionCount(blank.id)).toBe(0);
  });

  it('counts a metadata edit of a shell as a real change, then the text as the next revision', async () => {
    const shell = await create();
    const rename = await me.patch(
      `/api/v1/articles/${shell.id}`,
      { title: 'Renamed shell', change_class: 'editorial' },
      match(shell.revision),
    );
    expect(rename.status, rename.text).toBe(200);
    expect(rename.json<ArticleBody>().save?.revision_number).toBe(1);
    const renamed = await read(shell.id);
    const text = await save(renamed, '# A\n\nText.', {}, [null]);
    expect(text.json<ArticleBody>().save?.revision_number).toBe(2);
  });

  it('keeps the preconditions of a shell: missing If-Match is 428, a wrong one 412', async () => {
    const shell = await create();
    const body = { document: { source: '# A', section_ids: [null] }, change_class: 'editorial' };
    const missing = await me.patch(`/api/v1/articles/${shell.id}`, body);
    expect(missing.status).toBe(428);
    const wrong = await me.patch(`/api/v1/articles/${shell.id}`, body, match('not-the-token'));
    expect(wrong.status).toBe(412);
    expect(await articleRevisionCount(shell.id)).toBe(0);
  });

  it('can be deleted and restored like any article', async () => {
    const shell = await create();
    const deleted = await me.delete(
      `/api/v1/articles/${shell.id}?dry_run=true`,
      match(shell.revision),
    );
    expect(deleted.status, deleted.text).toBe(200);
    const token = deleted.json<any>().confirmation_token;
    const real = await me.delete(`/api/v1/articles/${shell.id}`, {
      ...match(shell.revision),
      ...(token === undefined ? {} : { 'x-confirmation-token': token }),
    });
    expect(real.status, real.text).toBe(200);
    expect((await me.get(`/api/v1/articles/${shell.id}`)).status).toBe(404);
    const item = (await me.get('/api/v1/trash?limit=200'))
      .json<{ items: any[] }>()
      .items.find((entry) => entry.id === shell.id);
    const restored = await me.post(
      `/api/v1/trash/${shell.id}/restore`,
      undefined,
      match(item.revision),
    );
    expect(restored.status, restored.text).toBe(200);
    const back = await read(shell.id);
    expect(back.revision).toBe(shell.revision);
    expect(back.latest_revision).toBeNull();
  });
});

// ------------------------------------------------------------------------------- no-op saves

describe('a save that changes nothing', () => {
  it.each([
    ['canonical', '# One\n\nText one.\n\n## Two\n\nText two.'],
    ['with the author formatting', '# One\nText one.\n\n\n## Two ##\n\n\n\nText two.\n'],
  ])('writes no revision, no token and no audit entry (%s)', async (_name, source) => {
    const article = await create({ document: { source } });
    const before = await read(article.id);
    expect(before.document?.source).toBe(source);
    const auditBefore = (await auditOf('article.updated', article.id)).length;

    const noop = await save(before, source);
    expect(noop.status, noop.text).toBe(200);
    const body = noop.json<ArticleBody>();
    expect(body.save).toMatchObject({ revision_id: null, revision_number: null });
    expect(body.revision).toBe(before.revision);
    expect(noop.headers.etag).toBe(`"${before.revision}"`);
    expect(body.latest_revision?.number).toBe(1);
    expect((await revisions('article', article.id)).map((r) => r.number)).toEqual([1]);
    for (const section of before.sections) {
      expect((await revisions('section', section.id)).map((r) => r.number)).toEqual([1]);
    }
    expect(await auditOf('article.updated', article.id)).toHaveLength(auditBefore);

    // saving what the reading view returns changes nothing either, and an unchanged save can be
    // repeated with the same token
    const again = await save(
      await read(article.id),
      (await read(article.id)).document?.source ?? '',
    );
    expect(again.json<ArticleBody>().save?.revision_number).toBeNull();
    expect((await read(article.id)).revision).toBe(before.revision);
  });

  it('treats CRLF line endings and a byte-order mark as the stored LF document', async () => {
    const article = await create({ document: { source: '# One\n\nText.\n\n## Two\n\nMore.' } });
    const before = await read(article.id);
    const noop = await save(before, '\uFEFF# One\r\n\r\nText.\r\n\r\n## Two\r\n\r\nMore.');
    expect(noop.json<ArticleBody>().save?.revision_number).toBeNull();
    expect((await read(article.id)).revision).toBe(before.revision);
    // a CRLF document is stored and read back with LF endings (the line-ending contract)
    const crlf = await create({ document: { source: '# One\r\n\r\nText.\r\nNext line' } });
    expect((await read(crlf.id)).document?.source).toBe('# One\n\nText.\nNext line');
  });

  it('writes nothing for a dry run, and a dry run of a real change writes nothing either', async () => {
    const article = await create({ document: { source: '# One\n\nText.' } });
    const before = await read(article.id);
    const dry = await me.patch(
      `/api/v1/articles/${article.id}?dry_run=true`,
      {
        document: {
          source: '# One\n\nText, edited.',
          section_ids: before.document?.headings.map((h) => h.section_id),
        },
        change_class: 'editorial',
      },
      match(before.revision),
    );
    expect(dry.status, dry.text).toBe(200);
    expect((await read(article.id)).revision).toBe(before.revision);
    expect(await articleRevisionCount(article.id)).toBe(1);
  });
});

describe('a save that changes something', () => {
  it('writes one revision for a text change, with the plain text diff', async () => {
    const article = await create({ document: { source: '# One\n\nText.' } });
    const before = await read(article.id);
    const edit = await save(before, '# One\n\nText, edited.');
    expect(edit.json<ArticleBody>().save?.revision_number).toBe(2);
    const list = await revisions('article', article.id);
    expect(list.map((r) => r.number)).toEqual([2, 1]);
    expect(list[0]?.changed).toEqual(['sections']);
    expect((await read(article.id)).sections[0]?.body.source).toBe('Text, edited.');
  });

  it('writes a revision for revisioned metadata although the text diff is empty', async () => {
    const article = await create({ document: { source: '# One\n\nText.' } });
    const before = await read(article.id);
    const source = before.document?.source ?? '';
    const sectionIds = before.document?.headings.map((h) => h.section_id);
    const patch = async (token: string, body: Record<string, unknown>) =>
      me.patch(
        `/api/v1/articles/${article.id}`,
        { document: { source, section_ids: sectionIds }, change_class: 'editorial', ...body },
        match(token),
      );

    const retitled = await patch(before.revision, { title: 'New title' });
    expect(retitled.status, retitled.text).toBe(200);
    expect(retitled.json<ArticleBody>().save?.revision_number).toBe(2);
    expect((await revisions('article', article.id))[0]?.changed).toEqual(['title']);

    const described = await patch(retitled.json<ArticleBody>().revision, {
      description: 'A description.',
    });
    expect(described.json<ArticleBody>().save?.revision_number).toBe(3);
    expect((await revisions('article', article.id))[0]?.changed).toEqual(['description']);

    const moved = await patch(described.json<ArticleBody>().revision, { home_folder_id: other });
    expect(moved.json<ArticleBody>().save?.revision_number).toBe(4);
    expect((await revisions('article', article.id))[0]?.changed).toEqual(['home_folder_id']);

    const unchanged = await patch(moved.json<ArticleBody>().revision, {
      title: 'New title',
      description: 'A description.',
      home_folder_id: other,
    });
    expect(unchanged.json<ArticleBody>().save?.revision_number).toBeNull();
    expect(await articleRevisionCount(article.id)).toBe(4);
  });

  it('writes a revision for a heading that moved, with an empty text diff', async () => {
    const article = await create({ document: { source: '# One\n\nA.\n\n# Two\n\nB.' } });
    const before = await read(article.id);
    const [one, two] = before.sections.map((s) => s.id) as [string, string];
    const swapped = await me.patch(
      `/api/v1/articles/${article.id}`,
      {
        document: { source: '# Two\n\nB.\n\n# One\n\nA.', section_ids: [two, one] },
        change_class: 'editorial',
      },
      match(before.revision),
    );
    expect(swapped.status, swapped.text).toBe(200);
    expect(swapped.json<ArticleBody>().save?.revision_number).toBe(2);
    expect((await read(article.id)).sections.map((s) => s.id)).toEqual([two, one]);
    // the sections keep their IDs and their own bodies
    expect((await read(article.id)).sections.map((s) => s.body.source)).toEqual(['B.', 'A.']);
  });

  it('counts whitespace the author changed as a real change, and only that change', async () => {
    const article = await create({ document: { source: '# One\n\nText.' } });
    let current = await read(article.id);
    // [source, `changed` of the article revision, whether a section revision is written]: what lies
    // between a heading and its text belongs to the section, the end of the document to the article
    const steps: [string, string[], boolean][] = [
      ['# One\nText.', ['sections'], true],
      ['# One\nText.\n', ['layout'], false],
      ['# One\n\n\nText.\n', ['sections'], true],
      ['# One\n\n\nText.\n\n', ['layout'], false],
      ['# One\n  \nText.\n\n', ['sections'], true],
      ['#  One #\n  \nText.\n\n', ['sections'], true],
    ];
    let expected = 1;
    let sectionRevisions = 1;
    for (const [source, changed, ofSection] of steps) {
      const response = await save(current, source);
      expect(response.status, response.text).toBe(200);
      expected += 1;
      expect(response.json<ArticleBody>().save?.revision_number, source).toBe(expected);
      current = await read(article.id);
      expect(current.document?.source).toBe(source);
      expect((await revisions('article', article.id))[0]?.changed, source).toEqual(changed);
      if (ofSection) sectionRevisions += 1;
      const own = await revisions('section', current.sections[0]?.id ?? '');
      expect(own, source).toHaveLength(sectionRevisions);
      if (ofSection) expect(own[0]?.changed, source).toEqual(['layout']);
    }
    expect(current.sections[0]?.body.source).toBe('Text.');
    expect(current.sections[0]?.title).toBe('One');
    // back to the canonical form is a change too (the whitespace was deliberate)
    const canonical = await save(current, '# One\n\nText.');
    expect(canonical.json<ArticleBody>().save?.revision_number).toBe(expected + 1);
    expect((await read(article.id)).document?.source).toBe('# One\n\nText.');
  });

  it('keeps conflict, confirmation and reason semantics', async () => {
    const article = await create({ document: { source: '# One\n\nText.' } });
    const before = await read(article.id);
    const ids = before.document?.headings.map((h) => h.section_id);
    // a stale token is `412` and writes nothing, also when the document would not change
    const stale = await me.patch(
      `/api/v1/articles/${article.id}`,
      {
        document: { source: before.document?.source, section_ids: ids },
        change_class: 'editorial',
      },
      match('stale'),
    );
    expect(stale.status).toBe(412);
    // `refined` needs a reason, also for a change of layout only
    const noReason = await me.patch(
      `/api/v1/articles/${article.id}`,
      { document: { source: '# One\nText.', section_ids: ids }, change_class: 'refined' },
      match(before.revision),
    );
    expect(noReason.status).toBe(400);
    expect((await read(article.id)).revision).toBe(before.revision);
    // `superseded` is previewed first
    const superseded = await me.patch(
      `/api/v1/articles/${article.id}`,
      {
        document: { source: '# One\nText.', section_ids: ids },
        change_class: 'superseded',
        reason: 'Layout',
      },
      match(before.revision),
    );
    expect(superseded.status).toBe(409);
    expect((await read(article.id)).revision).toBe(before.revision);
  });
});

// ------------------------------------------------------------------- Markdown round trip

describe('Markdown round trip', () => {
  const sources: [string, string][] = [
    ['a blank line after the heading', '# One\n\nText.\n\n## Two\n\nMore.'],
    ['no blank line after headings', '# One\nText.\n## Two\nMore.\n# Three\nLast.'],
    ['nested headings', '# A\n\n## B\n\n### C\n\nDeep.\n\n## D\n\n# E'],
    ['nested headings without any blank line', '# A\n## B\n### C\nDeep.\n## D\n# E'],
    ['several blank lines', '# One\n\n\n\nText.\n\n\n\n\n## Two\n\n\nMore.\n\n\n'],
    ['whitespace-only lines', '# One\n  \n\t\nText.\n \n## Two\n\t \nMore.\n  '],
    ['trailing spaces and tabs', '# One  \n\nText with two trailing spaces  \nnext\t\n'],
    ['a TL;DR with its blank lines', '\n\nSummary.\n\n\n# One\n\nText.'],
    ['a TL;DR directly above the heading', 'Summary.\n# One\nText.'],
    ['heading forms', '# Plain\n\n##  Spaced  ##\n\n  ### Indented\n\n#### Closed ####\n\n# Last'],
    ['a final newline', '# One\n\nText.\n'],
    [
      'code and a blank line inside it',
      '# One\n\n```text\n# not a heading\n\n\nstill code\n```\n\nAfter.',
    ],
    ['only a TL;DR', 'Just a summary.\n'],
    ['a heading and nothing else', '# Only'],
  ];

  it.each(sources)('reads back the exact source on create: %s', async (_name, source) => {
    const article = await create({ document: { source } });
    expect(article.save?.revision_number).toBe(1);
    expect((await read(article.id)).document?.source).toBe(source);
    // the snapshot of Revision 1 composes to the same source: no phantom change in History
    const first = (await revisions('article', article.id))[0];
    expect(composeSnapshot((await revisionOf(first?.id ?? '')).snapshot)).toBe(source);
  });

  it.each(sources)('reads back the exact source after a save: %s', async (_name, source) => {
    const shell = await create();
    const response = await save(
      shell,
      source,
      {},
      new Array((parseDocument(source) as any).document.sections.length).fill(null),
    );
    expect(response.status, response.text).toBe(200);
    const saved = response.json<ArticleBody>();
    expect(saved.save?.revision_number).toBe(1);
    expect((await read(shell.id)).document?.source).toBe(source);
    const first = (await revisions('article', shell.id))[0];
    expect(composeSnapshot((await revisionOf(first?.id ?? '')).snapshot)).toBe(source);
    // the headings answer matches the lines of the source read back
    const headings = (await read(shell.id)).document?.headings ?? [];
    expect(headings.map((h) => h.level)).toEqual(
      (parseDocument(source) as any).document.sections.map((s: any) => s.level),
    );
  });

  it('keeps the rendered structure: titles, bodies, depths and the AST are those of the text', async () => {
    const source = '#  One ##\n\n\nText *a*.\n\n## Two\nMore.\n';
    const article = await create({ document: { source } });
    const read1 = await read(article.id);
    expect(read1.sections.map((s) => s.title)).toEqual(['One', 'Two']);
    expect(read1.sections.map((s) => s.body.source)).toEqual(['Text *a*.', 'More.']);
    const section = (await me.get(`/api/v1/sections/${read1.sections[0]?.id}`)).json<any>();
    conforms('Section', section);
    expect(section.body.ast.children[0].type).toBe('paragraph');
    expect(section.layout).toBeUndefined(); // a section representation does not carry the layout
  });

  it('keeps the formatting of untouched sections across a later save of other text', async () => {
    const article = await create({ document: { source: '# One\nA.\n\n\n## Two ##\n\nB.\n' } });
    const before = await read(article.id);
    const edited = await save(before, '# One\nA.\n\n\n## Two ##\n\nB, edited.\n');
    expect(edited.json<ArticleBody>().save?.revision_number).toBe(2);
    expect((await read(article.id)).document?.source).toBe(
      '# One\nA.\n\n\n## Two ##\n\nB, edited.\n',
    );
    // only the edited section got a new revision
    expect((await revisions('section', before.sections[0]?.id ?? '')).map((r) => r.number)).toEqual(
      [1],
    );
    expect((await revisions('section', before.sections[1]?.id ?? '')).map((r) => r.number)).toEqual(
      [2, 1],
    );
  });

  it('keeps the formatting coherent with section-level writes', async () => {
    const article = await create({ document: { source: '# One\nA.\n\n\n## Two ##\n\nB.\n' } });
    const before = await read(article.id);
    const [one, two] = before.sections as [any, any];

    // a body edit of one section keeps the headings and the blank lines around it
    const body = await me.patch(
      `/api/v1/sections/${two.id}`,
      { body_source: 'B, edited.', change_class: 'editorial' },
      match(two.revision),
    );
    expect(body.status, body.text).toBe(200);
    expect((await read(article.id)).document?.source).toBe(
      '# One\nA.\n\n\n## Two ##\n\nB, edited.\n',
    );

    // a retitle drops the stored heading line of that section, never the others
    const title = await me.patch(
      `/api/v1/sections/${two.id}`,
      { title: 'Second', change_class: 'editorial' },
      match((await read(article.id)).sections[1]?.revision ?? ''),
    );
    expect(title.status, title.text).toBe(200);
    expect((await read(article.id)).document?.source).toBe(
      '# One\nA.\n\n\n## Second\n\nB, edited.\n',
    );

    // a new section is canonical; the rest keeps its formatting
    const added = await me.post(`/api/v1/articles/${article.id}/sections`, {
      title: 'Third',
      body_source: 'C.',
      change_class: 'editorial',
    });
    expect(added.status, added.text).toBe(201);
    expect((await read(article.id)).document?.source).toBe(
      '# One\nA.\n\n\n## Second\n\nB, edited.\n\n# Third\n\nC.\n',
    );
    expect(one.id).toBeDefined();
    // the document view and the heading mapping stay in step with the sections
    const final = await read(article.id);
    expect(final.document?.headings.map((h) => h.section_id)).toEqual(
      final.sections.map((s) => s.id),
    );
  });

  it('reads and saves an article written before the layout existed like before', async () => {
    const article = await create({ document: { source: '# One\nA.\n\n\n## Two ##\n\nB.\n' } });
    // as the previous release left it: no layout in the rows, none in the snapshots
    const db = harness.handle.db;
    await sql`update section set layout = null where article_id = ${article.id}`.execute(db);
    await sql`update article set layout = null where id = ${article.id}`.execute(db);
    await sql`update revision set snapshot = snapshot - 'layout'
      where entity_type in ('article', 'section')
        and (entity_id = ${article.id} or entity_id in (select id from section where article_id = ${article.id}))`.execute(
      db,
    );
    const legacy = await read(article.id);
    expect(legacy.document?.source).toBe('# One\n\nA.\n\n## Two\n\nB.');
    const first = (await revisions('article', article.id))[0];
    expect(composeSnapshot((await revisionOf(first?.id ?? '')).snapshot)).toBe(
      legacy.document?.source,
    );
    // saving the document it shows changes nothing; the whitespace already lost is not recovered
    const noop = await save(legacy, legacy.document?.source ?? '');
    expect(noop.json<ArticleBody>().save?.revision_number).toBeNull();
    // a new formatting is a real change from then on
    const formatted = await save(legacy, '# One\nA.\n\n## Two\n\nB.');
    expect(formatted.json<ArticleBody>().save?.revision_number).toBe(2);
    expect((await read(article.id)).document?.source).toBe('# One\nA.\n\n## Two\n\nB.');
  });
});

// -------------------------------------------------------------------- history and revert

describe('history and revert', () => {
  it('keeps every revision readable with its own source and restores a chosen one exactly', async () => {
    const v1 = '# One\nA.\n\n\n## Two ##\n\nB.\n';
    const v2 = '# One\n\nA, edited.\n\n## Two\n\nB.';
    const v3 = '\n# One\nA, again.\n\n\n\n## Two\nB.\n\n';
    const article = await create({ document: { source: v1 } });
    const first = await read(article.id);
    const second = await save(first, v2);
    expect(second.json<ArticleBody>().save?.revision_number).toBe(2);
    const afterSecond = await read(article.id);
    const third = await save(afterSecond, v3);
    expect(third.json<ArticleBody>().save?.revision_number).toBe(3);
    const afterThird = await read(article.id);
    expect(afterThird.document?.source).toBe(v3);

    const list = await revisions('article', article.id);
    expect(list.map((r) => r.number)).toEqual([3, 2, 1]);
    const composed = await Promise.all(
      list.map(async (r) => composeSnapshot((await revisionOf(r.id)).snapshot)),
    );
    expect(composed).toEqual([v3, v2, v1]);

    // revert to Revision 1: a new restoring revision with the exact source of Revision 1
    const target = list[2];
    const reverted = await me.post(
      `/api/v1/revisions/${target?.id}/revert`,
      { change_class: 'editorial' },
      match(afterThird.revision),
    );
    expect(reverted.status, reverted.text).toBe(200);
    const restoring = reverted.json<any>();
    conforms('Revision', restoring);
    expect(restoring.number).toBe(4);
    const afterRevert = await read(article.id);
    expect(afterRevert.document?.source).toBe(v1);
    expect(afterRevert.sections.map((s) => s.body.source)).toEqual(['A.', 'B.']);
    expect(composeSnapshot(restoring.snapshot)).toBe(v1);
    // history is kept: nothing was renumbered or rewritten
    expect((await revisions('article', article.id)).map((r) => r.number)).toEqual([4, 3, 2, 1]);
    expect(
      await Promise.all(list.map(async (r) => composeSnapshot((await revisionOf(r.id)).snapshot))),
    ).toEqual([v3, v2, v1]);

    // reverting what is current is still refused
    const again = await me.post(
      `/api/v1/revisions/${(await revisions('article', article.id))[0]?.id}/revert`,
      { change_class: 'editorial' },
      match(afterRevert.revision),
    );
    expect(again.status).toBe(409);
  });

  it('restores the layout of a section revision with its text', async () => {
    const article = await create({ document: { source: '# One\nA.\n\n\n## Two ##\n\n\nB.\n' } });
    const before = await read(article.id);
    const two = before.sections[1] as any;
    await save(before, '# One\nA.\n\n\n## Two\n\nB, edited.\n');
    const current = await read(article.id);
    expect(current.document?.source).toBe('# One\nA.\n\n\n## Two\n\nB, edited.\n');
    const sectionRevisions = await revisions('section', two.id);
    expect(sectionRevisions.map((r) => r.number)).toEqual([2, 1]);
    const reverted = await me.post(
      `/api/v1/revisions/${sectionRevisions[1]?.id}/revert`,
      { change_class: 'editorial' },
      match(current.sections[1]?.revision ?? ''),
    );
    expect(reverted.status, reverted.text).toBe(200);
    expect((await read(article.id)).document?.source).toBe('# One\nA.\n\n\n## Two ##\n\n\nB.\n');
  });

  it('reverts to a revision written before the layout existed, and from a shell-born history', async () => {
    const article = await create({ document: { source: '# One\n\nA.' } });
    const first = await read(article.id);
    const db = harness.handle.db;
    // revision 1 as the previous release stored it (the snapshots carried no layout member)
    await sql`update revision set snapshot = snapshot - 'layout'
      where entity_type = 'article' and entity_id = ${article.id}`.execute(db);
    await save(first, '# One\nA.\n\n\nTrailing.\n');
    const second = await read(article.id);
    const target = (await revisions('article', article.id))[1];
    const reverted = await me.post(
      `/api/v1/revisions/${target?.id}/revert`,
      { change_class: 'editorial' },
      match(second.revision),
    );
    expect(reverted.status, reverted.text).toBe(200);
    expect((await read(article.id)).document?.source).toBe('# One\n\nA.');
  });
});

// ------------------------------------------------- stale layout after section-level writes

describe('an unchanged save after a section-level write', () => {
  /** Saves what the reading view returns: it must write no revision and keep the token. */
  async function expectNoop(id: string): Promise<string> {
    const current = await read(id);
    const articleBefore = await articleRevisionCount(id);
    const sectionRevisions = await Promise.all(
      current.sections.map(async (section) => (await revisions('section', section.id)).length),
    );
    const source = current.document?.source ?? '';
    const response = await save(current, source);
    expect(response.status, response.text).toBe(200);
    const body = response.json<ArticleBody>();
    expect(body.save).toMatchObject({ revision_id: null, revision_number: null });
    expect(body.revision).toBe(current.revision);
    expect(response.headers.etag).toBe(`"${current.revision}"`);
    expect(await articleRevisionCount(id)).toBe(articleBefore);
    expect(
      await Promise.all(
        current.sections.map(async (section) => (await revisions('section', section.id)).length),
      ),
    ).toEqual(sectionRevisions);
    expect((await read(id)).document?.source).toBe(source);
    return source;
  }

  const patchSection = (sectionId: string, token: string, body: Record<string, unknown>) =>
    me.patch(`/api/v1/sections/${sectionId}`, { change_class: 'editorial', ...body }, match(token));

  it('A: retitling a section whose heading line was `## Two ##`', async () => {
    const article = await create({ document: { source: '# One\n\nText one.\n\n## Two ##\n\nB.' } });
    const [, two] = (await read(article.id)).sections as [any, any];
    const retitled = await patchSection(two.id, two.revision, { title: 'Deux' });
    expect(retitled.status, retitled.text).toBe(200);
    expect(await expectNoop(article.id)).toBe('# One\n\nText one.\n\n## Deux\n\nB.');

    // retitling back does not revive the old heading line
    const back = await patchSection(two.id, (await read(article.id)).sections[1]?.revision ?? '', {
      title: 'Two',
    });
    expect(back.status, back.text).toBe(200);
    expect(await expectNoop(article.id)).toBe('# One\n\nText one.\n\n## Two\n\nB.');
  });

  it('B: emptying the body of a section whose text sat on the next line', async () => {
    const article = await create({ document: { source: '# One\n\nA.\n\n## Two\nB.' } });
    const [, two] = (await read(article.id)).sections as [any, any];
    const emptied = await patchSection(two.id, two.revision, { body_source: '' });
    expect(emptied.status, emptied.text).toBe(200);
    expect(await expectNoop(article.id)).toBe('# One\n\nA.\n\n## Two');

    // the text written again is canonical, the old gap is not revived
    const again = await patchSection(two.id, (await read(article.id)).sections[1]?.revision ?? '', {
      body_source: 'C.',
    });
    expect(again.status, again.text).toBe(200);
    expect(await expectNoop(article.id)).toBe('# One\n\nA.\n\n## Two\n\nC.');
  });

  it('C: deleting the first section leaves the separator of the next one unused', async () => {
    const article = await create({ document: { source: '# One\n\nA.\n# Two\n\nB.' } });
    const [one] = (await read(article.id)).sections as [any];
    const dry = await me.delete(`/api/v1/sections/${one.id}?dry_run=true`, match(one.revision));
    expect(dry.status, dry.text).toBe(200);
    const token = dry.json<any>().confirmation_token;
    const deleted = await me.delete(`/api/v1/sections/${one.id}`, {
      ...match(one.revision),
      ...(token === undefined ? {} : { 'x-confirmation-token': token }),
    });
    expect(deleted.status, deleted.text).toBe(200);
    expect(await expectNoop(article.id)).toBe('# Two\n\nB.');
  });

  it('F: moving a section to the top level changes its heading level', async () => {
    const article = await create({ document: { source: '# One\n\nA.\n\n## Two ##\n\nB.' } });
    const [, two] = (await read(article.id)).sections as [any, any];
    const moved = await patchSection(two.id, two.revision, { parent_id: null });
    expect(moved.status, moved.text).toBe(200);
    expect(await expectNoop(article.id)).toBe('# One\n\nA.\n\n# Two\n\nB.');
  });

  const storedLayout = async (sectionId: string) =>
    (
      await harness.handle.db
        .selectFrom('section')
        .select('layout')
        .where('id', '=', sectionId)
        .executeTakeFirstOrThrow()
    ).layout;

  it('S1: a new TL;DR after deleting the first section keeps the submitted blank line', async () => {
    const article = await create({ document: { source: '# One\nA.\n# Two\nB.' } });
    const [one, two] = (await read(article.id)).sections as [any, any];
    const dry = await me.delete(`/api/v1/sections/${one.id}?dry_run=true`, match(one.revision));
    const token = dry.json<any>().confirmation_token;
    const deleted = await me.delete(`/api/v1/sections/${one.id}`, {
      ...match(one.revision),
      ...(token === undefined ? {} : { 'x-confirmation-token': token }),
    });
    expect(deleted.status, deleted.text).toBe(200);
    expect(await storedLayout(two.id)).toMatchObject({ before: '\n' }); // left behind, unused

    const submitted = 'Short summary.\n\n# Two\nB.';
    const current = await read(article.id);
    const response = await save(current, submitted, {}, [two.id]);
    expect(response.status, response.text).toBe(200);
    expect(response.json<ArticleBody>().save?.revision_number).toBe(3); // 1 create, 2 delete
    expect((await read(article.id)).document?.source).toBe(submitted);
    // the row of Two now holds the submitted (canonical) separator, not the stale one
    expect(await storedLayout(two.id)).toMatchObject({ gap: '\n' });
    expect(await storedLayout(two.id)).not.toHaveProperty('before');
    await expectNoop(article.id);
  });

  it('S2: moving a section back under its parent keeps the submitted heading line', async () => {
    const source = '# Q\n\nq.\n\n## P\n\np.\n\n### C ###\n\nc.';
    const article = await create({ document: { source } });
    const [, p, c] = (await read(article.id)).sections as [any, any, any];
    const moved = await patchSection(p.id, p.revision, { parent_id: null });
    expect(moved.status, moved.text).toBe(200);
    expect(await storedLayout(c.id)).toMatchObject({ heading: '### C ###' }); // unused, left behind

    // P is back under Q, so C is level 3 again and the old `### C ###` would be in use again
    const submitted = '# Q\n\nq.\n\n## P\n\np.\n\n### C\n\nc.';
    const current = await read(article.id);
    const response = await save(current, submitted, {}, [
      ...(current.document?.headings.map((heading) => heading.section_id) ?? []),
    ]);
    expect(response.status, response.text).toBe(200);
    expect((await read(article.id)).document?.source).toBe(submitted);
    expect(await storedLayout(c.id)).toBeNull();
    await expectNoop(article.id);
  });

  it('still writes a revision for a real edit after such a write', async () => {
    const article = await create({ document: { source: '# One\n\nA.\n\n## Two ##\n\nB.' } });
    const [, two] = (await read(article.id)).sections as [any, any];
    await patchSection(two.id, two.revision, { title: 'Deux' });
    const current = await read(article.id);
    const edited = await save(current, '# One\n\nA.\n\n## Deux\n\nB, edited.');
    expect(edited.status, edited.text).toBe(200);
    expect(edited.json<ArticleBody>().save?.revision_number).toBe(3);
    expect((await read(article.id)).document?.source).toBe('# One\n\nA.\n\n## Deux\n\nB, edited.');
  });
});
