/* eslint-disable @typescript-eslint/no-explicit-any -- rows and responses are read untyped */
import { mkdir, rm, stat, symlink, utimes, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { sql } from 'kysely';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import {
  dbOf,
  expireLease,
  filesOf,
  gate,
  leaks,
  markUnreferenced,
  resetVolume,
  soundnessProblems,
  startRig,
  stateOf,
  uploadCopy,
  type Rig,
} from '../test/collect-support.ts';
import { png } from '../test/media-fixtures.ts';
import { auditActions, listFiles, nothingLeft } from '../test/media-support.ts';
import {
  MEDIA_RECOVERY_CRON,
  MEDIA_RECOVERY_QUEUE,
  runMediaRecovery,
  sweepOrphanFiles,
  type OrphanHooks,
} from './recovery.ts';
import { mediaFiles } from './store.ts';
import type { UploadHooks } from './upload.ts';

/**
 * Crash recovery of the volume (docs/MEDIA_STORAGE.md §5): the orphan-file sweep against a real
 * volume, deterministic barriers between the sweep and an in-flight upload, the recovery run that
 * combines the sweeps, and the job that the server registers on the queue (start-up and every 15
 * minutes). The files of every copy that has a row are never touched by the orphan sweep.
 */

const held: { hooks: UploadHooks } = { hooks: {} };
const uploadHooks: UploadHooks = {
  afterReserve: (id) => held.hooks.afterReserve?.(id),
  beforeRecord: (id) => held.hooks.beforeRecord?.(id),
  beforeMove: (id) => held.hooks.beforeMove?.(id),
  beforePublish: (id) => held.hooks.beforePublish?.(id),
};

let rig: Rig;
const AGE = 2 * 1800; // twice the pending lifetime
const HOUR = 3600;

beforeAll(async () => {
  rig = await startRig({ hooks: uploadHooks });
});
afterAll(async () => {
  held.hooks = {};
  await rig.f.harness.close();
});
beforeEach(async () => {
  held.hooks = {};
  await resetVolume(rig);
});
afterEach(async () => {
  expect(await soundnessProblems(rig)).toEqual([]);
});

const root = (): string => rig.f.harness.mediaDir;
const HASH = 'ab'.repeat(32);
const longAgo = new Date(Date.now() - 6 * HOUR * 1000);

/** A UUIDv7 that no row has: minted by the database, as a copy ID is. */
const mintId = async (): Promise<string> =>
  (await sql<{ id: string }>`select uuidv7()::text as id`.execute(dbOf(rig))).rows[0]?.id ?? '';

/** The five kinds of file a copy can own, written for an ID (the way an upload leaves them). */
async function writeFilesOf(id: string, hash = HASH): Promise<string[]> {
  const files = mediaFiles(root());
  const paths = [
    files.part(id),
    files.out(id),
    files.incomingRendition(id, 320),
    files.object(id, hash),
    files.objectRendition(id, hash, 640),
  ];
  for (const path of paths) {
    await mkdir(join(path, '..'), { recursive: true });
    await writeFile(path, 'bytes');
  }
  return paths;
}

const age = async (paths: readonly string[], when = longAgo): Promise<void> => {
  for (const path of paths) await utimes(path, when, when);
};

const sweep = (hooks?: OrphanHooks, minAge = AGE) =>
  sweepOrphanFiles(dbOf(rig), root(), {
    minAgeSeconds: minAge,
    now: () => new Date(),
    ...(hooks === undefined ? {} : { hooks }),
  });

describe('the orphan-file sweep', () => {
  it('removes old files whose copy ID has no row, of every kind, and nothing else', async () => {
    const orphan = await mintId();
    const paths = await writeFilesOf(orphan);
    await age(paths);

    const result = await sweep();
    expect(result).toEqual({ count: 5, bytes: 25, failed: 0 });
    expect(await listFiles(root())).toEqual([]);
  });

  it('keeps files younger than twice the pending lifetime, even without a row', async () => {
    const orphan = await mintId();
    const paths = await writeFilesOf(orphan);
    await age(paths, new Date(Date.now() - (AGE - 120) * 1000));
    expect(await sweep()).toEqual({ count: 0, bytes: 0, failed: 0 });
    expect(await listFiles(root())).toHaveLength(5);
    // The same files, one margin later, are old enough.
    await age(paths, new Date(Date.now() - (AGE + 120) * 1000));
    expect(await sweep()).toMatchObject({ count: 5 });
  });

  it('never touches the files of a copy that has a row, in any state', async () => {
    const states = ['pending', 'live', 'withdrawn', 'retiring'] as const;
    const ids: string[] = [];
    for (const state of states) {
      const id = await mintId();
      ids.push(id);
      await sql`insert into media (id, state, created_at, content_hash, byte_size, expires_at)
        values (${id}, ${state}, clock_timestamp(), ${HASH}, 5,
                ${state === 'pending' ? sql`clock_timestamp()` : null})`.execute(dbOf(rig));
      await age(await writeFilesOf(id));
    }
    expect(await sweep()).toEqual({ count: 0, bytes: 0, failed: 0 });
    expect(await listFiles(root())).toHaveLength(5 * states.length);
    for (const id of ids) expect((await filesOf(rig, id)).length).toBe(5);
    await sql`delete from media`.execute(dbOf(rig));
  });

  it('leaves everything that does not follow the naming pattern alone', async () => {
    const orphan = await mintId();
    const wrongDirectory = `objects/cd/${HASH}-${orphan}`; // the directory is not hash[0:2]
    const notHash = `objects/ab/${'xyz'.repeat(21)}x-${orphan}`;
    const names = [
      'incoming/notes.txt',
      `incoming/${orphan}.part.bak`,
      `incoming/${orphan}.r0`,
      `incoming/${orphan}.r123456`,
      `incoming/${orphan.toUpperCase()}.part`,
      wrongDirectory,
      notHash,
      `objects/ab/${HASH}-${orphan}.txt`,
      'objects/ab/README',
      'objects/zz/anything',
      'top-level-file',
    ];
    for (const name of names) {
      await mkdir(join(root(), name, '..'), { recursive: true });
      await writeFile(join(root(), name), 'x');
      await age([join(root(), name)]);
    }
    // A directory and a symbolic link that carry a pattern-matching name are not files.
    await mkdir(join(root(), 'incoming', `${await mintId()}.part`), { recursive: true });
    await symlink('/etc/hostname', join(root(), 'incoming', `${await mintId()}.out`));

    const before = await listFiles(root());
    expect(await sweep()).toEqual({ count: 0, bytes: 0, failed: 0 });
    expect(await listFiles(root())).toEqual(before);
  });

  it('handles a volume with no objects directory yet', async () => {
    const { rm } = await import('node:fs/promises');
    await rm(join(root(), 'objects'), { recursive: true });
    expect(await sweep()).toEqual({ count: 0, bytes: 0, failed: 0 });
    await mkdir(join(root(), 'objects'), { recursive: true });
  });
});

describe('the orphan-file sweep racing an in-flight upload (deterministic barriers)', () => {
  it('an upload paused at any step keeps every one of its files, however old they look, and then publishes', async () => {
    const points = ['beforeRecord', 'beforeMove', 'beforePublish'] as const;
    for (const point of points) {
      const paused = gate();
      held.hooks = { [point]: () => paused.hold() };
      const uploading = rig.f.upload('image/png', await png(700, 500));
      await paused.entered;
      held.hooks = {};

      // The files an upload leaves at this point look ancient to the sweep; the row is what protects them.
      for (const name of await listFiles(root())) await age([join(root(), name)]);
      const onVolume = await listFiles(root());
      expect(onVolume.length, point).toBeGreaterThan(0);
      expect(await sweep(), point).toEqual({ count: 0, bytes: 0, failed: 0 });
      expect(await listFiles(root()), point).toEqual(onVolume);

      paused.release();
      const response = await uploading;
      expect(response.status, `${point}: ${response.text}`).toBe(201);
      const id = (response.json<any>() as { id: string }).id;
      expect((await rig.f.read(id)).status).toBe(200);
      expect(await filesOf(rig, id)).toHaveLength(3);
      await resetVolume(rig);
    }
  });

  it('a file listed by the sweep that its upload then moves into place is not removed', async () => {
    const paused = gate();
    held.hooks = { beforeMove: () => paused.hold() };
    const uploading = rig.f.upload('image/png', await png(700, 500));
    await paused.entered;
    held.hooks = {};
    for (const name of await listFiles(root())) await age([join(root(), name)]);

    const sweeping = sweep({
      afterList: async (files) => {
        // The sweep has listed the old incoming files; now the upload runs on to publication.
        expect(files.length).toBeGreaterThan(0);
        paused.release();
        const response = await uploading;
        expect(response.status, response.text).toBe(201);
      },
    });
    expect(await sweeping).toEqual({ count: 0, bytes: 0, failed: 0 });
    const rows = await dbOf(rig).selectFrom('media').select(['id', 'state']).execute();
    expect(rows.map((row) => row.state)).toEqual(['live']);
    expect(await filesOf(rig, rows[0]?.id ?? '')).toHaveLength(3);
    expect((await rig.f.read(rows[0]?.id ?? '')).status).toBe(200);
  });

  it('an upload that reserves after the sweep listed the volume is untouched by that sweep', async () => {
    const orphan = await mintId();
    await age(await writeFilesOf(orphan));
    let uploaded: Awaited<ReturnType<typeof uploadCopy>> | undefined;
    const result = await sweep({
      afterList: async () => {
        uploaded = await uploadCopy(rig); // a whole new copy, reserved and published mid-sweep
      },
    });
    expect(result).toEqual({ count: 5, bytes: 25, failed: 0 });
    if (uploaded === undefined) throw new Error('the barrier did not run');
    expect(await filesOf(rig, uploaded.id)).toEqual(uploaded.files);
    expect((await rig.f.read(uploaded.id)).status).toBe(200);
    expect(await filesOf(rig, orphan)).toEqual([]);
  });

  it('a row that is deleted between the sweep and its next pass releases the files to that pass, not before', async () => {
    const id = await mintId();
    await sql`insert into media (id, state, created_at, expires_at, content_hash, byte_size)
      values (${id}, 'pending', clock_timestamp() - interval '2 hours', clock_timestamp() - interval '90 minutes', ${HASH}, 5)`.execute(
      dbOf(rig),
    );
    await age(await writeFilesOf(id));
    // The row exists: the sweep must not remove its files.
    expect(await sweep()).toEqual({ count: 0, bytes: 0, failed: 0 });
    // The pending sweep claims and deletes the row and unlinks the files named by it.
    const run = await runMediaRecovery({
      db: dbOf(rig),
      root: root(),
      policy: rig.policy,
      now: () => new Date(),
    });
    expect(run).toMatchObject({ claimed: 1, failed: 0 });
    expect(await stateOf(rig, id)).toBeUndefined();
    // A paused mover now puts a late object file for that ID in place: it has no row any more and
    // can never be published, so the next orphan sweep removes it.
    const files = mediaFiles(root());
    await mkdir(join(files.object(id, HASH), '..'), { recursive: true });
    await writeFile(files.object(id, HASH), 'late');
    await age([files.object(id, HASH)]);
    expect(await sweep()).toEqual({ count: 1, bytes: 4, failed: 0 });
    expect(await listFiles(root())).toEqual([]);
  });
});

describe('a recovery run', () => {
  const run = () =>
    runMediaRecovery({ db: dbOf(rig), root: root(), policy: rig.policy, now: () => new Date() });

  it('does nothing and writes no audit entry when there is nothing to recover', async () => {
    const copy = await uploadCopy(rig);
    const before = (await auditActions(rig.f, 'media.sweep.run')).length;
    expect(await run()).toEqual({ claimed: 0, failed: 0, orphanFiles: 0, bytes: 0 });
    expect(await auditActions(rig.f, 'media.sweep.run')).toHaveLength(before);
    expect(await filesOf(rig, copy.id)).toEqual(copy.files);
  });

  it('removes abandoned uploads, finishes expired claims and removes rowless files, with one audit entry', async () => {
    // An abandoned upload: pending, long expired, its files in place.
    const abandoned = await mintId();
    await sql`insert into media (id, state, created_at, expires_at, content_hash, byte_size)
      values (${abandoned}, 'pending', clock_timestamp() - interval '3 hours', clock_timestamp() - interval '2 hours', ${HASH}, 5)`.execute(
      dbOf(rig),
    );
    const abandonedFiles = await writeFilesOf(abandoned);
    // An interrupted collection: a published copy claimed, its lease long over.
    const interrupted = await uploadCopy(rig);
    await sql`update media set state = 'retiring', claim_token = gen_random_uuid(),
      claim_expires_at = clock_timestamp() - interval '1 hour' where id = ${interrupted.id}`.execute(
      dbOf(rig),
    );
    // A rowless file.
    const orphan = await mintId();
    const orphanFiles = await writeFilesOf(orphan, 'cd'.repeat(32));
    await age([...orphanFiles]);
    // Healthy neighbours.
    const kept = await uploadCopy(rig, 720);
    const before = (await auditActions(rig.f, 'media.sweep.run')).length;

    const result = await run();
    expect(result).toMatchObject({ claimed: 2, failed: 0, orphanFiles: 5 });
    expect(result.bytes).toBe(5 + interrupted.bytes + 25);
    expect(await filesOf(rig, abandoned)).toEqual([]);
    expect(await stateOf(rig, interrupted.id)).toBeUndefined();
    expect(await filesOf(rig, orphan)).toEqual([]);
    expect(await filesOf(rig, kept.id)).toEqual(kept.files);
    expect(abandonedFiles).toHaveLength(5);

    const audits = await auditActions(rig.f, 'media.sweep.run');
    expect(audits).toHaveLength(before + 1);
    expect(audits.at(-1)?.metadata).toEqual({ count: 7, bytes: result.bytes });
    expect(await leaks(rig)).toEqual([]);
  });

  it('audits a run that removed only rowless files, with their count and bytes', async () => {
    const orphan = await mintId();
    await age(await writeFilesOf(orphan));
    const before = (await auditActions(rig.f, 'media.sweep.run')).length;
    expect(await run()).toEqual({ claimed: 0, failed: 0, orphanFiles: 5, bytes: 25 });
    const audits = await auditActions(rig.f, 'media.sweep.run');
    expect(audits).toHaveLength(before + 1);
    expect(audits.at(-1)?.metadata).toEqual({ count: 5, bytes: 25 });
  });

  it('a copy that cannot be removed does not starve the others, and is reported', async () => {
    const [stuck, fine] = [await uploadCopy(rig), await uploadCopy(rig, 720)];
    for (const copy of [stuck, fine]) {
      await sql`update media set state = 'retiring', claim_token = gen_random_uuid(),
        claim_expires_at = clock_timestamp() - interval '1 hour' where id = ${copy.id}`.execute(
        dbOf(rig),
      );
    }
    const { rm } = await import('node:fs/promises');
    const original = join(root(), stuck.files.find((name) => !name.includes('.r')) ?? '');
    await rm(original);
    await mkdir(join(original, 'inside'), { recursive: true });

    const result = await run();
    expect(result).toMatchObject({ claimed: 1, failed: 1 });
    expect(await stateOf(rig, fine.id)).toBeUndefined();
    expect(await stateOf(rig, stuck.id)).toBe('retiring');
    await rm(original, { recursive: true });
    await expireLease(rig, stuck.id);
    expect(await run()).toMatchObject({ claimed: 1, failed: 0 });
    await nothingLeft(rig.f);
  });

  it('an orphan file that cannot be removed does not starve the others, is reported, and the run is still audited', async () => {
    // An abandoned upload (its row and files are removed by the pending sweep) and four rowless
    // files in four prefix directories.
    const abandoned = await mintId();
    await sql`insert into media (id, state, created_at, expires_at, content_hash, byte_size)
      values (${abandoned}, 'pending', clock_timestamp() - interval '3 hours', clock_timestamp() - interval '2 hours', ${HASH}, 5)`.execute(
      dbOf(rig),
    );
    await age(await writeFilesOf(abandoned));
    const hashes = ['11', '22', '33', '44'].map((prefix) => prefix.repeat(32));
    const orphans: { id: string; path: string }[] = [];
    for (const hash of hashes) {
      const id = await mintId();
      const paths = await writeFilesOf(id, hash);
      await age(paths);
      orphans.push({ id, path: paths[3] ?? '' });
    }
    // The second orphan's object is replaced by a directory just before it is unlinked, which
    // unlink(2) refuses (EISDIR/EPERM): a file the sweep cannot remove, independent of the user.
    const stuck = orphans[1]?.path ?? '';
    const before = (await auditActions(rig.f, 'media.sweep.run')).length;
    const result = await runMediaRecovery({
      db: dbOf(rig),
      root: root(),
      policy: rig.policy,
      now: () => new Date(),
      orphanHooks: {
        beforeUnlink: async (file) => {
          if (file.path !== stuck) return;
          await rm(stuck);
          await mkdir(join(stuck, 'inside'), { recursive: true });
        },
      },
    });
    expect(result).toMatchObject({ claimed: 1, failed: 1, orphanFiles: 4 * 5 - 1 });
    // The failure did not abort the run: every other orphan is gone, and so is the abandoned copy.
    expect(await listFiles(root())).toEqual([]);
    expect((await stat(stuck)).isDirectory()).toBe(true);
    expect(await filesOf(rig, abandoned)).toEqual([]);
    // Everything that was removed is audited, with its counts.
    const audits = await auditActions(rig.f, 'media.sweep.run');
    expect(audits).toHaveLength(before + 1);
    expect(audits.at(-1)?.metadata).toEqual({
      count: result.claimed + result.orphanFiles,
      bytes: result.bytes,
    });
    // Once the obstacle is gone, the next run removes the rest.
    await rm(stuck, { recursive: true });
    expect(await run()).toMatchObject({ claimed: 0, failed: 0, orphanFiles: 0 });
  });

  it('audits what was removed even when a later phase of the run fails', async () => {
    const abandoned = await mintId();
    await sql`insert into media (id, state, created_at, expires_at, content_hash, byte_size)
      values (${abandoned}, 'pending', clock_timestamp() - interval '3 hours', clock_timestamp() - interval '2 hours', ${HASH}, 5)`.execute(
      dbOf(rig),
    );
    await age(await writeFilesOf(abandoned));
    const orphan = await mintId();
    await age(await writeFilesOf(orphan, 'cd'.repeat(32)));
    const before = (await auditActions(rig.f, 'media.sweep.run')).length;
    // A failure that is not a file-system error (the process or database died): the run rejects,
    // but the abandoned copy it had already removed is on the record.
    await expect(
      runMediaRecovery({
        db: dbOf(rig),
        root: root(),
        policy: rig.policy,
        now: () => new Date(),
        orphanHooks: {
          afterList: () => {
            throw new Error('the database went away');
          },
        },
      }),
    ).rejects.toThrow('the database went away');
    const audits = await auditActions(rig.f, 'media.sweep.run');
    expect(audits).toHaveLength(before + 1);
    expect(audits.at(-1)?.metadata).toEqual({ count: 1, bytes: 5 });
    // The orphan survived the aborted run and the next run removes it.
    expect(await run()).toMatchObject({ orphanFiles: 5 });
  });

  it('never touches a published copy, whatever its age or reference state', async () => {
    const old = await uploadCopy(rig);
    await markUnreferenced(rig, old.id, 400 * 86_400);
    await sql`update media set published_at = clock_timestamp() - interval '400 days',
      created_at = clock_timestamp() - interval '400 days' where id = ${old.id}`.execute(dbOf(rig));
    await age(old.files.map((name) => join(root(), name)));
    expect(await run()).toMatchObject({ claimed: 0, failed: 0, orphanFiles: 0 });
    expect(await filesOf(rig, old.id)).toEqual(old.files);
    expect((await rig.f.read(old.id)).status).toBe(200);
  });
});

describe('the recovery job on the queue', () => {
  let queued: Rig;

  beforeAll(async () => {
    queued = await startRig({ mediaRecovery: true });
  });
  afterAll(async () => {
    await queued.f.harness.close();
  });

  it('registers the queue, the 15-minute schedule and a start-up run, and removes abandoned copies when it runs', async () => {
    const schedules = await sql<{ name: string; cron: string }>`
      select name, cron from pgboss.schedule`.execute(dbOf(queued));
    expect(schedules.rows).toEqual([{ name: MEDIA_RECOVERY_QUEUE, cron: MEDIA_RECOVERY_CRON }]);
    expect(MEDIA_RECOVERY_CRON).toBe('*/15 * * * *');
    const start = await sql<{ n: string }>`
      select count(*) as n from pgboss.job where name = ${MEDIA_RECOVERY_QUEUE}`.execute(
      dbOf(queued),
    );
    expect(Number(start.rows[0]?.n)).toBeGreaterThanOrEqual(1);

    // An abandoned upload and a rowless file appear after start-up; the next run removes them.
    const id = (await sql<{ id: string }>`select uuidv7()::text as id`.execute(dbOf(queued)))
      .rows[0]?.id;
    if (id === undefined) throw new Error('no id');
    await sql`insert into media (id, state, created_at, expires_at)
      values (${id}, 'pending', clock_timestamp() - interval '5 hours', clock_timestamp() - interval '4 hours')`.execute(
      dbOf(queued),
    );
    const files = mediaFiles(queued.f.harness.mediaDir);
    await writeFile(files.part(id), 'half an upload');
    const orphan = (await sql<{ id: string }>`select uuidv7()::text as id`.execute(dbOf(queued)))
      .rows[0]?.id;
    if (orphan === undefined) throw new Error('no id');
    await writeFile(files.part(orphan), 'rowless');
    // The server clock of the harness is in the past of the file system: make the file look old.
    await utimes(files.part(orphan), longAgo, longAgo);
    const farFuture = new Date(Date.now() + 10 * HOUR * 1000);
    queued.f.harness.setNow(farFuture);

    await queued.f.harness.server.queue.enqueue(MEDIA_RECOVERY_QUEUE, { reason: 'test' });
    for (let attempt = 0; attempt < 120; attempt += 1) {
      if ((await listFiles(queued.f.harness.mediaDir)).length === 0) break;
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
    expect(await listFiles(queued.f.harness.mediaDir)).toEqual([]);
    expect(await dbOf(queued).selectFrom('media').select('id').execute()).toEqual([]);
    expect((await auditActions(queued.f, 'media.sweep.run')).at(-1)?.metadata).toMatchObject({
      count: 2,
    });
  });
});
