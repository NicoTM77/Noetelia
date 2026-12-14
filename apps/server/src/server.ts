import type { MigrationProvider } from 'kysely/migration';
import type { Logger } from 'pino';

import { buildApp, type App } from './app.ts';
import { AuthService } from './auth/service.ts';
import type { Clock } from './auth/throttle.ts';
import { describeConnection, type ServerConfig } from './config.ts';
import { createHmac } from 'node:crypto';

import { createDatabase, waitForDatabase } from './db/database.ts';
import { migrationProvider, runMigrations } from './db/migrate.ts';
import { createReadinessProbe } from './health.ts';
import type { BearerResolver } from './knowledge/guard.ts';
import { createJobQueue, type JobQueue } from './jobs/queue.ts';
import { createMediaContext, type MediaOverrides } from './media/context.ts';
import type { MediaPolicy } from './media/policy.ts';
import { registerMediaRecovery } from './media/recovery.ts';
import { prepareVolume } from './media/store.ts';
import { webAppOptions } from './web/app.ts';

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
  /**
   * Resolves bearer tokens of agents and devices. Their issuing belongs to the token milestone, so
   * production installs none (every `Authorization` header is then an invalid credential); tests
   * inject one to exercise the principal-type and scope checks of the knowledge operations.
   */
  readonly bearer?: BearerResolver;
  /** Hosts of external videos that a `video` directive may embed (D-016); none by default. */
  readonly videoHosts?: readonly string[];
  /** Replaces the media policy and seams (processing runner, hooks, free space) in tests. */
  readonly media?: MediaOverrides & { readonly policy?: MediaPolicy };
  /**
   * Registers the media recovery job (docs/MEDIA_STORAGE.md §5.2: at start-up and every 15
   * minutes). On by default; the integration harness switches it off so that a background run
   * never interleaves with a test's own deterministic sweeps, and one test turns it on.
   */
  readonly mediaRecovery?: boolean;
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

    // The media volume must be usable before the listener is up (docs/DEPLOYMENT.md §6).
    await prepareVolume(config.media.dir);
    const clock = options.clock ?? (() => new Date());
    const mediaPolicy = options.media?.policy ?? config.media.policy;
    const mediaContext = createMediaContext({
      db: database.db,
      clock,
      dir: config.media.dir,
      policy: mediaPolicy,
      overrides: options.media ?? {},
    });
    if (options.mediaRecovery !== false) {
      await registerMediaRecovery(queue, {
        db: database.db,
        root: config.media.dir,
        policy: mediaPolicy,
        now: clock,
        logger,
      });
    }
    const authService = new AuthService({ db: database.db, config: config.auth, clock });
    // Keyset cursors are signed with a key derived from the instance ID of the baseline migration.
    const instance = await database.db
      .selectFrom('system_metadata')
      .select('value')
      .where('key', '=', 'instance_id')
      .executeTakeFirstOrThrow();
    const cursorKey = createHmac('sha256', 'noetelia:cursor:v1').update(instance.value).digest();
    const web = webAppOptions(config, options.videoHosts ?? [], logger);
    const app = buildApp({
      logger,
      readiness: createReadinessProbe(database.db, logger, { provider }),
      trustedProxies: config.auth.trustedProxies,
      auth: { service: authService, config: config.auth },
      knowledge: {
        service: authService,
        config: config.auth,
        db: database.db,
        clock,
        policy: { videoHosts: options.videoHosts ?? [] },
        // The purge discloses when the owner's collection may unlink the bytes (§6.3).
        mediaGraceSeconds: mediaPolicy.collection.graceSeconds,
        cursorKey,
        confirmationKey: createHmac('sha256', 'noetelia:confirmation:v1')
          .update(instance.value)
          .digest(),
        ...(options.bearer === undefined ? {} : { bearer: options.bearer }),
      },
      ...(web === undefined ? {} : { web }),
      media: {
        service: authService,
        config: config.auth,
        media: mediaContext,
        ...(options.bearer === undefined ? {} : { bearer: options.bearer }),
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
