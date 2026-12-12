import { sql, type Kysely } from 'kysely';

/**
 * Knowledge base foundation of v0.2.0 (docs/DATA_MODEL.md §2 "Knowledge", "Media", "Revision and
 * deletion"; docs/KNOWLEDGE_MANAGEMENT.md §2; docs/MEDIA_STORAGE.md §3; docs/API_SPECIFICATION.md §9).
 *
 * - `folder`: the minimal home of articles (every article has exactly one home folder, D-017). The
 *   folder operations, names uniqueness and the descendants counts belong to card v0.2-8, which
 *   extends this table in a later migration; only what an article needs exists here.
 * - `article`, `article_cross_listing`, `section`: articles with their canonical Noetelia Markdown
 *   and the normalized AST (D-012), sections as first-class entities whose IDs never change on
 *   edits or moves (D-013). The `revision` columns hold the opaque `ETag` tokens (section: the ID
 *   of its latest revision; article: the manifest hash of its section versions, D-013).
 * - `revision`: full snapshots of articles and sections with change class and principal (D-052).
 *   An article revision is the manifest of its section versions, so it stores references to the
 *   section revisions, not a second copy of their text.
 * - `media`, `media_reference`: the stored-copy table exactly as MEDIA_STORAGE.md §3.1 (the upload
 *   and collection logic belong to cards v0.2-7 and v0.2-13) and the references of every retained
 *   revision with ON DELETE RESTRICT (§6.1). The references are written by the shared revision
 *   writer in the revision's own transaction.
 * - `idempotency_record`: recorded `2xx` outcomes of creating operations (API_SPECIFICATION.md §9).
 *
 * `trashed_at` makes soft-deleted rows invisible to every read now; the trash operations
 * (restore, purge, reasons) come with card v0.2-9.
 */
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`
    create table folder (
      id uuid primary key default uuidv7(),
      parent_id uuid references folder (id),
      name text not null check (char_length(name) between 1 and 120),
      revision text not null check (revision ~ '^[A-Za-z0-9_-]{1,64}$'),
      created_at timestamptz not null,
      updated_at timestamptz not null,
      trashed_at timestamptz
    )`.execute(db);
  await sql`create index folder_parent on folder (parent_id)`.execute(db);

  await sql`
    create table article (
      id uuid primary key default uuidv7(),
      title text not null check (char_length(title) between 1 and 200),
      description text not null default '' check (char_length(description) <= 500),
      language text not null check (language in ('de', 'en')),
      home_folder_id uuid not null references folder (id),
      tldr_source text,
      tldr_ast jsonb,
      dialect_version text not null check (dialect_version ~ '^1\\.[0-9]+$'),
      revision text not null check (revision ~ '^[A-Za-z0-9_-]{1,64}$'),
      created_at timestamptz not null,
      updated_at timestamptz not null,
      trashed_at timestamptz,
      check ((tldr_source is null) = (tldr_ast is null))
    )`.execute(db);
  await sql`create index article_home_folder on article (home_folder_id)`.execute(db);
  await sql`create index article_updated on article (updated_at desc, id desc)`.execute(db);
  await sql`create index article_title on article (title, id)`.execute(db);

  await sql`
    create table article_cross_listing (
      article_id uuid not null references article (id),
      folder_id uuid not null references folder (id),
      primary key (article_id, folder_id)
    )`.execute(db);
  await sql`create index article_cross_listing_folder on article_cross_listing (folder_id)`.execute(
    db,
  );

  await sql`
    create table section (
      id uuid primary key default uuidv7(),
      article_id uuid not null references article (id),
      parent_section_id uuid references section (id),
      position integer not null check (position >= 0),
      title text not null check (char_length(title) between 1 and 200),
      summary_source text,
      summary_ast jsonb,
      body_source text not null,
      body_ast jsonb not null,
      dialect_version text not null check (dialect_version ~ '^1\\.[0-9]+$'),
      language text check (language in ('de', 'en')),
      revision text not null check (revision ~ '^[A-Za-z0-9_-]{1,64}$'),
      created_at timestamptz not null,
      updated_at timestamptz not null,
      trashed_at timestamptz,
      check ((summary_source is null) = (summary_ast is null)),
      check (parent_section_id is distinct from id)
    )`.execute(db);
  await sql`create index section_article_tree on section (article_id, parent_section_id, position, id)`.execute(
    db,
  );
  await sql`create index section_parent on section (parent_section_id)`.execute(db);

  await sql`
    create table revision (
      id uuid primary key default uuidv7(),
      entity_type text not null check (entity_type in ('article', 'section', 'source')),
      entity_id uuid not null,
      number integer not null check (number >= 1),
      created_at timestamptz not null,
      principal_id uuid references principal (id),
      change_class text not null check (change_class in ('editorial', 'refined', 'superseded')),
      reason text check (char_length(reason) between 1 and 500),
      restores_revision_id uuid references revision (id),
      changed text[] not null default '{}',
      snapshot jsonb not null check (jsonb_typeof(snapshot) = 'object'),
      unique (entity_type, entity_id, number),
      check (change_class = 'editorial' or reason is not null)
    )`.execute(db);

  await sql`
    create table media (
      id uuid primary key default uuidv7(),
      state text not null check (state in ('pending', 'live', 'withdrawn', 'retiring')),
      visibility text not null default 'standard' check (visibility in ('standard', 'private')),
      content_hash text check (content_hash ~ '^[0-9a-f]{64}$'),
      media_type text,
      byte_size bigint check (byte_size >= 0),
      renditions jsonb not null default '[]'::jsonb check (jsonb_typeof(renditions) = 'array'),
      created_at timestamptz not null,
      created_by uuid references principal (id),
      expires_at timestamptz,
      published_at timestamptz,
      unreferenced_since timestamptz,
      withdrawn_at timestamptz,
      claim_token uuid,
      claim_expires_at timestamptz,
      missing_since timestamptz
    )`.execute(db);
  await sql`create index media_pending_expiry on media (state, expires_at)`.execute(db);
  await sql`create index media_unreferenced on media (state, unreferenced_since)`.execute(db);
  await sql`create index media_withdrawn on media (state, withdrawn_at)`.execute(db);

  await sql`
    create table media_reference (
      media_id uuid not null references media (id) on delete restrict,
      owner_type text not null check (owner_type in ('section', 'source')),
      owner_id uuid not null,
      revision_id uuid not null references revision (id),
      primary key (media_id, owner_type, owner_id, revision_id)
    )`.execute(db);
  await sql`create index media_reference_revision on media_reference (revision_id)`.execute(db);
  await sql`create index media_reference_owner on media_reference (owner_type, owner_id)`.execute(
    db,
  );

  await sql`
    create table idempotency_record (
      principal_id uuid not null references principal (id),
      operation text not null check (operation ~ '^[a-z]+(\\.[a-z]+)+$'),
      key text not null check (key ~ '^[A-Za-z0-9_-]{16,64}$'),
      fingerprint text not null check (fingerprint ~ '^[0-9a-f]{64}$'),
      status integer not null check (status between 200 and 299),
      response jsonb not null,
      response_headers jsonb not null default '{}'::jsonb,
      completed_at timestamptz not null,
      primary key (principal_id, operation, key)
    )`.execute(db);
  await sql`create index idempotency_record_completed on idempotency_record (completed_at)`.execute(
    db,
  );
}
