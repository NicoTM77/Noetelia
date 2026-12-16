// Which section changes belong to the same save as an article change (card t_6c4e5e57).
//
// The contract's `ChangeItem` has no save identity: nothing says that a section revision and an
// article revision came from one save (the open gap G-6 of docs/API_SPECIFICATION.md §14.4, reported
// to the owner). The UI therefore groups only where the stored data PROVES it. A save of an article
// writes one revision per changed section and one article revision whose snapshot is the manifest
// of the section revisions in force (D-013): a section revision belongs to the save of article
// revision A exactly when A's manifest lists it and the manifest of the revision before A does not.
//
// A shared timestamp is only used to choose which revisions to examine, never as the evidence: two
// changes at the same instant without that manifest proof stay separate entries.
import type { ChangeItem, Revision } from './types.ts';

export interface ManifestEntry {
  readonly section_id: string;
  readonly section_revision_id: string;
}

/** The section versions listed by the snapshot of an article revision (empty if it is no article). */
export function manifestOf(revision: Revision | undefined): ManifestEntry[] | undefined {
  const snapshot = revision?.snapshot as { entity_type?: unknown; sections?: unknown } | undefined;
  if (snapshot?.entity_type !== 'article') return undefined;
  if (!Array.isArray(snapshot.sections)) return undefined;
  return (snapshot.sections as Partial<ManifestEntry>[]).filter(
    (entry): entry is ManifestEntry =>
      typeof entry.section_id === 'string' && typeof entry.section_revision_id === 'string',
  );
}

/**
 * The section revisions that a save introduced: listed by the manifest of the revision itself and
 * not by the one before it (`before` is `[]` for the first revision of an article).
 */
export function introducedBySave(
  manifest: readonly ManifestEntry[],
  before: readonly ManifestEntry[],
): ReadonlySet<string> {
  const known = new Set(before.map((entry) => entry.section_revision_id));
  return new Set(manifest.map((entry) => entry.section_revision_id).filter((id) => !known.has(id)));
}

/** Revisions of other kinds that could belong to an article revision (a cheap pre-selection). */
export function sameInstantSections(
  article: ChangeItem,
  items: readonly ChangeItem[],
): ChangeItem[] {
  if (article.entity_type !== 'article' || !article.changed.includes('sections')) return [];
  return items.filter(
    (item) =>
      item.entity_type === 'section' &&
      item.created_at === article.created_at &&
      item.principal.id === article.principal.id,
  );
}

export interface FeedEntry {
  readonly item: ChangeItem;
  /** Section changes proven to belong to the same save, in feed order. */
  readonly sections: readonly ChangeItem[];
}

/**
 * The feed with proven groups folded under their article revision. `proof` maps an article
 * revision ID to the set of section revision IDs it introduced; absent means "not proven".
 */
export function foldFeed(
  items: readonly ChangeItem[],
  proof: ReadonlyMap<string, ReadonlySet<string>>,
): FeedEntry[] {
  const claimed = new Set<string>();
  const groups = new Map<string, ChangeItem[]>();
  for (const item of items) {
    const introduced = proof.get(item.id);
    if (introduced === undefined) continue;
    const members = sameInstantSections(item, items).filter((section) =>
      introduced.has(section.id),
    );
    if (members.length === 0) continue;
    groups.set(item.id, members);
    for (const member of members) claimed.add(member.id);
  }
  return items
    .filter((item) => !claimed.has(item.id))
    .map((item) => ({ item, sections: groups.get(item.id) ?? [] }));
}
