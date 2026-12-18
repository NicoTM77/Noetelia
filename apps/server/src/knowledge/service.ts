import {
  checkSectionIds,
  parseDocument,
  type DocumentError,
  type DocumentParseResult,
} from '@noetelia/content';
import type { Kysely, Transaction } from 'kysely';

import type { DatabaseSchema } from '../db/database.ts';
import { ApiError, type ValidationItem } from '../http/problem.ts';
import type { ArticleCreateInput, SectionCreateInput } from './input.ts';
import { getArticle, getSection } from './read.ts';
import { getSource } from './read-provenance.ts';
import {
  newIds,
  saveNewArticle,
  saveNewSection,
  unusableFolderItems,
  type PlannedSection,
  type WriteContext,
} from './save.ts';
import { assignTags, unusableTagItems } from './tags.ts';
import { saveNewSource } from './source-save.ts';
import type { SourceCreateInput } from './source-input.ts';
import {
  checkTexts,
  parseTexts,
  type ParsedText,
  type TextInput,
  type TextPolicy,
} from './text.ts';

/**
 * Use cases of article and section creation (docs/KNOWLEDGE_MANAGEMENT.md §2): validation of the
 * request content, the transaction around the shared revision writer, and the response
 * representation. Handlers (REST today, MCP later) call these; none implements business rules.
 */

type Db = Kysely<DatabaseSchema>;
type Trx = Transaction<DatabaseSchema>;

export interface KnowledgeDeps {
  readonly db: Db;
  readonly clock: () => Date;
  readonly policy: TextPolicy;
}

function documentItem(error: DocumentError, sourcePath: string): ValidationItem {
  return {
    location: 'body',
    path: error.location === undefined ? `/document${error.path ?? ''}` : sourcePath,
    code: error.code,
    message: error.message,
    rule: error.rule,
    ...(error.location === undefined ? {} : { span: error.location }),
    ...(error.details === undefined ? {} : { details: error.details }),
  };
}

/** A document that passed the grammar, with the validated Markdown of its texts. */
export interface PreparedDocument {
  readonly document: Extract<DocumentParseResult, { ok: true }>['document'];
  /** Layer 1 results: the TL;DR (when present) first, then one body per heading. */
  readonly inputs: readonly TextInput[];
  readonly parsed: readonly ParsedText[];
  readonly hasTldr: boolean;
}

/**
 * Document grammar (D-019, §14.3) and Markdown syntax of every text, all pure: throws
 * `400 invalid_request` with every located error. Texts of the document report spans relative to
 * the document source.
 */
export function parseArticleDocument(
  input: ArticleCreateInput['document'] & object,
  mode: 'create' | 'update' = 'create',
): PreparedDocument {
  const result = parseDocument(input.source);
  const items: ValidationItem[] = [];
  if (!result.ok) {
    throw new ApiError('invalid_request', {
      errors: result.errors.map((error) => documentItem(error, '/document/source')),
    });
  }
  const { document } = result;
  if (input.sectionIds === undefined && mode === 'update') {
    // The mapping of headings to existing sections is the point of a document save (D-019).
    items.push({
      location: 'body',
      path: '/document/section_ids',
      code: 'required',
      message: 'A document save needs one section_ids entry per heading.',
    });
  }
  if (input.sectionIds !== undefined) {
    items.push(
      ...checkSectionIds(document.sections.length, input.sectionIds).map((error) =>
        documentItem(error, '/document/source'),
      ),
    );
    // Creating an article creates its sections: no existing section can be mapped. On a save
    // the IDs are checked against the article's sections once it is resolved.
    if (mode === 'create') {
      input.sectionIds.forEach((id, index) => {
        if (id !== null) {
          items.push({
            location: 'body',
            path: `/document/section_ids/${String(index)}`,
            code: 'invalid_reference',
            message: 'The ID is not a section of this article.',
          });
        }
      });
    }
  }
  if (items.length > 0) throw new ApiError('invalid_request', { errors: items });

  const inputs: TextInput[] = [];
  if (document.tldr !== null) {
    inputs.push({
      path: '/document/source',
      source: document.tldr.source,
      profile: 'summary',
      ownerId: '', // set when the IDs exist (layer 2)
      base: document.tldr,
    });
  }
  document.sections.forEach((section) => {
    inputs.push({
      path: '/document/source',
      source: section.body.source,
      profile: 'body',
      ownerId: '', // set when the IDs exist (layer 2)
      base: section.body,
    });
  });
  return {
    document,
    inputs,
    parsed: parseTexts(inputs),
    hasTldr: document.tldr !== null,
  };
}

export interface CreatedArticle {
  readonly body: Record<string, unknown>;
  readonly etag: string;
  readonly location: string;
}

/** Creates an article, optionally with the sections of its first document. */
export async function createArticle(
  deps: KnowledgeDeps,
  trx: Trx,
  principalId: string,
  input: ArticleCreateInput,
  prepared: PreparedDocument | undefined,
): Promise<CreatedArticle> {
  const ctx: WriteContext = { now: deps.clock(), principalId };

  // Unknown or trashed folders and tags are reported together (UN-LIB-07, `invalid_reference`).
  const placement = [
    ...(await unusableFolderItems(trx, input.homeFolderId, input.crossListingFolderIds)),
    ...(await unusableTagItems(trx, input.tagIds)),
  ];
  if (placement.length > 0) throw new ApiError('invalid_request', { errors: placement });

  const sectionCount = prepared?.document.sections.length ?? 0;
  const ids = await newIds(trx, 1 + sectionCount);
  const articleId = ids[0];
  if (articleId === undefined) throw new Error('no article ID');

  const sections: PlannedSection[] = [];
  let tldr = null;
  if (prepared !== undefined) {
    // The context of layer 2 needs the owning IDs, which exist only now.
    // ids[0] is the article, ids[k + 1] the k-th section; the TL;DR (if any) is text 0.
    const offset = prepared.hasTldr ? 1 : 0;
    const inputs = prepared.inputs.map((text, index) => ({
      ...text,
      ownerId: prepared.hasTldr && index === 0 ? articleId : (ids[index - offset + 1] ?? articleId),
    }));
    const texts = await checkTexts(trx, deps.policy, inputs, prepared.parsed);
    tldr = prepared.hasTldr ? (texts[0] ?? null) : null;
    const bodies = prepared.hasTldr ? texts.slice(1) : texts;

    const stack: { level: number; id: string }[] = [];
    const positions = new Map<string | null, number>();
    prepared.document.sections.forEach((section, index) => {
      while ((stack[stack.length - 1]?.level ?? 0) >= section.level) stack.pop();
      const parentId = stack[stack.length - 1]?.id ?? null;
      const position = positions.get(parentId) ?? 0;
      positions.set(parentId, position + 1);
      const id = ids[index + 1];
      const body = bodies[index];
      if (id === undefined || body === undefined) throw new Error('document plan is inconsistent');
      stack.push({ level: section.level, id });
      sections.push({
        id,
        parentId,
        position,
        title: section.title,
        summary: null,
        body,
        language: null,
        layout: section.layout,
      });
    });
  }

  const written = await saveNewArticle(trx, ctx, {
    id: articleId,
    title: input.title,
    description: input.description,
    language: input.language,
    homeFolderId: input.homeFolderId,
    crossListingFolderIds: input.crossListingFolderIds,
    tagCount: input.tagIds.length,
    tldr,
    layout: prepared?.document.layout ?? null,
    sections,
  });
  await assignTags(trx, ctx.now, 'article', articleId, input.tagIds);

  const full = await getArticle(trx, articleId, { document: true });
  if (full === undefined) throw new Error('the created article cannot be read');
  const { document, ...article } = full;
  return {
    body: {
      ...article,
      save: {
        revision_id: written.article.revisionId,
        revision_number: written.article.revisionNumber,
        warnings: [],
        headings: (document as { headings: unknown[] }).headings,
      },
    },
    etag: written.article.revision,
    location: `/api/v1/articles/${articleId}`,
  };
}

export interface CreatedSection {
  readonly body: Record<string, unknown>;
  readonly etag: string;
  readonly location: string;
}

/** Validates the Markdown syntax of a new section (pure; the references are checked later). */
export function parseSectionTexts(input: SectionCreateInput): {
  inputs: TextInput[];
  parsed: ParsedText[];
} {
  const inputs: TextInput[] = [];
  if (input.summarySource !== null) {
    inputs.push({
      path: '/summary_source',
      source: input.summarySource,
      profile: 'summary',
      ownerId: '',
    });
  }
  inputs.push({ path: '/body_source', source: input.bodySource, profile: 'body', ownerId: '' });
  return { inputs, parsed: parseTexts(inputs) };
}

/** Adds a section to an article (`section.create`; the article revision changes). */
export async function createSection(
  deps: KnowledgeDeps,
  trx: Trx,
  principalId: string,
  articleId: string,
  input: SectionCreateInput,
  texts: { inputs: TextInput[]; parsed: ParsedText[] },
): Promise<CreatedSection> {
  const exists = await trx
    .selectFrom('article')
    .select('id')
    .where('id', '=', articleId)
    .where('trashed_at', 'is', null)
    .executeTakeFirst();
  if (exists === undefined) throw new ApiError('not_found');

  const [sectionId] = await newIds(trx, 1);
  if (sectionId === undefined) throw new Error('no section ID');
  const prepared = await checkTexts(
    trx,
    deps.policy,
    texts.inputs.map((text) => ({ ...text, ownerId: sectionId })),
    texts.parsed,
  );
  const body = prepared[prepared.length - 1];
  if (body === undefined) throw new Error('no body text');

  const written = await saveNewSection(
    trx,
    { now: deps.clock(), principalId },
    {
      id: sectionId,
      articleId,
      parentId: input.parentId,
      position: input.position,
      title: input.title,
      summary: input.summarySource === null ? null : (prepared[0] ?? null),
      body,
      language: input.language,
      meta: { changeClass: input.changeClass, reason: input.reason },
    },
  );
  const section = await getSection(trx, sectionId);
  if (section === undefined) throw new Error('the created section cannot be read');
  return {
    body: {
      ...section,
      affected_articles: written.affected.map((change) => ({
        article_id: change.articleId,
        revision: change.revision,
        // A section write always replaces an existing article token.
        previous_revision: change.previousRevision ?? '',
      })),
    },
    etag: section.revision,
    location: `/api/v1/sections/${sectionId}`,
  };
}

export interface CreatedSource {
  readonly body: Record<string, unknown>;
  readonly etag: string;
  readonly location: string;
}

/**
 * Creates a source from the CSL-JSON supplied (`source.create`). Nothing is fetched: the URL and
 * the identifiers are stored as given (CON-001, SECURITY.md outbound profile).
 */
export async function createSource(
  deps: KnowledgeDeps,
  trx: Trx,
  principalId: string,
  input: SourceCreateInput,
): Promise<CreatedSource> {
  const unusable = await unusableTagItems(trx, input.tagIds);
  if (unusable.length > 0) throw new ApiError('invalid_request', { errors: unusable });
  const written = await saveNewSource(
    trx,
    { now: deps.clock(), principalId },
    {
      type: input.type,
      csl: input.csl,
      derived: input.derived,
      notes: input.notes,
      privateCopyMediaId: input.privateCopyMediaId,
    },
  );
  await assignTags(trx, deps.clock(), 'source', written.sourceId, input.tagIds);
  const source = await getSource(trx, written.sourceId);
  if (source === undefined) throw new Error('the created source cannot be read');
  return {
    body: source,
    etag: source.revision,
    location: `/api/v1/sources/${written.sourceId}`,
  };
}
