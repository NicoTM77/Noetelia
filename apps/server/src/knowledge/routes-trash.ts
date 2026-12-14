import type { FastifyRequest } from 'fastify';
import type { Transaction } from 'kysely';

import type { App } from '../app.ts';
import type { DatabaseSchema, TrashEntityType } from '../db/database.ts';
import { idempotencyKeyOf, requestFingerprint } from '../http/idempotency.ts';
import { ApiError, type ValidationItem } from '../http/problem.ts';
import { parseQueryInto } from '../http/query.ts';
import { Issues } from '../http/validate.ts';
import type { OperationKey } from './authorize.ts';
import { WriteGate } from './confirmation.ts';
import { knowledgeGuard } from './guard.ts';
import { parseIfMatch, requireIfMatchHeader } from './preconditions.ts';
import { pathId, readConditional, type Conditional } from './routes-revisions.ts';
import type { KnowledgeRouteDeps } from './routes.ts';
import { listTrash, TRASH_ENTITY_TYPES } from './trash.ts';
import { trashEntity } from './trash-delete.ts';
import { DEFAULT_MEDIA_GRACE_SECONDS, purgeEntity } from './trash-purge.ts';
import { restoreEntity } from './trash-restore.ts';

/**
 * REST routes of the trash under `/api/v1` (docs/API_SPECIFICATION.md §14.2): the six soft
 * deletes (`article.delete`, `section.delete`, `source.delete`, `folder.delete`, `tag.delete`,
 * `relationship.delete`), `trash.list`, `trash.restore` and `trash.purge`. Handlers only
 * translate: the order of §8.6 (guard, precondition header, request validation, target, revision,
 * execution), the use cases of `trash-delete.ts`, `trash-restore.ts` and `trash-purge.ts` and
 * the response headers. The guard of `trash.purge` admits the interactive owner session with the
 * `admin` scope and nothing else (principal type before scope, CSRF before both).
 */

const API = '/api/v1';
const DEFAULT_PAGE_SIZE = 50;

const quote = (token: string): string => `"${token}"`;

function caller(request: FastifyRequest) {
  if (request.caller === null) throw new ApiError('unauthenticated');
  return request.caller;
}

/** Runs `execute` in a transaction; a dry run is rolled back after it produced its answer. */
class DryRunRollback<T> extends Error {
  readonly outcome: T;
  constructor(outcome: T) {
    super('dry run');
    this.outcome = outcome;
  }
}

async function inTransaction<T>(
  deps: KnowledgeRouteDeps,
  execute: (trx: Transaction<DatabaseSchema>) => Promise<T>,
  rollBack: (outcome: T) => boolean,
): Promise<T> {
  try {
    return await deps.db.transaction().execute(async (trx) => {
      const outcome = await execute(trx);
      if (rollBack(outcome)) throw new DryRunRollback(outcome);
      return outcome;
    });
  } catch (error) {
    if (error instanceof DryRunRollback) return (error as DryRunRollback<T>).outcome;
    throw error;
  }
}

const REASON_HEADER = '/X-Delete-Reason';
const REASON_PATTERN = /^[A-Za-z0-9._~%!$&'()*+,;=:@/-]+$/u;
/** 500 Unicode code points of at most four UTF-8 bytes, each byte percent-encoded (§14.3). */
const REASON_ENCODED_MAX = 6000;
export const REASON_MAX_CODE_POINTS = 500;

/**
 * The optional reason of a delete (`X-Delete-Reason`): UTF-8 text sent percent-encoded (RFC 3986),
 * at most 500 code points, recorded with the trash entry and nowhere else. It is a header so that
 * it stays out of URLs and request fingerprints (ASVS V14.2.1). Problems are reported as items of
 * location `header` together with the other request problems.
 */
export function parseDeleteReason(
  header: string | string[] | undefined,
  items: ValidationItem[],
): string | null {
  if (header === undefined) return null;
  const value = Array.isArray(header) ? header.join(', ') : header;
  const problem = (code: string, message: string): null => {
    items.push({ location: 'header', path: REASON_HEADER, code, message });
    return null;
  };
  if (value.length > REASON_ENCODED_MAX) return problem('too_long', 'The reason is too long.');
  if (!REASON_PATTERN.test(value)) return problem('invalid_format', 'Has an invalid format.');
  let decoded: string;
  try {
    decoded = decodeURIComponent(value);
  } catch {
    return problem('invalid_format', 'Not percent-encoded UTF-8.');
  }
  if (/\p{Cc}/u.test(decoded) || !decoded.isWellFormed()) {
    return problem('invalid_format', 'Has an invalid format.');
  }
  if (Array.from(decoded).length > REASON_MAX_CODE_POINTS) {
    return problem('too_long', 'The reason is too long.');
  }
  return decoded;
}

/** These operations take no body: a body is a request problem, reported with the others. */
function noBody(request: FastifyRequest, issues: Issues): void {
  if (request.body !== undefined && request.body !== null) {
    issues.add('body', '', 'domain_rule', 'This operation takes no body.');
  }
}

const DELETES = [
  { type: 'article', path: 'articles/:article_id', param: 'article_id', key: 'article.delete' },
  { type: 'section', path: 'sections/:section_id', param: 'section_id', key: 'section.delete' },
  { type: 'source', path: 'sources/:source_id', param: 'source_id', key: 'source.delete' },
  { type: 'folder', path: 'folders/:folder_id', param: 'folder_id', key: 'folder.delete' },
  { type: 'tag', path: 'tags/:tag_id', param: 'tag_id', key: 'tag.delete' },
  {
    type: 'relationship',
    path: 'relationships/:relationship_id',
    param: 'relationship_id',
    key: 'relationship.delete',
  },
] as const satisfies readonly {
  type: TrashEntityType;
  path: string;
  param: string;
  key: OperationKey;
}[];

export function registerTrashRoutes(app: App, deps: KnowledgeRouteDeps): void {
  const guard = (operation: OperationKey) => knowledgeGuard(deps, operation);

  const gateOf = (
    request: FastifyRequest,
    operation: string,
    targetId: string,
    pathParams: Record<string, string>,
    conditional: Conditional,
  ): WriteGate => {
    const sessionId = request.auth?.principal.sessionId;
    if (sessionId === undefined) throw new ApiError('unauthenticated');
    return new WriteGate({
      key: deps.confirmationKey,
      now: deps.clock(),
      operation,
      targetId,
      expectedRevision: conditional.expected,
      sessionId,
      // `dry_run` is the only query parameter and is not part of what a token binds (§14.3).
      fingerprint: requestFingerprint({ operation, pathParams, query: {}, body: request.body }),
      dryRun: conditional.dryRun,
      token: conditional.token,
    });
  };

  // ------------------------------------------------------------------------------ soft deletes

  for (const route of DELETES) {
    app.delete<{ Params: Record<string, string> }>(
      `${API}/${route.path}`,
      { onRequest: guard(route.key) },
      async (request, reply) => {
        const who = caller(request);
        const issues = new Issues();
        const conditional = readConditional(request, issues);
        const reason = parseDeleteReason(request.headers['x-delete-reason'], issues.items);
        noBody(request, issues);
        const id = pathId(request.params[route.param] ?? '', route.param, issues.items);
        issues.throwIfAny();
        if (conditional === undefined || id === undefined) throw new ApiError('invalid_request');
        const gate = gateOf(request, route.key, id, { [route.param]: id }, conditional);
        const outcome = await inTransaction(
          deps,
          (trx) =>
            trashEntity(
              trx,
              {
                now: deps.clock(),
                principalId: who.principalId,
                reason,
                expected: conditional.expected,
                gate,
              },
              route.type,
              id,
            ),
          (result) => result.kind === 'dry_run',
        );
        void reply.header('cache-control', 'private, no-cache');
        if (outcome.kind === 'dry_run') return reply.send(outcome.result);
        void reply.header('etag', quote(outcome.etag));
        return reply.send(outcome.body);
      },
    );
  }

  // ------------------------------------------------------------------------------------- list

  app.get(`${API}/trash`, { onRequest: guard('trash.list') }, async (request, reply) => {
    const issues = new Issues();
    const query = parseQueryInto(
      request.url,
      {
        limit: { kind: 'integer', min: 1, max: 200 },
        cursor: { kind: 'string', maxLength: 1024, pattern: /^[A-Za-z0-9_-]+$/u },
        entity_type: {
          kind: 'enum_list',
          values: [...TRASH_ENTITY_TYPES, 'claim'],
          maxItems: 50,
        },
      },
      issues,
    );
    issues.items.push(...idempotencyKeyOf(request.headers['idempotency-key'], false).items);
    issues.throwIfAny();
    const page = await listTrash(deps.db, {
      limit: query.limit ?? DEFAULT_PAGE_SIZE,
      cursor: query.cursor,
      key: deps.cursorKey,
      principalId: caller(request).principalId,
      entityTypes: query.entity_type ?? [],
    });
    void reply.header('cache-control', 'private, no-cache');
    return reply.send(page);
  });

  // --------------------------------------------------------------------------------- restore

  app.post<{ Params: { entity_id: string } }>(
    `${API}/trash/:entity_id/restore`,
    { onRequest: guard('trash.restore') },
    async (request, reply) => {
      const who = caller(request);
      const issues = new Issues();
      requireIfMatchHeader(request);
      const expected = parseIfMatch(request.headers['if-match'], issues.items);
      parseQueryInto(request.url, {}, issues);
      issues.items.push(...idempotencyKeyOf(request.headers['idempotency-key'], false).items);
      noBody(request, issues);
      const id = pathId(request.params.entity_id, 'entity_id', issues.items);
      issues.throwIfAny();
      if (expected === undefined || id === undefined) throw new ApiError('invalid_request');
      const outcome = await deps.db
        .transaction()
        .execute((trx) =>
          restoreEntity(trx, { now: deps.clock(), principalId: who.principalId, expected }, id),
        );
      void reply.header('cache-control', 'private, no-cache');
      void reply.header('etag', quote(outcome.etag));
      return reply.send(outcome.body);
    },
  );

  // ----------------------------------------------------------------------------------- purge

  app.delete<{ Params: { entity_id: string } }>(
    `${API}/trash/:entity_id`,
    { onRequest: guard('trash.purge') },
    async (request, reply) => {
      const who = caller(request);
      const issues = new Issues();
      requireIfMatchHeader(request);
      const expected = parseIfMatch(request.headers['if-match'], issues.items);
      const query = parseQueryInto(request.url, { dry_run: { kind: 'boolean' } }, issues);
      issues.items.push(...idempotencyKeyOf(request.headers['idempotency-key'], false).items);
      noBody(request, issues);
      const id = pathId(request.params.entity_id, 'entity_id', issues.items);
      issues.throwIfAny();
      if (expected === undefined || id === undefined) throw new ApiError('invalid_request');
      const dryRun = query.dry_run === true;
      const outcome = await inTransaction(
        deps,
        (trx) =>
          purgeEntity(
            trx,
            {
              now: deps.clock(),
              principalId: who.principalId,
              expected,
              dryRun,
              graceSeconds: deps.mediaGraceSeconds ?? DEFAULT_MEDIA_GRACE_SECONDS,
            },
            id,
          ),
        () => dryRun,
      );
      void reply.header('cache-control', 'no-store');
      return reply.send(outcome.body);
    },
  );
}
