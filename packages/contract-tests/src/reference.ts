// Reference evaluators for the REST conformance vectors in spec/vectors/rest/.
// They implement docs/API_SPECIFICATION.md directly from the prose and the constants in
// spec/openapi/rest-conventions.json. They are deliberately independent of any server code:
// golden values in the vectors are hand-written (TESTING_STRATEGY.md §2.1), never produced by these functions.

import { createHash } from 'node:crypto';

export interface Conventions {
  limits: {
    json_body_default_max_bytes: number;
    json_body_operation_ceiling_bytes: number;
    unauthenticated_body_max_bytes: number;
    request_target_max_bytes: number;
    headers_total_max_bytes: number;
    json_max_depth: number;
  };
  pagination: { limit: { default: number; min: number; max: number }; cursor_max_length: number };
  idempotency: { key_pattern: string; retention_seconds: number };
  media: { allowed_types: string[] };
}

export interface MatrixOperation {
  key: string;
  group: string;
  authentication: 'none' | 'required';
  scopes: string[];
  conditional_scopes?: { when: string; scopes: string[] }[];
  principals: string[];
  precondition: 'none' | 'if-match';
  idempotency: 'none' | 'key-supported';
  safeguards?: ('change-class' | 'dry-run-confirmation')[];
  payload?: 'binary';
}

export interface Matrix {
  principal_scopes: { session: string[] };
  operations: MatrixOperation[];
}

// ---------------------------------------------------------------- RFC 8785 (JCS) for JSON values

export function canonicalize(value: unknown): string {
  if (value === null) return 'null';
  if (typeof value === 'string' || typeof value === 'boolean') return JSON.stringify(value);
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new Error('JCS: non-finite number');
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${(value as unknown[]).map((item) => canonicalize(item)).join(',')}]`;
  }
  if (typeof value === 'object') {
    const record = value as Record<string, unknown>;
    const members = Object.keys(record)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonicalize(record[key])}`);
    return `{${members.join(',')}}`;
  }
  throw new Error('JCS: unsupported value');
}

export interface FingerprintInput {
  operation: string;
  path_params: Record<string, string>;
  query: Record<string, string[]>;
  body: unknown;
}

export function fingerprint(input: FingerprintInput): { canonical: string; sha256: string } {
  const canonical = canonicalize({
    operation: input.operation,
    path_params: input.path_params,
    query: input.query,
    body: input.body,
  });
  return { canonical, sha256: createHash('sha256').update(canonical, 'utf8').digest('hex') };
}

export interface BinaryBodyDescriptor {
  content_type: string;
  length: number;
  sha256: string;
}

/** The `body` member of the request fingerprint of a binary (media) request, API_SPECIFICATION.md §8.5.1/§9. */
export function describeBinaryBody(bytes: Uint8Array, contentType: string): BinaryBodyDescriptor {
  const type = (contentType.split(';')[0] ?? '').trim().toLowerCase();
  return {
    content_type: type,
    length: bytes.length,
    sha256: createHash('sha256').update(bytes).digest('hex'),
  };
}

export function isValidIdempotencyKey(key: string, conventions: Conventions): boolean {
  return new RegExp(conventions.idempotency.key_pattern).test(key);
}

// ---------------------------------------------------------------- idempotency scenarios

export interface IdempotencyStep {
  t: number;
  principal: string;
  operation: string;
  key: string;
  request: string;
  then: 'complete' | 'fail' | 'pending';
  expected: { result: string; status: number; code?: string };
}

export interface StepOutcome {
  result: 'executed' | 'replayed' | 'key_reused' | 'in_progress';
  status: number;
  code?: string;
}

interface IdempotencyRecord {
  request: string;
  completedAt: number | null;
  status: number;
}

/** Replays a scenario against the semantics of API_SPECIFICATION.md §9. `status` of an executed step is taken from the step itself. */
export function runIdempotencyScenario(
  steps: IdempotencyStep[],
  conventions: Conventions,
): StepOutcome[] {
  const retention = conventions.idempotency.retention_seconds;
  const records = new Map<string, IdempotencyRecord>();
  return steps.map((step): StepOutcome => {
    const scope = [step.principal, step.operation, step.key].join('\u0000');
    let record = records.get(scope);
    if (
      record !== undefined &&
      record.completedAt !== null &&
      step.t - record.completedAt >= retention
    ) {
      records.delete(scope);
      record = undefined;
    }
    if (record === undefined) {
      if (step.then === 'complete' || step.then === 'pending') {
        records.set(scope, {
          request: step.request,
          completedAt: step.then === 'complete' ? step.t : null,
          status: step.expected.status,
        });
      }
      return { result: 'executed', status: step.expected.status };
    }
    if (record.request !== step.request) {
      return { result: 'key_reused', status: 409, code: 'idempotency_key_reused' };
    }
    if (record.completedAt === null) {
      return { result: 'in_progress', status: 409, code: 'idempotency_in_progress' };
    }
    return { result: 'replayed', status: record.status };
  });
}

// ---------------------------------------------------------------- preconditions (If-Match / If-None-Match)

export interface PreconditionInput {
  /** Operation key; the matrix `precondition` annotation decides whether `If-Match` is required. */
  operation: string;
  method: 'GET' | 'PUT' | 'PATCH' | 'DELETE' | 'POST';
  if_match?: string | null;
  if_none_match?: string | null;
  target: { exists: boolean; revision: string | null };
}

export type PreconditionResult =
  | { outcome: 'proceed' }
  | { outcome: 'not_modified'; status: 304 }
  | { outcome: 'error'; status: number; code: string; item_code?: string };

const STRONG_ETAG = /^"([A-Za-z0-9_-]{1,64})"$/;

export function evaluatePrecondition(matrix: Matrix, input: PreconditionInput): PreconditionResult {
  const operation = matrix.operations.find((candidate) => candidate.key === input.operation);
  if (operation === undefined) throw new Error(`unknown operation ${input.operation}`);
  if (operation.precondition === 'none' && input.method !== 'GET') return { outcome: 'proceed' };
  if (operation.precondition === 'none') {
    if (!input.target.exists) return { outcome: 'error', status: 404, code: 'not_found' };
    const header = input.if_none_match;
    if (header !== undefined && header !== null && input.target.revision !== null) {
      const candidates = header.split(',').map((part) => part.trim().replace(/^W\//, ''));
      const current = `"${input.target.revision}"`;
      if (candidates.includes('*') || candidates.includes(current)) {
        return { outcome: 'not_modified', status: 304 };
      }
    }
    return { outcome: 'proceed' };
  }
  // Conditional writes (PUT, PATCH, DELETE and the `if-match` POSTs: revert, restore): header checks
  // (no state needed) precede target resolution, which precedes comparison.
  const header = input.if_match;
  if (header === undefined || header === null) {
    return { outcome: 'error', status: 428, code: 'precondition_required' };
  }
  const match = STRONG_ETAG.exec(header);
  if (match === null) {
    return {
      outcome: 'error',
      status: 400,
      code: 'invalid_request',
      item_code: 'invalid_if_match',
    };
  }
  if (!input.target.exists) return { outcome: 'error', status: 404, code: 'not_found' };
  if (match[1] !== input.target.revision) {
    return { outcome: 'error', status: 412, code: 'stale_revision' };
  }
  return { outcome: 'proceed' };
}

// ---------------------------------------------------------------- pagination query validation

export interface PaginationResult {
  valid: boolean;
  limit?: number;
  errors?: { path: string; code: string }[];
}

const CANONICAL_INTEGER = /^(0|-?[1-9][0-9]*)$/;
const CURSOR_SYNTAX = /^[A-Za-z0-9_-]+$/;

export function evaluatePagination(
  query: Record<string, string[]>,
  declaredParameters: string[],
  conventions: Conventions,
): PaginationResult {
  const known = new Set(['limit', 'cursor', ...declaredParameters]);
  const errors: { path: string; code: string }[] = [];
  let limit = conventions.pagination.limit.default;
  for (const [name, values] of Object.entries(query)) {
    if (!known.has(name)) {
      errors.push({ path: `/${name}`, code: 'unknown_parameter' });
      continue;
    }
    if (name !== 'limit' && name !== 'cursor') continue;
    if (values.length !== 1) {
      errors.push({ path: `/${name}`, code: 'duplicate_parameter' });
      continue;
    }
    const value = values[0] ?? '';
    if (name === 'limit') {
      if (!CANONICAL_INTEGER.test(value)) {
        errors.push({ path: '/limit', code: 'invalid_format' });
        continue;
      }
      const parsed = BigInt(value);
      const { min, max } = conventions.pagination.limit;
      if (parsed < BigInt(min) || parsed > BigInt(max)) {
        errors.push({ path: '/limit', code: 'out_of_range' });
        continue;
      }
      limit = Number(parsed);
    } else if (
      value.length > conventions.pagination.cursor_max_length ||
      !CURSOR_SYNTAX.test(value)
    ) {
      errors.push({ path: '/cursor', code: 'invalid_cursor' });
    }
  }
  return errors.length > 0 ? { valid: false, errors } : { valid: true, limit };
}

// ---------------------------------------------------------------- request size / media-type limits

export interface LimitsInput {
  operation_authentication: 'none' | 'required';
  authenticated: boolean;
  /** `binary` = the media exception (§8.5.1); absent or `json` = the JSON rules. */
  operation_payload?: 'json' | 'binary';
  operation_max_body_bytes?: number;
  request: {
    method?: string;
    content_length?: number | null;
    body_bytes?: number;
    content_type?: string | null;
    json_depth?: number;
    target_bytes?: number;
    headers_bytes?: number;
  };
}

export interface LimitsResult {
  status: number;
  code?: string;
  item_code?: string;
}

export function evaluateLimits(input: LimitsInput, conventions: Conventions): LimitsResult {
  const { limits } = conventions;
  const request = input.request;
  // Transport layer, before routing and authentication.
  if ((request.target_bytes ?? 0) > limits.request_target_max_bytes) return { status: 414 };
  if ((request.headers_bytes ?? 0) > limits.headers_total_max_bytes) return { status: 431 };
  // Unauthenticated callers of authenticated operations are rejected without evaluating the body.
  if (input.operation_authentication === 'required' && !input.authenticated) {
    return { status: 401, code: 'unauthenticated' };
  }
  const binary = input.operation_payload === 'binary';
  let limit: number;
  if (binary) {
    // Media exception: the per-operation value (SEC-P5) is mandatory and not bound by the JSON ceiling.
    if (input.operation_max_body_bytes === undefined) {
      throw new Error('a binary operation must declare its body limit (SEC-P5)');
    }
    limit = input.operation_max_body_bytes;
  } else {
    limit = Math.min(
      input.operation_max_body_bytes ?? limits.json_body_default_max_bytes,
      limits.json_body_operation_ceiling_bytes,
    );
  }
  if (input.operation_authentication === 'none')
    limit = Math.min(limit, limits.unauthenticated_body_max_bytes);
  const size = request.content_length ?? request.body_bytes ?? 0;
  if (size > limit) return { status: 413, code: 'payload_too_large' };
  if (binary) {
    // A binary request carries exactly one allow-listed media type, compared case-insensitively, no parameters.
    const type = (request.content_type ?? '').trim().toLowerCase();
    if (!conventions.media.allowed_types.includes(type)) {
      return { status: 415, code: 'unsupported_media_type' };
    }
    if (size === 0) return { status: 400, code: 'invalid_request', item_code: 'required' };
    return { status: 200 };
  }
  if (size > 0) {
    const expected =
      request.method === 'PATCH' ? 'application/merge-patch+json' : 'application/json';
    if (!hasMediaType(request.content_type ?? null, expected)) {
      return { status: 415, code: 'unsupported_media_type' };
    }
  }
  if ((request.json_depth ?? 0) > limits.json_max_depth) {
    return { status: 400, code: 'invalid_request', item_code: 'nesting_too_deep' };
  }
  return { status: 200 };
}

function hasMediaType(contentType: string | null, expected: string): boolean {
  if (contentType === null) return false;
  const [type = '', ...parameters] = contentType.split(';').map((part) => part.trim());
  if (type.toLowerCase() !== expected) return false;
  return parameters.every((parameter) => {
    const [name = '', value = ''] = parameter.split('=').map((part) => part.trim());
    return name.toLowerCase() === 'charset' && value.toLowerCase() === 'utf-8';
  });
}

// ---------------------------------------------------------------- scope decisions

export interface PrincipalInput {
  type: 'anonymous' | 'session' | 'device' | 'agent';
  scopes?: string[];
}

export interface ScopeDecision {
  decision: 'allow' | 'deny';
  status?: number;
  code?: string;
  required_scopes?: string[];
}

/** Order: authentication, principal type, then the complete AND-set of scopes. No scope implies another. */
export function decideScope(
  matrix: Matrix,
  operationKey: string,
  principal: PrincipalInput,
  conditions: string[],
): ScopeDecision {
  const operation = matrix.operations.find((candidate) => candidate.key === operationKey);
  if (operation === undefined) throw new Error(`unknown operation ${operationKey}`);
  if (operation.authentication === 'none') return { decision: 'allow' };
  if (principal.type === 'anonymous')
    return { decision: 'deny', status: 401, code: 'unauthenticated' };
  if (!operation.principals.includes(principal.type)) {
    return { decision: 'deny', status: 403, code: 'principal_not_permitted' };
  }
  const required = [...operation.scopes];
  for (const conditional of operation.conditional_scopes ?? []) {
    if (conditions.includes(conditional.when)) {
      for (const scope of conditional.scopes) {
        if (!required.includes(scope)) required.push(scope);
      }
    }
  }
  const granted =
    principal.type === 'session' ? matrix.principal_scopes.session : (principal.scopes ?? []);
  if (required.some((scope) => !granted.includes(scope))) {
    return { decision: 'deny', status: 403, code: 'insufficient_scope', required_scopes: required };
  }
  return { decision: 'allow' };
}
