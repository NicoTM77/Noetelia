// Throwaway spike for D-076: exercise pg-boss and Graphile Worker against PostgreSQL 18.
// Criteria: transactional enqueue (commit / rollback), retry with backoff, scheduled jobs.
// Results and interpretation: docs/research/2026-12-08-job-queue-spike.md.
//
// Run in an empty directory with a disposable PostgreSQL 18 database (the script drops the
// `pgboss` and `graphile_worker` schemas first!):
//   npm install --ignore-scripts --save-exact pg-boss@12.41.0 graphile-worker@0.18.1 pg@8.23.1
//   SPIKE_DATABASE_URL=postgres://… node this-file.mjs          (~2.5 minutes)
// Optional: SPIKE_CRON_MONITOR=5 sets pg-boss' cronMonitorIntervalSeconds; SPIKE_ONLY=pgboss skips Graphile.
import pg from 'pg';
import { PgBoss } from 'pg-boss';
import { run, makeWorkerUtils, parseCronItems } from 'graphile-worker';

const url = process.env.SPIKE_DATABASE_URL;
let cronRuns = 0;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const admin = new pg.Pool({ connectionString: url, max: 2 });
console.log('server', (await admin.query('select version()')).rows[0].version);

async function pgBoss() {
  console.log('--- pg-boss', PgBoss.name);
  await admin.query('drop schema if exists pgboss cascade');
  await admin.query('create table if not exists spike_t (id int)');
  const monitor = process.env.SPIKE_CRON_MONITOR;
  const boss = new PgBoss({
    connectionString: url,
    max: 3,
    ...(monitor ? { cronMonitorIntervalSeconds: Number(monitor) } : {}),
  });
  boss.on('error', (e) => console.log('boss error', e.message));
  const t0 = Date.now();
  await boss.start();
  console.log('start (incl. own schema migration) ms', Date.now() - t0);
  await boss.createQueue('q', { retryLimit: 3, retryDelay: 1, retryBackoff: true });

  // transactional enqueue: use a caller-owned client/transaction through the `db` option
  const client = await admin.connect();
  const db = { executeSql: (text, values) => client.query(text, values) };
  await client.query('begin');
  const idCommitted = await boss.send('q', { n: 'commit' }, { db });
  await client.query('commit');
  await client.query('begin');
  const idRolledBack = await boss.send('q', { n: 'rollback' }, { db });
  await client.query('rollback');
  client.release();
  const rows = (await admin.query('select id, data from pgboss.job where name = $1', ['q'])).rows;
  console.log('tx enqueue: committed id present:', rows.some((r) => r.id === idCommitted),
    '| rolled-back id present:', rows.some((r) => r.id === idRolledBack));

  // retry/backoff: fail first two attempts
  const attempts = [];
  await boss.work('q', { pollingIntervalSeconds: 0.5 }, async ([job]) => {
    attempts.push({ at: Date.now() - t0, retryCount: job.retryCount ?? null, n: job.data.n });
    if (job.data.n === 'commit' && attempts.filter((a) => a.n === 'commit').length < 3) throw new Error('boom');
  });
  await sleep(8000);
  console.log('attempts', JSON.stringify(attempts));
  const state = (await admin.query('select state, retry_count from pgboss.job where id = $1', [idCommitted])).rows;
  console.log('final state', JSON.stringify(state));

  // scheduled: delayed one-off and cron schedule
  const when = Date.now();
  let delayedAt = null;
  await boss.createQueue('delayed');
  await boss.work('delayed', { pollingIntervalSeconds: 0.5 }, async () => { delayedAt = Date.now() - when; });
  await boss.send('delayed', {}, { startAfter: 2 });
  await boss.createQueue('cron');
  let cronRuns = 0;
  await boss.work('cron', { pollingIntervalSeconds: 0.5 }, async () => { cronRuns++; });
  await boss.schedule('cron', '* * * * *', {});
  console.log('schedules', JSON.stringify((await boss.getSchedules()).map((s) => ({ name: s.name, cron: s.cron }))));
  await sleep(70000);
  console.log('cron runs in 70s', cronRuns);
  console.log('delayed job ran after ms', delayedAt);
  const t1 = Date.now();
  await boss.stop({ graceful: true, timeout: 5000 });
  console.log('stop ms', Date.now() - t1);
  console.log('tables', (await admin.query("select count(*) from information_schema.tables where table_schema='pgboss'")).rows[0].count);
}

async function graphile() {
  console.log('--- graphile-worker'); cronRuns = 0;
  await admin.query('drop schema if exists graphile_worker cascade');
  const t0 = Date.now();
  const utils = await makeWorkerUtils({ connectionString: url });
  await utils.migrate();
  console.log('migrate ms', Date.now() - t0);
  const attempts = [];
  const runner = await run({
    connectionString: url,
    concurrency: 2,
    pollInterval: 500,
    taskList: {
      flaky: async (payload, helpers) => {
        attempts.push({ at: Date.now() - t0, attempt: helpers.job.attempts, n: payload.n });
        if (payload.n === 'commit' && helpers.job.attempts < 3) throw new Error('boom');
      },
      delayed: async () => { delayedAt = Date.now() - when; },
      cron: async () => { cronRuns++; },
    },
    parsedCronItems: parseCronItems([{ task: 'cron', match: '* * * * *', identifier: 'cron-every-minute' }]),
    noHandleSignals: true,
  });
  let delayedAt = null;
  const when = Date.now();
  const client = await admin.connect();
  await client.query('begin');
  await client.query("select graphile_worker.add_job('flaky', json_build_object('n','commit'))");
  await client.query('commit');
  await client.query('begin');
  await client.query("select graphile_worker.add_job('flaky', json_build_object('n','rollback'))");
  await client.query('rollback');
  await client.query("select graphile_worker.add_job('delayed', '{}', run_at := now() + interval '2 seconds')");
  client.release();
  const jobs = (await admin.query('select t.identifier as task_identifier, payload from graphile_worker._private_jobs j join graphile_worker._private_tasks t on t.id=j.task_id')).rows;
  console.log('jobs present after tx commit/rollback', JSON.stringify(jobs.map((j) => j.payload)));
  await sleep(70000);
  console.log('cron runs in 70s', cronRuns);
  console.log('attempts', JSON.stringify(attempts));
  console.log('delayed job ran after ms', delayedAt);
  console.log('remaining jobs', (await admin.query('select count(*) from graphile_worker._private_jobs')).rows[0].count);
  const t1 = Date.now();
  await runner.stop();
  await utils.release();
  console.log('stop ms', Date.now() - t1);
}

await pgBoss();
if (process.env.SPIKE_ONLY !== 'pgboss') await graphile();
await admin.end();
process.exit(0);
