import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { DEFAULT_BODY_LIMIT_BYTES, UNAUTHENTICATED_BODY_LIMIT_BYTES } from './conventions.ts';
import { MAX_JSON_DEPTH } from './validate.ts';
import {
  ApiError,
  ERRORS,
  toProblem,
  unauthenticated,
  VALIDATION_ERRORS_MAX,
  type ValidationItem,
} from './problem.ts';

interface RegistryEntry {
  code: string;
  status: number;
  category: string;
  retryable: boolean;
  title: string;
}

const conventions = JSON.parse(
  readFileSync(
    fileURLToPath(new URL('../../../../spec/openapi/rest-conventions.json', import.meta.url)),
    'utf8',
  ),
) as {
  error_registry: RegistryEntry[];
  limits: {
    validation_errors_max: number;
    json_max_depth: number;
    json_body_default_max_bytes: number;
    unauthenticated_body_max_bytes: number;
  };
};

describe('error registry', () => {
  it.each(Object.entries(ERRORS))(
    '%s equals the entry of spec/openapi/rest-conventions.json',
    (code, definition) => {
      const entry = conventions.error_registry.find((candidate) => candidate.code === code);
      expect(entry).toBeDefined();
      expect({
        status: entry?.status,
        category: entry?.category,
        retryable: entry?.retryable,
        title: entry?.title,
      }).toEqual(definition);
    },
  );

  it('uses the limits of the contract', () => {
    expect(VALIDATION_ERRORS_MAX).toBe(conventions.limits.validation_errors_max);
    expect(MAX_JSON_DEPTH).toBe(conventions.limits.json_max_depth);
    expect(DEFAULT_BODY_LIMIT_BYTES).toBe(conventions.limits.json_body_default_max_bytes);
    expect(UNAUTHENTICATED_BODY_LIMIT_BYTES).toBe(
      conventions.limits.unauthenticated_body_max_bytes,
    );
  });
});

describe('problem documents (RFC 9457, API_SPECIFICATION §8.1)', () => {
  it('carries type, title, status, category, code, retryable and the request id', () => {
    const document = toProblem(new ApiError('csrf_failed'), 'req-1');
    expect(document).toEqual({
      type: 'urn:noetelia:error:csrf_failed',
      title: 'The request failed the cross-site request check.',
      status: 403,
      category: 'forbidden',
      code: 'csrf_failed',
      retryable: false,
      request_id: 'req-1',
    });
  });

  it('mirrors Retry-After for throttled requests', () => {
    const document = toProblem(new ApiError('rate_limited', { retryAfterSeconds: 7 }), 'r');
    expect(document).toMatchObject({ status: 429, retryable: true, retry_after_seconds: 7 });
  });

  it('truncates validation errors at 100 items and says so', () => {
    const items: ValidationItem[] = Array.from({ length: 150 }, (_, index) => ({
      location: 'body',
      path: `/f${String(index)}`,
      code: 'required',
      message: 'Missing.',
    }));
    const document = toProblem(new ApiError('invalid_request', { errors: items }), 'r');
    expect(document.errors).toHaveLength(100);
    expect(document.errors_truncated).toBe(true);
  });

  it('answers every credential failure identically (no oracle)', () => {
    expect(toProblem(unauthenticated(false), 'r')).toMatchObject({
      status: 401,
      code: 'unauthenticated',
      category: 'forbidden',
    });
    expect(unauthenticated(false).headers).toEqual({
      'www-authenticate': 'Bearer realm="noetelia"',
    });
    expect(unauthenticated(true).headers).toEqual({
      'www-authenticate': 'Bearer realm="noetelia", error="invalid_token"',
    });
  });
});
