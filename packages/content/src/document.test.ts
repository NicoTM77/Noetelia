import { describe, expect, it } from 'vitest';

import { checkSectionIds, composeDocument, parseDocument, TLDR_MAX_LENGTH } from './index.ts';
import type { DocumentError, ParsedDocument } from './index.ts';

function parsed(source: string): ParsedDocument {
  const result = parseDocument(source);
  if (!result.ok) throw new Error(JSON.stringify(result.errors));
  return result.document;
}

function errorsOf(source: string): readonly DocumentError[] {
  const result = parseDocument(source);
  if (result.ok) throw new Error('expected errors');
  return result.errors;
}

describe('parseDocument', () => {
  it('splits the TL;DR and the heading sections', () => {
    const document = parsed(
      [
        'Short summary.',
        '',
        '# Light reactions',
        '',
        'Light is absorbed.',
        '',
        '## Chlorophyll',
        'Green pigment.',
        '',
        '# Calvin cycle',
      ].join('\n'),
    );
    expect(document.tldr?.source).toBe('Short summary.');
    expect(document.sections.map((s) => [s.level, s.title, s.body.source, s.line])).toEqual([
      [1, 'Light reactions', 'Light is absorbed.', 3],
      [2, 'Chlorophyll', 'Green pigment.', 7],
      [1, 'Calvin cycle', '', 10],
    ]);
  });

  it('has no TL;DR when nothing precedes the first heading, and accepts an empty document', () => {
    expect(parsed('# Only a heading').tldr).toBeNull();
    expect(parsed('')).toEqual({ tldr: null, sections: [] });
    expect(parsed('Just a TL;DR.').sections).toEqual([]);
  });

  it('takes the heading text verbatim and drops only white space and a closing # run', () => {
    const titles = parsed(
      ['#   *Not* `parsed`  ', '', '## Closing run ###', '', '## C#', '', '## Issue \\#'].join(
        '\n',
      ),
    ).sections.map((s) => s.title);
    expect(titles).toEqual(['*Not* `parsed`', 'Closing run', 'C#', 'Issue \\#']);
  });

  it('does not treat hashtags, seven hashes or indented code as headings', () => {
    const document = parsed(
      ['# Real', '', '#hashtag', '', '####### seven', '', '    # indented'].join('\n'),
    );
    expect(document.sections).toHaveLength(1);
    expect(document.sections[0]?.body.source).toBe('#hashtag\n\n####### seven\n\n    # indented');
  });

  it('ignores heading-like lines inside fenced code and display math', () => {
    const document = parsed(
      [
        '# Real',
        '```text',
        '# not a heading',
        '```',
        '~~~~',
        '## nor this',
        '~~~',
        '# still code',
        '~~~~',
        '$$',
        '# math line',
        '$$',
        '## Next',
      ].join('\n'),
    );
    expect(document.sections.map((s) => s.title)).toEqual(['Real', 'Next']);
  });

  it('normalizes line endings and a byte-order mark and counts code points', () => {
    const document = parsed('\uFEFF😀 TL;DR\r\n\r\n# Title\r\nBody\r');
    expect(document.tldr).toEqual({ source: '😀 TL;DR', startLine: 1, startOffset: 0 });
    // line 1 is "😀 TL;DR" (7 code points) + LF; line 2 blank; heading on line 3 (offset 9)
    expect(document.sections[0]?.body).toEqual({ source: 'Body', startLine: 4, startOffset: 17 });
  });

  it('reports first_heading_level with its location and details', () => {
    const [error, ...rest] = errorsOf('Intro\n\n## Deep start');
    expect(rest).toEqual([]);
    expect(error).toMatchObject({
      code: 'first_heading_level',
      rule: 'NDG-E001',
      details: { level: 2 },
      location: {
        start: { line: 3, column: 1, offset: 7 },
        end: { line: 3, column: 14, offset: 20 },
      },
    });
  });

  it('reports heading_level_jump only for a level more than one deeper', () => {
    expect(parsed('# A\n\n## B\n\n### C\n\n## D\n\n# E').sections).toHaveLength(5);
    expect(errorsOf('# A\n\n### C')).toMatchObject([
      { code: 'heading_level_jump', rule: 'NDG-E002', details: { level: 3, previous_level: 1 } },
    ]);
  });

  it('reports empty and too long headings and a too long TL;DR, all at once', () => {
    const errors = errorsOf(
      ['x'.repeat(TLDR_MAX_LENGTH + 1), '', '# ', '', `# ${'y'.repeat(201)}`, '', '#'].join('\n'),
    );
    expect(errors.map((e) => [e.code, e.rule])).toEqual([
      ['tldr_too_long', 'NDG-E003'],
      ['empty_heading', 'NDG-E006'],
      ['heading_too_long', 'NDG-E007'],
      ['empty_heading', 'NDG-E006'],
    ]);
    expect(errors[0]?.details).toEqual({ max: TLDR_MAX_LENGTH });
    expect(errors[2]?.details).toEqual({ max: 200 });
  });

  it('counts the limits in code points, not UTF-16 units', () => {
    expect(parsed(`# ${'😀'.repeat(200)}`).sections).toHaveLength(1);
    expect(errorsOf(`# ${'😀'.repeat(201)}`)[0]?.code).toBe('heading_too_long');
    expect(parsed('😀'.repeat(TLDR_MAX_LENGTH)).tldr).not.toBeNull();
  });
});

describe('checkSectionIds', () => {
  const A = '0193a5c4-7e10-7a3b-8c2d-4f5e6a7b8c9d';
  const B = '0193a5c4-7e11-7b44-9d3e-5a6b7c8d9e0f';

  it('accepts one entry per heading, with null for new sections', () => {
    expect(checkSectionIds(3, [A, null, B])).toEqual([]);
    expect(checkSectionIds(0, [])).toEqual([]);
  });

  it('reports a length mismatch and a repeated ID at its second occurrence', () => {
    expect(checkSectionIds(3, [A, B])).toMatchObject([
      {
        code: 'section_ids_mismatch',
        rule: 'NDG-E004',
        path: '/section_ids',
        details: { headings: 3, section_ids: 2 },
      },
    ]);
    expect(checkSectionIds(3, [A, B, A])).toMatchObject([
      { code: 'duplicate_section_id', rule: 'NDG-E005', path: '/section_ids/2' },
    ]);
  });
});

describe('composeDocument', () => {
  it('joins TL;DR, headings and texts with single blank lines', () => {
    expect(
      composeDocument({
        tldr: 'Summary.',
        sections: [
          { level: 1, title: 'One', body: 'Text one.' },
          { level: 2, title: 'Two', body: '' },
          { level: 1, title: 'Three', body: 'Text three.' },
        ],
      }),
    ).toBe('Summary.\n\n# One\n\nText one.\n\n## Two\n\n# Three\n\nText three.');
  });

  it('round-trips every document that parses, including awkward titles', () => {
    const sources = [
      '# A',
      'Tldr\n\n# One\n\nText\n\n## Sub ##\n\nMore\n\n```text\n# code\n```',
      '# Issue # #\n\n## ###\u0020#',
      '# C#\n\n## # hash first',
    ];
    for (const source of sources) {
      const first = parseDocument(source);
      if (!first.ok) continue;
      const composed = composeDocument({
        tldr: first.document.tldr?.source ?? null,
        sections: first.document.sections.map((s) => ({
          level: s.level,
          title: s.title,
          body: s.body.source,
        })),
      });
      const second = parsed(composed);
      expect(second.sections.map((s) => [s.level, s.title, s.body.source])).toEqual(
        first.document.sections.map((s) => [s.level, s.title, s.body.source]),
      );
      expect(second.tldr?.source ?? null).toBe(first.document.tldr?.source ?? null);
      expect(
        composeDocument({
          tldr: second.tldr?.source ?? null,
          sections: second.sections.map((s) => ({
            level: s.level,
            title: s.title,
            body: s.body.source,
          })),
        }),
      ).toBe(composed);
    }
  });

  it('protects titles that would read as a closing run and flattens line breaks', () => {
    const titles = ['Issue #', '###', 'a\nb', '  padded  '];
    const composed = composeDocument({
      tldr: null,
      sections: titles.map((title) => ({ level: 1, title, body: '' })),
    });
    expect(parsed(composed).sections.map((s) => s.title)).toEqual([
      'Issue #',
      '###',
      'a b',
      'padded',
    ]);
  });
});
