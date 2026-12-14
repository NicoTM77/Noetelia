import type { Kysely } from 'kysely';

import type { DatabaseSchema, MediaState } from '../db/database.ts';
import {
  SESSION_SCOPES,
  SCOPES,
  type Caller,
  type PrincipalType,
  type Scope,
} from '../knowledge/authorize.ts';
import type { BearerResolver } from '../knowledge/guard.ts';
import {
  browserHeaders,
  type Harness,
  type HttpResult,
  type SessionState,
} from './auth-harness.ts';

/**
 * Support of the knowledge integration tests: rows that other cards own (folders, media) are
 * inserted directly, and a bearer resolver stands in for the token milestone so that the
 * principal-type and scope checks run against real `agent` and `device` principals.
 */

export type Db = Kysely<DatabaseSchema>;

const NOW = new Date('2026-12-09T09:00:00.000Z');

export async function insertFolder(
  db: Db,
  options: { name: string; parentId?: string | null; id?: string; trashed?: boolean },
): Promise<string> {
  const row = await db
    .insertInto('folder')
    .values({
      ...(options.id === undefined ? {} : { id: options.id }),
      parent_id: options.parentId ?? null,
      name: options.name,
      name_key: options.name.toLowerCase(),
      created_at: NOW,
      updated_at: NOW,
      trashed_at: options.trashed === true ? NOW : null,
    })
    .returning('id')
    .executeTakeFirstOrThrow();
  return row.id;
}

export async function insertMedia(
  db: Db,
  options: {
    id: string;
    state?: MediaState;
    mediaType?: string | null;
    missing?: boolean;
    unreferencedSince?: Date | null;
  },
): Promise<void> {
  const state = options.state ?? 'live';
  await db
    .insertInto('media')
    .values({
      id: options.id,
      state,
      content_hash: state === 'pending' ? null : 'a'.repeat(64),
      media_type: options.mediaType === undefined ? 'image/png' : options.mediaType,
      byte_size: 1024,
      created_at: NOW,
      created_by: null,
      expires_at: state === 'pending' ? new Date(NOW.getTime() + 1_800_000) : null,
      published_at: state === 'live' ? NOW : null,
      unreferenced_since: options.unreferencedSince === undefined ? NOW : options.unreferencedSince,
      withdrawn_at: state === 'withdrawn' ? NOW : null,
      claim_token: null,
      claim_expires_at: null,
      missing_since: options.missing === true ? NOW : null,
    })
    .execute();
}

/** An agent or device principal of the owner, with the scopes its (fake) token carries. */
export async function insertClient(
  harness: Harness,
  kind: Exclude<PrincipalType, 'session'>,
  scopes: readonly Scope[],
  displayName: string = kind,
): Promise<{ caller: Caller; token: string }> {
  const owner = await harness.handle.db
    .selectFrom('app_user')
    .select('id')
    .executeTakeFirstOrThrow();
  const principal = await harness.handle.db
    .insertInto('principal')
    .values({ user_id: owner.id, kind, display_name: displayName, revoked_at: null })
    .returning('id')
    .executeTakeFirstOrThrow();
  return {
    caller: { type: kind, principalId: principal.id, userId: owner.id, scopes: new Set(scopes) },
    token: `${kind}-${principal.id}`,
  };
}

/** Resolves the tokens handed out by `insertClient`; any other token is unknown. */
export function bearerRegistry(): {
  resolver: BearerResolver;
  add(client: { caller: Caller; token: string }): void;
} {
  const known = new Map<string, Caller>();
  return {
    resolver: (token) => Promise.resolve(known.get(token)),
    add: (client) => void known.set(client.token, client.caller),
  };
}

export const AGENT_PRESET: readonly Scope[] = ['knowledge:read', 'knowledge:write'];
export const DEVICE_PRESET: readonly Scope[] = [
  'knowledge:read',
  'learning:read',
  'learning:write',
];
export { SCOPES, SESSION_SCOPES };

export const bearer = (token: string): Record<string, string> => ({
  authorization: `Bearer ${token}`,
});

/** Requests as the owner's browser sends them. */
export function asOwner(harness: Harness, session: SessionState) {
  return {
    get: (path: string, headers: Record<string, string> = {}): Promise<HttpResult> =>
      harness.http('GET', path, { headers: { cookie: session.cookie, ...headers } }),
    post: (
      path: string,
      body: unknown,
      headers: Record<string, string> = {},
    ): Promise<HttpResult> =>
      harness.http('POST', path, { headers: browserHeaders(session, headers), body }),
    /** A request without a body (`DELETE`): `If-Match` and the other headers are the caller's. */
    delete: (path: string, headers: Record<string, string> = {}): Promise<HttpResult> =>
      harness.http('DELETE', path, { headers: browserHeaders(session, headers) }),
    /** A merge patch (RFC 7396): `If-Match` and the other headers are the caller's. */
    patch: (
      path: string,
      body: unknown,
      headers: Record<string, string> = {},
    ): Promise<HttpResult> =>
      harness.http('PATCH', path, {
        headers: browserHeaders(session, {
          'content-type': 'application/merge-patch+json',
          ...headers,
        }),
        body,
      }),
  };
}
