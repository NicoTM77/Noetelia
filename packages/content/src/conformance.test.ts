// Fixture conformance suite (noetelia-markdown-1.md §9): for every fixture in
// spec/markdown/fixtures the parser must return the expected result, in the LF, CRLF and
// lone-CR forms of the input, and every result must validate against the JSON Schemas.

import { describe, expect, it } from 'vitest';

import { parse } from './index.ts';
import type { ParseError, ParseResult } from './index.ts';
import { loadFixtures, schemaValidator, summarize } from './spec-fixtures.ts';
import type { Fixture } from './spec-fixtures.ts';

const fixtures = loadFixtures();
const validateAst = schemaValidator('ast');
const validateResult = schemaValidator('validation-error');

/** The compared part of an error: message and hint are informative (README of the fixtures). */
function contractOf(e: ParseError): unknown {
  return { code: e.code, rule: e.rule, location: e.location, details: e.details };
}

function expectConforms(fixture: Fixture, input: string): ParseResult {
  const actual = parse(input, {
    profile: fixture.profile,
    dialectVersion: fixture.dialectVersion,
    ...(fixture.context === undefined ? {} : { context: fixture.context }),
  });
  const expected = fixture.expected;
  expect(actual.ok).toBe(expected.ok);
  if (actual.ok && expected.ok) {
    expect(actual.ast).toEqual(expected.ast);
  } else if (!actual.ok && !expected.ok) {
    expect(actual.errors.map(contractOf)).toEqual(expected.errors.map(contractOf));
    expect(actual.errors_truncated).toBe(expected.errors_truncated);
  }
  return actual;
}

describe('fixtures', () => {
  it('are present', () => {
    expect(fixtures.filter((f) => f.folder === 'valid').length).toBeGreaterThanOrEqual(20);
    expect(fixtures.filter((f) => f.folder === 'invalid').length).toBeGreaterThanOrEqual(40);
  });

  it.each(fixtures.map((f) => [`${f.folder}/${f.name}`, f] as const))(
    '%s: result equals the expected result',
    (_name, fixture) => {
      const actual = expectConforms(fixture, fixture.input);
      // acceptance criterion 2: the output validates against the published JSON Schemas
      if (actual.ok) {
        expect(validateAst(actual.ast), summarize(validateAst.errors)).toBe(true);
      }
      expect(validateResult(actual), summarize(validateResult.errors)).toBe(true);
    },
  );

  it.each(fixtures.map((f) => [`${f.folder}/${f.name}`, f] as const))(
    '%s: CRLF and lone-CR forms give the same result (§2.2)',
    (_name, fixture) => {
      expectConforms(fixture, fixture.input.replace(/\n/g, '\r\n'));
      expectConforms(fixture, fixture.input.replace(/\n/g, '\r'));
    },
  );
});
