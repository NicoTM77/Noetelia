import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  provisionOwner,
  startHarness,
  type Harness,
  type SessionState,
} from '../test/auth-harness.ts';
import { asOwner, insertFolder, insertMedia } from '../test/knowledge-support.ts';

/**
 * The stored references of a save against fixtures with independently expected results
 * (card v0.2-4; D-013, MEDIA_STORAGE.md §6.1): the `media_reference` rows, the links of the stored
 * ASTs and the ASTs retained by revisions. The expectations are written by hand in
 * `fixtures/*.expected.json`; the test walks the stored AST with its own few lines instead of the
 * extractor under test.
 */

const fixture = (name: string): string =>
  readFileSync(fileURLToPath(new URL(`./fixtures/${name}`, import.meta.url)), 'utf8');

interface Expected {
  media: string[];
  links: { entity_type: string; id: string }[];
}

let harness: Harness;
let owner: SessionState;
let me: ReturnType<typeof asOwner>;
let folder: string;
let targetArticle: string;
let targetSection: string;

const fill = (text: string): string =>
  text.replaceAll('{{ARTICLE}}', targetArticle).replaceAll('{{SECTION}}', targetSection);

/** Independent walk of an AST: media IDs of media nodes and targets of internal links. */
function referencesOf(node: unknown, found: { media: Set<string>; links: Set<string> }): void {
  if (Array.isArray(node)) {
    for (const child of node) referencesOf(child, found);
    return;
  }
  if (typeof node !== 'object' || node === null) return;
  const record = node as Record<string, unknown>;
  const media = record['media_id'];
  if (typeof media === 'string') found.media.add(media);
  const target = record['target'];
  if (record['type'] === 'internal_link' && typeof target === 'object' && target !== null) {
    const { kind, id } = target as { kind?: unknown; id?: unknown };
    if ((kind === 'article' || kind === 'section') && typeof id === 'string') {
      found.links.add(`${kind}/${id}`);
    }
  }
  for (const value of Object.values(record)) referencesOf(value, found);
}

beforeAll(async () => {
  harness = await startHarness();
  owner = await provisionOwner(harness);
  me = asOwner(harness, owner);
  folder = await insertFolder(harness.handle.db, { name: 'References' });
  const created = await me.post('/api/v1/articles', {
    title: 'Link target',
    language: 'en',
    home_folder_id: folder,
    document: { source: '# Target part\n\nText.' },
  });
  expect(created.status, created.text).toBe(201);
  const body = created.json<{ id: string; sections: { id: string }[] }>();
  targetArticle = body.id;
  targetSection = body.sections[0]?.id ?? '';
  for (const suffix of ['01', '02', '03', '04']) {
    await insertMedia(harness.handle.db, {
      id: `0193a5c4-7e20-7a00-8000-0000000000${suffix}`,
      mediaType: suffix === '02' ? 'audio/mp4' : suffix === '03' ? 'video/mp4' : 'image/png',
    });
  }
});

afterAll(async () => {
  await harness.close();
});

describe.each(['media-and-links', 'literal-contexts', 'no-references'])('fixture %s', (name) => {
  it('stores exactly the independently expected references and retains the AST per revision', async () => {
    const expected = JSON.parse(fill(fixture(`${name}.expected.json`))) as Expected & {
      links: Expected['links'];
    };
    const body = fill(fixture(`${name}.md`));
    const created = await me.post('/api/v1/articles', {
      title: `Fixture ${name}`,
      language: 'en',
      home_folder_id: folder,
      document: { source: `# Section\n\n${body}` },
    });
    expect(created.status, created.text).toBe(201);
    const article = created.json<{ id: string; sections: { id: string }[] }>();
    const sectionId = article.sections[0]?.id ?? '';

    // media_reference rows: one per distinct media of the section, tied to its revision
    const revision = await harness.handle.db
      .selectFrom('revision')
      .selectAll()
      .where('entity_type', '=', 'section')
      .where('entity_id', '=', sectionId)
      .executeTakeFirstOrThrow();
    const rows = await harness.handle.db
      .selectFrom('media_reference')
      .selectAll()
      .where('owner_id', '=', sectionId)
      .orderBy('media_id')
      .execute();
    expect(rows.map((row) => row.media_id)).toEqual([...expected.media].sort());
    for (const row of rows) {
      expect(row.owner_type).toBe('section');
      expect(row.revision_id).toBe(revision.id);
    }

    // the AST retained by the revision snapshot is the one served, and holds the same links
    const snapshot = revision.snapshot as { body: { source: string; ast: unknown } };
    const served = (await me.get(`/api/v1/sections/${sectionId}`)).json<{
      body: { source: string; ast: unknown };
    }>();
    expect(snapshot.body.ast).toEqual(served.body.ast);
    expect(snapshot.body.source).toBe(served.body.source.replaceAll('\r\n', '\n'));
    const found = { media: new Set<string>(), links: new Set<string>() };
    referencesOf(snapshot.body.ast, found);
    expect([...found.media].sort()).toEqual([...expected.media].sort());
    expect([...found.links].sort()).toEqual(
      expected.links.map((link) => `${link.entity_type}/${link.id}`).sort(),
    );
  });
});

describe('references across edits', () => {
  it('keeps the references of earlier revisions and records new ones with the new revision', async () => {
    const created = await me.post('/api/v1/articles', {
      title: 'Evolving',
      language: 'en',
      home_folder_id: folder,
      document: { source: '# One\n\n::image{media=0193a5c4-7e20-7a00-8000-000000000001 alt="a"}' },
    });
    const article = created.json<{ id: string; sections: { id: string }[] }>();
    const first = article.sections[0]?.id ?? '';
    const added = await me.post(`/api/v1/articles/${article.id}/sections`, {
      title: 'Two',
      body_source: '::audio{media=0193a5c4-7e20-7a00-8000-000000000002 title="t"}',
      change_class: 'editorial',
    });
    const second = added.json<{ id: string }>().id;
    const rows = await harness.handle.db
      .selectFrom('media_reference')
      .select(['media_id', 'owner_id'])
      .where('owner_id', 'in', [first, second])
      .orderBy('owner_id')
      .orderBy('media_id')
      .execute();
    expect(rows.map((row) => [row.owner_id, row.media_id]).sort()).toEqual(
      [
        [first, '0193a5c4-7e20-7a00-8000-000000000001'],
        [second, '0193a5c4-7e20-7a00-8000-000000000002'],
      ].sort(),
    );
    // the first section was not touched by the second save: one revision, same reference
    const revisions = await harness.handle.db
      .selectFrom('revision')
      .select(['number'])
      .where('entity_id', '=', first)
      .execute();
    expect(revisions).toEqual([{ number: 1 }]);
    // the article manifest records the section order of each article revision
    const manifest = await harness.handle.db
      .selectFrom('revision')
      .select(['number', 'snapshot'])
      .where('entity_type', '=', 'article')
      .where('entity_id', '=', article.id)
      .orderBy('number')
      .execute();
    expect(manifest.map((row) => row.number)).toEqual([1, 2]);
    const latest = manifest[1]?.snapshot as { sections: { section_id?: string; id?: string }[] };
    expect(JSON.stringify(latest.sections)).toContain(second);
    expect(JSON.stringify((manifest[0]?.snapshot as { sections: unknown }).sections)).not.toContain(
      second,
    );
  });
});
