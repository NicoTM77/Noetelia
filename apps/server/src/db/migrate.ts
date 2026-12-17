import { sql } from 'kysely';
import { Migrator, type Migration, type MigrationProvider } from 'kysely/migration';
import type { Logger } from 'pino';

import type { Db } from './database.ts';
import * as baseline from './migrations/0001_baseline.ts';
import * as identity from './migrations/0002_identity.ts';
import * as auditLog from './migrations/0003_audit_log.ts';
import * as knowledge from './migrations/0004_knowledge.ts';
import * as provenance from './migrations/0005_provenance.ts';
import * as mediaDescriptor from './migrations/0006_media_descriptor.ts';
import * as organization from './migrations/0007_organization.ts';
import * as trash from './migrations/0008_trash.ts';
import * as search from './migrations/0009_search.ts';
import * as documentLayout from './migrations/0010_document_layout.ts';

/**
 * The versioned, forward-only migration list (docs/DATA_MODEL.md §11). Names are `NNNN_slug`; they
 * are applied in name order and never edited or removed once released. A migration only exports
 * `up`: recovery from a bad release is a forward fix or a restore (docs/DEPLOYMENT.md §8).
 */
export const migrations: Readonly<Record<string, Migration>> = {
  '0001_baseline': baseline,
  '0002_identity': identity,
  '0003_audit_log': auditLog,
  '0004_knowledge': knowledge,
  '0005_provenance': provenance,
  '0006_media_descriptor': mediaDescriptor,
  '0007_organization': organization,
  '0008_trash': trash,
  '0009_search': search,
  '0010_document_layout': documentLayout,
};

export const migrationProvider: MigrationProvider = {
  getMigrations: () => Promise.resolve(migrations),
};

export class MigrationError extends Error {
  override name = 'MigrationError';
}

/**
 * Applies all pending migrations. Kysely serializes concurrent starters with a database-wide
 * advisory lock and runs the pending migrations in one transaction, so a failing migration leaves
 * the schema untouched. Idempotent: with nothing pending it changes nothing.
 *
 * @returns names of the migrations applied by this call.
 * @throws MigrationError if any migration fails or the recorded history does not match the code.
 */
export async function runMigrations(
  db: Db,
  logger: Logger,
  provider: MigrationProvider = migrationProvider,
): Promise<string[]> {
  const migrator = new Migrator({ db, provider });
  const { error, results } = await migrator.migrateToLatest();
  const applied = (results ?? [])
    .filter((result) => result.status === 'Success')
    .map((result) => result.migrationName);
  if (error !== undefined) {
    const failed = results?.find((result) => result.status === 'Error')?.migrationName;
    throw new MigrationError(
      failed === undefined ? 'Database migration failed' : `Database migration ${failed} failed`,
      { cause: error },
    );
  }
  for (const name of applied) logger.info({ migration: name }, 'migration applied');
  logger.info({ applied: applied.length }, 'database schema is up to date');
  return applied;
}

export interface MigrationStatus {
  /** Migrations recorded as executed in the database. */
  readonly executed: readonly string[];
  /** Known to this build but not yet executed. */
  readonly pending: readonly string[];
  /** Executed in the database but unknown to this build (database is newer than the code). */
  readonly unknown: readonly string[];
}

/**
 * Read-only comparison of the database's migration history with this build; never creates or
 * changes anything (it backs the readiness probe).
 */
export async function getMigrationStatus(
  db: Db,
  provider: MigrationProvider = migrationProvider,
): Promise<MigrationStatus> {
  const known = Object.keys(await provider.getMigrations()).sort();
  const table = await sql<{
    present: boolean;
  }>`select to_regclass('kysely_migration') is not null as present`.execute(db);
  let executed: string[] = [];
  if (table.rows[0]?.present === true) {
    const rows = await sql<{ name: string }>`select name from kysely_migration`.execute(db);
    executed = rows.rows.map((row) => row.name).sort();
  }
  return {
    executed,
    pending: known.filter((name) => !executed.includes(name)),
    unknown: executed.filter((name) => !known.includes(name)),
  };
}
