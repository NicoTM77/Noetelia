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
