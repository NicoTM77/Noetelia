import type { FastifyReply, FastifyRequest } from 'fastify';
import type { Transaction } from 'kysely';

import type { App } from '../app.ts';
import type { ChangeClass, DatabaseSchema, RevisionEntityType } from '../db/database.ts';
import { idempotencyKeyOf, requestFingerprint } from '../http/idempotency.ts';
import { ApiError, type ValidationItem } from '../http/problem.ts';
import { parseQueryInto } from '../http/query.ts';
import { Issues, parseUuidParam } from '../http/validate.ts';
import { parseConfirmationHeader, WriteGate } from './confirmation.ts';
import type { OperationKey } from './authorize.ts';
import { knowledgeGuard } from './guard.ts';
import { parseIfMatch, requireIfMatchHeader } from './preconditions.ts';
import {
  parseSectionPatchTexts,
  revertRevision,
  updateArticle,
  updateSection,
  updateSource,
  type WriteOutcome,
} from './revise.ts';
import { getRevision, listChanges, listRevisions } from './revisions.ts';
import type { KnowledgeRouteDeps } from './routes.ts';
import { parseArticleDocument } from './service.ts';
import {
  readArticleUpdate,
  readRevertRequest,
  readSectionUpdate,
  readSourceUpdate,
} from './update-input.ts';

/**
 * REST routes of the revisioned writes and the revision history under `/api/v1`
 * (docs/API_SPECIFICATION.md §14.2): `article.update`, `section.update`, `source.update`,
 * `revision.list`, `revision.get`, `revision.revert` and `change.list`. Handlers only translate:
 * the order of §8.6 (guard, precondition header, request validation, target, revision, execution),
 * the use cases of `revise.ts` and the response headers.
 */

const API = '/api/v1';
const DEFAULT_PAGE_SIZE = 50;
const TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/u;

const quote = (token: string): string => `"${token}"`;

function caller(request: FastifyRequest) {
  if (request.caller === null) throw new ApiError('unauthenticated');
  return request.caller;
}

function noCache(reply: FastifyReply): void {
  void reply.header('cache-control', 'private, no-cache');
}

/** Runs `execute` in a transaction; a dry run is rolled back after it produced its answer. */
class DryRunRollback extends Error {
  readonly outcome: WriteOutcome;
  constructor(outcome: WriteOutcome) {
    super('dry run');
    this.outcome = outcome;
  }
}

async function inTransaction(
  deps: KnowledgeRouteDeps,
  dryRun: boolean,
  execute: (trx: Transaction<DatabaseSchema>) => Promise<WriteOutcome>,
): Promise<WriteOutcome> {
  try {
    return await deps.db.transaction().execute(async (trx) => {
      const outcome = await execute(trx);
      if (dryRun) throw new DryRunRollback(outcome);
      return outcome;
    });
  } catch (error) {
    if (error instanceof DryRunRollback) return error.outcome;
    throw error;
  }
}

function send(reply: FastifyReply, outcome: WriteOutcome): FastifyReply {
  noCache(reply);
  if (outcome.kind === 'dry_run') return reply.send(outcome.result);
  void reply.header('etag', quote(outcome.etag));
  return reply.send(outcome.body);
}

/** The request members every conditional write shares (§8.6 steps 6 and 7). */
export interface Conditional {
  readonly expected: string;
  readonly token: string | undefined;
  readonly dryRun: boolean;
}

export function readConditional(request: FastifyRequest, issues: Issues): Conditional | undefined {
  requireIfMatchHeader(request);
  const expected = parseIfMatch(request.headers['if-match'], issues.items);
  const token = parseConfirmationHeader(request.headers['x-confirmation-token'], issues.items);
  const query = parseQueryInto(request.url, { dry_run: { kind: 'boolean' } }, issues);
  issues.items.push(...idempotencyKeyOf(request.headers['idempotency-key'], false).items);
  return expected === undefined ? undefined : { expected, token, dryRun: query.dry_run === true };
}

export function pathId(value: string, name: string, items: ValidationItem[]): string | undefined {
  try {
    return parseUuidParam(value, name);
  } catch (error) {
    if (error instanceof ApiError && error.errors !== undefined) {
      items.push(...error.errors);
      return undefined;
    }
    throw error;
  }
}

export function registerRevisionRoutes(app: App, deps: KnowledgeRouteDeps): void {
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

  // article.update — metadata and/or whole-article document save, one transaction.
  app.patch<{ Params: { article_id: string } }>(
    `${API}/articles/:article_id`,
    { onRequest: guard('article.update') },
    async (request, reply) => {
      const who = caller(request);
      const issues = new Issues();
      const conditional = readConditional(request, issues);
      const id = pathId(request.params.article_id, 'article_id', issues.items);
      const input = readArticleUpdate(request.body, issues.items);
      issues.throwIfAny();
      if (conditional === undefined || id === undefined || input === undefined) {
        throw new ApiError('invalid_request');
      }
      const prepared =
        input.document === undefined ? undefined : parseArticleDocument(input.document, 'update');
      const gate = gateOf(request, 'article.update', id, { article_id: id }, conditional);
      const outcome = await inTransaction(deps, gate.dryRun, (trx) =>
        updateArticle(deps, trx, who.principalId, id, conditional.expected, input, prepared, gate),
      );
      return send(reply, outcome);
    },
  );

  // section.update — edit or move a section; conditional on the section token (D-013).
  app.patch<{ Params: { section_id: string } }>(
    `${API}/sections/:section_id`,
    { onRequest: guard('section.update') },
    async (request, reply) => {
      const who = caller(request);
      const issues = new Issues();
      const conditional = readConditional(request, issues);
      const id = pathId(request.params.section_id, 'section_id', issues.items);
      const input = readSectionUpdate(request.body, issues.items);
      issues.throwIfAny();
      if (conditional === undefined || id === undefined || input === undefined) {
        throw new ApiError('invalid_request');
      }
      const texts = parseSectionPatchTexts(input);
      const gate = gateOf(request, 'section.update', id, { section_id: id }, conditional);
      const outcome = await inTransaction(deps, gate.dryRun, (trx) =>
        updateSection(deps, trx, who.principalId, id, conditional.expected, input, texts, gate),
      );
      return send(reply, outcome);
    },
  );

  // source.update — a new source revision; sections keep citing the revision they pinned.
  app.patch<{ Params: { source_id: string } }>(
    `${API}/sources/:source_id`,
    { onRequest: guard('source.update') },
    async (request, reply) => {
      const who = caller(request);
      const issues = new Issues();
      const conditional = readConditional(request, issues);
      const id = pathId(request.params.source_id, 'source_id', issues.items);
      const input = readSourceUpdate(request.body, issues.items);
      issues.throwIfAny();
      if (conditional === undefined || id === undefined || input === undefined) {
        throw new ApiError('invalid_request');
      }
      const gate = gateOf(request, 'source.update', id, { source_id: id }, conditional);
      const outcome = await inTransaction(deps, gate.dryRun, (trx) =>
        updateSource(deps, trx, who.principalId, id, conditional.expected, input, gate),
      );
      return send(reply, outcome);
    },
  );

  // revision.revert — a new restoring revision of the entity, never an overwrite (D-051).
  app.post<{ Params: { revision_id: string } }>(
    `${API}/revisions/:revision_id/revert`,
    { onRequest: guard('revision.revert') },
    async (request, reply) => {
      const who = caller(request);
      const issues = new Issues();
      const conditional = readConditional(request, issues);
      const id = pathId(request.params.revision_id, 'revision_id', issues.items);
      const declaration = readRevertRequest(request.body, issues.items);
      issues.throwIfAny();
      if (conditional === undefined || id === undefined || declaration === undefined) {
        throw new ApiError('invalid_request');
      }
      const gate = gateOf(request, 'revision.revert', id, { revision_id: id }, conditional);
      const outcome = await inTransaction(deps, gate.dryRun, (trx) =>
        revertRevision(deps, trx, who.principalId, id, conditional.expected, declaration, gate),
      );
      return send(reply, outcome);
    },
  );

  // revision.list — the revisions of one article, section or source, newest first.
  app.get(`${API}/revisions`, { onRequest: guard('revision.list') }, async (request, reply) => {
    const issues = new Issues();
    const query = parseQueryInto(
      request.url,
      {
        limit: { kind: 'integer', min: 1, max: 200 },
        cursor: { kind: 'string', maxLength: 1024, pattern: /^[A-Za-z0-9_-]+$/u },
        entity_type: { kind: 'enum', values: ['article', 'section', 'source'] },
        entity_id: { kind: 'uuid' },
      },
      issues,
    );
    issues.items.push(...idempotencyKeyOf(request.headers['idempotency-key'], false).items);
    for (const name of ['entity_type', 'entity_id'] as const) {
      const rawPresent = new URL(request.url, 'http://x').searchParams.has(name);
      if (!rawPresent) issues.add('query', `/${name}`, 'required', 'Missing required parameter.');
    }
    issues.throwIfAny();
    if (query.entity_type === undefined || query.entity_id === undefined) {
      throw new ApiError('invalid_request');
    }
    const page = await listRevisions(deps.db, {
      limit: query.limit ?? DEFAULT_PAGE_SIZE,
      cursor: query.cursor,
      key: deps.cursorKey,
      principalId: caller(request).principalId,
      entityType: query.entity_type as 'article' | 'section' | 'source',
      entityId: query.entity_id,
    });
    if (page === undefined) throw new ApiError('not_found');
    noCache(reply);
    return reply.send(page);
  });

  // revision.get — one revision with its full snapshot.
  app.get<{ Params: { revision_id: string } }>(
    `${API}/revisions/:revision_id`,
    { onRequest: guard('revision.get') },
    async (request, reply) => {
      const issues = new Issues();
      parseQueryInto(request.url, {}, issues);
      issues.items.push(...idempotencyKeyOf(request.headers['idempotency-key'], false).items);
      const id = pathId(request.params.revision_id, 'revision_id', issues.items);
      issues.throwIfAny();
      if (id === undefined) throw new ApiError('invalid_request');
      const revision = await getRevision(deps.db, id);
      if (revision === undefined) throw new ApiError('not_found');
      noCache(reply);
      return reply.send(revision);
    },
  );

  // change.list — recent changes across entities (D-051), by principal type, class, entity, period.
  app.get(`${API}/changes`, { onRequest: guard('change.list') }, async (request, reply) => {
    const issues = new Issues();
    const query = parseQueryInto(
      request.url,
      {
        limit: { kind: 'integer', min: 1, max: 200 },
        cursor: { kind: 'string', maxLength: 1024, pattern: /^[A-Za-z0-9_-]+$/u },
        principal_type: { kind: 'enum', values: ['session', 'agent'] },
        change_class: {
          kind: 'enum_list',
          values: ['editorial', 'refined', 'superseded'],
          maxItems: 50,
        },
        entity_type: { kind: 'enum_list', values: ['article', 'section', 'source'], maxItems: 50 },
        from: { kind: 'string', maxLength: 40, pattern: TIMESTAMP },
        to: { kind: 'string', maxLength: 40, pattern: TIMESTAMP },
      },
      issues,
    );
    issues.items.push(...idempotencyKeyOf(request.headers['idempotency-key'], false).items);
    const from = query.from === undefined ? undefined : new Date(query.from);
    const to = query.to === undefined ? undefined : new Date(query.to);
    if (from !== undefined && Number.isNaN(from.getTime())) {
      issues.add('query', '/from', 'invalid_format', 'Not a valid timestamp.');
    }
    if (to !== undefined && Number.isNaN(to.getTime())) {
      issues.add('query', '/to', 'invalid_format', 'Not a valid timestamp.');
    }
    if (from !== undefined && to !== undefined && to.getTime() <= from.getTime()) {
      issues.add('query', '/to', 'out_of_range', 'The end of the period must be after its start.');
    }
    issues.throwIfAny();
    const page = await listChanges(deps.db, {
      limit: query.limit ?? DEFAULT_PAGE_SIZE,
      cursor: query.cursor,
      key: deps.cursorKey,
      principalId: caller(request).principalId,
      principalType: query.principal_type as 'session' | 'agent' | undefined,
      changeClasses: (query.change_class ?? []) as ChangeClass[],
      entityTypes: (query.entity_type ?? []) as RevisionEntityType[],
      from,
      to,
    });
    noCache(reply);
    return reply.send(page);
  });
}
