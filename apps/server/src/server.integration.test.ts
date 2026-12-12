import { mkdtemp, rm } from 'node:fs/promises';
import { createServer, type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { sql, type Kysely } from 'kysely';
import type { Migration, MigrationProvider } from 'kysely/migration';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { defaultAuthConfig, type ServerConfig } from './config.ts';
import { createDatabase } from './db/database.ts';
import { migrations } from './db/migrate.ts';
import { createLogger } from './logger.ts';
import { defaultMediaPolicy } from './media/policy.ts';
import { startServer, type RunningServer } from './server.ts';
import { createTestDatabase, type TestDatabase } from './test/database.ts';

const logger = createLogger('silent');

let testDb: TestDatabase;
let mediaDir: string;
const running: RunningServer[] = [];

beforeEach(async () => {
  testDb = await createTestDatabase();
  mediaDir = await mkdtemp(join(tmpdir(), 'noetelia-media-'));
});

afterEach(async () => {
  for (const server of running.splice(0)) await server.close().catch(() => undefined);
  await testDb.drop();
  await rm(mediaDir, { recursive: true, force: true });
});

function configFor(overrides: Partial<ServerConfig> = {}): ServerConfig {
  return {
    host: '127.0.0.1',
    port: 0,
    logLevel: 'silent',
    database: testDb.config,
    auth: defaultAuthConfig('http://localhost:3000'),
    media: { dir: mediaDir, policy: defaultMediaPolicy() },
    ...overrides,
  };
}

async function start(
  overrides: Partial<ServerConfig> = {},
  provider?: MigrationProvider,
): Promise<RunningServer> {
  const server = await startServer(
    configFor(overrides),
    logger,
    provider === undefined ? {} : { migrations: provider },
  );
  running.push(server);
  return server;
}

function baseUrl(server: RunningServer): string {
  const { port } = server.app.server.address() as AddressInfo;
  return `http://127.0.0.1:${String(port)}`;
}

async function freePort(): Promise<number> {
  const probe = createServer();
  await new Promise<void>((resolve) => {
    probe.listen(0, '127.0.0.1', resolve);
  });
  const { port } = probe.address() as AddressInfo;
  await new Promise<void>((resolve) => {
    probe.close(() => {
      resolve();
    });
  });
  return port;
}

const broken: Migration = {
  async up(db: Kysely<unknown>) {
    await sql`create table half_done (id int)`.execute(db);
    throw new Error('simulated migration failure');
  },
};

describe('startup and health endpoints against PostgreSQL 18', () => {
  it('migrates on start and reports ready', async () => {
    const server = await start();
    const live = await fetch(`${baseUrl(server)}/health/live`);
    expect(live.status).toBe(200);
    const ready = await fetch(`${baseUrl(server)}/health/ready`);
    expect(ready.status).toBe(200);
    expect(await ready.json()).toEqual({
      status: 'ready',
      checks: { database: 'ok', migrations: 'current' },
    });
    expect(ready.headers.get('x-request-id')).toMatch(/^[0-9a-f-]{36}$/u);
  });

  it('reports not ready (503) while liveness stays up when the database disappears', async () => {
    const server = await start();
    await testDb.drop();
    const ready = await fetch(`${baseUrl(server)}/health/ready`);
    expect(ready.status).toBe(503);
    expect(await ready.json()).toEqual({
      status: 'unavailable',
      checks: { database: 'unreachable', migrations: 'unchecked' },
    });
    expect((await fetch(`${baseUrl(server)}/health/live`)).status).toBe(200);
  });

  it('reports not ready when a migration is pending for this build', async () => {
    const server = await start();
    // A newer build's migration list on the same database: the probe of the running app is
    // unchanged, so emulate "pending" by deleting the baseline record directly.
    const admin = createDatabase(testDb.config, logger);
    try {
      await sql`delete from kysely_migration where name = '0001_baseline'`.execute(admin.db);
    } finally {
      await admin.destroy();
    }
    const ready = await fetch(`${baseUrl(server)}/health/ready`);
    expect(ready.status).toBe(503);
    expect(await ready.json()).toEqual({
      status: 'unavailable',
      checks: { database: 'ok', migrations: 'pending' },
    });
  });
});

describe('persistence across restarts', () => {
  it('keeps data and does not re-run migrations when the application restarts', async () => {
    const first = await start();
    const check = createDatabase(testDb.config, logger);
    try {
      await sql`insert into system_metadata (key, value) values ('restart-marker', 'still here')`.execute(
        check.db,
      );
      const before = await sql<{
        value: string;
      }>`select value from system_metadata where key = 'instance_id'`.execute(check.db);
      const applied = await sql<{
        name: string;
        timestamp: string;
      }>`select name, timestamp from kysely_migration`.execute(check.db);

      const firstUrl = baseUrl(first);
      await first.close();
      running.splice(running.indexOf(first), 1);
      await expect(fetch(`${firstUrl}/health/live`)).rejects.toThrow();

      const second = await start();
      expect((await fetch(`${baseUrl(second)}/health/ready`)).status).toBe(200);

      const after = await sql<{
        value: string;
      }>`select value from system_metadata where key = 'instance_id'`.execute(check.db);
      const marker = await sql<{
        value: string;
      }>`select value from system_metadata where key = 'restart-marker'`.execute(check.db);
      const appliedAfter = await sql<{
        name: string;
        timestamp: string;
      }>`select name, timestamp from kysely_migration`.execute(check.db);
      expect(after.rows).toEqual(before.rows);
      expect(marker.rows[0]?.value).toBe('still here');
      expect(appliedAfter.rows).toEqual(applied.rows);
    } finally {
      await check.destroy();
    }
  });
});

describe('failed startup', () => {
  it('a failing migration prevents the app from serving and leaves the schema untouched', async () => {
    const port = await freePort();
    const provider: MigrationProvider = {
      getMigrations: () => Promise.resolve({ ...migrations, '0002_broken': broken }),
    };
    await expect(start({ port }, provider)).rejects.toThrow('0002_broken failed');

    await expect(fetch(`http://127.0.0.1:${String(port)}/health/live`)).rejects.toThrow();
    const check = createDatabase(testDb.config, logger);
    try {
      const tables = await sql<{
        name: string;
      }>`select table_name as name from information_schema.tables where table_schema = 'public' and table_name in ('half_done', 'system_metadata')`.execute(
        check.db,
      );
      expect(tables.rows).toEqual([]);
      // The job-queue schema is only created after migrations succeeded.
      const queue =
        await sql`select 1 from information_schema.schemata where schema_name = 'pgboss'`.execute(
          check.db,
        );
      expect(queue.rows).toEqual([]);
    } finally {
      await check.destroy();
    }
  });

  it('fails when the database stays unreachable', async () => {
    const config = configFor();
    const unreachable: ServerConfig = {
      ...config,
      database: {
        ...config.database,
        connection: { connectionString: 'postgres://nobody:nothing@127.0.0.1:1/none' },
        startupTimeoutMs: 1_500,
      },
    };
    await expect(startServer(unreachable, logger)).rejects.toThrow('did not become reachable');
  });
});
