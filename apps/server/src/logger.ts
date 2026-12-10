import { pino, type DestinationStream, type Logger, type LoggerOptions } from 'pino';

import type { LogLevel } from './config.ts';

/**
 * Keys whose values never reach the logs (D-048, NFR-OBS-001, NFR-SEC-008): credentials, tokens,
 * cookies, connection strings and content excerpts. Each key is redacted at the top level, one
 * and two levels deep, and inside `req`/`res` header maps.
 */
const SENSITIVE_KEYS = [
  'password',
  'passwordHash',
  'secret',
  'token',
  'accessToken',
  'refreshToken',
  'access_token',
  'refresh_token',
  'apiKey',
  'authorization',
  'cookie',
  'set-cookie',
  'connectionString',
  'databaseUrl',
  'content',
  'body',
  'excerpt',
  'bodyMarkdown',
  'body_markdown',
  // Authentication (D-036): login, password change, CLI link exchange, session and CSRF material.
  'current_password',
  'new_password',
  'csrf_token',
  'csrfToken',
  'sessionToken',
  'session_token',
  'x-csrf-token',
] as const;

export const REDACT_PATHS: readonly string[] = [
  ...SENSITIVE_KEYS.flatMap((key) => {
    const field = /^[A-Za-z_]\w*$/u.test(key) ? key : `["${key}"]`;
    const dotted = (prefix: string) =>
      field.startsWith('[') ? `${prefix}${field}` : `${prefix}.${field}`;
    return [field, dotted('*'), dotted('*.*'), dotted('req.headers'), dotted('res.headers')];
  }),
];

export const REDACTED = '[Redacted]';

/** Request fields that are safe to log; the query string is dropped because it may carry tokens. */
function serializeRequest(request: {
  method?: string;
  url?: string;
  ip?: string;
}): Record<string, string | undefined> {
  const url = request.url;
  const queryStart = url?.indexOf('?') ?? -1;
  return {
    method: request.method,
    url: queryStart >= 0 ? url?.slice(0, queryStart) : url,
    remoteAddress: request.ip,
  };
}

export function loggerOptions(level: LogLevel): LoggerOptions {
  return {
    level,
    redact: { paths: [...REDACT_PATHS], censor: REDACTED },
    serializers: {
      req: serializeRequest,
      res: (response: { statusCode?: number }) => ({ statusCode: response.statusCode }),
      err: pino.stdSerializers.err,
    },
  };
}

/** Structured JSON logger writing to stdout (or `destination` in tests). */
export function createLogger(level: LogLevel, destination?: DestinationStream): Logger {
  return pino(loggerOptions(level), destination);
}
