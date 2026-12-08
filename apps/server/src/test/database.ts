import { randomBytes } from 'node:crypto';

import pg from 'pg';

import type { DatabaseConfig } from '../config.ts';

export interface TestDatabase {
  readonly name: string;
  readonly config: DatabaseConfig;
  /** Connection string of the throw-away database. */
  readonly url: string;
  /** Drops the database (terminating remaining sessions). Safe to call twice. */
  drop(): Promise<void>;
}

/**
 * Creates an empty, uniquely named database on the PostgreSQL server in `TEST_DATABASE_URL` (a
 * role that may `CREATE DATABASE`). Fails loudly if the variable is missing, so the integration
 * suite can never "pass" without a database. See CONTRIBUTING.md for how to start PostgreSQL 18.
 */
export async function createTestDatabase(): Promise<TestDatabase> {
  const adminUrl = process.env['TEST_DATABASE_URL'];
  if (adminUrl === undefined || adminUrl === '') {
    throw new Error(
      'TEST_DATABASE_URL is not set: integration tests need a PostgreSQL 18 server (see CONTRIBUTING.md)',
    );
  }
  const name = `noetelia_test_${randomBytes(6).toString('hex')}`;
  const admin = new pg.Client({ connectionString: adminUrl });
  await admin.connect();
  try {
    const version = await admin.query<{ server_version_num: string }>(
      "select current_setting('server_version_num') as server_version_num",
    );
    const major = Math.floor(Number(version.rows[0]?.server_version_num) / 10_000);
    if (major !== 18)
      throw new Error(`Integration tests require PostgreSQL 18, found ${String(major)}`);
    await admin.query(`create database ${name}`);
  } finally {
    await admin.end();
  }

  const url = new URL(adminUrl);
  url.pathname = `/${name}`;
  let dropped = false;
  return {
    name,
    url: url.toString(),
    config: {
      connection: { connectionString: url.toString() },
      poolMax: 5,
      startupTimeoutMs: 5_000,
    },
    async drop() {
      if (dropped) return;
      dropped = true;
      const client = new pg.Client({ connectionString: adminUrl });
      await client.connect();
      try {
        await client.query(`drop database if exists ${name} with (force)`);
      } finally {
        await client.end();
      }
    },
  };
}
