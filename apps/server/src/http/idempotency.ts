import { createHash } from 'node:crypto';

import { sql, type Kysely, type Transaction } from 'kysely';

import type { DatabaseSchema } from '../db/database.ts';
import { ApiError, type ValidationItem } from './problem.ts';

/**
 * Idempotency of creating operations (docs/API_SPECIFICATION.md §9; D-054). The key is scoped to
 * (principal, operation, key); the request fingerprint is the SHA-256 of the RFC 8785 canonical
 * form of `{ operation, path_params, query, body }`. Only `2xx` outcomes are recorded, in the same
 * transaction as the effect, so a crash leaves either both or neither; a record is replayable for
 * 24 hours after completion.
 *
 * Concurrency: the transaction takes a transaction-scoped advisory lock on the key. A second
 * request that cannot take it while the first is still executing is answered
 * `409 idempotency_in_progress` with `Retry-After: 1`; once the first has committed, the second
 * finds the record and replays it.
 */

export const IDEMPOTENCY_RETENTION_SECONDS = 86_400;
export const IDEMPOTENCY_KEY_PATTERN = /^[A-Za-z0-9_-]{16,64}$/u;

/** RFC 8785 (JCS) serialization of JSON data: sorted members, ECMAScript number formatting. */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return serialize(value) ?? 'null';
  if (Array.isArray(value)) return `[${value.map((item) => canonicalJson(item)).join(',')}]`;
  const members = Object.keys(value)
    .filter((key) => (value as Record<string, unknown>)[key] !== undefined)
    // JCS sorts by UTF-16 code units, which is the default string comparison of JavaScript.
    .sort()
    .map(
      (key) => `${JSON.stringify(key)}:${canonicalJson((value as Record<string, unknown>)[key])}`,
    );
  return `{${members.join(',')}}`;
}

export interface FingerprintInput {
  readonly operation: string;
  readonly pathParams: Readonly<Record<string, string>>;
  /** Query values as arrays in received order. */
  readonly query: Readonly<Record<string, readonly string[]>>;
  /** The decoded request body; `null` without one. */
  readonly body: unknown;
}

export function requestFingerprint(input: FingerprintInput): string {
  const canonical = canonicalJson({
    operation: input.operation,
    path_params: input.pathParams,
    query: input.query,
    body: input.body ?? null,
  });
  return createHash('sha256').update(canonical, 'utf8').digest('hex');
}

/** Validates the `Idempotency-Key` header of an operation that supports it. */
export function idempotencyKeyOf(
  header: string | string[] | undefined,
  supported: boolean,
): { key: string | undefined; items: ValidationItem[] } {
  if (header === undefined) return { key: undefined, items: [] };
  const item = (code: string, message: string): ValidationItem => ({
    location: 'header',
    path: '/Idempotency-Key',
    code,
    message,
  });
  if (!supported) {
    return {
      key: undefined,
      items: [
        item('idempotency_unsupported', 'This operation does not accept an idempotency key.'),
      ],
    };
  }
  if (typeof header !== 'string' || !IDEMPOTENCY_KEY_PATTERN.test(header)) {
    return {
      key: undefined,
      items: [
        item(
          'invalid_idempotency_key',
          'The key must have 16 to 64 characters from [A-Za-z0-9_-].',
        ),
      ],
    };
  }
  return { key: header, items: [] };
}

export interface RecordedResponse {
  readonly status: number;
  readonly body: unknown;
  /** Headers that are part of the outcome (`Location`, `ETag`). */
  readonly headers: Readonly<Record<string, string>>;
}

export interface IdempotentOutcome extends RecordedResponse {
  /** True when the recorded outcome of an earlier request is returned (`Idempotent-Replayed`). */
  readonly replayed: boolean;
}

/** Name of the advisory lock that serializes the requests of one idempotency key. */
export function idempotencyLockName(
  scope: Pick<IdempotencyScope, 'principalId' | 'operation' | 'key'>,
): string {
  return `idempotency:${scope.principalId}:${scope.operation}:${scope.key}`;
}

export interface IdempotencyScope {
  readonly principalId: string;
  readonly operation: string;
  readonly key: string;
  readonly fingerprint: string;
}

type Trx = Transaction<DatabaseSchema>;

/**
 * The recorded outcome of an earlier request with this key, without executing anything: the
 * early lookup of an operation whose work is expensive (a media upload is received and hashed
 * first, so its fingerprint is known before it is processed). `undefined` when the key is free or
 * its record has expired; the same fingerprint replays, another one is `409 idempotency_key_reused`.
 * `runIdempotent` repeats the check under the key's lock, so this is an optimisation, not the guard.
 */
export async function lookupRecorded(
  db: Kysely<DatabaseSchema> | Trx,
  scope: IdempotencyScope,
  now: Date,
): Promise<RecordedResponse | undefined> {
  const existing = await db
    .selectFrom('idempotency_record')
    .selectAll()
    .where('principal_id', '=', scope.principalId)
    .where('operation', '=', scope.operation)
    .where('key', '=', scope.key)
    .executeTakeFirst();
  if (
    existing === undefined ||
    now.getTime() - existing.completed_at.getTime() >= IDEMPOTENCY_RETENTION_SECONDS * 1000
  ) {
    return undefined;
  }
  if (existing.fingerprint !== scope.fingerprint) throw new ApiError('idempotency_key_reused');
  return {
    status: existing.status,
    body: existing.response,
    headers: existing.response_headers,
  };
}

/**
 * Runs `execute` inside `trx` under the idempotency protocol and records its `2xx` outcome. Call
 * after the target has been resolved (§8.6 step 8); `execute` must not commit on its own.
 */
export async function runIdempotent(
  trx: Trx,
  scope: IdempotencyScope,
  now: Date,
  execute: () => Promise<RecordedResponse>,
): Promise<IdempotentOutcome> {
  const lockName = idempotencyLockName(scope);
  const locked = await sql<{ acquired: boolean }>`
    select pg_try_advisory_xact_lock(hashtextextended(${lockName}, 0)) as acquired`.execute(trx);
  if (locked.rows[0]?.acquired !== true) {
    throw new ApiError('idempotency_in_progress', { retryAfterSeconds: 1 });
  }

  const existing = await trx
    .selectFrom('idempotency_record')
    .selectAll()
    .where('principal_id', '=', scope.principalId)
    .where('operation', '=', scope.operation)
    .where('key', '=', scope.key)
    .executeTakeFirst();
  if (
    existing !== undefined &&
    now.getTime() - existing.completed_at.getTime() < IDEMPOTENCY_RETENTION_SECONDS * 1000
  ) {
    if (existing.fingerprint !== scope.fingerprint) throw new ApiError('idempotency_key_reused');
    return {
      status: existing.status,
      body: existing.response,
      headers: existing.response_headers,
      replayed: true,
    };
  }

  const outcome = await execute();
  // An expired record of the same key is replaced: from its expiry the key is free again.
  await trx
    .insertInto('idempotency_record')
    .values({
      principal_id: scope.principalId,
      operation: scope.operation,
      key: scope.key,
      fingerprint: scope.fingerprint,
      status: outcome.status,
      response: JSON.stringify(outcome.body),
      response_headers: JSON.stringify(outcome.headers),
      completed_at: now,
    })
    .onConflict((conflict) =>
      conflict.columns(['principal_id', 'operation', 'key']).doUpdateSet({
        fingerprint: scope.fingerprint,
        status: outcome.status,
        response: JSON.stringify(outcome.body),
        response_headers: JSON.stringify(outcome.headers),
        completed_at: now,
      }),
    )
    .execute();
  return { ...outcome, replayed: false };
}

/** `JSON.stringify` yields `undefined` (not a string) for `undefined`, functions and symbols. */
function serialize(value: unknown): string | undefined {
  return JSON.stringify(value);
}
