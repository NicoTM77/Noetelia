// Search (docs/design/knowledge-ui/README.md §4.4). Snippets arrive as plain text with UTF-16
// highlight ranges (UN-SEARCH-02) and are rendered as text with <mark>: no HTML sink.
import { Fragment, useId, useState, type ReactNode, type SyntheticEvent } from 'react';

import { Link, useNavigate } from '../app/nav.tsx';

import { Empty, ErrorBanner, Skeleton, useAnnounce } from '../components/ui.tsx';
import { isApiError } from '../lib/api.ts';
import { pathLabel } from '../lib/format.ts';
import { usePageTitle, useResetOnChange } from '../lib/hooks.ts';
import { flatten, useFolders, useSearch } from '../lib/queries.ts';
import { S } from '../lib/strings.ts';
import type { SearchHit, Snippet } from '../lib/types.ts';

export interface SearchParams {
  q?: string | undefined;
  folder?: string | undefined;
  type?: string | undefined;
}

export function validateSearchParams(search: Record<string, unknown>): SearchParams {
  const text = (key: string): string | undefined => {
    const value = search[key];
    return typeof value === 'string' && value !== '' ? value : undefined;
  };
  return { q: text('q'), folder: text('folder'), type: text('type') };
}

/** Plain-text snippet with <mark> over the UTF-16 ranges `[start, end)`. Ranges are clamped. */
export function renderSnippet(snippet: Snippet): ReactNode {
  const ranges = [...snippet.highlights]
    .filter((r) => r.end > r.start)
    .sort((a, b) => a.start - b.start);
  const out: ReactNode[] = [];
  let at = 0;
  ranges.forEach((range, index) => {
    const start = Math.max(at, Math.min(range.start, snippet.text.length));
    const end = Math.min(range.end, snippet.text.length);
    if (end <= start) return;
    if (start > at)
      out.push(<Fragment key={`t${String(index)}`}>{snippet.text.slice(at, start)}</Fragment>);
    out.push(<mark key={`m${String(index)}`}>{snippet.text.slice(start, end)}</mark>);
    at = end;
  });
  if (at < snippet.text.length) out.push(<Fragment key="end">{snippet.text.slice(at)}</Fragment>);
  return out;
}

const QUERY_ERRORS: Record<string, string> = {
  unbalanced_quote: S.search.unbalancedQuote,
  exclusions_only: S.search.exclusionsOnly,
  too_long: S.search.tooLong,
};

function queryError(error: unknown): string | undefined {
  if (!isApiError(error) || error.status !== 400) return undefined;
  const item = error.items.find((i) => i.path === '/q');
  if (item === undefined) return undefined;
  return QUERY_ERRORS[item.code] ?? S.search.queryInvalid;
}

function HitTitle({ hit }: { hit: SearchHit }) {
  if (hit.entity_type === 'article') {
    return (
      <Link
        to="/articles/$articleId"
        params={{ articleId: hit.id }}
        lang={hit.language ?? undefined}
      >
        {hit.title}
      </Link>
    );
  }
  if ((hit.entity_type === 'section' || hit.entity_type === 'claim') && hit.article !== null) {
    const sectionId = hit.entity_type === 'section' ? hit.id : hit.section?.id;
    return (
      <Link
        to="/articles/$articleId"
        params={{ articleId: hit.article.id }}
        {...(sectionId === undefined ? {} : { hash: `section-${sectionId}` })}
        lang={hit.language ?? undefined}
      >
        {hit.title}
      </Link>
    );
  }
  if (hit.entity_type === 'tag') {
    return (
      <Link to="/library" search={{ tag: [hit.id] }}>
        {hit.title}
      </Link>
    );
  }
  return <span lang={hit.language ?? undefined}>{hit.title}</span>;
}

export function SearchScreen({ params }: { params: SearchParams }) {
  const announce = useAnnounce();
  const navigate = useNavigate();
  const folders = useFolders();
  usePageTitle(S.search.title, announce);
  const [q, setQ] = useState(params.q ?? '');
  const [folder, setFolder] = useState(params.folder ?? '');
  const [type, setType] = useState(params.type ?? '');
  const helpId = useId();
  const errorId = useId();
  useResetOnChange(
    `${params.q ?? ''}\u0000${params.folder ?? ''}\u0000${params.type ?? ''}`,
    () => {
      setQ(params.q ?? '');
      setFolder(params.folder ?? '');
      setType(params.type ?? '');
    },
  );

  const query = params.q ?? '';
  const search = useSearch({ q: query, folder: params.folder, type: params.type });
  const hits = flatten(search.data);
  const suggestions = search.data?.pages[0]?.suggestions ?? [];
  const fieldError = queryError(search.error);
  const hasMore = search.hasNextPage;
  const filtered = params.folder !== undefined || params.type !== undefined;

  // Polite result count, announced once the results for the current query have arrived.
  const status =
    search.isSuccess && !search.isFetching
      ? hits.length === 0
        ? S.search.noResults(query)
        : S.search.countStatus(query, hits.length, hasMore)
      : '';

  const submit = (event: SyntheticEvent): void => {
    event.preventDefault();
    void navigate({
      to: '/search',
      search: {
        q: q.trim() === '' ? undefined : q.trim(),
        folder: folder === '' ? undefined : folder,
        type: type === '' ? undefined : type,
      },
    });
  };

  return (
    <div className="page">
      <div className="page__head">
        <h1 tabIndex={-1}>{S.search.title}</h1>
      </div>
      <form role="search" aria-label={S.search.formLabel} className="filters" onSubmit={submit}>
        <div className="field">
          <label htmlFor="q-page">{S.search.queryLabel}</label>
          <input
            id="q-page"
            name="q"
            type="search"
            value={q}
            autoComplete="off"
            aria-describedby={`${helpId}${fieldError === undefined ? '' : ` ${errorId}`}`}
            aria-invalid={fieldError === undefined ? undefined : true}
            onChange={(event) => {
              setQ(event.target.value);
            }}
          />
          <p className="hint" id={helpId}>
            {S.search.help}
          </p>
          {fieldError !== undefined && (
            <p className="error" id={errorId}>
              {fieldError}
            </p>
          )}
        </div>
        <div className="field">
          <label htmlFor="f-folder">{S.search.folder}</label>
          <select
            id="f-folder"
            value={folder}
            onChange={(event) => {
              setFolder(event.target.value);
            }}
          >
            <option value="">{S.search.allFolders}</option>
            {(folders.data ?? []).map((f) => (
              <option key={f.id} value={f.id}>
                {pathLabel(f.path)}
              </option>
            ))}
          </select>
        </div>
        <div className="field">
          <label htmlFor="f-type">{S.search.type}</label>
          <select
            id="f-type"
            value={type}
            onChange={(event) => {
              setType(event.target.value);
            }}
          >
            <option value="">{S.search.allTypes}</option>
            {(['article', 'section', 'source', 'tag'] as const).map((t) => (
              <option key={t} value={t}>
                {S.search.types[t]}
              </option>
            ))}
          </select>
        </div>
        <button className="btn btn--primary" type="submit">
          {S.search.submit}
        </button>
      </form>

      <p className="meta" role="status" data-testid="result-count">
        {status}
      </p>

      {query === '' && <p className="meta">{S.search.emptyQuery}</p>}
      {query !== '' && search.isError && fieldError === undefined && (
        <ErrorBanner
          error={search.error}
          what="the results"
          onRetry={() => void search.refetch()}
        />
      )}
      {query !== '' && search.isPending && <Skeleton label={S.loading} />}
      {query !== '' && search.isSuccess && hits.length === 0 && (
        <Empty title={S.search.noResults(query)}>
          <p>{S.search.noResultsHint}</p>
          {filtered && (
            <p>
              <button
                className="btn"
                type="button"
                onClick={() => {
                  void navigate({ to: '/search', search: { q: query } });
                }}
              >
                {S.search.clearFilters}
              </button>
            </p>
          )}
          {suggestions.length > 0 && (
            <p>
              {S.search.didYouMean}{' '}
              {suggestions.map((suggestion, index) => (
                <Fragment key={suggestion.id}>
                  {index > 0 && ', '}
                  <Link to="/search" search={{ q: suggestion.title }}>
                    {suggestion.title}
                  </Link>
                </Fragment>
              ))}
              ?
            </p>
          )}
        </Empty>
      )}
      {hits.length > 0 && (
        <ol
          className="rows"
          aria-label={S.search.results}
          aria-busy={search.isFetching && !search.isFetchingNextPage}
        >
          {hits.map((hit) => (
            <li key={`${hit.entity_type}-${hit.id}`}>
              <h2>
                <HitTitle hit={hit} />
              </h2>
              <p className="meta">
                <span>{S.search.typeNames[hit.entity_type] ?? hit.entity_type}</span>
                {hit.article !== null && hit.entity_type !== 'article' && (
                  <span>{S.search.inArticle(hit.article.title ?? '')}</span>
                )}
                {hit.path.length > 0 && <span>{pathLabel(hit.path)}</span>}
                <span>
                  {S.search.matchedIn(S.search.fields[hit.matched_field] ?? hit.matched_field)}
                </span>
              </p>
              {hit.snippet !== null && <p className="snippet">{renderSnippet(hit.snippet)}</p>}
            </li>
          ))}
        </ol>
      )}
      {hits.length > 0 && (
        <p className="meta">
          {hasMore ? (
            <button
              className="btn"
              type="button"
              disabled={search.isFetchingNextPage}
              onClick={() => void search.fetchNextPage()}
            >
              {S.search.loadMore}
            </button>
          ) : (
            <span>{S.search.endOfResults}</span>
          )}
        </p>
      )}
    </div>
  );
}
