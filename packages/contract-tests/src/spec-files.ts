// Loading of the contract artifacts under spec/ and the repository documents that own their prose.

import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { Ajv2020 } from 'ajv/dist/2020.js';
import type { ValidateFunction } from 'ajv/dist/2020.js';

export const repoRoot = join(import.meta.dirname, '..', '..', '..');
export const specRoot = join(repoRoot, 'spec');

// eslint-disable-next-line @typescript-eslint/no-unnecessary-type-parameters -- deliberate cast helper for JSON artifacts
export function readJson<T = unknown>(path: string): T {
  return JSON.parse(readFileSync(path, 'utf8')) as T;
}

export function readText(path: string): string {
  return readFileSync(path, 'utf8');
}

export function jsonFiles(dir: string): string[] {
  return readdirSync(dir)
    .filter((name) => name.endsWith('.json'))
    .sort()
    .map((name) => join(dir, name));
}

/** Ajv (JSON Schema 2020-12, D-059) with every schema under spec/schemas/rest registered by its relative $id. */
export function createValidatorFactory(): { get: (id: string) => ValidateFunction } {
  const ajv = new Ajv2020({
    strict: true,
    strictRequired: false,
    allowUnionTypes: true,
    allErrors: true,
  });
  for (const file of jsonFiles(join(specRoot, 'schemas', 'rest'))) {
    ajv.addSchema(readJson<object>(file));
  }
  return {
    get(id: string): ValidateFunction {
      const validate = ajv.getSchema(id);
      if (validate === undefined) throw new Error(`schema not registered: ${id}`);
      return validate;
    },
  };
}

/** Every `.json` file below `dir`, recursively, sorted. */
export function jsonFilesDeep(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true })
    .sort((a, b) => a.name.localeCompare(b.name))
    .flatMap((entry) =>
      entry.isDirectory()
        ? jsonFilesDeep(join(dir, entry.name))
        : entry.name.endsWith('.json')
          ? [join(dir, entry.name)]
          : [],
    );
}

/**
 * Object keys that occur more than once in the same JSON object. `JSON.parse` silently keeps the
 * last one, so a duplicated key (for example two `properties` in a schema branch) loses data.
 * Returns `line N: key` entries; the input is assumed to be syntactically valid JSON.
 */
export function findDuplicateKeys(text: string): string[] {
  const duplicates: string[] = [];
  const stack: ({ kind: 'object'; keys: Set<string> } | { kind: 'array' })[] = [];
  let index = 0;
  let expectKey = false;
  const readString = (): string => {
    const start = index;
    index += 1;
    while (text[index] !== '"') index += text[index] === '\\' ? 2 : 1;
    index += 1;
    return JSON.parse(text.slice(start, index)) as string;
  };
  while (index < text.length) {
    const char = text[index];
    const top = stack[stack.length - 1];
    if (char === '"') {
      const at = index;
      const value = readString();
      if (expectKey && top?.kind === 'object') {
        if (top.keys.has(value)) {
          duplicates.push(`line ${String(text.slice(0, at).split('\n').length)}: ${value}`);
        }
        top.keys.add(value);
        expectKey = false;
      }
      continue;
    }
    if (char === '{') {
      stack.push({ kind: 'object', keys: new Set() });
      expectKey = true;
    } else if (char === '[') {
      stack.push({ kind: 'array' });
      expectKey = false;
    } else if (char === '}' || char === ']') {
      stack.pop();
      expectKey = false;
    } else if (char === ',') {
      expectKey = stack[stack.length - 1]?.kind === 'object';
    }
    index += 1;
  }
  return duplicates;
}
