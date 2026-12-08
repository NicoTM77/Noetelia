import { CompiledQuery, type Transaction } from 'kysely';
import type pg from 'pg';
import { PgBoss, type SendOptions, type WorkOptions } from 'pg-boss';
import type { Logger } from 'pino';

import type { DatabaseSchema } from '../db/database.ts';

/**
 * PostgreSQL-backed job queue (pg-boss, D-042/D-076; selection evidence in
 * docs/TECHNOLOGY_EVALUATION.md). It runs on the application's own node-postgres pool, keeps its
 * state in the `pgboss` schema and migrates that schema itself on `start()`.
 */
export interface JobQueue {
  /** Creates/upgrades the queue schema and starts the maintenance loops. */
  start(): Promise<void>;
  /** Stops polling and waits (bounded) for running handlers. */
  stop(): Promise<void>;
  /** Declares a queue; idempotent. Retries use exponential backoff (docs/ARCHITECTURE.md §6). */
  createQueue(name: string, options?: QueueSettings): Promise<void>;
  /**
   * Enqueues a job. With `transaction` the job is inserted in that Kysely transaction, so it
   * becomes visible only if the transaction commits (transactional enqueue).
   */
  enqueue(
    name: string,
    data: object,
    options?: SendOptions & { transaction?: Transaction<DatabaseSchema> },
  ): Promise<string | null>;
  /** Registers a handler; a thrown error fails the attempt and triggers the queue's retry policy. */
  work(
    name: string,
    handler: (data: unknown, jobId: string) => Promise<void>,
    options?: WorkOptions,
  ): Promise<string>;
  /** Registers a cron schedule (minute precision) that enqueues `data` on `name`. */
  schedule(name: string, cron: string, data?: object): Promise<void>;
}

export interface QueueSettings {
  retryLimit?: number;
  /** Initial retry delay in seconds; doubles on each retry. */
  retryDelaySeconds?: number;
}

const DEFAULT_RETRY_LIMIT = 5;
const DEFAULT_RETRY_DELAY_SECONDS = 5;

export function createJobQueue(pool: pg.Pool, logger: Logger): JobQueue {
  const boss = new PgBoss({
    db: { executeSql: (text, values) => pool.query(text, values) },
  });
  boss.on('error', (error) => {
    logger.error({ err: error }, 'job queue error');
  });

  return {
    async start() {
      await boss.start();
      logger.info('job queue started');
    },
    async stop() {
      await boss.stop({ graceful: true, timeout: 10_000 });
      logger.info('job queue stopped');
    },
    async createQueue(name, options = {}) {
      await boss.createQueue(name, {
        retryLimit: options.retryLimit ?? DEFAULT_RETRY_LIMIT,
        retryDelay: options.retryDelaySeconds ?? DEFAULT_RETRY_DELAY_SECONDS,
        retryBackoff: true,
      });
    },
    enqueue(name, data, options = {}) {
      const { transaction, ...sendOptions } = options;
      if (transaction === undefined) return boss.send(name, data, sendOptions);
      return boss.send(name, data, {
        ...sendOptions,
        db: {
          executeSql: async (text, values) => {
            const result = await transaction.executeQuery(
              CompiledQuery.raw(text, values === undefined ? [] : [...values]),
            );
            return { rows: [...result.rows] };
          },
        },
      });
    },
    work(name, handler, options = {}) {
      return boss.work(name, options, async (jobs) => {
        for (const job of jobs) await handler(job.data, job.id);
      });
    },
    async schedule(name, cron, data = {}) {
      await boss.schedule(name, cron, data);
    },
  };
}
