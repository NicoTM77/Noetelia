import { createHash } from 'node:crypto';

import { sql, type Transaction } from 'kysely';

import type { DatabaseSchema } from '../db/database.ts';
import { canonicalJson } from '../http/idempotency.ts';
import { ApiError, type ValidationItem } from '../http/problem.ts';

/**
 * Shared mechanics of the organization entities (folders, tags, relationships): the version token
 * of an entity without revision history, the advisory locks that serialize structural writes, and
 * the error shapes of the domain item codes of `spec/openapi/v1.yaml` (`x-noetelia-item-codes`).
 */

type Trx = Transaction<DatabaseSchema>;

/**
 * The `ETag` token of an entity without revision history (folders and tags, D-052; API
 * specification §8.3): a digest of the representation it stands for, counts and path included,
 * so a cached representation (`If-None-Match`) is never reported unchanged after what it shows
 * changed. A write that is conditional on it fails with `412` when anything it shows changed.
 */
export function representationToken(body: object): string {
  return createHash('sha256').update(canonicalJson(body)).digest('base64url');
}

/** Names of the transaction-scoped advisory locks that serialize structural writes. */
export const LOCKS = {
  /** The folder tree: moves, so that two concurrent moves cannot close a cycle. */
  folderTree: 'noetelia:folder-tree',
  /** The tag namespace: names and aliases are unique across all tags. */
  tagNames: 'noetelia:tag-names',
  /** The acyclic relationship graphs (essential prerequisites, `specializes`, `part_of`). */
  relationshipGraph: 'noetelia:relationship-graph',
} as const;

/** Blocks until the lock is held; it is released with the transaction. */
export async function lockFor(trx: Trx, name: string): Promise<void> {
  await sql`select pg_advisory_xact_lock(hashtextextended(${name}, 0))`.execute(trx);
}

export function isUniqueViolation(error: unknown): boolean {
  return (
    typeof error === 'object' && error !== null && (error as { code?: unknown }).code === '23505'
  );
}

/** `409 state_conflict` with one domain item (location `body`). */
export function conflictItem(
  path: string,
  code: string,
  message: string,
  details?: Readonly<Record<string, unknown>>,
): ApiError {
  const item: ValidationItem = {
    location: 'body',
    path,
    code,
    message,
    ...(details === undefined ? {} : { details }),
  };
  return new ApiError('state_conflict', { errors: [item] });
}

/** `400 invalid_request` with one domain item (location `body`). */
export function invalidItem(
  path: string,
  code: string,
  message: string,
  details?: Readonly<Record<string, unknown>>,
): ApiError {
  const item: ValidationItem = {
    location: 'body',
    path,
    code,
    message,
    ...(details === undefined ? {} : { details }),
  };
  return new ApiError('invalid_request', { errors: [item] });
}
