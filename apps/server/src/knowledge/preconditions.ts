import type { FastifyRequest } from 'fastify';

import { ApiError, type ValidationItem } from '../http/problem.ts';

/**
 * Optimistic concurrency of the conditional write operations (docs/API_SPECIFICATION.md §8.3):
 * `If-Match` carries exactly one quoted strong entity tag, the revision token the client last
 * saw. Absent: `428`. Malformed: `400` item `invalid_if_match` (reported with the other request
 * problems). Well formed but not the current revision: `412 stale_revision` with `current`, so a
 * newer edit is never overwritten silently (NFR-INT-003).
 */

const STRONG_TAG = /^"([A-Za-z0-9_-]{1,64})"$/u;

/** Step 6 of §8.6: a conditional write without `If-Match` is refused before its body is read. */
export function requireIfMatchHeader(request: FastifyRequest): void {
  if (request.headers['if-match'] === undefined) throw new ApiError('precondition_required');
}

/** The revision token of a well-formed `If-Match` value; otherwise a validation item. */
export function parseIfMatch(
  header: string | string[] | undefined,
  items: ValidationItem[],
): string | undefined {
  const value = Array.isArray(header) ? header.join(', ') : header;
  const token = value === undefined ? undefined : STRONG_TAG.exec(value)?.[1];
  if (token === undefined) {
    items.push({
      location: 'header',
      path: '/If-Match',
      code: 'invalid_if_match',
      message: 'Expected exactly one quoted strong entity tag.',
    });
  }
  return token;
}

/** `412`: the entity is not at the revision the client holds. */
export function staleRevision(entityId: string, current: string): ApiError {
  return new ApiError('stale_revision', {
    members: { current: { id: entityId, revision: current } },
    headers: { etag: `"${current}"` },
  });
}

/** Compares the supplied token with the current one of the locked entity. */
export function assertCurrent(entityId: string, current: string, expected: string): void {
  if (current !== expected) throw staleRevision(entityId, current);
}
