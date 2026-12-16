// The timing rules of `uploadMedia` (card v0.2-11 review round 1): an idle timer that every progress
// event resets, an overall bound above the server's 1200 s request deadline, and no total time
// limit on a healthy transfer. A fake `XMLHttpRequest` and fake timers stand in for the browser.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  type ApiError,
  NETWORK_ERROR,
  UPLOAD_IDLE_TIMEOUT_MS,
  UPLOAD_OVERALL_TIMEOUT_MS,
  onUnauthenticated,
  uploadMedia,
} from './api.ts';

class FakeXhr {
  static last: FakeXhr;
  headers: Record<string, string> = {};
  timeout = 0;
  responseType = '';
  status = 0;
  responseText = '';
  aborted = false;
  upload: { onprogress: ((event: unknown) => void) | null; onload: (() => void) | null } = {
    onprogress: null,
    onload: null,
  };
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
  ontimeout: (() => void) | null = null;
  onabort: (() => void) | null = null;

  constructor() {
    FakeXhr.last = this;
  }
  open(): void {
    // not needed by the tests
  }
  setRequestHeader(name: string, value: string): void {
    this.headers[name] = value;
  }
  send(): void {
    // the tests drive the events themselves
  }
  abort(): void {
    this.aborted = true;
    this.onabort?.();
  }

  progress(loaded: number, total: number): void {
    this.upload.onprogress?.({ lengthComputable: true, loaded, total });
  }
  bodySent(): void {
    this.upload.onload?.();
  }
  respond(status: number, body: unknown): void {
    this.status = status;
    this.responseText = JSON.stringify(body);
    this.onload?.();
  }
}

const file = new File(['x'], 'photo.png', { type: 'image/png' });
const CREATED = { id: '0190a1b2-0000-7000-8000-000000000001', media_type: 'image/png' };

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('XMLHttpRequest', FakeXhr);
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  onUnauthenticated(undefined);
});

async function settle(promise: Promise<unknown>): Promise<{ ok: unknown } | { error: unknown }> {
  return promise.then(
    (ok) => ({ ok }),
    (error: unknown) => ({ error }),
  );
}

describe('uploadMedia timing', () => {
  it('does not limit the total time of a transfer that keeps progressing', async () => {
    const handle = uploadMedia(file, { idempotencyKey: 'k1' });
    const result = settle(handle.promise);
    const xhr = FakeXhr.last;
    // 200 s in total, a progress event every 30 s: far beyond a 60 s total bound
    for (let second = 30; second <= 210; second += 30) {
      await vi.advanceTimersByTimeAsync(30_000);
      xhr.progress(second, 210);
    }
    xhr.bodySent();
    xhr.respond(201, CREATED);
    expect(await result).toEqual({ ok: CREATED });
    expect(xhr.aborted).toBe(false);
  });

  it('waits for the server after the body was sent: a 65 s answer is a success, not a timeout', async () => {
    const handle = uploadMedia(file, { idempotencyKey: 'k2' });
    const result = settle(handle.promise);
    const xhr = FakeXhr.last;
    xhr.progress(1, 1);
    xhr.bodySent();
    await vi.advanceTimersByTimeAsync(65_000);
    xhr.respond(201, CREATED);
    expect(await result).toEqual({ ok: CREATED });
    expect(xhr.aborted).toBe(false);
  });

  it('Firefox event order: the last progress event ends the body, upload.load comes with the response', async () => {
    // Firefox fires `upload.load` only together with the response (measured: final progress at
    // 0.05 s, upload.load at 10.02 s), so a 65 s answer must not depend on `bodySent()`.
    const handle = uploadMedia(file, { idempotencyKey: 'k2b' });
    const result = settle(handle.promise);
    const xhr = FakeXhr.last;
    xhr.progress(50, 100);
    xhr.progress(100, 100); // no bodySent() here
    await vi.advanceTimersByTimeAsync(65_000);
    expect(xhr.aborted).toBe(false);
    xhr.respond(201, CREATED);
    expect(await result).toEqual({ ok: CREATED });
  });

  it('does not re-arm the idle timer by a progress event after the body was sent', async () => {
    const handle = uploadMedia(file, { idempotencyKey: 'k2c' });
    const result = settle(handle.promise);
    const xhr = FakeXhr.last;
    xhr.progress(100, 100);
    xhr.progress(100, 100); // a repeated final event
    await vi.advanceTimersByTimeAsync(UPLOAD_IDLE_TIMEOUT_MS * 2);
    expect(xhr.aborted).toBe(false);
    xhr.respond(201, CREATED);
    expect(await result).toEqual({ ok: CREATED });
  });

  it('keeps the idle bound for a body that stops before the end (loaded < total)', async () => {
    const handle = uploadMedia(file, { idempotencyKey: 'k2d' });
    const result = settle(handle.promise);
    const xhr = FakeXhr.last;
    xhr.progress(99, 100);
    await vi.advanceTimersByTimeAsync(UPLOAD_IDLE_TIMEOUT_MS);
    expect(xhr.aborted).toBe(true);
    expect(await result).toMatchObject({ error: { code: NETWORK_ERROR, retryable: true } });
  });

  it('keeps waiting for processing for several minutes (the server deadline decides)', async () => {
    const handle = uploadMedia(file, { idempotencyKey: 'k3' });
    const result = settle(handle.promise);
    const xhr = FakeXhr.last;
    xhr.bodySent();
    await vi.advanceTimersByTimeAsync(600_000);
    xhr.respond(201, CREATED);
    expect(await result).toEqual({ ok: CREATED });
  });

  it('treats a stall as a lost connection: retryable network_error, upload aborted', async () => {
    const handle = uploadMedia(file, { idempotencyKey: 'k4' });
    const result = settle(handle.promise);
    const xhr = FakeXhr.last;
    xhr.progress(10, 100);
    await vi.advanceTimersByTimeAsync(UPLOAD_IDLE_TIMEOUT_MS - 1);
    expect(xhr.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    const outcome = await result;
    expect(xhr.aborted).toBe(true);
    expect(outcome).toHaveProperty('error');
    const error = (outcome as { error: ApiError }).error;
    expect(error.code).toBe(NETWORK_ERROR);
    expect(error.retryable).toBe(true);
  });

  it('measures the idle time from the last progress event, not from the start', async () => {
    const handle = uploadMedia(file, { idempotencyKey: 'k5' });
    const result = settle(handle.promise);
    const xhr = FakeXhr.last;
    await vi.advanceTimersByTimeAsync(UPLOAD_IDLE_TIMEOUT_MS - 1_000);
    xhr.progress(1, 10); // resets the timer
    await vi.advanceTimersByTimeAsync(UPLOAD_IDLE_TIMEOUT_MS - 1_000);
    expect(xhr.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(xhr.aborted).toBe(true);
    expect(await result).toMatchObject({ error: { code: NETWORK_ERROR } });
  });

  it('bounds the whole attempt above the server request deadline of 1200 s', () => {
    uploadMedia(file, { idempotencyKey: 'k6' });
    expect(FakeXhr.last.timeout).toBe(UPLOAD_OVERALL_TIMEOUT_MS);
    expect(UPLOAD_OVERALL_TIMEOUT_MS).toBeGreaterThan(1_200_000);
    // the idle bound is a bound of inactivity, comfortably above the server's 30 s idle timeout
    expect(UPLOAD_IDLE_TIMEOUT_MS).toBeGreaterThan(30_000);
  });

  it('reports the overall bound as a retryable lost connection', async () => {
    const handle = uploadMedia(file, { idempotencyKey: 'k7' });
    const result = settle(handle.promise);
    FakeXhr.last.bodySent();
    FakeXhr.last.ontimeout?.();
    expect(await result).toMatchObject({
      error: { code: NETWORK_ERROR, retryable: true },
    });
  });

  it('the user cancelling is an abort, never a network error', async () => {
    const handle = uploadMedia(file, { idempotencyKey: 'k8' });
    const result = settle(handle.promise);
    handle.abort();
    const outcome = await result;
    expect(outcome).toMatchObject({ error: { name: 'AbortError' } });
    // and the idle timer does not fire afterwards
    await vi.advanceTimersByTimeAsync(UPLOAD_IDLE_TIMEOUT_MS * 2);
  });

  it('the injected bounds apply (tests of the screens use short ones)', async () => {
    const handle = uploadMedia(file, { idempotencyKey: 'k9', idleTimeoutMs: 500 });
    const result = settle(handle.promise);
    await vi.advanceTimersByTimeAsync(500);
    expect(await result).toMatchObject({ error: { code: NETWORK_ERROR } });
  });
});

describe('uploadMedia answers', () => {
  it('maps a 408 upload_timeout to its stable code and retryable flag', async () => {
    const handle = uploadMedia(file, { idempotencyKey: 'k10' });
    const result = settle(handle.promise);
    FakeXhr.last.respond(408, { code: 'upload_timeout', title: 'x', retryable: true });
    expect(await result).toMatchObject({
      error: { status: 408, code: 'upload_timeout', retryable: true },
    });
  });

  it('tells the application about a 401 and still rejects with the stable code', async () => {
    const lost = vi.fn();
    onUnauthenticated(lost);
    const handle = uploadMedia(file, { idempotencyKey: 'k11' });
    const result = settle(handle.promise);
    FakeXhr.last.respond(401, { code: 'unauthenticated', title: 'x', retryable: false });
    expect(await result).toMatchObject({ error: { code: 'unauthenticated' } });
    expect(lost).toHaveBeenCalledOnce();
  });

  it('sends the same idempotency key on every attempt it is given', () => {
    uploadMedia(file, { idempotencyKey: 'key-one' });
    expect(FakeXhr.last.headers['Idempotency-Key']).toBe('key-one');
    expect(FakeXhr.last.headers['Content-Type']).toBe('image/png');
  });
});
