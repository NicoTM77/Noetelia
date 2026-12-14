/**
 * The query syntax of `search.query` (docs/API_SPECIFICATION.md §6, §14.3; D-043): web-search
 * syntax with phrases in double quotes, `-exclusion` and `OR`. PostgreSQL's
 * `websearch_to_tsquery` understands the same syntax but never rejects anything, and it cannot be
 * told that an exclusion must hold in every language form of the text. So the query is split here
 * into its positive part and its exclusions, which the search service runs as separate
 * `websearch_to_tsquery` calls in German, English and unstemmed form; the split also yields the
 * syntax errors of the contract (`unbalanced_quote`, `exclusions_only`, `too_long`, `required`,
 * UN-SEARCH-03), so a malformed query is a `400` at `/q`, never a `500`.
 */

export const QUERY_MAX_LENGTH = 500;

export type QueryProblemCode =
  'required' | 'too_long' | 'unbalanced_quote' | 'exclusions_only' | 'invalid_format';

export interface QueryProblem {
  readonly problem: QueryProblemCode;
  readonly message: string;
}

export interface ParsedQuery {
  readonly problem?: undefined;
  /** The query without its exclusions, in web-search syntax (`OR` and phrases kept). */
  readonly positive: string;
  /** The same terms, joined by `OR`: matches a text that contains any of them (field choice). */
  readonly relaxed: string;
  /** The exclusions joined by `OR`, or `undefined` when the query has none. */
  readonly negative: string | undefined;
  /** The words of the positive part without quotes: input of the typo suggestions. */
  readonly words: string;
}

interface Token {
  readonly negated: boolean;
  /** A word, or a phrase including its quotation marks. */
  readonly text: string;
}

/** Control characters other than the white space that separates terms. */
const CONTROL = /[\p{Cc}]/u;
const SEPARATOR = /\s/u;

function problem(code: QueryProblemCode, message: string): QueryProblem {
  return { problem: code, message };
}

/** Splits `query` into words and phrases; `-` directly before a term, after a gap, negates it. */
function tokenize(query: string): Token[] | undefined {
  const tokens: Token[] = [];
  let at = 0;
  while (at < query.length) {
    if (SEPARATOR.test(query.charAt(at))) {
      at += 1;
      continue;
    }
    let negated = false;
    const next = query.charAt(at + 1);
    if (query.charAt(at) === '-' && next !== '' && !SEPARATOR.test(next)) {
      negated = true;
      at += 1;
    }
    if (query.charAt(at) === '"') {
      const close = query.indexOf('"', at + 1);
      if (close < 0) return undefined;
      tokens.push({ negated, text: query.slice(at, close + 1) });
      at = close + 1;
      continue;
    }
    let end = at;
    while (end < query.length && !SEPARATOR.test(query.charAt(end)) && query.charAt(end) !== '"') {
      end += 1;
    }
    // A lone quote cannot start a word: the loop above would not advance.
    if (end === at) end += 1;
    tokens.push({ negated, text: query.slice(at, end) });
    at = end;
  }
  return tokens;
}

const isOr = (token: Token): boolean => !token.negated && token.text.toLowerCase() === 'or';

/** The checks that hold for every query, whatever its syntax: present, bounded, plain text. */
export function checkQueryText(raw: string): QueryProblem | undefined {
  if (!raw.isWellFormed() || CONTROL.test(raw.replaceAll(/[\t\n\r]/gu, ' '))) {
    return problem('invalid_format', 'The query contains control characters.');
  }
  if (Array.from(raw).length > QUERY_MAX_LENGTH) {
    return problem('too_long', `The query is longer than ${String(QUERY_MAX_LENGTH)} characters.`);
  }
  if (raw.trim() === '') return problem('required', 'A query is required.');
  return undefined;
}

export function parseSearchQuery(raw: string): ParsedQuery | QueryProblem {
  const invalid = checkQueryText(raw);
  if (invalid !== undefined) return invalid;
  const tokens = tokenize(raw);
  if (tokens === undefined) return problem('unbalanced_quote', 'A quotation mark is not closed.');

  const positive = tokens.filter((token) => !token.negated);
  const terms = positive.filter((token) => !isOr(token));
  const negative = tokens.filter((token) => token.negated);
  if (terms.length === 0 && negative.length > 0) {
    return problem('exclusions_only', 'A query cannot consist only of exclusions.');
  }
  return {
    positive: positive.map((token) => token.text).join(' '),
    relaxed: terms.map((token) => token.text).join(' or '),
    negative: negative.length === 0 ? undefined : negative.map((token) => token.text).join(' or '),
    words: terms
      .map((token) => token.text.replaceAll('"', ' '))
      .join(' ')
      .replaceAll(/\s+/gu, ' ')
      .trim(),
  };
}
