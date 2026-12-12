// Provenance derived from a parsed body (spec/markdown/provenance-1.md §1, §3.4, §3.5, §5): the
// claims and citations a section body states, with their targets and stored AST positions, and the
// pinned source revisions of a content revision. Pure functions of the AST: no I/O, so the server,
// the tests and the browser agree on what a body cites. Existence of the sources is checked
// elsewhere (layer 2 of the parser, the saving transaction).

import type {
  BlockNode,
  CitationFields,
  CitationKind,
  CitationStance,
  CitationTarget,
  DocumentNode,
  InlineNode,
  Locator as CitationLocator,
} from './types.ts';

/** Upper bound of the plain text of a claim (`Claim.text` in the REST contract). */
export const CLAIM_TEXT_MAX = 4000;

export interface DerivedClaim {
  readonly id: string;
  /** Zero-based position of the claim among the claims of the body, in document order. */
  readonly ordinal: number;
  /** Plain text of the marked span or block: never Markdown syntax or HTML. */
  readonly text: string;
}

export interface DerivedCitationSource {
  readonly source_id: string;
  readonly locator: CitationLocator | null;
}

/** `citation.ast_position` (provenance-1.md §3.5): the node's RFC 6901 pointer and its anchor. */
export interface AstPosition {
  readonly pointer: string;
  readonly start: number;
  readonly end: number;
}

export interface DerivedCitation {
  readonly id: string;
  readonly ordinal: number;
  readonly kind: CitationKind;
  readonly stance: CitationStance;
  readonly passage: string | null;
  readonly note: string | null;
  readonly target: CitationTarget;
  readonly position: AstPosition;
  readonly sources: readonly DerivedCitationSource[];
}

export interface DerivedProvenance {
  readonly claims: readonly DerivedClaim[];
  readonly citations: readonly DerivedCitation[];
}

function inlineText(nodes: readonly InlineNode[]): string {
  let out = '';
  for (const node of nodes) {
    switch (node.type) {
      case 'text':
      case 'code':
        out += node.value;
        break;
      case 'math_inline':
        out += node.tex;
        break;
      case 'softbreak':
      case 'hardbreak':
        out += ' ';
        break;
      case 'emphasis':
      case 'strong':
      case 'link':
      case 'internal_link':
      case 'claim_span':
        out += inlineText(node.children);
        break;
      case 'citation':
        break;
    }
  }
  return out;
}

function blockText(blocks: readonly BlockNode[]): string {
  const parts: string[] = [];
  for (const block of blocks) {
    switch (block.type) {
      case 'paragraph':
        parts.push(inlineText(block.children));
        break;
      case 'blockquote':
      case 'claim_block':
        parts.push(blockText(block.children));
        break;
      case 'list':
        for (const item of block.children) parts.push(blockText(item.children));
        break;
      case 'table':
        for (const row of block.children) {
          parts.push(row.children.map((cell) => inlineText(cell.children)).join(' '));
        }
        break;
      case 'callout':
        parts.push(inlineText(block.title), blockText(block.children));
        break;
      case 'details':
        parts.push(inlineText(block.summary), blockText(block.children));
        break;
      case 'code_block':
        parts.push(block.value);
        break;
      case 'math_block':
        parts.push(block.tex);
        break;
      case 'image':
      case 'audio':
      case 'video':
        parts.push(inlineText(block.caption));
        break;
      case 'thematic_break':
      case 'citation_block':
        break;
    }
  }
  return parts.filter((part) => part !== '').join('\n');
}

/** At most `CLAIM_TEXT_MAX` Unicode code points, never cutting a surrogate pair. */
function boundedText(text: string): string {
  const trimmed = text.trim();
  const points = Array.from(trimmed);
  return points.length <= CLAIM_TEXT_MAX ? trimmed : points.slice(0, CLAIM_TEXT_MAX).join('');
}

/** `~` and `/` are escaped in a pointer segment (RFC 6901 §3). */
const segment = (value: string | number): string =>
  `/${String(value).replaceAll('~', '~0').replaceAll('/', '~1')}`;

/**
 * The claims and citations of a body in document order (D-014). A citation attaches to the
 * nearest enclosing claim, otherwise to the section; that target is already part of the AST node
 * (`provenance-1.md` §3.4), so it is copied, not recomputed.
 */
export function extractProvenance(document: DocumentNode): DerivedProvenance {
  // Labels (callout titles, details summaries, captions) cannot carry claims or citations in
  // dialect 1.0 (`directive_context`); the walk still follows them, like `extractReferences`, so
  // that a later minor version that allows them needs no change here.
  const claims: DerivedClaim[] = [];
  const citations: DerivedCitation[] = [];

  const addCitation = (node: CitationFields, pointer: string): void => {
    citations.push({
      id: node.id,
      ordinal: citations.length,
      kind: node.kind,
      stance: node.stance,
      passage: node.passage,
      note: node.note,
      target: node.target,
      position: { pointer, start: node.anchor.start, end: node.anchor.end },
      sources: node.sources.map((source) => ({
        source_id: source.source_id,
        locator: source.locator,
      })),
    });
  };

  const visitInline = (nodes: readonly InlineNode[], pointer: string): void => {
    nodes.forEach((node, index) => {
      const at = `${pointer}${segment(index)}`;
      switch (node.type) {
        case 'claim_span':
          claims.push({
            id: node.id,
            ordinal: claims.length,
            text: boundedText(inlineText(node.children)),
          });
          visitInline(node.children, `${at}/children`);
          break;
        case 'citation':
          addCitation(node, at);
          break;
        case 'emphasis':
        case 'strong':
        case 'link':
        case 'internal_link':
          visitInline(node.children, `${at}/children`);
          break;
        case 'text':
        case 'code':
        case 'math_inline':
        case 'softbreak':
        case 'hardbreak':
          break;
      }
    });
  };

  const visitBlocks = (blocks: readonly BlockNode[], pointer: string): void => {
    blocks.forEach((block, index) => {
      const at = `${pointer}${segment(index)}`;
      switch (block.type) {
        case 'paragraph':
          visitInline(block.children, `${at}/children`);
          break;
        case 'blockquote':
          visitBlocks(block.children, `${at}/children`);
          break;
        case 'list':
          block.children.forEach((item, itemIndex) => {
            visitBlocks(item.children, `${at}/children${segment(itemIndex)}/children`);
          });
          break;
        case 'table':
          block.children.forEach((row, rowIndex) => {
            row.children.forEach((cell, cellIndex) => {
              visitInline(
                cell.children,
                `${at}/children${segment(rowIndex)}/children${segment(cellIndex)}/children`,
              );
            });
          });
          break;
        case 'callout':
          visitInline(block.title, `${at}/title`);
          visitBlocks(block.children, `${at}/children`);
          break;
        case 'details':
          visitInline(block.summary, `${at}/summary`);
          visitBlocks(block.children, `${at}/children`);
          break;
        case 'claim_block':
          claims.push({
            id: block.id,
            ordinal: claims.length,
            text: boundedText(blockText(block.children)),
          });
          visitBlocks(block.children, `${at}/children`);
          break;
        case 'image':
        case 'audio':
        case 'video':
          visitInline(block.caption, `${at}/caption`);
          break;
        case 'citation_block':
          addCitation(block, at);
          break;
        case 'code_block':
        case 'math_block':
        case 'thematic_break':
          break;
      }
    });
  };

  visitBlocks(document.children, '/children');
  return { claims, citations };
}

// ---------------------------------------------------------------------------- pinned sources

/** One entry of `source_pins` (`spec/schemas/content/source-pins.schema.json`). */
export interface SourcePin {
  readonly source_id: string;
  readonly source_revision_id: string;
}

export type PinResult =
  | { readonly pins: readonly SourcePin[] }
  | { readonly error: 'unknown_source'; readonly source_id: string };

/** Distinct cited sources of a body, sorted ascending (`extractReferences` yields the same set). */
export function citedSources(document: DocumentNode): string[] {
  const ids = new Set<string>();
  for (const citation of extractProvenance(document).citations) {
    for (const source of citation.sources) ids.add(source.source_id);
  }
  return [...ids].sort();
}

/**
 * The pins of a revision being written (provenance-1.md §5): one entry per distinct cited source,
 * the source revision *currently* in force, sorted ascending by `source_id`. A cited source without
 * a current revision is `unknown_source`.
 */
export function computePins(
  document: DocumentNode,
  currentRevisions: Readonly<Record<string, string>>,
): PinResult {
  const pins: SourcePin[] = [];
  for (const sourceId of citedSources(document)) {
    const revision = Object.hasOwn(currentRevisions, sourceId)
      ? currentRevisions[sourceId]
      : undefined;
    if (revision === undefined) return { error: 'unknown_source', source_id: sourceId };
    pins.push({ source_id: sourceId, source_revision_id: revision });
  }
  return { pins };
}

export interface PinCheck {
  readonly valid: boolean;
  /** Cited sources without a pin. */
  readonly missing: readonly string[];
  /** Pinned sources the body does not cite. */
  readonly extra: readonly string[];
}

/** The invariant of §5: the pinned source IDs equal exactly the cited source IDs. */
export function verifyPins(document: DocumentNode, pins: readonly SourcePin[]): PinCheck {
  const cited = citedSources(document);
  const pinned = pins.map((pin) => pin.source_id).sort();
  const missing = cited.filter((id) => !pinned.includes(id));
  const extra = pinned.filter((id) => !cited.includes(id));
  return { valid: missing.length === 0 && extra.length === 0, missing, extra };
}

export interface PinResolution {
  readonly source_id: string;
  readonly revision_id: string;
  readonly pinned: boolean;
  /** Only when `pinned` is false. */
  readonly reason?: 'pin_unavailable' | 'not_pinned';
}

/**
 * The source revision a historical rendering uses (§5 "Rendering"): the pinned revision while it
 * is retained; otherwise the current one, flagged `pin_unavailable` (purged) or `not_pinned`
 * (the revision never pinned this source).
 */
export function resolvePin(
  pins: readonly SourcePin[],
  retainedRevisions: readonly string[],
  currentRevisions: Readonly<Record<string, string>>,
  sourceId: string,
): PinResolution | undefined {
  const current = Object.hasOwn(currentRevisions, sourceId)
    ? currentRevisions[sourceId]
    : undefined;
  if (current === undefined) return undefined;
  const pin = pins.find((entry) => entry.source_id === sourceId);
  if (pin === undefined) {
    return { source_id: sourceId, revision_id: current, pinned: false, reason: 'not_pinned' };
  }
  if (!retainedRevisions.includes(pin.source_revision_id)) {
    return { source_id: sourceId, revision_id: current, pinned: false, reason: 'pin_unavailable' };
  }
  return { source_id: sourceId, revision_id: pin.source_revision_id, pinned: true };
}
