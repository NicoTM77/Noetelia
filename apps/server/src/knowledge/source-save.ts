import type { Transaction } from 'kysely';

import { appendAudit } from '../audit/audit.ts';
import type { DatabaseSchema } from '../db/database.ts';
import { canonicalJson } from '../http/idempotency.ts';
import { ApiError, type ValidationItem } from '../http/problem.ts';
import { assertCurrent } from './preconditions.ts';
import { newIds, recordMediaReferences, type ChangeMeta, type WriteContext } from './save.ts';
import { applyCslPatch, type DerivedSource } from './source-input.ts';

/**
 * The shared revision writer of sources (docs/DATA_MODEL.md §5; D-052; CON-009): one call runs in
 * the caller's transaction and writes, or writes nothing: the `source` row with the columns
 * derived from its CSL-JSON, one full-snapshot revision (`revision`, entity type `source`), the
 * reference of its private copy (`media_reference`, owner type `source`, MEDIA_STORAGE.md §6.1),
 * and the audit entry. The ID of the latest revision is the opaque `ETag` token of the source.
 *
 * A source is revisioned separately from the sections that cite it: a section revision pins the
 * source revision in force when it was written (`source_pins`, provenance-1.md §5), so editing a
 * source never rewrites what an earlier revision cited. Nothing here fetches anything: the URL and
 * the identifiers in the CSL are stored as supplied.
 */

type Trx = Transaction<DatabaseSchema>;

export interface SourceState {
  readonly type: string;
  readonly csl: object;
  readonly derived: DerivedSource;
  readonly notes: string | null;
  readonly privateCopyMediaId: string | null;
}

function snapshotOf(state: SourceState): object {
  return {
    entity_type: 'source',
    type: state.type,
    csl: state.csl,
    notes: state.notes,
    private_copy_media_id: state.privateCopyMediaId,
  };
}

async function nextNumber(trx: Trx, sourceId: string): Promise<number> {
  const row = await trx
    .selectFrom('revision')
    .select((eb) => eb.fn.max('number').as('latest'))
    .where('entity_type', '=', 'source')
    .where('entity_id', '=', sourceId)
    .executeTakeFirst();
  return (row?.latest ?? 0) + 1;
}

export interface SourceWriteResult {
  readonly sourceId: string;
  /** The ID of the new revision: also the new token of the source. */
  readonly revisionId: string;
  readonly revisionNumber: number;
  /** The write changed nothing: no revision and no audit entry; the number is then 0. */
  readonly unchanged?: boolean;
}

async function insertRevision(
  trx: Trx,
  ctx: WriteContext,
  sourceId: string,
  revisionId: string,
  state: SourceState,
  meta: ChangeMeta,
  changed: readonly string[],
  inherited: ReadonlySet<string>,
): Promise<number> {
  const number = await nextNumber(trx, sourceId);
  await trx
    .insertInto('revision')
    .values({
      id: revisionId,
      entity_type: 'source',
      entity_id: sourceId,
      number,
      created_at: ctx.now,
      principal_id: ctx.principalId,
      change_class: meta.changeClass,
      reason: meta.reason,
      restores_revision_id: meta.restoresRevisionId ?? null,
      changed: [...changed],
      snapshot: JSON.stringify(snapshotOf(state)),
    })
    .execute();
  await recordMediaReferences(
    trx,
    { type: 'source', id: sourceId },
    revisionId,
    state.privateCopyMediaId === null ? [] : [state.privateCopyMediaId],
    inherited,
    '/private_copy_media_id',
  );
  return number;
}

/** Creates a source with its first revision (`source.create`). */
export async function saveNewSource(
  trx: Trx,
  ctx: WriteContext,
  state: SourceState,
): Promise<SourceWriteResult> {
  const [sourceId, revisionId] = await newIds(trx, 2);
  if (sourceId === undefined || revisionId === undefined) throw new Error('no source ID');
  await trx
    .insertInto('source')
    .values({
      id: sourceId,
      type: state.type,
      csl: JSON.stringify(state.csl),
      notes: state.notes,
      private_copy_media_id: state.privateCopyMediaId,
      title: state.derived.title,
      authors: [...state.derived.authors],
      year: state.derived.year,
      url: state.derived.url,
      language: state.derived.language,
      revision: revisionId,
      created_at: ctx.now,
      updated_at: ctx.now,
      trashed_at: null,
    })
    .execute();
  const number = await insertRevision(
    trx,
    ctx,
    sourceId,
    revisionId,
    state,
    { changeClass: 'editorial', reason: null },
    ['type', 'csl', ...(state.notes === null ? [] : ['notes'])],
    new Set(),
  );
  await appendAudit(trx, ctx.now, {
    action: 'source.created',
    principalId: ctx.principalId,
    entityType: 'source',
    entityId: sourceId,
    revisionId,
    metadata: { source_type: state.type },
  });
  return { sourceId, revisionId, revisionNumber: number };
}

export interface SourceChange {
  readonly type?: string;
  readonly csl?: object;
  /** The derived columns of the new `csl`; required exactly when `csl` is. */
  readonly derived?: DerivedSource;
  /**
   * A merge patch (RFC 7396) of the stored CSL-JSON, applied under the row lock to the CSL the
   * lock returns and validated as a whole (`source.update`). Exclusive with `csl`.
   */
  readonly cslPatch?: object;
  readonly notes?: string | null;
  readonly privateCopyMediaId?: string | null;
  readonly meta: ChangeMeta;
  /**
   * The `If-Match` token of the write, compared with the source token under the row lock, so a
   * concurrent edit is a `412`, never a silent overwrite (NFR-INT-003).
   */
  readonly expectedRevision?: string;
}

/**
 * Edits a source: a new revision with the complete new snapshot (`source.update`,
 * `revision.revert`). Citations in section bodies are untouched; their revisions keep the pins
 * they were written with. A write that changes nothing writes nothing (`unchanged`).
 */
export async function saveSourceChange(
  trx: Trx,
  ctx: WriteContext,
  sourceId: string,
  change: SourceChange,
): Promise<SourceWriteResult> {
  if ((change.csl === undefined) !== (change.derived === undefined)) {
    throw new Error('csl and its derived columns change together');
  }
  if (change.cslPatch !== undefined && change.csl !== undefined) {
    throw new Error('a csl and a csl patch are exclusive');
  }
  // The row lock serializes this write with the section writers that pin the source (FOR SHARE).
  const current = await trx
    .selectFrom('source')
    .selectAll()
    .where('id', '=', sourceId)
    .where('trashed_at', 'is', null)
    .forUpdate()
    .executeTakeFirst();
  if (current === undefined) throw new ApiError('not_found');
  if (change.expectedRevision !== undefined) {
    assertCurrent(sourceId, current.revision, change.expectedRevision);
  }

  let patched: { csl: object; derived: DerivedSource } | undefined;
  if (change.cslPatch !== undefined) {
    const issues: ValidationItem[] = [];
    patched = applyCslPatch(current.csl, change.cslPatch, issues);
    if (patched === undefined) throw new ApiError('invalid_request', { errors: issues });
  }
  const csl = patched?.csl ?? change.csl;
  const next: SourceState = {
    type: change.type ?? current.type,
    csl: csl ?? current.csl,
    derived: patched?.derived ??
      change.derived ?? {
        title: current.title,
        authors: current.authors,
        year: current.year,
        url: current.url,
        language: current.language,
      },
    notes: change.notes === undefined ? current.notes : change.notes,
    privateCopyMediaId:
      change.privateCopyMediaId === undefined
        ? current.private_copy_media_id
        : change.privateCopyMediaId,
  };

  const changed: string[] = [];
  if (next.type !== current.type) changed.push('type');
  if (csl !== undefined && canonicalJson(csl) !== canonicalJson(current.csl)) {
    changed.push('csl');
  }
  if (next.notes !== current.notes) changed.push('notes');
  if (next.privateCopyMediaId !== current.private_copy_media_id) {
    changed.push('private_copy_media_id');
  }
  if (changed.length === 0) {
    return { sourceId, revisionId: current.revision, revisionNumber: 0, unchanged: true };
  }

  const inherited = new Set(
    (
      await trx
        .selectFrom('media_reference')
        .select('media_id')
        .where('owner_type', '=', 'source')
        .where('owner_id', '=', sourceId)
        .where('revision_id', '=', current.revision)
        .execute()
    ).map((row) => row.media_id),
  );
  const [revisionId] = await newIds(trx, 1);
  if (revisionId === undefined) throw new Error('no revision ID');
  await trx
    .updateTable('source')
    .set({
      type: next.type,
      csl: JSON.stringify(next.csl),
      notes: next.notes,
      private_copy_media_id: next.privateCopyMediaId,
      title: next.derived.title,
      authors: [...next.derived.authors],
      year: next.derived.year,
      url: next.derived.url,
      language: next.derived.language,
      revision: revisionId,
      updated_at: ctx.now,
    })
    .where('id', '=', sourceId)
    .execute();
  const number = await insertRevision(
    trx,
    ctx,
    sourceId,
    revisionId,
    next,
    change.meta,
    changed,
    inherited,
  );
  await appendAudit(trx, ctx.now, {
    action: 'source.updated',
    principalId: ctx.principalId,
    entityType: 'source',
    entityId: sourceId,
    revisionId,
    metadata: { change_class: change.meta.changeClass },
  });
  return { sourceId, revisionId, revisionNumber: number };
}
