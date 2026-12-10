import { createHash } from 'node:crypto';

import { sql } from 'kysely';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  OTHER_PASSWORD,
  ORIGIN,
  OWNER_PASSWORD,
  loginAs,
  provisionOwner,
  runCliOn,
  sessionCookieFrom,
  startHarness,
  tokenFromLink,
  type Harness,
} from '../test/auth-harness.ts';

let harness: Harness;

beforeEach(async () => {
  harness = await startHarness();
});

afterEach(async () => {
  await harness.close();
});

const redeem = (token: string, password: string, headers: Record<string, string> = {}) =>
  harness.http('POST', '/api/v1/auth/link/redeem', { headers, body: { token, password } });

async function auditActions(): Promise<string[]> {
  const rows = await harness.handle.db
    .selectFrom('audit_log')
    .select('action')
    .orderBy('occurred_at')
    .orderBy('id')
    .execute();
  return rows.map((row) => row.action);
}

describe('CLI first-run setup (D-036, AC2)', () => {
  it('starts without any account and refuses logins until the owner has set a password', async () => {
    const login = await harness.http('POST', '/api/v1/auth/login', {
      body: { username: 'owner', password: OWNER_PASSWORD },
    });
    expect(login.status).toBe(401);
    expect(login.json()).toMatchObject({ code: 'unauthenticated' });
    expect(await harness.handle.db.selectFrom('app_user').selectAll().execute()).toHaveLength(0);
  });

  it('creates the owner and prints a single-use 15-minute link with the token in the fragment', async () => {
    const result = await runCliOn(harness, ['auth', 'setup']);
    expect(result.status).toBe(0);
    expect(result.out).toMatch(
      /^https:\/\/noetelia\.example\/auth\/link#token=[A-Za-z0-9_-]{43}\n$/u,
    );
    expect(result.err).toContain('Owner account "owner" created');
    expect(result.err).toContain('15 minutes');
    expect(result.err).not.toContain(tokenFromLink(result.out));

    const user = await harness.handle.db
      .selectFrom('app_user')
      .selectAll()
      .executeTakeFirstOrThrow();
    expect(user).toMatchObject({ username: 'owner', password_hash: null });
    const link = await harness.handle.db
      .selectFrom('login_link')
      .selectAll()
      .executeTakeFirstOrThrow();
    expect(link.purpose).toBe('setup');
    expect(link.expires_at.getTime() - link.created_at.getTime()).toBe(15 * 60 * 1000);
  });

  it('stores only a digest of the token, never the token itself', async () => {
    const result = await runCliOn(harness, ['auth', 'setup']);
    const token = tokenFromLink(result.out);
    const link = await harness.handle.db
      .selectFrom('login_link')
      .selectAll()
      .executeTakeFirstOrThrow();
    expect(link.token_hash.equals(createHash('sha256').update(token).digest())).toBe(true);
    const dump = await sql<{ t: string }>`select (
      (select coalesce(string_agg(l::text, ' '), '') from login_link l) ||
      (select coalesce(string_agg(a::text, ' '), '') from audit_log a)
    ) as t`.execute(harness.handle.db);
    expect(dump.rows[0]?.t).not.toContain(token);
  });

  it('accepts a chosen username and rejects invalid ones', async () => {
    expect((await runCliOn(harness, ['auth', 'setup', '--username', 'Nico.T'])).status).toBe(0);
    const user = await harness.handle.db
      .selectFrom('app_user')
      .selectAll()
      .executeTakeFirstOrThrow();
    expect(user.username).toBe('nico.t');
    expect((await runCliOn(harness, ['auth', 'setup', '--username', 'someone-else'])).status).toBe(
      1,
    );
  });

  it('a plain setup repeats an earlier setup with --username without naming a user', async () => {
    expect((await runCliOn(harness, ['auth', 'setup', '--username', 'alice'])).status).toBe(0);
    const again = await runCliOn(harness, ['auth', 'setup']);
    expect(again.status).toBe(0);
    expect(again.err).not.toContain('created');
    const users = await harness.handle.db.selectFrom('app_user').select('username').execute();
    expect(users).toEqual([{ username: 'alice' }]);
    // A conflicting name is still refused, and its advice is something that works.
    const conflict = await runCliOn(harness, ['auth', 'setup', '--username', 'bob']);
    expect(conflict.status).toBe(1);
    expect(conflict.err).toContain('without --username');
  });

  it('exchanges the link for the owner password and a first session', async () => {
    const result = await runCliOn(harness, ['auth', 'setup']);
    const token = tokenFromLink(result.out);
    const response = await redeem(token, OWNER_PASSWORD);
    expect(response.status).toBe(200);
    expect(response.headers['cache-control']).toBe('no-store');
    expect(sessionCookieFrom(response.headers)).toBeDefined();
    expect(response.json()).toMatchObject({
      user: { username: 'owner' },
      session: { current: true },
    });
    const login = await loginAs(harness, OWNER_PASSWORD);
    expect(login.csrf).toBeTruthy();
  });

  it('refuses a second setup once the password exists and points to recovery', async () => {
    await provisionOwner(harness);
    const again = await runCliOn(harness, ['auth', 'setup']);
    expect(again.status).toBe(1);
    expect(again.err).toContain('noetelia auth recover');
    expect(again.out).toBe('');
  });

  it('re-running setup before the password is set supersedes the earlier link', async () => {
    const first = tokenFromLink((await runCliOn(harness, ['auth', 'setup'])).out);
    const second = tokenFromLink((await runCliOn(harness, ['auth', 'setup'])).out);
    expect(first).not.toBe(second);
    expect((await redeem(first, OWNER_PASSWORD)).status).toBe(401);
    expect((await redeem(second, OWNER_PASSWORD)).status).toBe(200);
  });

  it('enforces exactly one user in the database', async () => {
    await runCliOn(harness, ['auth', 'setup']);
    await expect(
      harness.handle.db
        .insertInto('app_user')
        .values({ username: 'second', password_hash: null, password_changed_at: null })
        .execute(),
    ).rejects.toThrow(/app_user_single_user/u);
  });

  it('creates exactly one owner and one live link when setup runs concurrently', async () => {
    const results = await Promise.all(
      Array.from({ length: 6 }, () => runCliOn(harness, ['auth', 'setup'])),
    );
    expect(results.every((result) => result.status === 0)).toBe(true);
    expect(await harness.handle.db.selectFrom('app_user').selectAll().execute()).toHaveLength(1);
    const live = await harness.handle.db
      .selectFrom('login_link')
      .selectAll()
      .where('superseded_at', 'is', null)
      .where('used_at', 'is', null)
      .execute();
    expect(live).toHaveLength(1);
    const tokens = results.map((result) => tokenFromLink(result.out));
    const statuses = await Promise.all(tokens.map((token) => redeem(token, OWNER_PASSWORD)));
    expect(statuses.filter((response) => response.status === 200)).toHaveLength(1);
  });
});

describe('login link exchange (negative cases)', () => {
  it('is single use, also under concurrency', async () => {
    const token = tokenFromLink((await runCliOn(harness, ['auth', 'setup'])).out);
    const responses = await Promise.all(
      Array.from({ length: 5 }, () => redeem(token, OWNER_PASSWORD)),
    );
    expect(responses.filter((response) => response.status === 200)).toHaveLength(1);
    expect(responses.filter((response) => response.status === 401)).toHaveLength(4);
    expect((await redeem(token, OTHER_PASSWORD)).status).toBe(401);
    const sessions = await harness.handle.db.selectFrom('session').selectAll().execute();
    expect(sessions).toHaveLength(1);
  });

  it('expires after 15 minutes', async () => {
    const token = tokenFromLink((await runCliOn(harness, ['auth', 'setup'])).out);
    harness.advance(15 * 60 * 1000 + 1);
    const response = await redeem(token, OWNER_PASSWORD);
    expect(response.status).toBe(401);
    expect(response.json()).toMatchObject({ code: 'unauthenticated' });
    const rejected = await harness.handle.db
      .selectFrom('audit_log')
      .select('metadata')
      .where('action', '=', 'auth.link.rejected')
      .executeTakeFirstOrThrow();
    expect(rejected.metadata).toMatchObject({ reason: 'expired' });
  });

  it('is still valid just before the 15 minutes are over', async () => {
    const token = tokenFromLink((await runCliOn(harness, ['auth', 'setup'])).out);
    harness.advance(15 * 60 * 1000 - 1000);
    expect((await redeem(token, OWNER_PASSWORD)).status).toBe(200);
  });

  it('answers unknown, malformed and used tokens identically', async () => {
    const token = tokenFromLink((await runCliOn(harness, ['auth', 'setup'])).out);
    await redeem(token, OWNER_PASSWORD);
    const unknown = await redeem('A'.repeat(43), OWNER_PASSWORD);
    const used = await redeem(token, OWNER_PASSWORD);
    const strip = (text: string) => text.replace(/"request_id":"[^"]+"/u, '');
    expect(unknown.status).toBe(401);
    expect(used.status).toBe(401);
    expect(strip(unknown.text)).toBe(strip(used.text));
    expect(unknown.headers['www-authenticate']).toBe(used.headers['www-authenticate']);
    expect(sessionCookieFrom(used.headers)).toBeUndefined();
  });

  it('throttles token guesses per source address, valid link included', async () => {
    const token = tokenFromLink((await runCliOn(harness, ['auth', 'setup'])).out);
    for (let attempt = 1; attempt <= 11; attempt += 1) {
      expect((await redeem('B'.repeat(43), OWNER_PASSWORD)).status).toBe(401);
    }
    const locked = await redeem(token, OWNER_PASSWORD);
    expect(locked.status).toBe(429);
    expect(locked.headers['retry-after']).toBe('2');
    expect(sessionCookieFrom(locked.headers)).toBeUndefined();
    harness.advance(3000);
    expect((await redeem(token, OWNER_PASSWORD)).status).toBe(200);
  });

  it('rejects a blocklisted or short password without consuming the link', async () => {
    const token = tokenFromLink((await runCliOn(harness, ['auth', 'setup'])).out);
    const blocked = await redeem(token, 'passwordpassword');
    expect(blocked.status).toBe(400);
    expect(blocked.json()).toMatchObject({
      code: 'invalid_request',
      errors: [{ location: 'body', path: '/password', code: 'domain_rule' }],
    });
    expect(blocked.text).not.toContain('passwordpassword');
    const short = await redeem(token, 'xK9#mQ2$vL7!pR'); // 14 characters
    expect(short.json()).toMatchObject({ errors: [{ path: '/password', code: 'too_short' }] });
    expect((await redeem(token, OWNER_PASSWORD)).status).toBe(200);
  });

  it('validates the body strictly and bounds its size', async () => {
    const token = tokenFromLink((await runCliOn(harness, ['auth', 'setup'])).out);
    const extra = await harness.http('POST', '/api/v1/auth/link/redeem', {
      body: { token, password: OWNER_PASSWORD, admin: true },
    });
    expect(extra.json()).toMatchObject({ errors: [{ code: 'unknown_field', path: '/admin' }] });
    const malformedToken = await redeem('short', OWNER_PASSWORD);
    expect(malformedToken.status).toBe(400);
    const huge = await harness.http('POST', '/api/v1/auth/link/redeem', {
      body: { token, password: 'x'.repeat(20_000) },
    });
    expect(huge.status).toBe(413);
  });

  it('never leaks the link or the password into operational logs or the audit log', async () => {
    const token = tokenFromLink((await runCliOn(harness, ['auth', 'setup'])).out);
    await redeem(token, OWNER_PASSWORD);
    await redeem(token, OWNER_PASSWORD);
    const audit = JSON.stringify(
      await harness.handle.db.selectFrom('audit_log').selectAll().execute(),
    );
    for (const secret of [token, OWNER_PASSWORD]) {
      expect(harness.logs.join('')).not.toContain(secret);
      expect(audit).not.toContain(secret);
    }
  });
});

describe('CLI recovery (D-036)', () => {
  it('needs an owner with a password', async () => {
    const before = await runCliOn(harness, ['auth', 'recover']);
    expect(before.status).toBe(1);
    expect(before.err).toContain('noetelia auth setup');
    await runCliOn(harness, ['auth', 'setup']);
    expect((await runCliOn(harness, ['auth', 'recover'])).status).toBe(1);
  });

  it('revokes nothing when the link is issued, and every session when it is used', async () => {
    const first = await provisionOwner(harness);
    const second = await loginAs(harness, OWNER_PASSWORD);

    const recover = await runCliOn(harness, ['auth', 'recover']);
    expect(recover.status).toBe(0);
    const stillWorks = await harness.http('GET', '/api/v1/auth/session', {
      headers: { cookie: first.cookie },
    });
    expect(stillWorks.status).toBe(200);

    const response = await redeem(tokenFromLink(recover.out), OTHER_PASSWORD);
    expect(response.status).toBe(200);
    for (const old of [first, second]) {
      const rejected = await harness.http('GET', '/api/v1/auth/session', {
        headers: { cookie: old.cookie },
      });
      expect(rejected.status).toBe(401);
    }
    const fresh = sessionCookieFrom(response.headers);
    expect(
      (await harness.http('GET', '/api/v1/auth/session', { headers: { cookie: fresh ?? '' } }))
        .status,
    ).toBe(200);

    // The old password no longer works, the new one does.
    expect(
      (
        await harness.http('POST', '/api/v1/auth/login', {
          body: { username: 'owner', password: OWNER_PASSWORD },
        })
      ).status,
    ).toBe(401);
    expect((await loginAs(harness, OTHER_PASSWORD)).csrf).toBeTruthy();
  });

  it('a newer recovery link supersedes the older one', async () => {
    await provisionOwner(harness);
    const older = tokenFromLink((await runCliOn(harness, ['auth', 'recover'])).out);
    const newer = tokenFromLink((await runCliOn(harness, ['auth', 'recover'])).out);
    expect((await redeem(older, OTHER_PASSWORD)).status).toBe(401);
    expect((await redeem(newer, OTHER_PASSWORD)).status).toBe(200);
  });

  it('an unused recovery link is dead once another link has been used', async () => {
    await provisionOwner(harness);
    const token = tokenFromLink((await runCliOn(harness, ['auth', 'recover'])).out);
    expect((await redeem(token, OTHER_PASSWORD)).status).toBe(200);
    expect((await redeem(token, OWNER_PASSWORD)).status).toBe(401);
  });
});

describe('audit entries for setup and recovery (AC3, D-076)', () => {
  it('records owner creation, link issuing and redemption without secrets', async () => {
    await provisionOwner(harness);
    const recover = await runCliOn(harness, ['auth', 'recover']);
    await redeem(tokenFromLink(recover.out), OTHER_PASSWORD);

    expect(await auditActions()).toEqual([
      'auth.owner.created',
      'auth.link.issued',
      'auth.link.redeemed',
      'auth.password.set',
      'auth.login.succeeded',
      'auth.link.issued',
      'auth.link.redeemed',
      'auth.password.set',
      'auth.session.revoked',
      'auth.login.succeeded',
    ]);
    const rows = await harness.handle.db.selectFrom('audit_log').selectAll().execute();
    const everything = JSON.stringify(rows);
    for (const secret of [OWNER_PASSWORD, OTHER_PASSWORD, tokenFromLink(recover.out), ORIGIN]) {
      expect(everything).not.toContain(secret);
    }
    const issued = rows.find((row) => row.action === 'auth.link.issued');
    expect(issued?.principal_id).toBeNull();
    expect(issued?.metadata).toMatchObject({ purpose: 'setup', channel: 'cli' });
    const redeemed = rows.find((row) => row.action === 'auth.link.redeemed');
    expect(redeemed?.principal_id).not.toBeNull();
  });

  it('is append-only: UPDATE, DELETE and TRUNCATE are rejected by the database', async () => {
    await runCliOn(harness, ['auth', 'setup']);
    const { db } = harness.handle;
    await expect(
      db.updateTable('audit_log').set({ action: 'auth.nothing' }).execute(),
    ).rejects.toThrow(/append-only/u);
    await expect(db.deleteFrom('audit_log').execute()).rejects.toThrow(/append-only/u);
    await expect(sql`truncate audit_log`.execute(db)).rejects.toThrow(/append-only/u);
    expect(await auditActions()).toContain('auth.owner.created');
  });
});
