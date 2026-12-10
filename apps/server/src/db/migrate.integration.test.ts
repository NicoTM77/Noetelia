import { sql, type Kysely } from 'kysely';
import type { Migration, MigrationProvider } from 'kysely/migration';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { createLogger } from '../logger.ts';
import { createTestDatabase, type TestDatabase } from '../test/database.ts';
import { createDatabase, type DatabaseHandle } from './database.ts';
import { getMigrationStatus, MigrationError, migrations, runMigrations } from './migrate.ts';

const logger = createLogger('silent');
/** Every shipped migration, in order; these tests must not depend on how many there are. */
const applied = Object.keys(migrations).sort();

function providerOf(extra: Record<string, Migration> = {}): MigrationProvider {
  return { getMigrations: () => Promise.resolve({ ...migrations, ...extra }) };
}

const addNote: Migration = {
  async up(db: Kysely<unknown>) {
    await sql`alter table system_metadata add column note text`.execute(db);
    await sql`update system_metadata set note = 'migrated'`.execute(db);
  },
};

const broken: Migration = {
  async up(db: Kysely<unknown>) {
    await sql`create table half_done (id int)`.execute(db);
    throw new Error('simulated migration failure');
  },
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

async function tableExists(name: string): Promise<boolean> {
  const result = await sql<{
    present: boolean;
  }>`select to_regclass(${name}) is not null as present`.execute(handle.db);
  return result.rows[0]?.present === true;
}

describe('migrations on an empty PostgreSQL 18 database', () => {
  it('runs on PostgreSQL 18 and applies the baseline', async () => {
    const version = await sql<{
      v: string;
    }>`select current_setting('server_version_num') as v`.execute(handle.db);
    expect(Math.floor(Number(version.rows[0]?.v) / 10_000)).toBe(18);

    expect(await runMigrations(handle.db, logger)).toEqual(applied);

    expect(await tableExists('system_metadata')).toBe(true);
    const extension = await sql`select 1 from pg_extension where extname = 'pg_trgm'`.execute(
      handle.db,
    );
    expect(extension.rows).toHaveLength(1);
    const instance = await sql<{
      value: string;
    }>`select value from system_metadata where key = 'instance_id'`.execute(handle.db);
    // UUIDv7: version nibble 7 (D-042).
    expect(instance.rows[0]?.value).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u,
    );
  });

  it('is idempotent: a second run applies nothing and keeps the data', async () => {
    await runMigrations(handle.db, logger);
    const before = await sql`select * from system_metadata order by key`.execute(handle.db);
    expect(await runMigrations(handle.db, logger)).toEqual([]);
    expect(await runMigrations(handle.db, logger)).toEqual([]);
    const after = await sql`select * from system_metadata order by key`.execute(handle.db);
    expect(after.rows).toEqual(before.rows);
    const recorded = await sql<{
      name: string;
    }>`select name from kysely_migration order by name`.execute(handle.db);
    expect(recorded.rows.map((row) => row.name)).toEqual(applied);
  });

  it('upgrades an existing schema with data forward without losing it', async () => {
    await runMigrations(handle.db, logger);
    const before = await sql<{
      value: string;
    }>`select value from system_metadata where key = 'instance_id'`.execute(handle.db);
    expect(
      await runMigrations(handle.db, logger, providerOf({ '0099_add_note': addNote })),
    ).toEqual(['0099_add_note']);
    const after = await sql<{
      value: string;
      note: string;
    }>`select value, note from system_metadata where key = 'instance_id'`.execute(handle.db);
    expect(after.rows[0]).toEqual({ value: before.rows[0]?.value, note: 'migrated' });
  });

  it('serializes concurrent starters: exactly one applies the baseline', async () => {
    const second = createDatabase(testDb.config, logger);
    try {
      const results = await Promise.all([
        runMigrations(handle.db, logger),
        runMigrations(second.db, logger),
      ]);
      expect(results.flat()).toEqual(applied);
      const count = await sql<{
        n: string;
      }>`select count(*) as n from system_metadata where key = 'instance_id'`.execute(handle.db);
      expect(count.rows[0]?.n).toBe('1');
    } finally {
      await second.destroy();
    }
  });
});

describe('failing migrations', () => {
  it('roll back everything of the run and report a MigrationError', async () => {
    const provider = providerOf({ '0099_broken': broken });
    await expect(runMigrations(handle.db, logger, provider)).rejects.toThrow(MigrationError);
    await expect(runMigrations(handle.db, logger, provider)).rejects.toThrow('0099_broken failed');

    // The baseline of the same run was rolled back too (single transaction), nothing is half-applied.
    expect(await tableExists('half_done')).toBe(false);
    expect(await tableExists('system_metadata')).toBe(false);
    const status = await getMigrationStatus(handle.db, provider);
    expect(status.executed).toEqual([]);
    expect(status.pending).toEqual([...applied, '0099_broken']);
  });

  it('keep earlier releases intact when a later migration fails', async () => {
    await runMigrations(handle.db, logger);
    await expect(
      runMigrations(handle.db, logger, providerOf({ '0099_broken': broken })),
    ).rejects.toThrow(MigrationError);
    expect(await tableExists('half_done')).toBe(false);
    const status = await getMigrationStatus(handle.db);
    expect(status).toEqual({ executed: applied, pending: [], unknown: [] });
  });

  it('refuse to run when the database is newer than the code', async () => {
    await runMigrations(handle.db, logger, providerOf({ '0099_add_note': addNote }));
    await expect(runMigrations(handle.db, logger)).rejects.toThrow(MigrationError);
    const status = await getMigrationStatus(handle.db);
    expect(status.unknown).toEqual(['0099_add_note']);
  });
});

describe('getMigrationStatus', () => {
  it('is read-only: an empty database stays empty', async () => {
    const status = await getMigrationStatus(handle.db);
    expect(status).toEqual({ executed: [], pending: applied, unknown: [] });
    expect(await tableExists('kysely_migration')).toBe(false);
  });

  it('reports everything applied after migrating', async () => {
    await runMigrations(handle.db, logger);
    expect(await getMigrationStatus(handle.db)).toEqual({
      executed: applied,
      pending: [],
      unknown: [],
    });
  });
});
