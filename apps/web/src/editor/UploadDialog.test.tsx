// A failed upload is announced by a screen reader and can be retried (timeout and expired upload).
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';

import { AnnounceProvider } from '../components/ui.tsx';
import { ApiError, NETWORK_ERROR, type UploadHandle } from '../lib/api.ts';
import { S } from '../lib/strings.ts';

import { UploadDialog, classifyUpload, directiveFor, type Uploader } from './UploadDialog.tsx';

const MEDIA_ID = '0198a000-0000-7000-8000-0000000000aa';

function failure(code: string, status: number, retryable: boolean, extra = {}): ApiError {
  return new ApiError({
    status,
    code,
    retryable,
    problem: { status, code, title: code, retryable, ...extra },
  });
}

interface Attempt {
  readonly key: string;
  readonly file: File;
  resolve(): void;
  reject(error: unknown): void;
}

function fakeUploader() {
  const attempts: Attempt[] = [];
  const uploader: Uploader = (file, options) => {
    let resolve!: (value: { id: string; media_type: string }) => void;
    let reject!: (reason: unknown) => void;
    const promise = new Promise<{ id: string; media_type: string }>((res, rej) => {
      resolve = res;
      reject = rej;
    });
    attempts.push({
      key: options.idempotencyKey,
      file,
      resolve: () => {
        resolve({ id: MEDIA_ID, media_type: file.type });
      },
      reject,
    });
    const handle: UploadHandle = { promise, abort: vi.fn() };
    return handle;
  };
  return { attempts, uploader };
}

async function start() {
  const { attempts, uploader } = fakeUploader();
  const onInsert = vi.fn();
  const user = userEvent.setup();
  render(
    <AnnounceProvider>
      <UploadDialog open onClose={() => undefined} onInsert={onInsert} uploader={uploader} />
    </AnnounceProvider>,
  );
  const file = new File([new Uint8Array(8)], 'diagram.png', { type: 'image/png' });
  await user.upload(screen.getByLabelText(S.upload.fileLabel), file);
  await waitFor(() => {
    expect(attempts).toHaveLength(1);
  });
  return { attempts, user, onInsert };
}

describe('classifyUpload', () => {
  it('maps the stable codes, never the text', () => {
    expect(classifyUpload(failure('upload_timeout', 408, true))).toEqual({
      failure: { kind: 'timeout' },
      retryable: true,
    });
    expect(classifyUpload(failure(NETWORK_ERROR, 0, true))).toEqual({
      failure: { kind: 'timeout' },
      retryable: true,
    });
    expect(classifyUpload(failure('upload_expired', 410, true))).toEqual({
      failure: { kind: 'expired' },
      retryable: true,
    });
    expect(classifyUpload(failure('payload_too_large', 413, false)).retryable).toBe(false);
    expect(classifyUpload(failure('unsupported_media_type', 415, false)).failure.kind).toBe(
      'unsupported',
    );
    expect(classifyUpload(new Error('boom')).retryable).toBe(false);
  });
});

describe('UploadDialog failure and retry', () => {
  it.each([
    ['timeout', failure('upload_timeout', 408, true), S.upload.timeout],
    ['lost connection', failure(NETWORK_ERROR, 0, true), S.upload.timeout],
    ['expired upload', failure('upload_expired', 410, true), S.upload.expired],
  ])('announces a %s as an alert and offers Retry upload', async (_name, error, text) => {
    const { attempts } = await start();
    attempts[0]?.reject(error);

    // role="alert" is announced by screen readers the moment it is inserted
    const alert = await screen.findByRole('alert');
    expect(within(alert).getByText(text)).toBeTruthy();
    const retry = screen.getByRole('button', { name: new RegExp(S.upload.retry) });
    expect(retry).toBeTruthy();
  });

  it('moves focus to Retry only when the focused control disappears with the failure', async () => {
    const { attempts, user } = await start();
    // the user is on "Cancel" while the upload runs; it is replaced by the failure
    await user.tab();
    const cancel = screen.getByRole('button', { name: new RegExp(`^${S.cancel}`) });
    cancel.focus();
    expect(document.activeElement).toBe(cancel);
    attempts[0]?.reject(failure('upload_timeout', 408, true));
    const retry = await screen.findByRole('button', { name: new RegExp(S.upload.retry) });
    await waitFor(() => {
      expect(document.activeElement).toBe(retry);
    });
  });

  it('does not take focus away from a field the user is typing in', async () => {
    const { attempts } = await start();
    const field = screen.getByLabelText(S.upload.fileLabel);
    field.focus();
    attempts[0]?.reject(failure('upload_timeout', 408, true));
    await screen.findByRole('alert');
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(document.activeElement).toBe(field);
  });

  it('retries on request with the same idempotency key, announces it, and then succeeds', async () => {
    const { attempts, user } = await start();
    attempts[0]?.reject(failure('upload_timeout', 408, true));
    await user.click(await screen.findByRole('button', { name: new RegExp(S.upload.retry) }));

    await waitFor(() => {
      expect(attempts).toHaveLength(2);
    });
    expect(attempts[1]?.key).toBe(attempts[0]?.key);
    expect(document.getElementById('announcer')?.textContent).toContain(S.upload.retrying);
    // the failure is gone while the retry runs
    expect(screen.queryByRole('alert')).toBeNull();

    attempts[1]?.resolve();
    expect(await screen.findByRole('button', { name: new RegExp(S.upload.insert) })).toBeTruthy();
    expect(document.getElementById('announcer')?.textContent).toContain(S.upload.done);
  });

  it('never retries by itself: one attempt until the user acts', async () => {
    const { attempts } = await start();
    attempts[0]?.reject(failure('upload_expired', 410, true));
    await screen.findByRole('alert');
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(attempts).toHaveLength(1);
  });

  it('offers no Retry for a failure that a retry cannot fix', async () => {
    const { attempts } = await start();
    attempts[0]?.reject(failure('unsupported_media_type', 415, false));
    const alert = await screen.findByRole('alert');
    expect(within(alert).getByText(S.upload.unsupported)).toBeTruthy();
    expect(screen.queryByRole('button', { name: new RegExp(S.upload.retry) })).toBeNull();
    expect(screen.getByRole('button', { name: new RegExp(S.upload.remove) })).toBeTruthy();
  });

  it('requires alternative text (or Decorative) before an image is inserted', async () => {
    const { attempts, user, onInsert } = await start();
    attempts[0]?.resolve();
    const insert = await screen.findByRole('button', { name: new RegExp(S.upload.insert) });
    await user.click(insert);
    expect(onInsert).not.toHaveBeenCalled();
    expect(await screen.findByText(S.upload.altRequired)).toBeTruthy();

    await user.type(screen.getByLabelText(new RegExp(S.upload.altLabel)), 'A cat "Mimi" on a sofa');
    await user.click(screen.getByRole('button', { name: new RegExp(S.upload.insert) }));
    expect(onInsert).toHaveBeenCalledWith(
      `::image{media=${MEDIA_ID} alt="A cat \\"Mimi\\" on a sofa"}`,
      expect.objectContaining({ id: MEDIA_ID }),
    );
  });

  it('lets a decorative image through without alternative text', async () => {
    const { attempts, user, onInsert } = await start();
    attempts[0]?.resolve();
    await user.click(await screen.findByLabelText(S.upload.decorative));
    await user.click(screen.getByRole('button', { name: new RegExp(S.upload.insert) }));
    expect(onInsert).toHaveBeenCalledWith(
      `::image{media=${MEDIA_ID} decorative}`,
      // the editor's preview needs the descriptor at once (the saved article does not list it yet)
      expect.objectContaining({ id: MEDIA_ID, kind: 'raster' }),
    );
  });
});

describe('directiveFor', () => {
  const base = {
    id: 'x',
    file: new File([], 'a'),
    key: 'k',
    status: 'done' as const,
    progress: 1,
    alt: 'Line one\nline two',
    decorative: false,
  };
  it('escapes quotes, backslashes and newlines so the text cannot end the attribute', () => {
    const directive = directiveFor({
      ...base,
      alt: 'a "b" \\ c\nd',
      media: { id: MEDIA_ID, type: 'image/png' },
    });
    expect(directive).toBe(`::image{media=${MEDIA_ID} alt="a \\"b\\" \\\\ c\\nd"}`);
  });
  it('audio and video carry a title', () => {
    expect(directiveFor({ ...base, alt: 'Talk', media: { id: MEDIA_ID, type: 'audio/mp4' } })).toBe(
      `::audio{media=${MEDIA_ID} title="Talk"}`,
    );
    expect(directiveFor({ ...base, alt: 'Clip', media: { id: MEDIA_ID, type: 'video/mp4' } })).toBe(
      `::video{media=${MEDIA_ID} title="Clip"}`,
    );
  });
  it('has no directive for a PDF', () => {
    expect(directiveFor({ ...base, media: { id: MEDIA_ID, type: 'application/pdf' } })).toBeNull();
  });
});
