import {
  composeDocument,
  coverageCounts,
  coverageOf,
  extractReferences,
  parseDocument,
  type DocumentNode,
} from '@noetelia/content';
import { sql, type Kysely } from 'kysely';

import type { DatabaseSchema, Language } from '../db/database.ts';
import {
  decodeCursor,
  encodeCursor,
  TEXT_KEY_LENGTH,
  type CursorBinding,
} from '../http/pagination.ts';
import { sourceLinkTargets, sourceSummaries } from './read-provenance.ts';
import { depthFirst, DIALECT_VERSION } from './save.ts';
import { tagRefsOf, type TagRef } from './tags.ts';

/**
 * Read models of articles and sections: the representations of `spec/openapi/v1.yaml`
 * (`ArticleSummary`, `Article`, `Section`). Content is canonical source plus the stored normalized
 * AST — never HTML, and nothing is fetched from outside (D-012, NFR-SEC-005). A trashed article
 * and the sections of a trashed article are invisible: the same `404` as a missing one (D-3).
 */

type Db = Kysely<DatabaseSchema>;

const iso = (date: Date): string => date.toISOString();

export interface RichText {
  source: string;
  ast: unknown;
}

export interface FolderRef {
  id: string;
  name: string;
  path: { id: string; name: string }[];
}

/** Folder references with their breadcrumb from the root folder (UN-LIB-04). */
export async function folderRefs(db: Db, ids: readonly string[]): Promise<Map<string, FolderRef>> {
  const wanted = [...new Set(ids)];
  const refs = new Map<string, FolderRef>();
  if (wanted.length === 0) return refs;
  const rows = await sql<{ origin: string; id: string; name: string; depth: number }>`
    with recursive chain (origin, id, parent_id, name, depth) as (
      select id, id, parent_id, name, 1 from folder where id = any(${wanted}::uuid[])
      union all
      select chain.origin, f.id, f.parent_id, f.name, chain.depth + 1
        from folder f join chain on f.id = chain.parent_id
    )
    select origin, id, name, depth::int as depth from chain order by origin, depth desc`.execute(
    db,
  );
  for (const row of rows.rows) {
    const ref = refs.get(row.origin) ?? { id: row.origin, name: row.name, path: [] };
    ref.path.push({ id: row.id, name: row.name });
    refs.set(row.origin, ref);
  }
  // `order by depth desc` lists the root first and the folder itself last.
  for (const ref of refs.values()) ref.name = ref.path[ref.path.length - 1]?.name ?? ref.name;
  return refs;
}

function homeFolder(refs: Map<string, FolderRef>, id: string): FolderRef {
  return refs.get(id) ?? { id, name: '', path: [] };
}

// ------------------------------------------------------------------------------------ sections

interface SectionRow {
  id: string;
  article_id: string;
  parent_section_id: string | null;
  position: number;
  title: string;
  summary_source: string | null;
  summary_ast: object | null;
  body_source: string;
  body_ast: object;
  /** The author's formatting of the section (`0010_document_layout`), `null` when canonical. */
  layout: object | null;
  language: Language | null;
  revision: string;
  created_at: Date;
  updated_at: Date;
}

const SECTION_COLUMNS = [
  'id',
  'article_id',
  'parent_section_id',
  'position',
  'title',
  'summary_source',
  'summary_ast',
  'body_source',
  'body_ast',
  'layout',
  'language',
  'revision',
  'created_at',
  'updated_at',
] as const;

export function sectionRepresentation(row: SectionRow, depth: number) {
  return {
    id: row.id,
    revision: row.revision,
    article_id: row.article_id,
    parent_id: row.parent_section_id,
    position: row.position,
    depth,
    title: row.title,
    summary:
      row.summary_source === null || row.summary_ast === null
        ? null
        : { source: row.summary_source, ast: row.summary_ast },
    body: { source: row.body_source, ast: row.body_ast },
    language: row.language,
    coverage: coverageOf(coverageCounts(row.body_ast as DocumentNode)),
    created_at: iso(row.created_at),
    updated_at: iso(row.updated_at),
  };
}

async function liveSections(db: Db, articleId: string): Promise<SectionRow[]> {
  return db
    .selectFrom('section')
    .select([...SECTION_COLUMNS])
    .where('article_id', '=', articleId)
    .where('trashed_at', 'is', null)
    .execute();
}

/** One section with its depth, or `undefined` when it or its article is missing or trashed. */
export async function getSection(db: Db, id: string) {
  const row = (await db
    .selectFrom('section')
    .innerJoin('article', 'article.id', 'section.article_id')
    .select(SECTION_COLUMNS.map((column) => `section.${column}` as const))
    .where('section.id', '=', id)
    .where('section.trashed_at', 'is', null)
    .where('article.trashed_at', 'is', null)
    .executeTakeFirst()) as SectionRow | undefined;
  if (row === undefined) return undefined;
  const ordered = depthFirst(await liveSections(db, row.article_id));
  const depth = ordered.find((entry) => entry.row.id === id)?.depth ?? 1;
  return sectionRepresentation(row, depth);
}

export interface SectionPage {
  items: ReturnType<typeof sectionRepresentation>[];
  next_cursor: string | null;
}

/**
 * The sections of one article, depth-first with siblings by position then ID. The cursor holds the
 * path of (position, ID) pairs of the last item, so the page after it is well-defined even if that
 * section was moved or deleted in the meantime.
 */
export async function listSections(
  db: Db,
  articleId: string,
  options: { limit: number; cursor: string | undefined; key: Buffer; principalId: string },
): Promise<SectionPage | undefined> {
  const article = await db
    .selectFrom('article')
    .select('id')
    .where('id', '=', articleId)
    .where('trashed_at', 'is', null)
    .executeTakeFirst();
  if (article === undefined) return undefined;

  const binding: CursorBinding = {
    operation: 'section.list',
    params: { article_id: articleId },
    principalId: options.principalId,
  };
  const after =
    options.cursor === undefined ? undefined : decodeCursor(options.key, binding, options.cursor);

  const rows = await liveSections(db, articleId);
  const ordered = depthFirst(rows);
  const byId = new Map(rows.map((row) => [row.id, row]));
  const pathOf = (id: string): (string | number)[] => {
    const path: (string | number)[] = [];
    for (let at = byId.get(id); at !== undefined; at = byId.get(at.parent_section_id ?? '')) {
      path.unshift(at.position, at.id);
    }
    return path;
  };
  const compare = (a: readonly (string | number)[], b: readonly (string | number)[]): number => {
    for (let i = 0; i < Math.min(a.length, b.length); i += 1) {
      const x = a[i];
      const y = b[i];
      if (x === y) continue;
      return (x ?? 0) < (y ?? 0) ? -1 : 1;
    }
    return a.length - b.length;
  };
  const entries = ordered.map((entry) => ({ ...entry, path: pathOf(entry.row.id) }));
  const rest =
    after === undefined ? entries : entries.filter((entry) => compare(entry.path, after) > 0);
  const page = rest.slice(0, options.limit);
  const last = page[page.length - 1];
  return {
    items: page.map((entry) => sectionRepresentation(entry.row, entry.depth)),
    next_cursor:
      rest.length > options.limit && last !== undefined
        ? encodeCursor(options.key, binding, last.path)
        : null,
  };
}

// ------------------------------------------------------------------------------------ articles

interface ArticleRow {
  id: string;
  title: string;
  description: string;
  language: Language;
  home_folder_id: string;
  tldr_source: string | null;
  tldr_ast: object | null;
  layout?: object | null;
  revision: string;
  created_at: Date;
  updated_at: Date;
}

function summaryOf(row: ArticleRow, folders: Map<string, FolderRef>, tags: readonly TagRef[]) {
  return {
    id: row.id,
    revision: row.revision,
    title: row.title,
    description: row.description,
    language: row.language,
    home_folder: homeFolder(folders, row.home_folder_id),
    tags: [...tags],
    created_at: iso(row.created_at),
    updated_at: iso(row.updated_at),
  };
}

export type ArticleSort = '-updated_at' | 'updated_at' | 'title' | '-title';

export interface ArticleListOptions {
  limit: number;
  cursor: string | undefined;
  key: Buffer;
  principalId: string;
  folderId: string | undefined;
  descendants: boolean;
  homeOnly: boolean;
  tagIds: readonly string[];
  language: Language | undefined;
  sort: ArticleSort;
}

/** Folder scope of a filter: the folder itself, or with its live descendants (FR-ORG-002). */
export function folderScope(folderId: string, descendants: boolean) {
  return descendants
    ? sql`(
        with recursive scope (id) as (
          select id from folder where id = ${folderId} and trashed_at is null
          union all
          select f.id from folder f join scope on f.parent_id = scope.id where f.trashed_at is null
        )
        select id from scope)`
    : sql`(select id from folder where id = ${folderId} and trashed_at is null)`;
}

export async function listArticles(db: Db, options: ArticleListOptions) {
  const binding: CursorBinding = {
    operation: 'article.list',
    params: {
      folder_id: options.folderId,
      descendants: options.folderId === undefined ? undefined : options.descendants,
      home_only: options.folderId === undefined ? undefined : options.homeOnly,
      tag_id: [...options.tagIds].sort(),
      language: options.language,
      sort: options.sort,
    },
    principalId: options.principalId,
  };
  const after =
    options.cursor === undefined ? undefined : decodeCursor(options.key, binding, options.cursor);

  const descending = options.sort.startsWith('-');
  const byTitle = options.sort.endsWith('title');
  // The title takes part in the order and the cursor as its first TEXT_KEY_LENGTH code points.
  const titleKey = sql`left(a.title, ${TEXT_KEY_LENGTH})`;
  const sortKey = byTitle
    ? sql<string>`left(a.title, ${TEXT_KEY_LENGTH})`
    : sql<string>`to_char(a.updated_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;

  const scope =
    options.folderId === undefined ? undefined : folderScope(options.folderId, options.descendants);
  let query = db
    .selectFrom('article as a')
    .select([
      'a.id',
      'a.title',
      'a.description',
      'a.language',
      'a.home_folder_id',
      'a.tldr_source',
      'a.tldr_ast',
      'a.revision',
      'a.created_at',
      'a.updated_at',
      sortKey.as('sort_key'),
      scope === undefined
        ? sql<boolean>`false`.as('cross_listed')
        : sql<boolean>`not (a.home_folder_id in ${scope})`.as('cross_listed'),
    ])
    .where('a.trashed_at', 'is', null);
  if (options.language !== undefined) query = query.where('a.language', '=', options.language);
  if (scope !== undefined) {
    query = query.where(
      options.homeOnly
        ? sql<boolean>`a.home_folder_id in ${scope}`
        : sql<boolean>`(a.home_folder_id in ${scope} or exists (
            select 1 from article_cross_listing cl
             where cl.article_id = a.id and cl.folder_id in ${scope}))`,
    );
  }
  // Every tag must be carried (AND, UN-LIB-05); an unknown or trashed tag matches nothing.
  for (const tagId of options.tagIds) {
    query = query.where(
      sql<boolean>`exists (select 1 from article_tag at join tag t on t.id = at.tag_id
        where at.article_id = a.id and at.tag_id = ${tagId}::uuid and t.trashed_at is null)`,
    );
  }
  if (after !== undefined) {
    const [key, id] = after;
    if (typeof key !== 'string' || typeof id !== 'string') {
      throw new Error('cursor position of the wrong shape');
    }
    const keyValue = byTitle ? sql`${key}` : sql`${key}::timestamptz`;
    query = query.where(
      descending
        ? sql<boolean>`(${byTitle ? titleKey : sql`a.updated_at`}, a.id) < (${keyValue}, ${id}::uuid)`
        : sql<boolean>`(${byTitle ? titleKey : sql`a.updated_at`}, a.id) > (${keyValue}, ${id}::uuid)`,
    );
  }
  query = descending
    ? query.orderBy(byTitle ? titleKey : sql`a.updated_at`, 'desc').orderBy('a.id', 'desc')
    : query.orderBy(byTitle ? titleKey : sql`a.updated_at`, 'asc').orderBy('a.id', 'asc');

  const rows = await query.limit(options.limit + 1).execute();
  const page = rows.slice(0, options.limit);
  const [folders, tags] = await Promise.all([
    folderRefs(
      db,
      page.map((row) => row.home_folder_id),
    ),
    tagRefsOf(
      db,
      'article',
      page.map((row) => row.id),
    ),
  ]);
  const last = page[page.length - 1];
  return {
    items: page.map((row) => ({
      ...summaryOf(row as ArticleRow, folders, tags.get(row.id) ?? []),
      ...(options.folderId === undefined ? {} : { cross_listed: row.cross_listed }),
    })),
    next_cursor:
      rows.length > options.limit && last !== undefined
        ? encodeCursor(options.key, binding, [last.sort_key, last.id])
        : null,
  };
}

const MEDIA_KIND: Record<string, 'raster' | 'vector' | 'video' | 'audio' | 'document'> = {
  'image/svg+xml': 'vector',
  'video/mp4': 'video',
  'audio/mp4': 'audio',
  'application/pdf': 'document',
};

function descriptorKind(mediaType: string) {
  return MEDIA_KIND[mediaType] ?? (mediaType.startsWith('image/') ? 'raster' : 'document');
}

interface RenditionLike {
  rendition: string;
  width: number;
  height: number;
  media_type: string;
}

function renditionsOf(value: unknown): RenditionLike[] {
  if (!Array.isArray(value)) return [];
  return value.filter(
    (entry): entry is RenditionLike =>
      typeof entry === 'object' &&
      entry !== null &&
      typeof (entry as RenditionLike).rendition === 'string' &&
      Number.isInteger((entry as RenditionLike).width) &&
      Number.isInteger((entry as RenditionLike).height) &&
      typeof (entry as RenditionLike).media_type === 'string',
  );
}

/** `included`: resolved link targets and available media of the returned content (UN-READ-05/08). */
async function includedOf(db: Db, asts: readonly DocumentNode[]) {
  const links = new Map<string, { kind: string; id: string }>();
  const media = new Map<string, string>();
  const cited = new Set<string>();
  for (const ast of asts) {
    const refs = extractReferences(ast);
    for (const link of refs.links) links.set(`${link.kind}:${link.id}`, link);
    for (const ref of refs.media) media.set(ref.id, ref.id);
    for (const id of refs.sources) cited.add(id);
  }
  const articleIds = [...links.values()].filter((l) => l.kind === 'article').map((l) => l.id);
  const sectionIds = [...links.values()].filter((l) => l.kind === 'section').map((l) => l.id);
  const sourceIds = [...links.values()].filter((l) => l.kind === 'source').map((l) => l.id);
  const [articles, sections, mediaRows, linkedSources, citedSources] = await Promise.all([
    articleIds.length === 0
      ? []
      : db
          .selectFrom('article')
          .select(['id', 'title', 'trashed_at'])
          .where('id', 'in', articleIds)
          .execute(),
    sectionIds.length === 0
      ? []
      : db
          .selectFrom('section')
          .innerJoin('article', 'article.id', 'section.article_id')
          .select([
            'section.id as id',
            'section.title as title',
            'section.trashed_at as trashed_at',
            'article.trashed_at as article_trashed_at',
          ])
          .where('section.id', 'in', sectionIds)
          .execute(),
    media.size === 0
      ? []
      : db
          .selectFrom('media')
          .select(['id', 'media_type', 'byte_size', 'renditions', 'created_at'])
          .where('id', 'in', [...media.keys()])
          .where('state', '=', 'live')
          .where('missing_since', 'is', null)
          .execute(),
    sourceLinkTargets(db, sourceIds),
    sourceSummaries(db, [...cited]),
  ]);
  const articleById = new Map(articles.map((row) => [row.id, row]));
  const sectionById = new Map(sections.map((row) => [row.id, row]));

  const link_targets = [...links.values()].flatMap((link) => {
    if (link.kind === 'article') {
      const row = articleById.get(link.id);
      return [
        {
          entity_type: 'article',
          id: link.id,
          ...(row === undefined ? {} : { title: row.title }),
          state: row === undefined ? 'unavailable' : row.trashed_at === null ? 'live' : 'trashed',
        },
      ];
    }
    if (link.kind === 'section') {
      const row = sectionById.get(link.id);
      return [
        {
          entity_type: 'section',
          id: link.id,
          ...(row === undefined ? {} : { title: row.title }),
          state:
            row === undefined
              ? 'unavailable'
              : row.trashed_at === null && row.article_trashed_at === null
                ? 'live'
                : 'trashed',
        },
      ];
    }
    if (link.kind === 'source') {
      const row = linkedSources.get(link.id);
      return [
        {
          entity_type: 'source',
          id: link.id,
          ...(row === undefined ? {} : { title: row.title.slice(0, 300) }),
          state: row === undefined ? 'unavailable' : row.trashed ? 'trashed' : 'live',
        },
      ];
    }
    return []; // objectives and paths are not entity types of this contract version
  });

  return {
    link_targets,
    sources: citedSources,
    media: mediaRows
      .filter((row) => row.media_type !== null)
      .map((row) => ({
        id: row.id,
        media_type: row.media_type ?? '',
        kind: descriptorKind(row.media_type ?? ''),
        byte_size: Number(row.byte_size ?? 0),
        renditions: renditionsOf(row.renditions),
        created_at: iso(row.created_at),
      })),
  };
}

async function latestRevision(db: Db, articleId: string) {
  const row = await db
    .selectFrom('revision as r')
    .leftJoin('principal as p', 'p.id', 'r.principal_id')
    .select([
      'r.id',
      'r.number',
      'r.created_at',
      'r.change_class',
      'r.reason',
      'r.changed',
      'r.principal_id',
      'p.kind as principal_kind',
      'p.display_name as principal_name',
    ])
    .where('r.entity_type', '=', 'article')
    .where('r.entity_id', '=', articleId)
    .orderBy('r.number', 'desc')
    .limit(1)
    .executeTakeFirst();
  if (row === undefined || row.principal_id === null || row.principal_kind === null) return null;
  return {
    id: row.id,
    entity_type: 'article',
    entity_id: articleId,
    number: row.number,
    created_at: iso(row.created_at),
    principal: {
      id: row.principal_id,
      type: row.principal_kind,
      display_name:
        row.principal_name ?? (row.principal_kind === 'session' ? 'Owner' : row.principal_kind),
    },
    change_class: row.change_class,
    reason: row.reason,
    restores: null,
    changed: row.changed,
  };
}

export interface ArticleReadOptions {
  document: boolean;
}

/** The whole article with its section tree, or `undefined` when missing or trashed. */
export async function getArticle(db: Db, id: string, options: ArticleReadOptions) {
  const row = (await db
    .selectFrom('article')
    .select([
      'id',
      'title',
      'description',
      'language',
      'home_folder_id',
      'tldr_source',
      'tldr_ast',
      'layout',
      'revision',
      'created_at',
      'updated_at',
    ])
    .where('id', '=', id)
    .where('trashed_at', 'is', null)
    .executeTakeFirst()) as ArticleRow | undefined;
  if (row === undefined) return undefined;

  const [folders, tags, cross, rows, latest] = await Promise.all([
    folderRefs(db, [row.home_folder_id]),
    tagRefsOf(db, 'article', [id]),
    db
      .selectFrom('article_cross_listing')
      .select('folder_id')
      .where('article_id', '=', id)
      .orderBy('folder_id')
      .execute(),
    liveSections(db, id),
    latestRevision(db, id),
  ]);
  const ordered = depthFirst(rows);
  const sections = ordered.map((entry) => sectionRepresentation(entry.row, entry.depth));
  const totals = ordered.reduce(
    (sum, entry) => {
      const counts = coverageCounts(entry.row.body_ast as DocumentNode);
      return { eligible: sum.eligible + counts.eligible, cited: sum.cited + counts.cited };
    },
    { eligible: 0, cited: 0 },
  );
  const asts = [
    ...(row.tldr_ast === null ? [] : [row.tldr_ast as DocumentNode]),
    ...ordered.map((entry) => entry.row.body_ast as DocumentNode),
  ];

  let document: object | undefined;
  if (options.document) {
    // The author's own formatting is kept (`layout`); without it the document is canonical.
    const source = composeDocument({
      tldr: row.tldr_source,
      layout: row.layout ?? null,
      sections: ordered.map((entry) => ({
        level: entry.depth,
        title: entry.row.title,
        body: entry.row.body_source,
        layout: entry.row.layout,
      })),
    });
    const parsed = parseDocument(source);
    const lines = parsed.ok ? parsed.document.sections.map((section) => section.line) : [];
    document = {
      source,
      dialect_version: DIALECT_VERSION,
      headings: ordered.map((entry, index) => ({
        index,
        section_id: entry.row.id,
        level: entry.depth,
        line: lines[index] ?? 1,
      })),
    };
  }

  return {
    ...summaryOf(row, folders, tags.get(id) ?? []),
    cross_listing_folder_ids: cross.map((entry) => entry.folder_id),
    tldr:
      row.tldr_source === null || row.tldr_ast === null
        ? null
        : { source: row.tldr_source, ast: row.tldr_ast },
    sections,
    coverage: coverageOf(totals),
    latest_revision: latest,
    ...(document === undefined ? {} : { document }),
    included: await includedOf(db, asts),
  };
}
