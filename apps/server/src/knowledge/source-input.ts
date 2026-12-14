import type { ValidationItem } from '../http/problem.ts';
import { codePoints, pointer, Reader } from './input.ts';

/**
 * Strict validation of a source request (`SourceCreate` of `spec/openapi/v1.yaml`) and of its
 * CSL-JSON (D-015; docs/SOURCE_PROVENANCE.md §2). The server stores what the owner or an agent
 * supplies and derives `title`, `authors`, `year`, `url` and `language` from it; it never resolves a
 * DOI or a URL (no outbound fetch, CON-001; SECURITY.md outbound profile).
 *
 * The exact CSL validation profile is not pinned in `spec/schemas/` yet
 * (SOURCE_PROVENANCE.md, open points), so this module applies a deliberately small, documented
 * profile and keeps every other CSL variable as supplied: `title` is required; the fields the
 * derived columns need (`author`, `issued`, `URL`, `language`) must have their CSL shape; the whole
 * object is bounded in size, depth and node count; a `URL` must be an absolute `http` or `https`
 * URL without credentials, because a stored `javascript:` or `data:` URL would reach a link
 * somewhere later.
 */

/** The source types of v0.2.0 (FR-SRC-001, `SourceType` in v1.yaml). */
export const SOURCE_TYPES = [
  'web_page',
  'online_video',
  'scientific_paper',
  'book',
  'technical_documentation',
] as const;
export type SourceType = (typeof SOURCE_TYPES)[number];

export const CSL_MAX_BYTES = 65_536;
export const CSL_MAX_DEPTH = 8;
export const CSL_MAX_NODES = 2_000;
export const CSL_STRING_MAX = 10_000;
export const CSL_NAME_MAX = 200;
export const CSL_AUTHORS_MAX = 100;
export const SOURCE_TITLE_MAX = 500;
export const SOURCE_URL_MAX = 2_048;
export const SOURCE_NOTES_MAX = 4_000;
export const SOURCE_LANGUAGE_MAX = 35;

/** C0 and C1 controls other than TAB and LF. */
// eslint-disable-next-line no-control-regex -- matches the control characters that are refused
const CONTROL = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/u;
const LANGUAGE = /^[A-Za-z][A-Za-z0-9-]{0,34}$/u;

export interface DerivedSource {
  readonly title: string;
  readonly authors: readonly string[];
  readonly year: number | null;
  readonly url: string | null;
  readonly language: string | null;
}

class CslChecker {
  readonly issues: ValidationItem[];
  private nodes = 0;

  constructor(issues: ValidationItem[]) {
    this.issues = issues;
  }

  issue(path: string, code: string, message: string): void {
    this.issues.push({ location: 'body', path, code, message });
  }

  /** Size, depth, node count and string hygiene of the whole value. */
  bounds(value: unknown, path: string, depth: number): boolean {
    this.nodes += 1;
    if (this.nodes > CSL_MAX_NODES) {
      this.issue(path, 'too_long', 'The CSL data has too many members.');
      return false;
    }
    if (typeof value === 'string') {
      if (!value.isWellFormed() || CONTROL.test(value)) {
        this.issue(path, 'invalid_format', 'Control characters are not allowed.');
        return false;
      }
      if (codePoints(value) > CSL_STRING_MAX) {
        this.issue(path, 'too_long', 'The text is too long.');
        return false;
      }
      return true;
    }
    if (typeof value === 'number') {
      if (!Number.isFinite(value)) {
        this.issue(path, 'invalid_format', 'Not a finite number.');
        return false;
      }
      return true;
    }
    if (typeof value === 'boolean' || value === null) return true;
    if (depth >= CSL_MAX_DEPTH) {
      this.issue(path, 'too_deep', 'The CSL data is nested too deeply.');
      return false;
    }
    if (Array.isArray(value)) {
      let ok = true;
      value.forEach((entry: unknown, index) => {
        ok = this.bounds(entry, `${path}${pointer(index)}`, depth + 1) && ok;
      });
      return ok;
    }
    if (typeof value === 'object') {
      let ok = true;
      for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
        if (key.length > 100 || key === '' || CONTROL.test(key) || !key.isWellFormed()) {
          this.issue(path, 'invalid_format', 'A member name is not valid.');
          return false;
        }
        ok = this.bounds(entry, `${path}${pointer(key)}`, depth + 1) && ok;
      }
      return ok;
    }
    this.issue(path, 'invalid_type', 'Not a JSON value.');
    return false;
  }

  text(
    value: unknown,
    path: string,
    max: number,
    options: { plain?: boolean } = {},
  ): string | undefined {
    if (typeof value !== 'string') {
      this.issue(path, 'invalid_type', 'Expected a string.');
      return undefined;
    }
    const trimmed = value.trim();
    if (trimmed === '') {
      this.issue(path, 'too_short', 'The text is empty.');
      return undefined;
    }
    if (codePoints(trimmed) > max) {
      this.issue(path, 'too_long', `Must have at most ${String(max)} characters.`);
      return undefined;
    }
    if (options.plain === true && /[\r\n\t]/u.test(trimmed)) {
      this.issue(path, 'invalid_format', 'Line breaks and tabs are not allowed.');
      return undefined;
    }
    return trimmed;
  }

  names(value: unknown, path: string): string[] | undefined {
    if (!Array.isArray(value)) {
      this.issue(path, 'invalid_type', 'Expected an array of names.');
      return undefined;
    }
    if (value.length > CSL_AUTHORS_MAX) {
      this.issue(path, 'too_many_items', `At most ${String(CSL_AUTHORS_MAX)} names.`);
      return undefined;
    }
    const out: string[] = [];
    const before = this.issues.length;
    value.forEach((entry: unknown, index) => {
      const at = `${path}${pointer(index)}`;
      if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) {
        this.issue(at, 'invalid_type', 'Expected a name object.');
        return;
      }
      const name = entry as Record<string, unknown>;
      const atEntry = this.issues.length;
      const part = (key: 'literal' | 'given' | 'family'): string | undefined =>
        Object.hasOwn(name, key)
          ? this.text(name[key], `${at}${pointer(key)}`, CSL_NAME_MAX, { plain: true })
          : undefined;
      const literal = part('literal');
      const given = part('given');
      const family = part('family');
      const display = literal ?? [given, family].filter((text) => text !== undefined).join(' ');
      if (display === '' && this.issues.length === atEntry) {
        this.issue(at, 'required', 'A name needs a literal, a given or a family name.');
        return;
      }
      // `SourceSummary.authors[]` is bounded to CSL_NAME_MAX characters; "given family" can
      // exceed it although each part is within it, so the derived name is bounded too.
      if (this.issues.length === atEntry && codePoints(display) > CSL_NAME_MAX) {
        this.issue(
          at,
          'too_long',
          `The name "given family" must have at most ${String(CSL_NAME_MAX)} characters.`,
        );
        return;
      }
      out.push(display);
    });
    return this.issues.length === before ? out : undefined;
  }

  year(value: unknown, path: string): { ok: boolean; year: number | null } {
    if (typeof value !== 'object' || value === null || Array.isArray(value)) {
      this.issue(path, 'invalid_type', 'Expected a CSL date object.');
      return { ok: false, year: null };
    }
    const date = value as Record<string, unknown>;
    let year: number | null = null;
    const before = this.issues.length;
    if (Object.hasOwn(date, 'date-parts')) {
      const parts = date['date-parts'];
      const at = `${path}/date-parts`;
      if (!Array.isArray(parts) || parts.length < 1 || parts.length > 2) {
        this.issue(at, 'invalid_type', 'Expected one or two date-part arrays.');
        return { ok: false, year: null };
      }
      parts.forEach((entry: unknown, index) => {
        const here = `${at}${pointer(index)}`;
        const ranges = [
          [0, 9999],
          [1, 12],
          [1, 31],
        ] as const;
        if (!Array.isArray(entry) || entry.length < 1 || entry.length > 3) {
          this.issue(here, 'invalid_type', 'Expected year, month and day numbers.');
          return;
        }
        entry.forEach((part: unknown, position) => {
          const range = ranges[position];
          // CSL tolerates numeric strings; this profile keeps to integers.
          if (
            typeof part !== 'number' ||
            !Number.isInteger(part) ||
            range === undefined ||
            part < range[0] ||
            part > range[1]
          ) {
            this.issue(`${here}${pointer(position)}`, 'out_of_range', 'Not a valid date part.');
          }
        });
      });
      if (this.issues.length === before) {
        const first = (parts[0] as number[])[0];
        year = first ?? null;
      }
    }
    for (const key of ['raw', 'literal'] as const) {
      if (!Object.hasOwn(date, key)) continue;
      if (typeof date[key] !== 'string') {
        this.issue(`${path}${pointer(key)}`, 'invalid_type', 'Expected a string.');
      } else if (year === null) {
        const match = /^\s*(\d{4})(?!\d)/u.exec(date[key]);
        if (match?.[1] !== undefined) year = Number(match[1]);
      }
    }
    return { ok: this.issues.length === before, year };
  }

  url(value: unknown, path: string): string | undefined {
    const text = this.text(value, path, SOURCE_URL_MAX, { plain: true });
    if (text === undefined) return undefined;
    let parsed: URL;
    try {
      parsed = new URL(text);
    } catch {
      this.issue(path, 'invalid_format', 'Not an absolute URL.');
      return undefined;
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      this.issue(path, 'invalid_format', 'Only http and https URLs are accepted.');
      return undefined;
    }
    if (parsed.username !== '' || parsed.password !== '') {
      this.issue(path, 'invalid_format', 'A URL must not carry credentials.');
      return undefined;
    }
    return text;
  }
}

/**
 * Validates the CSL-JSON of a source and derives the relational columns; every problem is added to
 * `issues` (JSON Pointers below `path`, which names the member in the request).
 */
export function checkCsl(
  value: unknown,
  path: string,
  issues: ValidationItem[],
): DerivedSource | undefined {
  const checker = new CslChecker(issues);
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    checker.issue(path, 'invalid_type', 'Expected a JSON object.');
    return undefined;
  }
  const record = value as Record<string, unknown>;
  if (Buffer.byteLength(JSON.stringify(record), 'utf8') > CSL_MAX_BYTES) {
    checker.issue(path, 'too_long', 'The CSL data is too large.');
    return undefined;
  }
  if (!checker.bounds(record, path, 0)) return undefined;

  const before = issues.length;
  let title: string | undefined;
  if (!Object.hasOwn(record, 'title')) {
    checker.issue(`${path}/title`, 'required', 'Missing required member.');
  } else {
    title = checker.text(record['title'], `${path}/title`, SOURCE_TITLE_MAX, { plain: true });
  }
  const authors = Object.hasOwn(record, 'author')
    ? checker.names(record['author'], `${path}/author`)
    : [];
  const issued = Object.hasOwn(record, 'issued')
    ? checker.year(record['issued'], `${path}/issued`)
    : { ok: true, year: null };
  const url = Object.hasOwn(record, 'URL') ? checker.url(record['URL'], `${path}/URL`) : null;
  let language: string | null = null;
  if (Object.hasOwn(record, 'language')) {
    const raw = checker.text(record['language'], `${path}/language`, SOURCE_LANGUAGE_MAX, {
      plain: true,
    });
    if (raw !== undefined) {
      if (LANGUAGE.test(raw)) language = raw;
      else checker.issue(`${path}/language`, 'invalid_format', 'Not a language tag.');
    }
  }
  for (const key of ['DOI', 'ISBN', 'ISSN', 'PMID', 'PMCID', 'arxiv', 'publisher']) {
    if (Object.hasOwn(record, key)) {
      checker.text(record[key], `${path}${pointer(key)}`, CSL_NAME_MAX * 2, { plain: true });
    }
  }
  if (
    issues.length > before ||
    title === undefined ||
    authors === undefined ||
    !issued.ok ||
    url === undefined
  ) {
    return undefined;
  }
  return { title, authors, year: issued.year, url, language };
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * RFC 7396 merge patch of two CSL-JSON values: a member of the patch replaces the stored one, an
 * object member merges into the stored object member (a stored non-object is replaced by the
 * patch with its `null` members dropped), `null` deletes the member and an array replaces the
 * stored one whole. The result is built from entries, so a member named `__proto__` stays plain
 * data and never reaches a prototype.
 */
export function mergeCslPatch(stored: unknown, patch: unknown): unknown {
  if (!isPlainObject(patch)) return patch;
  const target = isPlainObject(stored) ? stored : {};
  const entries = new Map<string, unknown>(Object.entries(target));
  for (const [key, value] of Object.entries(patch)) {
    if (value === null) entries.delete(key);
    else entries.set(key, mergeCslPatch(entries.get(key), value));
  }
  return Object.fromEntries(entries);
}

/**
 * Applies the `csl` merge patch of a source update to the stored CSL and validates the merged
 * result like a created source (`checkCsl`): the patch is not valid CSL on its own (a patch needs
 * no `title`), only the resulting object is.
 */
export function applyCslPatch(
  stored: unknown,
  patch: object,
  issues: ValidationItem[],
): { csl: object; derived: DerivedSource } | undefined {
  const merged = mergeCslPatch(stored, patch);
  const derived = checkCsl(merged, '/csl', issues);
  return derived === undefined ? undefined : { csl: merged as object, derived };
}

export interface SourceCreateInput {
  readonly type: SourceType;
  readonly csl: object;
  readonly derived: DerivedSource;
  readonly notes: string | null;
  readonly privateCopyMediaId: string | null;
  readonly tagIds: readonly string[];
}

/** Validates a `SourceCreate` body; the issues are appended to `issues`. */
export function readSourceCreate(
  body: unknown,
  issues: ValidationItem[],
): SourceCreateInput | undefined {
  const reader = new Reader(issues);
  const record = reader.object(body, '');
  if (record === undefined) return undefined;
  reader.closed(record, '', ['type', 'csl', 'notes', 'private_copy_media_id', 'tag_ids']);
  const present = ['type', 'csl'].map((key) => reader.required(record, '', key));

  const type = Object.hasOwn(record, 'type')
    ? reader.oneOf(record['type'], '/type', SOURCE_TYPES)
    : undefined;
  const derived = Object.hasOwn(record, 'csl')
    ? checkCsl(record['csl'], '/csl', issues)
    : undefined;

  let notes: string | null = null;
  let notesOk = true;
  if (Object.hasOwn(record, 'notes') && record['notes'] !== null) {
    const value = reader.string(record['notes'], '/notes', { max: SOURCE_NOTES_MAX });
    if (value === undefined) notesOk = false;
    else notes = value;
  }
  let media: string | null = null;
  let mediaOk = true;
  if (Object.hasOwn(record, 'private_copy_media_id') && record['private_copy_media_id'] !== null) {
    const id = reader.uuid(record['private_copy_media_id'], '/private_copy_media_id');
    if (id === undefined) mediaOk = false;
    else media = id;
  }
  const tags = Object.hasOwn(record, 'tag_ids')
    ? reader.uuidList(record['tag_ids'], '/tag_ids', 50)
    : [];

  if (
    present.includes(false) ||
    type === undefined ||
    derived === undefined ||
    !notesOk ||
    !mediaOk ||
    tags === undefined
  ) {
    return undefined;
  }
  return {
    type,
    csl: record['csl'] as object,
    derived,
    notes,
    privateCopyMediaId: media,
    tagIds: tags,
  };
}
