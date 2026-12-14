// Trash: purge confirmation (D-053, D-085) and 412 handling without any automatic retry (UN-X-04).
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';

import { S } from '../lib/strings.ts';
import type { PurgeImpact, SessionState, TrashItem } from '../lib/types.ts';
import { json, mockFetch, problem, renderApp } from '../test/utils.tsx';

import { TrashScreen, confirmationMatches } from './Trash.tsx';

const ITEM: TrashItem = {
  entity_type: 'article',
  id: '0198a000-0000-7000-8000-000000000001',
  revision: 'r1',
  label: 'Spaced repetition',
  deleted_at: '2026-12-13T10:00:00Z',
  deleted_by: { id: 'p1', type: 'session', display_name: 'Nico' },
  reason: null,
  parent: null,
  restorable: true,
};

const SESSION: SessionState = {
  csrf_token: 'csrf',
  user: { id: 'u1', username: 'nico' },
  principal: { type: 'session', display_name: 'Nico', scopes: ['admin', 'knowledge:write'] },
};

const IMPACT: PurgeImpact = {
  dry_run: true,
  entity: { entity_type: 'article', id: ITEM.id, title: ITEM.label, state: 'trashed' },
  counts: {
    revisions: 4,
    relationships: 2,
    sections: 3,
    claims: 5,
    media_withdrawn: 1,
    media_retained: 2,
    learning_events: 0,
  },
  media_withdrawal: 'at_confirmation',
  gc_grace_seconds: 86_400,
  earliest_unlink_at: '2026-12-20T00:00:00Z',
};

const TRASH = '/api/v1/trash';

function routes(extra: Parameters<typeof mockFetch>[0] = {}) {
  return {
    'GET /api/v1/auth/session': () => json(SESSION),
    [`GET ${TRASH}`]: () => json({ items: [ITEM], next_cursor: null }),
    [`DELETE ${TRASH}/${ITEM.id}`]: ({ url }: { url: string }) =>
      url.includes('dry_run=true') ? json(IMPACT) : new Response(null, { status: 204 }),
    ...extra,
  };
}

async function openPurgeDialog() {
  const user = userEvent.setup();
  renderApp(<TrashScreen />);
  const open = await screen.findByRole('button', { name: /Delete permanently…/ });
  await user.click(open);
  const dialog = await screen.findByRole('alertdialog');
  await within(dialog).findByText(S.trash.impactRevisions(4));
  return { user, dialog };
}

describe('confirmationMatches', () => {
  it('compares the typed text with the title after trimming and normalisation', () => {
    expect(confirmationMatches(' Spaced repetition ', 'Spaced repetition')).toBe(true);
    expect(confirmationMatches('Spaced repetitio', 'Spaced repetition')).toBe(false);
    expect(confirmationMatches('spaced repetition', 'Spaced repetition')).toBe(false);
    expect(confirmationMatches('Cafe\u0301', 'Café')).toBe(true);
  });
});

describe('Trash: permanent deletion needs an explicit confirmation', () => {
  it('shows what will be removed (dry run) and does not delete before the title is typed', async () => {
    const http = mockFetch(routes());
    const { user, dialog } = await openPurgeDialog();

    // the dry run is a counts-only request that carries the revision of the item
    const dry = http.calls.find((c) => c.method === 'DELETE');
    expect(dry?.url).toContain('dry_run=true');
    expect(dry?.headers.get('If-Match')).toBe('"r1"');

    expect(within(dialog).getByText(S.trash.impactMediaWithdrawn(1))).toBeTruthy();
    expect(within(dialog).getByText(S.trash.impactMediaRetained(2))).toBeTruthy();
    expect(within(dialog).getByText(S.trash.backupNote)).toBeTruthy();

    const go = within(dialog).getByRole('button', { name: S.trash.purgeGo });
    expect(go.getAttribute('aria-disabled')).toBe('true');
    await user.click(go);
    // nothing was sent; the dialog explains and keeps the user in the field
    expect(
      http.calls.filter((c) => c.method === 'DELETE' && !c.url.includes('dry_run')),
    ).toHaveLength(0);
    expect(within(dialog).getByText(S.trash.confirmMismatch)).toBeTruthy();
    expect(document.activeElement).toBe(within(dialog).getByLabelText(S.trash.confirmLabel));
  });

  it('cancel is the initial focus and never deletes', async () => {
    const http = mockFetch(routes());
    const { user, dialog } = await openPurgeDialog();
    expect(document.activeElement).toBe(
      within(dialog).getByRole('button', { name: S.trash.purgeCancel }),
    );
    await user.click(within(dialog).getByRole('button', { name: S.trash.purgeCancel }));
    expect(
      http.calls.filter((c) => c.method === 'DELETE' && !c.url.includes('dry_run')),
    ).toHaveLength(0);
  });

  it('deletes only after the exact title is typed, with the revision, and removes the row', async () => {
    const http = mockFetch(routes());
    const { user, dialog } = await openPurgeDialog();
    await user.type(within(dialog).getByLabelText(S.trash.confirmLabel), ITEM.label);
    await user.click(within(dialog).getByRole('button', { name: S.trash.purgeGo }));
    await waitFor(() => {
      expect(screen.queryByRole('alertdialog')).toBeNull();
    });
    const real = http.calls.filter((c) => c.method === 'DELETE' && !c.url.includes('dry_run'));
    expect(real).toHaveLength(1);
    expect(real[0]?.headers.get('If-Match')).toBe('"r1"');
    expect(await screen.findByText(S.trash.empty)).toBeTruthy();
  });

  it('is not offered without the admin scope', async () => {
    mockFetch(
      routes({
        'GET /api/v1/auth/session': () =>
          json({
            ...SESSION,
            principal: { type: 'session', display_name: 'Nico', scopes: ['knowledge:write'] },
          }),
      }),
    );
    renderApp(<TrashScreen />);
    await screen.findByRole('heading', { name: ITEM.label });
    expect(screen.queryByRole('button', { name: /Delete permanently…/ })).toBeNull();
  });
});

describe('Trash: 412 stale revision is shown once and never retried', () => {
  it('purge: closes the dialog, explains, sends no second request', async () => {
    const http = mockFetch(
      routes({
        [`DELETE ${TRASH}/${ITEM.id}`]: ({ url }: { url: string }) =>
          url.includes('dry_run=true')
            ? json(IMPACT)
            : problem(412, 'stale_revision', { current: { id: ITEM.id, revision: 'r2' } }),
      }),
    );
    const { user, dialog } = await openPurgeDialog();
    await user.type(within(dialog).getByLabelText(S.trash.confirmLabel), ITEM.label);
    await user.click(within(dialog).getByRole('button', { name: S.trash.purgeGo }));

    const alert = await screen.findByText(S.trash.staleTitle);
    expect(alert.closest('[role="alert"]')).not.toBeNull();
    await new Promise((resolve) => setTimeout(resolve, 150));
    const real = http.calls.filter((c) => c.method === 'DELETE' && !c.url.includes('dry_run'));
    expect(real).toHaveLength(1);
    // the item is still listed: nothing happened
    expect(screen.getByRole('heading', { name: ITEM.label })).toBeTruthy();

    // "Reload list" is the only way on, and it is the user's action
    const lists = http.count(`GET ${TRASH}`);
    await user.click(screen.getByRole('button', { name: S.trash.reloadList }));
    await waitFor(() => {
      expect(http.count(`GET ${TRASH}`)).toBe(lists + 1);
    });
  });

  it('restore: shows the same notice and sends exactly one request', async () => {
    const http = mockFetch(
      routes({
        [`POST ${TRASH}/${ITEM.id}/restore`]: () => problem(412, 'stale_revision'),
      }),
    );
    const user = userEvent.setup();
    renderApp(<TrashScreen />);
    await user.click(await screen.findByRole('button', { name: /^Restore/ }));
    expect(await screen.findByText(S.trash.staleTitle)).toBeTruthy();
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(http.count(`POST ${TRASH}/${ITEM.id}/restore`)).toBe(1);
  });

  it('restore: a successful restore removes the row and says what is left', async () => {
    mockFetch(routes({ [`POST ${TRASH}/${ITEM.id}/restore`]: () => json({}) }));
    const user = userEvent.setup();
    renderApp(<TrashScreen />);
    await user.click(await screen.findByRole('button', { name: /^Restore/ }));
    expect(await screen.findByText(S.trash.empty)).toBeTruthy();
    expect(document.getElementById('announcer')?.textContent).toContain(
      S.trash.restored(ITEM.label, 0),
    );
  });
});
