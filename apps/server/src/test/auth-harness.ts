import { request, type IncomingHttpHeaders } from 'node:http';
import type { AddressInfo } from 'node:net';

import { runCli } from '../cli.ts';
import { defaultAuthConfig, type AuthConfig, type ServerConfig } from '../config.ts';
import { createDatabase, type DatabaseHandle } from '../db/database.ts';
import { createLogger } from '../logger.ts';
import type { BearerResolver } from '../knowledge/guard.ts';
import { startServer, type RunningServer } from '../server.ts';
import { createTestDatabase, type TestDatabase } from './database.ts';

/**
 * Harness of the authentication integration tests: a throw-away PostgreSQL 18 database, the real
 * server on an ephemeral port, a controllable clock (SEC-P1 requires an injectable clock) and
 * captured operational logs.
 */

export const ORIGIN = 'https://noetelia.example';
export const OWNER_PASSWORD = 'violet-harbour-seventeen-lamps';
export const OTHER_PASSWORD = 'amber-meadow-twelve-kettles';

export interface HttpResult {
  readonly status: number;
  readonly headers: IncomingHttpHeaders;
  readonly text: string;
  // eslint-disable-next-line @typescript-eslint/no-unnecessary-type-parameters -- mirrors light-my-request's json<T>()
  json<T = Record<string, unknown>>(): T;
}

export interface HttpOptions {
  readonly headers?: Record<string, string>;
  readonly body?: unknown;
  /** Raw body text; overrides `body`. */
  readonly rawBody?: string;
}

export interface Harness {
  readonly db: TestDatabase;
  readonly server: RunningServer;
  readonly handle: DatabaseHandle;
  readonly logs: string[];
  readonly authConfig: AuthConfig;
  /** Sets the server clock; the initial value is 2026-12-09T10:00:00Z. */
  setNow(value: Date): void;
  advance(milliseconds: number): void;
  now(): Date;
  http(method: string, path: string, options?: HttpOptions): Promise<HttpResult>;
  close(): Promise<void>;
}

export interface HarnessOptions {
  readonly auth?: Partial<AuthConfig>;
  /** Bearer-token resolver standing in for the token milestone (agents and devices). */
  readonly bearer?: BearerResolver;
  readonly videoHosts?: readonly string[];
}

export async function startHarness(options: HarnessOptions = {}): Promise<Harness> {
  const db = await createTestDatabase();
  let current = new Date('2026-12-09T10:00:00.000Z');
  const logs: string[] = [];
  const logger = createLogger('info', { write: (line: string) => void logs.push(line) });
  const authConfig: AuthConfig = { ...defaultAuthConfig(ORIGIN), ...options.auth };
  const config: ServerConfig = {
    host: '127.0.0.1',
    port: 0,
    logLevel: 'info',
    database: db.config,
    auth: authConfig,
  };
  let server: RunningServer;
  try {
    server = await startServer(config, logger, {
      clock: () => new Date(current.getTime()),
      ...(options.bearer === undefined ? {} : { bearer: options.bearer }),
      ...(options.videoHosts === undefined ? {} : { videoHosts: options.videoHosts }),
    });
  } catch (error) {
    await db.drop();
    throw error;
  }
  const handle = createDatabase({ ...db.config, poolMax: 3 }, createLogger('silent'));
  const { port } = server.app.server.address() as AddressInfo;

  return {
    db,
    server,
    handle,
    logs,
    authConfig,
    setNow: (value) => {
      current = value;
    },
    advance: (milliseconds) => {
      current = new Date(current.getTime() + milliseconds);
    },
    now: () => new Date(current.getTime()),
    http: (method, path, httpOptions = {}) =>
      new Promise<HttpResult>((resolve, reject) => {
        const payload =
          httpOptions.rawBody ??
          (httpOptions.body === undefined ? undefined : JSON.stringify(httpOptions.body));
        const headers: Record<string, string> = { ...(httpOptions.headers ?? {}) };
        if (payload !== undefined) {
          headers['content-type'] ??= 'application/json';
          headers['content-length'] = String(Buffer.byteLength(payload));
        }
        const req = request({ host: '127.0.0.1', port, method, path, headers }, (response) => {
          const chunks: Buffer[] = [];
          response.on('data', (chunk: Buffer) => chunks.push(chunk));
          response.on('end', () => {
            const text = Buffer.concat(chunks).toString('utf8');
            resolve({
              status: response.statusCode ?? 0,
              headers: response.headers,
              text,
              // eslint-disable-next-line @typescript-eslint/no-unnecessary-type-parameters -- see HttpResult.json
              json: <T>() => JSON.parse(text) as T,
            });
          });
        });
        req.on('error', reject);
        if (payload !== undefined) req.write(payload);
        req.end();
      }),
    async close() {
      await server.close().catch(() => undefined);
      await handle.destroy().catch(() => undefined);
      await db.drop();
    },
  };
}

export interface CliResult {
  readonly status: number;
  readonly out: string;
  readonly err: string;
}

/** Runs the host CLI against the harness database, as `docker compose exec app noetelia …`. */
export async function runCliOn(harness: Harness, args: string[]): Promise<CliResult> {
  const out: string[] = [];
  const err: string[] = [];
  const status = await runCli(args, {
    env: { DATABASE_URL: harness.db.url, PUBLIC_ORIGIN: ORIGIN },
    io: { out: (text) => out.push(text), err: (text) => err.push(text) },
    clock: () => harness.now(),
  });
  return { status, out: out.join(''), err: err.join('') };
}

/** The one-time token in the link printed by `noetelia auth setup|recover`. */
export function tokenFromLink(cliOutput: string): string {
  const match = /^https:\/\/noetelia\.example\/auth\/link#token=([A-Za-z0-9_-]{43})$/mu.exec(
    cliOutput,
  );
  if (match?.[1] === undefined) throw new Error('no login link in CLI output');
  return match[1];
}

/** First-run setup as an operator performs it: CLI link, then the password set through the API. */
export async function provisionOwner(
  harness: Harness,
  password = OWNER_PASSWORD,
): Promise<SessionState> {
  const setup = await runCliOn(harness, ['auth', 'setup']);
  if (setup.status !== 0) throw new Error(`setup failed: ${setup.err}`);
  const response = await harness.http('POST', '/api/v1/auth/link/redeem', {
    body: { token: tokenFromLink(setup.out), password },
  });
  if (response.status !== 200) throw new Error(`redeem failed: ${response.text}`);
  const body = response.json<{ csrf_token: string; session: { id: string } }>();
  const cookie = sessionCookieFrom(response.headers);
  if (cookie === undefined) throw new Error('no session cookie');
  return { cookie, csrf: body.csrf_token, id: body.session.id, body };
}

export interface SessionState {
  /** `name=value` of the session cookie as a browser would send it. */
  readonly cookie: string;
  readonly csrf: string;
  readonly id: string;
  readonly body: Record<string, unknown>;
}

/** Extracts the session cookie (`name=value`) from a `Set-Cookie` header list. */
export function sessionCookieFrom(headers: IncomingHttpHeaders): string | undefined {
  const raw = headers['set-cookie'] ?? [];
  const entry = raw.find((value) => value.startsWith('__Host-noetelia_session='));
  return entry?.split(';')[0];
}

/** Headers a browser sends for a state-changing same-origin request. */
export function browserHeaders(session: SessionState, extra: Record<string, string> = {}) {
  return { cookie: session.cookie, 'x-csrf-token': session.csrf, origin: ORIGIN, ...extra };
}

export async function loginAs(
  harness: Harness,
  password: string,
  headers: Record<string, string> = {},
  username = 'owner',
): Promise<SessionState> {
  const response = await harness.http('POST', '/api/v1/auth/login', {
    headers,
    body: { username, password },
  });
  if (response.status !== 200) {
    throw new Error(`login failed with ${String(response.status)}: ${response.text}`);
  }
  const body = response.json<{ csrf_token: string; session: { id: string } }>();
  const cookie = sessionCookieFrom(response.headers);
  if (cookie === undefined) throw new Error('no session cookie');
  return { cookie, csrf: body.csrf_token, id: body.session.id, body };
}
