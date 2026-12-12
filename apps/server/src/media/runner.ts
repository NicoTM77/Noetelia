import { extname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Worker } from 'node:worker_threads';

import type { ProcessOutcome, ProcessRequest } from './types.ts';

/**
 * Runs one processing job in a fresh worker thread under the processing budget
 * (docs/MEDIA_STORAGE.md §2.2). A job that does not finish in time is terminated, which also
 * frees every byte it allocated; its upload is refused with `limit: processing_budget` and
 * nothing is stored.
 */

export type RunResult = ProcessOutcome | { readonly ok: false; readonly kind: 'processing_budget' };

export interface ProcessRunner {
  run(request: ProcessRequest, budgetMs: number): Promise<RunResult>;
}

/** The worker is `worker.ts` from source (tests, `node --watch`) and `worker.js` once compiled. */
const WORKER = new URL(`./worker${extname(fileURLToPath(import.meta.url))}`, import.meta.url);

/** Heap ceiling of the JavaScript side of a worker (WebAssembly memory is bounded by the codecs). */
const MAX_OLD_GENERATION_MB = 1024;

export function createWorkerRunner(): ProcessRunner {
  return {
    run(request, budgetMs) {
      return new Promise<RunResult>((resolve, reject) => {
        const worker = new Worker(WORKER, {
          workerData: request,
          resourceLimits: { maxOldGenerationSizeMb: MAX_OLD_GENERATION_MB },
        });
        let settled = false;
        const finish = (action: () => void): void => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          action();
          void worker.terminate();
        };
        const timer = setTimeout(() => {
          finish(() => {
            resolve({ ok: false, kind: 'processing_budget' });
          });
        }, budgetMs);
        worker.once('message', (outcome: ProcessOutcome) => {
          finish(() => {
            resolve(outcome);
          });
        });
        worker.once('error', (error: Error & { code?: string }) => {
          finish(() => {
            // Running out of memory while decoding means the file is larger than any bound.
            if (error.code === 'ERR_WORKER_OUT_OF_MEMORY') {
              resolve({ ok: false, kind: 'decoded', message: 'The file needs too much memory.' });
            } else {
              reject(new Error('The processing worker failed.'));
            }
          });
        });
        worker.once('exit', () => {
          finish(() => {
            reject(new Error('The processing worker ended without a result.'));
          });
        });
      });
    },
  };
}
