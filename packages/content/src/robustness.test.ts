// Property and fuzz-style robustness tests: random and mutated sources must never make the parser
// throw, hang or break the invariants of the contract (determinism, line-ending independence,
// schema-valid ASTs, sorted and correctly located errors). Deterministic: seeded generator.

import { describe, expect, it } from 'vitest';

import { parse } from './index.ts';
import type { ParseOptions, ParseResult } from './index.ts';
import { checkAstRules } from './ast-rules.ts';
import { loadFixtures, schemaValidator, summarize } from './spec-fixtures.ts';

const validateAst = schemaValidator('ast');
const validateResult = schemaValidator('validation-error');

/** mulberry32: small, fast, seedable. */
function prng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const ID = '0190a8c4-5e2b-7c3d-8a1f-c17000000001';
const SRC = 'noetelia:source/0190a8c4-5e2b-7c3d-8a1f-50c000000001';

const TOKENS = [
  'a',
  'word',
  'Zeta',
  '12',
  ' ',
  '  ',
  '\t',
  '\n',
  '\n\n',
  '\n\n\n',
  '    ',
  '  \n',
  '\\',
  '\\\n',
  '*',
  '**',
  '***',
  '_',
  '__',
  '`',
  '``',
  '```',
  '~~~',
  '$',
  '$$',
  '$$\n',
  '\n$$',
  '<',
  '</',
  '<b>',
  '<a href=x>',
  '<!--',
  '<https://e.org>',
  '<a@b.co>',
  '[',
  ']',
  '[a]',
  '](',
  '(',
  ')',
  '[a](',
  '[a](https://e.org)',
  '[a](x)',
  '[a](<y z>)',
  '![',
  '![a](https://e.org/i.png)',
  '"t"',
  "'",
  '&',
  '&amp;',
  '&#35;',
  '&#0;',
  '&#xD800;',
  '&bogus;',
  '|',
  ' | ',
  '|---|',
  '|:-:|',
  '| a | b |',
  '\\|',
  '-',
  '- ',
  '* ',
  '+ ',
  '1. ',
  '2) ',
  '>',
  '> ',
  '>>',
  '#',
  '# ',
  '## x',
  '=',
  '===',
  '---',
  '___',
  '***\n',
  ':',
  '::',
  ':::',
  '::::',
  ':::\n',
  '::::\n',
  ':cite',
  ':claim',
  ':cite{',
  ':claim[',
  '}',
  '{',
  '=',
  'id=',
  `id=${ID}`,
  'kind=paraphrase',
  'kind=quote',
  'stance=background',
  `src="${SRC}"`,
  `src="${SRC}#pages=1..2"`,
  'passage="p"',
  'note="n"',
  `:cite{id=${ID} kind=paraphrase src="${SRC}"}`,
  `:claim[x]{id=${ID}}`,
  ':claim[x]{id=0190a8c4-5e2b-7c3d-8a1f-c1a000000009}',
  '::cite{',
  `\n::cite{id=${ID} kind=paraphrase src="${SRC}"}\n`,
  '[](https://e.org)',
  '[a <https://e.org> b](https://e.org)',
  '[<a@b.co>',
  '::image{media=0190a8c4-5e2b-7c3d-8a1f-ed1000000001 alt="x"}',
  '::image{decorative}',
  '::video{',
  ':::callout{kind=note}\n',
  ':::details[s]\n',
  ':::claim{id=0190a8c4-5e2b-7c3d-8a1f-c1a000000002}\n',
  '::image[c]{',
  '[x]: y',
  '[x]:',
  'noetelia:article/',
  '0190a8c4-5e2b-7c3d-8a1f-a47000000001',
  'javascript:',
  'https://e.org/',
  'mailto:a@b.co',
  '\u0000',
  '\u0007',
  '\u007f',
  '\u0085',
  '\ud800',
  'é',
  '😀',
  '\u00a0',
  '\u2028',
  '\ufeff',
  '\r',
  '\r\n',
];

function randomSource(rand: () => number): string {
  const n = 1 + Math.floor(rand() * 40);
  let out = '';
  for (let i = 0; i < n; i += 1) out += TOKENS[Math.floor(rand() * TOKENS.length)] ?? '';
  return out;
}

function mutate(source: string, rand: () => number): string {
  let s = source;
  const rounds = 1 + Math.floor(rand() * 4);
  for (let r = 0; r < rounds; r += 1) {
    const at = Math.floor(rand() * (s.length + 1));
    const kind = Math.floor(rand() * 6);
    if (kind === 0) s = s.slice(0, at) + s.slice(at + 1 + Math.floor(rand() * 5));
    else if (kind === 1)
      s = s.slice(0, at) + (TOKENS[Math.floor(rand() * TOKENS.length)] ?? '') + s.slice(at);
    else if (kind === 2) s = s.slice(0, at);
    else if (kind === 3) s = s.slice(0, at) + s.slice(Math.floor(rand() * (s.length + 1)));
    else if (kind === 4) s = s.slice(0, at) + s.slice(0, at);
    else s = s.replace(/\n/g, rand() < 0.5 ? '\n\n' : ' ');
  }
  return s;
}

/** Independent computation of the code-point position of a UTF-16 index of the normalized text. */
function expectedPosition(text: string, offset: number): { line: number; column: number } {
  let line = 1;
  let column = 1;
  let n = 0;
  for (const ch of text) {
    if (n === offset) break;
    n += 1;
    if (ch === '\n') {
      line += 1;
      column = 1;
    } else {
      column += 1;
    }
  }
  return { line, column };
}

const ALLOWED_TYPES = new Set([
  'document',
  'paragraph',
  'blockquote',
  'list',
  'list_item',
  'code_block',
  'math_block',
  'table',
  'table_row',
  'table_cell',
  'thematic_break',
  'callout',
  'details',
  'claim_block',
  'image',
  'audio',
  'video',
  'citation_block',
  'text',
  'emphasis',
  'strong',
  'code',
  'math_inline',
  'link',
  'internal_link',
  'softbreak',
  'hardbreak',
  'claim_span',
  'citation',
]);

function typesOf(node: unknown, out: Set<string>): void {
  if (Array.isArray(node)) {
    for (const child of node) typesOf(child, out);
  } else if (typeof node === 'object' && node !== null) {
    const record = node as Record<string, unknown>;
    if (
      typeof record['type'] === 'string' &&
      record['type'] !== 'section' &&
      record['type'] !== 'claim'
    ) {
      out.add(record['type']);
    }
    for (const [key, value] of Object.entries(record)) if (key !== 'target') typesOf(value, out);
  }
}

function checkInvariants(source: string, options: ParseOptions = {}): ParseResult {
  const result = parse(source, options);
  const again = parse(source, options);
  expect(again, 'deterministic').toEqual(result);
  expect(validateResult(result), summarize(validateResult.errors)).toBe(true);

  const normalized = source.replace(/^\ufeff/, '').replace(/\r\n?/g, '\n');
  if (result.ok) {
    expect(validateAst(result.ast), summarize(validateAst.errors)).toBe(true);
    // the rules of §6 that JSON Schema cannot express (links in links, anchors, ids, text merging)
    expect(checkAstRules(result.ast), JSON.stringify(source)).toEqual([]);
    expect(JSON.parse(JSON.stringify(result.ast))).toEqual(result.ast);
    const types = new Set<string>();
    typesOf(result.ast, types);
    for (const t of types) expect(ALLOWED_TYPES.has(t), `node type ${t}`).toBe(true);
  } else {
    expect(result.errors.length).toBeGreaterThanOrEqual(1);
    expect(result.errors.length).toBeLessThanOrEqual(100);
    const cps = Array.from(normalized).length;
    let previous: [number, number, string] | null = null;
    for (const e of result.errors) {
      const { start, end } = e.location;
      expect(start.offset).toBeLessThanOrEqual(end.offset);
      expect(end.offset).toBeLessThanOrEqual(cps);
      for (const p of [start, end]) {
        expect({ line: p.line, column: p.column }).toEqual(expectedPosition(normalized, p.offset));
      }
      const key: [number, number, string] = [start.offset, end.offset, e.rule];
      if (previous !== null) {
        const [a, b, c] = previous;
        const ordered =
          a < key[0] || (a === key[0] && (b < key[1] || (b === key[1] && c <= key[2])));
        expect(ordered, 'errors sorted by start, end, rule').toBe(true);
      }
      previous = key;
    }
  }
  // line-ending independence (§2.2): only meaningful when the source has no CR of its own
  if (!source.includes('\r')) {
    expect(parse(source.replace(/\n/g, '\r\n'), options)).toEqual(result);
    expect(parse(source.replace(/\n/g, '\r'), options)).toEqual(result);
  }
  return result;
}

describe('random sources', () => {
  it('keep the invariants of the contract (body profile)', () => {
    const rand = prng(20261208);
    let ok = 0;
    for (let i = 0; i < 2500; i += 1) {
      if (checkInvariants(randomSource(rand)).ok) ok += 1;
    }
    // the generator must reach both outcomes, or it tests nothing
    expect(ok).toBeGreaterThan(100);
    expect(ok).toBeLessThan(2400);
  });

  it('keep the invariants of the contract (summary profile)', () => {
    const rand = prng(8122026);
    for (let i = 0; i < 600; i += 1) checkInvariants(randomSource(rand), { profile: 'summary' });
  });
});

describe('mutated fixtures', () => {
  const fixtures = loadFixtures();

  it('keep the invariants of the contract', () => {
    const rand = prng(42);
    for (const fixture of fixtures) {
      const options: ParseOptions = {
        profile: fixture.profile,
        ...(fixture.context === undefined ? {} : { context: fixture.context }),
      };
      for (let i = 0; i < 25; i += 1) checkInvariants(mutate(fixture.input, rand), options);
    }
  });

  it('never accept a fixture that was made invalid by appending raw HTML', () => {
    for (const fixture of fixtures.filter((f) => f.folder === 'valid')) {
      const result = parse(`${fixture.input}\n\nx <script>alert(1)</script>`, {
        profile: fixture.profile,
      });
      expect(result.ok, fixture.name).toBe(false);
    }
  });

  it('tolerate leading and trailing blank lines', () => {
    for (const fixture of fixtures.filter((f) => f.folder === 'valid')) {
      const base = parse(fixture.input, { profile: fixture.profile });
      const padded = parse(`\n\n${fixture.input}\n\n`, { profile: fixture.profile });
      expect(base.ok, fixture.name).toBe(true);
      expect(padded.ok, fixture.name).toBe(true);
    }
  });
});
