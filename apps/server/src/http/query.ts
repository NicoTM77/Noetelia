import type { Issues } from './validate.ts';

/**
 * Query-string validation for collection and read operations (docs/API_SPECIFICATION.md §7, §8.4):
 * unknown and repeated single-valued parameters are rejected, integers use canonical decimal
 * syntax, out-of-range values are rejected (never clamped) and every problem is reported at once.
 * Multi-valued filters repeat the parameter (`tag_id=a&tag_id=b`).
 */

interface IntegerParam {
  readonly kind: 'integer';
  readonly min: number;
  readonly max: number;
}
interface StringParam {
  readonly kind: 'string';
  readonly maxLength: number;
  readonly pattern?: RegExp;
}
interface BooleanParam {
  readonly kind: 'boolean';
}
interface UuidParam {
  readonly kind: 'uuid';
}
interface EnumParam {
  readonly kind: 'enum';
  readonly values: readonly string[];
}
interface UuidListParam {
  readonly kind: 'uuid_list';
  readonly maxItems: number;
}
interface EnumListParam {
  readonly kind: 'enum_list';
  readonly values: readonly string[];
  readonly maxItems: number;
}

export type QueryParam =
  IntegerParam | StringParam | BooleanParam | UuidParam | EnumParam | UuidListParam | EnumListParam;
export type QuerySpec = Readonly<Record<string, QueryParam>>;

type ValueOf<P extends QueryParam> = P extends IntegerParam
  ? number
  : P extends BooleanParam
    ? boolean
    : P extends UuidListParam | EnumListParam
      ? string[]
      : string;
export type QueryValues<S extends QuerySpec> = { [K in keyof S]?: ValueOf<S[K]> };

const UUID_V7 = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;
const INTEGER = /^(?:0|-?[1-9]\d{0,15})$/u;

function pointer(name: string): string {
  return `/${name.replaceAll('~', '~0').replaceAll('/', '~1')}`;
}

/** Splits the raw query string into decoded entries in received order. */
function entriesOf(rawUrl: string): [string, string][] {
  const start = rawUrl.indexOf('?');
  if (start < 0) return [];
  return [...new URLSearchParams(rawUrl.slice(start + 1)).entries()];
}

/**
 * Validates the query string of `rawUrl` against `spec`. `issues` receives every problem; the
 * values of valid parameters are returned (invalid ones are absent), so a caller can merge the
 * query problems with those of other request parts and throw once.
 */
export function parseQueryInto<S extends QuerySpec>(
  rawUrl: string,
  spec: S,
  issues: Issues,
): QueryValues<S> {
  const result: Record<string, unknown> = {};
  const received = new Map<string, string[]>();
  for (const [name, value] of entriesOf(rawUrl)) {
    const list = received.get(name) ?? [];
    list.push(value);
    received.set(name, list);
  }

  for (const [name, values] of received) {
    const param = Object.hasOwn(spec, name) ? spec[name] : undefined;
    if (param === undefined) {
      issues.add('query', pointer(name), 'unknown_parameter', 'Unknown parameter.');
    } else if (values.length > 1 && param.kind !== 'uuid_list' && param.kind !== 'enum_list') {
      issues.add('query', pointer(name), 'duplicate_parameter', 'Parameter given more than once.');
    }
  }

  for (const [name, param] of Object.entries(spec)) {
    const values = received.get(name);
    if (values === undefined) continue;
    const at = pointer(name);
    const first = values[0] ?? '';
    switch (param.kind) {
      case 'integer': {
        if (values.length > 1) break;
        if (!INTEGER.test(first)) {
          issues.add('query', at, 'invalid_format', 'Expected a canonical decimal integer.');
          break;
        }
        const value = Number(first);
        if (value < param.min || value > param.max) {
          issues.add('query', at, 'out_of_range', 'Value is out of range.');
          break;
        }
        result[name] = value;
        break;
      }
      case 'string': {
        if (values.length > 1) break;
        if (first.length > param.maxLength) {
          issues.add('query', at, 'too_long', 'Value is too long.');
        } else if (param.pattern !== undefined && !param.pattern.test(first)) {
          issues.add('query', at, 'invalid_format', 'Has an invalid format.');
        } else {
          result[name] = first;
        }
        break;
      }
      case 'boolean': {
        if (values.length > 1) break;
        if (first === 'true') result[name] = true;
        else if (first === 'false') result[name] = false;
        else issues.add('query', at, 'invalid_format', 'Expected true or false.');
        break;
      }
      case 'uuid': {
        if (values.length > 1) break;
        if (UUID_V7.test(first)) result[name] = first;
        else issues.add('query', at, 'invalid_format', 'Not a UUIDv7.');
        break;
      }
      case 'enum': {
        if (values.length > 1) break;
        if (param.values.includes(first)) result[name] = first;
        else issues.add('query', at, 'not_one_of', 'Not one of the allowed values.');
        break;
      }
      case 'uuid_list': {
        if (values.length > param.maxItems) {
          issues.add('query', at, 'too_many_items', 'Too many values.');
        } else if (!values.every((value) => UUID_V7.test(value))) {
          issues.add('query', at, 'invalid_format', 'Not a UUIDv7.');
        } else if (new Set(values).size !== values.length) {
          issues.add('query', at, 'invalid_format', 'Values must be unique.');
        } else {
          result[name] = values;
        }
        break;
      }
      case 'enum_list': {
        if (values.length > param.maxItems) {
          issues.add('query', at, 'too_many_items', 'Too many values.');
        } else if (!values.every((value) => param.values.includes(value))) {
          issues.add('query', at, 'not_one_of', 'Not one of the allowed values.');
        } else if (new Set(values).size !== values.length) {
          issues.add('query', at, 'invalid_format', 'Values must be unique.');
        } else {
          result[name] = values;
        }
        break;
      }
    }
  }
  return result as QueryValues<S>;
}
