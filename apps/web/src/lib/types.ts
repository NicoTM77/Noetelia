// Wire types of the v0.2.0 REST contract that the knowledge UI uses (spec/openapi/v1.yaml). Hand
// written, deliberately partial: members the UI does not read are omitted, and clients ignore
// unknown members (D-068).
import type { DocumentNode } from '@noetelia/content';

export type Id = string;
export type Language = 'de' | 'en';
export type ChangeClass = 'editorial' | 'refined' | 'superseded';
export type PrincipalType = 'session' | 'agent' | 'device';
export type EntityType =
  'article' | 'section' | 'claim' | 'source' | 'folder' | 'tag' | 'relationship';

export interface Page<T> {
  items: T[];
  next_cursor: string | null;
}

export interface PrincipalRef {
  id: Id;
  type: PrincipalType;
  display_name: string;
}

export interface Breadcrumb {
  id: Id;
  name: string;
}

export interface FolderRef {
  id: Id;
  name: string;
  path: Breadcrumb[];
}

export interface TagRef {
  id: Id;
  name: string;
}

export interface Folder {
  id: Id;
  revision: string;
  name: string;
  parent_id: Id | null;
  path: Breadcrumb[];
  child_count: number;
  article_count: number;
  article_count_with_descendants: number;
}

export interface Tag {
  id: Id;
  name: string;
  aliases: string[];
  article_count: number;
}

export interface ArticleSummary {
  id: Id;
  revision: string;
  title: string;
  description: string;
  language: Language;
  home_folder: FolderRef;
  cross_listed?: boolean;
  tags: TagRef[];
  created_at: string;
  updated_at: string;
}

export interface RichText {
  source: string;
  ast: DocumentNode;
}

export interface Coverage {
  eligible: number;
  cited: number;
  uncited: number;
  state: string;
}

export interface Section {
  id: Id;
  revision: string;
  article_id: Id;
  parent_id: Id | null;
  position: number;
  depth: number;
  title: string;
  summary: RichText | null;
  body: RichText;
  language: Language | null;
  coverage: Coverage;
}

export interface RevisionSummary {
  id: Id;
  entity_type: 'article' | 'section' | 'source';
  entity_id: Id;
  number: number;
  created_at: string;
  principal: PrincipalRef;
  change_class: ChangeClass;
  reason: string | null;
  restores: { id: Id; number: number } | null;
  changed: string[];
}

export interface EntityLink {
  entity_type: EntityType;
  id: Id;
  title?: string;
  state: 'live' | 'trashed' | 'unavailable';
}

export interface SourceSummary {
  id: Id;
  title: string;
  authors: string[];
  year: number | null;
  url: string | null;
  type: string;
}

export interface MediaDescriptor {
  id: Id;
  media_type: string;
  kind: 'raster' | 'vector' | 'video' | 'audio' | 'document';
  width?: number;
  height?: number;
}

export interface DocumentHeading {
  index: number;
  section_id: Id;
  level: number;
  line: number;
}

export interface ArticleDocument {
  source: string;
  dialect_version: string;
  headings: DocumentHeading[];
}

export interface Warning {
  code: string;
  message: string;
}

export interface SaveResult {
  revision_id: Id | null;
  revision_number: number | null;
  warnings: Warning[];
  headings?: DocumentHeading[];
}

export interface Article extends ArticleSummary {
  cross_listing_folder_ids: Id[];
  tldr: RichText | null;
  sections: Section[];
  coverage: Coverage;
  latest_revision: RevisionSummary | null;
  document?: ArticleDocument;
  included: {
    link_targets: EntityLink[];
    sources: SourceSummary[];
    media: MediaDescriptor[];
  };
  save?: SaveResult;
}

export interface DependentSummary {
  entity_type: EntityType;
  kind: string;
  count: number;
}

export interface DryRunResult {
  dry_run: true;
  valid: true;
  warnings: Warning[];
  dependents: DependentSummary[];
  confirmation_required: boolean;
  confirmation_token: string;
  expires_at: string;
}

export interface Revision extends RevisionSummary {
  snapshot: {
    document?: { source: string };
    title?: string;
    description?: string;
    source?: string;
    body?: RichText;
    [key: string]: unknown;
  };
}

export interface ChangeItem extends RevisionSummary {
  entity: EntityLink;
}

export interface TrashItem {
  entity_type: EntityType;
  id: Id;
  revision: string;
  label: string;
  deleted_at: string;
  deleted_by: PrincipalRef;
  reason: string | null;
  parent: EntityLink | null;
  restorable: boolean;
  restore_blocked?: { code: string; details?: Record<string, unknown> }[];
}

export interface PurgeImpact {
  dry_run: true;
  entity: EntityLink;
  counts: {
    revisions: number;
    relationships: number;
    sections: number;
    claims: number;
    media_withdrawn: number;
    media_retained: number;
    learning_events: number;
  };
  media_withdrawal: 'at_confirmation';
  gc_grace_seconds: number;
  earliest_unlink_at: string | null;
}

export interface Snippet {
  text: string;
  highlights: { start: number; end: number }[];
}

export interface SearchHit {
  entity_type: 'article' | 'section' | 'claim' | 'source' | 'tag';
  id: Id;
  title: string;
  matched_field: string;
  language: Language | null;
  snippet: Snippet | null;
  article: EntityLink | null;
  section: EntityLink | null;
  path: Breadcrumb[];
  tags: TagRef[];
}

export interface Suggestion {
  entity_type: 'article' | 'tag';
  id: Id;
  title: string;
}

export interface SearchPage extends Page<SearchHit> {
  suggestions?: Suggestion[];
}

export interface SessionState {
  csrf_token: string;
  user: { id: Id; username: string };
  principal?: { type: PrincipalType; display_name: string; scopes: string[] };
}

export interface MediaUploaded {
  id: Id;
  media_type: string;
  kind: string;
  width?: number;
  height?: number;
}
