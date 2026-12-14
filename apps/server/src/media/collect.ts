import { appendAudit } from '../audit/audit.ts';
import type { Db } from '../db/database.ts';
import {
  claimEligible,
  copyBytes,
  countEligible,
  deleteClaimed,
  unlinkCopyFiles,
  type ClaimedCopy,
} from './lifecycle.ts';
import { StorageError, type MediaFiles } from './store.ts';

/**
 * Collection of unreferenced and withdrawn copies (docs/MEDIA_STORAGE.md §6.2, D-016, D-073,
 * D-085 O-1/O-2): the owner's `noetelia media gc`. Eligibility is a property of the row
 * (`lifecycle.ts`); this module is the execution. A copy is first *claimed* (`live` or
 * `withdrawn` → `retiring`, one conditional statement, so a writer that got there first wins and a
 * copy that was claimed never becomes `live` again); only then are the files named by the claimed
 * copy's own ID and recorded hash unlinked, and the row deleted with the claim's token. A run that
 * is interrupted anywhere after the claim leaves a `retiring` row that recovery finishes when its
 * lease ends (§5.1); nothing here removes bytes of a `live` copy or of any other copy.
 */

/** Test seams: a hook runs at a named point of one claimed copy's removal and may hold it there. */
export interface CollectHooks {
  /** The copy is claimed (`retiring`); nothing is unlinked yet. */
  afterClaim?(claim: ClaimedCopy): Promise<void> | void;
  /** The files are unlinked; the row still exists. */
  afterUnlink?(claim: ClaimedCopy): Promise<void> | void;
}

export interface CollectOptions {
  readonly graceSeconds: number;
  readonly leaseSeconds: number;
  readonly renditionWidths: readonly number[];
  /** Report only: change nothing and write no audit entry. */
  readonly dryRun: boolean;
  /** `cli` for the owner's command; `schedule` for the later opt-in schedule (§9). */
  readonly trigger: 'cli' | 'schedule';
  /** The application clock, used only for the audit entry's timestamp. */
  readonly now: () => Date;
  /** Copies claimed per batch (§6.2: at most 100). */
  readonly batchSize?: number;
  readonly hooks?: CollectHooks;
}

export type CollectResult =
  /** Dry run: what a collection would remove now. */
  | { readonly kind: 'dry_run'; readonly count: number; readonly bytes: number }
  /** A backup capture holds the media-capture lock: nothing was claimed; the run may be repeated. */
  | { readonly kind: 'skipped'; readonly reason: 'backup_running' }
  | {
      readonly kind: 'collected';
      readonly count: number;
      readonly bytes: number;
      /** Claimed copies whose files could not all be removed; recovery finishes them. */
      readonly failed: number;
      /** Set when a backup capture began during the run and later batches were not claimed. */
      readonly stoppedByBackup: boolean;
    };

/** The most copies claimed per batch (§6.2). */
export const COLLECT_BATCH = 100;

export async function collectMedia(
  db: Db,
  files: MediaFiles,
  options: CollectOptions,
): Promise<CollectResult> {
  if (options.dryRun) {
    return { kind: 'dry_run', ...(await countEligible(db, options.graceSeconds)) };
  }
  let count = 0;
  let bytes = 0;
  let failed = 0;
  let stoppedByBackup = false;
  for (;;) {
    const outcome = await claimEligible(db, {
      graceSeconds: options.graceSeconds,
      leaseSeconds: options.leaseSeconds,
      limit: Math.min(options.batchSize ?? COLLECT_BATCH, COLLECT_BATCH),
    });
    if (outcome.kind === 'backup_running') {
      if (count + failed === 0) return { kind: 'skipped', reason: 'backup_running' };
      stoppedByBackup = true;
      break;
    }
    if (outcome.claims.length === 0) break;
    for (const claim of outcome.claims) {
      const size = copyBytes(claim);
      await options.hooks?.afterClaim?.(claim);
      try {
        // Only the files named by this claim's own ID and recorded hash (invariant I2).
        await unlinkCopyFiles(files, claim, options.renditionWidths);
        await options.hooks?.afterUnlink?.(claim);
      } catch (error) {
        // A file that cannot be removed leaves the claim for recovery (lease, new token); the
        // run goes on with the next copy. Anything but a storage error is not ours to swallow.
        if (!(error instanceof StorageError)) throw error;
        failed += 1;
        continue;
      }
      // A claimant whose lease was lost cannot delete the row: recovery holds it with a new token.
      if (await deleteClaimed(db, claim.id, claim.claimToken)) {
        count += 1;
        bytes += size;
      }
    }
  }
  if (count > 0) {
    await appendAudit(db, options.now(), {
      action: 'media.gc.run',
      metadata: {
        trigger: options.trigger,
        count,
        bytes,
        grace_seconds: options.graceSeconds,
      },
    });
  }
  return { kind: 'collected', count, bytes, failed, stoppedByBackup };
}
