import { sql, type Kysely, type Transaction } from 'kysely';

import { appendAudit } from '../audit/audit.ts';
import type { DatabaseSchema, RelationshipEndType, RelationshipType } from '../db/database.ts';
import { decodeCursor, encodeCursor, type CursorBinding } from '../http/pagination.ts';
import { ApiError, type ValidationItem } from '../http/problem.ts';
import { conflictItem, isUniqueViolation, LOCKS, lockFor } from './organization-support.ts';
import { newIds } from './save.ts';

/**
 * Typed relationships (docs/KNOWLEDGE_MANAGEMENT.md §5; D-018, D-031, D-079). A relationship
 * links two articles or two sections, or two claims for `disputes` and `supports`, and is
 * created and (by card v0.2-9) trashed, never updated. Invariants: no self-loop, the ordered
 * (type, source, target) is unique (and the unordered pair for the symmetric types), both ends
 * are live when it is created, and the essential prerequisites, `specializes` and `part_of`
 * stay acyclic; a refused cycle names the path and suggests `related`.
 */

type Db = Kysely<DatabaseSchema>;
type Trx = Transaction<DatabaseSchema>;

export const RELATIONSHIP_TYPES: readonly RelationshipType[] = [
  'prerequisite_of',
  'follow_up',
  'related',
  'specializes',
  'part_of',
  'example_of',
  'contrasts_with',
  'references',
  'disputes',
  'supports',
];

/** `related` and `contrasts_with` read the same in both directions (D-018). */
export const SYMMETRIC_TYPES: readonly RelationshipType[] = ['related', 'contrasts_with'];

/** Types a claim takes part in, and the only ones that take claims (D-018, D-079). */
export const CLAIM_TYPES: readonly RelationshipType[] = ['disputes', 'supports'];

const TITLE_MAX = 300;
const iso = (date: Date): string => date.toISOString();

export interface RelationshipEnd {
  readonly entityType: RelationshipEndType;
  readonly id: string;
}

/** Whether a relationship of this type and strength must keep its graph acyclic (D-031). */
export function isAcyclicEdge(
  type: RelationshipType,
  strength: 'essential' | 'helpful' | undefined,
): boolean {
  return (
    type === 'specializes' ||
    type === 'part_of' ||
    (type === 'prerequisite_of' && strength === 'essential')
  );
}

// ------------------------------------------------------------------------------- reading

export interface EntityLink {
  entity_type: RelationshipEndType;
  id: string;
  title?: string;
  state: 'live' | 'trashed' | 'unavailable';
}

function clip(text: string): string {
  const points = Array.from(text);
  return points.length <= TITLE_MAX ? text : points.slice(0, TITLE_MAX).join('');
}

/** Title and state of the ends of relationships (`EntityLink`): live, trashed or unavailable. */
export async function entityLinks(
  db: Db | Trx,
  ends: readonly RelationshipEnd[],
): Promise<Map<string, EntityLink>> {
  const links = new Map<string, EntityLink>();
  const ofType = (type: RelationshipEndType): string[] => [
    ...new Set(ends.filter((end) => end.entityType === type).map((end) => end.id)),
  ];
  const [articleIds, sectionIds, claimIds] = [
    ofType('article'),
    ofType('section'),
    ofType('claim'),
  ];
  const [articles, sections, claims] = await Promise.all([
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
          .selectFrom('section as s')
          .innerJoin('article as a', 'a.id', 's.article_id')
          .select(['s.id', 's.title', 's.trashed_at', 'a.trashed_at as article_trashed_at'])
          .where('s.id', 'in', sectionIds)
          .execute(),
    claimIds.length === 0
      ? []
      : db
          .selectFrom('claim as c')
          .innerJoin('section as s', 's.id', 'c.section_id')
          .innerJoin('article as a', 'a.id', 's.article_id')
          .select(['c.id', 'c.text', 's.trashed_at', 'a.trashed_at as article_trashed_at'])
          .where('c.id', 'in', claimIds)
          .execute(),
  ]);
  for (const row of articles) {
    links.set(`article:${row.id}`, {
      entity_type: 'article',
      id: row.id,
      title: clip(row.title),
      state: row.trashed_at === null ? 'live' : 'trashed',
    });
  }
  for (const row of sections) {
    links.set(`section:${row.id}`, {
      entity_type: 'section',
      id: row.id,
      title: clip(row.title),
      state: row.trashed_at === null && row.article_trashed_at === null ? 'live' : 'trashed',
    });
  }
  for (const row of claims) {
    links.set(`claim:${row.id}`, {
      entity_type: 'claim',
      id: row.id,
      title: clip(row.text),
      state: row.trashed_at === null && row.article_trashed_at === null ? 'live' : 'trashed',
    });
  }
  return links;
}

interface RelationshipRow {
  readonly id: string;
  readonly type: RelationshipType;
  readonly source_type: RelationshipEndType;
  readonly source_id: string;
  readonly target_type: RelationshipEndType;
  readonly target_id: string;
  readonly strength: 'essential' | 'helpful' | null;
  readonly note: string | null;
  readonly citation_id: string | null;
  readonly created_by: string;
  readonly created_by_kind: 'session' | 'device' | 'agent' | null;
  readonly created_by_name: string | null;
  readonly revision: string;
  readonly created_at: Date;
  readonly updated_at: Date;
}

const RELATIONSHIP_COLUMNS = [
  'r.id',
  'r.type',
  'r.source_type',
  'r.source_id',
  'r.target_type',
  'r.target_id',
  'r.strength',
  'r.note',
  'r.citation_id',
  'r.created_by',
  'r.revision',
  'r.created_at',
  'r.updated_at',
] as const;

async function representations(
  db: Db | Trx,
  rows: readonly Omit<RelationshipRow, 'created_by_kind' | 'created_by_name'>[],
) {
  if (rows.length === 0) return [];
  const [links, principals] = await Promise.all([
    entityLinks(
      db,
      rows.flatMap((row) => [
        { entityType: row.source_type, id: row.source_id },
        { entityType: row.target_type, id: row.target_id },
      ]),
    ),
    db
      .selectFrom('principal')
      .select(['id', 'kind', 'display_name'])
      .where('id', 'in', [...new Set(rows.map((row) => row.created_by))])
      .execute(),
  ]);
  const principalById = new Map(principals.map((row) => [row.id, row]));
  const unavailable = (type: RelationshipEndType, id: string): EntityLink => ({
    entity_type: type,
    id,
    state: 'unavailable',
  });
  return rows.map((row) => {
    const principal = principalById.get(row.created_by);
    return {
      id: row.id,
      revision: row.revision,
      type: row.type,
      source:
        links.get(`${row.source_type}:${row.source_id}`) ??
        unavailable(row.source_type, row.source_id),
      target:
        links.get(`${row.target_type}:${row.target_id}`) ??
        unavailable(row.target_type, row.target_id),
      strength: row.strength,
      note: row.note,
      citation_id: row.citation_id,
      created_by: {
        id: row.created_by,
        type: principal?.kind ?? 'session',
        display_name:
          principal?.display_name ??
          (principal === undefined || principal.kind === 'session' ? 'Owner' : principal.kind),
      },
      created_at: iso(row.created_at),
      updated_at: iso(row.updated_at),
    };
  });
}

/** One live relationship, or `undefined` when it is missing or trashed (the same `404`). */
export async function getRelationship(db: Db | Trx, id: string) {
  const row = await db
    .selectFrom('relationship as r')
    .select([...RELATIONSHIP_COLUMNS])
    .where('r.id', '=', id)
    .where('r.trashed_at', 'is', null)
    .executeTakeFirst();
  if (row === undefined) return undefined;
  return (await representations(db, [row]))[0];
}

export type Direction = 'both' | 'outgoing' | 'incoming';

export interface RelationshipListOptions {
  readonly limit: number;
  readonly cursor: string | undefined;
  readonly key: Buffer;
  readonly principalId: string;
  readonly entityId: string | undefined;
  readonly direction: Direction;
  readonly types: readonly RelationshipType[];
}

/** Live relationships, newest first, ending with the ID (the order of `relationship.list`). */
export async function listRelationships(db: Db, options: RelationshipListOptions) {
  const binding: CursorBinding = {
    operation: 'relationship.list',
    params: {
      entity_id: options.entityId,
      direction: options.entityId === undefined ? undefined : options.direction,
      type: [...options.types].sort(),
    },
    principalId: options.principalId,
  };
  const after =
    options.cursor === undefined ? undefined : decodeCursor(options.key, binding, options.cursor);

  const sortKey = sql<string>`to_char(r.created_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;
  let query = db
    .selectFrom('relationship as r')
    .select([...RELATIONSHIP_COLUMNS, sortKey.as('sort_key')])
    .where('r.trashed_at', 'is', null);
  if (options.entityId !== undefined) {
    const id = options.entityId;
    query = query.where(
      options.direction === 'outgoing'
        ? sql<boolean>`r.source_id = ${id}::uuid`
        : options.direction === 'incoming'
          ? sql<boolean>`r.target_id = ${id}::uuid`
          : sql<boolean>`(r.source_id = ${id}::uuid or r.target_id = ${id}::uuid)`,
    );
  }
  if (options.types.length > 0) query = query.where('r.type', 'in', [...options.types]);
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
  const last = page[page.length - 1];
  return {
    items: await representations(db, page),
    next_cursor:
      rows.length > options.limit && last !== undefined
        ? encodeCursor(options.key, binding, [last.sort_key, last.id])
        : null,
  };
}

// ------------------------------------------------------------------------------- writing

export interface RelationshipCreate {
  readonly type: RelationshipType;
  readonly source: RelationshipEnd;
  readonly target: RelationshipEnd;
  readonly strength: 'essential' | 'helpful' | undefined;
  readonly note: string | undefined;
  readonly citationId: string | undefined;
}

/** The article that owns an end (the end itself for an article); `undefined` when it is unknown. */
export async function owningArticle(trx: Trx, end: RelationshipEnd): Promise<string | undefined> {
  switch (end.entityType) {
    case 'article':
      return end.id;
    case 'section':
      return (
        await trx
          .selectFrom('section')
          .select('article_id')
          .where('id', '=', end.id)
          .executeTakeFirst()
      )?.article_id;
    case 'claim':
      return (
        await trx
          .selectFrom('claim as c')
          .innerJoin('section as s', 's.id', 'c.section_id')
          .select('s.article_id')
          .where('c.id', '=', end.id)
          .executeTakeFirst()
      )?.article_id;
  }
}

/**
 * Locks the articles that own the ends `FOR SHARE`, in ID order, before any end row is read or
 * locked. The section writer takes the article `FOR UPDATE` (in ID order) before it reads the
 * dependents of the claims it removes and deletes them, so a relationship that names a claim of
 * that article either commits before the writer's read (the writer sees the dependent) or waits
 * until the writer has committed (the end is gone and the relationship is refused). The same lock
 * order keeps the two writers deadlock-free; trashing the owning article (card v0.2-9) is
 * ordered the same way. An end that moves to another article meanwhile is locked again.
 */
export async function lockOwners(trx: Trx, ends: readonly RelationshipEnd[]): Promise<void> {
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const owners = await Promise.all(ends.map((end) => owningArticle(trx, end)));
    const ids = [...new Set(owners.filter((id): id is string => id !== undefined))].sort();
    if (ids.length === 0) return;
    await trx
      .selectFrom('article')
      .select('id')
      .where('id', 'in', ids)
      .orderBy('id')
      .forShare()
      .execute();
    const again = await Promise.all(ends.map((end) => owningArticle(trx, end)));
    if (again.every((id, index) => id === owners[index])) return;
  }
  throw new Error('the owner of a relationship end keeps changing');
}

/**
 * Locks the live end in share mode, so that a concurrent trash cannot slip between this check and
 * the insert; returns whether it exists and is live (an article, a section of a live article, or
 * a claim of a live section of a live article). The owning articles are locked first
 * (`lockOwners`).
 */
export async function liveEnd(trx: Trx, end: RelationshipEnd): Promise<boolean> {
  switch (end.entityType) {
    case 'article':
      return (
        (await trx
          .selectFrom('article')
          .select('id')
          .where('id', '=', end.id)
          .where('trashed_at', 'is', null)
          .forShare()
          .executeTakeFirst()) !== undefined
      );
    case 'section':
      return (
        (await trx
          .selectFrom('section as s')
          .innerJoin('article as a', 'a.id', 's.article_id')
          .select('s.id')
          .where('s.id', '=', end.id)
          .where('s.trashed_at', 'is', null)
          .where('a.trashed_at', 'is', null)
          .forShare('s')
          .executeTakeFirst()) !== undefined
      );
    case 'claim':
      return (
        (await trx
          .selectFrom('claim as c')
          .innerJoin('section as s', 's.id', 'c.section_id')
          .innerJoin('article as a', 'a.id', 's.article_id')
          .select('c.id')
          .where('c.id', '=', end.id)
          .where('s.trashed_at', 'is', null)
          .where('a.trashed_at', 'is', null)
          .forShare('c')
          .executeTakeFirst()) !== undefined
      );
  }
}

async function liveCitation(trx: Trx, id: string): Promise<boolean> {
  return (
    (await trx
      .selectFrom('citation as c')
      .innerJoin('section as s', 's.id', 'c.section_id')
      .innerJoin('article as a', 'a.id', 's.article_id')
      .select('c.id')
      .where('c.id', '=', id)
      .where('s.trashed_at', 'is', null)
      .where('a.trashed_at', 'is', null)
      .forShare('c')
      .executeTakeFirst()) !== undefined
  );
}

/**
 * The shortest known path of `target ⇒ source` through the live edges of the same acyclic graph,
 * `[target, …, source]`, or `undefined` when there is none. Reachability is computed once per node
 * (set semantics), so a dense graph cannot make the search blow up; the path is read back from the
 * recorded predecessors.
 */
export async function pathBetween(
  trx: Trx,
  type: RelationshipType,
  from: string,
  to: string,
): Promise<string[] | undefined> {
  const result = await sql<{ id: string; prev: string | null }>`
    with recursive reach (id, prev) as (
      select ${from}::uuid, null::uuid
      union
      select r.target_id, reach.id
        from relationship r join reach on r.source_id = reach.id
       where r.type = ${type} and r.trashed_at is null
         and (${type} <> 'prerequisite_of' or r.strength = 'essential')
    )
    select id, prev from reach`.execute(trx);
  const previous = new Map<string, string | null>();
  for (const row of result.rows) if (!previous.has(row.id)) previous.set(row.id, row.prev);
  if (!previous.has(to)) return undefined;
  const path = [to];
  for (let at = previous.get(to); at !== null && at !== undefined; at = previous.get(at)) {
    path.unshift(at);
    if (path.length > previous.size + 1) break; // defensive: the graph is acyclic by invariant
  }
  return path;
}

const SUGGESTED_TYPE: RelationshipType = 'related';

function invalidReference(path: string, message: string): ValidationItem {
  return { location: 'body', path, code: 'invalid_reference', message };
}

export async function createRelationship(
  trx: Trx,
  now: Date,
  principalId: string,
  input: RelationshipCreate,
): Promise<NonNullable<Awaited<ReturnType<typeof getRelationship>>>> {
  const acyclic = isAcyclicEdge(input.type, input.strength);
  // Serializes the writers of the acyclic graphs, so that two edges that close a cycle together
  // cannot both pass the check below (D-031).
  if (acyclic) await lockFor(trx, LOCKS.relationshipGraph);

  await lockOwners(trx, [input.source, input.target]);

  const items: ValidationItem[] = [];
  if (!(await liveEnd(trx, input.source))) {
    items.push(invalidReference('/source/id', 'The source does not exist.'));
  }
  if (!(await liveEnd(trx, input.target))) {
    items.push(invalidReference('/target/id', 'The target does not exist.'));
  }
  if (input.citationId !== undefined && !(await liveCitation(trx, input.citationId))) {
    items.push(invalidReference('/citation_id', 'The citation does not exist.'));
  }
  if (items.length > 0) throw new ApiError('invalid_request', { errors: items });

  const symmetric = SYMMETRIC_TYPES.includes(input.type);
  const duplicate = await trx
    .selectFrom('relationship')
    .select('id')
    .where('type', '=', input.type)
    .where('trashed_at', 'is', null)
    .where((eb) => {
      const forward = eb.and([
        eb('source_id', '=', input.source.id),
        eb('target_id', '=', input.target.id),
      ]);
      const reverse = eb.and([
        eb('source_id', '=', input.target.id),
        eb('target_id', '=', input.source.id),
      ]);
      return symmetric ? eb.or([forward, reverse]) : forward;
    })
    .executeTakeFirst();
  if (duplicate !== undefined) {
    throw conflictItem('', 'relationship_exists', 'This relationship already exists.', {
      relationship_id: duplicate.id,
    });
  }

  if (acyclic) {
    const back = await pathBetween(trx, input.type, input.target.id, input.source.id);
    if (back !== undefined) {
      throw conflictItem(
        '/target/id',
        'would_create_cycle',
        'The relationship would create a cycle.',
        { cycle: [input.source.id, ...back], suggested_type: SUGGESTED_TYPE },
      );
    }
  }

  const [id, revision] = await newIds(trx, 2);
  if (id === undefined || revision === undefined) throw new Error('no relationship ID');
  try {
    await trx
      .insertInto('relationship')
      .values({
        id,
        type: input.type,
        source_type: input.source.entityType,
        source_id: input.source.id,
        target_type: input.target.entityType,
        target_id: input.target.id,
        strength: input.strength ?? null,
        note: input.note ?? null,
        citation_id: input.citationId ?? null,
        created_by: principalId,
        revision,
        created_at: now,
        updated_at: now,
        trashed_at: null,
      })
      .execute();
  } catch (error) {
    if (isUniqueViolation(error)) {
      throw conflictItem('', 'relationship_exists', 'This relationship already exists.');
    }
    throw error;
  }
  await appendAudit(trx, now, {
    action: 'relationship.created',
    principalId,
    entityType: 'relationship',
    entityId: id,
    metadata: {
      relationship_type: input.type,
      source_id: input.source.id,
      target_id: input.target.id,
    },
  });
  const created = await getRelationship(trx, id);
  if (created === undefined) throw new Error('the created relationship cannot be read');
  return created;
}
