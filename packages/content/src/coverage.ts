// Section provenance coverage (spec/markdown/provenance-1.md §4; D-014, FR-SRC-005): a
// deterministic indicator derived from the AST of one section body, never stored as authority.

import type { BlockNode, DocumentNode, InlineNode } from './types.ts';

export type CoverageState = 'no_eligible_content' | 'fully_cited' | 'partially_cited' | 'uncited';

export interface CoverageCounts {
  readonly eligible: number;
  readonly cited: number;
}

export interface Coverage extends CoverageCounts {
  readonly uncited: number;
  /** Integer share of uncited eligible paragraphs, rounded half up; `null` without eligible ones. */
  readonly uncited_percent: number | null;
  readonly state: CoverageState;
}

const PROSE = /[\p{L}\p{N}]/u;

/** Concatenated `text` values of an inline subtree (code, math, citations and breaks excluded). */
function proseText(nodes: readonly InlineNode[]): string {
  let out = '';
  for (const node of nodes) {
    switch (node.type) {
      case 'text':
        out += node.value;
        break;
      case 'emphasis':
      case 'strong':
      case 'link':
      case 'internal_link':
      case 'claim_span':
        out += proseText(node.children);
        break;
      case 'code':
      case 'math_inline':
      case 'softbreak':
      case 'hardbreak':
      case 'citation':
        break;
    }
  }
  return out;
}

function inlineHasCitation(nodes: readonly InlineNode[]): boolean {
  return nodes.some((node) => {
    switch (node.type) {
      case 'citation':
        return true;
      case 'emphasis':
      case 'strong':
      case 'link':
      case 'internal_link':
      case 'claim_span':
        return inlineHasCitation(node.children);
      default:
        return false;
    }
  });
}

function blockHasCitation(block: BlockNode): boolean {
  switch (block.type) {
    case 'citation_block':
      return true;
    case 'paragraph':
      return inlineHasCitation(block.children);
    case 'blockquote':
    case 'claim_block':
    case 'callout':
    case 'details':
      return block.children.some(blockHasCitation);
    case 'list':
      return block.children.some((item) => item.children.some(blockHasCitation));
    case 'table':
      return block.children.some((row) =>
        row.children.some((cell) => inlineHasCitation(cell.children)),
      );
    default:
      return false;
  }
}

function walk(
  blocks: readonly BlockNode[],
  inherited: boolean,
  acc: { eligible: number; cited: number },
): void {
  // (b) paragraphs inside the anchor of a block citation are cited
  const anchored = new Set<number>();
  for (const block of blocks) {
    if (block.type === 'citation_block') {
      for (let i = block.anchor.start; i < block.anchor.end; i += 1) anchored.add(i);
    }
  }
  blocks.forEach((block, index) => {
    const covered = inherited || anchored.has(index);
    switch (block.type) {
      case 'paragraph':
        if (!PROSE.test(proseText(block.children))) return;
        acc.eligible += 1;
        // (a) an inline citation anywhere in the paragraph, or covered by (b)/(c)
        if (covered || inlineHasCitation(block.children)) acc.cited += 1;
        return;
      case 'claim_block':
        // (c) a claim container holding any citation is cited as a whole
        walk(block.children, covered || block.children.some(blockHasCitation), acc);
        return;
      case 'blockquote':
      case 'callout':
      case 'details':
        walk(block.children, covered, acc);
        return;
      case 'list':
        for (const item of block.children) walk(item.children, covered, acc);
        return;
      default:
        return; // code, math, tables, media, breaks and citation blocks are never eligible
    }
  });
}

/** `eligible` and `cited` paragraph counts of one body; sums of these aggregate (§4). */
export function coverageCounts(document: DocumentNode): CoverageCounts {
  const acc = { eligible: 0, cited: 0 };
  walk(document.children, false, acc);
  return acc;
}

/** The indicator of §4 from counts (also for sums over several sections). */
export function coverageOf(counts: CoverageCounts): Coverage {
  const { eligible, cited } = counts;
  if (eligible === 0) {
    return {
      eligible: 0,
      cited: 0,
      uncited: 0,
      uncited_percent: null,
      state: 'no_eligible_content',
    };
  }
  const uncited = eligible - cited;
  return {
    eligible,
    cited,
    uncited,
    uncited_percent: Math.floor((200 * uncited + eligible) / (2 * eligible)),
    state: uncited === 0 ? 'fully_cited' : cited === 0 ? 'uncited' : 'partially_cited',
  };
}
