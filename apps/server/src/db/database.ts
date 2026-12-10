import type { ColumnType, Generated } from 'kysely';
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

/** Flat, content-free audit metadata (D-076): scalars and arrays of scalars only. */
export type AuditMetadata = Record<string, string | number | boolean | null | readonly string[]>;

/** `0002_identity` (D-036, D-037). */
export interface AppUserTable {
  id: Generated<string>;
  username: string;
  password_hash: string | null;
  password_changed_at: Date | null;
  created_at: Generated<Date>;
}

export type PrincipalKind = 'session' | 'device' | 'agent';

export interface PrincipalTable {
  id: Generated<string>;
  user_id: string;
  kind: PrincipalKind;
  display_name: string | null;
  created_at: Generated<Date>;
  revoked_at: Date | null;
}

export type SessionRevocationReason = 'logout' | 'owner' | 'password_change' | 'recovery' | 'setup';

export interface SessionTable {
  id: Generated<string>;
  principal_id: string;
  token_hash: Buffer;
  csrf_token: string;
  created_at: Date;
  last_seen_at: Date;
  expires_at: Date;
  revoked_at: Date | null;
  revoked_reason: SessionRevocationReason | null;
  source_address: string | null;
  user_agent: string | null;
}

export type LoginLinkPurpose = 'setup' | 'recovery';

export interface LoginLinkTable {
  id: Generated<string>;
  user_id: string;
  purpose: LoginLinkPurpose;
  token_hash: Buffer;
  created_at: Date;
  expires_at: Date;
  used_at: Date | null;
  superseded_at: Date | null;
}

export interface LoginThrottleTable {
  scope: 'account' | 'source';
  key_hash: string;
  failures: number;
  locked_until: Date | null;
  last_failure_at: Date;
}

/** `0003_audit_log` (D-048, D-076): append-only; the database rejects UPDATE and DELETE. */
export interface AuditLogTable {
  id: Generated<string>;
  occurred_at: Date;
  principal_id: string | null;
  action: string;
  entity_type: string | null;
  entity_id: string | null;
  revision_id: string | null;
  metadata: ColumnType<AuditMetadata, string, never>;
}

export interface DatabaseSchema {
  system_metadata: SystemMetadataTable;
  app_user: AppUserTable;
  principal: PrincipalTable;
  session: SessionTable;
  login_link: LoginLinkTable;
  login_throttle: LoginThrottleTable;
  audit_log: AuditLogTable;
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
