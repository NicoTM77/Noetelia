import type { FastifyReply, FastifyRequest } from 'fastify';
import type { Transaction } from 'kysely';

import type { App } from '../app.ts';
import type { DatabaseSchema, RelationshipType } from '../db/database.ts';
import { idempotencyKeyOf, requestFingerprint, runIdempotent } from '../http/idempotency.ts';
import { ApiError, type ValidationItem } from '../http/problem.ts';
import { parseQueryInto } from '../http/query.ts';
import { Issues, parseUuidParam } from '../http/validate.ts';
import type { OperationKey } from './authorize.ts';
import { createFolder, getFolder, listFolders, updateFolder } from './folders.ts';
import { knowledgeGuard } from './guard.ts';
import { normalizeName } from './names.ts';
import {
  readFolderCreate,
  readFolderUpdate,
  readRelationshipCreate,
  readTagCreate,
  readTagUpdate,
} from './organization-input.ts';
import { parseIfMatch, requireIfMatchHeader } from './preconditions.ts';
import {
  createRelationship,
  getRelationship,
  listRelationships,
  RELATIONSHIP_TYPES,
  type Direction,
} from './relationships.ts';
import { etagMatches, type KnowledgeRouteDeps } from './routes.ts';
import { createTag, getTag, listTags, updateTag, type TagSort } from './tags.ts';

/**
 * REST routes of folders, tags and relationships under `/api/v1` (docs/API_SPECIFICATION.md
 * §14.2): `folder.list|get|create|update`, `tag.list|get|create|update` and
 * `relationship.list|get|create`. Their deletes are trash operations (card v0.2-9). Handlers only
 * translate: the order of §8.6 (guard, precondition header, request validation, target,
 * revision, execution), the use cases of `folders.ts`, `tags.ts` and `relationships.ts`, and the
 * response headers.
 */

const API = '/api/v1';
const DEFAULT_PAGE_SIZE = 50;

type Trx = Transaction<DatabaseSchema>;

const quote = (token: string): string => `"${token}"`;

function caller(request: FastifyRequest) {
  if (request.caller === null) throw new ApiError('unauthenticated');
  return request.caller;
}

function noCache(reply: FastifyReply): void {
  void reply.header('cache-control', 'private, no-cache');
}

interface Created {
  readonly body: { readonly revision: string };
  readonly location: string;
}

export function registerOrganizationRoutes(app: App, deps: KnowledgeRouteDeps): void {
  const guard = (operation: OperationKey) => knowledgeGuard(deps, operation);

  /** Request validation common to every operation: no `Idempotency-Key` where unsupported. */
  const unsupportedKey = (request: FastifyRequest, issues: Issues): void => {
    issues.items.push(...idempotencyKeyOf(request.headers['idempotency-key'], false).items);
  };

  const pageQuery = {
    limit: { kind: 'integer', min: 1, max: 200 },
    cursor: { kind: 'string', maxLength: 1024, pattern: /^[A-Za-z0-9_-]+$/u },
  } as const;

  /** A creating `POST` under the idempotency protocol of §9 (the key is optional). */
  async function create(
    request: FastifyRequest,
    reply: FastifyReply,
    operation: string,
    parsed: { key: string | undefined },
    run: (trx: Trx) => Promise<Created>,
  ): Promise<FastifyReply> {
    const who = caller(request);
    const outcome = await deps.db.transaction().execute(async (trx) => {
      const execute = async () => {
        const created = await run(trx);
        return {
          status: 201,
          body: created.body,
          headers: { Location: created.location, ETag: quote(created.body.revision) },
        };
      };
      if (parsed.key === undefined) return { ...(await execute()), replayed: false };
      return runIdempotent(
        trx,
        {
          principalId: who.principalId,
          operation,
          key: parsed.key,
          fingerprint: requestFingerprint({
            operation,
            pathParams: {},
            query: {},
            body: request.body,
          }),
        },
        deps.clock(),
        execute,
      );
    });
    void reply.code(outcome.status).headers(outcome.headers);
    if (outcome.replayed) void reply.header('idempotent-replayed', 'true');
    return reply.send(outcome.body);
  }

  /** The `If-Match` of a conditional write: presence first (428), then syntax with the body (400). */
  function preconditionOf(request: FastifyRequest, issues: ValidationItem[]): string | undefined {
    requireIfMatchHeader(request);
    return parseIfMatch(request.headers['if-match'], issues);
  }

  function readTarget(request: FastifyRequest, name: string, issues: ValidationItem[]) {
    try {
      return parseUuidParam((request.params as Record<string, string>)[name] ?? '', name);
    } catch (error) {
      if (error instanceof ApiError && error.errors !== undefined) {
        issues.push(...error.errors);
        return undefined;
      }
      throw error;
    }
  }

  // ------------------------------------------------------------------------------- folders

  app.get(`${API}/folders`, { onRequest: guard('folder.list') }, async (request, reply) => {
    const issues = new Issues();
    const query = parseQueryInto(
      request.url,
      { ...pageQuery, parent_id: { kind: 'uuid' }, root: { kind: 'boolean' } },
      issues,
    );
    unsupportedKey(request, issues);
    if (query.root === true && query.parent_id !== undefined) {
      issues.add('query', '/root', 'domain_rule', 'root and parent_id exclude each other.');
    }
    issues.throwIfAny();
    const page = await listFolders(deps.db, {
      limit: query.limit ?? DEFAULT_PAGE_SIZE,
      cursor: query.cursor,
      key: deps.cursorKey,
      principalId: caller(request).principalId,
      parentId: query.parent_id,
      root: query.root === true,
    });
    noCache(reply);
    return reply.send(page);
  });

  app.get<{ Params: { folder_id: string } }>(
    `${API}/folders/:folder_id`,
    { onRequest: guard('folder.get') },
    async (request, reply) => {
      const issues = new Issues();
      parseQueryInto(request.url, {}, issues);
      unsupportedKey(request, issues);
      const id = readTarget(request, 'folder_id', issues.items);
      issues.throwIfAny();
      const folder = await getFolder(deps.db, id ?? '');
      if (folder === undefined) throw new ApiError('not_found');
      noCache(reply);
      void reply.header('etag', quote(folder.revision));
      if (etagMatches(request.headers['if-none-match'], folder.revision)) {
        return reply.code(304).send();
      }
      return reply.send(folder);
    },
  );

  app.post(`${API}/folders`, { onRequest: guard('folder.create') }, async (request, reply) => {
    const who = caller(request);
    const issues = new Issues();
    const input = readFolderCreate(request.body, issues.items);
    const key = idempotencyKeyOf(request.headers['idempotency-key'], true);
    issues.items.push(...key.items);
    parseQueryInto(request.url, {}, issues);
    issues.throwIfAny();
    if (input === undefined) throw new ApiError('invalid_request');
    return create(request, reply, 'folder.create', key, async (trx) => {
      const folder = await createFolder(trx, deps.clock(), who.principalId, input);
      return { body: folder, location: `${API}/folders/${folder.id}` };
    });
  });

  app.patch<{ Params: { folder_id: string } }>(
    `${API}/folders/:folder_id`,
    { onRequest: guard('folder.update') },
    async (request, reply) => {
      const who = caller(request);
      const issues = new Issues();
      const expected = preconditionOf(request, issues.items);
      const patch = readFolderUpdate(request.body, issues.items);
      parseQueryInto(request.url, {}, issues);
      unsupportedKey(request, issues);
      const id = readTarget(request, 'folder_id', issues.items);
      issues.throwIfAny();
      if (patch === undefined || id === undefined || expected === undefined) {
        throw new ApiError('invalid_request');
      }
      const folder = await deps.db
        .transaction()
        .execute((trx) => updateFolder(trx, deps.clock(), who.principalId, id, expected, patch));
      noCache(reply);
      void reply.header('etag', quote(folder.revision));
      return reply.send(folder);
    },
  );

  // --------------------------------------------------------------------------------- tags

  app.get(`${API}/tags`, { onRequest: guard('tag.list') }, async (request, reply) => {
    const issues = new Issues();
    const query = parseQueryInto(
      request.url,
      {
        ...pageQuery,
        q: { kind: 'string', maxLength: 64, pattern: /^[^\p{Cc}]+$/u },
        sort: { kind: 'enum', values: ['name', '-article_count'] },
      },
      issues,
    );
    unsupportedKey(request, issues);
    let prefixKey: string | undefined;
    if (query.q !== undefined) {
      const prefix = normalizeName(query.q, 64);
      if (prefix.ok) prefixKey = prefix.key;
      else issues.add('query', '/q', 'invalid_format', 'Has an invalid format.');
    }
    issues.throwIfAny();
    const page = await listTags(deps.db, {
      limit: query.limit ?? DEFAULT_PAGE_SIZE,
      cursor: query.cursor,
      key: deps.cursorKey,
      principalId: caller(request).principalId,
      prefixKey,
      sort: (query.sort ?? 'name') as TagSort,
    });
    noCache(reply);
    return reply.send(page);
  });

  app.get<{ Params: { tag_id: string } }>(
    `${API}/tags/:tag_id`,
    { onRequest: guard('tag.get') },
    async (request, reply) => {
      const issues = new Issues();
      parseQueryInto(request.url, {}, issues);
      unsupportedKey(request, issues);
      const id = readTarget(request, 'tag_id', issues.items);
      issues.throwIfAny();
      const tag = await getTag(deps.db, id ?? '');
      if (tag === undefined) throw new ApiError('not_found');
      noCache(reply);
      void reply.header('etag', quote(tag.revision));
      if (etagMatches(request.headers['if-none-match'], tag.revision)) {
        return reply.code(304).send();
      }
      return reply.send(tag);
    },
  );

  app.post(`${API}/tags`, { onRequest: guard('tag.create') }, async (request, reply) => {
    const who = caller(request);
    const issues = new Issues();
    const input = readTagCreate(request.body, issues.items);
    const key = idempotencyKeyOf(request.headers['idempotency-key'], true);
    issues.items.push(...key.items);
    parseQueryInto(request.url, {}, issues);
    issues.throwIfAny();
    if (input === undefined) throw new ApiError('invalid_request');
    return create(request, reply, 'tag.create', key, async (trx) => {
      const tag = await createTag(trx, deps.clock(), who.principalId, input);
      return { body: tag, location: `${API}/tags/${tag.id}` };
    });
  });

  app.patch<{ Params: { tag_id: string } }>(
    `${API}/tags/:tag_id`,
    { onRequest: guard('tag.update') },
    async (request, reply) => {
      const who = caller(request);
      const issues = new Issues();
      const expected = preconditionOf(request, issues.items);
      const patch = readTagUpdate(request.body, issues.items);
      parseQueryInto(request.url, {}, issues);
      unsupportedKey(request, issues);
      const id = readTarget(request, 'tag_id', issues.items);
      issues.throwIfAny();
      if (patch === undefined || id === undefined || expected === undefined) {
        throw new ApiError('invalid_request');
      }
      const tag = await deps.db
        .transaction()
        .execute((trx) => updateTag(trx, deps.clock(), who.principalId, id, expected, patch));
      noCache(reply);
      void reply.header('etag', quote(tag.revision));
      return reply.send(tag);
    },
  );

  // ------------------------------------------------------------------------ relationships

  app.get(
    `${API}/relationships`,
    { onRequest: guard('relationship.list') },
    async (request, reply) => {
      const issues = new Issues();
      const query = parseQueryInto(
        request.url,
        {
          ...pageQuery,
          entity_id: { kind: 'uuid' },
          direction: { kind: 'enum', values: ['both', 'outgoing', 'incoming'] },
          type: { kind: 'enum_list', values: RELATIONSHIP_TYPES, maxItems: 50 },
        },
        issues,
      );
      unsupportedKey(request, issues);
      const directionGiven = new URL(request.url, 'http://x').searchParams.has('direction');
      if (directionGiven && query.entity_id === undefined && issues.empty) {
        issues.add('query', '/direction', 'domain_rule', 'direction needs entity_id.');
      }
      issues.throwIfAny();
      const page = await listRelationships(deps.db, {
        limit: query.limit ?? DEFAULT_PAGE_SIZE,
        cursor: query.cursor,
        key: deps.cursorKey,
        principalId: caller(request).principalId,
        entityId: query.entity_id,
        direction: (query.direction ?? 'both') as Direction,
        types: (query.type ?? []) as RelationshipType[],
      });
      noCache(reply);
      return reply.send(page);
    },
  );

  app.get<{ Params: { relationship_id: string } }>(
    `${API}/relationships/:relationship_id`,
    { onRequest: guard('relationship.get') },
    async (request, reply) => {
      const issues = new Issues();
      parseQueryInto(request.url, {}, issues);
      unsupportedKey(request, issues);
      const id = readTarget(request, 'relationship_id', issues.items);
      issues.throwIfAny();
      const relationship = await getRelationship(deps.db, id ?? '');
      if (relationship === undefined) throw new ApiError('not_found');
      noCache(reply);
      void reply.header('etag', quote(relationship.revision));
      if (etagMatches(request.headers['if-none-match'], relationship.revision)) {
        return reply.code(304).send();
      }
      return reply.send(relationship);
    },
  );

  app.post(
    `${API}/relationships`,
    { onRequest: guard('relationship.create') },
    async (request, reply) => {
      const who = caller(request);
      const issues = new Issues();
      const input = readRelationshipCreate(request.body, issues.items);
      const key = idempotencyKeyOf(request.headers['idempotency-key'], true);
      issues.items.push(...key.items);
      parseQueryInto(request.url, {}, issues);
      issues.throwIfAny();
      if (input === undefined) throw new ApiError('invalid_request');
      return create(request, reply, 'relationship.create', key, async (trx) => {
        const relationship = await createRelationship(trx, deps.clock(), who.principalId, input);
        return { body: relationship, location: `${API}/relationships/${relationship.id}` };
      });
    },
  );
}
