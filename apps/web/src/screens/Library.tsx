// Library: the article list of the Library area, with its folders, tags and first-run guidance
// (docs/design/knowledge-ui/README.md §4.1). The frame and sidebar are `LibraryFrame.tsx`.
import { useRef, useState, type SyntheticEvent } from 'react';

import { Link, useNavigate } from '../app/nav.tsx';
import { useMutation, useQueryClient } from '@tanstack/react-query';

import { Modal, ModalBody } from '../components/Modal.tsx';
import { Empty, ErrorBanner, Field, Icon, Skeleton, useAnnounce } from '../components/ui.tsx';
import { ApiError, newIdempotencyKey, request } from '../lib/api.ts';
import { languageName, pathLabel, relativeTime } from '../lib/format.ts';
import { usePageTitle, useResetOnChange } from '../lib/hooks.ts';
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

import { LibraryFrame, type LibrarySearch } from './LibraryFrame.tsx';
import { NewFolderDialog } from './NewFolderDialog.tsx';

export type { LibrarySearch } from './LibraryFrame.tsx';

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

// --- new article dialog ------------------------------------------------------------------------

function NewArticleDialog({
  open,
  onClose,
  folders,
  defaultFolder,
  onNewFolder,
}: {
  open: boolean;
  onClose: () => void;
  folders: readonly Folder[];
  defaultFolder: string | undefined;
  onNewFolder: () => void;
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
    setFolderId(
      defaultFolder !== undefined && folders.some((f) => f.id === defaultFolder)
        ? defaultFolder
        : (folders[0]?.id ?? ''),
    );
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

  const submit = (event: SyntheticEvent): void => {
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

  // No folder yet: the way forward is the folder dialog, not a form that cannot be sent.
  if (open && folders.length === 0) {
    return (
      <Modal
        open={open}
        onClose={onClose}
        title={S.newArticle.createFolderFirst}
        testId="dlg-new"
        footer={
          <>
            <button className="btn" type="button" onClick={onClose}>
              {S.cancel}
            </button>
            <button
              className="btn btn--primary"
              type="button"
              data-autofocus
              onClick={() => {
                onClose();
                onNewFolder();
              }}
            >
              {S.newArticle.newFolderInstead}
            </button>
          </>
        }
      >
        <ModalBody>
          <p>{S.newArticle.noFolders}</p>
        </ModalBody>
      </Modal>
    );
  }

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
          <div className="field-row">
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
          </div>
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
          <button className="btn btn--primary" type="submit" disabled={create.isPending}>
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

// --- the list options: filters belong to the list, not to the navigation ----------------------

function TagFilter({ search, tags }: { search: LibrarySearch; tags: readonly Tag[] }) {
  const navigate = useNavigate();
  const selected = search.tag ?? [];
  if (tags.length === 0) return null;
  return (
    <div className="filter-row" role="group" aria-label={S.library.tagsTitle}>
      <span className="filter-row__label" id="tag-filter-label">
        {S.library.tagsTitle}
      </span>
      <ul className="chip-list">
        {tags.map((tag) => {
          const on = selected.includes(tag.id);
          return (
            <li key={tag.id}>
              <button
                type="button"
                className="filter-chip"
                aria-pressed={on}
                onClick={() => {
                  const next = on ? selected.filter((t) => t !== tag.id) : [...selected, tag.id];
                  void navigate({
                    to: '/library',
                    search: { ...search, tag: next.length === 0 ? undefined : next },
                  });
                }}
              >
                {on && <Icon name="check" />}
                {tag.name}
                <span className="count">{tag.article_count}</span>
              </button>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

// --- screen ------------------------------------------------------------------------------------

export function LibraryScreen({ search }: { search: LibrarySearch }) {
  const announce = useAnnounce();
  const navigate = useNavigate();
  const [newOpen, setNewOpen] = useState(false);
  const [folderDialog, setFolderDialog] = useState<{ open: boolean; thenArticle: boolean }>({
    open: false,
    thenArticle: false,
  });
  // The folder a just-created folder or the current view suggests for the next article.
  const [articleFolder, setArticleFolder] = useState<string | undefined>();
  const folders = useFolders();
  const tags = useTags();
  const filters: ArticleFilters = {
    folder: search.folder,
    descendants: search.descendants !== false,
    tags: search.tag ?? [],
    sort: search.sort === 'title' ? 'title' : '-updated_at',
  };
  const list = useArticleList(filters);
  const articles = flatten(list.data);
  const folderList = folders.data ?? [];
  const folder = folderList.find((f) => f.id === search.folder);
  const heading = folder?.name ?? S.library.title;
  usePageTitle(heading, announce);
  const hasTagFilter = (search.tag?.length ?? 0) > 0;
  const filtered = search.folder !== undefined || hasTagFilter;
  const hasMore = list.hasNextPage;
  const noFolders = folders.isSuccess && folderList.length === 0;
  const hasChildren = folder !== undefined && folder.child_count > 0;

  const clearFilters = (): void => {
    void navigate({ to: '/library', search: {} });
  };
  const openNewFolder = (thenArticle = false): void => {
    setFolderDialog({ open: true, thenArticle });
  };
  const openNewArticle = (): void => {
    setArticleFolder(undefined);
    // An empty library has no folder to put an article in: start with the folder, then continue.
    if (noFolders) openNewFolder(true);
    else setNewOpen(true);
  };

  const newArticleButton = (primary: boolean) => (
    <button
      className={primary ? 'btn btn--primary' : 'btn'}
      type="button"
      onClick={openNewArticle}
      data-testid="new-article"
    >
      <Icon name="plus" />
      {S.library.newArticle}
    </button>
  );

  return (
    <LibraryFrame
      view="articles"
      title={heading}
      search={search}
      onNewFolder={() => {
        openNewFolder(false);
      }}
      actions={
        <>
          <button
            className="btn"
            type="button"
            onClick={() => {
              openNewFolder(false);
            }}
            data-testid="new-folder"
          >
            <Icon name="folder" />
            {S.library.newFolder}
          </button>
          {newArticleButton(true)}
        </>
      }
    >
      {folder !== undefined && (
        <nav className="breadcrumb" aria-label={S.library.breadcrumb}>
          <ol>
            <li>
              <Link to="/library">{S.library.title}</Link>
            </li>
            {folder.path.map((step, index) => (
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
      )}

      {/* An empty, unfiltered library has nothing to count or sort: the guidance below is enough. */}
      <div
        className="list-head"
        role="group"
        aria-label={S.library.listOptions}
        hidden={list.isSuccess && articles.length === 0 && !filtered}
      >
        <p className="list-head__count" role="status">
          {list.isSuccess ? `${S.library.count(articles.length)}${hasMore ? '+' : ''}` : ''}
        </p>
        <div className="list-head__options">
          {hasChildren && (
            <label className="check">
              <input
                type="checkbox"
                checked={search.descendants !== false}
                onChange={(event) => {
                  void navigate({
                    to: '/library',
                    search: { ...search, descendants: event.target.checked ? undefined : false },
                  });
                }}
              />
              <span>{S.library.includeSubfolders}</span>
            </label>
          )}
          <div className="field field--inline">
            <label htmlFor="sort">{S.library.sort}</label>
            <select
              id="sort"
              value={search.sort ?? 'updated'}
              onChange={(event) => {
                void navigate({
                  to: '/library',
                  search: { ...search, sort: event.target.value === 'title' ? 'title' : undefined },
                });
              }}
            >
              <option value="updated">{S.library.sortUpdated}</option>
              <option value="title">{S.library.sortTitle}</option>
            </select>
          </div>
        </div>
      </div>
      <TagFilter search={search} tags={tags.data ?? []} />

      {list.isError && (
        <ErrorBanner error={list.error} what="the library" onRetry={() => void list.refetch()} />
      )}
      {(list.isPending || folders.isPending) && <Skeleton label={S.library.loadingList} />}
      {list.isSuccess && folders.isSuccess && articles.length === 0 && !filtered && (
        <Empty title={noFolders ? S.library.emptyTitle : S.library.emptyArticlesTitle}>
          <p>{noFolders ? S.library.emptyBody : S.library.emptyArticlesBody}</p>
          {noFolders ? (
            <button
              className="btn btn--primary"
              type="button"
              onClick={() => {
                openNewFolder(true);
              }}
              data-testid="first-folder"
            >
              <Icon name="folder" />
              {S.library.emptyFirstFolderCta}
            </button>
          ) : (
            newArticleButton(true)
          )}
        </Empty>
      )}
      {list.isSuccess && articles.length === 0 && filtered && (
        <Empty
          title={
            folder !== undefined && !hasTagFilter
              ? S.library.emptyNewFolderTitle
              : S.library.emptyFolderTitle
          }
        >
          <p>
            {folder !== undefined && !hasTagFilter
              ? S.library.emptyNewFolderBody
              : S.library.emptyFolderBody}
          </p>
          <div className="empty__actions">
            {folder !== undefined && !hasTagFilter && newArticleButton(true)}
            <button className="btn" type="button" onClick={clearFilters}>
              {S.library.showAll}
            </button>
          </div>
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

      <NewFolderDialog
        open={folderDialog.open}
        onClose={() => {
          setFolderDialog((state) => ({ ...state, open: false }));
        }}
        folders={folderList}
        defaultParent={search.folder}
        first={noFolders}
        continueTo={folderDialog.thenArticle}
        onCreated={(created) => {
          void navigate({ to: '/library', search: { folder: created.id } });
          if (folderDialog.thenArticle) {
            setArticleFolder(created.id);
            setNewOpen(true);
          }
        }}
      />
      <NewArticleDialog
        open={newOpen}
        onClose={() => {
          setNewOpen(false);
        }}
        folders={folderList}
        defaultFolder={articleFolder ?? search.folder}
        onNewFolder={() => {
          openNewFolder(true);
        }}
      />
    </LibraryFrame>
  );
}
