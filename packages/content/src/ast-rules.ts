// Test helper: the rules of noetelia-markdown-1.md §6 that JSON Schema cannot express (inline
// nesting, anchors, ids, text merging, table shape). It mirrors `checkAst` of
// `packages/contract-tests/src/markdown-contract.test.ts`, which validates the spec fixtures with
// it; the parser tests apply the same rules to the parser's own output.

interface Loose {
  type: string;
  id?: string;
  value?: string;
  anchor?: { start: number; end: number };
  target?: unknown;
  children?: Loose[];
  caption?: Loose[];
  title?: Loose[];
  summary?: Loose[];
  align?: unknown[];
  header?: boolean;
}

const BLANK = (n: Loose): boolean =>
  n.type === 'softbreak' ||
  n.type === 'hardbreak' ||
  (n.type === 'text' && (n.value ?? '').trim() === '');

function walk(node: unknown, visit: (n: Record<string, unknown>) => void): void {
  if (Array.isArray(node)) {
    for (const n of node) walk(n, visit);
  } else if (typeof node === 'object' && node !== null) {
    const record = node as Record<string, unknown>;
    if (typeof record['type'] === 'string') visit(record);
    const isCitation = record['type'] === 'citation' || record['type'] === 'citation_block';
    for (const [key, value] of Object.entries(record)) {
      if (isCitation && key === 'target') continue; // a reference, not a node
      walk(value, visit);
    }
  }
}

/** Violations of the §6 rules in `root` (a document node); empty when the AST is conformant. */
export function checkAstRules(root: unknown): string[] {
  const problems: string[] = [];
  const ids = new Set<string>();

  const labelNodes = (nodes: Loose[] | undefined, where: string): void => {
    for (const n of nodes ?? []) {
      walk(n, (x) => {
        if (x['type'] === 'citation' || x['type'] === 'claim_span') {
          problems.push(`${where} contains ${x['type'] as string}`);
        }
      });
    }
  };

  const breakFree = (nodes: Loose[] | undefined, where: string): void => {
    for (const n of nodes ?? []) {
      walk(n, (x) => {
        if (x['type'] === 'softbreak' || x['type'] === 'hardbreak') {
          problems.push(`break in ${where}`);
        }
      });
    }
  };

  const children = (
    nodes: Loose[],
    claim: string | null,
    inLink: boolean,
    blocks: boolean,
  ): void => {
    nodes.forEach((node, index) => {
      if (
        node.id !== undefined &&
        ['claim_span', 'claim_block', 'citation', 'citation_block'].includes(node.type)
      ) {
        if (ids.has(node.id)) problems.push(`duplicate id ${node.id}`);
        ids.add(node.id);
      }
      if (node.type === 'citation' || node.type === 'citation_block') {
        const a = node.anchor;
        const expectedTarget = claim === null ? { type: 'section' } : { type: 'claim', id: claim };
        if (JSON.stringify(node.target) !== JSON.stringify(expectedTarget)) {
          problems.push(`target of ${node.id ?? '?'}`);
        }
        if (inLink) problems.push('citation inside link');
        if (a === undefined || a.start < 0 || a.start >= a.end || a.end > index) {
          problems.push(`anchor of ${node.id ?? '?'} out of range`);
        } else {
          const covered = nodes.slice(a.start, a.end);
          if (covered.some((c) => c.type === 'citation' || c.type === 'citation_block')) {
            problems.push(`anchor of ${node.id ?? '?'} covers a citation`);
          }
          if (node.type === 'citation_block' && a.end - a.start !== 1) {
            problems.push('block citation anchors exactly one block');
          }
          if (node.type === 'citation' && covered.every(BLANK)) {
            problems.push(`anchor of ${node.id ?? '?'} is blank`);
          }
        }
      }
      if (inLink && ['link', 'internal_link', 'claim_span'].includes(node.type)) {
        problems.push(`${node.type} inside link text`);
      }
      if (node.type === 'text') {
        const next = nodes[index + 1];
        if ((node.value ?? '') === '') problems.push('empty text');
        if (next?.type === 'text') {
          const boundary = nodes.some(
            (c) => c.type === 'citation' && c.anchor?.start === index + 1,
          );
          if (!boundary) {
            problems.push(`adjacent text nodes at ${String(index)} not split by a citation span`);
          }
        }
      }
      if (blocks && node.type === 'claim_block' && claim !== null) problems.push('nested claim');
      if (!blocks && node.type === 'claim_span' && claim !== null) problems.push('nested claim');
      if (node.type === 'table') {
        const width = node.align?.length ?? 0;
        (node.children ?? []).forEach((row, r) => {
          if (row.header !== (r === 0)) problems.push('table header row must be first only');
          if ((row.children ?? []).length !== width) problems.push('table row width');
        });
      }
      if (node.type === 'image' || node.type === 'audio' || node.type === 'video') {
        labelNodes(node.caption, 'caption');
        breakFree(node.caption, 'caption');
      }
      if (node.type === 'callout') {
        labelNodes(node.title, 'callout title');
        breakFree(node.title, 'callout title');
      }
      if (node.type === 'details') {
        labelNodes(node.summary, 'details summary');
        breakFree(node.summary, 'details summary');
      }
      const nextClaim =
        node.type === 'claim_span' || node.type === 'claim_block' ? (node.id ?? null) : claim;
      const nextLink = inLink || node.type === 'link' || node.type === 'internal_link';
      if (node.type === 'table') {
        for (const row of node.children ?? []) {
          for (const cell of row.children ?? []) {
            breakFree(cell.children, 'table cell');
            children(cell.children ?? [], nextClaim, nextLink, false);
          }
        }
      } else if (node.children !== undefined) {
        const childrenAreBlocks = [
          'document',
          'blockquote',
          'list',
          'list_item',
          'callout',
          'details',
          'claim_block',
        ].includes(node.type);
        children(node.children, nextClaim, nextLink, childrenAreBlocks);
      }
    });
  };

  children((root as Loose).children ?? [], null, false, true);
  return problems;
}
