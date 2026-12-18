// A small stateful stand-in for the v0.2.0 REST contract, installed with `page.route`. The pages,
// the CSP, the bundle and the browser are real; only the server answers from memory so that every
// state (412, upload timeout, missing media, purge) can be provoked deterministically. Response
// shapes follow spec/openapi/v1.yaml (the UI types in src/lib/types.ts are checked against them).
import { parse } from '@noetelia/content';
import type { Page, Route } from '@playwright/test';

import type {
  Article,
  ArticleSummary,
  Folder,
  PurgeImpact,
  RevisionSummary,
  SearchHit,
  SessionState,
  TrashItem,
} from '../src/lib/types.ts';

export const IDS = {
  folder: '0198a000-0000-7000-8000-000000000f01',
  tag: '0198a000-0000-7000-8000-000000007a01',
  article: '0198a000-0000-7000-8000-0000000000a1',
  second: '0198a000-0000-7000-8000-0000000000a2',
  secIntro: '0198a000-0000-7000-8000-000000005e01',
  secRetrieval: '0198a000-0000-7000-8000-000000005e02',
  source: '0198a000-0000-7000-8000-000000005a01',
  media: '0198a000-0000-7000-8000-0000000000e1',
  missingMedia: '0198a000-0000-7000-8000-0000000000e2',
  uploaded: '0198a000-0000-7000-8000-0000000000e3',
  claim: '0198a000-0000-7000-8000-0000000000c1',
  cite: '0198a000-0000-7000-8000-0000000000c2',
  trashed: '0198a000-0000-7000-8000-0000000000d1',
  rev1: '0198a000-0000-7000-8000-0000000000f1',
  rev2: '0198a000-0000-7000-8000-0000000000f2',
} as const;

export const SOURCE_TEXT = [
  'Spaced practice beats massed practice.',
  '',
  '# Spacing effect',
  '',
  `Distributed study improves retention. :claim[Reviews spaced over days beat one long session.]{id=${IDS.claim}} :cite{id=${IDS.cite} kind=paraphrase src="noetelia:source/${IDS.source}"}`,
  '',
  '$$ R = e^{-t/S} $$',
  '',
  `::image{media=${IDS.media} alt="Forgetting curve with and without review"}`,
  '',
  `::image{media=${IDS.missingMedia} alt="Retrieval schedule"}`,
  '',
  '# Retrieval practice',
  '',
  'Testing yourself is a learning event, not only a measurement.',
  '',
  '```ts',
  'const next = interval * ease;',
  '```',
].join('\n');

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGOo6l7xHwAF3QKtT48UtgAAAABJRU5ErkJggg==',
  'base64',
);

const NOW = '2026-12-13T10:00:00Z';
const PRINCIPAL = { id: 'p1', type: 'session' as const, display_name: 'Nico' };

interface Options {
  /** Scopes of the signed-in principal. Purge needs `admin`. */
  readonly scopes?: readonly string[];
  /** The document revision token the server currently holds. Change it to provoke a 412. */
  readonly revision?: string;
}

export interface MockApi {
  readonly calls: {
    method: string;
    path: string;
    search: string;
    headers: Record<string, string>;
    body: string | null;
  }[];
  readonly state: {
    revision: string;
    source: string;
    trash: TrashItem[];
    uploadFailures: ('timeout' | 'expired')[];
    /** `POST /media` is continued to the test server instead of being answered by the stand-in. */
    uploadOverNetwork: boolean;
    /** Every request answers `401 unauthenticated` until `signIn()` (a lost session). */
    sessionLost: boolean;
    /** The article was moved to Trash (`article.delete`); it is listed there until restored. */
    articleTrashed: boolean;
    /** What the article's delete reports as depending on it; any makes the dry run demand a token. */
    deleteDependents: { entity_type: string; kind: string; count: number }[];
    /** The next real `article.delete` answers this problem instead of trashing the article. */
    deleteFailure: 'stale' | 'forbidden' | 'gone' | null;
  };
  count(method: string, path: RegExp | string): number;
  /** The user signed in again (elsewhere): the session is back, with a new CSRF token. */
  signIn(): void;
}

function problem(status: number, code: string, extra: Record<string, unknown> = {}) {
  return {
    status,
    contentType: 'application/problem+json',
    body: JSON.stringify({
      status,
      code,
      title: code,
      retryable: false,
      request_id: 'req-e2e',
      ...extra,
    }),
  };
}

function ok(body: unknown, headers: Record<string, string> = {}) {
  return {
    status: 200,
    contentType: 'application/json',
    headers,
    body: JSON.stringify(body),
  };
}

function ast(source: string, profile: 'body' | 'summary' = 'body') {
  const result = parse(source, { profile });
  if (!result.ok) throw new Error(`fixture does not parse: ${JSON.stringify(result.errors)}`);
  return result.ast;
}

function coverage() {
  return { eligible: 1, cited: 1, uncited: 0, state: 'complete' };
}

function sections(): Article['sections'] {
  return [
    {
      id: IDS.secIntro,
      revision: 's1',
      article_id: IDS.article,
      parent_id: null,
      position: 0,
      depth: 1,
      title: 'Spacing effect',
      summary: null,
      body: {
        source: 'x',
        ast: ast(
          [
            `Distributed study improves retention. :claim[Reviews spaced over days beat one long session.]{id=${IDS.claim}} :cite{id=${IDS.cite} kind=paraphrase src="noetelia:source/${IDS.source}"}`,
            '',
            '$$ R = e^{-t/S} $$',
            '',
            `::image{media=${IDS.media} alt="Forgetting curve with and without review"}`,
            '',
            `::image{media=${IDS.missingMedia} alt="Retrieval schedule"}`,
          ].join('\n'),
        ),
      },
      language: null,
      coverage: coverage(),
    },
    {
      id: IDS.secRetrieval,
      revision: 's2',
      article_id: IDS.article,
      parent_id: null,
      position: 1,
      depth: 1,
      title: 'Retrieval practice',
      summary: null,
      body: {
        source: 'y',
        ast: ast(
          'Testing yourself is a learning event, not only a measurement.\n\n```ts\nconst next = interval * ease;\n```',
        ),
      },
      language: null,
      coverage: coverage(),
    },
  ];
}

const FOLDER: Folder = {
  id: IDS.folder,
  revision: 'f1',
  name: 'Learning science',
  parent_id: null,
  path: [{ id: IDS.folder, name: 'Learning science' }],
  child_count: 0,
  article_count: 2,
  article_count_with_descendants: 2,
};

function summary(id: string, title: string): ArticleSummary {
  return {
    id,
    revision: 'a1',
    title,
    description: 'How timing and testing shape memory.',
    language: 'en',
    home_folder: { id: IDS.folder, name: FOLDER.name, path: FOLDER.path },
    tags: [{ id: IDS.tag, name: 'memory' }],
    created_at: '2026-12-01T09:00:00Z',
    updated_at: NOW,
  };
}

function revisionSummary(id: string, number: number, reason: string | null): RevisionSummary {
  return {
    id,
    entity_type: 'article',
    entity_id: IDS.article,
    number,
    created_at: number === 2 ? NOW : '2026-12-02T09:00:00Z',
    principal: PRINCIPAL,
    change_class: number === 2 ? 'refined' : 'editorial',
    reason,
    restores: null,
    changed: ['body'],
  };
}

function article(state: MockApi['state'], withDocument: boolean): Article {
  return {
    ...summary(IDS.article, 'Spaced repetition'),
    revision: state.revision,
    cross_listing_folder_ids: [],
    tldr: {
      source: 'Spaced practice beats massed practice.',
      ast: ast('Spaced practice beats massed practice.', 'summary'),
    },
    sections: sections(),
    coverage: coverage(),
    latest_revision: revisionSummary(IDS.rev2, 2, 'Added retrieval practice'),
    included: {
      link_targets: [],
      sources: [
        {
          id: IDS.source,
          title: 'Distributed practice in verbal recall tasks',
          authors: ['Cepeda, N.', 'Pashler, H.'],
          year: 2006,
          url: 'https://example.org/cepeda-2006',
          type: 'article-journal',
        },
      ],
      media: [{ id: IDS.media, media_type: 'image/png', kind: 'raster', width: 640, height: 360 }],
    },
    ...(withDocument
      ? {
          document: {
            source: state.source,
            dialect_version: '1',
            headings: [
              { index: 0, section_id: IDS.secIntro, level: 1, line: 3 },
              { index: 1, section_id: IDS.secRetrieval, level: 1, line: 13 },
            ],
          },
        }
      : {}),
  };
}

export async function mockApi(page: Page, options: Options = {}): Promise<MockApi> {
  const api: MockApi = {
    calls: [],
    state: {
      revision: options.revision ?? 'rev-1',
      source: SOURCE_TEXT,
      trash: [
        {
          entity_type: 'article',
          id: IDS.trashed,
          revision: 't1',
          label: 'Interleaving',
          deleted_at: '2026-12-12T08:00:00Z',
          deleted_by: PRINCIPAL,
          reason: null,
          parent: null,
          restorable: true,
        },
      ],
      uploadFailures: [],
      uploadOverNetwork: false,
      sessionLost: false,
      articleTrashed: false,
      deleteDependents: [],
      deleteFailure: null,
    },
    signIn: () => {
      api.state.sessionLost = false;
      session.csrf_token = 'csrf-e2e-2';
    },
    count: (method, path) =>
      api.calls.filter(
        (c) =>
          c.method === method && (typeof path === 'string' ? c.path === path : path.test(c.path)),
      ).length,
  };
  const session: SessionState = {
    csrf_token: 'csrf-e2e',
    user: { id: 'u1', username: 'nico' },
    principal: {
      type: 'session',
      display_name: 'Nico',
      scopes: [
        ...(options.scopes ?? ['knowledge:read', 'knowledge:write', 'knowledge:delete', 'admin']),
      ],
    },
  };

  await page.route('**/api/v1/**', async (route: Route) => {
    const request = route.request();
    const url = new URL(request.url());
    const path = url.pathname.replace('/api/v1', '');
    const method = request.method();
    api.calls.push({
      method,
      path,
      search: url.search,
      headers: request.headers(),
      body: request.postData(),
    });
    const send = (response: Parameters<Route['fulfill']>[0]) => route.fulfill(response);
    if (api.state.sessionLost) return send(problem(401, 'unauthenticated'));
    // The upload goes over the real connection to the test server (see upload-network.spec.ts):
    // only then does the browser fire its own XHR upload events.
    if (api.state.uploadOverNetwork && method === 'POST' && path === '/media')
      return route.continue();

    if (method === 'GET') {
      if (path === '/auth/session') return send(ok(session));
      if (path === '/folders') return send(ok({ items: [FOLDER], next_cursor: null }));
      if (path === '/tags')
        return send(
          ok({
            items: [{ id: IDS.tag, name: 'memory', aliases: [], article_count: 2 }],
            next_cursor: null,
          }),
        );
      if (path === '/articles')
        return send(
          ok({
            items: [
              ...(api.state.articleTrashed ? [] : [summary(IDS.article, 'Spaced repetition')]),
              summary(IDS.second, 'Interleaving'),
            ],
            next_cursor: null,
          }),
        );
      if (path === `/articles/${IDS.article}`) {
        if (api.state.articleTrashed) return send(problem(404, 'not_found'));
        const withDocument = url.searchParams.getAll('include').includes('document');
        return send(ok(article(api.state, withDocument), { ETag: `"${api.state.revision}"` }));
      }
      if (path === '/relationships') return send(ok({ items: [], next_cursor: null }));
      if (path === '/revisions')
        return send(
          ok({
            items: [
              revisionSummary(IDS.rev2, 2, 'Added retrieval practice'),
              revisionSummary(IDS.rev1, 1, null),
            ],
            next_cursor: null,
          }),
        );
      if (path === `/revisions/${IDS.rev2}` || path === `/revisions/${IDS.rev1}`) {
        const later = path.endsWith(IDS.rev2);
        return send(
          ok({
            ...revisionSummary(later ? IDS.rev2 : IDS.rev1, later ? 2 : 1, null),
            snapshot: {
              entity_type: 'article',
              tldr: { source: 'Spaced practice beats massed practice.' },
              sections: [
                {
                  section_id: IDS.secIntro,
                  snapshot: {
                    parent_id: null,
                    position: 0,
                    title: 'Spacing effect',
                    body: { source: 'Distributed study improves retention.' },
                  },
                },
                ...(later
                  ? [
                      {
                        section_id: IDS.secRetrieval,
                        snapshot: {
                          parent_id: null,
                          position: 1,
                          title: 'Retrieval practice',
                          body: { source: 'Testing yourself is a learning event.' },
                        },
                      },
                    ]
                  : []),
              ],
            },
          }),
        );
      }
      if (path === '/changes') return send(ok({ items: [], next_cursor: null }));
      if (path === '/trash') return send(ok({ items: api.state.trash, next_cursor: null }));
      if (path === '/search') {
        const q = url.searchParams.get('q') ?? '';
        const hit: SearchHit = {
          entity_type: 'article',
          id: IDS.article,
          title: 'Spaced repetition',
          matched_field: 'title',
          language: 'en',
          snippet: {
            text: 'Distributed study improves retention.',
            highlights: [{ start: 0, end: 11 }],
          },
          article: null,
          section: null,
          path: FOLDER.path,
          tags: [],
        };
        return send(
          ok({ items: q === 'nothing' ? [] : [hit], next_cursor: null, suggestions: [] }),
        );
      }
      if (path === '/sources') return send(ok({ items: [], next_cursor: null }));
      if (path.startsWith('/media/')) {
        if (path.endsWith(IDS.media))
          return send({ status: 200, contentType: 'image/png', body: PNG });
        return send(problem(404, 'not_found'));
      }
    }

    if (method === 'PATCH' && path === `/articles/${IDS.article}`) {
      const dry = url.searchParams.get('dry_run') === 'true';
      const match = request.headers()['if-match'];
      if (match !== `"${api.state.revision}"`) {
        return send(
          problem(412, 'stale_revision', {
            current: { id: IDS.article, revision: api.state.revision },
          }),
        );
      }
      const body = JSON.parse(request.postData() ?? '{}') as { document?: { source: string } };
      if (dry) {
        return send(
          ok({
            dry_run: true,
            valid: true,
            warnings: [],
            dependents: [],
            confirmation_required: false,
            confirmation_token: 'tok',
            expires_at: '2026-12-13T11:00:00Z',
          }),
        );
      }
      api.state.source = body.document?.source ?? api.state.source;
      api.state.revision = `${api.state.revision}+`;
      return send(
        ok(
          {
            ...article(api.state, true),
            save: {
              revision_id: IDS.rev2,
              revision_number: 3,
              warnings: [],
              headings: [
                { index: 0, section_id: IDS.secIntro, level: 1, line: 3 },
                { index: 1, section_id: IDS.secRetrieval, level: 1, line: 13 },
              ],
            },
          },
          { ETag: `"${api.state.revision}"` },
        ),
      );
    }

    if (method === 'DELETE' && path === `/articles/${IDS.article}`) {
      const dry = url.searchParams.get('dry_run') === 'true';
      const headers = request.headers();
      if (api.state.articleTrashed) return send(problem(404, 'not_found'));
      if (headers['if-match'] !== `"${api.state.revision}"`)
        return send(
          problem(412, 'stale_revision', {
            current: { id: IDS.article, revision: api.state.revision },
          }),
        );
      const needsToken = api.state.deleteDependents.length > 0;
      if (dry) {
        return send(
          ok({
            dry_run: true,
            valid: true,
            warnings: [],
            dependents: api.state.deleteDependents,
            confirmation_required: needsToken,
            confirmation_token: 'tok-delete',
            expires_at: '2026-12-13T11:00:00Z',
          }),
        );
      }
      const failure = api.state.deleteFailure;
      api.state.deleteFailure = null;
      if (failure === 'stale') return send(problem(412, 'stale_revision'));
      if (failure === 'forbidden') return send(problem(403, 'principal_not_permitted'));
      if (failure === 'gone') return send(problem(404, 'not_found'));
      if (needsToken && headers['x-confirmation-token'] !== 'tok-delete') {
        return send(
          problem(409, 'state_conflict', {
            errors: [
              {
                location: 'header',
                path: '/X-Confirmation-Token',
                code: 'dependents_require_confirmation',
                message: 'The article has dependents.',
              },
            ],
          }),
        );
      }
      const entry: TrashItem = {
        entity_type: 'article',
        id: IDS.article,
        revision: 'tr-article',
        label: 'Spaced repetition',
        deleted_at: '2026-12-18T09:00:00Z',
        deleted_by: PRINCIPAL,
        reason:
          headers['x-delete-reason'] === undefined
            ? null
            : decodeURIComponent(headers['x-delete-reason']),
        parent: null,
        restorable: true,
      };
      api.state.articleTrashed = true;
      api.state.trash = [entry, ...api.state.trash];
      return send(ok(entry));
    }
    if (method === 'POST' && path === `/trash/${IDS.article}/restore`) {
      if (request.headers()['if-match'] !== '"tr-article"')
        return send(problem(412, 'stale_revision'));
      api.state.articleTrashed = false;
      api.state.trash = api.state.trash.filter((item) => item.id !== IDS.article);
      return send(ok(article(api.state, false)));
    }

    if (method === 'POST' && path === '/media') {
      const failure = api.state.uploadFailures.shift();
      if (failure === 'timeout') return send(problem(408, 'upload_timeout', { retryable: true }));
      if (failure === 'expired') return send(problem(409, 'upload_expired', { retryable: true }));
      return send({
        status: 201,
        contentType: 'application/json',
        body: JSON.stringify({
          id: IDS.uploaded,
          media_type: 'image/png',
          kind: 'raster',
          width: 1,
          height: 1,
        }),
      });
    }

    if (method === 'DELETE' && path === `/trash/${IDS.trashed}`) {
      if (request.headers()['if-match'] !== '"t1"') return send(problem(412, 'stale_revision'));
      if (url.searchParams.get('dry_run') === 'true') {
        const impact: PurgeImpact = {
          dry_run: true,
          entity: {
            entity_type: 'article',
            id: IDS.trashed,
            title: 'Interleaving',
            state: 'trashed',
          },
          counts: {
            revisions: 3,
            relationships: 1,
            sections: 2,
            claims: 4,
            media_withdrawn: 1,
            media_retained: 0,
            learning_events: 0,
          },
          media_withdrawal: 'at_confirmation',
          gc_grace_seconds: 86_400,
          earliest_unlink_at: '2026-12-20T00:00:00Z',
        };
        return send(ok(impact));
      }
      api.state.trash = [];
      return send({ status: 204, body: '' });
    }
    if (method === 'POST' && path === `/trash/${IDS.trashed}/restore`) {
      api.state.trash = [];
      return send(ok({}));
    }

    return send(problem(500, 'unmocked', { detail: `${method} ${path}` }));
  });
  return api;
}
