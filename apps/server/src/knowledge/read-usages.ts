import { sql, type Kysely } from 'kysely';

import type { DatabaseSchema } from '../db/database.ts';
import { decodeCursor, encodeCursor, type CursorBinding } from '../http/pagination.ts';

/**
 * Where a source is cited: the read model of `source.usages` (`GET /sources/{source_id}/usages`,
 * `spec/openapi/v1.yaml` `SourceUsage`; docs/API_SPECIFICATION.md §14.4 gap G-5, UN-EDIT-09,
 * FR-SRC-008). One row per live section whose current body cites the source, with the number of
 * distinct citations of that section that name it. The citation rows are the derived data of the
 * revision writer (`save.ts`), replaced in the transaction of every body write, so only the current
 * saved body counts: no draft and no historical revision has rows. Citations in ordinary prose
 * (`claim_id` null) and citations attached to a claim are the same rows. A trashed section, a
 * section of a trashed article and a trashed or purged source are invisible, the same rule as the
 * counts of `source.get` (D-3). Stored data only: nothing is fetched or rendered (CON-001).
 */

type Db = Kysely<DatabaseSchema>;

/**
 * The article title takes part in the order and the cursor only as its first 32 characters
 * (lower-cased; articles whose titles share this prefix fall to the article ID). Titles are up to
 * 200 characters of any Unicode, so a cursor carrying the whole title plus a section path of up to
 * six levels could pass the 1024-character `Cursor` limit and make the next page unreadable. With
 * the key bounded, the largest possible position stays well below the limit even for the deepest
 * path and a title of four-byte or JSON-escaped characters (asserted by the full-walk tests).
 */
const TITLE_KEY_LENGTH = 32;

export interface SourceUsageOptions {
  sourceId: string;
  limit: number;
  cursor: string | undefined;
  key: Buffer;
  principalId: string;
}

export interface SourceUsageItem {
  article_id: string;
  article_title: string;
  section_id: string;
  section_title: string;
  citation_count: number;
}

export interface SourceUsagePage {
  items: SourceUsageItem[];
  next_cursor: string | null;
}

/**
 * The usages of one live source, or `undefined` when the source is missing or trashed (the caller
 * answers the one `404`, so a trashed source is no existence oracle for its former citations).
 *
 * Order: the first 32 characters of the article title (case-insensitive), article ID, then
 * section order inside the article (depth-first, siblings by position and ID; a path key computed
 * per request, as in `claim.list`), so the keyset stays exact while sections are moved between
 * pages. The page holds at most `limit` rows; `next_cursor` is set exactly when a further row
 * existed at build time.
 */
export async function listSourceUsages(
  db: Db,
  options: SourceUsageOptions,
): Promise<SourceUsagePage | undefined> {
  const source = await db
    .selectFrom('source')
    .select('id')
    .where('id', '=', options.sourceId)
    .where('trashed_at', 'is', null)
    .executeTakeFirst();
  if (source === undefined) return undefined;

  const binding: CursorBinding = {
    operation: 'source.usages',
    params: { source_id: options.sourceId },
    principalId: options.principalId,
  };
  const after =
    options.cursor === undefined ? undefined : decodeCursor(options.key, binding, options.cursor);

  let keyset = sql``;
  if (after !== undefined) {
    const [titleKey, articleId, path, sectionId] = after;
    if (
      typeof titleKey !== 'string' ||
      typeof articleId !== 'string' ||
      typeof path !== 'string' ||
      typeof sectionId !== 'string'
    ) {
      throw new Error('cursor position of the wrong shape');
    }
    keyset = sql`and (left(lower(a.title), ${TITLE_KEY_LENGTH}), tree.article_id, tree.path collate "C", tree.id)
      > (${titleKey}, ${articleId}::uuid, ${path} collate "C", ${sectionId}::uuid)`;
  }

  const result = await sql<{
    article_id: string;
    article_title: string;
    title_key: string;
    section_id: string;
    section_title: string;
    path: string;
    citation_count: string;
  }>`
    with recursive tree (id, article_id, path) as (
      select s.id, s.article_id, lpad(s.position::text, 10, '0') || s.id::text
        from section s join article a on a.id = s.article_id
       where s.parent_section_id is null and s.trashed_at is null and a.trashed_at is null
         and exists (select 1 from citation_source cs0
                       join citation c0 on c0.id = cs0.citation_id
                       join section s0 on s0.id = c0.section_id
                      where cs0.source_id = ${options.sourceId}::uuid
                        and s0.article_id = s.article_id)
      union all
      select c.id, c.article_id, tree.path || '/' || lpad(c.position::text, 10, '0') || c.id::text
        from section c join tree on c.parent_section_id = tree.id
       where c.trashed_at is null
    )
    select tree.article_id, a.title as article_title,
           left(lower(a.title), ${TITLE_KEY_LENGTH}) as title_key,
           tree.id as section_id, s.title as section_title, tree.path,
           count(distinct ci.id)::text as citation_count
      from tree
      join article a on a.id = tree.article_id
      join section s on s.id = tree.id
      join citation ci on ci.section_id = tree.id
      join citation_source cs on cs.citation_id = ci.id
     where cs.source_id = ${options.sourceId}::uuid ${keyset}
     group by tree.article_id, a.title, tree.id, s.title, tree.path
     order by left(lower(a.title), ${TITLE_KEY_LENGTH}), tree.article_id, tree.path collate "C", tree.id
     limit ${options.limit + 1}`.execute(db);

  const rows = result.rows;
  const page = rows.slice(0, options.limit);
  const last = page[page.length - 1];
  return {
    items: page.map((row) => ({
      article_id: row.article_id,
      article_title: row.article_title,
      section_id: row.section_id,
      section_title: row.section_title,
      citation_count: Number(row.citation_count),
    })),
    next_cursor:
      rows.length > options.limit && last !== undefined
        ? encodeCursor(options.key, binding, [
            last.title_key,
            last.article_id,
            last.path,
            last.section_id,
          ])
        : null,
  };
}
