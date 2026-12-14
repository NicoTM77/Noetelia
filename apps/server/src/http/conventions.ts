import type { FastifyError, FastifyReply, FastifyRequest } from 'fastify';

import type { App } from '../app.ts';
import { ApiError, toProblem } from './problem.ts';
import { jsonDepth, MAX_JSON_DEPTH } from './validate.ts';

/**
 * Wire conventions shared by every REST route (docs/API_SPECIFICATION.md §2, §8): problem
 * documents for every failure, `application/json` request bodies with UTF-8 only, strict JSON
 * decoding, `nosniff` on every response, 404/405 answers in problem form.
 */

/** Default request body limit (§8.5); operations that need no authentication use a lower one. */
export const DEFAULT_BODY_LIMIT_BYTES = 1_048_576;
/** Body ceiling of operations that need no authentication (§8.5). */
export const UNAUTHENTICATED_BODY_LIMIT_BYTES = 16_384;

const KNOWN_METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'] as const;

export function sendProblem(reply: FastifyReply, error: ApiError): FastifyReply {
  const document = toProblem(error, reply.request.id);
  void reply
    .code(document.status)
    .type('application/problem+json; charset=utf-8')
    .header('cache-control', 'no-store')
    .headers(error.headers);
  if (error.retryAfterSeconds !== undefined) {
    void reply.header('retry-after', String(error.retryAfterSeconds));
  }
  return reply.send(JSON.stringify(document));
}

function toApiError(error: FastifyError | Error): ApiError {
  if (error instanceof ApiError) return error;
  const code = 'code' in error && typeof error.code === 'string' ? error.code : '';
  switch (code) {
    case 'FST_ERR_CTP_BODY_TOO_LARGE':
      return new ApiError('payload_too_large');
    case 'FST_ERR_CTP_INVALID_MEDIA_TYPE':
      return new ApiError('unsupported_media_type');
    case 'FST_ERR_CTP_INVALID_CONTENT_LENGTH':
    case 'FST_ERR_CTP_INVALID_JSON_BODY':
    case 'FST_ERR_CTP_EMPTY_JSON_BODY':
    case 'FST_ERR_CTP_BODY_CONTENT_LENGTH_MISMATCH':
      return new ApiError('invalid_request');
    default:
      return new ApiError('internal_error', { cause: error });
  }
}

function routeMatcher(url: string): RegExp {
  const pattern = url
    .split('/')
    .map((segment) =>
      segment.startsWith(':') ? '[^/]+' : segment.replaceAll(/[.*+?^${}()|[\]\\]/gu, '\\$&'),
    )
    .join('/');
  return new RegExp(`^${pattern}$`, 'u');
}

function charsetIsUtf8(contentType: string | undefined): boolean {
  if (contentType === undefined) return true;
  const match = /;\s*charset\s*=\s*"?([^";\s]+)"?/iu.exec(contentType);
  return match === null || match[1]?.toLowerCase() === 'utf-8';
}

/** Strict JSON decoding of a request body (§2 "Encoding", §8.4 `malformed_json`, `nesting_too_deep`). */
export function decodeJsonBody(raw: Buffer): unknown {
  if (raw.length === 0) return undefined;
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(raw);
  } catch {
    throw new ApiError('invalid_request', {
      errors: [
        { location: 'body', path: '', code: 'malformed_json', message: 'Body is not UTF-8.' },
      ],
    });
  }
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new ApiError('invalid_request', {
      errors: [
        { location: 'body', path: '', code: 'malformed_json', message: 'Body is not valid JSON.' },
      ],
    });
  }
  if (jsonDepth(value) > MAX_JSON_DEPTH) {
    throw new ApiError('invalid_request', {
      errors: [
        {
          location: 'body',
          path: '',
          code: 'nesting_too_deep',
          message: 'JSON nesting is too deep.',
        },
      ],
    });
  }
  return value;
}

/** Registers the shared conventions; call before any route. */
export function registerHttpConventions(app: App): void {
  const routes: { method: string; matcher: RegExp }[] = [];
  app.addHook('onRoute', (route) => {
    for (const method of [route.method].flat()) {
      routes.push({ method, matcher: routeMatcher(route.url) });
    }
  });

  // Only UTF-8 JSON request bodies exist in this contract: `application/json`, and
  // `application/merge-patch+json` on `PATCH` (§8.5, RFC 7396) and nowhere else; each method
  // accepts exactly its own media type, everything else is 415.
  app.removeAllContentTypeParsers();
  const jsonParser =
    (patch: boolean) =>
    (
      request: FastifyRequest,
      body: Buffer,
      done: (error: Error | null, value?: unknown) => void,
    ) => {
      if (
        !charsetIsUtf8(request.headers['content-type']) ||
        (request.method === 'PATCH') !== patch
      ) {
        done(new ApiError('unsupported_media_type'));
        return;
      }
      try {
        done(null, decodeJsonBody(body));
      } catch (error) {
        done(error as Error);
      }
    };
  app.addContentTypeParser('application/json', { parseAs: 'buffer' }, jsonParser(false));
  app.addContentTypeParser('application/merge-patch+json', { parseAs: 'buffer' }, jsonParser(true));

  app.addHook('onSend', async (_request, reply) => {
    void reply.header('x-content-type-options', 'nosniff');
    await Promise.resolve();
  });

  app.setErrorHandler((error: FastifyError | Error, request, reply) => {
    const apiError = toApiError(error);
    if (apiError.code === 'internal_error') request.log.error({ err: error }, 'unhandled error');
    return sendProblem(reply, apiError);
  });

  app.setNotFoundHandler((request, reply) => {
    const path = request.url.split('?')[0] ?? '';
    const allowed = KNOWN_METHODS.filter((method) =>
      routes.some((route) => route.method === method && route.matcher.test(path)),
    );
    if (allowed.length > 0) {
      return sendProblem(
        reply,
        new ApiError('method_not_allowed', { headers: { allow: allowed.join(', ') } }),
      );
    }
    return sendProblem(reply, new ApiError('route_not_found'));
  });
}
