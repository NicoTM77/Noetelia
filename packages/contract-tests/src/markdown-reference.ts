// Reference evaluators for the machine-checkable rules of spec/markdown (BR-24). They exist to
// prove that the specification and its vectors are consistent and executable; they are not the
// Noetelia Markdown parser (card 9) and take an already-normalized AST as input.

export interface Anchor {
  start: number;
  end: number;
}

export interface AstNode {
  type: string;
  profile?: string;
  dialect_version?: string;
  id?: string;
  children?: AstNode[];
  caption?: AstNode[];
  title?: AstNode[] | string;
  summary?: AstNode[];
  value?: string;
  anchor?: Anchor;
  sources?: { source_id: string }[];
  target?: { type: string; id?: string };
}

export interface Coverage {
  eligible: number;
  cited: number;
  uncited: number;
  uncited_percent: number | null;
  state: 'no_eligible_content' | 'fully_cited' | 'partially_cited' | 'uncited';
}

// ------------------------------------------------------------------ coverage (provenance-1.md §3)

const PROSE = /[\p{L}\p{N}]/u;

/** Concatenated `text` node values of an inline subtree (code, math, citations and breaks excluded). */
function proseText(nodes: AstNode[]): string {
  let out = '';
  for (const node of nodes) {
    if (node.type === 'text') out += node.value ?? '';
    else if (node.children !== undefined) out += proseText(node.children);
  }
  return out;
}

function containsCitation(node: AstNode): boolean {
  if (node.type === 'citation' || node.type === 'citation_block') return true;
  return (node.children ?? []).some(containsCitation);
}

function walkBlocks(
  blocks: AstNode[],
  inherited: boolean,
  acc: { eligible: number; cited: number },
): void {
  const covered = new Set<number>();
  for (const block of blocks) {
    if (block.type === 'citation_block' && block.anchor !== undefined) {
      for (let i = block.anchor.start; i < block.anchor.end; i++) covered.add(i);
    }
  }
  blocks.forEach((block, index) => {
    const isCovered = inherited || covered.has(index);
    switch (block.type) {
      case 'paragraph': {
        const children = block.children ?? [];
        if (!PROSE.test(proseText(children))) return;
        acc.eligible += 1;
        if (isCovered || children.some(containsCitation)) acc.cited += 1;
        return;
      }
      case 'claim_block':
        walkBlocks(block.children ?? [], isCovered || containsCitation(block), acc);
        return;
      case 'blockquote':
      case 'list':
      case 'list_item':
      case 'callout':
      case 'details':
        walkBlocks(block.children ?? [], isCovered, acc);
        return;
      default:
        return; // code, math, tables, media, breaks and citation blocks are never eligible
    }
  });
}

export function sectionCounts(root: AstNode): { eligible: number; cited: number } {
  const acc = { eligible: 0, cited: 0 };
  walkBlocks(root.children ?? [], false, acc);
  return acc;
}

export function coverageOf(counts: { eligible: number; cited: number }): Coverage {
  const { eligible, cited } = counts;
  const uncited = eligible - cited;
  if (eligible === 0) {
    return {
      eligible: 0,
      cited: 0,
      uncited: 0,
      uncited_percent: null,
      state: 'no_eligible_content',
    };
  }
  return {
    eligible,
    cited,
    uncited,
    uncited_percent: Math.floor((200 * uncited + eligible) / (2 * eligible)),
    state: uncited === 0 ? 'fully_cited' : cited === 0 ? 'uncited' : 'partially_cited',
  };
}

// ------------------------------------------------------------------ source pins (provenance-1.md §4)

export interface Pin {
  source_id: string;
  source_revision_id: string;
}

export function citedSourceIds(node: AstNode): string[] {
  const ids = new Set<string>();
  const visit = (n: AstNode): void => {
    if (n.type === 'citation' || n.type === 'citation_block') {
      for (const s of n.sources ?? []) ids.add(s.source_id);
    }
    (n.children ?? []).forEach(visit);
  };
  visit(node);
  return [...ids].sort();
}

export type PinResult = { pins: Pin[] } | { error: 'unknown_source'; source_id: string };

export function computePins(root: AstNode, current: Record<string, string>): PinResult {
  const pins: Pin[] = [];
  for (const sourceId of citedSourceIds(root)) {
    const revision = current[sourceId];
    if (revision === undefined) return { error: 'unknown_source', source_id: sourceId };
    pins.push({ source_id: sourceId, source_revision_id: revision });
  }
  return { pins };
}

export function verifyPins(
  root: AstNode,
  pins: Pin[],
): { valid: boolean; missing: string[]; extra: string[] } {
  const cited = citedSourceIds(root);
  const pinned = pins.map((p) => p.source_id).sort();
  const missing = cited.filter((id) => !pinned.includes(id));
  const extra = pinned.filter((id) => !cited.includes(id));
  return { valid: missing.length === 0 && extra.length === 0, missing, extra };
}

export interface Resolution {
  source_id: string;
  revision_id: string;
  pinned: boolean;
  reason?: 'pin_unavailable' | 'not_pinned';
}

export function resolvePin(
  pins: Pin[],
  retained: string[],
  current: Record<string, string>,
  sourceId: string,
): Resolution {
  const pin = pins.find((p) => p.source_id === sourceId);
  const now = current[sourceId];
  if (now === undefined) throw new Error(`no current revision for source ${sourceId}`);
  if (pin === undefined)
    return { source_id: sourceId, revision_id: now, pinned: false, reason: 'not_pinned' };
  if (!retained.includes(pin.source_revision_id)) {
    return { source_id: sourceId, revision_id: now, pinned: false, reason: 'pin_unavailable' };
  }
  return { source_id: sourceId, revision_id: pin.source_revision_id, pinned: true };
}

// ------------------------------------------------------------------ names and aliases (names-1.md)

export const MAX_NAME_LENGTH = 64;
export const MAX_ALIASES_PER_TAG = 20;

export interface NameError {
  code: string;
  details?: Record<string, unknown>;
}
export type NormalizeResult = { display: string; key: string } | { error: NameError };

const SPACE_RUN = /[\p{Zs}\p{Zl}\p{Zp}]+/gu;
const CONTROL = /\p{Cc}/u;

function collapse(value: string): string {
  return value.replace(SPACE_RUN, ' ').replace(/^ +| +$/g, '');
}

export function normalizeName(input: string): NormalizeResult {
  if (CONTROL.test(input))
    return { error: { code: 'invalid_name', details: { reason: 'control_character' } } };
  const display = collapse(input.normalize('NFC'));
  if (display === '') return { error: { code: 'invalid_name', details: { reason: 'empty' } } };
  if (Array.from(display).length > MAX_NAME_LENGTH) {
    return { error: { code: 'invalid_name', details: { reason: 'too_long' } } };
  }
  const key = collapse(input.normalize('NFKC').toLowerCase());
  return { display, key };
}

/** Order by Unicode code point sequence (not UTF-16 code units). */
export function compareKeys(a: string, b: string): number {
  const x = Array.from(a).map((c) => c.codePointAt(0) ?? 0);
  const y = Array.from(b).map((c) => c.codePointAt(0) ?? 0);
  for (let i = 0; i < Math.min(x.length, y.length); i++) {
    const d = (x[i] ?? 0) - (y[i] ?? 0);
    if (d !== 0) return d;
  }
  return x.length - y.length;
}

export interface Tag {
  id: string;
  name: string;
  aliases: string[];
}
export interface TagState {
  tags: Tag[];
}

export type Operation =
  | { kind: 'create_tag'; name: string; new_id: string }
  | { kind: 'add_alias'; tag_id: string; alias: string }
  | { kind: 'remove_alias'; tag_id: string; alias: string }
  | { kind: 'rename_tag'; tag_id: string; name: string }
  | { kind: 'merge_tags'; source_id: string; target_id: string }
  | { kind: 'resolve'; name: string };

export type ApplyResult =
  { state: TagState; result: Record<string, unknown> | null } | { error: NameError };

function keyOf(name: string): string {
  const n = normalizeName(name);
  if ('error' in n) throw new Error(`stored name is invalid: ${name}`);
  return n.key;
}

function canonical(state: TagState): TagState {
  const tags = state.tags
    .map((t) => ({
      id: t.id,
      name: t.name,
      aliases: [...t.aliases].sort((a, b) => compareKeys(keyOf(a), keyOf(b))),
    }))
    .sort((a, b) => compareKeys(a.id, b.id));
  return { tags };
}

function err(code: string, details?: Record<string, unknown>): ApplyResult {
  return { error: details === undefined ? { code } : { code, details } };
}

/** Which tag name or alias owns `key`, other than the tag `except` (an alias of it never collides with itself). */
function owner(
  state: TagState,
  key: string,
): { kind: 'tag'; id: string } | { kind: 'alias'; tag_id: string } | null {
  for (const t of state.tags) if (keyOf(t.name) === key) return { kind: 'tag', id: t.id };
  for (const t of state.tags)
    if (t.aliases.some((a) => keyOf(a) === key)) return { kind: 'alias', tag_id: t.id };
  return null;
}

export function applyOperation(input: TagState, op: Operation): ApplyResult {
  const state = canonical(structuredClone(input));
  const find = (id: string): Tag | undefined => state.tags.find((t) => t.id === id);
  const done = (result: Record<string, unknown> | null): ApplyResult => ({
    state: canonical(state),
    result,
  });

  switch (op.kind) {
    case 'create_tag': {
      const n = normalizeName(op.name);
      if ('error' in n) return { error: n.error };
      const clash = owner(state, n.key);
      if (clash !== null) return err('name_collision', { with: clash });
      state.tags.push({ id: op.new_id, name: n.display, aliases: [] });
      return done({ tag_id: op.new_id });
    }
    case 'add_alias': {
      const tag = find(op.tag_id);
      if (tag === undefined) return err('tag_not_found', { tag_id: op.tag_id });
      const n = normalizeName(op.alias);
      if ('error' in n) return { error: n.error };
      if (n.key === keyOf(tag.name)) return err('alias_equals_target');
      const clash = owner(state, n.key);
      if (clash !== null) return err('alias_collision', { with: clash });
      if (tag.aliases.length >= MAX_ALIASES_PER_TAG)
        return err('alias_limit', { max: MAX_ALIASES_PER_TAG });
      tag.aliases.push(n.display);
      return done(null);
    }
    case 'remove_alias': {
      const tag = find(op.tag_id);
      if (tag === undefined) return err('tag_not_found', { tag_id: op.tag_id });
      const n = normalizeName(op.alias);
      if ('error' in n) return { error: n.error };
      const index = tag.aliases.findIndex((a) => keyOf(a) === n.key);
      if (index < 0) return err('alias_not_found', { alias: op.alias });
      tag.aliases.splice(index, 1);
      return done(null);
    }
    case 'rename_tag': {
      const tag = find(op.tag_id);
      if (tag === undefined) return err('tag_not_found', { tag_id: op.tag_id });
      const n = normalizeName(op.name);
      if ('error' in n) return { error: n.error };
      if (n.key !== keyOf(tag.name)) {
        const clash = owner(state, n.key);
        if (clash !== null && !(clash.kind === 'alias' && clash.tag_id === tag.id)) {
          return err('name_collision', { with: clash });
        }
      }
      tag.aliases = tag.aliases.filter((a) => keyOf(a) !== n.key); // a renamed-to alias is consumed
      tag.name = n.display;
      return done(null);
    }
    case 'merge_tags': {
      const source = find(op.source_id);
      if (source === undefined) return err('tag_not_found', { tag_id: op.source_id });
      const target = find(op.target_id);
      if (target === undefined) return err('tag_not_found', { tag_id: op.target_id });
      if (source.id === target.id) return err('merge_self');
      const taken = new Set([keyOf(target.name), ...target.aliases.map(keyOf)]);
      for (const candidate of [source.name, ...source.aliases]) {
        if (!taken.has(keyOf(candidate))) {
          target.aliases.push(candidate);
          taken.add(keyOf(candidate));
        }
      }
      state.tags = state.tags.filter((t) => t.id !== source.id);
      return done({ tag_id: target.id });
    }
    case 'resolve': {
      const n = normalizeName(op.name);
      if ('error' in n) return { error: n.error };
      const hit = owner(state, n.key);
      if (hit === null) return err('tag_not_found', { name: op.name });
      return {
        state,
        result:
          hit.kind === 'tag'
            ? { tag_id: hit.id, matched_via: 'name' }
            : { tag_id: hit.tag_id, matched_via: 'alias' },
      };
    }
  }
}

/** §2.2 of noetelia-markdown-1.md: CRLF and lone CR become LF; nothing else is rewritten. */
export function normalizeLineEndings(source: string): string {
  return source.replace(/\r\n?/g, '\n');
}
