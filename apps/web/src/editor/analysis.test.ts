// Live diagnostics of the editor run the shared parser (D-040) with located, fixable errors.
import { describe, expect, it } from 'vitest';

import { analyze, serverProblems, toUtf16 } from './analysis.ts';

describe('analyze', () => {
  it('an empty document has an (empty) preview and no problems', () => {
    const result = analyze('');
    expect(result.problems).toEqual([]);
    expect(result.preview).toEqual({ tldr: [], sections: [] });
  });

  it('a valid article yields a preview and an outline', () => {
    const result = analyze('# Intro\n\nSome *text*.\n\n## Part\n\nMore.\n');
    expect(result.problems).toEqual([]);
    expect(result.headings.map((h) => [h.level, h.title])).toEqual([
      [1, 'Intro'],
      [2, 'Part'],
    ]);
    expect(result.preview?.sections).toHaveLength(2);
  });

  it('a broken directive is reported with a line and an offset inside the document', () => {
    const source = '# Intro\n\nText.\n\n::image{media=not-a-uuid}\n';
    const result = analyze(source);
    expect(result.problems.length).toBeGreaterThan(0);
    const [first] = result.problems;
    expect(first?.line).toBeGreaterThanOrEqual(5);
    expect(first?.from).toBeGreaterThanOrEqual(source.indexOf('::image'));
    expect(first?.origin).toBe('client');
    expect(result.preview).toBeNull();
  });

  it('a problem in the second section is located in the whole document, not in the section', () => {
    const source = '# One\n\nfine\n\n# Two\n\n::image{media=bad}\n';
    const [first] = analyze(source).problems;
    expect(first?.from).toBeGreaterThan(source.indexOf('# Two'));
  });
});

describe('positions', () => {
  it('converts code-point offsets to UTF-16 offsets for astral characters', () => {
    const text = 'a😀b';
    expect(toUtf16(text, 0)).toBe(0);
    expect(toUtf16(text, 2)).toBe(3);
    expect(toUtf16('plain', 3)).toBe(3);
  });

  it('keeps server problems without a span at the top and with their rule', () => {
    const [problem] = serverProblems('# x', [
      {
        location: 'body',
        path: '/document/source',
        code: 'x',
        message: 'Server says no',
        rule: 'NDG-1',
      },
    ]);
    expect(problem).toMatchObject({
      line: 0,
      origin: 'server',
      rule: 'NDG-1',
      message: 'Server says no',
    });
  });
});
