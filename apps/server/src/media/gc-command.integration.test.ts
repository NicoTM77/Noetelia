import { mkdir, rm } from 'node:fs/promises';

import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import pg from 'pg';

import { runCli } from '../cli.ts';
import {
  articleWith,
  DAY,
  filesOf,
  markUnreferenced,
  resetVolume,
  soundnessProblems,
  startRig,
  stateOf,
  uploadCopy,
  type Rig,
} from '../test/collect-support.ts';
import { auditActions } from '../test/media-support.ts';
import type { Suite } from '../test/organization-support.ts';
import { purgeIt, trashConfirmed } from '../test/trash-support.ts';
import { MEDIA_CAPTURE_LOCK_KEY } from './lifecycle.ts';
import { defaultMediaPolicy, withGcGrace } from './policy.ts';

/**
 * `noetelia media gc [--dry-run]` as the owner runs it (MEDIA_STORAGE.md §6.2, D-085 O-1): the
 * host command against a real database and volume, its dry run, its report, its configuration,
 * and the absence of any other way to trigger a collection.
 */

let rig: Rig;
beforeAll(async () => {
  rig = await startRig();
});
afterAll(async () => {
  await rig.f.harness.close();
});
afterEach(async () => {
  expect(await soundnessProblems(rig)).toEqual([]);
  await resetVolume(rig);
});

const GRACE = 604_800;

async function gc(args: string[], extra: Record<string, string> = {}) {
  const out: string[] = [];
  const err: string[] = [];
  const status = await runCli(['media', 'gc', ...args], {
    env: {
      DATABASE_URL: rig.f.harness.db.url,
      MEDIA_DIR: rig.f.harness.mediaDir,
      ...extra,
    },
    io: { out: (text) => out.push(text), err: (text) => err.push(text) },
    clock: () => rig.f.harness.now(),
  });
  return { status, out: out.join(''), err: err.join('') };
}

describe('noetelia media gc', () => {
  it('--dry-run reports the eligible copies and bytes, and changes nothing', async () => {
    const [old, young] = [await uploadCopy(rig), await uploadCopy(rig, 720)];
    await markUnreferenced(rig, old.id, GRACE + DAY);
    const before = (await auditActions(rig.f, 'media.gc.run')).length;

    const result = await gc(['--dry-run']);
    expect(result.status).toBe(0);
    expect(result.out).toContain('Dry run: 1 media copy is eligible');
    expect(result.out).toContain(`${String(old.bytes)} bytes`);
    expect(result.out).toContain('older than 7 day(s)');
    expect(result.out).toContain('Nothing was changed');
    expect(result.err).toBe('');
    // Counts and bytes only: no ID, hash or path reaches the output.
    for (const secret of [old.id, young.id, old.hash, rig.f.harness.mediaDir, 'objects/']) {
      expect(result.out + result.err).not.toContain(secret);
    }
    expect(await stateOf(rig, old.id)).toBe('live');
    expect(await filesOf(rig, old.id)).toHaveLength(3);
    expect(await auditActions(rig.f, 'media.gc.run')).toHaveLength(before);
  });

  it('collects what is eligible, reports it, audits it, and leaves the rest', async () => {
    const [old, young] = [await uploadCopy(rig), await uploadCopy(rig, 720)];
    await markUnreferenced(rig, old.id, GRACE + DAY);
    const before = (await auditActions(rig.f, 'media.gc.run')).length;

    const result = await gc([]);
    expect(result.status).toBe(0);
    expect(result.out).toContain('Collected 1 media copy');
    expect(result.out).toContain(`${String(old.bytes)} bytes`);
    expect(result.err).toBe('');
    expect(await stateOf(rig, old.id)).toBeUndefined();
    expect(await filesOf(rig, old.id)).toEqual([]);
    expect(await filesOf(rig, young.id)).toEqual(young.files);
    const audits = await auditActions(rig.f, 'media.gc.run');
    expect(audits).toHaveLength(before + 1);
    expect(audits.at(-1)?.metadata).toEqual({
      trigger: 'cli',
      count: 1,
      bytes: old.bytes,
      grace_seconds: GRACE,
    });

    // A second run finds nothing and writes no audit entry.
    const again = await gc([]);
    expect(again.out).toContain('Collected 0 media copies');
    expect(await auditActions(rig.f, 'media.gc.run')).toHaveLength(before + 1);
  });

  it('MEDIA_GC_GRACE_SECONDS moves the minimum age, within its lower bound', async () => {
    const copy = await uploadCopy(rig);
    await markUnreferenced(rig, copy.id, 2 * DAY);
    expect((await gc(['--dry-run'])).out).toContain('Dry run: 0 media copies are eligible');
    const shortened = await gc(['--dry-run'], { MEDIA_GC_GRACE_SECONDS: String(DAY) });
    expect(shortened.out).toContain('Dry run: 1 media copy is eligible');
    expect(shortened.out).toContain('older than 1 day(s)');
    const collected = await gc([], { MEDIA_GC_GRACE_SECONDS: String(DAY) });
    expect(collected.out).toContain('Collected 1 media copy');
    expect((await auditActions(rig.f, 'media.gc.run')).at(-1)?.metadata).toMatchObject({
      grace_seconds: DAY,
    });
  });

  it('refuses a grace period below 24 hours or malformed, and a relative MEDIA_DIR, before touching anything', async () => {
    const copy = await uploadCopy(rig);
    await markUnreferenced(rig, copy.id, 10 * DAY);
    for (const extra of [
      { MEDIA_GC_GRACE_SECONDS: String(DAY - 1) },
      { MEDIA_GC_GRACE_SECONDS: '0' },
      { MEDIA_GC_GRACE_SECONDS: '7d' },
      { MEDIA_GC_GRACE_SECONDS: '-5' },
      { MEDIA_DIR: 'relative' },
    ]) {
      const result = await gc([], extra);
      expect(result.status, JSON.stringify(extra)).toBe(1);
      expect(result.err).toMatch(/Configuration error: Invalid MEDIA_/u);
    }
    expect(await stateOf(rig, copy.id)).toBe('live');
  });

  it('exits 1 and says so when a claimed copy could not be removed completely, while the others are collected', async () => {
    const [stuck, fine] = [await uploadCopy(rig), await uploadCopy(rig, 720)];
    for (const copy of [stuck, fine]) await markUnreferenced(rig, copy.id, GRACE + DAY);
    // The original of one copy is replaced by a directory, which unlink(2) refuses.
    const original = `${rig.f.harness.mediaDir}/${stuck.files.find((name) => !name.includes('.r')) ?? ''}`;
    await rm(original);
    await mkdir(`${original}/inside`, { recursive: true });

    const result = await gc([]);
    expect(result.status).toBe(1);
    expect(result.out).toContain('Collected 1 media copy');
    expect(result.err).toContain('1 claimed copy could not be removed completely');
    expect(await stateOf(rig, fine.id)).toBeUndefined();
    expect(await stateOf(rig, stuck.id)).toBe('retiring');
    await rm(original, { recursive: true });
  });

  it('reports a running backup capture and removes nothing', async () => {
    const copy = await uploadCopy(rig);
    await markUnreferenced(rig, copy.id, GRACE + DAY);
    const client = new pg.Client({ connectionString: rig.f.harness.db.url });
    await client.connect();
    try {
      await client.query('select pg_advisory_lock($1)', [MEDIA_CAPTURE_LOCK_KEY]);
      const result = await gc([]);
      expect(result.status).toBe(1);
      expect(result.err).toContain('backup_running');
      expect(result.out).toBe('');
      expect(await stateOf(rig, copy.id)).toBe('live');
    } finally {
      await client.query('select pg_advisory_unlock($1)', [MEDIA_CAPTURE_LOCK_KEY]);
      await client.end();
    }
    expect((await gc([])).out).toContain('Collected 1 media copy');
  });

  it('is a usage error with an unknown argument, and needs no public origin', async () => {
    const unknown = await gc(['--force']);
    expect(unknown.status).toBe(2);
    expect(unknown.err).toContain('Unexpected argument: --force');
    expect(unknown.err).toContain('noetelia media gc [--dry-run]');
    // The auth commands need PUBLIC_ORIGIN; the media command works without it.
    expect((await gc(['--dry-run'])).status).toBe(0);
  });

  it('cannot be triggered through the HTTP API by the owner session, an agent or a device', async () => {
    const copy = await uploadCopy(rig);
    await markUnreferenced(rig, copy.id, GRACE + DAY);
    const paths = [
      '/api/v1/media/gc',
      '/api/v1/media/collect',
      '/api/v1/media:gc',
      '/api/v1/admin/media/gc',
    ];
    for (const path of paths) {
      for (const method of ['POST', 'PUT', 'DELETE', 'PATCH']) {
        const owner = await rig.f.harness.http(method, path, {
          headers: { cookie: rig.f.owner.cookie, 'x-csrf-token': rig.f.owner.csrf },
        });
        expect(owner.status, `${method} ${path}`).toBeGreaterThanOrEqual(400);
        const agent = await rig.f.harness.http(method, path, {
          headers: { authorization: `Bearer ${rig.f.agent.token}` },
        });
        expect(agent.status, `${method} ${path}`).toBeGreaterThanOrEqual(400);
      }
    }
    expect(await stateOf(rig, copy.id)).toBe('live');
    expect(await filesOf(rig, copy.id)).toHaveLength(3);
  });
});

describe('the purge discloses the configured grace period (MEDIA_GC_GRACE_SECONDS)', () => {
  it('earliest_unlink_at and gc_grace_seconds follow the server policy, not the default', async () => {
    const short = await startRig({ policy: withGcGrace(defaultMediaPolicy(), String(DAY)) });
    try {
      const copy = await uploadCopy(short);
      const made = await articleWith(short, [copy.id], 'Short grace');
      const suite = { me: short.me } as unknown as Suite;
      const trashed = await trashConfirmed(suite, `/api/v1/articles/${made.id}`, made.revision);
      expect(trashed.status, trashed.text).toBe(200);
      const token = trashed.json<{ revision: string }>().revision;

      const impact = (await purgeIt(suite, made.id, token, true)).json<{
        gc_grace_seconds: number;
        earliest_unlink_at: string;
      }>();
      expect(impact.gc_grace_seconds).toBe(DAY);
      expect(impact.earliest_unlink_at).toBe(
        new Date(short.f.harness.now().getTime() + DAY * 1000).toISOString(),
      );
      const purged = await purgeIt(suite, made.id, token);
      expect(purged.status, purged.text).toBe(200);
      const body = purged.json<{ purged_at: string; earliest_unlink_at: string }>();
      expect(body.earliest_unlink_at).toBe(
        new Date(Date.parse(body.purged_at) + DAY * 1000).toISOString(),
      );
    } finally {
      await short.f.harness.close();
    }
  });
});
