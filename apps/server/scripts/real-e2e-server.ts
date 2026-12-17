// A real, fresh, unseeded deployment for the browser tests of the knowledge UI
// (apps/web/e2e-real, card t_6c4e5e57). Unlike `web-e2e-server.ts` nothing is mocked: the process
// starts the application exactly as `main.ts` does (migrations, job queue, media volume, web UI)
// against a throw-away PostgreSQL 18 database and an empty media directory, and creates the owner
// the way an operator does: `noetelia auth setup` prints a one-time link and the link is redeemed
// with a password. No folder, article or source exists afterwards.
//
// Environment: TEST_DATABASE_URL (a role that may CREATE DATABASE, as for the integration tests),
// REAL_E2E_PORT (default 4281), WEB_DIR (default `apps/web/dist`), REAL_E2E_PASSWORD (default
// below; a throw-away test credential, never a real one). Not part of the image.
import { execFile } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

import { loadConfig } from '../src/config.ts';
import { createLogger } from '../src/logger.ts';
import { startServer } from '../src/server.ts';
import { createTestDatabase } from '../src/test/database.ts';

const run = promisify(execFile);
const env = process.env;
const port = Number(env['REAL_E2E_PORT'] ?? 4281);
const origin = `http://localhost:${String(port)}`;
const webDir = env['WEB_DIR'] ?? fileURLToPath(new URL('../../web/dist/', import.meta.url));
const password = env['REAL_E2E_PASSWORD'] ?? 'Noetelia-first-run-e2e-2026';

const database = await createTestDatabase();
const mediaDir = await mkdtemp(join(tmpdir(), 'noetelia-real-e2e-media-'));
const deployment: NodeJS.ProcessEnv = {
  ...env,
  DATABASE_URL: database.url,
  PUBLIC_ORIGIN: origin,
  PORT: String(port),
  HOST: '127.0.0.1',
  WEB_DIR: webDir,
  MEDIA_DIR: mediaDir,
  LOG_LEVEL: 'warn',
};

const cleanup = async (): Promise<void> => {
  await database.drop();
  await rm(mediaDir, { recursive: true, force: true });
};

try {
  const config = loadConfig(deployment);
  const server = await startServer(config, createLogger(config.logLevel));

  // First run, as an operator does it: the CLI prints the link, the link sets the password.
  const cli = fileURLToPath(new URL('../src/cli.ts', import.meta.url));
  const { stdout } = await run(process.execPath, [cli, 'auth', 'setup'], { env: deployment });
  const token = /token=([A-Za-z0-9_-]+)/u.exec(stdout)?.[1];
  if (token === undefined) throw new Error('The setup command printed no login link');
  const redeemed = await fetch(`${origin}/api/v1/auth/link/redeem`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin },
    body: JSON.stringify({ token, password }),
  });
  if (redeemed.status !== 200) {
    throw new Error(`Setting the owner password failed with status ${String(redeemed.status)}`);
  }

  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    process.once(signal, () => {
      server
        .close()
        .then(cleanup)
        .then(
          () => process.exit(0),
          (error: unknown) => {
            console.error(error instanceof Error ? error.message : String(error));
            process.exit(1);
          },
        );
    });
  }
  console.log(`real deployment on ${origin} (empty library, owner "owner")`);
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  await cleanup().catch(() => undefined);
  process.exit(1);
}
