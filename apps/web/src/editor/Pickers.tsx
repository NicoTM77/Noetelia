// Assistive pickers of the editor (docs/design/knowledge-ui/README.md §4.3): internal link and
// citation. A dialog with a search field and a list of results; the first result is chosen with
// Enter from the field, ArrowDown moves into the list, Esc cancels and returns the caret. They need
// no pointer.
import { useEffect, useRef, useState, type KeyboardEvent } from 'react';

import { Modal, ModalBody } from '../components/Modal.tsx';
import { ErrorBanner, Field } from '../components/ui.tsx';
import { useResetOnChange } from '../lib/hooks.ts';
import { getJson } from '../lib/api.ts';
import { pathLabel } from '../lib/format.ts';
import { S } from '../lib/strings.ts';
import type { Page, SearchHit, SourceSummary } from '../lib/types.ts';
import { uuidv7 } from '../lib/uuid.ts';

export interface PickerItem {
  readonly id: string;
  readonly label: string;
  readonly detail: string;
  readonly insert: (selection: string) => string;
}

function PickerDialog({
  open,
  onClose,
  title,
  searchLabel,
  hint,
  load,
  onPick,
  testId,
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  searchLabel: string;
  hint: string;
  load: (query: string, signal: AbortSignal) => Promise<PickerItem[]>;
  onPick: (item: PickerItem) => void;
  testId: string;
}) {
  const [query, setQuery] = useState('');
  const [items, setItems] = useState<PickerItem[]>([]);
  const [error, setError] = useState<unknown>(null);
  const [loading, setLoading] = useState(false);
  const list = useRef<HTMLUListElement>(null);

  useResetOnChange(open, (isOpen) => {
    if (isOpen) return;
    setQuery('');
    setItems([]);
    setError(null);
  });

  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      setLoading(true);
      load(query.trim(), controller.signal).then(
        (result) => {
          setItems(result);
          setError(null);
          setLoading(false);
        },
        (failure: unknown) => {
          if (failure instanceof DOMException && failure.name === 'AbortError') return;
          setError(failure);
          setLoading(false);
        },
      );
    }, 200);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [open, query, load]);

  const move = (event: KeyboardEvent<HTMLElement>, delta: number): void => {
    const buttons = Array.from(list.current?.querySelectorAll('button') ?? []);
    const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
    const next = buttons[Math.min(Math.max(index + delta, 0), buttons.length - 1)];
    if (next !== undefined) {
      event.preventDefault();
      next.focus();
    }
  };

  return (
    <Modal open={open} onClose={onClose} title={title} testId={testId} showClose>
      <ModalBody>
        <Field label={searchLabel} hint={hint}>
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
        {error !== null && <ErrorBanner error={error} what="the results" />}
        <p className="visually-hidden" role="status">
          {loading ? S.loading : `${String(items.length)} results`}
        </p>
        <ul
          className="picker-list"
          ref={list}
          aria-label={title}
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
                <strong>{item.label}</strong>
                {item.detail !== '' && <span className="meta">{item.detail}</span>}
              </button>
            </li>
          ))}
        </ul>
      </ModalBody>
    </Modal>
  );
}

const linkLoader = async (query: string, signal: AbortSignal): Promise<PickerItem[]> => {
  if (query === '') return [];
  const page = await getJson<Page<SearchHit>>('/search', {
    query: { q: query, match: 'title_prefix', entity_type: ['article', 'section'], limit: 20 },
    signal,
  });
  return page.items
    .filter((hit) => hit.entity_type === 'article' || hit.entity_type === 'section')
    .map((hit) => {
      const kind = hit.entity_type === 'article' ? 'article' : 'section';
      return {
        id: hit.id,
        label: hit.title,
        detail:
          hit.entity_type === 'section'
            ? `Section${hit.article?.title === undefined ? '' : ` in ${hit.article.title}`}`
            : `Article${hit.path.length > 0 ? ` · ${pathLabel(hit.path)}` : ''}`,
        insert: (selection: string) =>
          `[${escapeLabel(selection === '' ? hit.title : selection)}](noetelia:${kind}/${hit.id})`,
      };
    });
};

const sourceLoader = async (query: string, signal: AbortSignal): Promise<PickerItem[]> => {
  const page = await getJson<Page<SourceSummary>>('/sources', {
    query: { q: query === '' ? undefined : query, limit: 20 },
    signal,
  });
  return page.items.map((source) => ({
    id: source.id,
    label: source.title,
    detail: [source.authors.slice(0, 2).join(', '), source.year === null ? '' : String(source.year)]
      .filter((x) => x !== '')
      .join(' · '),
    insert: (selection: string) =>
      selection === ''
        ? `:cite{id=${uuidv7()} kind=paraphrase src="noetelia:source/${source.id}"}`
        : `:cite[${escapeLabel(selection)}]{id=${uuidv7()} kind=paraphrase src="noetelia:source/${source.id}"}`,
  }));
};

/** Brackets in a label are escaped so the label cannot end the directive early. */
export function escapeLabel(text: string): string {
  return text
    .replace(/\\/g, '\\\\')
    .replace(/\[/g, '\\[')
    .replace(/\]/g, '\\]')
    .replace(/\n/g, ' ');
}

export function LinkPicker({
  editing = false,
  ...props
}: {
  open: boolean;
  onClose: () => void;
  onPick: (item: PickerItem) => void;
  /** The target of an existing link is being changed: its text stays. */
  editing?: boolean;
}) {
  return (
    <PickerDialog
      {...props}
      title={editing ? S.editor.linkEditTitle : 'Insert internal link'}
      searchLabel="Find an article or section"
      hint={
        editing
          ? `${S.editor.linkEditHint} Enter chooses the first result.`
          : 'Type the start of a title. Enter inserts the first result.'
      }
      load={linkLoader}
      testId="dlg-link"
    />
  );
}

export function CitationPicker(props: {
  open: boolean;
  onClose: () => void;
  onPick: (item: PickerItem) => void;
}) {
  return (
    <PickerDialog
      {...props}
      title="Insert citation"
      searchLabel="Find a source"
      hint="Search by title or author. Enter inserts the first result."
      load={sourceLoader}
      testId="dlg-citation"
    />
  );
}
