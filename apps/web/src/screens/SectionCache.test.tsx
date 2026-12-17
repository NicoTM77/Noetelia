// Regression (card t_6c4e5e57, review round 1): Recent changes and a section's history read the same
// section. They once stored different shapes under the one `['section', id]` key, so opening a
// section's history from Recent changes (a warm cache) threw and blanked the whole app. Both
// screens now share `sectionOptions`; these tests run them one after the other on ONE query client,
// in both orders, which is exactly what a click on "View changes" does.
import { cleanup, render, screen } from '@testing-library/react';
import { QueryClientProvider } from '@tanstack/react-query';
import { afterEach, describe, expect, it } from 'vitest';

import { AnnounceProvider } from '../components/ui.tsx';
import { createQueryClient, keys } from '../lib/queries.ts';
import type { ChangeItem, Section, SessionState } from '../lib/types.ts';
import { json, mockFetch } from '../test/utils.tsx';

import { ChangesScreen } from './Changes.tsx';
import { HistoryScreen } from './History.tsx';

const SECTION_ID = '0198a000-0000-7000-8000-0000000000a1';
const ARTICLE_ID = '0198a000-0000-7000-8000-0000000000b1';
const REVISION_ID = '0198a000-0000-7000-8000-0000000000c1';
const PRINCIPAL = { id: 'p1', type: 'session' as const, display_name: 'Nico' };

const SESSION: SessionState = {
  csrf_token: 'csrf',
  user: { id: 'u1', username: 'nico' },
  principal: { type: 'session', display_name: 'Nico', scopes: ['admin', 'knowledge:write'] },
};

const SECTION = {
  id: SECTION_ID,
  revision: 'rev-section',
  article_id: ARTICLE_ID,
  parent_id: null,
  position: 0,
  depth: 1,
  title: 'Light reactions',
  summary: null,
  body: { source: 'Text.', ast: { type: 'root', children: [] } },
  language: null,
  coverage: {},
} as unknown as Section;

const ARTICLE = {
  id: ARTICLE_ID,
  revision: 'rev-article',
  title: 'Photosynthesis',
  home_folder_id: 'f1',
  language: 'en',
  included: { media: [], sources: [] },
};

const CHANGE: ChangeItem = {
  id: REVISION_ID,
  entity_type: 'section',
  entity_id: SECTION_ID,
  number: 2,
  created_at: '2026-12-17T09:00:00Z',
  principal: PRINCIPAL,
  change_class: 'editorial',
  reason: null,
  restores: null,
  changed: ['body'],
  entity: { entity_type: 'section', id: SECTION_ID, title: SECTION.title, state: 'live' },
};

function routes() {
  const page = (items: unknown[]) => () => json({ items, next_cursor: null });
  return mockFetch({
    'GET /api/v1/auth/session': () => json(SESSION),
    'GET /api/v1/folders': page([]),
    'GET /api/v1/changes': page([CHANGE]),
    'GET /api/v1/revisions': page([CHANGE]),
    [`GET /api/v1/revisions/${REVISION_ID}`]: () =>
      json({
        ...CHANGE,
        snapshot: { entity_type: 'section', title: SECTION.title, body: { source: 'Text.' } },
      }),
    [`GET /api/v1/sections/${SECTION_ID}`]: () =>
      json(SECTION, { headers: { ETag: '"rev-section"' } }),
    [`GET /api/v1/articles/${ARTICLE_ID}`]: () =>
      json(ARTICLE, { headers: { ETag: '"rev-article"' } }),
  });
}

function view(client: ReturnType<typeof createQueryClient>, ui: React.ReactElement) {
  return render(
    <QueryClientProvider client={client}>
      <AnnounceProvider>{ui}</AnnounceProvider>
    </QueryClientProvider>,
  );
}

afterEach(cleanup);

describe('the section cache is shared by Recent changes and the section history', () => {
  it('opens a section history after Recent changes filled the cache', async () => {
    routes();
    const client = createQueryClient();
    const first = view(client, <ChangesScreen />);
    // The feed resolves the parent article of the lone section change: the section was read.
    expect(await screen.findByText('Photosynthesis')).toBeTruthy();
    first.unmount();

    // `keys.section` holds the whole response: `{ data, revision }`.
    const cached = client.getQueryData<{ data: Section }>(keys.section(SECTION_ID));
    expect(cached?.data.article_id).toBe(ARTICLE_ID);

    view(
      client,
      <HistoryScreen entityType="section" entityId={SECTION_ID} revisionId={REVISION_ID} />,
    );
    expect(await screen.findByRole('heading', { name: 'History: Light reactions' })).toBeTruthy();
  });

  it('finds the parent article in Recent changes after the section history filled the cache', async () => {
    routes();
    const client = createQueryClient();
    const first = view(client, <HistoryScreen entityType="section" entityId={SECTION_ID} />);
    expect(await screen.findByRole('heading', { name: 'History: Light reactions' })).toBeTruthy();
    first.unmount();

    view(client, <ChangesScreen />);
    expect(await screen.findByText('Photosynthesis')).toBeTruthy();
  });
});
