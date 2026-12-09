// Hostile input (acceptance criterion 3, NFR-SEC-005): deep nesting, huge input and HTML/script
// injection are bounded and rejected safely, never executed and never turned into markup.

import { describe, expect, it } from 'vitest';

import { DEFAULT_MAX_SOURCE_LENGTH, SourceTooLargeError, parse } from './index.ts';
import type { ParseResult } from './index.ts';
import { schemaValidator } from './spec-fixtures.ts';

const validateAst = schemaValidator('ast');
const validateResult = schemaValidator('validation-error');

/** A generous bound: the cases below take well under a second; this only catches blow-ups. */
const TIME_LIMIT_MS = 10_000;

function timed(source: string): { result: ParseResult; ms: number } {
  const t0 = performance.now();
  const result = parse(source);
  return { result, ms: performance.now() - t0 };
}

function codesOf(result: ParseResult): string[] {
  return result.ok ? [] : result.errors.map((e) => e.code);
}

function walk(node: unknown, visit: (n: Record<string, unknown>) => void): void {
  if (Array.isArray(node)) {
    for (const child of node) walk(child, visit);
  } else if (typeof node === 'object' && node !== null) {
    visit(node as Record<string, unknown>);
    for (const value of Object.values(node)) walk(value, visit);
  }
}

describe('nesting depth (§2.5)', () => {
  const nestedQuotes = (depth: number): string => `${'>'.repeat(depth)} x`;

  it('accepts 16 levels of containers and rejects the 17th at its first token', () => {
    expect(parse(nestedQuotes(16)).ok).toBe(true);
    const result = parse(nestedQuotes(17));
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.errors).toHaveLength(1);
    expect(result.errors[0]).toMatchObject({
      code: 'limit_exceeded',
      details: { limit: 'nesting_depth', max: 16 },
      location: { start: { column: 17, offset: 16 }, end: { column: 18, offset: 17 } },
    });
  });

  it('counts list items and directive containers as levels too', () => {
    const lists = (depth: number): string =>
      Array.from({ length: depth }, (_, i) => `${' '.repeat(i * 2)}- x`).join('\n');
    expect(parse(lists(16)).ok).toBe(true);
    expect(codesOf(parse(lists(17)))).toEqual(['limit_exceeded']);

    const callouts = (depth: number): string => {
      const open = Array.from(
        { length: depth },
        (_, i) => `${':'.repeat(depth + 3 - i)}callout{kind=note}`,
      );
      const close = Array.from({ length: depth }, (_, i) => ':'.repeat(i + 4));
      return [...open, 'x', ...close].join('\n');
    };
    expect(parse(callouts(16)).ok).toBe(true);
    expect(codesOf(parse(callouts(17)))).toEqual(['limit_exceeded']);

    expect(codesOf(parse('> - '.repeat(9) + 'x'))).toEqual(['limit_exceeded']);
  });

  it('bounds inline nesting (emphasis, labels) with the same limit', () => {
    const nested = (n: number): string => `${'*a **'.repeat(n)}b${'** a*'.repeat(n)}`;
    expect(parse(nested(8)).ok).toBe(true);
    const deep = parse(nested(9));
    expect(codesOf(deep)).toContain('limit_exceeded');
    for (const n of [200, 20_000]) {
      const { result, ms } = timed(nested(n));
      expect(codesOf(result)).toContain('limit_exceeded');
      expect(ms).toBeLessThan(TIME_LIMIT_MS);
    }
    const labels = ':claim['.repeat(20_000);
    expect(codesOf(parse(labels))).toEqual(['malformed_directive']);
    const closed = `${':a['.repeat(5_000)}x${']'.repeat(5_000)}`;
    expect(codesOf(parse(closed))).toContain('limit_exceeded');
  });

  it('survives absurd depth without exhausting the stack', () => {
    for (const source of [
      '>'.repeat(500_000),
      '- '.repeat(250_000),
      `${'> - '.repeat(100_000)}x`,
      ':::a\n'.repeat(100_000),
      '['.repeat(500_000),
      '*'.repeat(500_000),
      `${'*_'.repeat(100_000)}x`,
    ]) {
      const { result, ms } = timed(source);
      expect(typeof result.ok).toBe('boolean');
      expect(ms).toBeLessThan(TIME_LIMIT_MS);
    }
  });
});

describe('huge input', () => {
  it('refuses a source above the size bound before parsing', () => {
    expect(() => parse('a'.repeat(DEFAULT_MAX_SOURCE_LENGTH + 1))).toThrow(SourceTooLargeError);
    expect(() => parse('a'.repeat(100), { maxSourceLength: 99 })).toThrow(SourceTooLargeError);
  });

  it('parses pathological sources of the maximum size in bounded time', () => {
    const max = DEFAULT_MAX_SOURCE_LENGTH;
    const sources: Record<string, string> = {
      brackets: '[a]'.repeat(max / 3),
      unmatchedLinks: '[a](x'.repeat(max / 5),
      parens: '[a]('.repeat(max / 4),
      backticks: '`a'.repeat(max / 2),
      dollars: '$a '.repeat(max / 3),
      lessThan: '<a '.repeat(max / 3),
      entities: '&#1;'.repeat(max / 4),
      directives: ':a{b="'.repeat(max / 6),
      fences: '```\n'.repeat(max / 4),
      tableRows: `|a|b|\n|-|-|\n${'|c|d|\n'.repeat((max - 20) / 6)}`,
      setext: 'a\n---\n'.repeat(max / 6),
      newlines: 'a\n'.repeat(max / 2),
      emphasis: '*a_'.repeat(max / 3),
      astral: '😀'.repeat(max / 2),
    };
    for (const [name, source] of Object.entries(sources)) {
      const { result, ms } = timed(source.slice(0, max));
      expect(typeof result.ok, name).toBe('boolean');
      expect(ms, name).toBeLessThan(TIME_LIMIT_MS);
      // (schema validation of megabyte-sized ASTs is Ajv's cost, not the parser's: errors only)
      if (!result.ok) expect(validateResult(result), name).toBe(true);
    }
  });

  it('parses many openers followed by many finished links in bounded time', () => {
    // link and autolink deactivation of the enclosing openers and the emphasis pass at each
    // link must not walk the whole bracket or delimiter stack (quadratic otherwise)
    const max = DEFAULT_MAX_SOURCE_LENGTH;
    const link = '[a](https://a.org)';
    const auto = '<https://a.org>';
    const mix = (head: string, tail: string, headShare: number): string => {
      const first = head.repeat(Math.floor((max * headShare) / head.length));
      return first + tail.repeat(Math.floor((max - first.length) / tail.length));
    };
    const sources: Record<string, string> = {
      emphasisThenLinks: mix('*a', link, 0.5),
      emphasisThenAutolinks: mix('*a', auto, 0.5),
      bracketAutolinks: '[<https://a.org>'.repeat(Math.floor(max / 16)),
      openersThenAutolinks: mix('[', auto, 0.5),
      imageOpenersThenAutolinks: mix('![', auto, 0.5),
      openersThenLinks: mix('[', link, 0.5),
      openersThenLinksLong: mix('[', link, 0.1),
      emphasisBracketsLinks: mix('*[a', link, 0.5),
    };
    for (const [name, source] of Object.entries(sources)) {
      expect(source.length, name).toBeLessThanOrEqual(max);
      const { result, ms } = timed(source);
      expect(typeof result.ok, name).toBe('boolean');
      expect(ms, name).toBeLessThan(TIME_LIMIT_MS);
    }
  });

  it('caps the error list at 100 entries and reports the truncation', () => {
    const result = parse('<b '.repeat(200_000));
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.errors).toHaveLength(100);
    expect(result.errors_truncated).toBe(true);
    const offsets = result.errors.map((e) => e.location.start.offset);
    expect(offsets).toEqual([...offsets].sort((a, b) => a - b));
    expect(offsets[0]).toBe(0);
    expect(offsets[99]).toBe(99 * 3);
  });

  it('keeps the lowest 100 errors even when late errors sort first', () => {
    // 150 unterminated containers: each error is raised when the document ends
    const source = `${':::a\n'.repeat(16)}${'<b '.repeat(150)}`;
    const result = parse(source);
    if (result.ok) throw new Error('expected errors');
    const starts = result.errors.map((e) => e.location.start.offset);
    expect(starts).toEqual([...starts].sort((a, b) => a - b));
    expect(result.errors).toHaveLength(100);
  });
});

describe('HTML and script injection', () => {
  const hostile = [
    '<script>alert(1)</script>',
    '<img src=x onerror=alert(1)>',
    '<a href="javascript:alert(1)">x</a>',
    '<iframe src="javascript:alert(1)"></iframe>',
    '<!-- --><svg onload=alert(1)>',
    '<?php echo 1; ?>',
    '<![CDATA[x]]>',
    '[x](javascript:alert(1))',
    '[x](  JaVaScRiPt:alert(1))',
    '[x](<javascript:alert(1)>)',
    '[x](data:text/html;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg==)',
    '[x](vbscript:msgbox(1))',
    '[x](file:///etc/passwd)',
    '[x](https://example.org "onmouseover=alert(1)")',
    '[x](https://user:pw@example.org)',
    '[x](https://example.org/\u202e)',
    '![x](https://example.org/a.png)',
    '<javascript:alert(1)>',
    '[x]: javascript:alert(1)',
    '[x][y]\n\n[y]: javascript:alert(1)',
    ':cite[x]{id=1 onclick=alert(1)}',
    '::image{media=x onerror=alert(1)}',
    '    <script>',
    '```\n</code><script>alert(1)</script>\n```',
    '&#60;script&#62;alert(1)&#60;/script&#62;',
    '&lt;script&gt;alert(1)&lt;/script&gt;',
    '\\<script>alert(1)\\</script>',
    '`<script>alert(1)</script>`',
    '$\\href{javascript:alert(1)}{x}$',
    '$$\n\\input{/etc/passwd}\n$$',
    '| <b> |\n|---|\n| <i> |',
    '> <u>x</u>',
    '- <s>x</s>',
  ];

  it('never lets a raw HTML node, an unsafe URL or an unknown node through', () => {
    for (const source of hostile) {
      const result = parse(source);
      expect(validateResult(result), source).toBe(true);
      if (!result.ok) continue;
      expect(validateAst(result.ast), source).toBe(true);
      walk(result.ast, (n) => {
        if (n['type'] === 'link') expect(n['url'], source).toMatch(/^(?:https?:|mailto:)/);
        expect(String(n['type']), source).not.toMatch(/html|script|raw/);
      });
    }
  });

  it('rejects markup and dangerous destinations with located errors', () => {
    for (const source of [
      '<script>alert(1)</script>',
      '<img src=x onerror=alert(1)>',
      '[x](javascript:alert(1))',
      '[x](data:text/html;base64,AAAA)',
      '![x](https://example.org/a.png)',
      '    <script>',
    ]) {
      const result = parse(source);
      expect(result.ok, source).toBe(false);
    }
  });

  it('keeps references to markup as plain text for the consumer to escape (§8)', () => {
    const decoded = parse('&#60;script&#62;alert(1)&#60;/script&#62; \\<b>');
    expect(decoded.ok && decoded.ast.children).toEqual([
      {
        type: 'paragraph',
        children: [{ type: 'text', value: '<script>alert(1)</script> <b>' }],
      },
    ]);
    const code = parse('```html\n<script>alert(1)</script>\n```');
    expect(code.ok && code.ast.children).toEqual([
      { type: 'code_block', lang: 'html', value: '<script>alert(1)</script>' },
    ]);
  });

  it('rejects control characters that could confuse downstream consumers', () => {
    expect(codesOf(parse('a\u0000b'))).toEqual(['invalid_character']);
    expect(codesOf(parse('[x](https://example.org/\u0007)'))).toEqual(['invalid_character']);
    expect(codesOf(parse('::image{media=x alt="\u001b[31m"}'))).toContain('invalid_character');
  });
});
