// Media upload from the editor (docs/design/knowledge-ui/README.md §4.3, UN-EDIT-10).
//
// Failures are classified by the stable `code` and `retryable` flag, never by text. A retryable
// failure (a timeout or lost connection, an upload that expired before it was finished) appears as
// `role="alert"` the moment it happens, so a screen reader announces it, and offers "Retry upload".
// Focus is never moved while the user may be typing alt text, except when the focused control
// disappears with the failure: then it moves to "Retry upload". A retry reuses the item's
// idempotency key, so a first attempt that actually succeeded is replayed, not duplicated.
import { useEffect, useId, useRef, useState } from 'react';

import { Modal, ModalBody } from '../components/Modal.tsx';
import { SignInLink } from '../components/SignInLink.tsx';
import { Banner, Field, useAnnounce } from '../components/ui.tsx';
import {
  ApiError,
  NETWORK_ERROR,
  newIdempotencyKey,
  uploadMedia as defaultUploader,
  type UploadedMedia,
  type UploadHandle,
} from '../lib/api.ts';
import { byteLabel } from '../lib/format.ts';
import { useResetOnChange } from '../lib/hooks.ts';
import { refreshSession } from '../lib/queries.ts';
import { registerUnsavedWork } from '../lib/session.ts';
import { S } from '../lib/strings.ts';
import type { MediaDescriptor } from '../lib/types.ts';
import { uuidv7 } from '../lib/uuid.ts';

export type Uploader = (
  file: File,
  options: { idempotencyKey: string; onProgress: (fraction: number) => void },
) => UploadHandle;

export type UploadFailure =
  | { kind: 'timeout' }
  | { kind: 'expired' }
  | { kind: 'too_large'; limit: string | undefined }
  | { kind: 'unsupported' }
  | { kind: 'session' }
  | { kind: 'other' };

/** Retryable by the user: a lost connection, a timeout, an expired upload (`retryable: true`). */
export function classifyUpload(error: unknown): { failure: UploadFailure; retryable: boolean } {
  if (!(error instanceof ApiError)) return { failure: { kind: 'other' }, retryable: false };
  switch (error.code) {
    case NETWORK_ERROR:
    case 'upload_timeout':
      return { failure: { kind: 'timeout' }, retryable: true };
    case 'upload_expired':
      return { failure: { kind: 'expired' }, retryable: true };
    case 'payload_too_large':
      return { failure: { kind: 'too_large', limit: error.problem?.limit }, retryable: false };
    case 'unsupported_media_type':
      return { failure: { kind: 'unsupported' }, retryable: false };
    case 'unauthenticated':
      // retryable once the user has signed in again (the retry fetches a fresh CSRF token first)
      return { failure: { kind: 'session' }, retryable: true };
    default:
      return { failure: { kind: 'other' }, retryable: error.retryable && error.status === 503 };
  }
}

export function failureCopy(failure: UploadFailure): { title: string; body?: string } {
  switch (failure.kind) {
    case 'timeout':
      return { title: S.upload.timeout, body: S.upload.timeoutBody };
    case 'expired':
      return { title: S.upload.expired, body: S.upload.expiredBody };
    case 'too_large':
      return { title: S.upload.tooLargeGeneric };
    case 'unsupported':
      return { title: S.upload.unsupported };
    case 'session':
      return { title: S.upload.sessionEnded };
    case 'other':
      return { title: S.upload.other };
  }
}

interface Item {
  readonly id: string;
  readonly file: File;
  readonly key: string;
  readonly status: 'uploading' | 'done' | 'failed';
  readonly progress: number;
  readonly failure?: UploadFailure;
  readonly retryable?: boolean;
  readonly media?: { id: string; type: string };
  /** The whole upload response, for the preview. */
  readonly uploaded?: UploadedMedia;
  readonly alt: string;
  readonly decorative: boolean;
  readonly altError?: boolean;
}

/**
 * The descriptor of a just-uploaded file. The upload response is the media record, with the
 * dimensions and the renditions that exist (the preview must not ask for one that does not); when
 * it lacks the kind, the stored type decides.
 */
export function descriptorOf(
  media: { id: string; type: string },
  uploaded: UploadedMedia = { id: media.id, media_type: media.type },
): MediaDescriptor {
  const type = uploaded.media_type;
  const kind: MediaDescriptor['kind'] =
    uploaded.kind ??
    (type === 'image/svg+xml'
      ? 'vector'
      : type.startsWith('image/')
        ? 'raster'
        : type.startsWith('video/')
          ? 'video'
          : type.startsWith('audio/')
            ? 'audio'
            : 'document');
  return { ...uploaded, id: media.id, media_type: type, kind };
}

export function directiveFor(item: Item): string | null {
  const media = item.media;
  if (media === undefined) return null;
  const quote = (text: string): string =>
    `"${text.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n')}"`;
  if (media.type.startsWith('image/')) {
    return item.decorative
      ? `::image{media=${media.id} decorative}`
      : `::image{media=${media.id} alt=${quote(item.alt.trim())}}`;
  }
  if (media.type === 'audio/mp4')
    return `::audio{media=${media.id} title=${quote(item.alt.trim())}}`;
  if (media.type === 'video/mp4')
    return `::video{media=${media.id} title=${quote(item.alt.trim())}}`;
  return null;
}

export function UploadDialog({
  open,
  onClose,
  onInsert,
  uploader = defaultUploader,
}: {
  open: boolean;
  onClose: () => void;
  /**
   * The directive to write, and what the upload response says about the file. The editor's preview
   * uses the descriptor at once: the saved article does not list the file until it is saved.
   */
  onInsert: (directive: string, media: MediaDescriptor) => void;
  uploader?: Uploader;
}) {
  const announce = useAnnounce();
  const [items, setItems] = useState<Item[]>([]);
  const handles = useRef(new Map<string, UploadHandle>());
  const retryButtons = useRef(new Map<string, HTMLButtonElement>());
  const hintId = useId();
  // Uploaded files that are not inserted yet (with the alt text typed for them) are unsaved work:
  // a lost session must not navigate away from them (src/lib/session.ts).
  const itemsRef = useRef(items);
  useEffect(() => {
    itemsRef.current = items;
  }, [items]);
  useEffect(
    () => registerUnsavedWork(() => itemsRef.current.some((item) => item.status !== 'failed')),
    [],
  );

  useResetOnChange(open, (isOpen) => {
    if (!isOpen) setItems([]);
  });
  useEffect(() => {
    const running = handles.current;
    if (!open) {
      for (const handle of running.values()) handle.abort();
      running.clear();
    }
  }, [open]);

  const patch = (id: string, change: Partial<Item>): void => {
    setItems((current) => current.map((item) => (item.id === id ? { ...item, ...change } : item)));
  };

  const start = (item: Item, isRetry: boolean): void => {
    if (isRetry) announce(S.upload.retrying);
    const handle = uploader(item.file, {
      idempotencyKey: item.key,
      onProgress: (fraction) => {
        patch(item.id, { progress: fraction });
      },
    });
    handles.current.set(item.id, handle);
    handle.promise.then(
      (media) => {
        handles.current.delete(item.id);
        patch(item.id, {
          status: 'done',
          progress: 1,
          media: { id: media.id, type: media.media_type },
          uploaded: media,
        });
        announce(isRetry ? S.upload.done : S.upload.doneNamed(item.file.name));
      },
      (error: unknown) => {
        handles.current.delete(item.id);
        if (error instanceof DOMException && error.name === 'AbortError') return;
        const { failure, retryable } = classifyUpload(error);
        patch(item.id, { status: 'failed', failure, retryable });
        // The focused "Cancel" button disappears with the progress row: move focus to Retry.
        requestAnimationFrame(() => {
          const active = document.activeElement;
          if (active === document.body || active === null)
            retryButtons.current.get(item.id)?.focus();
        });
      },
    );
  };

  const add = (files: FileList | null): void => {
    if (files === null) return;
    for (const file of Array.from(files)) {
      const item: Item = {
        id: uuidv7(),
        file,
        key: newIdempotencyKey(),
        status: 'uploading',
        progress: 0,
        alt: '',
        decorative: false,
      };
      setItems((current) => [...current, item]);
      start(item, false);
    }
  };

  const retry = (item: Item): void => {
    const next: Item = { ...item, status: 'uploading', progress: 0 };
    patch(item.id, { status: 'uploading', progress: 0 });
    if (item.failure?.kind === 'session') {
      // The user signed in again, probably in another tab: fetch the new CSRF token first.
      void refreshSession()
        .catch(() => undefined)
        .then(() => {
          start(next, true);
        });
      return;
    }
    start(next, true);
  };

  const remove = (item: Item): void => {
    handles.current.get(item.id)?.abort();
    handles.current.delete(item.id);
    setItems((current) => current.filter((candidate) => candidate.id !== item.id));
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={S.upload.title}
      showClose
      testId="dlg-upload"
      footer={
        <button className="btn" type="button" onClick={onClose}>
          {S.close}
        </button>
      }
    >
      <ModalBody>
        <div className="field">
          <label htmlFor="upload-file">{S.upload.fileLabel}</label>
          <input
            id="upload-file"
            type="file"
            multiple
            accept="image/png,image/jpeg,image/webp,image/gif,image/svg+xml,video/mp4,audio/mp4,application/pdf"
            aria-describedby={hintId}
            data-autofocus
            onChange={(event) => {
              add(event.target.files);
              event.target.value = '';
            }}
          />
          <p className="hint" id={hintId}>
            {S.upload.fileHint}
          </p>
        </div>
        {items.length > 0 && (
          <ul className="upload" aria-label={S.upload.listLabel}>
            {items.map((item) => (
              <li key={item.id} data-status={item.status}>
                <strong>{item.file.name}</strong>
                {item.status === 'uploading' && (
                  <>
                    <progress
                      className="progress"
                      max={100}
                      value={Math.round(item.progress * 100)}
                      aria-label={S.upload.uploading(item.file.name)}
                    />
                    <span className="meta">
                      {S.upload.percent(Math.round(item.progress * 100))}
                    </span>
                    <div className="toolbar">
                      <button
                        className="btn btn--sm btn--quiet"
                        type="button"
                        onClick={() => {
                          remove(item);
                        }}
                      >
                        {S.cancel}
                        <span className="visually-hidden"> {item.file.name}</span>
                      </button>
                    </div>
                  </>
                )}
                {item.status === 'failed' && item.failure !== undefined && (
                  <>
                    <Banner
                      tone="danger"
                      role="alert"
                      title={failureCopy(item.failure).title}
                      actions={item.failure.kind === 'session' ? <SignInLink /> : undefined}
                    >
                      {failureCopy(item.failure).body !== undefined && (
                        <p>{failureCopy(item.failure).body}</p>
                      )}
                    </Banner>
                    <div className="toolbar">
                      {item.retryable === true && (
                        <button
                          className="btn btn--sm"
                          type="button"
                          ref={(element) => {
                            if (element === null) retryButtons.current.delete(item.id);
                            else retryButtons.current.set(item.id, element);
                          }}
                          onClick={() => {
                            retry(item);
                          }}
                        >
                          {S.upload.retry}
                          <span className="visually-hidden"> {item.file.name}</span>
                        </button>
                      )}
                      <button
                        className="btn btn--sm btn--quiet"
                        type="button"
                        onClick={() => {
                          remove(item);
                        }}
                      >
                        {S.upload.remove}
                        <span className="visually-hidden"> {item.file.name}</span>
                      </button>
                    </div>
                  </>
                )}
                {item.status === 'done' && item.media !== undefined && (
                  <DoneRow
                    item={item}
                    onChange={(change) => {
                      patch(item.id, change);
                    }}
                    onInsert={() => {
                      const needsText = !item.decorative || !item.media?.type.startsWith('image/');
                      if (needsText && item.alt.trim() === '') {
                        patch(item.id, { altError: true });
                        return;
                      }
                      const directive = directiveFor(item);
                      if (directive !== null && item.media !== undefined) {
                        onInsert(directive, descriptorOf(item.media, item.uploaded));
                        onClose();
                      }
                    }}
                  />
                )}
              </li>
            ))}
          </ul>
        )}
      </ModalBody>
    </Modal>
  );
}

function DoneRow({
  item,
  onChange,
  onInsert,
}: {
  item: Item;
  onChange: (change: Partial<Item>) => void;
  onInsert: () => void;
}) {
  const type = item.media?.type ?? '';
  const isImage = type.startsWith('image/');
  const insertable = isImage || type === 'audio/mp4' || type === 'video/mp4';
  return (
    <>
      <p className="meta">
        {S.upload.done} {byteLabel(item.file.size)}
      </p>
      {insertable ? (
        <>
          {(!isImage || !item.decorative) && (
            <Field
              label={isImage ? S.upload.altLabel : 'Title'}
              hint={isImage ? S.upload.altHint : undefined}
              error={item.altError === true ? S.upload.altRequired : undefined}
            >
              {(props) => (
                <input
                  {...props}
                  value={item.alt}
                  onChange={(event) => {
                    onChange({ alt: event.target.value, altError: false });
                  }}
                />
              )}
            </Field>
          )}
          {isImage && (
            <label className="choice">
              <input
                type="checkbox"
                checked={item.decorative}
                onChange={(event) => {
                  onChange({ decorative: event.target.checked, altError: false });
                }}
              />
              <span>{S.upload.decorative}</span>
            </label>
          )}
          <div className="toolbar">
            <button className="btn btn--primary btn--sm" type="button" onClick={onInsert}>
              {S.upload.insert}
              <span className="visually-hidden"> {item.file.name}</span>
            </button>
          </div>
        </>
      ) : (
        <p className="hint">
          {S.upload.idLabel}: {item.media?.id}
        </p>
      )}
    </>
  );
}
