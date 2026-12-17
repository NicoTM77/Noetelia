// The Sources library: browse, search, view, create and edit the reusable source records, and see
// where each one is cited (UN-EDIT-09, FR-SRC). Editing a source changes the shared record; editing
// one citation in an article changes only that use (docs/design/knowledge-ui/README.md §4.6).
import { useEffect, useState, type ReactNode } from 'react';

import { useQueryClient } from '@tanstack/react-query';

import { Link, useNavigate } from '../app/nav.tsx';
import { Modal } from '../components/Modal.tsx';
import { SourceForm } from '../components/SourceForm.tsx';
import { Banner, Empty, ErrorBanner, Icon, Skeleton, useAnnounce } from '../components/ui.tsx';
import { isApiError } from '../lib/api.ts';
import { relativeTime } from '../lib/format.ts';
import { usePageTitle, useResetOnChange } from '../lib/hooks.ts';
import { flatten, keys, useSource, useSources, useSourceUsages } from '../lib/queries.ts';
import { SOURCE_TYPES, authorNames, doiUrl, sourceTypeLabel } from '../lib/sources.ts';
import { S } from '../lib/strings.ts';
import type { Source, SourceSummary } from '../lib/types.ts';
import { groupUsages, totalCitations } from '../lib/usages.ts';

export interface SourcesSearch {
  q?: string | undefined;
  type?: string | undefined;
}

export function validateSourcesSearch(search: Record<string, unknown>): SourcesSearch {
  const q = search['q'];
  const type = search['type'];
  return {
    q: typeof q === 'string' && q.trim() !== '' ? q : undefined,
    type: typeof type === 'string' && SOURCE_TYPES.some((t) => t.value === type) ? type : undefined,
  };
}

function isHttpUrl(url: string): boolean {
  try {
    return ['http:', 'https:'].includes(new URL(url).protocol);
  } catch {
    return false;
  }
}

/** One new tab, no `Referer`, no opener: a source link leaves the application (README §4.2). */
function ExternalLink({ href, children }: { href: string; children: ReactNode }) {
  return (
    <a href={href} target="_blank" rel="noopener noreferrer" referrerPolicy="no-referrer">
      {children}
      <span className="visually-hidden"> {S.sources.openLinkNote}</span>
    </a>
  );
}

// --- create and edit ----------------------------------------------------------------------------

function SourceDialog({
  open,
  onClose,
  source,
  onReload,
}: {
  open: boolean;
  onClose: () => void;
  source?: Source | undefined;
  onReload?: (() => void) | undefined;
}) {
  const client = useQueryClient();
  const navigate = useNavigate();
  const announce = useAnnounce();
  const [stale, setStale] = useState(false);
  useResetOnChange(open, (isOpen) => {
    if (isOpen) setStale(false);
  });
  return (
    <Modal
      open={open}
      onClose={onClose}
      title={source === undefined ? S.sources.newSource : S.sources.edit}
      testId="dlg-source"
    >
      {stale ? (
        <div className="dialog__body">
          <Banner
            tone="warning"
            role="alert"
            title={S.sources.staleTitle}
            actions={
              <button
                className="btn btn--sm"
                type="button"
                onClick={() => {
                  onClose();
                  onReload?.();
                }}
              >
                {S.sources.reload}
              </button>
            }
          >
            <p>{S.sources.staleBody}</p>
          </Banner>
        </div>
      ) : (
        <SourceForm
          source={source}
          onCancel={onClose}
          onStale={() => {
            setStale(true);
          }}
          onSaved={(saved) => {
            void client.invalidateQueries({ queryKey: ['sources'] });
            client.setQueryData(keys.source(saved.id), (old: unknown) =>
              old === undefined
                ? old
                : { ...(old as object), data: saved, revision: saved.revision },
            );
            void client.invalidateQueries({ queryKey: keys.source(saved.id), exact: true });
            void client.invalidateQueries({ queryKey: ['changes'] });
            void client.invalidateQueries({ queryKey: keys.revisions('source', saved.id) });
            onClose();
            announce(
              source === undefined ? S.sources.created(saved.title) : S.sources.saved(saved.title),
              { toast: true },
            );
            if (source === undefined) {
              void navigate({ to: '/sources/$sourceId', params: { sourceId: saved.id } });
            }
          }}
        />
      )}
    </Modal>
  );
}

// --- the list -------------------------------------------------------------------------------------

function SourceRow({ source }: { source: SourceSummary }) {
  const authors = source.authors.slice(0, 3).join(', ');
  return (
    <li>
      <h2>
        <Link to="/sources/$sourceId" params={{ sourceId: source.id }}>
          {source.title}
        </Link>
      </h2>
      <div className="meta">
        {authors !== '' && (
          <span>
            {authors}
            {source.authors.length > 3 ? ' et al.' : ''}
          </span>
        )}
        {source.year !== null && <span>{String(source.year)}</span>}
        <span className="chip">{sourceTypeLabel(source.type)}</span>
        {source.url !== null && isHttpUrl(source.url) && <span>{hostLabel(source.url)}</span>}
      </div>
    </li>
  );
}

function hostLabel(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

export function SourcesScreen({ search }: { search: SourcesSearch }) {
  const announce = useAnnounce();
  const navigate = useNavigate();
  usePageTitle(S.sources.title, announce);
  const [newOpen, setNewOpen] = useState(false);
  const [text, setText] = useState(search.q ?? '');
  // The address follows the search field after a pause, so a view is linkable and Back works.
  useEffect(() => {
    if (text.trim() === (search.q ?? '').trim()) return;
    const timer = setTimeout(() => {
      void navigate({
        to: '/sources',
        search: { ...search, q: text.trim() === '' ? undefined : text.trim() },
        replace: true,
      });
    }, 300);
    return () => {
      clearTimeout(timer);
    };
  }, [text, search, navigate]);
  // Back and Forward change the address: the field follows it.
  useResetOnChange(search.q, (q) => {
    setText(q ?? '');
  });

  const list = useSources({ q: search.q, type: search.type });
  const items = flatten(list.data);
  const filtered = search.q !== undefined || search.type !== undefined;
  const hasMore = list.hasNextPage;

  return (
    <div className="page">
      <div className="page__head">
        <h1 tabIndex={-1}>{S.sources.title}</h1>
        <div className="page__actions">
          <button
            className="btn btn--primary"
            type="button"
            data-testid="new-source"
            onClick={() => {
              setNewOpen(true);
            }}
          >
            <Icon name="plus" />
            {S.sources.newSource}
          </button>
        </div>
      </div>
      <p className="lede">{S.sources.intro}</p>

      <form
        className="filters filters--sources"
        role="search"
        aria-label={S.sources.filterLabel}
        onSubmit={(event) => {
          event.preventDefault();
        }}
      >
        <div className="field">
          <label htmlFor="source-q">{S.sources.searchLabel}</label>
          <input
            id="source-q"
            type="search"
            autoComplete="off"
            placeholder={S.sources.searchHint}
            value={text}
            onChange={(event) => {
              setText(event.target.value);
            }}
          />
        </div>
        <div className="field">
          <label htmlFor="source-type">{S.sources.typeLabel}</label>
          <select
            id="source-type"
            value={search.type ?? ''}
            onChange={(event) => {
              void navigate({
                to: '/sources',
                search: {
                  ...search,
                  type: event.target.value === '' ? undefined : event.target.value,
                },
              });
            }}
          >
            <option value="">{S.sources.allTypes}</option>
            {SOURCE_TYPES.map((type) => (
              <option key={type.value} value={type.value}>
                {type.label}
              </option>
            ))}
          </select>
        </div>
      </form>

      {list.isError && (
        <ErrorBanner error={list.error} what="the sources" onRetry={() => void list.refetch()} />
      )}
      {list.isPending && <Skeleton label={S.loading} />}
      {list.isSuccess && (
        <p className="list-head__count" role="status">
          {S.sources.count(items.length, hasMore)}
        </p>
      )}
      {list.isSuccess && items.length === 0 && !filtered && (
        <Empty title={S.sources.emptyTitle}>
          <p>{S.sources.emptyBody}</p>
          <button
            className="btn btn--primary"
            type="button"
            onClick={() => {
              setNewOpen(true);
            }}
          >
            <Icon name="plus" />
            {S.sources.newSource}
          </button>
        </Empty>
      )}
      {list.isSuccess && items.length === 0 && filtered && (
        <Empty title={S.sources.noMatchTitle}>
          <p>{S.sources.noMatchBody}</p>
          <button
            className="btn"
            type="button"
            onClick={() => {
              setText('');
              void navigate({ to: '/sources', search: {} });
            }}
          >
            {S.sources.clear}
          </button>
        </Empty>
      )}
      {items.length > 0 && (
        <ul className="rows" aria-label={S.sources.listLabel}>
          {items.map((source) => (
            <SourceRow key={source.id} source={source} />
          ))}
        </ul>
      )}
      {list.isSuccess && items.length > 0 && (
        <p className="meta">
          {hasMore ? (
            <button
              className="btn"
              type="button"
              disabled={list.isFetchingNextPage}
              onClick={() => void list.fetchNextPage()}
            >
              {S.sources.loadMore}
            </button>
          ) : (
            <span>{S.sources.endOfList}</span>
          )}
        </p>
      )}
      <SourceDialog
        open={newOpen}
        onClose={() => {
          setNewOpen(false);
        }}
      />
    </div>
  );
}

// --- the detail -----------------------------------------------------------------------------------

export function UsageList({ source }: { source: Source }) {
  const usage = useSourceUsages(source.id);
  const rows = flatten(usage.data);
  const groups = groupUsages(rows);
  const failedFirst = usage.isError && usage.data === undefined;
  const failedNext = usage.isError && usage.data !== undefined;
  // "Complete" is said only when the server gave a last page: no next cursor and no failure.
  const complete = usage.isSuccess && !usage.hasNextPage;
  return (
    <section className="card" aria-labelledby="cited-in" data-testid="cited-in">
      <h2 id="cited-in">{S.sources.citedIn}</h2>
      <p className="meta">{S.sources.citedInIntro}</p>
      {usage.isPending && <Skeleton rows={2} label={S.sources.usageLoading} />}
      {failedFirst && (
        <ErrorBanner
          error={usage.error}
          what={S.sources.usageWhat}
          onRetry={() => void usage.refetch()}
        />
      )}
      {complete && rows.length === 0 && <p data-testid="usage-none">{S.sources.usageNone}</p>}
      {groups.length > 0 && (
        <ul className="usage" data-testid="usage-list">
          {groups.map((group) => (
            <li key={group.articleId}>
              <Link to="/articles/$articleId" params={{ articleId: group.articleId }}>
                {group.title}
              </Link>
              <ul>
                {group.sections.map((row) => (
                  <li key={row.section_id}>
                    <Link
                      to="/articles/$articleId"
                      params={{ articleId: row.article_id }}
                      hash={`section-${row.section_id}`}
                      aria-label={S.sources.usageOpenSection(row.section_title, row.article_title)}
                    >
                      {row.section_title}
                    </Link>
                    <span className="meta">{S.sources.usageSection(row.citation_count)}</span>
                  </li>
                ))}
              </ul>
            </li>
          ))}
        </ul>
      )}
      {failedNext && <ErrorBanner error={usage.error} what={S.sources.usageWhat} />}
      {rows.length > 0 && (
        <div className="usage__foot" data-testid="usage-foot">
          <p className="meta" role="status">
            {complete
              ? S.sources.usageComplete(rows.length, groups.length, totalCitations(rows))
              : failedNext
                ? S.sources.usageMoreFailed
                : S.sources.usageProgress(rows.length)}
          </p>
          {/* After a failure the same button asks for that page again, whatever the error was: a
              failure that is not marked retryable must still not leave the list stuck half-way. */}
          {usage.hasNextPage && (
            <button
              className="btn btn--sm"
              type="button"
              data-testid={failedNext ? 'usage-retry' : 'usage-more'}
              disabled={usage.isFetchingNextPage}
              onClick={() => void usage.fetchNextPage()}
            >
              {usage.isFetchingNextPage
                ? S.sources.usageMoreLoading
                : failedNext
                  ? S.sources.usageMoreRetry
                  : S.sources.usageMore}
            </button>
          )}
        </div>
      )}
    </section>
  );
}

function DetailRow({ label, children }: { label: string; children: ReactNode }) {
  return (
    <>
      <dt>{label}</dt>
      <dd>{children}</dd>
    </>
  );
}

export function SourceScreen({ sourceId }: { sourceId: string }) {
  const announce = useAnnounce();
  const query = useSource(sourceId);
  const [editOpen, setEditOpen] = useState(false);
  const source = query.data?.data;
  usePageTitle(source?.title ?? (query.isError ? S.sources.notFoundTitle : undefined), announce);

  if (query.isPending) {
    return (
      <div className="page">
        <Skeleton rows={4} label={S.loading} />
      </div>
    );
  }
  if (query.isError) {
    if (isApiError(query.error) && query.error.code === 'not_found') {
      return (
        <div className="page">
          <Empty title={S.sources.notFoundTitle}>
            <p>{S.sources.notFoundBody}</p>
            <Link className="btn" to="/sources">
              {S.sources.backToList}
            </Link>
          </Empty>
        </div>
      );
    }
    return (
      <div className="page">
        <ErrorBanner error={query.error} what="the source" onRetry={() => void query.refetch()} />
      </div>
    );
  }
  const data = query.data.data;
  const authors = authorNames(data.csl);
  const doi = typeof data.csl['DOI'] === 'string' ? data.csl['DOI'] : '';
  const doiLink = doi === '' ? null : doiUrl(doi);

  return (
    <div className="page">
      <nav className="breadcrumb" aria-label="Breadcrumb">
        <ol>
          <li>
            <Link to="/sources">{S.sources.title}</Link>
          </li>
          <li aria-current="page">{data.title}</li>
        </ol>
      </nav>
      <div className="page__head page__head--detail">
        <h1 tabIndex={-1}>{data.title}</h1>
        <div className="page__actions">
          <Link className="btn" to="/sources/$sourceId/history" params={{ sourceId }}>
            <Icon name="history" />
            {S.sources.history}
          </Link>
          <button
            className="btn btn--primary"
            type="button"
            data-testid="edit-source"
            onClick={() => {
              setEditOpen(true);
            }}
          >
            <Icon name="edit" />
            {S.sources.edit}
          </button>
        </div>
      </div>

      <div className="detail-grid">
        <section className="card" aria-labelledby="source-details">
          <h2 id="source-details">{S.sources.details}</h2>
          <dl className="facts">
            <DetailRow label={S.sources.authors}>
              {authors.length === 0 ? (
                <span className="meta">{S.sources.none}</span>
              ) : (
                <ul className="plain">
                  {authors.map((name, index) => (
                    <li key={`${String(index)}-${name}`}>{name}</li>
                  ))}
                </ul>
              )}
            </DetailRow>
            <DetailRow label={S.sources.year}>
              {data.year === null ? (
                <span className="meta">{S.sources.none}</span>
              ) : (
                String(data.year)
              )}
            </DetailRow>
            <DetailRow label={S.sources.type}>{sourceTypeLabel(data.type)}</DetailRow>
            <DetailRow label={S.sources.url}>
              {data.url === null ? (
                <span className="meta">{S.sources.none}</span>
              ) : isHttpUrl(data.url) ? (
                <ExternalLink href={data.url}>{data.url}</ExternalLink>
              ) : (
                data.url
              )}
            </DetailRow>
            <DetailRow label={S.sources.doi}>
              {doi === '' ? (
                <span className="meta">{S.sources.none}</span>
              ) : doiLink !== null ? (
                <ExternalLink href={doiLink}>{doi}</ExternalLink>
              ) : (
                doi
              )}
            </DetailRow>
            <DetailRow label={S.sources.notes}>
              {data.notes === null || data.notes === '' ? (
                <span className="meta">{S.sources.none}</span>
              ) : (
                <span className="pre-line">{data.notes}</span>
              )}
            </DetailRow>
          </dl>
          <p className="meta">
            {S.sources.citedCount(data.citation_count)} ·{' '}
            {S.library.updated(relativeTime(data.updated_at))}
          </p>
          <p className="meta">{S.sources.pinNote}</p>
        </section>
        <UsageList source={data} />
      </div>

      <SourceDialog
        open={editOpen}
        source={data}
        onClose={() => {
          setEditOpen(false);
        }}
        onReload={() => void query.refetch()}
      />
    </div>
  );
}
