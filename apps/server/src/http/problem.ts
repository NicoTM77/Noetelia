/**
 * REST error model (docs/API_SPECIFICATION.md §8.1–8.4): RFC 9457 problem documents with the five
 * categories shared with MCP and a stable code registry. The registry below is the subset used by
 * this server; `problem.test.ts` checks every entry against `spec/openapi/rest-conventions.json`
 * so the two cannot drift apart.
 */

export type ErrorCategory = 'validation' | 'not_found' | 'conflict' | 'forbidden' | 'transient';

export interface ErrorDefinition {
  readonly status: number;
  readonly category: ErrorCategory;
  readonly retryable: boolean;
  readonly title: string;
}

export const ERRORS = {
  invalid_request: {
    status: 400,
    category: 'validation',
    retryable: false,
    title: 'The request is invalid.',
  },
  method_not_allowed: {
    status: 405,
    category: 'validation',
    retryable: false,
    title: 'The method is not allowed for this resource.',
  },
  payload_too_large: {
    status: 413,
    category: 'validation',
    retryable: false,
    title: 'The request body is too large.',
  },
  unsupported_media_type: {
    status: 415,
    category: 'validation',
    retryable: false,
    title: 'The request media type is not supported.',
  },
  precondition_required: {
    status: 428,
    category: 'validation',
    retryable: false,
    title: 'A precondition header is required.',
  },
  not_found: {
    status: 404,
    category: 'not_found',
    retryable: false,
    title: 'The resource was not found.',
  },
  route_not_found: {
    status: 404,
    category: 'not_found',
    retryable: false,
    title: 'No such route.',
  },
  stale_revision: {
    status: 412,
    category: 'conflict',
    retryable: false,
    title: 'The resource was modified since the supplied revision.',
  },
  state_conflict: {
    status: 409,
    category: 'conflict',
    retryable: false,
    title: 'The request conflicts with the current state.',
  },
  attachment_unavailable: {
    status: 409,
    category: 'conflict',
    retryable: false,
    title: 'A referenced attachment is not available.',
  },
  // The user may start a whole new upload (MEDIA_STORAGE.md §7; registry `retry_mode: user`).
  upload_expired: {
    status: 409,
    category: 'conflict',
    retryable: true,
    title: 'The upload expired before it was published; upload again.',
  },
  idempotency_key_reused: {
    status: 409,
    category: 'conflict',
    retryable: false,
    title: 'The idempotency key was used with a different request.',
  },
  idempotency_in_progress: {
    status: 409,
    category: 'conflict',
    retryable: true,
    title: 'A request with this idempotency key is still in progress.',
  },
  unauthenticated: {
    status: 401,
    category: 'forbidden',
    retryable: false,
    title: 'Authentication is required.',
  },
  insufficient_scope: {
    status: 403,
    category: 'forbidden',
    retryable: false,
    title: 'The credential lacks a required scope.',
  },
  principal_not_permitted: {
    status: 403,
    category: 'forbidden',
    retryable: false,
    title: 'This kind of client may not perform the operation.',
  },
  csrf_failed: {
    status: 403,
    category: 'forbidden',
    retryable: false,
    title: 'The request failed the cross-site request check.',
  },
  upload_timeout: {
    status: 408,
    category: 'transient',
    retryable: true,
    title: 'The upload was not received in time.',
  },
  media_file_missing: {
    status: 500,
    category: 'transient',
    retryable: false,
    title: 'The stored file of this media is not available.',
  },
  rate_limited: {
    status: 429,
    category: 'transient',
    retryable: true,
    title: 'Too many requests.',
  },
  internal_error: {
    status: 500,
    category: 'transient',
    retryable: false,
    title: 'An internal error occurred.',
  },
  unavailable: {
    status: 503,
    category: 'transient',
    retryable: true,
    title: 'The service is temporarily unavailable.',
  },
} as const satisfies Record<string, ErrorDefinition>;

export type ErrorCode = keyof typeof ERRORS;

/** Maximum validation items in one response (`validation_errors_max`, §8.4). */
export const VALIDATION_ERRORS_MAX = 100;

export type ValidationLocation = 'body' | 'query' | 'path' | 'header';

export interface ValidationItem {
  readonly location: ValidationLocation;
  /** RFC 6901 pointer for `body`; a single `/segment` for the other locations. */
  readonly path: string;
  /** Open set of item codes (§8.4); domain specifications add their own. */
  readonly code: string;
  /** Safe text: never echoes the offending value. */
  readonly message: string;
  /** Parser rule of a located Markdown or document-grammar error, for example `NMD-E005`. */
  readonly rule?: string;
  /** Position of a located source error: 1-based line and column, 0-based code-point offset. */
  readonly span?: {
    readonly start: { readonly line: number; readonly column: number; readonly offset: number };
    readonly end: { readonly line: number; readonly column: number; readonly offset: number };
  };
  /** Item-code specific data (keys documented in `x-noetelia-item-codes`); never content. */
  readonly details?: Readonly<Record<string, unknown>>;
}

export interface ApiErrorOptions {
  readonly detail?: string;
  readonly errors?: readonly ValidationItem[];
  readonly retryAfterSeconds?: number;
  readonly headers?: Readonly<Record<string, string>>;
  /** Members of the problem document beyond the common ones (`required_scopes`, `attachments`, …). */
  readonly members?: Readonly<Record<string, unknown>>;
  readonly cause?: unknown;
}

/** An error that maps to a problem document; thrown by hooks, parsers and handlers. */
export class ApiError extends Error {
  readonly code: ErrorCode;
  readonly detail: string | undefined;
  readonly errors: readonly ValidationItem[] | undefined;
  readonly retryAfterSeconds: number | undefined;
  readonly headers: Readonly<Record<string, string>>;
  readonly members: Readonly<Record<string, unknown>>;

  constructor(code: ErrorCode, options: ApiErrorOptions = {}) {
    super(ERRORS[code].title, options.cause === undefined ? undefined : { cause: options.cause });
    this.name = 'ApiError';
    this.code = code;
    this.detail = options.detail;
    this.errors = options.errors;
    this.retryAfterSeconds = options.retryAfterSeconds;
    this.headers = options.headers ?? {};
    this.members = options.members ?? {};
  }
}

export interface ProblemDocument {
  readonly type: string;
  readonly title: string;
  readonly status: number;
  readonly category: ErrorCategory;
  readonly code: ErrorCode;
  readonly detail?: string;
  readonly retryable: boolean;
  readonly retry_after_seconds?: number;
  readonly request_id: string;
  readonly errors?: readonly ValidationItem[];
  readonly errors_truncated?: boolean;
  readonly [member: string]: unknown;
}

export function toProblem(error: ApiError, requestId: string): ProblemDocument {
  const definition = ERRORS[error.code];
  const truncated = error.errors !== undefined && error.errors.length > VALIDATION_ERRORS_MAX;
  return {
    ...error.members,
    type: `urn:noetelia:error:${error.code}`,
    title: definition.title,
    status: definition.status,
    category: definition.category,
    code: error.code,
    ...(error.detail === undefined ? {} : { detail: error.detail }),
    retryable: definition.retryable,
    ...(error.retryAfterSeconds === undefined
      ? {}
      : { retry_after_seconds: error.retryAfterSeconds }),
    request_id: requestId,
    ...(error.errors === undefined ? {} : { errors: error.errors.slice(0, VALIDATION_ERRORS_MAX) }),
    ...(truncated ? { errors_truncated: true } : {}),
  };
}

/** `WWW-Authenticate` challenge of §4.3: `invalid_token` only when a bearer token was presented. */
export function bearerChallenge(bearerPresented: boolean): string {
  return bearerPresented
    ? 'Bearer realm="noetelia", error="invalid_token"'
    : 'Bearer realm="noetelia"';
}

/** The single answer for every missing, malformed, unknown, expired or revoked credential. */
export function unauthenticated(bearerPresented: boolean): ApiError {
  return new ApiError('unauthenticated', {
    headers: { 'www-authenticate': bearerChallenge(bearerPresented) },
  });
}
