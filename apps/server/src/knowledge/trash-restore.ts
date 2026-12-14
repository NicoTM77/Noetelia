import { appendAudit, type AuditAction } from '../audit/audit.ts';
import type { TrashEntityType } from '../db/database.ts';
import { ApiError, type ValidationItem } from '../http/problem.ts';
import { getFolder } from './folders.ts';
import { conflictItem, LOCKS, lockFor } from './organization-support.ts';
import { staleRevision } from './preconditions.ts';
import {
  isAcyclicEdge,
  liveEnd,
  lockOwners,
  owningArticle,
  pathBetween,
  type RelationshipEnd,
} from './relationships.ts';
import {
  depthOf,
  MAX_SECTION_DEPTH,
  MAX_SECTIONS_PER_ARTICLE,
  recordSectionSetChange,
  renumber,
  siblingIds,
} from './save.ts';
import { getTag } from './tags.ts';
import {
  blockersOf,
  loadEntry,
  tokenOfEntry,
  type ArticleRevisionRefOut,
  type Blocker,
  type EntityLinkOut,
  type TrashEntry,
  type Trx,
} from './trash.ts';

/**
 * Restore from the trash (docs/KNOWLEDGE_MAINTENANCE.md §9; D-053; API_SPECIFICATION.md §14.3
 * "Trash"). One transaction brings the entity back with everything that went to the trash with it
 * (the subsections of a section, the relationships whose ends are live again) or changes nothing:
 * a restore that needs a trashed parent, a free name or a free relationship slot is a `409` that
 * names the blocker, never a partial result.
 *
 * Lock order (shared with the delete and purge paths): the relationship-graph lock, the owning
 * article, the trash entry, then the rows.
 */

export interface RestoreInput {
  readonly now: Date;
  readonly principalId: string;
  /** The `If-Match` token: the `revision` of the `TrashItem` the caller saw. */
  readonly expected: string;
}

export interface RestoreOutcome {
  readonly body: {
    readonly entity: EntityLinkOut;
    readonly revision: string;
    readonly relationships_restored: number;
    readonly affected_articles?: ArticleRevisionRefOut[];
  };
  /** The restored entity's new revision token (the `ETag`). */
  readonly etag: string;
}

const MESSAGES: Readonly<Record<string, string>> = {
  parent_trashed: 'The parent is in the trash: restore it first.',
  folder_trashed: 'The home folder is in the trash: restore it first.',
  endpoint_trashed: 'An end of the relationship is in the trash: restore it first.',
  name_taken: 'A live sibling has this name.',
  relationship_exists: 'The relationship exists again.',
};

function blocked(blockers: readonly Blocker[]): ApiError {
  const items: ValidationItem[] = blockers.map((b) => ({
    location: 'body',
    path: '',
    code: b.code,
    message: MESSAGES[b.code] ?? 'The entity cannot be restored.',
    details: b.details,
  }));
  return new ApiError('state_conflict', { errors: items });
}

/** The article that owns a trashed section, whatever the state of either. */
async function articleOfSection(trx: Trx, sectionId: string): Promise<string | undefined> {
  return (
    await trx
      .selectFrom('section')
      .select('article_id')
      .where('id', '=', sectionId)
      .executeTakeFirst()
  )?.article_id;
}

/**
 * Whether a trashed relationship can be live again: both ends live, no live twin, and the
 * acyclic graphs stay acyclic (D-031). The graph lock and the owners' share locks are held by the
 * caller (`lockOwners`).
 */
async function relationshipRestoreProblem(
  trx: Trx,
  row: {
    id: string;
    type: Parameters<typeof isAcyclicEdge>[0];
    strength: 'essential' | 'helpful' | null;
    source_type: RelationshipEnd['entityType'];
    source_id: string;
    target_type: RelationshipEnd['entityType'];
    target_id: string;
  },
): Promise<ApiError | undefined> {
  const source = { entityType: row.source_type, id: row.source_id };
  const target = { entityType: row.target_type, id: row.target_id };
  if (!(await liveEnd(trx, source)) || !(await liveEnd(trx, target))) {
    return blocked([{ code: 'endpoint_trashed', details: {} }]);
  }
  const symmetric = row.type === 'related' || row.type === 'contrasts_with';
  const twin = await trx
    .selectFrom('relationship')
    .select('id')
    .where('type', '=', row.type)
    .where('trashed_at', 'is', null)
    .where('id', '<>', row.id)
    .where((eb) => {
      const forward = eb.and([
        eb('source_id', '=', row.source_id),
        eb('target_id', '=', row.target_id),
      ]);
      const reverse = eb.and([
        eb('source_id', '=', row.target_id),
        eb('target_id', '=', row.source_id),
      ]);
      return symmetric ? eb.or([forward, reverse]) : forward;
    })
    .executeTakeFirst();
  if (twin !== undefined) {
    return blocked([{ code: 'relationship_exists', details: { relationship_id: twin.id } }]);
  }
  if (isAcyclicEdge(row.type, row.strength ?? undefined)) {
    const back = await pathBetween(trx, row.type, row.target_id, row.source_id);
    if (back !== undefined) {
      return conflictItem('', 'would_create_cycle', 'The relationship would create a cycle.', {
        cycle: [row.source_id, ...back],
        suggested_type: 'related',
      });
    }
  }
  return undefined;
}

/**
 * Brings back the relationships that went to the trash with the entry, as far as they can come
 * back; the others stay in the trash (and are listed on their own, see `leaveBehind`).
 */
async function restoreMembers(
  trx: Trx,
  entry: TrashEntry,
): Promise<{ restored: number; left: string[] }> {
  const members = await trx
    .selectFrom('trash_member')
    .select('member_id')
    .where('root_id', '=', entry.entity_id)
    .where('member_type', '=', 'relationship')
    .orderBy('member_id')
    .execute();
  if (members.length === 0) return { restored: 0, left: [] };
  const rows = await trx
    .selectFrom('relationship')
    .select(['id', 'type', 'strength', 'source_type', 'source_id', 'target_type', 'target_id'])
    .where(
      'id',
      'in',
      members.map((row) => row.member_id),
    )
    .where('trashed_at', 'is not', null)
    .orderBy('id')
    .forUpdate()
    .execute();
  await lockOwners(
    trx,
    rows.flatMap((row) => [
      { entityType: row.source_type, id: row.source_id },
      { entityType: row.target_type, id: row.target_id },
    ]),
  );
  let restored = 0;
  const left: string[] = [];
  for (const row of rows) {
    if ((await relationshipRestoreProblem(trx, row)) !== undefined) {
      left.push(row.id);
      continue;
    }
    await trx
      .updateTable('relationship')
      .set({ trashed_at: null })
      .where('id', '=', row.id)
      .execute();
    restored += 1;
  }
  return { restored, left };
}

/**
 * A relationship that stays in the trash after its entry went must stay reachable: unless another
 * trashed entity still holds it as a member, it becomes an entry of its own (with the deletion
 * data of the entry it came from), listed with the reason it cannot be restored yet.
 */
async function leaveBehind(trx: Trx, entry: TrashEntry, left: readonly string[]): Promise<void> {
  if (left.length === 0) return;
  const held = await trx
    .selectFrom('trash_member')
    .select('member_id')
    .where('member_id', 'in', [...left])
    .where('root_id', '<>', entry.entity_id)
    .execute();
  const heldIds = new Set(held.map((row) => row.member_id));
  const orphans = left.filter((id) => !heldIds.has(id));
  if (orphans.length === 0) return;
  await trx
    .insertInto('trash_entry')
    .values(
      orphans.map((id) => ({
        entity_id: id,
        entity_type: 'relationship' as const,
        deleted_at: entry.deleted_at,
        deleted_by: entry.deleted_by,
        reason: entry.reason,
      })),
    )
    .execute();
}

function link(type: TrashEntityType, id: string, title: string): EntityLinkOut {
  return { entity_type: type, id, title: Array.from(title).slice(0, 300).join(''), state: 'live' };
}

/**
 * Locks every article the restore touches in ID order (the article of the entity `FOR UPDATE`, the
 * owners of the ends of the relationships that come back `FOR SHARE`), the one order of every
 * writer that takes more than one article (`section.update` with a move; D-013), so two of them
 * cannot wait for each other.
 */
async function lockArticlesInOrder(
  trx: Trx,
  own: string | undefined,
  rootId: string,
): Promise<void> {
  const members = await trx
    .selectFrom('trash_member')
    .innerJoin('relationship as r', 'r.id', 'trash_member.member_id')
    .select(['r.source_type', 'r.source_id', 'r.target_type', 'r.target_id'])
    .where('trash_member.root_id', '=', rootId)
    .where('trash_member.member_type', '=', 'relationship')
    .execute();
  const owners = await Promise.all(
    members.flatMap((row) => [
      owningArticle(trx, { entityType: row.source_type, id: row.source_id }),
      owningArticle(trx, { entityType: row.target_type, id: row.target_id }),
    ]),
  );
  const ids = new Set(owners.filter((id): id is string => id !== undefined));
  if (own !== undefined) ids.add(own);
  for (const id of [...ids].sort()) {
    const query = trx.selectFrom('article').select('id').where('id', '=', id);
    await (id === own ? query.forUpdate() : query.forShare()).execute();
  }
}

interface Restored {
  readonly entity: EntityLinkOut;
  readonly revision: string;
  readonly relationships: number;
  readonly affected?: ArticleRevisionRefOut[];
  readonly audit: Record<string, string | number | boolean | null>;
}

async function restoreArticle(trx: Trx, entry: TrashEntry): Promise<Restored> {
  const id = entry.entity_id;
  await trx.updateTable('article').set({ trashed_at: null }).where('id', '=', id).execute();
  const members = await restoreMembers(trx, entry);
  await leaveBehind(trx, entry, members.left);
  const article = await trx
    .selectFrom('article')
    .select(['title', 'revision'])
    .where('id', '=', id)
    .executeTakeFirstOrThrow();
  return {
    entity: link('article', id, article.title),
    revision: article.revision,
    relationships: members.restored,
    audit: { relationships: members.restored },
  };
}

/** The number of levels of the tree under `rootId` (the root alone is 1). */
function heightOf(
  rootId: string,
  rows: readonly { id: string; parent_section_id: string | null }[],
): number {
  const children = new Map<string, string[]>();
  for (const row of rows) {
    if (row.parent_section_id === null) continue;
    children.set(row.parent_section_id, [...(children.get(row.parent_section_id) ?? []), row.id]);
  }
  const levels = (id: string): number =>
    1 + Math.max(0, ...(children.get(id) ?? []).map((child) => levels(child)));
  return levels(rootId);
}

async function restoreSection(trx: Trx, entry: TrashEntry, input: RestoreInput): Promise<Restored> {
  const id = entry.entity_id;
  const row = await trx
    .selectFrom('section')
    .select(['article_id', 'parent_section_id', 'position', 'title', 'revision'])
    .where('id', '=', id)
    .executeTakeFirstOrThrow();
  const members = await trx
    .selectFrom('trash_member')
    .select('member_id')
    .where('root_id', '=', id)
    .where('member_type', '=', 'section')
    .execute();
  const subtree = [id, ...members.map((member) => member.member_id)];
  const live = await trx
    .selectFrom('section')
    .select((eb) => eb.fn.countAll<string>().as('count'))
    .where('article_id', '=', row.article_id)
    .where('trashed_at', 'is', null)
    .executeTakeFirst();
  if (Number(live?.count ?? 0) + subtree.length > MAX_SECTIONS_PER_ARTICLE) {
    throw conflictItem(
      '',
      'domain_rule',
      `An article has at most ${String(MAX_SECTIONS_PER_ARTICLE)} sections.`,
    );
  }
  // The depth cap holds for what comes back (the document maps depth to heading levels). A move
  // counts the subsections in the trash, so this can only fail when a structure restore of an
  // article revision placed the parent deeper.
  const parentDepth =
    row.parent_section_id === null ? 0 : await depthOf(trx, row.parent_section_id);
  const tree = await trx
    .selectFrom('section')
    .select(['id', 'parent_section_id'])
    .where('id', 'in', subtree)
    .execute();
  if (parentDepth + heightOf(id, tree) > MAX_SECTION_DEPTH) {
    throw conflictItem(
      '',
      'domain_rule',
      `Sections nest at most ${String(MAX_SECTION_DEPTH)} levels: the section cannot return to its place.`,
    );
  }
  // Back to its place: the position it had, or the end of its siblings when there are fewer now.
  const siblings = await siblingIds(trx, row.article_id, row.parent_section_id);
  siblings.splice(Math.min(row.position, siblings.length), 0, id);
  await trx.updateTable('section').set({ trashed_at: null }).where('id', 'in', subtree).execute();
  await renumber(trx, siblings);
  const relationships = await restoreMembers(trx, entry);
  await leaveBehind(trx, entry, relationships.left);
  const change = await recordSectionSetChange(
    trx,
    { now: input.now, principalId: input.principalId },
    row.article_id,
  );
  return {
    entity: link('section', id, row.title),
    revision: row.revision,
    relationships: relationships.restored,
    affected: [
      {
        article_id: change.articleId,
        revision: change.revision,
        previous_revision: change.previousRevision ?? '',
      },
    ],
    audit: {
      article_id: row.article_id,
      sections: subtree.length,
      relationships: relationships.restored,
    },
  };
}

async function restoreSource(trx: Trx, entry: TrashEntry): Promise<Restored> {
  const id = entry.entity_id;
  await trx.updateTable('source').set({ trashed_at: null }).where('id', '=', id).execute();
  const source = await trx
    .selectFrom('source')
    .select(['title', 'revision'])
    .where('id', '=', id)
    .executeTakeFirstOrThrow();
  return {
    entity: link('source', id, source.title),
    revision: source.revision,
    relationships: 0,
    audit: {},
  };
}

async function restoreFolder(trx: Trx, entry: TrashEntry): Promise<Restored> {
  const id = entry.entity_id;
  await trx.updateTable('folder').set({ trashed_at: null }).where('id', '=', id).execute();
  const folder = await getFolder(trx, id);
  if (folder === undefined) throw new Error('the restored folder cannot be read');
  return {
    entity: link('folder', id, folder.name),
    revision: folder.revision,
    relationships: 0,
    audit: {},
  };
}

async function restoreTag(trx: Trx, entry: TrashEntry): Promise<Restored> {
  const id = entry.entity_id;
  await trx.updateTable('tag').set({ trashed_at: null }).where('id', '=', id).execute();
  const tag = await getTag(trx, id);
  if (tag === undefined) throw new Error('the restored tag cannot be read');
  return {
    entity: link('tag', id, tag.name),
    revision: tag.revision,
    relationships: 0,
    audit: {},
  };
}

async function restoreRelationship(trx: Trx, entry: TrashEntry): Promise<Restored> {
  const id = entry.entity_id;
  const row = await trx
    .selectFrom('relationship')
    .select([
      'id',
      'type',
      'strength',
      'source_type',
      'source_id',
      'target_type',
      'target_id',
      'revision',
    ])
    .where('id', '=', id)
    .executeTakeFirstOrThrow();
  await lockOwners(trx, [
    { entityType: row.source_type, id: row.source_id },
    { entityType: row.target_type, id: row.target_id },
  ]);
  const problem = await relationshipRestoreProblem(trx, row);
  if (problem !== undefined) throw problem;
  await trx.updateTable('relationship').set({ trashed_at: null }).where('id', '=', id).execute();
  return {
    entity: link('relationship', id, row.type),
    revision: row.revision,
    relationships: 0,
    audit: {},
  };
}

/** Restores the trashed entity `entityId` (`trash.restore`); `404` for one that is not in the trash. */
export async function restoreEntity(
  trx: Trx,
  input: RestoreInput,
  entityId: string,
): Promise<RestoreOutcome> {
  const peek = await loadEntry(trx, entityId, false);
  if (peek === undefined) throw new ApiError('not_found');

  // Lock order: graph, owning article, entry (see the module comment).
  if (
    peek.entity_type === 'article' ||
    peek.entity_type === 'section' ||
    peek.entity_type === 'relationship'
  ) {
    await lockFor(trx, LOCKS.relationshipGraph);
  }
  if (peek.entity_type === 'folder') await lockFor(trx, LOCKS.folderTree);
  const articleId =
    peek.entity_type === 'article'
      ? entityId
      : peek.entity_type === 'section'
        ? await articleOfSection(trx, entityId)
        : undefined;
  if (peek.entity_type === 'article' || peek.entity_type === 'section') {
    await lockArticlesInOrder(trx, articleId, entityId);
  }
  const entry = await loadEntry(trx, entityId, true);
  if (entry === undefined) throw new ApiError('not_found');
  const token = await tokenOfEntry(trx, entry);
  if (token !== input.expected) throw staleRevision(entityId, token);
  if (peek.entity_type === 'section' && (await articleOfSection(trx, entityId)) !== articleId) {
    // A move of its parent finished while this restore waited for the article lock.
    throw conflictItem(
      '',
      'domain_rule',
      'The section moved to another article while it was being restored: read the trash again.',
    );
  }
  const blockers = await blockersOf(trx, entry);
  if (blockers.length > 0) throw blocked(blockers);

  let restored: Restored;
  switch (entry.entity_type) {
    case 'article':
      restored = await restoreArticle(trx, entry);
      break;
    case 'section':
      restored = await restoreSection(trx, entry, input);
      break;
    case 'source':
      restored = await restoreSource(trx, entry);
      break;
    case 'folder':
      restored = await restoreFolder(trx, entry);
      break;
    case 'tag':
      restored = await restoreTag(trx, entry);
      break;
    case 'relationship':
      restored = await restoreRelationship(trx, entry);
      break;
  }
  await trx.deleteFrom('trash_entry').where('entity_id', '=', entityId).execute();
  await appendAudit(trx, input.now, {
    action: `${entry.entity_type}.restored` as AuditAction,
    principalId: input.principalId,
    entityType: entry.entity_type,
    entityId,
    metadata: restored.audit,
  });
  return {
    body: {
      entity: restored.entity,
      revision: restored.revision,
      relationships_restored: restored.relationships,
      ...(restored.affected === undefined ? {} : { affected_articles: restored.affected }),
    },
    etag: restored.revision,
  };
}
