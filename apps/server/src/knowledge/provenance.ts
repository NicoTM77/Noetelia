import {
  citedSources,
  computePins,
  extractProvenance,
  resolvePin,
  type DerivedCitation,
  type DocumentNode,
  type SourcePin,
} from '@noetelia/content';
import type { Kysely, Transaction } from 'kysely';

import { appendAudit } from '../audit/audit.ts';
import type { DatabaseSchema } from '../db/database.ts';
import { canonicalJson } from '../http/idempotency.ts';
import { ApiError } from '../http/problem.ts';
import type { ClaimRemoval } from './confirmation.ts';

/**
 * The write side of provenance (docs/SOURCE_PROVENANCE.md §3–§4; spec/markdown/provenance-1.md
 * §1, §5): the claim, citation and citation-source rows derived from the AST of a section body, and
 * the source pins of a section revision. Both run inside the transaction of the revision (CON-009:
 * REST and MCP handlers cannot bypass the shared writer in `save.ts`, which calls this module).
 *
 * The body is the only authoritative statement of what is cited (provenance-1.md §1): the rows are
 * replaced as a whole with every body, and a revision keeps its own body, so history is never
 * reconstructed from these rows.
 */

type Trx = Transaction<DatabaseSchema>;

/** PostgreSQL `unique_violation`. */
function isUniqueViolation(error: unknown): boolean {
  return (
    typeof error === 'object' && error !== null && (error as { code?: unknown }).code === '23505'
  );
}

function idConflict(path: string): ApiError {
  return new ApiError('invalid_request', {
    errors: [
      {
        location: 'body',
        path,
        code: 'id_conflict',
        message: 'A claim or citation ID belongs to another section.',
      },
    ],
  });
}

/**
 * The pins of a section revision being written (provenance-1.md §5): the revision currently in
 * force of every distinct cited source, sorted by source ID. The cited source rows are locked
 * `FOR SHARE` in ID order, so a concurrent source edit either commits before the pin is read or
 * waits until this revision is committed: the pin is the revision in force at creation.
 */
export async function pinsOf(
  trx: Trx,
  ast: DocumentNode,
  path: string,
): Promise<readonly SourcePin[]> {
  const cited = citedSources(ast);
  if (cited.length === 0) return [];
  const rows = await trx
    .selectFrom('source')
    .select(['id', 'revision'])
    .where('id', 'in', cited)
    .where('trashed_at', 'is', null)
    .orderBy('id')
    .forShare()
    .execute();
  const result = computePins(ast, Object.fromEntries(rows.map((row) => [row.id, row.revision])));
  if ('error' in result) {
    // Layer 2 already checked the sources; this is a source trashed or purged in between.
    throw new ApiError('invalid_request', {
      errors: [
        {
          location: 'body',
          path,
          code: 'invalid_reference',
          message: 'A cited source does not exist.',
        },
      ],
    });
  }
  return result.pins;
}

/** What a claim contributes to change detection: its text and its citations, without positions. */
function citationDigest(citation: {
  id: string;
  kind: string;
  stance: string;
  passage: string | null;
  note: string | null;
  sources: readonly { source_id: string; locator: unknown }[];
}): string {
  return canonicalJson({
    id: citation.id,
    kind: citation.kind,
    stance: citation.stance,
    passage: citation.passage,
    note: citation.note,
    sources: citation.sources.map((source) => ({
      source_id: source.source_id,
      locator: source.locator,
    })),
  });
}

export interface RecordOptions {
  /** The acting principal: owner of the trash entries of the relationships a removal takes along. */
  readonly principalId: string;
  /**
   * The caller holds the `X-Confirmation-Token` of a matching dry run for removing claims that
   * have dependents (API_SPECIFICATION.md §14.3 "Claim removal"; D-014).
   */
  readonly confirmClaimRemoval: boolean;
  /** Receives the removed claims that have dependents, confirmed or not (dry run, token digest). */
  readonly onRemoval?: (removal: ClaimRemoval) => void;
}

export interface ProvenanceEntry {
  readonly sectionId: string;
  readonly ast: DocumentNode;
}

/**
 * Replaces the claim, citation and citation-source rows of a section with those of its new body.
 * A claim that disappears from the body while citations are attached to it has dependents: the
 * write is `409 state_conflict` (`dependents_require_confirmation`) unless the removal is
 * confirmed (D-014, P-2). Nothing is written in that case.
 */
export async function recordProvenance(
  trx: Trx,
  now: Date,
  sectionId: string,
  ast: DocumentNode,
  options: RecordOptions,
): Promise<void> {
  await recordProvenanceBatch(trx, now, [{ sectionId, ast }], options);
}

/**
 * A confirmed claim removal soft-deletes the relationships whose end was a removed claim, each as
 * an entry of its own in the trash (API_SPECIFICATION.md §14.3 "Claim removal"; D-053): never left
 * dangling, never silently kept. `trash.restore` brings one back once the claim exists again (the
 * restore is blocked by `endpoint_trashed` while it does not).
 */
async function trashEdges(
  trx: Trx,
  now: Date,
  principalId: string,
  edgeIds: readonly string[],
): Promise<void> {
  if (edgeIds.length === 0) return;
  await trx
    .updateTable('relationship')
    .set({ trashed_at: now })
    .where('id', 'in', [...edgeIds])
    .execute();
  await trx
    .insertInto('trash_entry')
    .values(
      edgeIds.map((id) => ({
        entity_id: id,
        entity_type: 'relationship' as const,
        deleted_at: now,
        deleted_by: principalId,
        reason: null,
      })),
    )
    .execute();
  for (const id of edgeIds) {
    await appendAudit(trx, now, {
      action: 'relationship.trashed',
      principalId,
      entityType: 'relationship',
      entityId: id,
      metadata: { cause: 'claim_removal' },
    });
  }
}

/**
 * The same for several sections of one write (a document save, the revert of an article). A claim
 * or citation ID that moves from one of these sections to another in the same write keeps its ID
 * (and a claim its `created_at`): ownership is settled by the whole write, not section by section,
 * so the moving ID is released before it is taken (§14.3 "Claim removal": a claim whose directive
 * moves to another section in the same write is not removed).
 */
export async function recordProvenanceBatch(
  trx: Trx,
  now: Date,
  entries: readonly ProvenanceEntry[],
  options: RecordOptions,
): Promise<void> {
  if (entries.length === 0) return;
  const sectionIds = entries.map((entry) => entry.sectionId);
  const derivedBySection = new Map(
    entries.map((entry) => [entry.sectionId, extractProvenance(entry.ast)]),
  );

  const [previousClaims, previousCitations, previousSources] = await Promise.all([
    trx.selectFrom('claim').selectAll().where('section_id', 'in', sectionIds).execute(),
    trx
      .selectFrom('citation')
      .select(['id', 'claim_id', 'kind', 'stance', 'passage', 'note', 'ordinal'])
      .where('section_id', 'in', sectionIds)
      .orderBy('ordinal')
      .execute(),
    trx
      .selectFrom('citation_source as cs')
      .innerJoin('citation as c', 'c.id', 'cs.citation_id')
      .select(['cs.citation_id', 'cs.position', 'cs.source_id', 'cs.locator_json'])
      .where('c.section_id', 'in', sectionIds)
      .orderBy('cs.position')
      .execute(),
  ]);

  const newIds = new Set(
    [...derivedBySection.values()].flatMap((derived) => derived.claims.map((claim) => claim.id)),
  );
  const removed = previousClaims.filter((claim) => !newIds.has(claim.id)).map((claim) => claim.id);
  if (removed.length > 0) {
    const attached = previousCitations.filter(
      (citation) => citation.claim_id !== null && removed.includes(citation.claim_id),
    ).length;
    // Live relationships (`disputes`, `supports`) that name a removed claim are dependents too
    // (API_SPECIFICATION.md §14.3 "Claim removal"; D-018). A confirmed removal takes them to the
    // trash below; they are locked in ID order, the order of every writer of relationship rows.
    const linked = await trx
      .selectFrom('relationship')
      .select(['id', 'source_id', 'target_id'])
      .where('trashed_at', 'is', null)
      .where((eb) =>
        eb.or([
          eb.and([eb('source_type', '=', 'claim'), eb('source_id', 'in', removed)]),
          eb.and([eb('target_type', '=', 'claim'), eb('target_id', 'in', removed)]),
        ]),
      )
      .orderBy('id')
      .forUpdate()
      .execute();
    if (attached > 0 || linked.length > 0) {
      const claimIds = removed
        .filter(
          (id) =>
            previousCitations.some((citation) => citation.claim_id === id) ||
            linked.some((edge) => edge.source_id === id || edge.target_id === id),
        )
        .sort();
      const dependents = [
        ...(attached > 0
          ? [{ entity_type: 'claim', kind: 'citation', count: attached } as const]
          : []),
        ...(linked.length > 0
          ? [{ entity_type: 'claim', kind: 'relationship', count: linked.length } as const]
          : []),
      ];
      options.onRemoval?.({ claimIds, dependents });
      if (!options.confirmClaimRemoval) {
        throw new ApiError('state_conflict', {
          errors: [
            {
              location: 'body',
              path: '',
              code: 'dependents_require_confirmation',
              message: 'The write removes claims that have dependents.',
              details: { claim_ids: claimIds, dependents },
            },
          ],
        });
      }
      await trashEdges(
        trx,
        now,
        options.principalId,
        linked.map((edge) => edge.id),
      );
    }
  }

  // The digest of each claim before the write, to keep `updated_at` for claims that did not change.
  const sourcesByCitation = new Map<string, { source_id: string; locator: unknown }[]>();
  for (const row of previousSources) {
    const list = sourcesByCitation.get(row.citation_id) ?? [];
    list.push({ source_id: row.source_id, locator: row.locator_json });
    sourcesByCitation.set(row.citation_id, list);
  }
  const previousDigest = new Map<string, string>();
  for (const claim of previousClaims) {
    const cited = previousCitations
      .filter((citation) => citation.claim_id === claim.id)
      .map((citation) =>
        citationDigest({ ...citation, sources: sourcesByCitation.get(citation.id) ?? [] }),
      );
    previousDigest.set(claim.id, canonicalJson({ text: claim.text, citations: cited }));
  }
  const previousById = new Map(previousClaims.map((claim) => [claim.id, claim]));

  // Release first: every citation of these sections (they reference claims), then the claims that
  // left the body or move to another section of this write.
  await trx.deleteFrom('citation').where('section_id', 'in', sectionIds).execute();
  const released = previousClaims
    .filter(
      (claim) =>
        !derivedBySection.get(claim.section_id)?.claims.some((kept) => kept.id === claim.id),
    )
    .map((claim) => claim.id);
  if (released.length > 0) {
    await trx.deleteFrom('claim').where('id', 'in', released).execute();
  }

  try {
    for (const { sectionId } of entries) {
      const derived = derivedBySection.get(sectionId);
      if (derived === undefined) continue;
      const citationsOfClaim = (claimId: string): DerivedCitation[] =>
        derived.citations.filter(
          (citation) => citation.target.type === 'claim' && citation.target.id === claimId,
        );
      for (const claim of derived.claims) {
        const before = previousById.get(claim.id);
        const digest = canonicalJson({
          text: claim.text,
          citations: citationsOfClaim(claim.id).map((citation) => citationDigest(citation)),
        });
        if (before?.section_id === sectionId) {
          await trx
            .updateTable('claim')
            .set({
              ordinal: claim.ordinal,
              text: claim.text,
              updated_at: previousDigest.get(claim.id) === digest ? before.updated_at : now,
            })
            .where('id', '=', claim.id)
            .where('section_id', '=', sectionId)
            .execute();
        } else {
          await trx
            .insertInto('claim')
            .values({
              id: claim.id,
              section_id: sectionId,
              ordinal: claim.ordinal,
              text: claim.text,
              // A claim that moved here keeps its creation time.
              created_at: before?.created_at ?? now,
              updated_at: now,
            })
            .execute();
        }
      }

      if (derived.citations.length > 0) {
        await trx
          .insertInto('citation')
          .values(
            derived.citations.map((citation) => ({
              id: citation.id,
              section_id: sectionId,
              claim_id: citation.target.type === 'claim' ? citation.target.id : null,
              ordinal: citation.ordinal,
              kind: citation.kind,
              stance: citation.stance,
              passage: citation.passage,
              note: citation.note,
              ast_position: JSON.stringify(citation.position),
            })),
          )
          .execute();
        await trx
          .insertInto('citation_source')
          .values(
            derived.citations.flatMap((citation) =>
              citation.sources.map((source, position) => ({
                citation_id: citation.id,
                position,
                source_id: source.source_id,
                locator_json: source.locator === null ? null : JSON.stringify(source.locator),
              })),
            ),
          )
          .execute();
      }
    }
  } catch (error) {
    // Another transaction (or another section of this write) took the same claim or citation ID.
    if (isUniqueViolation(error)) throw idConflict('/body_source');
    throw error;
  }
}

// ------------------------------------------------------------------------ historical provenance

export interface HistoricalSource {
  readonly source_id: string;
  /** The source revision a rendering of this section revision uses. */
  readonly source_revision_id: string;
  readonly pinned: boolean;
  readonly reason?: 'pin_unavailable' | 'not_pinned';
  /** The bibliographic data of that source revision (`SourceSnapshot.csl`). */
  readonly csl: object | undefined;
}

export interface HistoricalProvenance {
  readonly section_revision_id: string;
  readonly section_id: string;
  readonly claims: ReturnType<typeof extractProvenance>['claims'];
  readonly citations: ReturnType<typeof extractProvenance>['citations'];
  readonly sources: readonly HistoricalSource[];
}

interface SectionSnapshotLike {
  body?: { ast?: unknown };
  source_pins?: unknown;
}

/**
 * Provenance of one *stored* section revision as it was written (D-052; provenance-1.md §5): the
 * claims and citations of that revision's own body, each cited source resolved to the revision
 * pinned at its creation. If the pinned revision was purged the current revision is used and the
 * source is flagged `pin_unavailable`; a source the revision never pinned is `not_pinned`. Later
 * edits of a source never change what this answers for the pinned revision. Returns `undefined`
 * for an unknown revision or one that is not a section revision.
 */
export async function historicalProvenance(
  db: Kysely<DatabaseSchema>,
  sectionRevisionId: string,
): Promise<HistoricalProvenance | undefined> {
  const revision = await db
    .selectFrom('revision')
    .select(['id', 'entity_id', 'snapshot'])
    .where('id', '=', sectionRevisionId)
    .where('entity_type', '=', 'section')
    .executeTakeFirst();
  if (revision === undefined) return undefined;
  const snapshot = revision.snapshot as SectionSnapshotLike;
  const ast = snapshot.body?.ast as DocumentNode | undefined;
  if (ast === undefined) return undefined;
  const pins = Array.isArray(snapshot.source_pins) ? (snapshot.source_pins as SourcePin[]) : [];
  const derived = extractProvenance(ast);

  const cited = citedSources(ast);
  const currentRows =
    cited.length === 0
      ? []
      : await db.selectFrom('source').select(['id', 'revision']).where('id', 'in', cited).execute();
  const current = Object.fromEntries(currentRows.map((row) => [row.id, row.revision]));
  const wanted = pins.map((pin) => pin.source_revision_id);
  const retainedRows =
    wanted.length === 0
      ? []
      : await db
          .selectFrom('revision')
          .select(['id', 'snapshot'])
          .where('entity_type', '=', 'source')
          .where('id', 'in', wanted)
          .execute();
  const retained = retainedRows.map((row) => row.id);
  const currentSnapshots =
    currentRows.length === 0
      ? []
      : await db
          .selectFrom('revision')
          .select(['id', 'snapshot'])
          .where('entity_type', '=', 'source')
          .where(
            'id',
            'in',
            currentRows.map((row) => row.revision),
          )
          .execute();
  const csl = new Map(
    [...retainedRows, ...currentSnapshots].map((row) => [
      row.id,
      (row.snapshot as { csl?: object }).csl,
    ]),
  );

  const sources: HistoricalSource[] = [];
  for (const sourceId of cited) {
    const resolved = resolvePin(pins, retained, current, sourceId);
    if (resolved === undefined) continue; // the source no longer exists (purged)
    sources.push({
      source_id: sourceId,
      source_revision_id: resolved.revision_id,
      pinned: resolved.pinned,
      ...(resolved.reason === undefined ? {} : { reason: resolved.reason }),
      csl: csl.get(resolved.revision_id),
    });
  }
  return {
    section_revision_id: revision.id,
    section_id: revision.entity_id,
    claims: derived.claims,
    citations: derived.citations,
    sources,
  };
}
