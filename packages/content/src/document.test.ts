import { describe, expect, it } from 'vitest';

import {
  checkSectionIds,
  composeDocument,
  effectiveLayouts,
  normalizeDocumentLayout,
  normalizeSectionLayout,
  parseDocument,
  TLDR_MAX_LENGTH,
} from './index.ts';
import type { DocumentError, ParsedDocument, SectionLayout } from './index.ts';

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
    expect(parsed('')).toEqual({ tldr: null, sections: [], layout: null });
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

/** Composes a parsed document the way the server and the web client do. */
function recompose(source: string): string {
  const document = parsed(source);
  return composeDocument({
    tldr: document.tldr?.source ?? null,
    layout: document.layout,
    sections: document.sections.map((s) => ({
      level: s.level,
      title: s.title,
      body: s.body.source,
      layout: s.layout,
    })),
  });
}

describe('document layout (Markdown round trip)', () => {
  const sources = [
    '# A',
    '# A\n',
    '# A\n\n',
    '# A\nText right below the heading',
    '# A\n\n\n\nText after three blank lines\n\n\n\n# B\n# C\nText\n',
    'Summary.\n# One\n## Nested\nText\n### Deeper\n# Two',
    '\n\n  \nSummary with leading blank lines.\n\n\n# One\n\ntext',
    '# One\n \t \nText after a whitespace-only line\t \n\t\n   \n## Child\n\n\n',
    '  # Indented heading\n\n## Closed ##\n\n#   Spaced   \n\n#\tTabbed',
    '# Code\n\n```text\n# not a heading\n\n\n```\n\n\n    indented code\n\n',
    '# One\n\ntrailing spaces  \n  \n',
    '# One\r\n\r\ntext\r\n\r\n## Two\r\ntext',
    '\uFEFF# Bom\n\ntext',
    'Only a summary\n\n\n',
    '\n\n# Leading blank lines',
  ];

  it.each(sources)('composes back the exact normalized source of %j', (source) => {
    const normalized = (source.startsWith('\uFEFF') ? source.slice(1) : source).replace(
      /\r\n?/gu,
      '\n',
    );
    expect(recompose(source)).toBe(normalized);
  });

  it('records nothing for a canonical document and composes it as before', () => {
    const document = parsed('Summary.\n\n# One\n\nText one.\n\n## Two\n\n# Three\n\nText three.');
    expect(document.layout).toBeNull();
    expect(document.sections.map((s) => s.layout)).toEqual([null, null, null]);
  });

  it('records what differs from the canonical form, member by member', () => {
    const document = parsed('\nSummary.\n\n\n#  One #\nText\n\n## Two\n\n\nMore\n');
    expect(document.layout).toEqual({ lead: '\n', tail: '\n' });
    expect(document.sections.map((s) => s.layout)).toEqual([
      { heading: '#  One #', before: '\n\n\n', gap: '\n' },
      { gap: '\n\n\n' },
    ]);
  });

  it('keeps a heading-only document and the empty document free of layout', () => {
    expect(parsed('').layout).toBeNull();
    expect(parsed(' \n\n').layout).toBeNull();
    expect(recompose('')).toBe('');
  });

  it('ignores a layout that no longer fits what it describes', () => {
    const base = {
      tldr: null,
      sections: [
        { level: 1, title: 'Renamed', body: 'Text', layout: { heading: '# Old title', gap: 'x' } },
      ],
    };
    expect(composeDocument(base)).toBe('# Renamed\n\nText');
    expect(
      composeDocument({
        ...base,
        sections: [{ level: 2, title: 'Renamed', body: 'Text', layout: { heading: '# Renamed' } }],
      }),
    ).toBe('## Renamed\n\nText');
    expect(composeDocument({ ...base, layout: { lead: 'x', tail: 'y' } })).toBe(
      '# Renamed\n\nText',
    );
  });

  it('uses the stored heading line only while the title and the level agree', () => {
    const layout = { heading: '# One #' };
    expect(
      composeDocument({ tldr: null, sections: [{ level: 1, title: 'One', body: '', layout }] }),
    ).toBe('# One #');
    expect(
      composeDocument({ tldr: null, sections: [{ level: 1, title: 'Two', body: '', layout }] }),
    ).toBe('# Two');
  });

  it('normalizes layouts: canonical members are dropped', () => {
    expect(
      normalizeSectionLayout({ heading: '# One', before: '\n\n', gap: '\n\n' }, 1, 'One'),
    ).toBeNull();
    expect(normalizeSectionLayout({ heading: '# One #', gap: '\n' }, 1, 'One')).toEqual({
      heading: '# One #',
      gap: '\n',
    });
    expect(normalizeSectionLayout({ heading: '# Other' }, 1, 'One')).toBeNull();
    expect(normalizeDocumentLayout({ lead: '', tail: '' })).toBeNull();
    expect(normalizeDocumentLayout({ lead: '\n', tail: 'x' })).toEqual({ lead: '\n' });
  });

  it('round-trips randomly generated documents', () => {
    let seed = 20261217;
    const next = (n: number): number => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return seed % n;
    };
    const blanks = ['', '', '', ' ', '\t', '  \t '];
    const gaps = (): string =>
      Array.from({ length: next(4) }, () => `${blanks[next(blanks.length)] ?? ''}\n`).join('');
    const texts = ['text', 'two  \nlines', '    code', '- item', '```\n\n# x\n```', 'tail   '];
    const headings = ['# H', '## H', '### H', '#  Spaced ', '  ## Ind #', '#\tTab', '####### no'];
    for (let round = 0; round < 400; round += 1) {
      let source = gaps();
      if (next(3) === 0) source += `${texts[next(texts.length)] ?? ''}\n${gaps()}`;
      let level = 0;
      for (let count = next(5); count >= 0; count -= 1) {
        const choice = headings[next(headings.length)] ?? '# H';
        const depth = /^ {0,3}(#{1,6})(?:[ \t]|$)/u.exec(choice)?.[1]?.length ?? 1;
        const line =
          level === 0 ? '# H' : depth > level + 1 ? '#'.repeat(level + 1) + ' H' : choice;
        level = /^ {0,3}(#+)/u.exec(line)?.[1]?.length ?? 1;
        source += `${line}\n${gaps()}`;
        if (next(2) === 0) source += `${texts[next(texts.length)] ?? ''}\n${gaps()}`;
      }
      if (next(2) === 0) source = source.replace(/\n$/u, '');
      if (!parseDocument(source).ok) continue;
      expect(recompose(source), JSON.stringify(source)).toBe(source);
    }
  });
});

describe('effectiveLayouts', () => {
  const section = (level: number, title: string, body: string, layout?: SectionLayout) => ({
    level,
    title,
    body,
    ...(layout === undefined ? {} : { layout }),
  });

  it('drops what the composer ignores and keeps what it uses', () => {
    // the heading line of another title, the gap of a section without text, the separator before
    // the first text of the document
    expect(
      effectiveLayouts({
        tldr: null,
        sections: [
          section(1, 'One', 'A.', { before: '\n', gap: '\n' }),
          section(2, 'Two', '', { heading: '## Old ##', before: '\n', gap: '\n' }),
          section(1, 'Three', 'C.', { heading: '# Three #' }),
        ],
      }),
    ).toEqual({
      layout: null,
      sections: [{ gap: '\n' }, { before: '\n' }, { heading: '# Three #' }],
    });
    // a TL;DR is a text before the first heading: its separator is used
    expect(
      effectiveLayouts({ tldr: 'Intro.', sections: [section(1, 'One', 'A.', { before: '\n' })] })
        .sections,
    ).toEqual([{ before: '\n' }]);
    // a document without text has no lead and no tail
    expect(
      effectiveLayouts({ tldr: null, layout: { lead: '\n', tail: '\n' }, sections: [] }),
    ).toEqual({ layout: null, sections: [] });
  });

  it('equals what parseDocument reports for the composed source, whatever was left behind', () => {
    const junk: SectionLayout = {
      heading: '### Stale ###',
      before: '\n\n\n',
      gap: '\n  \n',
    };
    for (const source of [
      '# One\n\nA.\n\n## Two ##\n\nB.',
      '# One\nA.\n\n\n## Two\n\n## Three\nC.\n',
      'Intro.\n\n# One\n\n\nA.',
      '\n\n# One\n',
    ]) {
      const document = parsed(source);
      const composable = {
        tldr: document.tldr?.source ?? null,
        layout: document.layout,
        sections: document.sections.map((s) => ({
          level: s.level,
          title: s.title,
          body: s.body.source,
          layout: s.layout,
        })),
      };
      // the layout of a parsed document is already in use: nothing is dropped
      expect(effectiveLayouts(composable), source).toEqual({
        layout: document.layout,
        sections: document.sections.map((s) => s.layout),
      });
      // junk merged into every section: the in-use layout is the one parsing the composed source
      // reports
      const stale = {
        ...composable,
        sections: composable.sections.map((s) => ({ ...s, layout: { ...junk, ...s.layout } })),
      };
      const recomposed = parsed(composeDocument(stale));
      expect(effectiveLayouts(stale), source).toEqual({
        layout: recomposed.layout,
        sections: recomposed.sections.map((s) => s.layout),
      });
    }
  });
});
