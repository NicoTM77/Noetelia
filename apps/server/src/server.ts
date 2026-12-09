import type { MigrationProvider } from 'kysely/migration';
import type { Logger } from 'pino';

import { buildApp, type App } from './app.ts';
import { AuthService } from './auth/service.ts';
import type { Clock } from './auth/throttle.ts';
import { describeConnection, type ServerConfig } from './config.ts';
import { createDatabase, waitForDatabase } from './db/database.ts';
import { migrationProvider, runMigrations } from './db/migrate.ts';
import { createReadinessProbe } from './health.ts';
import { createJobQueue, type JobQueue } from './jobs/queue.ts';

export interface RunningServer {
  readonly app: App;
  readonly queue: JobQueue;
  /** Stops listening, drains the job queue and closes the database pool. */
  close(): Promise<void>;
}

export interface StartOptions {
  /** Overrides the migration list; used by tests to simulate a failing migration. */
  readonly migrations?: MigrationProvider;
  /** Time source of the authentication module; tests inject a controllable clock (SEC-P1). */
  readonly clock?: Clock;
}

/**
 * Starts the application in the order required by docs/DEPLOYMENT.md §6:
 * database reachable → migrations applied (transactional) → job queue → HTTP listener.
 *
 * Any failure before the listener is up releases everything acquired so far and rejects, so a
 * failed migration never leaves the application serving.
 */
export async function startServer(
  config: ServerConfig,
  logger: Logger,
  options: StartOptions = {},
): Promise<RunningServer> {
  const provider = options.migrations ?? migrationProvider;
  const database = createDatabase(config.database, logger);
  let queue: JobQueue | undefined;
  let queueStarted = false;

  try {
    logger.info({ database: describeConnection(config.database.connection) }, 'starting');
    await waitForDatabase(database.db, logger, config.database.startupTimeoutMs);
    await runMigrations(database.db, logger, provider);

    queue = createJobQueue(database.pool, logger);
    await queue.start();
    queueStarted = true;

    const app = buildApp({
      logger,
      readiness: createReadinessProbe(database.db, logger, { provider }),
      trustedProxies: config.auth.trustedProxies,
      auth: {
        service: new AuthService({
          db: database.db,
          config: config.auth,
          clock: options.clock ?? (() => new Date()),
        }),
        config: config.auth,
      },
    });
    const startedQueue = queue;
    app.addHook('onClose', async () => {
      try {
        await startedQueue.stop();
      } catch (error) {
        logger.error({ err: error }, 'job queue did not stop cleanly');
      }
      await database.destroy();
    });
    await app.listen({ host: config.host, port: config.port });
    return {
      app,
      queue,
      close: () => app.close(),
    };
  } catch (error) {
    if (queueStarted) await queue?.stop().catch(() => undefined);
    await database.destroy().catch(() => undefined);
    throw error;
  }
}
