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

export function CalloutDialog({
  open,
  onClose,
  selection,
  onInsert,
}: {
  open: boolean;
  onClose: () => void;
  /** Text selected in the editor: it becomes the callout text. */
  selection: string;
  onInsert: (markup: string) => void;
}) {
  const [kind, setKind] = useState<CalloutKind>('note');
  const [text, setText] = useState(selection);
  const [collapsible, setCollapsible] = useState(false);
  const [title, setTitle] = useState('');
  const [titleError, setTitleError] = useState<string | undefined>();
  const titleField = useRef<HTMLInputElement>(null);
  useResetOnChange(open, (isOpen) => {
    if (!isOpen) return;
    setKind('note');
    setText(selection);
    setCollapsible(false);
    setTitle('');
    setTitleError(undefined);
  });

  const submit = (): void => {
    if (collapsible && title.trim() === '') {
      setTitleError(S.callout.titleRequired);
      titleField.current?.focus();
      return;
    }
    onInsert(calloutMarkup(kind, text, collapsible ? { title } : null));
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={S.callout.title}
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
            {S.callout.insert}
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
            <code>{calloutMarkup(kind, text, collapsible ? { title } : null).trim()}</code>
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
}: {
  open: boolean;
  onClose: () => void;
  selection: string;
  onInsert: (markup: string) => void;
}) {
  const [statement, setStatement] = useState(selection.replace(/\s*\n\s*/gu, ' '));
  const [error, setError] = useState<string | undefined>();
  const field = useRef<HTMLTextAreaElement>(null);
  useResetOnChange(open, (isOpen) => {
    if (!isOpen) return;
    setStatement(selection.replace(/\s*\n\s*/gu, ' '));
    setError(undefined);
  });

  const submit = (): void => {
    if (statement.trim() === '') {
      setError(S.claim.textRequired);
      field.current?.focus();
      return;
    }
    onInsert(claimMarkup(statement));
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={S.claim.title}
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
            {S.claim.insert}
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
        <p className="hint">{S.claim.alsoCite}</p>
      </ModalBody>
    </Modal>
  );
}
