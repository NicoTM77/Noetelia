import {
  ApiError,
  type ValidationItem,
  type ValidationLocation,
  VALIDATION_ERRORS_MAX,
} from './problem.ts';

/**
 * Strict request validation (docs/API_SPECIFICATION.md §2 "Requests are strict", §8.4): request
 * objects are closed, every problem is reported at once with a path, and messages never echo the
 * offending value (it may be a password).
 */

export interface StringRule {
  readonly type: 'string';
  readonly required: boolean;
  /** Bounds in Unicode code points. */
  readonly minLength?: number;
  readonly maxLength?: number;
  /** Reject strings that are not well-formed UTF-16 (lone surrogates). Default true. */
  readonly wellFormed?: boolean;
  readonly pattern?: RegExp;
}

export interface BooleanRule {
  readonly type: 'boolean';
  readonly required: boolean;
}

export type Rule = StringRule | BooleanRule;
export type Shape = Readonly<Record<string, Rule>>;

type Parsed<R extends Rule> = R extends StringRule ? string : boolean;
export type ParsedObject<S extends Shape> = {
  [K in keyof S as S[K]['required'] extends true ? K : never]: Parsed<S[K]>;
} & {
  [K in keyof S as S[K]['required'] extends true ? never : K]?: Parsed<S[K]>;
};

export const MAX_JSON_DEPTH = 32;

function codePointLength(value: string): number {
  return Array.from(value).length;
}

function pointer(segment: string): string {
  return `/${segment.replaceAll('~', '~0').replaceAll('/', '~1')}`;
}

export class Issues {
  readonly items: ValidationItem[] = [];

  add(location: ValidationLocation, path: string, code: string, message: string): void {
    if (this.items.length <= VALIDATION_ERRORS_MAX)
      this.items.push({ location, path, code, message });
  }

  get empty(): boolean {
    return this.items.length === 0;
  }

  /** Throws the single `400 invalid_request` for everything collected. */
  throwIfAny(): void {
    if (!this.empty) throw new ApiError('invalid_request', { errors: this.items });
  }
}

function parseString(
  value: unknown,
  rule: StringRule,
  location: ValidationLocation,
  path: string,
  issues: Issues,
): string | undefined {
  if (typeof value !== 'string') {
    issues.add(location, path, 'invalid_type', 'Expected a string.');
    return undefined;
  }
  if (rule.wellFormed !== false && !value.isWellFormed()) {
    issues.add(location, path, 'invalid_format', 'Not a valid Unicode string.');
    return undefined;
  }
  const length = codePointLength(value);
  if (rule.minLength !== undefined && length < rule.minLength) {
    issues.add(
      location,
      path,
      'too_short',
      `Must have at least ${String(rule.minLength)} characters.`,
    );
    return undefined;
  }
  if (rule.maxLength !== undefined && length > rule.maxLength) {
    issues.add(
      location,
      path,
      'too_long',
      `Must have at most ${String(rule.maxLength)} characters.`,
    );
    return undefined;
  }
  if (rule.pattern !== undefined && !rule.pattern.test(value)) {
    issues.add(location, path, 'invalid_format', 'Has an invalid format.');
    return undefined;
  }
  return value;
}

/**
 * Validates a decoded JSON body against a closed object shape. `body` is `undefined` when the
 * request carried none.
 */
export function parseBody<S extends Shape>(body: unknown, shape: S): ParsedObject<S> {
  const issues = new Issues();
  const result: Record<string, unknown> = {};
  const hasRequired = Object.values(shape).some((rule) => rule.required);

  if (body === undefined) {
    if (hasRequired) issues.add('body', '', 'required', 'A request body is required.');
    issues.throwIfAny();
    return result as ParsedObject<S>;
  }
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    issues.add('body', '', 'invalid_type', 'Expected a JSON object.');
    issues.throwIfAny();
    return result as ParsedObject<S>;
  }

  const record = body as Record<string, unknown>;
  for (const key of Object.keys(record)) {
    if (!Object.hasOwn(shape, key)) {
      issues.add('body', pointer(key), 'unknown_field', 'Unknown member.');
    }
  }
  for (const [key, rule] of Object.entries(shape)) {
    const present = Object.hasOwn(record, key);
    if (!present) {
      if (rule.required) issues.add('body', pointer(key), 'required', 'Missing required member.');
      continue;
    }
    const value = record[key];
    if (rule.type === 'boolean') {
      if (typeof value === 'boolean') result[key] = value;
      else issues.add('body', pointer(key), 'invalid_type', 'Expected a boolean.');
    } else {
      const parsed = parseString(value, rule, 'body', pointer(key), issues);
      if (parsed !== undefined) result[key] = parsed;
    }
  }
  issues.throwIfAny();
  return result as ParsedObject<S>;
}

export interface QueryRule {
  readonly type: 'integer' | 'string';
  readonly min?: number;
  readonly max?: number;
  readonly maxLength?: number;
  readonly pattern?: RegExp;
}

export type QueryShape = Readonly<Record<string, QueryRule>>;

/**
 * Validates the query string of a request: unknown and repeated parameters are rejected, integers
 * use canonical decimal syntax and out-of-range values are rejected, not clamped (§7).
 */
export function parseQuery(
  rawUrl: string,
  shape: QueryShape,
): Record<string, string | number | undefined> {
  const issues = new Issues();
  const result: Record<string, string | number | undefined> = {};
  const queryStart = rawUrl.indexOf('?');
  const params = new URLSearchParams(queryStart < 0 ? '' : rawUrl.slice(queryStart + 1));
  const seen = new Set<string>();

  for (const key of params.keys()) {
    if (seen.has(key)) {
      issues.add('query', pointer(key), 'duplicate_parameter', 'Parameter given more than once.');
      continue;
    }
    seen.add(key);
    if (!Object.hasOwn(shape, key)) {
      issues.add('query', pointer(key), 'unknown_parameter', 'Unknown parameter.');
    }
  }

  for (const [key, rule] of Object.entries(shape)) {
    const raw = params.get(key);
    if (raw === null || params.getAll(key).length > 1) continue;
    if (rule.type === 'integer') {
      if (!/^(?:0|-?[1-9]\d{0,15})$/u.test(raw)) {
        issues.add(
          'query',
          pointer(key),
          'invalid_format',
          'Expected a canonical decimal integer.',
        );
        continue;
      }
      const value = Number(raw);
      if (
        (rule.min !== undefined && value < rule.min) ||
        (rule.max !== undefined && value > rule.max)
      ) {
        issues.add('query', pointer(key), 'out_of_range', 'Value is out of range.');
        continue;
      }
      result[key] = value;
    } else {
      if (rule.maxLength !== undefined && raw.length > rule.maxLength) {
        issues.add('query', pointer(key), 'too_long', 'Value is too long.');
        continue;
      }
      if (rule.pattern !== undefined && !rule.pattern.test(raw)) {
        issues.add('query', pointer(key), 'invalid_format', 'Has an invalid format.');
        continue;
      }
      result[key] = raw;
    }
  }
  issues.throwIfAny();
  return result;
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;

/** Lowercase canonical UUIDv7 text (docs/API_SPECIFICATION.md §2 "Identifiers"). */
export function parseUuidParam(value: string, name: string): string {
  if (!UUID_PATTERN.test(value)) {
    throw new ApiError('invalid_request', {
      errors: [
        { location: 'path', path: `/${name}`, code: 'invalid_format', message: 'Not a UUIDv7.' },
      ],
    });
  }
  return value;
}

/** Nesting depth of a decoded JSON value; iterative so hostile input cannot exhaust the stack. */
export function jsonDepth(value: unknown): number {
  let deepest = 0;
  const stack: [unknown, number][] = [[value, 1]];
  for (let next = stack.pop(); next !== undefined; next = stack.pop()) {
    const [node, depth] = next;
    if (typeof node !== 'object' || node === null) continue;
    deepest = Math.max(deepest, depth);
    if (deepest > MAX_JSON_DEPTH) return deepest;
    for (const child of Array.isArray(node) ? node : Object.values(node)) {
      stack.push([child, depth + 1]);
    }
  }
  return deepest;
}
