import type { DocumentLayout, SectionLayout } from '@noetelia/content';
import type { Kysely, Transaction } from 'kysely';

import type { DatabaseSchema, Language } from '../db/database.ts';
import { ApiError, type ValidationItem } from '../http/problem.ts';
import { appendAudit } from '../audit/audit.ts';
import {
  type ClaimRemoval,
  type DryRunResult,
  type Warning,
  type WriteGate,
} from './confirmation.ts';
import { assertCurrent } from './preconditions.ts';
import { getArticle, getSection } from './read.ts';
import { getSource } from './read-provenance.ts';
import { getRevision } from './revisions.ts';
import {
  depthFirst,
  layoutKey,
  MAX_SECTION_DEPTH,
  newIds,
  preparedFromRow,
  saveArticleChange,
  saveSectionChange,
  type ArticleSectionPlan,
  type ArticleRevisionChange,
  type ChangeMeta,
} from './save.ts';
import type { PreparedDocument } from './service.ts';
import { saveSourceChange } from './source-save.ts';
import { restoredStructure } from './structure.ts';
import { replaceTags, unusableTagItems } from './tags.ts';
import { checkCsl } from './source-input.ts';
import {
  canonicalSource,
  checkTexts,
  parseTexts,
  type ParsedText,
  type PreparedText,
  type TextInput,
  type TextPolicy,
} from './text.ts';
import type {
  ArticleUpdateInput,
  ChangeDeclaration,
  SectionUpdateInput,
  SourceUpdateInput,
} from './update-input.ts';
import { editorialWarnings, plainTextOf, type TextChange } from './warnings.ts';

/**
 * Use cases of the revisioned writes (docs/KNOWLEDGE_MAINTENANCE.md §5, §8; API_SPECIFICATION.md
 * §14.3): `article.update`, `section.update`, `source.update` and `revision.revert`. Each runs in
 * the caller's transaction on top of the shared revision writers of `save.ts` and
 * `source-save.ts` (CON-009), after the target was resolved (`404`) and its revision compared
 * (`412`), and reports through the `WriteGate` of the request: a dry run executes everything and
 * is rolled back by the caller, so it validates exactly like the real call.
 */

type Db = Kysely<DatabaseSchema>;
type Trx = Transaction<DatabaseSchema>;

export interface ReviseDeps {
  readonly db: Db;
  readonly clock: () => Date;
  readonly policy: TextPolicy;
}

export type WriteOutcome =
  | { readonly kind: 'dry_run'; readonly result: DryRunResult }
  | { readonly kind: 'written'; readonly body: Record<string, unknown>; readonly etag: string };

const affectedOf = (changes: readonly ArticleRevisionChange[]) =>
  changes.map((change) => ({
    article_id: change.articleId,
    revision: change.revision,
    // A section write always replaces an existing article token.
    previous_revision: change.previousRevision ?? '',
  }));

/**
 * Runs a writer and reports `extra` validation items together with the writer's own (§8.6: every
 * problem at once); with no writer problem the extra items alone refuse the write.
 */
async function withExtraItems<T>(
  extra: readonly ValidationItem[],
  write: () => Promise<T>,
): Promise<T> {
  let result: T;
  try {
    result = await write();
  } catch (error) {
    if (extra.length > 0 && error instanceof ApiError && error.code === 'invalid_request') {
      throw new ApiError('invalid_request', { errors: [...(error.errors ?? []), ...extra] });
    }
    throw error;
  }
  if (extra.length > 0) throw new ApiError('invalid_request', { errors: [...extra] });
  return result;
}

function alreadyCurrent(): ApiError {
  return new ApiError('state_conflict', {
    errors: [
      {
        location: 'body',
        path: '',
        code: 'domain_rule',
        message: 'The revision has the current content: there is nothing to restore.',
      },
    ],
  });
}

/** Records what a claim-removing write reports, for the dry run and the token digest. */
class Removal {
  value: ClaimRemoval | undefined;
  readonly record = (removal: ClaimRemoval): void => {
    this.value = removal;
  };
}

function metaOf(declaration: ChangeDeclaration, restores?: string): ChangeMeta {
  return {
    changeClass: declaration.changeClass,
    reason: declaration.reason,
    ...(restores === undefined ? {} : { restoresRevisionId: restores }),
  };
}

// --------------------------------------------------------------------------------- section.update

/** Layer 1 of the texts of a section patch: pure, runs before the target is resolved (§8.6). */
export function parseSectionPatchTexts(input: SectionUpdateInput): {
  inputs: TextInput[];
  parsed: ParsedText[];
} {
  const inputs: TextInput[] = [];
  if (typeof input.summarySource === 'string') {
    inputs.push({
      path: '/summary_source',
      source: input.summarySource,
      profile: 'summary',
      ownerId: '',
    });
  }
  if (input.bodySource !== undefined) {
    inputs.push({ path: '/body_source', source: input.bodySource, profile: 'body', ownerId: '' });
  }
  return { inputs, parsed: parseTexts(inputs) };
}

export async function updateSection(
  deps: ReviseDeps,
  trx: Trx,
  principalId: string,
  sectionId: string,
  expectedRevision: string,
  input: SectionUpdateInput,
  texts: { inputs: TextInput[]; parsed: ParsedText[] },
  gate: WriteGate,
): Promise<WriteOutcome> {
  const current = await trx
    .selectFrom('section')
    .innerJoin('article', 'article.id', 'section.article_id')
    .select([
      'section.id as id',
      'section.revision as revision',
      'section.body_ast as body_ast',
      'section.summary_ast as summary_ast',
    ])
    .where('section.id', '=', sectionId)
    .where('section.trashed_at', 'is', null)
    .where('article.trashed_at', 'is', null)
    .executeTakeFirst();
  if (current === undefined) throw new ApiError('not_found');
  assertCurrent(sectionId, current.revision, expectedRevision);

  const superseded = input.declaration.changeClass === 'superseded';
  const { confirmed } = gate.precheck(superseded);

  const prepared = await checkTexts(
    trx,
    deps.policy,
    texts.inputs.map((text) => ({ ...text, ownerId: sectionId })),
    texts.parsed,
  );
  const summaryPrepared = typeof input.summarySource === 'string' ? prepared[0] : undefined;
  const bodyPrepared = input.bodySource === undefined ? undefined : prepared[prepared.length - 1];

  const changes: TextChange[] = [];
  if (bodyPrepared !== undefined) {
    changes.push({
      member: '/body_source',
      before: plainTextOf(current.body_ast),
      after: plainTextOf(bodyPrepared.ast),
    });
  }
  if (summaryPrepared !== undefined) {
    changes.push({
      member: '/summary_source',
      before: current.summary_ast === null ? null : plainTextOf(current.summary_ast),
      after: plainTextOf(summaryPrepared.ast),
    });
  }
  const warnings = editorialWarnings(input.declaration.changeClass, changes);

  const removal = new Removal();
  const move =
    input.articleId !== undefined || input.parentId !== undefined || input.position !== undefined
      ? {
          ...(input.articleId === undefined ? {} : { articleId: input.articleId }),
          ...(input.parentId === undefined ? {} : { parentId: input.parentId }),
          ...(input.position === undefined ? {} : { position: input.position }),
        }
      : undefined;
  const written = await saveSectionChange(trx, { now: deps.clock(), principalId }, sectionId, {
    ...(input.title === undefined ? {} : { title: input.title }),
    ...(input.summarySource === undefined
      ? {}
      : { summary: input.summarySource === null ? null : (summaryPrepared ?? null) }),
    ...(bodyPrepared === undefined ? {} : { body: bodyPrepared }),
    ...(input.language === undefined ? {} : { language: input.language }),
    ...(move === undefined ? {} : { move }),
    meta: metaOf(input.declaration),
    confirmClaimRemoval: confirmed,
    onRemoval: removal.record,
    expectedRevision,
  });
  const dry = gate.settle(superseded, removal.value, warnings);
  if (dry !== undefined) return { kind: 'dry_run', result: dry };

  const section = await getSection(trx, sectionId);
  if (section === undefined) throw new Error('the changed section cannot be read');
  return {
    kind: 'written',
    body: {
      ...section,
      ...(written.affected.length === 0 ? {} : { affected_articles: affectedOf(written.affected) }),
    },
    etag: section.revision,
  };
}

// ---------------------------------------------------------------------------------- source.update

export async function updateSource(
  deps: ReviseDeps,
  trx: Trx,
  principalId: string,
  sourceId: string,
  expectedRevision: string,
  input: SourceUpdateInput,
  gate: WriteGate,
): Promise<WriteOutcome> {
  const current = await trx
    .selectFrom('source')
    .select(['id', 'revision'])
    .where('id', '=', sourceId)
    .where('trashed_at', 'is', null)
    .executeTakeFirst();
  if (current === undefined) throw new ApiError('not_found');
  assertCurrent(sourceId, current.revision, expectedRevision);

  const superseded = input.declaration.changeClass === 'superseded';
  gate.precheck(superseded);
  // The merged CSL and the media reference are validated by the writer under the source lock;
  // an unknown tag is reported together with what it finds (§8.6: every problem at once).
  const tagErrors = await unusableTagItems(trx, input.tagIds ?? []);
  await withExtraItems(tagErrors, () =>
    saveSourceChange(trx, { now: deps.clock(), principalId }, sourceId, {
      ...(input.type === undefined ? {} : { type: input.type }),
      ...(input.csl === undefined ? {} : { cslPatch: input.csl }),
      ...(input.notes === undefined ? {} : { notes: input.notes }),
      ...(input.privateCopyMediaId === undefined
        ? {}
        : { privateCopyMediaId: input.privateCopyMediaId }),
      meta: metaOf(input.declaration),
      expectedRevision,
    }),
  );
  if (input.tagIds !== undefined) {
    await replaceTags(trx, deps.clock(), principalId, 'source', sourceId, input.tagIds);
  }
  const dry = gate.settle(superseded, undefined, []);
  if (dry !== undefined) return { kind: 'dry_run', result: dry };
  const source = await getSource(trx, sourceId);
  if (source === undefined) throw new Error('the changed source cannot be read');
  return { kind: 'written', body: source, etag: source.revision };
}

// --------------------------------------------------------------------------------- article.update

async function articleBody(
  trx: Trx,
  articleId: string,
  save: { revisionId: string | null; revisionNumber: number | null; warnings: readonly Warning[] },
): Promise<Record<string, unknown>> {
  const full = await getArticle(trx, articleId, { document: true });
  if (full === undefined) throw new Error('the changed article cannot be read');
  const { document, ...article } = full;
  return {
    ...article,
    save: {
      revision_id: save.revisionId,
      revision_number: save.revisionNumber,
      warnings: save.warnings,
      headings: (document as { headings: unknown[] }).headings,
    },
  };
}

export async function updateArticle(
  deps: ReviseDeps,
  trx: Trx,
  principalId: string,
  articleId: string,
  expectedRevision: string,
  input: ArticleUpdateInput,
  prepared: PreparedDocument | undefined,
  gate: WriteGate,
): Promise<WriteOutcome> {
  const current = await trx
    .selectFrom('article')
    .select(['id', 'revision', 'tldr_source', 'tldr_ast'])
    .where('id', '=', articleId)
    .where('trashed_at', 'is', null)
    .executeTakeFirst();
  if (current === undefined) throw new ApiError('not_found');
  assertCurrent(articleId, current.revision, expectedRevision);
  const tagErrors = await unusableTagItems(trx, input.tagIds ?? []);

  const declaration = input.declaration;
  const superseded = declaration?.changeClass === 'superseded';
  const { confirmed } = gate.precheck(superseded);

  const changes: TextChange[] = [];
  let tldr: PreparedText | null | undefined;
  let plans: ArticleSectionPlan[] | undefined;
  // The author's formatting of the whole document (what a document save keeps byte for byte).
  const documentLayout = prepared?.document.layout;
  if (prepared !== undefined && input.document !== undefined) {
    const rows = await trx
      .selectFrom('section')
      .selectAll()
      .where('article_id', '=', articleId)
      .where('trashed_at', 'is', null)
      .execute();
    const stored = new Map(rows.map((row) => [row.id, row]));
    const sectionIds = input.document.sectionIds ?? [];
    const unknown: ValidationItem[] = [];
    sectionIds.forEach((id, index) => {
      if (id !== null && !stored.has(id)) {
        unknown.push({
          location: 'body',
          path: `/document/section_ids/${String(index)}`,
          code: 'invalid_reference',
          message: 'The ID is not a section of this article.',
        });
      }
    });
    if (unknown.length > 0) throw new ApiError('invalid_request', { errors: unknown });
    const mapped = new Set(sectionIds.filter((id): id is string => id !== null));
    const omitted = [...stored.keys()].filter((id) => !mapped.has(id)).sort();
    if (omitted.length > 0) {
      // A document save never removes a section (§14.3 "Whole-article document").
      throw new ApiError('state_conflict', {
        errors: [
          {
            location: 'body',
            path: '/document/section_ids',
            code: 'section_removal_not_allowed',
            message: 'A document save cannot remove sections; use section.delete.',
            details: { section_ids: omitted },
          },
        ],
      });
    }

    const fresh = await newIds(trx, sectionIds.filter((id) => id === null).length);
    const ids = sectionIds.map((id) => id ?? fresh.shift() ?? '');
    const offset = prepared.hasTldr ? 1 : 0;

    // Which texts differ from the stored ones: only those are checked against the live
    // references (an untouched section keeps its stored text and AST).
    const checks: { slot: 'tldr' | number; input: TextInput; parsed: ParsedText }[] = [];
    const tldrInput = prepared.hasTldr ? prepared.inputs[0] : undefined;
    const tldrParsed = prepared.hasTldr ? prepared.parsed[0] : undefined;
    if (tldrInput !== undefined && tldrParsed !== undefined) {
      if (canonicalSource(tldrInput.source) !== current.tldr_source) {
        checks.push({
          slot: 'tldr',
          input: { ...tldrInput, ownerId: articleId },
          parsed: tldrParsed,
        });
      }
    }
    const rewritten = new Set<string>();
    prepared.document.sections.forEach((section, index) => {
      const id = ids[index] ?? '';
      const row = stored.get(id);
      const input0 = prepared.inputs[index + offset];
      const parsed0 = prepared.parsed[index + offset];
      if (input0 === undefined || parsed0 === undefined) return;
      if (canonicalSource(section.body.source) !== row?.body_source) {
        checks.push({ slot: index, input: { ...input0, ownerId: id }, parsed: parsed0 });
        if (row !== undefined) rewritten.add(id);
      }
    });
    const checked = await checkTexts(
      trx,
      deps.policy,
      checks.map((check) => check.input),
      checks.map((check) => check.parsed),
      rewritten,
    );
    const preparedBySlot = new Map<'tldr' | number, PreparedText>();
    checks.forEach((check, index) => {
      const text = checked[index];
      if (text !== undefined) preparedBySlot.set(check.slot, text);
    });

    tldr =
      prepared.document.tldr === null
        ? null
        : (preparedBySlot.get('tldr') ??
          (current.tldr_source === null || current.tldr_ast === null
            ? undefined
            : preparedFromRow(current.tldr_source, current.tldr_ast)));
    if (preparedBySlot.has('tldr')) {
      changes.push({
        member: '/document/source',
        before: current.tldr_ast === null ? null : plainTextOf(current.tldr_ast),
        after: plainTextOf(preparedBySlot.get('tldr')?.ast),
      });
    }

    const stack: { level: number; id: string }[] = [];
    const positions = new Map<string | null, number>();
    plans = prepared.document.sections.map((section, index) => {
      while ((stack[stack.length - 1]?.level ?? 0) >= section.level) stack.pop();
      const parentId = stack[stack.length - 1]?.id ?? null;
      const position = positions.get(parentId) ?? 0;
      positions.set(parentId, position + 1);
      const id = ids[index] ?? '';
      stack.push({ level: section.level, id });
      const body = preparedBySlot.get(index);
      const row = stored.get(id);
      if (body !== undefined && row !== undefined) {
        changes.push({
          member: '/document/source',
          before: plainTextOf(row.body_ast),
          after: plainTextOf(body.ast),
        });
      }
      return {
        id,
        isNew: row === undefined,
        parentId,
        position,
        title: section.title,
        body,
        layout: section.layout,
      };
    });
  }
  const warnings = editorialWarnings(declaration?.changeClass ?? 'editorial', changes);

  const removal = new Removal();
  const metadata = {
    ...(input.title === undefined ? {} : { title: input.title }),
    ...(input.description === undefined ? {} : { description: input.description }),
    ...(input.language === undefined ? {} : { language: input.language }),
    ...(input.homeFolderId === undefined ? {} : { homeFolderId: input.homeFolderId }),
    ...(input.crossListingFolderIds === undefined
      ? {}
      : { crossListingFolderIds: input.crossListingFolderIds }),
  };
  const written = await withExtraItems(tagErrors, () =>
    saveArticleChange(trx, { now: deps.clock(), principalId }, articleId, {
      expectedRevision,
      metadata,
      ...(tldr === undefined ? {} : { tldr }),
      ...(documentLayout === undefined ? {} : { layout: documentLayout }),
      ...(plans === undefined ? {} : { sections: plans }),
      meta:
        declaration === undefined
          ? { changeClass: 'editorial', reason: null }
          : metaOf(declaration),
      confirmClaimRemoval: confirmed,
      onRemoval: removal.record,
    }),
  );
  if (input.tagIds !== undefined) {
    await replaceTags(trx, deps.clock(), principalId, 'article', articleId, input.tagIds);
  }
  const dry = gate.settle(superseded, removal.value, warnings);
  if (dry !== undefined) return { kind: 'dry_run', result: dry };

  const body = await articleBody(trx, articleId, {
    revisionId: written.article?.revisionId ?? null,
    revisionNumber: written.article?.revisionNumber ?? null,
    warnings,
  });
  return { kind: 'written', body, etag: body['revision'] as string };
}

// --------------------------------------------------------------------------------- revision.revert

interface SectionSnapshotLike {
  title: string;
  summary: { source: string } | null;
  body: { source: string };
  language: Language | null;
  /** Absent in a snapshot written before the layout existed: canonical. */
  layout?: SectionLayout | null;
}

export async function revertRevision(
  deps: ReviseDeps,
  trx: Trx,
  principalId: string,
  revisionId: string,
  expectedRevision: string,
  declaration: ChangeDeclaration,
  gate: WriteGate,
): Promise<WriteOutcome> {
  const target = await trx
    .selectFrom('revision')
    .select(['id', 'entity_type', 'entity_id', 'snapshot'])
    .where('id', '=', revisionId)
    .executeTakeFirst();
  if (target === undefined) throw new ApiError('not_found');
  const now = deps.clock();
  const ctx = { now, principalId };
  const meta = metaOf(declaration, target.id);
  const superseded = declaration.changeClass === 'superseded';
  const removal = new Removal();
  let restoringId: string;
  let affected: readonly ArticleRevisionChange[] = [];
  let warnings: Warning[] = [];

  if (target.entity_type === 'section') {
    const snapshot = target.snapshot as unknown as SectionSnapshotLike;
    const current = await trx
      .selectFrom('section')
      .innerJoin('article', 'article.id', 'section.article_id')
      .select([
        'section.revision as revision',
        'section.body_ast as body_ast',
        'section.summary_ast as summary_ast',
      ])
      .where('section.id', '=', target.entity_id)
      .where('section.trashed_at', 'is', null)
      .where('article.trashed_at', 'is', null)
      .executeTakeFirst();
    if (current === undefined) throw new ApiError('not_found');
    assertCurrent(target.entity_id, current.revision, expectedRevision);
    const { confirmed } = gate.precheck(superseded);

    const inputs: TextInput[] = [];
    if (snapshot.summary !== null) {
      inputs.push({
        path: '',
        source: snapshot.summary.source,
        profile: 'summary',
        ownerId: target.entity_id,
      });
    }
    inputs.push({
      path: '',
      source: snapshot.body.source,
      profile: 'body',
      ownerId: target.entity_id,
    });
    const prepared = await checkTexts(trx, deps.policy, inputs, parseTexts(inputs));
    const body = prepared[prepared.length - 1];
    const summary = snapshot.summary === null ? null : (prepared[0] ?? null);
    if (body === undefined) throw new Error('no body text');
    warnings = editorialWarnings(declaration.changeClass, [
      { member: '/body', before: plainTextOf(current.body_ast), after: plainTextOf(body.ast) },
      {
        member: '/summary',
        before: current.summary_ast === null ? null : plainTextOf(current.summary_ast),
        after: summary === null ? null : plainTextOf(summary.ast),
      },
    ]);
    const written = await saveSectionChange(trx, ctx, target.entity_id, {
      title: snapshot.title,
      summary,
      body,
      language: snapshot.language,
      layout: snapshot.layout ?? null,
      meta,
      confirmClaimRemoval: confirmed,
      onRemoval: removal.record,
      expectedRevision,
    });
    if (written.unchanged === true) throw alreadyCurrent();
    restoringId = written.revisionId;
    affected = written.affected;
  } else if (target.entity_type === 'source') {
    const snapshot = target.snapshot as unknown as {
      type: string;
      csl: object;
      notes: string | null;
      private_copy_media_id: string | null;
    };
    const current = await trx
      .selectFrom('source')
      .select('revision')
      .where('id', '=', target.entity_id)
      .where('trashed_at', 'is', null)
      .executeTakeFirst();
    if (current === undefined) throw new ApiError('not_found');
    assertCurrent(target.entity_id, current.revision, expectedRevision);
    gate.precheck(superseded);
    const items: ValidationItem[] = [];
    const derived = checkCsl(snapshot.csl, '/csl', items);
    if (derived === undefined) throw new ApiError('invalid_request', { errors: items });
    const written = await saveSourceChange(trx, ctx, target.entity_id, {
      type: snapshot.type,
      csl: snapshot.csl,
      derived,
      notes: snapshot.notes,
      privateCopyMediaId: snapshot.private_copy_media_id,
      meta,
      expectedRevision,
    });
    if (written.unchanged === true) throw alreadyCurrent();
    restoringId = written.revisionId;
  } else {
    const result = await revertArticle(
      deps,
      trx,
      ctx,
      target,
      expectedRevision,
      meta,
      gate,
      removal,
    );
    restoringId = result.revisionId;
    warnings = result.warnings;
  }

  const dry = gate.settle(superseded, removal.value, warnings);
  if (dry !== undefined) return { kind: 'dry_run', result: dry };

  await appendAudit(trx, now, {
    action: 'revision.reverted',
    principalId,
    entityType: target.entity_type,
    entityId: target.entity_id,
    revisionId: restoringId,
    metadata: { restores: target.id, change_class: declaration.changeClass },
  });
  const restoring = await getRevision(trx, restoringId);
  if (restoring === undefined) throw new Error('the restoring revision cannot be read');
  const entityRevision = await entityToken(trx, target.entity_type, target.entity_id);
  return {
    kind: 'written',
    body: {
      ...restoring,
      entity_revision: entityRevision,
      ...(affected.length === 0 ? {} : { affected_articles: affectedOf(affected) }),
    },
    etag: entityRevision,
  };
}

async function entityToken(
  trx: Trx,
  type: 'article' | 'section' | 'source',
  id: string,
): Promise<string> {
  const row = await trx
    .selectFrom(type)
    .select('revision')
    .where('id', '=', id)
    .executeTakeFirstOrThrow();
  return row.revision;
}

interface ArticleSnapshotLike {
  title: string;
  description: string;
  language: Language;
  home_folder_id: string;
  cross_listing_folder_ids: string[];
  tldr: { source: string } | null;
  /** Absent in a snapshot written before the layout existed: canonical. */
  layout?: DocumentLayout | null;
  sections: {
    section_id: string;
    section_revision_id: string;
    parent_id: string | null;
    position: number;
  }[];
}

/**
 * Restores an article to a revision: its own members and, for every section of the revision's
 * manifest that is still a live section of the article, the content that section had in the
 * manifest. Sections added since are kept (a revert never deletes; that is `section.delete`),
 * and the structure (parent, order) is not touched: only content is restored (D-013, D-051).
 */
async function revertArticle(
  deps: ReviseDeps,
  trx: Trx,
  ctx: { now: Date; principalId: string },
  target: { id: string; entity_id: string; snapshot: object },
  expectedRevision: string,
  meta: ChangeMeta,
  gate: WriteGate,
  removal: Removal,
): Promise<{ revisionId: string; warnings: Warning[] }> {
  const articleId = target.entity_id;
  const snapshot = target.snapshot as unknown as ArticleSnapshotLike;
  const current = await trx
    .selectFrom('article')
    .select(['revision', 'tldr_source', 'tldr_ast'])
    .where('id', '=', articleId)
    .where('trashed_at', 'is', null)
    .executeTakeFirst();
  if (current === undefined) throw new ApiError('not_found');
  assertCurrent(articleId, current.revision, expectedRevision);
  const { confirmed } = gate.precheck(meta.changeClass === 'superseded');

  const live = await trx
    .selectFrom('section')
    .selectAll()
    .where('article_id', '=', articleId)
    .where('trashed_at', 'is', null)
    .execute();
  const liveById = new Map(live.map((row) => [row.id, row]));
  const manifest = snapshot.sections.filter((entry) => liveById.has(entry.section_id));
  const revisions =
    manifest.length === 0
      ? []
      : await trx
          .selectFrom('revision')
          .select(['id', 'snapshot'])
          .where(
            'id',
            'in',
            manifest.map((entry) => entry.section_revision_id),
          )
          .where('entity_type', '=', 'section')
          .execute();
  const snapshotById = new Map(
    revisions.map((row) => [row.id, row.snapshot as unknown as SectionSnapshotLike]),
  );

  interface Restore {
    id: string;
    revisionId: string;
    snap: SectionSnapshotLike;
  }
  const restores: Restore[] = [];
  for (const entry of manifest) {
    const snap = snapshotById.get(entry.section_revision_id);
    const row = liveById.get(entry.section_id);
    if (snap === undefined || row === undefined) continue; // that section revision was purged
    const differs =
      snap.title !== row.title ||
      snap.body.source !== row.body_source ||
      (snap.summary?.source ?? null) !== row.summary_source ||
      snap.language !== row.language ||
      layoutKey(snap.layout ?? null) !== layoutKey(row.layout);
    if (differs)
      restores.push({ id: entry.section_id, revisionId: entry.section_revision_id, snap });
  }

  // Layer 1 and 2 of every restored text against what exists now: a restoration needing purged or
  // unavailable payload is refused, never partially applied.
  const inputs: {
    restore: Restore | undefined;
    kind: 'tldr' | 'body' | 'summary';
    input: TextInput;
  }[] = [];
  const tldrChanged = (snapshot.tldr?.source ?? null) !== current.tldr_source;
  if (tldrChanged && snapshot.tldr !== null) {
    inputs.push({
      restore: undefined,
      kind: 'tldr',
      input: { path: '', source: snapshot.tldr.source, profile: 'summary', ownerId: articleId },
    });
  }
  for (const restore of restores) {
    if (
      restore.snap.summary !== null &&
      restore.snap.summary.source !== liveById.get(restore.id)?.summary_source
    ) {
      inputs.push({
        restore,
        kind: 'summary',
        input: {
          path: '',
          source: restore.snap.summary.source,
          profile: 'summary',
          ownerId: restore.id,
        },
      });
    }
    if (restore.snap.body.source !== liveById.get(restore.id)?.body_source) {
      inputs.push({
        restore,
        kind: 'body',
        input: { path: '', source: restore.snap.body.source, profile: 'body', ownerId: restore.id },
      });
    }
  }
  const rewritten = new Set(
    inputs.filter((entry) => entry.kind === 'body').map((entry) => entry.restore?.id ?? ''),
  );
  const checked = await checkTexts(
    trx,
    deps.policy,
    inputs.map((entry) => entry.input),
    parseTexts(inputs.map((entry) => entry.input)),
    rewritten,
  );
  const textOf = (
    restore: Restore | undefined,
    kind: 'tldr' | 'body' | 'summary',
  ): PreparedText | undefined => {
    const index = inputs.findIndex((entry) => entry.restore === restore && entry.kind === kind);
    return index < 0 ? undefined : checked[index];
  };

  // Section order and parents are members of the article revision (D-052): the live sections of
  // the manifest go back to its structure, sections added since keep theirs.
  const structure = restoredStructure(
    live.map((row) => ({
      id: row.id,
      parentId: row.parent_section_id,
      position: row.position,
    })),
    snapshot.sections.map((entry) => ({ sectionId: entry.section_id, parentId: entry.parent_id })),
    MAX_SECTION_DEPTH,
  );
  if (!structure.ok) {
    throw new ApiError('state_conflict', {
      errors: [
        {
          location: 'body',
          path: '',
          code: 'domain_rule',
          message: `Restoring the structure would nest a section deeper than ${String(MAX_SECTION_DEPTH)} levels.`,
        },
      ],
    });
  }
  const restoreById = new Map(restores.map((restore) => [restore.id, restore]));
  const listed = new Map(manifest.map((entry) => [entry.section_id, entry.section_revision_id]));

  const changes: TextChange[] = [];
  const plans: ArticleSectionPlan[] = [];
  // Depth first, then any live section the walk did not reach (one whose parent is not live).
  const walked = depthFirst(live).map(({ row }) => row);
  const reached = new Set(walked.map((row) => row.id));
  for (const row of [...walked, ...live.filter((candidate) => !reached.has(candidate.id))]) {
    const placement = structure.placements.get(row.id);
    if (placement === undefined) throw new Error('unreachable: every live section is placed');
    const restore = restoreById.get(row.id);
    const moved =
      placement.parentId !== row.parent_section_id || placement.position !== row.position;
    if (restore === undefined && !moved) continue;
    const body = restore === undefined ? undefined : textOf(restore, 'body');
    const summary = restore === undefined ? undefined : textOf(restore, 'summary');
    if (body !== undefined) {
      changes.push({
        member: `/sections/${row.id}`,
        before: plainTextOf(row.body_ast),
        after: plainTextOf(body.ast),
      });
    }
    const manifestRevision = listed.get(row.id);
    plans.push({
      id: row.id,
      isNew: false,
      parentId: placement.parentId,
      position: placement.position,
      title: restore?.snap.title ?? row.title,
      ...(body === undefined ? {} : { body }),
      ...(restore === undefined
        ? {}
        : {
            summary: restore.snap.summary === null ? null : summary,
            language: restore.snap.language,
            layout: restore.snap.layout ?? null,
          }),
      // A purged section revision cannot be named; the structure is restored all the same.
      restoresRevisionId:
        manifestRevision !== undefined && snapshotById.has(manifestRevision)
          ? manifestRevision
          : null,
    });
  }
  const tldr = tldrChanged
    ? snapshot.tldr === null
      ? null
      : (textOf(undefined, 'tldr') ?? null)
    : undefined;
  if (tldrChanged && tldr !== undefined && tldr !== null) {
    changes.push({
      member: '/tldr',
      before: current.tldr_ast === null ? null : plainTextOf(current.tldr_ast),
      after: plainTextOf(tldr.ast),
    });
  }
  const warnings = editorialWarnings(meta.changeClass, changes);

  const written = await saveArticleChange(trx, ctx, articleId, {
    expectedRevision,
    metadata: {
      title: snapshot.title,
      description: snapshot.description,
      language: snapshot.language,
      homeFolderId: snapshot.home_folder_id,
      crossListingFolderIds: snapshot.cross_listing_folder_ids,
    },
    ...(tldr === undefined ? {} : { tldr }),
    layout: snapshot.layout ?? null,
    sections: plans,
    meta,
    confirmClaimRemoval: confirmed,
    onRemoval: removal.record,
  });
  if (written.article === undefined) throw alreadyCurrent();
  return { revisionId: written.article.revisionId, warnings };
}
