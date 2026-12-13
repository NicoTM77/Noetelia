import type { FileHandle } from 'node:fs/promises';

import type { FastifyBaseLogger } from 'fastify';
import { sql } from 'kysely';

import { appendAudit } from '../audit/audit.ts';
import type { Db } from '../db/database.ts';
import { ApiError } from '../http/problem.ts';
import { lookupType, type MediaPolicy } from './policy.ts';
import { openVerified, type MediaFiles } from './store.ts';
import { renditionWidth } from './types.ts';

/**
 * Private serving (docs/MEDIA_STORAGE.md §8). Only `live` copies are served; every other state,
 * and an unknown ID, answer the same `404`. The file's existence and size are checked on every
 * read; a published record whose file is absent or the wrong size is never served and answers
 * `500 media_file_missing` without any path or hash, with one audit entry on first detection.
 */

export const RENDITION_NAMES = ['original', 'w320', 'w640', 'w1280', 'w2560'] as const;

export interface ServeContext {
  readonly db: Db;
  readonly clock: () => Date;
  readonly policy: MediaPolicy;
  readonly files: MediaFiles;
}

export interface ReadTarget {
  readonly handle: FileHandle;
  readonly size: number;
  /** The strong tag: lowercase hexadecimal SHA-256 of the served bytes. */
  readonly etag: string;
  readonly contentType: string;
  /** `attachment` for download-only types (PDF), otherwise `inline`. */
  readonly disposition: 'inline' | 'attachment';
}

/** `response_headers.every_media_response` of `spec/openapi/media-policy.json` (§8.1). */
export function mediaHeaders(
  id: string,
  disposition: 'inline' | 'attachment',
): Record<string, string> {
  return {
    'x-content-type-options': 'nosniff',
    'content-security-policy': "sandbox; default-src 'none'",
    'cross-origin-resource-policy': 'same-origin',
    'referrer-policy': 'no-referrer',
    'cache-control': 'private, no-cache',
    ...(disposition === 'attachment'
      ? { 'content-disposition': `attachment; filename="media-${id}"` }
      : {}),
  };
}

async function integrityFailed(
  ctx: ServeContext,
  id: string,
  reason: 'missing' | 'size_mismatch',
  log: FastifyBaseLogger,
): Promise<never> {
  await ctx.db.transaction().execute(async (trx) => {
    // Set once (conditional update): the audit entry marks the first detection only.
    const marked = await trx
      .updateTable('media')
      .set({ missing_since: sql<Date>`clock_timestamp()` })
      .where('id', '=', id)
      .where('state', '=', 'live')
      .where('missing_since', 'is', null)
      .returning('id')
      .executeTakeFirst();
    if (marked !== undefined) {
      await appendAudit(trx, ctx.clock(), {
        action: 'media.integrity.failed',
        entityType: 'media',
        entityId: id,
        metadata: { reason },
      });
    }
  });
  // Operational logs carry the media ID, the state and the outcome only (§9).
  log.warn(
    { mediaId: id, state: 'live', outcome: 'file_missing', reason },
    'media file unavailable',
  );
  throw new ApiError('media_file_missing');
}

/**
 * Resolves and opens what a read asks for. The caller owns the returned handle (it must be closed,
 * which streaming it to the end does). Throws `404 not_found` and `500 media_file_missing`.
 */
export async function openForRead(
  ctx: ServeContext,
  id: string,
  renditionRequested: string,
  log: FastifyBaseLogger,
): Promise<ReadTarget> {
  const row = await ctx.db
    .selectFrom('media')
    .select(['state', 'content_hash', 'media_type', 'byte_size', 'renditions'])
    .where('id', '=', id)
    .executeTakeFirst();
  if (row?.state !== 'live' || row.content_hash === null || row.media_type === null) {
    throw new ApiError('not_found');
  }
  const type = lookupType(ctx.policy, row.media_type);
  if (type === undefined) throw new ApiError('not_found');

  let path: string;
  let size: number;
  let etag: string;
  let contentType: string;
  if (renditionRequested === 'original') {
    path = ctx.files.object(id, row.content_hash);
    size = Number(row.byte_size);
    etag = row.content_hash;
    contentType = row.media_type;
  } else {
    const entry = row.renditions.find((candidate) => candidate.rendition === renditionRequested);
    if (entry === undefined) throw new ApiError('not_found');
    path = ctx.files.objectRendition(id, row.content_hash, renditionWidth(entry.rendition));
    size = entry.byte_size;
    etag = entry.sha256;
    contentType = entry.media_type;
  }

  const opened = await openVerified(path, size);
  if (opened.kind === 'missing') return integrityFailed(ctx, id, 'missing', log);
  if (opened.kind === 'size_mismatch') return integrityFailed(ctx, id, 'size_mismatch', log);
  return { handle: opened.handle, size, etag, contentType, disposition: type.disposition };
}
