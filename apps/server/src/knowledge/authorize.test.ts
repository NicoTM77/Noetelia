import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { ApiError } from '../http/problem.ts';
import {
  authorize,
  OPERATIONS,
  SCOPES,
  SESSION_SCOPES,
  type Caller,
  type OperationKey,
  type PrincipalType,
  type Scope,
} from './authorize.ts';

interface MatrixOperation {
  key: string;
  scopes: string[];
  principals: string[];
  precondition: string;
  idempotency: string;
}

const matrix = JSON.parse(
  readFileSync(
    fileURLToPath(new URL('../../../../spec/openapi/scope-matrix.json', import.meta.url)),
    'utf8',
  ),
) as { principal_scopes: { session: string[] }; operations: MatrixOperation[] };

const caller = (type: PrincipalType, scopes: readonly Scope[]): Caller => ({
  type,
  principalId: 'p',
  userId: 'u',
  scopes: new Set(scopes),
});

function refusal(who: Caller, operation: OperationKey): ApiError | undefined {
  try {
    authorize(who, operation);
  } catch (error) {
    if (error instanceof ApiError) return error;
    throw error;
  }
  return undefined;
}

describe('the implemented operations equal spec/openapi/scope-matrix.json', () => {
  it.each(Object.entries(OPERATIONS))('%s', (key, operation) => {
    const entry = matrix.operations.find((candidate) => candidate.key === key);
    expect(entry).toBeDefined();
    expect([...operation.scopes]).toEqual(entry?.scopes);
    expect([...operation.principals]).toEqual(entry?.principals);
    expect(operation.precondition).toBe(entry?.precondition);
    expect(operation.idempotency).toBe(entry?.idempotency);
  });

  it('knows the six scopes and gives the session all of them (R3)', () => {
    expect([...SESSION_SCOPES].sort()).toEqual([...matrix.principal_scopes.session].sort());
    expect([...SCOPES].sort()).toEqual([...SESSION_SCOPES].sort());
  });
});

describe('authorize', () => {
  it('checks the principal type before the scopes (R2, R6)', () => {
    // a device holding every scope is still refused as a principal type
    expect(refusal(caller('device', SCOPES), 'article.create')?.code).toBe(
      'principal_not_permitted',
    );
    // an agent without scopes is refused as a principal on a session-only operation
    expect(refusal(caller('agent', []), 'section.create')?.code).toBe('principal_not_permitted');
  });

  it('requires every scope of the AND-set and implies none (R1)', () => {
    for (const scopes of [
      ['knowledge:write'],
      ['knowledge:read'],
      ['admin'],
      ['learning:read', 'learning:write'],
    ] as Scope[][]) {
      const error = refusal(caller('agent', scopes), 'article.create');
      expect(error?.code).toBe('insufficient_scope');
      expect(error?.members['required_scopes']).toEqual(['knowledge:write', 'knowledge:read']);
    }
    expect(
      refusal(caller('agent', ['knowledge:write', 'knowledge:read']), 'article.create'),
    ).toBeUndefined();
    expect(refusal(caller('agent', ['knowledge:write']), 'article.get')?.code).toBe(
      'insufficient_scope',
    );
  });

  it('gives bearer callers the RFC 6750 challenge and the session none', () => {
    const bearerRefusal = refusal(caller('agent', []), 'article.get');
    expect(bearerRefusal?.headers['www-authenticate']).toBe(
      'Bearer realm="noetelia", error="insufficient_scope", scope="knowledge:read"',
    );
    const sessionRefusal = refusal(caller('session', []), 'article.get');
    expect(sessionRefusal?.headers).toEqual({});
  });

  it('permits the interactive session everywhere it is listed', () => {
    for (const key of Object.keys(OPERATIONS) as OperationKey[]) {
      expect(refusal(caller('session', SCOPES), key)).toBeUndefined();
    }
  });
});
