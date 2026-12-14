import { mkdir, readdir, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';

import { sql } from 'kysely';
import { expect } from 'vitest';

import { collectMedia, type CollectOptions, type CollectResult } from '../media/collect.ts';
import { sweepAbandoned } from '../media/lifecycle.ts';
import { defaultMediaPolicy, type MediaPolicy } from '../media/policy.ts';
import { mediaFiles } from '../media/store.ts';
import { png } from './media-fixtures.ts';
import {
  type Descriptor,
  type Fixture,
  fixture,
  type FixtureOptions,
  listFiles,
} from './media-support.ts';
import { asOwner, insertFolder } from './knowledge-support.ts';

/**
 * Support of the collection and recovery tests (card v0.2-13): real uploads (so every copy has its
 * real files), real knowledge writes (so references are the ones a save creates), time travel by
 * moving the database marks that the grace period is measured from, and the one check that every
 * test ends with: no published record has lost its bytes.
 */

export const DAY = 86_400;

export interface Rig {
  readonly f: Fixture;
  readonly me: ReturnType<typeof asOwner>;
  readonly folder: string;
  readonly policy: MediaPolicy;
}

export async function startRig(options: FixtureOptions = {}): Promise<Rig> {
  const f = await fixture(options);
  const folder = await insertFolder(f.harness.handle.db, { name: 'Collection' });
  return { f, me: asOwner(f.harness, f.owner), folder, policy: defaultMediaPolicy() };
}

export const dbOf = (rig: Rig) => rig.f.harness.handle.db;

export interface Copy {
  readonly id: string;
  readonly hash: string;
  readonly bytes: number;
  /** Paths below the volume that belong to this copy (the original and its renditions). */
  readonly files: readonly string[];
}

/** Publishes a copy through the real upload operation: 3 files (original, 320 and 640 renditions). */
export async function uploadCopy(rig: Rig, width = 700, height = 500): Promise<Copy> {
  const response = await rig.f.upload('image/png', await png(width, height));
  expect(response.status, response.text).toBe(201);
  const { id } = response.json<Descriptor>();
  const row = await dbOf(rig)
    .selectFrom('media')
    .select(['content_hash', 'byte_size', 'renditions'])
    .where('id', '=', id)
    .executeTakeFirstOrThrow();
  const bytes =
    Number(row.byte_size) + row.renditions.reduce((sum, entry) => sum + entry.byte_size, 0);
  return { id, hash: String(row.content_hash), bytes, files: await filesOf(rig, id) };
}

export async function filesOf(rig: Rig, id: string): Promise<string[]> {
  return (await listFiles(rig.f.harness.mediaDir)).filter((name) => name.includes(id));
}

export const stateOf = async (rig: Rig, id: string) =>
  (
    await dbOf(rig)
      .selectFrom('media')
      .select(['state', 'unreferenced_since', 'withdrawn_at', 'claim_expires_at'])
      .where('id', '=', id)
      .executeTakeFirst()
  )?.state;

/** The unreferenced mark moves back in time by `seconds`: the copy "has been unreferenced" that long. */
export async function markUnreferenced(rig: Rig, id: string, seconds: number): Promise<void> {
  await sql`update media set unreferenced_since = clock_timestamp() - make_interval(secs => ${seconds})
    where id = ${id}`.execute(dbOf(rig));
}

export async function ageWithdrawn(rig: Rig, id: string, seconds: number): Promise<void> {
  await sql`update media set withdrawn_at = clock_timestamp() - make_interval(secs => ${seconds})
    where id = ${id} and state = 'withdrawn'`.execute(dbOf(rig));
}

/** The lease of a claim has run out. */
export async function expireLease(rig: Rig, id: string): Promise<void> {
  await sql`update media set claim_expires_at = clock_timestamp() - interval '1 second'
    where id = ${id} and state = 'retiring'`.execute(dbOf(rig));
}

export const collectNow = (rig: Rig, extra: Partial<CollectOptions> = {}): Promise<CollectResult> =>
  collectMedia(dbOf(rig), mediaFiles(rig.f.harness.mediaDir), {
    graceSeconds: rig.policy.collection.graceSeconds,
    leaseSeconds: rig.policy.timings.claimLeaseSeconds,
    renditionWidths: rig.policy.renditionWidths,
    dryRun: false,
    trigger: 'cli',
    now: () => rig.f.harness.now(),
    ...extra,
  });

/** The recovery pass that finishes an interrupted claim once its lease has ended (§5.2 item 1). */
export const recoverNow = (rig: Rig) =>
  sweepAbandoned(dbOf(rig), mediaFiles(rig.f.harness.mediaDir), {
    sweepMarginSeconds: rig.policy.timings.sweepMarginSeconds,
    leaseSeconds: rig.policy.timings.claimLeaseSeconds,
    renditionWidths: rig.policy.renditionWidths,
    now: () => rig.f.harness.now(),
  });

export const mediaDirective = (id: string): string => `::image{media=${id} alt="picture"}`;

export interface MadeArticle {
  readonly id: string;
  readonly section: { id: string; revision: string };
  readonly revision: string;
}

/** An article with one section whose body embeds the given copies. */
export async function articleWith(
  rig: Rig,
  ids: readonly string[],
  title = 'Collected',
): Promise<MadeArticle> {
  const source = `# Part\n\n${ids.map(mediaDirective).join('\n\n')}`;
  const response = await rig.me.post('/api/v1/articles', {
    title,
    language: 'en',
    home_folder_id: rig.folder,
    document: { source },
  });
  expect(response.status, response.text).toBe(201);
  const body = response.json<{
    id: string;
    revision: string;
    sections: { id: string; revision: string }[];
  }>();
  const section = body.sections[0];
  if (section === undefined) throw new Error('the article has no section');
  return { id: body.id, section, revision: body.revision };
}

export const ifMatch = (token: string): Record<string, string> => ({ 'if-match': `"${token}"` });

/** Edits the section body (a save: the new revision references what it embeds). */
export function editSection(
  rig: Rig,
  section: { id: string; revision: string },
  ids: readonly string[],
) {
  const body_source = ids.length === 0 ? 'No picture.' : ids.map(mediaDirective).join('\n\n');
  return rig.me.patch(
    `/api/v1/sections/${section.id}`,
    { body_source, change_class: 'editorial' },
    ifMatch(section.revision),
  );
}

/** Empties the media tables and the volume: every test starts with no copy and no file. */
export async function resetVolume(rig: Rig): Promise<void> {
  await sql`delete from media_reference`.execute(dbOf(rig));
  await sql`delete from media`.execute(dbOf(rig));
  const root = rig.f.harness.mediaDir;
  for (const entry of await entriesOf(root)) {
    await rm(join(root, entry), { recursive: true, force: true });
  }
  await mkdir(join(root, 'incoming'), { recursive: true });
  await mkdir(join(root, 'objects'), { recursive: true });
}

/**
 * The invariants of MEDIA_STORAGE.md §1 that hold at every moment: a published (`live`) record
 * always has the bytes of its original and of every recorded rendition at the recorded size (I1);
 * a reference names only a `live` copy and a referenced copy is not marked unreferenced (I5).
 * Returns the violations, so that a test asserts `[]`.
 */
export async function soundnessProblems(rig: Rig): Promise<string[]> {
  const problems: string[] = [];
  const files = mediaFiles(rig.f.harness.mediaDir);
  const rows = await dbOf(rig)
    .selectFrom('media')
    .select(['id', 'state', 'content_hash', 'byte_size', 'renditions', 'unreferenced_since'])
    .execute();
  const referenced = new Set(
    (await dbOf(rig).selectFrom('media_reference').select('media_id').execute()).map(
      (row) => row.media_id,
    ),
  );
  const sizeOf = async (path: string): Promise<number | undefined> => {
    try {
      return (await stat(path)).size;
    } catch {
      return undefined;
    }
  };
  for (const row of rows) {
    const isReferenced = referenced.has(row.id);
    if (isReferenced && row.state !== 'live') {
      problems.push(`${row.id}: referenced in state ${row.state}`);
    }
    if (isReferenced && row.unreferenced_since !== null) {
      problems.push(`${row.id}: referenced but marked unreferenced`);
    }
    if (row.state !== 'live' || row.content_hash === null) continue;
    if ((await sizeOf(files.object(row.id, row.content_hash))) !== Number(row.byte_size)) {
      problems.push(`${row.id}: live record without its original`);
    }
    for (const entry of row.renditions) {
      const width = Number(entry.rendition.replace(/^w/u, ''));
      if (
        (await sizeOf(files.objectRendition(row.id, row.content_hash, width))) !== entry.byte_size
      ) {
        problems.push(`${row.id}: live record without its rendition ${entry.rendition}`);
      }
    }
  }
  return problems;
}

/**
 * At rest after recovery (§1 I7): every file on the volume belongs to a `live` or `withdrawn`
 * copy; no `pending` or `retiring` row remains.
 */
export async function leaks(rig: Rig): Promise<string[]> {
  const rows = await dbOf(rig).selectFrom('media').select(['id', 'state']).execute();
  const found: string[] = rows
    .filter((row) => row.state === 'pending' || row.state === 'retiring')
    .map((row) => `${row.id}: stuck in ${row.state}`);
  const owned = new Set(
    rows.filter((row) => row.state === 'live' || row.state === 'withdrawn').map((row) => row.id),
  );
  for (const name of await listFiles(rig.f.harness.mediaDir)) {
    const id = /[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}/u.exec(
      name,
    )?.[0];
    if (id === undefined || !owned.has(id)) found.push(`leaked file ${name}`);
  }
  return found;
}

/** Waits at a barrier until the test releases it; `entered` resolves when the holder arrived. */
export function gate(): { entered: Promise<void>; hold: () => Promise<void>; release: () => void } {
  let arrive!: () => void;
  let open!: () => void;
  const entered = new Promise<void>((resolve) => {
    arrive = resolve;
  });
  const released = new Promise<void>((resolve) => {
    open = resolve;
  });
  return {
    entered,
    hold: async () => {
      arrive();
      await released;
    },
    release: open,
  };
}

/** Names of the entries of a directory, or `[]` when it does not exist. */
export async function entriesOf(path: string): Promise<string[]> {
  try {
    return await readdir(path);
  } catch {
    return [];
  }
}
