// Extraction of the references a parsed body makes to other entities (§6; DATA_MODEL.md §2 "Media").
// A pure function of the AST: no I/O, no lookups, so server, tests and the browser agree on what
// a body links to. Existence, kind and availability of the targets are checked elsewhere
// (layer 2 of the parser, the saving transaction).

import type { BlockNode, DocumentNode, InlineNode, InternalLinkKind, MediaKind } from './types.ts';

export interface MediaReference {
  readonly id: string;
  /** The kind the directive needs: `image`, `audio` or a local `video`. */
  readonly kind: MediaKind;
}

export interface LinkReference {
  readonly kind: InternalLinkKind;
  readonly id: string;
}

export interface ExtractedReferences {
  /** Distinct media IDs in order of first appearance. */
  readonly media: readonly MediaReference[];
  /** Distinct `noetelia:` link targets in order of first appearance. */
  readonly links: readonly LinkReference[];
  /** Distinct sources cited by the body, sorted ascending (`provenance-1.md` §5). */
  readonly sources: readonly string[];
  /** Claim directive IDs in document order. */
  readonly claims: readonly string[];
  /** Citation directive IDs in document order. */
  readonly citations: readonly string[];
}

function visitInline(
  nodes: readonly InlineNode[],
  out: {
    links: Map<string, LinkReference>;
    sources: Set<string>;
    claims: string[];
    citations: string[];
  },
): void {
  for (const node of nodes) {
    switch (node.type) {
      case 'internal_link':
        out.links.set(`${node.target.kind}:${node.target.id}`, node.target);
        visitInline(node.children, out);
        break;
      case 'claim_span':
        out.claims.push(node.id);
        visitInline(node.children, out);
        break;
      case 'citation':
        out.citations.push(node.id);
        for (const source of node.sources) out.sources.add(source.source_id);
        break;
      case 'emphasis':
      case 'strong':
      case 'link':
        visitInline(node.children, out);
        break;
      case 'text':
      case 'code':
      case 'math_inline':
      case 'softbreak':
      case 'hardbreak':
        break;
    }
  }
}

/** Collects what a parsed document refers to, without resolving any of it. */
export function extractReferences(document: DocumentNode): ExtractedReferences {
  const media = new Map<string, MediaReference>();
  const out = {
    links: new Map<string, LinkReference>(),
    sources: new Set<string>(),
    claims: [] as string[],
    citations: [] as string[],
  };

  const visitBlocks = (blocks: readonly BlockNode[]): void => {
    for (const block of blocks) {
      switch (block.type) {
        case 'paragraph':
          visitInline(block.children, out);
          break;
        case 'blockquote':
          visitBlocks(block.children);
          break;
        case 'list':
          for (const item of block.children) visitBlocks(item.children);
          break;
        case 'table':
          for (const row of block.children) {
            for (const cell of row.children) visitInline(cell.children, out);
          }
          break;
        case 'callout':
          visitInline(block.title, out);
          visitBlocks(block.children);
          break;
        case 'details':
          visitInline(block.summary, out);
          visitBlocks(block.children);
          break;
        case 'claim_block':
          out.claims.push(block.id);
          visitBlocks(block.children);
          break;
        case 'image':
          media.set(block.media_id, { id: block.media_id, kind: 'image' });
          visitInline(block.caption, out);
          break;
        case 'audio':
          media.set(block.media_id, { id: block.media_id, kind: 'audio' });
          visitInline(block.caption, out);
          break;
        case 'video':
          if (block.media_id !== null) {
            media.set(block.media_id, { id: block.media_id, kind: 'video' });
          }
          visitInline(block.caption, out);
          break;
        case 'citation_block':
          out.citations.push(block.id);
          for (const source of block.sources) out.sources.add(source.source_id);
          break;
        case 'code_block':
        case 'math_block':
        case 'thematic_break':
          break;
      }
    }
  };
  visitBlocks(document.children);

  return {
    media: [...media.values()],
    links: [...out.links.values()],
    sources: [...out.sources].sort(),
    claims: out.claims,
    citations: out.citations,
  };
}
