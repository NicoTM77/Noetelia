import type { Db } from '../db/database.ts';
import { createAdmission, createProcessingSlots } from './admission.ts';
import type { MediaPolicy } from './policy.ts';
import { createWorkerRunner, type ProcessRunner } from './runner.ts';
import { freeBytes, mediaFiles } from './store.ts';
import type { MediaContext, UploadHooks } from './upload.ts';

/** Seams that tests replace; production uses the defaults. */
export interface MediaOverrides {
  readonly runner?: ProcessRunner;
  readonly hooks?: UploadHooks;
  /** Free bytes on the media volume (default: `statfs` of the volume). */
  readonly freeSpace?: () => Promise<number>;
}

export function createMediaContext(options: {
  readonly db: Db;
  readonly clock: () => Date;
  readonly dir: string;
  readonly policy: MediaPolicy;
  readonly overrides?: MediaOverrides;
}): MediaContext {
  const { overrides = {} } = options;
  return {
    db: options.db,
    clock: options.clock,
    policy: options.policy,
    files: mediaFiles(options.dir),
    admission: createAdmission(
      options.policy,
      overrides.freeSpace ?? (() => freeBytes(options.dir)),
    ),
    slots: createProcessingSlots(options.policy.concurrency.processingSlots),
    runner: overrides.runner ?? createWorkerRunner(),
    inFlightKeys: new Set<string>(),
    hooks: overrides.hooks ?? {},
  };
}
