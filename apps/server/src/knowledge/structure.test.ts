import { describe, expect, it } from 'vitest';

import {
  restoredStructure,
  type LiveSection,
  type ManifestEntry,
  type Placement,
} from './structure.ts';

/**
 * The structure an article revert restores (docs/KNOWLEDGE_MAINTENANCE.md, D-052): order and
 * parent of the live sections of the manifest, nothing deleted, sections added since kept.
 */

const live = (id: string, parentId: string | null, position: number): LiveSection => ({
  id,
  parentId,
  position,
});
const entry = (sectionId: string, parentId: string | null = null): ManifestEntry => ({
  sectionId,
  parentId,
});

function placements(
  sections: readonly LiveSection[],
  manifest: readonly ManifestEntry[],
  maxDepth = 6,
): Record<string, string> {
  const result = restoredStructure(sections, manifest, maxDepth);
  if (!result.ok) throw new Error(`unexpected refusal: ${result.reason}`);
  const text = (placement: Placement): string =>
    `${placement.parentId ?? '-'}:${String(placement.position)}`;
  return Object.fromEntries([...result.placements].map(([id, value]) => [id, text(value)]));
}

describe('restoredStructure', () => {
  it('restores the order of the manifest', () => {
    expect(placements([live('B', null, 0), live('A', null, 1)], [entry('A'), entry('B')])).toEqual({
      A: '-:0',
      B: '-:1',
    });
  });

  it('restores the parent as well as the order', () => {
    const sections = [live('A', null, 0), live('B', 'A', 0), live('C', null, 1)];
    // the manifest had C above A, and B at the top level, behind A
    const manifest = [entry('C'), entry('A'), entry('B')];
    expect(placements(sections, manifest)).toEqual({ C: '-:0', A: '-:1', B: '-:2' });
    // and the other way: B was a child of C
    expect(placements(sections, [entry('A'), entry('C'), entry('B', 'C')])).toEqual({
      A: '-:0',
      C: '-:1',
      B: 'C:0',
    });
  });

  it('changes nothing when the structure is the one of the manifest', () => {
    const sections = [live('A', null, 0), live('B', 'A', 0), live('C', null, 1)];
    expect(placements(sections, [entry('A'), entry('B', 'A'), entry('C')])).toEqual({
      A: '-:0',
      B: 'A:0',
      C: '-:1',
    });
  });

  it('keeps a section added since where it is: its parent and, as far as possible, its index', () => {
    // N sits between A and B; the manifest swapped A and B
    const sections = [live('B', null, 0), live('N', null, 1), live('A', null, 2)];
    expect(placements(sections, [entry('A'), entry('B')])).toEqual({
      A: '-:0',
      N: '-:1',
      B: '-:2',
    });
    // nothing to restore: the section added in the middle is not moved to the end
    const unchanged = [live('A', null, 0), live('N', null, 1), live('B', null, 2)];
    expect(placements(unchanged, [entry('A'), entry('B')])).toEqual({
      A: '-:0',
      N: '-:1',
      B: '-:2',
    });
    // a section added since keeps its parent, also below a section that moves
    const nested = [live('A', null, 0), live('B', null, 1), live('N', 'A', 0)];
    expect(placements(nested, [entry('B'), entry('A')])).toEqual({
      B: '-:0',
      A: '-:1',
      N: 'A:0',
    });
  });

  it('hoists the children of a section that is no longer live to the top level', () => {
    // the manifest had D (trashed since) with the child A; B was a root before D
    const sections = [live('B', null, 0), live('A', null, 1)];
    expect(placements(sections, [entry('B'), entry('D'), entry('A', 'D')])).toEqual({
      B: '-:0',
      A: '-:1',
    });
  });

  it('ignores a manifest section that moved to another article or was trashed', () => {
    expect(placements([live('A', null, 0)], [entry('X'), entry('A')])).toEqual({ A: '-:0' });
  });

  it('keeps positions dense when sections leave or join a parent', () => {
    // C is moved back from A to the top level, between A and B
    const sections = [live('A', null, 0), live('B', null, 1), live('C', 'A', 0)];
    expect(placements(sections, [entry('A'), entry('C'), entry('B')])).toEqual({
      A: '-:0',
      C: '-:1',
      B: '-:2',
    });
  });

  it('refuses a restored structure that nests too deeply and names the section', () => {
    // N hangs below A, which the manifest had at depth 3
    const sections = [live('P', null, 0), live('Q', 'P', 0), live('A', null, 1), live('N', 'A', 0)];
    const manifest = [entry('P'), entry('Q', 'P'), entry('A', 'Q')];
    expect(restoredStructure(sections, manifest, 3)).toEqual({
      ok: false,
      reason: 'too_deep',
      sectionId: 'N',
    });
    expect(restoredStructure(sections, manifest, 4).ok).toBe(true);
  });
});
