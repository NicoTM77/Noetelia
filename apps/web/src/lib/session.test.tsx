// A lost session while work is unsaved (card v0.2-11 review round 1, design §5): the page stays, the
// message and the sign-in link appear, nothing navigates; without unsaved work the old behaviour
// (leave for the sign-in page) stays.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { SessionNotice } from '../app/SessionNotice.tsx';
import { AnnounceProvider } from '../components/ui.tsx';

import { setCsrfToken } from './api.ts';
import {
  clearSessionEnded,
  handleUnauthenticated,
  hasUnsavedWork,
  isSessionEnded,
  registerUnsavedWork,
  signInHref,
} from './session.ts';
import { S } from './strings.ts';
import { json, mockFetch, problem } from '../test/utils.tsx';

afterEach(() => {
  clearSessionEnded();
  setCsrfToken(undefined);
});

function renderNotice() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <AnnounceProvider>
        <SessionNotice />
      </AnnounceProvider>
    </QueryClientProvider>,
  );
}

describe('handleUnauthenticated', () => {
  it('leaves for the sign-in page when nothing would be lost', () => {
    const leave = vi.fn();
    handleUnauthenticated(leave);
    expect(leave).toHaveBeenCalledOnce();
    expect(isSessionEnded()).toBe(false);
  });

  it('keeps the page while unsaved work exists, and leaves again once it is gone', () => {
    let dirty = true;
    const unregister = registerUnsavedWork(() => dirty);
    const leave = vi.fn();
    expect(hasUnsavedWork()).toBe(true);
    handleUnauthenticated(leave);
    expect(leave).not.toHaveBeenCalled();
    expect(isSessionEnded()).toBe(true);

    clearSessionEnded();
    dirty = false;
    handleUnauthenticated(leave);
    expect(leave).toHaveBeenCalledOnce();
    unregister();
    expect(hasUnsavedWork()).toBe(false);
  });
});

describe('SessionNotice', () => {
  it('shows nothing while the session is fine', () => {
    renderNotice();
    expect(screen.queryByTestId('session-ended')).toBeNull();
  });

  it('announces the ended session with a sign-in link that opens a new tab', async () => {
    renderNotice();
    act(() => {
      registerUnsavedWork(() => true);
      handleUnauthenticated(vi.fn());
    });
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain(S.session.title);
    const link = screen.getByRole('link', { name: /Sign in/u });
    // The new tab must not open the application a second time (`reauth`): the first tab holds the
    // unsaved work and the user comes back to it.
    expect(link.getAttribute('href')).toBe('/login?reauth=1');
    expect(link.getAttribute('target')).toBe('_blank');
    expect(link.getAttribute('rel')).toContain('noopener');
  });

  it('"I signed in" fetches a fresh CSRF token, clears the notice and keeps the page', async () => {
    const http = mockFetch({
      'GET /api/v1/auth/session': () =>
        json({ principal: { type: 'session', scopes: ['admin'] }, csrf_token: 'fresh-token' }),
    });
    renderNotice();
    act(() => {
      registerUnsavedWork(() => true);
      handleUnauthenticated(vi.fn());
    });
    await userEvent.click(await screen.findByRole('button', { name: S.session.signedIn }));
    await waitFor(() => {
      expect(isSessionEnded()).toBe(false);
    });
    expect(screen.queryByTestId('session-ended')).toBeNull();
    expect(http.count('GET /api/v1/auth/session')).toBe(1);
  });

  it('keeps the notice, and reports it, while the session is still gone', async () => {
    mockFetch({ 'GET /api/v1/auth/session': () => problem(401, 'unauthenticated') });
    renderNotice();
    act(() => {
      registerUnsavedWork(() => true);
      handleUnauthenticated(vi.fn());
    });
    await userEvent.click(await screen.findByRole('button', { name: S.session.signedIn }));
    const notice = screen.getByTestId('session-ended');
    await waitFor(() => {
      expect(notice.textContent).toContain(S.session.stillOut);
    });
    expect(isSessionEnded()).toBe(true);
  });
});

describe('signInHref (where a sign-in leads back to)', () => {
  const at = (pathname: string, search = '', hash = '') => ({ pathname, search, hash });

  it('names the page the user was on, so signing in again returns to it', () => {
    expect(signInHref(at('/articles/abc/edit'))).toBe(
      `/login?next=${encodeURIComponent('/articles/abc/edit')}`,
    );
    expect(signInHref(at('/library', '?folder=f1&tag=t1', '#top'))).toBe(
      `/login?next=${encodeURIComponent('/library?folder=f1&tag=t1#top')}`,
    );
    expect(signInHref(at('/changes'))).toBe(`/login?next=${encodeURIComponent('/changes')}`);
    expect(signInHref(at('/sources/s1'))).toBe(`/login?next=${encodeURIComponent('/sources/s1')}`);
  });

  it('asks the sign-in tab beside unsaved work not to open a second copy of the application', () => {
    expect(signInHref(at('/articles/abc/edit'), { alongside: true })).toBe(
      `/login?reauth=1&next=${encodeURIComponent('/articles/abc/edit')}`,
    );
  });

  it('names no destination outside the application: the sign-in page then opens the Library', () => {
    expect(signInHref(at('/'))).toBe('/login');
    expect(signInHref(at('/login'))).toBe('/login');
    expect(signInHref(at('/api/v1/auth/session'))).toBe('/login');
    expect(signInHref(at('/libraryx'))).toBe('/login');
  });
});
