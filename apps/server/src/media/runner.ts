import { extname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Worker } from 'node:worker_threads';

import type { EncodeRequest, ProcessOutcome, ProcessRequest } from './types.ts';

/**
 * Runs one processing job in fresh worker threads under the processing budget
 * (docs/MEDIA_STORAGE.md §2.2). A job that does not finish in time is terminated, which also
 * frees every byte it allocated; its upload is refused with `limit: processing_budget` and
 * nothing is stored. A worker that dies without an answer is refused the same way: nothing was
 * stored, and the upload never ends in an unhandled error.
 *
 * A JPEG takes two workers one after the other (decode and renditions, then the encoding of the
 * stored file) because WebAssembly memory only grows within a thread, and the JPEG decoder and
 * encoder together would exceed the memory budget at the largest decoded size (§2.6, item 1).
 * The two share the one budget.
 */

export type RunResult = ProcessOutcome | { readonly ok: false; readonly kind: 'processing_budget' };

export interface ProcessRunner {
  run(request: ProcessRequest, budgetMs: number): Promise<RunResult>;
}

/** The worker is `worker.ts` from source (tests, `node --watch`) and `worker.js` once compiled. */
const WORKER = new URL(`./worker${extname(fileURLToPath(import.meta.url))}`, import.meta.url);

/**
 * Heap ceiling of the JavaScript side of a worker. It bounds JavaScript objects only: WebAssembly
 * memory and pixel buffers are outside it. They are bounded by the decoded bounds of the policy,
 * and the peak at those bounds is measured against the memory budget by
 * `bounds.memory.test.ts`.
 */
const MAX_OLD_GENERATION_MB = 1024;

const OUT_OF_BUDGET: RunResult = { ok: false, kind: 'processing_budget' };

function runWorker(
  worker: URL,
  job: ProcessRequest | EncodeRequest,
  budgetMs: number,
  transfer: ArrayBuffer[],
): Promise<RunResult> {
  return new Promise<RunResult>((resolve) => {
    const thread = new Worker(worker, {
      workerData: job,
      transferList: transfer,
      resourceLimits: { maxOldGenerationSizeMb: MAX_OLD_GENERATION_MB },
    });
    let settled = false;
    const finish = (result: RunResult): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(result);
      void thread.terminate();
    };
    const timer = setTimeout(() => {
      finish(OUT_OF_BUDGET);
    }, budgetMs);
    thread.once('message', (outcome: ProcessOutcome) => {
      finish(outcome);
    });
    thread.once('error', (error: Error & { code?: string }) => {
      // Running out of memory while decoding means the file is larger than any bound.
      if (error.code === 'ERR_WORKER_OUT_OF_MEMORY') {
        finish({ ok: false, kind: 'decoded', message: 'The file needs too much memory.' });
      } else {
        finish(OUT_OF_BUDGET);
      }
    });
    thread.once('exit', () => {
      finish(OUT_OF_BUDGET);
    });
  });
}

/** `worker` is the thread's entry module; tests pass their own to simulate a crashing worker. */
export function createWorkerRunner(worker: URL = WORKER): ProcessRunner {
  return {
    async run(request, budgetMs) {
      const started = Date.now();
      const first = await runWorker(worker, { ...request, deferEncode: true }, budgetMs, []);
      if (!first.ok || first.result.pendingEncode === undefined) return first;
      const { pendingEncode, ...result } = first.result;
      const remaining = budgetMs - (Date.now() - started);
      if (remaining <= 0) return OUT_OF_BUDGET;
      const buffer = pendingEncode.data.buffer as ArrayBuffer;
      const second = await runWorker(worker, { encode: pendingEncode }, remaining, [buffer]);
      if (!second.ok) return second;
      return { ok: true, result: { ...result, stored: second.result.stored } };
    },
  };
}
