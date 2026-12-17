import { ApiError, bearerChallenge } from '../http/problem.ts';

/**
 * Centralized authorization of the knowledge operations (docs/API_SPECIFICATION.md §4.2; D-037,
 * D-038, CON-009): the principal type is checked first, then the complete AND-set of scopes.
 * A scope never implies another (R1) and the interactive session holds all six by definition
 * (R3). The check runs before the target is resolved or the body is read, so a missing scope
 * cannot be turned into an existence oracle (R6).
 *
 * `OPERATIONS` is the subset of `spec/openapi/scope-matrix.json` this server implements; a unit
 * test compares every entry with the matrix, so the two cannot drift apart.
 */

export const SCOPES = [
  'knowledge:read',
  'knowledge:write',
  'knowledge:delete',
  'learning:read',
  'learning:write',
  'admin',
] as const;
export type Scope = (typeof SCOPES)[number];

export type PrincipalType = 'session' | 'device' | 'agent';

export interface Operation {
  /** The scopes the caller needs, all of them. */
  readonly scopes: readonly Scope[];
  /** The principal types that may call the operation at all. */
  readonly principals: readonly PrincipalType[];
  /** Whether the operation requires `If-Match` (matrix `precondition`). */
  readonly precondition: 'none' | 'if-match';
  /** Whether the operation accepts an `Idempotency-Key` (matrix `idempotency`). */
  readonly idempotency: 'none' | 'key-supported';
}

const READ_ANY: Operation = {
  scopes: ['knowledge:read'],
  principals: ['session', 'device', 'agent'],
  precondition: 'none',
  idempotency: 'none',
};

const CHANGE_EXISTING: Operation = {
  scopes: ['knowledge:write', 'knowledge:read'],
  principals: ['session'],
  precondition: 'if-match',
  idempotency: 'none',
};

/** Creating organization entities (no revisioned content): session and agent, key-supported. */
const ORGANIZE_NEW: Operation = {
  scopes: ['knowledge:write', 'knowledge:read'],
  principals: ['session', 'agent'],
  precondition: 'none',
  idempotency: 'key-supported',
};

/** Changing folders and tags: audit-logged, not revision-snapshotted (D-052); conditional. */
const ORGANIZE_CHANGE: Operation = {
  scopes: ['knowledge:write', 'knowledge:read'],
  principals: ['session', 'agent'],
  precondition: 'if-match',
  idempotency: 'none',
};

/**
 * Soft delete to the trash: `knowledge:delete` (R5), session only because every delete carries the
 * dry-run/confirmation safeguard (R7, D-055) whose wire form exists for the session.
 */
const DELETE_TO_TRASH: Operation = {
  scopes: ['knowledge:delete', 'knowledge:read'],
  principals: ['session'],
  precondition: 'if-match',
  idempotency: 'none',
};

export const OPERATIONS = {
  'article.list': READ_ANY,
  'article.get': READ_ANY,
  'article.create': {
    scopes: ['knowledge:write', 'knowledge:read'],
    principals: ['session', 'agent'],
    precondition: 'none',
    idempotency: 'key-supported',
  },
  'section.list': READ_ANY,
  'section.get': READ_ANY,
  // Adds content to an existing revisioned article: carries the change-class safeguard, so the
  // agent type is excluded until the shared MCP wire form exists (§4.2 R7).
  'section.create': {
    scopes: ['knowledge:write', 'knowledge:read'],
    principals: ['session'],
    precondition: 'none',
    idempotency: 'key-supported',
  },
  // Claims are read-only: they are derived from section bodies (decision G-1).
  'claim.list': READ_ANY,
  'claim.get': READ_ANY,
  'source.list': READ_ANY,
  'source.get': READ_ANY,
  // Where a source is cited (gap G-5): a read of the same data as the counts of `source.get`.
  'source.usages': READ_ANY,
  'source.create': {
    scopes: ['knowledge:write', 'knowledge:read'],
    principals: ['session', 'agent'],
    precondition: 'none',
    idempotency: 'key-supported',
  },
  // Changes of existing knowledge carry the change-class safeguard (D-051), so the agent type is
  // excluded until the shared MCP wire form exists (§4.2 R7).
  'article.update': CHANGE_EXISTING,
  'section.update': CHANGE_EXISTING,
  'source.update': CHANGE_EXISTING,
  'revision.revert': CHANGE_EXISTING,
  'revision.list': READ_ANY,
  'revision.get': READ_ANY,
  'change.list': {
    scopes: ['knowledge:read'],
    principals: ['session', 'agent'],
    precondition: 'none',
    idempotency: 'none',
  },
  // Folders, tags and relationships (card v0.2-8); their deletes are trash operations (v0.2-9).
  'folder.list': READ_ANY,
  'folder.get': READ_ANY,
  'folder.create': ORGANIZE_NEW,
  'folder.update': ORGANIZE_CHANGE,
  'tag.list': READ_ANY,
  'tag.get': READ_ANY,
  'tag.create': ORGANIZE_NEW,
  'tag.update': ORGANIZE_CHANGE,
  'relationship.list': READ_ANY,
  'relationship.get': READ_ANY,
  'relationship.create': ORGANIZE_NEW,
  // Trash, restore and purge (card v0.2-9). Restore is reversible and has an MCP tool, so agents
  // keep it (R5, R7); purge is the interactive owner only (D-053, D-076).
  'article.delete': DELETE_TO_TRASH,
  'section.delete': DELETE_TO_TRASH,
  'source.delete': DELETE_TO_TRASH,
  'folder.delete': DELETE_TO_TRASH,
  'tag.delete': DELETE_TO_TRASH,
  'relationship.delete': DELETE_TO_TRASH,
  'trash.list': {
    scopes: ['knowledge:read'],
    principals: ['session', 'agent'],
    precondition: 'none',
    idempotency: 'none',
  },
  'trash.restore': {
    scopes: ['knowledge:delete', 'knowledge:read'],
    principals: ['session', 'agent'],
    precondition: 'if-match',
    idempotency: 'none',
  },
  'trash.purge': {
    scopes: ['admin'],
    principals: ['session'],
    precondition: 'if-match',
    idempotency: 'none',
  },
  // Full-text search (card v0.2-10). The R4 conditional scope joins with the learning filters.
  'search.query': READ_ANY,
  // Raw-bytes operations (API_SPECIFICATION.md §8.5.1). A device may read media but never write.
  'media.upload': {
    scopes: ['knowledge:write', 'knowledge:read'],
    principals: ['session', 'agent'],
    precondition: 'none',
    idempotency: 'key-supported',
  },
  'media.read': READ_ANY,
} as const satisfies Record<string, Operation>;

export type OperationKey = keyof typeof OPERATIONS;

/** An authenticated caller: who it is, what kind of client it is and what it may do. */
export interface Caller {
  readonly type: PrincipalType;
  readonly principalId: string;
  readonly userId: string;
  readonly scopes: ReadonlySet<Scope>;
}

/** R3: the interactive owner session holds every scope. */
export const SESSION_SCOPES: ReadonlySet<Scope> = new Set(SCOPES);

/**
 * Throws 403 `principal_not_permitted` for a principal type outside the operation's set, then 403
 * `insufficient_scope` listing the complete AND-set. Bearer callers also get the RFC 6750
 * `insufficient_scope` challenge (§4.3).
 */
export function authorize(caller: Caller, operation: OperationKey): void {
  const definition: Operation = OPERATIONS[operation];
  if (!definition.principals.includes(caller.type)) throw new ApiError('principal_not_permitted');
  if (definition.scopes.some((scope) => !caller.scopes.has(scope))) {
    throw new ApiError('insufficient_scope', {
      members: { required_scopes: [...definition.scopes] },
      headers:
        caller.type === 'session'
          ? {}
          : {
              'www-authenticate': `${bearerChallenge(false)}, error="insufficient_scope", scope="${definition.scopes.join(' ')}"`,
            },
    });
  }
}
