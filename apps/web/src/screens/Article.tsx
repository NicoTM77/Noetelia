// Article reading: reading-first view with progressive detail, outline, related items and
// sources (docs/design/knowledge-ui/README.md §4.2).
import { useId, useMemo, useState, type ReactNode } from 'react';

import type { BlockNode } from '@noetelia/content';
import { Link, useLocation } from '../app/nav.tsx';
import { useQuery } from '@tanstack/react-query';

import { Modal, ModalBody } from '../components/Modal.tsx';
import { Empty, ErrorBanner, Icon, Skeleton, useAnnounce } from '../components/ui.tsx';
import { getJson, isApiError } from '../lib/api.ts';
import { languageName, principalName, relativeTime } from '../lib/format.ts';
import { useMediaQuery, usePageTitle, useIsDesktop, useScrollToHash } from '../lib/hooks.ts';
import {
  READING_WIDTHS,
  isReadingWidth,
  setReadingWidth,
  useReadingWidth,
} from '../lib/settings.ts';
import { S } from '../lib/strings.ts';
import type { Article, EntityLink, Page, Section, SourceSummary } from '../lib/types.ts';
import { canTrash, useArticle, useSession } from '../lib/queries.ts';
import { Blocks, SectionView } from '../render/Reader.tsx';
import { makeEnv, ReaderEnvContext, type CiteUse, type ReaderEnv } from '../render/env.ts';

import { MoveToTrashDialog } from './MoveToTrashDialog.tsx';
import { SectionSummaryDialog, type SummaryTarget } from './SectionSummary.tsx';

interface RelationshipItem {
  id: string;
  type: string;
  source: EntityLink;
  target: EntityLink;
  strength: 'essential' | 'helpful' | null;
}

const RELATION_NAMES: Record<string, string> = {
  prerequisite_of: 'prerequisite',
  follow_up: 'follow-up',
  related: 'related',
  specializes: 'specializes',
  part_of: 'part of',
  example_of: 'example of',
  contrasts_with: 'contrasts with',
  references: 'references',
};

function useRelationships(articleId: string) {
  return useQuery({
    queryKey: ['relationships', articleId],
    queryFn: () =>
      getJson<Page<RelationshipItem>>('/relationships', {
        query: { entity_id: articleId, direction: 'both', limit: 100 },
      }),
  });
}

function EntityRef({ link, chip }: { link: EntityLink; chip?: string | undefined }) {
  const label = link.title ?? '…';
  const body = (
    <>
      <span>{label}</span>
      {chip !== undefined && <span className="chip">{chip}</span>}
    </>
  );
  if (link.state !== 'live') {
    return (
      <span className="pane-link link-broken">
        {body} (
        {link.state === 'trashed' ? S.article.unavailableTrash : S.article.unavailableMissing})
      </span>
    );
  }
  if (link.entity_type === 'article') {
    return (
      <Link className="pane-link" to="/articles/$articleId" params={{ articleId: link.id }}>
        {body}
      </Link>
    );
  }
  if (link.entity_type === 'section') {
    return (
      <Link className="pane-link" to="/sections/$sectionId" params={{ sectionId: link.id }}>
        {body}
      </Link>
    );
  }
  return <span className="pane-link">{body}</span>;
}

function ContextPane({ article, env }: { article: Article; env: ReaderEnv }) {
  const relationships = useRelationships(article.id);
  const items = relationships.data?.items ?? [];
  const groups: { title: string; entries: { link: EntityLink; chip?: string | undefined }[] }[] =
    [];
  const prerequisites = items
    .filter((r) => r.type === 'prerequisite_of' && r.target.id === article.id)
    .map((r) => ({ link: r.source, chip: r.strength ?? undefined }));
  const followUps = items
    .filter(
      (r) => (r.type === 'prerequisite_of' || r.type === 'follow_up') && r.source.id === article.id,
    )
    .map((r) => ({ link: r.target, chip: r.type === 'follow_up' ? 'follow-up' : undefined }));
  const related = items
    .filter((r) => !['prerequisite_of', 'follow_up'].includes(r.type))
    .map((r) => ({
      link: r.source.id === article.id ? r.target : r.source,
      chip: RELATION_NAMES[r.type],
    }));
  if (prerequisites.length > 0) groups.push({ title: 'Prerequisites', entries: prerequisites });
  if (followUps.length > 0) groups.push({ title: 'Follow-ups', entries: followUps });
  if (related.length > 0) groups.push({ title: 'Related', entries: related });
  const cited = [...env.citeNumbers.entries()].sort((a, b) => a[1] - b[1]);

  return (
    <>
      {relationships.isError && (
        <ErrorBanner
          error={relationships.error}
          what="related articles"
          onRetry={() => void relationships.refetch()}
        />
      )}
      {groups.length === 0 && !relationships.isError && (
        <p className="meta">{S.article.paneNote}</p>
      )}
      {groups.map((group) => (
        <section key={group.title}>
          <h2>{group.title}</h2>
          <ul className="tree">
            {group.entries.map((entry) => (
              <li key={`${entry.link.id}-${entry.chip ?? ''}`}>
                <EntityRef link={entry.link} chip={entry.chip} />
              </li>
            ))}
          </ul>
        </section>
      ))}
      <section>
        <h2>{S.article.sourcesInPane}</h2>
        {cited.length === 0 ? (
          <p className="meta">{S.article.noSources}</p>
        ) : (
          <ul className="tree">
            {cited.map(([sourceId, n]) => (
              <li key={sourceId}>
                <a className="pane-link" href={`#source-${String(n)}`}>
                  <span>{sourceTitle(env.sources.get(sourceId))}</span>
                </a>
              </li>
            ))}
          </ul>
        )}
      </section>
    </>
  );
}

function sourceTitle(source: SourceSummary | undefined): string {
  if (source === undefined) return 'Unavailable source';
  const author = source.authors[0];
  return `${author === undefined ? source.title : `${author}${source.authors.length > 1 ? ' et al.' : ''}`}${source.year === null ? '' : ` (${String(source.year)})`}`;
}

interface OutlineNode {
  readonly section: Section;
  readonly children: OutlineNode[];
}

/** `##` nests under `#`, `###` under `##`: the sections in order, as a tree by `depth`. */
export function outlineTree(sections: readonly Section[]): OutlineNode[] {
  const roots: OutlineNode[] = [];
  const stack: OutlineNode[] = [];
  for (const section of sections) {
    const node: OutlineNode = { section, children: [] };
    while (stack.length > 0 && (stack[stack.length - 1]?.section.depth ?? 0) >= section.depth) {
      stack.pop();
    }
    const parent = stack[stack.length - 1];
    if (parent === undefined) roots.push(node);
    else parent.children.push(node);
    stack.push(node);
  }
  return roots;
}

function OutlineItems({
  nodes,
  onNavigate,
}: {
  nodes: readonly OutlineNode[];
  onNavigate?: (() => void) | undefined;
}) {
  return (
    <ul>
      {nodes.map(({ section, children }) => (
        <li key={section.id}>
          <a
            className="pane-link"
            href={`#section-${section.id}`}
            onClick={onNavigate}
            data-depth={section.depth}
          >
            <span>{section.title}</span>
          </a>
          {children.length > 0 && <OutlineItems nodes={children} onNavigate={onNavigate} />}
        </li>
      ))}
    </ul>
  );
}

function OutlinePane({ article, onNavigate }: { article: Article; onNavigate?: () => void }) {
  if (article.sections.length === 0) return <p className="meta">{S.article.noOutline}</p>;
  const tree = outlineTree(article.sections);
  return (
    <>
      <h2>{S.article.onThisPage}</h2>
      <ul className="tree tree--outline">
        {article.tldr !== null && (
          <li>
            <a className="pane-link" href="#tldr" onClick={onNavigate}>
              <span>{S.article.tldr}</span>
            </a>
          </li>
        )}
        {tree.map(({ section, children }) => (
          <li key={section.id}>
            <a
              className="pane-link"
              href={`#section-${section.id}`}
              onClick={onNavigate}
              data-depth={section.depth}
            >
              <span>{section.title}</span>
            </a>
            {children.length > 0 && <OutlineItems nodes={children} onNavigate={onNavigate} />}
          </li>
        ))}
        <li>
          <a className="pane-link" href="#sources" onClick={onNavigate}>
            <span>{S.article.sources}</span>
          </a>
        </li>
      </ul>
    </>
  );
}

/**
 * Where, and how, this article cites the source: each distinct kind and pinpoint on its own line,
 * so a source cited on p. 12 and again on pp. 15–17 shows both. Nothing is listed for a source
 * that is cited once as a paraphrase without a pinpoint: there is nothing more to say.
 */
function SourceUses({ uses }: { uses: readonly CiteUse[] }) {
  const informative = uses.some(
    (use) => use.locator !== '' || use.note !== null || use.kind !== 'paraphrase',
  );
  if (!informative) return null;
  return (
    <ul className="source-uses" aria-label={S.article.citedAs}>
      {uses.map((use) => (
        <li key={`${use.kind}|${use.locator}|${use.note ?? ''}`} data-kind={use.kind}>
          <span className="source-uses__kind">{S.article.useKinds[use.kind] ?? use.kind}</span>
          {use.locator !== '' && <span className="source-uses__where">{use.locator}</span>}
          {use.note !== null && <span className="meta">{S.article.useNote(use.note)}</span>}
          {use.count > 1 && <span className="meta">{S.article.useCount(use.count)}</span>}
        </li>
      ))}
    </ul>
  );
}

function SourcesList({ env, article }: { env: ReaderEnv; article: Article }) {
  const cited = [...env.citeNumbers.entries()].sort((a, b) => a[1] - b[1]);
  if (cited.length === 0 && article.coverage.eligible === 0) return null;
  return (
    <section aria-labelledby="sources" className="sources">
      <h2 id="sources">{S.article.sources}</h2>
      {article.coverage.eligible > 0 && (
        <p className="meta">
          {S.article.coverage(article.coverage.cited, article.coverage.eligible)}
        </p>
      )}
      {cited.length > 0 && (
        <ol>
          {cited.map(([sourceId, n]) => {
            const source = env.sources.get(sourceId);
            return (
              <li key={sourceId} id={`source-${String(n)}`} tabIndex={-1} value={n}>
                {source === undefined ? (
                  'Unavailable source'
                ) : (
                  <>
                    {source.authors.length > 0
                      ? `${source.authors.join(', ').replace(/\.$/, '')}. `
                      : ''}
                    {source.year === null ? '' : `(${String(source.year)}). `}
                    <i>{source.title}</i>.
                    {source.url !== null && isHttpUrl(source.url) && (
                      <>
                        {' '}
                        <a
                          href={source.url}
                          target="_blank"
                          rel="noopener noreferrer"
                          referrerPolicy="no-referrer"
                        >
                          {hostOf(source.url)}
                        </a>
                      </>
                    )}
                    <SourceUses uses={env.citeUses.get(sourceId) ?? []} />
                  </>
                )}
              </li>
            );
          })}
        </ol>
      )}
    </section>
  );
}

function isHttpUrl(url: string): boolean {
  try {
    return ['http:', 'https:'].includes(new URL(url).protocol);
  } catch {
    return false;
  }
}

function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

/** Article body: TL;DR, then every section, in the order of the contract. */
export function ArticleBody({
  article,
  detail,
  onEditSummary,
}: {
  article: Article;
  detail: 'summary' | 'full';
  /** Present in reading mode: the section whose summary is to be written or changed. */
  onEditSummary?: ((section: Section) => void) | undefined;
}) {
  const allBlocks = useMemo<BlockNode[]>(
    () => [
      ...(article.tldr?.ast.children ?? []),
      ...article.sections.flatMap((section) => [
        ...(section.summary?.ast.children ?? []),
        ...section.body.ast.children,
      ]),
    ],
    [article],
  );
  const env = useMemo(
    () => makeEnv(article.included, allBlocks, { language: article.language }),
    [article, allBlocks],
  );
  return (
    <ReaderEnvContext.Provider value={env}>
      <div className="reader" data-detail={detail} lang={article.language}>
        {article.tldr !== null && article.tldr.ast.children.length > 0 && (
          <section className="tldr" aria-labelledby="tldr">
            <h2 id="tldr">{S.article.tldr}</h2>
            <Blocks blocks={article.tldr.ast.children} />
          </section>
        )}
        {article.sections.map((section) => (
          <SectionView
            key={section.id}
            anchor
            action={
              onEditSummary === undefined ? undefined : (
                <button
                  className="btn btn--quiet btn--sm section__action"
                  type="button"
                  data-testid="edit-summary"
                  onClick={() => {
                    onEditSummary(section);
                  }}
                >
                  <Icon name="edit" />
                  {section.summary === null ? S.article.addSummary : S.article.editSummary}
                  <span className="visually-hidden"> {S.article.summaryOf(section.title)}</span>
                </button>
              )
            }
            section={{
              id: section.id,
              title: section.title,
              depth: section.depth,
              summary: section.summary?.ast.children ?? null,
              body: section.body.ast.children,
              language: section.language,
            }}
          />
        ))}
        {article.sections.length === 0 && article.tldr === null && (
          <p className="meta">{S.article.emptyArticle}</p>
        )}
        <SourcesList env={env} article={article} />
      </div>
    </ReaderEnvContext.Provider>
  );
}

function PaneToggle({
  open,
  controls,
  labelOpen,
  labelClosed,
  onToggle,
}: {
  open: boolean;
  controls: string;
  labelOpen: string;
  labelClosed: string;
  onToggle: () => void;
}) {
  // Open: accent tint, accent outline and a bar under the label. Closed: neutral outline. The
  // label also changes ("Hide outline" / "Outline") and `aria-expanded` carries the state, so
  // the colour is never the only signal.
  return (
    <button
      className="btn btn--toggle"
      type="button"
      aria-expanded={open}
      aria-controls={controls}
      data-open={open}
      onClick={onToggle}
    >
      <Icon name="panel" />
      <span>{open ? labelOpen : labelClosed}</span>
    </button>
  );
}

function ReadingWidthSelect() {
  const width = useReadingWidth();
  const id = useId();
  return (
    <span className="article-view__width" data-desktop-only>
      <label htmlFor={id}>{S.article.readingWidth}</label>
      <select
        id={id}
        value={width}
        data-testid="reading-width"
        onChange={(event) => {
          const next = event.target.value;
          if (isReadingWidth(next)) setReadingWidth(next);
        }}
      >
        {READING_WIDTHS.map((choice) => (
          <option key={choice} value={choice}>
            {S.article.widths[choice] ?? choice}
          </option>
        ))}
      </select>
    </span>
  );
}

export function ArticleNotAvailable(): ReactNode {
  return (
    <div className="page">
      <Empty title={S.article.notFoundTitle}>
        <p>{S.article.notFoundBody}</p>
        <Link className="btn" to="/library">
          {S.article.backToLibrary}
        </Link>
      </Empty>
    </div>
  );
}

export function ArticleScreen({ articleId }: { articleId: string }) {
  const query = useArticle(articleId);
  const announce = useAnnounce();
  const desktop = useIsDesktop();
  // Both side panels fit beside the article from 80rem (about 570 px of article at that width).
  // Narrower desktop windows keep one panel at a time: opening the second closes the first.
  const wide = useMediaQuery('(min-width: 80rem)');
  const [detail, setDetail] = useState<'summary' | 'full'>('full');
  const [outlineOpen, setOutlineOpen] = useState(false);
  const [contextOpen, setContextOpen] = useState(false);
  const [summaryTarget, setSummaryTarget] = useState<SummaryTarget | null>(null);
  const [trashOpen, setTrashOpen] = useState(false);
  const mayTrash = canTrash(useSession().data);
  const width = useReadingWidth();
  const { hash } = useLocation();
  const article = query.data?.data;
  // A link to `#section-…` lands on that heading once the article has been fetched and drawn.
  useScrollToHash(hash, query.isSuccess);
  usePageTitle(article?.title ?? (query.isError ? S.article.notFoundTitle : undefined), announce);

  if (query.isPending) {
    return (
      <div className="page">
        <Skeleton rows={4} label={S.loading} />
      </div>
    );
  }
  if (query.isError) {
    if (isApiError(query.error) && query.error.code === 'not_found') return <ArticleNotAvailable />;
    return (
      <div className="page">
        <ErrorBanner error={query.error} what="the article" onRetry={() => void query.refetch()} />
      </div>
    );
  }
  const data = query.data.data;
  const latest = data.latest_revision;
  const toggleOutline = (): void => {
    setOutlineOpen((open) => !open);
    if (desktop && !wide) setContextOpen(false);
  };
  const toggleContext = (): void => {
    setContextOpen((open) => !open);
    if (desktop && !wide) setOutlineOpen(false);
  };
  const readerEnv = makeEnv(
    data.included,
    [
      ...(data.tldr?.ast.children ?? []),
      ...data.sections.flatMap((s) => [...(s.summary?.ast.children ?? []), ...s.body.ast.children]),
    ],
    { language: data.language },
  );

  const withSummary = data.sections.some((section) => section.summary !== null);
  const editSummary = (section: Section): void => {
    setSummaryTarget({ articleId: data.id, section });
  };

  return (
    <div className="page page--reading">
      <div
        className="reading-layout"
        id="reading-layout"
        data-outline={desktop && outlineOpen ? 'open' : 'closed'}
        data-context={desktop && contextOpen ? 'open' : 'closed'}
        data-width={width}
      >
        {desktop && outlineOpen && (
          <aside className="pane pane--outline" id="outline-pane" aria-label={S.article.outline}>
            <OutlinePane article={data} />
          </aside>
        )}
        <article className="reader-col">
          <header className="article-head">
            <nav className="breadcrumb breadcrumb--quiet" aria-label={S.article.breadcrumb}>
              <ol>
                <li>
                  <Link to="/library">{S.library.title}</Link>
                </li>
                {data.home_folder.path.map((step) => (
                  <li key={step.id}>
                    <Link to="/library" search={{ folder: step.id }}>
                      {step.name}
                    </Link>
                  </li>
                ))}
              </ol>
            </nav>
            <h1 className="reader-title" tabIndex={-1} lang={data.language}>
              {data.title}
            </h1>
            <p className="meta article-meta">
              {latest !== null ? (
                <span>
                  {S.article.edited(
                    relativeTime(latest.created_at),
                    principalName(latest.principal),
                  )}
                </span>
              ) : (
                <span>{S.library.updated(relativeTime(data.updated_at))}</span>
              )}
              {latest !== null && <span>{S.article.revision(latest.number)}</span>}
              <span lang={data.language}>{languageName(data.language)}</span>
            </p>
            <div className="article-bar">
              <div className="toolbar" role="group" aria-label={S.article.actions}>
                <Link
                  className="btn btn--primary"
                  to="/articles/$articleId/edit"
                  params={{ articleId }}
                >
                  <Icon name="edit" />
                  {S.article.edit}
                </Link>
                <Link className="btn" to="/articles/$articleId/history" params={{ articleId }}>
                  <Icon name="history" />
                  {S.article.history}
                </Link>
                {mayTrash && (
                  <button
                    className="btn"
                    type="button"
                    data-testid="move-to-trash"
                    onClick={() => {
                      setTrashOpen(true);
                    }}
                  >
                    <Icon name="trash" />
                    {S.article.moveToTrash}
                  </button>
                )}
              </div>
              <div className="toolbar" role="group" aria-label={S.article.panels}>
                <PaneToggle
                  open={outlineOpen}
                  controls={desktop ? 'outline-pane' : 'dlg-outline'}
                  labelOpen={S.article.hideOutline}
                  labelClosed={S.article.outline}
                  onToggle={toggleOutline}
                />
                <PaneToggle
                  open={contextOpen}
                  controls={desktop ? 'context-pane' : 'dlg-context'}
                  labelOpen={S.article.hideRelated}
                  labelClosed={S.article.related}
                  onToggle={toggleContext}
                />
              </div>
            </div>
            <div className="article-view" role="group" aria-label={S.article.detailGroup}>
              <span className="article-view__detail">
                <span className="meta" id="detail-label">
                  {S.article.detailLabel}
                </span>
                <span className="segmented" role="group" aria-labelledby="detail-label">
                  <button
                    type="button"
                    aria-pressed={detail === 'summary'}
                    onClick={() => {
                      setDetail('summary');
                      announce(S.article.announceSummaries);
                    }}
                  >
                    {S.article.summaries}
                  </button>
                  <button
                    type="button"
                    aria-pressed={detail === 'full'}
                    onClick={() => {
                      setDetail('full');
                      announce(S.article.announceFull);
                    }}
                  >
                    {S.article.fullDetail}
                  </button>
                </span>
              </span>
              <ReadingWidthSelect />
            </div>
            {detail === 'summary' && !withSummary && data.sections.length > 0 && (
              <p className="meta article-hint" data-testid="no-summaries">
                {S.article.noSummariesYet}
              </p>
            )}
          </header>
          <div className="reader-surface">
            <ArticleBody article={data} detail={detail} onEditSummary={editSummary} />
          </div>
        </article>
        {desktop && contextOpen && (
          <aside className="pane pane--context" id="context-pane" aria-label={S.article.related}>
            <ContextPane article={data} env={readerEnv} />
          </aside>
        )}
      </div>

      {mayTrash && (
        <MoveToTrashDialog
          open={trashOpen}
          onClose={() => {
            setTrashOpen(false);
          }}
          target={{
            id: data.id,
            title: data.title,
            revision: query.data.revision ?? data.revision,
            homeFolderId: data.home_folder.id,
          }}
        />
      )}
      <SectionSummaryDialog
        target={summaryTarget}
        onClose={() => {
          setSummaryTarget(null);
        }}
      />
      <Modal
        open={!desktop && outlineOpen}
        onClose={() => {
          setOutlineOpen(false);
        }}
        title={S.article.outline}
        variant="drawer-start"
        showClose
        testId="dlg-outline"
      >
        <ModalBody>
          <OutlinePane
            article={data}
            onNavigate={() => {
              setOutlineOpen(false);
            }}
          />
        </ModalBody>
      </Modal>
      <Modal
        open={!desktop && contextOpen}
        onClose={() => {
          setContextOpen(false);
        }}
        title={S.article.related}
        variant="drawer"
        showClose
        testId="dlg-context"
      >
        <ModalBody>
          <ContextPane article={data} env={readerEnv} />
        </ModalBody>
      </Modal>
    </div>
  );
}
