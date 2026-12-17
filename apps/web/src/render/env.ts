import { createContext, useContext } from 'react';

import type { BlockNode, InlineNode, InternalLinkKind } from '@noetelia/content';

import { locatorText } from '../lib/locator.ts';
import type { EntityLink, Language, MediaDescriptor, SourceSummary } from '../lib/types.ts';

/** What the renderer may know about the world around an AST (the `included` bundle, SECURITY §4.3.1). */
export interface ReaderEnv {
  readonly linkTargets: ReadonlyMap<string, EntityLink>;
  readonly sources: ReadonlyMap<string, SourceSummary>;
  readonly media: ReadonlyMap<string, MediaDescriptor>;
  /** Click-to-load video provider origins (the server's allow-list, D-016); none in v0.2.0. */
  readonly videoFrameOrigins: readonly string[];
  /** Citation numbers by source id, in order of first citation. */
  readonly citeNumbers: ReadonlyMap<string, number>;
  /** How each cited source is used: one entry per distinct way (kind, pinpoint, note), in order. */
  readonly citeUses: ReadonlyMap<string, readonly CiteUse[]>;
  readonly language: Language;
}

/** One distinct use of a source: citations of the same kind, pinpoint and note are one entry. */
export interface CiteUse {
  readonly kind: 'quote' | 'paraphrase' | 'synthesis';
  /** `p. 12`, `pp. 12–14`, …; empty when the citation names no place in the source. */
  readonly locator: string;
  readonly note: string | null;
  /** How many citations of the article use the source in exactly this way. */
  readonly count: number;
}

export const EMPTY_ENV: ReaderEnv = {
  linkTargets: new Map(),
  sources: new Map(),
  media: new Map(),
  videoFrameOrigins: [],
  citeNumbers: new Map(),
  citeUses: new Map(),
  language: 'en',
};

export const ReaderEnvContext = createContext<ReaderEnv>(EMPTY_ENV);

export function useReaderEnv(): ReaderEnv {
  return useContext(ReaderEnvContext);
}

export interface IncludedBundle {
  readonly link_targets: readonly EntityLink[];
  readonly sources: readonly SourceSummary[];
  readonly media: readonly MediaDescriptor[];
}

export function makeEnv(
  included: IncludedBundle | undefined,
  blocks: readonly BlockNode[],
  options: { language: Language; videoFrameOrigins?: readonly string[] },
): ReaderEnv {
  return {
    linkTargets: new Map((included?.link_targets ?? []).map((t) => [t.id, t])),
    sources: new Map((included?.sources ?? []).map((s) => [s.id, s])),
    media: new Map((included?.media ?? []).map((m) => [m.id, m])),
    videoFrameOrigins: options.videoFrameOrigins ?? [],
    citeNumbers: numberCitations(blocks),
    citeUses: collectCiteUses(blocks),
    language: options.language,
  };
}

/** The distinct ways each source is cited, in order of first use (pure). */
export function collectCiteUses(blocks: readonly BlockNode[]): ReadonlyMap<string, CiteUse[]> {
  const uses = new Map<string, CiteUse[]>();
  walk(blocks, (node) => {
    if (node.type !== 'citation' && node.type !== 'citation_block') return;
    for (const source of node.sources) {
      const locator = locatorText(source.locator);
      const list = uses.get(source.source_id) ?? [];
      const at = list.findIndex(
        (use) => use.kind === node.kind && use.locator === locator && use.note === node.note,
      );
      const existing = list[at];
      if (existing !== undefined) list[at] = { ...existing, count: existing.count + 1 };
      else list.push({ kind: node.kind, locator, note: node.note, count: 1 });
      uses.set(source.source_id, list);
    }
  });
  return uses;
}

type Visit = (node: InlineNode | BlockNode) => void;

function walkInline(nodes: readonly InlineNode[], visit: Visit): void {
  for (const node of nodes) {
    visit(node);
    if ('children' in node) walkInline(node.children, visit);
  }
}

/** Visits every node of the given blocks, depth first, in document order. */
export function walk(blocks: readonly BlockNode[], visit: Visit): void {
  for (const block of blocks) {
    visit(block);
    switch (block.type) {
      case 'paragraph':
        walkInline(block.children, visit);
        break;
      case 'blockquote':
      case 'claim_block':
        walk(block.children, visit);
        break;
      case 'list':
        for (const item of block.children) walk(item.children, visit);
        break;
      case 'table':
        for (const row of block.children)
          for (const cell of row.children) walkInline(cell.children, visit);
        break;
      case 'callout':
        walkInline(block.title, visit);
        walk(block.children, visit);
        break;
      case 'details':
        walkInline(block.summary, visit);
        walk(block.children, visit);
        break;
      case 'image':
      case 'audio':
      case 'video':
        walkInline(block.caption, visit);
        break;
      default:
        break;
    }
  }
}

/** Source ids in order of first citation: citation `[n]` refers to the n-th source of the list. */
export function numberCitations(blocks: readonly BlockNode[]): ReadonlyMap<string, number> {
  const numbers = new Map<string, number>();
  walk(blocks, (node) => {
    if (node.type === 'citation' || node.type === 'citation_block') {
      for (const source of node.sources) {
        if (!numbers.has(source.source_id)) numbers.set(source.source_id, numbers.size + 1);
      }
    }
  });
  return numbers;
}

/** Route target of an internal link kind; only articles and sections have a screen in v0.2.0. */
export function internalRoute(kind: InternalLinkKind, id: string): string | null {
  if (kind === 'article') return `/articles/${id}`;
  if (kind === 'section') return `/sections/${id}`;
  return null;
}
