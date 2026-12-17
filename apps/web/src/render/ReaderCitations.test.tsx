// Reading mode for provenance and callouts (card t_31c79dd8): a direct quotation is drawn between
// visible marks that start and end at the cited words, a paraphrase is not, each citation carries
// its own pinpoint, and a collapsible callout is one coloured box whose text folds.
import { render, screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import type { BlockNode, CitationNode, InlineNode } from '@noetelia/content';

import type { SourceSummary } from '../lib/types.ts';

import { collectCiteUses, makeEnv, ReaderEnvContext } from './env.ts';
import { Blocks } from './Reader.tsx';

const S1 = '0198a000-0000-7000-8000-0000000000b1';
const S2 = '0198a000-0000-7000-8000-0000000000b2';
const SOURCES: SourceSummary[] = [
  { id: S1, title: 'Memory', authors: ['Ebbinghaus, H.'], year: 1885, url: null, type: 'book' },
  { id: S2, title: 'Spacing', authors: ['Cepeda, N.'], year: 2006, url: null, type: 'book' },
];

const text = (value: string): InlineNode => ({ type: 'text', value });

function cite(
  id: string,
  kind: CitationNode['kind'],
  anchor: { start: number; end: number },
  sources: CitationNode['sources'],
): CitationNode {
  return {
    type: 'citation',
    id,
    kind,
    stance: 'supports',
    sources,
    passage: kind === 'quote' ? 'x' : null,
    note: null,
    target: { type: 'section' },
    anchor,
  };
}

function show(blocks: BlockNode[]) {
  const env = makeEnv({ link_targets: [], sources: SOURCES, media: [] }, blocks, {
    language: 'en',
  });
  return render(
    <ReaderEnvContext.Provider value={env}>
      <Blocks blocks={blocks} />
    </ReaderEnvContext.Provider>,
  );
}

describe('direct quotations', () => {
  const paragraph = (children: InlineNode[]): BlockNode => ({ type: 'paragraph', children });

  it('draw exactly the cited words as a quotation and leave the rest of the paragraph alone', () => {
    // "Before :cite[the exact words]{quote} and after." -> the span is the two nodes before the cite
    const { container } = show([
      paragraph([
        text('Before '),
        text('the exact words'),
        cite('c1', 'quote', { start: 1, end: 2 }, [{ source_id: S1, locator: null }]),
        text(' and after.'),
      ]),
    ]);
    const quotes = container.querySelectorAll('q.quote');
    expect(quotes).toHaveLength(1);
    expect(quotes[0]?.textContent).toBe('the exact words');
    expect(container.querySelector('p')?.textContent).toBe('Before the exact words[1] and after.');
  });

  it('do not mark a paraphrase', () => {
    const { container } = show([
      paragraph([
        text('Said in other words.'),
        cite('c1', 'paraphrase', { start: 0, end: 1 }, [{ source_id: S1, locator: null }]),
      ]),
    ]);
    expect(container.querySelector('q')).toBeNull();
    expect(container.querySelector('.cite')?.getAttribute('data-kind')).toBe('paraphrase');
  });

  it('mark a run that two citations share once, and two separate runs twice', () => {
    const shared = show([
      paragraph([
        text('One quoted run.'),
        cite('c1', 'quote', { start: 0, end: 1 }, [{ source_id: S1, locator: null }]),
        cite('c2', 'quote', { start: 0, end: 1 }, [{ source_id: S2, locator: null }]),
      ]),
    ]);
    expect(shared.container.querySelectorAll('q.quote')).toHaveLength(1);
    shared.unmount();

    const two = show([
      paragraph([
        text('First.'),
        cite('c1', 'quote', { start: 0, end: 1 }, [{ source_id: S1, locator: null }]),
        text(' Second.'),
        cite('c2', 'quote', { start: 2, end: 3 }, [{ source_id: S1, locator: null }]),
      ]),
    ]);
    expect([...two.container.querySelectorAll('q.quote')].map((q) => q.textContent)).toEqual([
      'First.',
      ' Second.',
    ]);
  });

  it('ignore an anchor that does not fit the text instead of failing', () => {
    const { container } = show([
      paragraph([
        text('Text.'),
        cite('c1', 'quote', { start: 3, end: 9 }, [{ source_id: S1, locator: null }]),
      ]),
    ]);
    expect(container.querySelector('q')).toBeNull();
    expect(container.textContent).toContain('Text.');
  });

  it('draw a quoted block between marks too', () => {
    const { container } = show([
      { type: 'paragraph', children: [text('A whole quoted paragraph.')] },
      {
        type: 'citation_block',
        id: 'c1',
        kind: 'quote',
        stance: 'supports',
        sources: [{ source_id: S1, locator: null }],
        passage: 'x',
        note: null,
        target: { type: 'section' },
        anchor: { start: 0, end: 1 },
      },
    ]);
    const block = container.querySelector('.quote-block');
    expect(block?.textContent).toBe('A whole quoted paragraph.');
  });
});

describe('the pinpoint of each citation', () => {
  it('is shown in the marker, so one source cited twice shows both places', () => {
    const blocks: BlockNode[] = [
      {
        type: 'paragraph',
        children: [
          text('First claim.'),
          cite('c1', 'paraphrase', { start: 0, end: 1 }, [
            { source_id: S2, locator: { pages: { from: '12', to: null } } },
          ]),
          text(' Second claim.'),
          cite('c2', 'quote', { start: 2, end: 3 }, [
            { source_id: S2, locator: { pages: { from: '15', to: '17' }, figure: '2' } },
          ]),
          text(' Third, no place.'),
          cite('c3', 'paraphrase', { start: 4, end: 5 }, [{ source_id: S2, locator: null }]),
        ],
      },
    ];
    show(blocks);
    const markers = screen.getAllByRole('button').map((b) => b.textContent);
    expect(markers).toEqual(['[1, p. 12]', '[1, pp. 15–17, fig. 2]', '[1]']);
    // the accessible name carries the place and says that one of them is a quotation
    expect(
      screen.getByRole('button', {
        name: /Cepeda, N\. 2006, pp\. 15–17, fig\. 2.*direct quotation/u,
      }),
    ).toBeTruthy();
  });

  it('is collected per source for the list of sources, each distinct use once with its count', () => {
    const blocks: BlockNode[] = [
      {
        type: 'paragraph',
        children: [
          text('A.'),
          cite('c1', 'paraphrase', { start: 0, end: 1 }, [
            { source_id: S2, locator: { pages: { from: '12', to: null } } },
          ]),
          text('B.'),
          cite('c2', 'paraphrase', { start: 2, end: 3 }, [
            { source_id: S2, locator: { pages: { from: '12', to: null } } },
          ]),
          text('C.'),
          cite('c3', 'quote', { start: 4, end: 5 }, [
            { source_id: S2, locator: { pages: { from: '15', to: null } } },
          ]),
        ],
      },
    ];
    expect(collectCiteUses(blocks).get(S2)).toEqual([
      { kind: 'paraphrase', locator: 'p. 12', note: null, count: 2 },
      { kind: 'quote', locator: 'p. 15', note: null, count: 1 },
    ]);
  });
});

describe('callouts', () => {
  const callout = (kind: 'note' | 'tip' | 'warning' | 'important', body: string): BlockNode => ({
    type: 'callout',
    kind,
    title: [],
    children: [{ type: 'paragraph', children: [text(body)] }],
  });

  it('a collapsible callout is one box: its header is the summary and only the text folds', () => {
    const { container } = show([
      {
        type: 'details',
        summary: [text('Why does it help?')],
        children: [callout('warning', 'Only when the learner can still succeed.')],
      },
    ]);
    const box = container.querySelector('details.callout');
    expect(box).not.toBeNull();
    expect(box?.getAttribute('data-kind')).toBe('warning');
    // no second disclosure around it, and the header is the one summary of the box
    expect(container.querySelectorAll('details')).toHaveLength(1);
    expect(box?.querySelectorAll(':scope > summary')).toHaveLength(1);
    expect(within(box as HTMLElement).getByText('Why does it help?')).toBeTruthy();
    // the text is inside the box, in its body
    expect(box?.querySelector('.callout__body')?.textContent).toContain(
      'Only when the learner can still succeed.',
    );
    // a closed <details> keeps its summary shown; the body is what the browser hides
    expect((box as HTMLDetailsElement).open).toBe(false);
  });

  it('keeps the kind of every callout for its colour', () => {
    const { container } = show([
      callout('note', 'a'),
      callout('tip', 'b'),
      callout('warning', 'c'),
      callout('important', 'd'),
    ]);
    expect(
      [...container.querySelectorAll('.callout')].map((c) => c.getAttribute('data-kind')),
    ).toEqual(['note', 'tip', 'warning', 'important']);
  });

  it('a details block that is not a callout stays a plain disclosure', () => {
    const { container } = show([
      {
        type: 'details',
        summary: [text('More')],
        children: [{ type: 'paragraph', children: [text('Detail.')] }],
      },
    ]);
    expect(container.querySelector('details.callout')).toBeNull();
    expect(container.querySelector('details.disclosure-block')).not.toBeNull();
  });
});
