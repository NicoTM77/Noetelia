// Writing a section summary from reading mode: a section write conditional on that section's own
// revision (D-013), with the server's answer shown, never guessed.
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';

import { S } from '../lib/strings.ts';
import type { SessionState } from '../lib/types.ts';
import { json, mockFetch, problem, renderApp } from '../test/utils.tsx';

import { SectionSummaryDialog, type SummaryTarget } from './SectionSummary.tsx';

const SECTION_ID = '0198a000-0000-7000-8000-0000000000a1';
const ARTICLE_ID = '0198a000-0000-7000-8000-0000000000b1';
const SESSION: SessionState = {
  csrf_token: 'csrf',
  user: { id: 'u1', username: 'nico' },
  principal: { type: 'session', display_name: 'Nico', scopes: ['admin', 'knowledge:write'] },
};

const target = (summary: string | null): SummaryTarget => ({
  articleId: ARTICLE_ID,
  section: {
    id: SECTION_ID,
    title: 'Light reactions',
    revision: 'rev-7',
    summary:
      summary === null ? null : ({ source: summary, ast: { type: 'root', children: [] } } as never),
  },
});

describe('SectionSummaryDialog', () => {
  it('saves the summary with the section revision and closes', async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    const m = mockFetch({
      'GET /api/v1/auth/session': () => json(SESSION),
      [`PATCH /api/v1/sections/${SECTION_ID}`]: () => json({ id: SECTION_ID }),
    });
    renderApp(<SectionSummaryDialog target={target(null)} onClose={onClose} />);
    await user.type(await screen.findByLabelText(S.summary.label), 'Light becomes sugar.');
    await user.click(screen.getByTestId('summary-save'));
    await waitFor(() => {
      expect(onClose).toHaveBeenCalled();
    });
    const call = m.calls.find((c) => c.method === 'PATCH');
    expect(call?.headers.get('If-Match')).toBe('"rev-7"');
    expect(call?.body).toEqual({
      summary_source: 'Light becomes sugar.',
      change_class: 'editorial',
    });
  });

  it('asks for text instead of saving an empty summary, and offers to remove only an existing one', async () => {
    const user = userEvent.setup();
    const m = mockFetch({ 'GET /api/v1/auth/session': () => json(SESSION) });
    const first = renderApp(
      <SectionSummaryDialog target={target(null)} onClose={() => undefined} />,
    );
    await user.click(await screen.findByTestId('summary-save'));
    expect(await screen.findByText(S.summary.required)).toBeTruthy();
    expect(m.calls.some((c) => c.method === 'PATCH')).toBe(false);
    expect(screen.queryByTestId('summary-remove')).toBeNull();
    first.unmount();

    renderApp(<SectionSummaryDialog target={target('Old summary.')} onClose={() => undefined} />);
    expect(await screen.findByTestId('summary-remove')).toBeTruthy();
    expect(screen.getByLabelText<HTMLTextAreaElement>(S.summary.label).value).toBe('Old summary.');
  });

  it('removing sends null, not an empty string', async () => {
    const user = userEvent.setup();
    const m = mockFetch({
      'GET /api/v1/auth/session': () => json(SESSION),
      [`PATCH /api/v1/sections/${SECTION_ID}`]: () => json({ id: SECTION_ID }),
    });
    renderApp(<SectionSummaryDialog target={target('Old summary.')} onClose={() => undefined} />);
    await user.click(await screen.findByTestId('summary-remove'));
    await waitFor(() => {
      expect(m.calls.some((c) => c.method === 'PATCH')).toBe(true);
    });
    expect(
      (m.calls.find((c) => c.method === 'PATCH')?.body as { summary_source: unknown })
        .summary_source,
    ).toBeNull();
  });

  it('a section that changed meanwhile is reported, not overwritten', async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    mockFetch({
      'GET /api/v1/auth/session': () => json(SESSION),
      [`PATCH /api/v1/sections/${SECTION_ID}`]: () => problem(412, 'stale_revision'),
    });
    renderApp(<SectionSummaryDialog target={target(null)} onClose={onClose} />);
    await user.type(await screen.findByLabelText(S.summary.label), 'Text.');
    await user.click(screen.getByTestId('summary-save'));
    expect(await screen.findByText(S.summary.stale)).toBeTruthy();
    expect(onClose).not.toHaveBeenCalled();
  });
});
