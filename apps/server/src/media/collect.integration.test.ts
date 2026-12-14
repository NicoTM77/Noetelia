/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-assignment -- parsed JSON response bodies are checked against the contract schemas and then read untyped */
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';

import { sql } from 'kysely';
import pg from 'pg';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import {
  ageWithdrawn,
  articleWith,
  collectNow,
  DAY,
  dbOf,
  editSection,
  expireLease,
  filesOf,
  gate,
  ifMatch,
  leaks,
  markUnreferenced,
  recoverNow,
  resetVolume,
  soundnessProblems,
  startRig,
  stateOf,
  uploadCopy,
  type Rig,
} from '../test/collect-support.ts';
import { png } from '../test/media-fixtures.ts';
import { auditActions, nothingLeft } from '../test/media-support.ts';
import { purgeIt, trashConfirmed } from '../test/trash-support.ts';
import type { Suite } from '../test/organization-support.ts';
import { claimEligible, countEligible, MEDIA_CAPTURE_LOCK_KEY } from './lifecycle.ts';
import { mediaFiles } from './store.ts';
import type { UploadHooks } from './upload.ts';

/**
 * Collection (docs/MEDIA_STORAGE.md §6.2, §5.1; D-016, D-053, D-073, D-085; card v0.2-13) against
 * a real PostgreSQL 18 and a real volume. Copies are published by the real upload, referenced and
 * purged by the real knowledge operations, and aged by moving the database marks the grace period
 * is measured from. The races use deterministic barriers: the collector's hooks (after the claim,
 * after the unlink) and the upload's hooks hold one side at an exact point while the other side
 * runs to completion. Every test ends with the check that no published record has lost its bytes.
 */

const held: { hooks: UploadHooks } = { hooks: {} };
const uploadHooks: UploadHooks = {
  afterReserve: (id) => held.hooks.afterReserve?.(id),
  beforeRecord: (id) => held.hooks.beforeRecord?.(id),
  beforeMove: (id) => held.hooks.beforeMove?.(id),
  beforePublish: (id) => held.hooks.beforePublish?.(id),
};

/** A process that dies: the hook throws something the collector must not swallow. */
class Crash extends Error {}
const crash = (): never => {
  throw new Crash('the collector process died');
};

let rig: Rig;
const GRACE = 604_800;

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
  // No published record may ever lose its backing bytes (I1), and references name live copies (I5).
  expect(await soundnessProblems(rig)).toEqual([]);
});

const read = (id: string, query = '') => rig.f.read(id, query);
const section = async (articleId: string) => {
  const response = await rig.me.get(`/api/v1/articles/${articleId}?include=document`);
  expect(response.status, response.text).toBe(200);
  return response.json<any>().sections[0] as { id: string; revision: string };
};

describe('what is eligible', () => {
  it('collects an unreferenced copy once it is older than the grace period, and not before', async () => {
    const copy = await uploadCopy(rig);
    expect(copy.files).toHaveLength(3);

    // A new copy starts its grace clock at publication.
    expect(await collectNow(rig)).toMatchObject({ kind: 'collected', count: 0 });

    await markUnreferenced(rig, copy.id, GRACE - 3600);
    expect(await collectNow(rig)).toMatchObject({ kind: 'collected', count: 0 });
    expect(await filesOf(rig, copy.id)).toHaveLength(3);
    expect((await read(copy.id)).status).toBe(200);

    await markUnreferenced(rig, copy.id, GRACE + 60);
    const before = (await auditActions(rig.f, 'media.gc.run')).length;
    expect(await collectNow(rig)).toEqual({
      kind: 'collected',
      count: 1,
      bytes: copy.bytes,
      failed: 0,
      stoppedByBackup: false,
    });
    await nothingLeft(rig.f);
    rig.f.problem(await read(copy.id), 404, 'not_found');
    const audits = await auditActions(rig.f, 'media.gc.run');
    expect(audits).toHaveLength(before + 1);
    expect(audits.at(-1)?.metadata).toEqual({
      trigger: 'cli',
      count: 1,
      bytes: copy.bytes,
      grace_seconds: GRACE,
    });
    expect(audits.at(-1)?.principal_id).toBeNull();
    expect(JSON.stringify(audits.at(-1))).not.toContain(copy.hash);
  });

  it('a run that collects nothing writes no audit entry', async () => {
    await uploadCopy(rig);
    const before = (await auditActions(rig.f, 'media.gc.run')).length;
    expect(await collectNow(rig)).toMatchObject({ kind: 'collected', count: 0 });
    expect(await auditActions(rig.f, 'media.gc.run')).toHaveLength(before);
  });

  it('never collects a live copy that has no unreferenced mark, however old it is and even with no reference', async () => {
    const copy = await uploadCopy(rig);
    await sql`update media set unreferenced_since = null,
      published_at = clock_timestamp() - interval '400 days',
      created_at = clock_timestamp() - interval '400 days' where id = ${copy.id}`.execute(
      dbOf(rig),
    );
    expect(await countEligible(dbOf(rig), GRACE)).toEqual({ count: 0, bytes: 0 });
    expect(await collectNow(rig)).toMatchObject({ kind: 'collected', count: 0 });
    expect(await filesOf(rig, copy.id)).toHaveLength(3);
  });

  it('treats a copy that is exactly as old as the grace period as eligible', async () => {
    const copy = await uploadCopy(rig);
    await markUnreferenced(rig, copy.id, GRACE);
    expect(await countEligible(dbOf(rig), GRACE)).toEqual({ count: 1, bytes: copy.bytes });
  });

  it('a dry run reports counts and bytes only, changes nothing and writes no audit entry', async () => {
    const [one, two] = [await uploadCopy(rig), await uploadCopy(rig, 720)];
    const kept = await uploadCopy(rig, 740);
    for (const copy of [one, two]) await markUnreferenced(rig, copy.id, GRACE + DAY);
    const before = (await auditActions(rig.f, 'media.gc.run')).length;
    const files = [...(await filesOf(rig, one.id)), ...(await filesOf(rig, two.id))];

    const result = await collectNow(rig, { dryRun: true });
    expect(result).toEqual({ kind: 'dry_run', count: 2, bytes: one.bytes + two.bytes });
    expect(Object.keys(result).sort()).toEqual(['bytes', 'count', 'kind']);
    expect(await stateOf(rig, one.id)).toBe('live');
    expect(await stateOf(rig, two.id)).toBe('live');
    expect(await stateOf(rig, kept.id)).toBe('live');
    expect([...(await filesOf(rig, one.id)), ...(await filesOf(rig, two.id))]).toEqual(files);
    expect(await auditActions(rig.f, 'media.gc.run')).toHaveLength(before);
  });

  it('keeps a copy that the current revision references, whatever its mark says', async () => {
    const copy = await uploadCopy(rig);
    await articleWith(rig, [copy.id]);
    // Even a stale unreferenced mark cannot make a referenced copy eligible: the reference row guards.
    await markUnreferenced(rig, copy.id, 30 * DAY);
    expect(await countEligible(dbOf(rig), GRACE)).toEqual({ count: 0, bytes: 0 });
    expect(await collectNow(rig)).toMatchObject({ kind: 'collected', count: 0 });
    expect((await read(copy.id)).status).toBe(200);
    // (The mark was forced to prove the guard; restore the invariant the soundness check asserts.)
    await sql`update media set unreferenced_since = null where id = ${copy.id}`.execute(dbOf(rig));
  });

  it('keeps a copy that only an older revision references, readable and revertible', async () => {
    const copy = await uploadCopy(rig);
    const made = await articleWith(rig, [copy.id]);
    const first = made.section;
    // v2 no longer embeds the picture: the current text does not use it, history does.
    const edited = await editSection(rig, first, []);
    expect(edited.status, edited.text).toBe(200);
    const token = edited.json<any>().revision as string;
    const refs = await dbOf(rig).selectFrom('media_reference').select('media_id').execute();
    expect(refs.map((row) => row.media_id)).toEqual([copy.id]);

    await markUnreferenced(rig, copy.id, 30 * DAY); // a stale mark, to prove the guard
    expect(await collectNow(rig)).toMatchObject({ kind: 'collected', count: 0 });
    await sql`update media set unreferenced_since = null where id = ${copy.id}`.execute(dbOf(rig));
    expect((await read(copy.id)).status).toBe(200);
    expect((await read(copy.id, '?rendition=w320')).status).toBe(200);

    // The old revision is still renderable and can be brought back.
    const history = await rig.me.get(`/api/v1/revisions?entity_type=section&entity_id=${first.id}`);
    const oldest = history.json<{ items: { id: string }[] }>().items.at(-1);
    if (oldest === undefined) throw new Error('no revision history');
    const reverted = await rig.me.post(
      `/api/v1/revisions/${oldest.id}/revert`,
      { change_class: 'editorial' },
      ifMatch(token),
    );
    expect(reverted.status, reverted.text).toBe(200);
    expect(await countEligible(dbOf(rig), 0)).toEqual({ count: 0, bytes: 0 });
  });

  it('keeps a copy that only trashed content references until that content is purged, then waits out the grace period', async () => {
    const [only, shared] = [await uploadCopy(rig), await uploadCopy(rig, 720)];
    const target = await articleWith(rig, [only.id, shared.id], 'Doomed');
    await articleWith(rig, [shared.id], 'Survivor');
    const suite = { me: rig.me } as unknown as Suite;

    const trashed = await trashConfirmed(suite, `/api/v1/articles/${target.id}`, target.revision);
    expect(trashed.status, trashed.text).toBe(200);
    const token = trashed.json<{ revision: string }>().revision;
    for (const copy of [only, shared]) await markUnreferenced(rig, copy.id, 30 * DAY);
    // In the trash the references are retained history: nothing is eligible.
    expect(await collectNow(rig)).toMatchObject({ kind: 'collected', count: 0 });
    for (const copy of [only, shared]) {
      await sql`update media set unreferenced_since = null where id = ${copy.id}`.execute(
        dbOf(rig),
      );
      expect((await read(copy.id)).status).toBe(200);
    }

    // The purge withdraws what nothing else references; the shared copy stays live.
    const purged = await purgeIt(suite, target.id, token);
    expect(purged.status, purged.text).toBe(200);
    expect(await stateOf(rig, only.id)).toBe('withdrawn');
    expect(await stateOf(rig, shared.id)).toBe('live');
    rig.f.problem(await read(only.id), 404, 'not_found');
    expect((await read(shared.id)).status).toBe(200);

    // No expedite: inside the grace period the bytes stay, however often the owner runs it.
    await ageWithdrawn(rig, only.id, GRACE - 3600);
    expect(await collectNow(rig)).toMatchObject({ kind: 'collected', count: 0 });
    expect(await filesOf(rig, only.id)).toHaveLength(3);

    await ageWithdrawn(rig, only.id, GRACE + 60);
    expect(await collectNow(rig)).toMatchObject({ kind: 'collected', count: 1, bytes: only.bytes });
    expect(await filesOf(rig, only.id)).toEqual([]);
    expect(await stateOf(rig, only.id)).toBeUndefined();
    expect(await filesOf(rig, shared.id)).toHaveLength(3);
    expect((await read(shared.id)).status).toBe(200);
  });

  it('a reference added during the grace period clears the clock: the copy outlives the original deadline', async () => {
    const copy = await uploadCopy(rig);
    await markUnreferenced(rig, copy.id, GRACE - 3600); // an hour before it would be eligible
    const made = await articleWith(rig, [copy.id]);
    expect(
      (
        await dbOf(rig)
          .selectFrom('media')
          .select('unreferenced_since')
          .where('id', '=', copy.id)
          .executeTakeFirstOrThrow()
      ).unreferenced_since,
    ).toBeNull();
    // Time passes beyond the original deadline, and the current text drops the picture.
    await sql`update media set published_at = clock_timestamp() - interval '40 days'
      where id = ${copy.id}`.execute(dbOf(rig));
    expect((await editSection(rig, made.section, [])).status).toBe(200);
    expect(await collectNow(rig)).toMatchObject({ kind: 'collected', count: 0 });
    expect((await read(copy.id)).status).toBe(200);
  });

  it('a reference that commits after the copy became eligible but before the run protects it', async () => {
    const copy = await uploadCopy(rig);
    await markUnreferenced(rig, copy.id, GRACE + DAY);
    expect(await countEligible(dbOf(rig), GRACE)).toMatchObject({ count: 1 });
    await articleWith(rig, [copy.id]);
    expect(await countEligible(dbOf(rig), GRACE)).toEqual({ count: 0, bytes: 0 });
    expect(await collectNow(rig)).toMatchObject({ kind: 'collected', count: 0 });
    expect(await filesOf(rig, copy.id)).toHaveLength(3);
  });

  it('collects only the old copy when a newer upload has identical bytes (no adoption, no restarted clock)', async () => {
    const old = await uploadCopy(rig);
    const newer = await uploadCopy(rig); // the same 700x500 picture: identical bytes, its own ID
    expect(newer.id).not.toBe(old.id);
    expect(newer.hash).toBe(old.hash);
    await markUnreferenced(rig, old.id, GRACE + DAY);

    expect(await collectNow(rig)).toMatchObject({ kind: 'collected', count: 1, bytes: old.bytes });
    expect(await filesOf(rig, old.id)).toEqual([]);
    expect(await filesOf(rig, newer.id)).toHaveLength(3);
    expect((await read(newer.id)).status).toBe(200);
    rig.f.problem(await read(old.id), 404, 'not_found');
  });

  it('collects copies in batches and leaves foreign files on the volume alone', async () => {
    const copies = [];
    for (let n = 0; n < 5; n += 1) copies.push(await uploadCopy(rig, 700 + n));
    for (const copy of copies) await markUnreferenced(rig, copy.id, GRACE + DAY);
    const foreign = [
      `${rig.f.harness.mediaDir}/incoming/notes.txt`,
      `${rig.f.harness.mediaDir}/objects/ab/README`,
    ];
    for (const path of foreign) {
      await mkdir(dirname(path), { recursive: true });
      await writeFile(path, 'not ours');
    }

    const result = await collectNow(rig, { batchSize: 2 });
    expect(result).toMatchObject({
      kind: 'collected',
      count: 5,
      bytes: copies.reduce((sum, copy) => sum + copy.bytes, 0),
    });
    expect(await dbOf(rig).selectFrom('media').select('id').execute()).toEqual([]);
    expect(await leaks(rig)).toEqual([
      'leaked file incoming/notes.txt',
      'leaked file objects/ab/README',
    ]);
  });

  it('finishes a copy whose file is already gone: a missing file is success', async () => {
    const copy = await uploadCopy(rig);
    await rm(`${rig.f.harness.mediaDir}/${copy.files[0] ?? ''}`);
    await markUnreferenced(rig, copy.id, GRACE + DAY);
    expect(await collectNow(rig)).toMatchObject({ kind: 'collected', count: 1, failed: 0 });
    await nothingLeft(rig.f);
  });
});

describe('references racing the collection (deterministic barriers)', () => {
  it('a save after the claim fails as retired and writes nothing; the claimed copy never becomes live again', async () => {
    const copy = await uploadCopy(rig);
    const made = await articleWith(rig, []);
    await markUnreferenced(rig, copy.id, GRACE + DAY);
    let seen: any;
    const result = await collectNow(rig, {
      hooks: {
        afterClaim: async (claim) => {
          // The row is claimed and its files are still on the volume: the reader and the writer
          // both meet a copy that is gone for them.
          expect(await stateOf(rig, claim.id)).toBe('retiring');
          expect(await filesOf(rig, claim.id)).toHaveLength(3);
          rig.f.problem(await read(claim.id), 404, 'not_found');
          const saved = await editSection(rig, made.section, [claim.id]);
          const problem = rig.f.problem(saved, 409, 'attachment_unavailable') as any;
          seen = problem.attachments;
        },
      },
    });
    expect(result).toMatchObject({ kind: 'collected', count: 1 });
    expect(seen).toEqual([{ id: copy.id, reason: 'retired' }]);
    // Nothing of the failed save exists: no reference, no new revision, the section is unchanged.
    expect(await dbOf(rig).selectFrom('media_reference').select('media_id').execute()).toEqual([]);
    expect((await section(made.id)).revision).toBe(made.section.revision);
    await nothingLeft(rig.f);
  });

  it('a save that commits before the claim protects the copy: the collector finds nothing eligible', async () => {
    const copy = await uploadCopy(rig);
    await markUnreferenced(rig, copy.id, GRACE + DAY);
    const made = await articleWith(rig, [copy.id]);
    expect(await stateOf(rig, copy.id)).toBe('live');
    expect(await collectNow(rig, { hooks: { afterClaim: crash } })).toMatchObject({
      kind: 'collected',
      count: 0,
    });
    expect((await read(copy.id)).status).toBe(200);
    expect((await section(made.id)).revision).toBe(made.section.revision);
  });

  it('a writer that holds the media row lock is not raced: the claim skips the row, and the reference then protects it', async () => {
    const copy = await uploadCopy(rig);
    const made = await articleWith(rig, []);
    await markUnreferenced(rig, copy.id, GRACE + DAY);
    const revision = await dbOf(rig)
      .selectFrom('revision')
      .select('id')
      .where('entity_id', '=', made.section.id)
      .executeTakeFirstOrThrow();

    // The saving transaction of §6.1, paused after it took the row lock and before it commits.
    const locked = gate();
    const finish = gate();
    const writer = dbOf(rig)
      .transaction()
      .execute(async (trx) => {
        await sql`select id from media where id = ${copy.id} for update`.execute(trx);
        await locked.hold();
        await sql`update media set unreferenced_since = null where id = ${copy.id}`.execute(trx);
        await trx
          .insertInto('media_reference')
          .values({
            media_id: copy.id,
            owner_type: 'section',
            owner_id: made.section.id,
            revision_id: revision.id,
          })
          .execute();
        await finish.hold();
      });
    await locked.entered;
    // The collector runs to completion while the writer holds the row: it skips it, never waits.
    expect(await collectNow(rig)).toMatchObject({ kind: 'collected', count: 0 });
    expect(await stateOf(rig, copy.id)).toBe('live');
    locked.release();
    await finish.entered;
    expect(await collectNow(rig)).toMatchObject({ kind: 'collected', count: 0 });
    finish.release();
    await writer;

    expect(await countEligible(dbOf(rig), GRACE)).toEqual({ count: 0, bytes: 0 });
    expect(await collectNow(rig)).toMatchObject({ kind: 'collected', count: 0 });
    expect((await read(copy.id)).status).toBe(200);
  });

  it('a real save that waits behind another transaction on the row: the collector skips, the save then succeeds and protects the copy', async () => {
    const copy = await uploadCopy(rig);
    const made = await articleWith(rig, []);
    await markUnreferenced(rig, copy.id, GRACE + DAY);

    const locked = gate();
    const holder = dbOf(rig)
      .transaction()
      .execute(async (trx) => {
        await sql`select id from media where id = ${copy.id} for update`.execute(trx);
        await locked.hold();
      });
    await locked.entered;
    const save = editSection(rig, made.section, [copy.id]); // blocks on the row lock
    expect(await collectNow(rig)).toMatchObject({ kind: 'collected', count: 0 });
    locked.release();
    await holder;
    const saved = await save;
    expect(saved.status, saved.text).toBe(200);
    expect(await collectNow(rig)).toMatchObject({ kind: 'collected', count: 0 });
    expect(await filesOf(rig, copy.id)).toHaveLength(3);
    expect((await read(copy.id)).status).toBe(200);
  });
});

describe('stale cleanup racing recovery, re-upload and delete/re-upload (deterministic barriers)', () => {
  it('a stale collector that lost its lease repeats the unlink of its own copy only: the newer identical upload keeps its bytes', async () => {
    const old = await uploadCopy(rig);
    await markUnreferenced(rig, old.id, GRACE + DAY);
    let newer: Awaited<ReturnType<typeof uploadCopy>> | undefined;

    const result = await collectNow(rig, {
      hooks: {
        afterClaim: async (claim) => {
          // The collector pauses; its lease runs out; recovery re-claims with a new token and
          // finishes the copy; an upload of identical bytes publishes a new copy.
          await expireLease(rig, claim.id);
          expect(await recoverNow(rig)).toMatchObject({ count: 1 });
          expect(await stateOf(rig, claim.id)).toBeUndefined();
          expect(await filesOf(rig, claim.id)).toEqual([]);
          newer = await uploadCopy(rig);
          expect(newer.hash).toBe(old.hash);
          expect(newer.id).not.toBe(claim.id);
        },
      },
    });
    // The stale collector resumed: its unlink was a repeat of its own ID's (missing) files and
    // its row delete found no row with its token, so it counts nothing.
    expect(result).toMatchObject({ kind: 'collected', count: 0, failed: 0 });
    if (newer === undefined) throw new Error('the barrier did not run');
    expect(await stateOf(rig, newer.id)).toBe('live');
    expect(await filesOf(rig, newer.id)).toEqual(newer.files);
    expect((await read(newer.id)).status).toBe(200);
    expect((await read(newer.id, '?rendition=w640')).status).toBe(200);
    // No audit entry claims a removal the stale collector did not make.
    expect(await leaks(rig)).toEqual([]);
  });

  it('a stale collector cannot delete a row that recovery re-claimed with a new token', async () => {
    const copy = await uploadCopy(rig);
    await markUnreferenced(rig, copy.id, GRACE + DAY);
    let tokenAtRecovery: string | null = null;
    const result = await collectNow(rig, {
      hooks: {
        afterClaim: async (claim) => {
          await expireLease(rig, claim.id);
          // A re-claim that does not finish (its files are not touched here): only the token changes.
          await sql`update media set claim_token = gen_random_uuid(),
            claim_expires_at = clock_timestamp() + interval '10 minutes' where id = ${claim.id}`.execute(
            dbOf(rig),
          );
          tokenAtRecovery = (
            await dbOf(rig)
              .selectFrom('media')
              .select('claim_token')
              .where('id', '=', claim.id)
              .executeTakeFirstOrThrow()
          ).claim_token;
        },
      },
    });
    expect(result).toMatchObject({ kind: 'collected', count: 0 });
    // The row survives under the new claimant's token; the new claimant's lease is respected.
    const row = await dbOf(rig)
      .selectFrom('media')
      .select(['state', 'claim_token'])
      .where('id', '=', copy.id)
      .executeTakeFirstOrThrow();
    expect(row).toEqual({ state: 'retiring', claim_token: tokenAtRecovery });
    expect(await recoverNow(rig)).toMatchObject({ count: 0 });
    await sql`update media set claim_expires_at = clock_timestamp() - interval '1 second'
      where id = ${copy.id}`.execute(dbOf(rig));
    expect(await recoverNow(rig)).toMatchObject({ count: 1 });
    await nothingLeft(rig.f);
  });

  it('delete then re-upload: the withdrawn copy is collected alone while a re-upload of identical bytes publishes a new copy during the claim', async () => {
    const copy = await uploadCopy(rig);
    const made = await articleWith(rig, [copy.id], 'Deleted');
    const suite = { me: rig.me } as unknown as Suite;
    const trashed = await trashConfirmed(suite, `/api/v1/articles/${made.id}`, made.revision);
    expect(trashed.status, trashed.text).toBe(200);
    expect(
      (await purgeIt(suite, made.id, trashed.json<{ revision: string }>().revision)).status,
    ).toBe(200);
    expect(await stateOf(rig, copy.id)).toBe('withdrawn');
    await ageWithdrawn(rig, copy.id, GRACE + 60);

    let reuploaded: Awaited<ReturnType<typeof uploadCopy>> | undefined;
    const result = await collectNow(rig, {
      hooks: {
        afterClaim: async (claim) => {
          reuploaded = await uploadCopy(rig); // identical bytes of the purged picture
          expect(reuploaded.id).not.toBe(claim.id);
          expect(reuploaded.files.every((name) => !name.includes(claim.id))).toBe(true);
          // The re-upload is usable at once, before the old copy's files are gone.
          const again = await articleWith(rig, [reuploaded.id], 'Again');
          expect(again.id).toBeDefined();
        },
      },
    });
    expect(result).toMatchObject({ kind: 'collected', count: 1, bytes: copy.bytes });
    if (reuploaded === undefined) throw new Error('the barrier did not run');
    expect(await filesOf(rig, copy.id)).toEqual([]);
    expect(await filesOf(rig, reuploaded.id)).toEqual(reuploaded.files);
    expect((await read(reuploaded.id)).status).toBe(200);
    rig.f.problem(await read(copy.id), 404, 'not_found');
  });

  it('an upload that is ready to publish is unaffected by the claim of an older copy of identical bytes', async () => {
    const old = await uploadCopy(rig);
    await markUnreferenced(rig, old.id, GRACE + DAY);
    const atPublish = gate();
    held.hooks = { beforePublish: () => atPublish.hold() };

    const uploading = rig.f.upload('image/png', await png(700, 500));
    await atPublish.entered; // the files are in place; publication has not happened
    held.hooks = {};
    expect(await collectNow(rig)).toMatchObject({ kind: 'collected', count: 1, bytes: old.bytes });
    atPublish.release();
    const response = await uploading;
    expect(response.status, response.text).toBe(201);
    const id = (response.json<any>() as { id: string }).id;

    expect(id).not.toBe(old.id);
    expect(await stateOf(rig, id)).toBe('live');
    expect(await filesOf(rig, id)).toHaveLength(3);
    expect(await filesOf(rig, old.id)).toEqual([]);
    expect((await read(id)).status).toBe(200);
  });

  it('a claimed copy is gone for readers and writers at once: it never serves bytes through any path', async () => {
    const copy = await uploadCopy(rig);
    await markUnreferenced(rig, copy.id, GRACE + DAY);
    const seen: number[] = [];
    await collectNow(rig, {
      hooks: {
        afterClaim: async (claim) => {
          for (const query of ['', '?rendition=w320', '?rendition=w640']) {
            seen.push((await read(claim.id, query)).status);
          }
        },
        afterUnlink: async (claim) => {
          seen.push((await read(claim.id)).status);
        },
      },
    });
    expect(seen).toEqual([404, 404, 404, 404]);
  });
});

describe('interrupted collection and recovery', () => {
  it('a crash right after the claim: the row is retiring and unserved, recovery waits for the lease and then finishes it', async () => {
    const copy = await uploadCopy(rig);
    await markUnreferenced(rig, copy.id, GRACE + DAY);
    await expect(collectNow(rig, { hooks: { afterClaim: crash } })).rejects.toBeInstanceOf(Crash);

    expect(await stateOf(rig, copy.id)).toBe('retiring');
    expect(await filesOf(rig, copy.id)).toHaveLength(3);
    rig.f.problem(await read(copy.id), 404, 'not_found');
    // The lease still runs: recovery must not take the copy from a collector that may be alive.
    expect(await recoverNow(rig)).toMatchObject({ count: 0 });
    expect(await filesOf(rig, copy.id)).toHaveLength(3);
    // A second collection does not touch it either: a retiring copy is not eligible.
    expect(await collectNow(rig)).toMatchObject({ kind: 'collected', count: 0 });

    await expireLease(rig, copy.id);
    expect(await recoverNow(rig)).toMatchObject({ count: 1, bytes: copy.bytes });
    await nothingLeft(rig.f);
    expect(await leaks(rig)).toEqual([]);
  });

  it('a crash after the unlink and before the row delete: recovery deletes the row idempotently', async () => {
    const copy = await uploadCopy(rig);
    await markUnreferenced(rig, copy.id, GRACE + DAY);
    await expect(collectNow(rig, { hooks: { afterUnlink: crash } })).rejects.toBeInstanceOf(Crash);
    expect(await filesOf(rig, copy.id)).toEqual([]);
    expect(await stateOf(rig, copy.id)).toBe('retiring');
    // No audit entry for a collection that never finished its count.
    await expireLease(rig, copy.id);
    expect(await recoverNow(rig)).toMatchObject({ count: 1 });
    await nothingLeft(rig.f);
  });

  it('a crash in the middle of the unlinks of one copy: recovery removes what is left, and only that copy', async () => {
    const [victim, bystander] = [await uploadCopy(rig), await uploadCopy(rig, 720)];
    await markUnreferenced(rig, victim.id, GRACE + DAY);
    // Simulate a collector that died after removing some of the files of the copy.
    await expect(
      collectNow(rig, {
        hooks: {
          afterClaim: async (claim) => {
            const files = mediaFiles(rig.f.harness.mediaDir);
            await rm(files.objectRendition(claim.id, claim.contentHash ?? '', 320));
            crash();
          },
        },
      }),
    ).rejects.toBeInstanceOf(Crash);
    await expireLease(rig, victim.id);
    expect(await recoverNow(rig)).toMatchObject({ count: 1 });
    expect(await filesOf(rig, victim.id)).toEqual([]);
    expect(await filesOf(rig, bystander.id)).toEqual(bystander.files);
    expect((await read(bystander.id)).status).toBe(200);
  });

  it('a file that cannot be removed leaves the claim to recovery and does not stop the run', async () => {
    const [stuck, fine] = [await uploadCopy(rig), await uploadCopy(rig, 720)];
    for (const copy of [stuck, fine]) await markUnreferenced(rig, copy.id, GRACE + DAY);
    // The original of one copy is replaced by a directory, which unlink(2) refuses.
    const original = `${rig.f.harness.mediaDir}/${stuck.files.find((name) => !name.includes('.r')) ?? ''}`;
    await rm(original);
    await mkdir(`${original}/inside`, { recursive: true });

    const result = await collectNow(rig);
    expect(result).toMatchObject({ kind: 'collected', count: 1, failed: 1, bytes: fine.bytes });
    expect(await stateOf(rig, stuck.id)).toBe('retiring');
    expect(await stateOf(rig, fine.id)).toBeUndefined();
    // Recovery cannot finish it either while the obstacle stays: the row is kept, and the pass
    // reports the failure instead of throwing, so it cannot starve the copies behind it.
    await expireLease(rig, stuck.id);
    expect(await recoverNow(rig)).toMatchObject({ count: 0, failed: 1 });
    expect(await stateOf(rig, stuck.id)).toBe('retiring');
    // Once the obstacle is removed the next recovery run finishes the copy.
    await rm(original, { recursive: true });
    await sql`update media set claim_expires_at = clock_timestamp() - interval '1 second'
      where id = ${stuck.id}`.execute(dbOf(rig));
    expect(await recoverNow(rig)).toMatchObject({ count: 1 });
    await nothingLeft(rig.f);
  });

  it('a withdrawn copy interrupted mid-collection is finished by recovery as well', async () => {
    const copy = await uploadCopy(rig);
    await sql`update media set state = 'withdrawn', withdrawn_at = clock_timestamp() - make_interval(secs => ${GRACE + 60}),
      unreferenced_since = null where id = ${copy.id}`.execute(dbOf(rig));
    await expect(collectNow(rig, { hooks: { afterClaim: crash } })).rejects.toBeInstanceOf(Crash);
    await expireLease(rig, copy.id);
    expect(await recoverNow(rig)).toMatchObject({ count: 1 });
    await nothingLeft(rig.f);
  });
});

describe('the backup-capture lock (§6.2 skip rule, §6.4)', () => {
  const capture = async (): Promise<pg.Client> => {
    const client = new pg.Client({ connectionString: rig.f.harness.db.url });
    await client.connect();
    return client;
  };

  it('claims nothing while a backup capture holds the lock and reports backup_running; a dry run still reports', async () => {
    const copy = await uploadCopy(rig);
    await markUnreferenced(rig, copy.id, GRACE + DAY);
    const client = await capture();
    try {
      await client.query('select pg_advisory_lock($1)', [MEDIA_CAPTURE_LOCK_KEY]);
      expect(await collectNow(rig)).toEqual({ kind: 'skipped', reason: 'backup_running' });
      expect(await stateOf(rig, copy.id)).toBe('live');
      expect(await filesOf(rig, copy.id)).toHaveLength(3);
      expect(await collectNow(rig, { dryRun: true })).toMatchObject({ kind: 'dry_run', count: 1 });
      expect(
        await claimEligible(dbOf(rig), { graceSeconds: GRACE, leaseSeconds: 60, limit: 10 }),
      ).toEqual({
        kind: 'backup_running',
      });
    } finally {
      await client.query('select pg_advisory_unlock($1)', [MEDIA_CAPTURE_LOCK_KEY]);
      await client.end();
    }
    expect(await collectNow(rig)).toMatchObject({ kind: 'collected', count: 1 });
  });

  it('concurrent collections do not exclude one another: the claim takes the capture lock shared', async () => {
    const copies = [
      await uploadCopy(rig),
      await uploadCopy(rig, 720),
      await uploadCopy(rig, 740),
      await uploadCopy(rig, 760),
    ];
    for (const copy of copies) await markUnreferenced(rig, copy.id, GRACE + DAY);
    // Another collection is in its claim phase: it holds the capture lock shared.
    const other = await capture();
    try {
      await other.query('select pg_advisory_lock_shared($1)', [MEDIA_CAPTURE_LOCK_KEY]);
      const result = await collectNow(rig);
      expect(result).toMatchObject({ kind: 'collected', count: 4, failed: 0 });
      expect((result as { stoppedByBackup?: boolean }).stoppedByBackup).not.toBe(true);
    } finally {
      await other.query('select pg_advisory_unlock_shared($1)', [MEDIA_CAPTURE_LOCK_KEY]);
      await other.end();
    }
    await nothingLeft(rig.f);
  });

  it('overlapping collections never report a backup and collect every copy exactly once', async () => {
    const copies: Awaited<ReturnType<typeof uploadCopy>>[] = [];
    for (let index = 0; index < 6; index += 1) copies.push(await uploadCopy(rig, 700 + 20 * index));
    for (const copy of copies) await markUnreferenced(rig, copy.id, GRACE + DAY);
    const runs = await Promise.all([0, 1, 2].map(() => collectNow(rig, { batchSize: 1 })));
    for (const result of runs) {
      expect(result.kind).toBe('collected');
      expect((result as { stoppedByBackup?: boolean }).stoppedByBackup).not.toBe(true);
    }
    const total = runs.reduce(
      (sum, result) => sum + (result.kind === 'collected' ? result.count : 0),
      0,
    );
    expect(total).toBe(6);
    await nothingLeft(rig.f);
  });

  it('stops claiming when a capture begins between batches and reports it', async () => {
    const copies = [await uploadCopy(rig), await uploadCopy(rig, 720), await uploadCopy(rig, 740)];
    for (const copy of copies) await markUnreferenced(rig, copy.id, GRACE + DAY);
    const client = await capture();
    try {
      let acquired = false;
      const result = await collectNow(rig, {
        batchSize: 1,
        hooks: {
          afterClaim: async () => {
            if (acquired) return;
            acquired = true;
            await client.query('select pg_advisory_lock($1)', [MEDIA_CAPTURE_LOCK_KEY]);
          },
        },
      });
      expect(result).toMatchObject({ kind: 'collected', count: 1, stoppedByBackup: true });
      const states = await Promise.all(copies.map((copy) => stateOf(rig, copy.id)));
      expect(states.filter((state) => state === 'live')).toHaveLength(2);
    } finally {
      await client.query('select pg_advisory_unlock($1)', [MEDIA_CAPTURE_LOCK_KEY]);
      await client.end();
    }
    expect(await collectNow(rig)).toMatchObject({ kind: 'collected', count: 2 });
  });
});

describe('no published record loses its bytes', () => {
  it('after a mixed collection, every copy that is still live has all its files and every other copy is gone', async () => {
    const [referenced, history, trashedOnly, shared, fresh, orphan] = [
      await uploadCopy(rig, 700),
      await uploadCopy(rig, 710),
      await uploadCopy(rig, 720),
      await uploadCopy(rig, 730),
      await uploadCopy(rig, 740),
      await uploadCopy(rig, 750),
    ] as const;
    const a = await articleWith(rig, [referenced.id, history.id, shared.id], 'Live');
    expect((await editSection(rig, a.section, [referenced.id, shared.id])).status).toBe(200);
    const b = await articleWith(rig, [trashedOnly.id, shared.id], 'Trashed');
    const suite = { me: rig.me } as unknown as Suite;
    expect((await trashConfirmed(suite, `/api/v1/articles/${b.id}`, b.revision)).status).toBe(200);
    // `fresh` stays young; `orphan` is old and unreferenced.
    await markUnreferenced(rig, orphan.id, GRACE + 3 * DAY);

    expect(await collectNow(rig)).toMatchObject({
      kind: 'collected',
      count: 1,
      bytes: orphan.bytes,
    });
    for (const survivor of [referenced, history, trashedOnly, shared, fresh]) {
      expect(await stateOf(rig, survivor.id), survivor.id).toBe('live');
      expect(await filesOf(rig, survivor.id)).toEqual(survivor.files);
      expect((await read(survivor.id)).status).toBe(200);
    }
    expect(await stateOf(rig, orphan.id)).toBeUndefined();
    expect(await filesOf(rig, orphan.id)).toEqual([]);
    expect(await leaks(rig)).toEqual([]);
  });
});
