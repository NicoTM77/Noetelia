// Insert citation and edit citation (docs/design/knowledge-ui/README.md §4.3, §4.6).
//
// A source is a shared record; a citation is one use of it in one place. The dialog keeps the two
// apart: the author finds or creates the source (without leaving the article), then says how this
// use cites it (kind, pinpoint, quoted passage, note). Editing an existing citation changes only
// that use; the shared record is edited in the Sources library, which the dialog says and links to.
import { useEffect, useRef, useState, type KeyboardEvent } from 'react';

import { Modal, ModalBody } from '../components/Modal.tsx';
import { SourceForm } from '../components/SourceForm.tsx';
import { Banner, ErrorBanner, Field, Icon } from '../components/ui.tsx';
import { getJson } from '../lib/api.ts';
import { useResetOnChange } from '../lib/hooks.ts';
import { sourceLabel } from '../lib/sources.ts';
import { S } from '../lib/strings.ts';
import type { Page, Source, SourceSummary } from '../lib/types.ts';
import { uuidv7 } from '../lib/uuid.ts';

import {
  LOCATOR_KEYS,
  unescapeLabel,
  type CitationDirective,
  type CitationValues,
  type CiteKind,
  type Locator,
  type LocatorKey,
  type Stance,
} from './citations.ts';

type Step = 'find' | 'create' | 'details';

interface CitationErrors {
  passage?: string | undefined;
  note?: string | undefined;
  supported?: string | undefined;
}

export interface CitationSubmit {
  readonly values: CitationValues;
  /** The text the new citation supports (`:cite[label]{…}`); null: it cites the text before it. */
  readonly label: string | null;
  /** The summaries of the sources the citation names, so a preview can show them at once. */
  readonly sources: readonly SourceSummary[];
}

const KINDS: readonly { value: CiteKind; label: string; hint: string }[] = [
  {
    value: 'paraphrase',
    label: S.citation.paraphrase,
    hint: S.citation.paraphraseHint,
  },
  { value: 'quote', label: S.citation.quote, hint: S.citation.quoteHint },
];

const STANCES: readonly { value: Stance; label: string }[] = [
  { value: 'supports', label: S.citation.stances.supports },
  { value: 'contradicts', label: S.citation.stances.contradicts },
  { value: 'qualifies', label: S.citation.stances.qualifies },
  { value: 'background', label: S.citation.stances.background },
];

const LOCATOR_LABELS: Record<LocatorKey, string> = {
  pages: S.citation.locator.pages,
  chapter: S.citation.locator.chapter,
  section: S.citation.locator.section,
  figure: S.citation.locator.figure,
  table: S.citation.locator.table,
  paragraph: S.citation.locator.paragraph,
  timestamp: S.citation.locator.timestamp,
};

// --- finding a source -----------------------------------------------------------------------------

function SourceSearch({
  onPick,
  onCreate,
  initialQuery,
}: {
  onPick: (source: SourceSummary) => void;
  onCreate: (query: string) => void;
  initialQuery: string;
}) {
  const [query, setQuery] = useState(initialQuery);
  const [items, setItems] = useState<SourceSummary[]>([]);
  const [error, setError] = useState<unknown>(null);
  const [loading, setLoading] = useState(true);
  const [loaded, setLoaded] = useState(false);
  const list = useRef<HTMLUListElement>(null);

  useEffect(() => {
    const controller = new AbortController();
    const timer = setTimeout(
      () => {
        setLoading(true);
        getJson<Page<SourceSummary>>('/sources', {
          query: { q: query.trim() === '' ? undefined : query.trim(), limit: 20 },
          signal: controller.signal,
        }).then(
          (page) => {
            setItems(page.items);
            setError(null);
            setLoading(false);
            setLoaded(true);
          },
          (failure: unknown) => {
            if (failure instanceof DOMException && failure.name === 'AbortError') return;
            setError(failure);
            setLoading(false);
          },
        );
      },
      loaded ? 200 : 0,
    );
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
    // `loaded` only decides the first request's delay
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [query]);

  const move = (event: KeyboardEvent<HTMLElement>, delta: number): void => {
    const buttons = Array.from(list.current?.querySelectorAll('button') ?? []);
    const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
    const next = buttons[Math.min(Math.max(index + delta, 0), buttons.length - 1)];
    if (next !== undefined) {
      event.preventDefault();
      next.focus();
    }
  };

  const none = loaded && !loading && items.length === 0;

  return (
    <>
      <Field label={S.citation.findLabel} hint={S.citation.findHint}>
        {(props) => (
          <input
            {...props}
            type="search"
            autoComplete="off"
            value={query}
            data-autofocus
            onChange={(event) => {
              setQuery(event.target.value);
            }}
            onKeyDown={(event) => {
              if (event.key === 'ArrowDown') move(event, 0);
              if (event.key === 'Enter') {
                event.preventDefault();
                const first = items[0];
                if (first !== undefined) onPick(first);
              }
            }}
          />
        )}
      </Field>
      {error !== null && <ErrorBanner error={error} what="the sources" />}
      <p className="visually-hidden" role="status">
        {loading ? S.loading : `${String(items.length)} results`}
      </p>
      <ul
        className="picker-list"
        ref={list}
        aria-label={S.citation.resultsLabel}
        onKeyDown={(event) => {
          if (event.key === 'ArrowDown') move(event, 1);
          if (event.key === 'ArrowUp') move(event, -1);
        }}
      >
        {items.map((item) => (
          <li key={item.id}>
            <button
              className="btn btn--quiet"
              type="button"
              onClick={() => {
                onPick(item);
              }}
            >
              <strong>{item.title}</strong>
              <span className="meta">
                {[item.authors.slice(0, 2).join(', '), item.year === null ? '' : String(item.year)]
                  .filter((x) => x !== '')
                  .join(' · ')}
              </span>
            </button>
          </li>
        ))}
      </ul>
      {none && (
        <p className="hint" data-testid="no-sources">
          {query.trim() === '' ? S.citation.noSourcesYet : S.citation.noMatch(query.trim())}
        </p>
      )}
      <div className="picker-create">
        <button
          className="btn"
          type="button"
          data-testid="create-source"
          onClick={() => {
            onCreate(query.trim());
          }}
        >
          <Icon name="plus" />
          {S.citation.createSource}
        </button>
        <span className="hint">{S.citation.createSourceHint}</span>
      </div>
    </>
  );
}

// --- how this use cites the source ----------------------------------------------------------------

interface FieldState {
  kind: CiteKind;
  stance: Stance;
  locator: Locator;
  passage: string;
  note: string;
}

function initialFields(citation: CitationDirective | undefined): FieldState {
  return {
    kind: citation?.kind === 'quote' ? 'quote' : 'paraphrase',
    stance: citation?.stance ?? 'supports',
    locator: citation?.sources[0]?.locator ?? {},
    passage: citation?.passage ?? '',
    note: citation?.note ?? '',
  };
}

/** The words of the article that the citation marks (its label), as typed; null for a bare one. */
function markedTextOf(citation: CitationDirective | undefined): string | null {
  const label = citation?.label;
  if (label === null || label === undefined) return null;
  const text = unescapeLabel(label).trim();
  return text === '' ? null : text;
}

function CitationFields({
  fields,
  setFields,
  errors,
  multiSource,
  markedText,
  typePassage,
}: {
  fields: FieldState;
  setFields: (next: FieldState) => void;
  errors: CitationErrors;
  /** A synthesis cites several sources: its kind and pinpoints are kept as written. */
  multiSource: boolean;
  /**
   * The marked article text of a quote that is being edited. It is the verbatim passage, so it is
   * shown, never asked for again; null for a citation without text of its own.
   */
  markedText: string | null;
  /**
   * The passage is typed only for an existing quote that has no marked text of its own. A new
   * quote takes its passage from the text that is being marked, in the dialog's first field.
   */
  typePassage: boolean;
}) {
  const more = LOCATOR_KEYS.filter((key) => key !== 'pages');
  const hasMore = more.some((key) => (fields.locator[key] ?? '') !== '');
  return (
    <>
      {!multiSource && (
        <fieldset>
          <legend>
            <strong>{S.citation.kindLegend}</strong>
          </legend>
          {KINDS.map((kind) => (
            <label className="choice" key={kind.value}>
              <input
                type="radio"
                name="cite-kind"
                checked={fields.kind === kind.value}
                onChange={() => {
                  setFields({ ...fields, kind: kind.value });
                }}
              />
              <span>
                <strong>{kind.label}</strong>
              </span>
              <span className="hint">{kind.hint}</span>
            </label>
          ))}
        </fieldset>
      )}
      {!multiSource && (
        <Field label={S.citation.locator.pages} hint={S.citation.locator.pagesHint}>
          {(props) => (
            <input
              {...props}
              value={fields.locator.pages ?? ''}
              autoComplete="off"
              onChange={(event) => {
                setFields({
                  ...fields,
                  locator: { ...fields.locator, pages: event.target.value },
                });
              }}
            />
          )}
        </Field>
      )}
      {fields.kind === 'quote' && !multiSource && markedText !== null && (
        <div className="quoted-text" data-testid="quoted-text">
          <p className="quoted-text__label">{S.citation.quotedTextWord}</p>
          <blockquote>{markedText}</blockquote>
          <p className="hint">{S.citation.quotedTextEditHint}</p>
          {fields.passage.trim() !== '' && fields.passage.trim() !== markedText && (
            <p className="hint" data-testid="quoted-text-stale">
              {S.citation.quotedTextChanged(fields.passage.trim())}
            </p>
          )}
        </div>
      )}
      {fields.kind === 'quote' && !multiSource && markedText === null && typePassage && (
        <Field label={S.citation.passageLabel} hint={S.citation.passageHint} error={errors.passage}>
          {(props) => (
            <textarea
              {...props}
              rows={3}
              maxLength={2000}
              value={fields.passage}
              onChange={(event) => {
                setFields({ ...fields, passage: event.target.value });
              }}
            />
          )}
        </Field>
      )}
      <details className="disclosure" open={hasMore || undefined}>
        <summary>{S.citation.moreOptions}</summary>
        {!multiSource &&
          more.map((key) => (
            <Field key={key} label={LOCATOR_LABELS[key]}>
              {(props) => (
                <input
                  {...props}
                  value={fields.locator[key] ?? ''}
                  autoComplete="off"
                  maxLength={100}
                  onChange={(event) => {
                    setFields({
                      ...fields,
                      locator: { ...fields.locator, [key]: event.target.value },
                    });
                  }}
                />
              )}
            </Field>
          ))}
        <Field label={S.citation.noteLabel} hint={S.citation.noteHint} error={errors.note}>
          {(props) => (
            <input
              {...props}
              value={fields.note}
              maxLength={500}
              autoComplete="off"
              onChange={(event) => {
                setFields({ ...fields, note: event.target.value });
              }}
            />
          )}
        </Field>
        <Field label={S.citation.stanceLabel} hint={S.citation.stanceHint}>
          {(props) => (
            <select
              {...props}
              value={fields.stance}
              onChange={(event) => {
                setFields({ ...fields, stance: event.target.value as Stance });
              }}
            >
              {STANCES.map((stance) => (
                <option key={stance.value} value={stance.value}>
                  {stance.label}
                </option>
              ))}
            </select>
          )}
        </Field>
      </details>
    </>
  );
}

function summaryOf(source: Source): SourceSummary {
  return {
    id: source.id,
    title: source.title,
    authors: source.authors,
    year: source.year,
    url: source.url,
    type: source.type,
  };
}

export function CitationDialog({
  open,
  onClose,
  citation,
  known,
  selectionText,
  canCitePrecedingText,
  onSubmit,
}: {
  open: boolean;
  onClose: () => void;
  /** Present: edit this citation. Absent: insert a new one. */
  citation?: CitationDirective | undefined;
  /** Sources the editor already knows (the cited ones), to name them without a request. */
  known: ReadonlyMap<string, SourceSummary>;
  /** The text selected in the editor when the dialog opened: the text the citation supports. */
  selectionText: string;
  /**
   * Text of the same paragraph stands before the cursor, so a citation without its own text can
   * support that (provenance-1 §3.2). Otherwise the author has to say what the citation supports:
   * a bare citation with nothing before it is `citation_missing_anchor` and could not be saved.
   */
  canCitePrecedingText: boolean;
  onSubmit: (submit: CitationSubmit) => void;
}) {
  const editing = citation !== undefined;
  const [step, setStep] = useState<Step>('find');
  const [chosen, setChosen] = useState<SourceSummary | null>(null);
  const [fields, setFields] = useState<FieldState>(() => initialFields(citation));
  const [supported, setSupported] = useState(selectionText.replace(/\s*\n\s*/gu, ' '));
  const [errors, setErrors] = useState<CitationErrors>({});
  const [createFrom, setCreateFrom] = useState('');
  const [changing, setChanging] = useState(false);
  const multiSource = (citation?.sources.length ?? 0) > 1;

  useResetOnChange(open, (isOpen) => {
    if (!isOpen) return;
    setErrors({});
    setChanging(false);
    setSupported(selectionText.replace(/\s*\n\s*/gu, ' '));
    setFields(initialFields(citation));
    if (citation !== undefined) {
      const first = citation.sources[0];
      setChosen(first === undefined ? null : (known.get(first.sourceId) ?? null));
      setStep('details');
    } else {
      setChosen(null);
      setStep('find');
    }
  });

  const pick = (source: SourceSummary): void => {
    setChosen(source);
    setStep('details');
    if (changing) setFields((current) => ({ ...current, locator: {} }));
  };

  const submit = (): void => {
    const next: CitationErrors = {};
    const passage = fields.passage.trim();
    const quoting = fields.kind === 'quote' && !multiSource;
    const marked = editing
      ? markedTextOf(citation)
      : supported.trim() === ''
        ? null
        : supported.trim();
    if (!editing && supported.trim() === '' && (quoting || !canCitePrecedingText)) {
      next.supported = quoting ? S.citation.quotedTextRequired : S.citation.supportedRequired;
    }
    // A quote's verbatim passage is the marked text of the article: it is never asked for again.
    // A citation with marked words keeps its passage in step with them, so editing the words of the
    // article never leaves an older wording behind as the "verbatim" one. A citation without
    // marked text (it supports the text before it) keeps the passage that is typed.
    const quotedPassage = !quoting ? '' : (marked ?? passage);
    if (quoting && quotedPassage === '' && next.supported === undefined) {
      next.passage = S.citation.passageRequired;
    }
    if (fields.note.trim().includes('\n')) next.note = S.citation.noteSingleLine;
    setErrors(next);
    if (Object.keys(next).length > 0) return;
    const sourceRefs = multiSource
      ? (citation?.sources ?? [])
      : chosen === null
        ? []
        : [{ sourceId: chosen.id, locator: fields.locator }];
    if (sourceRefs.length === 0) return;
    const summaries = sourceRefs
      .map((ref) =>
        chosen !== null && ref.sourceId === chosen.id ? chosen : known.get(ref.sourceId),
      )
      .filter((s): s is SourceSummary => s !== undefined);
    onSubmit({
      label: editing || supported.trim() === '' ? null : supported.trim(),
      values: {
        id: citation?.id ?? uuidv7(),
        kind: multiSource ? (citation?.kind ?? 'synthesis') : fields.kind,
        stance: fields.stance,
        sources: sourceRefs,
        passage: quoting ? quotedPassage : null,
        note: fields.note.trim() === '' ? null : fields.note.trim(),
      },
      sources: summaries,
    });
  };

  const title = editing
    ? S.citation.editTitle
    : step === 'find'
      ? S.citation.insertTitle
      : step === 'create'
        ? S.citation.createTitle
        : S.citation.detailsTitle;

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={title}
      testId="dlg-citation"
      showClose
      footer={
        step === 'details' ? (
          <>
            {!editing && (
              <button
                className="btn"
                type="button"
                onClick={() => {
                  setStep('find');
                }}
              >
                {S.citation.back}
              </button>
            )}
            <button className="btn" type="button" onClick={onClose}>
              {S.cancel}
            </button>
            <button
              className="btn btn--primary"
              type="button"
              data-testid="citation-submit"
              onClick={submit}
            >
              {editing ? S.citation.save : S.citation.insert}
            </button>
          </>
        ) : undefined
      }
    >
      {step === 'create' ? (
        <SourceForm
          initialTitle={createFrom}
          onCancel={() => {
            setStep('find');
          }}
          submitLabel={S.citation.createAndContinue}
          onSaved={(created) => {
            pick(summaryOf(created));
          }}
        />
      ) : (
        <ModalBody>
          {step === 'find' && (
            <>
              <p className="hint">{S.citation.explain}</p>
              <SourceSearch
                initialQuery=""
                onPick={pick}
                onCreate={(query) => {
                  setCreateFrom(query);
                  setStep('create');
                }}
              />
            </>
          )}
          {step === 'details' && (
            <>
              <div className="source-chip" data-testid="citation-source">
                <div>
                  <p className="source-chip__label">{S.citation.sourceLabel}</p>
                  {multiSource ? (
                    <ul className="plain">
                      {(citation?.sources ?? []).map((ref) => {
                        const source = known.get(ref.sourceId);
                        return (
                          <li key={ref.sourceId}>
                            {source === undefined ? S.citation.unknownSource : sourceLabel(source)}
                          </li>
                        );
                      })}
                    </ul>
                  ) : (
                    <p>
                      <strong>{chosen === null ? S.citation.unknownSource : chosen.title}</strong>
                      {chosen !== null && <span className="meta"> {sourceLabel(chosen)}</span>}
                    </p>
                  )}
                </div>
                {!multiSource && (
                  <button
                    className="btn btn--sm"
                    type="button"
                    onClick={() => {
                      setChanging(true);
                      setStep('find');
                    }}
                  >
                    {S.citation.changeSource}
                  </button>
                )}
              </div>
              {editing ? (
                <Banner tone="info" title={S.citation.editScopeTitle}>
                  <p>{S.citation.editScopeBody}</p>
                  {chosen !== null && (
                    <p>
                      <a
                        href={`/sources/${chosen.id}`}
                        target="_blank"
                        rel="noopener"
                        data-testid="edit-source-link"
                      >
                        {S.citation.editSourceRecord}
                        <span className="visually-hidden"> {S.sources.openLinkNote}</span>
                      </a>
                    </p>
                  )}
                </Banner>
              ) : (
                <p className="hint">{S.citation.insertScope}</p>
              )}
              {!editing && (
                <Field
                  label={
                    fields.kind === 'quote' && !multiSource
                      ? S.citation.quotedTextLabel
                      : S.citation.supportedLabel
                  }
                  hint={
                    fields.kind === 'quote' && !multiSource
                      ? S.citation.quotedTextHint
                      : canCitePrecedingText
                        ? S.citation.supportedHintOptional
                        : S.citation.supportedHintRequired
                  }
                  error={errors.supported}
                >
                  {(props) => (
                    <textarea
                      {...props}
                      rows={2}
                      maxLength={500}
                      value={supported}
                      onChange={(event) => {
                        setSupported(event.target.value);
                        setErrors((current) => ({ ...current, supported: undefined }));
                      }}
                    />
                  )}
                </Field>
              )}
              <CitationFields
                fields={fields}
                setFields={setFields}
                errors={errors}
                multiSource={multiSource}
                markedText={editing ? markedTextOf(citation) : null}
                typePassage={editing}
              />
            </>
          )}
        </ModalBody>
      )}
    </Modal>
  );
}
