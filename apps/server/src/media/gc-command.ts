import type { Db } from '../db/database.ts';
import { collectMedia, type CollectHooks, type CollectResult } from './collect.ts';
import type { MediaPolicy } from './policy.ts';
import { mediaFiles } from './store.ts';

/**
 * `noetelia media gc [--dry-run]` (docs/MEDIA_STORAGE.md §6.2, D-085 O-1): the owner's trigger of
 * the collection. Without `--dry-run` it removes every copy that is eligible now; with it, it
 * changes nothing and reports the number of eligible copies and the bytes they occupy (counts
 * and bytes only: no content, hash, path or ID). Agents and devices cannot reach it: it is a host
 * command that needs the database and the media volume of the application container.
 */

export const MEDIA_GC_USAGE = `  noetelia media gc [--dry-run]           Remove the media copies that are old enough and unreferenced`;

export interface MediaGcArgs {
  readonly dryRun: boolean;
}

/** Parses the arguments after `media gc`; a string is the error to show. */
export function parseMediaGcArgs(args: readonly string[]): MediaGcArgs | string {
  let dryRun = false;
  for (const argument of args) {
    if (argument === '--dry-run') dryRun = true;
    else return `Unexpected argument: ${argument}`;
  }
  return { dryRun };
}

/** Formats a byte count for the owner (binary units; the exact count is always printed too). */
export function formatBytes(bytes: number): string {
  const units = ['B', 'KiB', 'MiB', 'GiB', 'TiB'];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return unit === 0 ? `${String(bytes)} B` : `${value.toFixed(1)} ${units[unit] ?? ''}`;
}

export interface MediaGcRun {
  readonly db: Db;
  readonly dir: string;
  readonly policy: MediaPolicy;
  readonly now: () => Date;
  readonly dryRun: boolean;
  readonly hooks?: CollectHooks;
}

export interface MediaGcReport {
  readonly status: 0 | 1;
  readonly out: string;
  readonly err: string;
  readonly result: CollectResult;
}

/** Runs the collection and renders what the owner sees; the exit status is 1 only for a failure. */
export async function runMediaGc(run: MediaGcRun): Promise<MediaGcReport> {
  const { policy } = run;
  const graceDays = (policy.collection.graceSeconds / 86_400).toFixed(
    Number.isInteger(policy.collection.graceSeconds / 86_400) ? 0 : 2,
  );
  const result = await collectMedia(run.db, mediaFiles(run.dir), {
    graceSeconds: policy.collection.graceSeconds,
    leaseSeconds: policy.timings.claimLeaseSeconds,
    renditionWidths: policy.renditionWidths,
    dryRun: run.dryRun,
    trigger: 'cli',
    now: run.now,
    ...(run.hooks === undefined ? {} : { hooks: run.hooks }),
  });
  const age = `older than ${graceDays} day(s)`;
  switch (result.kind) {
    case 'dry_run':
      return {
        status: 0,
        out: `Dry run: ${String(result.count)} media cop${result.count === 1 ? 'y is' : 'ies are'} eligible (unreferenced or withdrawn, ${age}), ${String(result.bytes)} bytes (${formatBytes(result.bytes)}) reclaimable. Nothing was changed.\n`,
        err: '',
        result,
      };
    case 'skipped':
      return {
        status: 1,
        out: '',
        err: 'Skipped: a backup capture is running (backup_running). Nothing was removed; run the command again after it has finished.\n',
        result,
      };
    case 'collected': {
      const lines = [
        `Collected ${String(result.count)} media cop${result.count === 1 ? 'y' : 'ies'} (${age}), ${String(result.bytes)} bytes (${formatBytes(result.bytes)}) freed.\n`,
      ];
      const notes: string[] = [];
      if (result.failed > 0) {
        notes.push(
          `${String(result.failed)} claimed cop${result.failed === 1 ? 'y' : 'ies'} could not be removed completely; the next recovery run (automatic, every 15 minutes) finishes them. Run the command again to see whether more are eligible.\n`,
        );
      }
      if (result.stoppedByBackup) {
        notes.push(
          'A backup capture started during the run, so the remaining copies were not claimed (backup_running). Run the command again after it has finished.\n',
        );
      }
      return {
        status: result.failed > 0 ? 1 : 0,
        out: lines.join(''),
        err: notes.join(''),
        result,
      };
    }
  }
}
