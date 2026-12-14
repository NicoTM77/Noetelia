/* eslint-disable @typescript-eslint/no-explicit-any -- parsed JSON response bodies are read untyped */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  ageWithdrawn,
  articleWith,
  collectNow,
  DAY,
  dbOf,
  editSection,
  expireLease,
  filesOf,
  leaks,
  markUnreferenced,
  recoverNow,
  resetVolume,
  soundnessProblems,
  startRig,
  uploadCopy,
  type Copy,
  type MadeArticle,
  type Rig,
} from '../test/collect-support.ts';
import type { Suite } from '../test/organization-support.ts';
import { purgeIt, restoreIt, trashConfirmed } from '../test/trash-support.ts';

/**
 * A seeded random walk over everything that touches a copy's lifetime: uploads (identical bytes and
 * different ones), saves that add and drop references, trash, restore, purge, the passage of the
 * grace period, collections that sometimes die right after a claim, and recovery. After **every**
 * step the invariant of the card holds: no published (`live`) record has lost its original or a
 * rendition, no reference names a copy that is not live, and every referenced copy is still served.
 * At the end, once leases have lapsed and recovery has run, nothing is left behind. The seeds are
 * fixed, so a failure names the seed and the step and replays exactly.
 */

const GRACE = 604_800;

class Crash extends Error {}

/** A small deterministic generator (mulberry32). */
function generator(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

interface Tracked extends MadeArticle {
  state: 'live' | 'trashed' | 'purged';
  trashToken: string;
  media: string[];
}

let rig: Rig;
beforeAll(async () => {
  rig = await startRig();
});
afterAll(async () => {
  await rig.f.harness.close();
});

const totals = {
  collected: 0,
  withdrawnCollected: 0,
  crashes: 0,
  purges: 0,
  restores: 0,
  refused: 0,
};

const suite = (): Suite => ({ me: rig.me }) as unknown as Suite;

describe.each([11, 2026, 90210])('random walk over the lifetime of copies, seed %i', (seed) => {
  it('never lets a published record lose its bytes', async () => {
    await resetVolume(rig);
    const next = generator(seed);
    const pick = <T>(items: readonly T[]): T | undefined =>
      items.length === 0 ? undefined : items[Math.floor(next() * items.length)];
    const copies: Copy[] = [];
    const articles: Tracked[] = [];
    const log: string[] = [];
    const stats = {
      collected: 0,
      withdrawnCollected: 0,
      crashes: 0,
      purges: 0,
      restores: 0,
      refused: 0,
    };

    const liveCopies = async (): Promise<Copy[]> => {
      const rows = await dbOf(rig)
        .selectFrom('media')
        .select(['id', 'state'])
        .where('state', '=', 'live')
        .execute();
      const live = new Set(rows.map((row) => row.id));
      return copies.filter((copy) => live.has(copy.id));
    };

    /** Copies that are no longer live: withdrawn, claimed, or already removed. */
    const goneCopies = async (): Promise<Copy[]> => {
      const live = new Set((await liveCopies()).map((copy) => copy.id));
      return copies.filter((copy) => !live.has(copy.id));
    };

    const check = async (step: number, what: string): Promise<void> => {
      log.push(what);
      const where = `seed ${String(seed)}, step ${String(step)} (${log.slice(-4).join(' > ')})`;
      expect(await soundnessProblems(rig), where).toEqual([]);
      // Everything a retained revision references is still served, original and rendition.
      const referenced = await dbOf(rig).selectFrom('media_reference').select('media_id').execute();
      for (const id of new Set(referenced.map((row) => row.media_id))) {
        expect((await rig.f.read(id)).status, `${where}: ${id}`).toBe(200);
        expect((await rig.f.read(id, '?rendition=w320')).status, `${where}: ${id} w320`).toBe(200);
      }
    };

    for (let step = 0; step < 90; step += 1) {
      const roll = next();
      if (roll < 0.2) {
        // Widths 700 and 710 give identical-bytes copies among distinct ones.
        const copy = await uploadCopy(rig, next() < 0.5 ? 700 : 700 + 10 * Math.floor(next() * 3));
        copies.push(copy);
        await check(step, 'upload');
      } else if (roll < 0.32) {
        const live = await liveCopies();
        const chosen = [pick(live), pick(live)].filter((copy): copy is Copy => copy !== undefined);
        const ids = [...new Set(chosen.map((copy) => copy.id))];
        if (ids.length > 0) {
          const made = await articleWith(rig, ids, `Walk ${String(step)}`);
          articles.push({ ...made, state: 'live', trashToken: '', media: ids });
        }
        await check(step, 'article');
      } else if (roll < 0.42) {
        const target = pick(articles.filter((article) => article.state === 'live'));
        if (target !== undefined) {
          // Sometimes the writer holds on to a copy that is no longer live (withdrawn, claimed or
          // already gone): the save must be refused and write nothing.
          const stale = next() < 0.35;
          const ids =
            next() < 0.4
              ? []
              : [pick(stale ? await goneCopies() : await liveCopies())?.id].filter(
                  (id): id is string => id !== undefined,
                );
          const current = await rig.me.get(`/api/v1/sections/${target.section.id}`);
          const token = current.json<{ revision: string }>().revision;
          const response = await editSection(rig, { id: target.section.id, revision: token }, ids);
          if (response.status === 200) target.media = ids;
          else {
            // `attachment_unavailable` for a copy that exists, `invalid_request` for one that is gone.
            expect([400, 409], response.text).toContain(response.status);
            expect(['attachment_unavailable', 'invalid_request']).toContain(
              response.json<{ code: string }>().code,
            );
            const after = await rig.me.get(`/api/v1/sections/${target.section.id}`);
            expect(after.json<{ revision: string }>().revision).toBe(token);
            stats.refused += 1;
          }
        }
        await check(step, 'edit');
      } else if (roll < 0.5) {
        const target = pick(articles.filter((article) => article.state === 'live'));
        if (target !== undefined) {
          const current = await rig.me.get(`/api/v1/articles/${target.id}`);
          const token = current.json<{ revision: string }>().revision;
          const trashed = await trashConfirmed(suite(), `/api/v1/articles/${target.id}`, token);
          expect(trashed.status, trashed.text).toBe(200);
          target.state = 'trashed';
          target.trashToken = trashed.json<{ revision: string }>().revision;
        }
        await check(step, 'trash');
      } else if (roll < 0.58) {
        const target = pick(articles.filter((article) => article.state === 'trashed'));
        if (target !== undefined) {
          const restored = await restoreIt(suite(), target.id, target.trashToken);
          expect(restored.status, restored.text).toBe(200);
          target.state = 'live';
          stats.restores += 1;
        }
        await check(step, 'restore');
      } else if (roll < 0.67) {
        const target = pick(articles.filter((article) => article.state === 'trashed'));
        if (target !== undefined) {
          const purged = await purgeIt(suite(), target.id, target.trashToken);
          expect(purged.status, purged.text).toBe(200);
          target.state = 'purged';
          stats.purges += 1;
        }
        await check(step, 'purge');
      } else if (roll < 0.8) {
        // The grace period passes for some copies: every unreferenced mark and every withdrawal moves.
        const rows = await dbOf(rig)
          .selectFrom('media')
          .select(['id', 'state', 'unreferenced_since'])
          .where('state', 'in', ['live', 'withdrawn'])
          .execute();
        for (const row of rows) {
          if (next() < 0.6) continue;
          if (row.state === 'withdrawn') await ageWithdrawn(rig, row.id, GRACE + DAY);
          else if (row.unreferenced_since !== null) {
            await markUnreferenced(rig, row.id, GRACE + DAY);
          }
        }
        await check(step, 'age');
      } else if (roll < 0.92) {
        const dies = next() < 0.3;
        let claimed = 0;
        const withdrawnBefore = await dbOf(rig)
          .selectFrom('media')
          .select('id')
          .where('state', '=', 'withdrawn')
          .execute();
        try {
          const result = await collectNow(rig, {
            batchSize: 1 + Math.floor(next() * 3),
            hooks: {
              afterClaim: () => {
                claimed += 1;
                if (dies && claimed === 1) throw new Crash('died after the claim');
              },
            },
          });
          expect(result.kind).toBe('collected');
          if (result.kind === 'collected') stats.collected += result.count;
        } catch (error) {
          if (!(error instanceof Crash)) throw error;
          stats.crashes += 1;
        }
        const withdrawnAfter = await dbOf(rig)
          .selectFrom('media')
          .select('id')
          .where('state', '=', 'withdrawn')
          .execute();
        stats.withdrawnCollected += Math.max(0, withdrawnBefore.length - withdrawnAfter.length);
        await check(step, dies ? 'collect (dies)' : 'collect');
      } else {
        const stuck = await dbOf(rig)
          .selectFrom('media')
          .select('id')
          .where('state', '=', 'retiring')
          .execute();
        for (const row of stuck) if (next() < 0.7) await expireLease(rig, row.id);
        await recoverNow(rig);
        await check(step, 'recover');
      }
    }

    // At rest: leases lapse, recovery finishes every claim, and nothing is left behind.
    const stuck = await dbOf(rig)
      .selectFrom('media')
      .select('id')
      .where('state', '=', 'retiring')
      .execute();
    for (const row of stuck) await expireLease(rig, row.id);
    await recoverNow(rig);
    await check(99, 'final recovery');
    expect(await leaks(rig), `seed ${String(seed)}`).toEqual([]);
    for (const [name, count] of Object.entries(stats)) {
      totals[name as keyof typeof totals] += count;
    }
    // Every copy that is gone had no retained reference: the survivors include every referenced one.
    const remaining = new Set(
      (await dbOf(rig).selectFrom('media').select('id').execute()).map((row) => row.id),
    );
    const referenced = await dbOf(rig).selectFrom('media_reference').select('media_id').execute();
    for (const row of referenced) expect(remaining.has(row.media_id)).toBe(true);
    for (const copy of copies) {
      if (!remaining.has(copy.id)) expect(await filesOf(rig, copy.id)).toEqual([]);
    }
  });
});

describe('the random walks', () => {
  it('are not vacuous: together they collected copies, collected withdrawn ones, died mid-run, purged, restored and had saves refused', () => {
    expect(totals.collected, JSON.stringify(totals)).toBeGreaterThan(0);
    expect(totals.withdrawnCollected, JSON.stringify(totals)).toBeGreaterThan(0);
    expect(totals.crashes, JSON.stringify(totals)).toBeGreaterThan(0);
    expect(totals.purges, JSON.stringify(totals)).toBeGreaterThan(0);
    expect(totals.restores, JSON.stringify(totals)).toBeGreaterThan(0);
    expect(totals.refused, JSON.stringify(totals)).toBeGreaterThan(0);
  });
});
