import { sql, type Transaction } from 'kysely';

import { appendAudit } from '../audit/audit.ts';
import type { Db, DatabaseSchema, MediaRenditionRecord } from '../db/database.ts';
import { removeFile, type MediaFiles } from './store.ts';
import { renditionWidth } from './types.ts';

/**
 * The stored-copy lifecycle in PostgreSQL (docs/MEDIA_STORAGE.md §4): every transition is one
 * conditional `UPDATE` evaluated against the **database clock**, so a lost race matches zero rows
 * instead of failing halfway (invariants I1-I4). `clock_timestamp()` is used where a value read
 * earlier in the same transaction must not stand in for "now" (the expiry guards).
 */

type Trx = Transaction<DatabaseSchema>;

export interface PendingCopy {
  readonly id: string;
  readonly createdAt: Date;
  readonly expiresAt: Date;
}

/** T1: reserve a fresh copy; committed before any byte is written (§4.2 step 2). */
export async function reserveCopy(
  db: Db,
  principalId: string,
  ttlSeconds: number,
): Promise<PendingCopy> {
  const row = await db
    .insertInto('media')
    .values({
      state: 'pending',
      created_at: sql<Date>`clock_timestamp()`,
      created_by: principalId,
      expires_at: sql<Date>`clock_timestamp() + make_interval(secs => ${ttlSeconds})`,
    })
    .returning(['id', 'created_at', 'expires_at'])
    .executeTakeFirstOrThrow();
  if (row.expires_at === null) throw new Error('A reserved copy has no expiry');
  return { id: row.id, createdAt: row.created_at, expiresAt: row.expires_at };
}

export interface RecordedCopy {
  readonly contentHash: string;
  readonly mediaType: string;
  readonly byteSize: number;
  readonly renditions: readonly MediaRenditionRecord[];
  readonly width: number | undefined;
  readonly height: number | undefined;
  readonly durationSeconds: number | undefined;
  readonly visibility: 'standard' | 'private';
}

/**
 * T2: record hash, type and renditions before any file moves, so a crash leaves a row that names
 * every path it might own (§4.2 step 4). Zero rows: the copy expired or was claimed.
 */
export async function recordCopy(db: Db, id: string, copy: RecordedCopy): Promise<boolean> {
  const result = await db
    .updateTable('media')
    .set({
      content_hash: copy.contentHash,
      media_type: copy.mediaType,
      byte_size: copy.byteSize,
      renditions: JSON.stringify(copy.renditions),
      width: copy.width ?? null,
      height: copy.height ?? null,
      duration_seconds: copy.durationSeconds ?? null,
      visibility: copy.visibility,
    })
    .where('id', '=', id)
    .where('state', '=', 'pending')
    .where(sql<boolean>`expires_at > clock_timestamp()`)
    .executeTakeFirst();
  return result.numUpdatedRows === 1n;
}

export interface PublishedCopy {
  readonly createdAt: Date;
}

/**
 * T3: publish (§4.2 step 6). `unreferenced_since` starts the grace clock at publication for a copy
 * that is never referenced. Only the uploader's own row is touched; there is no lookup of other
 * copies of the same bytes (D-085, O-3). Zero rows: the copy expired or a cleaner claimed it.
 */
export async function publishCopy(trx: Trx, id: string): Promise<PublishedCopy | undefined> {
  const row = await trx
    .updateTable('media')
    .set({
      state: 'live',
      published_at: sql<Date>`clock_timestamp()`,
      unreferenced_since: sql<Date>`clock_timestamp()`,
      expires_at: null,
    })
    .where('id', '=', id)
    .where('state', '=', 'pending')
    .where(sql<boolean>`expires_at > clock_timestamp()`)
    .returning('created_at')
    .executeTakeFirst();
  return row === undefined ? undefined : { createdAt: row.created_at };
}

export interface ClaimedCopy {
  readonly id: string;
  readonly claimToken: string;
  readonly contentHash: string | null;
  /** Bytes of the stored copy; 0 before the copy was recorded. */
  readonly byteSize: number;
  readonly renditions: readonly MediaRenditionRecord[];
}

/** `pending` -> `retiring` for the uploader's own row after a failure (§4.2 step 7). */
export async function claimOwnCopy(
  db: Db,
  id: string,
  leaseSeconds: number,
): Promise<ClaimedCopy | undefined> {
  const row = await db
    .updateTable('media')
    .set({
      state: 'retiring',
      claim_token: sql<string>`gen_random_uuid()`,
      claim_expires_at: sql<Date>`clock_timestamp() + make_interval(secs => ${leaseSeconds})`,
    })
    .where('id', '=', id)
    .where('state', '=', 'pending')
    .returning(['id', 'claim_token', 'content_hash', 'byte_size', 'renditions'])
    .executeTakeFirst();
  return row === undefined ? undefined : claimed(row);
}

function claimed(row: {
  id: string;
  claim_token: string | null;
  content_hash: string | null;
  byte_size: number | string | null;
  renditions: MediaRenditionRecord[];
}): ClaimedCopy {
  return {
    id: row.id,
    claimToken: row.claim_token ?? '',
    contentHash: row.content_hash,
    byteSize: Number(row.byte_size ?? 0),
    renditions: row.renditions,
  };
}

/** The final step of a claim: delete the row, only with the token the claimant holds. */
export async function deleteClaimed(db: Db, id: string, token: string): Promise<boolean> {
  const result = await db
    .deleteFrom('media')
    .where('id', '=', id)
    .where('state', '=', 'retiring')
    .where('claim_token', '=', token)
    .executeTakeFirst();
  return result.numDeletedRows === 1n;
}

/**
 * Unlinks the files named by one copy: the incoming files of its ID, its object and its renditions.
 * Paths derive from the copy's own ID and recorded hash, never from a scan for a hash (I2), and a
 * missing file is success.
 */
export async function unlinkCopyFiles(
  files: MediaFiles,
  copy: { id: string; contentHash: string | null; renditions: readonly MediaRenditionRecord[] },
  renditionWidths: readonly number[],
): Promise<void> {
  await removeFile(files.part(copy.id));
  await removeFile(files.out(copy.id));
  for (const width of renditionWidths) await removeFile(files.incomingRendition(copy.id, width));
  if (copy.contentHash === null) return;
  for (const entry of copy.renditions) {
    await removeFile(
      files.objectRendition(copy.id, copy.contentHash, renditionWidth(entry.rendition)),
    );
  }
  // A rendition file may exist before its entry was recorded: remove the configured widths too.
  for (const width of renditionWidths) {
    await removeFile(files.objectRendition(copy.id, copy.contentHash, width));
  }
  await removeFile(files.object(copy.id, copy.contentHash));
}

/**
 * Claims abandoned copies (§5.2 item 1): `pending` rows past `expires_at` plus the sweep margin
 * and `retiring` rows whose lease ran out (re-claimed with a new token). `skip locked` keeps two
 * sweeps from claiming the same row.
 */
export async function claimAbandoned(
  db: Db,
  options: { sweepMarginSeconds: number; leaseSeconds: number; limit: number },
): Promise<ClaimedCopy[]> {
  const result = await sql<{
    id: string;
    claim_token: string;
    content_hash: string | null;
    byte_size: string | null;
    renditions: MediaRenditionRecord[];
  }>`
    with candidates as (
      select id from media
      where (state = 'pending'
             and expires_at + make_interval(secs => ${options.sweepMarginSeconds}) < clock_timestamp())
         or (state = 'retiring' and claim_expires_at < clock_timestamp())
      order by id
      limit ${options.limit}
      for update skip locked
    )
    update media m
    set state = 'retiring',
        claim_token = gen_random_uuid(),
        claim_expires_at = clock_timestamp() + make_interval(secs => ${options.leaseSeconds})
    from candidates c
    where m.id = c.id
    returning m.id, m.claim_token, m.content_hash, m.byte_size, m.renditions`.execute(db);
  return result.rows.map((row) => claimed(row));
}

export interface SweepResult {
  readonly count: number;
  readonly bytes: number;
}

/**
 * One recovery pass over abandoned uploads: claim, unlink the claimed copies' own files, delete
 * the rows. A run that claimed anything writes one `media.sweep.run` audit entry (§9; counts and
 * bytes only). The scheduling of this pass and the orphan-file sweep belong to the collection card
 * (v0.2-13); this is the step an expired upload meets (§4.3).
 */
export async function sweepAbandoned(
  db: Db,
  files: MediaFiles,
  options: {
    sweepMarginSeconds: number;
    leaseSeconds: number;
    renditionWidths: readonly number[];
    now: () => Date;
    limit?: number;
  },
): Promise<SweepResult> {
  const claims = await claimAbandoned(db, {
    sweepMarginSeconds: options.sweepMarginSeconds,
    leaseSeconds: options.leaseSeconds,
    limit: options.limit ?? 100,
  });
  let bytes = 0;
  for (const claim of claims) {
    bytes += claim.byteSize + claim.renditions.reduce((sum, entry) => sum + entry.byte_size, 0);
    await unlinkCopyFiles(files, claim, options.renditionWidths);
    await deleteClaimed(db, claim.id, claim.claimToken);
  }
  if (claims.length > 0) {
    await appendAudit(db, options.now(), {
      action: 'media.sweep.run',
      metadata: { count: claims.length, bytes },
    });
  }
  return { count: claims.length, bytes };
}
