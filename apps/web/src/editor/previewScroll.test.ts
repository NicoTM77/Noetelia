// Where an edit falls in the preview (src/editor/previewScroll.ts): the section from the heading
// above the edit, the block from how many blocks the section's text parses to up to the edit.
import { describe, expect, it } from 'vitest';

import { analyze } from './analysis.ts';
import { placeOfEdit } from './previewScroll.ts';

const SOURCE = [
  'Intro before any heading.', // 1
  '', // 2
  '# Title', // 3
  '', // 4
  'First paragraph.', // 5
  '', // 6
  'Second paragraph.', // 7
  '', // 8
  '## Part', // 9
  '', // 10
  'Alpha.', // 11
  '', // 12
  '- one', // 13
  '- two', // 14
  '', // 15
  '### Empty', // 16
].join('\n');

const headings = analyze(SOURCE).headings;

/** The place of the end of the first occurrence of `text` (the caret after typing it). */
function after(text: string, source = SOURCE) {
  const at = source.indexOf(text);
  if (at < 0) throw new Error(`no ${text}`);
  return placeOfEdit(source, at + text.length, analyze(source).headings);
}

describe('placeOfEdit', () => {
  it('knows the headings the analysis reports', () => {
    expect(headings.map((h) => h.line)).toEqual([3, 9, 16]);
  });

  it('puts an edit in the text before the first heading in the TL;DR', () => {
    expect(after('Intro before')).toMatchObject({ section: null, block: 0 });
  });

  it('puts an edit on a heading line on that heading', () => {
    expect(after('# Tit')).toMatchObject({ section: 0, block: -1 });
    expect(after('## Part')).toMatchObject({ section: 1, block: -1 });
  });

  it('puts an edit in the middle of a section on its block', () => {
    expect(after('First para')).toMatchObject({ section: 0, block: 0 });
    expect(after('Second paragraph.')).toMatchObject({ section: 0, block: 1 });
    expect(after('- one')).toMatchObject({ section: 1, block: 1 });
  });

  it('counts a list as one block, wherever in it the edit is', () => {
    expect(after('- two')).toMatchObject({ section: 1, block: 1 });
  });

  it('puts typing at the end of the document on the last block of the last section with text', () => {
    const typed = `${SOURCE}\n\nWritten at the end.`;
    // `### Empty` is the last heading: its text is the new paragraph, so block 0 of section 2
    expect(placeOfEdit(typed, typed.length, analyze(typed).headings)).toMatchObject({
      section: 2,
      block: 0,
    });
    const inList = SOURCE.replace('### Empty', '').trimEnd() + '\n- three';
    expect(placeOfEdit(inList, inList.length, analyze(inList).headings)).toMatchObject({
      section: 1,
      block: 1,
    });
  });

  it('keeps an edit on a blank line after a block on that block', () => {
    const at = SOURCE.indexOf('First paragraph.') + 'First paragraph.\n'.length;
    expect(placeOfEdit(SOURCE, at, headings)).toMatchObject({ section: 0, block: 0 });
  });

  it('puts an edit in a section without text on its heading', () => {
    const at = SOURCE.length; // end of "### Empty": the heading line itself
    expect(placeOfEdit(SOURCE, at, headings)).toMatchObject({ section: 2, block: -1 });
  });

  it('falls back to the share of the section when the text so far does not parse on its own', () => {
    const source =
      '# T\n\nBefore.\n\n:::callout{kind="note"}\nInside the callout.\n\nStill inside.\n:::\n\nAfter.';
    const analysis = analyze(source);
    const at = source.indexOf('Still inside');
    const place = placeOfEdit(source, at + 5, analysis.headings);
    expect(place.section).toBe(0);
    expect(Number.isNaN(place.block)).toBe(true);
    expect(place.fraction).toBeGreaterThan(0.2);
    expect(place.fraction).toBeLessThan(1);
  });

  it('accepts offsets outside the text', () => {
    expect(placeOfEdit(SOURCE, -5, headings).section).toBeNull();
    expect(placeOfEdit(SOURCE, 10_000, headings).section).toBe(2);
    expect(placeOfEdit('', 0, [])).toMatchObject({ section: null, block: -1 });
  });
});
