// Move a live article to Trash (article.delete, D-053, FR-KB-009; API_SPECIFICATION.md §14.3).
//
// Moving to Trash is reversible, so the dialog asks once and names the article; only permanent
// deletion (Trash screen) asks for the title to be typed. Opening and cancelling send nothing.
//
// Flow, as for a save (editor/SaveDialog.tsx): the confirmed request is first a dry run
// (`dry_run=true`, which also checks `If-Match`). Without dependents the real DELETE follows at once;
// with dependents the dialog lists them and waits for a second, explicit "Confirm and move to
// Trash", which sends the token of that dry run in `X-Confirmation-Token`. A stale `If-Match` (412)
// or a vanished article (404) is shown as exactly that, never as success, and nothing is retried.
import { useEffect, useRef, useState } from 'react';

import { useQueryClient } from '@tanstack/react-query';

import { useNavigate } from '../app/nav.tsx';
import { Modal, ModalBody } from '../components/Modal.tsx';
import { SignInLink } from '../components/SignInLink.tsx';
import { Banner, Field, useAnnounce } from '../components/ui.tsx';
import { ApiError, encodeHeaderText, request } from '../lib/api.ts';
import { useResetOnChange } from '../lib/hooks.ts';
import { keys } from '../lib/queries.ts';
import { S } from '../lib/strings.ts';
import type { DryRunResult, TrashItem } from '../lib/types.ts';

export interface TrashTarget {
  readonly id: string;
  readonly title: string;
  /** The revision token the page holds (`If-Match`). */
  readonly revision: string;
  /** Where the user lands afterwards: the article's home folder in the Library. */
  readonly homeFolderId: string | undefined;
}

type Step =
  | { name: 'form' }
  | { name: 'working'; label: string }
  | { name: 'review'; dry: DryRunResult; notice?: string };

type Failure = 'stale' | 'denied' | 'signin' | 'unavailable' | 'generic';

const MAX_REASON = 500;

export function MoveToTrashDialog({
  open,
  onClose,
  target,
}: {
  open: boolean;
  onClose: () => void;
  target: TrashTarget;
}) {
  const announce = useAnnounce();
  const navigate = useNavigate();
  const client = useQueryClient();
  const [reason, setReason] = useState('');
  const [step, setStep] = useState<Step>({ name: 'form' });
  const [failure, setFailure] = useState<Failure | null>(null);

  useResetOnChange(open, (isOpen) => {
    if (!isOpen) return;
    setStep({ name: 'form' });
    setFailure(null);
    setReason('');
  });

  const path = `/articles/${target.id}`;
  const busy = step.name === 'working';
  const review = step.name === 'review' ? step : null;

  const refresh = (): void => {
    void client.invalidateQueries({ queryKey: keys.article(target.id) });
  };

  const done = (): void => {
    onClose();
    // The article is no longer live: its page, the lists, search, Recent changes and where its
    // sources are cited all change. Trash lists it now.
    client.removeQueries({ queryKey: keys.article(target.id) });
    for (const queryKey of [
      ['articles'],
      keys.trash,
      ['changes'],
      ['search'],
      ['folders'],
      ['tags'],
      ['sources'],
      ['source'],
      ['relationships'],
    ]) {
      void client.invalidateQueries({ queryKey });
    }
    announce(S.moveToTrash.moved(target.title), { toast: true });
    void navigate({
      to: '/library',
      ...(target.homeFolderId === undefined ? {} : { search: { folder: target.homeFolderId } }),
    });
  };

  const handleError = (error: unknown): void => {
    setStep({ name: 'form' });
    if (!(error instanceof ApiError)) {
      setFailure('generic');
    } else if (error.code === 'stale_revision') {
      setFailure('stale');
    } else if (error.code === 'not_found') {
      // Already gone from the library (trashed elsewhere, or purged): the page shows that.
      onClose();
      refresh();
      announce(S.moveToTrash.gone);
    } else if (error.code === 'unauthenticated') {
      setFailure('signin');
    } else if (error.status === 403) {
      setFailure('denied');
    } else if (
      error.code === 'rate_limited' ||
      error.code === 'unavailable' ||
      error.code === 'network_error'
    ) {
      setFailure('unavailable');
    } else {
      setFailure('generic');
    }
  };

  const write = async (token: string | undefined): Promise<void> => {
    setStep({ name: 'working', label: S.moveToTrash.working });
    try {
      await request<TrashItem>(path, {
        method: 'DELETE',
        revision: target.revision,
        headers: {
          ...(token === undefined ? {} : { 'X-Confirmation-Token': token }),
          ...(reason.trim() === '' ? {} : { 'X-Delete-Reason': encodeHeaderText(reason.trim()) }),
        },
      });
      done();
    } catch (error) {
      if (error instanceof ApiError && error.code === 'state_conflict') {
        if (error.hasItem('confirmation_invalid')) {
          // The token is out of date: check again and show the effects again (never reuse it).
          await check(S.moveToTrash.tokenInvalid);
          return;
        }
        if (
          error.hasItem('confirmation_required') ||
          error.hasItem('dependents_require_confirmation')
        ) {
          await check();
          return;
        }
      }
      handleError(error);
    }
  };

  const check = async (notice?: string): Promise<void> => {
    setStep({ name: 'working', label: S.moveToTrash.checking });
    setFailure(null);
    try {
      const { data: dry } = await request<DryRunResult>(path, {
        method: 'DELETE',
        query: { dry_run: true },
        revision: target.revision,
      });
      if (
        notice === undefined &&
        dry.warnings.length === 0 &&
        dry.dependents.length === 0 &&
        !dry.confirmation_required
      ) {
        await write(undefined);
        return;
      }
      setStep({ name: 'review', dry, ...(notice === undefined ? {} : { notice }) });
    } catch (error) {
      handleError(error);
    }
  };

  // The button that was pressed is disabled while the request runs; when the answer changes the
  // dialog (the effects to review, or a failure), focus goes to the safe button of that state.
  const wasBusy = useRef(false);
  useEffect(() => {
    if (busy) {
      wasBusy.current = true;
      return;
    }
    if (!wasBusy.current) return;
    wasBusy.current = false;
    document
      .querySelector<HTMLElement>('[data-testid="dlg-move-to-trash"] [data-autofocus]')
      ?.focus();
  }, [busy, step, failure]);

  const stale = failure === 'stale';

  return (
    <Modal
      open={open}
      onClose={() => {
        if (!busy) onClose();
      }}
      title={review === null ? S.moveToTrash.title(target.title) : S.moveToTrash.reviewTitle}
      role="alertdialog"
      closeOnBackdrop={false}
      describedBy="trash-description"
      testId="dlg-move-to-trash"
      footer={
        stale ? (
          <>
            <button className="btn" type="button" onClick={onClose}>
              {S.moveToTrash.close}
            </button>
            <button
              className="btn btn--primary"
              type="button"
              data-autofocus
              onClick={() => {
                onClose();
                refresh();
              }}
            >
              {S.moveToTrash.reload}
            </button>
          </>
        ) : (
          <>
            <button className="btn" type="button" data-autofocus disabled={busy} onClick={onClose}>
              {S.moveToTrash.cancel}
            </button>
            <button
              className="btn btn--danger"
              type="button"
              data-testid="confirm-move-to-trash"
              disabled={busy}
              onClick={() => {
                if (review === null) void check();
                else void write(review.dry.confirmation_token);
              }}
            >
              {step.name === 'working'
                ? step.label
                : review === null
                  ? S.moveToTrash.go
                  : S.moveToTrash.confirm}
            </button>
          </>
        )
      }
    >
      <ModalBody>
        {failure !== null && (
          <Banner
            tone={stale ? 'warning' : 'danger'}
            role="alert"
            title={
              stale
                ? S.moveToTrash.staleTitle
                : failure === 'denied'
                  ? S.moveToTrash.notAllowed
                  : failure === 'signin'
                    ? S.errors.unauthenticated
                    : failure === 'unavailable'
                      ? S.errors.unavailable
                      : S.errors.generic
            }
            actions={failure === 'signin' ? <SignInLink primary /> : undefined}
          >
            {stale && <p>{S.moveToTrash.staleBody}</p>}
            {failure === 'signin' && <p>{S.session.body}</p>}
            {failure === 'unavailable' && <p>{S.errors.unavailableHint}</p>}
          </Banner>
        )}
        {review === null ? (
          <>
            <p id="trash-description">{S.moveToTrash.body(target.title)}</p>
            {!stale && (
              <Field label={S.moveToTrash.reason} hint={S.moveToTrash.reasonHint}>
                {(props) => (
                  <input
                    {...props}
                    value={reason}
                    maxLength={MAX_REASON}
                    disabled={busy}
                    onChange={(event) => {
                      setReason(event.target.value);
                    }}
                  />
                )}
              </Field>
            )}
          </>
        ) : (
          <>
            {review.notice !== undefined && (
              <Banner tone="warning" role="status" title={review.notice} />
            )}
            <p id="trash-description">{S.moveToTrash.reviewBody}</p>
            {review.dry.warnings.length > 0 && (
              <ul>
                {review.dry.warnings.map((warning, index) => (
                  <li key={`${warning.code}-${String(index)}`}>{warning.message}</li>
                ))}
              </ul>
            )}
            {review.dry.dependents.length > 0 && (
              <ul className="impact" aria-label={S.moveToTrash.effectsLabel}>
                {review.dry.dependents.map((dependent) => (
                  <li key={`${dependent.entity_type}-${dependent.kind}`}>
                    {S.moveToTrash.dependents(dependent.count, dependent.kind)}
                  </li>
                ))}
              </ul>
            )}
          </>
        )}
      </ModalBody>
    </Modal>
  );
}
