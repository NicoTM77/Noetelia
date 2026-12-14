import { workerData } from 'node:worker_threads';

/**
 * A stand-in for the processing worker that fails without an answer (`runner.test.ts`): it
 * throws, or ends its thread, depending on the `crash` member of the job's `path`.
 */
const { path } = workerData as { path: string };
if (path.endsWith('exit')) process.exit(3);
throw new Error('simulated worker crash');
