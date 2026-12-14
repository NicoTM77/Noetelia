// What the pickers insert must be valid Noetelia Markdown: the shared parser accepts it.
import { parse } from '@noetelia/content';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';

import { AnnounceProvider } from '../components/ui.tsx';
import { json, mockFetch } from '../test/utils.tsx';

import { CitationPicker, LinkPicker, escapeLabel, type PickerItem } from './Pickers.tsx';

const SOURCE = '0198a000-0000-7000-8000-000000005a01';
const ARTICLE = '0198a000-0000-7000-8000-0000000000a1';

function valid(source: string): void {
  const result = parse(source, { profile: 'body' });
  expect(result.ok, JSON.stringify(result.ok ? [] : result.errors)).toBe(true);
}

async function pick(
  Picker: typeof CitationPicker,
  query: string,
  routes: Parameters<typeof mockFetch>[0],
): Promise<PickerItem> {
  mockFetch(routes);
  const onPick = vi.fn<(item: PickerItem) => void>();
  const user = userEvent.setup();
  render(
    <AnnounceProvider>
      <Picker open onClose={() => undefined} onPick={onPick} />
    </AnnounceProvider>,
  );
  await user.type(screen.getByRole('searchbox'), query);
  const [row] = await screen.findAllByRole('listitem', {}, { timeout: 3000 });
  if (row === undefined) throw new Error('no result');
  const first = within(row).getByRole('button');
  await user.click(first);
  await waitFor(() => {
    expect(onPick).toHaveBeenCalled();
  });
  const [item] = onPick.mock.calls[0] ?? [];
  if (item === undefined) throw new Error('nothing picked');
  return item;
}

describe('citation picker', () => {
  const routes = {
    'GET /api/v1/sources': () =>
      json({
        items: [
          {
            id: SOURCE,
            title: 'Distributed practice',
            authors: ['Cepeda, N.'],
            year: 2006,
            url: null,
            type: 'article-journal',
          },
        ],
        next_cursor: null,
      }),
  };

  it('inserts a citation of the span that was selected', async () => {
    const item = await pick(CitationPicker, 'dist', routes);
    const text = item.insert('Spaced study works');
    expect(text).toMatch(
      /^:cite\[Spaced study works\]\{id=[0-9a-f-]{36} kind=paraphrase src="noetelia:source\//,
    );
    valid(`A claim. ${text}`);
  });

  it('inserts a bare citation without a selection', async () => {
    const item = await pick(CitationPicker, 'dist', routes);
    valid(`A claim. ${item.insert('')}`);
  });

  it('a label that contains brackets cannot end the directive early', async () => {
    const item = await pick(CitationPicker, 'dist', routes);
    const text = item.insert('a [b] \\ c');
    expect(text).toContain('a \\[b\\] \\\\ c');
    valid(`A claim. ${text}`);
  });
});

describe('link picker', () => {
  it('inserts an internal link by id, with the selected text or the title as its label', async () => {
    const item = await pick(LinkPicker, 'spac', {
      'GET /api/v1/search': () =>
        json({
          items: [
            {
              entity_type: 'article',
              id: ARTICLE,
              title: 'Spaced repetition',
              matched_field: 'title',
              language: 'en',
              snippet: null,
              article: null,
              section: null,
              path: [],
              tags: [],
            },
          ],
          next_cursor: null,
        }),
    });
    expect(item.insert('this article')).toBe(`[this article](noetelia:article/${ARTICLE})`);
    expect(item.insert('')).toBe(`[Spaced repetition](noetelia:article/${ARTICLE})`);
    valid(`See ${item.insert('')}.`);
  });
});

describe('escapeLabel', () => {
  it('escapes brackets and backslashes and flattens newlines', () => {
    expect(escapeLabel('a[b]\\c\nd')).toBe('a\\[b\\]\\\\c d');
  });
});
