import { createHash } from 'node:crypto';

import { sql, type Kysely, type Transaction } from 'kysely';

import type { DatabaseSchema, RelationshipEndType, TrashEntityType } from '../db/database.ts';
import { decodeCursor, encodeCursor, type CursorBinding } from '../http/pagination.ts';
import { entityLinks, type RelationshipEnd } from './relationships.ts';

/**
 * Read model and shared mechanics of the trash (docs/KNOWLEDGE_MAINTENANCE.md §9; D-053;
 * API_SPECIFICATION.md §14.3 "Trash"): the `TrashItem` representation, the token that is the
 * `If-Match` value of restore and purge, and the reasons a restore is blocked. The write sides are
 * `trash-delete.ts`, `trash-restore.ts` and `trash-purge.ts`.
 */

export type Db = Kysely<DatabaseSchema>;
export type Trx = Transaction<DatabaseSchema>;

export const TRASH_ENTITY_TYPES: readonly TrashEntityType[] = [
  'article',
  'section',
  'source',
  'folder',
  'tag',
  'relationship',
];

const TITLE_MAX = 300;
const NIL_UUID = '00000000-0000-0000-0000-000000000000';

const iso = (date: Date): string => date.toISOString();

function clip(text: string): string {
  const points = Array.from(text);
  return points.length <= TITLE_MAX ? text : points.slice(0, TITLE_MAX).join('');
}

/** The entities a delete or purge reaches: the ends that decide which relationships go with them. */
export interface Scope {
  readonly articleIds: readonly string[];
  readonly sectionIds: readonly string[];
  readonly claimIds: readonly string[];
}

/** SQL condition: the relationship `r` has an end in the scope. */
export function touches(scope: Scope) {
  const articles = [...scope.articleIds];
  const sections = [...scope.sectionIds];
  const claims = [...scope.claimIds];
  return sql<boolean>`(
    (r.source_type = 'article' and r.source_id = any(${articles}::uuid[]))
    or (r.source_type = 'section' and r.source_id = any(${sections}::uuid[]))
    or (r.source_type = 'claim' and r.source_id = any(${claims}::uuid[]))
    or (r.target_type = 'article' and r.target_id = any(${articles}::uuid[]))
    or (r.target_type = 'section' and r.target_id = any(${sections}::uuid[]))
    or (r.target_type = 'claim' and r.target_id = any(${claims}::uuid[]))
  )`;
}

export interface TrashEntry {
  readonly entity_id: string;
  readonly entity_type: TrashEntityType;
  readonly generation: string;
  readonly deleted_at: Date;
  readonly deleted_by: string;
  readonly reason: string | null;
}

/** `EntityLink` of the contract: a stable marker, never an error (UN-READ-05). */
export interface EntityLinkOut {
  entity_type: string;
  id: string;
  title?: string;
  state: 'live' | 'trashed' | 'unavailable';
}

/** One reason a restore is blocked (`restore_blocked` of `TrashItem`; item of the `409`). */
export interface Blocker {
  readonly code: string;
  readonly details: Readonly<Record<string, unknown>>;
}

export interface ArticleRevisionRefOut {
  article_id: string;
  revision: string;
  previous_revision: string;
}

/**
 * The token of a trash entry: the `If-Match` value of restore and purge. It binds the deletion (a
 * new `generation` is minted every time the entity is deleted) and everything that was deleted
 * with it, so a confirmation dialog that showed the impact of a purge cannot confirm a purge of
 * something else.
 */
export function trashToken(generation: string, memberIds: readonly string[]): string {
  return createHash('sha256')
    .update(`${generation}\n${[...memberIds].sort().join('\n')}`)
    .digest('base64url');
}

export async function loadEntry(
  trx: Db | Trx,
  entityId: string,
  lock: boolean,
): Promise<TrashEntry | undefined> {
  let query = trx
    .selectFrom('trash_entry')
    .select(['entity_id', 'entity_type', 'generation', 'deleted_at', 'deleted_by', 'reason'])
    .where('entity_id', '=', entityId);
  if (lock) query = query.forUpdate();
  return query.executeTakeFirst();
}

export async function memberIdsOf(
  db: Db | Trx,
  rootIds: readonly string[],
): Promise<Map<string, string[]>> {
  const out = new Map<string, string[]>();
  if (rootIds.length === 0) return out;
  const rows = await db
    .selectFrom('trash_member')
    .select(['root_id', 'member_id'])
    .where('root_id', 'in', [...rootIds])
    .orderBy('root_id')
    .orderBy('member_id')
    .execute();
  for (const row of rows) out.set(row.root_id, [...(out.get(row.root_id) ?? []), row.member_id]);
  return out;
}

export async function tokenOfEntry(db: Db | Trx, entry: TrashEntry): Promise<string> {
  const members = await memberIdsOf(db, [entry.entity_id]);
  return trashToken(entry.generation, members.get(entry.entity_id) ?? []);
}

// ------------------------------------------------------------------------------- describing

interface Described {
  readonly label: string;
  readonly parent: EntityLinkOut | null;
  readonly blockers: Blocker[];
}

const blocker = (code: string, parent: EntityLinkOut, extra: object = {}): Blocker => ({
  code,
  details: { parent, ...extra },
});

async function describeArticles(db: Db | Trx, ids: readonly string[], out: Map<string, Described>) {
  if (ids.length === 0) return;
  const rows = await db
    .selectFrom('article as a')
    .innerJoin('folder as f', 'f.id', 'a.home_folder_id')
    .select(['a.id', 'a.title', 'f.id as folder_id', 'f.name as folder_name', 'f.trashed_at'])
    .where('a.id', 'in', [...ids])
    .execute();
  for (const row of rows) {
    const parent: EntityLinkOut = {
      entity_type: 'folder',
      id: row.folder_id,
      title: clip(row.folder_name),
      state: row.trashed_at === null ? 'live' : 'trashed',
    };
    out.set(row.id, {
      label: clip(row.title),
      parent,
      blockers: row.trashed_at === null ? [] : [blocker('folder_trashed', parent)],
    });
  }
}

async function describeSections(db: Db | Trx, ids: readonly string[], out: Map<string, Described>) {
  if (ids.length === 0) return;
  const rows = await db
    .selectFrom('section as s')
    .innerJoin('article as a', 'a.id', 's.article_id')
    .leftJoin('section as p', 'p.id', 's.parent_section_id')
    .select([
      's.id',
      's.title',
      's.article_id',
      'a.title as article_title',
      'a.trashed_at as article_trashed_at',
      's.parent_section_id',
      'p.title as parent_title',
      'p.trashed_at as parent_trashed_at',
    ])
    .where('s.id', 'in', [...ids])
    .execute();
  for (const row of rows) {
    const article: EntityLinkOut = {
      entity_type: 'article',
      id: row.article_id,
      title: clip(row.article_title),
      state: row.article_trashed_at === null ? 'live' : 'trashed',
    };
    const blockers: Blocker[] = [];
    if (article.state === 'trashed') blockers.push(blocker('parent_trashed', article));
    let parent = article;
    if (row.parent_section_id !== null) {
      parent = {
        entity_type: 'section',
        id: row.parent_section_id,
        title: clip(row.parent_title ?? ''),
        state: row.parent_trashed_at === null && article.state === 'live' ? 'live' : 'trashed',
      };
      if (row.parent_trashed_at !== null) blockers.push(blocker('parent_trashed', parent));
    }
    out.set(row.id, { label: clip(row.title), parent, blockers });
  }
}

async function describeFolders(db: Db | Trx, ids: readonly string[], out: Map<string, Described>) {
  if (ids.length === 0) return;
  const rows = await db
    .selectFrom('folder as f')
    .leftJoin('folder as p', 'p.id', 'f.parent_id')
    .select([
      'f.id',
      'f.name',
      'f.parent_id',
      'p.name as parent_name',
      'p.trashed_at as parent_trashed_at',
    ])
    .where('f.id', 'in', [...ids])
    .execute();
  const clashes = await sql<{ id: string; other: string }>`
    select t.id, o.id as other
      from folder t
      join folder o
        on o.name_key = t.name_key
       and coalesce(o.parent_id, ${NIL_UUID}::uuid) = coalesce(t.parent_id, ${NIL_UUID}::uuid)
       and o.trashed_at is null and o.id <> t.id
     where t.id = any(${[...ids]}::uuid[])`.execute(db);
  const clash = new Map(clashes.rows.map((row) => [row.id, row.other]));
  for (const row of rows) {
    const blockers: Blocker[] = [];
    let parent: EntityLinkOut | null = null;
    if (row.parent_id !== null) {
      parent = {
        entity_type: 'folder',
        id: row.parent_id,
        title: clip(row.parent_name ?? ''),
        state: row.parent_trashed_at === null ? 'live' : 'trashed',
      };
      if (parent.state === 'trashed') blockers.push(blocker('parent_trashed', parent));
    }
    const other = clash.get(row.id);
    if (other !== undefined) {
      blockers.push({ code: 'name_taken', details: { with: { kind: 'folder', id: other } } });
    }
    out.set(row.id, { label: clip(row.name), parent, blockers });
  }
}

async function describeRelationships(
  db: Db | Trx,
  ids: readonly string[],
  out: Map<string, Described>,
) {
  if (ids.length === 0) return;
  const rows = await db
    .selectFrom('relationship')
    .select(['id', 'type', 'source_type', 'source_id', 'target_type', 'target_id'])
    .where('id', 'in', [...ids])
    .execute();
  const ends: RelationshipEnd[] = rows.flatMap((row) => [
    { entityType: row.source_type, id: row.source_id },
    { entityType: row.target_type, id: row.target_id },
  ]);
  const links = await entityLinks(db, ends);
  const linkOf = (type: RelationshipEndType, id: string): EntityLinkOut =>
    links.get(`${type}:${id}`) ?? { entity_type: type, id, state: 'unavailable' };
  const duplicates = await sql<{ id: string; other: string }>`
    select t.id, o.id as other
      from relationship t
      join relationship o
        on o.type = t.type and o.trashed_at is null and o.id <> t.id
       and ((o.source_id = t.source_id and o.target_id = t.target_id)
         or (t.type in ('related', 'contrasts_with')
             and o.source_id = t.target_id and o.target_id = t.source_id))
     where t.id = any(${[...ids]}::uuid[])`.execute(db);
  const duplicate = new Map(duplicates.rows.map((row) => [row.id, row.other]));
  for (const row of rows) {
    const source = linkOf(row.source_type, row.source_id);
    const target = linkOf(row.target_type, row.target_id);
    const blockers: Blocker[] = [];
    if (source.state !== 'live')
      blockers.push(blocker('endpoint_trashed', source, { end: 'source' }));
    if (target.state !== 'live')
      blockers.push(blocker('endpoint_trashed', target, { end: 'target' }));
    const other = duplicate.get(row.id);
    if (other !== undefined) {
      blockers.push({ code: 'relationship_exists', details: { relationship_id: other } });
    }
    out.set(row.id, {
      label: clip(
        `${row.type}: ${source.title ?? row.source_type} → ${target.title ?? row.target_type}`,
      ),
      parent: null,
      blockers,
    });
  }
}

/** Label, parent and restore blockers of the trashed entities named by `entries`. */
async function describe(
  db: Db | Trx,
  entries: readonly TrashEntry[],
): Promise<Map<string, Described>> {
  const out = new Map<string, Described>();
  const of = (type: TrashEntityType): string[] =>
    entries.filter((entry) => entry.entity_type === type).map((entry) => entry.entity_id);
  await describeArticles(db, of('article'), out);
  await describeSections(db, of('section'), out);
  await describeFolders(db, of('folder'), out);
  await describeRelationships(db, of('relationship'), out);
  const sources = of('source');
  if (sources.length > 0) {
    const rows = await db
      .selectFrom('source')
      .select(['id', 'title'])
      .where('id', 'in', sources)
      .execute();
    for (const row of rows) {
      out.set(row.id, { label: clip(row.title), parent: null, blockers: [] });
    }
  }
  const tags = of('tag');
  if (tags.length > 0) {
    const rows = await db
      .selectFrom('tag')
      .select(['id', 'name'])
      .where('id', 'in', tags)
      .execute();
    for (const row of rows) {
      out.set(row.id, { label: clip(row.name), parent: null, blockers: [] });
    }
  }
  return out;
}

/** The reasons a restore of one trashed entity is blocked right now (empty: it can be restored). */
export async function blockersOf(db: Db | Trx, entry: TrashEntry): Promise<Blocker[]> {
  return (await describe(db, [entry])).get(entry.entity_id)?.blockers ?? [];
}

export interface TrashItemOut {
  entity_type: TrashEntityType;
  id: string;
  revision: string;
  label: string;
  deleted_at: string;
  deleted_by: { id: string; type: string; display_name: string };
  reason: string | null;
  parent: EntityLinkOut | null;
  restorable: boolean;
  restore_blocked?: { code: string; details: Record<string, unknown> }[];
  affected_articles?: ArticleRevisionRefOut[];
}

/** The `TrashItem` representation of trash entries (`trash.list`, the answer of every delete). */
export async function trashItems(
  db: Db | Trx,
  entries: readonly TrashEntry[],
): Promise<TrashItemOut[]> {
  if (entries.length === 0) return [];
  const [described, members, principals] = await Promise.all([
    describe(db, entries),
    memberIdsOf(
      db,
      entries.map((entry) => entry.entity_id),
    ),
    db
      .selectFrom('principal')
      .select(['id', 'kind', 'display_name'])
      .where('id', 'in', [...new Set(entries.map((entry) => entry.deleted_by))])
      .execute(),
  ]);
  const principalById = new Map(principals.map((row) => [row.id, row]));
  return entries.map((entry) => {
    const info = described.get(entry.entity_id);
    const principal = principalById.get(entry.deleted_by);
    const blockers = info?.blockers ?? [];
    return {
      entity_type: entry.entity_type,
      id: entry.entity_id,
      revision: trashToken(entry.generation, members.get(entry.entity_id) ?? []),
      label: info?.label ?? entry.entity_type,
      deleted_at: iso(entry.deleted_at),
      deleted_by: {
        id: entry.deleted_by,
        type: principal?.kind ?? 'session',
        display_name:
          principal?.display_name ??
          (principal === undefined || principal.kind === 'session' ? 'Owner' : principal.kind),
      },
      reason: entry.reason,
      parent: info?.parent ?? null,
      restorable: blockers.length === 0,
      ...(blockers.length === 0
        ? {}
        : { restore_blocked: blockers.map((b) => ({ code: b.code, details: { ...b.details } })) }),
    };
  });
}

// ----------------------------------------------------------------------------------- listing

export interface TrashListOptions {
  readonly limit: number;
  readonly cursor: string | undefined;
  readonly key: Buffer;
  readonly principalId: string;
  /** The `entity_type` filter as given: empty for all; a claim (no trash of its own) matches nothing. */
  readonly entityTypes: readonly string[];
}

/** Trashed entities newest first (`deleted_at` descending, then the entity ID; §7). */
export async function listTrash(db: Db, options: TrashListOptions) {
  const binding: CursorBinding = {
    operation: 'trash.list',
    params: { entity_type: [...options.entityTypes].sort() },
    principalId: options.principalId,
  };
  const after =
    options.cursor === undefined ? undefined : decodeCursor(options.key, binding, options.cursor);
  const types = options.entityTypes.filter((type): type is TrashEntityType =>
    TRASH_ENTITY_TYPES.includes(type as TrashEntityType),
  );
  if (options.entityTypes.length > 0 && types.length === 0) return { items: [], next_cursor: null };
  const sortKey = sql<string>`to_char(deleted_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;
  let query = db
    .selectFrom('trash_entry')
    .select([
      'entity_id',
      'entity_type',
      'generation',
      'deleted_at',
      'deleted_by',
      'reason',
      sortKey.as('sort_key'),
    ]);
  if (types.length > 0) query = query.where('entity_type', 'in', types);
  if (after !== undefined) {
    const [key, id] = after;
    if (typeof key !== 'string' || typeof id !== 'string') {
      throw new Error('cursor position of the wrong shape');
    }
    query = query.where(sql<boolean>`(deleted_at, entity_id) < (${key}::timestamptz, ${id}::uuid)`);
  }
  const rows = await query
    .orderBy('deleted_at', 'desc')
    .orderBy('entity_id', 'desc')
    .limit(options.limit + 1)
    .execute();
  const page = rows.slice(0, options.limit);
  const tail = page[page.length - 1];
  return {
    items: await trashItems(db, page),
    next_cursor:
      rows.length > options.limit && tail !== undefined
        ? encodeCursor(options.key, binding, [tail.sort_key, tail.entity_id])
        : null,
  };
}
