// Source records as the UI edits them: the form fields on one side, the CSL-JSON of the REST
// contract on the other (docs/SOURCE_PROVENANCE.md §2; the server validates and derives title,
// authors, year and URL, and never fetches a URL or DOI).
import type { Source, SourceSummary, SourceType } from './types.ts';

export const SOURCE_TYPES: readonly { value: SourceType; label: string; csl: string }[] = [
  { value: 'web_page', label: 'Web page', csl: 'webpage' },
  { value: 'scientific_paper', label: 'Scientific paper', csl: 'article-journal' },
  { value: 'book', label: 'Book', csl: 'book' },
  { value: 'technical_documentation', label: 'Technical documentation', csl: 'report' },
  { value: 'online_video', label: 'Online video', csl: 'motion_picture' },
];

export function sourceTypeLabel(type: string): string {
  return SOURCE_TYPES.find((t) => t.value === type)?.label ?? type.replace(/_/g, ' ');
}

/** What the form edits. Empty strings mean "not given". */
export interface SourceValues {
  type: SourceType;
  title: string;
  /** One author per line. */
  authors: string;
  year: string;
  url: string;
  doi: string;
  notes: string;
}

export const EMPTY_SOURCE_VALUES: SourceValues = {
  type: 'web_page',
  title: '',
  authors: '',
  year: '',
  url: '',
  doi: '',
  notes: '',
};

interface CslName {
  literal?: unknown;
  given?: unknown;
  family?: unknown;
}

/** The display name the server derives for an author (`literal`, else `given family`). */
export function authorNames(csl: Record<string, unknown>): string[] {
  const list = csl['author'];
  if (!Array.isArray(list)) return [];
  return (list as CslName[]).map((name) => {
    if (typeof name.literal === 'string') return name.literal;
    return [name.given, name.family].filter((p): p is string => typeof p === 'string').join(' ');
  });
}

function text(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

export function valuesFromSource(source: Source): SourceValues {
  const csl = source.csl;
  const type = SOURCE_TYPES.some((t) => t.value === source.type)
    ? (source.type as SourceType)
    : 'web_page';
  return {
    type,
    title: text(csl['title']) || source.title,
    authors: authorNames(csl).join('\n'),
    year: source.year === null ? '' : String(source.year),
    url: text(csl['URL']),
    doi: text(csl['DOI']),
    notes: source.notes ?? '',
  };
}

export function parseAuthors(value: string): string[] {
  return value
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '');
}

export type SourceFieldErrors = Partial<Record<keyof SourceValues, string>>;

/** The checks a person can fix before sending; the server stays authoritative. */
export function checkValues(values: SourceValues): SourceFieldErrors {
  const errors: SourceFieldErrors = {};
  if (values.title.trim() === '') errors.title = 'Enter a title.';
  const year = values.year.trim();
  if (year !== '' && !/^\d{1,4}$/u.test(year))
    errors.year = 'Enter a year with up to four digits, for example 2021.';
  const url = values.url.trim();
  if (url !== '') {
    try {
      const parsed = new URL(url);
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        errors.url = 'Use a web address that starts with http:// or https://.';
      }
    } catch {
      errors.url = 'Enter a full web address, for example https://example.org/page.';
    }
  }
  return errors;
}

/** The whole CSL-JSON of a new source. */
export function cslFromValues(values: SourceValues): Record<string, unknown> {
  const authors = parseAuthors(values.authors);
  const year = values.year.trim();
  const url = values.url.trim();
  const doi = values.doi.trim();
  return {
    type: SOURCE_TYPES.find((t) => t.value === values.type)?.csl ?? 'webpage',
    title: values.title.trim(),
    ...(authors.length === 0 ? {} : { author: authors.map((literal) => ({ literal })) }),
    ...(year === '' ? {} : { issued: { 'date-parts': [[Number(year)]] } }),
    ...(url === '' ? {} : { URL: url }),
    ...(doi === '' ? {} : { DOI: doi }),
  };
}

/**
 * The `csl` merge patch (RFC 7396) of an edit: only members whose value changed, `null` to remove
 * one. Members the form does not know (container title, publisher, ISBN…) are never touched, and
 * an author list that was not edited is not rewritten, so `given`/`family` names stay as stored.
 */
export function cslPatch(before: SourceValues, after: SourceValues): Record<string, unknown> {
  const patch: Record<string, unknown> = {};
  if (after.title.trim() !== before.title.trim()) patch['title'] = after.title.trim();
  if (parseAuthors(after.authors).join('\n') !== parseAuthors(before.authors).join('\n')) {
    const authors = parseAuthors(after.authors);
    patch['author'] = authors.length === 0 ? null : authors.map((literal) => ({ literal }));
  }
  if (after.year.trim() !== before.year.trim()) {
    patch['issued'] =
      after.year.trim() === '' ? null : { 'date-parts': [[Number(after.year.trim())]] };
  }
  if (after.url.trim() !== before.url.trim())
    patch['URL'] = after.url.trim() === '' ? null : after.url.trim();
  if (after.doi.trim() !== before.doi.trim())
    patch['DOI'] = after.doi.trim() === '' ? null : after.doi.trim();
  const type = SOURCE_TYPES.find((t) => t.value === after.type)?.csl;
  if (after.type !== before.type && type !== undefined) patch['type'] = type;
  return patch;
}

/** A short citation-style label: `Author et al. (2021)`, else the title. */
export function sourceLabel(source: Pick<SourceSummary, 'title' | 'authors' | 'year'>): string {
  const first = source.authors[0];
  const who =
    first === undefined ? source.title : `${first}${source.authors.length > 1 ? ' et al.' : ''}`;
  return `${who}${source.year === null ? '' : ` (${String(source.year)})`}`;
}

export function doiUrl(doi: string): string | null {
  const bare = doi.trim().replace(/^(?:https?:\/\/(?:dx\.)?doi\.org\/|doi:)/iu, '');
  return /^10\.\d{4,9}\/\S+$/u.test(bare) ? `https://doi.org/${bare}` : null;
}
