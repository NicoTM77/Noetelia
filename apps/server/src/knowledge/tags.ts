import { sql, type Kysely, type Transaction } from 'kysely';

import { appendAudit } from '../audit/audit.ts';
import type { DatabaseSchema } from '../db/database.ts';
import {
  decodeCursor,
  encodeCursor,
  TEXT_KEY_LENGTH,
  type CursorBinding,
} from '../http/pagination.ts';
import { ApiError, type ValidationItem } from '../http/problem.ts';
import { escapeLike } from './names.ts';
import {
  conflictItem,
  isUniqueViolation,
  LOCKS,
  lockFor,
  representationToken,
} from './organization-support.ts';
import { staleRevision } from './preconditions.ts';

/**
 * Tags (docs/KNOWLEDGE_MANAGEMENT.md §4; D-018; spec/markdown/names-1.md): flat, unique
 * case-insensitively, with aliases in the same namespace, explicit creation and audit-logged
 * changes without revision history (D-052). The `ETag` token is a digest of the representation,
 * the live article count included.
 */

type Db = Kysely<DatabaseSchema>;
type Trx = Transaction<DatabaseSchema>;

export const TAG_NAME_MAX = 64;
export const TAG_ALIASES_MAX = 20;

const iso = (date: Date): string => date.toISOString();

/** A name or an alias in its display form with its comparison key (names-1.md §1). */
export interface NamedKey {
  readonly display: string;
  readonly key: string;
}

export interface TagRepresentation {
  id: string;
  revision: string;
  name: string;
  aliases: string[];
  article_count: number;
  created_at: string;
  updated_at: string;
}

interface TagRow {
  readonly id: string;
  readonly name: string;
  readonly created_at: Date;
  readonly updated_at: Date;
}

async function representations(
  db: Db | Trx,
  rows: readonly TagRow[],
): Promise<TagRepresentation[]> {
  if (rows.length === 0) return [];
  const ids = rows.map((row) => row.id);
  const [aliasRows, countRows] = await Promise.all([
    db
      .selectFrom('tag_key')
      .select(['tag_id', 'display'])
      .where('tag_id', 'in', ids)
      .where('kind', '=', 'alias')
      .orderBy(sql`key collate "C"`)
      .execute(),
    db
      .selectFrom('article_tag as at')
      .innerJoin('article as a', 'a.id', 'at.article_id')
      .select(['at.tag_id', sql<number>`count(*)::int`.as('n')])
      .where('at.tag_id', 'in', ids)
      .where('a.trashed_at', 'is', null)
      .groupBy('at.tag_id')
      .execute(),
  ]);
  const aliases = new Map<string, string[]>();
  for (const row of aliasRows)
    aliases.set(row.tag_id, [...(aliases.get(row.tag_id) ?? []), row.display]);
  const counts = new Map(countRows.map((row) => [row.tag_id, row.n]));
  return rows.map((row) => {
    const body = {
      id: row.id,
      name: row.name,
      aliases: aliases.get(row.id) ?? [],
      article_count: counts.get(row.id) ?? 0,
      created_at: iso(row.created_at),
      updated_at: iso(row.updated_at),
    };
    return { ...body, revision: representationToken(body) };
  });
}

const TAG_COLUMNS = ['t.id', 't.name', 't.created_at', 't.updated_at'] as const;

/** One live tag, or `undefined` when it is missing or trashed (the same `404`). */
export async function getTag(db: Db | Trx, id: string): Promise<TagRepresentation | undefined> {
  const row = await db
    .selectFrom('tag as t')
    .select([...TAG_COLUMNS])
    .where('t.id', '=', id)
    .where('t.trashed_at', 'is', null)
    .executeTakeFirst();
  if (row === undefined) return undefined;
  return (await representations(db, [row]))[0];
}

export type TagSort = 'name' | '-article_count';

export interface TagListOptions {
  readonly limit: number;
  readonly cursor: string | undefined;
  readonly key: Buffer;
  readonly principalId: string;
  /** The comparison key of the prefix the name or an alias must start with. */
  readonly prefixKey: string | undefined;
  readonly sort: TagSort;
}

const ARTICLE_COUNT = sql<number>`(select count(*) from article_tag at
    join article a on a.id = at.article_id where at.tag_id = t.id and a.trashed_at is null)::int`;

/** Live tags by name (case-insensitive) or by the number of live articles, ending with the ID. */
export async function listTags(db: Db, options: TagListOptions) {
  const binding: CursorBinding = {
    operation: 'tag.list',
    params: { q: options.prefixKey, sort: options.sort },
    principalId: options.principalId,
  };
  const after =
    options.cursor === undefined ? undefined : decodeCursor(options.key, binding, options.cursor);

  const byCount = options.sort === '-article_count';
  // The name takes part in the order and the cursor as its first TEXT_KEY_LENGTH characters.
  const nameKeyColumn = sql<string>`left(own.key, ${TEXT_KEY_LENGTH})`;
  let query = db
    .selectFrom('tag as t')
    .innerJoin('tag_key as own', (join) =>
      join.onRef('own.tag_id', '=', 't.id').on('own.kind', '=', 'name'),
    )
    .select([...TAG_COLUMNS, nameKeyColumn.as('name_key'), ARTICLE_COUNT.as('live_count')])
    .where('t.trashed_at', 'is', null);
  if (options.prefixKey !== undefined) {
    const pattern = `${escapeLike(options.prefixKey)}%`;
    query = query.where(
      sql<boolean>`exists (select 1 from tag_key k where k.tag_id = t.id
        and k.key like ${pattern} escape '\\')`,
    );
  }
  if (after !== undefined) {
    if (byCount) {
      const [negated, nameKey, id] = after;
      if (typeof negated !== 'number' || typeof nameKey !== 'string' || typeof id !== 'string') {
        throw new Error('cursor position of the wrong shape');
      }
      query = query.where(
        sql<boolean>`(-${ARTICLE_COUNT}, ${nameKeyColumn} collate "C", t.id)
          > (${negated}::int, ${nameKey} collate "C", ${id}::uuid)`,
      );
    } else {
      const [nameKey, id] = after;
      if (typeof nameKey !== 'string' || typeof id !== 'string') {
        throw new Error('cursor position of the wrong shape');
      }
      query = query.where(
        sql<boolean>`(${nameKeyColumn} collate "C", t.id) > (${nameKey} collate "C", ${id}::uuid)`,
      );
    }
  }
  if (byCount) query = query.orderBy(sql`-${ARTICLE_COUNT}`);
  const rows = await query
    .orderBy(sql`${nameKeyColumn} collate "C"`)
    .orderBy('t.id')
    .limit(options.limit + 1)
    .execute();
  const page = rows.slice(0, options.limit);
  const last = page[page.length - 1];
  return {
    items: await representations(db, page),
    next_cursor:
      rows.length > options.limit && last !== undefined
        ? encodeCursor(
            options.key,
            binding,
            byCount ? [-last.live_count, last.name_key, last.id] : [last.name_key, last.id],
          )
        : null,
  };
}

// ------------------------------------------------------------------------------- writes

interface Owner {
  readonly kind: 'name' | 'alias';
  readonly tagId: string;
}

/** Which tag name or alias owns each key (`undefined` when free); every tag counts, trashed ones too. */
async function ownersOf(trx: Trx, keys: readonly string[]): Promise<Map<string, Owner>> {
  if (keys.length === 0) return new Map();
  const rows = await trx
    .selectFrom('tag_key')
    .select(['key', 'tag_id', 'kind'])
    .where('key', 'in', [...keys])
    .execute();
  return new Map(rows.map((row) => [row.key, { kind: row.kind, tagId: row.tag_id }]));
}

function collision(path: string, owner: Owner | undefined): ValidationItem {
  return {
    location: 'body',
    path,
    code: 'name_taken',
    message: 'The name is already used by a tag or an alias.',
    ...(owner === undefined
      ? { details: { with: { kind: 'alias' } } }
      : {
          details: {
            with:
              owner.kind === 'name'
                ? { kind: 'tag', id: owner.tagId }
                : { kind: 'alias', tag_id: owner.tagId },
          },
        }),
  };
}

/**
 * Collisions of a final set of keys (names-1.md §2): a key owned by another tag, or twice in the
 * set itself. `own` is the tag being changed (its current keys are free).
 */
async function collisionsOf(
  trx: Trx,
  name: NamedKey,
  aliases: readonly NamedKey[],
  own: string | undefined,
): Promise<ValidationItem[]> {
  const owners = await ownersOf(trx, [name.key, ...aliases.map((alias) => alias.key)]);
  const items: ValidationItem[] = [];
  const taken = (key: string): Owner | undefined => {
    const owner = owners.get(key);
    return owner === undefined || owner.tagId === own ? undefined : owner;
  };
  const nameOwner = taken(name.key);
  if (nameOwner !== undefined) items.push(collision('/name', nameOwner));
  const seen = new Set<string>([name.key]);
  aliases.forEach((alias, index) => {
    const owner = taken(alias.key);
    if (owner !== undefined) items.push(collision(`/aliases/${String(index)}`, owner));
    else if (seen.has(alias.key) && alias.key !== name.key) {
      items.push(
        collision(
          `/aliases/${String(index)}`,
          own === undefined ? undefined : { kind: 'alias', tagId: own },
        ),
      );
    }
    seen.add(alias.key);
  });
  return items;
}

/** An alias whose key equals the name of its own tag adds nothing (names-1.md §2.3): `400`. */
function assertAliasesDiffer(name: NamedKey, aliases: readonly NamedKey[]): void {
  const items: ValidationItem[] = [];
  aliases.forEach((alias, index) => {
    if (alias.key === name.key) {
      items.push({
        location: 'body',
        path: `/aliases/${String(index)}`,
        code: 'alias_equals_target',
        message: 'The alias equals the name of the tag.',
      });
    }
  });
  if (items.length > 0) throw new ApiError('invalid_request', { errors: items });
}

export interface TagCreate {
  readonly name: NamedKey;
  readonly aliases: readonly NamedKey[];
}

export async function createTag(
  trx: Trx,
  now: Date,
  principalId: string,
  input: TagCreate,
): Promise<TagRepresentation> {
  assertAliasesDiffer(input.name, input.aliases);
  await lockFor(trx, LOCKS.tagNames);
  const items = await collisionsOf(trx, input.name, input.aliases, undefined);
  if (items.length > 0) throw new ApiError('state_conflict', { errors: items });
  let id: string;
  try {
    const row = await trx
      .insertInto('tag')
      .values({ name: input.name.display, created_at: now, updated_at: now, trashed_at: null })
      .returning('id')
      .executeTakeFirstOrThrow();
    id = row.id;
    await insertKeys(trx, id, input.name, input.aliases);
  } catch (error) {
    if (isUniqueViolation(error)) {
      throw conflictItem('/name', 'name_taken', 'The name is already used by a tag or an alias.');
    }
    throw error;
  }
  await appendAudit(trx, now, {
    action: 'tag.created',
    principalId,
    entityType: 'tag',
    entityId: id,
    metadata: { aliases: input.aliases.length },
  });
  const created = await getTag(trx, id);
  if (created === undefined) throw new Error('the created tag cannot be read');
  return created;
}

async function insertKeys(
  trx: Trx,
  tagId: string,
  name: NamedKey,
  aliases: readonly NamedKey[],
): Promise<void> {
  await trx
    .insertInto('tag_key')
    .values([
      { key: name.key, tag_id: tagId, kind: 'name', display: name.display },
      ...aliases.map((alias) => ({
        key: alias.key,
        tag_id: tagId,
        kind: 'alias' as const,
        display: alias.display,
      })),
    ])
    .execute();
}

export interface TagPatch {
  readonly name?: NamedKey;
  /** Replaces the whole alias list. */
  readonly aliases?: readonly NamedKey[];
}

/**
 * Renames a tag and/or replaces its aliases (merge patch). The result is judged as a whole: every
 * key of the final name and alias list must be free or the tag's own. Renaming to one of the
 * tag's own aliases consumes that alias; the old name does not become an alias (names-1.md §2.5).
 */
export async function updateTag(
  trx: Trx,
  now: Date,
  principalId: string,
  id: string,
  expected: string,
  patch: TagPatch,
): Promise<TagRepresentation> {
  await lockFor(trx, LOCKS.tagNames);
  const row = await trx
    .selectFrom('tag as t')
    .select([...TAG_COLUMNS])
    .where('t.id', '=', id)
    .where('t.trashed_at', 'is', null)
    .forUpdate()
    .executeTakeFirst();
  if (row === undefined) throw new ApiError('not_found');
  const [current] = await representations(trx, [row]);
  if (current === undefined) throw new Error('the tag cannot be represented');
  if (current.revision !== expected) throw staleRevision(id, current.revision);

  const keyRows = await trx
    .selectFrom('tag_key')
    .select(['key', 'kind', 'display'])
    .where('tag_id', '=', id)
    .orderBy(sql`key collate "C"`)
    .execute();
  const currentName = keyRows.find((entry) => entry.kind === 'name');
  if (currentName === undefined) throw new Error('the tag has no name key');
  const name: NamedKey = patch.name ?? { display: currentName.display, key: currentName.key };
  let aliases: readonly NamedKey[] =
    patch.aliases ??
    keyRows
      .filter((entry) => entry.kind === 'alias')
      .map((entry) => ({ display: entry.display, key: entry.key }));
  // Renaming to an own alias consumes it (only when the patch does not restate the aliases).
  if (patch.aliases === undefined) aliases = aliases.filter((alias) => alias.key !== name.key);
  assertAliasesDiffer(name, aliases);

  const items = await collisionsOf(trx, name, aliases, id);
  if (items.length > 0) throw new ApiError('state_conflict', { errors: items });

  const sameAliases =
    aliases.length === current.aliases.length &&
    [...aliases]
      .sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))
      .every((alias, index) => alias.display === current.aliases[index]);
  const renamed = name.display !== row.name || name.key !== currentName.key;
  if (!renamed && sameAliases) return current;

  try {
    await trx.deleteFrom('tag_key').where('tag_id', '=', id).execute();
    await insertKeys(trx, id, name, aliases);
    await trx
      .updateTable('tag')
      .set({ name: name.display, updated_at: now })
      .where('id', '=', id)
      .execute();
  } catch (error) {
    if (isUniqueViolation(error)) {
      throw conflictItem('/name', 'name_taken', 'The name is already used by a tag or an alias.');
    }
    throw error;
  }
  await appendAudit(trx, now, {
    action: 'tag.updated',
    principalId,
    entityType: 'tag',
    entityId: id,
    metadata: {
      changed: [...(renamed ? ['name'] : []), ...(sameAliases ? [] : ['aliases'])],
      aliases: aliases.length,
    },
  });
  const updated = await getTag(trx, id);
  if (updated === undefined) throw new Error('the updated tag cannot be read');
  return updated;
}

// ------------------------------------------------------------------------- assignments

export type TaggableType = 'article' | 'source';

/**
 * The items for tag IDs that do not name a live tag (`invalid_reference`, one per ID, located by
 * `path`). The live tags are locked in share mode, so a concurrent trash cannot slip between this
 * check and the assignment.
 */
export async function unusableTagItems(
  trx: Trx,
  tagIds: readonly string[],
  path = '/tag_ids',
): Promise<ValidationItem[]> {
  if (tagIds.length === 0) return [];
  const live = await trx
    .selectFrom('tag')
    .select('id')
    .where('id', 'in', [...tagIds])
    .where('trashed_at', 'is', null)
    .forShare()
    .execute();
  const usable = new Set(live.map((row) => row.id));
  const items: ValidationItem[] = [];
  tagIds.forEach((id, index) => {
    if (!usable.has(id)) {
      items.push({
        location: 'body',
        path: `${path}/${String(index)}`,
        code: 'invalid_reference',
        message: 'The tag does not exist.',
      });
    }
  });
  return items;
}

/** Assigns tags to a new article or source; the caller has checked them with `unusableTagItems`. */
export async function assignTags(
  trx: Trx,
  now: Date,
  type: TaggableType,
  entityId: string,
  tagIds: readonly string[],
): Promise<void> {
  if (tagIds.length === 0) return;
  if (type === 'article') {
    await trx
      .insertInto('article_tag')
      .values(tagIds.map((tagId) => ({ article_id: entityId, tag_id: tagId, created_at: now })))
      .execute();
  } else {
    await trx
      .insertInto('source_tag')
      .values(tagIds.map((tagId) => ({ source_id: entityId, tag_id: tagId, created_at: now })))
      .execute();
  }
}

export interface TagRef {
  id: string;
  name: string;
}

/** The live tags of articles or sources, by name key then ID (the `tags` member of summaries). */
export async function tagRefsOf(
  db: Db | Trx,
  type: TaggableType,
  ids: readonly string[],
): Promise<Map<string, TagRef[]>> {
  const refs = new Map<string, TagRef[]>();
  if (ids.length === 0) return refs;
  const rows =
    type === 'article'
      ? await db
          .selectFrom('article_tag as j')
          .innerJoin('tag as t', 't.id', 'j.tag_id')
          .innerJoin('tag_key as k', (join) =>
            join.onRef('k.tag_id', '=', 't.id').on('k.kind', '=', 'name'),
          )
          .select(['j.article_id as owner', 't.id', 't.name', 'k.key'])
          .where('j.article_id', 'in', [...ids])
          .where('t.trashed_at', 'is', null)
          .orderBy(sql`k.key collate "C"`)
          .orderBy('t.id')
          .execute()
      : await db
          .selectFrom('source_tag as j')
          .innerJoin('tag as t', 't.id', 'j.tag_id')
          .innerJoin('tag_key as k', (join) =>
            join.onRef('k.tag_id', '=', 't.id').on('k.kind', '=', 'name'),
          )
          .select(['j.source_id as owner', 't.id', 't.name', 'k.key'])
          .where('j.source_id', 'in', [...ids])
          .where('t.trashed_at', 'is', null)
          .orderBy(sql`k.key collate "C"`)
          .orderBy('t.id')
          .execute();
  for (const row of rows) {
    refs.set(row.owner, [...(refs.get(row.owner) ?? []), { id: row.id, name: row.name }]);
  }
  return refs;
}

/**
 * Replaces the live tags of an existing article or source with exactly `tagIds` (`tag_ids` of a
 * merge patch). The caller holds the lock of the owner and has checked the IDs with
 * `unusableTagItems`; links to trashed tags are kept so that restoring a tag restores them. A
 * change is audit-logged and creates no revision (D-052); an unchanged set writes nothing.
 */
export async function replaceTags(
  trx: Trx,
  now: Date,
  principalId: string,
  type: TaggableType,
  entityId: string,
  tagIds: readonly string[],
): Promise<void> {
  const rows =
    type === 'article'
      ? await trx
          .selectFrom('article_tag as j')
          .innerJoin('tag as t', 't.id', 'j.tag_id')
          .select('j.tag_id')
          .where('j.article_id', '=', entityId)
          .where('t.trashed_at', 'is', null)
          .execute()
      : await trx
          .selectFrom('source_tag as j')
          .innerJoin('tag as t', 't.id', 'j.tag_id')
          .select('j.tag_id')
          .where('j.source_id', '=', entityId)
          .where('t.trashed_at', 'is', null)
          .execute();
  const current = rows;
  const have = new Set(current.map((row) => row.tag_id));
  const want = new Set(tagIds);
  const removed = [...have].filter((id) => !want.has(id));
  const added = [...want].filter((id) => !have.has(id));
  if (removed.length === 0 && added.length === 0) return;
  if (removed.length > 0) {
    if (type === 'article') {
      await trx
        .deleteFrom('article_tag')
        .where('article_id', '=', entityId)
        .where('tag_id', 'in', removed)
        .execute();
    } else {
      await trx
        .deleteFrom('source_tag')
        .where('source_id', '=', entityId)
        .where('tag_id', 'in', removed)
        .execute();
    }
  }
  if (added.length > 0) {
    await assignTags(trx, now, type, entityId, added);
  }
  await appendAudit(trx, now, {
    action: type === 'article' ? 'article.updated' : 'source.updated',
    principalId,
    entityType: type,
    entityId,
    metadata: { tags_added: added.length, tags_removed: removed.length },
  });
}
