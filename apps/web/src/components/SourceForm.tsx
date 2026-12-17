// The form of a source record, shared by the Sources library (create and edit) and the citation
// picker of the editor (create without leaving the article). A source is the reusable record of a
// work; a citation is one use of it. Editing a source changes the shared record everywhere, so the
// edit form says so, keeps `If-Match`, runs the same dry-run safeguard as every revisioned write
// (API_SPECIFICATION.md §14.3) and never retries a stale write by itself.
import { useRef, useState, type SyntheticEvent } from 'react';

import { ModalBody } from './Modal.tsx';
import { Banner, Field } from './ui.tsx';
import { ApiError, newIdempotencyKey, request, type ProblemItem } from '../lib/api.ts';
import {
  EMPTY_SOURCE_VALUES,
  SOURCE_TYPES,
  checkValues,
  cslFromValues,
  cslPatch,
  valuesFromSource,
  type SourceFieldErrors,
  type SourceValues,
} from '../lib/sources.ts';
import { S } from '../lib/strings.ts';
import type { ChangeClass, DryRunResult, Source } from '../lib/types.ts';

const FIELD_PATHS: Record<string, keyof SourceValues> = {
  '/csl/title': 'title',
  '/csl/author': 'authors',
  '/csl/issued': 'year',
  '/csl/URL': 'url',
  '/csl/DOI': 'doi',
  '/notes': 'notes',
  '/type': 'type',
};

/** The form field a located server problem belongs to, by the longest matching JSON pointer. */
function fieldOf(item: ProblemItem): keyof SourceValues | undefined {
  const exact = FIELD_PATHS[item.path];
  if (exact !== undefined) return exact;
  const prefix = Object.keys(FIELD_PATHS).find((path) => item.path.startsWith(`${path}/`));
  return prefix === undefined ? undefined : FIELD_PATHS[prefix];
}

type Step =
  { name: 'form' } | { name: 'working' } | { name: 'review'; dry: DryRunResult; notice?: string };

export function SourceForm({
  source,
  initialTitle,
  onSaved,
  onCancel,
  onStale,
  submitLabel,
}: {
  /** Present: edit this record. Absent: create a new one. */
  source?: Source | undefined;
  /** A title to start from when creating (for example what was typed in a search). */
  initialTitle?: string | undefined;
  onSaved: (saved: Source) => void;
  onCancel: () => void;
  /** The record changed since it was opened (`412`); the caller reloads it. */
  onStale?: (() => void) | undefined;
  submitLabel?: string | undefined;
}) {
  const editing = source !== undefined;
  const [baseline] = useState<SourceValues>(() =>
    editing ? valuesFromSource(source) : { ...EMPTY_SOURCE_VALUES, title: initialTitle ?? '' },
  );
  const [values, setValues] = useState<SourceValues>(baseline);
  const [errors, setErrors] = useState<SourceFieldErrors>({});
  const [step, setStep] = useState<Step>({ name: 'form' });
  const [failure, setFailure] = useState<string | null>(null);
  const [changeClass, setChangeClass] = useState<ChangeClass>('editorial');
  const [reason, setReason] = useState('');
  const [reasonError, setReasonError] = useState<string | undefined>();
  // One key per form: a create retried after a lost answer never makes two records.
  const [key] = useState(newIdempotencyKey);
  const titleField = useRef<HTMLInputElement>(null);

  const set = <K extends keyof SourceValues>(name: K, value: SourceValues[K]): void => {
    setValues((current) => ({ ...current, [name]: value }));
    setErrors((current) => ({ ...current, [name]: undefined }));
  };

  const unchanged =
    editing &&
    Object.keys(cslPatch(baseline, values)).length === 0 &&
    values.notes === baseline.notes;

  const handleError = (error: unknown): void => {
    setStep({ name: 'form' });
    if (!(error instanceof ApiError)) {
      setFailure(S.errors.generic);
      return;
    }
    if (error.code === 'stale_revision') {
      onStale?.();
      return;
    }
    const located: SourceFieldErrors = {};
    for (const item of error.items) {
      const field = fieldOf(item);
      if (field !== undefined && located[field] === undefined) located[field] = item.message;
    }
    if (Object.keys(located).length > 0) {
      setErrors(located);
      setFailure(null);
      return;
    }
    if (error.code === 'unauthenticated') setFailure(S.errors.unauthenticated);
    else if (error.items[0] !== undefined && error.status < 500) setFailure(error.items[0].message);
    else setFailure(S.errors.generic);
  };

  const body = (): Record<string, unknown> => {
    if (!editing) {
      return {
        type: values.type,
        csl: cslFromValues(values),
        ...(values.notes.trim() === '' ? {} : { notes: values.notes.trim() }),
      };
    }
    const patch = cslPatch(baseline, values);
    return {
      change_class: changeClass,
      ...(reason.trim() === '' ? {} : { reason: reason.trim() }),
      ...(values.type !== baseline.type ? { type: values.type } : {}),
      ...(Object.keys(patch).length === 0 ? {} : { csl: patch }),
      ...(values.notes !== baseline.notes
        ? { notes: values.notes.trim() === '' ? null : values.notes.trim() }
        : {}),
    };
  };

  const write = async (token: string | undefined): Promise<void> => {
    setStep({ name: 'working' });
    try {
      if (editing) {
        const response = await request<Source>(`/sources/${source.id}`, {
          method: 'PATCH',
          revision: source.revision,
          body: body(),
          ...(token === undefined ? {} : { headers: { 'X-Confirmation-Token': token } }),
        });
        onSaved(response.data);
      } else {
        const response = await request<Source>('/sources', {
          method: 'POST',
          idempotencyKey: key,
          body: body(),
        });
        onSaved(response.data);
      }
    } catch (error) {
      if (
        error instanceof ApiError &&
        error.code === 'state_conflict' &&
        (error.hasItem('confirmation_invalid') ||
          error.hasItem('confirmation_required') ||
          error.hasItem('dependents_require_confirmation'))
      ) {
        await check(error.hasItem('confirmation_invalid') ? S.save.tokenInvalid : undefined);
        return;
      }
      handleError(error);
    }
  };

  const check = async (notice?: string): Promise<void> => {
    if (!editing) {
      await write(undefined);
      return;
    }
    setStep({ name: 'working' });
    try {
      const { data: dry } = await request<DryRunResult>(`/sources/${source.id}`, {
        method: 'PATCH',
        query: { dry_run: true },
        revision: source.revision,
        body: body(),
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

  const submit = (event: SyntheticEvent): void => {
    event.preventDefault();
    const found = checkValues(values);
    if (Object.keys(found).length > 0) {
      setErrors(found);
      setFailure(null);
      if (found.title !== undefined) titleField.current?.focus();
      return;
    }
    if (editing && unchanged) {
      setFailure(S.sources.nothingToSave);
      return;
    }
    if (editing && changeClass !== 'editorial' && reason.trim() === '') {
      setReasonError(S.save.reasonRequired);
      return;
    }
    setReasonError(undefined);
    setFailure(null);
    void check();
  };

  const busy = step.name === 'working';
  const review = step.name === 'review' ? step : null;

  return (
    <form onSubmit={submit} noValidate>
      <ModalBody>
        {editing ? (
          <p className="callout-note" data-testid="source-edit-note">
            {S.sources.editSharedNote(source.citation_count)}
          </p>
        ) : (
          <p className="hint">{S.sources.createHint}</p>
        )}
        {failure !== null && <Banner tone="danger" role="alert" title={failure} />}
        {review !== null ? (
          <>
            {review.notice !== undefined && (
              <Banner tone="warning" role="alert" title={review.notice} />
            )}
            {review.dry.warnings.length > 0 && (
              <ul className="impact">
                {review.dry.warnings.map((warning, index) => (
                  <li key={`${warning.code}-${String(index)}`}>{warning.message}</li>
                ))}
              </ul>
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
            <Field label={S.sources.fields.title} error={errors.title}>
              {(props) => (
                <input
                  {...props}
                  ref={titleField}
                  value={values.title}
                  maxLength={500}
                  required
                  data-autofocus
                  autoComplete="off"
                  onChange={(event) => {
                    set('title', event.target.value);
                  }}
                />
              )}
            </Field>
            <Field
              label={S.sources.fields.authors}
              hint={S.sources.fields.authorsHint}
              error={errors.authors}
            >
              {(props) => (
                <textarea
                  {...props}
                  rows={3}
                  value={values.authors}
                  onChange={(event) => {
                    set('authors', event.target.value);
                  }}
                />
              )}
            </Field>
            <div className="field-row">
              <Field label={S.sources.fields.type} error={errors.type}>
                {(props) => (
                  <select
                    {...props}
                    value={values.type}
                    onChange={(event) => {
                      set('type', event.target.value as SourceValues['type']);
                    }}
                  >
                    {SOURCE_TYPES.map((type) => (
                      <option key={type.value} value={type.value}>
                        {type.label}
                      </option>
                    ))}
                  </select>
                )}
              </Field>
              <Field label={S.sources.fields.year} error={errors.year}>
                {(props) => (
                  <input
                    {...props}
                    value={values.year}
                    inputMode="numeric"
                    maxLength={4}
                    autoComplete="off"
                    onChange={(event) => {
                      set('year', event.target.value);
                    }}
                  />
                )}
              </Field>
            </div>
            <Field label={S.sources.fields.url} hint={S.sources.fields.urlHint} error={errors.url}>
              {(props) => (
                <input
                  {...props}
                  type="url"
                  value={values.url}
                  maxLength={2048}
                  autoComplete="off"
                  onChange={(event) => {
                    set('url', event.target.value);
                  }}
                />
              )}
            </Field>
            <Field label={S.sources.fields.doi} hint={S.sources.fields.doiHint} error={errors.doi}>
              {(props) => (
                <input
                  {...props}
                  value={values.doi}
                  maxLength={400}
                  autoComplete="off"
                  onChange={(event) => {
                    set('doi', event.target.value);
                  }}
                />
              )}
            </Field>
            <Field label={S.sources.fields.notes} error={errors.notes}>
              {(props) => (
                <textarea
                  {...props}
                  rows={3}
                  maxLength={4000}
                  value={values.notes}
                  onChange={(event) => {
                    set('notes', event.target.value);
                  }}
                />
              )}
            </Field>
            {editing && (
              <details className="disclosure">
                <summary>{S.sources.kindOfChange}</summary>
                <fieldset>
                  <legend className="visually-hidden">{S.save.classLegend}</legend>
                  {(['editorial', 'refined', 'superseded'] as const).map((value) => (
                    <label className="choice" key={value}>
                      <input
                        type="radio"
                        name="source-class"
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
              </details>
            )}
          </>
        )}
      </ModalBody>
      <div className="dialog__foot">
        <button className="btn" type="button" disabled={busy} onClick={onCancel}>
          {S.cancel}
        </button>
        {review === null ? (
          <button className="btn btn--primary" type="submit" disabled={busy}>
            {busy
              ? S.save.saving
              : (submitLabel ?? (editing ? S.sources.saveChanges : S.sources.create))}
          </button>
        ) : (
          <button
            className="btn btn--primary"
            type="button"
            data-autofocus
            onClick={() => void write(review.dry.confirmation_token)}
          >
            {S.save.confirm}
          </button>
        )}
      </div>
    </form>
  );
}
