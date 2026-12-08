// Test support: loads the Noetelia Markdown conformance fixtures and JSON Schemas from spec/.

import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { Ajv2020 } from 'ajv/dist/2020.js';
import type { ValidateFunction } from 'ajv/dist/2020.js';

import type { ParseResult, Profile, ValidationContext } from './index.ts';

const specRoot = join(import.meta.dirname, '..', '..', '..', 'spec');
const schemaDir = join(specRoot, 'schemas', 'content');
const fixtureRoot = join(specRoot, 'markdown', 'fixtures');

export interface Fixture {
  folder: 'valid' | 'invalid';
  name: string;
  input: string;
  profile: Profile;
  dialectVersion: string;
  context: ValidationContext | undefined;
  expected: ParseResult;
}

interface FixtureFile {
  profile: Profile;
  dialect_version: string;
  context?: ValidationContext;
  result: ParseResult;
}

export function loadFixtures(): Fixture[] {
  const out: Fixture[] = [];
  for (const folder of ['valid', 'invalid'] as const) {
    const dir = join(fixtureRoot, folder);
    for (const file of readdirSync(dir).sort()) {
      if (!file.endsWith('.expected.json')) continue;
      const name = file.slice(0, -'.expected.json'.length);
      const parsed = JSON.parse(readFileSync(join(dir, file), 'utf8')) as FixtureFile;
      out.push({
        folder,
        name,
        input: readFileSync(join(dir, `${name}.md`), 'utf8'),
        profile: parsed.profile,
        dialectVersion: parsed.dialect_version,
        context: parsed.context,
        expected: parsed.result,
      });
    }
  }
  return out;
}

const ajv = new Ajv2020({
  strict: true,
  strictRequired: false,
  allowUnionTypes: true,
  allErrors: true,
});
for (const file of readdirSync(schemaDir)
  .filter((n) => n.endsWith('.schema.json'))
  .sort()) {
  ajv.addSchema(JSON.parse(readFileSync(join(schemaDir, file), 'utf8')) as object);
}

export function schemaValidator(name: 'ast' | 'validation-error'): ValidateFunction {
  const validate = ajv.getSchema(`content/v1/${name}.schema.json`);
  if (validate === undefined) throw new Error(`schema not registered: ${name}`);
  return validate;
}
