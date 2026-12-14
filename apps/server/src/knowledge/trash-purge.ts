import { sql } from 'kysely';

import { appendAudit } from '../audit/audit.ts';
import type { TrashEntityType } from '../db/database.ts';
import { ApiError } from '../http/problem.ts';
import { staleRevision } from './preconditions.ts';
import {
  loadEntry,
  touches,
  tokenOfEntry,
  type EntityLinkOut,
  type Scope,
  type TrashEntry,
  type Trx,
} from './trash.ts';

/**
 * Permanent purge from the trash (docs/KNOWLEDGE_MAINTENANCE.md §9; D-053, D-076, D-085;
 * docs/MEDIA_STORAGE.md §6.3; API_SPECIFICATION.md §14.3 "Trash"). Interactive owner only: the
 * route guard admits the session with the `admin` scope and nothing else.
 *
 * One transaction removes the entity and what belongs to it (its revisions, the sections and
 * claims below it, every relationship that has one of them as an end), withdraws the media that no
 * retained revision references any more, leaves an ID-only tombstone and appends the audit entry;
 * after any failure nothing of that happened. There is no partial result. The media bytes stay on
 * the volume: the next owner-triggered collection unlinks them after the grace period (card
 * v0.2-13); this module never touches a file.
 */

/** `gc_grace_seconds` of `spec/openapi/media-policy.json`: the minimum age before bytes go. */
export const DEFAULT_MEDIA_GRACE_SECONDS = 604_800;

export interface PurgeInput {
  readonly now: Date;
  readonly principalId: string;
  /** The `If-Match` token: the `revision` of the `TrashItem` the owner confirmed. */
  readonly expected: string;
  readonly dryRun: boolean;
  readonly graceSeconds: number;
}

export interface PurgeCounts {
  revisions: number;
  relationships: number;
  sections: number;
  claims: number;
  media_withdrawn: number;
  media_retained: number;
  learning_events: number;
}

export interface PurgeImpactBody {
  dry_run: true;
  entity: EntityLinkOut;
  counts: PurgeCounts;
  media_withdrawal: 'at_confirmation';
  gc_grace_seconds: number;
  earliest_unlink_at: string | null;
}

export interface PurgeResultBody {
  dry_run: false;
  entity: EntityLinkOut;
  purged_at: string;
  counts: PurgeCounts;
  media_withdrawn_at: string | null;
  gc_grace_seconds: number;
  earliest_unlink_at: string | null;
}

export type PurgeOutcome =
  | { readonly kind: 'impact'; readonly body: PurgeImpactBody }
  | { readonly kind: 'purged'; readonly body: PurgeResultBody };

/** Everything one purge removes, by kind. */
interface Plan {
  readonly articleIds: string[];
  readonly sectionIds: string[];
  readonly claimIds: string[];
  readonly relationshipIds: string[];
  readonly sourceIds: string[];
  readonly folderIds: string[];
  readonly tagIds: string[];
  readonly revisionIds: string[];
}

const ids = (rows: readonly { id: string }[]): string[] => rows.map((row) => row.id);

/** The section and every section below it, in the trash or not. */
async function sectionTree(trx: Trx, rootId: string): Promise<string[]> {
  const rows = await sql<{ id: string }>`
    with recursive tree (id) as (
      select id from section where id = ${rootId}::uuid
      union all
      select s.id from section s join tree on s.parent_section_id = tree.id
    )
    select id from tree`.execute(trx);
  return ids(rows.rows);
}

async function planOf(trx: Trx, entry: TrashEntry): Promise<Plan> {
  const id = entry.entity_id;
  let articleIds: string[] = [];
  let sectionIds: string[] = [];
  const plan = {
    sourceIds: [] as string[],
    folderIds: [] as string[],
    tagIds: [] as string[],
    relationshipIds: [] as string[],
  };
  switch (entry.entity_type) {
    case 'article': {
      articleIds = [id];
      const sections = await trx
        .selectFrom('section')
        .select('id')
        .where('article_id', '=', id)
        .execute();
      sectionIds = ids(sections);
      break;
    }
    case 'section':
      sectionIds = await sectionTree(trx, id);
      break;
    case 'source':
      plan.sourceIds = [id];
      break;
    case 'folder':
      plan.folderIds = [id];
      break;
    case 'tag':
      plan.tagIds = [id];
      break;
    case 'relationship':
      plan.relationshipIds = [id];
      break;
  }
  const claimIds =
    sectionIds.length === 0
      ? []
      : ids(
          await trx
            .selectFrom('claim')
            .select('id')
            .where('section_id', 'in', sectionIds)
            .execute(),
        );
  if (entry.entity_type === 'article' || entry.entity_type === 'section') {
    // Every relationship that has an end in what goes, whatever state it is in: none is left dangling.
    const scope: Scope = { articleIds, sectionIds, claimIds };
    const rows = await sql<{ id: string }>`
      select r.id from relationship r where ${touches(scope)} order by r.id for update`.execute(
      trx,
    );
    plan.relationshipIds = ids(rows.rows);
  } else if (entry.entity_type === 'relationship') {
    // lock it so that a concurrent restore of an end waits for this purge
    await trx.selectFrom('relationship').select('id').where('id', '=', id).forUpdate().execute();
  }
  const revisions = await sql<{ id: string }>`
    select id from revision
     where (entity_type = 'article' and entity_id = any(${articleIds}::uuid[]))
        or (entity_type = 'section' and entity_id = any(${sectionIds}::uuid[]))
        or (entity_type = 'source' and entity_id = any(${plan.sourceIds}::uuid[]))`.execute(trx);
  return { articleIds, sectionIds, claimIds, ...plan, revisionIds: ids(revisions.rows) };
}

interface MediaImpact {
  /** Media that no retained revision references any more: withdrawn now. */
  readonly withdraw: string[];
  /** Media the purged revisions referenced that another retained revision still references. */
  readonly retained: number;
}

/**
 * Which of the media the purged revisions reference lose their last reference (MEDIA_STORAGE.md
 * §6.3 items 1 and 4). Trash is retained history: a reference from a revision of anything that is
 * not purged, in the trash or not, keeps the copy. With `lock`, the media rows are locked in ID
 * order first, the row lock the collector and every saving transaction serialize on (§6.1, §6.2).
 */
async function mediaImpactOf(trx: Trx, plan: Plan, lock: boolean): Promise<MediaImpact> {
  if (plan.revisionIds.length === 0) return { withdraw: [], retained: 0 };
  const named = await sql<{ media_id: string }>`
    select distinct media_id from media_reference where revision_id = any(${plan.revisionIds}::uuid[])`.execute(
    trx,
  );
  const namedIds = named.rows.map((row) => row.media_id).sort();
  if (namedIds.length === 0) return { withdraw: [], retained: 0 };
  if (lock) {
    await trx
      .selectFrom('media')
      .select('id')
      .where('id', 'in', namedIds)
      .orderBy('id')
      .forUpdate()
      .execute();
  }
  const withdraw = await sql<{ id: string }>`
    select m.id from media m
     where m.id = any(${namedIds}::uuid[]) and m.state = 'live'
       and not exists (
         select 1 from media_reference r
          where r.media_id = m.id and r.revision_id <> all(${plan.revisionIds}::uuid[]))
     order by m.id`.execute(trx);
  const live = await trx
    .selectFrom('media')
    .select((eb) => eb.fn.countAll<string>().as('count'))
    .where('id', 'in', namedIds)
    .where('state', '=', 'live')
    .executeTakeFirst();
  const withdrawIds = ids(withdraw.rows);
  return { withdraw: withdrawIds, retained: Number(live?.count ?? 0) - withdrawIds.length };
}

function countsOf(plan: Plan, media: MediaImpact): PurgeCounts {
  return {
    revisions: plan.revisionIds.length,
    relationships: plan.relationshipIds.length,
    sections: plan.sectionIds.length,
    claims: plan.claimIds.length,
    media_withdrawn: media.withdraw.length,
    media_retained: media.retained,
    learning_events: 0,
  };
}

/** Removes the rows of the plan; the order respects the foreign keys. */
async function removeRows(trx: Trx, entry: TrashEntry, plan: Plan, now: Date): Promise<void> {
  const references = [...plan.revisionIds];
  if (references.length > 0) {
    await trx.deleteFrom('media_reference').where('revision_id', 'in', references).execute();
  }
  // A relationship that kept its ends but cited a citation of what goes loses the dangling link.
  if (plan.sectionIds.length > 0) {
    await sql`
      update relationship set citation_id = null
       where citation_id in (select id from citation where section_id = any(${plan.sectionIds}::uuid[]))`.execute(
      trx,
    );
  }
  if (plan.relationshipIds.length > 0) {
    await trx.deleteFrom('relationship').where('id', 'in', plan.relationshipIds).execute();
  }
  if (references.length > 0) {
    await trx.deleteFrom('revision').where('id', 'in', references).execute();
  }
  switch (entry.entity_type) {
    case 'article':
      await trx
        .deleteFrom('article_cross_listing')
        .where('article_id', '=', entry.entity_id)
        .execute();
      await trx.deleteFrom('article_tag').where('article_id', '=', entry.entity_id).execute();
      // Claims, citations and their sources of citation go with the sections (ON DELETE CASCADE).
      await trx.deleteFrom('section').where('article_id', '=', entry.entity_id).execute();
      await trx.deleteFrom('article').where('id', '=', entry.entity_id).execute();
      break;
    case 'section':
      await trx.deleteFrom('section').where('id', 'in', plan.sectionIds).execute();
      break;
    case 'source':
      await trx.deleteFrom('source_tag').where('source_id', '=', entry.entity_id).execute();
      await trx.deleteFrom('source').where('id', '=', entry.entity_id).execute();
      break;
    case 'folder':
      await trx
        .deleteFrom('article_cross_listing')
        .where('folder_id', '=', entry.entity_id)
        .execute();
      await trx.deleteFrom('folder').where('id', '=', entry.entity_id).execute();
      break;
    case 'tag':
      await trx.deleteFrom('article_tag').where('tag_id', '=', entry.entity_id).execute();
      await trx.deleteFrom('source_tag').where('tag_id', '=', entry.entity_id).execute();
      await trx.deleteFrom('tag_key').where('tag_id', '=', entry.entity_id).execute();
      await trx.deleteFrom('tag').where('id', '=', entry.entity_id).execute();
      break;
    case 'relationship':
      break;
  }

  // What the trash knew about the removed rows (the members cascade with their entry).
  const gone = [
    ...plan.articleIds,
    ...plan.sectionIds,
    ...plan.sourceIds,
    ...plan.folderIds,
    ...plan.tagIds,
    ...plan.relationshipIds,
  ];
  await trx.deleteFrom('trash_member').where('member_id', 'in', gone).execute();
  await trx.deleteFrom('trash_entry').where('entity_id', 'in', gone).execute();
  // A recorded creation response of the next 24 hours would replay the removed content.
  await sql`delete from idempotency_record where response->>'id' = any(${gone}::text[])`.execute(
    trx,
  );

  const tombstones: [TrashEntityType | 'claim', string][] = [
    ...plan.articleIds.map((id): [TrashEntityType, string] => ['article', id]),
    ...plan.sectionIds.map((id): [TrashEntityType, string] => ['section', id]),
    ...plan.claimIds.map((id): [TrashEntityType | 'claim', string] => ['claim', id]),
    ...plan.sourceIds.map((id): [TrashEntityType, string] => ['source', id]),
    ...plan.folderIds.map((id): [TrashEntityType, string] => ['folder', id]),
    ...plan.tagIds.map((id): [TrashEntityType, string] => ['tag', id]),
    ...plan.relationshipIds.map((id): [TrashEntityType, string] => ['relationship', id]),
  ];
  await sql`
    insert into content_tombstone (entity_type, entity_id, purged_at)
    select t.type, t.id::uuid, ${now}
      from unnest(${tombstones.map(([type]) => type)}::text[], ${tombstones.map(([, id]) => id)}::text[])
        as t(type, id)
    on conflict (entity_id) do nothing`.execute(trx);
}

/** The label of a trashed entity for the answer of a dry run (`EntityLink.title`). */
async function titleOf(trx: Trx, entry: TrashEntry): Promise<string | undefined> {
  const id = entry.entity_id;
  switch (entry.entity_type) {
    case 'article':
      return (
        await trx.selectFrom('article').select('title').where('id', '=', id).executeTakeFirst()
      )?.title;
    case 'section':
      return (
        await trx.selectFrom('section').select('title').where('id', '=', id).executeTakeFirst()
      )?.title;
    case 'source':
      return (
        await trx.selectFrom('source').select('title').where('id', '=', id).executeTakeFirst()
      )?.title;
    case 'folder':
      return (await trx.selectFrom('folder').select('name').where('id', '=', id).executeTakeFirst())
        ?.name;
    case 'tag':
      return (await trx.selectFrom('tag').select('name').where('id', '=', id).executeTakeFirst())
        ?.name;
    case 'relationship':
      return undefined;
  }
}

/** Purges (or, for a dry run, previews the purge of) the trashed entity `entityId`. */
export async function purgeEntity(
  trx: Trx,
  input: PurgeInput,
  entityId: string,
): Promise<PurgeOutcome> {
  const peek = await loadEntry(trx, entityId, false);
  if (peek === undefined) throw new ApiError('not_found');
  // Lock order of the trash paths: the owning article, then the entry.
  if (peek.entity_type === 'article') {
    await trx.selectFrom('article').select('id').where('id', '=', entityId).forUpdate().execute();
  } else if (peek.entity_type === 'section') {
    const section = await trx
      .selectFrom('section')
      .select('article_id')
      .where('id', '=', entityId)
      .executeTakeFirst();
    if (section !== undefined) {
      await trx
        .selectFrom('article')
        .select('id')
        .where('id', '=', section.article_id)
        .forUpdate()
        .execute();
    }
  }
  const entry = await loadEntry(trx, entityId, true);
  if (entry === undefined) throw new ApiError('not_found');
  const token = await tokenOfEntry(trx, entry);
  if (token !== input.expected) throw staleRevision(entityId, token);

  const plan = await planOf(trx, entry);
  const media = await mediaImpactOf(trx, plan, !input.dryRun);
  const counts = countsOf(plan, media);
  const grace = input.graceSeconds;
  const unlinkAt = (from: Date): string | null =>
    media.withdraw.length === 0 ? null : new Date(from.getTime() + grace * 1000).toISOString();

  if (input.dryRun) {
    const title = await titleOf(trx, entry);
    return {
      kind: 'impact',
      body: {
        dry_run: true,
        entity: {
          entity_type: entry.entity_type,
          id: entityId,
          ...(title === undefined ? {} : { title: Array.from(title).slice(0, 300).join('') }),
          state: 'trashed',
        },
        counts,
        media_withdrawal: 'at_confirmation',
        gc_grace_seconds: grace,
        earliest_unlink_at: unlinkAt(input.now),
      },
    };
  }

  // The media leave service at once, in this transaction; their bytes wait for the collection.
  if (media.withdraw.length > 0) {
    const withdrawn = await trx
      .updateTable('media')
      .set({ state: 'withdrawn', withdrawn_at: input.now })
      .where('id', 'in', media.withdraw)
      .where('state', '=', 'live')
      .returning('id')
      .execute();
    if (withdrawn.length !== media.withdraw.length) {
      throw new Error('a media copy changed state under its row lock');
    }
  }
  await removeRows(trx, entry, plan, input.now);
  await appendAudit(trx, input.now, {
    action: 'trash.purged',
    principalId: input.principalId,
    entityType: entry.entity_type,
    entityId,
    metadata: {
      revisions: counts.revisions,
      relationships: counts.relationships,
      sections: counts.sections,
      claims: counts.claims,
      withdrawn_count: counts.media_withdrawn,
      retained_count: counts.media_retained,
      // D-076: the audit of a purge names the reason the owner gave when deleting; the entry
      // that held it goes with the purge, so this is where it survives.
      reason: entry.reason,
    },
  });
  return {
    kind: 'purged',
    body: {
      dry_run: false,
      entity: { entity_type: entry.entity_type, id: entityId, state: 'unavailable' },
      purged_at: input.now.toISOString(),
      counts,
      media_withdrawn_at: media.withdraw.length === 0 ? null : input.now.toISOString(),
      gc_grace_seconds: grace,
      earliest_unlink_at: unlinkAt(input.now),
    },
  };
}
