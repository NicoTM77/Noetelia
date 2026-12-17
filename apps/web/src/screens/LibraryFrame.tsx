// The Library area: one frame for its destinations (the article list and Recent changes), so that
// the sidebar stays where the user is and always says which destination is open. The sidebar holds
// navigation only (destinations and the folder tree); filters live with the list they filter.
// docs/design/knowledge-ui/README.md §3.2.
import { useMemo, useState, type ReactNode } from 'react';

import { Link } from '../app/nav.tsx';
import { Modal, ModalBody } from '../components/Modal.tsx';
import { Icon } from '../components/ui.tsx';
import { useIsDesktop } from '../lib/hooks.ts';
import { useFolders } from '../lib/queries.ts';
import { S } from '../lib/strings.ts';
import type { Folder } from '../lib/types.ts';

export type LibraryView = 'articles' | 'changes';

/** The view state of the article list that the sidebar keeps when it links to another folder. */
export interface LibrarySearch {
  folder?: string | undefined;
  tag?: string[] | undefined;
  descendants?: boolean | undefined;
  sort?: 'title' | undefined;
}

export interface FolderNode {
  readonly folder: Folder;
  readonly children: FolderNode[];
}

export function buildFolderTree(folders: readonly Folder[]): FolderNode[] {
  const nodes = new Map(
    folders.map((folder) => [folder.id, { folder, children: [] as FolderNode[] }]),
  );
  const roots: FolderNode[] = [];
  for (const node of nodes.values()) {
    const parent = node.folder.parent_id === null ? undefined : nodes.get(node.folder.parent_id);
    if (parent === undefined) roots.push(node);
    else parent.children.push(node);
  }
  return roots;
}

interface SidebarProps {
  readonly view: LibraryView;
  readonly search: LibrarySearch;
  readonly onNewFolder: () => void;
  readonly onNavigate?: (() => void) | undefined;
}

function LibrarySidebar({ view, search, onNewFolder, onNavigate }: SidebarProps) {
  const folders = useFolders();
  const includeSub = search.descendants !== false;
  const tree = useMemo(() => buildFolderTree(folders.data ?? []), [folders.data]);
  const articlesCurrent = view === 'articles' && search.folder === undefined;

  const renderNodes = (nodes: FolderNode[], root = false) => (
    <ul className={root ? 'tree' : undefined}>
      {nodes.map(({ folder, children }) => (
        <li key={folder.id}>
          <Link
            className="pane-link"
            to="/library"
            search={{
              folder: folder.id,
              tag: search.tag,
              descendants: search.descendants,
              sort: search.sort,
            }}
            aria-current={view === 'articles' && search.folder === folder.id ? 'true' : undefined}
            onClick={onNavigate}
          >
            <span>{folder.name}</span>
            <span className="count">
              {includeSub ? folder.article_count_with_descendants : folder.article_count}
            </span>
          </Link>
          {children.length > 0 && renderNodes(children)}
        </li>
      ))}
    </ul>
  );

  return (
    <>
      <nav aria-label={S.library.viewGroup}>
        <ul className="tree tree--views">
          <li>
            <Link
              className="pane-link"
              to="/library"
              aria-current={articlesCurrent ? 'page' : undefined}
              onClick={onNavigate}
              data-testid="nav-all-articles"
            >
              <span className="pane-link__label">
                <Icon name="list" />
                {S.library.allArticles}
              </span>
            </Link>
          </li>
          <li>
            <Link
              className="pane-link"
              to="/changes"
              aria-current={view === 'changes' ? 'page' : undefined}
              onClick={onNavigate}
              data-testid="nav-recent-changes"
            >
              <span className="pane-link__label">
                <Icon name="history" />
                {S.library.recentChanges}
              </span>
            </Link>
          </li>
        </ul>
      </nav>

      <section className="pane-group" aria-labelledby="pane-folders">
        <div className="pane-group__head">
          <h2 className="pane-label" id="pane-folders">
            {S.library.foldersTitle}
          </h2>
          <button
            className="btn btn--quiet btn--sm btn--icon"
            type="button"
            onClick={onNewFolder}
            data-testid="pane-new-folder"
          >
            <Icon name="plus" />
            <span className="visually-hidden">{S.library.newFolder}</span>
          </button>
        </div>
        {folders.isPending && <p className="pane-note">{S.loading}</p>}
        {folders.isSuccess && tree.length === 0 && (
          <div className="pane-note">
            <p>{S.library.noFolders}</p>
          </div>
        )}
        {tree.length > 0 && renderNodes(tree, true)}
      </section>
    </>
  );
}

export function LibraryFrame({
  view,
  title,
  search,
  actions,
  onNewFolder,
  children,
}: {
  view: LibraryView;
  title: string;
  search: LibrarySearch;
  /** The actions of the destination, beside the title. */
  actions?: ReactNode;
  onNewFolder: () => void;
  children: ReactNode;
}) {
  const desktop = useIsDesktop();
  const [paneOpen, setPaneOpen] = useState(true);
  const [sheetOpen, setSheetOpen] = useState(false);

  return (
    <div className="page">
      <div className="page__head">
        <h1 tabIndex={-1}>{title}</h1>
        <div className="page__actions">
          {!desktop && (
            <button
              className="btn btn--quiet"
              type="button"
              aria-haspopup="dialog"
              onClick={() => {
                setSheetOpen(true);
              }}
            >
              <Icon name="folder" />
              {S.library.browse}
            </button>
          )}
          {desktop && (
            <button
              className="btn btn--quiet"
              type="button"
              aria-expanded={paneOpen}
              aria-controls="browse-pane"
              onClick={() => {
                setPaneOpen((open) => !open);
              }}
            >
              <Icon name="panel" />
              <span>{paneOpen ? S.library.hideBrowse : S.library.showBrowse}</span>
            </button>
          )}
          {actions}
        </div>
      </div>

      <div
        className="layout layout--panes"
        data-pane-left={desktop && paneOpen ? 'open' : 'closed'}
      >
        {desktop && paneOpen && (
          <aside className="pane pane--left" id="browse-pane" aria-label={S.library.paneLabel}>
            <LibrarySidebar view={view} search={search} onNewFolder={onNewFolder} />
          </aside>
        )}
        <div className="layout__main">{children}</div>
      </div>

      <Modal
        open={sheetOpen && !desktop}
        onClose={() => {
          setSheetOpen(false);
        }}
        title={S.library.paneLabel}
        variant="sheet"
        showClose
      >
        <ModalBody>
          <LibrarySidebar
            view={view}
            search={search}
            onNewFolder={() => {
              setSheetOpen(false);
              onNewFolder();
            }}
            onNavigate={() => {
              setSheetOpen(false);
            }}
          />
        </ModalBody>
      </Modal>
    </div>
  );
}
