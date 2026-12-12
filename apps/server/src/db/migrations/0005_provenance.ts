import { sql, type Kysely } from 'kysely';

/**
 * Sources, claims and citations (docs/DATA_MODEL.md §2 "Sources", "Knowledge"; docs/SOURCE_PROVENANCE.md;
 * spec/markdown/provenance-1.md §1).
 *
 * - `source`: a bibliographic record. `csl` is the CSL-JSON (D-015); the columns `title`, `authors`,
 *   `year`, `url` and `language` are derived from it on every write so that listing, sorting and
 *   filtering are relational. Its revisions are rows of `revision` with `entity_type = 'source'`
 *   (migration 0004); `revision` holds the ID of the latest one and is the `ETag` token. The private
 *   copy (`private_copy_media_id`) is referenced through `media_reference` (owner type `source`), not
 *   through a foreign key, exactly like the media of a section (MEDIA_STORAGE.md §6.1).
 * - `claim`, `citation`, `citation_source`: **derived** from the AST of the current section body in
 *   the revision's own transaction; they share the IDs of the claim and citation directives
 *   (provenance-1.md §1). They are replaced as a whole with the body, so there is no second
 *   authoritative copy; the body of every earlier revision keeps its own claims and citations in the
 *   revision snapshot. Deleting a section deletes its derived rows.
 */
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`
    create table source (
      id uuid primary key default uuidv7(),
      type text not null check (type ~ '^[a-z][a-z0-9_]{0,39}$'),
      csl jsonb not null check (jsonb_typeof(csl) = 'object'),
      notes text check (char_length(notes) <= 4000),
      private_copy_media_id uuid,
      title text not null check (char_length(title) between 1 and 500),
      authors text[] not null default '{}',
      year integer check (year between 0 and 9999),
      url text check (char_length(url) <= 2048),
      language text check (char_length(language) between 1 and 35),
      revision text not null check (revision ~ '^[A-Za-z0-9_-]{1,64}$'),
      created_at timestamptz not null,
      updated_at timestamptz not null,
      trashed_at timestamptz
    )`.execute(db);
  await sql`create index source_title on source (lower(title), id)`.execute(db);
  await sql`create index source_updated on source (updated_at desc, id desc)`.execute(db);
  await sql`create index source_type on source (type)`.execute(db);

  await sql`
    create table claim (
      id uuid primary key,
      section_id uuid not null references section (id) on delete cascade,
      ordinal integer not null check (ordinal >= 0),
      text text not null check (char_length(text) <= 4000),
      created_at timestamptz not null,
      updated_at timestamptz not null
    )`.execute(db);
  await sql`create index claim_section on claim (section_id, ordinal)`.execute(db);

  await sql`
    create table citation (
      id uuid primary key,
      section_id uuid not null references section (id) on delete cascade,
      claim_id uuid references claim (id) on delete cascade,
      ordinal integer not null check (ordinal >= 0),
      kind text not null check (kind in ('quote', 'paraphrase', 'synthesis')),
      stance text not null check (stance in ('supports', 'contradicts', 'qualifies', 'background')),
      passage text check (char_length(passage) <= 2000),
      note text check (char_length(note) between 1 and 500),
      ast_position jsonb not null check (jsonb_typeof(ast_position) = 'object'),
      check ((kind = 'quote') = (passage is not null))
    )`.execute(db);
  await sql`create index citation_section on citation (section_id, ordinal)`.execute(db);
  await sql`create index citation_claim on citation (claim_id, ordinal) where claim_id is not null`.execute(
    db,
  );

  await sql`
    create table citation_source (
      citation_id uuid not null references citation (id) on delete cascade,
      position integer not null check (position >= 0),
      source_id uuid not null references source (id),
      locator_json jsonb check (locator_json is null or jsonb_typeof(locator_json) = 'object'),
      primary key (citation_id, position)
    )`.execute(db);
  await sql`create index citation_source_source on citation_source (source_id)`.execute(db);
}
