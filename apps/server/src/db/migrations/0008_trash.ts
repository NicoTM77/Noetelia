import { sql, type Kysely } from 'kysely';

/**
 * Trash, restore and purge (docs/KNOWLEDGE_MAINTENANCE.md §9; docs/DATA_MODEL.md §8; D-053,
 * D-076, D-085).
 *
 * - `trash_entry`: one row per soft-deleted entity that the owner deleted (or that a restore left
 *   behind, see `trash_member`): who deleted it, when and why. `trashed_at` on the entity row stays
 *   the single visibility switch of every read; this table adds the metadata the trash page needs.
 *   `generation` is minted at every deletion, so the token of an entry (the `If-Match` value of
 *   restore and purge) never repeats for the same entity.
 * - `trash_member`: what was soft-deleted together with an entry: the subsections of a trashed
 *   section and the relationships whose end went to the trash. Restoring the entry restores its
 *   members; purging it removes them. A relationship that was already in the trash for another
 *   entry is recorded as a member of every entry whose entity it connects, so that the restore of
 *   either end alone never brings back an edge to a trashed entity.
 * - `content_tombstone`: the ID-only record that a purge leaves for sync clients (D-053). It holds
 *   no content, no principal and no reason; the audit log, which is append-only, stays attributable
 *   without rewriting it: an audit row names an entity that is `purged` exactly when a tombstone
 *   exists for its ID (D-076).
 * - `citation_source.source_id` loses its foreign key: the purge of a source leaves the citations
 *   of live sections in place, and the read model reports a source that is gone as absent
 *   (API_SPECIFICATION.md §14.6.2: "a purged source is absent"; the pinned revision is
 *   `pin_unavailable`).
 */
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`
    create table trash_entry (
      entity_id uuid primary key,
      entity_type text not null check (
        entity_type in ('article', 'section', 'source', 'folder', 'tag', 'relationship')
      ),
      generation uuid not null default uuidv7(),
      deleted_at timestamptz not null,
      deleted_by uuid not null references principal (id),
      reason text check (char_length(reason) between 1 and 500)
    )`.execute(db);
  await sql`create index trash_entry_listing on trash_entry (deleted_at desc, entity_id desc)`.execute(
    db,
  );
  await sql`create index trash_entry_type on trash_entry (entity_type)`.execute(db);

  await sql`
    create table trash_member (
      root_id uuid not null references trash_entry (entity_id) on delete cascade,
      member_type text not null check (member_type in ('section', 'relationship')),
      member_id uuid not null,
      primary key (root_id, member_id)
    )`.execute(db);
  await sql`create index trash_member_member on trash_member (member_id)`.execute(db);

  await sql`
    create table content_tombstone (
      entity_type text not null check (
        entity_type in ('article', 'section', 'claim', 'source', 'folder', 'tag', 'relationship')
      ),
      entity_id uuid primary key,
      purged_at timestamptz not null
    )`.execute(db);

  await sql`alter table citation_source drop constraint citation_source_source_id_fkey`.execute(db);
}
