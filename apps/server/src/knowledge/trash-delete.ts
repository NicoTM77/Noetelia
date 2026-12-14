import { sql } from 'kysely';

import { appendAudit, type AuditAction } from '../audit/audit.ts';
import type { TrashEntityType } from '../db/database.ts';
import { ApiError } from '../http/problem.ts';
import type { DependentSummary, DryRunResult, WriteGate } from './confirmation.ts';
import { getFolder } from './folders.ts';
import { conflictItem, LOCKS, lockFor } from './organization-support.ts';
import { assertCurrent } from './preconditions.ts';
import { lockArticles, recordSectionSetChange, renumber, siblingIds } from './save.ts';
import { getTag } from './tags.ts';
import {
  touches,
  trashItems,
  type ArticleRevisionRefOut,
  type Scope,
  type TrashItemOut,
  type Trx,
} from './trash.ts';

/**
 * Soft delete into the trash (docs/KNOWLEDGE_MAINTENANCE.md §9; D-053; API_SPECIFICATION.md §14.3
 * "Soft delete"): `article.delete`, `section.delete`, `source.delete`, `folder.delete`,
 * `tag.delete` and `relationship.delete` run here, on the caller's transaction, after the target
 * was resolved (`404`) and its revision compared (`412`), and report through the `WriteGate` of
 * the request: a dry run executes everything and the caller rolls it back, so it validates exactly
 * like the real call.
 *
 * What goes to the trash with an entity: the subsections of a section, and every live
 * relationship that has the entity, one of its sections or one of its claims as an end. They are
 * recorded as the members of the entry, so that the restore brings the same set back (D-053 "full
 * restore includes relationships") and the purge removes it. Reads already hide the sections of a
 * trashed article, so those rows keep their own state.
 */

export interface DeleteInput {
  readonly now: Date;
  readonly principalId: string;
  /** The free-text reason of the owner (`X-Delete-Reason`), recorded with the entry only. */
  readonly reason: string | null;
  /** The `If-Match` token of the write. */
  readonly expected: string;
  readonly gate: WriteGate;
}

export type DeleteOutcome =
  | { readonly kind: 'dry_run'; readonly result: DryRunResult }
  | { readonly kind: 'written'; readonly body: TrashItemOut; readonly etag: string };

// ------------------------------------------------------------------------------- shared steps

/** Live sections of a section and below, the section first. */
async function liveSubtree(trx: Trx, rootId: string): Promise<string[]> {
  const rows = await sql<{ id: string }>`
    with recursive tree (id) as (
      select id from section where id = ${rootId}::uuid and trashed_at is null
      union all
      select s.id from section s join tree on s.parent_section_id = tree.id
       where s.trashed_at is null
    )
    select id from tree`.execute(trx);
  return rows.rows.map((row) => row.id);
}

async function claimIdsOf(trx: Trx, sectionIds: readonly string[]): Promise<string[]> {
  if (sectionIds.length === 0) return [];
  const rows = await trx
    .selectFrom('claim')
    .select('id')
    .where('section_id', 'in', [...sectionIds])
    .execute();
  return rows.map((row) => row.id);
}

/**
 * What depends on the removed entities, grouped by the entity that has the dependents (the
 * `DependentSummary` of the contract): live relationships by the kind of end in the scope, and the
 * citations attached to its claims.
 */
async function dependentsOf(trx: Trx, scope: Scope): Promise<DependentSummary[]> {
  const relationships = await sql<{
    source_type: string;
    source_id: string;
    target_type: string;
    target_id: string;
  }>`
    select r.source_type, r.source_id, r.target_type, r.target_id
      from relationship r
     where r.trashed_at is null and ${touches(scope)}`.execute(trx);
  const inScope = (type: string, id: string): string | undefined =>
    (type === 'article' && scope.articleIds.includes(id)) ||
    (type === 'section' && scope.sectionIds.includes(id)) ||
    (type === 'claim' && scope.claimIds.includes(id))
      ? type
      : undefined;
  const counts = new Map<string, number>();
  for (const row of relationships.rows) {
    const ends = [inScope(row.source_type, row.source_id), inScope(row.target_type, row.target_id)];
    const owner =
      ends.find((type) => type === 'article') ??
      ends.find((type) => type === 'section') ??
      ends.find((type) => type === 'claim');
    if (owner !== undefined) counts.set(owner, (counts.get(owner) ?? 0) + 1);
  }
  const dependents: DependentSummary[] = [];
  for (const type of ['article', 'section', 'claim'] as const) {
    const count = counts.get(type);
    if (count !== undefined) dependents.push({ entity_type: type, kind: 'relationship', count });
  }
  if (scope.claimIds.length > 0) {
    const citations = await trx
      .selectFrom('citation')
      .select((eb) => eb.fn.countAll<string>().as('count'))
      .where('claim_id', 'in', [...scope.claimIds])
      .executeTakeFirst();
    const count = Number(citations?.count ?? 0);
    if (count > 0) dependents.push({ entity_type: 'claim', kind: 'citation', count });
  }
  return dependents;
}

function requireConfirmation(dependents: readonly DependentSummary[]): ApiError {
  return conflictItem(
    '',
    'dependents_require_confirmation',
    'The entity has dependents: repeat the request with the confirmation token of a dry run.',
    { dependents },
  );
}

async function insertEntry(trx: Trx, input: DeleteInput, type: TrashEntityType, id: string) {
  return trx
    .insertInto('trash_entry')
    .values({
      entity_id: id,
      entity_type: type,
      deleted_at: input.now,
      deleted_by: input.principalId,
      reason: input.reason,
    })
    .returning(['entity_id', 'entity_type', 'generation', 'deleted_at', 'deleted_by', 'reason'])
    .executeTakeFirstOrThrow();
}

async function addMembers(
  trx: Trx,
  rootId: string,
  type: 'section' | 'relationship',
  ids: readonly string[],
): Promise<void> {
  if (ids.length === 0) return;
  await trx
    .insertInto('trash_member')
    .values(ids.map((id) => ({ root_id: rootId, member_type: type, member_id: id })))
    .onConflict((conflict) => conflict.doNothing())
    .execute();
}

/**
 * Soft-deletes the live relationships that touch the scope and records them as members of the
 * entry; a relationship that an earlier deletion took to the trash along with another entity is
 * recorded as a member of this entry too, so restoring either end alone never brings back an edge
 * to a trashed entity. Relationships the owner deleted on their own are left alone.
 */
async function cascadeRelationships(
  trx: Trx,
  now: Date,
  rootId: string,
  scope: Scope,
): Promise<number> {
  const live = await sql<{ id: string }>`
    select r.id from relationship r
     where r.trashed_at is null and ${touches(scope)}
     order by r.id for update`.execute(trx);
  const ids = live.rows.map((row) => row.id);
  if (ids.length > 0) {
    await trx.updateTable('relationship').set({ trashed_at: now }).where('id', 'in', ids).execute();
    await addMembers(trx, rootId, 'relationship', ids);
  }
  const carried = await sql<{ id: string }>`
    select r.id from relationship r
     where r.trashed_at is not null and ${touches(scope)}
       and exists (select 1 from trash_member m where m.member_id = r.id)
       and not exists (select 1 from trash_entry e where e.entity_id = r.id)`.execute(trx);
  await addMembers(
    trx,
    rootId,
    'relationship',
    carried.rows.map((row) => row.id),
  );
  return ids.length;
}

async function finish(
  trx: Trx,
  input: DeleteInput,
  entry: Awaited<ReturnType<typeof insertEntry>>,
  audit: { action: AuditAction; metadata: Record<string, string | number | boolean | null> },
  affected: readonly ArticleRevisionRefOut[],
): Promise<DeleteOutcome> {
  await appendAudit(trx, input.now, {
    action: audit.action,
    principalId: input.principalId,
    entityType: entry.entity_type,
    entityId: entry.entity_id,
    metadata: { ...audit.metadata, has_reason: input.reason !== null },
  });
  const [item] = await trashItems(trx, [entry]);
  if (item === undefined) throw new Error('the trashed entity cannot be read');
  const body: TrashItemOut =
    affected.length === 0 ? item : { ...item, affected_articles: [...affected] };
  return { kind: 'written', body, etag: item.revision };
}

// ------------------------------------------------------------------------------ the six types

async function trashArticle(trx: Trx, input: DeleteInput, id: string): Promise<DeleteOutcome> {
  const locked = (await lockArticles(trx, [id])).get(id);
  if (locked === undefined) throw new ApiError('not_found');
  assertCurrent(id, locked.revision, input.expected);
  const { confirmed } = input.gate.precheck(false);

  const sections = await trx
    .selectFrom('section')
    .select('id')
    .where('article_id', '=', id)
    .where('trashed_at', 'is', null)
    .execute();
  const sectionIds = sections.map((row) => row.id);
  const scope: Scope = {
    articleIds: [id],
    sectionIds,
    claimIds: await claimIdsOf(trx, sectionIds),
  };
  const dependents = await dependentsOf(trx, scope);
  if (dependents.length > 0 && !confirmed) throw requireConfirmation(dependents);

  await trx.updateTable('article').set({ trashed_at: input.now }).where('id', '=', id).execute();
  const entry = await insertEntry(trx, input, 'article', id);
  const relationships = await cascadeRelationships(trx, input.now, id, scope);
  const dry = input.gate.settleDelete(dependents, dependents.length > 0);
  if (dry !== undefined) return { kind: 'dry_run', result: dry };
  return finish(
    trx,
    input,
    entry,
    {
      action: 'article.trashed',
      metadata: { sections: sectionIds.length, relationships },
    },
    [],
  );
}

async function trashSection(trx: Trx, input: DeleteInput, id: string): Promise<DeleteOutcome> {
  const target = await trx
    .selectFrom('section as s')
    .innerJoin('article as a', 'a.id', 's.article_id')
    .select(['s.article_id', 's.parent_section_id'])
    .where('s.id', '=', id)
    .where('s.trashed_at', 'is', null)
    .where('a.trashed_at', 'is', null)
    .executeTakeFirst();
  if (target === undefined) throw new ApiError('not_found');
  // The article first, then the section (the order of every section writer).
  const article = (await lockArticles(trx, [target.article_id])).get(target.article_id);
  if (article === undefined) throw new ApiError('not_found');
  const section = await trx
    .selectFrom('section')
    .select(['revision', 'parent_section_id'])
    .where('id', '=', id)
    .where('trashed_at', 'is', null)
    .forUpdate()
    .executeTakeFirst();
  if (section === undefined) throw new ApiError('not_found');
  assertCurrent(id, section.revision, input.expected);
  const { confirmed } = input.gate.precheck(false);

  const subtree = await liveSubtree(trx, id);
  const scope: Scope = {
    articleIds: [],
    sectionIds: subtree,
    claimIds: await claimIdsOf(trx, subtree),
  };
  const dependents: DependentSummary[] = [
    ...(subtree.length > 1
      ? [{ entity_type: 'section' as const, kind: 'child_section', count: subtree.length - 1 }]
      : []),
    ...(await dependentsOf(trx, scope)),
  ];
  if (dependents.length > 0 && !confirmed) throw requireConfirmation(dependents);

  await trx
    .updateTable('section')
    .set({ trashed_at: input.now })
    .where('id', 'in', subtree)
    .execute();
  const entry = await insertEntry(trx, input, 'section', id);
  await addMembers(
    trx,
    id,
    'section',
    subtree.filter((sectionId) => sectionId !== id),
  );
  const relationships = await cascadeRelationships(trx, input.now, id, scope);
  // The siblings close the gap, and the article gets its new token (§14.3 "Article revisions").
  await renumber(trx, await siblingIds(trx, target.article_id, section.parent_section_id));
  const dry = input.gate.settleDelete(dependents, dependents.length > 0);
  if (dry !== undefined) return { kind: 'dry_run', result: dry };
  const change = await recordSectionSetChange(
    trx,
    { now: input.now, principalId: input.principalId },
    target.article_id,
  );
  return finish(
    trx,
    input,
    entry,
    {
      action: 'section.trashed',
      metadata: {
        article_id: target.article_id,
        sections: subtree.length,
        relationships,
      },
    },
    [
      {
        article_id: change.articleId,
        revision: change.revision,
        previous_revision: change.previousRevision ?? '',
      },
    ],
  );
}

async function trashSource(trx: Trx, input: DeleteInput, id: string): Promise<DeleteOutcome> {
  const source = await trx
    .selectFrom('source')
    .select('revision')
    .where('id', '=', id)
    .where('trashed_at', 'is', null)
    .forUpdate()
    .executeTakeFirst();
  if (source === undefined) throw new ApiError('not_found');
  assertCurrent(id, source.revision, input.expected);
  const { confirmed } = input.gate.precheck(false);

  // Citations of the current bodies of live sections; they keep the source revision they pinned.
  const cited = await sql<{ count: string }>`
    select count(distinct c.id)::text as count
      from citation_source cs
      join citation c on c.id = cs.citation_id
      join section s on s.id = c.section_id
      join article a on a.id = s.article_id
     where cs.source_id = ${id}::uuid and s.trashed_at is null and a.trashed_at is null`.execute(
    trx,
  );
  const count = Number(cited.rows[0]?.count ?? 0);
  const dependents: DependentSummary[] =
    count > 0 ? [{ entity_type: 'source', kind: 'citation', count }] : [];
  if (dependents.length > 0 && !confirmed) throw requireConfirmation(dependents);

  await trx.updateTable('source').set({ trashed_at: input.now }).where('id', '=', id).execute();
  const entry = await insertEntry(trx, input, 'source', id);
  const dry = input.gate.settleDelete(dependents, dependents.length > 0);
  if (dry !== undefined) return { kind: 'dry_run', result: dry };
  return finish(
    trx,
    input,
    entry,
    { action: 'source.trashed', metadata: { citations: count } },
    [],
  );
}

async function trashFolder(trx: Trx, input: DeleteInput, id: string): Promise<DeleteOutcome> {
  await lockFor(trx, LOCKS.folderTree);
  const folder = await trx
    .selectFrom('folder')
    .select('id')
    .where('id', '=', id)
    .where('trashed_at', 'is', null)
    .forUpdate()
    .executeTakeFirst();
  if (folder === undefined) throw new ApiError('not_found');
  const current = await getFolder(trx, id);
  if (current === undefined) throw new ApiError('not_found');
  assertCurrent(id, current.revision, input.expected);
  input.gate.precheck(false);

  // A folder is empty when nothing is homed in it, cross-listed under it or filed below it, in the
  // trash or not: what is in the trash is restored into its folder, so that folder cannot go (or
  // be purged) before it, and a purge never drops the cross-listing of a live article.
  const counts = await sql<{
    children: number;
    trashed_children: number;
    articles: number;
    trashed_articles: number;
    cross_listed: number;
  }>`
    select
      (select count(*) from folder c where c.parent_id = ${id}::uuid)::int as children,
      (select count(*) from folder c where c.parent_id = ${id}::uuid and c.trashed_at is not null)::int
        as trashed_children,
      (select count(*) from article a where a.home_folder_id = ${id}::uuid)::int as articles,
      (select count(*) from article a where a.home_folder_id = ${id}::uuid
         and a.trashed_at is not null)::int as trashed_articles,
      (select count(*) from article_cross_listing l where l.folder_id = ${id}::uuid)::int
        as cross_listed`.execute(trx);
  const row = counts.rows[0];
  if (row !== undefined && (row.children > 0 || row.articles > 0 || row.cross_listed > 0)) {
    throw conflictItem('', 'folder_not_empty', 'The folder has child folders or articles.', {
      child_folders: row.children,
      articles: row.articles,
      cross_listed_articles: row.cross_listed,
      trashed_child_folders: row.trashed_children,
      trashed_articles: row.trashed_articles,
    });
  }

  await trx.updateTable('folder').set({ trashed_at: input.now }).where('id', '=', id).execute();
  const entry = await insertEntry(trx, input, 'folder', id);
  const dry = input.gate.settleDelete([], false);
  if (dry !== undefined) return { kind: 'dry_run', result: dry };
  return finish(trx, input, entry, { action: 'folder.trashed', metadata: {} }, []);
}

async function trashTag(trx: Trx, input: DeleteInput, id: string): Promise<DeleteOutcome> {
  const tag = await trx
    .selectFrom('tag')
    .select('id')
    .where('id', '=', id)
    .where('trashed_at', 'is', null)
    .forUpdate()
    .executeTakeFirst();
  if (tag === undefined) throw new ApiError('not_found');
  const current = await getTag(trx, id);
  if (current === undefined) throw new ApiError('not_found');
  assertCurrent(id, current.revision, input.expected);
  input.gate.precheck(false);

  // The assignments stay (and come back with a restore); the name stays reserved while the tag is
  // in the trash (names-1.md §2), so a restore never meets a name collision.
  await trx.updateTable('tag').set({ trashed_at: input.now }).where('id', '=', id).execute();
  const entry = await insertEntry(trx, input, 'tag', id);
  const dry = input.gate.settleDelete([], false);
  if (dry !== undefined) return { kind: 'dry_run', result: dry };
  return finish(trx, input, entry, { action: 'tag.trashed', metadata: {} }, []);
}

async function trashRelationship(trx: Trx, input: DeleteInput, id: string): Promise<DeleteOutcome> {
  const relationship = await trx
    .selectFrom('relationship')
    .select('revision')
    .where('id', '=', id)
    .where('trashed_at', 'is', null)
    .forUpdate()
    .executeTakeFirst();
  if (relationship === undefined) throw new ApiError('not_found');
  assertCurrent(id, relationship.revision, input.expected);
  input.gate.precheck(false);

  await trx
    .updateTable('relationship')
    .set({ trashed_at: input.now })
    .where('id', '=', id)
    .execute();
  const entry = await insertEntry(trx, input, 'relationship', id);
  const dry = input.gate.settleDelete([], false);
  if (dry !== undefined) return { kind: 'dry_run', result: dry };
  return finish(trx, input, entry, { action: 'relationship.trashed', metadata: {} }, []);
}

/** Moves one live entity to the trash (`*.delete`); `404` for a missing or trashed one. */
export async function trashEntity(
  trx: Trx,
  input: DeleteInput,
  type: TrashEntityType,
  id: string,
): Promise<DeleteOutcome> {
  switch (type) {
    case 'article':
      return trashArticle(trx, input, id);
    case 'section':
      return trashSection(trx, input, id);
    case 'source':
      return trashSource(trx, input, id);
    case 'folder':
      return trashFolder(trx, input, id);
    case 'tag':
      return trashTag(trx, input, id);
    case 'relationship':
      return trashRelationship(trx, input, id);
  }
}
