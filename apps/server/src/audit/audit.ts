import type { Kysely } from 'kysely';

import type { AuditMetadata, DatabaseSchema } from '../db/database.ts';

/**
 * Append-only audit log (D-048, D-076, NFR-SEC-009, docs/SECURITY.md §7).
 *
 * An entry records *who* did *what* to *which* entity and *when*: identifiers and flat metadata
 * only, never content, passwords, tokens, cookies or link values (D-076). `AuditMetadata` admits
 * only scalars, which keeps nested payloads (and with them accidental request bodies) out at
 * compile time; callers pass counts, reasons and identifiers.
 *
 * Writers pass their own transaction, so the entry commits atomically with the operation it
 * describes. The database rejects UPDATE, DELETE and TRUNCATE (migration `0003_audit_log`).
 */

/** Security-relevant operations audited by the authentication module. */
export const AUDIT_ACTIONS = [
  'auth.owner.created',
  'auth.link.issued',
  'auth.link.redeemed',
  'auth.link.rejected',
  'auth.password.set',
  'auth.password.changed',
  'auth.password.change_rejected',
  'auth.login.succeeded',
  'auth.login.failed',
  'auth.logout',
  'auth.session.revoked',
  'auth.csrf.rejected',
  // Knowledge content writes (D-048, DATA_MODEL.md §9): identifiers and the revision reference only.
  'article.created',
  'section.created',
  'source.created',
  'source.updated',
  'article.updated',
  'section.updated',
  'revision.reverted',
  // Organization (D-048, D-052): folders, tags and relationships are audit-logged, not
  // revision-snapshotted; identifiers and the names of the changed members only.
  'folder.created',
  'folder.updated',
  'tag.created',
  'tag.updated',
  'relationship.created',
  // Trash (D-053, D-076): identifiers, counts and, on a purge, the owner's reason; never content.
  'article.trashed',
  'section.trashed',
  'source.trashed',
  'folder.trashed',
  'tag.trashed',
  'relationship.trashed',
  'article.restored',
  'section.restored',
  'source.restored',
  'folder.restored',
  'tag.restored',
  'relationship.restored',
  'trash.purged',
  // Media (MEDIA_STORAGE.md §9): identifiers and scalar metadata only, never the content hash.
  'media.uploaded',
  'media.upload.rejected',
  'media.gc.run',
  'media.sweep.run',
  'media.integrity.failed',
] as const;

export type AuditAction = (typeof AUDIT_ACTIONS)[number];

export interface AuditEntry {
  readonly action: AuditAction;
  /** The acting principal; absent for unauthenticated attempts and host-CLI actions. */
  readonly principalId?: string;
  readonly entityType?: string;
  readonly entityId?: string;
  /** The revision a content write created; no foreign key, so a purge never reaches the audit. */
  readonly revisionId?: string;
  readonly metadata?: AuditMetadata;
}

export type AuditExecutor = Kysely<DatabaseSchema>;

export async function appendAudit(
  executor: AuditExecutor,
  now: Date,
  entry: AuditEntry,
): Promise<void> {
  await executor
    .insertInto('audit_log')
    .values({
      occurred_at: now,
      principal_id: entry.principalId ?? null,
      action: entry.action,
      entity_type: entry.entityType ?? null,
      entity_id: entry.entityId ?? null,
      revision_id: entry.revisionId ?? null,
      metadata: JSON.stringify(entry.metadata ?? {}),
    })
    .execute();
}
