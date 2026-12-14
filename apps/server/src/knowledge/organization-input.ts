import type { RelationshipEndType } from '../db/database.ts';
import type { ValidationItem } from '../http/problem.ts';
import { Reader } from './input.ts';
import { normalizeName, type NameFailure } from './names.ts';
import { FOLDER_NAME_MAX, type FolderCreate, type FolderPatch } from './folders.ts';
import {
  RELATIONSHIP_TYPES,
  type RelationshipCreate,
  type RelationshipEnd,
} from './relationships.ts';
import {
  TAG_ALIASES_MAX,
  TAG_NAME_MAX,
  type NamedKey,
  type TagCreate,
  type TagPatch,
} from './tags.ts';

/**
 * Strict validation of the request bodies of the organization operations against the closed
 * schemas `FolderCreate`, `FolderUpdate`, `TagCreate`, `TagUpdate` and `RelationshipCreate` of
 * `spec/openapi/v1.yaml` (API specification §2 "Requests are strict"): unknown members, wrong
 * types and bounds are all reported at once with their JSON Pointer, never with the value.
 * Names follow names-1.md: a rejected name is item `invalid_name` with `details.reason`.
 */

/** The raw name may be longer than its display form (runs of spaces collapse); this bounds it. */
const RAW_NAME_MAX = 1024;

const FAILURE_MESSAGE: Record<NameFailure, string> = {
  control_character: 'The name contains a control character.',
  empty: 'The name is empty.',
  too_long: 'The name is too long.',
};

function readName(
  reader: Reader,
  value: unknown,
  path: string,
  maxLength: number,
): NamedKey | undefined {
  const raw = reader.string(value, path, { max: RAW_NAME_MAX });
  if (raw === undefined) return undefined;
  const name = normalizeName(raw, maxLength);
  if (!name.ok) {
    reader.issues.push({
      location: 'body',
      path,
      code: 'invalid_name',
      message: FAILURE_MESSAGE[name.reason],
      details: { reason: name.reason },
    });
    return undefined;
  }
  return { display: name.display, key: name.key };
}

function readAliases(reader: Reader, value: unknown, path: string): NamedKey[] | undefined {
  if (!Array.isArray(value)) {
    reader.issue(path, 'invalid_type', 'Expected an array.');
    return undefined;
  }
  if (value.length > TAG_ALIASES_MAX) {
    reader.issue(path, 'too_many_items', `At most ${String(TAG_ALIASES_MAX)} items.`);
    return undefined;
  }
  const aliases: NamedKey[] = [];
  value.forEach((entry: unknown, index) => {
    const alias = readName(reader, entry, `${path}/${String(index)}`, TAG_NAME_MAX);
    if (alias !== undefined) aliases.push(alias);
  });
  if (aliases.length !== value.length) return undefined;
  if (new Set(value as string[]).size !== value.length) {
    reader.issue(path, 'invalid_format', 'Items must be unique.');
    return undefined;
  }
  return aliases;
}

function readParent(reader: Reader, value: unknown): string | null | undefined {
  return value === null ? null : reader.uuid(value, '/parent_id');
}

export function readFolderCreate(
  body: unknown,
  issues: ValidationItem[],
): FolderCreate | undefined {
  const reader = new Reader(issues);
  const record = reader.object(body, '');
  if (record === undefined) return undefined;
  reader.closed(record, '', ['name', 'parent_id']);
  const present = reader.required(record, '', 'name');
  const name = present ? readName(reader, record['name'], '/name', FOLDER_NAME_MAX) : undefined;
  const parent = Object.hasOwn(record, 'parent_id')
    ? readParent(reader, record['parent_id'])
    : null;
  const unknown = Object.keys(record).some((key) => key !== 'name' && key !== 'parent_id');
  if (name === undefined || parent === undefined || unknown) return undefined;
  return { name: name.display, nameKey: name.key, parentId: parent };
}

export function readFolderUpdate(body: unknown, issues: ValidationItem[]): FolderPatch | undefined {
  const reader = new Reader(issues);
  const record = reader.object(body, '');
  if (record === undefined) return undefined;
  reader.closed(record, '', ['name', 'parent_id']);
  if (Object.keys(record).length === 0) {
    reader.issue('', 'required', 'At least one member is required.');
    return undefined;
  }
  const name = Object.hasOwn(record, 'name')
    ? readName(reader, record['name'], '/name', FOLDER_NAME_MAX)
    : undefined;
  const parent = Object.hasOwn(record, 'parent_id')
    ? readParent(reader, record['parent_id'])
    : undefined;
  const failed =
    (Object.hasOwn(record, 'name') && name === undefined) ||
    (Object.hasOwn(record, 'parent_id') && parent === undefined) ||
    Object.keys(record).some((key) => key !== 'name' && key !== 'parent_id');
  if (failed) return undefined;
  return {
    ...(name === undefined ? {} : { name: name.display, nameKey: name.key }),
    ...(parent === undefined ? {} : { parentId: parent }),
  };
}

export function readTagCreate(body: unknown, issues: ValidationItem[]): TagCreate | undefined {
  const reader = new Reader(issues);
  const record = reader.object(body, '');
  if (record === undefined) return undefined;
  reader.closed(record, '', ['name', 'aliases']);
  const present = reader.required(record, '', 'name');
  const name = present ? readName(reader, record['name'], '/name', TAG_NAME_MAX) : undefined;
  const aliases = Object.hasOwn(record, 'aliases')
    ? readAliases(reader, record['aliases'], '/aliases')
    : [];
  const unknown = Object.keys(record).some((key) => key !== 'name' && key !== 'aliases');
  if (name === undefined || aliases === undefined || unknown) return undefined;
  return { name, aliases };
}

export function readTagUpdate(body: unknown, issues: ValidationItem[]): TagPatch | undefined {
  const reader = new Reader(issues);
  const record = reader.object(body, '');
  if (record === undefined) return undefined;
  reader.closed(record, '', ['name', 'aliases']);
  if (Object.keys(record).length === 0) {
    reader.issue('', 'required', 'At least one member is required.');
    return undefined;
  }
  const name = Object.hasOwn(record, 'name')
    ? readName(reader, record['name'], '/name', TAG_NAME_MAX)
    : undefined;
  const aliases = Object.hasOwn(record, 'aliases')
    ? readAliases(reader, record['aliases'], '/aliases')
    : undefined;
  const failed =
    (Object.hasOwn(record, 'name') && name === undefined) ||
    (Object.hasOwn(record, 'aliases') && aliases === undefined) ||
    Object.keys(record).some((key) => key !== 'name' && key !== 'aliases');
  if (failed) return undefined;
  return {
    ...(name === undefined ? {} : { name }),
    ...(aliases === undefined ? {} : { aliases }),
  };
}

const END_TYPES: readonly RelationshipEndType[] = ['article', 'section', 'claim'];
const STRENGTHS = ['essential', 'helpful'] as const;
const NOTE_MAX = 1000;

function readEnd(reader: Reader, value: unknown, path: string): RelationshipEnd | undefined {
  const record = reader.object(value, path);
  if (record === undefined) return undefined;
  reader.closed(record, path, ['entity_type', 'id']);
  const hasType = reader.required(record, path, 'entity_type');
  const hasId = reader.required(record, path, 'id');
  const entityType = hasType
    ? reader.oneOf(record['entity_type'], `${path}/entity_type`, END_TYPES)
    : undefined;
  const id = hasId ? reader.uuid(record['id'], `${path}/id`) : undefined;
  const unknown = Object.keys(record).some((key) => key !== 'entity_type' && key !== 'id');
  if (entityType === undefined || id === undefined || unknown) return undefined;
  return { entityType, id };
}

/**
 * Validates a `RelationshipCreate` body: the shape and the rules that need no state (D-031):
 * self-loop, `strength` exactly for `prerequisite_of`, claims only in `disputes`/`supports`
 * (and those two only between claims).
 */
export function readRelationshipCreate(
  body: unknown,
  issues: ValidationItem[],
): RelationshipCreate | undefined {
  const reader = new Reader(issues);
  const record = reader.object(body, '');
  if (record === undefined) return undefined;
  reader.closed(record, '', ['type', 'source', 'target', 'strength', 'note', 'citation_id']);
  const required = ['type', 'source', 'target'].map((key) => reader.required(record, '', key));
  const type = required[0] ? reader.oneOf(record['type'], '/type', RELATIONSHIP_TYPES) : undefined;
  const source = required[1] ? readEnd(reader, record['source'], '/source') : undefined;
  const target = required[2] ? readEnd(reader, record['target'], '/target') : undefined;
  const strength = Object.hasOwn(record, 'strength')
    ? reader.oneOf(record['strength'], '/strength', STRENGTHS)
    : undefined;
  const note = Object.hasOwn(record, 'note')
    ? reader.string(record['note'], '/note', { max: NOTE_MAX, plain: false })
    : undefined;
  const citationId = Object.hasOwn(record, 'citation_id')
    ? reader.uuid(record['citation_id'], '/citation_id')
    : undefined;
  const unknown = Object.keys(record).some(
    (key) => !['type', 'source', 'target', 'strength', 'note', 'citation_id'].includes(key),
  );
  const malformed =
    unknown ||
    type === undefined ||
    source === undefined ||
    target === undefined ||
    (Object.hasOwn(record, 'strength') && strength === undefined) ||
    (Object.hasOwn(record, 'note') && note === undefined) ||
    (Object.hasOwn(record, 'citation_id') && citationId === undefined);
  if (malformed) return undefined;

  if (source.entityType === target.entityType && source.id === target.id) {
    issues.push({
      location: 'body',
      path: '/target/id',
      code: 'self_relationship',
      message: 'A relationship may not connect an entity to itself.',
    });
  }
  if (type === 'prerequisite_of' && strength === undefined) {
    reader.issue('/strength', 'domain_rule', 'A prerequisite needs a strength.');
  } else if (type !== 'prerequisite_of' && strength !== undefined) {
    reader.issue('/strength', 'domain_rule', 'Only a prerequisite has a strength.');
  }
  const claimType = type === 'disputes' || type === 'supports';
  for (const [end, path] of [
    [source, '/source/entity_type'],
    [target, '/target/entity_type'],
  ] as const) {
    if (claimType !== (end.entityType === 'claim')) {
      issues.push({
        location: 'body',
        path,
        code: 'invalid_endpoint_type',
        message: claimType
          ? 'This relationship type links claims.'
          : 'A claim takes part in disputes and supports only.',
      });
    }
  }
  if (issues.length > 0) return undefined;
  return { type, source, target, strength, note, citationId };
}
