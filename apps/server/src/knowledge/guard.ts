import type { FastifyRequest } from 'fastify';

import { requireSession, type SessionGuardDeps } from '../auth/http.ts';
import { unauthenticated } from '../http/problem.ts';
import { authorize, SESSION_SCOPES, type Caller, type OperationKey } from './authorize.ts';

/**
 * Request guard of the knowledge operations, in the order of docs/API_SPECIFICATION.md §8.6:
 * authentication (401), CSRF for cookie sessions on unsafe methods (403), principal type, then
 * scopes (403). It runs as `onRequest` hook, before the body is read.
 *
 * Credential sources follow §4.3: an `Authorization` header is the only credential evaluated; the
 * session cookie otherwise (delegated to `requireSession`, which also enforces CSRF). Bearer
 * tokens of agents and devices belong to the token milestone; until a resolver is installed any
 * `Authorization` header is an invalid credential, exactly as for the authentication routes.
 */

/** Resolves a bearer token to its caller; `undefined` for any unknown, expired or revoked token. */
export type BearerResolver = (token: string) => Promise<Caller | undefined>;

declare module 'fastify' {
  interface FastifyRequest {
    /** The authenticated, authorized caller; set by the knowledge guard. */
    caller: Caller | null;
  }
}

/** Declares `request.caller` once, whichever route module registers first. */
export function decorateCaller(app: {
  hasRequestDecorator(name: string): boolean;
  decorateRequest(name: 'caller', value: null): unknown;
}): void {
  if (!app.hasRequestDecorator('caller')) app.decorateRequest('caller', null);
}

export interface KnowledgeGuardDeps extends SessionGuardDeps {
  readonly bearer?: BearerResolver;
}

const BEARER = /^Bearer ([A-Za-z0-9._~+/-]+=*)$/u;

export function knowledgeGuard(
  deps: KnowledgeGuardDeps,
  operation: OperationKey,
): (request: FastifyRequest) => Promise<void> {
  const session = requireSession(deps);
  return async (request) => {
    const authorization = request.headers.authorization;
    let caller: Caller;
    if (authorization !== undefined) {
      // Bearer credentials are never combined with the cookie, and CSRF does not apply to them.
      const token = BEARER.exec(authorization)?.[1];
      const resolved =
        deps.bearer === undefined || token === undefined ? undefined : await deps.bearer(token);
      if (resolved === undefined) throw unauthenticated(/^bearer(?:\s|$)/iu.test(authorization));
      caller = resolved;
    } else {
      await session(request);
      const principal = request.auth?.principal;
      if (principal === undefined) throw unauthenticated(false);
      caller = {
        type: 'session',
        principalId: principal.principalId,
        userId: principal.userId,
        scopes: SESSION_SCOPES,
      };
    }
    authorize(caller, operation);
    request.caller = caller;
  };
}
