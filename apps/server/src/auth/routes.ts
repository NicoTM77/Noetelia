import type { FastifyReply, FastifyRequest } from 'fastify';

import type { App } from '../app.ts';
import type { AuthConfig } from '../config.ts';
import { UNAUTHENTICATED_BODY_LIMIT_BYTES } from '../http/conventions.ts';
import { ApiError, unauthenticated, type ValidationItem } from '../http/problem.ts';
import { parseBody, parseQuery, parseUuidParam } from '../http/validate.ts';
import { clearedSessionCookie, requestContext, requireSession, sessionCookie } from './http.ts';
import { PASSWORD_MAX_LENGTH } from './policy.ts';
import type { Authenticated, AuthService } from './service.ts';
import type { NewSession, SessionCursor, SessionView } from './sessions.ts';

/**
 * REST routes of local authentication, under `/api/v1` (docs/API_SPECIFICATION.md §3, §4.2/§4.3).
 * Operation keys: `auth.login`, `auth.logout`, `auth.session.get`, `auth.password.change`,
 * `auth.link.redeem`, `session.list`, `session.revoke` (`spec/openapi/scope-matrix.json`).
 *
 * Handlers only translate: validation, the use case in `AuthService`, and the problem document.
 */

const API = '/api/v1';
const NO_STORE = 'no-store';

export interface AuthRouteDeps {
  readonly service: AuthService;
  readonly config: AuthConfig;
}

const loginShape = {
  username: { type: 'string', required: true, minLength: 1, maxLength: 64 },
  // Not policy-checked: a wrong or short password at login is a 401, not a validation error.
  password: { type: 'string', required: true, minLength: 1, maxLength: PASSWORD_MAX_LENGTH },
} as const;

const redeemShape = {
  token: {
    type: 'string',
    required: true,
    minLength: 43,
    maxLength: 43,
    pattern: /^[A-Za-z0-9_-]+$/u,
  },
  password: { type: 'string', required: true, minLength: 1, maxLength: PASSWORD_MAX_LENGTH },
} as const;

const passwordChangeShape = {
  current_password: {
    type: 'string',
    required: true,
    minLength: 1,
    maxLength: PASSWORD_MAX_LENGTH,
  },
  new_password: { type: 'string', required: true, minLength: 1, maxLength: PASSWORD_MAX_LENGTH },
  revoke_other_sessions: { type: 'boolean', required: false },
} as const;

const listQuery = {
  limit: { type: 'integer', min: 1, max: 200 },
  cursor: { type: 'string', maxLength: 1024, pattern: /^[A-Za-z0-9_-]+$/u },
} as const;

const DEFAULT_PAGE_SIZE = 50;

function encodeCursor(cursor: SessionCursor): string {
  return Buffer.from(
    JSON.stringify({ op: 'session.list', t: cursor.createdAt.toISOString(), i: cursor.id }),
  ).toString('base64url');
}

function decodeCursor(raw: string): SessionCursor {
  const invalid = (): never => {
    throw new ApiError('invalid_request', {
      errors: [
        { location: 'query', path: '/cursor', code: 'invalid_cursor', message: 'Invalid cursor.' },
      ],
    });
  };
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8'));
  } catch {
    return invalid();
  }
  if (typeof parsed !== 'object' || parsed === null) return invalid();
  const { op, t, i } = parsed as Record<string, unknown>;
  if (op !== 'session.list' || typeof t !== 'string' || typeof i !== 'string') return invalid();
  const createdAt = new Date(t);
  if (Number.isNaN(createdAt.getTime()) || createdAt.toISOString() !== t) return invalid();
  try {
    parseUuidParam(i, 'cursor');
  } catch {
    return invalid();
  }
  return { createdAt, id: i };
}

function noStore(reply: FastifyReply): void {
  void reply.header('cache-control', NO_STORE);
}

function sessionBody(
  authenticated: Authenticated | { principal: NewSession['principal']; view: SessionView },
) {
  return {
    session: authenticated.view,
    user: { id: authenticated.principal.userId, username: authenticated.principal.username },
    csrf_token: authenticated.principal.csrfToken,
  };
}

function rateLimited(retryAfterSeconds: number): ApiError {
  return new ApiError('rate_limited', { retryAfterSeconds });
}

function current(request: FastifyRequest): Authenticated {
  if (request.auth === null) throw unauthenticated(false);
  return request.auth;
}

function passwordIssues(items: readonly ValidationItem[]): ApiError {
  return new ApiError('invalid_request', { errors: items });
}

export function registerAuthRoutes(app: App, deps: AuthRouteDeps): void {
  const { service, config } = deps;
  const guard = requireSession({ service, config });
  app.decorateRequest('auth', null);

  const startSession = (reply: FastifyReply, created: NewSession): void => {
    void reply.header(
      'set-cookie',
      sessionCookie(created.token, config.sessionAbsoluteTimeoutSeconds),
    );
    noStore(reply);
  };

  // auth.login — unauthenticated, throttled; a failure is the one uniform 401 (§4.3).
  app.post(
    `${API}/auth/login`,
    { bodyLimit: UNAUTHENTICATED_BODY_LIMIT_BYTES },
    async (request, reply) => {
      const body = parseBody(request.body, loginShape);
      const outcome = await service.login(body.username, body.password, requestContext(request));
      if (outcome.kind === 'throttled') throw rateLimited(outcome.retryAfterSeconds);
      if (outcome.kind === 'invalid_credentials') throw unauthenticated(false);
      startSession(reply, outcome.session);
      return reply.send(sessionBody({ principal: outcome.session.principal, view: outcome.view }));
    },
  );

  // auth.link.redeem — exchanges the CLI setup/recovery link for the owner password and a session.
  app.post(
    `${API}/auth/link/redeem`,
    { bodyLimit: UNAUTHENTICATED_BODY_LIMIT_BYTES },
    async (request, reply) => {
      const body = parseBody(request.body, redeemShape);
      const outcome = await service.redeemLink(body.token, body.password, requestContext(request));
      if (outcome.kind === 'throttled') throw rateLimited(outcome.retryAfterSeconds);
      if (outcome.kind === 'invalid_password') throw passwordIssues(outcome.items);
      if (outcome.kind === 'invalid_link') throw unauthenticated(false);
      startSession(reply, outcome.session);
      return reply.send(sessionBody({ principal: outcome.session.principal, view: outcome.view }));
    },
  );

  // auth.logout — ends the calling session.
  app.post(`${API}/auth/logout`, { onRequest: guard }, async (request, reply) => {
    parseBody(request.body, {});
    await service.logout(current(request).principal);
    void reply.header('set-cookie', clearedSessionCookie());
    noStore(reply);
    return reply.code(204).send();
  });

  // auth.session.get — describes the calling session and hands the client its CSRF token.
  app.get(`${API}/auth/session`, { onRequest: guard }, (request, reply) => {
    noStore(reply);
    return reply.send(sessionBody(current(request)));
  });

  // auth.password.change — needs the current password; may end all other sessions.
  app.post(`${API}/auth/password/change`, { onRequest: guard }, async (request, reply) => {
    const body = parseBody(request.body, passwordChangeShape);
    const outcome = await service.changePassword(
      current(request).principal,
      {
        currentPassword: body.current_password,
        newPassword: body.new_password,
        revokeOtherSessions: body.revoke_other_sessions ?? true,
      },
      requestContext(request),
    );
    switch (outcome.kind) {
      case 'throttled':
        throw rateLimited(outcome.retryAfterSeconds);
      case 'invalid_password':
        throw passwordIssues(outcome.items);
      case 'wrong_current_password':
        throw new ApiError('invalid_request', {
          errors: [
            {
              location: 'body',
              path: '/current_password',
              code: 'invalid_credential',
              message: 'The current password is not correct.',
            },
          ],
        });
      case 'ok':
        noStore(reply);
        return reply.code(204).send();
    }
  });

  // session.list — the owner's usable sessions, newest first (keyset pagination, §7).
  app.get(`${API}/sessions`, { onRequest: guard }, async (request, reply) => {
    const query = parseQuery(request.url, listQuery);
    const after = typeof query['cursor'] === 'string' ? decodeCursor(query['cursor']) : undefined;
    const limit = typeof query['limit'] === 'number' ? query['limit'] : DEFAULT_PAGE_SIZE;
    const page = await service.listSessions(current(request).principal, limit, after);
    noStore(reply);
    return reply.send({
      items: page.items,
      next_cursor: page.next === undefined ? null : encodeCursor(page.next),
    });
  });

  // session.revoke — ends one of the owner's sessions (possibly the calling one).
  app.delete<{ Params: { id: string } }>(
    `${API}/sessions/:id`,
    { onRequest: guard },
    async (request, reply) => {
      parseBody(request.body, {});
      const id = parseUuidParam(request.params.id, 'id');
      const authenticated = current(request);
      const revoked = await service.revokeSession(authenticated.principal, id);
      if (!revoked) throw new ApiError('not_found');
      if (id === authenticated.principal.sessionId) {
        void reply.header('set-cookie', clearedSessionCookie());
      }
      noStore(reply);
      return reply.code(204).send();
    },
  );
}
