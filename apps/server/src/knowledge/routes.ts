import type { FastifyReply, FastifyRequest } from 'fastify';

import type { App } from '../app.ts';
import { idempotencyKeyOf, requestFingerprint, runIdempotent } from '../http/idempotency.ts';
import { ApiError } from '../http/problem.ts';
import { parseQueryInto } from '../http/query.ts';
import { Issues, parseUuidParam } from '../http/validate.ts';
import type { OperationKey } from './authorize.ts';
import { decorateCaller, knowledgeGuard, type KnowledgeGuardDeps } from './guard.ts';
import { readArticleCreate, readSectionCreate } from './input.ts';
import { registerOrganizationRoutes } from './routes-organization.ts';
import { getArticle, getSection, listArticles, listSections } from './read.ts';
import {
  getClaim,
  getSource,
  listClaims,
  listSources,
  type SourceSort,
} from './read-provenance.ts';
import { listSourceUsages } from './read-usages.ts';
import { registerRevisionRoutes } from './routes-revisions.ts';
import { registerSearchRoutes } from './routes-search.ts';
import { registerTrashRoutes } from './routes-trash.ts';
import { readSourceCreate, SOURCE_TYPES } from './source-input.ts';
import {
  createArticle,
  createSection,
  createSource,
  parseArticleDocument,
  parseSectionTexts,
  type KnowledgeDeps,
} from './service.ts';

/**
 * REST routes of articles, sections, claims and sources under `/api/v1`
 * (docs/API_SPECIFICATION.md §14.2). Operation keys: `article.list`, `article.get`,
 * `article.create`, `section.list`, `section.get`, `section.create`, `claim.list`,
 * `claim.get`, `source.list`, `source.get`, `source.usages`, `source.create` (`spec/openapi/scope-matrix.json`). Handlers only translate: request validation,
 * the use case in `service.ts` and the response headers. Every operation is guarded by
 * `knowledgeGuard` (authentication, CSRF, principal type, scopes) before its body is read.
 */

const API = '/api/v1';
const DEFAULT_PAGE_SIZE = 50;

export interface KnowledgeRouteDeps extends KnowledgeGuardDeps, KnowledgeDeps {
  /** Key that signs the keyset cursors. */
  readonly cursorKey: Buffer;
  /** Key that signs the confirmation tokens of dry runs (§14.3). */
  readonly confirmationKey: Buffer;
  /**
   * `gc_grace_seconds` of the media collection, disclosed by the purge (MEDIA_STORAGE.md §6.3);
   * default 604800 (`spec/openapi/media-policy.json`); `MEDIA_GC_GRACE_SECONDS` configures it.
   */
  readonly mediaGraceSeconds?: number;
}

const quote = (token: string): string => `"${token}"`;

/** Weak comparison of `If-None-Match` with the current tag (RFC 9110 §13.1.2). */
export function etagMatches(header: string | undefined, token: string): boolean {
  if (header === undefined) return false;
  if (header.trim() === '*') return true;
  return header
    .split(',')
    .map((part) => part.trim().replace(/^W\//u, ''))
    .some((tag) => tag === quote(token));
}

function noCache(reply: FastifyReply): void {
  void reply.header('cache-control', 'private, no-cache');
}

function caller(request: FastifyRequest) {
  if (request.caller === null) throw new ApiError('unauthenticated');
  return request.caller;
}

export function registerKnowledgeRoutes(app: App, deps: KnowledgeRouteDeps): void {
  decorateCaller(app);
  const guard = (operation: OperationKey) => knowledgeGuard(deps, operation);

  /** Request validation common to every operation: no `Idempotency-Key` where unsupported. */
  const unsupportedKey = (request: FastifyRequest, issues: Issues): void => {
    issues.items.push(...idempotencyKeyOf(request.headers['idempotency-key'], false).items);
  };

  // article.list — summaries without bodies, keyset-paginated (UN-LIB-04/05).
  app.get(`${API}/articles`, { onRequest: guard('article.list') }, async (request, reply) => {
    const issues = new Issues();
    const query = parseQueryInto(
      request.url,
      {
        limit: { kind: 'integer', min: 1, max: 200 },
        cursor: { kind: 'string', maxLength: 1024, pattern: /^[A-Za-z0-9_-]+$/u },
        folder_id: { kind: 'uuid' },
        descendants: { kind: 'boolean' },
        home_only: { kind: 'boolean' },
        tag_id: { kind: 'uuid_list', maxItems: 50 },
        language: { kind: 'enum', values: ['de', 'en'] },
        sort: { kind: 'enum', values: ['-updated_at', 'updated_at', 'title', '-title'] },
      },
      issues,
    );
    unsupportedKey(request, issues);
    issues.throwIfAny();
    const page = await listArticles(deps.db, {
      limit: query.limit ?? DEFAULT_PAGE_SIZE,
      cursor: query.cursor,
      key: deps.cursorKey,
      principalId: caller(request).principalId,
      folderId: query.folder_id,
      descendants: query.descendants ?? true,
      homeOnly: query.home_only ?? false,
      tagIds: query.tag_id ?? [],
      language: query.language as 'de' | 'en' | undefined,
      sort: (query.sort ?? '-updated_at') as '-updated_at' | 'updated_at' | 'title' | '-title',
    });
    noCache(reply);
    return reply.send(page);
  });

  // article.get — the whole article with its section tree; `include=document` adds the editing view.
  app.get<{ Params: { article_id: string } }>(
    `${API}/articles/:article_id`,
    { onRequest: guard('article.get') },
    async (request, reply) => {
      const issues = new Issues();
      const query = parseQueryInto(
        request.url,
        { include: { kind: 'enum_list', values: ['document'], maxItems: 1 } },
        issues,
      );
      unsupportedKey(request, issues);
      issues.throwIfAny();
      const id = parseUuidParam(request.params.article_id, 'article_id');
      const article = await getArticle(deps.db, id, {
        document: query.include?.includes('document') === true,
      });
      if (article === undefined) throw new ApiError('not_found');
      noCache(reply);
      void reply.header('etag', quote(article.revision));
      if (etagMatches(request.headers['if-none-match'], article.revision)) {
        return reply.code(304).send();
      }
      return reply.send(article);
    },
  );

  // article.create — the first document of an article is optional; headings become sections.
  app.post(`${API}/articles`, { onRequest: guard('article.create') }, async (request, reply) => {
    const who = caller(request);
    const issues = new Issues();
    const input = readArticleCreate(request.body, issues.items);
    const key = idempotencyKeyOf(request.headers['idempotency-key'], true);
    issues.items.push(...key.items);
    parseQueryInto(request.url, {}, issues);
    issues.throwIfAny();
    if (input === undefined) throw new ApiError('invalid_request');
    const prepared =
      input.document === undefined ? undefined : parseArticleDocument(input.document);

    const outcome = await deps.db.transaction().execute(async (trx) => {
      const execute = async () => {
        const created = await createArticle(deps, trx, who.principalId, input, prepared);
        return {
          status: 201,
          body: created.body,
          headers: { Location: created.location, ETag: quote(created.etag) },
        };
      };
      if (key.key === undefined) return { ...(await execute()), replayed: false };
      return runIdempotent(
        trx,
        {
          principalId: who.principalId,
          operation: 'article.create',
          key: key.key,
          fingerprint: requestFingerprint({
            operation: 'article.create',
            pathParams: {},
            query: {},
            body: request.body,
          }),
        },
        deps.clock(),
        execute,
      );
    });
    return sendCreated(reply, outcome);
  });

  // section.list — the sections of one article, depth-first (default order of §14.2).
  app.get<{ Params: { article_id: string } }>(
    `${API}/articles/:article_id/sections`,
    { onRequest: guard('section.list') },
    async (request, reply) => {
      const issues = new Issues();
      const query = parseQueryInto(
        request.url,
        {
          limit: { kind: 'integer', min: 1, max: 200 },
          cursor: { kind: 'string', maxLength: 1024, pattern: /^[A-Za-z0-9_-]+$/u },
        },
        issues,
      );
      unsupportedKey(request, issues);
      issues.throwIfAny();
      const articleId = parseUuidParam(request.params.article_id, 'article_id');
      const page = await listSections(deps.db, articleId, {
        limit: query.limit ?? DEFAULT_PAGE_SIZE,
        cursor: query.cursor,
        key: deps.cursorKey,
        principalId: caller(request).principalId,
      });
      if (page === undefined) throw new ApiError('not_found');
      noCache(reply);
      return reply.send(page);
    },
  );

  // section.get — one section by its stable ID.
  app.get<{ Params: { section_id: string } }>(
    `${API}/sections/:section_id`,
    { onRequest: guard('section.get') },
    async (request, reply) => {
      const issues = new Issues();
      parseQueryInto(request.url, {}, issues);
      unsupportedKey(request, issues);
      issues.throwIfAny();
      const id = parseUuidParam(request.params.section_id, 'section_id');
      const section = await getSection(deps.db, id);
      if (section === undefined) throw new ApiError('not_found');
      noCache(reply);
      void reply.header('etag', quote(section.revision));
      if (etagMatches(request.headers['if-none-match'], section.revision)) {
        return reply.code(304).send();
      }
      return reply.send(section);
    },
  );

  // section.create — adds a section to an existing article; the article revision changes.
  app.post<{ Params: { article_id: string } }>(
    `${API}/articles/:article_id/sections`,
    { onRequest: guard('section.create') },
    async (request, reply) => {
      const who = caller(request);
      const issues = new Issues();
      const input = readSectionCreate(request.body, issues.items);
      const key = idempotencyKeyOf(request.headers['idempotency-key'], true);
      issues.items.push(...key.items);
      parseQueryInto(request.url, {}, issues);
      let articleId: string | undefined;
      try {
        articleId = parseUuidParam(request.params.article_id, 'article_id');
      } catch (error) {
        if (error instanceof ApiError && error.errors !== undefined) {
          issues.items.push(...error.errors);
        } else throw error;
      }
      issues.throwIfAny();
      if (input === undefined || articleId === undefined) throw new ApiError('invalid_request');
      const texts = parseSectionTexts(input);
      const target = articleId;

      const outcome = await deps.db.transaction().execute(async (trx) => {
        const execute = async () => {
          const created = await createSection(deps, trx, who.principalId, target, input, texts);
          return {
            status: 201,
            body: created.body,
            headers: { Location: created.location, ETag: quote(created.etag) },
          };
        };
        if (key.key === undefined) {
          // The target is resolved before anything is written (§8.6 step 8).
          return { ...(await execute()), replayed: false };
        }
        // 404 for a missing article precedes the idempotency lookup (§8.6 steps 8 and 9).
        const exists = await trx
          .selectFrom('article')
          .select('id')
          .where('id', '=', target)
          .where('trashed_at', 'is', null)
          .executeTakeFirst();
        if (exists === undefined) throw new ApiError('not_found');
        return runIdempotent(
          trx,
          {
            principalId: who.principalId,
            operation: 'section.create',
            key: key.key,
            fingerprint: requestFingerprint({
              operation: 'section.create',
              pathParams: { article_id: target },
              query: {},
              body: request.body,
            }),
          },
          deps.clock(),
          execute,
        );
      });
      return sendCreated(reply, outcome);
    },
  );

  // claim.list — claims derived from section bodies (decision G-1: read-only).
  app.get(`${API}/claims`, { onRequest: guard('claim.list') }, async (request, reply) => {
    const issues = new Issues();
    const query = parseQueryInto(
      request.url,
      {
        limit: { kind: 'integer', min: 1, max: 200 },
        cursor: { kind: 'string', maxLength: 1024, pattern: /^[A-Za-z0-9_-]+$/u },
        article_id: { kind: 'uuid' },
        section_id: { kind: 'uuid' },
        source_id: { kind: 'uuid' },
      },
      issues,
    );
    unsupportedKey(request, issues);
    issues.throwIfAny();
    const page = await listClaims(deps.db, {
      limit: query.limit ?? DEFAULT_PAGE_SIZE,
      cursor: query.cursor,
      key: deps.cursorKey,
      principalId: caller(request).principalId,
      articleId: query.article_id,
      sectionId: query.section_id,
      sourceId: query.source_id,
    });
    noCache(reply);
    return reply.send(page);
  });

  // claim.get — one claim with its citations (kind, stance, passage, locators).
  app.get<{ Params: { claim_id: string } }>(
    `${API}/claims/:claim_id`,
    { onRequest: guard('claim.get') },
    async (request, reply) => {
      const issues = new Issues();
      parseQueryInto(request.url, {}, issues);
      unsupportedKey(request, issues);
      issues.throwIfAny();
      const id = parseUuidParam(request.params.claim_id, 'claim_id');
      const claim = await getClaim(deps.db, id);
      if (claim === undefined) throw new ApiError('not_found');
      noCache(reply);
      void reply.header('etag', quote(claim.revision));
      if (etagMatches(request.headers['if-none-match'], claim.revision)) {
        return reply.code(304).send();
      }
      return reply.send(claim);
    },
  );

  // source.list — the global source library, cursor-paginated (UN-EDIT-09).
  app.get(`${API}/sources`, { onRequest: guard('source.list') }, async (request, reply) => {
    const issues = new Issues();
    const query = parseQueryInto(
      request.url,
      {
        limit: { kind: 'integer', min: 1, max: 200 },
        cursor: { kind: 'string', maxLength: 1024, pattern: /^[A-Za-z0-9_-]+$/u },
        q: { kind: 'string', maxLength: 200, pattern: /^[^\p{Cc}]+$/u },
        tag_id: { kind: 'uuid_list', maxItems: 50 },
        type: { kind: 'enum_list', values: SOURCE_TYPES, maxItems: 50 },
        sort: { kind: 'enum', values: ['title', '-title', '-updated_at'] },
      },
      issues,
    );
    unsupportedKey(request, issues);
    issues.throwIfAny();
    const page = await listSources(deps.db, {
      limit: query.limit ?? DEFAULT_PAGE_SIZE,
      cursor: query.cursor,
      key: deps.cursorKey,
      principalId: caller(request).principalId,
      q: query.q,
      tagIds: query.tag_id ?? [],
      types: query.type ?? [],
      sort: (query.sort ?? 'title') as SourceSort,
    });
    noCache(reply);
    return reply.send(page);
  });

  // source.get — one source with its CSL data.
  app.get<{ Params: { source_id: string } }>(
    `${API}/sources/:source_id`,
    { onRequest: guard('source.get') },
    async (request, reply) => {
      const issues = new Issues();
      parseQueryInto(request.url, {}, issues);
      unsupportedKey(request, issues);
      issues.throwIfAny();
      const id = parseUuidParam(request.params.source_id, 'source_id');
      const source = await getSource(deps.db, id);
      if (source === undefined) throw new ApiError('not_found');
      noCache(reply);
      void reply.header('etag', quote(source.revision));
      if (etagMatches(request.headers['if-none-match'], source.revision)) {
        return reply.code(304).send();
      }
      return reply.send(source);
    },
  );

  // source.usages — where a source is cited: one row per live citing section (gap G-5).
  app.get<{ Params: { source_id: string } }>(
    `${API}/sources/:source_id/usages`,
    { onRequest: guard('source.usages') },
    async (request, reply) => {
      const issues = new Issues();
      const query = parseQueryInto(
        request.url,
        {
          limit: { kind: 'integer', min: 1, max: 200 },
          cursor: { kind: 'string', maxLength: 1024, pattern: /^[A-Za-z0-9_-]+$/u },
        },
        issues,
      );
      unsupportedKey(request, issues);
      issues.throwIfAny();
      const id = parseUuidParam(request.params.source_id, 'source_id');
      const page = await listSourceUsages(deps.db, {
        sourceId: id,
        limit: query.limit ?? DEFAULT_PAGE_SIZE,
        cursor: query.cursor,
        key: deps.cursorKey,
        principalId: caller(request).principalId,
      });
      if (page === undefined) throw new ApiError('not_found');
      noCache(reply);
      return reply.send(page);
    },
  );

  // source.create — stores the CSL-JSON supplied; nothing is fetched.
  app.post(`${API}/sources`, { onRequest: guard('source.create') }, async (request, reply) => {
    const who = caller(request);
    const issues = new Issues();
    const input = readSourceCreate(request.body, issues.items);
    const key = idempotencyKeyOf(request.headers['idempotency-key'], true);
    issues.items.push(...key.items);
    parseQueryInto(request.url, {}, issues);
    issues.throwIfAny();
    if (input === undefined) throw new ApiError('invalid_request');

    const outcome = await deps.db.transaction().execute(async (trx) => {
      const execute = async () => {
        const created = await createSource(deps, trx, who.principalId, input);
        return {
          status: 201,
          body: created.body,
          headers: { Location: created.location, ETag: quote(created.etag) },
        };
      };
      if (key.key === undefined) return { ...(await execute()), replayed: false };
      return runIdempotent(
        trx,
        {
          principalId: who.principalId,
          operation: 'source.create',
          key: key.key,
          fingerprint: requestFingerprint({
            operation: 'source.create',
            pathParams: {},
            query: {},
            body: request.body,
          }),
        },
        deps.clock(),
        execute,
      );
    });
    return sendCreated(reply, outcome);
  });

  registerRevisionRoutes(app, deps);
  registerOrganizationRoutes(app, deps);
  registerTrashRoutes(app, deps);
  registerSearchRoutes(app, deps);
}

function sendCreated(
  reply: FastifyReply,
  outcome: {
    status: number;
    body: unknown;
    headers: Readonly<Record<string, string>>;
    replayed: boolean;
  },
): FastifyReply {
  void reply.code(outcome.status).headers(outcome.headers);
  if (outcome.replayed) void reply.header('idempotent-replayed', 'true');
  return reply.send(outcome.body);
}
