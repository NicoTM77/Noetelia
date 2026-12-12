import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import {
  canonicalize,
  decideScope,
  describeBinaryBody,
  evaluateLimits,
  evaluatePagination,
  evaluatePrecondition,
  fingerprint,
  isValidIdempotencyKey,
  runIdempotencyScenario,
} from './reference.ts';
import type {
  Conventions,
  FingerprintInput,
  IdempotencyStep,
  LimitsInput,
  Matrix,
  MatrixOperation,
  PaginationResult,
  PreconditionInput,
  PrincipalInput,
  ScopeDecision,
} from './reference.ts';
import {
  createValidatorFactory,
  findDuplicateKeys,
  jsonFiles,
  jsonFilesDeep,
  readJson,
  readText,
  repoRoot,
  specRoot,
} from './spec-files.ts';

interface RegistryEntry {
  code: string;
  status: number;
  category: string;
  retryable: boolean;
  title: string;
}

type RestConventions = Conventions & {
  media: { operations: string[]; allowed_types: string[] };
  error_registry: RegistryEntry[];
  validation_item_codes: string[];
  api: { openapi: { version: string; json_schema_dialect: string } };
};

interface Case {
  id: string;
  evaluation: string;
  [key: string]: unknown;
}

interface VectorFile {
  family: string;
  vector_format: string;
  cases: Case[];
}

const validators = createValidatorFactory();
const conventions = readJson<RestConventions>(join(specRoot, 'openapi', 'rest-conventions.json'));
const matrix = readJson<Matrix & { operations: MatrixOperation[] }>(
  join(specRoot, 'openapi', 'scope-matrix.json'),
);
const vectorDir = join(specRoot, 'vectors', 'rest');
const vectorFiles = jsonFiles(vectorDir).map((path) => ({
  path,
  file: readJson<VectorFile>(path),
}));
const apiSpec = readText(join(repoRoot, 'docs', 'API_SPECIFICATION.md'));

function family(name: string): Case[] {
  const found = vectorFiles.find((entry) => entry.file.family === name);
  if (found === undefined) throw new Error(`missing vector family ${name}`);
  return found.file.cases;
}

// eslint-disable-next-line @typescript-eslint/no-unnecessary-type-parameters -- deliberate cast helper for already schema-validated JSON test data
function asInput<T>(value: unknown): T {
  return value as T;
}

describe('contract artifacts validate against their JSON Schemas (2020-12)', () => {
  it('spec/openapi/rest-conventions.json', () => {
    const validate = validators.get('rest/v1/rest-conventions.schema.json');
    expect(validate(conventions), JSON.stringify(validate.errors)).toBe(true);
  });

  it('spec/openapi/scope-matrix.json', () => {
    const validate = validators.get('rest/v1/scope-matrix.schema.json');
    expect(validate(matrix), JSON.stringify(validate.errors)).toBe(true);
  });

  it('every spec/vectors/rest/*.json file validates against the vector schema', () => {
    const validate = validators.get('rest/v1/rest-vectors.schema.json');
    expect(vectorFiles.length).toBe(7);
    for (const { path, file } of vectorFiles) {
      expect(validate(file), `${path}: ${JSON.stringify(validate.errors)}`).toBe(true);
    }
  });

  it('has exactly one vector file per family, named after the family', () => {
    const names = vectorFiles.map(({ path, file }) => [path.split('/').pop(), file.family]);
    for (const [name, familyName] of names) expect(name).toBe(`${String(familyName)}.json`);
    expect(new Set(names.map(([, familyName]) => familyName)).size).toBe(names.length);
  });

  it('has globally unique case ids', () => {
    const ids = vectorFiles.flatMap(({ file }) => file.cases.map((c) => c.id));
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('rejects mutated artifacts (the schemas are not vacuous)', () => {
    const validateMatrix = validators.get('rest/v1/scope-matrix.schema.json');
    const mutated = structuredClone(matrix);
    mutated.operations[0] = {
      ...mutated.operations[0],
      scopes: ['admin', 'admin'],
    } as MatrixOperation;
    expect(validateMatrix(mutated)).toBe(false);
    const validateVectors = validators.get('rest/v1/rest-vectors.schema.json');
    expect(
      validateVectors({
        family: 'errors',
        vector_format: '1',
        spec_refs: ['x'],
        cases: [{ id: 'Bad Id' }],
      }),
    ).toBe(false);
    const validateConventions = validators.get('rest/v1/rest-conventions.schema.json');
    const badConventions = structuredClone(conventions);
    badConventions.api.openapi.version = '3.0.3';
    expect(validateConventions(badConventions)).toBe(false);
  });
});

describe('duplicate JSON object keys', () => {
  it('are absent from every JSON file under spec/', () => {
    const files = jsonFilesDeep(specRoot);
    expect(files.length).toBeGreaterThan(10);
    for (const path of files) {
      expect(findDuplicateKeys(readText(path)), path).toEqual([]);
    }
  });

  it('are detected by the guard (nested objects, arrays, escaped quotes)', () => {
    expect(findDuplicateKeys('{"a":1,"a":2}')).toEqual(['line 1: a']);
    expect(findDuplicateKeys('{"x":[{"p":1,\n"p":2}],"y":{"p":1}}')).toEqual(['line 2: p']);
    expect(findDuplicateKeys('{"a\\"b":1,"a\\"b":2}')).toEqual(['line 1: a"b']);
    expect(findDuplicateKeys('{"a":{"k":1},"b":{"k":2}}')).toEqual([]);
  });
});

describe('IdempotencyCase kind discriminator', () => {
  it('rejects a case whose kind does not match its payload', () => {
    const validate = validators.get('rest/v1/rest-vectors.schema.json');
    const file = structuredClone(
      vectorFiles.find((entry) => entry.file.family === 'idempotency')?.file,
    );
    expect(validate(file)).toBe(true);
    const keyCase = file?.cases.find((c) => c['kind'] === 'key-validation');
    expect(keyCase).toBeDefined();
    if (keyCase !== undefined) keyCase['kind'] = 'media-descriptor';
    expect(validate(file)).toBe(false);
  });
});

describe('OpenAPI dialect (D-059)', () => {
  it('is OpenAPI 3.1.x with the JSON Schema 2020-12 dialect', () => {
    expect(conventions.api.openapi.version).toMatch(/^3\.1\.\d+$/);
    expect(conventions.api.openapi.json_schema_dialect).toBe(
      'https://json-schema.org/draft/2020-12/schema',
    );
    expect(apiSpec).toContain(`OpenAPI ${conventions.api.openapi.version}`);
  });
});

describe('error registry', () => {
  const categoryStatuses: Record<string, number[]> = {
    validation: [400, 405, 413, 415, 428],
    not_found: [404],
    conflict: [409, 412],
    forbidden: [401, 403],
    transient: [408, 429, 500, 503],
  };

  it('has unique codes and maps each status into its shared MCP category (D-054)', () => {
    const codes = conventions.error_registry.map((entry) => entry.code);
    expect(new Set(codes).size).toBe(codes.length);
    for (const entry of conventions.error_registry) {
      expect(categoryStatuses[entry.category], entry.code).toContain(entry.status);
    }
    expect(Object.keys(categoryStatuses).sort()).toEqual([
      'conflict',
      'forbidden',
      'not_found',
      'transient',
      'validation',
    ]);
  });

  it('documents every registry code and every validation item code in API_SPECIFICATION.md', () => {
    for (const entry of conventions.error_registry)
      expect(apiSpec, entry.code).toContain(`\`${entry.code}\``);
    for (const code of conventions.validation_item_codes)
      expect(apiSpec, code).toContain(`\`${code}\``);
  });

  it('only marks retry-safe conditions retryable', () => {
    const retryable = conventions.error_registry
      .filter((entry) => entry.retryable)
      .map((entry) => entry.code);
    // upload_expired and upload_timeout: the whole media upload may be repeated (docs/MEDIA_STORAGE.md §7).
    expect(retryable.sort()).toEqual([
      'idempotency_in_progress',
      'rate_limited',
      'unavailable',
      'upload_expired',
      'upload_timeout',
    ]);
  });
});

describe('error vectors', () => {
  const validateError = validators.get('rest/v1/error.schema.json');
  const cases = family('errors');

  function registryAgrees(body: Record<string, unknown>, status: number): boolean {
    const entry = conventions.error_registry.find((candidate) => candidate.code === body['code']);
    if (entry === undefined) return false;
    return (
      entry.status === status &&
      body['status'] === status &&
      entry.category === body['category'] &&
      entry.retryable === body['retryable'] &&
      entry.title === body['title'] &&
      body['type'] === `urn:noetelia:error:${entry.code}`
    );
  }

  for (const vector of cases) {
    it(vector.id, () => {
      const response = asInput<{ status: number; body: Record<string, unknown> }>(
        vector['response'],
      );
      const schemaOk = validateError(response.body);
      const registryOk = schemaOk && registryAgrees(response.body, response.status);
      if (vector['valid'] === true) {
        expect(schemaOk, JSON.stringify(validateError.errors)).toBe(true);
        expect(registryOk).toBe(true);
      } else if (vector['fails'] === 'schema') {
        expect(schemaOk).toBe(false);
      } else {
        expect(schemaOk, JSON.stringify(validateError.errors)).toBe(true);
        expect(registryOk).toBe(false);
      }
    });
  }

  it('covers every registry code that has a defined body shape at least once, except route/method/not-found minor codes', () => {
    const covered = new Set(
      cases
        .filter((vector) => vector['valid'] === true)
        .map((vector) => asInput<{ body: { code: string } }>(vector['response']).body.code),
    );
    const mustCover = [
      'invalid_request',
      'payload_too_large',
      'precondition_required',
      'stale_revision',
      'idempotency_key_reused',
      'idempotency_in_progress',
      'unauthenticated',
      'insufficient_scope',
      'principal_not_permitted',
      'rate_limited',
      'internal_error',
    ];
    for (const code of mustCover) expect(covered.has(code), code).toBe(true);
  });

  it('bounds the reported validation errors at 100 and requires errors_truncated consistency', () => {
    const base = {
      type: 'urn:noetelia:error:invalid_request',
      title: 'The request is invalid.',
      status: 400,
      category: 'validation',
      code: 'invalid_request',
      retryable: false,
      request_id: 'req_trunc0001',
    };
    const item = (index: number): object => ({
      location: 'body',
      path: `/items/${String(index)}`,
      code: 'required',
      message: 'required',
    });
    const items = (count: number): object[] =>
      Array.from({ length: count }, (_unused, index) => item(index));
    expect(conventions.error_registry.length).toBeGreaterThan(0);
    expect(validateError({ ...base, errors: items(100), errors_truncated: true })).toBe(true);
    expect(validateError({ ...base, errors: items(99), errors_truncated: true })).toBe(false);
    expect(validateError({ ...base, errors: items(101) })).toBe(false);
  });
});

describe('scope matrix', () => {
  const operations = matrix.operations;
  const mutatingVerb = /\.(create|update|delete|upload|revert|restore|purge|revoke|change)$/;
  const writeScopes = ['knowledge:write', 'knowledge:delete', 'admin'];

  it('has unique operation keys', () => {
    const keys = operations.map((operation) => operation.key);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it('gives only the interactive owner session the admin scope and admin-only operations', () => {
    expect(matrix.principal_scopes.session).toContain('admin');
    for (const operation of operations) {
      const needsAdmin = operation.scopes.includes('admin');
      if (needsAdmin) expect(operation.principals, operation.key).toEqual(['session']);
    }
  });

  it('never lets devices or agents call authentication/session administration', () => {
    for (const operation of operations.filter(
      (candidate) => candidate.key.startsWith('auth.') && candidate.authentication === 'required',
    )) {
      expect(operation.principals, operation.key).toEqual(['session']);
    }
    for (const operation of operations.filter((candidate) =>
      candidate.key.startsWith('session.'),
    )) {
      expect(operation.principals, operation.key).toEqual(['session']);
    }
  });

  it('keeps devices read-only for knowledge content (D-033)', () => {
    for (const operation of operations.filter((candidate) => candidate.group === 'knowledge')) {
      if (operation.principals.includes('device')) {
        expect(operation.scopes, operation.key).toEqual(expect.arrayContaining(['knowledge:read']));
        expect(
          operation.scopes.some((scope) => writeScopes.includes(scope)),
          operation.key,
        ).toBe(false);
        expect(mutatingVerb.test(operation.key), operation.key).toBe(false);
      }
    }
  });

  it('requires knowledge:read alongside every knowledge write/delete scope (rule R1: no implicit inheritance, explicit AND-set)', () => {
    for (const operation of operations.filter((candidate) => candidate.group === 'knowledge')) {
      if (
        operation.scopes.includes('knowledge:write') ||
        operation.scopes.includes('knowledge:delete')
      ) {
        expect(operation.scopes, operation.key).toContain('knowledge:read');
      }
    }
  });

  it('binds delete and restore to knowledge:delete and write operations to knowledge:write', () => {
    for (const operation of operations) {
      if (operation.key.endsWith('.delete') || operation.key === 'trash.restore') {
        expect(operation.scopes, operation.key).toContain('knowledge:delete');
        expect(operation.scopes, operation.key).not.toContain('knowledge:write');
      }
      if (/\.(create|update|upload|revert)$/.test(operation.key)) {
        expect(operation.scopes, operation.key).toContain('knowledge:write');
        expect(operation.scopes, operation.key).not.toContain('knowledge:delete');
      }
    }
    expect(operations.find((operation) => operation.key === 'trash.purge')?.scopes).toEqual([
      'admin',
    ]);
  });

  it('is consistent about preconditions, idempotency and authentication', () => {
    for (const operation of operations) {
      if (operation.authentication === 'none') {
        expect(operation.principals, operation.key).toEqual([]);
        expect(operation.scopes, operation.key).toEqual([]);
      } else {
        expect(operation.principals.length, operation.key).toBeGreaterThan(0);
      }
      if (operation.precondition === 'if-match') {
        expect(/\.(update|delete|revert|restore|purge)$/.test(operation.key), operation.key).toBe(
          true,
        );
      }
      if (/\.(update|delete|revert|restore|purge)$/.test(operation.key)) {
        expect(operation.precondition, operation.key).toBe('if-match');
      }
      if (operation.idempotency === 'key-supported') {
        expect(/\.(create|upload)$/.test(operation.key), operation.key).toBe(true);
      }
      if (/\.(create|upload)$/.test(operation.key)) {
        expect(operation.idempotency, operation.key).toBe('key-supported');
      }
    }
  });

  it('declares every condition it uses', () => {
    const conditions = new Set(
      Object.keys((matrix as unknown as { conditions: Record<string, string> }).conditions),
    );
    for (const operation of operations) {
      for (const conditional of operation.conditional_scopes ?? [])
        expect(conditions.has(conditional.when)).toBe(true);
    }
  });

  it('keeps agents off every operation that carries a D-051/D-055 safeguard (rule R7)', () => {
    const safeguarded = operations.filter((operation) => operation.safeguards !== undefined);
    expect(safeguarded.map((operation) => operation.key).sort()).toEqual(
      [
        'article.delete',
        'article.update',
        'folder.delete',
        'relationship.delete',
        'revision.revert',
        'section.create',
        'section.delete',
        'section.update',
        'source.delete',
        'source.update',
        'tag.delete',
      ].sort(),
    );
    for (const operation of safeguarded) {
      expect(operation.principals, operation.key).not.toContain('agent');
      expect(operation.principals, operation.key).toEqual(['session']);
    }
    for (const operation of operations) {
      if (operation.key.endsWith('.delete')) {
        expect(operation.safeguards, operation.key).toEqual(['dry-run-confirmation']);
      }
      if (operation.safeguards?.includes('change-class') === true) {
        expect(operation.key, 'change-class operations are content writes').toMatch(
          /^(article|section|source)\.(create|update)$|^revision\.revert$/,
        );
      }
    }
  });

  it('marks exactly the media operations as binary payloads, consistently with the conventions file', () => {
    const binary = operations
      .filter((operation) => operation.payload === 'binary')
      .map((operation) => operation.key)
      .sort();
    expect(binary).toEqual([...conventions.media.operations].sort());
    expect(binary).toEqual(['media.read', 'media.upload']);
    expect(conventions.media.allowed_types).toEqual(
      expect.arrayContaining([
        'image/png',
        'image/jpeg',
        'image/webp',
        'image/gif',
        'application/pdf',
      ]),
    );
    expect(conventions.media.allowed_types).not.toContain('application/json');
    expect(conventions.media.allowed_types).not.toContain('text/html');
  });

  describe('prose tables of API_SPECIFICATION.md §4.2 equal scope-matrix.json', () => {
    interface ProseOperation {
      scopes: string[];
      principals: string[];
      precondition: 'none' | 'if-match';
      idempotency: 'none' | 'key-supported';
      authentication: 'none' | 'required';
      safeguard?: string;
    }

    const keyPattern = /`([a-z][a-z0-9_]*(?:\.[a-z][a-z0-9_]*)+)`/g;
    const entities = ['article', 'section', 'claim', 'source', 'folder', 'tag', 'relationship'];

    function section(text: string, from: string, to: string): string {
      const start = text.indexOf(from);
      const end = text.indexOf(to, start);
      if (start < 0 || end < 0) throw new Error(`section ${from} not found`);
      return text.slice(start, end);
    }

    function rows(text: string): string[][] {
      return text
        .split('\n')
        .filter((line) => line.startsWith('|') && !/^\|[-| ]+\|$/.test(line))
        .map((line) =>
          line
            .slice(1, line.lastIndexOf('|'))
            .split('|')
            .map((cell) => cell.trim()),
        )
        .filter((cells) => !['Operation key', 'Verb', 'Operations'].includes(cells[0] ?? ''));
    }

    const prose = new Map<string, ProseOperation>();
    const overrides = new Map<string, { principals: string[]; safeguard: string }>();

    function parseCommon(cells: string[]): ProseOperation {
      const [, scopeCell = '', principalCell = '', preconditionCell = '', idempotencyCell = ''] =
        cells;
      const unauthenticated = scopeCell.includes('unauthenticated');
      const bare = scopeCell.replace(/\(.*\)/g, '');
      return {
        authentication: unauthenticated ? 'none' : 'required',
        scopes: unauthenticated
          ? []
          : [...bare.matchAll(/`([a-z]+(?::[a-z]+)?)`/g)].map((match) => match[1] ?? ''),
        principals:
          principalCell === '—'
            ? []
            : principalCell
                .replace(/\(.*\)/g, '')
                .split(',')
                .map((part) => part.trim())
                .filter((part) => part.length > 0),
        precondition: preconditionCell.includes('If-Match') ? 'if-match' : 'none',
        idempotency: idempotencyCell === 'yes' ? 'key-supported' : 'none',
      };
    }

    const sectionText = section(apiSpec, '### 4.2', '### 4.3');
    const nonEntityText = section(
      sectionText,
      '**Non-entity operations**',
      '**Entity operations**',
    );
    const entityText = section(sectionText, '**Entity operations**', '**Rule R7 narrowing**');
    const narrowingText = section(sectionText, '**Rule R7 narrowing**', 'Devices are absent');
    for (const cells of rows(nonEntityText)) {
      const operation = parseCommon(cells);
      for (const match of (cells[0] ?? '').matchAll(keyPattern)) {
        prose.set(match[1] ?? '', operation);
      }
    }
    for (const cells of rows(entityText)) {
      const operation = parseCommon(cells);
      for (const verbMatch of (cells[0] ?? '').matchAll(/`([a-z]+)`/g)) {
        for (const entity of entities) {
          if (entity === 'relationship' && verbMatch[1] === 'update') continue;
          if (entity === 'claim' && !['list', 'get'].includes(verbMatch[1] ?? '')) continue;
          prose.set(`${entity}.${verbMatch[1] ?? ''}`, { ...operation });
        }
      }
    }
    for (const cells of rows(narrowingText)) {
      const principals = (cells[2] ?? '').split(',').map((part) => part.trim());
      for (const match of (cells[0] ?? '').matchAll(keyPattern)) {
        overrides.set(match[1] ?? '', {
          principals,
          safeguard: (cells[1] ?? '').replaceAll('`', ''),
        });
      }
    }
    for (const [key, override] of overrides) {
      const entry = prose.get(key);
      if (entry === undefined) throw new Error(`R7 table names unknown operation ${key}`);
      entry.principals = override.principals;
      entry.safeguard = override.safeguard;
    }

    it('lists exactly the operation keys of the matrix', () => {
      expect([...prose.keys()].sort()).toEqual(operations.map((operation) => operation.key).sort());
    });

    /** Operation keys whose machine-readable entry differs from the prose row. */
    function mismatches(candidates: MatrixOperation[]): string[] {
      return candidates
        .filter((operation) => {
          const expected = prose.get(operation.key);
          if (expected === undefined) return true;
          return (
            JSON.stringify([
              operation.authentication,
              operation.scopes,
              operation.principals,
              operation.precondition,
              operation.idempotency,
              operation.safeguards?.join(','),
            ]) !==
            JSON.stringify([
              expected.authentication,
              expected.scopes,
              expected.principals,
              expected.precondition,
              expected.idempotency,
              expected.safeguard,
            ])
          );
        })
        .map((operation) => operation.key);
    }

    it('agrees on scopes, principal types, precondition, idempotency, authentication and safeguards for every operation', () => {
      expect(mismatches(operations)).toEqual([]);
    });

    it('detects drift: a device added to change.list, a dropped safeguard, an agent on revert, a changed precondition', () => {
      const mutate = (
        key: string,
        change: (operation: MatrixOperation) => MatrixOperation,
      ): MatrixOperation[] =>
        operations.map((operation) => (operation.key === key ? change(operation) : operation));
      expect(
        mismatches(
          mutate('change.list', (operation) => ({
            ...operation,
            principals: [...operation.principals, 'device'],
          })),
        ),
      ).toEqual(['change.list']);
      expect(
        mismatches(
          mutate('article.delete', (operation) => {
            const rest: Partial<MatrixOperation> = { ...operation };
            delete rest.safeguards;
            return rest as MatrixOperation;
          }),
        ),
      ).toEqual(['article.delete']);
      expect(
        mismatches(
          mutate('revision.revert', (operation) => ({
            ...operation,
            principals: [...operation.principals, 'agent'],
          })),
        ),
      ).toEqual(['revision.revert']);
      expect(
        mismatches(
          mutate('trash.restore', (operation) => ({ ...operation, precondition: 'none' })),
        ),
      ).toEqual(['trash.restore']);
    });
  });

  it('lists the non-entity operation keys and the entity operation grid in API_SPECIFICATION.md', () => {
    const entityVerbs = ['list', 'get', 'create', 'update', 'delete'];
    const entities = ['article', 'section', 'claim', 'source', 'folder', 'tag', 'relationship'];
    const entityKeys = new Set(
      entities.flatMap((entity) => entityVerbs.map((verb) => `${entity}.${verb}`)),
    );
    for (const operation of operations) {
      if (!entityKeys.has(operation.key))
        expect(apiSpec, operation.key).toContain(`\`${operation.key}\``);
    }
    for (const entity of entities) expect(apiSpec, entity).toContain(`\`${entity}\``);
    for (const entity of entities) {
      for (const verb of entityVerbs) {
        const exists = operations.some((operation) => operation.key === `${entity}.${verb}`);
        // Claims are derived from the section body: list and get only (owner decision G-1).
        const absent =
          (entity === 'relationship' && verb === 'update') ||
          (entity === 'claim' && !['list', 'get'].includes(verb));
        expect(exists, `${entity}.${verb}`).toBe(!absent);
      }
    }
  });
});

describe('scope-decision vectors (reference evaluator)', () => {
  for (const vector of family('scope-decisions')) {
    it(vector.id, () => {
      const actual = decideScope(
        matrix,
        vector['operation'] as string,
        asInput<PrincipalInput>(vector['principal']),
        asInput<string[] | undefined>(vector['conditions']) ?? [],
      );
      expect(actual).toEqual(asInput<ScopeDecision>(vector['expected']));
    });
  }

  it('exercises every scope and every principal type at least once', () => {
    const cases = family('scope-decisions');
    const types = new Set(cases.map((vector) => asInput<PrincipalInput>(vector['principal']).type));
    expect([...types].sort()).toEqual(['agent', 'anonymous', 'device', 'session']);
    const scopes = new Set(
      cases.flatMap((vector) => asInput<ScopeDecision>(vector['expected']).required_scopes ?? []),
    );
    for (const scope of [
      'knowledge:read',
      'knowledge:write',
      'knowledge:delete',
      'learning:read',
    ]) {
      expect(scopes.has(scope), scope).toBe(true);
    }
  });
});

describe('precondition vectors (reference evaluator, driven by the matrix annotation)', () => {
  const cases = family('preconditions');
  for (const vector of cases) {
    it(vector.id, () => {
      expect(evaluatePrecondition(matrix, asInput<PreconditionInput>(vector['input']))).toEqual(
        vector['expected'],
      );
    });
  }

  const inputOf = (vector: Case): PreconditionInput => asInput<PreconditionInput>(vector['input']);
  const verbOf = (key: string): string => key.slice(key.lastIndexOf('.') + 1);

  it('covers missing, malformed and stale cases for every verb group of the if-match operations', () => {
    const groups = new Set(
      matrix.operations
        .filter((operation) => operation.precondition === 'if-match')
        .map((operation) => verbOf(operation.key)),
    );
    expect([...groups].sort()).toEqual(['delete', 'purge', 'restore', 'revert', 'update']);
    for (const group of groups) {
      const outcomes = new Set(
        cases
          .filter((vector) => verbOf(inputOf(vector).operation) === group)
          .map((vector) => {
            const expected = asInput<{ status?: number }>(vector['expected']);
            return expected.status;
          }),
      );
      for (const status of [428, 400, 412])
        expect(outcomes.has(status), `${group} ${String(status)}`).toBe(true);
    }
  });

  it('refers only to operations whose precondition annotation matches the case', () => {
    for (const vector of cases) {
      const input = inputOf(vector);
      const operation = matrix.operations.find((candidate) => candidate.key === input.operation);
      expect(operation, vector.id).toBeDefined();
      if (input.method === 'GET') expect(operation?.precondition, vector.id).toBe('none');
      const expected = asInput<{ status?: number }>(vector['expected']);
      if (operation?.precondition === 'none' && input.method !== 'GET') {
        expect(expected.status, vector.id).toBeUndefined();
      }
    }
  });

  it('does not let a POST skip a required precondition (mutant: POST always proceeds)', () => {
    for (const key of ['revision.revert', 'trash.restore']) {
      const result = evaluatePrecondition(matrix, {
        operation: key,
        method: 'POST',
        if_match: null,
        target: { exists: true, revision: 'r1' },
      });
      expect(result, key).toEqual({
        outcome: 'error',
        status: 428,
        code: 'precondition_required',
      });
    }
  });
});

describe('idempotency vectors (reference evaluator)', () => {
  const cases = family('idempotency');

  for (const vector of cases) {
    it(vector.id, () => {
      switch (vector['kind']) {
        case 'fingerprint': {
          const actual = fingerprint(asInput<FingerprintInput>(vector['input']));
          expect(actual.canonical).toBe(vector['canonical']);
          expect(actual.sha256).toBe(vector['sha256']);
          break;
        }
        case 'key-validation':
          expect(isValidIdempotencyKey(vector['key'] as string, conventions)).toBe(vector['valid']);
          break;
        case 'media-descriptor':
          expect(
            describeBinaryBody(
              Uint8Array.from(Buffer.from(vector['bytes_hex'] as string, 'hex')),
              vector['content_type'] as string,
            ),
          ).toEqual(vector['descriptor']);
          break;
        case 'scenario': {
          const steps = asInput<IdempotencyStep[]>(vector['steps']);
          const outcomes = runIdempotencyScenario(steps, conventions);
          expect(outcomes).toEqual(steps.map((step) => step.expected));
          break;
        }
        default:
          throw new Error(`unknown idempotency kind in ${vector.id}`);
      }
    });
  }

  it('canonicalization follows RFC 8785 key ordering and literal forms', () => {
    expect(canonicalize({ b: 1, a: [true, null, 'x'], '€': 0.5, aa: { z: 1, y: 2 } })).toBe(
      '{"a":[true,null,"x"],"aa":{"y":2,"z":1},"b":1,"€":0.5}',
    );
  });

  it('has fingerprint vectors for equal and unequal requests', () => {
    const hashes = cases
      .filter((vector) => vector['kind'] === 'fingerprint')
      .map((vector) => vector['sha256']);
    expect(new Set(hashes).size).toBe(hashes.length);
  });
});

describe('pagination vectors (reference evaluator)', () => {
  for (const vector of family('pagination')) {
    it(vector.id, () => {
      const actual = evaluatePagination(
        asInput<Record<string, string[]>>(vector['query']),
        asInput<string[]>(vector['declared_parameters']),
        conventions,
      );
      const expected = asInput<PaginationResult>(vector['expected']);
      expect(actual.valid).toBe(expected.valid);
      if (expected.valid) expect(actual.limit).toBe(expected.limit);
      const key = (error: { path: string; code: string }): string => `${error.path}:${error.code}`;
      expect((actual.errors ?? []).map(key).sort()).toEqual(
        (expected.errors ?? []).map(key).sort(),
      );
    });
  }
});

describe('limits vectors (reference evaluator)', () => {
  for (const vector of family('limits')) {
    it(vector.id, () => {
      expect(evaluateLimits(asInput<LimitsInput>(vector), conventions)).toEqual(vector['expected']);
    });
  }
});

describe('authentication vectors (implementation-run; checked here for internal consistency)', () => {
  const cases = family('authentication');
  const registry = new Map(conventions.error_registry.map((entry) => [entry.code, entry]));
  interface Expected {
    status: number;
    code?: string;
    headers?: Record<string, string>;
  }
  const expectedOf = (vector: Case): Expected => asInput<Expected>(vector['expected']);

  it('expects registry-consistent statuses', () => {
    for (const vector of cases) {
      const expected = expectedOf(vector);
      if (expected.code !== undefined)
        expect(registry.get(expected.code)?.status, vector.id).toBe(expected.status);
    }
  });

  it('answers every credential state of a group identically (no oracle between states)', () => {
    for (const group of ['invalid-bearer', 'no-credential']) {
      const members = cases.filter((vector) => vector['group'] === group);
      expect(members.length, group).toBeGreaterThanOrEqual(4);
      const [first, ...rest] = members;
      if (first === undefined) throw new Error(`no vectors in group ${group}`);
      for (const member of rest) expect(expectedOf(member), member.id).toEqual(expectedOf(first));
    }
  });

  it('carries a WWW-Authenticate challenge on every 401 and names the scope set on insufficient_scope', () => {
    for (const vector of cases) {
      const expected = expectedOf(vector);
      if (expected.status === 401)
        expect(expected.headers?.['WWW-Authenticate'], vector.id).toMatch(
          /^Bearer realm="noetelia"/,
        );
      if (expected.code === 'insufficient_scope')
        expect(expected.headers?.['WWW-Authenticate'], vector.id).toContain(
          'error="insufficient_scope"',
        );
    }
  });

  it('refers only to operations in the scope matrix', () => {
    for (const vector of cases) {
      const operation = asInput<{ operation: string }>(vector['request']).operation;
      expect(
        matrix.operations.some((candidate) => candidate.key === operation),
        vector.id,
      ).toBe(true);
    }
  });
});

describe('API_SPECIFICATION.md', () => {
  it('has no remaining [Proposed] or [Open] markers (card acceptance criterion 1)', () => {
    expect(apiSpec).not.toMatch(/\[Proposed/);
    expect(apiSpec).not.toMatch(/\[Open/);
  });

  it('states the constants of rest-conventions.json', () => {
    const { limits, pagination, idempotency, deprecation } = conventions as unknown as {
      limits: Record<string, number>;
      pagination: { limit: { default: number; max: number } };
      idempotency: { retention_seconds: number };
      deprecation: { minimum_notice_months: number };
    };
    expect(apiSpec).toContain(String(limits['json_body_default_max_bytes']));
    expect(apiSpec).toContain(String(limits['unauthenticated_body_max_bytes']));
    expect(apiSpec).toContain(String(pagination.limit.default));
    expect(apiSpec).toContain(String(pagination.limit.max));
    expect(apiSpec).toContain(String(idempotency.retention_seconds));
    expect(apiSpec).toContain(String(deprecation.minimum_notice_months));
  });
});
