import { sql, type Kysely } from 'kysely';

/**
 * Organization of the knowledge base (docs/DATA_MODEL.md §2 "Organization"; docs/KNOWLEDGE_MANAGEMENT.md
 * §4–§5; names-1.md; D-017, D-018, D-031, D-079).
 *
 * - `folder`: gains `name_key` (the comparison key of names-1.md §1, computed by the application)
 *   and a unique index over the live children of one parent, so a sibling name is unique
 *   case-insensitively (`name_taken`). The stored `revision` column goes: the `ETag` token of a
 *   folder is a digest of its representation (path and counts included), computed on read.
 *   Cycles in the folder tree are refused by the application under an advisory lock; the table
 *   itself only refuses a folder that is its own parent.
 * - `tag`, `tag_key`: tags are flat; `tag_key` holds the name and the aliases of every tag in one
 *   namespace (names-1.md §2): the primary key on the key makes a collision impossible even
 *   under concurrency. Aliases belong to exactly one tag and are never tags themselves.
 * - `article_tag`, `source_tag`: tag assignments with real foreign keys (articles and sources are
 *   the taggable entities of v0.2.0; sections, objectives and paths follow with their cards).
 * - `relationship`: typed edges between articles, sections and claims (D-018). The endpoints are
 *   polymorphic, so their existence is checked by the application in the writing transaction;
 *   the table enforces the shape: no self-loop, `strength` exactly for `prerequisite_of`, claims
 *   exactly for `disputes` and `supports`, one live row per ordered (type, source, target) and
 *   one per unordered pair for the symmetric types. Acyclicity of essential prerequisites,
 *   `specializes` and `part_of` is checked by the application under an advisory lock (D-031).
 *   `trashed_at` hides a row from every read; the trash operations belong to card v0.2-9.
 */
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`alter table folder add column name_key text`.execute(db);
  await sql`update folder set name_key = lower(normalize(name, NFKC))`.execute(db);
  await sql`alter table folder alter column name_key set not null`.execute(db);
  await sql`alter table folder add check (char_length(name_key) between 1 and 1024)`.execute(db);
  await sql`alter table folder add check (parent_id is distinct from id)`.execute(db);
  await sql`alter table folder drop column revision`.execute(db);
  await sql`
    create unique index folder_sibling_name on folder (
      coalesce(parent_id, '00000000-0000-0000-0000-000000000000'::uuid), name_key
    ) where trashed_at is null`.execute(db);

  await sql`
    create table tag (
      id uuid primary key default uuidv7(),
      name text not null check (char_length(name) between 1 and 64),
      created_at timestamptz not null,
      updated_at timestamptz not null,
      trashed_at timestamptz
    )`.execute(db);
  await sql`
    create table tag_key (
      key text primary key check (char_length(key) between 1 and 1024),
      tag_id uuid not null references tag (id),
      kind text not null check (kind in ('name', 'alias')),
      display text not null check (char_length(display) between 1 and 64)
    )`.execute(db);
  await sql`create unique index tag_key_name on tag_key (tag_id) where kind = 'name'`.execute(db);
  await sql`create index tag_key_tag on tag_key (tag_id)`.execute(db);

  await sql`
    create table article_tag (
      article_id uuid not null references article (id),
      tag_id uuid not null references tag (id),
      created_at timestamptz not null,
      primary key (article_id, tag_id)
    )`.execute(db);
  await sql`create index article_tag_tag on article_tag (tag_id)`.execute(db);
  await sql`
    create table source_tag (
      source_id uuid not null references source (id),
      tag_id uuid not null references tag (id),
      created_at timestamptz not null,
      primary key (source_id, tag_id)
    )`.execute(db);
  await sql`create index source_tag_tag on source_tag (tag_id)`.execute(db);

  await sql`
    create table relationship (
      id uuid primary key default uuidv7(),
      type text not null check (type in (
        'prerequisite_of', 'follow_up', 'related', 'specializes', 'part_of', 'example_of',
        'contrasts_with', 'references', 'disputes', 'supports'
      )),
      source_type text not null check (source_type in ('article', 'section', 'claim')),
      source_id uuid not null,
      target_type text not null check (target_type in ('article', 'section', 'claim')),
      target_id uuid not null,
      strength text check (strength in ('essential', 'helpful')),
      note text check (char_length(note) <= 1000),
      citation_id uuid,
      created_by uuid not null references principal (id),
      revision text not null check (revision ~ '^[A-Za-z0-9_-]{1,64}$'),
      created_at timestamptz not null,
      updated_at timestamptz not null,
      trashed_at timestamptz,
      check (not (source_type = target_type and source_id = target_id)),
      check ((type = 'prerequisite_of') = (strength is not null)),
      check ((type in ('disputes', 'supports')) = (source_type = 'claim')),
      check ((type in ('disputes', 'supports')) = (target_type = 'claim'))
    )`.execute(db);
  await sql`
    create unique index relationship_ordered on relationship (
      type, source_type, source_id, target_type, target_id
    ) where trashed_at is null`.execute(db);
  await sql`
    create unique index relationship_symmetric on relationship (
      type, least(source_id, target_id), greatest(source_id, target_id)
    ) where trashed_at is null and type in ('related', 'contrasts_with')`.execute(db);
  await sql`create index relationship_source on relationship (source_id) where trashed_at is null`.execute(
    db,
  );
  await sql`create index relationship_target on relationship (target_id) where trashed_at is null`.execute(
    db,
  );
  await sql`
    create index relationship_listing on relationship (created_at desc, id desc)
      where trashed_at is null`.execute(db);
}
