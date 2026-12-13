// Derived provenance (provenance-1.md §1, §3.4, §3.5, §5): claims and citations of a body with
// their stored positions, and the pins of a revision. The pin vectors are the hand-written
// reference vectors of the specification (spec/markdown/vectors/source-pins.json); every other
// expectation is written out here, independently of the code under test.

import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import {
  CLAIM_TEXT_MAX,
  computePins,
  extractProvenance,
  parse,
  resolvePin,
  verifyPins,
  type DocumentNode,
  type SourcePin,
} from './index.ts';
import { loadFixtures } from './spec-fixtures.ts';

const fixtures = loadFixtures();

function astOf(ref: string): DocumentNode {
  const [folder, name] = ref.split('/');
  const fixture = fixtures.find((f) => f.folder === folder && f.name === name);
  if (fixture === undefined) throw new Error(`unknown fixture ${ref}`);
  const result = parse(fixture.input, {
    profile: fixture.profile,
    dialectVersion: fixture.dialectVersion,
    ...(fixture.context === undefined ? {} : { context: fixture.context }),
  });
  if (!result.ok) throw new Error(`fixture ${ref} does not parse`);
  return result.ast;
}

function bodyOf(source: string): DocumentNode {
  const result = parse(source);
  if (!result.ok) throw new Error(`does not parse: ${JSON.stringify(result.errors[0]?.code)}`);
  return result.ast;
}

/** RFC 6901 resolution, written independently of the extractor. */
function resolvePointer(root: unknown, pointer: string): unknown {
  let node: unknown = root;
  for (const raw of pointer.split('/').slice(1)) {
    const key = raw.replaceAll('~1', '/').replaceAll('~0', '~');
    if (typeof node !== 'object' || node === null) return undefined;
    node = (node as Record<string, unknown>)[key];
  }
  return node;
}

/** Every node of a type in the tree, whatever its key (independent of the extractor's walk). */
function nodesOfType(root: unknown, types: readonly string[]): Record<string, unknown>[] {
  const found: Record<string, unknown>[] = [];
  const visit = (value: unknown): void => {
    if (Array.isArray(value)) {
      value.forEach(visit);
      return;
    }
    if (typeof value !== 'object' || value === null) return;
    const record = value as Record<string, unknown>;
    if (typeof record['type'] === 'string' && types.includes(record['type'])) found.push(record);
    Object.values(record).forEach(visit);
  };
  visit(root);
  return found;
}

describe('extractProvenance', () => {
  const valid = fixtures.filter((f) => f.folder === 'valid' && f.expected.ok);

  it.each(valid.map((f) => [f.name, f] as const))(
    '%s: every citation points at its own node and every claim is found',
    (_name, fixture) => {
      const ast = astOf(`valid/${fixture.name}`);
      const derived = extractProvenance(ast);

      const citationNodes = nodesOfType(ast, ['citation', 'citation_block']);
      expect(derived.citations.map((c) => c.id).sort()).toEqual(
        citationNodes.map((n) => n['id']).sort(),
      );
      for (const citation of derived.citations) {
        const node = resolvePointer(ast, citation.position.pointer) as Record<string, unknown>;
        expect(node['id']).toBe(citation.id);
        expect(['citation', 'citation_block']).toContain(node['type']);
        expect(node['anchor']).toEqual({
          start: citation.position.start,
          end: citation.position.end,
        });
        expect(node['target']).toEqual(citation.target);
        expect(node['sources']).toEqual(citation.sources);
      }

      const claimNodes = nodesOfType(ast, ['claim_span', 'claim_block']);
      expect(derived.claims.map((c) => c.id).sort()).toEqual(claimNodes.map((n) => n['id']).sort());
      expect(derived.claims.map((c) => c.ordinal)).toEqual(derived.claims.map((_c, i) => i));
      expect(derived.citations.map((c) => c.ordinal)).toEqual(derived.citations.map((_c, i) => i));
    },
  );

  it('derives the claims, citations, kinds, stances, locators and targets of the claims fixture', () => {
    const derived = extractProvenance(astOf('valid/claims'));
    expect(derived.claims).toEqual([
      {
        id: '0190a8c4-5e2b-7c3d-8a1f-c1a000000001',
        ordinal: 0,
        text: 'Water boils at 100 °C at sea level.',
      },
      {
        id: '0190a8c4-5e2b-7c3d-8a1f-c1a000000002',
        ordinal: 1,
        text: 'A multi-paragraph claim, first paragraph.\nSecond paragraph.',
      },
    ]);
    expect(derived.citations).toEqual([
      {
        id: '0190a8c4-5e2b-7c3d-8a1f-c17000000001',
        ordinal: 0,
        kind: 'paraphrase',
        stance: 'supports',
        passage: null,
        note: null,
        target: { type: 'claim', id: '0190a8c4-5e2b-7c3d-8a1f-c1a000000001' },
        position: { pointer: '/children/0/children/0/children/1', start: 0, end: 1 },
        sources: [
          {
            source_id: '0190a8c4-5e2b-7c3d-8a1f-50c000000001',
            locator: { pages: { from: '12', to: '14' } },
          },
        ],
      },
      {
        id: '0190a8c4-5e2b-7c3d-8a1f-c17000000002',
        ordinal: 1,
        kind: 'synthesis',
        stance: 'qualifies',
        passage: null,
        note: null,
        target: { type: 'claim', id: '0190a8c4-5e2b-7c3d-8a1f-c1a000000002' },
        position: { pointer: '/children/1/children/2', start: 1, end: 2 },
        sources: [
          { source_id: '0190a8c4-5e2b-7c3d-8a1f-50c000000001', locator: null },
          {
            source_id: '0190a8c4-5e2b-7c3d-8a1f-50c000000002',
            locator: { chapter: '3' },
          },
        ],
      },
    ]);
  });

  it('keeps the quote passage and the note, and the section target of a citation outside a claim', () => {
    const derived = extractProvenance(astOf('valid/citation-anchoring'));
    const quote = derived.citations.find(
      (c) => c.kind === 'quote' && c.passage === 'The exact words.',
    );
    expect(quote).toMatchObject({
      stance: 'supports',
      target: { type: 'section' },
      sources: [
        {
          source_id: '0190a8c4-5e2b-7c3d-8a1f-50c000000001',
          locator: { pages: { from: '7', to: null } },
        },
      ],
    });
    expect(derived.citations.find((c) => c.note === 'Disagrees on the date.')).toMatchObject({
      stance: 'contradicts',
    });
    expect(derived.citations.find((c) => c.passage === 'Line one.\nLine two.')).toBeDefined();
  });

  it('reaches citations in table cells, lists, quotes, callouts and details', () => {
    const src = (n: string): string => `noetelia:source/0190a8c4-5e2b-7c3d-8a1f-50c00000000${n}`;
    const cite = (n: string): string =>
      `:cite{id=0190a8c4-5e2b-7c3d-8a1f-c1700000000${n} kind=paraphrase src="${src('1')}"}`;
    const ast = bodyOf(
      [
        `- Item one.${cite('1')}`,
        '',
        `> Quoted.${cite('2')}`,
        '',
        '| A | B |',
        '|---|---|',
        `| Cell.${cite('3')} | x |`,
        '',
        ':::callout[Title]{kind=note}',
        `Inside.${cite('4')}`,
        ':::',
        '',
        ':::details[Summary]',
        `Hidden.${cite('5')}`,
        ':::',
      ].join('\n'),
    );
    const derived = extractProvenance(ast);
    expect(derived.citations.map((c) => c.id.slice(-1))).toEqual(['1', '2', '3', '4', '5']);
    for (const citation of derived.citations) {
      const node = resolvePointer(ast, citation.position.pointer) as Record<string, unknown>;
      expect(node['id']).toBe(citation.id);
    }
  });

  it('gives plain claim text: no Markdown syntax, no citations, no HTML, bounded', () => {
    const id = '0190a8c4-5e2b-7c3d-8a1f-c1a000000009';
    const cid = '0190a8c4-5e2b-7c3d-8a1f-c17000000009';
    const src = 'noetelia:source/0190a8c4-5e2b-7c3d-8a1f-50c000000001';
    const ast = bodyOf(
      `:claim[**Bold** and \`code\` with a [link](https://example.com/) and $x^2$.:cite{id=${cid} kind=paraphrase src="${src}"}]{id=${id}}`,
    );
    expect(extractProvenance(ast).claims[0]?.text).toBe('Bold and code with a link and x^2.');

    const long = 'ä'.repeat(CLAIM_TEXT_MAX + 10);
    const bounded = extractProvenance(
      bodyOf(`:claim[${long}]{id=0190a8c4-5e2b-7c3d-8a1f-c1a00000000a}`),
    );
    expect(Array.from(bounded.claims[0]?.text ?? '')).toHaveLength(CLAIM_TEXT_MAX);
  });

  it('derives nothing from a body without claims and citations', () => {
    expect(extractProvenance(astOf('valid/empty-body'))).toEqual({ claims: [], citations: [] });
    expect(extractProvenance(astOf('valid/code-blocks'))).toEqual({ claims: [], citations: [] });
  });
});

// ------------------------------------------------------------------------------ source pins

interface Pin {
  source_id: string;
  source_revision_id: string;
}
type PinCase =
  | {
      id: string;
      op: 'compute';
      input: { fixture: string; current_revisions: Record<string, string> };
      expected: unknown;
    }
  | { id: string; op: 'verify'; input: { fixture: string; pins: Pin[] }; expected: unknown }
  | {
      id: string;
      op: 'resolve';
      input: {
        pins: Pin[];
        retained_revisions: string[];
        current_revisions: Record<string, string>;
        source_id: string;
      };
      expected: unknown;
    };

const vectors = JSON.parse(
  readFileSync(
    join(import.meta.dirname, '..', '..', '..', 'spec', 'markdown', 'vectors', 'source-pins.json'),
    'utf8',
  ),
) as { cases: PinCase[] };

describe('source pin vectors (provenance-1.md §5)', () => {
  it('has the vectors it is checked against', () => {
    expect(vectors.cases.map((c) => c.op)).toEqual(
      expect.arrayContaining(['compute', 'verify', 'resolve']),
    );
    expect(vectors.cases.length).toBeGreaterThanOrEqual(12);
  });

  for (const vector of vectors.cases) {
    it(vector.id, () => {
      switch (vector.op) {
        case 'compute':
          expect(computePins(astOf(vector.input.fixture), vector.input.current_revisions)).toEqual(
            vector.expected,
          );
          break;
        case 'verify':
          expect(verifyPins(astOf(vector.input.fixture), vector.input.pins)).toEqual(
            vector.expected,
          );
          break;
        case 'resolve':
          expect(
            resolvePin(
              vector.input.pins,
              vector.input.retained_revisions,
              vector.input.current_revisions,
              vector.input.source_id,
            ),
          ).toEqual(vector.expected);
          break;
      }
    });
  }

  it('sorts pins by source ID whatever the order of citation and of the revision map', () => {
    const a = '0190a8c4-5e2b-7c3d-8a1f-50c000000001';
    const b = '0190a8c4-5e2b-7c3d-8a1f-50c000000002';
    const ast = bodyOf(
      [
        `One.:cite{id=0190a8c4-5e2b-7c3d-8a1f-c17000000001 kind=paraphrase src="noetelia:source/${b}"}`,
        '',
        `Two.:cite{id=0190a8c4-5e2b-7c3d-8a1f-c17000000002 kind=paraphrase src="noetelia:source/${a}"}`,
      ].join('\n'),
    );
    const pins = computePins(ast, { [b]: 'rev-b-0000000000000000', [a]: 'rev-a-0000000000000000' });
    expect(pins).toEqual({
      pins: [
        { source_id: a, source_revision_id: 'rev-a-0000000000000000' },
        { source_id: b, source_revision_id: 'rev-b-0000000000000000' },
      ] satisfies SourcePin[],
    });
  });

  it('refuses a prototype key as a current revision', () => {
    const ast = astOf('valid/citation-anchoring');
    expect(
      computePins(ast, JSON.parse('{"__proto__": "x"}') as Record<string, string>),
    ).toMatchObject({ error: 'unknown_source' });
  });
});
