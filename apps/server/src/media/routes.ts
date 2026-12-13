import type { Readable } from 'node:stream';

import type { FastifyReply, FastifyRequest } from 'fastify';

import type { App } from '../app.ts';
import { idempotencyKeyOf } from '../http/idempotency.ts';
import { ApiError } from '../http/problem.ts';
import { parseQueryInto } from '../http/query.ts';
import { Issues, parseUuidParam } from '../http/validate.ts';
import type { OperationKey } from '../knowledge/authorize.ts';
import { decorateCaller, knowledgeGuard, type KnowledgeGuardDeps } from '../knowledge/guard.ts';
import { acceptedTypes, lookupType, UPLOAD_BYTE_CEILING } from './policy.ts';
import { mediaHeaders, openForRead, RENDITION_NAMES } from './serve.ts';
import { auditRejection, outcomeOf, uploadMedia, type MediaContext } from './upload.ts';

/**
 * REST routes of media under `/api/v1/media` (docs/API_SPECIFICATION.md §8.5.1, §14.3). Operation
 * keys `media.upload` and `media.read` (`spec/openapi/scope-matrix.json`). The guard runs before
 * the body is touched: authentication (401), CSRF for cookie sessions (403), principal type and
 * scopes (403); then the declared size (413) and type (415) are judged from the headers alone.
 */

const API = '/api/v1';
const CLOSE = { connection: 'close' } as const;

export interface MediaRouteDeps extends KnowledgeGuardDeps {
  readonly media: MediaContext;
}

const quote = (token: string): string => `"${token}"`;

/** Weak comparison of `If-None-Match` with the current tag (RFC 9110 §13.1.2). */
function matches(header: string | undefined, token: string): boolean {
  if (header === undefined) return false;
  if (header.trim() === '*') return true;
  return header
    .split(',')
    .map((part) => part.trim().replace(/^W\//u, ''))
    .some((tag) => tag === quote(token));
}

function callerOf(request: FastifyRequest) {
  if (request.caller === null) throw new ApiError('unauthenticated');
  return request.caller;
}

export function registerMediaRoutes(app: App, deps: MediaRouteDeps): void {
  decorateCaller(app);
  const { media } = deps;
  const guard = (operation: OperationKey) => knowledgeGuard(deps, operation);

  // The upload body is the raw byte stream: this scope hands it to the handler unread. Every other
  // content type stays refused by the parsers of the other routes (conventions.ts).
  void app.register((scope, _options, done) => {
    scope.removeAllContentTypeParsers();
    scope.addContentTypeParser('*', (_request, payload, parsed) => {
      parsed(null, payload);
    });

    scope.post(
      `${API}/media`,
      { onRequest: guard('media.upload'), bodyLimit: UPLOAD_BYTE_CEILING },
      async (request, reply) => {
        const who = callerOf(request);
        const header = request.headers['content-type'];
        const type = lookupType(media.policy, header);
        try {
          return await upload(request, reply, type);
        } catch (error) {
          if (error instanceof ApiError) {
            const outcome = outcomeOf(error);
            // Refusals after authentication leave one throttled audit entry; never the response.
            await auditRejection(media, who.principalId, {
              ...outcome,
              ...(type === undefined ? {} : { mediaType: type.type }),
            }).catch((failure: unknown) => {
              request.log.warn({ err: failure }, 'media rejection audit failed');
            });
          }
          throw error;
        }
      },
    );
    done();
  });

  async function upload(
    request: FastifyRequest,
    reply: FastifyReply,
    type: ReturnType<typeof lookupType>,
  ): Promise<FastifyReply> {
    const who = callerOf(request);
    // §8.6 step 5: type and declared size are judged before the body is read.
    if (type === undefined) {
      throw new ApiError('unsupported_media_type', {
        members: { accepted_media_types: acceptedTypes(media.policy) },
        headers: CLOSE,
      });
    }
    const lengthHeader = request.headers['content-length'];
    const declared = lengthHeader === undefined ? undefined : Number(lengthHeader);
    if (declared !== undefined && declared > type.maxUploadBytes) {
      throw new ApiError('payload_too_large', { members: { limit: 'bytes' }, headers: CLOSE });
    }
    // Step 7: body and header syntax together.
    const issues = new Issues();
    const key = idempotencyKeyOf(request.headers['idempotency-key'], true);
    issues.items.push(...key.items);
    parseQueryInto(request.url, {}, issues);
    if (declared === 0) {
      issues.items.push({
        location: 'body',
        path: '',
        code: 'required',
        message: 'The body is empty.',
      });
    }
    issues.throwIfAny();

    const outcome = await uploadMedia(media, {
      principalId: who.principalId,
      type,
      declaredLength: declared,
      body: request.body as Readable,
      idempotencyKey: key.key,
      log: request.log,
    });
    void reply.code(outcome.status).headers(outcome.headers);
    if (outcome.replayed) void reply.header('idempotent-replayed', 'true');
    void reply.header('cache-control', 'no-store');
    return reply.send(outcome.body);
  }

  // media.read — the stored bytes of a published copy, authenticated per request. HEAD answers
  // the same headers from the same checks without streaming the file only to discard it; it is
  // registered explicitly, because the automatic HEAD route would run the whole GET handler and
  // overwrite `content-length` with the length of the empty payload.
  type ReadRequest = FastifyRequest<{ Params: { media_id: string } }>;
  const read = async (request: ReadRequest, reply: FastifyReply): Promise<FastifyReply> => {
    const issues = new Issues();
    const query = parseQueryInto(
      request.url,
      { rendition: { kind: 'enum', values: RENDITION_NAMES } },
      issues,
    );
    issues.items.push(...idempotencyKeyOf(request.headers['idempotency-key'], false).items);
    issues.throwIfAny();
    const id = parseUuidParam(request.params.media_id, 'media_id');
    const target = await openForRead(media, id, query.rendition ?? 'original', request.log);
    void reply.headers(mediaHeaders(id, target.disposition)).header('etag', quote(target.etag));
    if (matches(request.headers['if-none-match'], target.etag)) {
      await target.handle.close();
      return reply.code(304).send();
    }
    void reply.type(target.contentType).header('content-length', String(target.size));
    if (request.method === 'HEAD') {
      await target.handle.close();
      return reply.send();
    }
    return reply.send(target.handle.createReadStream({ autoClose: true }));
  };
  const readUrl = `${API}/media/:media_id`;
  app.get<{ Params: { media_id: string } }>(
    readUrl,
    { onRequest: guard('media.read'), exposeHeadRoute: false },
    read,
  );
  app.head<{ Params: { media_id: string } }>(readUrl, { onRequest: guard('media.read') }, read);
}
