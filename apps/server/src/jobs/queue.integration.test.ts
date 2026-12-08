import { sql } from 'kysely';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { createDatabase, type DatabaseHandle } from '../db/database.ts';
import { runMigrations } from '../db/migrate.ts';
import { createLogger } from '../logger.ts';
import { createTestDatabase, type TestDatabase } from '../test/database.ts';
import { createJobQueue, type JobQueue } from './queue.ts';

const logger = createLogger('silent');

let testDb: TestDatabase;
let handle: DatabaseHandle;
let queue: JobQueue;

beforeEach(async () => {
  testDb = await createTestDatabase();
  handle = createDatabase(testDb.config, logger);
  await runMigrations(handle.db, logger);
  queue = createJobQueue(handle.pool, logger);
  await queue.start();
});

afterEach(async () => {
  await queue.stop();
  await handle.destroy();
  await testDb.drop();
});

async function jobCount(name: string): Promise<number> {
  const result = await sql<{
    n: string;
  }>`select count(*) as n from pgboss.job where name = ${name}`.execute(handle.db);
  return Number(result.rows[0]?.n);
}

async function waitFor(condition: () => boolean, timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error('condition not met in time');
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

describe('job queue (pg-boss on PostgreSQL 18)', () => {
  it('keeps its state in its own schema, next to the application schema', async () => {
    const schema =
      await sql`select 1 from information_schema.schemata where schema_name = 'pgboss'`.execute(
        handle.db,
      );
    expect(schema.rows).toHaveLength(1);
  });

  it('enqueues transactionally: visible after commit, absent after rollback', async () => {
    await queue.createQueue('tx-test');

    await handle.db.transaction().execute(async (trx) => {
      await queue.enqueue('tx-test', { n: 'committed' }, { transaction: trx });
    });
    await expect(
      handle.db.transaction().execute(async (trx) => {
        await queue.enqueue('tx-test', { n: 'rolled-back' }, { transaction: trx });
        throw new Error('abort the business transaction');
      }),
    ).rejects.toThrow('abort the business transaction');

    expect(await jobCount('tx-test')).toBe(1);
    const data = await sql<{
      data: { n: string };
    }>`select data from pgboss.job where name = 'tx-test'`.execute(handle.db);
    expect(data.rows[0]?.data).toEqual({ n: 'committed' });
  });

  it('runs a handler and retries a failing job with backoff until it succeeds', async () => {
    await queue.createQueue('retry-test', { retryLimit: 3, retryDelaySeconds: 1 });
    const attempts: number[] = [];
    await queue.work(
      'retry-test',
      (data) => {
        attempts.push(Date.now());
        if (attempts.length < 3) return Promise.reject(new Error('transient failure'));
        expect(data).toEqual({ job: 'flaky' });
        return Promise.resolve();
      },
      { pollingIntervalSeconds: 0.5 },
    );

    await queue.enqueue('retry-test', { job: 'flaky' });
    await waitFor(() => attempts.length >= 3, 30_000);

    // The final state is written right after the handler returns.
    let state = '';
    let retryCount = -1;
    for (let i = 0; i < 50 && state !== 'completed'; i += 1) {
      const rows = await sql<{
        state: string;
        retry_count: number;
      }>`select state, retry_count from pgboss.job where name = 'retry-test'`.execute(handle.db);
      state = rows.rows[0]?.state ?? '';
      retryCount = rows.rows[0]?.retry_count ?? -1;
      if (state !== 'completed') await new Promise((resolve) => setTimeout(resolve, 100));
    }
    expect(state).toBe('completed');
    expect(retryCount).toBe(2);
    expect(attempts).toHaveLength(3);
    // Exponential backoff with jitter: retry n waits between retryDelay*2^(n-1) and retryDelay*2^n.
    const [first = 0, second = 0, third = 0] = attempts;
    expect(second - first).toBeGreaterThanOrEqual(900);
    expect(third - second).toBeGreaterThanOrEqual(1_800);
  });

  it('delivers a delayed (scheduled) job no earlier than requested', async () => {
    await queue.createQueue('delayed-test');
    let ranAt = 0;
    await queue.work(
      'delayed-test',
      () => {
        ranAt = Date.now();
        return Promise.resolve();
      },
      { pollingIntervalSeconds: 0.5 },
    );
    const enqueuedAt = Date.now();
    await queue.enqueue('delayed-test', {}, { startAfter: 2 });
    await waitFor(() => ranAt > 0, 15_000);
    expect(ranAt - enqueuedAt).toBeGreaterThanOrEqual(1_800);
  });

  it('registers cron schedules', async () => {
    await queue.createQueue('cron-test');
    await queue.schedule('cron-test', '0 3 * * *', { reason: 'nightly' });
    const rows = await sql<{
      cron: string;
    }>`select cron from pgboss.schedule where name = 'cron-test'`.execute(handle.db);
    expect(rows.rows).toEqual([{ cron: '0 3 * * *' }]);
  });
});
