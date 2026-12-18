import { sql, type Kysely } from 'kysely';

/**
 * The layout of the whole-article document (docs/DATA_MODEL.md §2 "Document layout";
 * docs/API_SPECIFICATION.md §14.3 "Whole-article document"; FR-KB-003, FR-KB-010).
 *
 * A document save splits the author's Markdown into the TL;DR, the heading sections and their
 * texts, and the text of each is stored trimmed of the blank lines around it. What the author
 * wrote around the texts (blank lines or none between heading and text, several blank lines,
 * whitespace-only lines, a closing `#` run or extra spaces in a heading line, the end of the
 * document) was therefore lost, and the document read back was recomposed with single blank
 * lines. The layout keeps exactly that, and nothing else, so the document is read back byte for
 * byte (`composeDocument` of `packages/content`).
 *
 * - `section.layout` and `article.layout` are `NULL` for the canonical form, which is what every
 *   row written before this migration has: existing articles read exactly as before, and the
 *   whitespace they already lost is not recovered. No row is rewritten and no revision snapshot
 *   is touched; a snapshot without a `layout` member is canonical.
 * - The columns are nullable and added without a default, so the migration is a metadata change
 *   and cannot fail on existing data; the previous release ignores the columns (forward-only
 *   migrations, DATA_MODEL.md §11), and a rollback of the release is a restore.
 */
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`alter table article add column layout jsonb check (jsonb_typeof(layout) = 'object')`.execute(
    db,
  );
  await sql`alter table section add column layout jsonb check (jsonb_typeof(layout) = 'object')`.execute(
    db,
  );
}
