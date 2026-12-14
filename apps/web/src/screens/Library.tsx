// Library: browse folders and tags, list articles, create an article
// (docs/design/knowledge-ui/README.md §4.1).
import { useMemo, useRef, useState, type SyntheticEvent } from 'react';

import { Link, useNavigate } from '../app/nav.tsx';
import { useMutation, useQueryClient } from '@tanstack/react-query';

import { Modal, ModalBody } from '../components/Modal.tsx';
import { Empty, ErrorBanner, Field, Icon, Skeleton, useAnnounce } from '../components/ui.tsx';
import { ApiError, newIdempotencyKey, request } from '../lib/api.ts';
import { languageName, pathLabel, relativeTime } from '../lib/format.ts';
import { useIsDesktop, usePageTitle, useResetOnChange } from '../lib/hooks.ts';
import {
  flatten,
  keys,
  useArticleList,
  useFolders,
  useTags,
  type ArticleFilters,
} from '../lib/queries.ts';
import { S } from '../lib/strings.ts';
import type { Article, ArticleSummary, Folder, Language, Tag } from '../lib/types.ts';

export interface LibrarySearch {
  folder?: string | undefined;
  tag?: string[] | undefined;
  descendants?: boolean | undefined;
  sort?: 'title' | undefined;
}

export function validateLibrarySearch(search: Record<string, unknown>): LibrarySearch {
  const tag = search['tag'];
  const tags = Array.isArray(tag)
    ? tag.filter((t): t is string => typeof t === 'string')
    : typeof tag === 'string'
      ? [tag]
      : undefined;
  return {
    folder:
      typeof search['folder'] === 'string' && search['folder'] !== ''
        ? search['folder']
        : undefined,
    tag: tags !== undefined && tags.length > 0 ? tags : undefined,
    descendants:
      search['descendants'] === false || search['descendants'] === 'false' ? false : undefined,
    sort: search['sort'] === 'title' ? 'title' : undefined,
  };
}

// --- browse pane -------------------------------------------------------------------------------

interface FolderNode {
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

function BrowsePane({ search, onNavigate }: { search: LibrarySearch; onNavigate?: () => void }) {
  const folders = useFolders();
  const tags = useTags();
  const navigate = useNavigate();
  const includeSub = search.descendants !== false;
  const tree = useMemo(() => buildFolderTree(folders.data ?? []), [folders.data]);
  const selectedTags = search.tag ?? [];
  const toggleTag = (id: string): string[] | undefined => {
    const next = selectedTags.includes(id)
      ? selectedTags.filter((t) => t !== id)
      : [...selectedTags, id];
    return next.length === 0 ? undefined : next;
  };

  const renderNodes = (nodes: FolderNode[]) => (
    <ul>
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
            aria-current={search.folder === folder.id ? 'true' : undefined}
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
      <h2>{S.library.foldersTitle}</h2>
      {folders.isError && (
        <ErrorBanner error={folders.error} what="folders" onRetry={() => void folders.refetch()} />
      )}
      <ul className="tree">
        <li>
          <Link
            className="pane-link"
            to="/library"
            search={{ tag: search.tag, sort: search.sort }}
            aria-current={search.folder === undefined ? 'true' : undefined}
            onClick={onNavigate}
          >
            <span>{S.library.allArticles}</span>
          </Link>
          {renderNodes(tree)}
        </li>
      </ul>
      <label className="choice">
        <input
          type="checkbox"
          checked={includeSub}
          onChange={(event) => {
            void navigate({
              to: '/library',
              search: { ...search, descendants: event.target.checked ? undefined : false },
            });
          }}
        />
        <span>{S.library.includeSubfolders}</span>
      </label>
      <h2>{S.library.tagsTitle}</h2>
      {tags.isError && (
        <ErrorBanner error={tags.error} what="tags" onRetry={() => void tags.refetch()} />
      )}
      <ul className="tree">
        {(tags.data ?? []).map((tag: Tag) => (
          <li key={tag.id}>
            <Link
              className="pane-link"
              to="/library"
              search={{ ...search, tag: toggleTag(tag.id) }}
              aria-current={selectedTags.includes(tag.id) ? 'true' : undefined}
              onClick={onNavigate}
            >
              <span>{tag.name}</span>
              <span className="count">{tag.article_count}</span>
            </Link>
          </li>
        ))}
      </ul>
      <h2>{S.library.moreTitle}</h2>
      <ul className="tree">
        <li>
          <Link className="pane-link" to="/changes" onClick={onNavigate}>
            <span>{S.library.recentChanges}</span>
          </Link>
        </li>
        <li>
          <Link className="pane-link" to="/trash" onClick={onNavigate}>
            <span>{S.library.trash}</span>
          </Link>
        </li>
      </ul>
    </>
  );
}

// --- new article dialog ------------------------------------------------------------------------

function NewArticleDialog({
  open,
  onClose,
  folders,
  defaultFolder,
}: {
  open: boolean;
  onClose: () => void;
  folders: readonly Folder[];
  defaultFolder: string | undefined;
}) {
  const navigate = useNavigate();
  const client = useQueryClient();
  const announce = useAnnounce();
  const [title, setTitle] = useState('');
  const [folderId, setFolderId] = useState(defaultFolder ?? folders[0]?.id ?? '');
  const [language, setLanguage] = useState<Language>('en');
  const titleField = useRef<HTMLInputElement>(null);
  const [titleError, setTitleError] = useState<string | undefined>();
  const [serverError, setServerError] = useState<ApiError | null>(null);
  // One key per dialog opening: a retried create after a lost response never duplicates.
  const [key, setKey] = useState(newIdempotencyKey);
  useResetOnChange(open, (isOpen) => {
    if (!isOpen) return;
    setTitle('');
    setTitleError(undefined);
    setServerError(null);
    setKey(newIdempotencyKey());
    setFolderId(defaultFolder ?? folders[0]?.id ?? '');
  });

  const create = useMutation({
    mutationFn: () =>
      request<Article>('/articles', {
        method: 'POST',
        idempotencyKey: key,
        body: { title: title.trim(), language, home_folder_id: folderId },
      }),
    onSuccess: ({ data }) => {
      void client.invalidateQueries({ queryKey: ['articles'] });
      void client.invalidateQueries({ queryKey: keys.folders });
      onClose();
      announce(`Created “${data.title}”.`);
      void navigate({ to: '/articles/$articleId/edit', params: { articleId: data.id } });
    },
    onError: (error) => {
      setServerError(error instanceof ApiError ? error : null);
    },
  });

  const submit = (event: SyntheticEvent) => {
    event.preventDefault();
    if (title.trim() === '') {
      setTitleError(S.newArticle.titleRequired);
      titleField.current?.focus();
      return;
    }
    setTitleError(undefined);
    setServerError(null);
    create.mutate();
  };

  const fieldError = (path: string): string | undefined =>
    serverError?.items.find((item) => item.path === path)?.message;

  return (
    <Modal open={open} onClose={onClose} title={S.newArticle.title} testId="dlg-new">
      <form onSubmit={submit} noValidate>
        <ModalBody>
          <Field label={S.newArticle.titleLabel} error={titleError ?? fieldError('/title')}>
            {(props) => (
              <input
                {...props}
                ref={titleField}
                value={title}
                required
                data-autofocus
                onChange={(event) => {
                  setTitle(event.target.value);
                }}
              />
            )}
          </Field>
          <Field label={S.newArticle.folderLabel} error={fieldError('/home_folder_id')}>
            {(props) => (
              <select
                {...props}
                value={folderId}
                onChange={(event) => {
                  setFolderId(event.target.value);
                }}
              >
                {folders.map((folder) => (
                  <option key={folder.id} value={folder.id}>
                    {pathLabel(folder.path)}
                  </option>
                ))}
              </select>
            )}
          </Field>
          <Field label={S.newArticle.languageLabel}>
            {(props) => (
              <select
                {...props}
                value={language}
                onChange={(event) => {
                  setLanguage(event.target.value === 'de' ? 'de' : 'en');
                }}
              >
                <option value="en">{S.languages['en']}</option>
                <option value="de">{S.languages['de']}</option>
              </select>
            )}
          </Field>
          {folders.length === 0 && <p className="hint">{S.newArticle.noFolders}</p>}
          {serverError !== null &&
            fieldError('/title') === undefined &&
            fieldError('/home_folder_id') === undefined && (
              <ErrorBanner error={serverError} what="the new article" />
            )}
        </ModalBody>
        <div className="dialog__foot">
          <button className="btn" type="button" onClick={onClose}>
            {S.cancel}
          </button>
          <button
            className="btn btn--primary"
            type="submit"
            disabled={create.isPending || folders.length === 0}
          >
            {S.newArticle.create}
          </button>
        </div>
      </form>
    </Modal>
  );
}

// --- article rows ------------------------------------------------------------------------------

function ArticleRow({
  article,
  currentFolder,
}: {
  article: ArticleSummary;
  currentFolder: string | undefined;
}) {
  const crossListed = article.cross_listed === true && article.home_folder.id !== currentFolder;
  return (
    <li>
      <h2>
        <Link to="/articles/$articleId" params={{ articleId: article.id }} lang={article.language}>
          {article.title}
        </Link>
      </h2>
      {article.description !== '' && (
        <p className="desc" lang={article.language}>
          {article.description}
        </p>
      )}
      <div className="meta">
        {crossListed && <span className="chip chip--accent">{S.library.alsoListedHere}</span>}
        <span>
          {crossListed ? S.library.home(article.home_folder.name) : article.home_folder.name}
        </span>
        <span lang={article.language}>{languageName(article.language)}</span>
        <span>{S.library.updated(relativeTime(article.updated_at))}</span>
        {article.tags.length > 0 && (
          <ul className="chip-list" aria-label={S.library.tagsLabel}>
            {article.tags.map((tag) => (
              <li key={tag.id}>
                <Link className="chip" to="/library" search={{ tag: [tag.id] }}>
                  {tag.name}
                </Link>
              </li>
            ))}
          </ul>
        )}
      </div>
    </li>
  );
}

// --- screen ------------------------------------------------------------------------------------

export function LibraryScreen({ search }: { search: LibrarySearch }) {
  const announce = useAnnounce();
  const navigate = useNavigate();
  const desktop = useIsDesktop();
  const [paneOpen, setPaneOpen] = useState(true);
  const [sheetOpen, setSheetOpen] = useState(false);
  const [newOpen, setNewOpen] = useState(false);
  const folders = useFolders();
  const filters: ArticleFilters = {
    folder: search.folder,
    descendants: search.descendants !== false,
    tags: search.tag ?? [],
    sort: search.sort === 'title' ? 'title' : '-updated_at',
  };
  const list = useArticleList(filters);
  const articles = flatten(list.data);
  const folder = (folders.data ?? []).find((f) => f.id === search.folder);
  const heading = folder?.name ?? S.library.title;
  usePageTitle(heading, announce);
  const filtered = search.folder !== undefined || (search.tag?.length ?? 0) > 0;
  const hasMore = list.hasNextPage;

  const clearFilters = (): void => {
    void navigate({ to: '/library', search: {} });
  };

  return (
    <div className="page">
      <div className="page__head">
        <h1 tabIndex={-1}>{heading}</h1>
        {!desktop && (
          <button
            className="btn"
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
            className="btn"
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
        <button
          className="btn btn--primary"
          type="button"
          onClick={() => {
            setNewOpen(true);
          }}
        >
          <Icon name="plus" />
          {S.library.newArticle}
        </button>
      </div>

      <div
        className="layout layout--panes"
        data-pane-left={desktop && paneOpen ? 'open' : 'closed'}
      >
        {desktop && paneOpen && (
          <aside className="pane pane--left" id="browse-pane" aria-label={S.library.paneLabel}>
            <BrowsePane search={search} />
          </aside>
        )}
        <div>
          <nav className="breadcrumb" aria-label={S.library.breadcrumb}>
            <ol>
              <li>
                {folder === undefined ? (
                  <span aria-current="page">{S.library.title}</span>
                ) : (
                  <Link to="/library">{S.library.title}</Link>
                )}
              </li>
              {folder?.path.map((step, index) => (
                <li
                  key={step.id}
                  {...(index === folder.path.length - 1 ? { 'aria-current': 'page' as const } : {})}
                >
                  {index === folder.path.length - 1 ? (
                    step.name
                  ) : (
                    <Link to="/library" search={{ folder: step.id }}>
                      {step.name}
                    </Link>
                  )}
                </li>
              ))}
            </ol>
          </nav>
          <div className="toolbar" role="group" aria-label={S.library.listOptions}>
            <p className="meta">
              {list.isSuccess ? `${S.library.count(articles.length)}${hasMore ? '+' : ''}` : ''}
            </p>
            <span className="topbar__spacer" />
            <div className="field field--inline">
              <label htmlFor="sort">{S.library.sort}</label>
              <select
                id="sort"
                value={search.sort ?? 'updated'}
                onChange={(event) => {
                  void navigate({
                    to: '/library',
                    search: {
                      ...search,
                      sort: event.target.value === 'title' ? 'title' : undefined,
                    },
                  });
                }}
              >
                <option value="updated">{S.library.sortUpdated}</option>
                <option value="title">{S.library.sortTitle}</option>
              </select>
            </div>
          </div>

          {list.isError && (
            <ErrorBanner
              error={list.error}
              what="the library"
              onRetry={() => void list.refetch()}
            />
          )}
          {list.isPending && <Skeleton label={S.library.loadingList} />}
          {list.isSuccess && articles.length === 0 && !filtered && (
            <Empty title={S.library.emptyTitle}>
              <p>{S.library.emptyBody}</p>
              <button
                className="btn btn--primary"
                type="button"
                onClick={() => {
                  setNewOpen(true);
                }}
              >
                <Icon name="plus" />
                {S.library.newArticle}
              </button>
            </Empty>
          )}
          {list.isSuccess && articles.length === 0 && filtered && (
            <Empty title={S.library.emptyFolderTitle}>
              <p>{S.library.emptyFolderBody}</p>
              <button className="btn" type="button" onClick={clearFilters}>
                {S.library.showAll}
              </button>
            </Empty>
          )}
          {articles.length > 0 && (
            <ul
              className="rows"
              aria-label={S.library.articlesIn(heading)}
              aria-busy={list.isFetching && !list.isFetchingNextPage}
            >
              {articles.map((article) => (
                <ArticleRow key={article.id} article={article} currentFolder={search.folder} />
              ))}
            </ul>
          )}
          {list.isSuccess && articles.length > 0 && (
            <p className="meta">
              {hasMore ? (
                <button
                  className="btn"
                  type="button"
                  disabled={list.isFetchingNextPage}
                  onClick={() => void list.fetchNextPage()}
                >
                  {S.library.loadMore}
                </button>
              ) : (
                <span>{S.library.endOfList}</span>
              )}
            </p>
          )}
        </div>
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
          <BrowsePane
            search={search}
            onNavigate={() => {
              setSheetOpen(false);
            }}
          />
        </ModalBody>
      </Modal>
      <NewArticleDialog
        open={newOpen}
        onClose={() => {
          setNewOpen(false);
        }}
        folders={folders.data ?? []}
        defaultFolder={search.folder}
      />
    </div>
  );
}
