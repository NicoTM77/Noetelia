import type { ChangeClass, Language } from '../db/database.ts';
import type { ValidationItem } from '../http/problem.ts';
import {
  DESCRIPTION_MAX,
  DOCUMENT_MAX,
  readDocumentMember,
  Reader,
  SECTION_SUMMARY_MAX,
  TITLE_MAX,
  type DocumentInput,
} from './input.ts';
import { CSL_MAX_BYTES, CSL_MAX_DEPTH, SOURCE_NOTES_MAX, SOURCE_TYPES } from './source-input.ts';

/**
 * Strict validation of the merge-patch and revert bodies of the revisioned writes against the
 * closed schemas `ArticleUpdate`, `SectionUpdate`, `SourceUpdate` and `RevertRequest` of
 * `spec/openapi/v1.yaml` (docs/API_SPECIFICATION.md §2 "Requests are strict", §14.3 "Change
 * class"): unknown members, wrong types and bounds are reported all at once with their JSON
 * Pointer; messages never echo the offending value.
 */

const LANGUAGES = ['de', 'en'] as const;
const CHANGE_CLASSES = ['editorial', 'refined', 'superseded'] as const;

export interface ChangeDeclaration {
  readonly changeClass: ChangeClass;
  readonly reason: string | null;
}

/**
 * `change_class` and `reason` of a write (D-051): `reason` is required for `refined` and
 * `superseded`. Returns `undefined` when the declaration is absent or invalid (the issue is
 * recorded); `classRequired: false` lets a patch without revisioned members omit the class.
 */
function readDeclaration(
  reader: Reader,
  record: Record<string, unknown>,
  classRequired: boolean,
): { declaration: ChangeDeclaration | undefined; ok: boolean } {
  let ok = true;
  const changeClass = Object.hasOwn(record, 'change_class')
    ? reader.oneOf(record['change_class'], '/change_class', CHANGE_CLASSES)
    : undefined;
  if (Object.hasOwn(record, 'change_class') && changeClass === undefined) ok = false;
  if (!Object.hasOwn(record, 'change_class') && classRequired) {
    reader.issue('/change_class', 'required', 'Missing required member.');
    ok = false;
  }
  let reason: string | null = null;
  if (Object.hasOwn(record, 'reason')) {
    const value = reader.string(record['reason'], '/reason', { min: 1, max: 500 });
    if (value === undefined) ok = false;
    else reason = value;
  }
  if (changeClass !== undefined && changeClass !== 'editorial' && ok && reason === null) {
    reader.issue(
      '/reason',
      'required',
      'A reason is required for the classes refined and superseded.',
    );
    ok = false;
  }
  return {
    declaration: changeClass === undefined ? undefined : { changeClass, reason },
    ok,
  };
}

export interface ArticleUpdateInput {
  readonly title: string | undefined;
  readonly description: string | undefined;
  readonly language: Language | undefined;
  readonly homeFolderId: string | undefined;
  readonly crossListingFolderIds: readonly string[] | undefined;
  readonly tagIds: readonly string[] | undefined;
  readonly document: DocumentInput | undefined;
  readonly declaration: ChangeDeclaration | undefined;
}

/** Validates an `ArticleUpdate` merge patch; the issues are appended to `issues`. */
export function readArticleUpdate(
  body: unknown,
  issues: ValidationItem[],
): ArticleUpdateInput | undefined {
  const reader = new Reader(issues);
  const record = reader.object(body, '');
  if (record === undefined) return undefined;
  const before = issues.length;
  reader.closed(record, '', [
    'title',
    'description',
    'language',
    'home_folder_id',
    'cross_listing_folder_ids',
    'tag_ids',
    'document',
    'change_class',
    'reason',
  ]);
  const has = (key: string): boolean => Object.hasOwn(record, key);
  if (Object.keys(record).length === 0) {
    reader.issue('', 'required', 'At least one member is required.');
  }

  const title = has('title')
    ? reader.string(record['title'], '/title', {
        min: 1,
        max: TITLE_MAX,
        plain: true,
        notBlank: true,
      })
    : undefined;
  const description = has('description')
    ? reader.string(record['description'], '/description', { max: DESCRIPTION_MAX, plain: true })
    : undefined;
  const language = has('language')
    ? reader.oneOf(record['language'], '/language', LANGUAGES)
    : undefined;
  const home = has('home_folder_id')
    ? reader.uuid(record['home_folder_id'], '/home_folder_id')
    : undefined;
  const cross = has('cross_listing_folder_ids')
    ? reader.uuidList(record['cross_listing_folder_ids'], '/cross_listing_folder_ids', 20)
    : undefined;
  const tags = has('tag_ids') ? reader.uuidList(record['tag_ids'], '/tag_ids', 50) : undefined;
  const document = readDocumentMember(reader, record);

  // The class is required when the patch changes a revisioned member (D-052); tags are audit-only.
  const revisioned = [
    'title',
    'description',
    'language',
    'home_folder_id',
    'cross_listing_folder_ids',
    'document',
  ].some(has);
  const { declaration } = readDeclaration(reader, record, revisioned);

  if (
    issues.length > before ||
    (has('title') && title === undefined) ||
    (has('description') && description === undefined) ||
    (has('language') && language === undefined) ||
    (has('home_folder_id') && home === undefined) ||
    (has('cross_listing_folder_ids') && cross === undefined) ||
    (has('tag_ids') && tags === undefined) ||
    (has('document') && document === undefined)
  ) {
    return undefined;
  }
  return {
    title,
    description,
    language,
    homeFolderId: home,
    crossListingFolderIds: cross,
    tagIds: tags,
    document,
    declaration,
  };
}

export interface SectionUpdateInput {
  readonly title: string | undefined;
  /** `undefined` keeps the summary, `null` clears it. */
  readonly summarySource: string | null | undefined;
  readonly bodySource: string | undefined;
  /** `undefined` keeps the language, `null` inherits the article's. */
  readonly language: Language | null | undefined;
  readonly articleId: string | undefined;
  readonly parentId: string | null | undefined;
  readonly position: number | undefined;
  readonly declaration: ChangeDeclaration;
}

/** Validates a `SectionUpdate` merge patch; the issues are appended to `issues`. */
export function readSectionUpdate(
  body: unknown,
  issues: ValidationItem[],
): SectionUpdateInput | undefined {
  const reader = new Reader(issues);
  const record = reader.object(body, '');
  if (record === undefined) return undefined;
  const before = issues.length;
  reader.closed(record, '', [
    'title',
    'summary_source',
    'body_source',
    'language',
    'article_id',
    'parent_id',
    'position',
    'change_class',
    'reason',
  ]);
  const has = (key: string): boolean => Object.hasOwn(record, key);

  const title = has('title')
    ? reader.string(record['title'], '/title', {
        min: 1,
        max: TITLE_MAX,
        plain: true,
        notBlank: true,
      })
    : undefined;
  let summary: string | null | undefined;
  if (has('summary_source')) {
    summary =
      record['summary_source'] === null
        ? null
        : reader.string(record['summary_source'], '/summary_source', { max: SECTION_SUMMARY_MAX });
  }
  const bodySource = has('body_source')
    ? reader.string(record['body_source'], '/body_source', { max: DOCUMENT_MAX })
    : undefined;
  let language: Language | null | undefined;
  if (has('language')) {
    language =
      record['language'] === null ? null : reader.oneOf(record['language'], '/language', LANGUAGES);
  }
  const articleId = has('article_id')
    ? reader.uuid(record['article_id'], '/article_id')
    : undefined;
  let parentId: string | null | undefined;
  if (has('parent_id')) {
    parentId = record['parent_id'] === null ? null : reader.uuid(record['parent_id'], '/parent_id');
  }
  let position: number | undefined;
  if (has('position')) {
    const value = record['position'];
    if (typeof value !== 'number' || !Number.isInteger(value)) {
      reader.issue('/position', 'invalid_type', 'Expected an integer.');
    } else if (value < 0 || value > 1_000_000) {
      reader.issue('/position', 'out_of_range', 'Value is out of range.');
    } else position = value;
  }
  const { declaration } = readDeclaration(reader, record, true);

  if (
    issues.length > before ||
    declaration === undefined ||
    (has('title') && title === undefined) ||
    (has('summary_source') && summary === undefined) ||
    (has('body_source') && bodySource === undefined) ||
    (has('language') && language === undefined) ||
    (has('article_id') && articleId === undefined) ||
    (has('parent_id') && parentId === undefined) ||
    (has('position') && position === undefined)
  ) {
    return undefined;
  }
  return {
    title,
    summarySource: summary,
    bodySource,
    language,
    articleId,
    parentId,
    position,
    declaration,
  };
}

/**
 * The `csl` member of a source update is a merge patch (RFC 7396) of the stored CSL-JSON: it is
 * an object whose members may be `null` (delete). It is bounded here, before it is merged;
 * the merged result is validated as CSL when the stored value is known (`applyCslPatch`).
 */
function readCslPatch(value: unknown, issues: ValidationItem[]): object | undefined {
  const fail = (code: string, message: string): void => {
    issues.push({ location: 'body', path: '/csl', code, message });
  };
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    fail('invalid_type', 'Expected a JSON object.');
    return undefined;
  }
  // Depth first: the merge and the size check recurse, so a hostile nesting must be refused
  // before either runs.
  const deep = (node: unknown, depth: number): boolean => {
    if (typeof node !== 'object' || node === null) return false;
    if (depth > CSL_MAX_DEPTH) return true;
    return Object.values(node).some((child) => deep(child, depth + 1));
  };
  if (deep(value, 0)) {
    fail('too_deep', 'The CSL data is nested too deeply.');
    return undefined;
  }
  if (Buffer.byteLength(JSON.stringify(value), 'utf8') > CSL_MAX_BYTES) {
    fail('too_long', 'The CSL data is too large.');
    return undefined;
  }
  return value;
}

export interface SourceUpdateInput {
  readonly type: string | undefined;
  /** The merge patch of the stored CSL-JSON (RFC 7396); `undefined` keeps it. */
  readonly csl: object | undefined;
  readonly notes: string | null | undefined;
  readonly privateCopyMediaId: string | null | undefined;
  readonly tagIds: readonly string[] | undefined;
  readonly declaration: ChangeDeclaration;
}

/** Validates a `SourceUpdate` merge patch; the issues are appended to `issues`. */
export function readSourceUpdate(
  body: unknown,
  issues: ValidationItem[],
): SourceUpdateInput | undefined {
  const reader = new Reader(issues);
  const record = reader.object(body, '');
  if (record === undefined) return undefined;
  const before = issues.length;
  reader.closed(record, '', [
    'type',
    'csl',
    'notes',
    'private_copy_media_id',
    'tag_ids',
    'change_class',
    'reason',
  ]);
  const has = (key: string): boolean => Object.hasOwn(record, key);

  const type = has('type') ? reader.oneOf(record['type'], '/type', SOURCE_TYPES) : undefined;
  const csl = has('csl') ? readCslPatch(record['csl'], issues) : undefined;
  let notes: string | null | undefined;
  if (has('notes')) {
    notes =
      record['notes'] === null
        ? null
        : reader.string(record['notes'], '/notes', { max: SOURCE_NOTES_MAX });
  }
  let media: string | null | undefined;
  if (has('private_copy_media_id')) {
    media =
      record['private_copy_media_id'] === null
        ? null
        : reader.uuid(record['private_copy_media_id'], '/private_copy_media_id');
  }
  const tags = has('tag_ids') ? reader.uuidList(record['tag_ids'], '/tag_ids', 50) : undefined;
  const { declaration } = readDeclaration(reader, record, true);

  if (
    issues.length > before ||
    declaration === undefined ||
    (has('type') && type === undefined) ||
    (has('csl') && csl === undefined) ||
    (has('notes') && notes === undefined) ||
    (has('private_copy_media_id') && media === undefined) ||
    (has('tag_ids') && tags === undefined)
  ) {
    return undefined;
  }
  return {
    type,
    csl,
    notes,
    privateCopyMediaId: media,
    tagIds: tags,
    declaration,
  };
}

/** Validates a `RevertRequest`; the issues are appended to `issues`. */
export function readRevertRequest(
  body: unknown,
  issues: ValidationItem[],
): ChangeDeclaration | undefined {
  const reader = new Reader(issues);
  const record = reader.object(body, '');
  if (record === undefined) return undefined;
  const before = issues.length;
  reader.closed(record, '', ['change_class', 'reason']);
  const { declaration } = readDeclaration(reader, record, true);
  return issues.length > before ? undefined : declaration;
}
