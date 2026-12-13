import { sql, type Kysely } from 'kysely';

/**
 * Descriptor members of a stored media copy (docs/MEDIA_STORAGE.md §3.1, API `MediaDescriptor`):
 * the intrinsic size of images and video and the duration of audio and video, so that a client can
 * reserve layout space (UN-READ-08) without reading the file. They are recorded in the same
 * conditional update as the hash (MEDIA_STORAGE.md §4.2 step 4). The renditions column already
 * holds each rendition's name, size, type, byte size and hash.
 */
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`
    alter table media
      add column width integer check (width >= 1),
      add column height integer check (height >= 1),
      add column duration_seconds double precision check (duration_seconds >= 0)`.execute(db);
}
