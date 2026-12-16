// Recent changes: an activity feed of saved changes to articles, sections and sources, newest first
// (docs/design/knowledge-ui/README.md §4.5, FR-REV-001/006). It lives in the Library area, so the
// Library sidebar stays and marks "Recent changes" as the open destination.
//
// Each entry names its item and its own revision number, and links to the specific diff (the
// history of that article, section or source with the revision selected) or to the item itself.
// Section changes are folded under their article's entry only when the stored snapshots prove they
// came from the same save (`src/lib/grouping.ts`); the feed itself stays chronological.
import { useMemo, useState } from 'react';

import { useQueries, useQueryClient } from '@tanstack/react-query';

import { Link, useNavigate } from '../app/nav.tsx';
import { Empty, ErrorBanner, Skeleton, useAnnounce } from '../components/ui.tsx';
import { getJson } from '../lib/api.ts';
import { principalName, relativeTime } from '../lib/format.ts';
import {
  foldFeed,
  introducedBySave,
  manifestOf,
  sameInstantSections,
  type FeedEntry,
} from '../lib/grouping.ts';
import { usePageTitle } from '../lib/hooks.ts';
import { flatten, keys, useChanges, useFolders } from '../lib/queries.ts';
import { S } from '../lib/strings.ts';
import type {
  Article,
  ChangeItem,
  Page,
  RevisionSummary,
  Revision,
  Section,
} from '../lib/types.ts';

import { LibraryFrame } from './LibraryFrame.tsx';
import { NewFolderDialog } from './NewFolderDialog.tsx';

// --- evidence for "same save" ------------------------------------------------------------------

async function revisionIdBefore(
  client: ReturnType<typeof useQueryClient>,
  articleId: string,
  number: number,
): Promise<string | undefined> {
  const list = await client.query({
    queryKey: ['revision-numbers', articleId],
    staleTime: 30_000,
    queryFn: async () => {
      const found: RevisionSummary[] = [];
      let cursor: string | undefined;
      for (let guard = 0; guard < 3; guard += 1) {
        const page = await getJson<Page<RevisionSummary>>('/revisions', {
          query: { entity_type: 'article', entity_id: articleId, limit: 100, cursor },
        });
        found.push(...page.items);
        if (page.next_cursor === null) break;
        cursor = page.next_cursor;
      }
      return found;
    },
  });
  return list.find((revision) => revision.number === number)?.id;
}

/** For each article revision that might hold section changes: the section revisions it introduced. */
function useSaveProof(items: readonly ChangeItem[]): ReadonlyMap<string, ReadonlySet<string>> {
  const client = useQueryClient();
  const candidates = useMemo(
    () => items.filter((item) => sameInstantSections(item, items).length > 0),
    [items],
  );
  // `combine` returns the introduced IDs per candidate; its result is structurally shared, so the
  // map below is rebuilt only when some proof arrives.
  const introduced = useQueries({
    combine: (results) => results.map((result) => result.data),
    queries: candidates.map((article) => ({
      queryKey: ['save-proof', article.id] as const,
      staleTime: Infinity,
      queryFn: async (): Promise<string[] | null> => {
        const manifest = manifestOf(await getJson<Revision>(`/revisions/${article.id}`));
        if (manifest === undefined) return null;
        let before: ReturnType<typeof manifestOf> = [];
        if (article.number > 1) {
          const previousId = await revisionIdBefore(client, article.entity_id, article.number - 1);
          if (previousId === undefined) return null;
          before = manifestOf(await getJson<Revision>(`/revisions/${previousId}`));
          if (before === undefined) return null;
        }
        return [...introducedBySave(manifest, before)];
      },
    })),
  });
  return useMemo(() => {
    const proof = new Map<string, ReadonlySet<string>>();
    candidates.forEach((article, index) => {
      const data = introduced[index];
      if (data !== undefined && data !== null) proof.set(article.id, new Set(data));
    });
    return proof;
  }, [candidates, introduced]);
}

/** The article that each ungrouped section change belongs to (`section.get`, then the title). */
function useParentArticles(sections: readonly ChangeItem[]): ReadonlyMap<string, Article> {
  const ids = useMemo(() => [...new Set(sections.map((s) => s.entity.id))], [sections]);
  const sectionQueries = useQueries({
    queries: ids.map((id) => ({
      queryKey: keys.section(id),
      staleTime: 60_000,
      queryFn: () => getJson<Section>(`/sections/${id}`),
    })),
  });
  const articleIds = useMemo(
    () => [
      ...new Set(
        sectionQueries
          .map((q) => q.data?.article_id)
          .filter((id): id is string => id !== undefined),
      ),
    ],
    [sectionQueries],
  );
  const articleQueries = useQueries({
    queries: articleIds.map((id) => ({
      queryKey: keys.article(id),
      staleTime: 60_000,
      queryFn: () => getJson<Article>(`/articles/${id}`).then((data) => ({ data })),
    })),
  });
  return useMemo(() => {
    const byArticle = new Map<string, Article>();
    articleQueries.forEach((q) => {
      const article = (q.data as { data: Article } | undefined)?.data;
      if (article !== undefined) byArticle.set(article.id, article);
    });
    const bySection = new Map<string, Article>();
    sectionQueries.forEach((q) => {
      const section = q.data;
      const article = section === undefined ? undefined : byArticle.get(section.article_id);
      if (section !== undefined && article !== undefined) bySection.set(section.id, article);
    });
    return bySection;
  }, [sectionQueries, articleQueries]);
}

// --- one entry ---------------------------------------------------------------------------------

const KIND = { article: 'Article', section: 'Section', source: 'Source' } as const;

function revisionLabel(change: ChangeItem): string {
  const kind = KIND[change.entity_type];
  return `${S.changes.kindRevision(kind, change.number)} · ${
    change.restores === null
      ? (S.history.classes[change.change_class] ?? change.change_class)
      : S.history.restoresRevision(change.restores.number)
  }`;
}

interface Destination {
  readonly diff: {
    to: string;
    params: Record<string, string>;
    search: Record<string, string>;
  } | null;
  readonly open: { to: string; params: Record<string, string>; label: string } | null;
}

/** Where an entry leads: the diff of that revision where there is one, otherwise the item. */
export function destinationOf(change: ChangeItem): Destination {
  if (change.entity.state === 'unavailable') return { diff: null, open: null };
  const history = (to: string, key: string): Destination['diff'] => ({
    to,
    params: { [key]: change.entity.id },
    search: { revision: change.id },
  });
  // The revisions of a trashed item stay readable (D-053); the item itself does not open.
  const live = change.entity.state === 'live';
  switch (change.entity_type) {
    case 'article':
      return {
        diff: history('/articles/$articleId/history', 'articleId'),
        open: live
          ? {
              to: '/articles/$articleId',
              params: { articleId: change.entity.id },
              label: S.changes.openArticle,
            }
          : null,
      };
    case 'section':
      return {
        diff: history('/sections/$sectionId/history', 'sectionId'),
        open: live
          ? {
              to: '/sections/$sectionId',
              params: { sectionId: change.entity.id },
              label: S.changes.openSection,
            }
          : null,
      };
    case 'source':
      return {
        diff: history('/sources/$sourceId/history', 'sourceId'),
        open: live
          ? {
              to: '/sources/$sourceId',
              params: { sourceId: change.entity.id },
              label: S.changes.openSource,
            }
          : null,
      };
  }
}

function EntryActions({ change, title }: { change: ChangeItem; title: string }) {
  const { diff, open } = destinationOf(change);
  return (
    <div className="activity__actions">
      {diff !== null && (
        <Link className="btn btn--sm" to={diff.to} params={diff.params} search={diff.search}>
          {S.changes.viewChanges}
          <span className="visually-hidden">
            {' '}
            {S.changes.viewChangesOf(title)}, {revisionLabel(change)}
          </span>
        </Link>
      )}
      {open !== null && (
        <Link className="btn btn--sm btn--quiet" to={open.to} params={open.params}>
          {open.label}
          <span className="visually-hidden"> {title}</span>
        </Link>
      )}
      {change.entity.state === 'trashed' && (
        <>
          <span className="chip">{S.history.inTrash}</span>
          <Link className="btn btn--sm btn--quiet" to="/trash">
            {S.changes.openTrash}
          </Link>
        </>
      )}
    </div>
  );
}

function ChangeMeta({ change }: { change: ChangeItem }) {
  return (
    <p className="meta">
      <span>{revisionLabel(change)}</span>
      <span>{relativeTime(change.created_at)}</span>
      <span>{S.changes.byLabel(principalName(change.principal))}</span>
      {change.reason !== null && <span className="activity__reason">“{change.reason}”</span>}
    </p>
  );
}

function Entry({ entry, parents }: { entry: FeedEntry; parents: ReadonlyMap<string, Article> }) {
  const { item, sections } = entry;
  const title = item.entity.title ?? '…';
  const parent = item.entity_type === 'section' ? parents.get(item.entity.id) : undefined;
  return (
    <li className="activity" data-kind={item.entity_type} data-testid="change-entry">
      <div className="activity__main">
        <div className="activity__head">
          <span className="chip chip--kind">{KIND[item.entity_type]}</span>
          <h3>{title}</h3>
          {parent !== undefined && (
            <span className="meta">
              {S.changes.inArticle('')}
              <Link to="/articles/$articleId" params={{ articleId: parent.id }}>
                {parent.title}
              </Link>
            </span>
          )}
        </div>
        <ChangeMeta change={item} />
        <EntryActions change={item} title={title} />
      </div>
      {sections.length > 0 && (
        <div className="activity__children" role="group" aria-label={S.changes.sameSaveTitle}>
          <h4>{S.changes.sameSaveTitle}</h4>
          <ul>
            {sections.map((section) => (
              <li key={section.id} data-testid="change-grouped-section">
                <div className="activity__head">
                  <span className="chip chip--kind">{KIND.section}</span>
                  <strong>{section.entity.title ?? '…'}</strong>
                </div>
                <ChangeMeta change={section} />
                <EntryActions change={section} title={section.entity.title ?? '…'} />
              </li>
            ))}
          </ul>
        </div>
      )}
    </li>
  );
}

// --- the screen --------------------------------------------------------------------------------

function dayLabel(iso: string): string {
  const then = new Date(iso);
  const now = new Date();
  const startOf = (d: Date): number =>
    new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const days = Math.round((startOf(now) - startOf(then)) / 86_400_000);
  if (days === 0) return S.changes.today;
  if (days === 1) return S.changes.yesterday;
  return then.toLocaleDateString('en', {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  });
}

export function ChangesScreen() {
  const announce = useAnnounce();
  const navigate = useNavigate();
  const folders = useFolders();
  const [folderOpen, setFolderOpen] = useState(false);
  const [by, setBy] = useState<'' | 'session' | 'agent'>('');
  const [cls, setCls] = useState('');
  const [kind, setKind] = useState('');
  const [period, setPeriod] = useState('');
  const [from, setFrom] = useState<string | undefined>();
  usePageTitle(S.changes.title, announce);
  const query = useChanges({
    principal: by === '' ? undefined : by,
    changeClass: cls === '' ? undefined : cls,
    entityType: kind === '' ? undefined : kind,
    from,
  });
  const items = flatten(query.data);
  const proof = useSaveProof(items);
  const entries = useMemo(() => foldFeed(items, proof), [items, proof]);
  const loneSections = useMemo(
    () => entries.map((e) => e.item).filter((item) => item.entity_type === 'section'),
    [entries],
  );
  const parents = useParentArticles(loneSections);
  const filtered = by !== '' || cls !== '' || kind !== '' || period !== '';

  const days = useMemo(() => {
    const out: { label: string; entries: FeedEntry[] }[] = [];
    for (const entry of entries) {
      const label = dayLabel(entry.item.created_at);
      const last = out[out.length - 1];
      if (last?.label === label) last.entries.push(entry);
      else out.push({ label, entries: [entry] });
    }
    return out;
  }, [entries]);

  return (
    <LibraryFrame
      view="changes"
      title={S.changes.title}
      search={{}}
      onNewFolder={() => {
        setFolderOpen(true);
      }}
    >
      <p className="lede">{S.changes.intro}</p>
      <div className="filters filters--feed" role="group" aria-label={S.history.filterLabel}>
        <div className="field">
          <label htmlFor="c-kind">{S.changes.itemType}</label>
          <select
            id="c-kind"
            value={kind}
            onChange={(event) => {
              setKind(event.target.value);
            }}
          >
            <option value="">{S.changes.allItemTypes}</option>
            <option value="article">{S.changes.itemTypes['article']}</option>
            <option value="section">{S.changes.itemTypes['section']}</option>
            <option value="source">{S.changes.itemTypes['source']}</option>
          </select>
        </div>
        <div className="field">
          <label htmlFor="c-class">{S.history.changeClass}</label>
          <select
            id="c-class"
            value={cls}
            onChange={(event) => {
              setCls(event.target.value);
            }}
          >
            <option value="">{S.history.any}</option>
            <option value="editorial">{S.history.classes['editorial']}</option>
            <option value="refined">{S.history.classes['refined']}</option>
            <option value="superseded">{S.history.classes['superseded']}</option>
          </select>
        </div>
        <div className="field">
          <label htmlFor="c-by">{S.history.changedBy}</label>
          <select
            id="c-by"
            value={by}
            onChange={(event) => {
              setBy(event.target.value as '' | 'session' | 'agent');
            }}
          >
            <option value="">{S.history.anyone}</option>
            <option value="session">{S.history.you}</option>
            <option value="agent">{S.history.agents}</option>
          </select>
        </div>
        <div className="field">
          <label htmlFor="c-period">{S.changes.period}</label>
          <select
            id="c-period"
            value={period}
            onChange={(event) => {
              setPeriod(event.target.value);
              setFrom(
                event.target.value === ''
                  ? undefined
                  : new Date(Date.now() - Number(event.target.value) * 86_400_000).toISOString(),
              );
            }}
          >
            <option value="">{S.changes.anytime}</option>
            <option value="7">{S.changes.last7}</option>
            <option value="30">{S.changes.last30}</option>
          </select>
        </div>
      </div>

      {query.isError && (
        <ErrorBanner
          error={query.error}
          what="recent changes"
          onRetry={() => void query.refetch()}
        />
      )}
      {query.isPending && <Skeleton label={S.loading} />}
      {query.isSuccess && items.length === 0 && (
        <Empty title={filtered ? S.changes.emptyFiltered : S.changes.empty} />
      )}
      {days.map((day) => (
        <section className="feed-day" key={day.label} aria-label={day.label}>
          <h2 className="feed-day__label">{day.label}</h2>
          <ol className="feed" aria-label={`${S.changes.listLabel}, ${day.label}`}>
            {day.entries.map((entry) => (
              <Entry key={entry.item.id} entry={entry} parents={parents} />
            ))}
          </ol>
        </section>
      ))}
      {query.isSuccess && items.length > 0 && (
        <p className="meta">
          {query.hasNextPage ? (
            <button
              className="btn"
              type="button"
              disabled={query.isFetchingNextPage}
              onClick={() => void query.fetchNextPage()}
            >
              {S.library.loadMore}
            </button>
          ) : (
            <span>{S.library.endOfList}</span>
          )}
        </p>
      )}
      {items.length > 0 && (
        <p className="meta feed-note">
          {S.changes.numbering} {S.changes.sameSaveHint}
        </p>
      )}

      <NewFolderDialog
        open={folderOpen}
        onClose={() => {
          setFolderOpen(false);
        }}
        folders={folders.data ?? []}
        defaultParent={undefined}
        first={folders.isSuccess && folders.data.length === 0}
        continueTo={false}
        onCreated={(created) => {
          void navigate({ to: '/library', search: { folder: created.id } });
        }}
      />
    </LibraryFrame>
  );
}
