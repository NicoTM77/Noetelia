// The editor's outline nests by heading level, the way the reader's does (`outlineTree`).
import { describe, expect, it } from 'vitest';

import { nestByLevel, type HeadingNode } from './headings.ts';

interface H {
  readonly level: number;
  readonly title: string;
}

const shape = (nodes: readonly HeadingNode<H>[]): unknown[] =>
  nodes.map((n) => (n.children.length === 0 ? n.item.title : [n.item.title, shape(n.children)]));

const h = (level: number, title: string): H => ({ level, title });

describe('nestByLevel', () => {
  it('nests ##, ### progressively under #', () => {
    const tree = nestByLevel([h(1, 'A'), h(2, 'B'), h(3, 'C'), h(2, 'D'), h(1, 'E')]);
    expect(shape(tree)).toEqual([['A', [['B', ['C']], 'D']], 'E']);
  });

  it('returns to the right level after a deeper one', () => {
    expect(shape(nestByLevel([h(1, 'A'), h(3, 'B'), h(2, 'C')]))).toEqual([['A', ['B', 'C']]]);
  });

  it('keeps headings that start below level 1 at the top, in order', () => {
    expect(shape(nestByLevel([h(2, 'A'), h(2, 'B'), h(3, 'C')]))).toEqual(['A', ['B', ['C']]]);
  });

  it('is empty for no headings', () => {
    expect(nestByLevel([])).toEqual([]);
  });
});
