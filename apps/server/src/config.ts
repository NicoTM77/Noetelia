import { readFileSync } from 'node:fs';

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

export interface ServerConfig {
  readonly host: string;
  readonly port: number;
  readonly logLevel: LogLevel;
  readonly database: DatabaseConfig;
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

  return { host, port, logLevel, database: loadDatabaseConfig(env, readFile) };
}
