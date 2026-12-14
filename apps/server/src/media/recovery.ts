import type { Logger } from 'pino';

import { appendAudit } from '../audit/audit.ts';
import type { Db } from '../db/database.ts';
import type { JobQueue } from '../jobs/queue.ts';
import { sweepAbandoned } from './lifecycle.ts';
import type { MediaPolicy } from './policy.ts';
import { mediaFiles, removeFile, StorageError, walkVolume, type VolumeFile } from './store.ts';

/**
 * Crash recovery of the media volume (docs/MEDIA_STORAGE.md §5): system jobs on the existing
 * queue at start-up and every 15 minutes. They need no owner trigger because they remove only what
 * was never published or is already claimed: abandoned `pending` rows and expired claims (the
 * pending sweep, `lifecycle.ts`) and files whose copy ID has no row at all (the orphan-file sweep).
 * Collection of published copies is not here: it is the owner's command (`collect.ts`).
 */

/** The queue and the schedule of the recovery job (§5.2: at start-up and every 15 minutes). */
export const MEDIA_RECOVERY_QUEUE = 'media.recovery';
export const MEDIA_RECOVERY_CRON = '*/15 * * * *';

/** Test seams of the orphan-file sweep: each hook may hold the sweep at a named point. */
export interface OrphanHooks {
  /** A batch of old, pattern-matching files was listed; their rows have not been looked up yet. */
  afterList?(files: readonly VolumeFile[]): Promise<void> | void;
  /** A file has no row; it is about to be unlinked. */
  beforeUnlink?(file: VolumeFile): Promise<void> | void;
}

const LOOKUP_BATCH = 500;

export interface OrphanSweepResult {
  readonly count: number;
  readonly bytes: number;
  /** Files (or directories of the volume) that could not be removed or read; retried next run. */
  readonly failed: number;
}

/**
 * The orphan-file sweep (§5.2 item 2). A file whose copy ID has no row can never be published: IDs
 * are minted once and never reused, and a row is always committed before its first file (§4.2).
 * So a file is unlinked only when (1) its name matches the naming pattern of §3.1 — anything else
 * on the volume is left alone, (2) its copy ID has no `media` row at all, whatever the state of any
 * other copy of the same bytes, and (3) it is older than twice the pending lifetime (a margin for
 * clock and mount skew). A file of a copy that has a row, in any state, is never touched here:
 * the pending sweep owns those. A file that cannot be removed, or a directory that cannot be read,
 * is counted as failed and the sweep goes on: one stuck file must not starve the others. `into`,
 * when given, is the tally the sweep updates as it goes, so a caller that loses the sweep to a
 * database error still knows what was removed before it.
 */
export async function sweepOrphanFiles(
  db: Db,
  root: string,
  options: {
    /** `2 × pending_ttl_seconds`. */
    minAgeSeconds: number;
    now: () => Date;
    hooks?: OrphanHooks;
    into?: { count: number; bytes: number; failed: number };
  },
): Promise<OrphanSweepResult> {
  const cutoff = options.now().getTime() - options.minAgeSeconds * 1000;
  const tally = options.into ?? { count: 0, bytes: 0, failed: 0 };
  let batch: VolumeFile[] = [];

  const flush = async (): Promise<void> => {
    const listed = batch;
    batch = [];
    if (listed.length === 0) return;
    await options.hooks?.afterList?.(listed);
    const ids = [...new Set(listed.map((file) => file.id))];
    const known = new Set(
      (await db.selectFrom('media').select('id').where('id', 'in', ids).execute()).map(
        (row) => row.id,
      ),
    );
    for (const file of listed) {
      if (known.has(file.id)) continue;
      await options.hooks?.beforeUnlink?.(file);
      try {
        await removeFile(file.path);
      } catch (error) {
        if (!(error instanceof StorageError)) throw error;
        tally.failed += 1;
        continue;
      }
      tally.count += 1;
      tally.bytes += file.size;
    }
  };

  const unreadable = (): void => {
    tally.failed += 1;
  };
  for await (const file of walkVolume(root, unreadable)) {
    if (file.modifiedMs > cutoff) continue;
    batch.push(file);
    if (batch.length >= LOOKUP_BATCH) await flush();
  }
  await flush();
  return { count: tally.count, bytes: tally.bytes, failed: tally.failed };
}

export interface RecoveryResult {
  /** Abandoned or interrupted copies claimed and removed (rows and files). */
  readonly claimed: number;
  /**
   * Claimed copies and rowless files that could not be removed, and unreadable directories of the
   * volume; claims lapse and everything is retried by the next run.
   */
  readonly failed: number;
  /** Rowless files removed. */
  readonly orphanFiles: number;
  readonly bytes: number;
}

export interface RecoveryOptions {
  readonly db: Db;
  readonly root: string;
  readonly policy: MediaPolicy;
  readonly now: () => Date;
  readonly orphanHooks?: OrphanHooks;
}

/**
 * One recovery run: the pending sweep to exhaustion, then the orphan-file sweep, and one
 * `media.sweep.run` audit entry when anything was removed (§5.2 item 3, §9; counts and bytes only).
 * The entry is written even when a later phase fails, so every removal is audited (§9). A file
 * that cannot be removed is reported in `failed` and does not stop the run.
 */
export async function runMediaRecovery(options: RecoveryOptions): Promise<RecoveryResult> {
  const { db, policy } = options;
  const files = mediaFiles(options.root);
  const tally = { claimed: 0, failed: 0, bytes: 0 };
  const orphans = { count: 0, bytes: 0, failed: 0 };
  try {
    for (;;) {
      const pass = await sweepAbandoned(db, files, {
        sweepMarginSeconds: policy.timings.sweepMarginSeconds,
        leaseSeconds: policy.timings.claimLeaseSeconds,
        renditionWidths: policy.renditionWidths,
        now: options.now,
        audit: false,
      });
      if (pass.count + pass.failed === 0) break;
      tally.claimed += pass.count;
      tally.failed += pass.failed;
      tally.bytes += pass.bytes;
    }
    await sweepOrphanFiles(db, options.root, {
      minAgeSeconds: 2 * policy.timings.pendingTtlSeconds,
      now: options.now,
      into: orphans,
      ...(options.orphanHooks === undefined ? {} : { hooks: options.orphanHooks }),
    });
  } finally {
    if (tally.claimed + orphans.count > 0) {
      await appendAudit(db, options.now(), {
        action: 'media.sweep.run',
        metadata: { count: tally.claimed + orphans.count, bytes: tally.bytes + orphans.bytes },
      });
    }
  }
  return {
    claimed: tally.claimed,
    failed: tally.failed + orphans.failed,
    orphanFiles: orphans.count,
    bytes: tally.bytes + orphans.bytes,
  };
}

/**
 * Registers the recovery job on the queue: a handler, the 15-minute schedule and one run at
 * start-up (§5.2). A failed run is retried by the queue's policy and reported in the log; nothing
 * it does is unsafe to repeat.
 */
export async function registerMediaRecovery(
  queue: JobQueue,
  options: RecoveryOptions & { readonly logger: Logger },
): Promise<void> {
  await queue.createQueue(MEDIA_RECOVERY_QUEUE, { retryLimit: 2, retryDelaySeconds: 60 });
  await queue.work(MEDIA_RECOVERY_QUEUE, async () => {
    try {
      const result = await runMediaRecovery(options);
      if (result.failed > 0) {
        options.logger.warn(
          { failed: result.failed },
          'media recovery could not remove or read everything; it is retried',
        );
      }
      if (result.claimed + result.orphanFiles > 0) {
        options.logger.info(
          { claimed: result.claimed, orphanFiles: result.orphanFiles, bytes: result.bytes },
          'media recovery removed abandoned copies',
        );
      }
    } catch (error) {
      options.logger.error({ err: error }, 'media recovery failed');
      throw error;
    }
  });
  await queue.schedule(MEDIA_RECOVERY_QUEUE, MEDIA_RECOVERY_CRON);
  await queue.enqueue(MEDIA_RECOVERY_QUEUE, { reason: 'startup' });
}
