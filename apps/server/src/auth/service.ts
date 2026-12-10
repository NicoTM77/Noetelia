import { randomBytes } from 'node:crypto';

import { sql, type Transaction } from 'kysely';

import { appendAudit } from '../audit/audit.ts';
import type { AuthConfig } from '../config.ts';
import type { DatabaseSchema, Db } from '../db/database.ts';
import type { ValidationItem } from '../http/problem.ts';
import { hashPassword, needsRehash, verifyAgainstDummy, verifyPassword } from './password.ts';
import { checkPasswordPolicy } from './policy.ts';
import {
  authenticateSession,
  createSession,
  digestToken,
  listActiveSessions,
  revokeSessionById,
  revokeUserSessions,
  toSessionView,
  type NewSession,
  type SessionCursor,
  type SessionPrincipal,
  type SessionRow,
  type SessionView,
} from './sessions.ts';
import { LoginThrottle, type Clock } from './throttle.ts';

/**
 * Application use cases of local authentication (FR-AUTH-002/006/008, D-036/D-037): login, logout,
 * password change, session administration and the CLI-issued setup/recovery link. Transport
 * adapters (REST routes, the host CLI) call these and map the results; none of the rules live in
 * a handler (CON-009).
 */

/** The single owner is addressed by username (D-037: one explicit user). */
export const USERNAME_PATTERN = /^[a-z0-9][a-z0-9._-]{0,63}$/u;
export const DEFAULT_OWNER_USERNAME = 'owner';
/** A setup/recovery link is valid for 15 minutes and can be used once (D-036). */
export const LOGIN_LINK_TTL_SECONDS = 15 * 60;

export interface RequestContext {
  /** Source address after trusted-proxy resolution. */
  readonly sourceAddress: string;
  readonly userAgent: string | undefined;
}

export interface Authenticated {
  readonly principal: SessionPrincipal;
  readonly view: SessionView;
}

export type LoginOutcome =
  | { readonly kind: 'ok'; readonly session: NewSession; readonly view: SessionView }
  | { readonly kind: 'invalid_credentials' }
  | { readonly kind: 'throttled'; readonly retryAfterSeconds: number };

export type PasswordChangeOutcome =
  | { readonly kind: 'ok'; readonly revokedSessions: number }
  | { readonly kind: 'invalid_password'; readonly items: readonly ValidationItem[] }
  | { readonly kind: 'wrong_current_password' }
  | { readonly kind: 'throttled'; readonly retryAfterSeconds: number };

export type RedeemOutcome =
  | { readonly kind: 'ok'; readonly session: NewSession; readonly view: SessionView }
  | { readonly kind: 'invalid_password'; readonly items: readonly ValidationItem[] }
  | { readonly kind: 'invalid_link' }
  | { readonly kind: 'throttled'; readonly retryAfterSeconds: number };

export type IssueLinkOutcome =
  | {
      readonly kind: 'issued';
      readonly token: string;
      readonly expiresAt: Date;
      readonly username: string;
      readonly createdOwner: boolean;
    }
  | { readonly kind: 'already_set_up' }
  | { readonly kind: 'not_set_up' }
  | { readonly kind: 'username_conflict'; readonly existing: string };

/** Test-only seam (never set in production): runs between password verification and commit. */
export interface AuthServiceHooks {
  readonly afterPasswordVerified?: (operation: 'login' | 'change_password') => Promise<void>;
}

export interface AuthServiceDeps {
  readonly db: Db;
  readonly config: AuthConfig;
  readonly clock: Clock;
  readonly hooks?: AuthServiceHooks;
}

/** Reads the owner's current password hash under a row lock (serializes against recovery/change). */
async function lockPasswordHash(trx: Transaction<DatabaseSchema>, userId: string) {
  const row = await trx
    .selectFrom('app_user')
    .select('password_hash')
    .where('id', '=', userId)
    .forUpdate()
    .executeTakeFirst();
  return row?.password_hash ?? null;
}

export function normalizeUsername(raw: string): string {
  return raw.toLowerCase();
}

export class AuthService {
  readonly throttle: LoginThrottle;
  private readonly db: Db;
  private readonly config: AuthConfig;
  private readonly clock: Clock;
  private readonly hooks: AuthServiceHooks;

  constructor(deps: AuthServiceDeps) {
    this.db = deps.db;
    this.config = deps.config;
    this.clock = deps.clock;
    this.hooks = deps.hooks ?? {};
    this.throttle = new LoginThrottle(deps.db, deps.config.throttle, deps.clock);
  }

  private view(row: SessionRow, current: string | undefined): SessionView {
    return toSessionView(row, this.config.sessionIdleTimeoutSeconds, current);
  }

  /** Resolves a cookie value to a live session, or `undefined` (never says why). */
  async authenticate(token: string): Promise<Authenticated | undefined> {
    const found = await authenticateSession(this.db, this.config, this.clock(), token);
    if (found === undefined) return undefined;
    return { principal: found.principal, view: this.view(found.row, found.principal.sessionId) };
  }

  /** Local password login. Throttled before the password is looked at (SEC-P1). */
  async login(username: string, password: string, context: RequestContext): Promise<LoginOutcome> {
    const account = normalizeUsername(username);
    const decision = await this.throttle.begin({ account, source: context.sourceAddress });
    if (!decision.allowed) {
      return { kind: 'throttled', retryAfterSeconds: decision.retryAfterSeconds };
    }

    const user = USERNAME_PATTERN.test(account)
      ? await this.db
          .selectFrom('app_user')
          .select(['id', 'username', 'password_hash'])
          .where('username', '=', account)
          .executeTakeFirst()
      : undefined;
    const storedHash = user?.password_hash ?? undefined;
    const verified =
      storedHash === undefined
        ? await verifyAgainstDummy(password)
        : await verifyPassword(storedHash, password);

    if (user === undefined || storedHash === undefined || !verified) {
      await appendAudit(this.db, this.clock(), {
        action: 'auth.login.failed',
        ...(user === undefined ? {} : { entityType: 'user', entityId: user.id }),
        metadata: {
          reason:
            user === undefined
              ? 'unknown_account'
              : storedHash === undefined
                ? 'no_password'
                : 'wrong_password',
          source_address: context.sourceAddress,
          account_lock_seconds: decision.charge.accountLockSeconds,
          source_lock_seconds: decision.charge.sourceLockSeconds,
        },
      });
      return { kind: 'invalid_credentials' };
    }

    await this.hooks.afterPasswordVerified?.('login');
    const upgraded = needsRehash(storedHash) ? await hashPassword(password) : undefined;
    const now = this.clock();
    const outcome = await this.db.transaction().execute(async (trx): Promise<LoginOutcome> => {
      // The password was verified outside this transaction. A recovery or password change may
      // have committed meanwhile and revoked every session; a session created now would outlive
      // it. Lock the row and only proceed if the verified hash is still the current one.
      const current = await lockPasswordHash(trx, user.id);
      if (current !== storedHash) {
        await appendAudit(trx, now, {
          action: 'auth.login.failed',
          entityType: 'user',
          entityId: user.id,
          metadata: {
            reason: 'credentials_changed',
            source_address: context.sourceAddress,
            account_lock_seconds: decision.charge.accountLockSeconds,
            source_lock_seconds: decision.charge.sourceLockSeconds,
          },
        });
        return { kind: 'invalid_credentials' };
      }
      if (upgraded !== undefined) {
        await trx
          .updateTable('app_user')
          .set({ password_hash: upgraded })
          .where('id', '=', user.id)
          .execute();
      }
      const session = await createSession(trx, this.config, now, user, context);
      await appendAudit(trx, now, {
        action: 'auth.login.succeeded',
        principalId: session.principal.principalId,
        entityType: 'session',
        entityId: session.principal.sessionId,
        metadata: { source_address: context.sourceAddress, rehashed: upgraded !== undefined },
      });
      return { kind: 'ok', session, view: this.view(session.row, session.principal.sessionId) };
    });
    // A login that lost the race keeps its charge: it counts as a failed attempt.
    if (outcome.kind === 'ok') await this.throttle.succeed(decision.charge);
    return outcome;
  }

  async logout(principal: SessionPrincipal): Promise<void> {
    const now = this.clock();
    await this.db.transaction().execute(async (trx) => {
      const revoked = await revokeSessionById(
        trx,
        now,
        principal.userId,
        principal.sessionId,
        'logout',
      );
      if (revoked !== undefined) {
        await appendAudit(trx, now, {
          action: 'auth.logout',
          principalId: principal.principalId,
          entityType: 'session',
          entityId: principal.sessionId,
        });
      }
    });
  }

  /** Change of the owner password; needs the current one and may end all other sessions. */
  async changePassword(
    principal: SessionPrincipal,
    input: {
      readonly currentPassword: string;
      readonly newPassword: string;
      readonly revokeOtherSessions: boolean;
    },
    context: RequestContext,
  ): Promise<PasswordChangeOutcome> {
    const items = checkPasswordPolicy(input.newPassword, '/new_password');
    if (items.length > 0) return { kind: 'invalid_password', items };

    const decision = await this.throttle.begin({
      account: principal.username,
      source: context.sourceAddress,
    });
    if (!decision.allowed) {
      return { kind: 'throttled', retryAfterSeconds: decision.retryAfterSeconds };
    }

    const user = await this.db
      .selectFrom('app_user')
      .select(['id', 'password_hash'])
      .where('id', '=', principal.userId)
      .executeTakeFirstOrThrow();
    const verified =
      user.password_hash === null
        ? await verifyAgainstDummy(input.currentPassword)
        : await verifyPassword(user.password_hash, input.currentPassword);
    if (!verified) {
      await appendAudit(this.db, this.clock(), {
        action: 'auth.password.change_rejected',
        principalId: principal.principalId,
        entityType: 'user',
        entityId: user.id,
        metadata: {
          reason: 'wrong_current_password',
          source_address: context.sourceAddress,
          account_lock_seconds: decision.charge.accountLockSeconds,
        },
      });
      return { kind: 'wrong_current_password' };
    }
    await this.hooks.afterPasswordVerified?.('change_password');

    const newHash = await hashPassword(input.newPassword);
    const now = this.clock();
    const outcome = await this.db
      .transaction()
      .execute(async (trx): Promise<PasswordChangeOutcome> => {
        // Same guard as login: the current password was verified outside this transaction.
        const current = await lockPasswordHash(trx, user.id);
        if (current !== user.password_hash) {
          await appendAudit(trx, now, {
            action: 'auth.password.change_rejected',
            principalId: principal.principalId,
            entityType: 'user',
            entityId: user.id,
            metadata: {
              reason: 'credentials_changed',
              source_address: context.sourceAddress,
              account_lock_seconds: decision.charge.accountLockSeconds,
            },
          });
          return { kind: 'wrong_current_password' };
        }
        await trx
          .updateTable('app_user')
          .set({ password_hash: newHash, password_changed_at: now })
          .where('id', '=', user.id)
          .execute();
        const revoked = input.revokeOtherSessions
          ? await revokeUserSessions(trx, now, user.id, 'password_change', principal.sessionId)
          : [];
        await appendAudit(trx, now, {
          action: 'auth.password.changed',
          principalId: principal.principalId,
          entityType: 'user',
          entityId: user.id,
          metadata: { revoked_sessions: revoked.length, revoked_session_ids: revoked },
        });
        return { kind: 'ok', revokedSessions: revoked.length };
      });
    if (outcome.kind === 'ok') await this.throttle.succeed(decision.charge);
    return outcome;
  }

  async listSessions(
    principal: SessionPrincipal,
    limit: number,
    after: SessionCursor | undefined,
  ): Promise<{ items: SessionView[]; next: SessionCursor | undefined }> {
    const rows = await listActiveSessions(
      this.db,
      this.config,
      this.clock(),
      principal.userId,
      limit,
      after,
    );
    const page = rows.slice(0, limit);
    const last = page.at(-1);
    return {
      items: page.map((row) => this.view(row, principal.sessionId)),
      next:
        rows.length > limit && last !== undefined
          ? { createdAt: last.created_at, id: last.id }
          : undefined,
    };
  }

  /** Revokes one of the owner's sessions; `false` if there is no such active session. */
  async revokeSession(principal: SessionPrincipal, sessionId: string): Promise<boolean> {
    const now = this.clock();
    return this.db.transaction().execute(async (trx) => {
      const revoked = await revokeSessionById(trx, now, principal.userId, sessionId, 'owner');
      if (revoked === undefined) return false;
      await appendAudit(trx, now, {
        action: 'auth.session.revoked',
        principalId: principal.principalId,
        entityType: 'session',
        entityId: revoked.id,
        metadata: { reason: 'owner', own_session: revoked.id === principal.sessionId },
      });
      return true;
    });
  }

  async recordCsrfRejection(
    principal: SessionPrincipal,
    context: RequestContext,
    reason: 'origin' | 'token',
  ): Promise<void> {
    await appendAudit(this.db, this.clock(), {
      action: 'auth.csrf.rejected',
      principalId: principal.principalId,
      entityType: 'session',
      entityId: principal.sessionId,
      metadata: { reason, source_address: context.sourceAddress },
    });
  }

  /**
   * Exchanges a CLI setup/recovery link for the owner password and a first session. The link is
   * consumed atomically (single use), expires after 15 minutes, and a successful exchange ends all
   * earlier sessions (D-036). A weak password is rejected without consuming the link.
   */
  async redeemLink(
    token: string,
    password: string,
    context: RequestContext,
  ): Promise<RedeemOutcome> {
    const items = checkPasswordPolicy(password, '/password');
    if (items.length > 0) return { kind: 'invalid_password', items };

    const decision = await this.throttle.begin({ source: context.sourceAddress });
    if (!decision.allowed) {
      return { kind: 'throttled', retryAfterSeconds: decision.retryAfterSeconds };
    }

    const passwordHash = await hashPassword(password);
    const tokenHash = digestToken(token);
    const now = this.clock();

    const outcome = await this.db.transaction().execute(async (trx): Promise<RedeemOutcome> => {
      const link = await trx
        .updateTable('login_link')
        .set({ used_at: now })
        .where('token_hash', '=', tokenHash)
        .where('used_at', 'is', null)
        .where('superseded_at', 'is', null)
        .where('expires_at', '>', now)
        .returning(['id', 'user_id', 'purpose'])
        .executeTakeFirst();

      if (link === undefined) {
        const known = await trx
          .selectFrom('login_link')
          .select(['id', 'used_at', 'superseded_at', 'expires_at'])
          .where('token_hash', '=', tokenHash)
          .executeTakeFirst();
        const reason =
          known === undefined
            ? 'unknown'
            : known.used_at !== null
              ? 'used'
              : known.superseded_at !== null
                ? 'superseded'
                : 'expired';
        await appendAudit(trx, now, {
          action: 'auth.link.rejected',
          ...(known === undefined ? {} : { entityType: 'login_link', entityId: known.id }),
          metadata: { reason, source_address: context.sourceAddress },
        });
        return { kind: 'invalid_link' };
      }

      const user = await trx
        .updateTable('app_user')
        .set({ password_hash: passwordHash, password_changed_at: now })
        .where('id', '=', link.user_id)
        .returning(['id', 'username'])
        .executeTakeFirstOrThrow();
      const revoked = await revokeUserSessions(trx, now, user.id, link.purpose);
      await trx
        .updateTable('login_link')
        .set({ superseded_at: now })
        .where('user_id', '=', user.id)
        .where('used_at', 'is', null)
        .where('superseded_at', 'is', null)
        .execute();
      const session = await createSession(trx, this.config, now, user, context);
      const principalId = session.principal.principalId;

      await appendAudit(trx, now, {
        action: 'auth.link.redeemed',
        principalId,
        entityType: 'login_link',
        entityId: link.id,
        metadata: { purpose: link.purpose, source_address: context.sourceAddress },
      });
      await appendAudit(trx, now, {
        action: 'auth.password.set',
        principalId,
        entityType: 'user',
        entityId: user.id,
        metadata: { via: 'login_link', purpose: link.purpose },
      });
      if (revoked.length > 0) {
        await appendAudit(trx, now, {
          action: 'auth.session.revoked',
          principalId,
          entityType: 'user',
          entityId: user.id,
          metadata: { reason: link.purpose, count: revoked.length, session_ids: revoked },
        });
      }
      await appendAudit(trx, now, {
        action: 'auth.login.succeeded',
        principalId,
        entityType: 'session',
        entityId: session.principal.sessionId,
        metadata: { via: 'login_link', source_address: context.sourceAddress },
      });
      return { kind: 'ok', session, view: this.view(session.row, session.principal.sessionId) };
    });

    if (outcome.kind === 'ok') await this.throttle.succeed(decision.charge);
    return outcome;
  }
}

/**
 * Host-CLI operation (D-036): creates the owner on first setup and issues a single-use,
 * 15-minute link; a newer link supersedes any outstanding one. Only a digest of the link token
 * is stored, so the token cannot be shown again. Needs only the database, so the CLI does not
 * construct the web-session service.
 */
export async function issueLoginLink(
  db: Db,
  clock: Clock,
  purpose: 'setup' | 'recovery',
  requestedUsername?: string,
): Promise<IssueLinkOutcome> {
  const now = clock();
  return db.transaction().execute(async (trx): Promise<IssueLinkOutcome> => {
    await sql`select pg_advisory_xact_lock(hashtextextended('noetelia:login-link', 0))`.execute(
      trx,
    );
    let user = await trx
      .selectFrom('app_user')
      .select(['id', 'username', 'password_hash'])
      .executeTakeFirst();
    let createdOwner = false;

    if (purpose === 'setup') {
      if (user?.password_hash != null) return { kind: 'already_set_up' };
      if (
        user !== undefined &&
        requestedUsername !== undefined &&
        requestedUsername !== user.username
      ) {
        return { kind: 'username_conflict', existing: user.username };
      }
      if (user === undefined) {
        user = {
          ...(await trx
            .insertInto('app_user')
            .values({
              username: requestedUsername ?? DEFAULT_OWNER_USERNAME,
              password_hash: null,
              password_changed_at: null,
            })
            .returning(['id', 'username'])
            .executeTakeFirstOrThrow()),
          password_hash: null,
        };
        createdOwner = true;
        await appendAudit(trx, now, {
          action: 'auth.owner.created',
          entityType: 'user',
          entityId: user.id,
          metadata: { channel: 'cli' },
        });
      }
    } else if (user?.password_hash == null) {
      return { kind: 'not_set_up' };
    }

    await trx
      .updateTable('login_link')
      .set({ superseded_at: now })
      .where('user_id', '=', user.id)
      .where('used_at', 'is', null)
      .where('superseded_at', 'is', null)
      .execute();
    const token = randomBytes(32).toString('base64url');
    const expiresAt = new Date(now.getTime() + LOGIN_LINK_TTL_SECONDS * 1000);
    const link = await trx
      .insertInto('login_link')
      .values({
        user_id: user.id,
        purpose,
        token_hash: digestToken(token),
        created_at: now,
        expires_at: expiresAt,
        used_at: null,
        superseded_at: null,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    await appendAudit(trx, now, {
      action: 'auth.link.issued',
      entityType: 'login_link',
      entityId: link.id,
      metadata: { purpose, channel: 'cli', expires_at: expiresAt.toISOString() },
    });
    return { kind: 'issued', token, expiresAt, username: user.username, createdOwner };
  });
}
