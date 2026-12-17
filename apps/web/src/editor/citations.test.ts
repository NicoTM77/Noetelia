// Citations as text: reading them back for "Edit citation", writing them, and writing ones that the
// shared parser accepts (the regression of the card: a bare citation at the start of a paragraph is
// `citation_missing_anchor`, so the editor must never produce it).
import { describe, expect, it } from 'vitest';

import { analyze } from './analysis.ts';
import {
  citationAt,
  findCitations,
  formatAttributes,
  formatCitation,
  formatLocator,
  hasPrecedingText,
  inIntroduction,
  locatorSummary,
  parseLocator,
  type CitationValues,
} from './citations.ts';

const SOURCE_A = '01a28100-95fd-7952-bcdc-811e76178ffe';
const SOURCE_B = '01a28100-95fd-7952-bcdc-811e76178fff';
const CITE_ID = '01a28100-9689-7cc3-b11f-7ff1dd63333b';

const values = (over: Partial<CitationValues> = {}): CitationValues => ({
  id: CITE_ID,
  kind: 'paraphrase',
  stance: 'supports',
  sources: [{ sourceId: SOURCE_A, locator: {} }],
  passage: null,
  note: null,
  ...over,
});

describe('locator', () => {
  it('round-trips the registry keys and percent-encodes values', () => {
    const locator = { pages: '12..14', chapter: 'Two & three' };
    const fragment = formatLocator(locator);
    expect(fragment).toBe('pages=12..14&chapter=Two%20%26%20three');
    expect(parseLocator(fragment)).toEqual(locator);
  });

  it('ignores unknown keys, empty values and bad encodings instead of inventing a locator', () => {
    expect(parseLocator('line=3&pages=%E0%A4%A')).toEqual({});
    expect(formatLocator({ pages: '  ', chapter: '' })).toBe('');
    expect(parseLocator(undefined)).toEqual({});
  });

  it('summarises for people', () => {
    expect(locatorSummary({ pages: '12', figure: '3' })).toBe('p. 12, figure 3');
  });
});

describe('findCitations', () => {
  it('finds the labelled and the bare form with their offsets, source and locator', () => {
    const text =
      `A fact.:cite{id=${CITE_ID} kind=quote src="noetelia:source/${SOURCE_A}#pages=3" passage="exact words"}\n` +
      `Another :cite[span]{id=01a28100-9689-7cc3-b11f-7ff1dd63333c kind=paraphrase stance=qualifies src="noetelia:source/${SOURCE_B}" note="check"}`;
    const [first, second, ...rest] = findCitations(text);
    expect(rest).toEqual([]);
    expect(first).toMatchObject({
      line: 1,
      label: null,
      kind: 'quote',
      stance: 'supports',
      passage: 'exact words',
      sources: [{ sourceId: SOURCE_A, locator: { pages: '3' } }],
    });
    expect(text.slice(first?.from, first?.to)).toMatch(/^:cite\{id=/u);
    expect(text.slice(first?.attrsFrom, first?.attrsTo)).toMatch(/^\{id=.*\}$/u);
    expect(second).toMatchObject({
      line: 2,
      label: 'span',
      stance: 'qualifies',
      note: 'check',
      sources: [{ sourceId: SOURCE_B, locator: {} }],
    });
  });

  it('does not find citations that are only shown as code', () => {
    const text = [
      'Use `:cite{id=x kind=quote src="noetelia:source/' + SOURCE_A + '"}` like this.',
      '',
      '```',
      `:cite{id=${CITE_ID} kind=paraphrase src="noetelia:source/${SOURCE_A}"}`,
      '```',
      '',
      `\\:cite{id=${CITE_ID} kind=paraphrase src="noetelia:source/${SOURCE_A}"}`,
    ].join('\n');
    expect(findCitations(text)).toEqual([]);
  });

  it('keeps several sources of a synthesis', () => {
    const text = `x:cite{id=${CITE_ID} kind=synthesis src="noetelia:source/${SOURCE_A}" src="noetelia:source/${SOURCE_B}"}`;
    expect(findCitations(text)[0]?.sources.map((s) => s.sourceId)).toEqual([SOURCE_A, SOURCE_B]);
  });

  it('finds the citation under the cursor', () => {
    const text = `Fact.:cite{id=${CITE_ID} kind=paraphrase src="noetelia:source/${SOURCE_A}"} more`;
    expect(citationAt(text, 10)?.id).toBe(CITE_ID);
    expect(citationAt(text, text.length)).toBeUndefined();
  });
});

describe('writing a citation', () => {
  it('writes only the attributes that differ from the defaults', () => {
    expect(formatAttributes(values())).toBe(
      `{id=${CITE_ID} kind=paraphrase src="noetelia:source/${SOURCE_A}"}`,
    );
    expect(
      formatAttributes(
        values({
          kind: 'quote',
          stance: 'contradicts',
          passage: 'He said "no".',
          note: 'p. 4',
          sources: [{ sourceId: SOURCE_A, locator: { pages: '4' } }],
        }),
      ),
    ).toBe(
      `{id=${CITE_ID} kind=quote stance=contradicts src="noetelia:source/${SOURCE_A}#pages=4" passage="He said \\"no\\"." note="p. 4"}`,
    );
  });

  it('is read back to the same values (edit one citation, nothing else changes)', () => {
    const original = values({
      kind: 'quote',
      passage: 'A "quoted" line',
      sources: [{ sourceId: SOURCE_A, locator: { pages: '1..2', section: 'Intro' } }],
    });
    const text = `Fact.${formatCitation(original, null)}`;
    const [found] = findCitations(text);
    expect(found).toMatchObject({
      id: original.id,
      kind: 'quote',
      passage: 'A "quoted" line',
      sources: [{ sourceId: SOURCE_A, locator: { pages: '1..2', section: 'Intro' } }],
    });
  });

  it('rewriting the attribute list keeps the text around it untouched', () => {
    const text = `Before :cite[span]{id=${CITE_ID} kind=paraphrase src="noetelia:source/${SOURCE_A}"} after.`;
    const [found] = findCitations(text);
    const next = formatAttributes(
      values({ sources: [{ sourceId: SOURCE_A, locator: { pages: '9' } }] }),
    );
    const edited = text.slice(0, found?.attrsFrom) + next + text.slice(found?.attrsTo);
    expect(edited.startsWith('Before :cite[span]{id=')).toBe(true);
    expect(edited.endsWith('} after.')).toBe(true);
    expect(edited).toContain('#pages=9');
    expect(analyze(`# T\n\n${edited}\n`).problems).toEqual([]);
  });
});

describe('what the shared parser accepts', () => {
  it('a labelled citation at the start of a paragraph is valid', () => {
    const text = `# T\n\nFirst.\n\n${formatCitation(values(), 'Chlorophyll absorbs light.')}\n`;
    expect(analyze(text).problems).toEqual([]);
  });

  it('a bare citation after text of the same paragraph is valid', () => {
    const text = `# T\n\nChlorophyll absorbs light.${formatCitation(values(), null)}\n`;
    expect(analyze(text).problems).toEqual([]);
  });

  it('a bare citation with nothing before it is the error the dialog prevents', () => {
    const text = `# T\n\nFirst.\n\n${formatCitation(values(), null)}\n`;
    expect(analyze(text).problems.map((p) => p.code)).toContain('citation_missing_anchor');
  });
});

describe('inIntroduction', () => {
  it('is true in a document without a heading and before the first heading', () => {
    expect(inIntroduction('', 0)).toBe(true);
    expect(inIntroduction('Plants.', 7)).toBe(true);
    const text = 'Intro text.\n\n# Title\n\nBody.';
    expect(inIntroduction(text, 5)).toBe(true);
  });

  it('is false from the first heading line on', () => {
    const text = 'Intro.\n\n# Title\n\nBody.';
    expect(inIntroduction(text, text.indexOf('# Title'))).toBe(false);
    expect(inIntroduction(text, text.length)).toBe(false);
    expect(inIntroduction('# Title\n\n', 9)).toBe(false);
    expect(inIntroduction('#\n', 2)).toBe(false);
  });

  it('ignores hash lines in fenced code, math and plain text', () => {
    expect(inIntroduction('```\n# not a heading\n```\nText', 28)).toBe(true);
    expect(inIntroduction('$$\n# x\n$$\nText', 12)).toBe(true);
    expect(inIntroduction('#hashtag text', 13)).toBe(true);
  });
});

describe('hasPrecedingText', () => {
  const at = (text: string) => hasPrecedingText(text, text.length);

  it('is true after running text of the same paragraph', () => {
    expect(at('# T\n\nPlants turn light into sugar.')).toBe(true);
    expect(at('# T\n\nFirst line\nsecond line ')).toBe(true);
  });

  it('is false at the start of a paragraph, after a blank line, a heading or a directive line', () => {
    expect(at('# T\n\nFirst.\n\n')).toBe(false);
    expect(at('# Title\n')).toBe(false);
    expect(at('')).toBe(false);
    expect(at('Text.\n\n::image{media=01a28100-9689-7cc3-b11f-7ff1dd63333b decorative}\n')).toBe(
      false,
    );
  });

  it('looks only up to the cursor', () => {
    const text = 'Before.\n\nAfter the cursor.';
    expect(hasPrecedingText(text, text.indexOf('After'))).toBe(false);
  });
});
