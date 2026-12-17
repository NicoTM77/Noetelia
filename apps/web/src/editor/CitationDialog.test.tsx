// Edit citation of a quote: the verbatim passage is the marked article text, and it stays in step
// with it. A passage that was saved for older words is replaced on save, and the dialog says so.
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';

import { S } from '../lib/strings.ts';
import type { SourceSummary } from '../lib/types.ts';

import { findCitations } from './citations.ts';
import { CitationDialog, type CitationSubmit } from './CitationDialog.tsx';

const SOURCE = '01a28100-9689-7cc3-b11f-7ff1dd63333e';
const CITE = '01a28100-9689-7cc3-b11f-7ff1dd63333d';

const summary: SourceSummary = {
  id: SOURCE,
  title: 'Distributed practice',
  authors: ['Cepeda, N.'],
  year: 2006,
  url: null,
  type: 'article-journal',
};
const known = new Map([[SOURCE, summary]]);

function citationIn(markdown: string) {
  const [citation] = findCitations(markdown);
  if (citation === undefined) throw new Error('no citation in the test text');
  return citation;
}

async function save(markdown: string): Promise<{
  submitted: CitationSubmit;
  stale: string | undefined;
}> {
  const user = userEvent.setup();
  const onSubmit = vi.fn<(submit: CitationSubmit) => void>();
  const dialog = (open: boolean) => (
    <CitationDialog
      open={open}
      onClose={() => undefined}
      citation={citationIn(markdown)}
      known={known}
      selectionText=""
      canCitePrecedingText
      onSubmit={onSubmit}
    />
  );
  // the dialog resets its steps when it opens, as the editor opens it
  const { rerender } = render(dialog(false));
  rerender(dialog(true));
  await screen.findByTestId('citation-source');
  const stale = screen.queryByTestId('quoted-text-stale')?.textContent ?? undefined;
  await user.click(screen.getByTestId('citation-submit'));
  const [submitted] = onSubmit.mock.calls[0] ?? [];
  if (submitted === undefined) throw new Error('nothing was submitted');
  return { submitted, stale };
}

const cite = (label: string, passage: string): string =>
  `:cite[${label}]{id=${CITE} kind=quote src="noetelia:source/${SOURCE}#pages=4" passage="${passage}"}`;

describe('Edit citation of a quote', () => {
  it('keeps the passage in step with the marked words after they were edited', async () => {
    const { submitted, stale } = await save(cite('Level four text, edited.', 'Level four text.'));
    expect(submitted.values.passage).toBe('Level four text, edited.');
    // the dialog said what the old passage was and that saving replaces it
    expect(stale).toBe(S.citation.quotedTextChanged('Level four text.'));
    expect(screen.getByTestId('quoted-text').querySelector('blockquote')?.textContent).toBe(
      'Level four text, edited.',
    );
  });

  it('shows nothing about a changed passage when the words are the same', async () => {
    const { submitted, stale } = await save(cite('Level four text.', 'Level four text.'));
    expect(submitted.values.passage).toBe('Level four text.');
    expect(stale).toBeUndefined();
  });

  it('leaves the passage of a bare quote citation, which supports the text before it, alone', async () => {
    const { submitted } = await save(
      `Some words. :cite{id=${CITE} kind=quote src="noetelia:source/${SOURCE}" passage="Exactly this."}`,
    );
    expect(submitted.values.passage).toBe('Exactly this.');
    expect(submitted.label).toBeNull();
  });

  it('does not touch the pinpoint of the citation', async () => {
    const { submitted } = await save(cite('Words.', 'Words.'));
    expect(submitted.values.sources[0]?.locator.pages).toBe('4');
  });
});
