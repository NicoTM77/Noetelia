import { sql, type Kysely } from 'kysely';

/**
 * Full-text search of the knowledge base (docs/KNOWLEDGE_MANAGEMENT.md §7; docs/DATA_MODEL.md §2
 * "Search"; D-043): conventional PostgreSQL text search, German and English, no extension beyond
 * `pg_trgm` (migration 0001) and no embedding of any kind.
 *
 * Every searchable row carries a stored, weighted `search_vector`, maintained by triggers so that
 * every write path (save, section edit, revert, restore, tag rename, source edit, …) is covered
 * without the application having to remember it, and indexed with GIN:
 *
 * - The vector of a text holds two copies of it: the lexemes of the language configuration of the
 *   content language (`german` or `english`: article language, overridable per section) and the
 *   unstemmed `simple` lexemes (D-043). A query is run in German, English and `simple` form
 *   against it. Weights follow D-043: title A, TL;DR / summaries / claims B, body C, metadata
 *   (description, authors, notes) D. Source code is indexed unstemmed (`simple`) only, math source
 *   never.
 * - The text of a Markdown document is extracted from the stored normalized AST in SQL
 *   (`noetelia_ast_text`: text nodes, image alternative text, audio/video titles), so there is one
 *   extraction for every writer and none of it duplicates the Markdown syntax.
 * - Visibility is **not** part of the index: a trashed or purged row is excluded by the query
 *   (`trashed_at`, row existence), so a restore makes content searchable again and a purge, which
 *   deletes the row, takes its vector with it.
 * - Text beyond `SEARCH_TEXT_LIMIT` characters of one field is not indexed; a write never fails
 *   because of the index (an indexing error falls back to the title, see `noetelia_safe_vector`).
 * - `pg_trgm` indexes serve the typo suggestions of an empty result (articles and tag names).
 *
 * The existing rows are indexed by the migration itself (the triggers fire on a no-op update).
 */
export async function up(db: Kysely<unknown>): Promise<void> {
  // ----------------------------------------------------------------------------- functions
  await sql`
    create function noetelia_search_cfg(lang text) returns regconfig
    language sql immutable parallel safe as $$
      select case lang when 'de' then 'german'::regconfig
                       when 'en' then 'english'::regconfig
                       else 'simple'::regconfig end
    $$`.execute(db);

  await sql`
    create function noetelia_ast_text(ast jsonb) returns text
    language sql immutable parallel safe as $$
      select regexp_replace(
        trim(concat_ws(' ',
          (select string_agg(v #>> '{}', ' ')
             from jsonb_path_query(ast, 'strict $.** ? (@.type == "text").value') as v),
          (select string_agg(v #>> '{}', ' ')
             from jsonb_path_query(ast, 'strict $.** ? (@.type == "image" && @.alt != null).alt') as v),
          (select string_agg(v #>> '{}', ' ')
             from jsonb_path_query(ast,
               'strict $.** ? ((@.type == "audio" || @.type == "video") && @.title != null).title') as v)
        )),
        '\\s+', ' ', 'g')
    $$`.execute(db);

  await sql`
    create function noetelia_ast_code(ast jsonb) returns text
    language sql immutable parallel safe as $$
      select coalesce((select string_agg(v #>> '{}', ' ')
        from jsonb_path_query(ast,
          'strict $.** ? (@.type == "code" || @.type == "code_block").value') as v), '')
    $$`.execute(db);

  // The vector of one row: the language copy and the unstemmed copy of every field. `code` is
  // indexed unstemmed only (D-043).
  await sql`
    create function noetelia_search_vector(
      lang text, a text, b text, c text, d text, code text default ''
    ) returns tsvector
    language sql immutable parallel safe as $$
      select
        setweight(to_tsvector(noetelia_search_cfg(lang), left(coalesce(a, ''), 100000)), 'A') ||
        setweight(to_tsvector(noetelia_search_cfg(lang), left(coalesce(b, ''), 100000)), 'B') ||
        setweight(to_tsvector(noetelia_search_cfg(lang), left(coalesce(c, ''), 100000)), 'C') ||
        setweight(to_tsvector(noetelia_search_cfg(lang), left(coalesce(d, ''), 100000)), 'D') ||
        setweight(to_tsvector('simple', left(coalesce(a, ''), 100000)), 'A') ||
        setweight(to_tsvector('simple', left(coalesce(b, ''), 100000)), 'B') ||
        setweight(to_tsvector('simple', left(coalesce(c, '') || ' ' || coalesce(code, ''), 100000)), 'C') ||
        setweight(to_tsvector('simple', left(coalesce(d, ''), 100000)), 'D')
    $$`.execute(db);

  // ------------------------------------------------------------------------------- columns
  await sql`alter table article add column search_vector tsvector`.execute(db);
  await sql`alter table section add column search_vector tsvector`.execute(db);
  await sql`alter table claim add column search_vector tsvector`.execute(db);
  await sql`alter table source add column search_vector tsvector`.execute(db);
  await sql`alter table tag add column search_vector tsvector`.execute(db);

  // ------------------------------------------------------------------------------- triggers
  // Article: title, TL;DR and description in the language of the article.
  await sql`
    create function noetelia_article_search() returns trigger language plpgsql as $$
    begin
      -- A write that changes none of the indexed columns keeps the vector (a null vector is the
      -- request to recompute it).
      if tg_op = 'UPDATE' and new.search_vector is not null
         and new.title = old.title and new.description = old.description
         and new.language = old.language and new.tldr_ast is not distinct from old.tldr_ast then
        return new;
      end if;
      begin
        new.search_vector := noetelia_search_vector(
          new.language, new.title, noetelia_ast_text(new.tldr_ast), '', new.description);
      exception when others then
        new.search_vector := to_tsvector('simple', left(new.title, 1000));
      end;
      return new;
    end $$`.execute(db);
  await sql`
    create trigger article_search before insert or update on article
      for each row execute function noetelia_article_search()`.execute(db);

  // A changed article language changes the language of every section without an override and of
  // their claims: clearing their vectors makes their `before` triggers compute them again.
  await sql`
    create function noetelia_article_language_search() returns trigger language plpgsql as $$
    begin
      update section set search_vector = null where article_id = new.id and language is null;
      update claim set search_vector = null
       where section_id in (select id from section where article_id = new.id and language is null);
      return null;
    end $$`.execute(db);
  await sql`
    create trigger article_language_search after update of language on article
      for each row when (old.language is distinct from new.language)
      execute function noetelia_article_language_search()`.execute(db);

  // Section: title, summary and body in the language of the section (override or article).
  await sql`
    create function noetelia_section_search() returns trigger language plpgsql as $$
    begin
      if tg_op = 'UPDATE' and new.search_vector is not null
         and new.title = old.title and new.summary_ast is not distinct from old.summary_ast
         and new.body_ast = old.body_ast and new.language is not distinct from old.language
         and new.article_id = old.article_id then
        return new;
      end if;
      begin
        new.search_vector := noetelia_search_vector(
          coalesce(new.language, (select a.language from article a where a.id = new.article_id)),
          new.title, noetelia_ast_text(new.summary_ast), noetelia_ast_text(new.body_ast), '',
          noetelia_ast_code(new.body_ast));
      exception when others then
        new.search_vector := to_tsvector('simple', left(new.title, 1000));
      end;
      return new;
    end $$`.execute(db);
  await sql`
    create trigger section_search before insert or update on section
      for each row execute function noetelia_section_search()`.execute(db);

  await sql`
    create function noetelia_section_language_search() returns trigger language plpgsql as $$
    begin
      update claim set search_vector = null where section_id = new.id;
      return null;
    end $$`.execute(db);
  await sql`
    create trigger section_language_search after update of language, article_id on section
      for each row when (old.language is distinct from new.language
                         or old.article_id is distinct from new.article_id)
      execute function noetelia_section_language_search()`.execute(db);

  // Claim: its text in the language of its section.
  await sql`
    create function noetelia_claim_search() returns trigger language plpgsql as $$
    begin
      if tg_op = 'UPDATE' and new.search_vector is not null
         and new.text = old.text and new.section_id = old.section_id then
        return new;
      end if;
      begin
        new.search_vector := noetelia_search_vector(
          (select coalesce(s.language, a.language)
             from section s join article a on a.id = s.article_id where s.id = new.section_id),
          '', new.text, '', '');
      exception when others then
        new.search_vector := to_tsvector('simple', left(new.text, 1000));
      end;
      return new;
    end $$`.execute(db);
  await sql`
    create trigger claim_search before insert or update on claim
      for each row execute function noetelia_claim_search()`.execute(db);

  // Source: title, then authors, notes, container and publisher as metadata. The language of a
  // source is a BCP 47 tag; only German and English select a stemmer.
  await sql`
    create function noetelia_source_search() returns trigger language plpgsql as $$
    begin
      if tg_op = 'UPDATE' and new.search_vector is not null
         and new.title = old.title and new.authors = old.authors
         and new.notes is not distinct from old.notes and new.csl = old.csl
         and new.language is not distinct from old.language then
        return new;
      end if;
      begin
        new.search_vector := noetelia_search_vector(
          case when new.language ~* '^de(-|$)' then 'de'
               when new.language ~* '^en(-|$)' then 'en' end,
          new.title, '', '',
          concat_ws(' ', array_to_string(new.authors, ' '), new.notes,
                    new.csl ->> 'container-title', new.csl ->> 'publisher'));
      exception when others then
        new.search_vector := to_tsvector('simple', left(new.title, 1000));
      end;
      return new;
    end $$`.execute(db);
  await sql`
    create trigger source_search before insert or update on source
      for each row execute function noetelia_source_search()`.execute(db);

  // Tag: its name (A) and aliases (B) are language-neutral, so they are indexed in German,
  // English and unstemmed form. The names live in `tag_key`; any change of them refreshes the tag.
  await sql`
    create function noetelia_tag_search() returns trigger language plpgsql as $$
    declare
      owner uuid;
      names text;
      aliases text;
    begin
      if tg_op = 'DELETE' then owner := old.tag_id; else owner := new.tag_id; end if;
      select string_agg(display, ' ') filter (where kind = 'name'),
             string_agg(display, ' ') filter (where kind = 'alias')
        into names, aliases from tag_key where tag_id = owner;
      update tag set search_vector =
        setweight(to_tsvector('german', coalesce(names, '')), 'A') ||
        setweight(to_tsvector('english', coalesce(names, '')), 'A') ||
        setweight(to_tsvector('simple', coalesce(names, '')), 'A') ||
        setweight(to_tsvector('german', coalesce(aliases, '')), 'B') ||
        setweight(to_tsvector('english', coalesce(aliases, '')), 'B') ||
        setweight(to_tsvector('simple', coalesce(aliases, '')), 'B')
       where id = owner;
      return null;
    end $$`.execute(db);
  await sql`
    create trigger tag_search after insert or update or delete on tag_key
      for each row execute function noetelia_tag_search()`.execute(db);

  // -------------------------------------------------------------------- index the existing rows
  await sql`update article set title = title`.execute(db);
  await sql`update section set title = title`.execute(db);
  await sql`update claim set text = text`.execute(db);
  await sql`update source set title = title`.execute(db);
  await sql`update tag_key set key = key`.execute(db);

  // --------------------------------------------------------------------------------- indexes
  await sql`create index article_search on article using gin (search_vector)`.execute(db);
  await sql`create index section_search on section using gin (search_vector)`.execute(db);
  await sql`create index claim_search on claim using gin (search_vector)`.execute(db);
  await sql`create index source_search on source using gin (search_vector)`.execute(db);
  await sql`create index tag_search on tag using gin (search_vector)`.execute(db);
  await sql`create index article_title_trgm on article using gin (lower(title) gin_trgm_ops)`.execute(
    db,
  );
  await sql`create index tag_key_trgm on tag_key using gin (key gin_trgm_ops)`.execute(db);
}
