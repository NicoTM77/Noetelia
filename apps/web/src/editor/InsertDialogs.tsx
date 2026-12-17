// Insert callout and insert claim: each explains what the construct is at the moment it is chosen
// (card t_6c4e5e57, item 7), then writes the directive of noetelia-markdown-1 §5.2.
//   callout   :::callout{kind=note|tip|warning|important} … :::
//   details   :::details[Title] … :::   (the collapsible form; the callout nests inside it, so its
//             fence is the shorter one: a container fence must be shorter than its parent's, §5.1)
//   claim     :claim[statement]{id=<uuidv7>}
import { useRef, useState } from 'react';

import { Modal, ModalBody } from '../components/Modal.tsx';
import { Field } from '../components/ui.tsx';
import { useResetOnChange } from '../lib/hooks.ts';
import { S } from '../lib/strings.ts';
import { uuidv7 } from '../lib/uuid.ts';

import { calloutBlock, mediaAttributes, type MediaInsert } from './inserts.ts';

export type CalloutKind = 'note' | 'tip' | 'warning' | 'important';

const CALLOUTS: readonly { kind: CalloutKind; label: string; hint: string }[] = [
  { kind: 'note', label: S.callout.note, hint: S.callout.noteHint },
  { kind: 'tip', label: S.callout.tip, hint: S.callout.tipHint },
  { kind: 'warning', label: S.callout.warning, hint: S.callout.warningHint },
  { kind: 'important', label: S.callout.important, hint: S.callout.importantHint },
];

/** Escapes what a directive label cannot hold literally: `\`, and the brackets that would end it. */
export function escapeDirectiveLabel(text: string): string {
  return text
    .replace(/\\/gu, '\\\\')
    .replace(/\[/gu, '\\[')
    .replace(/\]/gu, '\\]')
    .replace(/\s*\n\s*/gu, ' ');
}

/** The Markdown of a callout, collapsible or not. */
export function calloutMarkup(
  kind: CalloutKind,
  text: string,
  collapsible: { title: string } | null,
): string {
  const body = text.trim() === '' ? S.callout.textPlaceholder : text.trim();
  if (collapsible === null) return `\n:::callout{kind=${kind}}\n${body}\n:::\n`;
  return `\n::::details[${escapeDirectiveLabel(collapsible.title.trim())}]\n:::callout{kind=${kind}}\n${body}\n:::\n::::\n`;
}

export function claimMarkup(statement: string, id: string = uuidv7()): string {
  return `:claim[${escapeDirectiveLabel(statement.trim())}]{id=${id}}`;
}

/** What an existing callout is made of: the same fields the Insert dialog asks for. */
export interface CalloutValues {
  readonly kind: CalloutKind;
  readonly text: string;
  readonly collapsibleTitle: string | null;
  /** The callout's own title as written, carried through unchanged (this dialog has no field). */
  readonly label?: string | null | undefined;
  /** Colons of the callout fence, kept so a body with its own directives stays valid. */
  readonly fence: number;
}

export function CalloutDialog({
  open,
  onClose,
  selection,
  onInsert,
  existing,
}: {
  open: boolean;
  onClose: () => void;
  /** Text selected in the editor: it becomes the callout text. */
  selection: string;
  /** Insert: the markup with its blank lines. Edit: the callout block that replaces the old one. */
  onInsert: (markup: string) => void;
  /** Present: the dialog edits this callout in place instead of inserting a new one. */
  existing?: CalloutValues | undefined;
}) {
  const [kind, setKind] = useState<CalloutKind>(existing?.kind ?? 'note');
  const [text, setText] = useState(existing?.text ?? selection);
  const [collapsible, setCollapsible] = useState(existing?.collapsibleTitle != null);
  const [title, setTitle] = useState(existing?.collapsibleTitle ?? '');
  const [titleError, setTitleError] = useState<string | undefined>();
  const titleField = useRef<HTMLInputElement>(null);
  useResetOnChange(open, (isOpen) => {
    if (!isOpen) return;
    setKind(existing?.kind ?? 'note');
    setText(existing?.text ?? selection);
    setCollapsible(existing?.collapsibleTitle != null);
    setTitle(existing?.collapsibleTitle ?? '');
    setTitleError(undefined);
  });

  const markup = (): string =>
    existing === undefined
      ? calloutMarkup(kind, text, collapsible ? { title } : null)
      : calloutBlock(
          kind,
          text,
          collapsible ? { title } : null,
          existing.fence,
          S.callout.textPlaceholder,
          existing.label ?? null,
        );

  const submit = (): void => {
    if (collapsible && title.trim() === '') {
      setTitleError(S.callout.titleRequired);
      titleField.current?.focus();
      return;
    }
    onInsert(markup());
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={existing === undefined ? S.callout.title : S.callout.editTitle}
      testId="dlg-callout"
      footer={
        <>
          <button className="btn" type="button" onClick={onClose}>
            {S.cancel}
          </button>
          <button
            className="btn btn--primary"
            type="button"
            onClick={submit}
            data-testid="callout-insert"
          >
            {existing === undefined ? S.callout.insert : S.callout.save}
          </button>
        </>
      }
    >
      <ModalBody>
        <p className="hint">{S.callout.explain}</p>
        <fieldset>
          <legend>
            <strong>{S.callout.kindLegend}</strong>
          </legend>
          {CALLOUTS.map((item) => (
            <label className="choice" key={item.kind}>
              <input
                type="radio"
                name="callout-kind"
                checked={kind === item.kind}
                data-autofocus={item.kind === 'note' ? true : undefined}
                onChange={() => {
                  setKind(item.kind);
                }}
              />
              <span>
                <strong>{item.label}</strong>
              </span>
              <span className="hint">{item.hint}</span>
            </label>
          ))}
        </fieldset>
        <Field label={S.callout.textLabel}>
          {(props) => (
            <textarea
              {...props}
              rows={3}
              value={text}
              placeholder={S.callout.textPlaceholder}
              onChange={(event) => {
                setText(event.target.value);
              }}
            />
          )}
        </Field>
        <label className="choice choice--check">
          <input
            type="checkbox"
            checked={collapsible}
            onChange={(event) => {
              setCollapsible(event.target.checked);
            }}
          />
          <span>
            <strong>{S.callout.collapsible}</strong>
          </span>
          <span className="hint">{S.callout.collapsibleHint}</span>
        </label>
        {collapsible && (
          <Field label={S.callout.titleLabel} hint={S.callout.titleHint} error={titleError}>
            {(props) => (
              <input
                {...props}
                ref={titleField}
                value={title}
                maxLength={200}
                autoComplete="off"
                onChange={(event) => {
                  setTitle(event.target.value);
                  setTitleError(undefined);
                }}
              />
            )}
          </Field>
        )}
        <details className="disclosure">
          <summary>{S.callout.preview}</summary>
          <pre className="markup-preview">
            <code>{markup().trim()}</code>
          </pre>
        </details>
      </ModalBody>
    </Modal>
  );
}

export function ClaimDialog({
  open,
  onClose,
  selection,
  onInsert,
  existing,
  onSave,
}: {
  open: boolean;
  onClose: () => void;
  selection: string;
  onInsert: (markup: string) => void;
  /** Present: the statement of this claim is edited in place; its ID and citations stay. */
  existing?: string | undefined;
  /** Edit: the new statement, which replaces the label of the claim. */
  onSave?: ((statement: string) => void) | undefined;
}) {
  const start = existing ?? selection.replace(/\s*\n\s*/gu, ' ');
  const [statement, setStatement] = useState(start);
  const [error, setError] = useState<string | undefined>();
  const field = useRef<HTMLTextAreaElement>(null);
  useResetOnChange(open, (isOpen) => {
    if (!isOpen) return;
    setStatement(start);
    setError(undefined);
  });

  const submit = (): void => {
    if (statement.trim() === '') {
      setError(S.claim.textRequired);
      field.current?.focus();
      return;
    }
    if (existing !== undefined && onSave !== undefined) onSave(statement.trim());
    else onInsert(claimMarkup(statement));
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={existing === undefined ? S.claim.title : S.claim.editTitle}
      testId="dlg-claim"
      footer={
        <>
          <button className="btn" type="button" onClick={onClose}>
            {S.cancel}
          </button>
          <button
            className="btn btn--primary"
            type="button"
            onClick={submit}
            data-testid="claim-insert"
          >
            {existing === undefined ? S.claim.insert : S.claim.save}
          </button>
        </>
      }
    >
      <ModalBody>
        <p className="hint">{S.claim.explain}</p>
        <Field label={S.claim.textLabel} hint={S.claim.textHint} error={error}>
          {(props) => (
            <textarea
              {...props}
              ref={field}
              rows={3}
              value={statement}
              data-autofocus
              onChange={(event) => {
                setStatement(event.target.value);
                setError(undefined);
              }}
            />
          )}
        </Field>
        {existing === undefined && <p className="hint">{S.claim.alsoCite}</p>}
      </ModalBody>
    </Modal>
  );
}

/**
 * Edit an image, audio or video that is already in the article: its alternative text (or
 * title) and, for an image, whether it is decorative. The upload dialog is for new files; the
 * file, its caption and its credit are not touched.
 */
export function MediaDetailsDialog({
  open,
  onClose,
  insert,
  onSave,
}: {
  open: boolean;
  onClose: () => void;
  insert: MediaInsert | undefined;
  /** The whole `{…}` attribute list to write, with the changed text and the decorative flag. */
  onSave: (attributes: string) => void;
}) {
  const isImage = insert?.directive === 'image';
  const [text, setText] = useState(insert?.text ?? '');
  const [decorative, setDecorative] = useState(insert?.decorative ?? false);
  const [error, setError] = useState<string | undefined>();
  const field = useRef<HTMLInputElement>(null);
  useResetOnChange(open, (isOpen) => {
    if (!isOpen) return;
    setText(insert?.text ?? '');
    setDecorative(insert?.decorative ?? false);
    setError(undefined);
  });

  const submit = (): void => {
    if (insert === undefined) return;
    if (!(isImage && decorative) && text.trim() === '') {
      setError(S.mediaEdit.required);
      field.current?.focus();
      return;
    }
    onSave(mediaAttributes(insert, { text, decorative: isImage && decorative }));
  };

  const title =
    insert?.directive === 'audio'
      ? S.mediaEdit.audioTitle
      : insert?.directive === 'video'
        ? S.mediaEdit.videoTitle
        : S.mediaEdit.imageTitle;
  return (
    <Modal
      open={open && insert !== undefined}
      onClose={onClose}
      title={title}
      testId="dlg-media"
      footer={
        <>
          <button className="btn" type="button" onClick={onClose}>
            {S.cancel}
          </button>
          <button
            className="btn btn--primary"
            type="button"
            onClick={submit}
            data-testid="media-save"
          >
            {S.mediaEdit.save}
          </button>
        </>
      }
    >
      <ModalBody>
        <p className="hint">{S.mediaEdit.explain}</p>
        {!(isImage && decorative) && (
          <Field
            label={isImage ? S.mediaEdit.imageText : S.mediaEdit.mediaText}
            hint={isImage ? S.mediaEdit.imageHint : undefined}
            error={error}
          >
            {(props) => (
              <input
                {...props}
                ref={field}
                value={text}
                data-autofocus
                autoComplete="off"
                onChange={(event) => {
                  setText(event.target.value);
                  setError(undefined);
                }}
              />
            )}
          </Field>
        )}
        {isImage && (
          <label className="choice choice--check">
            <input
              type="checkbox"
              checked={decorative}
              onChange={(event) => {
                setDecorative(event.target.checked);
                setError(undefined);
              }}
            />
            <span>
              <strong>{S.mediaEdit.decorative}</strong>
            </span>
          </label>
        )}
      </ModalBody>
    </Modal>
  );
}
