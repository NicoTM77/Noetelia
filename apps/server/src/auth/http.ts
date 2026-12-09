import { timingSafeEqual } from 'node:crypto';

import type { FastifyRequest } from 'fastify';

import type { AuthConfig } from '../config.ts';
import { ApiError, unauthenticated } from '../http/problem.ts';
import type { Authenticated, AuthService, RequestContext } from './service.ts';

/**
 * HTTP side of session authentication (docs/API_SPECIFICATION.md §4.3, docs/SECURITY.md §2.2):
 * the cookie, the credential-source rule, the CSRF defence and the request context.
 */

/**
 * The session cookie. The `__Host-` prefix makes browsers accept it only with `Secure`,
 * `Path=/` and no `Domain` attribute, so a sibling subdomain cannot plant or overwrite it
 * (SEC-P1).
 */
export const SESSION_COOKIE = '__Host-noetelia_session';
export const CSRF_HEADER = 'x-csrf-token';

declare module 'fastify' {
  interface FastifyRequest {
    /** The authenticated principal; set by `requireSession`, `null` on unauthenticated routes. */
    auth: Authenticated | null;
  }
}

/** `Set-Cookie` value for a session: `HttpOnly; Secure; Path=/; SameSite=Lax`, no `Domain`. */
export function sessionCookie(token: string, maxAgeSeconds: number): string {
  return `${SESSION_COOKIE}=${token}; Max-Age=${String(maxAgeSeconds)}; Path=/; Secure; HttpOnly; SameSite=Lax`;
}

export function clearedSessionCookie(): string {
  return `${SESSION_COOKIE}=; Max-Age=0; Path=/; Secure; HttpOnly; SameSite=Lax`;
}

/** Values of the named cookie in a `Cookie` header (there may be several, which is suspicious). */
export function cookieValues(header: string | undefined, name: string): string[] {
  if (header === undefined) return [];
  const values: string[] = [];
  for (const part of header.split(';')) {
    const separator = part.indexOf('=');
    if (separator < 0) continue;
    if (part.slice(0, separator).trim() === name) values.push(part.slice(separator + 1).trim());
  }
  return values;
}

export function requestContext(request: FastifyRequest): RequestContext {
  const userAgent = request.headers['user-agent'];
  return {
    sourceAddress: request.ip,
    userAgent: typeof userAgent === 'string' ? userAgent : undefined,
  };
}

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

/**
 * Origin defence of the CSRF protection: a browser always sends `Origin` (or `Sec-Fetch-Site`)
 * with a state-changing request. Accepted is exactly the configured public origin, or a
 * same-origin fetch; a missing indicator fails closed.
 */
export function originAllowed(
  headers: Record<string, string | string[] | undefined>,
  publicOrigin: string,
): boolean {
  const origin = headers['origin'];
  if (origin !== undefined) return origin === publicOrigin;
  return headers['sec-fetch-site'] === 'same-origin';
}

function constantTimeEqual(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}

export interface SessionGuardDeps {
  readonly service: AuthService;
  readonly config: AuthConfig;
}

/**
 * `onRequest` hook for operations of the interactive owner session. It runs before the body is
 * read, in the order of §8.6: authentication (401), then CSRF for unsafe methods (403).
 *
 * - If an `Authorization` header is present it is the only credential evaluated; bearer tokens
 *   (agents, devices) arrive with their milestones, so any such header is an invalid credential
 *   and a valid cookie does not rescue it (§4.3).
 * - Every kind of missing, malformed, unknown, expired or revoked session yields the same 401.
 */
export function requireSession(deps: SessionGuardDeps): (request: FastifyRequest) => Promise<void> {
  return async (request) => {
    const authorization = request.headers.authorization;
    if (authorization !== undefined) {
      throw unauthenticated(/^bearer(?:\s|$)/iu.test(authorization));
    }

    const cookies = cookieValues(request.headers.cookie, SESSION_COOKIE);
    const token = cookies.length === 1 ? cookies[0] : undefined;
    const found = token === undefined ? undefined : await deps.service.authenticate(token);
    if (found === undefined) throw unauthenticated(false);

    if (!SAFE_METHODS.has(request.method)) {
      const context = requestContext(request);
      if (!originAllowed(request.headers, deps.config.publicOrigin)) {
        await deps.service.recordCsrfRejection(found.principal, context, 'origin');
        throw new ApiError('csrf_failed');
      }
      const presented = request.headers[CSRF_HEADER];
      if (
        typeof presented !== 'string' ||
        !constantTimeEqual(presented, found.principal.csrfToken)
      ) {
        await deps.service.recordCsrfRejection(found.principal, context, 'token');
        throw new ApiError('csrf_failed');
      }
    }
    request.auth = found;
  };
}
