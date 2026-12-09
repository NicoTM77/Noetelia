// Executable checks of the Noetelia Markdown contract in spec/markdown and spec/schemas/content
// (BR-24, D-012…D-015, D-059): every fixture and vector is validated against its JSON Schema, the
// fixture set is proven to cover every AST construct and every error class, the rules JSON Schema
// cannot express are checked on every expected AST, the located errors are checked against their
// input text, and the reference evaluators reproduce every coverage/pin/name vector.
//
// This is not the parser (card 9): the expected ASTs are hand-written references.

import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { Ajv2020 } from 'ajv/dist/2020.js';
import type { ValidateFunction } from 'ajv/dist/2020.js';
import { describe, expect, it } from 'vitest';

import {
  applyOperation,
  computePins,
  coverageOf,
  normalizeLineEndings,
  normalizeName,
  resolvePin,
  sectionCounts,
  verifyPins,
} from './markdown-reference.ts';
import type { AstNode, Operation, Pin, TagState } from './markdown-reference.ts';

const specRoot = join(import.meta.dirname, '..', '..', '..', 'spec');
const schemaDir = join(specRoot, 'schemas', 'content');
const markdownDir = join(specRoot, 'markdown');

function readJson(path: string): unknown {
  return JSON.parse(readFileSync(path, 'utf8'));
}

// `allErrors` stays off: with it, Ajv evaluates every `oneOf` branch of the AST schema at every
// level, which is exponential in the nesting depth of the AST (6 nested inline levels take seconds,
// the 16 levels of `valid/inline-nesting-limit` do not finish). A failure still reports the first error.
const ajv = new Ajv2020({
  strict: true,
  strictRequired: false,
  allowUnionTypes: true,
  allErrors: false,
});
const schemaFiles = readdirSync(schemaDir)
  .filter((n) => n.endsWith('.schema.json'))
  .sort();
for (const file of schemaFiles) ajv.addSchema(readJson(join(schemaDir, file)) as object);

function validator(ref: string): ValidateFunction {
  const validate = ajv.getSchema(`content/v1/${ref}`);
  if (validate === undefined) throw new Error(`schema not registered: ${ref}`);
  return validate;
}

function assertValid(validate: ValidateFunction, data: unknown, label: string): void {
  const ok = validate(data);
  if (!ok) throw new Error(`${label}: ${JSON.stringify(validate.errors, null, 1)}`);
}

// ------------------------------------------------------------------ fixture loading

interface Position {
  line: number;
  column: number;
  offset: number;
}
interface ExpectedError {
  code: string;
  rule: string;
  location: { start: Position; end: Position };
  details?: Record<string, unknown>;
}
interface Fixture {
  folder: 'valid' | 'invalid';
  name: string;
  input: string;
  expected: {
    id: string;
    title: string;
    refs: string[];
    profile: 'body' | 'summary';
    dialect_version: string;
    context?: unknown;
    result:
      | { ok: true; ast: AstNode }
      | { ok: false; errors: ExpectedError[]; errors_truncated: boolean };
  };
}

function loadFixtures(): Fixture[] {
  const out: Fixture[] = [];
  for (const folder of ['valid', 'invalid'] as const) {
    const dir = join(markdownDir, 'fixtures', folder);
    for (const file of readdirSync(dir).sort()) {
      if (!file.endsWith('.expected.json')) continue;
      const name = file.slice(0, -'.expected.json'.length);
      out.push({
        folder,
        name,
        input: readFileSync(join(dir, `${name}.md`), 'utf8'),
        expected: readJson(join(dir, file)) as Fixture['expected'],
      });
    }
  }
  return out;
}

const fixtures = loadFixtures();
const validFixtures = fixtures.filter((f) => f.folder === 'valid');
const invalidFixtures = fixtures.filter((f) => f.folder === 'invalid');

function astOf(fixture: Fixture): AstNode {
  if (!fixture.expected.result.ok) throw new Error(`${fixture.name} is not a valid fixture`);
  return fixture.expected.result.ast;
}

function fixtureByRef(ref: string): Fixture {
  const found = fixtures.find((f) => `${f.folder}/${f.name}` === ref);
  if (found === undefined) throw new Error(`unknown fixture ${ref}`);
  return found;
}

// ------------------------------------------------------------------ schemas

describe('content schemas (JSON Schema 2020-12, strict)', () => {
  it('registers every schema with a stable relative $id', () => {
    expect(schemaFiles).toEqual([
      'ast.schema.json',
      'citation.schema.json',
      'coverage.schema.json',
      'fixture-case.schema.json',
      'source-pins.schema.json',
      'validation-context.schema.json',
      'validation-error.schema.json',
      'vectors.schema.json',
    ]);
    for (const file of schemaFiles) {
      const schema = readJson(join(schemaDir, file)) as { $id: string; $schema: string };
      expect(schema.$id).toBe(`content/v1/${file}`);
      expect(schema.$schema).toBe('https://json-schema.org/draft/2020-12/schema');
    }
  });
});

// ------------------------------------------------------------------ fixtures vs schema

describe('fixtures', () => {
  const fixtureSchema = validator('fixture-case.schema.json');

  it('has valid and invalid fixtures', () => {
    expect(validFixtures.length).toBeGreaterThanOrEqual(20);
    expect(invalidFixtures.length).toBeGreaterThanOrEqual(40);
  });

  it.each(fixtures.map((f) => [`${f.folder}/${f.name}`, f] as const))(
    '%s validates against its schemas',
    (_n, f) => {
      assertValid(fixtureSchema, f.expected, `${f.folder}/${f.name}`);
      expect(f.expected.id).toBe(f.name);
      expect(f.expected.result.ok).toBe(f.folder === 'valid');
      expect(f.expected.dialect_version === '1.0' || f.name === 'unsupported-dialect-version').toBe(
        true,
      );
      expect(f.input).not.toContain('\r');
      expect(f.input.startsWith('\ufeff')).toBe(false);
      if (f.expected.context !== undefined)
        assertValid(validator('validation-context.schema.json'), f.expected.context, 'context');
      if (f.expected.result.ok) {
        expect(f.expected.result.ast.profile).toBe(f.expected.profile);
        expect(f.expected.result.ast.dialect_version).toBe(f.expected.dialect_version);
      }
    },
  );
});

// ------------------------------------------------------------------ coverage of constructs

function walk(node: unknown, visit: (n: Record<string, unknown>) => void): void {
  if (Array.isArray(node)) {
    for (const n of node) walk(n, visit);
  } else if (typeof node === 'object' && node !== null) {
    const record = node as Record<string, unknown>;
    if (typeof record['type'] === 'string') visit(record);
    const isCitation = record['type'] === 'citation' || record['type'] === 'citation_block';
    for (const [key, value] of Object.entries(record)) {
      if (isCitation && key === 'target') continue; // {type:'section'|'claim'} is a reference, not a node
      walk(value, visit);
    }
  }
}

function schemaNodeTypes(): string[] {
  const ast = readJson(join(schemaDir, 'ast.schema.json')) as {
    $defs: Record<string, { properties?: Record<string, { const?: string }> }>;
  };
  const types = new Set<string>();
  for (const [name, def] of Object.entries(ast.$defs)) {
    if (name.startsWith('summary_') || name === 'document') continue;
    const t = def.properties?.['type']?.const;
    if (t !== undefined) types.add(t);
  }
  return [...types].sort();
}

describe('fixture coverage', () => {
  const seen = new Set<string>();
  const kinds = new Set<string>();
  const stances = new Set<string>();
  const locatorKeys = new Set<string>();
  const linkKinds = new Set<string>();
  const calloutKinds = new Set<string>();
  const aligns = new Set<string>();
  const flags = new Set<string>();
  for (const f of validFixtures) {
    walk(astOf(f), (n) => {
      const type = n['type'] as string;
      seen.add(type);
      if (type === 'citation' || type === 'citation_block') {
        kinds.add(n['kind'] as string);
        stances.add(n['stance'] as string);
        for (const s of n['sources'] as { locator: Record<string, unknown> | null }[]) {
          for (const key of Object.keys(s.locator ?? {})) locatorKeys.add(key);
          if (s.locator === null) flags.add('citation_without_locator');
        }
        if (n['note'] !== null) flags.add('citation_note');
        if (n['target'] !== undefined && (n['target'] as { type: string }).type === 'claim')
          flags.add('claim_target');
      }
      if (type === 'internal_link') linkKinds.add((n['target'] as { kind: string }).kind);
      if (type === 'callout') calloutKinds.add(n['kind'] as string);
      if (type === 'table') for (const a of n['align'] as (string | null)[]) aligns.add(String(a));
      if (type === 'image') flags.add(n['decorative'] === true ? 'image_decorative' : 'image_alt');
      if (type === 'video') flags.add(n['media_id'] === null ? 'video_external' : 'video_local');
      if (type === 'list')
        flags.add(
          `${n['ordered'] === true ? 'ordered' : 'bullet'}_${n['tight'] === true ? 'tight' : 'loose'}`,
        );
      if (type === 'code_block') flags.add(n['lang'] === null ? 'code_no_lang' : 'code_lang');
    });
    if (f.expected.profile === 'summary') flags.add('summary_profile');
  }

  it('exercises every AST node type of the schema', () => {
    expect([...seen].filter((t) => t !== 'document').sort()).toEqual(schemaNodeTypes());
  });

  it('exercises every enumerated value and optional shape', () => {
    const citation = readJson(join(schemaDir, 'citation.schema.json')) as {
      $defs: {
        kind: { enum: string[] };
        stance: { enum: string[] };
        locator: { properties: Record<string, unknown> };
      };
    };
    expect([...kinds].sort()).toEqual([...citation.$defs.kind.enum].sort());
    expect([...stances].sort()).toEqual([...citation.$defs.stance.enum].sort());
    expect([...locatorKeys].sort()).toEqual(Object.keys(citation.$defs.locator.properties).sort());
    expect([...linkKinds].sort()).toEqual(['article', 'objective', 'path', 'section', 'source']);
    expect([...calloutKinds].sort()).toEqual(['important', 'note', 'tip', 'warning']);
    expect([...aligns].sort()).toEqual(['center', 'left', 'null', 'right']);
    for (const flag of [
      'citation_without_locator',
      'citation_note',
      'claim_target',
      'image_decorative',
      'image_alt',
      'video_external',
      'video_local',
      'ordered_tight',
      'ordered_loose',
      'bullet_tight',
      'bullet_loose',
      'code_no_lang',
      'code_lang',
      'summary_profile',
    ]) {
      expect(flags, flag).toContain(flag);
    }
  });

  it('has at least one invalid fixture for every error class and none for unknown classes', () => {
    const verr = readJson(join(schemaDir, 'validation-error.schema.json')) as {
      $defs: { code: { enum: string[] } };
    };
    const codes = new Set<string>();
    for (const f of invalidFixtures) {
      if (!f.expected.result.ok) for (const e of f.expected.result.errors) codes.add(e.code);
    }
    expect([...codes].sort()).toEqual([...verr.$defs.code.enum].sort());
  });
});

// ------------------------------------------------------------------ located errors

const SPAN_SHAPE: Record<string, RegExp> = {
  invalid_character: /^(\p{Cc}|&#[xX]?[0-9a-fA-F]+;)$/u,
  unsupported_dialect_version: /^$/,
  raw_html: /^<$/,
  heading_not_allowed: /^(#{1,6}( [^\n]*)?|[^\n]+\n(=+|-+))$/,
  indented_code_not_allowed: /^\S([^\n]*\S)?$/,
  markdown_image_not_allowed: /^!\[[^\n]*\]\([^\n]*\)$/,
  reference_definition_not_allowed: /^\[[^\]\n]+\]:\s*\S+$/,
  link_title_not_allowed: /^\[[^\n]*\]\([^\n]* "[^"\n]*"\)$/,
  url_scheme_not_allowed: /^[A-Za-z][A-Za-z0-9+.-]*:\S*$/,
  invalid_url: /^[^\n]+$/,
  invalid_internal_link: /^noetelia:\S+$/,
  unterminated_fence: /^(```|~~~)\S*$/,
  invalid_code_info: /^\S.*$/,
  unterminated_math_block: /^\$\$$/,
  table_column_mismatch: /^\|[^\n]*\|$/,
  unknown_directive: /^:{1,3}[a-z][a-z0-9_-]*$/,
  malformed_directive: /^(:{1,3}[a-z][a-z0-9_-]*|:{3,})$/,
  directive_context: /^:{1,3}[a-z][a-z0-9_-]*$/,
  unterminated_container: /^:{3,}[a-z][a-z0-9_-]*$/,
  nested_claim: /^:{1,3}claim$/,
  citation_missing_anchor: /^::?cite$/,
  unknown_attribute: /^[a-z][a-z0-9_-]*=\S+$/,
  invalid_attribute_value: /^[a-z][a-z0-9_-]*(=("([^"\\]|\\.)*"|[A-Za-z0-9_.-]+))?$/,
  duplicate_attribute: /^[a-z][a-z0-9_-]*=\S+$/,
  conflicting_attributes: /^[a-z][a-z0-9_-]*(=("([^"\\]|\\.)*"|[A-Za-z0-9_.-]+))?$/,
  duplicate_id: /^id=[0-9a-f-]+$/,
  invalid_source_reference: /^src="[^"]*"$/,
  invalid_locator: /^src="noetelia:source\/[^"#]+#[^"]*"$/,
  media_kind_mismatch: /^media=[0-9a-f-]+$/,
  video_provider_not_allowed: /^url="https:\/\/[^"]+"$/,
  id_conflict: /^id=[0-9a-f-]+$/,
};
const DIRECTIVE_OPENING = /^(:{1,3}[a-z][a-z0-9_-]*(\[[^\n]*\])?(\{[^\n]*\})?)$/;
for (const code of [
  'missing_attribute',
  'missing_label',
  'citation_sources_count',
  'citation_passage',
]) {
  SPAN_SHAPE[code] = DIRECTIVE_OPENING;
}

const LAYER_2 = new Set([
  'unknown_reference',
  'media_kind_mismatch',
  'video_provider_not_allowed',
  'id_conflict',
]);

function locate(cps: string[], offset: number): { line: number; column: number } {
  let line = 1;
  let lineStart = 0;
  for (let i = 0; i < offset; i++) {
    if (cps[i] === '\n') {
      line += 1;
      lineStart = i + 1;
    }
  }
  return { line, column: offset - lineStart + 1 };
}

describe('invalid fixtures: located errors', () => {
  it.each(invalidFixtures.map((f) => [f.name, f] as const))('%s', (_n, f) => {
    const result = f.expected.result;
    if (result.ok) throw new Error('expected errors');
    const cps = Array.from(f.input); // code points, as the specification counts positions
    expect(result.errors.length).toBeGreaterThan(0);
    // §7.2: the first 100 errors of the sorted list; only the cap fixture is truncated
    expect(result.errors_truncated).toBe(f.name === 'errors-truncated');
    if (f.name === 'errors-truncated') expect(result.errors).toHaveLength(100);
    let previous: [number, number, string] = [-1, -1, ''];
    for (const e of result.errors) {
      const { start, end } = e.location;
      expect(end.offset, `${e.code} end`).toBeGreaterThanOrEqual(start.offset);
      expect(end.offset).toBeLessThanOrEqual(cps.length);
      expect({ line: start.line, column: start.column }, `${e.code} start`).toEqual(
        locate(cps, start.offset),
      );
      expect({ line: end.line, column: end.column }, `${e.code} end`).toEqual(
        locate(cps, end.offset),
      );
      const span = cps.slice(start.offset, end.offset).join('');
      const shape = SPAN_SHAPE[e.code];
      if (shape !== undefined) expect(span, `${e.code} span`).toMatch(shape);
      else expect(span.length, `${e.code} span`).toBeGreaterThan(0);
      // errors are ordered by (start offset, end offset, rule)
      const key: [number, number, string] = [start.offset, end.offset, e.rule];
      const order =
        key[0] - previous[0] ||
        key[1] - previous[1] ||
        (key[2] < previous[2] ? -1 : key[2] > previous[2] ? 1 : 0);
      expect(order, `${e.code} order`).toBeGreaterThanOrEqual(0);
      previous = key;
      if (LAYER_2.has(e.code))
        expect(f.expected.context, `${e.code} needs a context`).toBeDefined();
    }
    // layer 2 runs only when layer 1 is clean
    const codes = result.errors.map((e) => e.code);
    if (codes.some((c) => LAYER_2.has(c))) expect(codes.every((c) => LAYER_2.has(c))).toBe(true);
  });
});

// ------------------------------------------------------------------ rules JSON Schema cannot express

const BLANK = (n: AstNode): boolean =>
  n.type === 'softbreak' ||
  n.type === 'hardbreak' ||
  (n.type === 'text' && (n.value ?? '').trim() === '');

function checkAst(root: AstNode): string[] {
  const problems: string[] = [];
  const ids = new Set<string>();

  const labelNodes = (nodes: AstNode[] | undefined, where: string): void => {
    for (const n of nodes ?? []) {
      walk(n, (x) => {
        if (['citation', 'claim_span'].includes(x['type'] as string)) {
          problems.push(`${where} contains ${x['type'] as string}`);
        }
      });
    }
  };

  const breakFree = (nodes: AstNode[] | undefined, where: string): void => {
    for (const n of nodes ?? []) {
      walk(n, (x) => {
        if (x['type'] === 'softbreak' || x['type'] === 'hardbreak')
          problems.push(`break in ${where}`);
      });
    }
  };

  const children = (
    nodes: AstNode[],
    claim: string | null,
    inLink: boolean,
    blocks: boolean,
  ): void => {
    nodes.forEach((node, index) => {
      if (
        node.id !== undefined &&
        ['claim_span', 'claim_block', 'citation', 'citation_block'].includes(node.type)
      ) {
        if (ids.has(node.id)) problems.push(`duplicate id ${node.id}`);
        ids.add(node.id);
      }
      if (node.type === 'citation' || node.type === 'citation_block') {
        const a = node.anchor;
        const expectedTarget = claim === null ? { type: 'section' } : { type: 'claim', id: claim };
        if (JSON.stringify(node.target) !== JSON.stringify(expectedTarget))
          problems.push(`target of ${node.id ?? '?'}`);
        if (inLink) problems.push('citation inside link');
        if (a === undefined || a.start < 0 || a.start >= a.end || a.end > index) {
          problems.push(`anchor of ${node.id ?? '?'} out of range`);
        } else {
          const covered = nodes.slice(a.start, a.end);
          if (covered.some((c) => c.type === 'citation' || c.type === 'citation_block'))
            problems.push(`anchor of ${node.id ?? '?'} covers a citation`);
          if (node.type === 'citation_block' && a.end - a.start !== 1)
            problems.push('block citation anchors exactly one block');
          if (node.type === 'citation' && covered.every(BLANK))
            problems.push(`anchor of ${node.id ?? '?'} is blank`);
        }
      }
      if (inLink && ['link', 'internal_link', 'claim_span'].includes(node.type)) {
        problems.push(`${node.type} inside link text`);
      }
      if (node.type === 'text') {
        const next = nodes[index + 1];
        if ((node.value ?? '') === '') problems.push('empty text');
        if (next?.type === 'text') {
          const boundary = nodes.some(
            (c) => c.type === 'citation' && c.anchor?.start === index + 1,
          );
          if (!boundary)
            problems.push(`adjacent text nodes at ${String(index)} not split by a citation span`);
        }
      }
      if (blocks && node.type === 'claim_block' && claim !== null) problems.push('nested claim');
      if (!blocks && node.type === 'claim_span' && claim !== null) problems.push('nested claim');
      if (node.type === 'table') {
        const width = (node as unknown as { align: unknown[] }).align.length;
        (node.children ?? []).forEach((row, r) => {
          if ((row as unknown as { header: boolean }).header !== (r === 0))
            problems.push('table header row must be first only');
          if ((row.children ?? []).length !== width) problems.push('table row width');
        });
      }
      if (node.type === 'image' || node.type === 'audio' || node.type === 'video')
        labelNodes(node.caption, 'caption');
      if (node.type === 'callout') labelNodes(node.title as AstNode[], 'callout title');
      if (node.type === 'details') labelNodes(node.summary, 'details summary');
      // §4.6: table cells and labels are single-line
      if (node.type === 'image' || node.type === 'audio' || node.type === 'video')
        breakFree(node.caption, 'caption');
      if (node.type === 'callout') breakFree(node.title as AstNode[], 'callout title');
      if (node.type === 'details') breakFree(node.summary, 'details summary');
      // recurse
      const nextClaim =
        node.type === 'claim_span' || node.type === 'claim_block' ? (node.id ?? null) : claim;
      const nextLink = inLink || node.type === 'link' || node.type === 'internal_link';
      if (node.type === 'table') {
        for (const row of node.children ?? [])
          for (const cell of row.children ?? []) {
            breakFree(cell.children, 'table cell');
            children(cell.children ?? [], nextClaim, nextLink, false);
          }
      } else if (node.children !== undefined) {
        const childrenAreBlocks = [
          'document',
          'blockquote',
          'list',
          'list_item',
          'callout',
          'details',
          'claim_block',
        ].includes(node.type);
        children(node.children, nextClaim, nextLink, childrenAreBlocks);
      }
    });
  };
  children(root.children ?? [], null, false, true);
  return problems;
}

function plainText(nodes: AstNode[]): string {
  return nodes
    .map((n) => (n.type === 'text' ? (n.value ?? '') : plainText(n.children ?? [])))
    .join('');
}

/** Anchor rules of provenance-1.md §3 checked against the form the input source uses (wrapped, bare, block). */
function anchorProblems(root: AstNode, input: string): string[] {
  const problems: string[] = [];
  const labels = new Map<string, string | undefined>();
  for (const m of input.matchAll(/:cite(?:\[(?<label>[^\]\n]*)\])?\{id=(?<id>[0-9a-f-]{36})/g)) {
    labels.set(m.groups?.['id'] ?? '', m.groups?.['label']);
  }
  const visit = (node: AstNode): void => {
    const nodes = node.children ?? [];
    nodes.forEach((n, k) => {
      if ((n.type === 'citation' || n.type === 'citation_block') && n.anchor !== undefined) {
        const id = n.id ?? '';
        const previous = nodes
          .slice(0, k)
          .findLastIndex((c) => c.type === 'citation' || c.type === 'citation_block');
        const prior = previous >= 0 ? nodes[previous] : undefined;
        const label = labels.get(id);
        const want = (start: number, end: number): void => {
          if (n.anchor?.start !== start || n.anchor.end !== end) {
            problems.push(
              `anchor of ${id} is ${JSON.stringify(n.anchor)}, expected [${String(start)},${String(end)})`,
            );
          }
        };
        if (n.type === 'citation_block') {
          if (
            prior?.type === 'citation_block' &&
            previous === k - 1 &&
            prior.anchor !== undefined
          ) {
            want(prior.anchor.start, prior.anchor.end);
          } else want(k - 1, k);
        } else if (label !== undefined && label !== '') {
          want(n.anchor.start, k);
          const text = plainText(nodes.slice(n.anchor.start, k));
          if (text !== label.replace(/[*_`]/g, ''))
            problems.push(`wrapped span of ${id} is "${text}", label is "${label}"`);
        } else if (nodes.slice(previous + 1, k).every(BLANK)) {
          if (prior?.anchor === undefined)
            problems.push(`bare citation ${id} has nothing to support`);
          else want(prior.anchor.start, prior.anchor.end);
        } else want(previous + 1, k);
      }
      visit(n);
    });
  };
  visit(root);
  return problems;
}

describe('expected ASTs satisfy the rules JSON Schema cannot express', () => {
  it.each(validFixtures.map((f) => [f.name, f] as const))('%s', (_n, f) => {
    expect(checkAst(astOf(f))).toEqual([]);
    expect(anchorProblems(astOf(f), f.input)).toEqual([]);
    // every identifier in the AST is written in the input source
    walk(astOf(f), (n) => {
      for (const key of ['id', 'media_id']) {
        const v = n[key];
        if (typeof v === 'string') expect(f.input, `${key} ${v}`).toContain(v);
      }
      if (typeof n['source_id'] === 'string') expect(f.input).toContain(n['source_id']);
    });
  });

  it('detects violations (the checker is not vacuous)', () => {
    const base = astOf(fixtureByRef('valid/citation-anchoring'));
    const mutated = structuredClone(base);
    const first = (mutated.children ?? [])[0];
    const cite = (first?.children ?? []).find((c) => c.type === 'citation');
    if (cite?.anchor === undefined) throw new Error('fixture changed');
    cite.anchor = { start: 0, end: 5 };
    expect(checkAst(mutated).length).toBeGreaterThan(0);
    const wrong = structuredClone(astOf(fixtureByRef('valid/claims')));
    const span = ((wrong.children ?? [])[0]?.children ?? [])[0];
    const inner = (span?.children ?? []).find((c) => c.type === 'citation');
    if (inner === undefined) throw new Error('fixture changed');
    inner.target = { type: 'section' };
    expect(checkAst(wrong)).toContain(`target of ${inner.id ?? ''}`);
  });
});

// ------------------------------------------------------------------ the contract schemas are not vacuous

describe('error details are closed and checked per code (§7.4)', () => {
  const validate = validator('validation-error.schema.json#/$defs/expected_error');
  const location = {
    start: { line: 1, column: 1, offset: 0 },
    end: { line: 1, column: 2, offset: 1 },
  };
  const rules = (() => {
    const verr = readJson(join(schemaDir, 'validation-error.schema.json')) as {
      $defs: { code: { enum: string[] } };
    };
    return new Map(
      verr.$defs.code.enum.map((c, i) => [c, `NMD-E${String(i + 1).padStart(3, '0')}`]),
    );
  })();
  const err = (code: string, details?: unknown): unknown => ({
    code,
    rule: rules.get(code),
    location,
    ...(details === undefined ? {} : { details }),
  });
  const id = '0190a8c4-5e2b-7c3d-8a1f-a47000000001';

  it.each<[string, string, unknown]>([
    ['invalid_url', 'reason outside the enumeration', { reason: 'nope' }],
    ['invalid_url', 'an extra key', { reason: 'relative', extra: 1 }],
    ['invalid_url', 'missing details', undefined],
    ['limit_exceeded', 'missing details', undefined],
    ['limit_exceeded', 'wrong max for the limit', { limit: 'nesting_depth', max: 17 }],
    ['raw_html', 'details on a code without details', { anything: true }],
    ['invalid_source_reference', 'details on a code without details', {}],
    ['url_scheme_not_allowed', 'an allowed scheme', { scheme: 'https' }],
    ['url_scheme_not_allowed', 'a non-normalized scheme', { scheme: 'JavaScript' }],
    ['unknown_directive', 'a registered directive name', { directive: 'cite' }],
    ['directive_context', 'an unregistered directive', { directive: 'foo', reason: 'wrong_form' }],
    [
      'invalid_attribute_value',
      'src (has its own errors)',
      { directive: 'cite', attribute: 'src' },
    ],
    [
      'invalid_attribute_value',
      'an attribute of another directive',
      { directive: 'audio', attribute: 'alt' },
    ],
    [
      'missing_attribute',
      'an attribute the registry does not require',
      { directive: 'image', attribute: 'alt' },
    ],
    ['duplicate_attribute', 'src (repeatable)', { directive: 'cite', attribute: 'src' }],
    [
      'conflicting_attributes',
      'reversed names',
      { directive: 'image', attributes: ['decorative', 'alt'] },
    ],
    ['missing_label', 'a directive whose label is optional', { directive: 'image' }],
    ['duplicate_id', 'an unknown entity', { entity: 'section', id }],
    ['citation_sources_count', 'one quote source', { kind: 'quote', count: 1 }],
    ['citation_sources_count', 'ten synthesis sources', { kind: 'synthesis', count: 10 }],
    ['invalid_locator', 'unknown_key without key', { reason: 'unknown_key' }],
    ['invalid_locator', 'empty with a key', { reason: 'empty', key: 'pages' }],
    ['invalid_locator', 'range_order on pages', { reason: 'range_order', key: 'pages' }],
    ['invalid_locator', 'unknown_key naming a known key', { reason: 'unknown_key', key: 'pages' }],
    [
      'media_kind_mismatch',
      'equal expected and actual',
      { id, expected: 'image', actual: 'image' },
    ],
    ['unknown_reference', 'a malformed id', { kind: 'media', id: 'x' }],
    ['video_provider_not_allowed', 'an upper-case host', { host: 'Example.org' }],
  ])('rejects %s: %s', (code, _why, details) => {
    expect(validate(err(code, details))).toBe(false);
  });

  it.each<[string, unknown]>([
    ['invalid_url', { reason: 'too_long' }],
    ['limit_exceeded', { limit: 'table_columns', max: 32 }],
    ['raw_html', undefined],
    ['url_scheme_not_allowed', { scheme: 'javascript' }],
    ['unknown_directive', { directive: 'foo' }],
    ['missing_attribute', { directive: 'video', attribute: 'media_or_url' }],
    ['conflicting_attributes', { directive: 'video', attributes: ['media', 'url'] }],
    ['citation_sources_count', { kind: 'synthesis', count: 11 }],
    ['invalid_locator', { reason: 'empty' }],
    ['invalid_locator', { reason: 'invalid_value' }],
    ['invalid_locator', { reason: 'invalid_value', key: 'pages' }],
    ['invalid_locator', { reason: 'unknown_key', key: 'line' }],
    ['media_kind_mismatch', { id, expected: 'image', actual: 'video' }],
  ])('accepts %s %j', (code, details) => {
    const ok = validate(err(code, details));
    if (!ok) throw new Error(JSON.stringify(validate.errors));
  });
});

describe('the AST schema enforces the character and URL rules (§2.3, §4.5, §5.2)', () => {
  const validate = validator('ast.schema.json');
  const doc = (...children: unknown[]): unknown => ({
    type: 'document',
    dialect_version: '1.0',
    profile: 'body',
    children,
  });
  const para = (...children: unknown[]): unknown => ({ type: 'paragraph', children });
  const text = (value: string): unknown => ({ type: 'text', value });
  const link = (url: string): unknown => ({ type: 'link', url, children: [text('x')] });
  const media = '0190a8c4-5e2b-7c3d-8a1f-ed1000000001';
  const image = (extra: Record<string, unknown>): unknown => ({
    type: 'image',
    media_id: media,
    alt: 'a',
    decorative: false,
    caption: [],
    attribution: null,
    licence: null,
    ...extra,
  });

  it.each<[string, unknown]>([
    ['an upper-case URL scheme (stored lower-cased)', doc(para(link('HTTPS://example.org')))],
    ['a space in a URL', doc(para(link('https://example.org/a b')))],
    ['a character outside the allowed URL set', doc(para(link('https://example.org/a<b')))],
    ['a NUL character in text', doc(para(text('a\u0000b')))],
    ['a C1 control character in text', doc(para(text('a\u0085b')))],
    ['a line break in alt text', doc(image({ alt: 'a\nb' }))],
    ['a line break in an attribution', doc(image({ attribution: 'a\nb' }))],
    ['a line break in a licence', doc(image({ licence: 'a\nb' }))],
    [
      'a line break in an audio title',
      doc({ type: 'audio', media_id: media, title: 'a\nb', caption: [] }),
    ],
  ])('rejects %s', (_why, ast) => {
    expect(validate(ast)).toBe(false);
  });

  it('accepts TAB and LF where the rules allow them', () => {
    const ok = validate(
      doc(para(text('a\tb\nc')), { type: 'code_block', lang: null, value: 'x\n\ty' }),
    );
    if (!ok) throw new Error(JSON.stringify(validate.errors));
  });

  it('rejects a table cell break and a caption break in the reference checker', () => {
    const cell = (child: AstNode): AstNode =>
      ({
        type: 'document',
        children: [
          {
            type: 'table',
            align: [null],
            children: [
              {
                type: 'table_row',
                header: true,
                children: [{ type: 'table_cell', children: [child] }],
              },
            ],
          },
        ],
      }) as unknown as AstNode;
    expect(checkAst(cell({ type: 'softbreak' }))).toContain('break in table cell');
    expect(checkAst(cell({ type: 'text', value: 'x' }))).not.toContain('break in table cell');
  });
});

// ------------------------------------------------------------------ vectors

function vectorFile(name: string): { suite: string; spec_version: string; cases: unknown[] } {
  return readJson(join(markdownDir, 'vectors', `${name}.json`)) as {
    suite: string;
    spec_version: string;
    cases: unknown[];
  };
}

describe('provenance coverage vectors', () => {
  const file = vectorFile('coverage');
  const validate = validator('vectors.schema.json#/$defs/coverage_vectors');
  const coverageSchema = validator('coverage.schema.json');

  it('validate against their schema', () => {
    assertValid(validate, file, 'coverage.json');
  });

  it.each(
    (file.cases as { id: string; inputs: string[]; expected: unknown }[]).map(
      (c) => [c.id, c] as const,
    ),
  )('%s', (_n, c) => {
    let eligible = 0;
    let cited = 0;
    for (const ref of c.inputs) {
      const counts = sectionCounts(astOf(fixtureByRef(ref)));
      eligible += counts.eligible;
      cited += counts.cited;
    }
    const result = coverageOf({ eligible, cited });
    assertValid(coverageSchema, result, c.id);
    expect(result).toEqual(c.expected);
  });

  it('covers every state and the half-up rounding rule', () => {
    const cases = file.cases as {
      expected: { state: string; eligible: number; uncited: number };
    }[];
    expect(new Set(cases.map((c) => c.expected.state))).toEqual(
      new Set(['no_eligible_content', 'fully_cited', 'partially_cited', 'uncited']),
    );
    expect(
      cases.some(
        (c) =>
          c.expected.eligible > 0 &&
          (200 * c.expected.uncited) % c.expected.eligible === 0 &&
          ((200 * c.expected.uncited) / c.expected.eligible) % 2 === 1,
      ),
    ).toBe(true);
  });
});

describe('source pin vectors', () => {
  const file = vectorFile('source-pins');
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

  it('validate against their schema, and pins validate against the pins schema', () => {
    assertValid(
      validator('vectors.schema.json#/$defs/source_pin_vectors'),
      file,
      'source-pins.json',
    );
    const pinsSchema = validator('source-pins.schema.json');
    for (const c of file.cases as PinCase[]) {
      if (c.op === 'verify' || c.op === 'resolve') assertValid(pinsSchema, c.input.pins, c.id);
      if (c.op === 'compute' && 'pins' in (c.expected as object))
        assertValid(pinsSchema, (c.expected as { pins: unknown }).pins, c.id);
    }
  });

  it.each((file.cases as PinCase[]).map((c) => [c.id, c] as const))('%s', (_n, c) => {
    switch (c.op) {
      case 'compute':
        expect(
          computePins(astOf(fixtureByRef(c.input.fixture)), c.input.current_revisions),
        ).toEqual(c.expected);
        break;
      case 'verify':
        expect(verifyPins(astOf(fixtureByRef(c.input.fixture)), c.input.pins)).toEqual(c.expected);
        break;
      case 'resolve':
        expect(
          resolvePin(
            c.input.pins,
            c.input.retained_revisions,
            c.input.current_revisions,
            c.input.source_id,
          ),
        ).toEqual(c.expected);
        break;
    }
  });
});

describe('name and alias vectors', () => {
  const file = vectorFile('names');
  type NameCase =
    | { id: string; op: 'normalize'; input: { name: string }; expected: unknown }
    | { id: string; op: 'apply'; state: TagState; operation: Operation; expected: unknown };

  it('validate against their schema', () => {
    assertValid(validator('vectors.schema.json#/$defs/name_vectors'), file, 'names.json');
  });

  it.each((file.cases as NameCase[]).map((c) => [c.id, c] as const))('%s', (_n, c) => {
    if (c.op === 'normalize') {
      expect(normalizeName(c.input.name)).toEqual(c.expected);
    } else {
      expect(applyOperation(c.state, c.operation)).toEqual(c.expected);
    }
  });
});

// ------------------------------------------------------------------ prose consistency

function normativeDocs(): { name: string; text: string }[] {
  return readdirSync(markdownDir)
    .filter((n) => n.endsWith('.md'))
    .sort()
    .map((name) => ({ name, text: readFileSync(join(markdownDir, name), 'utf8') }));
}

describe('specification prose', () => {
  const docs = normativeDocs();
  const all = docs.map((d) => d.text).join('\n');

  it('has the four documents', () => {
    expect(docs.map((d) => d.name)).toEqual([
      'README.md',
      'names-1.md',
      'noetelia-markdown-1.md',
      'provenance-1.md',
    ]);
  });

  it('leaves no open or proposed marker for BR-24 topics', () => {
    expect(all).not.toMatch(/\[(Open|Proposed)/);
  });

  it('lists every error class with its rule identifier in the error catalogue', () => {
    const verr = readJson(join(schemaDir, 'validation-error.schema.json')) as {
      $defs: { code: { enum: string[] } };
    };
    const catalogue = docs.find((d) => d.name === 'noetelia-markdown-1.md')?.text ?? '';
    const rules = new Map<string, string>();
    for (const f of invalidFixtures) {
      if (!f.expected.result.ok)
        for (const e of f.expected.result.errors) rules.set(e.code, e.rule);
    }
    for (const code of verr.$defs.code.enum) {
      const row = catalogue.split('\n').find((l) => l.startsWith(`| \`${code}\` |`));
      expect(row, `catalogue row for ${code}`).toBeDefined();
      expect(row, `rule id of ${code}`).toContain(rules.get(code) ?? 'missing');
    }
  });

  it('documents every AST node type', () => {
    const doc = docs.find((d) => d.name === 'noetelia-markdown-1.md')?.text ?? '';
    for (const type of schemaNodeTypes()) expect(doc, type).toContain(`\`${type}\``);
  });
});

// ------------------------------------------------------------------ line endings

describe('line-ending normalization (noetelia-markdown-1.md §2.2)', () => {
  it('normalizes CRLF, lone CR and mixed endings to LF and nothing else', () => {
    expect(normalizeLineEndings('a\r\nb\rc\nd\r\n\r\ne\r')).toBe('a\nb\nc\nd\n\ne\n');
    expect(normalizeLineEndings('a \t\r\n  b  ')).toBe('a \t\n  b  ');
    expect(normalizeLineEndings('\r\r\n\n')).toBe('\n\n\n');
  });

  it.each(fixtures.map((f) => [`${f.folder}/${f.name}`, f] as const))(
    '%s: the CRLF and CR forms of the input normalize to the fixture input, so the expected result (positions count the normalized source) is unchanged',
    (_n, f) => {
      expect(normalizeLineEndings(f.input.replace(/\n/g, '\r\n'))).toBe(f.input);
      expect(normalizeLineEndings(f.input.replace(/\n/g, '\r'))).toBe(f.input);
    },
  );
});
