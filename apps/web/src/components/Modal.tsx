// Dialogs, sheets and drawers on the native <dialog> element (docs/design/knowledge-ui/README.md
// §3.2): showModal() moves focus in, makes the page behind inert, closes on Esc and returns focus
// to the opener. Content is mounted only while the dialog is open, so its state resets and a
// closed dialog costs nothing.
import { useEffect, useId, useLayoutEffect, useRef, type ReactNode } from 'react';

import { S } from '../lib/strings.ts';

import { Icon } from './ui.tsx';

export type ModalVariant = 'center' | 'sheet' | 'drawer' | 'drawer-start';

export interface ModalProps {
  readonly open: boolean;
  /** Called for every way of closing: Esc, the close button, a backdrop click, `onCancel`. */
  readonly onClose: () => void;
  readonly title: string;
  readonly children: ReactNode;
  readonly footer?: ReactNode;
  readonly variant?: ModalVariant;
  /** `alertdialog` for destructive confirmations (README §4.6). */
  readonly role?: 'dialog' | 'alertdialog';
  /** The backdrop does not close a confirmation dialog (README §4.6). Default true. */
  readonly closeOnBackdrop?: boolean;
  /** Show the Close button in the header (sheets and drawers; forms have Cancel instead). */
  readonly showClose?: boolean;
  readonly describedBy?: string;
  readonly testId?: string;
}

const CLASS: Record<ModalVariant, string | undefined> = {
  center: undefined,
  sheet: 'sheet',
  drawer: 'drawer',
  'drawer-start': 'drawer drawer--start',
};

export function Modal({
  open,
  onClose,
  title,
  children,
  footer,
  variant = 'center',
  role = 'dialog',
  closeOnBackdrop = true,
  showClose = false,
  describedBy,
  testId,
}: ModalProps) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const closedByParent = useRef(false);
  const onCloseRef = useRef(onClose);
  useEffect(() => {
    onCloseRef.current = onClose;
  });

  useLayoutEffect(() => {
    const dialog = ref.current;
    if (dialog === null) return;
    if (open && !dialog.open) {
      dialog.showModal();
      dialog.querySelector<HTMLElement>('[data-autofocus]')?.focus();
    } else if (!open && dialog.open) {
      // The `close` event of a close that the parent asked for is queued, and may be delivered
      // after the dialog was opened again; it must not close the new one.
      closedByParent.current = true;
      dialog.close();
    }
  }, [open]);

  useEffect(() => {
    const dialog = ref.current;
    if (dialog === null) return;
    // Esc is a request, answered by the parent: the dialog stays open until `open` turns false, so
    // the native state and the prop never disagree (a late `close` event of a native close could
    // otherwise reach a dialog that was opened again, and a refusal such as "busy" is honoured).
    const handleCancel = (event: Event): void => {
      event.preventDefault();
      onCloseRef.current();
    };
    // Fallback for closes that cannot be cancelled (the browser closes on a repeated Esc).
    const handleClose = (): void => {
      if (closedByParent.current) {
        closedByParent.current = false;
        return;
      }
      onCloseRef.current();
    };
    dialog.addEventListener('cancel', handleCancel);
    dialog.addEventListener('close', handleClose);
    return () => {
      dialog.removeEventListener('cancel', handleCancel);
      dialog.removeEventListener('close', handleClose);
    };
  }, []);

  return (
    <dialog
      ref={ref}
      className={CLASS[variant]}
      role={role === 'alertdialog' ? 'alertdialog' : undefined}
      aria-labelledby={titleId}
      aria-describedby={describedBy}
      data-testid={testId}
      onClick={(event) => {
        // A click on the backdrop is delivered to the dialog element itself.
        if (closeOnBackdrop && event.target === event.currentTarget) onClose();
      }}
    >
      {open && (
        <>
          <div className="dialog__head">
            <h2 id={titleId}>{title}</h2>
            {showClose && (
              <button className="btn btn--quiet" type="button" onClick={onClose}>
                <Icon name="x" />
                {S.close}
                <span className="visually-hidden"> {title.toLowerCase()}</span>
              </button>
            )}
          </div>
          {children}
          {footer !== undefined && <div className="dialog__foot">{footer}</div>}
        </>
      )}
    </dialog>
  );
}

export function ModalBody({ children }: { children: ReactNode }) {
  return <div className="dialog__body">{children}</div>;
}
