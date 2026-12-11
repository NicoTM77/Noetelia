// Loading and reference handling of the REST contract spec/openapi/v1.yaml (docs/API_SPECIFICATION.md §3.4).

import { readdirSync } from 'node:fs';
import { join, relative, sep } from 'node:path';

import { Ajv2020 } from 'ajv/dist/2020.js';
import type { ValidateFunction } from 'ajv/dist/2020.js';
import { parse } from 'yaml';

import { readJson, readText, specRoot } from './spec-files.ts';

export type JsonRecord = Record<string, unknown>;

export const openApiFile = join(specRoot, 'openapi', 'v1.yaml');

export function isRecord(value: unknown): value is JsonRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function asRecord(value: unknown, what: string): JsonRecord {
  if (!isRecord(value)) throw new Error(`${what} is not an object`);
  return value;
}

export function loadOpenApi(): JsonRecord {
  return asRecord(parse(readText(openApiFile)), 'v1.yaml');
}

/** Deep copy of a JSON-like value (the document has no functions, dates or cycles). */
export function clone<T>(value: T): T {
  return structuredClone(value);
}

export const HTTP_METHODS = [
  'get',
  'put',
  'post',
  'delete',
  'options',
  'head',
  'patch',
  'trace',
] as const;

export interface OperationEntry {
  path: string;
  method: (typeof HTTP_METHODS)[number];
  pathItem: JsonRecord;
  operation: JsonRecord;
  operationId: string;
}

export function collectOperations(doc: JsonRecord): OperationEntry[] {
  const entries: OperationEntry[] = [];
  const paths = asRecord(doc['paths'], 'paths');
  for (const [path, item] of Object.entries(paths)) {
    const pathItem = asRecord(item, `paths.${path}`);
    for (const method of HTTP_METHODS) {
      const operation = pathItem[method];
      if (operation === undefined) continue;
      const record = asRecord(operation, `${method} ${path}`);
      const operationId = record['operationId'];
      if (typeof operationId !== 'string') throw new Error(`${method} ${path} has no operationId`);
      entries.push({ path, method, pathItem, operation: record, operationId });
    }
  }
  return entries;
}

/** Follows a local `#/…` JSON pointer in the document. */
export function resolveLocal(doc: JsonRecord, reference: string): unknown {
  if (!reference.startsWith('#/')) throw new Error(`not a local reference: ${reference}`);
  let current: unknown = doc;
  for (const rawSegment of reference.slice(2).split('/')) {
    const segment = rawSegment.replaceAll('~1', '/').replaceAll('~0', '~');
    if (!isRecord(current) || !(segment in current))
      throw new Error(`unresolved reference ${reference}`);
    current = current[segment];
  }
  return current;
}

/** Resolves `{ $ref: '#/…' }` (repeatedly) to the referenced object. */
export function deref(doc: JsonRecord, value: unknown): unknown {
  let current = value;
  for (let depth = 0; depth < 20; depth += 1) {
    if (
      !isRecord(current) ||
      typeof current['$ref'] !== 'string' ||
      !current['$ref'].startsWith('#/')
    ) {
      return current;
    }
    current = resolveLocal(doc, current['$ref']);
  }
  throw new Error('reference chain too long');
}

export interface ParameterInfo {
  name: string;
  location: string;
  required: boolean;
  schema: unknown;
  reference: string | undefined;
}

export function parametersOf(doc: JsonRecord, operation: JsonRecord): ParameterInfo[] {
  const list = operation['parameters'];
  if (list === undefined) return [];
  if (!Array.isArray(list)) throw new Error('parameters is not an array');
  return list.map((entry: unknown) => {
    const reference =
      isRecord(entry) && typeof entry['$ref'] === 'string' ? entry['$ref'] : undefined;
    const resolved = asRecord(deref(doc, entry), 'parameter');
    return {
      name: String(resolved['name']),
      location: String(resolved['in']),
      required: resolved['required'] === true,
      schema: resolved['schema'],
      reference,
    };
  });
}

/** Every `$ref` string below `value`, with a JSON-pointer-like location for messages. */
export function collectRefs(value: unknown, at = '#'): { at: string; ref: string }[] {
  if (Array.isArray(value)) {
    return value.flatMap((entry: unknown, index) => collectRefs(entry, `${at}/${String(index)}`));
  }
  if (!isRecord(value)) return [];
  const found: { at: string; ref: string }[] = [];
  for (const [key, child] of Object.entries(value)) {
    if (key === '$ref' && typeof child === 'string') found.push({ at, ref: child });
    else found.push(...collectRefs(child, `${at}/${key}`));
  }
  return found;
}

function jsonFilesBelow(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true })
    .sort((a, b) => a.name.localeCompare(b.name))
    .flatMap((entry) =>
      entry.isDirectory()
        ? jsonFilesBelow(join(dir, entry.name))
        : entry.name.endsWith('.schema.json')
          ? [join(dir, entry.name)]
          : [],
    );
}

export interface SchemaFile {
  /** Path relative to spec/openapi (how v1.yaml refers to it), with forward slashes. */
  relativePath: string;
  id: string;
  schema: JsonRecord;
}

/** Every `*.schema.json` below spec/schemas, keyed for the relative references of v1.yaml. */
export function loadSchemaFiles(): SchemaFile[] {
  return jsonFilesBelow(join(specRoot, 'schemas')).map((file) => {
    const schema = asRecord(readJson(file), file);
    const id = schema['$id'];
    if (typeof id !== 'string') throw new Error(`${file} has no $id`);
    return {
      relativePath: relative(join(specRoot, 'openapi'), file).split(sep).join('/'),
      id,
      schema,
    };
  });
}

export const OAS_ID = 'openapi-v1.json';

/**
 * Rewrites the references of a fragment of v1.yaml so Ajv can resolve them: `#/components/schemas/X`
 * becomes `oas/v1#/components/schemas/X`, a relative file reference becomes `<$id of the file>#…`.
 */
export function rewriteRefs<T>(value: T, files: SchemaFile[]): T {
  const byPath = new Map(files.map((file) => [file.relativePath, file.id]));
  const rewrite = (node: unknown): unknown => {
    if (Array.isArray(node)) return node.map(rewrite);
    if (!isRecord(node)) return node;
    return Object.fromEntries(
      Object.entries(node).map(([key, child]) => {
        if (key === '$ref' && typeof child === 'string') {
          if (child.startsWith('#/')) return [key, `${OAS_ID}${child}`];
          const [path = '', fragment] = child.split('#', 2);
          const id = byPath.get(path);
          if (id === undefined) throw new Error(`unknown schema file ${path}`);
          return [key, fragment === undefined ? id : `${id}#${fragment}`];
        }
        return [key, rewrite(child)];
      }),
    );
  };
  return rewrite(value) as T;
}

export interface OpenApiValidators {
  /** Compiles a schema fragment of v1.yaml (inline or a reference) into a validator. */
  compile: (schema: unknown) => ValidateFunction;
}

export function createOpenApiValidators(doc: JsonRecord): OpenApiValidators {
  const files = loadSchemaFiles();
  const ajv = new Ajv2020({ strict: false, allErrors: true, validateFormats: false });
  for (const file of files) ajv.addSchema(file.schema);
  const components = asRecord(doc['components'], 'components');
  ajv.addSchema({
    $id: OAS_ID,
    components: { schemas: rewriteRefs(components['schemas'], files) },
  });
  return {
    compile: (schema: unknown) => ajv.compile(rewriteRefs(schema, files) as object),
  };
}

/** A copy of the document whose references to the JSON Schema files are replaced by `{}` (for the OpenAPI meta-schema check, which resolves only local references). */
export function stubExternalRefs(doc: JsonRecord): JsonRecord {
  const stub = (node: unknown): unknown => {
    if (Array.isArray(node)) return node.map(stub);
    if (!isRecord(node)) return node;
    if (typeof node['$ref'] === 'string' && !node['$ref'].startsWith('#/')) return {};
    return Object.fromEntries(Object.entries(node).map(([key, child]) => [key, stub(child)]));
  };
  return stub(doc) as JsonRecord;
}
