// REST client of the knowledge UI (docs/API_SPECIFICATION.md §2, §8, §14). Same origin only.
//
// Rules that the screens rely on:
// - Errors are branched on the stable `code` and `retryable`, never on `title` or `detail`
//   (UN-X-03).
// - Nothing is retried automatically. A `412 stale_revision` in particular reaches the screen
//   exactly once (UN-X-04); the user decides whether to reload.
// - Writes of a cookie session carry `X-CSRF-Token`; updates carry `If-Match`.

import type { MediaDescriptor } from './types.ts';

export const API_BASE = '/api/v1';

export interface ProblemItem {
  location: string;
  path: string;
  code: string;
  message: string;
  rule?: string;
  hint?: string;
  span?: {
    start: { line: number; column: number; offset: number };
    end: { line: number; column: number; offset: number };
  };
  details?: Record<string, unknown>;
}

export interface Problem {
  status: number;
  code: string;
  title: string;
  retryable: boolean;
  retry_after_seconds?: number;
  request_id?: string;
  errors?: ProblemItem[];
  current?: { id: string; revision: string };
  required_scopes?: string[];
  accepted_media_types?: string[];
  limit?: string;
}

/** Client-side codes, for failures that never produced a problem body. */
export const NETWORK_ERROR = 'network_error';

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly retryable: boolean;
  readonly retryAfterSeconds: number | undefined;
  readonly requestId: string | undefined;
  readonly items: readonly ProblemItem[];
  readonly current: { id: string; revision: string } | undefined;
  readonly problem: Problem | undefined;

  constructor(init: {
    status: number;
    code: string;
    retryable: boolean;
    problem?: Problem;
    message?: string;
  }) {
    super(init.message ?? init.code);
    this.name = 'ApiError';
    this.status = init.status;
    this.code = init.code;
    this.retryable = init.retryable;
    this.problem = init.problem;
    this.retryAfterSeconds = init.problem?.retry_after_seconds;
    this.requestId = init.problem?.request_id;
    this.items = init.problem?.errors ?? [];
    this.current = init.problem?.current;
  }

  /** `item.details.reason` of the first item with this code, for example `confirmation_invalid`. */
  itemDetail(code: string, key: string): unknown {
    return this.items.find((item) => item.code === code)?.details?.[key];
  }

  hasItem(code: string): boolean {
    return this.items.some((item) => item.code === code);
  }
}

export function isApiError(error: unknown): error is ApiError {
  return error instanceof ApiError;
}

function asProblem(status: number, body: unknown): Problem {
  if (typeof body === 'object' && body !== null && 'code' in body) {
    const record = body as Record<string, unknown>;
    if (typeof record['code'] === 'string') {
      return { ...(record as unknown as Problem), status, retryable: record['retryable'] === true };
    }
  }
  return {
    status,
    code: status >= 500 ? 'internal_error' : 'invalid_request',
    title: '',
    retryable: false,
  };
}

// --- session state -----------------------------------------------------------------------------

let csrfToken: string | undefined;
let unauthenticatedHandler: (() => void) | undefined;

export function setCsrfToken(token: string | undefined): void {
  csrfToken = token;
}

/** The application registers where a lost session goes (the server-rendered sign-in page). */
export function onUnauthenticated(handler: (() => void) | undefined): void {
  unauthenticatedHandler = handler;
}

// --- requests ----------------------------------------------------------------------------------

export type QueryValue = string | number | boolean | readonly string[] | undefined | null;

export function buildQuery(query: Record<string, QueryValue> | undefined): string {
  if (query === undefined) return '';
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value === undefined || value === null || value === '') continue;
    if (typeof value === 'object') {
      for (const item of value) params.append(key, item);
    } else {
      params.append(key, String(value));
    }
  }
  const text = params.toString();
  return text === '' ? '' : `?${text}`;
}

/** A revision token as an `If-Match` value: one quoted strong entity tag. */
export function ifMatch(revision: string): string {
  return `"${revision}"`;
}

/** The token inside an `ETag` header value. */
export function revisionFromEtag(etag: string | null | undefined): string | undefined {
  if (etag === null || etag === undefined) return undefined;
  return etag.replace(/^W\//, '').replace(/^"|"$/g, '');
}

export interface RequestOptions {
  readonly method?: 'GET' | 'POST' | 'PATCH' | 'DELETE';
  readonly query?: Record<string, QueryValue>;
  readonly body?: unknown;
  readonly revision?: string;
  readonly headers?: Record<string, string>;
  readonly idempotencyKey?: string;
  readonly signal?: AbortSignal | undefined;
  /** Path is relative to the origin instead of `/api/v1` (for `/api/meta`). */
  readonly absolute?: boolean;
}

export interface ApiResponse<T> {
  readonly data: T;
  readonly status: number;
  readonly revision: string | undefined;
}

export function newIdempotencyKey(): string {
  return globalThis.crypto.randomUUID();
}

/** Percent-encodes a free-text header value (`X-Delete-Reason`, API_SPECIFICATION.md §14.3). */
export function encodeHeaderText(text: string): string {
  return encodeURIComponent(text).replace(
    /[!'()*]/g,
    (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`,
  );
}

export async function request<T>(
  path: string,
  options: RequestOptions = {},
): Promise<ApiResponse<T>> {
  const method = options.method ?? 'GET';
  const headers: Record<string, string> = { Accept: 'application/json', ...options.headers };
  let body: string | undefined;
  if (options.body !== undefined) {
    body = JSON.stringify(options.body);
    headers['Content-Type'] =
      method === 'PATCH' ? 'application/merge-patch+json' : 'application/json';
  }
  if (method !== 'GET' && csrfToken !== undefined) headers['X-CSRF-Token'] = csrfToken;
  if (options.revision !== undefined) headers['If-Match'] = ifMatch(options.revision);
  if (options.idempotencyKey !== undefined) headers['Idempotency-Key'] = options.idempotencyKey;

  const url = `${options.absolute === true ? '' : API_BASE}${path}${buildQuery(options.query)}`;
  let response: Response;
  try {
    const init: RequestInit = { method, headers, credentials: 'same-origin', cache: 'no-store' };
    if (body !== undefined) init.body = body;
    if (options.signal !== undefined) init.signal = options.signal;
    response = await fetch(url, init);
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') throw error;
    throw new ApiError({ status: 0, code: NETWORK_ERROR, retryable: true });
  }
  const revision = revisionFromEtag(response.headers.get('ETag'));
  if (response.ok) {
    if (response.status === 204) return { data: undefined as T, status: 204, revision };
    return { data: (await response.json()) as T, status: response.status, revision };
  }
  let parsed: unknown;
  try {
    parsed = await response.json();
  } catch {
    parsed = undefined;
  }
  const problem = asProblem(response.status, parsed);
  const error = new ApiError({
    status: response.status,
    code: problem.code,
    retryable: problem.retryable,
    problem,
  });
  if (response.status === 401 && unauthenticatedHandler !== undefined) unauthenticatedHandler();
  throw error;
}

export async function getJson<T>(
  path: string,
  options: Omit<RequestOptions, 'method'> = {},
): Promise<T> {
  return (await request<T>(path, options)).data;
}

// --- media upload ------------------------------------------------------------------------------

/**
 * What `media.upload` answers (`201`): the media record. Only the ID and the stored type are
 * needed to write the directive; the rest (kind, size, dimensions, the renditions that exist) lets
 * the editor's preview show the file before the article is saved.
 */
export type UploadedMedia = Pick<MediaDescriptor, 'id' | 'media_type'> & Partial<MediaDescriptor>;

export interface UploadHandle {
  readonly promise: Promise<UploadedMedia>;
  abort(): void;
}

/**
 * Client-side bound of the body transfer: no upload progress for this long counts as a lost
 * connection. The timer is reset by every progress event, so it never limits how long a healthy
 * transfer of a large file takes. The server has its own idle timeout (30 s).
 */
export const UPLOAD_IDLE_TIMEOUT_MS = 60_000;

/**
 * Overall bound of one attempt, including the server's processing after the body arrived. It is
 * above the server's request deadline (1200 s, MEDIA_STORAGE.md §2: `upload_request_deadline_seconds`), so that the
 * server's `408 upload_timeout` decides first and this one only ends a connection that went silent.
 */
export const UPLOAD_OVERALL_TIMEOUT_MS = 1_260_000;

export interface UploadOptions {
  readonly idempotencyKey: string;
  readonly onProgress?: (fraction: number) => void;
  /** Tests only: the idle bound of the body transfer. */
  readonly idleTimeoutMs?: number;
  /** Tests only: the overall bound of the attempt. */
  readonly overallTimeoutMs?: number;
}

/**
 * `media.upload`: the raw file is the request body (not JSON). `XMLHttpRequest` is used for the
 * determinate progress that `fetch` cannot report; it is a same-origin request (connect-src).
 *
 * Two bounds, neither of which is a total transfer time: an idle timer that every progress event
 * resets while the body is sent, and the overall bound above (which also covers the wait for the
 * server's processing). A stall, a lost connection or the overall bound reject as the retryable
 * `network_error`; the same `idempotencyKey` is reused by a retry, so a retry whose first attempt
 * actually succeeded replays that result instead of creating a second media record
 * (API_SPECIFICATION.md §9).
 */
export function uploadMedia(file: File, options: UploadOptions): UploadHandle {
  const xhr = new XMLHttpRequest();
  const idleMs = options.idleTimeoutMs ?? UPLOAD_IDLE_TIMEOUT_MS;
  let idleTimer: ReturnType<typeof setTimeout> | undefined;
  let stalled = false;
  // Set once the whole body is sent: from then on the idle timer must never be armed again.
  let bodySent = false;
  const stopIdle = (): void => {
    if (idleTimer !== undefined) clearTimeout(idleTimer);
    idleTimer = undefined;
  };
  const markBodySent = (): void => {
    bodySent = true;
    stopIdle();
  };
  const armIdle = (): void => {
    stopIdle();
    if (bodySent) return;
    idleTimer = setTimeout(() => {
      stalled = true;
      xhr.abort();
    }, idleMs);
  };
  const promise = new Promise<UploadedMedia>((resolve, reject) => {
    xhr.open('POST', `${API_BASE}/media`);
    xhr.timeout = options.overallTimeoutMs ?? UPLOAD_OVERALL_TIMEOUT_MS;
    xhr.responseType = 'text';
    xhr.setRequestHeader('Accept', 'application/json');
    xhr.setRequestHeader('Content-Type', file.type);
    xhr.setRequestHeader('Idempotency-Key', options.idempotencyKey);
    if (csrfToken !== undefined) xhr.setRequestHeader('X-CSRF-Token', csrfToken);
    xhr.upload.onprogress = (event) => {
      // The last progress event (loaded == total) is the end of the body. Firefox fires
      // `upload.load` only together with the response, so it cannot be the only signal.
      if (event.lengthComputable && event.loaded >= event.total) markBodySent();
      else armIdle();
      if (event.lengthComputable) options.onProgress?.(event.loaded / event.total);
    };
    // The whole body is sent: from here the server decides how long it needs (up to its deadline).
    xhr.upload.onload = markBodySent;
    xhr.onload = () => {
      stopIdle();
      let parsed: unknown;
      try {
        parsed = JSON.parse(xhr.responseText);
      } catch {
        parsed = undefined;
      }
      if (xhr.status >= 200 && xhr.status < 300 && typeof parsed === 'object' && parsed !== null) {
        resolve(parsed as UploadedMedia);
        return;
      }
      const problem = asProblem(xhr.status, parsed);
      if (xhr.status === 401 && unauthenticatedHandler !== undefined) unauthenticatedHandler();
      reject(
        new ApiError({
          status: xhr.status,
          code: problem.code,
          retryable: problem.retryable,
          problem,
        }),
      );
    };
    const lost = (): void => {
      stopIdle();
      reject(new ApiError({ status: 0, code: NETWORK_ERROR, retryable: true }));
    };
    xhr.onerror = lost;
    xhr.ontimeout = lost;
    xhr.onabort = () => {
      // A stall is a lost connection (retryable); only the user's own cancel is an abort.
      if (stalled) lost();
      else {
        stopIdle();
        reject(new DOMException('Upload cancelled', 'AbortError'));
      }
    };
    armIdle();
    xhr.send(file);
  });
  return {
    promise,
    abort: () => {
      xhr.abort();
    },
  };
}

// --- URLs --------------------------------------------------------------------------------------

/** The authenticated, same-origin media route (D-016). The id is checked before it is used. */
export function mediaUrl(id: string, rendition?: string): string {
  const suffix = rendition === undefined ? '' : `?rendition=${encodeURIComponent(rendition)}`;
  return `${API_BASE}/media/${encodeURIComponent(id)}${suffix}`;
}
