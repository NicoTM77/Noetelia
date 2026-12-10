import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { hashPassword } from './password.ts';
import {
  OTHER_PASSWORD,
  ORIGIN,
  OWNER_PASSWORD,
  browserHeaders,
  loginAs,
  provisionOwner,
  runCliOn,
  sessionCookieFrom,
  startHarness,
  tokenFromLink,
  type Harness,
  type SessionState,
} from '../test/auth-harness.ts';

let harness: Harness;
let owner: SessionState;

beforeEach(async () => {
  harness = await startHarness();
  owner = await provisionOwner(harness);
});

afterEach(async () => {
  await harness.close();
});

const SECOND = 1000;
const HOUR = 3600 * SECOND;
const DAY = 24 * HOUR;

const login = (password: string, headers: Record<string, string> = {}, username = 'owner') =>
  harness.http('POST', '/api/v1/auth/login', { headers, body: { username, password } });

const getSession = (cookie: string) =>
  harness.http('GET', '/api/v1/auth/session', { headers: { cookie } });

const strip = (text: string) => text.replace(/"request_id":"[^"]+"/u, '');

async function auditRows() {
  return harness.handle.db
    .selectFrom('audit_log')
    .selectAll()
    .orderBy('occurred_at')
    .orderBy('id')
    .execute();
}

describe('login (FR-AUTH-002)', () => {
  it('creates a session with a hardened cookie and hands out the CSRF token', async () => {
    const response = await login(OWNER_PASSWORD);
    expect(response.status).toBe(200);
    expect(response.headers['cache-control']).toBe('no-store');
    const setCookie = response.headers['set-cookie'] ?? [];
    expect(setCookie).toHaveLength(1);
    const attributes = (setCookie[0] ?? '').split('; ');
    expect(attributes[0]).toMatch(/^__Host-noetelia_session=[A-Za-z0-9_-]{43}$/u);
    expect(attributes).toEqual(
      expect.arrayContaining(['Secure', 'HttpOnly', 'Path=/', 'SameSite=Lax', 'Max-Age=2592000']),
    );
    expect((setCookie[0] ?? '').toLowerCase()).not.toContain('domain');

    const body = response.json<{
      csrf_token: string;
      user: { username: string };
      session: Record<string, unknown>;
    }>();
    expect(body.csrf_token).toMatch(/^[A-Za-z0-9_-]{43}$/u);
    expect(body.user.username).toBe('owner');
    expect(body.session).toMatchObject({
      created_at: '2026-12-09T10:00:00.000Z',
      expires_at: '2027-01-08T10:00:00.000Z',
      idle_expires_at: '2026-12-10T10:00:00.000Z',
      current: true,
    });
    expect(response.text).not.toContain(OWNER_PASSWORD);
  });

  it('answers a wrong password, an unknown account and a missing password identically', async () => {
    const wrong = await login('wrong-password-but-long-enough');
    const unknown = await login(OWNER_PASSWORD, {}, 'nobody');
    expect(wrong.status).toBe(401);
    expect(unknown.status).toBe(401);
    expect(strip(wrong.text)).toBe(strip(unknown.text));
    expect(wrong.headers['www-authenticate']).toBe('Bearer realm="noetelia"');
    expect(unknown.headers['www-authenticate']).toBe(wrong.headers['www-authenticate']);
    expect(wrong.json()).toMatchObject({
      status: 401,
      code: 'unauthenticated',
      category: 'forbidden',
    });
    expect(sessionCookieFrom(wrong.headers)).toBeUndefined();
    // The precise reason is recorded only in the audit log.
    const failures = (await auditRows()).filter((row) => row.action === 'auth.login.failed');
    expect(failures.map((row) => (row.metadata as { reason: string }).reason)).toEqual([
      'wrong_password',
      'unknown_account',
    ]);
  });

  it('treats the username case-insensitively and accepts exactly the stored name', async () => {
    expect((await login(OWNER_PASSWORD, {}, 'OWNER')).status).toBe(200);
  });

  it('validates the login body strictly', async () => {
    const response = await harness.http('POST', '/api/v1/auth/login', {
      body: { username: 'owner', password: OWNER_PASSWORD, remember: true },
    });
    expect(response.status).toBe(400);
    expect(response.json()).toMatchObject({
      errors: [{ path: '/remember', code: 'unknown_field' }],
    });
    const missing = await harness.http('POST', '/api/v1/auth/login', { body: {} });
    expect(missing.json<{ errors: unknown[] }>().errors).toHaveLength(2);
    const wrongType = await harness.http('POST', '/api/v1/auth/login', {
      body: { username: 'owner', password: 12345 },
    });
    expect(wrongType.json()).toMatchObject({
      errors: [{ path: '/password', code: 'invalid_type' }],
    });
    const form = await harness.http('POST', '/api/v1/auth/login', {
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      rawBody: 'username=owner&password=x',
    });
    expect(form.status).toBe(415);
    const tooLong = await harness.http('POST', '/api/v1/auth/login', {
      body: { username: 'owner', password: 'x'.repeat(257) },
    });
    expect(tooLong.json()).toMatchObject({ errors: [{ path: '/password', code: 'too_long' }] });
  });

  it('issues a new session value at every login (no session fixation)', async () => {
    const a = await loginAs(harness, OWNER_PASSWORD);
    const b = await loginAs(harness, OWNER_PASSWORD, { cookie: a.cookie });
    expect(new Set([owner.cookie, a.cookie, b.cookie]).size).toBe(3);
    expect(new Set([owner.csrf, a.csrf, b.csrf]).size).toBe(3);
    // A cookie the client made up, even a well-formed one, is not a session.
    const forged = `__Host-noetelia_session=${'A'.repeat(43)}`;
    expect((await getSession(forged)).status).toBe(401);
  });

  it('stores only a digest of the session value', async () => {
    const stored = await harness.handle.db.selectFrom('session').selectAll().execute();
    expect(stored.length).toBeGreaterThan(0);
    const value = owner.cookie.split('=')[1] ?? '';
    for (const row of stored) {
      expect(row.token_hash).toHaveLength(32);
      expect(row.token_hash.toString('base64url')).not.toBe(value);
    }
    expect(JSON.stringify(stored)).not.toContain(value);
  });

  it('upgrades a hash made with weaker parameters on a successful login', async () => {
    const weak = await hashPassword(OWNER_PASSWORD, { memoryKiB: 8192, passes: 1, parallelism: 1 });
    await harness.handle.db.updateTable('app_user').set({ password_hash: weak }).execute();
    expect((await login(OWNER_PASSWORD)).status).toBe(200);
    const row = await harness.handle.db
      .selectFrom('app_user')
      .select('password_hash')
      .executeTakeFirstOrThrow();
    expect(row.password_hash).toMatch(/^\$argon2id\$v=19\$m=19456,t=2,p=1\$/u);
    expect((await login(OWNER_PASSWORD)).status).toBe(200);
    const audit = (await auditRows()).filter((entry) => entry.action === 'auth.login.succeeded');
    expect(
      audit.some((entry) => (entry.metadata as { rehashed?: boolean }).rehashed === true),
    ).toBe(true);
  });
});

describe('login throttling (SEC-P1, AC1)', () => {
  const wrong = () => login('wrong-password-but-long-enough');

  it('allows three free failures, then locks the account for 2, 4, 8 … seconds', async () => {
    for (let attempt = 1; attempt <= 4; attempt += 1) {
      expect((await wrong()).status).toBe(401);
    }
    // The 4th failure started a 2 s lock; the fifth attempt is refused before the password is looked at.
    const locked = await wrong();
    expect(locked.status).toBe(429);
    expect(locked.headers['retry-after']).toBe('2');
    expect(locked.json()).toMatchObject({
      status: 429,
      category: 'transient',
      code: 'rate_limited',
      retryable: true,
      retry_after_seconds: 2,
    });
    expect(locked.headers['content-type']).toContain('application/problem+json');

    harness.advance(2 * SECOND);
    expect((await wrong()).status).toBe(401); // 5th failure: now 4 s
    expect((await wrong()).headers['retry-after']).toBe('4');
    harness.advance(4 * SECOND);
    expect((await wrong()).status).toBe(401); // 6th failure: 8 s
    harness.advance(7 * SECOND);
    expect((await wrong()).headers['retry-after']).toBe('1');
    harness.advance(1 * SECOND);
    expect((await wrong()).status).toBe(401);
    expect((await wrong()).headers['retry-after']).toBe('16');
  });

  it('answers a locked account with 429 for the correct password too', async () => {
    for (let attempt = 1; attempt <= 4; attempt += 1) await wrong();
    const correct = await login(OWNER_PASSWORD);
    const incorrect = await wrong();
    expect(correct.status).toBe(429);
    expect(incorrect.status).toBe(429);
    expect(strip(correct.text)).toBe(strip(incorrect.text));
    expect(sessionCookieFrom(correct.headers)).toBeUndefined();
    harness.advance(2 * SECOND);
    expect((await login(OWNER_PASSWORD)).status).toBe(200);
  });

  it('does not extend a lock when a locked account keeps being hammered', async () => {
    for (let attempt = 1; attempt <= 4; attempt += 1) await wrong();
    for (let attempt = 1; attempt <= 10; attempt += 1) expect((await wrong()).status).toBe(429);
    harness.advance(2 * SECOND);
    expect((await wrong()).status).toBe(401);
  });

  it('doubles the delay up to the cap of 900 seconds and stays there', async () => {
    await harness.close();
    // One free failure and a generous source allowance make the progression observable quickly.
    harness = await startHarness({
      auth: {
        throttle: {
          accountFreeFailures: 1,
          sourceFreeFailures: 50,
          maxDelaySeconds: 900,
          windowSeconds: 3600,
        },
      },
    });
    owner = await provisionOwner(harness);
    const delays: number[] = [];
    for (let iteration = 0; iteration < 30; iteration += 1) {
      const response = await wrong();
      if (response.status !== 429) continue;
      const delay = Number(response.headers['retry-after']);
      delays.push(delay);
      harness.advance(delay * SECOND);
    }
    expect(delays.slice(0, 9)).toEqual([2, 4, 8, 16, 32, 64, 128, 256, 512]);
    expect(delays.slice(9).length).toBeGreaterThanOrEqual(2);
    expect(delays.slice(9).every((delay) => delay === 900)).toBe(true);
  });

  it('resets after a successful login', async () => {
    for (let attempt = 1; attempt <= 3; attempt += 1) await wrong();
    expect((await login(OWNER_PASSWORD)).status).toBe(200);
    for (let attempt = 1; attempt <= 3; attempt += 1) expect((await wrong()).status).toBe(401);
    expect((await wrong()).status).toBe(401); // 4th failure after the reset locks only now
    expect((await wrong()).status).toBe(429);
  });

  it('forgets failures after one hour without a failure', async () => {
    for (let attempt = 1; attempt <= 3; attempt += 1) await wrong();
    harness.advance(HOUR);
    for (let attempt = 1; attempt <= 3; attempt += 1) expect((await wrong()).status).toBe(401);
    expect((await wrong()).status).toBe(401);
    expect((await wrong()).status).toBe(429);
  });

  it('does not let guesses overtake the counter: parallel attempts are serialized', async () => {
    const responses = await Promise.all(Array.from({ length: 24 }, () => wrong()));
    const counts = responses.reduce<Record<number, number>>((all, response) => {
      all[response.status] = (all[response.status] ?? 0) + 1;
      return all;
    }, {});
    expect(counts[401]).toBe(4);
    expect(counts[429]).toBe(20);
  });

  it('counts failures per source address across account names and locks the address', async () => {
    // 10 free failures from one address, each against a different (unknown) account.
    for (let attempt = 1; attempt <= 11; attempt += 1) {
      expect(
        (await login('wrong-password-but-long-enough', {}, `guess${String(attempt)}`)).status,
      ).toBe(401);
    }
    // The 11th failure locked the address for 2 s: the correct password for the real account is refused.
    const refused = await login(OWNER_PASSWORD);
    expect(refused.status).toBe(429);
    expect(refused.headers['retry-after']).toBe('2');
    harness.advance(2 * SECOND);
    expect((await login(OWNER_PASSWORD)).status).toBe(200);
  });

  it('ignores spoofed forwarding headers from untrusted peers', async () => {
    for (let attempt = 1; attempt <= 11; attempt += 1) {
      const response = await login(
        'wrong-password-but-long-enough',
        { 'x-forwarded-for': `203.0.113.${String(attempt)}` },
        `guess${String(attempt)}`,
      );
      expect(response.status).toBe(401);
    }
    // Rotating X-Forwarded-For did not escape the source lock.
    const refused = await login(OWNER_PASSWORD, { 'x-forwarded-for': '198.51.100.99' });
    expect(refused.status).toBe(429);
    const stored = await harness.handle.db.selectFrom('session').select('source_address').execute();
    expect(stored.every((row) => row.source_address === '127.0.0.1')).toBe(true);
  });

  it('does not write an audit row for every refused request (bounded growth)', async () => {
    for (let attempt = 1; attempt <= 4; attempt += 1) await wrong();
    const before = (await auditRows()).length;
    for (let attempt = 1; attempt <= 25; attempt += 1) await wrong();
    expect((await auditRows()).length).toBe(before);
  });
});

describe('trusted proxy configuration (NFR-SEC-010)', () => {
  it('honours X-Forwarded-For only from a configured trusted proxy', async () => {
    await harness.close();
    harness = await startHarness({ auth: { trustedProxies: ['127.0.0.1'] } });
    owner = await provisionOwner(harness);
    for (let attempt = 1; attempt <= 11; attempt += 1) {
      const response = await login(
        'wrong-password-but-long-enough',
        { 'x-forwarded-for': '203.0.113.5' },
        `guess${String(attempt)}`,
      );
      expect(response.status).toBe(401);
    }
    // 203.0.113.5 is locked; another client behind the same proxy is not.
    expect((await login(OWNER_PASSWORD, { 'x-forwarded-for': '203.0.113.5' })).status).toBe(429);
    const other = await login(OWNER_PASSWORD, { 'x-forwarded-for': '198.51.100.7' });
    expect(other.status).toBe(200);
    const sources = await harness.handle.db
      .selectFrom('session')
      .select('source_address')
      .execute();
    expect(sources.map((row) => row.source_address)).toContain('198.51.100.7');
  });
});

describe('session lifecycle (AC1)', () => {
  it('describes the calling session and never returns the cookie value', async () => {
    const response = await getSession(owner.cookie);
    expect(response.status).toBe(200);
    expect(response.headers['cache-control']).toBe('no-store');
    expect(response.json()).toMatchObject({
      user: { username: 'owner' },
      csrf_token: owner.csrf,
      session: { id: owner.id, current: true },
    });
    expect(response.text).not.toContain(owner.cookie.split('=')[1] ?? 'x');
  });

  it('expires an idle session after 24 hours without use, without redirect', async () => {
    harness.advance(DAY - SECOND);
    expect((await getSession(owner.cookie)).status).toBe(200); // counts as use
    harness.advance(DAY - SECOND);
    expect((await getSession(owner.cookie)).status).toBe(200);
    harness.advance(DAY + SECOND);
    const expired = await getSession(owner.cookie);
    expect(expired.status).toBe(401);
    expect(expired.headers.location).toBeUndefined();
    expect(expired.json()).toMatchObject({ code: 'unauthenticated' });
    expect(expired.headers['www-authenticate']).toBe('Bearer realm="noetelia"');
  });

  /** Uses the session every 23 hours (never idle) until `target` ms after login. */
  async function stayActiveUntil(target: number): Promise<void> {
    let elapsed = 0;
    while (elapsed + 23 * HOUR < target) {
      harness.advance(23 * HOUR);
      elapsed += 23 * HOUR;
      expect((await getSession(owner.cookie)).status, `after ${String(elapsed / HOUR)} h`).toBe(
        200,
      );
    }
    harness.advance(target - elapsed);
  }

  it('expires a session absolutely after 30 days, however active it is', async () => {
    await stayActiveUntil(30 * DAY - 2 * SECOND);
    expect((await getSession(owner.cookie)).status).toBe(200); // 2 s before the limit
    harness.advance(3 * SECOND);
    expect((await getSession(owner.cookie)).status).toBe(401);
  }, 60_000);

  it('reports the idle expiry shortened by the absolute limit near the end of the session', async () => {
    await stayActiveUntil(30 * DAY - HOUR);
    const response = await getSession(owner.cookie);
    expect(response.json<{ session: Record<string, string> }>().session).toMatchObject({
      expires_at: '2027-01-08T10:00:00.000Z',
      idle_expires_at: '2027-01-08T10:00:00.000Z',
    });
  }, 60_000);

  it('rejects a revoked session immediately', async () => {
    const other = await loginAs(harness, OWNER_PASSWORD);
    const revoke = await harness.http('DELETE', `/api/v1/sessions/${other.id}`, {
      headers: browserHeaders(owner),
    });
    expect(revoke.status).toBe(204);
    expect((await getSession(other.cookie)).status).toBe(401);
    expect((await getSession(owner.cookie)).status).toBe(200);
  });

  it('gives every invalid credential the same answer', async () => {
    const revoked = await loginAs(harness, OWNER_PASSWORD);
    await harness.http('POST', '/api/v1/auth/logout', { headers: browserHeaders(revoked) });
    const cookieName = '__Host-noetelia_session';
    const answers = await Promise.all([
      harness.http('GET', '/api/v1/auth/session'),
      getSession(revoked.cookie),
      getSession(`${cookieName}=${'B'.repeat(43)}`),
      getSession(`${cookieName}=garbage`),
      getSession(`${cookieName}=`),
      getSession(`${owner.cookie}; ${owner.cookie}`), // duplicate cookie
      harness.http('GET', `/api/v1/auth/session?access_token=${owner.cookie.split('=')[1] ?? ''}`),
    ]);
    for (const answer of answers) {
      expect(answer.status).toBe(401);
      expect(answer.headers['www-authenticate']).toBe('Bearer realm="noetelia"');
      expect(strip(answer.text)).toBe(strip(answers[0].text));
    }
  });

  it('evaluates only the Authorization header when one is present (§4.3)', async () => {
    const bearer = await harness.http('GET', '/api/v1/auth/session', {
      headers: { authorization: 'Bearer abcdefghijklmnopqrstuvwxyz', cookie: owner.cookie },
    });
    expect(bearer.status).toBe(401);
    expect(bearer.headers['www-authenticate']).toBe(
      'Bearer realm="noetelia", error="invalid_token"',
    );
    const basic = await harness.http('GET', '/api/v1/auth/session', {
      headers: { authorization: 'Basic b3duZXI6cGFzcw==', cookie: owner.cookie },
    });
    expect(basic.status).toBe(401);
    expect(basic.headers['www-authenticate']).toBe('Bearer realm="noetelia"');
  });

  it('logs out: 204, cookie cleared, session unusable, audited', async () => {
    const response = await harness.http('POST', '/api/v1/auth/logout', {
      headers: browserHeaders(owner),
    });
    expect(response.status).toBe(204);
    expect(response.text).toBe('');
    expect(response.headers['set-cookie']?.[0]).toMatch(/^__Host-noetelia_session=; Max-Age=0; /u);
    expect((await getSession(owner.cookie)).status).toBe(401);
    expect((await auditRows()).map((row) => row.action)).toContain('auth.logout');
    // Logging out twice is just another unauthenticated request.
    expect(
      (await harness.http('POST', '/api/v1/auth/logout', { headers: browserHeaders(owner) }))
        .status,
    ).toBe(401);
  });
});

describe('CSRF protection (NFR-SEC-004, AC1)', () => {
  const unsafe: [string, string][] = [
    ['POST', '/api/v1/auth/logout'],
    ['POST', '/api/v1/auth/password/change'],
    ['DELETE', '/api/v1/sessions/0190a2b4-7c5d-7e3f-8a1b-2c3d4e5f6a7b'],
  ];
  const body = { current_password: OWNER_PASSWORD, new_password: OTHER_PASSWORD };

  it.each(unsafe)(
    '%s %s: a valid cookie without the CSRF token is refused',
    async (method, path) => {
      const response = await harness.http(method, path, {
        headers: { cookie: owner.cookie, origin: ORIGIN },
        ...(method === 'POST' && path.includes('password') ? { body } : {}),
      });
      expect(response.status).toBe(403);
      expect(response.json()).toMatchObject({ code: 'csrf_failed', category: 'forbidden' });
    },
  );

  it('refuses a wrong CSRF token, one from another session, and an empty one', async () => {
    const other = await loginAs(harness, OWNER_PASSWORD);
    for (const token of ['wrong', other.csrf, '']) {
      const response = await harness.http('POST', '/api/v1/auth/logout', {
        headers: { cookie: owner.cookie, origin: ORIGIN, 'x-csrf-token': token },
      });
      expect(response.status, token).toBe(403);
    }
    expect((await getSession(owner.cookie)).status).toBe(200);
  });

  it('refuses a request from another origin even with a valid token', async () => {
    for (const origin of ['https://evil.example', 'null', 'http://noetelia.example']) {
      const response = await harness.http('POST', '/api/v1/auth/logout', {
        headers: { cookie: owner.cookie, 'x-csrf-token': owner.csrf, origin },
      });
      expect(response.status, origin).toBe(403);
      expect(response.json()).toMatchObject({ code: 'csrf_failed' });
    }
    const crossSite = await harness.http('POST', '/api/v1/auth/logout', {
      headers: { cookie: owner.cookie, 'x-csrf-token': owner.csrf, 'sec-fetch-site': 'cross-site' },
    });
    expect(crossSite.status).toBe(403);
    const neither = await harness.http('POST', '/api/v1/auth/logout', {
      headers: { cookie: owner.cookie, 'x-csrf-token': owner.csrf },
    });
    expect(neither.status).toBe(403);
    expect((await getSession(owner.cookie)).status).toBe(200);
  });

  it('accepts a same-origin fetch that carries Sec-Fetch-Site instead of Origin', async () => {
    const response = await harness.http('POST', '/api/v1/auth/logout', {
      headers: {
        cookie: owner.cookie,
        'x-csrf-token': owner.csrf,
        'sec-fetch-site': 'same-origin',
      },
    });
    expect(response.status).toBe(204);
  });

  it('does not apply to safe methods', async () => {
    expect((await getSession(owner.cookie)).status).toBe(200);
  });

  it('authenticates before checking CSRF: an anonymous request is 401, not 403 (§8.6)', async () => {
    const response = await harness.http('POST', '/api/v1/auth/logout', {
      headers: { origin: 'https://evil.example' },
    });
    expect(response.status).toBe(401);
  });

  it('audits rejected cross-site requests with the acting principal', async () => {
    await harness.http('POST', '/api/v1/auth/logout', {
      headers: { cookie: owner.cookie, origin: 'https://evil.example', 'x-csrf-token': owner.csrf },
    });
    await harness.http('POST', '/api/v1/auth/logout', {
      headers: { cookie: owner.cookie, origin: ORIGIN, 'x-csrf-token': 'wrong' },
    });
    const rows = (await auditRows()).filter((row) => row.action === 'auth.csrf.rejected');
    expect(rows.map((row) => (row.metadata as { reason: string }).reason)).toEqual([
      'origin',
      'token',
    ]);
    expect(rows.every((row) => row.principal_id !== null)).toBe(true);
    expect(JSON.stringify(rows)).not.toContain(owner.csrf);
  });

  it('keeps the session cookie unusable for a forged request body (no CSRF token is accepted from the body)', async () => {
    const response = await harness.http('POST', '/api/v1/auth/password/change', {
      headers: { cookie: owner.cookie, origin: ORIGIN },
      body: { ...body, csrf_token: owner.csrf },
    });
    expect(response.status).toBe(403);
    expect(await loginAs(harness, OWNER_PASSWORD)).toBeDefined();
  });
});

describe('session administration', () => {
  it('lists the usable sessions, newest first, marking the calling one', async () => {
    harness.advance(SECOND);
    const second = await loginAs(harness, OWNER_PASSWORD, { 'user-agent': 'TestBrowser/1.0' });
    const response = await harness.http('GET', '/api/v1/sessions', {
      headers: { cookie: second.cookie },
    });
    expect(response.status).toBe(200);
    expect(response.headers['cache-control']).toBe('no-store');
    const page = response.json<{
      items: { id: string; current: boolean; user_agent?: string }[];
      next_cursor: null;
    }>();
    expect(page.next_cursor).toBeNull();
    expect(page.items.map((item) => item.id)).toEqual([second.id, owner.id]);
    expect(page.items.map((item) => item.current)).toEqual([true, false]);
    expect(page.items[0]?.user_agent).toBe('TestBrowser/1.0');
    expect(response.text).not.toContain(second.cookie.split('=')[1] ?? 'x');
    expect(response.text).not.toContain(second.csrf);
  });

  it('omits revoked and expired sessions', async () => {
    const second = await loginAs(harness, OWNER_PASSWORD);
    await harness.http('POST', '/api/v1/auth/logout', { headers: browserHeaders(second) });
    harness.advance(2 * HOUR);
    const response = await harness.http('GET', '/api/v1/sessions', {
      headers: { cookie: owner.cookie },
    });
    expect(response.json<{ items: { id: string }[] }>().items.map((item) => item.id)).toEqual([
      owner.id,
    ]);
  });

  it('paginates with an opaque cursor and rejects bad queries', async () => {
    const ids = [owner.id];
    for (let index = 0; index < 2; index += 1) {
      harness.advance(SECOND);
      ids.unshift((await loginAs(harness, OWNER_PASSWORD)).id);
    }
    const first = await harness.http('GET', '/api/v1/sessions?limit=2', {
      headers: { cookie: owner.cookie },
    });
    const page1 = first.json<{ items: { id: string }[]; next_cursor: string }>();
    expect(page1.items.map((item) => item.id)).toEqual(ids.slice(0, 2));
    expect(page1.next_cursor).toMatch(/^[A-Za-z0-9_-]+$/u);
    const next = await harness.http('GET', `/api/v1/sessions?limit=2&cursor=${page1.next_cursor}`, {
      headers: { cookie: owner.cookie },
    });
    const page2 = next.json<{ items: { id: string }[]; next_cursor: null }>();
    expect(page2.items.map((item) => item.id)).toEqual(ids.slice(2));
    expect(page2.next_cursor).toBeNull();

    const bad = (query: string) =>
      harness.http('GET', `/api/v1/sessions?${query}`, { headers: { cookie: owner.cookie } });
    expect((await bad('limit=0')).json()).toMatchObject({ errors: [{ code: 'out_of_range' }] });
    expect((await bad('limit=201')).status).toBe(400);
    expect((await bad('limit=1&limit=2')).json()).toMatchObject({
      errors: [{ code: 'duplicate_parameter' }],
    });
    expect((await bad('sort=id')).json()).toMatchObject({
      errors: [{ code: 'unknown_parameter' }],
    });
    expect((await bad('cursor=garbage')).json()).toMatchObject({
      errors: [{ code: 'invalid_cursor' }],
    });
    expect(
      (await bad(`cursor=${Buffer.from('{"op":"other"}').toString('base64url')}`)).status,
    ).toBe(400);
  });

  it('revokes one session, 404s for unknown ones and 400s for malformed identifiers', async () => {
    const other = await loginAs(harness, OWNER_PASSWORD);
    const headers = browserHeaders(owner);
    expect((await harness.http('DELETE', `/api/v1/sessions/${other.id}`, { headers })).status).toBe(
      204,
    );
    expect((await harness.http('DELETE', `/api/v1/sessions/${other.id}`, { headers })).status).toBe(
      404,
    );
    expect(
      (
        await harness.http('DELETE', '/api/v1/sessions/0190a2b4-7c5d-7e3f-8a1b-2c3d4e5f6a7b', {
          headers,
        })
      ).json(),
    ).toMatchObject({ code: 'not_found' });
    const malformed = await harness.http('DELETE', '/api/v1/sessions/not-a-uuid', { headers });
    expect(malformed.status).toBe(400);
    expect(malformed.json()).toMatchObject({
      errors: [{ location: 'path', path: '/id', code: 'invalid_format' }],
    });
    const audit = (await auditRows()).filter((row) => row.action === 'auth.session.revoked');
    expect(audit).toHaveLength(1);
    expect(audit[0]?.entity_id).toBe(other.id);
  });

  it('clears the cookie when the caller revokes their own session', async () => {
    const response = await harness.http('DELETE', `/api/v1/sessions/${owner.id}`, {
      headers: browserHeaders(owner),
    });
    expect(response.status).toBe(204);
    expect(response.headers['set-cookie']?.[0]).toMatch(/Max-Age=0/u);
    expect((await getSession(owner.cookie)).status).toBe(401);
  });

  it('requires a session: anonymous callers get 401 before any body is read', async () => {
    expect((await harness.http('GET', '/api/v1/sessions')).status).toBe(401);
    const huge = await harness.http('POST', '/api/v1/auth/password/change', {
      rawBody: JSON.stringify({ filler: 'x'.repeat(500_000) }),
    });
    expect(huge.status).toBe(401);
  });
});

describe('password change (D-036)', () => {
  const change = (session: SessionState, body: Record<string, unknown>) =>
    harness.http('POST', '/api/v1/auth/password/change', {
      headers: browserHeaders(session),
      body,
    });

  it('requires the current password and never reveals which part was wrong beyond the field', async () => {
    const response = await change(owner, {
      current_password: 'not-the-current-password',
      new_password: OTHER_PASSWORD,
    });
    expect(response.status).toBe(400);
    expect(response.json()).toMatchObject({
      code: 'invalid_request',
      errors: [{ location: 'body', path: '/current_password', code: 'invalid_credential' }],
    });
    expect((await login(OWNER_PASSWORD)).status).toBe(200);
    expect((await auditRows()).map((row) => row.action)).toContain('auth.password.change_rejected');
  });

  it('throttles guesses of the current password like logins', async () => {
    const guess = () =>
      change(owner, { current_password: 'not-the-current-password', new_password: OTHER_PASSWORD });
    for (let attempt = 1; attempt <= 4; attempt += 1) expect((await guess()).status).toBe(400);
    const throttled = await guess();
    expect(throttled.status).toBe(429);
    expect(throttled.headers['retry-after']).toBe('2');
    // The correct current password is refused as well while locked.
    expect(
      (await change(owner, { current_password: OWNER_PASSWORD, new_password: OTHER_PASSWORD }))
        .status,
    ).toBe(429);
  });

  it('applies the password policy to the new password', async () => {
    for (const [password, code] of [
      ['xK9#mQ2$vL7!pR', 'too_short'],
      ['passwordpassword', 'domain_rule'],
      ['x'.repeat(257), 'too_long'],
    ] as const) {
      const response = await change(owner, {
        current_password: OWNER_PASSWORD,
        new_password: password,
      });
      expect(response.status, password).toBe(400);
      expect(response.json()).toMatchObject({ errors: [{ path: '/new_password', code }] });
    }
    expect((await login(OWNER_PASSWORD)).status).toBe(200);
  });

  it('changes the password and, by default, ends every other session', async () => {
    const other = await loginAs(harness, OWNER_PASSWORD);
    const response = await change(owner, {
      current_password: OWNER_PASSWORD,
      new_password: OTHER_PASSWORD,
    });
    expect(response.status).toBe(204);
    expect((await login(OWNER_PASSWORD)).status).toBe(401);
    expect((await login(OTHER_PASSWORD)).status).toBe(200);
    expect((await getSession(other.cookie)).status).toBe(401);
    expect((await getSession(owner.cookie)).status).toBe(200);
    const audit = (await auditRows()).find((row) => row.action === 'auth.password.changed');
    expect(audit?.metadata).toMatchObject({ revoked_sessions: 1 });
    expect(audit?.principal_id).not.toBeNull();
  });

  it('keeps the other sessions when asked to', async () => {
    const other = await loginAs(harness, OWNER_PASSWORD);
    const response = await change(owner, {
      current_password: OWNER_PASSWORD,
      new_password: OTHER_PASSWORD,
      revoke_other_sessions: false,
    });
    expect(response.status).toBe(204);
    expect((await getSession(other.cookie)).status).toBe(200);
  });

  it('allows 64 and 256 characters', async () => {
    const long = 'tango-lantern-mosaic-harbor-'.repeat(3).slice(0, 64);
    expect(long).toHaveLength(64);
    expect(
      (await change(owner, { current_password: OWNER_PASSWORD, new_password: long })).status,
    ).toBe(204);
    expect((await login(long)).status).toBe(200);
    const max = 'q7Zx-lantern-'.repeat(30).slice(0, 256);
    const session = await loginAs(harness, long);
    expect((await change(session, { current_password: long, new_password: max })).status).toBe(204);
    expect((await login(max)).status).toBe(200);
  });
});

describe('audit log and secret hygiene (AC3, NFR-SEC-008/009)', () => {
  it('audits every security-relevant operation with the acting principal and no secrets', async () => {
    const other = await loginAs(harness, OWNER_PASSWORD);
    await login('wrong-password-but-long-enough');
    await harness.http('POST', '/api/v1/auth/logout', {
      headers: { cookie: other.cookie, origin: 'https://evil.example', 'x-csrf-token': other.csrf },
    });
    await harness.http('DELETE', `/api/v1/sessions/${other.id}`, {
      headers: browserHeaders(owner),
    });
    await harness.http('POST', '/api/v1/auth/password/change', {
      headers: browserHeaders(owner),
      body: { current_password: OWNER_PASSWORD, new_password: OTHER_PASSWORD },
    });
    await harness.http('POST', '/api/v1/auth/logout', { headers: browserHeaders(owner) });
    const recovery = await runCliOn(harness, ['auth', 'recover']);
    await harness.http('POST', '/api/v1/auth/link/redeem', {
      body: { token: tokenFromLink(recovery.out), password: OWNER_PASSWORD },
    });

    const rows = await auditRows();
    const actions = new Set(rows.map((row) => row.action));
    for (const action of [
      'auth.owner.created',
      'auth.link.issued',
      'auth.link.redeemed',
      'auth.password.set',
      'auth.login.succeeded',
      'auth.login.failed',
      'auth.csrf.rejected',
      'auth.password.changed',
      'auth.logout',
      'auth.session.revoked',
    ]) {
      expect(actions, action).toContain(action);
    }
    for (const row of rows) {
      expect(row.action).toMatch(/^auth\./u);
      expect(row.occurred_at).toBeInstanceOf(Date);
      expect(typeof row.metadata).toBe('object');
    }
    const dump = JSON.stringify(rows);
    const secrets = [
      OWNER_PASSWORD,
      OTHER_PASSWORD,
      'wrong-password-but-long-enough',
      tokenFromLink(recovery.out),
      owner.csrf,
      other.csrf,
      owner.cookie.split('=')[1] ?? 'x',
      other.cookie.split('=')[1] ?? 'x',
    ];
    for (const secret of secrets) expect(dump).not.toContain(secret);
  });

  it('keeps passwords, cookies and tokens out of operational logs on success, failure and error paths', async () => {
    const wrongPassword = 'canary-wrong-password-Zq81';
    await login(wrongPassword);
    await harness.http('POST', '/api/v1/auth/login', {
      rawBody: '{"username":"owner","password":"canary-broken-json-Zq82',
    });
    await harness.http('POST', '/api/v1/auth/login', {
      body: { username: 'owner', password: 'canary-unknown-field-Zq83', admin: 1 },
    });
    await harness.http('POST', '/api/v1/auth/password/change', {
      headers: browserHeaders(owner),
      body: { current_password: 'canary-current-Zq84', new_password: 'canary-new-password-Zq85' },
    });
    await harness.http('GET', `/api/v1/auth/session?token=canary-query-Zq86`, {
      headers: { cookie: owner.cookie },
    });
    const logs = harness.logs.join('');
    expect(logs.length).toBeGreaterThan(0);
    for (const canary of [
      OWNER_PASSWORD,
      wrongPassword,
      'canary-broken-json-Zq82',
      'canary-unknown-field-Zq83',
      'canary-current-Zq84',
      'canary-new-password-Zq85',
      'canary-query-Zq86',
      owner.cookie.split('=')[1] ?? 'x',
      owner.csrf,
    ]) {
      expect(logs, canary).not.toContain(canary);
    }
  });

  it('answers every authentication response with no-store and nosniff', async () => {
    const responses = await Promise.all([
      login(OWNER_PASSWORD),
      login('wrong-password-but-long-enough'),
      getSession(owner.cookie),
      harness.http('GET', '/api/v1/auth/session'),
    ]);
    for (const response of responses) {
      expect(response.headers['cache-control']).toBe('no-store');
      expect(response.headers['x-content-type-options']).toBe('nosniff');
      expect(response.headers['x-request-id']).toMatch(/^[0-9a-f-]{36}$/u);
    }
  });

  it('echoes the server-generated request id in every problem document, never the client one', async () => {
    const response = await harness.http('POST', '/api/v1/auth/login', {
      headers: { 'x-request-id': 'attacker-controlled' },
      body: { username: 'owner', password: 'wrong-password-but-long-enough' },
    });
    const body = response.json<{ request_id: string }>();
    expect(body.request_id).toBe(response.headers['x-request-id']);
    expect(body.request_id).not.toBe('attacker-controlled');
  });
});
