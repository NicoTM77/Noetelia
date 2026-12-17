// The inserts that can be reopened in their own dialog are found again in the text and rewritten
// without touching anything around them.
import { describe, expect, it } from 'vitest';

import { analyze } from './analysis.ts';
import { unescapeLabel } from './citations.ts';
import { calloutMarkup, escapeDirectiveLabel } from './InsertDialogs.tsx';
import {
  calloutBlock,
  findInserts,
  insertAt,
  mediaAttributes,
  type MediaInsert,
} from './inserts.ts';

const MEDIA = '01a28100-9689-7cc3-b11f-7ff1dd63333b';
const CLAIM = '01a28100-9689-7cc3-b11f-7ff1dd63333c';
const CITE = '01a28100-9689-7cc3-b11f-7ff1dd63333d';
const SOURCE = '01a28100-9689-7cc3-b11f-7ff1dd63333e';
const ARTICLE = '01a28100-9689-7cc3-b11f-7ff1dd63333f';

const SOURCE_TEXT = [
  '# Title',
  '',
  `A fact. :claim[Water boils at 100 \\[°C\\].]{id=${CLAIM}} :cite[It does.]{id=${CITE} kind=quote src="noetelia:source/${SOURCE}#pages=4" passage="It does."}`,
  '',
  ':::callout{kind=tip}',
  'Water daily.',
  '',
  'Not too much.',
  ':::',
  '',
  '::::details[Care \\[advice\\]]',
  ':::callout{kind=warning}',
  'Mind the gap.',
  ':::',
  '::::',
  '',
  `::image{media=${MEDIA} alt="A curve, with \\"quotes\\""}`,
  `::image{media=${MEDIA} decorative}`,
  `::audio{media=${MEDIA} title="Lecture"}`,
  '',
  `See [the other article](noetelia:article/${ARTICLE}) for more.`,
  '',
  '```',
  `:claim[not an insert]{id=${CLAIM}}`,
  '```',
].join('\n');

describe('findInserts', () => {
  const found = findInserts(SOURCE_TEXT);

  it('lists every kind in document order, and nothing inside a code fence', () => {
    expect(found.map((i) => i.type)).toEqual([
      'claim',
      'citation',
      'callout',
      'callout',
      'media',
      'media',
      'media',
      'link',
    ]);
    expect(found.map((i) => i.from)).toEqual([...found.map((i) => i.from)].sort((a, b) => a - b));
  });

  it('reads a claim with the escapes taken out of its statement', () => {
    const claim = found[0];
    expect(claim?.type).toBe('claim');
    if (claim?.type !== 'claim') return;
    expect(claim.statement).toBe('Water boils at 100 [°C].');
    expect(claim.editable).toBe(true);
    expect(SOURCE_TEXT.slice(claim.labelFrom, claim.labelTo)).toBe('Water boils at 100 \\[°C\\].');
  });

  it('reads a plain callout and keeps the blank line inside it', () => {
    const callout = found[2];
    expect(callout?.type).toBe('callout');
    if (callout?.type !== 'callout') return;
    expect(callout).toMatchObject({ kind: 'tip', collapsibleTitle: null, fence: 3 });
    expect(callout.text).toBe('Water daily.\n\nNot too much.');
    expect(SOURCE_TEXT.slice(callout.from, callout.to)).toBe(
      ':::callout{kind=tip}\nWater daily.\n\nNot too much.\n:::',
    );
  });

  it('reads the collapsible callout as one insert, wrapper included', () => {
    const callout = found[3];
    expect(callout?.type).toBe('callout');
    if (callout?.type !== 'callout') return;
    expect(callout).toMatchObject({
      kind: 'warning',
      collapsibleTitle: 'Care [advice]',
      fence: 3,
      text: 'Mind the gap.',
    });
    expect(SOURCE_TEXT.slice(callout.from, callout.to)).toBe(
      '::::details[Care \\[advice\\]]\n:::callout{kind=warning}\nMind the gap.\n:::\n::::',
    );
  });

  it('reads the alternative text, the decorative flag and the title of media', () => {
    const [image, decorative, audio] = found.filter((i): i is MediaInsert => i.type === 'media');
    expect(image).toMatchObject({
      directive: 'image',
      text: 'A curve, with "quotes"',
      decorative: false,
    });
    expect(decorative).toMatchObject({ directive: 'image', text: '', decorative: true });
    expect(audio).toMatchObject({ directive: 'audio', text: 'Lecture' });
  });

  it('reads the target and the words of an internal link', () => {
    const link = found.at(-1);
    expect(link?.type).toBe('link');
    if (link?.type !== 'link') return;
    expect(link.label).toBe('the other article');
    expect(link.target).toEqual({ kind: 'article', id: ARTICLE });
    expect(SOURCE_TEXT.slice(link.targetFrom, link.targetTo)).toBe(`noetelia:article/${ARTICLE}`);
  });

  it('a claim that holds another insert is not edited as plain text', () => {
    const text = `# T\n\n:claim[Spacing helps :cite{id=${CITE} kind=paraphrase src="noetelia:source/${SOURCE}"}]{id=${CLAIM}}\n`;
    const claim = findInserts(text).find((i) => i.type === 'claim');
    expect(claim?.type === 'claim' && claim.editable).toBe(false);
  });
});

describe('insertAt', () => {
  it('finds the insert under the cursor, the innermost one first', () => {
    const at = (needle: string): string | undefined =>
      insertAt(SOURCE_TEXT, SOURCE_TEXT.indexOf(needle) + 2)?.type;
    expect(at('Water boils')).toBe('claim');
    expect(at('Water daily')).toBe('callout');
    expect(at('Mind the gap')).toBe('callout');
    expect(at('A curve')).toBe('media');
    expect(at('the other article')).toBe('link');
    expect(at('# Title')).toBeUndefined();
    expect(at('Not an insert')).toBeUndefined();
  });
});

describe('rewriting', () => {
  it('a callout is written back as the same Markdown the Insert dialog writes', () => {
    const existing = calloutMarkup('warning', 'Mind the gap.', { title: 'Care [advice]' }).trim();
    expect(calloutBlock('warning', 'Mind the gap.', { title: 'Care [advice]' })).toBe(existing);
    expect(calloutBlock('note', 'Text.', null)).toBe(calloutMarkup('note', 'Text.', null).trim());
  });

  it('keeps a longer fence, so a callout with its own directives stays valid', () => {
    const block = calloutBlock('note', `:::claim{id=${CLAIM}}\nA.\n:::`, null, 4);
    expect(block.startsWith('::::callout{kind=note}')).toBe(true);
    expect(block.endsWith('\n::::')).toBe(true);
    const wrapped = calloutBlock('note', 'A.', { title: 'T' }, 4);
    expect(wrapped.startsWith(':::::details[T]\n::::callout{kind=note}')).toBe(true);
    expect(analyze(`# T\n\n${block}\n`).problems).toEqual([]);
  });

  it.each([
    ['plain to collapsible', null, { title: 'Open me' }],
    ['collapsible to plain', { title: 'Open me' }, null],
  ] as const)('changes a callout from %s and the document still parses', (_name, from, to) => {
    const before = `# T\n\nIntro.\n${calloutMarkup('tip', 'Water.', from)}`;
    const callout = findInserts(before).find((i) => i.type === 'callout');
    expect(callout?.type).toBe('callout');
    if (callout?.type !== 'callout') return;
    const after =
      before.slice(0, callout.from) +
      calloutBlock(callout.kind, callout.text, to, callout.fence) +
      before.slice(callout.to);
    expect(analyze(after).problems).toEqual([]);
    const again = findInserts(after).find((i) => i.type === 'callout');
    expect(again?.type === 'callout' && again.collapsibleTitle).toBe(
      to === null ? null : 'Open me',
    );
  });

  it('keeps the title of a callout when it is edited, plain and collapsible', () => {
    const plain = `# T\n\n:::callout[Titled \\[warning\\]]{kind=warning}\nMind the gap.\n:::\n`;
    const wrapped = `# T\n\n::::details[Outer]\n:::callout[Inner title]{kind=tip}\nWater.\n:::\n::::\n`;
    for (const [before, title] of [
      [plain, 'Titled \\[warning\\]'],
      [wrapped, 'Inner title'],
    ] as const) {
      const callout = findInserts(before).find((i) => i.type === 'callout');
      expect(callout?.type).toBe('callout');
      if (callout?.type !== 'callout') return;
      expect(callout.label).toBe(title);
      // Save changes without changing anything: the block is exactly what it was
      const block = calloutBlock(
        callout.kind,
        callout.text,
        callout.collapsibleTitle === null ? null : { title: callout.collapsibleTitle },
        callout.fence,
        '',
        callout.label,
      );
      expect(block).toBe(before.slice(callout.from, callout.to));
      const after = before.slice(0, callout.from) + block + before.slice(callout.to);
      expect(analyze(after).problems).toEqual([]);
    }
  });

  it('a callout without a title is read with no label', () => {
    const callout = findInserts(SOURCE_TEXT).find((i) => i.type === 'callout');
    expect(callout?.type === 'callout' && callout.label).toBeNull();
  });

  it('changes only the alternative text of an image and keeps its other attributes', () => {
    const text = `# T\n\n::image{media=${MEDIA} alt="Old" attribution="Jane Doe" licence=CC-BY-4.0}\n`;
    const image = findInserts(text).find((i): i is MediaInsert => i.type === 'media');
    expect(image).toBeDefined();
    if (image === undefined) return;
    const attrs = mediaAttributes(image, { text: 'A new "curve"', decorative: false });
    expect(attrs).toBe(
      `{media=${MEDIA} attribution="Jane Doe" licence="CC-BY-4.0" alt="A new \\"curve\\""}`,
    );
    const next = text.slice(0, image.attrsFrom) + attrs + text.slice(image.attrsTo);
    expect(analyze(next).problems).toEqual([]);
  });

  it('turns an image decorative and back', () => {
    const text = `# T\n\n::image{media=${MEDIA} alt="Old"}\n`;
    const image = findInserts(text).find((i): i is MediaInsert => i.type === 'media');
    if (image === undefined) throw new Error('no image');
    const decorative = mediaAttributes(image, { text: '', decorative: true });
    expect(decorative).toBe(`{media=${MEDIA} decorative}`);
    const next = text.slice(0, image.attrsFrom) + decorative + text.slice(image.attrsTo);
    expect(analyze(next).problems).toEqual([]);
    const again = findInserts(next).find((i): i is MediaInsert => i.type === 'media');
    expect(again?.decorative).toBe(true);
  });

  it('labels survive an escape and unescape round trip', () => {
    const label = 'Light drives [photosynthesis] \\ really.';
    expect(unescapeLabel(escapeDirectiveLabel(label))).toBe(label);
  });
});
