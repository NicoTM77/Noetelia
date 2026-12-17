import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

import { describe, expect, it } from 'vitest';

import { buildApp } from '../app.ts';
import { AUTH_PAGE_HEADERS, registerAuthPages } from './pages.ts';

const pageFile = (name: string): string =>
  readFileSync(new URL(`./pages/${name}`, import.meta.url), 'utf8');

const EXPECTED_CSP =
  "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; form-action 'none'; base-uri 'none'; frame-ancestors 'none'";

const PAGES: readonly (readonly [string, string])[] = [
  ['/login', 'text/html; charset=utf-8'],
  ['/auth/link', 'text/html; charset=utf-8'],
  ['/auth/assets/auth.js', 'text/javascript; charset=utf-8'],
  ['/auth/assets/auth.css', 'text/css; charset=utf-8'],
];

function pagesApp() {
  const app = buildApp({
    readiness: () =>
      Promise.resolve({ status: 'ready', checks: { database: 'ok', migrations: 'current' } }),
  });
  registerAuthPages(app);
  return app;
}

describe('sign-in page delivery (D-083)', () => {
  it('uses exactly the approved header profile', () => {
    expect(AUTH_PAGE_HEADERS).toEqual({
      'content-security-policy': EXPECTED_CSP,
      'referrer-policy': 'no-referrer',
      'cache-control': 'no-store',
    });
  });

  it('serves each of the four URLs with the approved headers', async () => {
    const app = pagesApp();
    for (const [url, contentType] of PAGES) {
      const response = await app.inject({ method: 'GET', url });
      expect(response.statusCode, url).toBe(200);
      expect(response.headers['content-type'], url).toBe(contentType);
      expect(response.headers['content-security-policy'], url).toBe(EXPECTED_CSP);
      expect(response.headers['referrer-policy'], url).toBe('no-referrer');
      expect(response.headers['cache-control'], url).toBe('no-store');
      expect(response.headers['x-content-type-options'], url).toBe('nosniff');
      expect(response.body.length, url).toBeGreaterThan(100);
    }
    await app.close();
  });

  it('answers HEAD like GET and refuses other methods in problem form', async () => {
    const app = pagesApp();
    const head = await app.inject({ method: 'HEAD', url: '/login' });
    expect(head.statusCode).toBe(200);
    expect(head.headers['content-security-policy']).toBe(EXPECTED_CSP);
    for (const url of ['/login', '/auth/link']) {
      const post = await app.inject({
        method: 'POST',
        url,
        headers: { 'content-type': 'application/json' },
        payload: '{}',
      });
      expect(post.statusCode).toBe(405);
      expect(post.headers.allow).toContain('GET');
    }
    await app.close();
  });

  it('ignores a query string and never reflects it', async () => {
    const app = pagesApp();
    const response = await app.inject({ method: 'GET', url: '/auth/link?token=SECRET&x=<b>' });
    expect(response.statusCode).toBe(200);
    expect(response.body).not.toContain('SECRET');
    await app.close();
  });

  it.each(['login.html', 'link.html'])(
    '%s has no inline script or style and loads only same-origin assets',
    (name) => {
      const html = pageFile(name);
      const scripts = [...html.matchAll(/<script\b[^>]*>/giu)].map((match) => match[0]);
      expect(scripts).toHaveLength(1);
      expect(scripts[0]).toContain('src="/auth/assets/auth.js"');
      expect(html).not.toMatch(/<style\b/iu);
      expect(html).not.toMatch(/\sstyle\s*=/iu);
      expect(html).not.toMatch(/\son[a-z]+\s*=/iu);
      expect(html).not.toMatch(/javascript:/iu);
      expect(html).not.toMatch(/<form\b[^>]*\saction\s*=/iu);
      expect(html).not.toMatch(/(?:src|href)="(?:[a-z][a-z0-9+.-]*:)?\/\//iu);
      for (const match of html.matchAll(/(?:src|href)="([^"]+)"/giu)) {
        expect(match[1]).toMatch(/^\/auth\/assets\/auth\.(?:js|css)$/u);
      }
    },
  );

  it('auth.css and auth.js make no external request and use no eval-like construct', () => {
    expect(pageFile('auth.css')).not.toMatch(/url\(|@import/iu);
    const script = pageFile('auth.js');
    expect(script).not.toMatch(/\beval\(|new Function|innerHTML|outerHTML|document\.write/u);
    expect(script).not.toMatch(/https?:\/\//u);
    expect(script).not.toMatch(/localStorage|sessionStorage|document\.cookie/u);
  });
});

/** A just-enough DOM: elements come from the ids (and `hidden` attributes) of the real HTML. */
class FakeElement {
  hidden: boolean;
  textContent = '';
  value = '';
  disabled = false;
  readonly dataset: Record<string, string> = {};
  private readonly listeners = new Map<string, ((event: unknown) => void)[]>();
  readonly id: string;
  private readonly onFocus: (element: FakeElement) => void;

  constructor(id: string, hidden: boolean, onFocus: (element: FakeElement) => void) {
    this.id = id;
    this.hidden = hidden;
    this.onFocus = onFocus;
  }

  addEventListener(type: string, listener: (event: unknown) => void): void {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener]);
  }

  focus(): void {
    this.onFocus(this);
  }

  dispatch(type: string): { defaultPrevented: boolean } {
    const event = {
      defaultPrevented: false,
      preventDefault() {
        this.defaultPrevented = true;
      },
    };
    for (const listener of this.listeners.get(type) ?? []) listener(event);
    return event;
  }
}

interface FetchCall {
  readonly url: string;
  readonly init: {
    method: string;
    credentials: string;
    headers: Record<string, string>;
    body?: string;
  };
}

interface Reply {
  readonly status: number;
  readonly body?: unknown;
  readonly headers?: Record<string, string>;
}

const TOKEN = 'A'.repeat(43);

class Browser {
  readonly elements = new Map<string, FakeElement>();
  readonly events: string[] = [];
  readonly fetches: FetchCall[] = [];
  readonly assigned: string[] = [];
  focused: string | undefined;
  location: { hash: string; pathname: string; search: string; assign: (url: string) => void };
  private readonly replies: (Reply | 'network-error')[];

  constructor(
    page: 'login' | 'link',
    options: { hash?: string; search?: string; replies?: (Reply | 'network-error')[] } = {},
  ) {
    this.replies = [...(options.replies ?? [])];
    const html = pageFile(page === 'login' ? 'login.html' : 'link.html');
    for (const match of html.matchAll(/<[a-z0-9]+\b[^>]*>/giu)) {
      const tag = match[0];
      const id = /\sid="([^"]+)"/u.exec(tag)?.[1];
      if (id === undefined) continue;
      this.elements.set(
        id,
        new FakeElement(id, /\shidden(?:\s|>|=)/u.test(tag), (element) => {
          this.focused = element.id;
        }),
      );
    }
    this.location = {
      hash: options.hash ?? '',
      pathname: page === 'login' ? '/login' : '/auth/link',
      search: options.search ?? '',
      assign: (url: string) => {
        this.events.push(`assign ${url}`);
        this.assigned.push(url);
      },
    };
    const script = pageFile('auth.js');
    const sandbox = {
      document: {
        getElementById: (id: string) => this.elements.get(id) ?? null,
        body: { dataset: { page } },
      },
      location: this.location,
      history: {
        replaceState: (_state: unknown, _title: string, url: string) => {
          this.events.push(`replaceState ${url}`);
          this.location.hash = '';
        },
      },
      fetch: (url: string, init: FetchCall['init']) => this.fetch(url, init),
    };
    runInNewContext(script, sandbox);
  }

  private fetch(url: string, init: FetchCall['init']): Promise<unknown> {
    this.events.push(`fetch ${init.method} ${url}`);
    this.fetches.push({ url, init });
    const reply = this.replies.shift();
    if (reply === undefined || reply === 'network-error') {
      return Promise.reject(new TypeError('network error'));
    }
    return Promise.resolve({
      status: reply.status,
      headers: { get: (name: string) => reply.headers?.[name.toLowerCase()] ?? null },
      text: () => Promise.resolve(reply.body === undefined ? '' : JSON.stringify(reply.body)),
    });
  }

  el(id: string): FakeElement {
    const element = this.elements.get(id);
    if (element === undefined) throw new Error(`no element ${id}`);
    return element;
  }

  async settle(): Promise<void> {
    for (let round = 0; round < 5; round += 1) {
      await new Promise<void>((resolve) => {
        setImmediate(resolve);
      });
    }
  }

  allText(): string {
    return [...this.elements.values()]
      .map((element) => `${element.textContent}${element.value}`)
      .join('|');
  }
}

const SESSION = {
  session: { id: 'x' },
  user: { id: 'u', username: 'owner' },
  csrf_token: 'csrf-value',
};

describe('link page script', () => {
  it('removes the token from the address bar before it does anything else', async () => {
    const browser = new Browser('link', { hash: `#token=${TOKEN}` });
    await browser.settle();
    expect(browser.events[0]).toBe('replaceState /auth/link');
    expect(browser.location.hash).toBe('');
    expect(browser.el('link-form').hidden).toBe(false);
    expect(browser.fetches).toHaveLength(0);
    expect(browser.allText()).not.toContain(TOKEN);
  });

  it('keeps the query string when it removes the fragment and sends nothing yet', async () => {
    const browser = new Browser('link', { hash: `#token=${TOKEN}`, search: '?a=1' });
    await browser.settle();
    expect(browser.events[0]).toBe('replaceState /auth/link?a=1');
  });

  it.each([
    ['no fragment', ''],
    ['a fragment without a token', '#other=1'],
    ['a token that is too short', '#token=abc'],
    ['a token with forbidden characters', `#token=${'A'.repeat(42)}!`],
    ['an extra parameter', `#token=${TOKEN}&x=1`],
  ])('shows no form and explains how to get a new link for %s', async (_label, hash) => {
    const browser = new Browser('link', { hash });
    await browser.settle();
    expect(browser.el('link-form').hidden).toBe(true);
    expect(browser.el('status').hidden).toBe(false);
    expect(browser.el('status').textContent).toContain('noetelia auth recover');
    expect(browser.fetches).toHaveLength(0);
    if (hash !== '') expect(browser.events[0]).toBe('replaceState /auth/link');
    expect(browser.allText()).not.toContain(TOKEN);
  });

  it('refuses mismatching passwords without a request', async () => {
    const browser = new Browser('link', { hash: `#token=${TOKEN}` });
    browser.el('new-password').value = 'first-long-passphrase-1';
    browser.el('confirm-password').value = 'second-long-passphrase-2';
    const event = browser.el('link-form').dispatch('submit');
    await browser.settle();
    expect(event.defaultPrevented).toBe(true);
    expect(browser.fetches).toHaveLength(0);
    expect(browser.el('error').hidden).toBe(false);
    expect(browser.el('error').textContent).toBe('The two passwords do not match.');
    expect(browser.focused).toBe('error');
  });

  it('posts the token and password to the API only, then continues to the sign-in page', async () => {
    const browser = new Browser('link', {
      hash: `#token=${TOKEN}`,
      replies: [{ status: 200, body: SESSION }],
    });
    browser.el('new-password').value = 'violet-harbour-seventeen-lamps';
    browser.el('confirm-password').value = 'violet-harbour-seventeen-lamps';
    browser.el('link-form').dispatch('submit');
    await browser.settle();
    expect(browser.fetches).toHaveLength(1);
    const [call] = browser.fetches;
    expect(call?.url).toBe('/api/v1/auth/link/redeem');
    expect(call?.init.method).toBe('POST');
    expect(call?.init.credentials).toBe('same-origin');
    expect(call?.init.headers['content-type']).toBe('application/json');
    expect(JSON.parse(call?.init.body ?? '')).toEqual({
      token: TOKEN,
      password: 'violet-harbour-seventeen-lamps',
    });
    expect(browser.assigned).toEqual(['/login']);
    expect(browser.el('new-password').value).toBe('');
    expect(browser.el('confirm-password').value).toBe('');
    expect(browser.el('link-form').hidden).toBe(true);
    expect(browser.events.indexOf('replaceState /auth/link')).toBeLessThan(
      browser.events.findIndex((event) => event.startsWith('fetch')),
    );
  });

  it('shows the server message for a rejected password and keeps the form', async () => {
    const browser = new Browser('link', {
      hash: `#token=${TOKEN}`,
      replies: [
        {
          status: 400,
          body: { errors: [{ message: 'Must have at least 15 characters.', code: 'too_short' }] },
        },
        { status: 200, body: SESSION },
      ],
    });
    browser.el('new-password').value = 'short-password-x';
    browser.el('confirm-password').value = 'short-password-x';
    browser.el('link-form').dispatch('submit');
    await browser.settle();
    expect(browser.el('error').textContent).toBe('Must have at least 15 characters.');
    expect(browser.el('link-form').hidden).toBe(false);
    expect(browser.el('link-submit').disabled).toBe(false);
    // The token is still usable for a corrected password.
    browser.el('link-form').dispatch('submit');
    await browser.settle();
    expect(JSON.parse(browser.fetches[1]?.init.body ?? '') as { token: string }).toMatchObject({
      token: TOKEN,
    });
  });

  it('drops the form and the token when the link is invalid, expired or used', async () => {
    const browser = new Browser('link', {
      hash: `#token=${TOKEN}`,
      replies: [{ status: 401, body: { code: 'unauthenticated' } }],
    });
    browser.el('new-password').value = 'violet-harbour-seventeen-lamps';
    browser.el('confirm-password').value = 'violet-harbour-seventeen-lamps';
    browser.el('link-form').dispatch('submit');
    await browser.settle();
    expect(browser.el('link-form').hidden).toBe(true);
    expect(browser.el('new-password').value).toBe('');
    expect(browser.el('status').textContent).toContain('not valid any more');
    expect(browser.el('status').textContent).toContain('noetelia auth recover');
  });

  it('reports throttling with the wait time and a network failure plainly', async () => {
    const browser = new Browser('link', {
      hash: `#token=${TOKEN}`,
      replies: [{ status: 429, headers: { 'retry-after': '12' } }, 'network-error'],
    });
    browser.el('new-password').value = 'violet-harbour-seventeen-lamps';
    browser.el('confirm-password').value = 'violet-harbour-seventeen-lamps';
    browser.el('link-form').dispatch('submit');
    await browser.settle();
    expect(browser.el('error').textContent).toBe('Too many attempts. Try again in 12 seconds.');
    browser.el('link-form').dispatch('submit');
    await browser.settle();
    expect(browser.el('error').textContent).toContain('could not be reached');
    expect(browser.el('link-form').hidden).toBe(false);
  });
});

describe('login page script', () => {
  it('shows the form when there is no session', async () => {
    const browser = new Browser('login', { replies: [{ status: 401 }] });
    await browser.settle();
    expect(browser.fetches[0]?.url).toBe('/api/v1/auth/session');
    expect(browser.fetches[0]?.init.method).toBe('GET');
    expect(browser.el('login-form').hidden).toBe(false);
    expect(browser.el('signed-in').hidden).toBe(true);
    expect(browser.el('error').hidden).toBe(true);
  });

  it('shows the signed-in state when a session exists', async () => {
    const browser = new Browser('login', { replies: [{ status: 200, body: SESSION }] });
    await browser.settle();
    expect(browser.el('login-form').hidden).toBe(true);
    expect(browser.el('signed-in').hidden).toBe(false);
    expect(browser.el('signed-in-user').textContent).toBe('owner');
  });

  it('signs in with a JSON POST, never puts credentials in the URL and opens the Library', async () => {
    const browser = new Browser('login', {
      replies: [{ status: 401 }, { status: 200, body: SESSION }, { status: 200, body: SESSION }],
    });
    await browser.settle();
    browser.el('username').value = 'owner';
    browser.el('password').value = 'violet-harbour-seventeen-lamps';
    const event = browser.el('login-form').dispatch('submit');
    await browser.settle();
    expect(event.defaultPrevented).toBe(true);
    const call = browser.fetches[1];
    expect(call?.url).toBe('/api/v1/auth/login');
    expect(call?.init.credentials).toBe('same-origin');
    expect(JSON.parse(call?.init.body ?? '')).toEqual({
      username: 'owner',
      password: 'violet-harbour-seventeen-lamps',
    });
    expect(browser.el('password').value).toBe('');
    // The session is read once more before leaving, so a cookie that was not kept is noticed.
    expect(browser.fetches[2]?.url).toBe('/api/v1/auth/session');
    expect(browser.assigned).toEqual(['/library']);
    expect(browser.fetches.every((fetched) => !fetched.url.includes('?'))).toBe(true);
    expect(browser.allText()).not.toContain('violet-harbour');
  });

  async function signInWith(search: string): Promise<Browser> {
    const browser = new Browser('login', {
      search,
      replies: [{ status: 401 }, { status: 200, body: SESSION }, { status: 200, body: SESSION }],
    });
    await browser.settle();
    browser.el('username').value = 'owner';
    browser.el('password').value = 'violet-harbour-seventeen-lamps';
    browser.el('login-form').dispatch('submit');
    await browser.settle();
    return browser;
  }

  it.each([
    ['/articles/0198a2b4-0000-7000-8000-000000000001/edit'],
    ['/library?folder=abc&tag=x'],
    ['/changes'],
    ['/sources/0198a2b4-0000-7000-8000-000000000002#cited'],
  ])('returns to the intended in-app destination %s after signing in', async (next) => {
    const browser = await signInWith(`?next=${encodeURIComponent(next)}`);
    expect(browser.assigned).toEqual([next]);
  });

  it.each([
    ['an absolute URL', 'https://evil.example/library'],
    ['a protocol-relative URL', '//evil.example/library'],
    ['a backslash path', '/\\evil.example'],
    ['a script URL', 'javascript:alert(1)'],
    ['a path outside the application', '/api/v1/auth/logout'],
    ['the sign-in page itself', '/login?next=/library'],
    ['a link page', '/auth/link'],
    ['a dot segment', '/library/../api/v1/sessions'],
    ['an encoded dot segment', '/library/%2e%2e/api/v1/auth/session'],
    ['an upper-case encoded dot segment', '/library/%2E%2E/api/v1/auth/session'],
    ['a double-encoded dot segment', '/library/%252e%252e/api/v1/auth/session'],
    ['a half-encoded dot segment', '/library/.%2e/api/v1/auth/session'],
    ['an encoded single-dot segment', '/library/%2e/api'],
    ['an encoded separator', '/library%2f..%2fapi/v1/auth/session'],
    ['an encoded backslash', '/library/%5c..%5capi'],
    ['a control character', '/library\n/x'],
    ['no leading slash', 'library'],
    ['a look-alike prefix', '/libraryx'],
  ])('ignores %s as a destination and opens the Library', async (_label, next) => {
    const browser = await signInWith(`?next=${encodeURIComponent(next)}`);
    expect(browser.assigned).toEqual(['/library']);
  });

  it('ignores a destination whose encoding is malformed', async () => {
    const browser = await signInWith('?next=%E0%A4%A');
    expect(browser.assigned).toEqual(['/library']);
  });

  it('does not enter the application when the browser did not keep the session cookie', async () => {
    const browser = new Browser('login', {
      replies: [{ status: 401 }, { status: 200, body: SESSION }, { status: 401 }],
    });
    await browser.settle();
    browser.el('username').value = 'owner';
    browser.el('password').value = 'violet-harbour-seventeen-lamps';
    browser.el('login-form').dispatch('submit');
    await browser.settle();
    expect(browser.assigned).toEqual([]);
    expect(browser.el('login-form').hidden).toBe(false);
    expect(browser.el('error').hidden).toBe(false);
    expect(browser.el('error').textContent).toContain('did not keep the sign-in cookie');
    expect(browser.el('error').textContent).toContain('Secure');
  });

  it('follows an explicit destination at once when a session already exists', async () => {
    const browser = new Browser('login', {
      search: `?next=${encodeURIComponent('/changes')}`,
      replies: [{ status: 200, body: SESSION }],
    });
    await browser.settle();
    expect(browser.assigned).toEqual(['/changes']);
  });

  it('offers the way on and the way out to a signed-in visitor without a destination', async () => {
    const browser = new Browser('login', { replies: [{ status: 200, body: SESSION }] });
    await browser.settle();
    expect(browser.assigned).toEqual([]);
    expect(browser.focused).toBe('continue');
    browser.el('continue').dispatch('click');
    expect(browser.assigned).toEqual(['/library']);
  });

  it('a sign-in from the tab next to unsaved work does not open the application again', async () => {
    const browser = await signInWith('?reauth=1&next=%2Farticles%2Fx%2Fedit');
    expect(browser.assigned).toEqual([]);
    expect(browser.el('signed-in').hidden).toBe(false);
    expect(browser.el('signed-in-reauth').hidden).toBe(false);
  });

  it('answers every credential failure with the same message and clears the password', async () => {
    const browser = new Browser('login', {
      replies: [{ status: 401 }, { status: 401, body: { code: 'unauthenticated' } }],
    });
    await browser.settle();
    browser.el('username').value = 'owner';
    browser.el('password').value = 'wrong-password-wrong-password';
    browser.el('login-form').dispatch('submit');
    await browser.settle();
    expect(browser.el('error').textContent).toBe('The username or password is not correct.');
    expect(browser.focused).toBe('error');
    expect(browser.el('password').value).toBe('');
    expect(browser.el('login-form').hidden).toBe(false);
    expect(browser.el('login-submit').disabled).toBe(false);
  });

  it('shows the wait time when throttled', async () => {
    const browser = new Browser('login', {
      replies: [{ status: 401 }, { status: 429, headers: { 'retry-after': '8' } }],
    });
    await browser.settle();
    browser.el('username').value = 'owner';
    browser.el('password').value = 'wrong-password-wrong-password';
    browser.el('login-form').dispatch('submit');
    await browser.settle();
    expect(browser.el('error').textContent).toBe('Too many attempts. Try again in 8 seconds.');
  });

  it('signs out with the CSRF token and returns to the form', async () => {
    const browser = new Browser('login', {
      replies: [{ status: 200, body: SESSION }, { status: 204 }],
    });
    await browser.settle();
    browser.el('logout').dispatch('click');
    await browser.settle();
    const call = browser.fetches[1];
    expect(call?.url).toBe('/api/v1/auth/logout');
    expect(call?.init.method).toBe('POST');
    expect(call?.init.headers['x-csrf-token']).toBe('csrf-value');
    expect(call?.init.body).toBeUndefined();
    expect(browser.el('signed-in').hidden).toBe(true);
    expect(browser.el('login-form').hidden).toBe(false);
    expect(browser.el('status').textContent).toBe('You are signed out.');
  });

  it('keeps the signed-in state and says so when sign-out fails', async () => {
    const browser = new Browser('login', {
      replies: [
        { status: 200, body: SESSION },
        { status: 403, body: { code: 'csrf_failed' } },
      ],
    });
    await browser.settle();
    browser.el('logout').dispatch('click');
    await browser.settle();
    expect(browser.el('signed-in').hidden).toBe(false);
    expect(browser.el('error').hidden).toBe(false);
    expect(browser.el('error').textContent).toContain('HTTP 403');
  });
});
