import { sql, type Kysely } from 'kysely';

/**
 * Baseline (docs/DATA_MODEL.md §11): infrastructure only — no domain or authentication tables.
 *
 * - `pg_trgm` is required by the search design (D-043) and proves that the application role may
 *   create trusted extensions in its own database.
 * - `system_metadata` holds installation facts; `instance_id` is a UUIDv7 (PostgreSQL 18
 *   `uuidv7()`, D-042) generated once, so that persistence across restarts is observable.
 */
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`create extension if not exists pg_trgm`.execute(db);

  await db.schema
    .createTable('system_metadata')
    .addColumn('key', 'text', (column) => column.primaryKey())
    .addColumn('value', 'text', (column) => column.notNull())
    .addColumn('created_at', 'timestamptz', (column) => column.notNull().defaultTo(sql`now()`))
    .execute();

  await sql`insert into system_metadata (key, value) values ('instance_id', uuidv7()::text)`.execute(
    db,
  );
}
