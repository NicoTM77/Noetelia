import { sql, type Kysely, type Transaction } from 'kysely';

import { appendAudit } from '../audit/audit.ts';
import type { DatabaseSchema } from '../db/database.ts';
import {
  decodeCursor,
  encodeCursor,
  TEXT_KEY_LENGTH,
  type CursorBinding,
} from '../http/pagination.ts';
import { ApiError } from '../http/problem.ts';
import { folderRefs } from './read.ts';
import {
  conflictItem,
  invalidItem,
  isUniqueViolation,
  LOCKS,
  lockFor,
  representationToken,
} from './organization-support.ts';
import { staleRevision } from './preconditions.ts';

/**
 * Folders (docs/KNOWLEDGE_MANAGEMENT.md §4; D-017): arbitrarily nested up to the 32 levels of the
 * breadcrumb of the contract, every article has one home folder. A folder is renamed and moved
 * under the rules below; both are audit-logged and carry no revision history (D-052). The `ETag`
 * token is a digest of the representation (path and counts included), so it is the version of
 * everything the representation shows.
 */

type Db = Kysely<DatabaseSchema>;
type Trx = Transaction<DatabaseSchema>;

export const FOLDER_NAME_MAX = 120;
/** The `Breadcrumb` of the contract has at most 32 items: the deepest folder is at level 32. */
export const FOLDER_DEPTH_MAX = 32;
const NIL_UUID = '00000000-0000-0000-0000-000000000000';

const iso = (date: Date): string => date.toISOString();

interface FolderRow {
  readonly id: string;
  readonly parent_id: string | null;
  readonly name: string;
  readonly created_at: Date;
  readonly updated_at: Date;
}

interface Counts {
  readonly child_count: number;
  readonly article_count: number;
  readonly article_count_with_descendants: number;
}

/**
 * Direct children, homed articles and the live articles homed or cross-listed in the folder or
 * any live descendant, each article counted once (D-017; UN-LIB-01).
 */
async function countsOf(db: Db | Trx, ids: readonly string[]): Promise<Map<string, Counts>> {
  const counts = new Map<string, Counts>();
  if (ids.length === 0) return counts;
  const result = await sql<{
    id: string;
    child_count: number;
    article_count: number;
    with_descendants: number;
  }>`
    with recursive tree (root, id) as (
      select id, id from folder where id = any(${[...ids]}::uuid[]) and trashed_at is null
      union all
      select tree.root, f.id from folder f join tree on f.parent_id = tree.id
       where f.trashed_at is null
    ), members (root, article_id) as (
      select tree.root, a.id from tree
        join article a on a.home_folder_id = tree.id and a.trashed_at is null
      union
      select tree.root, cl.article_id from tree
        join article_cross_listing cl on cl.folder_id = tree.id
        join article a on a.id = cl.article_id and a.trashed_at is null
    )
    select f.id,
      (select count(*) from folder c where c.parent_id = f.id and c.trashed_at is null)::int
        as child_count,
      (select count(*) from article a where a.home_folder_id = f.id and a.trashed_at is null)::int
        as article_count,
      (select count(*) from members m where m.root = f.id)::int as with_descendants
    from folder f where f.id = any(${[...ids]}::uuid[])`.execute(db);
  for (const row of result.rows) {
    counts.set(row.id, {
      child_count: row.child_count,
      article_count: row.article_count,
      article_count_with_descendants: row.with_descendants,
    });
  }
  return counts;
}

export interface FolderRepresentation {
  id: string;
  revision: string;
  name: string;
  parent_id: string | null;
  path: { id: string; name: string }[];
  child_count: number;
  article_count: number;
  article_count_with_descendants: number;
  created_at: string;
  updated_at: string;
}

async function representations(
  db: Db | Trx,
  rows: readonly FolderRow[],
): Promise<FolderRepresentation[]> {
  const ids = rows.map((row) => row.id);
  const [refs, counts] = await Promise.all([folderRefs(db, ids), countsOf(db, ids)]);
  return rows.map((row) => {
    const own = counts.get(row.id) ?? {
      child_count: 0,
      article_count: 0,
      article_count_with_descendants: 0,
    };
    const body = {
      id: row.id,
      name: row.name,
      parent_id: row.parent_id,
      path: refs.get(row.id)?.path ?? [{ id: row.id, name: row.name }],
      ...own,
      created_at: iso(row.created_at),
      updated_at: iso(row.updated_at),
    };
    return { ...body, revision: representationToken(body) };
  });
}

const FOLDER_COLUMNS = ['f.id', 'f.parent_id', 'f.name', 'f.created_at', 'f.updated_at'] as const;

/** One live folder, or `undefined` when it is missing or trashed (the same `404`). */
export async function getFolder(
  db: Db | Trx,
  id: string,
): Promise<FolderRepresentation | undefined> {
  const row = await db
    .selectFrom('folder as f')
    .select([...FOLDER_COLUMNS])
    .where('f.id', '=', id)
    .where('f.trashed_at', 'is', null)
    .executeTakeFirst();
  if (row === undefined) return undefined;
  const [folder] = await representations(db, [row]);
  return folder;
}

export interface FolderListOptions {
  readonly limit: number;
  readonly cursor: string | undefined;
  readonly key: Buffer;
  readonly principalId: string;
  readonly parentId: string | undefined;
  readonly root: boolean;
}

/** Live folders: top level first, then by parent, name key and ID (the order of `folder.list`). */
export async function listFolders(db: Db, options: FolderListOptions) {
  const binding: CursorBinding = {
    operation: 'folder.list',
    params: { parent_id: options.parentId, root: options.root ? true : undefined },
    principalId: options.principalId,
  };
  const after =
    options.cursor === undefined ? undefined : decodeCursor(options.key, binding, options.cursor);

  // The name takes part in the order and the cursor as its first TEXT_KEY_LENGTH characters.
  const nameKeyColumn = sql<string>`left(f.name_key, ${TEXT_KEY_LENGTH})`;
  const parentKey = sql<string>`coalesce(f.parent_id, ${NIL_UUID}::uuid)::text`;
  let query = db
    .selectFrom('folder as f')
    .select([...FOLDER_COLUMNS, nameKeyColumn.as('name_key'), parentKey.as('parent_key')])
    .where('f.trashed_at', 'is', null);
  if (options.parentId !== undefined) query = query.where('f.parent_id', '=', options.parentId);
  if (options.root) query = query.where('f.parent_id', 'is', null);
  if (after !== undefined) {
    const [parent, nameKey, id] = after;
    if (typeof parent !== 'string' || typeof nameKey !== 'string' || typeof id !== 'string') {
      throw new Error('cursor position of the wrong shape');
    }
    query = query.where(
      sql<boolean>`(coalesce(f.parent_id, ${NIL_UUID}::uuid), ${nameKeyColumn} collate "C", f.id)
        > (${parent}::uuid, ${nameKey} collate "C", ${id}::uuid)`,
    );
  }
  const rows = await query
    .orderBy(sql`coalesce(f.parent_id, ${NIL_UUID}::uuid)`)
    .orderBy(sql`${nameKeyColumn} collate "C"`)
    .orderBy('f.id')
    .limit(options.limit + 1)
    .execute();
  const page = rows.slice(0, options.limit);
  const last = page[page.length - 1];
  return {
    items: await representations(db, page),
    next_cursor:
      rows.length > options.limit && last !== undefined
        ? encodeCursor(options.key, binding, [last.parent_key, last.name_key, last.id])
        : null,
  };
}

// --------------------------------------------------------------------------------- writes

/** The folder IDs from `id` up to its root, `id` first. Trashed ancestors are part of the chain. */
async function chainUp(trx: Trx, id: string): Promise<string[]> {
  const result = await sql<{ id: string }>`
    with recursive up (id, parent_id, depth) as (
      select id, parent_id, 1 from folder where id = ${id}::uuid
      union all
      select f.id, f.parent_id, up.depth + 1 from folder f join up on f.id = up.parent_id
    )
    select id from up order by depth`.execute(trx);
  return result.rows.map((row) => row.id);
}

/** The number of levels of the subtree below and including `id`, trashed folders included. */
async function subtreeHeight(trx: Trx, id: string): Promise<number> {
  const result = await sql<{ height: number }>`
    with recursive down (id, level) as (
      select ${id}::uuid, 1
      union all
      select f.id, down.level + 1 from folder f join down on f.parent_id = down.id
    )
    select max(level)::int as height from down`.execute(trx);
  return result.rows[0]?.height ?? 1;
}

async function assertSiblingFree(
  trx: Trx,
  parentId: string | null,
  nameKey: string,
  path: string,
  except?: string,
): Promise<void> {
  const clash = await trx
    .selectFrom('folder')
    .select('id')
    .where(
      sql<boolean>`coalesce(parent_id, ${NIL_UUID}::uuid) = coalesce(${parentId}::uuid, ${NIL_UUID}::uuid)`,
    )
    .where('name_key', '=', nameKey)
    .where('trashed_at', 'is', null)
    .$if(except !== undefined, (builder) => builder.where('id', '<>', except ?? NIL_UUID))
    .executeTakeFirst();
  if (clash !== undefined) {
    throw conflictItem(path, 'name_taken', 'A sibling folder has this name.', {
      with: { kind: 'folder', id: clash.id },
    });
  }
}

function unknownParent(): ApiError {
  return invalidItem('/parent_id', 'invalid_reference', 'The parent folder does not exist.');
}

function tooDeep(): ApiError {
  return invalidItem(
    '/parent_id',
    'domain_rule',
    `Folders are nested at most ${String(FOLDER_DEPTH_MAX)} levels deep.`,
    { max: FOLDER_DEPTH_MAX },
  );
}

export interface FolderCreate {
  readonly name: string;
  readonly nameKey: string;
  readonly parentId: string | null;
}

export async function createFolder(
  trx: Trx,
  now: Date,
  principalId: string,
  input: FolderCreate,
): Promise<FolderRepresentation> {
  await lockFor(trx, LOCKS.folderTree);
  let depth = 1;
  if (input.parentId !== null) {
    const parent = await trx
      .selectFrom('folder')
      .select('id')
      .where('id', '=', input.parentId)
      .where('trashed_at', 'is', null)
      .forShare()
      .executeTakeFirst();
    if (parent === undefined) throw unknownParent();
    depth = (await chainUp(trx, input.parentId)).length + 1;
  }
  if (depth > FOLDER_DEPTH_MAX) throw tooDeep();
  await assertSiblingFree(trx, input.parentId, input.nameKey, '/name');
  let id: string;
  try {
    const row = await trx
      .insertInto('folder')
      .values({
        parent_id: input.parentId,
        name: input.name,
        name_key: input.nameKey,
        created_at: now,
        updated_at: now,
        trashed_at: null,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    id = row.id;
  } catch (error) {
    if (isUniqueViolation(error)) {
      throw conflictItem('/name', 'name_taken', 'A sibling folder has this name.');
    }
    throw error;
  }
  await appendAudit(trx, now, {
    action: 'folder.created',
    principalId,
    entityType: 'folder',
    entityId: id,
    metadata: { parent_id: input.parentId },
  });
  const created = await getFolder(trx, id);
  if (created === undefined) throw new Error('the created folder cannot be read');
  return created;
}

export interface FolderPatch {
  readonly name?: string;
  readonly nameKey?: string;
  /** Absent: unchanged; `null`: moved to the top level. */
  readonly parentId?: string | null;
}

/**
 * Renames and/or moves a folder (merge patch). Order: the tree is locked, the folder is resolved
 * (`404`), the token is compared (`412`), then the domain rules (`400`/`409`): an unknown parent,
 * a move below the folder itself (`would_create_cycle`), a depth beyond the breadcrumb and a
 * sibling that already has the name (`name_taken`). A patch that changes nothing writes nothing.
 */
export async function updateFolder(
  trx: Trx,
  now: Date,
  principalId: string,
  id: string,
  expected: string,
  patch: FolderPatch,
): Promise<FolderRepresentation> {
  await lockFor(trx, LOCKS.folderTree);
  const row = await trx
    .selectFrom('folder as f')
    .select([...FOLDER_COLUMNS, 'f.name_key'])
    .where('f.id', '=', id)
    .where('f.trashed_at', 'is', null)
    .forUpdate()
    .executeTakeFirst();
  if (row === undefined) throw new ApiError('not_found');
  const [current] = await representations(trx, [row]);
  if (current === undefined) throw new Error('the folder cannot be represented');
  if (current.revision !== expected) throw staleRevision(id, current.revision);

  const renamed = patch.name !== undefined && patch.name !== row.name;
  const keyChanged = patch.nameKey !== undefined && patch.nameKey !== row.name_key;
  const moved = patch.parentId !== undefined && patch.parentId !== row.parent_id;
  if (!renamed && !keyChanged && !moved) return current;

  const parentId = patch.parentId === undefined ? row.parent_id : patch.parentId;
  const nameKey = patch.nameKey ?? row.name_key;

  if (moved && parentId !== null) {
    const parent = await trx
      .selectFrom('folder')
      .select('id')
      .where('id', '=', parentId)
      .where('trashed_at', 'is', null)
      .forShare()
      .executeTakeFirst();
    if (parent === undefined) throw unknownParent();
    const chain = await chainUp(trx, parentId);
    const at = chain.indexOf(id);
    if (at >= 0) {
      // The new parent is the folder itself or lies below it: the path down, closed by the folder.
      throw conflictItem(
        '/parent_id',
        'would_create_cycle',
        'The folder cannot be moved below itself.',
        { cycle: [...chain.slice(0, at + 1).reverse(), id] },
      );
    }
    if (chain.length + (await subtreeHeight(trx, id)) > FOLDER_DEPTH_MAX) throw tooDeep();
  }
  await assertSiblingFree(
    trx,
    parentId,
    nameKey,
    renamed || keyChanged ? '/name' : '/parent_id',
    id,
  );

  try {
    await trx
      .updateTable('folder')
      .set({
        name: patch.name ?? row.name,
        name_key: nameKey,
        parent_id: parentId,
        updated_at: now,
      })
      .where('id', '=', id)
      .execute();
  } catch (error) {
    if (isUniqueViolation(error)) {
      throw conflictItem('/name', 'name_taken', 'A sibling folder has this name.');
    }
    throw error;
  }
  await appendAudit(trx, now, {
    action: 'folder.updated',
    principalId,
    entityType: 'folder',
    entityId: id,
    metadata: {
      changed: [...(renamed || keyChanged ? ['name'] : []), ...(moved ? ['parent_id'] : [])],
      previous_parent_id: row.parent_id,
      parent_id: parentId,
    },
  });
  const updated = await getFolder(trx, id);
  if (updated === undefined) throw new Error('the updated folder cannot be read');
  return updated;
}
