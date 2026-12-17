import { describe, expect, it } from 'vitest';

import { locatorText } from './locator.ts';
import type { SourceUsage } from './types.ts';
import { groupUsages, totalCitations } from './usages.ts';

const row = (article: string, section: string, citations = 1): SourceUsage => ({
  article_id: `a-${article}`,
  article_title: `Article ${article}`,
  section_id: `s-${section}`,
  section_title: `Section ${section}`,
  citation_count: citations,
});

describe('groupUsages', () => {
  it('groups the neighbouring rows of one article, in the order the server gave them', () => {
    const groups = groupUsages([row('1', 'a'), row('1', 'b', 3), row('2', 'c')]);
    expect(groups.map((g) => [g.articleId, g.sections.map((s) => s.section_id)])).toEqual([
      ['a-1', ['s-a', 's-b']],
      ['a-2', ['s-c']],
    ]);
  });

  it('joins an article whose rows are split across two pages', () => {
    const firstPage = [row('1', 'a'), row('1', 'b')];
    const secondPage = [row('1', 'c'), row('2', 'd')];
    const groups = groupUsages([...firstPage, ...secondPage]);
    expect(groups).toHaveLength(2);
    expect(groups[0]?.sections.map((s) => s.section_title)).toEqual([
      'Section a',
      'Section b',
      'Section c',
    ]);
  });

  it('nothing in, nothing out', () => {
    expect(groupUsages([])).toEqual([]);
    expect(totalCitations([])).toBe(0);
  });

  it('adds up the citations of every row', () => {
    expect(totalCitations([row('1', 'a', 2), row('1', 'b', 3), row('2', 'c')])).toBe(6);
  });
});

describe('locatorText', () => {
  it('writes one page, a range, and the other labels in a fixed order', () => {
    expect(locatorText({ pages: { from: '12', to: null } })).toBe('p. 12');
    expect(locatorText({ pages: { from: '12', to: '12' } })).toBe('p. 12');
    expect(locatorText({ pages: { from: '12', to: '14' } })).toBe('pp. 12–14');
    expect(
      locatorText({
        figure: '2',
        pages: { from: 'iv', to: null },
        chapter: 'Two',
        section: '3.1',
        table: 'A',
        paragraph: '5',
      }),
    ).toBe('p. iv, ch. Two, sec. 3.1, fig. 2, table A, para. 5');
  });

  it('writes a timestamp as a clock time', () => {
    expect(locatorText({ timestamp: { start: 83, end: null } })).toBe('at 1:23');
    expect(locatorText({ timestamp: { start: 3723, end: 3800 } })).toBe('at 1:02:03–1:03:20');
  });

  it('says nothing when no place is named', () => {
    expect(locatorText(null)).toBe('');
    expect(locatorText(undefined)).toBe('');
    expect(locatorText({})).toBe('');
  });
});
