import type { ColumnType } from 'kysely';
import { Kysely, PostgresDialect, sql } from 'kysely';
import pg from 'pg';
import type { Logger } from 'pino';

import type { DatabaseConfig } from '../config.ts';

/**
 * Infrastructure metadata created by the baseline migration. Domain tables arrive with the
 * features that own them (docs/DATA_MODEL.md).
 */
export interface SystemMetadataTable {
  key: string;
  value: string;
  created_at: ColumnType<Date, never, never>;
}

export interface DatabaseSchema {
  system_metadata: SystemMetadataTable;
}

export type Db = Kysely<DatabaseSchema>;

export interface DatabaseHandle {
  readonly db: Db;
  /** The underlying node-postgres pool, shared with the job queue. */
  readonly pool: pg.Pool;
  /** Closes the pool. */
  destroy(): Promise<void>;
}

/**
 * Creates the Kysely instance on a node-postgres pool (D-042). Idle-client errors (for example a
 * database restart) are logged instead of crashing the process.
 */
export function createDatabase(config: DatabaseConfig, logger: Logger): DatabaseHandle {
  const pool = new pg.Pool({
    ...config.connection,
    max: config.poolMax,
    connectionTimeoutMillis: 5_000,
    application_name: 'noetelia',
  });
  pool.on('error', (error) => {
    logger.warn({ err: error }, 'idle database client error');
  });
  const db = new Kysely<DatabaseSchema>({ dialect: new PostgresDialect({ pool }) });
  return {
    db,
    pool,
    destroy: () => db.destroy(),
  };
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Waits until the database accepts connections, retrying until `timeoutMs` has elapsed. Used at
 * startup so that a database that is still starting does not crash-loop the application
 * (docs/DEPLOYMENT.md §6).
 */
export async function waitForDatabase(
  db: Db,
  logger: Logger,
  timeoutMs: number,
  retryDelayMs = 1_000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  for (let attempt = 1; ; attempt += 1) {
    try {
      await sql`select 1`.execute(db);
      return;
    } catch (error) {
      if (Date.now() + retryDelayMs > deadline) {
        throw new Error('Database did not become reachable in time', { cause: error });
      }
      logger.warn({ attempt, err: error }, 'database not reachable yet, retrying');
      await sleep(retryDelayMs);
    }
  }
}
