import { sql } from 'kysely';
import type { Migration, MigrationProvider } from 'kysely/migration';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { getArticle } from '../knowledge/read.ts';
import { createLogger } from '../logger.ts';
import { createTestDatabase, type TestDatabase } from '../test/database.ts';
import { createDatabase, type DatabaseHandle } from './database.ts';
import { migrations, runMigrations } from './migrate.ts';

/**
 * Migration `0010_document_layout` (docs/DATA_MODEL.md §2 "Implemented document layout"): it adds
 * two nullable columns and touches no row, so an article written by the previous release is read
 * exactly as before (canonical document, nothing recovered) and a later run changes nothing.
 */

const logger = createLogger('silent');
const LAYOUT = '0010_document_layout';

/** The migrations before the layout migration: the schema of the previous release. */
const before: MigrationProvider = {
  getMigrations: () =>
    Promise.resolve(
      Object.fromEntries(Object.entries(migrations).filter(([name]) => name < LAYOUT)) as Record<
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

async function seedLegacyArticle(): Promise<{ article: string; section: string }> {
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
      insert into article (title, language, home_folder_id, tldr_source, tldr_ast, dialect_version,
                           revision, created_at, updated_at)
      values ('Legacy', 'en', ${folder}, 'Summary.', ${textAst('Summary.')}::jsonb, '1.0', 'r1',
              now(), now()) returning id`.execute(db)
    ).rows[0]?.id ?? '';
  const section =
    (
      await sql<{ id: string }>`
      insert into section (article_id, position, title, body_source, body_ast, dialect_version,
                           revision, created_at, updated_at)
      values (${article}, 0, 'One', 'Text.', ${textAst('Text.')}::jsonb, '1.0', 'r1', now(), now())
      returning id`.execute(db)
    ).rows[0]?.id ?? '';
  return { article, section };
}

const layoutColumns = async (): Promise<string[]> =>
  (
    await sql<{ table_name: string }>`select table_name from information_schema.columns
      where column_name = 'layout' and table_name in ('article', 'section')
      order by table_name`.execute(handle.db)
  ).rows.map((row) => row.table_name);

describe('0010_document_layout', () => {
  it('adds the nullable columns, keeps every existing row and reads it canonically', async () => {
    expect(await runMigrations(handle.db, logger, before)).toContain('0009_search');
    expect(await layoutColumns()).toEqual([]);
    const { article, section } = await seedLegacyArticle();
    const rowsBefore = await sql`select * from section where id = ${section}`.execute(handle.db);

    // only the layout migration is pending, and it applies
    expect(await runMigrations(handle.db, logger)).toEqual(
      Object.keys(migrations)
        .filter((name) => name >= LAYOUT)
        .sort(),
    );
    expect(await layoutColumns()).toEqual(['article', 'section']);

    // no row was rewritten: the old columns are identical and the new one is NULL
    const rowsAfter = await sql<
      Record<string, unknown>
    >`select * from section where id = ${section}`.execute(handle.db);
    const { layout, ...rest } = rowsAfter.rows[0] ?? {};
    expect(layout).toBeNull();
    expect(rest).toEqual(rowsBefore.rows[0]);
    const articleRow = await sql<{
      layout: unknown;
    }>`select layout from article where id = ${article}`.execute(handle.db);
    expect(articleRow.rows[0]?.layout).toBeNull();

    // the article of the previous release reads as the canonical document, as it always did
    const read = await getArticle(handle.db, article, { document: true });
    expect((read?.document as { source: string }).source).toBe('Summary.\n\n# One\n\nText.');

    // a later run is a no-op (recovery from an interrupted start is rerunning the migrations)
    expect(await runMigrations(handle.db, logger)).toEqual([]);
    expect(await layoutColumns()).toEqual(['article', 'section']);
  });

  it('accepts a layout object and nothing else', async () => {
    await runMigrations(handle.db, logger);
    const { section } = await seedLegacyArticle();
    await sql`update section set layout = '{"gap":"\\n"}'::jsonb where id = ${section}`.execute(
      handle.db,
    );
    await expect(
      sql`update section set layout = '"text"'::jsonb where id = ${section}`.execute(handle.db),
    ).rejects.toThrow();
    await expect(sql`update article set layout = '[]'::jsonb`.execute(handle.db)).rejects.toThrow();
  });
});
