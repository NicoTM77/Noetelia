import { createHash } from 'node:crypto';

import {
  effectiveLayouts,
  extractReferences,
  normalizeSectionLayout,
  type DocumentLayout,
  type DocumentNode,
  type SectionLayout,
  type SourcePin,
} from '@noetelia/content';
import { sql, type Transaction } from 'kysely';

import { appendAudit } from '../audit/audit.ts';
import type { ChangeClass, DatabaseSchema, Language } from '../db/database.ts';
import { ApiError, type ValidationItem } from '../http/problem.ts';
import type { ClaimRemoval } from './confirmation.ts';
import { assertCurrent } from './preconditions.ts';
import { pinsOf, recordProvenanceBatch } from './provenance.ts';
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
  /** The revision this write restores (`revision.revert`, D-051); absent for an ordinary write. */
  readonly restoresRevisionId?: string | null;
}

/** What a write that replaces claims reports and may do (see `RecordOptions`). */
export interface ClaimRemovalHandling {
  readonly confirmClaimRemoval: boolean;
  readonly onRemoval?: (removal: ClaimRemoval) => void;
}

export interface PlannedSection {
  readonly id: string;
  readonly parentId: string | null;
  readonly position: number;
  readonly title: string;
  readonly summary: PreparedText | null;
  readonly body: PreparedText;
  readonly language: Language | null;
  /** The author's formatting around the heading; absent or `null` is canonical. */
  readonly layout?: SectionLayout | null;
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
  /** The author's formatting outside the sections; absent or `null` is canonical. */
  readonly layout?: DocumentLayout | null;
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
  readonly layout?: SectionLayout | null;
}

/** The members of a layout in a fixed order: two layouts are equal when their keys are. */
export function layoutKey(layout: SectionLayout | DocumentLayout | null | undefined): string {
  if (layout === null || layout === undefined) return '';
  const { heading, before, gap, lead, tail } = layout as Record<string, string | undefined>;
  return JSON.stringify([heading ?? null, before ?? null, gap ?? null, lead ?? null, tail ?? null]);
}

/** A stored layout column: the object, or `null` for the canonical form. */
export function storedLayout(value: object | null): (SectionLayout & DocumentLayout) | null {
  return value;
}

const layoutColumn = (layout: SectionLayout | DocumentLayout | null | undefined): string | null =>
  layout === null || layout === undefined ? null : JSON.stringify(layout);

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
    // The author's formatting around the heading (absent: canonical).
    ...(state.layout === null || state.layout === undefined ? {} : { layout: state.layout }),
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
  provenance: { readonly record: boolean } & ClaimRemovalHandling,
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
      restores_revision_id: meta.restoresRevisionId ?? null,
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
    await recordProvenanceBatch(trx, ctx.now, [{ sectionId, ast: state.body.ast }], {
      principalId: ctx.principalId,
      confirmClaimRemoval: provenance.confirmClaimRemoval,
      ...(provenance.onRemoval === undefined ? {} : { onRemoval: provenance.onRemoval }),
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
  readonly layout?: DocumentLayout | null;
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
      restores_revision_id: meta.restoresRevisionId ?? null,
      changed: [...changed],
      snapshot: JSON.stringify({
        entity_type: 'article',
        title: state.title,
        description: state.description,
        language: state.language,
        home_folder_id: state.homeFolderId,
        cross_listing_folder_ids: [...state.crossListingFolderIds],
        tldr: state.tldr,
        // The author's formatting outside the sections (absent: canonical).
        ...(state.layout === null || state.layout === undefined ? {} : { layout: state.layout }),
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
  // Shared lock: a folder cannot be trashed between this check and the article that is homed in
  // or listed under it (`folder.delete` takes the row `FOR UPDATE` and then counts its articles).
  const rows = await trx
    .selectFrom('folder')
    .select('id')
    .where('id', 'in', wanted)
    .where('trashed_at', 'is', null)
    .orderBy('id')
    .forShare()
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
    layout: layoutColumn(section.layout),
    revision: sectionToken(revisionId),
    created_at: now,
    updated_at: now,
    trashed_at: null,
  };
}

/**
 * The token of an article that has no revision yet: a title-only shell (`saveNewArticle`). It is
 * derived from the article ID, so it is opaque, stable until the first revision and never equal
 * to the token of another article; every `If-Match` of the shell compares against it like any
 * other token.
 */
export function shellToken(articleId: string): string {
  return createHash('sha256').update(`shell\n${articleId}`).digest('base64url');
}

/** What creating an article wrote: no revision for an article that has no text yet. */
export interface NewArticleChange {
  readonly articleId: string;
  /** The article token after the write (the `ETag`). */
  readonly revision: string;
  /** `null` for a shell: it has no revision until it first has text. */
  readonly revisionId: string | null;
  readonly revisionNumber: number | null;
}

export interface NewArticleResult {
  readonly article: NewArticleChange;
  /** Section ID to the ID of its first revision. */
  readonly sectionRevisions: ReadonlyMap<string, string>;
}

/**
 * Creates an article with its first sections and their first revisions (UN-LIB-07, D-019). An
 * article without text (no TL;DR and no section: a title-only shell) has no revision: the first
 * save with text is its Revision 1, so the numbers an author sees count only what was written
 * (FR-REV-001; the metadata of the shell is part of that first snapshot). The creation is audited
 * all the same.
 */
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
      layout: layoutColumn(draft.layout),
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

  let article: NewArticleChange;
  if (draft.sections.length === 0 && draft.tldr === null) {
    const token = shellToken(draft.id);
    await trx.updateTable('article').set({ revision: token }).where('id', '=', draft.id).execute();
    article = { articleId: draft.id, revision: token, revisionId: null, revisionNumber: null };
  } else {
    const changed = [
      'title',
      'language',
      'home_folder_id',
      ...(draft.description === '' ? [] : ['description']),
      ...(draft.tldr === null ? [] : ['tldr']),
      ...(draft.crossListingFolderIds.length === 0 ? [] : ['cross_listing_folder_ids']),
      ...(draft.sections.length === 0 ? [] : ['sections']),
      ...(draft.layout === null || draft.layout === undefined ? [] : ['layout']),
    ];
    article = await writeArticleRevision(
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
        layout: draft.layout ?? null,
      },
      { changeClass: 'editorial', reason: null },
      changed,
      undefined,
    );
  }
  await appendAudit(trx, ctx.now, {
    action: 'article.created',
    principalId: ctx.principalId,
    entityType: 'article',
    entityId: draft.id,
    ...(article.revisionId === null ? {} : { revisionId: article.revisionId }),
    metadata: {
      sections: draft.sections.length,
      ...((draft.tagCount ?? 0) > 0 ? { tags: draft.tagCount ?? 0 } : {}),
    },
  });
  return { article, sectionRevisions };
}

export interface LockedArticle {
  readonly id: string;
  readonly title: string;
  readonly description: string;
  readonly language: Language;
  readonly home_folder_id: string;
  readonly tldr_source: string | null;
  readonly tldr_ast: object | null;
  readonly layout: object | null;
  readonly revision: string;
}

/** Locks live articles in ID order (a move between two articles takes both) and loads them. */
export async function lockArticles(
  trx: Trx,
  ids: readonly string[],
): Promise<Map<string, LockedArticle>> {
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
      'layout',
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
    layout: storedLayout(article.layout),
  };
}

/** Sibling IDs under one parent in order (live sections only). */
export async function siblingIds(
  trx: Trx,
  articleId: string,
  parentId: string | null,
): Promise<string[]> {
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
export async function renumber(trx: Trx, ordered: readonly string[]): Promise<void> {
  for (const [position, id] of ordered.entries()) {
    await trx
      .updateTable('section')
      .set({ position })
      .where('id', '=', id)
      .where('position', '<>', position)
      .execute();
  }
}

export async function depthOf(trx: Trx, sectionId: string): Promise<number> {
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
  /** The write changed nothing: no revision, no token change, no audit entry. */
  readonly unchanged?: boolean;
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

/**
 * Writes the article revision of a change to the set of live sections of an article that no
 * section edit caused: a section went to the trash or came back (card v0.2-9; §14.3 "Article
 * revisions"). The manifest changed, so the token of the article does; the section rows
 * themselves were written by the caller, who holds the article `FOR UPDATE` (`lockArticles`).
 */
export async function recordSectionSetChange(
  trx: Trx,
  ctx: WriteContext,
  articleId: string,
): Promise<ArticleRevisionChange> {
  const article = (await lockArticles(trx, [articleId])).get(articleId);
  if (article === undefined) throw new ApiError('not_found');
  return writeArticleRevision(
    trx,
    ctx,
    await articleStateOf(trx, article),
    { changeClass: 'editorial', reason: null },
    ['sections'],
    article.revision,
  );
}

export interface SectionChange {
  readonly title?: string;
  readonly summary?: PreparedText | null;
  readonly body?: PreparedText;
  readonly language?: Language | null;
  /** The author's formatting of the section (a revert restores it); `undefined` keeps it. */
  readonly layout?: SectionLayout | null;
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
  /** Receives the removed claims that have dependents (dry run, token digest). */
  readonly onRemoval?: (removal: ClaimRemoval) => void;
  /**
   * The `If-Match` token of the write, compared with the section token under the article locks,
   * so a concurrent edit is a `412`, never a silent overwrite (D-013, NFR-INT-003).
   */
  readonly expectedRevision?: string;
}

/**
 * Edits and/or moves a section through the same path as every other write (`section.update`,
 * `revision.revert`). A move across articles takes both articles' locks and rewrites the
 * article of the whole subtree; every moved descendant gets a revision so that its snapshot tells
 * the truth, and both articles get new tokens and revisions. A write that changes nothing writes
 * nothing (`unchanged`).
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

  if (change.expectedRevision !== undefined) {
    assertCurrent(sectionId, locked.revision, change.expectedRevision);
  }

  const moving = change.move !== undefined;
  const newParentId =
    change.move?.parentId === undefined ? locked.parent_section_id : change.move.parentId;
  const crossArticle = targetArticleId !== locked.article_id;
  // A section moved to another article without naming a parent becomes top level there.
  const parentId = crossArticle && change.move?.parentId === undefined ? null : newParentId;

  const sameText = (next: PreparedText | null | undefined, stored: string | null): boolean =>
    next === undefined || (next?.source ?? null) === stored;
  const restructured =
    moving &&
    (crossArticle ||
      parentId !== locked.parent_section_id ||
      (change.move.position !== undefined && change.move.position !== locked.position));
  if (
    !restructured &&
    (change.title === undefined || change.title === locked.title) &&
    sameText(change.summary, locked.summary_source) &&
    (change.body === undefined || change.body.source === locked.body_source) &&
    (change.language === undefined || change.language === locked.language) &&
    (change.layout === undefined ||
      layoutKey(change.layout) === layoutKey(storedLayout(locked.layout)))
  ) {
    return { sectionId, revisionId: locked.revision, affected: [], unchanged: true };
  }

  // Subtree of the section (itself first): the unit that moves and the cycle guard. Subsections in
  // the trash belong to it: they keep their parent, so they move with it (never left behind in
  // another article) and count towards its height (a later restore can never exceed the depth cap).
  const subtree = await sql<{ id: string; depth: number; trashed: boolean }>`
    with recursive subtree (id, depth, trashed) as (
      select id, 1, trashed_at is not null from section where id = ${sectionId}
      union all
      select s.id, subtree.depth + 1, s.trashed_at is not null
        from section s join subtree on s.parent_section_id = subtree.id
    )
    select id, depth::int as depth, trashed from subtree order by depth, id`.execute(trx);
  const subtreeIds = subtree.rows.map((row) => row.id);
  const liveSubtreeSize = subtree.rows.filter((row) => !row.trashed).length;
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
    if (Number(count?.count ?? 0) + liveSubtreeSize > MAX_SECTIONS_PER_ARTICLE) {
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
  // Only the layout that is still in use is stored: a heading line of another level or title and
  // the gap of a section without text are dropped when the section is written, so they are not
  // revived by a later title, level or text again.
  const keptLayout = change.layout === undefined ? storedLayout(locked.layout) : change.layout;
  const tidied = normalizeSectionLayout(keptLayout, newDepth, title);
  const withoutGap =
    tidied === null
      ? null
      : {
          ...(tidied.heading === undefined ? {} : { heading: tidied.heading }),
          ...(tidied.before === undefined ? {} : { before: tidied.before }),
        };
  const layout =
    tidied?.gap !== undefined && body.source === ''
      ? withoutGap !== null && Object.keys(withoutGap).length > 0
        ? withoutGap
        : null
      : tidied;

  const changed: string[] = [];
  if (title !== locked.title) changed.push('title');
  if (change.summary !== undefined) changed.push('summary');
  if (change.body !== undefined) changed.push('body');
  if (language !== locked.language) changed.push('language');
  if (
    change.layout !== undefined &&
    layoutKey(change.layout) !== layoutKey(storedLayout(locked.layout))
  ) {
    changed.push('layout');
  }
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
      layout: layoutColumn(layout),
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
    { articleId: targetArticleId, parentId, position, title, summary, body, language, layout },
    change.meta,
    changed,
    inherited,
    // Only a new body changes what the section claims and cites; a title edit or a move does not.
    {
      record: change.body !== undefined && change.body.source !== locked.body_source,
      confirmClaimRemoval: change.confirmClaimRemoval === true,
      ...(change.onRemoval === undefined ? {} : { onRemoval: change.onRemoval }),
    },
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
          layout: storedLayout(row.layout),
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
  await appendAudit(trx, ctx.now, {
    action: 'section.updated',
    principalId: ctx.principalId,
    entityType: 'section',
    entityId: sectionId,
    revisionId,
    metadata: { change_class: change.meta.changeClass },
  });
  return { sectionId, revisionId, affected };
}

/** A prepared text from stored columns: the AST is trusted (written by this module). */
export function preparedFromRow(source: string, ast: object): PreparedText {
  return { source, ast: ast as PreparedText['ast'], refs: extractFromStored(ast) };
}

function extractFromStored(ast: object): PreparedText['refs'] {
  return extractReferences(ast as DocumentNode);
}

// ---------------------------------------------------------------------------- article change

export interface ArticleSectionPlan {
  readonly id: string;
  /** The section is created by this write (a heading without an existing section ID). */
  readonly isNew: boolean;
  readonly parentId: string | null;
  readonly position: number;
  readonly title: string;
  /** New body; `undefined` keeps the stored one (required for a new section). */
  readonly body?: PreparedText | undefined;
  /** New summary; `undefined` keeps the stored one, `null` clears it. */
  readonly summary?: PreparedText | null | undefined;
  /** New language override; `undefined` keeps the stored one. */
  readonly language?: Language | null | undefined;
  /** The author's formatting of the section; `undefined` keeps it, `null` makes it canonical. */
  readonly layout?: SectionLayout | null | undefined;
  /** The section revision this section's new revision restores (article revert). */
  readonly restoresRevisionId?: string | null;
}

export interface ArticleChange {
  /** The `If-Match` token of the write, compared with the article token under its lock. */
  readonly expectedRevision?: string;
  readonly metadata?: {
    readonly title?: string;
    readonly description?: string;
    readonly language?: Language;
    readonly homeFolderId?: string;
    readonly crossListingFolderIds?: readonly string[];
  };
  /** New TL;DR; `undefined` keeps it, `null` clears it. */
  readonly tldr?: PreparedText | null;
  /** The author's formatting outside the sections; `undefined` keeps it, `null` is canonical. */
  readonly layout?: DocumentLayout | null;
  /**
   * The sections this write sets, parents before children: the whole document of a document save
   * (every live section of the article), or the sections an article revert restores. Sections
   * missing from the plan are untouched.
   */
  readonly sections?: readonly ArticleSectionPlan[];
  readonly meta: ChangeMeta;
  readonly confirmClaimRemoval?: boolean;
  readonly onRemoval?: (removal: ClaimRemoval) => void;
}

export interface ArticleWriteResult {
  /** `undefined` when the write changed nothing: no revision, no token change. */
  readonly article: ArticleRevisionChange | undefined;
  readonly changedSections: readonly string[];
  readonly newSections: readonly string[];
}

const sameStrings = (a: readonly string[], b: readonly string[]): boolean =>
  a.length === b.length && a.every((value, index) => value === b[index]);

/**
 * Edits the metadata, the TL;DR and the sections of one article in a single write: one revision
 * per changed section and one article revision for all of it (`article.update`, `revision.revert`
 * of an article). The article is locked first and its token compared under the lock; the derived
 * claim rows of all rewritten sections are settled together, so a claim or citation that moves
 * from one section to another in the same write keeps its ID.
 */
export async function saveArticleChange(
  trx: Trx,
  ctx: WriteContext,
  articleId: string,
  change: ArticleChange,
): Promise<ArticleWriteResult> {
  const article = (await lockArticles(trx, [articleId])).get(articleId);
  if (article === undefined) throw new ApiError('not_found');
  if (change.expectedRevision !== undefined) {
    assertCurrent(articleId, article.revision, change.expectedRevision);
  }
  const before = await articleStateOf(trx, article);
  const md = change.metadata ?? {};
  const next: ArticleState = {
    id: articleId,
    title: md.title ?? before.title,
    description: md.description ?? before.description,
    language: md.language ?? before.language,
    homeFolderId: md.homeFolderId ?? before.homeFolderId,
    crossListingFolderIds:
      md.crossListingFolderIds === undefined
        ? before.crossListingFolderIds
        : [...new Set(md.crossListingFolderIds)].sort(),
    tldr: change.tldr === undefined ? before.tldr : richText(change.tldr),
    layout: change.layout === undefined ? (before.layout ?? null) : change.layout,
  };
  const changed: string[] = [];
  if (next.title !== before.title) changed.push('title');
  if (next.description !== before.description) changed.push('description');
  if (next.language !== before.language) changed.push('language');
  if (next.homeFolderId !== before.homeFolderId) changed.push('home_folder_id');
  if (!sameStrings(next.crossListingFolderIds, before.crossListingFolderIds)) {
    changed.push('cross_listing_folder_ids');
  }
  if ((next.tldr?.source ?? null) !== (before.tldr?.source ?? null)) changed.push('tldr');
  // The stored layout counts as it is in use in the context of the SUBMITTED document (its TL;DR,
  // depth, title and text): members a section-level write left behind (a heading line of another
  // title, a gap of an emptied section, the separator before a first text) compare as absent when
  // unused there, so an unchanged document save writes nothing, and as present when the submitted
  // context brings them back into use, so the section is rewritten and the Markdown round-trips.
  const plans = change.sections ?? [];
  const liveRows =
    plans.length > 0 || change.layout !== undefined
      ? await trx
          .selectFrom('section')
          .selectAll()
          .where('article_id', '=', articleId)
          .where('trashed_at', 'is', null)
          .execute()
      : [];
  const planById = new Map(plans.map((plan) => [plan.id, plan]));
  const contextRows = [
    ...liveRows.map((row) => {
      const plan = planById.get(row.id);
      return {
        id: row.id,
        parent_section_id: plan === undefined ? row.parent_section_id : plan.parentId,
        position: plan === undefined ? row.position : plan.position,
        title: plan === undefined ? row.title : plan.title,
        body: plan?.body === undefined ? row.body_source : plan.body.source,
        layout: storedLayout(row.layout),
      };
    }),
    ...plans
      .filter((plan) => plan.isNew)
      .map((plan) => ({
        id: plan.id,
        parent_section_id: plan.parentId,
        position: plan.position,
        title: plan.title,
        body: plan.body?.source ?? '',
        layout: null as SectionLayout | null,
      })),
  ];
  const ordered = depthFirst(contextRows);
  const inUse = effectiveLayouts({
    tldr: next.tldr?.source ?? null,
    layout: before.layout ?? null,
    sections: ordered.map(({ row, depth }) => ({
      level: depth,
      title: row.title,
      body: row.body,
      layout: row.layout,
    })),
  });
  const inUseSection = new Map(ordered.map(({ row }, index) => [row.id, inUse.sections[index]]));
  if (change.layout !== undefined && layoutKey(change.layout) !== layoutKey(inUse.layout)) {
    changed.push('layout');
  }
  if (changed.some((name) => name === 'home_folder_id' || name === 'cross_listing_folder_ids')) {
    await assertFoldersUsable(trx, next.homeFolderId, next.crossListingFolderIds);
  }

  const changedSections: string[] = [];
  const newSections: string[] = [];
  const rewritten: { sectionId: string; ast: DocumentNode }[] = [];
  if (plans.length > 0) {
    const stored = new Map(liveRows.map((row) => [row.id, row]));
    const surviving = new Set([...stored.keys(), ...plans.filter((p) => p.isNew).map((p) => p.id)]);
    if (surviving.size > MAX_SECTIONS_PER_ARTICLE) {
      throw domainRule(
        'state_conflict',
        '',
        `An article has at most ${String(MAX_SECTIONS_PER_ARTICLE)} sections.`,
      );
    }
    for (const plan of plans) {
      const current = stored.get(plan.id);
      const sectionMeta: ChangeMeta = {
        ...change.meta,
        restoresRevisionId: plan.restoresRevisionId ?? null,
      };
      const removal = {
        record: false,
        confirmClaimRemoval: false,
      };
      if (plan.isNew) {
        if (plan.body === undefined) throw new Error('a new section needs a body');
        const [revisionId] = await newIds(trx, 1);
        if (revisionId === undefined) throw new Error('no revision ID');
        const planned: PlannedSection = {
          id: plan.id,
          parentId: plan.parentId,
          position: plan.position,
          title: plan.title,
          summary: plan.summary ?? null,
          body: plan.body,
          language: plan.language ?? null,
          layout: plan.layout ?? null,
        };
        await trx
          .insertInto('section')
          .values(sectionRow(planned, articleId, revisionId, ctx.now))
          .execute();
        await insertSectionRevision(
          trx,
          ctx,
          revisionId,
          plan.id,
          { ...planned, articleId },
          sectionMeta,
          ['title', 'body', ...(planned.summary === null ? [] : ['summary'])],
          new Set(),
          removal,
        );
        rewritten.push({ sectionId: plan.id, ast: plan.body.ast });
        changedSections.push(plan.id);
        newSections.push(plan.id);
        continue;
      }
      if (current === undefined) {
        throw invalidReference('/document/section_ids', 'The ID is not a section of this article.');
      }
      const bodyChanged = plan.body !== undefined && plan.body.source !== current.body_source;
      const summaryChanged =
        plan.summary !== undefined && (plan.summary?.source ?? null) !== current.summary_source;
      const languageChanged = plan.language !== undefined && plan.language !== current.language;
      const layoutChanged =
        plan.layout !== undefined &&
        layoutKey(plan.layout) !== layoutKey(inUseSection.get(plan.id));
      const diff: string[] = [];
      if (plan.title !== current.title) diff.push('title');
      if (summaryChanged) diff.push('summary');
      if (bodyChanged) diff.push('body');
      if (languageChanged) diff.push('language');
      if (layoutChanged) diff.push('layout');
      if (plan.parentId !== current.parent_section_id) diff.push('parent_id');
      if (plan.position !== current.position) diff.push('position');
      if (diff.length === 0) continue;

      const body =
        plan.body !== undefined && bodyChanged
          ? plan.body
          : preparedFromRow(current.body_source, current.body_ast);
      const summary =
        plan.summary === undefined
          ? current.summary_source === null || current.summary_ast === null
            ? null
            : preparedFromRow(current.summary_source, current.summary_ast)
          : plan.summary;
      const language = plan.language === undefined ? current.language : plan.language;
      const layout = plan.layout === undefined ? storedLayout(current.layout) : plan.layout;
      const inherited = new Set(
        (
          await trx
            .selectFrom('media_reference')
            .select('media_id')
            .where('owner_type', '=', 'section')
            .where('owner_id', '=', plan.id)
            .where('revision_id', '=', current.revision)
            .execute()
        ).map((row) => row.media_id),
      );
      const [revisionId] = await newIds(trx, 1);
      if (revisionId === undefined) throw new Error('no revision ID');
      await trx
        .updateTable('section')
        .set({
          parent_section_id: plan.parentId,
          position: plan.position,
          title: plan.title,
          summary_source: summary?.source ?? null,
          summary_ast: summary === null ? null : JSON.stringify(summary.ast),
          body_source: body.source,
          body_ast: JSON.stringify(body.ast),
          language,
          layout: layoutColumn(layout),
          revision: sectionToken(revisionId),
          updated_at: ctx.now,
        })
        .where('id', '=', plan.id)
        .execute();
      await insertSectionRevision(
        trx,
        ctx,
        revisionId,
        plan.id,
        {
          articleId,
          parentId: plan.parentId,
          position: plan.position,
          title: plan.title,
          summary,
          body,
          language,
          layout,
        },
        sectionMeta,
        diff,
        inherited,
        removal,
      );
      if (bodyChanged) rewritten.push({ sectionId: plan.id, ast: body.ast });
      changedSections.push(plan.id);
    }
  }
  if (changed.length === 0 && changedSections.length === 0) {
    return { article: undefined, changedSections, newSections };
  }

  await recordProvenanceBatch(trx, ctx.now, rewritten, {
    principalId: ctx.principalId,
    confirmClaimRemoval: change.confirmClaimRemoval === true,
    ...(change.onRemoval === undefined ? {} : { onRemoval: change.onRemoval }),
  });

  await trx
    .updateTable('article')
    .set({
      title: next.title,
      description: next.description,
      language: next.language,
      home_folder_id: next.homeFolderId,
      tldr_source: next.tldr?.source ?? null,
      tldr_ast: next.tldr === null ? null : JSON.stringify(next.tldr.ast),
      layout: layoutColumn(next.layout),
    })
    .where('id', '=', articleId)
    .execute();
  if (changed.includes('cross_listing_folder_ids')) {
    await trx.deleteFrom('article_cross_listing').where('article_id', '=', articleId).execute();
    if (next.crossListingFolderIds.length > 0) {
      await trx
        .insertInto('article_cross_listing')
        .values(
          next.crossListingFolderIds.map((folder) => ({
            article_id: articleId,
            folder_id: folder,
          })),
        )
        .execute();
    }
  }
  const written = await writeArticleRevision(
    trx,
    ctx,
    next,
    change.meta,
    [...changed, ...(changedSections.length > 0 ? ['sections'] : [])],
    article.revision,
  );
  await appendAudit(trx, ctx.now, {
    action: 'article.updated',
    principalId: ctx.principalId,
    entityType: 'article',
    entityId: articleId,
    revisionId: written.revisionId,
    metadata: { change_class: change.meta.changeClass, sections: changedSections.length },
  });
  return { article: written, changedSections, newSections };
}
