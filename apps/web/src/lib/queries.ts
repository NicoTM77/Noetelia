// TanStack Query bindings of the read operations. Nothing is retried automatically (UN-X-04,
// UN-X-09): a failed read shows its banner with one user-initiated "Try again". While a list
// refetches, `placeholderData` keeps the previous content on screen so the UI never blanks.
import {
  QueryClient,
  keepPreviousData,
  useInfiniteQuery,
  useQuery,
  type InfiniteData,
} from '@tanstack/react-query';

import { getJson, request, setCsrfToken, type QueryValue } from './api.ts';
import type {
  Article,
  ArticleSummary,
  ChangeItem,
  Folder,
  Page,
  Revision,
  RevisionSummary,
  SearchPage,
  Section,
  SessionState,
  Source,
  SourceSummary,
  SourceUsage,
  Tag,
  TrashItem,
} from './types.ts';

export function createQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: { retry: false, refetchOnWindowFocus: false, staleTime: 15_000 },
      mutations: { retry: false },
    },
  });
}

export const keys = {
  session: ['session'] as const,
  folders: ['folders'] as const,
  tags: ['tags'] as const,
  articles: (filters: object) => ['articles', filters] as const,
  article: (id: string) => ['article', id] as const,
  articleDocument: (id: string) => ['article', id, 'document'] as const,
  search: (filters: object) => ['search', filters] as const,
  revisions: (entityType: string, entityId: string) => ['revisions', entityType, entityId] as const,
  revision: (id: string) => ['revision', id] as const,
  sources: (filters: object) => ['sources', filters] as const,
  source: (id: string) => ['source', id] as const,
  sourceUsages: (id: string) => ['source', id, 'usages'] as const,
  section: (id: string) => ['section', id] as const,
  changes: (filters: object) => ['changes', filters] as const,
  trash: ['trash'] as const,
};

/** Reads every page of a small, bounded collection (folders, tags). */
async function readAll<T>(path: string, query: Record<string, QueryValue>): Promise<T[]> {
  const items: T[] = [];
  let cursor: string | undefined;
  for (let guard = 0; guard < 20; guard += 1) {
    const page = await getJson<Page<T>>(path, { query: { ...query, limit: 200, cursor } });
    items.push(...page.items);
    if (page.next_cursor === null) break;
    cursor = page.next_cursor;
  }
  return items;
}

/** Reads the session and its CSRF token; used again after the user signed in anew. */
export async function refreshSession(): Promise<SessionState> {
  const state = await getJson<SessionState>('/auth/session');
  setCsrfToken(state.csrf_token);
  return state;
}

export const sessionOptions = {
  queryKey: keys.session,
  staleTime: Infinity,
  queryFn: refreshSession,
};

export function useSession() {
  return useQuery(sessionOptions);
}

/**
 * Whether Purge (`trash.purge`: `admin`, interactive session only; API_SPECIFICATION.md §4.2 R3, R5)
 * may be offered. Unlike `canTrash`, this is deny-by-default: only a session that `/auth/session`
 * has actually loaded (a CSRF token and a user) can qualify, so a missing, still-loading or failed
 * session never offers it. The real answer carries no principal, and that is the owner's own
 * interactive session, which holds every scope (R3); an explicit principal must be a session with
 * `admin`. The server decides in any case; a refusal is shown, never hidden.
 */
export function canPurge(session: SessionState | undefined): boolean {
  if (session === undefined) return false;
  if (typeof session.csrf_token !== 'string' || session.csrf_token === '') return false;
  // the answer is untyped JSON at runtime: a body without `user` is not a loaded session
  const user = session.user as SessionState['user'] | undefined;
  if (typeof user?.id !== 'string' || user.id === '') return false;
  const principal = session.principal;
  if (principal === undefined) return true;
  return principal.type === 'session' && principal.scopes.includes('admin');
}

/**
 * Whether Move to Trash may be offered (`article.delete`: an interactive session with
 * `knowledge:delete`). The interactive session holds every scope (API_SPECIFICATION.md §4.2 R3), and
 * the real `/auth/session` answer carries no principal, so an absent principal is the owner's own
 * session. The server decides in any case; a refusal is shown, never hidden.
 */
export function canTrash(session: SessionState | undefined): boolean {
  const principal = session?.principal;
  if (principal === undefined) return true;
  return principal.type === 'session' && principal.scopes.includes('knowledge:delete');
}

export function useFolders() {
  return useQuery({ queryKey: keys.folders, queryFn: () => readAll<Folder>('/folders', {}) });
}

export function useTags() {
  return useQuery({ queryKey: keys.tags, queryFn: () => readAll<Tag>('/tags', { sort: 'name' }) });
}

function infinite<T>(
  key: readonly unknown[],
  path: string,
  query: Record<string, QueryValue>,
  enabled = true,
) {
  return {
    queryKey: key,
    enabled,
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam }: { pageParam: string | undefined }) =>
      getJson<Page<T> & { suggestions?: SearchPage['suggestions'] }>(path, {
        query: { ...query, limit: 50, cursor: pageParam },
      }),
    getNextPageParam: (last: Page<T>) => last.next_cursor ?? undefined,
    placeholderData: keepPreviousData,
  };
}

export interface ArticleFilters {
  folder?: string | undefined;
  descendants: boolean;
  tags: readonly string[];
  sort: '-updated_at' | 'title';
}

export function useArticleList(filters: ArticleFilters) {
  return useInfiniteQuery(
    infinite<ArticleSummary>(keys.articles(filters), '/articles', {
      folder_id: filters.folder,
      descendants: filters.folder === undefined ? undefined : filters.descendants,
      tag_id: filters.tags,
      sort: filters.sort,
    }),
  );
}

/** An empty `id` means "no such item here" (a screen that serves several kinds): nothing is read. */
export function useArticle(id: string) {
  return useQuery({
    queryKey: keys.article(id),
    enabled: id !== '',
    queryFn: () => request<Article>(`/articles/${id}`),
  });
}

/**
 * One shape per cache key: `['section', id]` always holds the whole response (`{data, revision}`),
 * whichever screen filled it. Screens that share the key must share these options, otherwise a
 * warm cache from one screen crashes the other (Recent changes -> a section's history).
 */
export function sectionOptions(id: string) {
  return {
    queryKey: keys.section(id),
    queryFn: () => request<Section>(`/sections/${id}`),
  };
}

/** An empty `id` reads nothing (a screen that serves several kinds of subject). */
export function useSection(id: string) {
  return useQuery({ ...sectionOptions(id), enabled: id !== '' });
}

export function useArticleDocument(id: string) {
  return useQuery({
    queryKey: keys.articleDocument(id),
    gcTime: 0,
    staleTime: 0,
    queryFn: () => request<Article>(`/articles/${id}`, { query: { include: ['document'] } }),
  });
}

export interface SearchFilters {
  q: string;
  folder?: string | undefined;
  type?: string | undefined;
}

export function useSearch(filters: SearchFilters) {
  return useInfiniteQuery(
    infinite<SearchPage['items'][number]>(
      keys.search(filters),
      '/search',
      {
        q: filters.q,
        folder_id: filters.folder,
        entity_type: filters.type === undefined ? undefined : [filters.type],
      },
      filters.q.trim() !== '',
    ),
  );
}

export interface RevisionFilters {
  changeClass?: string | undefined;
}

export type RevisedEntity = 'article' | 'section' | 'source';

export function useRevisions(entityId: string, entityType: RevisedEntity = 'article') {
  return useInfiniteQuery(
    infinite<RevisionSummary>(keys.revisions(entityType, entityId), '/revisions', {
      entity_type: entityType,
      entity_id: entityId,
    }),
  );
}

export interface SourceFilters {
  q?: string | undefined;
  type?: string | undefined;
}

export function useSources(filters: SourceFilters) {
  return useInfiniteQuery(
    infinite<SourceSummary>(keys.sources(filters), '/sources', {
      q: filters.q === undefined || filters.q.trim() === '' ? undefined : filters.q.trim(),
      type: filters.type,
    }),
  );
}

export function useSource(id: string) {
  return useQuery({
    queryKey: keys.source(id),
    enabled: id !== '',
    queryFn: () => request<Source>(`/sources/${id}`),
  });
}

/**
 * Where the source is cited: the pages of `source.usages` (G-5), one row per live section of the
 * current saved content. Always revalidated on mount, so a citation that was removed in the
 * editor is gone when the source is opened again.
 */
export function useSourceUsages(id: string) {
  return useInfiniteQuery({
    queryKey: keys.sourceUsages(id),
    staleTime: 0,
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam, signal }) =>
      getJson<Page<SourceUsage>>(`/sources/${encodeURIComponent(id)}/usages`, {
        query: { limit: 50, cursor: pageParam },
        signal,
      }),
    getNextPageParam: (last: Page<SourceUsage>) => last.next_cursor ?? undefined,
  });
}

export function useRevision(id: string | undefined) {
  return useQuery({
    queryKey: keys.revision(id ?? ''),
    enabled: id !== undefined,
    queryFn: () => getJson<Revision>(`/revisions/${id ?? ''}`),
  });
}

export interface ChangeFilters {
  principal?: 'session' | 'agent' | undefined;
  changeClass?: string | undefined;
  from?: string | undefined;
  entityType?: string | undefined;
}

export function useChanges(filters: ChangeFilters) {
  return useInfiniteQuery(
    infinite<ChangeItem>(keys.changes(filters), '/changes', {
      principal_type: filters.principal,
      change_class: filters.changeClass === undefined ? undefined : [filters.changeClass],
      entity_type: filters.entityType === undefined ? undefined : [filters.entityType],
      from: filters.from,
    }),
  );
}

export function useTrash() {
  return useInfiniteQuery(infinite<TrashItem>(keys.trash, '/trash', {}));
}

export function flatten<T>(data: InfiniteData<Page<T>> | undefined): T[] {
  return data?.pages.flatMap((page) => page.items) ?? [];
}
