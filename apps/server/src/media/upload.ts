import { createHash } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { open } from 'node:fs/promises';
import { Transform, type Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

import type { FastifyBaseLogger } from 'fastify';
import { sql } from 'kysely';

import { appendAudit } from '../audit/audit.ts';
import type { Db, MediaRenditionRecord } from '../db/database.ts';
import {
  lookupRecorded,
  requestFingerprint,
  runIdempotent,
  type IdempotentOutcome,
} from '../http/idempotency.ts';
import { ApiError } from '../http/problem.ts';
import { SlotTimeout, type Admission, type ProcessingSlots } from './admission.ts';
import {
  claimOwnCopy,
  deleteClaimed,
  publishCopy,
  recordCopy,
  reserveCopy,
  unlinkCopyFiles,
  type PendingCopy,
} from './lifecycle.ts';
import type { MediaPolicy, MediaTypePolicy } from './policy.ts';
import type { ProcessRunner } from './runner.ts';
import { matchesDeclared, sniff, SNIFF_HEAD_BYTES } from './sniff.ts';
import { moveInto, removeFile, syncFile, writeNew, type MediaFiles } from './store.ts';
import { renditionWidth } from './types.ts';

/**
 * The upload pipeline (docs/MEDIA_STORAGE.md §4.2). Each step names the specification step it
 * implements. Every failure after the reservation discards the uploader's own copy (§4.2 step 7);
 * nothing of a failed upload stays published or readable.
 */

/** Test seams: a hook runs at a named point of the pipeline and may hold the upload there. */
export interface UploadHooks {
  afterReserve?(id: string): Promise<void> | void;
  beforeRecord?(id: string): Promise<void> | void;
  beforeMove?(id: string): Promise<void> | void;
  beforePublish?(id: string): Promise<void> | void;
}

export interface MediaContext {
  readonly db: Db;
  readonly clock: () => Date;
  readonly policy: MediaPolicy;
  readonly files: MediaFiles;
  readonly admission: Admission;
  readonly slots: ProcessingSlots;
  readonly runner: ProcessRunner;
  /** Idempotency keys of uploads that are being received or processed in this process. */
  readonly inFlightKeys: Set<string>;
  readonly hooks: UploadHooks;
}

export interface UploadInput {
  readonly principalId: string;
  readonly type: MediaTypePolicy;
  /** The `Content-Length` of the request, when it has one. */
  readonly declaredLength: number | undefined;
  readonly body: Readable;
  readonly idempotencyKey: string | undefined;
  readonly log: FastifyBaseLogger;
}

export interface MediaDescriptorBody {
  readonly id: string;
  readonly media_type: string;
  readonly kind: string;
  readonly byte_size: number;
  readonly width?: number;
  readonly height?: number;
  readonly duration_seconds?: number;
  readonly renditions: readonly {
    readonly rendition: string;
    readonly width: number;
    readonly height: number;
    readonly media_type: string;
  }[];
  readonly created_at: string;
}

const CLOSE = { connection: 'close' } as const;
/** Bytes added to the estimate of a transformed type for renditions and re-encoding overhead. */
const TRANSFORM_HEADROOM_BYTES = 64 * 1024 * 1024;

function bodyIssue(code: 'required' | 'invalid_format', message: string): ApiError {
  return new ApiError('invalid_request', {
    errors: [{ location: 'body', path: '', code, message }],
  });
}

class LimitExceeded extends Error {}
class Stalled extends Error {}

/** Streams the body into `path` under the byte limit, the idle timeout and the request deadline. */
async function receive(
  body: Readable,
  path: string,
  limitBytes: number,
  idleMs: number,
  deadlineAt: number,
): Promise<{ bytes: number; sha256: string }> {
  const hash = createHash('sha256');
  let bytes = 0;
  const controller = new AbortController();
  let idleTimer: NodeJS.Timeout | undefined;
  const armIdle = (): void => {
    clearTimeout(idleTimer);
    idleTimer = setTimeout(() => {
      controller.abort(new Stalled());
    }, idleMs);
  };
  const deadlineTimer = setTimeout(
    () => {
      controller.abort(new Stalled());
    },
    Math.max(0, deadlineAt - Date.now()),
  );
  armIdle();
  const counter = new Transform({
    transform(chunk: Buffer, _encoding, callback) {
      bytes += chunk.length;
      if (bytes > limitBytes) {
        callback(new LimitExceeded());
        return;
      }
      hash.update(chunk);
      armIdle();
      callback(null, chunk);
    },
  });
  try {
    await pipeline(body, counter, createWriteStream(path, { flags: 'wx', mode: 0o600 }), {
      signal: controller.signal,
    });
  } catch (error) {
    if (error instanceof LimitExceeded) {
      throw new ApiError('payload_too_large', { members: { limit: 'bytes' }, headers: CLOSE });
    }
    if (controller.signal.reason instanceof Stalled) {
      throw new ApiError('upload_timeout', { headers: CLOSE });
    }
    throw error;
  } finally {
    clearTimeout(idleTimer);
    clearTimeout(deadlineTimer);
  }
  await syncFile(path);
  return { bytes, sha256: hash.digest('hex') };
}

async function readHead(path: string): Promise<Uint8Array> {
  const handle = await open(path, 'r');
  try {
    const buffer = Buffer.alloc(SNIFF_HEAD_BYTES);
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
    return buffer.subarray(0, bytesRead);
  } finally {
    await handle.close();
  }
}

function descriptorOf(
  id: string,
  type: MediaTypePolicy,
  copy: {
    byteSize: number;
    width: number | undefined;
    height: number | undefined;
    durationSeconds: number | undefined;
    renditions: readonly MediaRenditionRecord[];
  },
  createdAt: Date,
): MediaDescriptorBody {
  const image = type.kind === 'raster' || type.kind === 'vector';
  const renditions =
    image && copy.width !== undefined && copy.height !== undefined
      ? [
          {
            rendition: 'original',
            width: copy.width,
            height: copy.height,
            media_type: type.type,
          },
          ...copy.renditions.map((entry) => ({
            rendition: entry.rendition,
            width: entry.width,
            height: entry.height,
            media_type: entry.media_type,
          })),
        ]
      : [];
  return {
    id,
    media_type: type.type,
    kind: type.kind,
    byte_size: copy.byteSize,
    ...(copy.width === undefined ? {} : { width: copy.width }),
    ...(copy.height === undefined ? {} : { height: copy.height }),
    ...(copy.durationSeconds === undefined ? {} : { duration_seconds: copy.durationSeconds }),
    renditions,
    created_at: createdAt.toISOString(),
  };
}

/** Whether the copy is no longer `pending`: a cleaner claimed it or already deleted its row. */
async function claimedByCleaner(ctx: MediaContext, id: string): Promise<boolean> {
  try {
    const row = await ctx.db
      .selectFrom('media')
      .select('state')
      .where('id', '=', id)
      .executeTakeFirst();
    return row?.state !== 'pending';
  } catch {
    return false;
  }
}

/**
 * Removes the uploader's own copy after a failure (§4.2 step 7). The row is claimed first; if a
 * cleaner already holds it, the cleaner finishes. A row that is `live` is never touched (I1), and
 * when no row is left the files named by the uploader's own ID are removed (a late move after a
 * cleaner deleted the row would otherwise leave them until the orphan sweep).
 */
async function discard(
  ctx: MediaContext,
  id: string,
  hint: { contentHash: string | null; renditions: readonly MediaRenditionRecord[] },
  log: FastifyBaseLogger,
): Promise<void> {
  try {
    const widths = ctx.policy.renditionWidths;
    const claim = await claimOwnCopy(ctx.db, id, ctx.policy.timings.claimLeaseSeconds);
    if (claim !== undefined) {
      await unlinkCopyFiles(ctx.files, claim, widths);
      await deleteClaimed(ctx.db, id, claim.claimToken);
      return;
    }
    const row = await ctx.db
      .selectFrom('media')
      .select('state')
      .where('id', '=', id)
      .executeTakeFirst();
    if (row === undefined) await unlinkCopyFiles(ctx.files, { id, ...hint }, widths);
  } catch (error) {
    // Recovery claims what is left; the upload's own outcome is not hidden by a cleanup failure.
    log.warn({ mediaId: id, outcome: 'discard_failed', err: error }, 'media discard failed');
  }
}

export async function uploadMedia(
  ctx: MediaContext,
  input: UploadInput,
): Promise<IdempotentOutcome> {
  const { policy, db, files } = ctx;
  const { timings } = policy;
  const startedAt = Date.now();
  const deadlineAt = startedAt + timings.uploadRequestDeadlineSeconds * 1000;
  const flightKey =
    input.idempotencyKey === undefined ? undefined : `${input.principalId}:${input.idempotencyKey}`;
  // The key is taken in the same synchronous step as the check, before any `await`: two requests
  // with one key cannot both pass (the second answers `409 idempotency_in_progress`).
  if (flightKey !== undefined) {
    if (ctx.inFlightKeys.has(flightKey)) {
      throw new ApiError('idempotency_in_progress', { retryAfterSeconds: 1 });
    }
    ctx.inFlightKeys.add(flightKey);
  }

  // §2.6: admission and the reservation of space are one atomic step. A transformed type needs
  // room for the received bytes, the stored result and the renditions.
  const sized = input.declaredLength ?? input.type.maxUploadBytes;
  const transformed = input.type.kind === 'raster' || input.type.kind === 'vector';
  const estimate = transformed ? 2 * sized + TRANSFORM_HEADROOM_BYTES : sized;
  let lease: Awaited<ReturnType<typeof ctx.admission.acquire>>;
  try {
    lease = await ctx.admission.acquire(input.principalId, estimate);
  } catch (error) {
    if (flightKey !== undefined) ctx.inFlightKeys.delete(flightKey);
    throw error;
  }

  let copy: PendingCopy | undefined;
  let published = false;
  const hint: { contentHash: string | null; renditions: readonly MediaRenditionRecord[] } = {
    contentHash: null,
    renditions: [],
  };
  try {
    copy = await reserveCopy(db, input.principalId, timings.pendingTtlSeconds);
    const id = copy.id;
    await ctx.hooks.afterReserve?.(id);

    // §4.2 step 3: receive, count, hash.
    const part = files.part(id);
    const received = await receive(
      input.body,
      part,
      input.type.maxUploadBytes,
      timings.uploadIdleTimeoutSeconds * 1000,
      deadlineAt,
    );
    if (received.bytes === 0) throw bodyIssue('required', 'The body is empty.');
    const head = await readHead(part);
    if (!matchesDeclared(sniff(head), input.type.sniff)) {
      throw bodyIssue('invalid_format', 'The content does not match the declared media type.');
    }

    // §9: a recorded outcome of the same key replays without processing; another request under
    // the same key is refused. The fingerprint describes the raw bytes (API_SPECIFICATION §9).
    const scope =
      input.idempotencyKey === undefined
        ? undefined
        : {
            principalId: input.principalId,
            operation: 'media.upload',
            key: input.idempotencyKey,
            fingerprint: requestFingerprint({
              operation: 'media.upload',
              pathParams: {},
              query: {},
              body: {
                content_type: input.type.type,
                length: received.bytes,
                sha256: received.sha256,
              },
            }),
          };
    if (scope !== undefined) {
      const recorded = await lookupRecorded(db, scope, ctx.clock());
      if (recorded !== undefined) {
        await discard(ctx, id, hint, input.log);
        copy = undefined;
        return { ...recorded, replayed: true };
      }
    }

    // §2.2 / §2.3: one processing slot; the wait and the job together stay inside the deadline.
    const processed = await runProcessing(ctx, input, id, part, received.bytes, deadlineAt);

    // §2.6: the stored original and every rendition count towards the reserve.
    const stored = processed.stored;
    const originalBytes = stored === undefined ? received.bytes : stored.length;
    const renditionBytes = processed.renditions.reduce((sum, entry) => sum + entry.bytes.length, 0);
    await lease.adjust(originalBytes + renditionBytes);

    const contentHash =
      stored === undefined ? received.sha256 : createHash('sha256').update(stored).digest('hex');
    const records: MediaRenditionRecord[] = processed.renditions.map((entry) => ({
      rendition: entry.rendition,
      width: entry.width,
      height: entry.height,
      media_type: entry.mediaType,
      byte_size: entry.bytes.length,
      sha256: createHash('sha256').update(entry.bytes).digest('hex'),
    }));
    hint.contentHash = contentHash;
    hint.renditions = records;

    // Write the processed bytes beside the incoming file; nothing is in its final place yet.
    if (stored !== undefined) {
      await writeNew(files.out(id), stored);
      await removeFile(part);
    }
    for (const entry of processed.renditions) {
      await writeNew(files.incomingRendition(id, renditionWidth(entry.rendition)), entry.bytes);
    }

    // §4.2 step 4 (T2): the hash is recorded before any file moves.
    await ctx.hooks.beforeRecord?.(id);
    const recorded = await recordCopy(db, id, {
      contentHash,
      mediaType: processed.storedType,
      byteSize: originalBytes,
      renditions: records,
      width: processed.width,
      height: processed.height,
      durationSeconds: processed.durationSeconds,
      visibility: input.type.disposition === 'attachment' ? 'private' : 'standard',
    });
    if (!recorded) throw new ApiError('upload_expired');

    // §4.2 step 5: atomic moves into the object directory.
    await ctx.hooks.beforeMove?.(id);
    await moveInto(stored === undefined ? part : files.out(id), files.object(id, contentHash));
    for (const entry of processed.renditions) {
      const width = renditionWidth(entry.rendition);
      await moveInto(
        files.incomingRendition(id, width),
        files.objectRendition(id, contentHash, width),
      );
    }

    // §4.2 step 6 (T3): publish, audit and the idempotency record in one transaction.
    await ctx.hooks.beforePublish?.(id);
    const descriptorSource = {
      byteSize: originalBytes,
      width: processed.width,
      height: processed.height,
      durationSeconds: processed.durationSeconds,
      renditions: records,
    };
    const outcome = await db.transaction().execute(async (trx) => {
      const execute = async () => {
        const live = await publishCopy(trx, id);
        if (live === undefined) throw new ApiError('upload_expired');
        await appendAudit(trx, ctx.clock(), {
          action: 'media.uploaded',
          principalId: input.principalId,
          entityType: 'media',
          entityId: id,
          metadata: { media_type: processed.storedType, byte_size: originalBytes },
        });
        return {
          status: 201,
          body: descriptorOf(id, input.type, descriptorSource, live.createdAt) as unknown,
          headers: { Location: `/api/v1/media/${id}`, ETag: `"${contentHash}"` },
        };
      };
      if (scope === undefined) return { ...(await execute()), replayed: false };
      return runIdempotent(trx, scope, ctx.clock(), execute);
    });
    if (outcome.replayed) {
      // Another request under the same key completed first: its copy is the answer, ours is not.
      await discard(ctx, id, hint, input.log);
      copy = undefined;
      return outcome;
    }
    published = true;
    input.log.info({ mediaId: id, state: 'live', outcome: 'uploaded' }, 'media published');
    return outcome;
  } catch (error) {
    let failure: unknown = error;
    if (copy !== undefined && !published) {
      // A cleaner that claimed the copy (§4.3) removed its files under the upload: whatever the
      // step reported, the cause is the expiry, and the answer is the retryable one.
      const expired = error instanceof ApiError && error.code === 'upload_expired';
      if (!expired && (await claimedByCleaner(ctx, copy.id)))
        failure = new ApiError('upload_expired');
      await discard(ctx, copy.id, hint, input.log);
    }
    throw failure;
  } finally {
    lease.release();
    if (flightKey !== undefined) ctx.inFlightKeys.delete(flightKey);
  }
}

async function runProcessing(
  ctx: MediaContext,
  input: UploadInput,
  id: string,
  path: string,
  size: number,
  deadlineAt: number,
) {
  const { timings } = ctx.policy;
  let release: (() => void) | undefined;
  try {
    release = await ctx.slots.acquire(deadlineAt - Date.now());
  } catch (error) {
    if (error instanceof SlotTimeout) throw new ApiError('upload_timeout', { headers: CLOSE });
    throw error;
  }
  try {
    const remaining = deadlineAt - Date.now();
    const budgetMs = Math.min(timings.processingBudgetSeconds * 1000, Math.max(0, remaining));
    const result = await ctx.runner.run(
      {
        path,
        size,
        policy: input.type,
        renditionWidths: ctx.policy.renditionWidths,
      },
      budgetMs,
    );
    if (result.ok) return result.result;
    if (result.kind === 'processing_budget') {
      // The request deadline cut the job short: that is a stalled upload, not a budget overrun.
      if (budgetMs < timings.processingBudgetSeconds * 1000) {
        throw new ApiError('upload_timeout', { headers: CLOSE });
      }
      throw new ApiError('payload_too_large', { members: { limit: 'processing_budget' } });
    }
    if (result.kind === 'decoded') {
      throw new ApiError('payload_too_large', { members: { limit: 'decoded' } });
    }
    throw bodyIssue('invalid_format', result.message);
  } finally {
    release();
    input.log.debug({ mediaId: id }, 'media processing finished');
  }
}

/**
 * The audit entry of a refused upload (§9): at most one per principal and reason per hour, so a
 * hostile caller cannot grow the append-only table. Best effort: a failure here never changes the
 * response.
 */
export async function auditRejection(
  ctx: Pick<MediaContext, 'db' | 'clock'>,
  principalId: string,
  rejection: { reason: string; limit?: string; mediaType?: string },
): Promise<void> {
  const now = ctx.clock();
  await ctx.db.transaction().execute(async (trx) => {
    await sql`select pg_advisory_xact_lock(hashtextextended(${`media.upload.rejected:${principalId}:${rejection.reason}`}, 0))`.execute(
      trx,
    );
    const recent = await trx
      .selectFrom('audit_log')
      .select('id')
      .where('action', '=', 'media.upload.rejected')
      .where('principal_id', '=', principalId)
      .where(sql<string>`metadata ->> 'reason'`, '=', rejection.reason)
      .where('occurred_at', '>', new Date(now.getTime() - 3_600_000))
      .limit(1)
      .executeTakeFirst();
    if (recent !== undefined) return;
    await appendAudit(trx, now, {
      action: 'media.upload.rejected',
      principalId,
      metadata: {
        reason: rejection.reason,
        ...(rejection.limit === undefined ? {} : { limit: rejection.limit }),
        ...(rejection.mediaType === undefined ? {} : { media_type: rejection.mediaType }),
      },
    });
  });
}

/** The contract outcome id of a refusal, for the audit entry (MEDIA_STORAGE.md §7). */
export function outcomeOf(error: ApiError): { reason: string; limit?: string } {
  const limit = error.members['limit'];
  switch (error.code) {
    case 'payload_too_large':
      if (limit === 'bytes') return { reason: 'upload-over-byte-limit', limit };
      if (limit === 'decoded') return { reason: 'upload-over-decoded-limit', limit };
      if (limit === 'processing_budget') return { reason: 'upload-over-processing-budget', limit };
      return { reason: error.code };
    case 'unsupported_media_type':
      return { reason: 'upload-type-not-allowed' };
    case 'upload_timeout':
      return { reason: 'upload-stalled' };
    case 'upload_expired':
      return { reason: 'upload-expired-before-publication' };
    case 'rate_limited':
      return { reason: 'upload-slots-exhausted' };
    case 'unavailable':
      return { reason: 'upload-storage-low' };
    case 'invalid_request': {
      const code = error.errors?.[0]?.code;
      if (code === 'required' && error.errors?.[0]?.location === 'body') {
        return { reason: 'upload-empty-body' };
      }
      if (code === 'invalid_format' && error.errors?.[0]?.location === 'body') {
        return { reason: 'upload-content-mismatch' };
      }
      return { reason: error.code };
    }
    default:
      return { reason: error.code };
  }
}
