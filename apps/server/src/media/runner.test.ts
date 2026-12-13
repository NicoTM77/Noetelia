import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { jpeg, MARKER, png } from '../test/media-fixtures.ts';
import { defaultMediaPolicy, lookupType } from './policy.ts';
import { processUpload } from './process.ts';
import { createWorkerRunner } from './runner.ts';

/**
 * The processing worker thread (MEDIA_STORAGE.md §2.2): the same processors run in a fresh thread,
 * and a job that exceeds the processing budget is terminated and refused as `processing_budget`.
 */

const policy = defaultMediaPolicy();
let dir: string;

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'noetelia-runner-'));
});
afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
});

async function request(name: string, bytes: Uint8Array) {
  const path = join(dir, name);
  await writeFile(path, bytes);
  const entry = lookupType(policy, 'image/png');
  if (entry === undefined) throw new Error('no png policy');
  return { path, size: bytes.length, policy: entry, renditionWidths: policy.renditionWidths };
}

describe('worker runner', () => {
  it('processes a file in a worker thread and returns the outcome as data', async () => {
    const outcome = await createWorkerRunner().run(
      await request('ok.png', await png(16, 12, true)),
      30_000,
    );
    expect(outcome.ok).toBe(true);
    if (outcome.ok) {
      expect(outcome.result.width).toBe(16);
      expect(Buffer.from(outcome.result.stored ?? []).toString('latin1')).not.toContain(MARKER);
    }
  });

  it('returns a rejection as data and never throws for a hostile file', async () => {
    const outcome = await createWorkerRunner().run(
      await request('bad.png', Buffer.from('not a png at all, just text')),
      30_000,
    );
    expect(outcome).toMatchObject({ ok: false, kind: 'invalid_format' });
  });

  it('encodes a JPEG in a second worker and stores the same bytes as the direct path', async () => {
    const bytes = await jpeg(40, 30);
    const path = join(dir, 'two-stage.jpg');
    await writeFile(path, bytes);
    const entry = lookupType(policy, 'image/jpeg');
    if (entry === undefined) throw new Error('no jpeg policy');
    const input = { path, size: bytes.length, policy: entry, renditionWidths: [16] };
    const outcome = await createWorkerRunner().run(input, 30_000);
    const direct = await processUpload(input);
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.result.pendingEncode).toBeUndefined();
    expect(Buffer.from(outcome.result.stored ?? []).equals(Buffer.from(direct.stored ?? []))).toBe(
      true,
    );
    expect(outcome.result.renditions.map((r) => r.rendition)).toEqual(['w16']);
    expect([outcome.result.width, outcome.result.height]).toEqual([40, 30]);
  });

  it.each(['throw', 'exit'])(
    'answers a worker that crashes (%s) as a refused job, never as an error',
    async (how) => {
      const runner = createWorkerRunner(new URL('../test/crashing-worker.ts', import.meta.url));
      const input = await request(`crash-${how}.png`, await png(8, 8));
      const outcome = await runner.run({ ...input, path: `${input.path}-${how}` }, 30_000);
      expect(outcome).toEqual({ ok: false, kind: 'processing_budget' });
    },
  );

  it('terminates a job that exceeds the budget', async () => {
    // A 3000x3000 PNG takes longer than 1 ms to decode, re-encode and resize in a fresh thread.
    const started = Date.now();
    const outcome = await createWorkerRunner().run(
      await request('slow.png', await png(3000, 3000)),
      1,
    );
    expect(outcome).toEqual({ ok: false, kind: 'processing_budget' });
    expect(Date.now() - started).toBeLessThan(5000);
  });
});
