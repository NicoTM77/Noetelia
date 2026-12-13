import { createHash } from 'node:crypto';

import { extractReferences, type DocumentNode, type SourcePin } from '@noetelia/content';
import { sql, type Transaction } from 'kysely';

import { appendAudit } from '../audit/audit.ts';
import type { ChangeClass, DatabaseSchema, Language } from '../db/database.ts';
import { ApiError, type ValidationItem } from '../http/problem.ts';
import { pinsOf, recordProvenance } from './provenance.ts';
import type { PreparedText } from './text.ts';

/**
 * The shared revision writer of articles and sections (docs/DATA_MODEL.md §5; CON-009: REST and
 * MCP handlers must not bypass it). One call runs inside the caller's transaction and writes, or
 * writes nothing:
 *
 *  - the article / section rows with canonical source and normalized AST,
 *  - one full-snapshot revision per changed section and the article revision whose snapshot is the
 *    manifest of its section versions (D-013, D-052),
 *  - the media references of every written section revision (`media_reference`,
 *    MEDIA_STORAGE.md §6.1), after locking the referenced media rows,
 *  - the new revision tokens (the `ETag`s) of every affected article, and the audit entry.
 *
 * Section IDs never change on edits or moves; positions are explicit and mutable (D-013).
 */

type Trx = Transaction<DatabaseSchema>;

export const MAX_SECTIONS_PER_ARTICLE = 500;
/** Depth of a section equals its heading level in the document view (§14.3): ATX goes to 6. */
export const MAX_SECTION_DEPTH = 6;
export const DIALECT_VERSION = '1.0';

export interface WriteContext {
  readonly now: Date;
  readonly principalId: string;
}

export interface ChangeMeta {
  readonly changeClass: ChangeClass;
  readonly reason: string | null;
}

export interface PlannedSection {
  readonly id: string;
  readonly parentId: string | null;
  readonly position: number;
  readonly title: string;
  readonly summary: PreparedText | null;
  readonly body: PreparedText;
  readonly language: Language | null;
}

export interface ArticleDraft {
  readonly id: string;
  readonly title: string;
  readonly description: string;
  readonly language: Language;
  readonly homeFolderId: string;
  readonly crossListingFolderIds: readonly string[];
  /** The tags assigned with the article (they are audit-logged, not part of a revision). */
  readonly tagCount?: number;
  readonly tldr: PreparedText | null;
  /** Parents before children. */
  readonly sections: readonly PlannedSection[];
}

export interface ArticleRevisionChange {
  readonly articleId: string;
  /** The article token after the write. */
  readonly revision: string;
  /** The article token immediately before the write; absent for a new article. */
  readonly previousRevision: string | undefined;
  readonly revisionId: string;
  readonly revisionNumber: number;
}

export async function newIds(trx: Trx, count: number): Promise<string[]> {
  if (count === 0) return [];
  const rows = await sql<{ id: string }>`
    select uuidv7() as id from generate_series(1, ${count}::int)`.execute(trx);
  return rows.rows.map((row) => row.id);
}

function invalidReference(path: string, message: string): ApiError {
  return new ApiError('invalid_request', {
    errors: [{ location: 'body', path, code: 'invalid_reference', message }],
  });
}

function domainRule(status: 'invalid_request' | 'state_conflict', path: string, message: string) {
  const item: ValidationItem = { location: 'body', path, code: 'domain_rule', message };
  return new ApiError(status, { errors: [item] });
}

/** Opaque token of a section: the ID of its latest revision. */
export function sectionToken(revisionId: string): string {
  return revisionId;
}

interface TreeRow {
  readonly id: string;
  readonly parent_section_id: string | null;
  readonly position: number;
  readonly revision: string;
}

/** Depth-first order, siblings by position then ID (§7 ordering ends with the ID). */
export function depthFirst<
  T extends { id: string; parent_section_id: string | null; position: number },
>(rows: readonly T[]): { row: T; depth: number }[] {
  const children = new Map<string | null, T[]>();
  for (const row of rows) {
    const list = children.get(row.parent_section_id) ?? [];
    list.push(row);
    children.set(row.parent_section_id, list);
  }
  for (const list of children.values()) {
    list.sort((a, b) => a.position - b.position || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  }
  const out: { row: T; depth: number }[] = [];
  const visit = (parent: string | null, depth: number): void => {
    for (const row of children.get(parent) ?? []) {
      out.push({ row, depth });
      visit(row.id, depth + 1);
    }
  };
  visit(null, 1);
  return out;
}

async function loadTree(trx: Trx, articleId: string): Promise<TreeRow[]> {
  return trx
    .selectFrom('section')
    .select(['id', 'parent_section_id', 'position', 'revision'])
    .where('article_id', '=', articleId)
    .where('trashed_at', 'is', null)
    .execute();
}

/**
 * The manifest token of an article (D-013): it changes with every write to the article and to any
 * of its sections, including their order and their moves in or out.
 */
export function articleToken(articleRevisionId: string, tree: readonly TreeRow[]): string {
  const lines = depthFirst(tree).map(
    ({ row }) =>
      `${row.id}:${row.revision}:${row.parent_section_id ?? '-'}:${String(row.position)}`,
  );
  return createHash('sha256')
    .update(`${articleRevisionId}\n${lines.join('\n')}`)
    .digest('base64url');
}

async function nextNumber(
  trx: Trx,
  entityType: 'article' | 'section',
  entityId: string,
): Promise<number> {
  const row = await trx
    .selectFrom('revision')
    .select((eb) => eb.fn.max('number').as('latest'))
    .where('entity_type', '=', entityType)
    .where('entity_id', '=', entityId)
    .executeTakeFirst();
  return (row?.latest ?? 0) + 1;
}

function richText(text: PreparedText | null): { source: string; ast: object } | null {
  return text === null ? null : { source: text.source, ast: text.ast };
}

interface SectionState {
  readonly articleId: string;
  readonly parentId: string | null;
  readonly position: number;
  readonly title: string;
  readonly summary: PreparedText | null;
  readonly body: PreparedText;
  readonly language: Language | null;
}

function sectionSnapshot(state: SectionState, pins: readonly SourcePin[]): object {
  return {
    entity_type: 'section',
    article_id: state.articleId,
    parent_id: state.parentId,
    position: state.position,
    title: state.title,
    summary: richText(state.summary),
    body: richText(state.body),
    language: state.language,
    // The source revision in force for every cited source (provenance-1.md §5).
    source_pins: pins,
    dialect_version: DIALECT_VERSION,
  };
}

/**
 * Locks the referenced media rows in ID order and records the references of one section
 * revision (MEDIA_STORAGE.md §6.1). A save never *adds* a reference to media that is not `live`
 * (`attachment_unavailable`, every unusable one listed at once); it may keep a reference its
 * predecessor revision already had.
 */
export async function recordMediaReferences(
  trx: Trx,
  owner: { readonly type: 'section' | 'source'; readonly id: string },
  revisionId: string,
  mediaIds: readonly string[],
  inherited: ReadonlySet<string>,
  path = '/body_source',
): Promise<void> {
  if (mediaIds.length === 0) return;
  const ids = [...mediaIds].sort();
  const rows = await trx
    .selectFrom('media')
    .select(['id', 'state', 'missing_since'])
    .where('id', 'in', ids)
    .orderBy('id')
    .forUpdate()
    .execute();
  const byId = new Map(rows.map((row) => [row.id, row]));

  const unavailable: { id: string; reason: 'not_published' | 'retired' | 'file_missing' }[] = [];
  for (const id of ids) {
    const row = byId.get(id);
    if (row === undefined) {
      throw invalidReference(path, 'A referenced media does not exist.');
    }
    if (row.state === 'pending') unavailable.push({ id, reason: 'not_published' });
    else if (row.state !== 'live') unavailable.push({ id, reason: 'retired' });
    else if (row.missing_since !== null && !inherited.has(id)) {
      unavailable.push({ id, reason: 'file_missing' });
    }
  }
  if (unavailable.length > 0) {
    throw new ApiError('attachment_unavailable', { members: { attachments: unavailable } });
  }

  // Writers and the collector serialize on the media row: touching it clears the grace clock.
  const touched = await trx
    .updateTable('media')
    .set({ unreferenced_since: null })
    .where('id', 'in', ids)
    .where('state', '=', 'live')
    .returning('id')
    .execute();
  if (touched.length !== ids.length) {
    throw new ApiError('attachment_unavailable', {
      members: {
        attachments: ids
          .filter((id) => !touched.some((row) => row.id === id))
          .map((id) => ({ id, reason: 'retired' })),
      },
    });
  }
  await trx
    .insertInto('media_reference')
    .values(
      ids.map((id) => ({
        media_id: id,
        owner_type: owner.type,
        owner_id: owner.id,
        revision_id: revisionId,
      })),
    )
    .execute();
}

async function insertSectionRevision(
  trx: Trx,
  ctx: WriteContext,
  revisionId: string,
  sectionId: string,
  state: SectionState,
  meta: ChangeMeta,
  changed: readonly string[],
  inherited: ReadonlySet<string>,
  provenance: { readonly record: boolean; readonly confirmClaimRemoval: boolean },
): Promise<void> {
  const pins = await pinsOf(trx, state.body.ast, '/body_source');
  await trx
    .insertInto('revision')
    .values({
      id: revisionId,
      entity_type: 'section',
      entity_id: sectionId,
      number: await nextNumber(trx, 'section', sectionId),
      created_at: ctx.now,
      principal_id: ctx.principalId,
      change_class: meta.changeClass,
      reason: meta.reason,
      restores_revision_id: null,
      changed: [...changed],
      snapshot: JSON.stringify(sectionSnapshot(state, pins)),
    })
    .execute();
  await recordMediaReferences(
    trx,
    { type: 'section', id: sectionId },
    revisionId,
    state.body.refs.media.map((ref) => ref.id),
    inherited,
  );
  // The derived claim, citation and citation-source rows follow the new body (provenance-1.md §1).
  if (provenance.record) {
    await recordProvenance(trx, ctx.now, sectionId, state.body.ast, {
      confirmClaimRemoval: provenance.confirmClaimRemoval,
    });
  }
}

interface ArticleState {
  readonly id: string;
  readonly title: string;
  readonly description: string;
  readonly language: Language;
  readonly homeFolderId: string;
  readonly crossListingFolderIds: readonly string[];
  readonly tldr: { source: string; ast: object } | null;
}

/** Writes the article revision (the manifest of the section versions) and the new token. */
async function writeArticleRevision(
  trx: Trx,
  ctx: WriteContext,
  state: ArticleState,
  meta: ChangeMeta,
  changed: readonly string[],
  previousRevision: string | undefined,
): Promise<ArticleRevisionChange> {
  const tree = await loadTree(trx, state.id);
  const [revisionId] = await newIds(trx, 1);
  if (revisionId === undefined) throw new Error('no revision ID');
  const number = await nextNumber(trx, 'article', state.id);
  const token = articleToken(revisionId, tree);
  await trx
    .insertInto('revision')
    .values({
      id: revisionId,
      entity_type: 'article',
      entity_id: state.id,
      number,
      created_at: ctx.now,
      principal_id: ctx.principalId,
      change_class: meta.changeClass,
      reason: meta.reason,
      restores_revision_id: null,
      changed: [...changed],
      snapshot: JSON.stringify({
        entity_type: 'article',
        title: state.title,
        description: state.description,
        language: state.language,
        home_folder_id: state.homeFolderId,
        cross_listing_folder_ids: [...state.crossListingFolderIds],
        tldr: state.tldr,
        dialect_version: DIALECT_VERSION,
        // The manifest of section versions (D-013): `revision.get` joins each section revision.
        sections: depthFirst(tree).map(({ row }) => ({
          section_id: row.id,
          section_revision_id: row.revision,
          parent_id: row.parent_section_id,
          position: row.position,
        })),
      }),
    })
    .execute();
  await trx
    .updateTable('article')
    .set({ revision: token, updated_at: ctx.now })
    .where('id', '=', state.id)
    .execute();
  return {
    articleId: state.id,
    revision: token,
    previousRevision,
    revisionId,
    revisionNumber: number,
  };
}

/** The items for a home or cross-listing folder that is unknown or trashed (`invalid_reference`). */
export async function unusableFolderItems(
  trx: Trx,
  home: string,
  crossListing: readonly string[],
): Promise<ValidationItem[]> {
  const wanted = [...new Set([home, ...crossListing])];
  const rows = await trx
    .selectFrom('folder')
    .select('id')
    .where('id', 'in', wanted)
    .where('trashed_at', 'is', null)
    .execute();
  const usable = new Set(rows.map((row) => row.id));
  const items: ValidationItem[] = [];
  if (!usable.has(home)) {
    items.push({
      location: 'body',
      path: '/home_folder_id',
      code: 'invalid_reference',
      message: 'The folder does not exist.',
    });
  }
  crossListing.forEach((id, index) => {
    if (!usable.has(id)) {
      items.push({
        location: 'body',
        path: `/cross_listing_folder_ids/${String(index)}`,
        code: 'invalid_reference',
        message: 'The folder does not exist.',
      });
    }
  });
  return items;
}

async function assertFoldersUsable(
  trx: Trx,
  home: string,
  crossListing: readonly string[],
): Promise<void> {
  const items = await unusableFolderItems(trx, home, crossListing);
  if (items.length > 0) throw new ApiError('invalid_request', { errors: items });
}

function sectionRow(section: PlannedSection, articleId: string, revisionId: string, now: Date) {
  return {
    id: section.id,
    article_id: articleId,
    parent_section_id: section.parentId,
    position: section.position,
    title: section.title,
    summary_source: section.summary?.source ?? null,
    summary_ast: section.summary === null ? null : JSON.stringify(section.summary.ast),
    body_source: section.body.source,
    body_ast: JSON.stringify(section.body.ast),
    dialect_version: DIALECT_VERSION,
    language: section.language,
    revision: sectionToken(revisionId),
    created_at: now,
    updated_at: now,
    trashed_at: null,
  };
}

export interface NewArticleResult {
  readonly article: ArticleRevisionChange;
  /** Section ID to the ID of its first revision. */
  readonly sectionRevisions: ReadonlyMap<string, string>;
}

/** Creates an article with its first sections and their first revisions (UN-LIB-07, D-019). */
export async function saveNewArticle(
  trx: Trx,
  ctx: WriteContext,
  draft: ArticleDraft,
): Promise<NewArticleResult> {
  if (draft.sections.length > MAX_SECTIONS_PER_ARTICLE) {
    throw new ApiError('invalid_request', {
      errors: [
        {
          location: 'body',
          path: '/document/source',
          code: 'too_many_items',
          message: `An article has at most ${String(MAX_SECTIONS_PER_ARTICLE)} sections.`,
        },
      ],
    });
  }
  await assertFoldersUsable(trx, draft.homeFolderId, draft.crossListingFolderIds);

  await trx
    .insertInto('article')
    .values({
      id: draft.id,
      title: draft.title,
      description: draft.description,
      language: draft.language,
      home_folder_id: draft.homeFolderId,
      tldr_source: draft.tldr?.source ?? null,
      tldr_ast: draft.tldr === null ? null : JSON.stringify(draft.tldr.ast),
      dialect_version: DIALECT_VERSION,
      revision: 'pending',
      created_at: ctx.now,
      updated_at: ctx.now,
      trashed_at: null,
    })
    .execute();
  if (draft.crossListingFolderIds.length > 0) {
    await trx
      .insertInto('article_cross_listing')
      .values(
        [...new Set(draft.crossListingFolderIds)].map((folder) => ({
          article_id: draft.id,
          folder_id: folder,
        })),
      )
      .execute();
  }

  const revisionIds = await newIds(trx, draft.sections.length);
  const sectionRevisions = new Map<string, string>();
  for (const [index, section] of draft.sections.entries()) {
    const revisionId = revisionIds[index];
    if (revisionId === undefined) throw new Error('no revision ID');
    sectionRevisions.set(section.id, revisionId);
    await trx
      .insertInto('section')
      .values(sectionRow(section, draft.id, revisionId, ctx.now))
      .execute();
    await insertSectionRevision(
      trx,
      ctx,
      revisionId,
      section.id,
      { ...section, articleId: draft.id },
      { changeClass: 'editorial', reason: null },
      ['title', 'body', ...(section.summary === null ? [] : ['summary'])],
      new Set(),
      { record: true, confirmClaimRemoval: false },
    );
  }

  const changed = [
    'title',
    'language',
    'home_folder_id',
    ...(draft.description === '' ? [] : ['description']),
    ...(draft.tldr === null ? [] : ['tldr']),
    ...(draft.crossListingFolderIds.length === 0 ? [] : ['cross_listing_folder_ids']),
    ...(draft.sections.length === 0 ? [] : ['sections']),
  ];
  const article = await writeArticleRevision(
    trx,
    ctx,
    {
      id: draft.id,
      title: draft.title,
      description: draft.description,
      language: draft.language,
      homeFolderId: draft.homeFolderId,
      crossListingFolderIds: [...new Set(draft.crossListingFolderIds)],
      tldr: richText(draft.tldr),
    },
    { changeClass: 'editorial', reason: null },
    changed,
    undefined,
  );
  await appendAudit(trx, ctx.now, {
    action: 'article.created',
    principalId: ctx.principalId,
    entityType: 'article',
    entityId: draft.id,
    revisionId: article.revisionId,
    metadata: {
      sections: draft.sections.length,
      ...((draft.tagCount ?? 0) > 0 ? { tags: draft.tagCount ?? 0 } : {}),
    },
  });
  return { article, sectionRevisions };
}

interface LockedArticle {
  readonly id: string;
  readonly title: string;
  readonly description: string;
  readonly language: Language;
  readonly home_folder_id: string;
  readonly tldr_source: string | null;
  readonly tldr_ast: object | null;
  readonly revision: string;
}

/** Locks live articles in ID order (a move between two articles takes both) and loads them. */
async function lockArticles(trx: Trx, ids: readonly string[]): Promise<Map<string, LockedArticle>> {
  const wanted = [...new Set(ids)].sort();
  const rows = await trx
    .selectFrom('article')
    .select([
      'id',
      'title',
      'description',
      'language',
      'home_folder_id',
      'tldr_source',
      'tldr_ast',
      'revision',
    ])
    .where('id', 'in', wanted)
    .where('trashed_at', 'is', null)
    .orderBy('id')
    .forUpdate()
    .execute();
  return new Map(rows.map((row) => [row.id, row as LockedArticle]));
}

async function articleStateOf(trx: Trx, article: LockedArticle): Promise<ArticleState> {
  const cross = await trx
    .selectFrom('article_cross_listing')
    .select('folder_id')
    .where('article_id', '=', article.id)
    .orderBy('folder_id')
    .execute();
  return {
    id: article.id,
    title: article.title,
    description: article.description,
    language: article.language,
    homeFolderId: article.home_folder_id,
    crossListingFolderIds: cross.map((row) => row.folder_id),
    tldr:
      article.tldr_source === null || article.tldr_ast === null
        ? null
        : { source: article.tldr_source, ast: article.tldr_ast },
  };
}

/** Sibling IDs under one parent in order (live sections only). */
async function siblingIds(trx: Trx, articleId: string, parentId: string | null): Promise<string[]> {
  const rows = await trx
    .selectFrom('section')
    .select('id')
    .where('article_id', '=', articleId)
    .where(sql<boolean>`parent_section_id is not distinct from ${parentId}`)
    .where('trashed_at', 'is', null)
    .orderBy('position')
    .orderBy('id')
    .execute();
  return rows.map((row) => row.id);
}

/** Rewrites the dense positions of a sibling list; only rows whose position changes are touched. */
async function renumber(trx: Trx, ordered: readonly string[]): Promise<void> {
  for (const [position, id] of ordered.entries()) {
    await trx
      .updateTable('section')
      .set({ position })
      .where('id', '=', id)
      .where('position', '<>', position)
      .execute();
  }
}

async function depthOf(trx: Trx, sectionId: string): Promise<number> {
  const rows = await sql<{ depth: number }>`
    with recursive chain (id, parent_section_id, depth) as (
      select id, parent_section_id, 1 from section where id = ${sectionId}
      union all
      select s.id, s.parent_section_id, chain.depth + 1
        from section s join chain on s.id = chain.parent_section_id
    )
    select max(depth)::int as depth from chain`.execute(trx);
  return rows.rows[0]?.depth ?? 0;
}

export interface NewSectionInput {
  readonly id: string;
  readonly articleId: string;
  readonly parentId: string | null;
  /** Omitted: appended after the last sibling. */
  readonly position: number | undefined;
  readonly title: string;
  readonly summary: PreparedText | null;
  readonly body: PreparedText;
  readonly language: Language | null;
  readonly meta: ChangeMeta;
}

export interface SectionWriteResult {
  readonly sectionId: string;
  readonly revisionId: string;
  /** Every article whose token changed, each with the token it replaced. */
  readonly affected: readonly ArticleRevisionChange[];
}

/** Adds a section to an existing article (`section.create`); the article token changes. */
export async function saveNewSection(
  trx: Trx,
  ctx: WriteContext,
  input: NewSectionInput,
): Promise<SectionWriteResult> {
  const articles = await lockArticles(trx, [input.articleId]);
  const article = articles.get(input.articleId);
  if (article === undefined) throw new ApiError('not_found');

  let depth = 1;
  if (input.parentId !== null) {
    const parent = await trx
      .selectFrom('section')
      .select(['id', 'article_id'])
      .where('id', '=', input.parentId)
      .where('trashed_at', 'is', null)
      .executeTakeFirst();
    if (parent?.article_id !== input.articleId) {
      throw invalidReference('/parent_id', 'The parent section is not a section of this article.');
    }
    depth = (await depthOf(trx, input.parentId)) + 1;
  }
  if (depth > MAX_SECTION_DEPTH) {
    throw domainRule(
      'invalid_request',
      '/parent_id',
      `Sections nest at most ${String(MAX_SECTION_DEPTH)} levels (the document view maps depth to heading levels).`,
    );
  }
  const count = await trx
    .selectFrom('section')
    .select((eb) => eb.fn.countAll<string>().as('count'))
    .where('article_id', '=', input.articleId)
    .where('trashed_at', 'is', null)
    .executeTakeFirst();
  if (Number(count?.count ?? 0) >= MAX_SECTIONS_PER_ARTICLE) {
    throw domainRule(
      'state_conflict',
      '',
      `An article has at most ${String(MAX_SECTIONS_PER_ARTICLE)} sections.`,
    );
  }

  const siblings = await siblingIds(trx, input.articleId, input.parentId);
  const position = input.position ?? siblings.length;
  if (position > siblings.length) {
    throw new ApiError('invalid_request', {
      errors: [
        {
          location: 'body',
          path: '/position',
          code: 'out_of_range',
          message: 'The position is behind the last sibling.',
        },
      ],
    });
  }

  const [revisionId] = await newIds(trx, 1);
  if (revisionId === undefined) throw new Error('no revision ID');
  const planned: PlannedSection = {
    id: input.id,
    parentId: input.parentId,
    position,
    title: input.title,
    summary: input.summary,
    body: input.body,
    language: input.language,
  };
  await trx
    .insertInto('section')
    .values(sectionRow(planned, input.articleId, revisionId, ctx.now))
    .execute();
  siblings.splice(position, 0, input.id);
  await renumber(trx, siblings);
  await insertSectionRevision(
    trx,
    ctx,
    revisionId,
    input.id,
    { ...planned, articleId: input.articleId },
    input.meta,
    ['title', 'body', ...(input.summary === null ? [] : ['summary'])],
    new Set(),
    { record: true, confirmClaimRemoval: false },
  );

  const change = await writeArticleRevision(
    trx,
    ctx,
    await articleStateOf(trx, article),
    input.meta,
    ['sections'],
    article.revision,
  );
  await appendAudit(trx, ctx.now, {
    action: 'section.created',
    principalId: ctx.principalId,
    entityType: 'section',
    entityId: input.id,
    revisionId,
    metadata: { change_class: input.meta.changeClass },
  });
  return { sectionId: input.id, revisionId, affected: [change] };
}

export interface SectionChange {
  readonly title?: string;
  readonly summary?: PreparedText | null;
  readonly body?: PreparedText;
  readonly language?: Language | null;
  /** A move: any of the three may change; the section keeps its ID and its subtree. */
  readonly move?: {
    readonly articleId?: string;
    readonly parentId?: string | null;
    readonly position?: number;
  };
  readonly meta: ChangeMeta;
  /**
   * The write carries the confirmation of a dry run for removing claims that have dependents
   * (D-014; API_SPECIFICATION.md §14.3 "Claim removal"). Without it, a body that drops a claim with
   * attached citations is `409 dependents_require_confirmation` and nothing is written.
   */
  readonly confirmClaimRemoval?: boolean;
}

/**
 * Edits and/or moves a section through the same path as every other write (the base of
 * `section.update`, card v0.2-6). A move across articles takes both articles' locks and rewrites the
 * article of the whole subtree; every moved descendant gets a revision so that its snapshot tells
 * the truth, and both articles get new tokens and revisions.
 */
export async function saveSectionChange(
  trx: Trx,
  ctx: WriteContext,
  sectionId: string,
  change: SectionChange,
): Promise<SectionWriteResult> {
  const current = await trx
    .selectFrom('section')
    .selectAll()
    .where('id', '=', sectionId)
    .where('trashed_at', 'is', null)
    .executeTakeFirst();
  if (current === undefined) throw new ApiError('not_found');
  const targetArticleId = change.move?.articleId ?? current.article_id;
  const articles = await lockArticles(trx, [current.article_id, targetArticleId]);
  // The section may have moved while waiting for the locks: read it again under them.
  const locked = await trx
    .selectFrom('section')
    .selectAll()
    .where('id', '=', sectionId)
    .where('trashed_at', 'is', null)
    .executeTakeFirst();
  if (locked === undefined) throw new ApiError('not_found');
  const sourceArticle = articles.get(locked.article_id);
  const targetArticle = articles.get(targetArticleId);
  if (sourceArticle === undefined || targetArticle === undefined) {
    throw new ApiError('not_found');
  }

  const moving = change.move !== undefined;
  const newParentId =
    change.move?.parentId === undefined ? locked.parent_section_id : change.move.parentId;
  const crossArticle = targetArticleId !== locked.article_id;
  // A section moved to another article without naming a parent becomes top level there.
  const parentId = crossArticle && change.move?.parentId === undefined ? null : newParentId;

  // Subtree of the section (itself first): the unit that moves and the cycle guard.
  const subtree = await sql<{ id: string; depth: number }>`
    with recursive subtree (id, depth) as (
      select id, 1 from section where id = ${sectionId}
      union all
      select s.id, subtree.depth + 1 from section s join subtree on s.parent_section_id = subtree.id
       where s.trashed_at is null
    )
    select id, depth::int as depth from subtree order by depth, id`.execute(trx);
  const subtreeIds = subtree.rows.map((row) => row.id);
  const height = Math.max(...subtree.rows.map((row) => row.depth));

  if (moving && parentId !== null) {
    if (subtreeIds.includes(parentId)) {
      throw new ApiError('state_conflict', {
        errors: [
          {
            location: 'body',
            path: '/parent_id',
            code: 'would_create_cycle',
            message: 'A section cannot be moved into its own subtree.',
            details: { cycle: [sectionId, parentId] },
          },
        ],
      });
    }
    const parent = await trx
      .selectFrom('section')
      .select(['id', 'article_id'])
      .where('id', '=', parentId)
      .where('trashed_at', 'is', null)
      .executeTakeFirst();
    if (parent?.article_id !== targetArticleId) {
      throw invalidReference(
        '/parent_id',
        'The parent section is not a section of the target article.',
      );
    }
  }
  const newDepth = parentId === null ? 1 : (await depthOf(trx, parentId)) + 1;
  if (moving && newDepth + height - 1 > MAX_SECTION_DEPTH) {
    throw domainRule(
      'invalid_request',
      '/parent_id',
      `Sections nest at most ${String(MAX_SECTION_DEPTH)} levels (the document view maps depth to heading levels).`,
    );
  }
  if (moving && crossArticle) {
    const count = await trx
      .selectFrom('section')
      .select((eb) => eb.fn.countAll<string>().as('count'))
      .where('article_id', '=', targetArticleId)
      .where('trashed_at', 'is', null)
      .executeTakeFirst();
    if (Number(count?.count ?? 0) + subtreeIds.length > MAX_SECTIONS_PER_ARTICLE) {
      throw domainRule(
        'state_conflict',
        '',
        `An article has at most ${String(MAX_SECTIONS_PER_ARTICLE)} sections.`,
      );
    }
  }

  // Position among the new siblings.
  let position = locked.position;
  if (moving) {
    const siblings = (await siblingIds(trx, targetArticleId, parentId)).filter(
      (id) => id !== sectionId,
    );
    position =
      change.move.position ??
      (parentId === locked.parent_section_id && !crossArticle ? locked.position : siblings.length);
    if (position > siblings.length) {
      throw new ApiError('invalid_request', {
        errors: [
          {
            location: 'body',
            path: '/position',
            code: 'out_of_range',
            message: 'The position is behind the last sibling.',
          },
        ],
      });
    }
    const oldParent = locked.parent_section_id;
    const oldSiblings = (await siblingIds(trx, locked.article_id, oldParent)).filter(
      (id) => id !== sectionId,
    );
    siblings.splice(position, 0, sectionId);
    await trx
      .updateTable('section')
      .set({ parent_section_id: parentId, article_id: targetArticleId })
      .where('id', '=', sectionId)
      .execute();
    if (crossArticle) {
      const descendants = subtreeIds.filter((id) => id !== sectionId);
      if (descendants.length > 0) {
        await trx
          .updateTable('section')
          .set({ article_id: targetArticleId })
          .where('id', 'in', descendants)
          .execute();
      }
    }
    await renumber(trx, siblings);
    if (oldParent !== parentId || crossArticle) await renumber(trx, oldSiblings);
  }

  // New content of the section itself.
  const summary =
    change.summary === undefined
      ? locked.summary_source === null || locked.summary_ast === null
        ? null
        : preparedFromRow(locked.summary_source, locked.summary_ast)
      : change.summary;
  const body = change.body ?? preparedFromRow(locked.body_source, locked.body_ast);
  const title = change.title ?? locked.title;
  const language = change.language === undefined ? locked.language : change.language;

  const changed: string[] = [];
  if (title !== locked.title) changed.push('title');
  if (change.summary !== undefined) changed.push('summary');
  if (change.body !== undefined) changed.push('body');
  if (language !== locked.language) changed.push('language');
  if (crossArticle) changed.push('article_id');
  if (parentId !== locked.parent_section_id) changed.push('parent_id');
  if (moving && position !== locked.position) changed.push('position');

  // The references the predecessor revision had may be kept even if their file is missing.
  const inherited = new Set(
    (
      await trx
        .selectFrom('media_reference')
        .select('media_id')
        .where('owner_type', '=', 'section')
        .where('owner_id', '=', sectionId)
        .where('revision_id', '=', locked.revision)
        .execute()
    ).map((row) => row.media_id),
  );

  const [revisionId] = await newIds(trx, 1);
  if (revisionId === undefined) throw new Error('no revision ID');
  await trx
    .updateTable('section')
    .set({
      title,
      summary_source: summary?.source ?? null,
      summary_ast: summary === null ? null : JSON.stringify(summary.ast),
      body_source: body.source,
      body_ast: JSON.stringify(body.ast),
      language,
      revision: sectionToken(revisionId),
      updated_at: ctx.now,
    })
    .where('id', '=', sectionId)
    .execute();
  await insertSectionRevision(
    trx,
    ctx,
    revisionId,
    sectionId,
    { articleId: targetArticleId, parentId, position, title, summary, body, language },
    change.meta,
    changed,
    inherited,
    // Only a new body changes what the section claims and cites; a title edit or a move does not.
    { record: change.body !== undefined, confirmClaimRemoval: change.confirmClaimRemoval === true },
  );

  // Descendants that moved to another article: their own snapshot records the new article.
  if (crossArticle) {
    for (const descendantId of subtreeIds.filter((id) => id !== sectionId)) {
      const row = await trx
        .selectFrom('section')
        .selectAll()
        .where('id', '=', descendantId)
        .executeTakeFirstOrThrow();
      const [descendantRevision] = await newIds(trx, 1);
      if (descendantRevision === undefined) throw new Error('no revision ID');
      const descendantBody = preparedFromRow(row.body_source, row.body_ast);
      const previous = new Set(
        (
          await trx
            .selectFrom('media_reference')
            .select('media_id')
            .where('owner_type', '=', 'section')
            .where('owner_id', '=', descendantId)
            .where('revision_id', '=', row.revision)
            .execute()
        ).map((ref) => ref.media_id),
      );
      await trx
        .updateTable('section')
        .set({ revision: sectionToken(descendantRevision), updated_at: ctx.now })
        .where('id', '=', descendantId)
        .execute();
      await insertSectionRevision(
        trx,
        ctx,
        descendantRevision,
        descendantId,
        {
          articleId: targetArticleId,
          parentId: row.parent_section_id,
          position: row.position,
          title: row.title,
          summary:
            row.summary_source === null || row.summary_ast === null
              ? null
              : preparedFromRow(row.summary_source, row.summary_ast),
          body: descendantBody,
          language: row.language,
        },
        change.meta,
        ['article_id'],
        previous,
        { record: false, confirmClaimRemoval: false },
      );
    }
  }

  const affected: ArticleRevisionChange[] = [];
  const touched = crossArticle ? [sourceArticle, targetArticle] : [sourceArticle];
  for (const article of touched) {
    affected.push(
      await writeArticleRevision(
        trx,
        ctx,
        await articleStateOf(trx, article),
        change.meta,
        ['sections'],
        article.revision,
      ),
    );
  }
  return { sectionId, revisionId, affected };
}

/** A prepared text from stored columns: the AST is trusted (written by this module). */
function preparedFromRow(source: string, ast: object): PreparedText {
  return { source, ast: ast as PreparedText['ast'], refs: extractFromStored(ast) };
}

function extractFromStored(ast: object): PreparedText['refs'] {
  return extractReferences(ast as DocumentNode);
}
