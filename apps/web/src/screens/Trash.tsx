// Trash: restore, and permanent deletion behind a typed confirmation
// (docs/design/knowledge-ui/README.md §4.6, D-053, D-085).
//
// - Restore is immediate (it is reversible).
// - Permanent deletion shows the impact (dry run), the media and backup consequences and asks for
//   the title to be typed. It is offered only to an interactive owner session with `admin`.
// - `412 stale_revision` shows "This item changed since you opened the page." with "Reload list".
//   Neither restore nor purge is ever retried automatically.
import { useEffect, useRef, useState } from 'react';

import { useQueryClient, type InfiniteData } from '@tanstack/react-query';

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
import { principalName, relativeTime } from '../lib/format.ts';
import { usePageTitle, useResetOnChange } from '../lib/hooks.ts';
import { canPurge, flatten, keys, useSession, useTrash } from '../lib/queries.ts';
import { S } from '../lib/strings.ts';
import type { Page, PurgeImpact, TrashItem } from '../lib/types.ts';

/** The typed confirmation: the item's title, compared after trimming. */
export function confirmationMatches(typed: string, label: string): boolean {
  return typed.trim().normalize('NFC') === label.trim().normalize('NFC');
}

function PurgeDialog({
  item,
  onClose,
  onPurged,
  onStale,
  onGone,
}: {
  item: TrashItem | null;
  onClose: () => void;
  onPurged: (item: TrashItem) => void;
  onStale: () => void;
  onGone: (id: string) => void;
}) {
  const announce = useAnnounce();
  const [typed, setTyped] = useState('');
  const [impact, setImpact] = useState<PurgeImpact | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const [mismatch, setMismatch] = useState(false);
  const field = useRef<HTMLInputElement>(null);

  const callbacks = useRef({ onClose, onStale, onGone });
  useEffect(() => {
    callbacks.current = { onClose, onStale, onGone };
  });

  // The impact summary is requested once per opening (dry run: counts only, nothing is changed).
  const itemId = item?.id;
  const itemRevision = item?.revision;
  useResetOnChange(itemId, () => {
    setTyped('');
    setImpact(null);
    setProblem(null);
    setLoadError(null);
    setMismatch(false);
  });
  useEffect(() => {
    if (itemId === undefined || itemRevision === undefined) return;
    const controller = new AbortController();
    request<PurgeImpact>(`/trash/${itemId}`, {
      method: 'DELETE',
      query: { dry_run: true },
      revision: itemRevision,
      signal: controller.signal,
    }).then(
      ({ data }) => {
        setImpact(data);
      },
      (error: unknown) => {
        if (error instanceof DOMException && error.name === 'AbortError') return;
        if (error instanceof ApiError && error.code === 'stale_revision') {
          callbacks.current.onClose();
          callbacks.current.onStale();
        } else if (error instanceof ApiError && error.code === 'not_found') {
          callbacks.current.onClose();
          callbacks.current.onGone(itemId);
        } else {
          setLoadError(error);
        }
      },
    );
    return () => {
      controller.abort();
    };
  }, [itemId, itemRevision]);

  const matches = item !== null && confirmationMatches(typed, item.label);

  const purge = (): void => {
    if (item === null) return;
    if (!matches) {
      // aria-disabled, not disabled: activating early explains why and returns to the field.
      setMismatch(true);
      announce(S.trash.confirmMismatch);
      field.current?.focus();
      return;
    }
    setBusy(true);
    request<unknown>(`/trash/${item.id}`, { method: 'DELETE', revision: item.revision }).then(
      () => {
        setBusy(false);
        onClose();
        onPurged(item);
      },
      (error: unknown) => {
        setBusy(false);
        if (error instanceof ApiError && error.code === 'stale_revision') {
          onClose();
          onStale();
        } else if (error instanceof ApiError && error.code === 'not_found') {
          onClose();
          onGone(item.id);
        } else if (error instanceof ApiError && error.status === 403) {
          setProblem(S.trash.notAllowed);
        } else {
          setProblem(S.errors.generic);
        }
      },
    );
  };

  const when =
    impact?.earliest_unlink_at === null || impact?.earliest_unlink_at === undefined
      ? null
      : new Date(impact.earliest_unlink_at).toLocaleDateString('en', {
          year: 'numeric',
          month: 'long',
          day: 'numeric',
        });

  return (
    <Modal
      open={item !== null}
      onClose={() => {
        if (!busy) onClose();
      }}
      title={S.trash.purgeTitle}
      role="alertdialog"
      closeOnBackdrop={false}
      describedBy="purge-description"
      testId="dlg-purge"
      footer={
        <>
          <button className="btn" type="button" data-autofocus disabled={busy} onClick={onClose}>
            {S.trash.purgeCancel}
          </button>
          <button
            className="btn btn--danger"
            type="button"
            id="purge-go"
            aria-disabled={!matches || impact === null || busy}
            onClick={() => {
              if (impact === null || busy) return;
              purge();
            }}
          >
            {S.trash.purgeGo}
          </button>
        </>
      }
    >
      {item !== null && (
        <ModalBody>
          <p id="purge-description">
            <strong>{S.trash.purgeWarning}</strong> {S.trash.purgeBody(item.label)}
          </p>
          {loadError !== null && <ErrorBanner error={loadError} what="the impact" />}
          {impact === null && loadError === null && (
            <p className="meta" role="status">
              {S.trash.impactLoading}
            </p>
          )}
          {impact !== null && (
            <>
              <ul className="impact" aria-label={S.trash.impactLabel}>
                <li>{S.trash.impactRevisions(impact.counts.revisions)}</li>
                {impact.counts.sections > 0 && (
                  <li>{S.trash.impactSections(impact.counts.sections)}</li>
                )}
                {impact.counts.claims > 0 && <li>{S.trash.impactClaims(impact.counts.claims)}</li>}
                <li>{S.trash.impactRelationships(impact.counts.relationships)}</li>
                {impact.counts.media_withdrawn > 0 && (
                  <li>{S.trash.impactMediaWithdrawn(impact.counts.media_withdrawn)}</li>
                )}
                {impact.counts.media_retained > 0 && (
                  <li>{S.trash.impactMediaRetained(impact.counts.media_retained)}</li>
                )}
              </ul>
              {(impact.counts.media_withdrawn > 0 || impact.counts.media_retained > 0) &&
                when !== null && <p className="meta">{S.trash.mediaTiming(when)}</p>}
              <p className="meta">{S.trash.backupNote}</p>
            </>
          )}
          <Field
            label={S.trash.confirmLabel}
            hint={item.label}
            error={mismatch && !matches ? S.trash.confirmMismatch : undefined}
          >
            {(props) => (
              <input
                {...props}
                ref={field}
                autoComplete="off"
                value={typed}
                onChange={(event) => {
                  setTyped(event.target.value);
                  setMismatch(false);
                }}
              />
            )}
          </Field>
          {problem !== null && <Banner tone="danger" role="alert" title={problem} />}
        </ModalBody>
      )}
    </Modal>
  );
}

function removeFromCache(
  data: InfiniteData<Page<TrashItem>> | undefined,
  id: string,
): InfiniteData<Page<TrashItem>> | undefined {
  if (data === undefined) return data;
  return {
    ...data,
    pages: data.pages.map((page) => ({ ...page, items: page.items.filter((i) => i.id !== id) })),
  };
}

export function TrashScreen() {
  const announce = useAnnounce();
  const client = useQueryClient();
  const query = useTrash();
  const session = useSession();
  const items = flatten(query.data);
  const [stale, setStale] = useState(false);
  const [purging, setPurging] = useState<TrashItem | null>(null);
  const [restoreProblem, setRestoreProblem] = useState<{ id: string; text: string } | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const list = useRef<HTMLUListElement>(null);
  usePageTitle(S.trash.title, announce);
  const mayPurge = canPurge(session.data);

  /** Removes the row, announces the result and moves focus to the next row (or the heading). */
  const removeRow = (item: TrashItem, message: string): void => {
    const index = items.findIndex((i) => i.id === item.id);
    const nextId = items[index + 1]?.id ?? items[index - 1]?.id;
    client.setQueryData<InfiniteData<Page<TrashItem>>>(keys.trash, (data) =>
      removeFromCache(data, item.id),
    );
    announce(message, { toast: true });
    requestAnimationFrame(() => {
      const target =
        nextId === undefined
          ? heading.current
          : list.current?.querySelector<HTMLElement>(`[data-row="${nextId}"] button`);
      target?.focus();
    });
  };

  const restore = (item: TrashItem): void => {
    setRestoreProblem(null);
    request(`/trash/${item.id}/restore`, { method: 'POST', revision: item.revision }).then(
      () => {
        removeRow(item, S.trash.restored(item.label, Math.max(items.length - 1, 0)));
        void client.invalidateQueries({ queryKey: ['articles'] });
        void client.invalidateQueries({ queryKey: keys.folders });
      },
      (error: unknown) => {
        if (error instanceof ApiError && error.code === 'stale_revision') setStale(true);
        else if (error instanceof ApiError && error.code === 'not_found')
          removeRow(item, S.trash.gone);
        else if (error instanceof ApiError && error.code === 'state_conflict') {
          const code = error.items[0]?.code ?? '';
          setRestoreProblem({ id: item.id, text: S.trash.blockers[code] ?? S.trash.blocked });
        } else setRestoreProblem({ id: item.id, text: S.errors.generic });
      },
    );
  };

  return (
    <div className="page">
      <div className="page__head">
        <h1 tabIndex={-1} ref={heading}>
          {S.trash.title}
        </h1>
      </div>
      <p className="meta">{S.trash.intro}</p>

      {stale && (
        <Banner
          tone="warning"
          role="alert"
          title={S.trash.staleTitle}
          actions={
            <button
              className="btn btn--sm"
              type="button"
              onClick={() => {
                setStale(false);
                void query.refetch();
              }}
            >
              {S.trash.reloadList}
            </button>
          }
        >
          <p>{S.trash.staleBody}</p>
        </Banner>
      )}
      {query.isError && (
        <ErrorBanner error={query.error} what="the Trash" onRetry={() => void query.refetch()} />
      )}
      {query.isPending && <Skeleton label={S.loading} />}
      {query.isSuccess && items.length === 0 && (
        <Empty title={S.trash.empty}>
          <p>{S.trash.emptyBody}</p>
        </Empty>
      )}
      {items.length > 0 && (
        <ul className="rows" aria-label={S.trash.listLabel} ref={list}>
          {items.map((item) => (
            <li key={item.id} data-row={item.id}>
              <div className="trash-row">
                <div className="trash-row__main">
                  <h2>{item.label}</h2>
                  <p className="meta">
                    <span className="chip">
                      {S.trash.types[item.entity_type] ?? item.entity_type}
                    </span>
                    {item.parent?.title !== undefined && (
                      <span>{S.trash.inParent(item.parent.title)}</span>
                    )}
                    <span>
                      {S.trash.deletedBy(
                        principalName(item.deleted_by),
                        relativeTime(item.deleted_at),
                      )}
                    </span>
                    {item.reason !== null && <span>{S.trash.reason(item.reason)}</span>}
                  </p>
                  {!item.restorable && (
                    <p className="meta" id={`blocked-${item.id}`}>
                      {(item.restore_blocked ?? [])
                        .map((blocker) => S.trash.blockers[blocker.code] ?? S.trash.blocked)
                        .join(' ') || S.trash.blocked}
                    </p>
                  )}
                  {restoreProblem?.id === item.id && (
                    <p className="error" role="alert">
                      <Icon name="alert" />
                      {restoreProblem.text}
                    </p>
                  )}
                </div>
                <div className="trash-row__actions">
                  <button
                    className="btn"
                    type="button"
                    disabled={!item.restorable}
                    aria-describedby={item.restorable ? undefined : `blocked-${item.id}`}
                    onClick={() => {
                      restore(item);
                    }}
                  >
                    <Icon name="restore" />
                    {S.trash.restore}
                    <span className="visually-hidden">{S.trash.restoreOf(item.label)}</span>
                  </button>
                  {mayPurge && (
                    <button
                      className="btn"
                      type="button"
                      aria-haspopup="dialog"
                      onClick={() => {
                        setPurging(item);
                      }}
                    >
                      {S.trash.purge}
                      <span className="visually-hidden">{S.trash.restoreOf(item.label)}</span>
                    </button>
                  )}
                </div>
              </div>
            </li>
          ))}
        </ul>
      )}
      {query.isSuccess && items.length > 0 && (
        <p className="meta">
          {query.hasNextPage ? (
            <button
              className="btn"
              type="button"
              disabled={query.isFetchingNextPage}
              onClick={() => void query.fetchNextPage()}
            >
              {S.trash.loadMore}
            </button>
          ) : (
            <span>{S.trash.endOfList}</span>
          )}
        </p>
      )}

      <PurgeDialog
        item={purging}
        onClose={() => {
          setPurging(null);
        }}
        onPurged={(item) => {
          removeRow(item, S.trash.purged(item.label));
          void client.invalidateQueries({ queryKey: keys.folders });
        }}
        onStale={() => {
          setStale(true);
        }}
        onGone={(id) => {
          const gone = items.find((i) => i.id === id);
          if (gone === undefined) return;
          removeRow(gone, S.trash.gone);
        }}
      />
    </div>
  );
}
