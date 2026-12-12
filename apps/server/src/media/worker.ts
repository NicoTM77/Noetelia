import { parentPort, workerData } from 'node:worker_threads';

import { runProcess } from './process.ts';
import type { ProcessRequest } from './types.ts';

/**
 * Entry point of a processing worker thread (`runner.ts`): one file in, one outcome out. The
 * thread holds the WebAssembly codecs and every decoded pixel; it ends with the job, so its
 * memory is returned to the system and a job that exceeds the budget can be terminated.
 */
const port = parentPort;
if (port === null) throw new Error('worker.ts must run as a worker thread');
port.postMessage(await runProcess(workerData as ProcessRequest));
