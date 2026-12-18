// Move to Trash (article.delete): the dialog names the article, cancelling sends nothing, the
// confirmed request is a dry run and then the DELETE with the article's revision, dependents need
// the second confirmation with the dry run's token, and a stale, vanished or refused answer is never
// shown as success (card t_86cdd6f7, FR-KB-009).
import { useState } from 'react';

import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it } from 'vitest';

import { canTrash } from '../lib/queries.ts';
import { S } from '../lib/strings.ts';
import type { DryRunResult, SessionState } from '../lib/types.ts';
import { json, mockFetch, problem, renderApp, type RecordedCall } from '../test/utils.tsx';

import { MoveToTrashDialog, type TrashTarget } from './MoveToTrashDialog.tsx';

const ARTICLE = '0198a000-0000-7000-8000-000000000001';
const FOLDER = '0198a000-0000-7000-8000-0000000000f1';
const PATH = `/api/v1/articles/${ARTICLE}`;
const DELETE = `DELETE ${PATH}`;
const TARGET: TrashTarget = {
  id: ARTICLE,
  title: 'Spaced repetition',
  revision: 'a1',
  homeFolderId: FOLDER,
};

const dry = (extra: Partial<DryRunResult> = {}): DryRunResult => ({
  dry_run: true,
  valid: true,
  warnings: [],
  dependents: [],
  confirmation_required: false,
  confirmation_token: 'token-1',
  expires_at: '2026-12-18T12:00:00Z',
  ...extra,
});

const isDry = (call: RecordedCall): boolean => call.url.includes('dry_run=true');
const real = (calls: readonly RecordedCall[]): RecordedCall[] =>
  calls.filter((c) => c.method === 'DELETE' && !isDry(c));
const dryRuns = (calls: readonly RecordedCall[]): RecordedCall[] =>
  calls.filter((c) => c.method === 'DELETE' && isDry(c));

function Harness() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button
        type="button"
        onClick={() => {
          setOpen(true);
        }}
      >
        Opener
      </button>
      <MoveToTrashDialog
        open={open}
        onClose={() => {
          setOpen(false);
        }}
        target={TARGET}
      />
    </>
  );
}

const textOf = (id: string | null): string =>
  (id === null ? null : document.getElementById(id))?.textContent ?? '';

async function openDialog() {
  const user = userEvent.setup();
  const app = renderApp(<Harness />);
  await user.click(screen.getByRole('button', { name: 'Opener' }));
  const dialog = await screen.findByRole('alertdialog');
  return { user, dialog, ...app };
}

beforeEach(() => {
  window.history.replaceState(null, '', `/articles/${ARTICLE}`);
});

describe('canTrash', () => {
  const session = (scopes: string[], type: 'session' | 'agent' = 'session'): SessionState => ({
    csrf_token: 'c',
    user: { id: 'u', username: 'nico' },
    principal: { type, display_name: 'Nico', scopes },
  });

  it('is offered to a session that holds knowledge:delete', () => {
    expect(canTrash(session(['knowledge:read', 'knowledge:delete']))).toBe(true);
  });

  it('is not offered without that scope or to another principal type', () => {
    expect(canTrash(session(['knowledge:read', 'knowledge:write', 'admin']))).toBe(false);
    expect(canTrash(session(['knowledge:delete'], 'agent'))).toBe(false);
  });

  it('treats the real answer, which carries no principal, as the owner’s own session', () => {
    expect(canTrash({ csrf_token: 'c', user: { id: 'u', username: 'nico' } })).toBe(true);
    expect(canTrash(undefined)).toBe(true);
  });
});

describe('Move to Trash dialog', () => {
  it('names the article, says it can be restored, and sends nothing when opened or cancelled', async () => {
    const http = mockFetch({});
    const { user, dialog } = await openDialog();
    expect(textOf(dialog.getAttribute('aria-labelledby'))).toBe(
      S.moveToTrash.title('Spaced repetition'),
    );
    expect(textOf(dialog.getAttribute('aria-describedby'))).toMatch(
      /Spaced repetition.*restore it from Trash/u,
    );
    // the safe choice has the focus
    expect(document.activeElement).toBe(
      within(dialog).getByRole('button', { name: S.moveToTrash.cancel }),
    );
    expect(http.calls).toHaveLength(0);

    await user.click(within(dialog).getByRole('button', { name: S.moveToTrash.cancel }));
    await waitFor(() => {
      expect(screen.queryByRole('alertdialog')).toBeNull();
    });
    expect(http.calls).toHaveLength(0);
    expect(window.location.pathname).toBe(`/articles/${ARTICLE}`);

    // Esc cancels as well (a browser turns Esc into the dialog's `cancel` event; jsdom does not)
    await user.click(screen.getByRole('button', { name: 'Opener' }));
    fireEvent(await screen.findByRole('alertdialog'), new Event('cancel', { cancelable: true }));
    await waitFor(() => {
      expect(screen.queryByRole('alertdialog')).toBeNull();
    });
    expect(http.calls).toHaveLength(0);
  });

  it('checks with a dry run, then deletes once with the revision and the reason, and goes to the Library', async () => {
    const http = mockFetch({
      [DELETE]: (call) =>
        isDry(call)
          ? json(dry())
          : json({ entity_type: 'article', id: ARTICLE, label: 'Spaced repetition' }),
    });
    const { user, dialog, client } = await openDialog();
    await user.type(within(dialog).getByLabelText(/Reason/u), 'Duplicate – see “Memory”');
    await user.click(within(dialog).getByRole('button', { name: S.moveToTrash.go }));

    await waitFor(() => {
      expect(window.location.pathname).toBe('/library');
    });
    expect(window.location.search).toBe(`?folder=${FOLDER}`);
    expect(dryRuns(http.calls)).toHaveLength(1);
    expect(dryRuns(http.calls)[0]?.headers.get('If-Match')).toBe('"a1"');
    const writes = real(http.calls);
    expect(writes).toHaveLength(1);
    expect(writes[0]?.headers.get('If-Match')).toBe('"a1"');
    expect(writes[0]?.headers.get('X-Delete-Reason')).toBe(
      encodeURIComponent('Duplicate – see “Memory”'),
    );
    expect(writes[0]?.headers.has('X-Confirmation-Token')).toBe(false);
    expect((await screen.findByTestId('toast')).textContent).toBe(
      S.moveToTrash.moved('Spaced repetition'),
    );
    // what the article's page and the lists held is dropped or refreshed
    expect(client.getQueryState(['article', ARTICLE])).toBeUndefined();
  });

  it('lists the dependents and sends the token of the dry run only after a second confirmation', async () => {
    const http = mockFetch({
      [DELETE]: (call) =>
        isDry(call)
          ? json(
              dry({
                confirmation_required: true,
                dependents: [{ entity_type: 'article', kind: 'relationship', count: 2 }],
              }),
            )
          : json({ entity_type: 'article', id: ARTICLE, label: 'Spaced repetition' }),
    });
    const { user, dialog } = await openDialog();
    await user.click(within(dialog).getByRole('button', { name: S.moveToTrash.go }));

    await within(dialog).findByRole('list', { name: S.moveToTrash.effectsLabel });
    expect(within(dialog).getByText('2 relationships to other items')).not.toBeNull();
    expect(real(http.calls)).toHaveLength(0);
    expect(document.activeElement).toBe(
      within(dialog).getByRole('button', { name: S.moveToTrash.cancel }),
    );

    await user.click(within(dialog).getByRole('button', { name: S.moveToTrash.confirm }));
    await waitFor(() => {
      expect(window.location.pathname).toBe('/library');
    });
    const writes = real(http.calls);
    expect(writes).toHaveLength(1);
    expect(writes[0]?.headers.get('X-Confirmation-Token')).toBe('token-1');
  });

  it('repeats the check, never the old token, when the confirmation is out of date', async () => {
    let attempts = 0;
    const http = mockFetch({
      [DELETE]: (call) => {
        if (isDry(call)) {
          return json(
            dry({
              confirmation_required: true,
              dependents: [{ entity_type: 'article', kind: 'relationship', count: 1 }],
              confirmation_token: `token-${String(dryRuns(http.calls).length)}`,
            }),
          );
        }
        attempts += 1;
        return problem(409, 'state_conflict', {
          errors: [
            {
              location: 'header',
              path: '/X-Confirmation-Token',
              code: 'confirmation_invalid',
              message: 'expired',
            },
          ],
        });
      },
    });
    const { user, dialog } = await openDialog();
    await user.click(within(dialog).getByRole('button', { name: S.moveToTrash.go }));
    await user.click(await within(dialog).findByRole('button', { name: S.moveToTrash.confirm }));

    await within(dialog).findByText(S.moveToTrash.tokenInvalid);
    expect(attempts).toBe(1);
    expect(dryRuns(http.calls)).toHaveLength(2);
    expect(window.location.pathname).toBe(`/articles/${ARTICLE}`);
  });

  it('a stale article (412) is reported once, nothing is trashed or retried', async () => {
    const http = mockFetch({ [DELETE]: () => problem(412, 'stale_revision') });
    const { user, dialog } = await openDialog();
    await user.click(within(dialog).getByRole('button', { name: S.moveToTrash.go }));

    const alert = await within(dialog).findByRole('alert');
    expect(alert.textContent).toContain(S.moveToTrash.staleTitle);
    expect(alert.textContent).toContain('not moved to Trash');
    expect(document.activeElement).toBe(
      within(dialog).getByRole('button', { name: S.moveToTrash.reload }),
    );
    expect(real(http.calls)).toHaveLength(0); // the dry run already answered 412
    expect(http.calls).toHaveLength(1);
    expect(window.location.pathname).toBe(`/articles/${ARTICLE}`);
    expect(screen.queryByTestId('toast')).toBeNull();
  });

  it('a refusal (403) says so and is not success', async () => {
    mockFetch({ [DELETE]: () => problem(403, 'forbidden') });
    const { user, dialog } = await openDialog();
    await user.click(within(dialog).getByRole('button', { name: S.moveToTrash.go }));

    expect((await within(dialog).findByRole('alert')).textContent).toContain(
      S.moveToTrash.notAllowed,
    );
    expect(window.location.pathname).toBe(`/articles/${ARTICLE}`);
    expect(screen.queryByTestId('toast')).toBeNull();
    // the buttons work again and the focus is on the safe one
    expect(document.activeElement).toBe(
      within(dialog).getByRole('button', { name: S.moveToTrash.cancel }),
    );
    expect(
      within(dialog).getByRole<HTMLButtonElement>('button', { name: S.moveToTrash.go }).disabled,
    ).toBe(false);
  });

  it('an article that is already gone (404) closes with a message, not with a success', async () => {
    mockFetch({ [DELETE]: () => problem(404, 'not_found') });
    const { user, dialog } = await openDialog();
    await user.click(within(dialog).getByRole('button', { name: S.moveToTrash.go }));

    await waitFor(() => {
      expect(screen.queryByRole('alertdialog')).toBeNull();
    });
    expect(document.getElementById('announcer')?.textContent).toContain(S.moveToTrash.gone);
    expect(screen.queryByTestId('toast')).toBeNull();
    expect(window.location.pathname).toBe(`/articles/${ARTICLE}`);
  });

  it('an unreachable server keeps the dialog open and says the article is untouched', async () => {
    mockFetch({ [DELETE]: () => problem(503, 'unavailable', { retryable: true }) });
    const { user, dialog } = await openDialog();
    await user.click(within(dialog).getByRole('button', { name: S.moveToTrash.go }));

    expect((await within(dialog).findByRole('alert')).textContent).toContain(S.errors.unavailable);
    expect(window.location.pathname).toBe(`/articles/${ARTICLE}`);
  });
});
