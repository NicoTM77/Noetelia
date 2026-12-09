import { createHash, randomBytes } from 'node:crypto';

import { sql, type Kysely } from 'kysely';

import type { AuthConfig } from '../config.ts';
import type { DatabaseSchema, SessionRevocationReason } from '../db/database.ts';

/**
 * Web sessions (D-036, FR-AUTH-002, NFR-SEC-001, docs/SECURITY.md §2.2): random 256-bit cookie
 * values of which only a SHA-256 digest is stored, a fresh value at every login (session
 * fixation), an idle and an absolute expiry, and individual or bulk revocation. Each session is a
 * `principal` of kind `session` (D-037); audit entries identify it by that principal.
 */

type Executor = Kysely<DatabaseSchema>;

export const SESSION_TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/u;

export interface SessionPrincipal {
  readonly type: 'session';
  readonly principalId: string;
  readonly sessionId: string;
  readonly userId: string;
  readonly username: string;
  readonly csrfToken: string;
}

/** Representation of a session (the cookie value and the CSRF token are not part of it). */
export interface SessionView {
  readonly id: string;
  readonly created_at: string;
  readonly last_seen_at: string;
  /** Absolute expiry: the session ends then however active it is. */
  readonly expires_at: string;
  /** Expiry if the session stays unused from `last_seen_at` on (never later than `expires_at`). */
  readonly idle_expires_at: string;
  readonly source_address?: string;
  readonly user_agent?: string;
  readonly current: boolean;
}

export interface SessionRow {
  readonly id: string;
  readonly created_at: Date;
  readonly last_seen_at: Date;
  readonly expires_at: Date;
  readonly source_address: string | null;
  readonly user_agent: string | null;
}

export function digestToken(token: string): Buffer {
  return createHash('sha256').update(token).digest();
}

export function newToken(): string {
  return randomBytes(32).toString('base64url');
}

export function toSessionView(
  row: SessionRow,
  idleSeconds: number,
  currentSessionId: string | undefined,
): SessionView {
  const idleExpires = Math.min(
    row.last_seen_at.getTime() + idleSeconds * 1000,
    row.expires_at.getTime(),
  );
  return {
    id: row.id,
    created_at: row.created_at.toISOString(),
    last_seen_at: row.last_seen_at.toISOString(),
    expires_at: row.expires_at.toISOString(),
    idle_expires_at: new Date(idleExpires).toISOString(),
    ...(row.source_address === null ? {} : { source_address: row.source_address }),
    ...(row.user_agent === null ? {} : { user_agent: row.user_agent }),
    current: row.id === currentSessionId,
  };
}

export interface NewSession {
  readonly token: string;
  readonly principal: SessionPrincipal;
  readonly row: SessionRow;
}

/**
 * Creates a principal and a session for `userId`. The returned `token` is the only copy of the
 * cookie value; it is never stored or logged.
 */
export async function createSession(
  trx: Executor,
  config: AuthConfig,
  now: Date,
  user: { readonly id: string; readonly username: string },
  context: { readonly sourceAddress: string; readonly userAgent: string | undefined },
): Promise<NewSession> {
  const principal = await trx
    .insertInto('principal')
    .values({
      user_id: user.id,
      kind: 'session',
      display_name: null,
      created_at: now,
      revoked_at: null,
    })
    .returning('id')
    .executeTakeFirstOrThrow();
  const token = newToken();
  const csrfToken = newToken();
  const expiresAt = new Date(now.getTime() + config.sessionAbsoluteTimeoutSeconds * 1000);
  const userAgent = context.userAgent?.slice(0, 200) ?? null;
  const row = await trx
    .insertInto('session')
    .values({
      principal_id: principal.id,
      token_hash: digestToken(token),
      csrf_token: csrfToken,
      created_at: now,
      last_seen_at: now,
      expires_at: expiresAt,
      revoked_at: null,
      revoked_reason: null,
      source_address: context.sourceAddress.slice(0, 64),
      user_agent: userAgent,
    })
    .returning(['id', 'created_at', 'last_seen_at', 'expires_at', 'source_address', 'user_agent'])
    .executeTakeFirstOrThrow();
  return {
    token,
    row,
    principal: {
      type: 'session',
      principalId: principal.id,
      sessionId: row.id,
      userId: user.id,
      username: user.username,
      csrfToken,
    },
  };
}

/**
 * Resolves a cookie value to a live session and records its use. Returns `undefined` for every
 * kind of invalid session (malformed, unknown, revoked, idle-expired, absolutely expired), so
 * callers cannot tell them apart (docs/API_SPECIFICATION.md §4.3).
 */
export async function authenticateSession(
  db: Executor,
  config: AuthConfig,
  now: Date,
  token: string,
): Promise<{ principal: SessionPrincipal; row: SessionRow } | undefined> {
  if (!SESSION_TOKEN_PATTERN.test(token)) return undefined;
  const idleCutoff = new Date(now.getTime() - config.sessionIdleTimeoutSeconds * 1000);
  const row = await db
    .selectFrom('session')
    .innerJoin('principal', 'principal.id', 'session.principal_id')
    .innerJoin('app_user', 'app_user.id', 'principal.user_id')
    .select([
      'session.id as session_id',
      'session.principal_id',
      'session.csrf_token',
      'session.created_at',
      'session.last_seen_at',
      'session.expires_at',
      'session.source_address',
      'session.user_agent',
      'app_user.id as user_id',
      'app_user.username',
    ])
    .where('session.token_hash', '=', digestToken(token))
    .where('session.revoked_at', 'is', null)
    .where('principal.revoked_at', 'is', null)
    .where('session.expires_at', '>', now)
    .where('session.last_seen_at', '>', idleCutoff)
    .executeTakeFirst();
  if (row === undefined) return undefined;
  await db
    .updateTable('session')
    .set({ last_seen_at: now })
    .where('id', '=', row.session_id)
    .where('last_seen_at', '<', now)
    .execute();
  return {
    principal: {
      type: 'session',
      principalId: row.principal_id,
      sessionId: row.session_id,
      userId: row.user_id,
      username: row.username,
      csrfToken: row.csrf_token,
    },
    row: {
      id: row.session_id,
      created_at: row.created_at,
      last_seen_at: now,
      expires_at: row.expires_at,
      source_address: row.source_address,
      user_agent: row.user_agent,
    },
  };
}

/**
 * Revokes active sessions of a user (all, or all except one). Returns the revoked session IDs.
 * Expired sessions are left as they are: they are already unusable.
 */
export async function revokeUserSessions(
  trx: Executor,
  now: Date,
  userId: string,
  reason: SessionRevocationReason,
  exceptSessionId?: string,
): Promise<string[]> {
  let query = trx
    .updateTable('session')
    .set({ revoked_at: now, revoked_reason: reason })
    .where('revoked_at', 'is', null)
    .where('expires_at', '>', now)
    .where(
      'principal_id',
      'in',
      trx
        .selectFrom('principal')
        .select('id')
        .where('user_id', '=', userId)
        .where('kind', '=', 'session'),
    );
  if (exceptSessionId !== undefined) query = query.where('id', '<>', exceptSessionId);
  const revoked = await query.returning(['id', 'principal_id']).execute();
  if (revoked.length > 0) {
    await trx
      .updateTable('principal')
      .set({ revoked_at: now })
      .where(
        'id',
        'in',
        revoked.map((row) => row.principal_id),
      )
      .execute();
  }
  return revoked.map((row) => row.id);
}

/** Revokes one session of the user; `undefined` if it is not an active session of this user. */
export async function revokeSessionById(
  trx: Executor,
  now: Date,
  userId: string,
  sessionId: string,
  reason: SessionRevocationReason,
): Promise<{ id: string; principalId: string } | undefined> {
  const row = await trx
    .updateTable('session')
    .set({ revoked_at: now, revoked_reason: reason })
    .where('id', '=', sessionId)
    .where('revoked_at', 'is', null)
    .where('expires_at', '>', now)
    .where(
      'principal_id',
      'in',
      trx
        .selectFrom('principal')
        .select('id')
        .where('user_id', '=', userId)
        .where('kind', '=', 'session'),
    )
    .returning(['id', 'principal_id'])
    .executeTakeFirst();
  if (row === undefined) return undefined;
  await trx
    .updateTable('principal')
    .set({ revoked_at: now })
    .where('id', '=', row.principal_id)
    .execute();
  return { id: row.id, principalId: row.principal_id };
}

export interface SessionCursor {
  readonly createdAt: Date;
  readonly id: string;
}

/** Lists the user's usable sessions, newest first, as one keyset page (`limit + 1` rows). */
export async function listActiveSessions(
  db: Executor,
  config: AuthConfig,
  now: Date,
  userId: string,
  limit: number,
  after: SessionCursor | undefined,
): Promise<SessionRow[]> {
  const idleCutoff = new Date(now.getTime() - config.sessionIdleTimeoutSeconds * 1000);
  let query = db
    .selectFrom('session')
    .innerJoin('principal', 'principal.id', 'session.principal_id')
    .select([
      'session.id',
      'session.created_at',
      'session.last_seen_at',
      'session.expires_at',
      'session.source_address',
      'session.user_agent',
    ])
    .where('principal.user_id', '=', userId)
    .where('session.revoked_at', 'is', null)
    .where('session.expires_at', '>', now)
    .where('session.last_seen_at', '>', idleCutoff);
  if (after !== undefined) {
    query = query.where(
      sql<boolean>`(session.created_at, session.id) < (${after.createdAt}, ${after.id}::uuid)`,
    );
  }
  return query
    .orderBy('session.created_at', 'desc')
    .orderBy('session.id', 'desc')
    .limit(limit + 1)
    .execute();
}
