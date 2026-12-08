import type { MigrationProvider } from 'kysely/migration';
import type { Logger } from 'pino';

import type { Db } from './db/database.ts';
import { getMigrationStatus, migrationProvider } from './db/migrate.ts';

export interface ReadinessReport {
  readonly status: 'ready' | 'unavailable';
  readonly checks: {
    /** `ok` when a query round-trips, `unreachable` when it fails or times out. */
    readonly database: 'ok' | 'unreachable';
    /** `current` when every known migration is applied and none is unknown to this build. */
    readonly migrations: 'current' | 'pending' | 'unrecognized' | 'unchecked';
  };
}

export type ReadinessProbe = () => Promise<ReadinessReport>;

export interface ReadinessOptions {
  readonly timeoutMs?: number;
  readonly provider?: MigrationProvider;
}

function withTimeout<T>(work: Promise<T>, timeoutMs: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      reject(new Error(`readiness check timed out after ${String(timeoutMs)} ms`));
    }, timeoutMs);
  });
  return Promise.race([work, timeout]).finally(() => {
    clearTimeout(timer);
  });
}

/**
 * `/health/ready` (D-048): the database is reachable and the schema matches this build's
 * migrations. Failure details go to the log, never into the response.
 */
export function createReadinessProbe(
  db: Db,
  logger: Logger,
  options: ReadinessOptions = {},
): ReadinessProbe {
  const timeoutMs = options.timeoutMs ?? 2_000;
  const provider = options.provider ?? migrationProvider;
  return async () => {
    try {
      const status = await withTimeout(getMigrationStatus(db, provider), timeoutMs);
      const migrations =
        status.unknown.length > 0
          ? 'unrecognized'
          : status.pending.length > 0
            ? 'pending'
            : 'current';
      return {
        status: migrations === 'current' ? 'ready' : 'unavailable',
        checks: { database: 'ok', migrations },
      };
    } catch (error) {
      logger.warn({ err: error }, 'readiness check failed');
      return {
        status: 'unavailable',
        checks: { database: 'unreachable', migrations: 'unchecked' },
      };
    }
  };
}
