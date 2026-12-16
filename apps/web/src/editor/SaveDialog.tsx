// Save dialog (docs/design/knowledge-ui/README.md §4.3, D-051, API_SPECIFICATION.md §14.3).
//
// Flow: the dialog first runs the same request as a dry run (`dry_run=true`, which also checks the
// precondition). Without warnings, dependents or a required confirmation the real write follows at
// once; otherwise the dialog shows the effects and waits for "Confirm and save". The confirmation
// token travels only in the `X-Confirmation-Token` header and is never reused after
// `confirmation_invalid`: the dry run is repeated and shown again.
//
// A `412 stale_revision` is handed to the screen exactly once. Nothing is retried automatically.
import { useRef, useState } from 'react';

import { Modal, ModalBody } from '../components/Modal.tsx';
import { SignInLink } from '../components/SignInLink.tsx';
import { Banner, Field } from '../components/ui.tsx';
import { useResetOnChange } from '../lib/hooks.ts';
import { ApiError, request, type ProblemItem } from '../lib/api.ts';
import { changedCount, diffLines, withContext } from '../lib/diff.ts';
import { S } from '../lib/strings.ts';
import type { Article, ChangeClass, DryRunResult } from '../lib/types.ts';

import { DiffView } from './DiffView.tsx';

export interface SavePayload {
  readonly articleId: string;
  /** The article revision token the editor holds (`If-Match`). */
  readonly revision: string;
  readonly source: string;
  readonly sectionIds: readonly (string | null)[];
  readonly baseline: string;
}

export interface SaveCallbacks {
  readonly onSaved: (article: Article, revision: string | undefined) => void;
  readonly onStale: (error: ApiError) => void;
  /** The server rejected the text (located validation errors). */
  readonly onProblems: (items: readonly ProblemItem[]) => void;
}

type Step =
  | { name: 'form' }
  | { name: 'working'; label: string }
  | { name: 'review'; dry: DryRunResult; notice?: string };

const CLASSES: readonly { value: ChangeClass; label: string; hint: string }[] = [
  { value: 'editorial', label: S.save.editorial, hint: S.save.editorialHint },
  { value: 'refined', label: S.save.refined, hint: S.save.refinedHint },
  { value: 'superseded', label: S.save.superseded, hint: S.save.supersededHint },
];

export function SaveDialog({
  open,
  onClose,
  payload,
  callbacks,
}: {
  open: boolean;
  onClose: () => void;
  payload: SavePayload;
  callbacks: SaveCallbacks;
}) {
  const [changeClass, setChangeClass] = useState<ChangeClass>('editorial');
  const [reason, setReason] = useState('');
  const [reasonError, setReasonError] = useState<string | undefined>();
  const [step, setStep] = useState<Step>({ name: 'form' });
  const reasonField = useRef<HTMLInputElement>(null);
  const [failure, setFailure] = useState<string | null>(null);

  useResetOnChange(open, (isOpen) => {
    if (!isOpen) return;
    setStep({ name: 'form' });
    setFailure(null);
    setReasonError(undefined);
  });

  const lines = diffLines(payload.baseline, payload.source);
  const changed = changedCount(lines);

  const body = (): Record<string, unknown> => ({
    document: { source: payload.source, section_ids: payload.sectionIds },
    change_class: changeClass,
    ...(reason.trim() === '' ? {} : { reason: reason.trim() }),
  });
  const path = `/articles/${payload.articleId}`;

  const handleError = (error: unknown): void => {
    if (!(error instanceof ApiError)) {
      setStep({ name: 'form' });
      setFailure(S.errors.generic);
      return;
    }
    if (error.code === 'stale_revision') {
      onClose();
      callbacks.onStale(error);
      return;
    }
    if (error.code === 'invalid_request' && error.items.length > 0) {
      onClose();
      callbacks.onProblems(error.items);
      return;
    }
    setStep({ name: 'form' });
    if (error.code === 'unauthenticated') setFailure(S.errors.unauthenticated);
    else if (
      error.code === 'rate_limited' ||
      error.code === 'unavailable' ||
      error.code === 'network_error'
    )
      setFailure(`${S.errors.unavailable} ${S.errors.unavailableHint}`);
    else if (error.hasItem('section_removal_not_allowed'))
      setFailure(
        'A heading that has text can’t be removed here. Restore the heading, or delete the section from its menu.',
      );
    else if (error.code === 'state_conflict' || error.code === 'attachment_unavailable')
      setFailure(error.items[0]?.message ?? S.errors.generic);
    else setFailure(S.errors.generic);
  };

  const write = async (token: string | undefined): Promise<void> => {
    setStep({ name: 'working', label: S.save.saving });
    try {
      const response = await request<Article>(path, {
        method: 'PATCH',
        revision: payload.revision,
        body: body(),
        ...(token === undefined ? {} : { headers: { 'X-Confirmation-Token': token } }),
      });
      onClose();
      callbacks.onSaved(response.data, response.revision);
    } catch (error) {
      if (
        error instanceof ApiError &&
        error.code === 'state_conflict' &&
        error.hasItem('confirmation_invalid')
      ) {
        // The token is out of date: check again and show the effects again (never reuse the token).
        await check(S.save.tokenInvalid);
        return;
      }
      if (
        error instanceof ApiError &&
        error.code === 'state_conflict' &&
        (error.hasItem('confirmation_required') || error.hasItem('dependents_require_confirmation'))
      ) {
        await check();
        return;
      }
      handleError(error);
    }
  };

  const check = async (notice?: string): Promise<void> => {
    setStep({ name: 'working', label: S.editor.checking });
    try {
      const response = await request<DryRunResult>(path, {
        method: 'PATCH',
        query: { dry_run: true },
        revision: payload.revision,
        body: body(),
      });
      const dry = response.data;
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

  const submit = (): void => {
    if (changed === 0) {
      setFailure(S.save.noChanges);
      return;
    }
    if (changeClass !== 'editorial' && reason.trim() === '') {
      setReasonError(S.save.reasonRequired);
      reasonField.current?.focus();
      return;
    }
    setReasonError(undefined);
    setFailure(null);
    void check();
  };

  const busy = step.name === 'working';
  const review = step.name === 'review' ? step : null;

  return (
    <Modal
      open={open}
      onClose={() => {
        if (!busy) onClose();
      }}
      title={review === null ? S.save.title : S.save.confirmTitle}
      testId="dlg-save"
      footer={
        review === null ? (
          <>
            <button className="btn" type="button" disabled={busy} onClick={onClose}>
              {S.save.keepEditing}
            </button>
            <button className="btn btn--primary" type="button" disabled={busy} onClick={submit}>
              {step.name === 'working' ? step.label : S.save.save}
            </button>
          </>
        ) : (
          <>
            <button className="btn" type="button" onClick={onClose}>
              {S.save.keepEditing}
            </button>
            <button
              className="btn btn--primary"
              type="button"
              data-autofocus
              onClick={() => void write(review.dry.confirmation_token)}
            >
              {S.save.confirm}
            </button>
          </>
        )
      }
    >
      <ModalBody>
        {failure !== null && (
          <Banner
            tone="danger"
            role="alert"
            title={failure}
            actions={failure === S.errors.unauthenticated ? <SignInLink primary /> : undefined}
          >
            {failure === S.errors.unauthenticated && <p>{S.session.body}</p>}
          </Banner>
        )}
        {review !== null ? (
          <>
            {review.notice !== undefined && (
              <Banner tone="warning" role="status" title={review.notice} />
            )}
            {review.dry.warnings.length > 0 && (
              <section aria-labelledby="save-warnings">
                <h3 id="save-warnings">{S.save.warningsTitle}</h3>
                <ul>
                  {review.dry.warnings.map((warning, index) => (
                    <li key={`${warning.code}-${String(index)}`}>{warning.message}</li>
                  ))}
                </ul>
              </section>
            )}
            {review.dry.dependents.length > 0 && (
              <ul className="impact" aria-label="Effects">
                {review.dry.dependents.map((dependent) => (
                  <li key={`${dependent.entity_type}-${dependent.kind}`}>
                    {S.save.dependents(dependent.count, dependent.kind)}
                  </li>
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
              {CLASSES.map((option) => (
                <label className="choice" key={option.value}>
                  <input
                    type="radio"
                    name="change-class"
                    value={option.value}
                    checked={changeClass === option.value}
                    onChange={() => {
                      setChangeClass(option.value);
                    }}
                  />
                  <span>
                    <strong>{option.label}</strong>
                  </span>
                  <span className="hint">{option.hint}</span>
                </label>
              ))}
            </fieldset>
            <Field label={`${S.save.reason} ${S.save.reasonHint}`} error={reasonError}>
              {(props) => (
                <input
                  {...props}
                  ref={reasonField}
                  value={reason}
                  maxLength={500}
                  onChange={(event) => {
                    setReason(event.target.value);
                  }}
                />
              )}
            </Field>
            <details open>
              <summary>
                <strong>{S.save.changes(changed)}</strong>
              </summary>
              <DiffView lines={withContext(lines)} label={S.save.changesLabel} />
            </details>
          </>
        )}
      </ModalBody>
    </Modal>
  );
}
