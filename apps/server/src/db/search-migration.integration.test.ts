import { sql } from 'kysely';
import type { Migration, MigrationProvider } from 'kysely/migration';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { createLogger } from '../logger.ts';
import { createTestDatabase, type TestDatabase } from '../test/database.ts';
import { createDatabase, type DatabaseHandle } from './database.ts';
import { migrations, runMigrations } from './migrate.ts';

/**
 * Migration `0009_search` (docs/DATA_MODEL.md §2 "Search"): it indexes the rows that exist when it
 * runs, and the triggers keep the index right for rows written by anything, also by plain SQL.
 */

const logger = createLogger('silent');
const SEARCH = '0009_search';

/** The migrations before the search migration: the schema of the previous release. */
const before: MigrationProvider = {
  getMigrations: () =>
    Promise.resolve(
      Object.fromEntries(Object.entries(migrations).filter(([name]) => name < SEARCH)) as Record<
        string,
        Migration
      >,
    ),
};

let testDb: TestDatabase;
let handle: DatabaseHandle;

beforeEach(async () => {
  testDb = await createTestDatabase();
  handle = createDatabase(testDb.config, logger);
});

afterEach(async () => {
  await handle.destroy();
  await testDb.drop();
});

const textAst = (value: string) =>
  JSON.stringify({
    type: 'document',
    dialect_version: '1.0',
    profile: 'body',
    children: [{ type: 'paragraph', children: [{ type: 'text', value }] }],
  });

async function seed(): Promise<{ folder: string; article: string; section: string }> {
  const db = handle.db;
  const folder =
    (
      await sql<{ id: string }>`
      insert into folder (name, name_key, created_at, updated_at)
      values ('Root', 'root', now(), now()) returning id`.execute(db)
    ).rows[0]?.id ?? '';
  const article =
    (
      await sql<{ id: string }>`
      insert into article (title, language, home_folder_id, dialect_version, revision, created_at, updated_at)
      values ('Photosynthese', 'de', ${folder}, '1.0', 'r1', now(), now()) returning id`.execute(db)
    ).rows[0]?.id ?? '';
  const section =
    (
      await sql<{ id: string }>`
      insert into section (article_id, position, title, body_source, body_ast, dialect_version, revision, created_at, updated_at)
      values (${article}, 0, 'Chloroplasten', 'x', ${textAst('Die Häuser der Zellen')}::jsonb, '1.0', 'r1', now(), now())
      returning id`.execute(db)
    ).rows[0]?.id ?? '';
  return { folder, article, section };
}

describe('0009_search', () => {
  it('indexes the rows that exist when it runs, in the language of their article', async () => {
    await runMigrations(handle.db, logger, before);
    const { article, section } = await seed();
    await sql`insert into claim (id, section_id, ordinal, text, created_at, updated_at)
      values (uuidv7(), ${section}, 0, 'Pflanzen speichern Stärke', now(), now())`.execute(
      handle.db,
    );
    const tag =
      (
        await sql<{
          id: string;
        }>`insert into tag (name, created_at, updated_at) values ('Biologie', now(), now()) returning id`.execute(
          handle.db,
        )
      ).rows[0]?.id ?? '';
    await sql`insert into tag_key (key, tag_id, kind, display) values ('biologie', ${tag}, 'name', 'Biologie'),
      ('life sciences', ${tag}, 'alias', 'Life Sciences')`.execute(handle.db);
    await sql`insert into source (type, csl, title, revision, created_at, updated_at, language)
      values ('book', '{"title":"Quellen"}'::jsonb, 'Quellen der Botanik', 'r1', now(), now(), 'de')`.execute(
      handle.db,
    );

    const columns = await sql`select column_name from information_schema.columns
      where column_name = 'search_vector' and table_name in ('article','section','claim','source','tag')`.execute(
      handle.db,
    );
    expect(columns.rows).toHaveLength(0);

    // every migration from the search migration on (later ones add their own columns)
    expect(await runMigrations(handle.db, logger)).toEqual(
      Object.keys(migrations)
        .filter((name) => name >= SEARCH)
        .sort(),
    );

    const found = async (table: string, query: string, config = 'german'): Promise<number> => {
      const result = await sql<{ n: string }>`select count(*) as n from ${sql.table(table)}
        where search_vector @@ websearch_to_tsquery(${config}::regconfig, ${query})`.execute(
        handle.db,
      );
      return Number(result.rows[0]?.n);
    };
    expect(await found('article', 'Photosynthese')).toBe(1);
    // German stemming of the body: Haus finds Häuser, Zelle finds Zellen
    expect(await found('section', 'Haus Zelle')).toBe(1);
    expect(await found('claim', 'Pflanze Stärke')).toBe(1);
    expect(await found('tag', 'life sciences', 'english')).toBe(1);
    expect(await found('tag', 'Biologie')).toBe(1);
    expect(await found('source', 'Quelle Botanik')).toBe(1);
    // an index serves every table
    const indexes = await sql<{ indexname: string }>`select indexname from pg_indexes
      where indexname in ('article_search','section_search','claim_search','source_search','tag_search',
                          'article_title_trgm','tag_key_trgm') order by indexname`.execute(
      handle.db,
    );
    expect(indexes.rows).toHaveLength(7);
    expect(article).toBeDefined();
  });

  it('keeps the index right for rows written by plain SQL: edits, language changes and tag names', async () => {
    await runMigrations(handle.db, logger);
    const { article, section } = await seed();
    const count = async (table: string, query: string, config: string): Promise<number> =>
      Number(
        (
          await sql<{ n: string }>`select count(*) as n from ${sql.table(table)}
            where search_vector @@ websearch_to_tsquery(${config}::regconfig, ${query})`.execute(
            handle.db,
          )
        ).rows[0]?.n,
      );
    expect(await count('section', 'haus', 'german')).toBe(1);

    // a text edit replaces the vector
    await sql`update section set body_ast = ${textAst('Nur Wasser')}::jsonb where id = ${section}`.execute(
      handle.db,
    );
    expect(await count('section', 'haus', 'german')).toBe(0);
    expect(await count('section', 'wasser', 'german')).toBe(1);

    // the article language decides the stemmer of a section without an override
    await sql`update section set body_ast = ${textAst('The running dogs')}::jsonb where id = ${section}`.execute(
      handle.db,
    );
    expect(await count('section', 'run', 'english')).toBe(0);
    await sql`update article set language = 'en' where id = ${article}`.execute(handle.db);
    expect(await count('section', 'run', 'english')).toBe(1);
    expect(await count('section', 'dog', 'english')).toBe(1);

    // an override of the section beats the article
    await sql`update section set language = 'de' where id = ${section}`.execute(handle.db);
    expect(await count('section', 'run', 'english')).toBe(0);
    expect(await count('section', 'running', 'simple')).toBe(1);

    // a deleted row takes its vector with it
    await sql`delete from section where id = ${section}`.execute(handle.db);
    expect(await count('section', 'running', 'simple')).toBe(0);
  });

  it('extracts the text, the alternative text of images and the titles of audio and video, never math', async () => {
    await runMigrations(handle.db, logger);
    const { article } = await seed();
    const ast = JSON.stringify({
      type: 'document',
      dialect_version: '1.0',
      profile: 'body',
      children: [
        {
          type: 'paragraph',
          children: [
            { type: 'text', value: 'Sichtbar' },
            { type: 'math_inline', tex: 'mathsecret' },
          ],
        },
        { type: 'math_block', tex: 'blocksecret' },
        {
          type: 'image',
          media_id: 'x',
          alt: 'Bildbeschreibung',
          decorative: false,
          caption: [{ type: 'text', value: 'Unterschrift' }],
          attribution: null,
          licence: null,
        },
        {
          type: 'image',
          media_id: 'y',
          alt: null,
          decorative: true,
          caption: [],
          attribution: null,
          licence: null,
        },
        { type: 'audio', media_id: 'z', title: 'Tonaufnahme', caption: [] },
        { type: 'code_block', lang: null, value: 'compute_stuff()' },
      ],
    });
    const inserted = await sql<{ id: string }>`
      insert into section (article_id, position, title, body_source, body_ast, dialect_version, revision, created_at, updated_at)
      values (${article}, 1, 'Medien', 'x', ${ast}::jsonb, '1.0', 'r1', now(), now()) returning id`.execute(
      handle.db,
    );
    const id = inserted.rows[0]?.id ?? '';
    const extracted = await sql<{ text: string; code: string }>`
      select noetelia_ast_text(body_ast) as text, noetelia_ast_code(body_ast) as code
        from section where id = ${id}`.execute(handle.db);
    expect(extracted.rows[0]).toEqual({
      text: 'Sichtbar Unterschrift Bildbeschreibung Tonaufnahme',
      code: 'compute_stuff()',
    });
    const found = async (query: string, config: string): Promise<boolean> =>
      Number(
        (
          await sql<{ n: string }>`select count(*) as n from section
            where id = ${id} and search_vector @@ websearch_to_tsquery(${config}::regconfig, ${query})`.execute(
            handle.db,
          )
        ).rows[0]?.n,
      ) === 1;
    expect(await found('Bildbeschreibung', 'german')).toBe(true);
    expect(await found('Tonaufnahme', 'german')).toBe(true);
    expect(await found('compute_stuff', 'simple')).toBe(true);
    expect(await found('mathsecret', 'simple')).toBe(false);
    expect(await found('blocksecret', 'simple')).toBe(false);
  });

  it('indexes a section that moves to another article in the language of the new article', async () => {
    await runMigrations(handle.db, logger);
    const { folder, section } = await seed();
    const english =
      (
        await sql<{ id: string }>`
        insert into article (title, language, home_folder_id, dialect_version, revision, created_at, updated_at)
        values ('English', 'en', ${folder}, '1.0', 'r1', now(), now()) returning id`.execute(
          handle.db,
        )
      ).rows[0]?.id ?? '';
    await sql`update section set body_ast = ${textAst('The running dogs')}::jsonb where id = ${section}`.execute(
      handle.db,
    );
    const count = async (): Promise<number> =>
      Number(
        (
          await sql<{ n: string }>`select count(*) as n from section
            where id = ${section} and search_vector @@ websearch_to_tsquery('english', 'run')`.execute(
            handle.db,
          )
        ).rows[0]?.n,
      );
    expect(await count()).toBe(0);
    await sql`update section set article_id = ${english} where id = ${section}`.execute(handle.db);
    expect(await count()).toBe(1);
  });

  it('removes a tag name or alias from the index when its key row goes', async () => {
    await runMigrations(handle.db, logger);
    const tag =
      (
        await sql<{ id: string }>`insert into tag (name, created_at, updated_at)
        values ('Chemie', now(), now()) returning id`.execute(handle.db)
      ).rows[0]?.id ?? '';
    await sql`insert into tag_key (key, tag_id, kind, display) values ('chemie', ${tag}, 'name', 'Chemie'),
      ('stoffkunde', ${tag}, 'alias', 'Stoffkunde')`.execute(handle.db);
    const found = async (query: string): Promise<boolean> =>
      Number(
        (
          await sql<{ n: string }>`select count(*) as n from tag
            where search_vector @@ websearch_to_tsquery('simple', ${query})`.execute(handle.db)
        ).rows[0]?.n,
      ) === 1;
    expect(await found('Stoffkunde')).toBe(true);
    await sql`delete from tag_key where key = 'stoffkunde'`.execute(handle.db);
    expect(await found('Stoffkunde')).toBe(false);
    expect(await found('Chemie')).toBe(true);
    await sql`delete from tag_key where tag_id = ${tag}`.execute(handle.db);
    expect(await found('Chemie')).toBe(false);
  });

  it('computes the vector again only when an indexed column changes', async () => {
    await runMigrations(handle.db, logger);
    const { article, section } = await seed();
    const marker = sql`to_tsvector('simple', 'markerword')`;
    await sql`update section set search_vector = ${marker} where id = ${section}`.execute(
      handle.db,
    );
    await sql`update article set search_vector = ${marker} where id = ${article}`.execute(
      handle.db,
    );
    const has = async (table: string): Promise<boolean> =>
      Number(
        (
          await sql<{ n: string }>`select count(*) as n from ${sql.table(table)}
            where search_vector @@ websearch_to_tsquery('simple', 'markerword')`.execute(handle.db)
        ).rows[0]?.n,
      ) === 1;
    // moving a section or touching an article changes nothing that is indexed
    await sql`update section set position = 7 where id = ${section}`.execute(handle.db);
    await sql`update article set revision = 'r2', updated_at = now() where id = ${article}`.execute(
      handle.db,
    );
    expect(await has('section')).toBe(true);
    expect(await has('article')).toBe(true);
    // an indexed column does
    await sql`update section set title = 'Neu' where id = ${section}`.execute(handle.db);
    await sql`update article set description = 'Neu' where id = ${article}`.execute(handle.db);
    expect(await has('section')).toBe(false);
    expect(await has('article')).toBe(false);
  });

  it('never fails a write because the text extraction fails: the title stays searchable', async () => {
    await runMigrations(handle.db, logger);
    const { article } = await seed();
    await sql`create or replace function noetelia_ast_text(ast jsonb) returns text language plpgsql as $$
      begin raise exception 'simulated extraction failure'; end $$`.execute(handle.db);
    const inserted = await sql<{ id: string }>`
      insert into section (article_id, position, title, body_source, body_ast, dialect_version, revision, created_at, updated_at)
      values (${article}, 1, 'Ausfall', 'x', ${textAst('Unsichtbarer Text')}::jsonb, '1.0', 'r1', now(), now())
      returning id`.execute(handle.db);
    expect(inserted.rows).toHaveLength(1);
    const count = async (query: string): Promise<number> =>
      Number(
        (
          await sql<{ n: string }>`select count(*) as n from section
            where search_vector @@ websearch_to_tsquery('simple', ${query})`.execute(handle.db)
        ).rows[0]?.n,
      );
    expect(await count('Ausfall')).toBe(1);
    expect(await count('Unsichtbarer')).toBe(0);
  });

  it('never fails a write because of the index, whatever the text', async () => {
    await runMigrations(handle.db, logger);
    const { article } = await seed();
    // 60,000 distinct two-letter CJK words: the vector of such a text is the largest possible
    const letters = Array.from({ length: 245 }, (_, index) => String.fromCodePoint(0x4e00 + index));
    const words: string[] = [];
    for (const first of letters) for (const second of letters) words.push(first + second);
    const huge = words.slice(0, 60_000).join(' ');
    const inserted = await sql<{ id: string; present: boolean }>`
      insert into section (article_id, position, title, body_source, body_ast, dialect_version, revision, created_at, updated_at)
      values (${article}, 1, 'Riesig', 'x', ${textAst(huge)}::jsonb, '1.0', 'r1', now(), now())
      returning id, search_vector is not null as present`.execute(handle.db);
    expect(inserted.rows[0]?.present).toBe(true);
    // at least the title is searchable
    const hit = await sql<{ n: string }>`select count(*) as n from section
      where search_vector @@ websearch_to_tsquery('simple', 'Riesig')`.execute(handle.db);
    expect(Number(hit.rows[0]?.n)).toBe(1);
    const body = await sql<{ n: string }>`select count(*) as n from section
      where search_vector @@ websearch_to_tsquery('simple', ${words[10] ?? ''})`.execute(handle.db);
    expect(Number(body.rows[0]?.n)).toBe(1);
  });
});
