import { execFile } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { defaultMediaPolicy } from './policy.ts';

/**
 * Acceptance of the numeric limits on the reference hardware (docs/MEDIA_STORAGE.md §2.6 item 1,
 * D-085 O-9, SECURITY.md SEC-P5): a file of every type at the largest size its bounds allow goes
 * through the real worker runner, and the peak memory and the time of that job are asserted.
 *
 * The memory budget is stated once, here and in MEDIA_STORAGE.md §10.1: the resident memory of
 * the process that does the job, at its peak, must stay within `MEMORY_BUDGET_BYTES`. D-066 gives
 * the application and PostgreSQL 4 GiB together; one processing slot means one job at a time, so
 * the budget leaves about 2.5 GiB for PostgreSQL, the server itself and the operating system.
 * Every case runs in a fresh child process (`../test/bounds-probe.ts`), so the peak is that of the
 * job alone; the peak counts everything resident, the Node runtime included. The files are made
 * by the probe too, never held in this process.
 *
 * The time is asserted against the processing budget of the policy (60 s), not against a faster
 * figure: it is the bound the product enforces, and a slower machine fails by being terminated,
 * not by a flaky comparison. The test is Linux only (the peak comes from `getrusage`), which is
 * what CI and the image use.
 */

const GIB = 1024 ** 3;
export const MEMORY_BUDGET_BYTES = 1.25 * GIB;

const run = promisify(execFile);
const PROBE = fileURLToPath(new URL('../test/bounds-probe.ts', import.meta.url));
const policy = defaultMediaPolicy();
const BUDGET_SECONDS = policy.timings.processingBudgetSeconds;

interface Generated {
  readonly path: string;
  readonly bytes: number;
}

interface Measured {
  readonly ok: boolean;
  readonly kind?: string;
  readonly seconds: number;
  readonly peakBytes: number;
  readonly uploadBytes: number;
  readonly limitBytes: number;
  readonly renditions: number;
}

async function probe(args: readonly string[]): Promise<unknown> {
  const { stdout } = await run(process.execPath, [PROBE, ...args], {
    maxBuffer: 1024 * 1024,
    timeout: 280_000,
  });
  return JSON.parse(stdout.trim().split('\n').pop() ?? '{}');
}

const mib = (bytes: number): string => `${String(Math.round(bytes / 1024 ** 2))} MiB`;

let dir: string;
beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'noetelia-bounds-'));
});
afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
});

interface Case {
  readonly name: string;
  readonly what: string;
  /** Renditions the job must produce (stills and vectors); animations have none. */
  readonly renditions: number;
}

const CASES: readonly Case[] = [
  { name: 'png-40mp', what: 'PNG, 40 000 000 pixels (6324 x 6324)', renditions: 4 },
  {
    name: 'jpeg-40mp-444',
    what: 'progressive JPEG 4:4:4 with a Display P3 profile, 40 000 000 pixels',
    renditions: 4,
  },
  { name: 'webp-40mp', what: 'lossless WebP, 40 000 000 pixels', renditions: 4 },
  { name: 'webp-animated-5-frames-40mp', what: 'animated WebP, 5 x 40 MP', renditions: 0 },
  { name: 'webp-animated-300-frames', what: 'animated WebP, 300 frames', renditions: 0 },
  { name: 'gif-5-frames-40mp', what: 'GIF, 5 x 40 MP', renditions: 0 },
  { name: 'gif-300-frames', what: 'GIF, 300 frames', renditions: 0 },
  { name: 'svg-100k-elements', what: 'SVG, 100 000 elements, 4096 x 4096', renditions: 4 },
  { name: 'svg-narrow', what: 'SVG 40 times taller than wide', renditions: 0 },
  { name: 'mp4-large-moov', what: 'MP4, 100 MiB moov and 150 000 boxes', renditions: 0 },
];

describe.skipIf(process.platform !== 'linux')(
  'processing memory and time at the maximum decoded bounds (MEDIA_STORAGE.md §2.6 item 1)',
  () => {
    it.each(CASES)(
      '$what stays within the memory budget and the processing budget',
      async ({ name, renditions }) => {
        const made = (await probe(['generate', name, dir])) as Generated;
        const measured = (await probe(['measure', name, made.path])) as Measured;
        console.info(
          `bounds ${name}: ${mib(measured.peakBytes)} peak, ${measured.seconds.toFixed(1)} s, ` +
            `upload ${String(measured.uploadBytes)} of ${String(measured.limitBytes)} bytes`,
        );
        // The file is one the byte limit lets in, so what is measured is reachable by an upload.
        expect(measured.uploadBytes).toBeLessThanOrEqual(measured.limitBytes);
        expect(measured.kind).toBeUndefined();
        expect(measured.ok).toBe(true);
        expect(measured.renditions).toBe(renditions);
        expect(measured.seconds).toBeLessThan(BUDGET_SECONDS);
        expect(measured.peakBytes).toBeLessThanOrEqual(MEMORY_BUDGET_BYTES);
      },
      280_000,
    );

    it('terminates a job that runs out of its budget without exceeding the memory budget', async () => {
      // An SVG filter that takes tens of seconds to draw, with a short budget: the job is ended
      // by the runner, the upload is refused, and memory never left the bound.
      const made = (await probe(['generate', 'svg-filter', dir])) as Generated;
      const measured = (await probe(['measure', 'svg-filter', made.path, '3'])) as Measured;
      expect(measured.ok).toBe(false);
      expect(measured.kind).toBe('processing_budget');
      expect(measured.seconds).toBeLessThan(10);
      expect(measured.peakBytes).toBeLessThanOrEqual(MEMORY_BUDGET_BYTES);
    }, 120_000);
  },
);
