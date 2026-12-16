// The revisions of one article, section or source, with the diff of the selected revision
// (docs/design/knowledge-ui/README.md §4.5, D-051, D-052). Revert is per change and always adds a
// restoring revision; a stale restore (`412`) is never retried automatically. Recent changes
// (`Changes.tsx`) links here with `?revision=` to open on the revision that an entry names.
import { useMemo, useState } from 'react';

import { composeDocument } from '@noetelia/content';
import { Link, useNavigate } from '../app/nav.tsx';
import { useQuery, useQueryClient } from '@tanstack/react-query';

import { DiffView } from '../editor/DiffView.tsx';
import { Modal, ModalBody } from '../components/Modal.tsx';
import {
  Banner,
  Empty,
  ErrorBanner,
  Field,
  Icon,
  Skeleton,
  useAnnounce,
} from '../components/ui.tsx';
import { ApiError, request } from '../lib/api.ts';
import { changedCount, diffLines, withContext } from '../lib/diff.ts';
import { principalName, relativeTime } from '../lib/format.ts';
import { usePageTitle, useResetOnChange } from '../lib/hooks.ts';
import { flatten, keys, useArticle, useRevision, useRevisions, useSource } from '../lib/queries.ts';
import { S } from '../lib/strings.ts';
import type {
  ChangeClass,
  DryRunResult,
  Revision,
  RevisionSummary,
  Section,
} from '../lib/types.ts';

/** Composes the whole-article document source of an article snapshot (shared composer, P-1). */
export function snapshotSource(revision: Revision | undefined): string | undefined {
  const snapshot = revision?.snapshot as
    | {
        entity_type?: string;
        tldr?: { source: string } | null;
        sections?: {
          section_id: string;
          snapshot: {
            parent_id: string | null;
            position: number;
            title: string;
            body: { source: string };
          };
        }[];
        body?: { source: string };
        title?: string;
      }
    | undefined;
  if (snapshot === undefined) return undefined;
  if (snapshot.entity_type !== 'article' || snapshot.sections === undefined) {
    return snapshot.body?.source ?? snapshot.title ?? '';
  }
  const known = new Set(snapshot.sections.map((s) => s.section_id));
  const children = new Map<string | null, typeof snapshot.sections>();
  for (const section of snapshot.sections) {
    const parent =
      section.snapshot.parent_id !== null && known.has(section.snapshot.parent_id)
        ? section.snapshot.parent_id
        : null;
    children.set(parent, [...(children.get(parent) ?? []), section]);
  }
  const ordered: { level: number; title: string; body: string }[] = [];
  const visit = (parent: string | null, level: number): void => {
    const group = [...(children.get(parent) ?? [])].sort(
      (a, b) => a.snapshot.position - b.snapshot.position,
    );
    for (const section of group) {
      ordered.push({
        level: Math.min(level, 6),
        title: section.snapshot.title,
        body: section.snapshot.body.source,
      });
      visit(section.section_id, level + 1);
    }
  };
  visit(null, 1);
  return composeDocument({ tldr: snapshot.tldr?.source ?? null, sections: ordered });
}

function RevisionRow({
  revision,
  selected,
  onSelect,
}: {
  revision: RevisionSummary;
  selected: boolean;
  onSelect: () => void;
}) {
  return (
    <li>
      <a
        href={`#revision-${String(revision.number)}`}
        aria-current={selected ? 'true' : undefined}
        onClick={(event) => {
          event.preventDefault();
          onSelect();
        }}
      >
        <span>
          <strong>{S.article.revision(revision.number)}</strong> ·{' '}
          {revision.restores === null
            ? (S.history.classes[revision.change_class] ?? revision.change_class)
            : S.history.restoresRevision(revision.restores.number)}
        </span>
        <span className="meta">
          {relativeTime(revision.created_at)} · {principalName(revision.principal)}
          {revision.reason !== null ? ` · “${revision.reason}”` : ''}
        </span>
      </a>
    </li>
  );
}

function RevertDialog({
  open,
  onClose,
  revision,
  articleRevision,
  onReverted,
  onStale,
}: {
  open: boolean;
  onClose: () => void;
  revision: RevisionSummary | undefined;
  articleRevision: string;
  onReverted: (restored: Revision) => void;
  onStale: () => void;
}) {
  const [changeClass, setChangeClass] = useState<ChangeClass>('editorial');
  const [reason, setReason] = useState('');
  const [reasonError, setReasonError] = useState<string | undefined>();
  const [failure, setFailure] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [review, setReview] = useState<DryRunResult | null>(null);
  useResetOnChange(open, (isOpen) => {
    if (!isOpen) return;
    setReview(null);
    setFailure(null);
    setReasonError(undefined);
  });
  if (revision === undefined) return null;

  const body = {
    change_class: changeClass,
    ...(reason.trim() === '' ? {} : { reason: reason.trim() }),
  };
  const path = `/revisions/${revision.id}/revert`;

  const fail = (error: unknown): void => {
    setBusy(false);
    if (error instanceof ApiError && error.code === 'stale_revision') {
      onClose();
      onStale();
    } else if (error instanceof ApiError && error.status === 400 && error.items[0] !== undefined) {
      setFailure(error.items[0].message);
    } else if (error instanceof ApiError && error.code === 'state_conflict') {
      setFailure(error.items[0]?.message ?? S.errors.generic);
    } else {
      setFailure(S.errors.generic);
    }
  };

  const write = (token: string | undefined): void => {
    setBusy(true);
    request<Revision>(path, {
      method: 'POST',
      revision: articleRevision,
      body,
      ...(token === undefined ? {} : { headers: { 'X-Confirmation-Token': token } }),
    }).then(
      ({ data }) => {
        setBusy(false);
        onClose();
        onReverted(data);
      },
      (error: unknown) => {
        if (
          error instanceof ApiError &&
          error.code === 'state_conflict' &&
          (error.hasItem('confirmation_required') ||
            error.hasItem('dependents_require_confirmation') ||
            error.hasItem('confirmation_invalid'))
        ) {
          check();
          return;
        }
        fail(error);
      },
    );
  };

  const check = (): void => {
    setBusy(true);
    request<DryRunResult>(path, {
      method: 'POST',
      query: { dry_run: true },
      revision: articleRevision,
      body,
    }).then(({ data }) => {
      setBusy(false);
      if (
        data.warnings.length === 0 &&
        data.dependents.length === 0 &&
        !data.confirmation_required
      ) {
        write(undefined);
      } else {
        setReview(data);
      }
    }, fail);
  };

  const submit = (): void => {
    if (changeClass !== 'editorial' && reason.trim() === '') {
      setReasonError(S.save.reasonRequired);
      return;
    }
    setReasonError(undefined);
    setFailure(null);
    check();
  };

  return (
    <Modal
      open={open}
      onClose={() => {
        if (!busy) {
          setReview(null);
          setFailure(null);
          onClose();
        }
      }}
      title={S.history.restoreTitle(revision.number)}
      testId="dlg-revert"
      footer={
        <>
          <button className="btn" type="button" data-autofocus disabled={busy} onClick={onClose}>
            {S.cancel}
          </button>
          {review === null ? (
            <button className="btn btn--primary" type="button" disabled={busy} onClick={submit}>
              {S.history.restoreConfirm}
            </button>
          ) : (
            <button
              className="btn btn--primary"
              type="button"
              onClick={() => {
                write(review.confirmation_token);
              }}
            >
              {S.save.confirm}
            </button>
          )}
        </>
      }
    >
      <ModalBody>
        <p>{S.history.restoreBody(revision.number)}</p>
        {failure !== null && <Banner tone="danger" role="alert" title={failure} />}
        {review !== null ? (
          <>
            {review.warnings.length > 0 && (
              <ul>
                {review.warnings.map((w, index) => (
                  <li key={`${w.code}-${String(index)}`}>{w.message}</li>
                ))}
              </ul>
            )}
            {review.dependents.length > 0 && (
              <ul className="impact" aria-label="Effects">
                {review.dependents.map((d) => (
                  <li key={`${d.entity_type}-${d.kind}`}>{S.save.dependents(d.count, d.kind)}</li>
                ))}
              </ul>
            )}
            <p>{S.save.confirmBody}</p>
          </>
        ) : (
          <>
            <fieldset>
              <legend>
                <strong>{S.save.classLegend}</strong>
              </legend>
              {(['editorial', 'refined', 'superseded'] as const).map((value) => (
                <label className="choice" key={value}>
                  <input
                    type="radio"
                    name="revert-class"
                    checked={changeClass === value}
                    onChange={() => {
                      setChangeClass(value);
                    }}
                  />
                  <span>
                    <strong>{S.save[value]}</strong>
                  </span>
                  <span className="hint">{S.save[`${value}Hint` as 'editorialHint']}</span>
                </label>
              ))}
            </fieldset>
            <Field
              label={`${S.history.reasonLabel} ${changeClass === 'editorial' ? S.history.reasonOptional : S.save.reasonHint}`}
              error={reasonError}
            >
              {(props) => (
                <input
                  {...props}
                  value={reason}
                  maxLength={500}
                  onChange={(event) => {
                    setReason(event.target.value);
                  }}
                />
              )}
            </Field>
          </>
        )}
      </ModalBody>
    </Modal>
  );
}

export type HistoryEntity = 'article' | 'section' | 'source';

const ENTITY_WORD: Record<HistoryEntity, string> = {
  article: 'article',
  section: 'section',
  source: 'source',
};

/** The thing whose history is shown: its name, where it opens, and the token a revert needs. */
function useHistorySubject(entityType: HistoryEntity, entityId: string) {
  const article = useArticle(entityType === 'article' ? entityId : '');
  const section = useQuery({
    queryKey: keys.section(entityId),
    enabled: entityType === 'section',
    queryFn: () => request<Section>(`/sections/${entityId}`),
  });
  const source = useSource(entityType === 'source' ? entityId : '');
  const active = entityType === 'article' ? article : entityType === 'section' ? section : source;
  const data = active.data?.data;
  return {
    title: data?.title,
    revision: active.data?.revision ?? data?.revision ?? '',
    ready: active.data !== undefined,
    refetch: () => void active.refetch(),
    articleId: entityType === 'section' ? (section.data?.data.article_id ?? null) : null,
  };
}

/** The text that the diff compares: one string per revision, the same way for both sides. */
export function revisionText(
  entityType: HistoryEntity,
  revision: Revision | undefined,
): string | undefined {
  if (revision === undefined) return undefined;
  if (entityType === 'article') return snapshotSource(revision);
  const snapshot = revision.snapshot as {
    title?: string;
    summary?: { source: string } | null;
    body?: { source: string };
    type?: string;
    csl?: Record<string, unknown>;
    notes?: string | null;
  };
  if (entityType === 'section') {
    const summary = snapshot.summary?.source ?? '';
    return [
      `Title: ${snapshot.title ?? ''}`,
      ...(summary === '' ? [] : ['', 'Summary:', summary]),
      '',
      snapshot.body?.source ?? '',
    ].join('\n');
  }
  const csl = JSON.stringify(snapshot.csl ?? {}, null, 2);
  return [`Type: ${snapshot.type ?? ''}`, `Notes: ${snapshot.notes ?? ''}`, '', csl].join('\n');
}

export function HistoryScreen({
  entityType = 'article',
  entityId,
  revisionId,
}: {
  entityType?: HistoryEntity;
  entityId: string;
  /** The revision to open on (`?revision=`), for a link from Recent changes. */
  revisionId?: string | undefined;
}) {
  const announce = useAnnounce();
  const client = useQueryClient();
  const navigate = useNavigate();
  const subject = useHistorySubject(entityType, entityId);
  const revisions = useRevisions(entityId, entityType);
  const [classFilter, setClassFilter] = useState('');
  const [byFilter, setByFilter] = useState('');
  const [selected, setSelected] = useState<string | undefined>(revisionId);
  const [revertOpen, setRevertOpen] = useState(false);
  const [stale, setStale] = useState(false);
  const all = flatten(revisions.data);
  const title = subject.title;
  usePageTitle(title === undefined ? undefined : `${S.history.title}: ${title}`, announce);

  // A link from Recent changes can name a revision that is not on the first page: read on until
  // it is found (the list is bounded by the entity's own revisions).
  const wanted = selected ?? revisionId;
  const wantedKnown = wanted === undefined || all.some((r) => r.id === wanted);
  if (!wantedKnown && revisions.hasNextPage && !revisions.isFetchingNextPage) {
    void revisions.fetchNextPage();
  }

  const visible = all.filter(
    (r) =>
      (classFilter === '' || r.change_class === classFilter) &&
      (byFilter === '' ||
        (byFilter === 'session' ? r.principal.type === 'session' : r.principal.type !== 'session')),
  );
  const current = all.find((r) => r.id === selected) ?? visible[0];
  const index = current === undefined ? -1 : all.findIndex((r) => r.id === current.id);
  const previous = index >= 0 ? all[index + 1] : undefined;
  const selectedRevision = useRevision(current?.id);
  const previousRevision = useRevision(previous?.id);
  const after = revisionText(entityType, selectedRevision.data);
  const before = previous === undefined ? '' : revisionText(entityType, previousRevision.data);
  const diff = useMemo(
    () =>
      after === undefined || before === undefined ? null : withContext(diffLines(before, after), 3),
    [before, after],
  );
  const needsMore = previous === undefined && revisions.hasNextPage;
  const kind = ENTITY_WORD[entityType];

  const reload = (): void => {
    setStale(false);
    subject.refetch();
    void revisions.refetch();
  };

  const back =
    entityType === 'article' ? (
      <Link className="btn" to="/articles/$articleId" params={{ articleId: entityId }}>
        {S.history.back}
      </Link>
    ) : entityType === 'section' ? (
      <Link className="btn" to="/sections/$sectionId" params={{ sectionId: entityId }}>
        {S.history.backSection}
      </Link>
    ) : (
      <Link className="btn" to="/sources/$sourceId" params={{ sourceId: entityId }}>
        {S.history.backSource}
      </Link>
    );

  const select = (id: string): void => {
    setSelected(id);
    // The address names the revision, so the view can be linked and survives a reload.
    const target =
      entityType === 'article'
        ? { to: '/articles/$articleId/history', params: { articleId: entityId } }
        : entityType === 'section'
          ? { to: '/sections/$sectionId/history', params: { sectionId: entityId } }
          : { to: '/sources/$sourceId/history', params: { sourceId: entityId } };
    void navigate({ ...target, search: { revision: id }, replace: true });
  };

  return (
    <div className="page">
      <div className="page__head">
        <h1 tabIndex={-1}>
          {title === undefined ? S.history.title : `${S.history.title}: ${title}`}
        </h1>
        <div className="page__actions">{back}</div>
      </div>
      {title !== undefined && <p className="meta">{S.history.subtitle(kind, all.length)}</p>}
      <p className="meta">{S.history.numbering(kind)}</p>
      {stale && (
        <Banner
          tone="warning"
          role="alert"
          title={S.history.stale(kind)}
          actions={
            <button className="btn btn--sm" type="button" onClick={reload}>
              {S.history.reloadHistory}
            </button>
          }
        >
          <p>{S.history.staleBody}</p>
        </Banner>
      )}
      {revisions.isError && (
        <ErrorBanner
          error={revisions.error}
          what="the history"
          onRetry={() => void revisions.refetch()}
        />
      )}
      {revisions.isPending && <Skeleton label={S.loading} />}
      {revisions.isSuccess && all.length === 0 && <Empty title={S.history.noEarlier} />}
      {all.length > 0 && (
        <div className="history">
          <div>
            <h2 className="visually-hidden">{S.history.revisions}</h2>
            <div
              className="filters filters--history"
              role="group"
              aria-label={S.history.filterLabel}
            >
              <div className="field">
                <label htmlFor="h-class">{S.history.changeClass}</label>
                <select
                  id="h-class"
                  value={classFilter}
                  onChange={(event) => {
                    setClassFilter(event.target.value);
                  }}
                >
                  <option value="">{S.history.any}</option>
                  <option value="editorial">{S.history.classes['editorial']}</option>
                  <option value="refined">{S.history.classes['refined']}</option>
                  <option value="superseded">{S.history.classes['superseded']}</option>
                </select>
              </div>
              <div className="field">
                <label htmlFor="h-by">{S.history.changedBy}</label>
                <select
                  id="h-by"
                  value={byFilter}
                  onChange={(event) => {
                    setByFilter(event.target.value);
                  }}
                >
                  <option value="">{S.history.anyone}</option>
                  <option value="session">{S.history.you}</option>
                  <option value="agent">{S.history.agents}</option>
                </select>
              </div>
            </div>
            <ol className="rev-list" aria-label={S.history.listLabel}>
              {visible.map((revision) => (
                <RevisionRow
                  key={revision.id}
                  revision={revision}
                  selected={current?.id === revision.id}
                  onSelect={() => {
                    select(revision.id);
                  }}
                />
              ))}
            </ol>
            <p className="meta">
              {revisions.hasNextPage ? (
                <button
                  className="btn"
                  type="button"
                  disabled={revisions.isFetchingNextPage}
                  onClick={() => void revisions.fetchNextPage()}
                >
                  {S.library.loadMore}
                </button>
              ) : (
                <span>{S.history.endOfHistory}</span>
              )}
            </p>
          </div>
          <section aria-labelledby="cmp-h">
            <div className="page__head">
              <h2 id="cmp-h">
                {current === undefined
                  ? S.history.select
                  : S.history.compare(current.number, previous?.number ?? null)}
              </h2>
              {current !== undefined && (
                <button
                  className="btn"
                  type="button"
                  disabled={!subject.ready}
                  onClick={() => {
                    setRevertOpen(true);
                  }}
                >
                  <Icon name="restore" />
                  {S.history.restore(current.number)}
                </button>
              )}
            </div>
            {current !== undefined && previous === undefined && !needsMore && (
              <p className="meta">{S.history.firstRevision}</p>
            )}
            {needsMore && (
              <p className="meta">Load more history to compare with the previous revision.</p>
            )}
            <p className="meta">{S.history.diffHelp}</p>
            {selectedRevision.isError && (
              <ErrorBanner
                error={selectedRevision.error}
                what="the revision"
                onRetry={() => void selectedRevision.refetch()}
              />
            )}
            {diff !== null && changedCount(diff) === 0 && <p>{S.history.noDifference}</p>}
            {diff !== null && changedCount(diff) > 0 && (
              <DiffView lines={diff} label={S.history.changesLabel} />
            )}
            {diff === null && !selectedRevision.isError && <Skeleton rows={2} label={S.loading} />}
          </section>
        </div>
      )}
      <RevertDialog
        open={revertOpen}
        onClose={() => {
          setRevertOpen(false);
        }}
        revision={current}
        articleRevision={subject.revision}
        onReverted={(restored) => {
          announce(S.history.restored(restored.restores?.number ?? current?.number ?? 0), {
            toast: true,
          });
          void client.invalidateQueries({ queryKey: keys.revisions(entityType, entityId) });
          void client.invalidateQueries({ queryKey: keys.article(entityId) });
          void client.invalidateQueries({ queryKey: keys.source(entityId) });
          void client.invalidateQueries({ queryKey: keys.section(entityId) });
          void client.invalidateQueries({ queryKey: ['changes'] });
          setSelected(undefined);
        }}
        onStale={() => {
          setStale(true);
        }}
      />
    </div>
  );
}
