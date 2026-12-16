import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  Link,
  buildHref,
  matchPattern,
  navigateTo,
  parseSearch,
  stringifySearch,
  useBlocker,
  useLocation,
} from './nav.tsx';

describe('addresses', () => {
  it('fills the placeholders with encoded values, then search and hash', () => {
    expect(
      buildHref({
        to: '/articles/$articleId/edit',
        params: { articleId: 'a b/c' },
        search: { q: 'x y', tag: ['1', '2'], empty: '', none: undefined },
        hash: 'section-1',
      }),
    ).toBe('/articles/a%20b%2Fc/edit?q=x+y&tag=1&tag=2#section-1');
  });

  it('refuses a missing parameter instead of building a broken address', () => {
    expect(() => buildHref({ to: '/articles/$articleId' })).toThrow(/missing route parameter/);
  });

  it('matches patterns, decodes parameters and rejects other paths', () => {
    expect(matchPattern('/articles/$articleId', '/articles/a%20b')).toEqual({ articleId: 'a b' });
    expect(matchPattern('/articles/$articleId', '/articles')).toBeNull();
    expect(matchPattern('/articles/$articleId', '/articles/a/edit')).toBeNull();
    expect(matchPattern('/library', '/library/')).toEqual({});
    expect(matchPattern('/articles/$articleId', '/articles/%E0%A4%A')).toBeNull();
  });

  it('round-trips search strings; tag is always a list', () => {
    expect(parseSearch('?tag=a')).toEqual({ tag: ['a'] });
    expect(parseSearch('?q=a&tag=x&tag=y')).toEqual({ q: 'a', tag: ['x', 'y'] });
    expect(stringifySearch({ q: 'a', tag: ['x', 'y'], skip: undefined })).toBe('?q=a&tag=x&tag=y');
    expect(stringifySearch(undefined)).toBe('');
  });
});

function Where() {
  const location = useLocation();
  return (
    <output>{`${location.pathname}${location.search}${location.hash === '' ? '' : `#${location.hash}`}`}</output>
  );
}

describe('navigation', () => {
  beforeEach(() => {
    window.history.replaceState(null, '', '/library');
  });
  afterEach(() => {
    window.history.replaceState(null, '', '/');
  });

  it('a Link is a real anchor that navigates in the page; modified clicks are left to the browser', async () => {
    const user = userEvent.setup();
    render(
      <>
        <Link to="/articles/$articleId" params={{ articleId: 'x' }} search={{ q: '1' }}>
          open
        </Link>
        <Where />
      </>,
    );
    const link = screen.getByRole('link', { name: 'open' });
    expect(link.getAttribute('href')).toBe('/articles/x?q=1');
    await user.click(link);
    expect(screen.getByRole('status').textContent).toBe('/articles/x?q=1');
    window.history.replaceState(null, '', '/library');
  });

  it('does not intercept ctrl-click', async () => {
    const user = userEvent.setup();
    render(
      <>
        <Link to="/trash">trash</Link>
        <Where />
      </>,
    );
    await user.keyboard('{Control>}');
    await user.click(screen.getByRole('link', { name: 'trash' }));
    await user.keyboard('{/Control}');
    expect(screen.getByRole('status').textContent).toBe('/library');
  });
});

function Guard({ dirty }: { dirty: boolean }) {
  const blocker = useBlocker({ shouldBlockFn: () => dirty });
  return (
    <>
      <Where />
      {blocker.status === 'blocked' && (
        <>
          <button type="button" onClick={blocker.proceed}>
            leave
          </button>
          <button type="button" onClick={blocker.reset}>
            stay
          </button>
        </>
      )}
    </>
  );
}

describe('blocker', () => {
  beforeEach(() => {
    window.history.replaceState(null, '', '/articles/x/edit');
  });

  it('holds a navigation while there is unsaved work, until the user decides', async () => {
    const user = userEvent.setup();
    render(<Guard dirty />);
    await act(async () => {
      await navigateTo({ to: '/trash' });
    });
    expect(screen.getByRole('status').textContent).toBe('/articles/x/edit');
    await user.click(screen.getByRole('button', { name: 'stay' }));
    expect(screen.getByRole('status').textContent).toBe('/articles/x/edit');
    await act(async () => {
      await navigateTo({ to: '/trash' });
    });
    await user.click(screen.getByRole('button', { name: 'leave' }));
    expect(screen.getByRole('status').textContent).toBe('/trash');
  });

  it('lets a clean page go', async () => {
    render(<Guard dirty={false} />);
    await act(async () => {
      await navigateTo({ to: '/trash' });
    });
    expect(screen.getByRole('status').textContent).toBe('/trash');
  });

  it('holds the Back button too: the page is restored and the user is asked', async () => {
    window.history.replaceState(null, '', '/library');
    window.history.pushState(null, '', '/articles/x/edit');
    const user = userEvent.setup();
    render(<Guard dirty />);
    await act(async () => {
      window.history.back();
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
    expect(screen.getByRole('status').textContent).toBe('/articles/x/edit');
    await user.click(screen.getByRole('button', { name: 'leave' }));
    expect(screen.getByRole('status').textContent).toBe('/library');
  });
});
