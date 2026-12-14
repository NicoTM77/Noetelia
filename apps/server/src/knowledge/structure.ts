/**
 * The structure an article revert restores (docs/KNOWLEDGE_MAINTENANCE.md §6, D-052: section
 * order is a member of an article revision; D-013: the article revision is the manifest of its
 * section versions). Pure: it maps the live sections of an article and the manifest of the
 * revision to restore onto the parent and position every live section gets.
 *
 * Rules, so that a revert never deletes and never rewrites what the manifest knows nothing about:
 *
 *  - A live section of the manifest gets the parent and the relative order of the manifest. A
 *    manifest parent that is not a live section of the article (trashed, or moved to another
 *    article) hoists its children to the top level.
 *  - A live section the manifest does not list (added since) keeps its parent and, as far as the
 *    sibling list allows, its index: a revert that has nothing to restore changes no position.
 *  - Positions are dense per parent, from 0.
 */

export interface LiveSection {
  readonly id: string;
  readonly parentId: string | null;
  readonly position: number;
}

export interface ManifestEntry {
  /** The manifest is depth first: the array order is the order among siblings. */
  readonly sectionId: string;
  readonly parentId: string | null;
}

export interface Placement {
  readonly parentId: string | null;
  readonly position: number;
}

export type StructureResult =
  | { readonly ok: true; readonly placements: ReadonlyMap<string, Placement> }
  | { readonly ok: false; readonly reason: 'too_deep'; readonly sectionId: string };

const byPositionThenId = (a: LiveSection, b: LiveSection): number =>
  a.position - b.position || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

/** The nearest free slot at or after `wanted`, else the nearest before it. */
function freeSlot(taken: readonly boolean[], wanted: number): number {
  for (let index = wanted; index < taken.length; index += 1)
    if (taken[index] !== true) return index;
  for (let index = wanted - 1; index >= 0; index -= 1) if (taken[index] !== true) return index;
  throw new Error('no free slot');
}

export function restoredStructure(
  live: readonly LiveSection[],
  manifest: readonly ManifestEntry[],
  maxDepth: number,
): StructureResult {
  const liveIds = new Set(live.map((section) => section.id));
  const manifestIndex = new Map<string, number>();
  manifest.forEach((entry, index) => {
    if (liveIds.has(entry.sectionId)) manifestIndex.set(entry.sectionId, index);
  });
  const manifestParent = new Map(manifest.map((entry) => [entry.sectionId, entry.parentId]));

  // Index of every live section among its current siblings: the slot an unlisted one keeps.
  const currentIndex = new Map<string, number>();
  const currentGroups = new Map<string | null, LiveSection[]>();
  for (const section of live) {
    const group = currentGroups.get(section.parentId) ?? [];
    group.push(section);
    currentGroups.set(section.parentId, group);
  }
  for (const group of currentGroups.values()) {
    group.sort(byPositionThenId).forEach((section, index) => currentIndex.set(section.id, index));
  }

  // The parent every live section gets.
  const parentOf = new Map<string, string | null>();
  for (const section of live) {
    if (!manifestIndex.has(section.id)) {
      parentOf.set(section.id, section.parentId);
      continue;
    }
    const parent = manifestParent.get(section.id) ?? null;
    parentOf.set(section.id, parent !== null && manifestIndex.has(parent) ? parent : null);
  }

  // Depth: a listed section's chain only runs through listed sections (a cycle cannot form), an
  // unlisted one hangs below whatever it hung below; the bound is the depth of a section view.
  const depths = new Map<string, number>();
  const depthOf = (id: string, seen: ReadonlySet<string>): number => {
    const known = depths.get(id);
    if (known !== undefined) return known;
    const parent = parentOf.get(id) ?? null;
    if (seen.has(id)) throw new Error('a restored structure must not contain a cycle');
    const depth = parent === null ? 1 : depthOf(parent, new Set([...seen, id])) + 1;
    depths.set(id, depth);
    return depth;
  };
  for (const section of live) {
    if (depthOf(section.id, new Set()) > maxDepth) {
      return { ok: false, reason: 'too_deep', sectionId: section.id };
    }
  }

  // Positions per new parent.
  const groups = new Map<string | null, string[]>();
  for (const section of live) {
    const parent = parentOf.get(section.id) ?? null;
    const group = groups.get(parent) ?? [];
    group.push(section.id);
    groups.set(parent, group);
  }
  const placements = new Map<string, Placement>();
  for (const [parentId, ids] of groups) {
    const slots: (string | undefined)[] = ids.map(() => undefined);
    const taken = ids.map(() => false);
    const unlisted = ids
      .filter((id) => !manifestIndex.has(id))
      .sort((a, b) => (currentIndex.get(a) ?? 0) - (currentIndex.get(b) ?? 0) || (a < b ? -1 : 1));
    for (const id of unlisted) {
      const slot = freeSlot(taken, Math.min(currentIndex.get(id) ?? 0, ids.length - 1));
      slots[slot] = id;
      taken[slot] = true;
    }
    const listed = ids
      .filter((id) => manifestIndex.has(id))
      .sort((a, b) => (manifestIndex.get(a) ?? 0) - (manifestIndex.get(b) ?? 0));
    let next = 0;
    for (const id of listed) {
      while (taken[next] === true) next += 1;
      slots[next] = id;
      taken[next] = true;
    }
    slots.forEach((id, position) => {
      if (id !== undefined) placements.set(id, { parentId, position });
    });
  }
  return { ok: true, placements };
}
