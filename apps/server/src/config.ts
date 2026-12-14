import { readFileSync } from 'node:fs';
import { isIP } from 'node:net';
import { isAbsolute } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  defaultMediaPolicy,
  withGcGrace,
  withUploadLimits,
  type MediaPolicy,
} from './media/policy.ts';

/** Environment source; `process.env` in production, a plain object in tests. */
export type Env = Record<string, string | undefined>;
/** Reads a (secret) file; injectable so tests need no files. */
export type ReadTextFile = (path: string) => string;

export type DatabaseConnection =
  | { readonly connectionString: string }
  | {
      readonly host: string;
      readonly port: number;
      readonly database: string;
      readonly user: string;
      readonly password: string;
    };

export interface DatabaseConfig {
  readonly connection: DatabaseConnection;
  /** Maximum connections of the application pool (shared with the job queue). */
  readonly poolMax: number;
  /** How long startup waits for the database to accept connections before failing. */
  readonly startupTimeoutMs: number;
}

export const LOG_LEVELS = ['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'] as const;
export type LogLevel = (typeof LOG_LEVELS)[number];

/**
 * Authentication settings. Values and bounds are the SEC-P1 disposition recorded in
 * docs/SECURITY.md §2.2 (owner-approved, D-036).
 */
export interface AuthConfig {
  /** Canonical external origin (`scheme://host[:port]`, no trailing slash). */
  readonly publicOrigin: string;
  /** Peers (IPs/CIDRs) whose forwarded headers are honoured; empty = none (NFR-SEC-010). */
  readonly trustedProxies: readonly string[];
  /** A session expires after this long without use. */
  readonly sessionIdleTimeoutSeconds: number;
  /** A session expires this long after login, however active it is. */
  readonly sessionAbsoluteTimeoutSeconds: number;
  readonly throttle: ThrottleConfig;
}

export interface ThrottleConfig {
  /** Consecutive failures per account before a lockout begins (3 = the 4th failure locks). */
  readonly accountFreeFailures: number;
  /** Failures per source address before a lockout begins. */
  readonly sourceFreeFailures: number;
  /** Upper bound of one lockout. */
  readonly maxDelaySeconds: number;
  /** Failures are forgotten after this long without a new failure. */
  readonly windowSeconds: number;
}

/** The media volume and its policy (docs/MEDIA_STORAGE.md §2, docs/DEPLOYMENT.md §3, §4). */
export interface MediaConfig {
  /** Absolute path of the media volume (`/data/media` in the image). */
  readonly dir: string;
  readonly policy: MediaPolicy;
}

/** Where the built knowledge UI (`apps/web`) is served from (D-041, docs/DEPLOYMENT.md §4). */
export interface WebConfig {
  /** Absolute directory of the build; contains `index.html`. */
  readonly dir: string;
  /**
   * `true` when `WEB_DIR` named the directory: it must then exist, or start-up fails. The image
   * default (`/app/web`, next to `dist/`) is optional so that a source checkout still starts as an
   * API-only server; the image build asserts that it is present.
   */
  readonly required: boolean;
}

export interface ServerConfig {
  readonly host: string;
  readonly port: number;
  readonly logLevel: LogLevel;
  readonly database: DatabaseConfig;
  readonly auth: AuthConfig;
  readonly media: MediaConfig;
  readonly web?: WebConfig;
}

const DEFAULT_MEDIA_DIR = '/data/media';

/** `/app/web` for the compiled `/app/dist/config.js`; `apps/server/web` (absent) from source. */
const DEFAULT_WEB_DIR = fileURLToPath(new URL('../web/', import.meta.url));

/** `WEB_DIR`: absolute path of the built web UI, default `web/` next to the compiled `dist/`. */
export function loadWebConfig(env: Env): WebConfig {
  const dir = nonEmpty(env['WEB_DIR']);
  if (dir === undefined) return { dir: DEFAULT_WEB_DIR, required: false };
  if (!isAbsolute(dir) || dir.includes('\0')) {
    throw new Error('Invalid WEB_DIR: an absolute path is required');
  }
  return { dir, required: true };
}

/**
 * `MEDIA_DIR` (absolute path, default `/data/media`) and `MEDIA_UPLOAD_LIMITS`, a comma-separated
 * list of `type=bytes` that lowers or raises the per-type upload limit up to the 2 GiB ceiling.
 */
export function loadMediaConfig(env: Env): MediaConfig {
  const dir = nonEmpty(env['MEDIA_DIR']) ?? DEFAULT_MEDIA_DIR;
  if (!isAbsolute(dir) || dir.includes('\0')) {
    throw new Error('Invalid MEDIA_DIR: an absolute path is required');
  }
  const limited = withUploadLimits(defaultMediaPolicy(), env['MEDIA_UPLOAD_LIMITS']);
  return { dir, policy: withGcGrace(limited, env['MEDIA_GC_GRACE_SECONDS']) };
}

const DEFAULT_HOST = '127.0.0.1';
const DEFAULT_PORT = 3000;
const DEFAULT_LOG_LEVEL: LogLevel = 'info';
const DEFAULT_DB_PORT = 5432;
const DEFAULT_DB_NAME = 'noetelia';
const DEFAULT_DB_USER = 'noetelia';
const DEFAULT_POOL_MAX = 10;
const DEFAULT_STARTUP_TIMEOUT_MS = 60_000;

function nonEmpty(value: string | undefined): string | undefined {
  return value === undefined || value === '' ? undefined : value;
}

/**
 * Reads a setting that may hold a secret: either `NAME` or `NAME_FILE` (path of a file whose
 * content is the value, e.g. a Compose/Docker secret). Setting both is rejected. Error messages
 * never contain the value (NFR-SEC-008).
 */
export function readSecret(
  env: Env,
  name: string,
  readFile: ReadTextFile = (path) => readFileSync(path, 'utf8'),
): string | undefined {
  const direct = nonEmpty(env[name]);
  const filePath = nonEmpty(env[`${name}_FILE`]);
  if (direct !== undefined && filePath !== undefined) {
    throw new Error(`Set only one of ${name} and ${name}_FILE`);
  }
  if (filePath === undefined) return direct;
  let content: string;
  try {
    content = readFile(filePath);
  } catch {
    throw new Error(`Cannot read ${name}_FILE (${filePath})`);
  }
  const value = content.replace(/[\r\n]+$/u, '');
  if (value === '') throw new Error(`${name}_FILE (${filePath}) is empty`);
  return value;
}

function parseInteger(env: Env, name: string, fallback: number, min: number, max: number): number {
  const raw = nonEmpty(env[name]);
  if (raw === undefined) return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new Error(`Invalid ${name}: ${raw}`);
  }
  return value;
}

/**
 * Database settings (docs/DEPLOYMENT.md §4): either `DATABASE_URL` / `DATABASE_URL_FILE`, or the
 * discrete `DATABASE_HOST`, `DATABASE_PORT`, `DATABASE_NAME`, `DATABASE_USER` plus
 * `DATABASE_PASSWORD` / `DATABASE_PASSWORD_FILE`.
 */
export function loadDatabaseConfig(env: Env, readFile?: ReadTextFile): DatabaseConfig {
  const poolMax = parseInteger(env, 'DATABASE_POOL_MAX', DEFAULT_POOL_MAX, 2, 100);
  const startupTimeoutMs = parseInteger(
    env,
    'DATABASE_STARTUP_TIMEOUT_MS',
    DEFAULT_STARTUP_TIMEOUT_MS,
    0,
    3_600_000,
  );

  const url = readSecret(env, 'DATABASE_URL', readFile);
  if (url !== undefined) {
    const discrete = [
      'DATABASE_HOST',
      'DATABASE_PORT',
      'DATABASE_NAME',
      'DATABASE_USER',
      'DATABASE_PASSWORD',
      'DATABASE_PASSWORD_FILE',
    ].filter((name) => nonEmpty(env[name]) !== undefined);
    if (discrete.length > 0) {
      throw new Error('Set either DATABASE_URL or the discrete DATABASE_* settings, not both');
    }
    return { connection: { connectionString: url }, poolMax, startupTimeoutMs };
  }

  const host = nonEmpty(env['DATABASE_HOST']);
  const password = readSecret(env, 'DATABASE_PASSWORD', readFile);
  if (host === undefined || password === undefined) {
    throw new Error(
      'Database not configured: set DATABASE_URL (or DATABASE_URL_FILE), or DATABASE_HOST and DATABASE_PASSWORD (or DATABASE_PASSWORD_FILE)',
    );
  }
  return {
    connection: {
      host,
      port: parseInteger(env, 'DATABASE_PORT', DEFAULT_DB_PORT, 1, 65535),
      database: nonEmpty(env['DATABASE_NAME']) ?? DEFAULT_DB_NAME,
      user: nonEmpty(env['DATABASE_USER']) ?? DEFAULT_DB_USER,
      password,
    },
    poolMax,
    startupTimeoutMs,
  };
}

/** Human-readable, secret-free description of the target database for logs. */
export function describeConnection(connection: DatabaseConnection): string {
  if ('connectionString' in connection) {
    try {
      const url = new URL(connection.connectionString);
      return `${url.hostname}:${url.port === '' ? String(DEFAULT_DB_PORT) : url.port}${url.pathname}`;
    } catch {
      return '(DATABASE_URL)';
    }
  }
  return `${connection.host}:${String(connection.port)}/${connection.database}`;
}

/** SEC-P1 defaults (docs/SECURITY.md §2.2). */
export const DEFAULT_THROTTLE: ThrottleConfig = {
  accountFreeFailures: 3,
  sourceFreeFailures: 10,
  maxDelaySeconds: 900,
  windowSeconds: 3600,
};
export const DEFAULT_SESSION_IDLE_TIMEOUT_SECONDS = 24 * 3600;
export const DEFAULT_SESSION_ABSOLUTE_TIMEOUT_SECONDS = 30 * 24 * 3600;

/** Authentication settings with the SEC-P1 defaults for the given origin; used by tests. */
export function defaultAuthConfig(publicOrigin: string): AuthConfig {
  return {
    publicOrigin,
    trustedProxies: [],
    sessionIdleTimeoutSeconds: DEFAULT_SESSION_IDLE_TIMEOUT_SECONDS,
    sessionAbsoluteTimeoutSeconds: DEFAULT_SESSION_ABSOLUTE_TIMEOUT_SECONDS,
    throttle: DEFAULT_THROTTLE,
  };
}

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

/**
 * `PUBLIC_ORIGIN`: the external origin users reach the application on (docs/DEPLOYMENT.md §4).
 * It anchors the CSRF origin check and the CLI login link, so it must be explicit. `https` is
 * required; `http` is accepted only for a loopback host (local evaluation), where browsers still
 * honour `Secure` cookies.
 */
export function parsePublicOrigin(raw: string | undefined): string {
  const value = nonEmpty(raw);
  if (value === undefined) {
    throw new Error(
      'PUBLIC_ORIGIN is required (external origin, for example https://noetelia.example)',
    );
  }
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error('Invalid PUBLIC_ORIGIN: not a URL');
  }
  const bare = url.pathname === '/' && url.search === '' && url.hash === '';
  if (!bare || url.username !== '' || url.password !== '' || url.origin === 'null') {
    throw new Error(
      'Invalid PUBLIC_ORIGIN: expected scheme://host[:port] without path or credentials',
    );
  }
  if (
    url.protocol !== 'https:' &&
    !(url.protocol === 'http:' && LOOPBACK_HOSTS.has(url.hostname))
  ) {
    throw new Error('Invalid PUBLIC_ORIGIN: https is required (http only for localhost)');
  }
  return url.origin;
}

/**
 * `TRUSTED_PROXIES`: comma-separated IP addresses or CIDR ranges of the reverse proxies whose
 * `X-Forwarded-*` headers are honoured. Default empty: forwarded headers are ignored.
 */
export function parseTrustedProxies(raw: string | undefined): string[] {
  const value = nonEmpty(raw);
  if (value === undefined) return [];
  return value.split(',').map((part) => {
    const entry = part.trim();
    const [address = '', prefix, ...rest] = entry.split('/');
    const family = isIP(address);
    const maxPrefix = family === 4 ? 32 : 128;
    const prefixOk =
      prefix === undefined || (/^\d{1,3}$/u.test(prefix) && Number(prefix) <= maxPrefix);
    if (family === 0 || !prefixOk || rest.length > 0) {
      throw new Error(`Invalid TRUSTED_PROXIES entry: ${entry}`);
    }
    return entry;
  });
}

/** Authentication settings (docs/SECURITY.md §2.1/§2.2, docs/DEPLOYMENT.md §4). */
export function loadAuthConfig(env: Env): AuthConfig {
  const idle = parseInteger(
    env,
    'SESSION_IDLE_TIMEOUT_SECONDS',
    DEFAULT_SESSION_IDLE_TIMEOUT_SECONDS,
    60,
    400 * 24 * 3600,
  );
  const absolute = parseInteger(
    env,
    'SESSION_ABSOLUTE_TIMEOUT_SECONDS',
    DEFAULT_SESSION_ABSOLUTE_TIMEOUT_SECONDS,
    60,
    400 * 24 * 3600,
  );
  if (idle > absolute) {
    throw new Error(
      'SESSION_IDLE_TIMEOUT_SECONDS must not exceed SESSION_ABSOLUTE_TIMEOUT_SECONDS',
    );
  }
  const throttle = loadThrottleConfig(env);
  return {
    publicOrigin: parsePublicOrigin(env['PUBLIC_ORIGIN']),
    trustedProxies: parseTrustedProxies(env['TRUSTED_PROXIES']),
    sessionIdleTimeoutSeconds: idle,
    sessionAbsoluteTimeoutSeconds: absolute,
    throttle,
  };
}

function loadThrottleConfig(env: Env): ThrottleConfig {
  const throttle: ThrottleConfig = {
    accountFreeFailures: parseInteger(
      env,
      'LOGIN_ACCOUNT_FREE_FAILURES',
      DEFAULT_THROTTLE.accountFreeFailures,
      1,
      10,
    ),
    sourceFreeFailures: parseInteger(
      env,
      'LOGIN_SOURCE_FREE_FAILURES',
      DEFAULT_THROTTLE.sourceFreeFailures,
      1,
      50,
    ),
    maxDelaySeconds: parseInteger(
      env,
      'LOGIN_MAX_DELAY_SECONDS',
      DEFAULT_THROTTLE.maxDelaySeconds,
      60,
      86_400,
    ),
    windowSeconds: parseInteger(
      env,
      'LOGIN_FAILURE_WINDOW_SECONDS',
      DEFAULT_THROTTLE.windowSeconds,
      60,
      7 * 86_400,
    ),
  };
  // A lockout must never outlive the failure record that justifies it.
  if (throttle.windowSeconds < throttle.maxDelaySeconds) {
    throw new Error(
      'LOGIN_FAILURE_WINDOW_SECONDS must not be shorter than LOGIN_MAX_DELAY_SECONDS',
    );
  }
  return throttle;
}

/** Settings of the host CLI (`noetelia …`): the database and the public origin only. */
export interface CliConfig {
  readonly database: DatabaseConfig;
  readonly publicOrigin: string;
}

export function loadCliConfig(env: Env = process.env, readFile?: ReadTextFile): CliConfig {
  return {
    database: loadDatabaseConfig(env, readFile),
    publicOrigin: parsePublicOrigin(env['PUBLIC_ORIGIN']),
  };
}

/** Settings of `noetelia media …`: the database and the media volume; no public origin needed. */
export interface MediaCliConfig {
  readonly database: DatabaseConfig;
  readonly media: MediaConfig;
}

export function loadMediaCliConfig(
  env: Env = process.env,
  readFile?: ReadTextFile,
): MediaCliConfig {
  return { database: loadDatabaseConfig(env, readFile), media: loadMediaConfig(env) };
}

/** Reads the whole server configuration; invalid or missing required values fail fast. */
export function loadConfig(env: Env = process.env, readFile?: ReadTextFile): ServerConfig {
  const rawPort = env['PORT'];
  const port = rawPort === undefined || rawPort === '' ? DEFAULT_PORT : Number(rawPort);
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new Error(`Invalid PORT: ${rawPort ?? ''}`);
  }
  const host = nonEmpty(env['HOST']) ?? DEFAULT_HOST;

  const rawLevel = nonEmpty(env['LOG_LEVEL']) ?? DEFAULT_LOG_LEVEL;
  const logLevel = LOG_LEVELS.find((level) => level === rawLevel);
  if (logLevel === undefined) throw new Error(`Invalid LOG_LEVEL: ${rawLevel}`);

  return {
    host,
    port,
    logLevel,
    database: loadDatabaseConfig(env, readFile),
    auth: loadAuthConfig(env),
    media: loadMediaConfig(env),
    web: loadWebConfig(env),
  };
}
