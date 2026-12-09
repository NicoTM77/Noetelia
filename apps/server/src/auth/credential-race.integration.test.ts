import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  OTHER_PASSWORD,
  ORIGIN,
  OWNER_PASSWORD,
  browserHeaders,
  loginAs,
  provisionOwner,
  runCliOn,
  sessionCookieFrom,
  tokenFromLink,
  startHarness,
  type Harness,
  type SessionState,
} from '../test/auth-harness.ts';
import { AuthService, type AuthServiceHooks, type RequestContext } from './service.ts';

/**
 * A login or password change verifies the password outside the transaction that commits it. A
 * recovery or password change that commits in between has revoked every session (D-036, D-081
 * item 9); the late operation must not create a session or overwrite the new password. The seam
 * `afterPasswordVerified` pauses the operation at exactly that point, so the interleaving is
 * deterministic (no timing involved).
 */

const NEW_PASSWORD = 'copper-lantern-nineteen-rivers';
const CONTEXT: RequestContext = { sourceAddress: '203.0.113.9', userAgent: 'vitest' };

let harness: Harness;

beforeEach(async () => {
  harness = await startHarness();
});

afterEach(async () => {
  await harness.close();
});

/** An AuthService on the same database that runs `interleave` once, after the password check. */
function serviceWith(
  interleave: NonNullable<AuthServiceHooks['afterPasswordVerified']>,
): AuthService {
  return new AuthService({
    db: harness.handle.db,
    config: harness.authConfig,
    clock: () => harness.now(),
    hooks: { afterPasswordVerified: interleave },
  });
}

async function recoverOwner(password: string): Promise<SessionState> {
  const link = await runCliOn(harness, ['auth', 'recover']);
  const response = await harness.http('POST', '/api/v1/auth/link/redeem', {
    body: { token: tokenFromLink(link.out), password },
  });
  expect(response.status).toBe(200);
  const body = response.json<{ csrf_token: string; session: { id: string } }>();
  const cookie = sessionCookieFrom(response.headers) ?? '';
  return { cookie, csrf: body.csrf_token, id: body.session.id, body };
}

async function activeSessionIds(): Promise<string[]> {
  const rows = await harness.handle.db
    .selectFrom('session')
    .select('id')
    .where('revoked_at', 'is', null)
    .execute();
  return rows.map((row) => row.id);
}

async function auditEntries(action: string) {
  return harness.handle.db
    .selectFrom('audit_log')
    .select(['action', 'metadata'])
    .where('action', '=', action)
    .execute();
}

async function principalOf(session: SessionState) {
  const service = new AuthService({
    db: harness.handle.db,
    config: harness.authConfig,
    clock: () => harness.now(),
  });
  const token = session.cookie.slice(session.cookie.indexOf('=') + 1);
  const found = await service.authenticate(token);
  if (found === undefined) throw new Error('session does not authenticate');
  return found.principal;
}

describe('credential changes racing an in-flight login or password change', () => {
  it('a login that verified the old password cannot outlive a recovery', async () => {
    const first = await provisionOwner(harness);
    let recovered: SessionState | undefined;
    const service = serviceWith(async () => {
      recovered = await recoverOwner(NEW_PASSWORD);
    });

    const outcome = await service.login('owner', OWNER_PASSWORD, CONTEXT);

    expect(outcome.kind).toBe('invalid_credentials');
    if (recovered === undefined) throw new Error('the recovery did not run');
    // Only the session the recovery itself issued is alive; the old login created none.
    expect(await activeSessionIds()).toEqual([recovered.id]);
    const probe = await harness.http('GET', '/api/v1/auth/session', {
      headers: { cookie: first.cookie },
    });
    expect(probe.status).toBe(401);
    const audit = await auditEntries('auth.login.failed');
    expect(JSON.stringify(audit)).toContain('credentials_changed');
    // The new password still works and the old one does not.
    expect((await loginAs(harness, NEW_PASSWORD)).csrf).toBeTruthy();
    const old = await harness.http('POST', '/api/v1/auth/login', {
      body: { username: 'owner', password: OWNER_PASSWORD },
    });
    expect(old.status).toBe(401);
  });

  it('a login that verified the old password cannot outlive a password change that revoked sessions', async () => {
    const first = await provisionOwner(harness);
    const second = await loginAs(harness, OWNER_PASSWORD);
    const service = serviceWith(async () => {
      const response = await harness.http('POST', '/api/v1/auth/password/change', {
        headers: browserHeaders(second),
        body: {
          current_password: OWNER_PASSWORD,
          new_password: NEW_PASSWORD,
          revoke_other_sessions: true,
        },
      });
      expect(response.status).toBe(204);
    });

    const outcome = await service.login('owner', OWNER_PASSWORD, CONTEXT);

    expect(outcome.kind).toBe('invalid_credentials');
    expect(await activeSessionIds()).toEqual([second.id]);
    expect(
      (await harness.http('GET', '/api/v1/auth/session', { headers: { cookie: first.cookie } }))
        .status,
    ).toBe(401);
  });

  it('a failed (stale) login does not reset the throttle', async () => {
    await provisionOwner(harness);
    const service = serviceWith(async () => {
      await recoverOwner(NEW_PASSWORD);
    });
    await service.login('owner', OWNER_PASSWORD, CONTEXT);
    const state = await harness.handle.db
      .selectFrom('login_throttle')
      .select(['scope', 'failures'])
      .execute();
    // The account counter still holds the stale attempt (a successful login would have deleted it).
    expect(state.some((row) => row.scope === 'account' && row.failures >= 1)).toBe(true);
  });

  it('a password change that verified the old current password cannot overwrite a recovery', async () => {
    const owner = await provisionOwner(harness);
    const principal = await principalOf(owner);
    let recovered: SessionState | undefined;
    const service = serviceWith(async () => {
      recovered = await recoverOwner(NEW_PASSWORD);
    });

    const outcome = await service.changePassword(
      principal,
      {
        currentPassword: OWNER_PASSWORD,
        newPassword: OTHER_PASSWORD,
        revokeOtherSessions: true,
      },
      CONTEXT,
    );

    expect(outcome.kind).toBe('wrong_current_password');
    if (recovered === undefined) throw new Error('the recovery did not run');
    expect(await activeSessionIds()).toEqual([recovered.id]);
    // The recovery password stands; the late change did not replace it.
    expect((await loginAs(harness, NEW_PASSWORD)).csrf).toBeTruthy();
    expect(
      (
        await harness.http('POST', '/api/v1/auth/login', {
          body: { username: 'owner', password: OTHER_PASSWORD },
        })
      ).status,
    ).toBe(401);
    expect(JSON.stringify(await auditEntries('auth.password.change_rejected'))).toContain(
      'credentials_changed',
    );
  });

  it('two concurrent password changes with the same current password: only one wins', async () => {
    const owner = await provisionOwner(harness);
    const other = await loginAs(harness, OWNER_PASSWORD);
    const principal = await principalOf(owner);
    const service = serviceWith(async () => {
      const response = await harness.http('POST', '/api/v1/auth/password/change', {
        headers: browserHeaders(other, { origin: ORIGIN }),
        body: { current_password: OWNER_PASSWORD, new_password: NEW_PASSWORD },
      });
      expect(response.status).toBe(204);
    });

    const outcome = await service.changePassword(
      principal,
      {
        currentPassword: OWNER_PASSWORD,
        newPassword: OTHER_PASSWORD,
        revokeOtherSessions: true,
      },
      CONTEXT,
    );

    expect(outcome.kind).toBe('wrong_current_password');
    expect((await loginAs(harness, NEW_PASSWORD)).csrf).toBeTruthy();
  });
});
