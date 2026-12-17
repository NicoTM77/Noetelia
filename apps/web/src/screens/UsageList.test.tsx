// Sources, "Cited in": one row per citing section, read page by page from `source.usages`
// (card t_31c79dd8; the browser no longer scans articles). The list says "complete" only when the
// server gave its last page, and a failed page is never shown as the end.
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';

import { S } from '../lib/strings.ts';
import type { SessionState, Source, SourceUsage } from '../lib/types.ts';
import { json, mockFetch, problem, renderApp } from '../test/utils.tsx';

import { UsageList } from './Sources.tsx';

const SOURCE = { id: '0198a000-0000-7000-8000-0000000000e1', title: 'Cepeda 2006' } as Source;
const SESSION: SessionState = {
  csrf_token: 'csrf',
  user: { id: 'u1', username: 'nico' },
  principal: { type: 'session', display_name: 'Nico', scopes: ['admin', 'knowledge:write'] },
};
const PATH = `/api/v1/sources/${SOURCE.id}/usages`;

const foot = (): string => within(screen.getByTestId('usage-foot')).getByRole('status').textContent;

const row = (article: string, section: string, citations = 1): SourceUsage => ({
  article_id: `0198a000-0000-7000-8000-00000000a${article}`,
  article_title: `Article ${article}`,
  section_id: `0198a000-0000-7000-8000-00000000b${section}`,
  section_title: `Section ${section}`,
  citation_count: citations,
});

describe('UsageList', () => {
  it('reads every page, groups sections under their article and links to the exact section', async () => {
    const user = userEvent.setup();
    const m = mockFetch({
      'GET /api/v1/auth/session': () => json(SESSION),
      [`GET ${PATH}`]: ({ url }) =>
        url.includes('cursor=next')
          ? json({ items: [row('1', '3'), row('2', '4', 2)], next_cursor: null })
          : json({ items: [row('1', '1'), row('1', '2', 3)], next_cursor: 'next' }),
    });
    renderApp(<UsageList source={SOURCE} />);

    expect(await screen.findByRole('link', { name: /Section 2/u })).toBeTruthy();
    // a next page exists: the list says so and does not claim to be complete
    expect(foot()).toBe(S.sources.usageProgress(2));
    expect(m.calls.find((c) => c.url.includes(PATH))?.url).toContain('limit=50');

    await user.click(screen.getByTestId('usage-more'));
    await waitFor(() => {
      expect(foot()).toBe(S.sources.usageComplete(4, 2, 7));
    });
    expect(screen.queryByTestId('usage-more')).toBeNull();
    expect(m.calls.filter((c) => c.url.includes(PATH))[1]?.url).toContain('cursor=next');

    // each section links to its own anchor, and the article once as the group title
    const link = screen.getByRole('link', {
      name: S.sources.usageOpenSection('Section 4', 'Article 2'),
    });
    expect(link.getAttribute('href')).toBe(
      '/articles/0198a000-0000-7000-8000-00000000a2#section-0198a000-0000-7000-8000-00000000b4',
    );
    expect(screen.getAllByRole('link', { name: 'Article 1' })).toHaveLength(1);
  });

  it('says so when nothing cites the source', async () => {
    mockFetch({
      'GET /api/v1/auth/session': () => json(SESSION),
      [`GET ${PATH}`]: () => json({ items: [], next_cursor: null }),
    });
    renderApp(<UsageList source={SOURCE} />);
    expect(await screen.findByTestId('usage-none')).toBeTruthy();
    expect(screen.queryByTestId('usage-foot')).toBeNull();
  });

  it('a failed first page is an error with a retry, not an empty list', async () => {
    let fail = true;
    mockFetch({
      'GET /api/v1/auth/session': () => json(SESSION),
      [`GET ${PATH}`]: () =>
        fail
          ? problem(500, 'internal_error', { retryable: true })
          : json({ items: [row('1', '1')], next_cursor: null }),
    });
    renderApp(<UsageList source={SOURCE} />);
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(screen.queryByTestId('usage-none')).toBeNull();
    fail = false;
    await userEvent.setup().click(screen.getByRole('button', { name: /Try again/u }));
    expect(await screen.findByRole('link', { name: /Section 1/u })).toBeTruthy();
  });

  it('a failed later page never reads as the end of the list', async () => {
    mockFetch({
      'GET /api/v1/auth/session': () => json(SESSION),
      [`GET ${PATH}`]: ({ url }) =>
        url.includes('cursor=next')
          ? problem(500, 'internal_error', { retryable: true })
          : json({ items: [row('1', '1')], next_cursor: 'next' }),
    });
    renderApp(<UsageList source={SOURCE} />);
    await userEvent.setup().click(await screen.findByTestId('usage-more'));
    await waitFor(() => {
      expect(foot()).toBe(S.sources.usageMoreFailed);
    });
    expect(foot()).not.toContain('This is the complete list');
    expect(screen.getByRole('link', { name: /Section 1/u })).toBeTruthy();
    expect(screen.getByTestId('usage-retry')).toBeTruthy();
  });

  it('a later page that failed without being marked retryable can still be asked for again', async () => {
    let failing = true;
    mockFetch({
      'GET /api/v1/auth/session': () => json(SESSION),
      [`GET ${PATH}`]: ({ url }) =>
        url.includes('cursor=next')
          ? failing
            ? problem(409, 'conflict', { retryable: false })
            : json({ items: [row('2', '2')], next_cursor: null })
          : json({ items: [row('1', '1')], next_cursor: 'next' }),
    });
    renderApp(<UsageList source={SOURCE} />);
    const user = userEvent.setup();
    await user.click(await screen.findByTestId('usage-more'));
    const retry = await screen.findByTestId('usage-retry');
    expect(foot()).toBe(S.sources.usageMoreFailed);
    failing = false;
    await user.click(retry);
    await waitFor(() => {
      expect(foot()).toBe(S.sources.usageComplete(2, 2, 2));
    });
    expect(screen.queryByTestId('usage-retry')).toBeNull();
    expect(screen.getByRole('link', { name: /Section 2/u })).toBeTruthy();
  });
});
