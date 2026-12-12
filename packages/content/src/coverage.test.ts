// The production coverage computation against the hand-written reference vectors of the
// specification (spec/markdown/vectors/coverage.json, provenance-1.md §4). The expected values
// come from the specification, not from running this implementation.

import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { coverageCounts, coverageOf, parse } from './index.ts';
import { loadFixtures } from './spec-fixtures.ts';

interface VectorCase {
  id: string;
  inputs: string[];
  expected: {
    eligible: number;
    cited: number;
    uncited: number;
    uncited_percent: number | null;
    state: string;
  };
}

const vectors = JSON.parse(
  readFileSync(
    join(import.meta.dirname, '..', '..', '..', 'spec', 'markdown', 'vectors', 'coverage.json'),
    'utf8',
  ),
) as { cases: VectorCase[] };
const fixtures = loadFixtures();

function countsOf(input: string) {
  const [folder, name] = input.split('/');
  const fixture = fixtures.find((f) => f.folder === folder && f.name === name);
  if (fixture === undefined) throw new Error(`unknown fixture ${input}`);
  const result = parse(fixture.input, {
    profile: fixture.profile,
    dialectVersion: fixture.dialectVersion,
    ...(fixture.context === undefined ? {} : { context: fixture.context }),
  });
  if (!result.ok) throw new Error(`fixture ${input} does not parse`);
  return coverageCounts(result.ast);
}

describe('coverage vectors (provenance-1.md §4)', () => {
  it('has the vectors it is checked against', () => {
    expect(vectors.cases.length).toBeGreaterThan(10);
  });

  for (const vector of vectors.cases) {
    it(vector.id, () => {
      const sum = vector.inputs.map(countsOf).reduce(
        (total, counts) => ({
          eligible: total.eligible + counts.eligible,
          cited: total.cited + counts.cited,
        }),
        { eligible: 0, cited: 0 },
      );
      expect(coverageOf(sum)).toEqual(vector.expected);
    });
  }
});
