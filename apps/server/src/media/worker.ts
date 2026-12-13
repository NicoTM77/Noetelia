import { parentPort, workerData } from 'node:worker_threads';

import { runEncode, runProcess } from './process.ts';
import type { EncodeRequest, ProcessOutcome, ProcessRequest } from './types.ts';

/**
 * Entry point of a processing worker thread (`runner.ts`): one job in, one outcome out. The
 * thread holds the WebAssembly codecs and every decoded pixel; it ends with the job, so its
 * memory is returned to the system and a job that exceeds the budget can be terminated. A job is
 * either the processing of a received file or, for a JPEG, the encoding of its pixels.
 */
const port = parentPort;
if (port === null) throw new Error('worker.ts must run as a worker thread');
const job = workerData as ProcessRequest | EncodeRequest;
const outcome: ProcessOutcome = 'encode' in job ? await runEncode(job) : await runProcess(job);
// The pixels of a JPEG move on to the next worker: they are handed over, not copied.
const pixels = outcome.ok ? outcome.result.pendingEncode : undefined;
port.postMessage(outcome, pixels === undefined ? [] : [pixels.data.buffer as ArrayBuffer]);
