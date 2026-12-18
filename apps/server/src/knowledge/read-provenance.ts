import { createHash } from 'node:crypto';

import { sql, type Kysely } from 'kysely';

import type { DatabaseSchema } from '../db/database.ts';
import { canonicalJson } from '../http/idempotency.ts';
import {
  decodeCursor,
  encodeCursor,
  TEXT_KEY_LENGTH,
  type CursorBinding,
} from '../http/pagination.ts';
import { tagRefsOf, type TagRef } from './tags.ts';

/**
 * Read models of sources, claims and citations: the representations `SourceSummary`, `Source`,
 * `Claim` and `Citation` of `spec/openapi/v1.yaml`. Everything is stored data returned as JSON:
 * nothing is rendered to HTML and nothing is fetched from outside (D-012, NFR-SEC-005, CON-001).
 * A claim of a trashed section or article is invisible, the same `404` as a missing one (D-3).
 */

type Db = Kysely<DatabaseSchema>;

const iso = (date: Date): string => date.toISOString();

// ---------------------------------------------------------------------------------- sources

interface SourceRow {
  id: string;
  type: string;
  title: string;
  authors: string[];
  year: number | null;
  url: string | null;
  language: string | null;
  revision: string;
  created_at: Date;
  updated_at: Date;
}

const SUMMARY_COLUMNS = [
  'id',
  'type',
  'title',
  'authors',
  'year',
  'url',
  'language',
  'revision',
  'created_at',
  'updated_at',
] as const;

export function sourceSummary(row: SourceRow, tags: readonly TagRef[]) {
  return {
    id: row.id,
    revision: row.revision,
    type: row.type,
    title: row.title,
    authors: row.authors,
    year: row.year,
    url: row.url,
    language: row.language,
    tags: [...tags],
    created_at: iso(row.created_at),
    updated_at: iso(row.updated_at),
  };
}

/** Citations and claims of each source in the current bodies of live sections of live articles. */
async function usageOf(db: Db, ids: readonly string[]): Promise<Map<string, [number, number]>> {
  const usage = new Map<string, [number, number]>();
  if (ids.length === 0) return usage;
  const rows = await sql<{ source_id: string; citations: string; claims: string }>`
    select cs.source_id,
           count(distinct c.id)::text as citations,
           count(distinct c.claim_id)::text as claims
      from citation_source cs
      join citation c on c.id = cs.citation_id
      join section s on s.id = c.section_id
      join article a on a.id = s.article_id
     where cs.source_id = any(${ids}::uuid[])
       and s.trashed_at is null and a.trashed_at is null
     group by cs.source_id`.execute(db);
  for (const row of rows.rows) {
    usage.set(row.source_id, [Number(row.citations), Number(row.claims)]);
  }
  return usage;
}

/** One live source with its CSL data and usage, or `undefined` when missing or trashed. */
export async function getSource(db: Db, id: string) {
  const row = await db
    .selectFrom('source')
    .select([...SUMMARY_COLUMNS, 'csl', 'notes', 'private_copy_media_id'])
    .where('id', '=', id)
    .where('trashed_at', 'is', null)
    .executeTakeFirst();
  if (row === undefined) return undefined;
  const [citations, claims] = (await usageOf(db, [id])).get(id) ?? [0, 0];
  const tags = (await tagRefsOf(db, 'source', [id])).get(id) ?? [];
  return {
    ...sourceSummary(row, tags),
    csl: row.csl,
    notes: row.notes,
    private_copy_media_id: row.private_copy_media_id,
    citation_count: citations,
    claim_count: claims,
  };
}

/**
 * Summaries of the sources a content cites (`Included.sources`, UN-READ-06), in ID order. A source
 * that was trashed is still described: the citation keeps its meaning (D-053). A purged source is
 * absent.
 */
export async function sourceSummaries(db: Db, ids: readonly string[]) {
  const wanted = [...new Set(ids)].sort();
  if (wanted.length === 0) return [];
  const rows = await db
    .selectFrom('source')
    .select([...SUMMARY_COLUMNS])
    .where('id', 'in', wanted)
    .orderBy('id')
    .execute();
  const tags = await tagRefsOf(
    db,
    'source',
    rows.map((row) => row.id),
  );
  return rows.map((row) => sourceSummary(row, tags.get(row.id) ?? []));
}

/** Title and trash state of linked sources (`Included.link_targets`, UN-READ-05). */
export async function sourceLinkTargets(db: Db, ids: readonly string[]) {
  if (ids.length === 0) return new Map<string, { title: string; trashed: boolean }>();
  const rows = await db
    .selectFrom('source')
    .select(['id', 'title', 'trashed_at'])
    .where('id', 'in', [...new Set(ids)])
    .execute();
  return new Map(
    rows.map((row) => [row.id, { title: row.title, trashed: row.trashed_at !== null }]),
  );
}

export type SourceSort = 'title' | '-title' | '-updated_at';

export interface SourceListOptions {
  limit: number;
  cursor: string | undefined;
  key: Buffer;
  principalId: string;
  q: string | undefined;
  tagIds: readonly string[];
  types: readonly string[];
  sort: SourceSort;
}

/** Escapes `\`, `%` and `_` so that a search text is matched literally by `ILIKE … ESCAPE '\'`. */
export function likePattern(text: string): string {
  return `%${text.replaceAll('\\', '\\\\').replaceAll('%', '\\%').replaceAll('_', '\\_')}%`;
}

export async function listSources(db: Db, options: SourceListOptions) {
  const binding: CursorBinding = {
    operation: 'source.list',
    params: {
      q: options.q,
      tag_id: [...options.tagIds].sort(),
      type: [...options.types].sort(),
      sort: options.sort,
    },
    principalId: options.principalId,
  };
  const after =
    options.cursor === undefined ? undefined : decodeCursor(options.key, binding, options.cursor);

  const byTime = options.sort === '-updated_at';
  // The title takes part in the order and the cursor as its first TEXT_KEY_LENGTH code points.
  const titleKey = sql`left(lower(s.title), ${TEXT_KEY_LENGTH})`;
  const descending = options.sort.startsWith('-');
  const sortKey = byTime
    ? sql<string>`to_char(s.updated_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`
    : sql<string>`left(lower(s.title), ${TEXT_KEY_LENGTH})`;

  let query = db
    .selectFrom('source as s')
    .select([
      's.id',
      's.type',
      's.title',
      's.authors',
      's.year',
      's.url',
      's.language',
      's.revision',
      's.created_at',
      's.updated_at',
      sortKey.as('sort_key'),
    ])
    .where('s.trashed_at', 'is', null);
  if (options.q !== undefined) {
    const pattern = likePattern(options.q);
    query = query.where(
      sql<boolean>`(s.title ilike ${pattern} escape '\\'
        or exists (select 1 from unnest(s.authors) as author where author ilike ${pattern} escape '\\'))`,
    );
  }
  if (options.types.length > 0) query = query.where('s.type', 'in', [...options.types]);
  // Every tag must be carried (AND); an unknown or trashed tag matches nothing (UN-EDIT-09).
  for (const tagId of options.tagIds) {
    query = query.where(
      sql<boolean>`exists (select 1 from source_tag st join tag t on t.id = st.tag_id
        where st.source_id = s.id and st.tag_id = ${tagId}::uuid and t.trashed_at is null)`,
    );
  }
  if (after !== undefined) {
    const [key, id] = after;
    if (typeof key !== 'string' || typeof id !== 'string') {
      throw new Error('cursor position of the wrong shape');
    }
    const column = byTime ? sql`s.updated_at` : titleKey;
    const value = byTime ? sql`${key}::timestamptz` : sql`${key}`;
    query = query.where(
      descending
        ? sql<boolean>`(${column}, s.id) < (${value}, ${id}::uuid)`
        : sql<boolean>`(${column}, s.id) > (${value}, ${id}::uuid)`,
    );
  }
  const column = byTime ? sql`s.updated_at` : titleKey;
  query = query
    .orderBy(column, descending ? 'desc' : 'asc')
    .orderBy('s.id', descending ? 'desc' : 'asc');

  const rows = await query.limit(options.limit + 1).execute();
  const page = rows.slice(0, options.limit);
  const last = page[page.length - 1];
  const tags = await tagRefsOf(
    db,
    'source',
    page.map((row) => row.id),
  );
  return {
    items: page.map((row) => sourceSummary(row, tags.get(row.id) ?? [])),
    next_cursor:
      rows.length > options.limit && last !== undefined
        ? encodeCursor(options.key, binding, [last.sort_key, last.id])
        : null,
  };
}

// ----------------------------------------------------------------------------------- claims

interface CitationOut {
  id: string;
  kind: string;
  stance: string;
  passage: string | null;
  note: string | null;
  sources: { source_id: string; locator: object | null }[];
}

interface ClaimRow {
  id: string;
  section_id: string;
  article_id: string;
  text: string;
  created_at: Date;
  updated_at: Date;
}

/** The citations attached to the given claims, in document order, with their sources in order. */
async function citationsOfClaims(
  db: Db,
  claimIds: readonly string[],
): Promise<Map<string, CitationOut[]>> {
  const byClaim = new Map<string, CitationOut[]>();
  if (claimIds.length === 0) return byClaim;
  const citations = await db
    .selectFrom('citation')
    .select(['id', 'claim_id', 'kind', 'stance', 'passage', 'note', 'ordinal'])
    .where('claim_id', 'in', [...claimIds])
    .orderBy('claim_id')
    .orderBy('ordinal')
    .execute();
  if (citations.length === 0) return byClaim;
  const sources = await db
    .selectFrom('citation_source')
    .select(['citation_id', 'position', 'source_id', 'locator_json'])
    .where(
      'citation_id',
      'in',
      citations.map((citation) => citation.id),
    )
    .orderBy('citation_id')
    .orderBy('position')
    .execute();
  const sourcesOf = new Map<string, CitationOut['sources']>();
  for (const row of sources) {
    const list = sourcesOf.get(row.citation_id) ?? [];
    list.push({ source_id: row.source_id, locator: row.locator_json });
    sourcesOf.set(row.citation_id, list);
  }
  for (const citation of citations) {
    if (citation.claim_id === null) continue;
    const list = byClaim.get(citation.claim_id) ?? [];
    list.push({
      id: citation.id,
      kind: citation.kind,
      stance: citation.stance,
      passage: citation.passage,
      note: citation.note,
      sources: sourcesOf.get(citation.id) ?? [],
    });
    byClaim.set(citation.claim_id, list);
  }
  return byClaim;
}

/**
 * The `ETag` token of a claim: a digest of the representation it stands for, so it changes exactly
 * when what the claim says or cites changes (claims have no revisions of their own: they are
 * derived from the section body, provenance-1.md §1, decision G-1).
 */
function claimToken(claim: Omit<ClaimRepresentation, 'revision'>): string {
  return createHash('sha256').update(canonicalJson(claim)).digest('base64url');
}

export interface ClaimRepresentation {
  id: string;
  revision: string;
  article_id: string;
  section_id: string;
  text: string;
  citations: CitationOut[];
  disputed: boolean;
  created_at: string;
  updated_at: string;
}

/** The claims that are the target of a live `disputes` relationship (card v0.2-8, D-018). */
async function disputedByRelationship(db: Db, ids: readonly string[]): Promise<Set<string>> {
  if (ids.length === 0) return new Set();
  const rows = await db
    .selectFrom('relationship')
    .select('target_id')
    .where('type', '=', 'disputes')
    .where('trashed_at', 'is', null)
    .where('target_id', 'in', [...ids])
    .execute();
  return new Set(rows.map((row) => row.target_id));
}

function claimRepresentation(
  row: ClaimRow,
  citations: CitationOut[],
  disputedByEdge: boolean,
): ClaimRepresentation {
  const body = {
    id: row.id,
    article_id: row.article_id,
    section_id: row.section_id,
    text: row.text,
    citations,
    // A `contradicts` citation (D-015) or a `disputes` relationship (D-018) disputes the claim.
    disputed: disputedByEdge || citations.some((citation) => citation.stance === 'contradicts'),
    created_at: iso(row.created_at),
    updated_at: iso(row.updated_at),
  };
  return { ...body, revision: claimToken(body) };
}

/** One claim with its citations, or `undefined` when it, its section or its article is gone. */
export async function getClaim(db: Db, id: string): Promise<ClaimRepresentation | undefined> {
  const row = await db
    .selectFrom('claim as c')
    .innerJoin('section as s', 's.id', 'c.section_id')
    .innerJoin('article as a', 'a.id', 's.article_id')
    .select(['c.id', 'c.section_id', 's.article_id', 'c.text', 'c.created_at', 'c.updated_at'])
    .where('c.id', '=', id)
    .where('s.trashed_at', 'is', null)
    .where('a.trashed_at', 'is', null)
    .executeTakeFirst();
  if (row === undefined) return undefined;
  const citations = await citationsOfClaims(db, [id]);
  const disputed = await disputedByRelationship(db, [id]);
  return claimRepresentation(row, citations.get(id) ?? [], disputed.has(id));
}

export interface ClaimListOptions {
  limit: number;
  cursor: string | undefined;
  key: Buffer;
  principalId: string;
  articleId: string | undefined;
  sectionId: string | undefined;
  sourceId: string | undefined;
}

/**
 * Claims of live sections: by article, then section order (depth-first, siblings by position and
 * ID), then position in the body, then ID. The section order is a path key computed per request
 * (`position` zero-padded, then the section ID, joined by `/`), so keyset pagination stays exact
 * while sections are moved between pages.
 */
export async function listClaims(db: Db, options: ClaimListOptions) {
  const binding: CursorBinding = {
    operation: 'claim.list',
    params: {
      article_id: options.articleId,
      section_id: options.sectionId,
      source_id: options.sourceId,
    },
    principalId: options.principalId,
  };
  const after =
    options.cursor === undefined ? undefined : decodeCursor(options.key, binding, options.cursor);

  // A section filter bounds the tree to the article of that section.
  let articleScope = options.articleId;
  if (options.sectionId !== undefined) {
    const section = await db
      .selectFrom('section')
      .select('article_id')
      .where('id', '=', options.sectionId)
      .executeTakeFirst();
    if (section === undefined) return { items: [], next_cursor: null };
    if (articleScope !== undefined && articleScope !== section.article_id) {
      return { items: [], next_cursor: null };
    }
    articleScope = section.article_id;
  }

  let keyset = sql``;
  if (after !== undefined) {
    const [articleId, path, ordinal, claimId] = after;
    if (
      typeof articleId !== 'string' ||
      typeof path !== 'string' ||
      typeof ordinal !== 'number' ||
      typeof claimId !== 'string'
    ) {
      throw new Error('cursor position of the wrong shape');
    }
    keyset = sql`and (tree.article_id, tree.path collate "C", cl.ordinal, cl.id)
      > (${articleId}::uuid, ${path} collate "C", ${ordinal}::int, ${claimId}::uuid)`;
  }
  const inArticle =
    articleScope === undefined ? sql`` : sql`and s.article_id = ${articleScope}::uuid`;
  const hasClaims =
    articleScope === undefined
      ? sql`and exists (select 1 from claim c0 join section s0 on s0.id = c0.section_id
                         where s0.article_id = s.article_id)`
      : sql``;
  const inSection =
    options.sectionId === undefined ? sql`` : sql`and cl.section_id = ${options.sectionId}::uuid`;
  const bySource =
    options.sourceId === undefined
      ? sql``
      : sql`and exists (select 1 from citation ci
                          join citation_source cs on cs.citation_id = ci.id
                         where ci.claim_id = cl.id and cs.source_id = ${options.sourceId}::uuid)`;

  const result = await sql<{
    id: string;
    section_id: string;
    article_id: string;
    path: string;
    ordinal: number;
    text: string;
    created_at: Date;
    updated_at: Date;
  }>`
    with recursive tree (id, article_id, path) as (
      select s.id, s.article_id, lpad(s.position::text, 10, '0') || s.id::text
        from section s join article a on a.id = s.article_id
       where s.parent_section_id is null and s.trashed_at is null and a.trashed_at is null
         ${inArticle} ${hasClaims}
      union all
      select c.id, c.article_id, tree.path || '/' || lpad(c.position::text, 10, '0') || c.id::text
        from section c join tree on c.parent_section_id = tree.id
       where c.trashed_at is null
    )
    select cl.id, cl.section_id, tree.article_id, tree.path, cl.ordinal, cl.text,
           cl.created_at, cl.updated_at
      from claim cl join tree on tree.id = cl.section_id
     where true ${inSection} ${bySource} ${keyset}
     order by tree.article_id, tree.path collate "C", cl.ordinal, cl.id
     limit ${options.limit + 1}`.execute(db);

  const rows = result.rows;
  const page = rows.slice(0, options.limit);
  const citations = await citationsOfClaims(
    db,
    page.map((row) => row.id),
  );
  const disputed = await disputedByRelationship(
    db,
    page.map((row) => row.id),
  );
  const last = page[page.length - 1];
  return {
    items: page.map((row) =>
      claimRepresentation(row, citations.get(row.id) ?? [], disputed.has(row.id)),
    ),
    next_cursor:
      rows.length > options.limit && last !== undefined
        ? encodeCursor(options.key, binding, [last.article_id, last.path, last.ordinal, last.id])
        : null,
  };
}
