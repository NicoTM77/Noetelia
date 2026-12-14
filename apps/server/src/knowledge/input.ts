import type { ChangeClass, Language } from '../db/database.ts';
import type { ValidationItem } from '../http/problem.ts';

/**
 * Strict validation of the request bodies of `article.create` and `section.create` against the
 * closed schemas `ArticleCreate`, `DocumentInput` and `SectionCreate` of `spec/openapi/v1.yaml`
 * (docs/API_SPECIFICATION.md §2 "Requests are strict"): unknown members, wrong types and bounds
 * are all reported at once with their JSON Pointer; messages never echo the offending value.
 */

const UUID_V7 = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;
const CONTROL = /\p{Cc}/u;
const LANGUAGES = ['de', 'en'] as const;
const CHANGE_CLASSES = ['editorial', 'refined', 'superseded'] as const;

export function pointer(...segments: (string | number)[]): string {
  return segments
    .map((segment) => `/${String(segment).replaceAll('~', '~0').replaceAll('/', '~1')}`)
    .join('');
}

export function codePoints(text: string): number {
  return Array.from(text).length;
}

export class Reader {
  readonly issues: ValidationItem[];

  constructor(issues: ValidationItem[]) {
    this.issues = issues;
  }

  issue(path: string, code: string, message: string): void {
    this.issues.push({ location: 'body', path, code, message });
  }

  object(value: unknown, path: string): Record<string, unknown> | undefined {
    if (typeof value !== 'object' || value === null || Array.isArray(value)) {
      this.issue(path, 'invalid_type', 'Expected a JSON object.');
      return undefined;
    }
    return value as Record<string, unknown>;
  }

  closed(record: Record<string, unknown>, path: string, allowed: readonly string[]): void {
    for (const key of Object.keys(record)) {
      if (!allowed.includes(key))
        this.issue(`${path}${pointer(key)}`, 'unknown_field', 'Unknown member.');
    }
  }

  /** A string with bounds in code points; `text` additionally refuses control characters. */
  string(
    value: unknown,
    path: string,
    bounds: { min?: number; max: number; plain?: boolean; notBlank?: boolean },
  ): string | undefined {
    if (typeof value !== 'string') {
      this.issue(path, 'invalid_type', 'Expected a string.');
      return undefined;
    }
    if (!value.isWellFormed()) {
      this.issue(path, 'invalid_format', 'Not a valid Unicode string.');
      return undefined;
    }
    const length = codePoints(value);
    if (length < (bounds.min ?? 0) || (bounds.notBlank === true && value.trim() === '')) {
      this.issue(path, 'too_short', 'The text is too short.');
      return undefined;
    }
    if (length > bounds.max) {
      this.issue(path, 'too_long', `Must have at most ${String(bounds.max)} characters.`);
      return undefined;
    }
    if (bounds.plain === true && CONTROL.test(value)) {
      this.issue(path, 'invalid_format', 'Control characters are not allowed.');
      return undefined;
    }
    return value;
  }

  uuid(value: unknown, path: string): string | undefined {
    if (typeof value !== 'string') {
      this.issue(path, 'invalid_type', 'Expected a string.');
      return undefined;
    }
    if (!UUID_V7.test(value)) {
      this.issue(path, 'invalid_format', 'Not a lowercase UUIDv7.');
      return undefined;
    }
    return value;
  }

  uuidList(value: unknown, path: string, max: number): string[] | undefined {
    if (!Array.isArray(value)) {
      this.issue(path, 'invalid_type', 'Expected an array.');
      return undefined;
    }
    if (value.length > max) {
      this.issue(path, 'too_many_items', `At most ${String(max)} items.`);
      return undefined;
    }
    const out: string[] = [];
    value.forEach((entry: unknown, index) => {
      const id = this.uuid(entry, `${path}${pointer(index)}`);
      if (id !== undefined) out.push(id);
    });
    const ok = out.length === value.length;
    if (ok && new Set(out).size !== out.length) {
      this.issue(path, 'invalid_format', 'Items must be unique.');
      return undefined;
    }
    return ok ? out : undefined;
  }

  oneOf<T extends string>(value: unknown, path: string, allowed: readonly T[]): T | undefined {
    if (typeof value !== 'string') {
      this.issue(path, 'invalid_type', 'Expected a string.');
      return undefined;
    }
    const found = allowed.find((candidate) => candidate === value);
    if (found === undefined) this.issue(path, 'not_one_of', 'Not one of the allowed values.');
    return found;
  }

  required(record: Record<string, unknown>, base: string, key: string): boolean {
    if (Object.hasOwn(record, key)) return true;
    this.issue(`${base}${pointer(key)}`, 'required', 'Missing required member.');
    return false;
  }
}

export interface DocumentInput {
  readonly source: string;
  /** One entry per heading: an existing section ID or `null` for a new section. */
  readonly sectionIds: readonly (string | null)[] | undefined;
}

export interface ArticleCreateInput {
  readonly title: string;
  readonly description: string;
  readonly language: Language;
  readonly homeFolderId: string;
  readonly crossListingFolderIds: readonly string[];
  readonly tagIds: readonly string[];
  readonly document: DocumentInput | undefined;
}

export const TITLE_MAX = 200;
export const DESCRIPTION_MAX = 500;
export const DOCUMENT_MAX = 1_048_576;
export const SECTION_SUMMARY_MAX = 4000;

/** The `document` member (`DocumentInput`) of an article write, if present and valid. */
export function readDocumentMember(
  reader: Reader,
  record: Record<string, unknown>,
): DocumentInput | undefined {
  if (!Object.hasOwn(record, 'document')) return undefined;
  const raw = reader.object(record['document'], '/document');
  if (raw === undefined) return undefined;
  reader.closed(raw, '/document', ['source', 'section_ids']);
  const ok = reader.required(raw, '/document', 'source');
  const source = ok
    ? reader.string(raw['source'], '/document/source', { max: DOCUMENT_MAX })
    : undefined;
  let sectionIds: (string | null)[] | undefined;
  if (Object.hasOwn(raw, 'section_ids')) {
    const list = raw['section_ids'];
    if (!Array.isArray(list)) {
      reader.issue('/document/section_ids', 'invalid_type', 'Expected an array.');
    } else if (list.length > 500) {
      reader.issue('/document/section_ids', 'too_many_items', 'At most 500 items.');
    } else {
      sectionIds = [];
      list.forEach((entry: unknown, index) => {
        if (entry === null) sectionIds?.push(null);
        else sectionIds?.push(reader.uuid(entry, `/document/section_ids${pointer(index)}`) ?? null);
      });
    }
  }
  return source === undefined ? undefined : { source, sectionIds };
}

/** Validates an `ArticleCreate` body; the issues are appended to `issues`. */
export function readArticleCreate(
  body: unknown,
  issues: ValidationItem[],
): ArticleCreateInput | undefined {
  const reader = new Reader(issues);
  const record = reader.object(body, '');
  if (record === undefined) return undefined;
  reader.closed(record, '', [
    'title',
    'description',
    'language',
    'home_folder_id',
    'cross_listing_folder_ids',
    'tag_ids',
    'document',
  ]);
  const required = ['title', 'language', 'home_folder_id'].map((key) =>
    reader.required(record, '', key),
  );

  const title = Object.hasOwn(record, 'title')
    ? reader.string(record['title'], '/title', {
        min: 1,
        max: TITLE_MAX,
        plain: true,
        notBlank: true,
      })
    : undefined;
  const description = Object.hasOwn(record, 'description')
    ? reader.string(record['description'], '/description', { max: DESCRIPTION_MAX, plain: true })
    : '';
  const language = Object.hasOwn(record, 'language')
    ? reader.oneOf(record['language'], '/language', LANGUAGES)
    : undefined;
  const home = Object.hasOwn(record, 'home_folder_id')
    ? reader.uuid(record['home_folder_id'], '/home_folder_id')
    : undefined;
  const cross = Object.hasOwn(record, 'cross_listing_folder_ids')
    ? reader.uuidList(record['cross_listing_folder_ids'], '/cross_listing_folder_ids', 20)
    : [];
  const tags = Object.hasOwn(record, 'tag_ids')
    ? reader.uuidList(record['tag_ids'], '/tag_ids', 50)
    : [];

  const document = readDocumentMember(reader, record);

  if (
    required.includes(false) ||
    title === undefined ||
    description === undefined ||
    language === undefined ||
    home === undefined ||
    cross === undefined ||
    tags === undefined ||
    (Object.hasOwn(record, 'document') && document === undefined)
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
  };
}

export interface SectionCreateInput {
  readonly parentId: string | null;
  readonly position: number | undefined;
  readonly title: string;
  readonly summarySource: string | null;
  readonly bodySource: string;
  readonly language: Language | null;
  readonly changeClass: ChangeClass;
  readonly reason: string | null;
}

/** Validates a `SectionCreate` body, including the change-class rules of D-051. */
export function readSectionCreate(
  body: unknown,
  issues: ValidationItem[],
): SectionCreateInput | undefined {
  const reader = new Reader(issues);
  const record = reader.object(body, '');
  if (record === undefined) return undefined;
  reader.closed(record, '', [
    'parent_id',
    'position',
    'title',
    'summary_source',
    'body_source',
    'language',
    'change_class',
    'reason',
  ]);
  const present = ['title', 'body_source', 'change_class'].map((key) =>
    reader.required(record, '', key),
  );

  let parentId: string | null = null;
  let parentOk = true;
  if (Object.hasOwn(record, 'parent_id') && record['parent_id'] !== null) {
    const id = reader.uuid(record['parent_id'], '/parent_id');
    if (id === undefined) parentOk = false;
    else parentId = id;
  }
  let position: number | undefined;
  let positionOk = true;
  if (Object.hasOwn(record, 'position')) {
    const value = record['position'];
    if (typeof value !== 'number' || !Number.isInteger(value)) {
      reader.issue('/position', 'invalid_type', 'Expected an integer.');
      positionOk = false;
    } else if (value < 0 || value > 1_000_000) {
      reader.issue('/position', 'out_of_range', 'Value is out of range.');
      positionOk = false;
    } else position = value;
  }
  const title = Object.hasOwn(record, 'title')
    ? reader.string(record['title'], '/title', {
        min: 1,
        max: TITLE_MAX,
        plain: true,
        notBlank: true,
      })
    : undefined;
  let summarySource: string | null = null;
  let summaryOk = true;
  if (Object.hasOwn(record, 'summary_source') && record['summary_source'] !== null) {
    const value = reader.string(record['summary_source'], '/summary_source', {
      max: SECTION_SUMMARY_MAX,
    });
    if (value === undefined) summaryOk = false;
    else summarySource = value;
  }
  const bodySource = Object.hasOwn(record, 'body_source')
    ? reader.string(record['body_source'], '/body_source', { max: DOCUMENT_MAX })
    : undefined;
  let language: Language | null = null;
  let languageOk = true;
  if (Object.hasOwn(record, 'language') && record['language'] !== null) {
    const value = reader.oneOf(record['language'], '/language', LANGUAGES);
    if (value === undefined) languageOk = false;
    else language = value;
  }
  const changeClass = Object.hasOwn(record, 'change_class')
    ? reader.oneOf(record['change_class'], '/change_class', CHANGE_CLASSES)
    : undefined;
  let reason: string | null = null;
  let reasonOk = true;
  if (Object.hasOwn(record, 'reason')) {
    const value = reader.string(record['reason'], '/reason', { min: 1, max: 500 });
    if (value === undefined) reasonOk = false;
    else reason = value;
  }

  if (changeClass === 'superseded') {
    // A new section supersedes nothing (D-051; API_SPECIFICATION.md §14.3 "Change class").
    reader.issue(
      '/change_class',
      'change_class_not_applicable',
      'A new section supersedes nothing: use editorial or refined.',
    );
  } else if (changeClass === 'refined' && reasonOk && reason === null) {
    reader.issue('/reason', 'required', 'A reason is required for the class refined.');
  }

  if (
    present.includes(false) ||
    !parentOk ||
    !positionOk ||
    !summaryOk ||
    !languageOk ||
    !reasonOk ||
    title === undefined ||
    bodySource === undefined ||
    changeClass === undefined ||
    changeClass === 'superseded' ||
    (changeClass === 'refined' && reason === null)
  ) {
    return undefined;
  }
  return { parentId, position, title, summarySource, bodySource, language, changeClass, reason };
}
