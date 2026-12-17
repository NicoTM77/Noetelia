// Writing the summary of one section (reading mode: "Add summary" / "Edit summary" beside the
// section heading). The whole-article document has no place for it (its text before the first
// heading is the article's TL;DR, API_SPECIFICATION.md §14.3), so the summary is a section write:
// `section.update` with `summary_source`, conditional on the section's own revision (D-013). A
// later document save leaves the stored summary alone. The server checks the summary profile
// (one paragraph of inline text) and its answer is shown here, never guessed.
import { useRef, useState } from 'react';

import { useQueryClient } from '@tanstack/react-query';

import { Modal, ModalBody } from '../components/Modal.tsx';
import { Banner, Field, useAnnounce } from '../components/ui.tsx';
import { ApiError, request } from '../lib/api.ts';
import { useResetOnChange } from '../lib/hooks.ts';
import { keys } from '../lib/queries.ts';
import { S } from '../lib/strings.ts';
import type { Section } from '../lib/types.ts';

export interface SummaryTarget {
  readonly articleId: string;
  readonly section: Pick<Section, 'id' | 'title' | 'revision' | 'summary'>;
}

function failureText(error: unknown): { text: string; stale: boolean } {
  if (!(error instanceof ApiError)) return { text: S.errors.generic, stale: false };
  if (error.code === 'stale_revision') return { text: S.summary.stale, stale: true };
  if (error.code === 'invalid_request' && error.items.length > 0) {
    return { text: error.items[0]?.message ?? S.errors.generic, stale: false };
  }
  if (error.code === 'unauthenticated') return { text: S.errors.unauthenticated, stale: false };
  return { text: S.errors.generic, stale: false };
}

export function SectionSummaryDialog({
  target,
  onClose,
}: {
  /** The section to write the summary of; `null` while the dialog is closed. */
  target: SummaryTarget | null;
  onClose: () => void;
}) {
  const client = useQueryClient();
  const announce = useAnnounce();
  const existing = target?.section.summary?.source ?? '';
  const [text, setText] = useState(existing);
  const [busy, setBusy] = useState<'save' | 'remove' | null>(null);
  const [failure, setFailure] = useState<{ text: string; stale: boolean } | null>(null);
  const [empty, setEmpty] = useState(false);
  const field = useRef<HTMLTextAreaElement>(null);
  useResetOnChange(target?.section.id, () => {
    setText(existing);
    setBusy(null);
    setFailure(null);
    setEmpty(false);
  });

  const write = async (summary: string | null): Promise<void> => {
    if (target === null) return;
    setBusy(summary === null ? 'remove' : 'save');
    setFailure(null);
    try {
      await request<Section>(`/sections/${target.section.id}`, {
        method: 'PATCH',
        revision: target.section.revision,
        body: { summary_source: summary, change_class: 'editorial' },
      });
      void client.invalidateQueries({ queryKey: keys.article(target.articleId), exact: true });
      void client.invalidateQueries({ queryKey: keys.articleDocument(target.articleId) });
      void client.invalidateQueries({ queryKey: keys.section(target.section.id) });
      void client.invalidateQueries({ queryKey: keys.revisions('article', target.articleId) });
      void client.invalidateQueries({ queryKey: ['changes'] });
      announce(summary === null ? S.summary.removed : S.summary.saved, { toast: true });
      onClose();
    } catch (error) {
      setFailure(failureText(error));
    } finally {
      setBusy(null);
    }
  };

  const submit = (): void => {
    if (text.trim() === '') {
      setEmpty(true);
      field.current?.focus();
      return;
    }
    void write(text.trim());
  };

  const open = target !== null;
  return (
    <Modal
      open={open}
      onClose={() => {
        if (busy === null) onClose();
      }}
      title={
        target === null
          ? S.summary.addTitle
          : existing === ''
            ? S.summary.addTitle
            : S.summary.editTitle
      }
      testId="dlg-summary"
      footer={
        <>
          {existing !== '' && (
            <button
              className="btn"
              type="button"
              disabled={busy !== null}
              data-testid="summary-remove"
              onClick={() => {
                void write(null);
              }}
            >
              {S.summary.remove}
            </button>
          )}
          <button className="btn" type="button" disabled={busy !== null} onClick={onClose}>
            {S.cancel}
          </button>
          <button
            className="btn btn--primary"
            type="button"
            disabled={busy !== null}
            data-testid="summary-save"
            onClick={submit}
          >
            {busy === 'save' ? S.summary.saving : S.summary.save}
          </button>
        </>
      }
    >
      <ModalBody>
        {target !== null && <p className="hint">{S.summary.explain(target.section.title)}</p>}
        {failure !== null && (
          <Banner
            tone={failure.stale ? 'warning' : 'danger'}
            role="alert"
            title={failure.text}
            actions={
              failure.stale ? (
                <button
                  className="btn btn--sm"
                  type="button"
                  onClick={() => {
                    if (target !== null) {
                      void client.invalidateQueries({
                        queryKey: keys.article(target.articleId),
                        exact: true,
                      });
                    }
                    onClose();
                  }}
                >
                  {S.summary.reload}
                </button>
              ) : undefined
            }
          />
        )}
        <Field
          label={S.summary.label}
          hint={S.summary.hint}
          error={empty ? S.summary.required : undefined}
        >
          {(props) => (
            <textarea
              {...props}
              ref={field}
              rows={4}
              maxLength={4000}
              value={text}
              data-autofocus
              data-testid="summary-text"
              onChange={(event) => {
                setText(event.target.value);
                setEmpty(false);
              }}
            />
          )}
        </Field>
      </ModalBody>
    </Modal>
  );
}
