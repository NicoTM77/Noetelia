import type { ColumnType, Generated } from 'kysely';
import { Kysely, PostgresDialect, sql } from 'kysely';
import pg from 'pg';
import type { Logger } from 'pino';

import type { DatabaseConfig } from '../config.ts';

/**
 * Infrastructure metadata created by the baseline migration. Domain tables arrive with the
 * features that own them (docs/DATA_MODEL.md).
 */
export interface SystemMetadataTable {
  key: string;
  value: string;
  created_at: ColumnType<Date, never, never>;
}

/** Flat, content-free audit metadata (D-076): scalars and arrays of scalars only. */
export type AuditMetadata = Record<string, string | number | boolean | null | readonly string[]>;

/** `0002_identity` (D-036, D-037). */
export interface AppUserTable {
  id: Generated<string>;
  username: string;
  password_hash: string | null;
  password_changed_at: Date | null;
  created_at: Generated<Date>;
}

export type PrincipalKind = 'session' | 'device' | 'agent';

export interface PrincipalTable {
  id: Generated<string>;
  user_id: string;
  kind: PrincipalKind;
  display_name: string | null;
  created_at: Generated<Date>;
  revoked_at: Date | null;
}

export type SessionRevocationReason = 'logout' | 'owner' | 'password_change' | 'recovery' | 'setup';

export interface SessionTable {
  id: Generated<string>;
  principal_id: string;
  token_hash: Buffer;
  csrf_token: string;
  created_at: Date;
  last_seen_at: Date;
  expires_at: Date;
  revoked_at: Date | null;
  revoked_reason: SessionRevocationReason | null;
  source_address: string | null;
  user_agent: string | null;
}

export type LoginLinkPurpose = 'setup' | 'recovery';

export interface LoginLinkTable {
  id: Generated<string>;
  user_id: string;
  purpose: LoginLinkPurpose;
  token_hash: Buffer;
  created_at: Date;
  expires_at: Date;
  used_at: Date | null;
  superseded_at: Date | null;
}

export interface LoginThrottleTable {
  scope: 'account' | 'source';
  key_hash: string;
  failures: number;
  locked_until: Date | null;
  last_failure_at: Date;
}

/** `0003_audit_log` (D-048, D-076): append-only; the database rejects UPDATE and DELETE. */
export interface AuditLogTable {
  id: Generated<string>;
  occurred_at: Date;
  principal_id: string | null;
  action: string;
  entity_type: string | null;
  entity_id: string | null;
  revision_id: string | null;
  metadata: ColumnType<AuditMetadata, string, never>;
}

/** A jsonb column: objects are written as JSON text and read back parsed. */
export type JsonColumn<T> = ColumnType<T, string, string>;

export type Language = 'de' | 'en';
export type ChangeClass = 'editorial' | 'refined' | 'superseded';

/** `0004_knowledge`, extended by `0007_organization`: `name_key` is the key of names-1.md §1. */
export interface FolderTable {
  id: Generated<string>;
  parent_id: string | null;
  name: string;
  name_key: string;
  created_at: Date;
  updated_at: Date;
  trashed_at: Date | null;
}

export interface ArticleTable {
  id: Generated<string>;
  title: string;
  description: string;
  language: Language;
  home_folder_id: string;
  tldr_source: string | null;
  tldr_ast: JsonColumn<object> | null;
  /** `0010_document_layout`: the author's formatting around the texts; `null` is canonical. */
  layout: JsonColumn<object> | null;
  dialect_version: string;
  revision: string;
  created_at: Date;
  updated_at: Date;
  trashed_at: Date | null;
}

export interface ArticleCrossListingTable {
  article_id: string;
  folder_id: string;
}

export interface SectionTable {
  id: Generated<string>;
  article_id: string;
  parent_section_id: string | null;
  position: number;
  title: string;
  summary_source: string | null;
  summary_ast: JsonColumn<object> | null;
  body_source: string;
  body_ast: JsonColumn<object>;
  /** `0010_document_layout`: heading line and blank lines the author wrote; `null` is canonical. */
  layout: JsonColumn<object> | null;
  dialect_version: string;
  language: Language | null;
  revision: string;
  created_at: Date;
  updated_at: Date;
  trashed_at: Date | null;
}

export type RevisionEntityType = 'article' | 'section' | 'source';

export interface RevisionTable {
  id: Generated<string>;
  entity_type: RevisionEntityType;
  entity_id: string;
  number: number;
  created_at: Date;
  principal_id: string | null;
  change_class: ChangeClass;
  reason: string | null;
  restores_revision_id: string | null;
  changed: string[];
  snapshot: JsonColumn<object>;
}

export type MediaState = 'pending' | 'live' | 'withdrawn' | 'retiring';

/** One entry of `media.renditions` (the original is not listed: its fields are columns). */
export interface MediaRenditionRecord {
  readonly rendition: string;
  readonly width: number;
  readonly height: number;
  readonly media_type: string;
  readonly byte_size: number;
  /** SHA-256 of the rendition's bytes: the strong `ETag` of the read (API_SPECIFICATION.md §8.5.1). */
  readonly sha256: string;
}

/** MEDIA_STORAGE.md §3.1; the upload and collection logic arrive with cards v0.2-7 and v0.2-13. */
export interface MediaTable {
  id: Generated<string>;
  state: MediaState;
  visibility: Generated<'standard' | 'private'>;
  content_hash: string | null;
  media_type: string | null;
  byte_size: number | string | null;
  renditions: ColumnType<MediaRenditionRecord[], string | undefined, string>;
  width: Generated<number | null>;
  height: Generated<number | null>;
  duration_seconds: Generated<number | null>;
  created_at: Date;
  created_by: string | null;
  expires_at: Date | null;
  published_at: Date | null;
  unreferenced_since: Date | null;
  withdrawn_at: Date | null;
  claim_token: string | null;
  claim_expires_at: Date | null;
  missing_since: Date | null;
}

export interface MediaReferenceTable {
  media_id: string;
  owner_type: 'section' | 'source';
  owner_id: string;
  revision_id: string;
}

/** `0005_provenance`: a bibliographic record; `title` … `language` are derived from `csl`. */
export interface SourceTable {
  id: Generated<string>;
  type: string;
  csl: JsonColumn<object>;
  notes: string | null;
  private_copy_media_id: string | null;
  title: string;
  authors: string[];
  year: number | null;
  url: string | null;
  language: string | null;
  revision: string;
  created_at: Date;
  updated_at: Date;
  trashed_at: Date | null;
}

/** Derived from the AST of the current section body (provenance-1.md §1). */
export interface ClaimTable {
  id: string;
  section_id: string;
  ordinal: number;
  text: string;
  created_at: Date;
  updated_at: Date;
}

export type CitationKind = 'quote' | 'paraphrase' | 'synthesis';
export type CitationStance = 'supports' | 'contradicts' | 'qualifies' | 'background';

export interface CitationTable {
  id: string;
  section_id: string;
  claim_id: string | null;
  ordinal: number;
  kind: CitationKind;
  stance: CitationStance;
  passage: string | null;
  note: string | null;
  ast_position: JsonColumn<object>;
}

export interface CitationSourceTable {
  citation_id: string;
  position: number;
  source_id: string;
  locator_json: JsonColumn<object> | null;
}

/** `0007_organization`: a flat tag; its name and aliases are rows of `tag_key`. */
export interface TagTable {
  id: Generated<string>;
  name: string;
  created_at: Date;
  updated_at: Date;
  trashed_at: Date | null;
}

export interface TagKeyTable {
  /** The comparison key of names-1.md §1; one namespace for names and aliases. */
  key: string;
  tag_id: string;
  kind: 'name' | 'alias';
  display: string;
}

export interface ArticleTagTable {
  article_id: string;
  tag_id: string;
  created_at: Date;
}

export interface SourceTagTable {
  source_id: string;
  tag_id: string;
  created_at: Date;
}

export type RelationshipType =
  | 'prerequisite_of'
  | 'follow_up'
  | 'related'
  | 'specializes'
  | 'part_of'
  | 'example_of'
  | 'contrasts_with'
  | 'references'
  | 'disputes'
  | 'supports';
export type RelationshipEndType = 'article' | 'section' | 'claim';

export interface RelationshipTable {
  id: Generated<string>;
  type: RelationshipType;
  source_type: RelationshipEndType;
  source_id: string;
  target_type: RelationshipEndType;
  target_id: string;
  strength: 'essential' | 'helpful' | null;
  note: string | null;
  citation_id: string | null;
  created_by: string;
  revision: string;
  created_at: Date;
  updated_at: Date;
  trashed_at: Date | null;
}

export interface IdempotencyRecordTable {
  principal_id: string;
  operation: string;
  key: string;
  fingerprint: string;
  status: number;
  response: JsonColumn<unknown>;
  response_headers: JsonColumn<Record<string, string>>;
  completed_at: Date;
}

export type TrashEntityType = 'article' | 'section' | 'source' | 'folder' | 'tag' | 'relationship';

/** `0008_trash`: who deleted an entity, when and why (card v0.2-9). */
export interface TrashEntryTable {
  entity_id: string;
  entity_type: TrashEntityType;
  generation: Generated<string>;
  deleted_at: Date;
  deleted_by: string;
  reason: string | null;
}

/** What was soft-deleted together with a trash entry: subsections and relationships. */
export interface TrashMemberTable {
  root_id: string;
  member_type: 'section' | 'relationship';
  member_id: string;
}

/** The ID-only record a purge leaves for sync clients (D-053). */
export interface ContentTombstoneTable {
  entity_type: TrashEntityType | 'claim';
  entity_id: string;
  purged_at: Date;
}

export interface DatabaseSchema {
  system_metadata: SystemMetadataTable;
  app_user: AppUserTable;
  principal: PrincipalTable;
  session: SessionTable;
  login_link: LoginLinkTable;
  login_throttle: LoginThrottleTable;
  audit_log: AuditLogTable;
  folder: FolderTable;
  article: ArticleTable;
  article_cross_listing: ArticleCrossListingTable;
  section: SectionTable;
  revision: RevisionTable;
  media: MediaTable;
  media_reference: MediaReferenceTable;
  source: SourceTable;
  claim: ClaimTable;
  citation: CitationTable;
  citation_source: CitationSourceTable;
  tag: TagTable;
  tag_key: TagKeyTable;
  article_tag: ArticleTagTable;
  source_tag: SourceTagTable;
  relationship: RelationshipTable;
  idempotency_record: IdempotencyRecordTable;
  trash_entry: TrashEntryTable;
  trash_member: TrashMemberTable;
  content_tombstone: ContentTombstoneTable;
}

export type Db = Kysely<DatabaseSchema>;

export interface DatabaseHandle {
  readonly db: Db;
  /** The underlying node-postgres pool, shared with the job queue. */
  readonly pool: pg.Pool;
  /** Closes the pool. */
  destroy(): Promise<void>;
}

/**
 * Creates the Kysely instance on a node-postgres pool (D-042). Idle-client errors (for example a
 * database restart) are logged instead of crashing the process.
 */
export function createDatabase(config: DatabaseConfig, logger: Logger): DatabaseHandle {
  const pool = new pg.Pool({
    ...config.connection,
    max: config.poolMax,
    connectionTimeoutMillis: 5_000,
    application_name: 'noetelia',
  });
  pool.on('error', (error) => {
    logger.warn({ err: error }, 'idle database client error');
  });
  const db = new Kysely<DatabaseSchema>({ dialect: new PostgresDialect({ pool }) });
  return {
    db,
    pool,
    destroy: () => db.destroy(),
  };
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Waits until the database accepts connections, retrying until `timeoutMs` has elapsed. Used at
 * startup so that a database that is still starting does not crash-loop the application
 * (docs/DEPLOYMENT.md §6).
 */
export async function waitForDatabase(
  db: Db,
  logger: Logger,
  timeoutMs: number,
  retryDelayMs = 1_000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  for (let attempt = 1; ; attempt += 1) {
    try {
      await sql`select 1`.execute(db);
      return;
    } catch (error) {
      if (Date.now() + retryDelayMs > deadline) {
        throw new Error('Database did not become reachable in time', { cause: error });
      }
      logger.warn({ attempt, err: error }, 'database not reachable yet, retrying');
      await sleep(retryDelayMs);
    }
  }
}
