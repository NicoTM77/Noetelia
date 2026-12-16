// Routes (docs/design/knowledge-ui/README.md §3.3). A plain route table on the navigation store of
// `nav.tsx`; history mode (the server answers the document for every client route).
import { Component, lazy, Suspense, useEffect, useRef, type ReactNode } from 'react';

import { Banner, Skeleton } from '../components/ui.tsx';
import { S } from '../lib/strings.ts';
import { ArticleScreen } from '../screens/Article.tsx';
import { ChangesScreen } from '../screens/Changes.tsx';
import { HistoryScreen } from '../screens/History.tsx';
import { LibraryScreen, validateLibrarySearch } from '../screens/Library.tsx';
import { NotFoundScreen, SectionResolver } from '../screens/Misc.tsx';
import { SearchScreen, validateSearchParams } from '../screens/Search.tsx';
import { SettingsScreen } from '../screens/Settings.tsx';
import { SourceScreen, SourcesScreen, validateSourcesSearch } from '../screens/Sources.tsx';
import { TrashScreen } from '../screens/Trash.tsx';

import {
  OutletProvider,
  matchPattern,
  navigateTo,
  parseSearch,
  useLocation,
  type AppLocation,
} from './nav.tsx';
import { Shell } from './Shell.tsx';

/** The editor is a lazy chunk (D-078); a chunk that fails to load is reported, not blank. */
const LazyEditor = lazy(() =>
  import('../editor/EditorScreen.tsx').then((module) => ({ default: module.EditorScreen })),
);

class ChunkBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  override state = { failed: false };
  static getDerivedStateFromError(): { failed: boolean } {
    return { failed: true };
  }
  override render(): ReactNode {
    if (!this.state.failed) return this.props.children;
    return (
      <div className="page">
        <Banner
          tone="danger"
          role="alert"
          title={S.editor.loadFailed}
          actions={
            <button
              className="btn btn--sm"
              type="button"
              onClick={() => {
                window.location.reload();
              }}
            >
              {S.errors.reload}
            </button>
          }
        />
      </div>
    );
  }
}

interface RouteDef {
  readonly pattern: string;
  readonly render: (params: Record<string, string>, location: AppLocation) => ReactNode;
}

/** `?revision=<id>`: the revision that a history screen opens on. */
function revisionParam(search: string): string | undefined {
  const value = parseSearch(search)['revision'];
  return typeof value === 'string' && value !== '' ? value : undefined;
}

const ROUTES: readonly RouteDef[] = [
  {
    pattern: '/library',
    render: (_params, location) => (
      <LibraryScreen search={validateLibrarySearch(parseSearch(location.search))} />
    ),
  },
  {
    pattern: '/articles/$articleId',
    render: ({ articleId = '' }) => <ArticleScreen key={articleId} articleId={articleId} />,
  },
  {
    pattern: '/articles/$articleId/edit',
    render: ({ articleId = '' }) => (
      <ChunkBoundary>
        <Suspense
          fallback={
            <div className="page">
              <Skeleton rows={4} label={S.loading} />
            </div>
          }
        >
          <LazyEditor key={articleId} articleId={articleId} />
        </Suspense>
      </ChunkBoundary>
    ),
  },
  {
    pattern: '/articles/$articleId/history',
    render: ({ articleId = '' }, location) => (
      <HistoryScreen
        key={articleId}
        entityType="article"
        entityId={articleId}
        revisionId={revisionParam(location.search)}
      />
    ),
  },
  {
    pattern: '/sections/$sectionId',
    render: ({ sectionId = '' }) => <SectionResolver sectionId={sectionId} />,
  },
  {
    pattern: '/sections/$sectionId/history',
    render: ({ sectionId = '' }, location) => (
      <HistoryScreen
        key={sectionId}
        entityType="section"
        entityId={sectionId}
        revisionId={revisionParam(location.search)}
      />
    ),
  },
  {
    pattern: '/sources',
    render: (_params, location) => (
      <SourcesScreen search={validateSourcesSearch(parseSearch(location.search))} />
    ),
  },
  {
    pattern: '/sources/$sourceId',
    render: ({ sourceId = '' }) => <SourceScreen key={sourceId} sourceId={sourceId} />,
  },
  {
    pattern: '/sources/$sourceId/history',
    render: ({ sourceId = '' }, location) => (
      <HistoryScreen
        key={sourceId}
        entityType="source"
        entityId={sourceId}
        revisionId={revisionParam(location.search)}
      />
    ),
  },
  {
    pattern: '/search',
    render: (_params, location) => (
      <SearchScreen params={validateSearchParams(parseSearch(location.search))} />
    ),
  },
  { pattern: '/changes', render: () => <ChangesScreen /> },
  { pattern: '/trash', render: () => <TrashScreen /> },
  { pattern: '/settings', render: () => <SettingsScreen /> },
];

export function resolveRoute(location: AppLocation): ReactNode {
  for (const route of ROUTES) {
    const params = matchPattern(route.pattern, location.pathname);
    if (params !== null) return route.render(params, location);
  }
  return <NotFoundScreen />;
}

/** `/` is the Library; the redirect replaces the entry, so Back does not return to `/`. */
function useRootRedirect(pathname: string): void {
  const done = useRef(false);
  useEffect(() => {
    if (pathname === '/' && !done.current) {
      done.current = true;
      void navigateTo({ to: '/library', replace: true, quiet: true });
    }
  }, [pathname]);
}

/** After a navigation: to the anchor if the address has one, otherwise to the top of the page. */
function useScroll(location: AppLocation): void {
  const previous = useRef(location.pathname);
  const { hash, pathname } = location;
  useEffect(() => {
    if (hash !== '') {
      requestAnimationFrame(() => {
        document.getElementById(hash)?.scrollIntoView();
      });
    } else if (previous.current !== pathname) {
      window.scrollTo(0, 0);
    }
    previous.current = pathname;
  }, [hash, pathname]);
}

export function AppRouter() {
  const location = useLocation();
  useRootRedirect(location.pathname);
  useScroll(location);
  return (
    <OutletProvider element={resolveRoute(location)}>
      <Shell />
    </OutletProvider>
  );
}
