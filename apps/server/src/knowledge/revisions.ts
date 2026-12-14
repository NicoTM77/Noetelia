import { sql, type Kysely } from 'kysely';

import type { ChangeClass, DatabaseSchema, RevisionEntityType } from '../db/database.ts';
import { decodeCursor, encodeCursor, type CursorBinding } from '../http/pagination.ts';

/**
 * Read models of the revision history (D-052; docs/API_SPECIFICATION.md §14.3 "Revisions"):
 * `RevisionSummary`, `Revision` with its full snapshot, and the recent-changes feed `ChangeItem`.
 * Full snapshots are authoritative; diffs are the client's concern. The revisions of a trashed
 * entity stay readable (they are retained with it); a purged entity has none (D-053).
 */

type Db = Kysely<DatabaseSchema>;

const iso = (date: Date): string => date.toISOString();
const UNKNOWN_PRINCIPAL = '00000000-0000-7000-8000-000000000000';

interface SummaryRow {
  id: string;
  entity_type: RevisionEntityType;
  entity_id: string;
  number: number;
  created_at: Date;
  principal_id: string | null;
  principal_kind: string | null;
  principal_name: string | null;
  change_class: string;
  reason: string | null;
  changed: string[];
  restores_revision_id: string | null;
  restores_number: number | null;
}

function summaryOf(row: SummaryRow) {
  const kind = row.principal_kind ?? 'session';
  return {
    id: row.id,
    entity_type: row.entity_type,
    entity_id: row.entity_id,
    number: row.number,
    created_at: iso(row.created_at),
    principal: {
      id: row.principal_id ?? UNKNOWN_PRINCIPAL,
      type: kind,
      display_name: row.principal_name ?? (kind === 'session' ? 'Owner' : kind),
    },
    change_class: row.change_class,
    reason: row.reason,
    restores:
      row.restores_revision_id === null || row.restores_number === null
        ? null
        : { id: row.restores_revision_id, number: row.restores_number },
    changed: row.changed,
  };
}

function summaryQuery(db: Db) {
  return db
    .selectFrom('revision as r')
    .leftJoin('principal as p', 'p.id', 'r.principal_id')
    .leftJoin('revision as rr', 'rr.id', 'r.restores_revision_id')
    .select([
      'r.id',
      'r.entity_type',
      'r.entity_id',
      'r.number',
      'r.created_at',
      'r.principal_id',
      'r.change_class',
      'r.reason',
      'r.changed',
      'r.restores_revision_id',
      'rr.number as restores_number',
      'p.kind as principal_kind',
      'p.display_name as principal_name',
    ]);
}

/** One revision with its full snapshot, or `undefined` when it does not exist. */
export async function getRevision(db: Db, id: string) {
  const row = await summaryQuery(db).select('r.snapshot').where('r.id', '=', id).executeTakeFirst();
  if (row === undefined) return undefined;
  let snapshot = row.snapshot as Record<string, unknown>;
  if (row.entity_type === 'article') {
    // An article snapshot is the manifest of its section versions (D-013): join each of them.
    const manifest = (snapshot['sections'] ?? []) as {
      section_id: string;
      section_revision_id: string;
    }[];
    const revisions =
      manifest.length === 0
        ? []
        : await db
            .selectFrom('revision')
            .select(['id', 'snapshot'])
            .where('entity_type', '=', 'section')
            .where(
              'id',
              'in',
              manifest.map((entry) => entry.section_revision_id),
            )
            .execute();
    const byId = new Map(revisions.map((revision) => [revision.id, revision.snapshot]));
    const rest = Object.fromEntries(
      Object.entries(snapshot).filter(([key]) => key !== 'dialect_version'),
    );
    snapshot = {
      ...rest,
      sections: manifest.flatMap((entry) => {
        const section = byId.get(entry.section_revision_id);
        return section === undefined
          ? []
          : [
              {
                section_id: entry.section_id,
                section_revision_id: entry.section_revision_id,
                snapshot: section,
              },
            ];
      }),
    };
  }
  return { ...summaryOf(row), snapshot };
}

export async function revisionedEntityExists(
  db: Db,
  type: RevisionEntityType,
  id: string,
): Promise<boolean> {
  const row = await db.selectFrom(type).select('id').where('id', '=', id).executeTakeFirst();
  return row !== undefined;
}

export interface RevisionListOptions {
  limit: number;
  cursor: string | undefined;
  key: Buffer;
  principalId: string;
  entityType: RevisionEntityType;
  entityId: string;
}

/** The revisions of one entity, newest first; `undefined` when the entity does not exist. */
export async function listRevisions(db: Db, options: RevisionListOptions) {
  if (!(await revisionedEntityExists(db, options.entityType, options.entityId))) return undefined;
  const binding: CursorBinding = {
    operation: 'revision.list',
    params: { entity_type: options.entityType, entity_id: options.entityId },
    principalId: options.principalId,
  };
  const after =
    options.cursor === undefined ? undefined : decodeCursor(options.key, binding, options.cursor);
  const last = after?.[0];
  if (after !== undefined && typeof last !== 'number') {
    throw new Error('cursor position of the wrong shape');
  }

  let query = summaryQuery(db)
    .where('r.entity_type', '=', options.entityType)
    .where('r.entity_id', '=', options.entityId);
  if (typeof last === 'number') query = query.where('r.number', '<', last);
  const rows = await query
    .orderBy('r.number', 'desc')
    .limit(options.limit + 1)
    .execute();
  const page = rows.slice(0, options.limit);
  const tail = page[page.length - 1];
  return {
    items: page.map(summaryOf),
    next_cursor:
      rows.length > options.limit && tail !== undefined
        ? encodeCursor(options.key, binding, [tail.number])
        : null,
  };
}

export interface ChangeListOptions {
  limit: number;
  cursor: string | undefined;
  key: Buffer;
  principalId: string;
  principalType: 'session' | 'agent' | undefined;
  changeClasses: readonly ChangeClass[];
  entityTypes: readonly RevisionEntityType[];
  from: Date | undefined;
  to: Date | undefined;
}

/**
 * The recent-changes feed across entities, newest first (D-051): filterable by principal type,
 * change class, entity type and period. Devices write no knowledge and are never listed.
 */
export async function listChanges(db: Db, options: ChangeListOptions) {
  const binding: CursorBinding = {
    operation: 'change.list',
    params: {
      principal_type: options.principalType,
      change_class: [...options.changeClasses].sort(),
      entity_type: [...options.entityTypes].sort(),
      from: options.from?.toISOString(),
      to: options.to?.toISOString(),
    },
    principalId: options.principalId,
  };
  const after =
    options.cursor === undefined ? undefined : decodeCursor(options.key, binding, options.cursor);

  const sortKey = sql<string>`to_char(r.created_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;
  let query = summaryQuery(db)
    .leftJoin('article as ea', (join) =>
      join.onRef('ea.id', '=', 'r.entity_id').on('r.entity_type', '=', 'article'),
    )
    .leftJoin('section as es', (join) =>
      join.onRef('es.id', '=', 'r.entity_id').on('r.entity_type', '=', 'section'),
    )
    .leftJoin('article as esa', 'esa.id', 'es.article_id')
    .leftJoin('source as eso', (join) =>
      join.onRef('eso.id', '=', 'r.entity_id').on('r.entity_type', '=', 'source'),
    )
    .select([
      sortKey.as('sort_key'),
      sql<string | null>`coalesce(ea.title, es.title, eso.title)`.as('entity_title'),
      sql<boolean>`(ea.trashed_at is not null or es.trashed_at is not null
        or esa.trashed_at is not null or eso.trashed_at is not null)`.as('entity_trashed'),
    ])
    .where('p.kind', 'in', ['session', 'agent']);
  if (options.principalType !== undefined)
    query = query.where('p.kind', '=', options.principalType);
  if (options.changeClasses.length > 0) {
    query = query.where('r.change_class', 'in', [...options.changeClasses]);
  }
  if (options.entityTypes.length > 0) {
    query = query.where('r.entity_type', 'in', [...options.entityTypes]);
  }
  if (options.from !== undefined) query = query.where('r.created_at', '>=', options.from);
  if (options.to !== undefined) query = query.where('r.created_at', '<', options.to);
  if (after !== undefined) {
    const [key, id] = after;
    if (typeof key !== 'string' || typeof id !== 'string') {
      throw new Error('cursor position of the wrong shape');
    }
    query = query.where(sql<boolean>`(r.created_at, r.id) < (${key}::timestamptz, ${id}::uuid)`);
  }
  const rows = await query
    .orderBy('r.created_at', 'desc')
    .orderBy('r.id', 'desc')
    .limit(options.limit + 1)
    .execute();
  const page = rows.slice(0, options.limit);
  const tail = page[page.length - 1];
  return {
    items: page.map((row) => ({
      ...summaryOf(row),
      entity: {
        entity_type: row.entity_type,
        id: row.entity_id,
        ...(row.entity_title === null ? {} : { title: row.entity_title.slice(0, 300) }),
        state: row.entity_title === null ? 'unavailable' : row.entity_trashed ? 'trashed' : 'live',
      },
    })),
    next_cursor:
      rows.length > options.limit && tail !== undefined
        ? encodeCursor(options.key, binding, [tail.sort_key, tail.id])
        : null,
  };
}
