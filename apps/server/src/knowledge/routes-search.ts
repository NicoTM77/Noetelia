import type { FastifyRequest } from 'fastify';

import type { App } from '../app.ts';
import type { Language } from '../db/database.ts';
import { idempotencyKeyOf } from '../http/idempotency.ts';
import { ApiError } from '../http/problem.ts';
import { parseQueryInto } from '../http/query.ts';
import { Issues } from '../http/validate.ts';
import { knowledgeGuard } from './guard.ts';
import type { KnowledgeRouteDeps } from './routes.ts';
import { checkQueryText, parseSearchQuery, type ParsedQuery } from './search-query.ts';
import { search, SEARCH_ENTITY_TYPES, type SearchEntityType } from './search.ts';

/**
 * REST route `search.query` (`GET /api/v1/search`, docs/API_SPECIFICATION.md §14.3): the handler
 * translates the query string and the response headers; the search itself is the application
 * service in `search.ts` (D-043, CON-009). The guard (authentication, principal type, scope)
 * answers before the query string is looked at. Learning-derived filters, and with them the R4
 * conditional scope, are added by a compatible change when the learning milestone ships.
 */

const API = '/api/v1';
const DEFAULT_PAGE_SIZE = 50;

function caller(request: FastifyRequest) {
  if (request.caller === null) throw new ApiError('unauthenticated');
  return request.caller;
}

export function registerSearchRoutes(app: App, deps: KnowledgeRouteDeps): void {
  app.get(
    `${API}/search`,
    { onRequest: knowledgeGuard(deps, 'search.query') },
    async (request, reply) => {
      const issues = new Issues();
      const query = parseQueryInto(
        request.url,
        {
          limit: { kind: 'integer', min: 1, max: 200 },
          cursor: { kind: 'string', maxLength: 1024, pattern: /^[A-Za-z0-9_-]+$/u },
          // The contract bounds `q` to 500 characters; the code points are counted by the parser
          // of the query, so the bound here only keeps an absurd value out of it.
          q: { kind: 'string', maxLength: 4000 },
          match: { kind: 'enum', values: ['text', 'title_prefix'] },
          folder_id: { kind: 'uuid' },
          descendants: { kind: 'boolean' },
          home_only: { kind: 'boolean' },
          tag_id: { kind: 'uuid_list', maxItems: 50 },
          entity_type: { kind: 'enum_list', values: SEARCH_ENTITY_TYPES, maxItems: 50 },
          language: { kind: 'enum', values: ['de', 'en'] },
        },
        issues,
      );
      issues.items.push(...idempotencyKeyOf(request.headers['idempotency-key'], false).items);

      const match = (query.match ?? 'text') as 'text' | 'title_prefix';
      const raw = query.q;
      const queryIssue = issues.items.some((item) => item.path === '/q');
      let parsed: ParsedQuery | undefined;
      if (raw === undefined) {
        if (!queryIssue) issues.add('query', '/q', 'required', 'A query is required.');
      } else if (!queryIssue) {
        // `title_prefix` takes the text as typed: its operators are plain text, only the bounds apply.
        const outcome = match === 'text' ? parseSearchQuery(raw) : checkQueryText(raw);
        if (outcome?.problem !== undefined) {
          issues.add('query', '/q', outcome.problem, outcome.message);
        } else if (outcome !== undefined) {
          parsed = outcome;
        }
      }
      issues.throwIfAny();
      if (raw === undefined) throw new ApiError('invalid_request');

      const page = await search(deps.db, {
        limit: query.limit ?? DEFAULT_PAGE_SIZE,
        cursor: query.cursor,
        key: deps.cursorKey,
        principalId: caller(request).principalId,
        query: parsed,
        rawQuery: raw,
        match,
        folderId: query.folder_id,
        descendants: query.descendants ?? true,
        homeOnly: query.home_only ?? false,
        tagIds: query.tag_id ?? [],
        entityTypes: (query.entity_type ?? []) as SearchEntityType[],
        language: query.language as Language | undefined,
      });
      void reply.header('cache-control', 'private, no-cache');
      return reply.send(page);
    },
  );
}
