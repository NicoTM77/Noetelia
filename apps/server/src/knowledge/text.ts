import {
  extractProvenance,
  extractReferences,
  parse,
  SourceTooLargeError,
  type DocumentNode,
  type ExtractedReferences,
  type MediaKind,
  type ParseError,
  type Profile,
  type ValidationContext,
} from '@noetelia/content';
import type { Kysely, Transaction } from 'kysely';

import type { DatabaseSchema } from '../db/database.ts';
import { ApiError, VALIDATION_ERRORS_MAX, type ValidationItem } from '../http/problem.ts';

/**
 * Validation of the Noetelia Markdown texts of a write (docs/KNOWLEDGE_MANAGEMENT.md §1;
 * spec/markdown/noetelia-markdown-1.md §7). Layer 1 (syntax) runs on every text first and every
 * located error is reported at once. Only if all texts are syntactically valid does layer 2 check
 * the references against live entities: the context is built from the database, so a reference
 * to a trashed or missing entity is unknown (§7.3). The AST is a pure function of the source; it
 * is stored next to the canonical source and never contains database data.
 */

export interface TextInput {
  /** JSON Pointer of the request member that holds the text (`/body_source`, `/document/source`). */
  readonly path: string;
  readonly source: string;
  readonly profile: Profile;
  /** The section the text belongs to; claim and citation IDs are owned by it (`id_conflict`). */
  readonly ownerId: string;
  /** Position of the text inside a document source, to report spans relative to the document. */
  readonly base?: { readonly startLine: number; readonly startOffset: number };
}

export interface PreparedText {
  /** The canonical source: line endings normalized to LF, no other rewriting. */
  readonly source: string;
  readonly ast: DocumentNode;
  readonly refs: ExtractedReferences;
}

export interface TextPolicy {
  /** Hosts of external videos that may be embedded; empty by default (D-016). */
  readonly videoHosts: readonly string[];
}

type Executor = Kysely<DatabaseSchema> | Transaction<DatabaseSchema>;

function itemOf(input: TextInput, error: ParseError): ValidationItem {
  const base = input.base;
  const shift = (position: { line: number; column: number; offset: number }) =>
    base === undefined
      ? position
      : {
          line: position.line + base.startLine - 1,
          column: position.column,
          offset: position.offset + base.startOffset,
        };
  return {
    location: 'body',
    path: input.path,
    // A reference that does not resolve is `invalid_reference` over REST (API_SPECIFICATION.md §14.3).
    code: error.code === 'unknown_reference' ? 'invalid_reference' : error.code,
    message: error.message.slice(0, 300),
    rule: error.rule,
    span: { start: shift(error.location.start), end: shift(error.location.end) },
    ...(error.hint === null ? {} : { hint: error.hint.slice(0, 300) }),
    ...(error.details === undefined ? {} : { details: error.details }),
  };
}

/** `Claim.citations` is bounded by the contract (`maxItems` 100): a claim cannot carry more. */
export const CLAIM_CITATIONS_MAX = 100;

/**
 * Citations attach to the nearest enclosing claim (provenance-1.md §3.4); more than
 * `CLAIM_CITATIONS_MAX` on one claim could not be read back through `claim.get` and `claim.list`,
 * so the write is refused (`too_many_items`, no truncation). The item is located by the claim ID
 * and the AST pointer of the first citation over the limit (API_SPECIFICATION.md §14.6.2).
 */
function claimCitationItems(input: TextInput, ast: DocumentNode): ValidationItem[] {
  const counts = new Map<string, number>();
  const items: ValidationItem[] = [];
  for (const citation of extractProvenance(ast).citations) {
    if (citation.target.type !== 'claim') continue;
    const claimId = citation.target.id;
    const count = (counts.get(claimId) ?? 0) + 1;
    counts.set(claimId, count);
    if (count === CLAIM_CITATIONS_MAX + 1) {
      items.push({
        location: 'body',
        path: input.path,
        code: 'too_many_items',
        message: `A claim can have at most ${String(CLAIM_CITATIONS_MAX)} citations.`,
        details: { claim_id: claimId, pointer: citation.position.pointer },
      });
    }
  }
  return items;
}

/** The stored form of a source: no byte-order mark, LF line endings (noetelia-markdown-1.md §2.2). */
export function canonicalSource(source: string): string {
  return (source.startsWith('\uFEFF') ? source.slice(1) : source).replace(/\r\n?/gu, '\n');
}

/** Media kind of a stored type, or `undefined` for types no directive can embed (PDF). */
export function mediaKindOf(mediaType: string | null): MediaKind | undefined {
  if (mediaType === null) return undefined;
  if (mediaType.startsWith('image/')) return 'image';
  if (mediaType === 'video/mp4') return 'video';
  if (mediaType === 'audio/mp4') return 'audio';
  return undefined;
}

/** A text that passed layer 1: syntax and structure, no database involved. */
export interface ParsedText {
  readonly ast: DocumentNode;
  readonly refs: ExtractedReferences;
}

/**
 * Layer 1 of every text: throws `400 invalid_request` with all located syntax errors (at most
 * 100) or returns the ASTs in the order of `inputs`. Pure: no database, so it belongs to the
 * request validation that precedes target resolution (API_SPECIFICATION.md §8.6 step 7).
 */
export function parseTexts(inputs: readonly TextInput[]): ParsedText[] {
  const items: ValidationItem[] = [];
  const syntax: (ParsedText | undefined)[] = [];

  for (const input of inputs) {
    try {
      const result = parse(input.source, { profile: input.profile });
      if (result.ok) {
        syntax.push({ ast: result.ast, refs: extractReferences(result.ast) });
        items.push(...claimCitationItems(input, result.ast));
      } else {
        syntax.push(undefined);
        items.push(...result.errors.map((error) => itemOf(input, error)));
      }
    } catch (error) {
      if (!(error instanceof SourceTooLargeError)) throw error;
      syntax.push(undefined);
      items.push({
        location: 'body',
        path: input.path,
        code: 'too_long',
        message: 'The source is too long.',
      });
    }
  }
  if (items.length > 0) throw new ApiError('invalid_request', { errors: items });
  return syntax as ParsedText[];
}

/**
 * Layer 2 of every text against live entities (§7.3): unknown or trashed link targets, missing
 * media and disallowed video hosts, all reported at once. Part of the execution (§8.6 step 10).
 * The returned texts are in the order of `inputs`.
 */
export async function checkTexts(
  db: Executor,
  policy: TextPolicy,
  inputs: readonly TextInput[],
  parsed: readonly ParsedText[],
  /**
   * Sections whose claim and citation rows this write replaces: an ID they own may move to
   * another of them in the same write (a document save), so it is not an `id_conflict`.
   */
  rewritten: ReadonlySet<string> = new Set(),
): Promise<PreparedText[]> {
  const items: ValidationItem[] = [];
  const articles = new Set<string>();
  const sections = new Set<string>();
  const sources = new Set<string>();
  const media = new Set<string>();
  const claimIds = new Set<string>();
  const citationIds = new Set<string>();
  for (const { refs } of parsed) {
    for (const link of refs.links) {
      if (link.kind === 'article') articles.add(link.id);
      else if (link.kind === 'section') sections.add(link.id);
      else if (link.kind === 'source') sources.add(link.id);
    }
    for (const id of refs.sources) sources.add(id);
    for (const ref of refs.media) media.add(ref.id);
    for (const id of refs.claims) claimIds.add(id);
    for (const id of refs.citations) citationIds.add(id);
  }

  const [articleRows, sectionRows, mediaRows, sourceRows, claimRows, citationRows] =
    await Promise.all([
      articles.size === 0
        ? []
        : db
            .selectFrom('article')
            .select('id')
            .where('id', 'in', [...articles])
            .where('trashed_at', 'is', null)
            .execute(),
      sections.size === 0
        ? []
        : db
            .selectFrom('section')
            .innerJoin('article', 'article.id', 'section.article_id')
            .select('section.id')
            .where('section.id', 'in', [...sections])
            .where('section.trashed_at', 'is', null)
            .where('article.trashed_at', 'is', null)
            .execute(),
      media.size === 0
        ? []
        : db
            .selectFrom('media')
            .select(['id', 'media_type', 'state'])
            .where('id', 'in', [...media])
            .execute(),
      sources.size === 0
        ? []
        : db
            .selectFrom('source')
            .select('id')
            .where('id', 'in', [...sources])
            .where('trashed_at', 'is', null)
            .execute(),
      claimIds.size === 0
        ? []
        : db
            .selectFrom('claim')
            .select(['id', 'section_id'])
            .where('id', 'in', [...claimIds])
            .execute(),
      citationIds.size === 0
        ? []
        : db
            .selectFrom('citation')
            .select(['id', 'section_id'])
            .where('id', 'in', [...citationIds])
            .execute(),
    ]);
  const known = {
    article: articleRows.map((row) => row.id),
    section: sectionRows.map((row) => row.id),
    // Objectives and paths do not exist yet (later cards): never resolvable.
    objective: [] as string[],
    source: sourceRows.map((row) => row.id),
    path: [] as string[],
  };
  // The section that owns a claim or citation ID already (`id_conflict`, provenance-1.md §2.1).
  const claimOwners = Object.fromEntries(
    claimRows
      .filter((row) => !rewritten.has(row.section_id))
      .map((row) => [row.id, row.section_id]),
  );
  const citationOwners = Object.fromEntries(
    citationRows
      .filter((row) => !rewritten.has(row.section_id))
      .map((row) => [row.id, row.section_id]),
  );
  const storedKinds = new Map(mediaRows.map((row) => [row.id, mediaKindOf(row.media_type)]));
  // A live copy of a type no directive can embed (PDF, unknown type) is attachment-only (§7.3;
  // MEDIA_STORAGE.md §2.1, §8). Copies that are not live are judged by the saving transaction.
  const notEmbeddable = new Set(
    mediaRows
      .filter((row) => row.state === 'live' && mediaKindOf(row.media_type) === undefined)
      .map((row) => row.id),
  );

  inputs.forEach((input, index) => {
    const entry = parsed[index];
    if (entry === undefined) return;
    // Media that exist but are not live (pending, withdrawn, retiring) are judged by the saving
    // transaction (`attachment_unavailable`), so here they carry the kind the text expects. A
    // live copy that is not embeddable carries a kind that no directive of that reference expects,
    // so the parser refuses it as `media_kind_mismatch`.
    const mediaKinds: Record<string, MediaKind> = {};
    for (const ref of entry.refs.media) {
      if (!storedKinds.has(ref.id)) continue;
      const stored = storedKinds.get(ref.id);
      mediaKinds[ref.id] =
        stored ??
        (notEmbeddable.has(ref.id) ? (ref.kind === 'image' ? 'video' : 'image') : ref.kind);
    }
    const context: ValidationContext = {
      section_id: input.ownerId,
      known,
      media: mediaKinds,
      claims: claimOwners,
      citations: citationOwners,
      video_hosts: policy.videoHosts,
    };
    const result = parse(input.source, { profile: input.profile, context });
    if (!result.ok) {
      items.push(
        ...result.errors.map((error) => {
          const item = itemOf(input, error);
          const id = error.details?.['id'];
          return error.code === 'media_kind_mismatch' &&
            typeof id === 'string' &&
            notEmbeddable.has(id)
            ? { ...item, message: 'The media is a document that cannot be embedded.' }
            : item;
        }),
      );
    }
  });
  if (items.length > 0) {
    throw new ApiError('invalid_request', { errors: items.slice(0, VALIDATION_ERRORS_MAX + 1) });
  }

  return inputs.map((input, index) => {
    const entry = parsed[index];
    if (entry === undefined) throw new Error('unreachable: every text parsed');
    return { source: canonicalSource(input.source), ast: entry.ast, refs: entry.refs };
  });
}
