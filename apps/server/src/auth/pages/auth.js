// Sign-in and link pages (docs/SECURITY.md §2.1, D-083). One same-origin script, no inline code:
// the pages are served with `script-src 'self'`. It talks to the REST API only; it holds no
// credential beyond the one-time link token, which it reads from the URL fragment, removes from
// the address bar before doing anything else, and keeps only in a local variable.
(() => {
  'use strict';

  const API = '/api/v1';
  const TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/u;
  const NEW_LINK_HINT =
    'Ask whoever operates this server for a new link: "docker compose exec app noetelia auth recover" (or "noetelia auth setup" on a first run).';

  const byId = (id) => {
    const element = document.getElementById(id);
    if (element === null) throw new Error(`missing element #${id}`);
    return element;
  };

  const show = (element, visible) => {
    element.hidden = !visible;
  };

  /** Shows a message in the alert region and moves focus there so it is announced. */
  const showError = (message) => {
    const region = byId('error');
    region.textContent = message;
    show(region, true);
    region.focus();
  };

  const clearError = () => {
    const region = byId('error');
    region.textContent = '';
    show(region, false);
  };

  const showStatus = (message) => {
    const region = byId('status');
    region.textContent = message;
    show(region, true);
    region.focus();
  };

  const hideStatus = () => {
    const region = byId('status');
    region.textContent = '';
    show(region, false);
  };

  /** Sends a same-origin API request; resolves to `{ status, retryAfter, body }` or `undefined`. */
  const call = async (method, path, payload, headers) => {
    try {
      const response = await fetch(`${API}${path}`, {
        method,
        credentials: 'same-origin',
        cache: 'no-store',
        redirect: 'error',
        headers: {
          ...(payload === undefined ? {} : { 'content-type': 'application/json' }),
          ...headers,
        },
        ...(payload === undefined ? {} : { body: JSON.stringify(payload) }),
      });
      let body;
      try {
        body = JSON.parse(await response.text());
      } catch {
        body = undefined;
      }
      return {
        status: response.status,
        retryAfter: Number.parseInt(response.headers.get('retry-after') ?? '', 10),
        body,
      };
    } catch {
      return undefined;
    }
  };

  /** The message for a failure that no page handles specially. */
  const failureMessage = (result) => {
    if (result === undefined) return 'The server could not be reached. Try again.';
    if (result.status === 429) {
      const wait = Number.isFinite(result.retryAfter)
        ? ` in ${String(result.retryAfter)} seconds`
        : ' later';
      return `Too many attempts. Try again${wait}.`;
    }
    return `Unexpected answer from the server (HTTP ${String(result.status)}). Try again.`;
  };

  const firstProblemMessage = (result) => {
    const items = result.body?.errors;
    const message = Array.isArray(items) ? items[0]?.message : undefined;
    return typeof message === 'string' ? message : undefined;
  };

  const withBusy = async (button, work) => {
    button.disabled = true;
    try {
      await work();
    } finally {
      button.disabled = false;
    }
  };

  // --- where a sign-in leads ------------------------------------------------------------------
  // The application sends a lost session here with `?next=<its own path>`. The value is data from
  // the address bar, so only a path inside the application is followed: no scheme, host, backslash,
  // control character, `..` or other page of this server (`/login`, `/auth/…`, `/api/…`).
  const DEFAULT_DESTINATION = '/library';
  const APP_AREAS = [
    '/library',
    '/articles',
    '/sections',
    '/sources',
    '/search',
    '/changes',
    '/trash',
    '/settings',
  ];
  // Control characters (and DEL) and the backslash, which some browsers read as a slash.
  const isForbidden = (text) => {
    for (const char of text) {
      const code = char.codePointAt(0);
      if (code <= 0x1f || code === 0x7f || char === '\\') return true;
    }
    return false;
  };

  /** `next` as a safe in-application destination, or `undefined` when there is none or it is unsafe. */
  const requestedDestination = (search) => {
    let raw;
    for (const pair of search.replace(/^\?/u, '').split('&')) {
      const at = pair.indexOf('=');
      if (at > 0 && pair.slice(0, at) === 'next') {
        try {
          raw = decodeURIComponent(pair.slice(at + 1));
        } catch {
          return undefined;
        }
        break;
      }
    }
    if (raw === undefined || raw.length > 2048 || isForbidden(raw)) return undefined;
    const match = /^(\/[^?#]*)(\?[^#]*)?(#.*)?$/u.exec(raw);
    if (match === null || match[1].startsWith('//')) return undefined;
    const path = match[1];
    // `raw` is decoded once, but the browser reads `%2e%2e` as `..` when it opens the address: look
    // at each segment decoded to its fixed point, and refuse separators that decoding reveals.
    const hidden = (segment) => {
      let text = segment;
      for (let round = 0; round < 8; round += 1) {
        if (text === '.' || text === '..' || /[/\\]/u.test(text)) return true;
        let next;
        try {
          next = decodeURIComponent(text);
        } catch {
          return true;
        }
        if (next === text) return false;
        text = next;
      }
      return true;
    };
    if (path.split('/').slice(1).some(hidden)) return undefined;
    if (!APP_AREAS.some((area) => path === area || path.startsWith(`${area}/`))) return undefined;
    return raw;
  };

  const requestedFlag = (search, name) =>
    search
      .replace(/^\?/u, '')
      .split('&')
      .some((pair) => pair === `${name}=1`);

  const COOKIE_NOT_KEPT =
    'You signed in, but this browser did not keep the sign-in cookie, so Noetelia cannot continue. The cookie is marked Secure, and some browsers (Safari, for example) do not store such a cookie when the address is plain http, even for localhost. Open Noetelia over https (see the deployment guide) or use a browser that accepts it.';

  const initLogin = async () => {
    const form = byId('login-form');
    const panel = byId('signed-in');
    const logout = byId('logout');
    const proceed = byId('continue');
    const password = byId('password');
    const destination = requestedDestination(location.search);
    // Sign-in from a tab that was opened next to unsaved work: that tab must not open the
    // application a second time. It says so and leaves the way back to the user.
    const alongside = requestedFlag(location.search, 'reauth');
    let csrfToken;

    const showSignedIn = (session) => {
      csrfToken = session.csrf_token;
      byId('signed-in-user').textContent = session.user.username;
      byId('signed-in-reauth').hidden = !alongside;
      clearError();
      hideStatus();
      show(form, false);
      show(panel, true);
      proceed.focus();
    };

    const showForm = () => {
      csrfToken = undefined;
      show(panel, false);
      show(form, true);
    };

    proceed.addEventListener('click', () => {
      location.assign(DEFAULT_DESTINATION);
    });

    /**
     * A sign-in that the browser did not keep must not lead into the application: it would answer
     * 401 and send the user straight back here. The session is read once before leaving.
     */
    const leaveSignedIn = async (session) => {
      const check = await call('GET', '/auth/session');
      if (check?.status !== 200) {
        showForm();
        showError(check === undefined ? failureMessage(check) : COOKIE_NOT_KEPT);
        return;
      }
      if (alongside) showSignedIn(session);
      else location.assign(destination ?? DEFAULT_DESTINATION);
    };

    form.addEventListener('submit', (event) => {
      event.preventDefault();
      void withBusy(byId('login-submit'), async () => {
        clearError();
        const result = await call('POST', '/auth/login', {
          username: byId('username').value,
          password: password.value,
        });
        if (result?.status === 200) {
          password.value = '';
          await leaveSignedIn(result.body);
        } else if (result?.status === 401) {
          password.value = '';
          showError('The username or password is not correct.');
        } else {
          showError(failureMessage(result));
        }
      });
    });

    logout.addEventListener('click', () => {
      void withBusy(logout, async () => {
        const result = await call('POST', '/auth/logout', undefined, {
          'x-csrf-token': csrfToken ?? '',
        });
        if (result?.status === 204 || result?.status === 401) {
          showForm();
          showStatus('You are signed out.');
        } else {
          showError(failureMessage(result));
        }
      });
    });

    const session = await call('GET', '/auth/session');
    if (session?.status === 200) {
      // Already signed in: an explicit destination is followed at once, otherwise the page offers
      // the way on (and the way out).
      if (destination !== undefined && !alongside) location.assign(destination);
      else showSignedIn(session.body);
    } else {
      showForm();
      if (session !== undefined && session.status !== 401) showError(failureMessage(session));
    }
  };

  const initLink = () => {
    const form = byId('link-form');
    const match = /^#token=(.*)$/u.exec(location.hash);
    let token = match !== null && TOKEN_PATTERN.test(match[1]) ? match[1] : undefined;

    // First thing: the token leaves the address bar and the history entry.
    if (location.hash !== '') {
      history.replaceState(null, '', `${location.pathname}${location.search}`);
    }

    if (token === undefined) {
      showStatus(
        `This page needs a valid setup or recovery link, and a link can only be opened once from its address. ${NEW_LINK_HINT}`,
      );
      return;
    }
    show(form, true);

    form.addEventListener('submit', (event) => {
      event.preventDefault();
      const first = byId('new-password');
      const second = byId('confirm-password');
      clearError();
      if (first.value !== second.value) {
        showError('The two passwords do not match.');
        return;
      }
      void withBusy(byId('link-submit'), async () => {
        const result = await call('POST', '/auth/link/redeem', { token, password: first.value });
        if (result?.status === 200) {
          token = undefined;
          first.value = '';
          second.value = '';
          show(form, false);
          showStatus('Password set. Signing in…');
          location.assign('/login');
        } else if (result?.status === 400) {
          showError(firstProblemMessage(result) ?? 'The password was not accepted.');
        } else if (result?.status === 401) {
          token = undefined;
          first.value = '';
          second.value = '';
          show(form, false);
          showStatus(
            `This link is not valid any more: it expired, was already used or was replaced. ${NEW_LINK_HINT}`,
          );
        } else {
          showError(failureMessage(result));
        }
      });
    });
  };

  const page = document.body.dataset.page;
  if (page === 'login') {
    void initLogin();
  } else if (page === 'link') {
    initLink();
  }
})();
