// Grouping of section changes under their article's save (card t_6c4e5e57, item 9). The contract
// has no save identity, so a group needs proof from the stored snapshots; a shared timestamp alone
// never groups.
import { describe, expect, it } from 'vitest';

import { foldFeed, introducedBySave, manifestOf, sameInstantSections } from './grouping.ts';
import type { ChangeItem, Revision } from './types.ts';

const T = '2026-12-16T22:00:00.000Z';
const principal = { type: 'session', id: 'p1' } as ChangeItem['principal'];

const change = (
  over: Partial<ChangeItem> & Pick<ChangeItem, 'id' | 'entity_type'>,
): ChangeItem => ({
  entity_id: `${over.entity_type}-entity`,
  number: 1,
  created_at: T,
  principal,
  change_class: 'editorial',
  reason: null,
  restores: null,
  changed: [],
  entity: { entity_type: over.entity_type, id: `${over.entity_type}-entity`, state: 'live' },
  ...over,
});

const article = (id: string, extra: Partial<ChangeItem> = {}): ChangeItem =>
  change({ id, entity_type: 'article', changed: ['sections'], ...extra });
const section = (id: string, extra: Partial<ChangeItem> = {}): ChangeItem =>
  change({ id, entity_type: 'section', ...extra });

describe('manifestOf', () => {
  it('reads the section revisions that an article snapshot lists', () => {
    const revision = {
      snapshot: {
        entity_type: 'article',
        sections: [
          { section_id: 's1', section_revision_id: 'r1' },
          { section_id: 's2', section_revision_id: 'r2' },
          { nonsense: true },
        ],
      },
    } as unknown as Revision;
    expect(manifestOf(revision)).toEqual([
      { section_id: 's1', section_revision_id: 'r1' },
      { section_id: 's2', section_revision_id: 'r2' },
    ]);
  });

  it('is undefined for anything that is not an article snapshot with a list', () => {
    expect(manifestOf(undefined)).toBeUndefined();
    expect(
      manifestOf({ snapshot: { entity_type: 'section' } } as unknown as Revision),
    ).toBeUndefined();
    expect(
      manifestOf({ snapshot: { entity_type: 'article' } } as unknown as Revision),
    ).toBeUndefined();
  });
});

describe('introducedBySave', () => {
  it('is what the revision lists and the one before it did not', () => {
    const before = [{ section_id: 's1', section_revision_id: 'r1' }];
    const manifest = [
      { section_id: 's1', section_revision_id: 'r1b' },
      { section_id: 's2', section_revision_id: 'r2' },
    ];
    expect([...introducedBySave(manifest, before)].sort()).toEqual(['r1b', 'r2']);
    expect([...introducedBySave(before, before)]).toEqual([]);
  });

  it('the first revision introduces everything it lists', () => {
    expect([...introducedBySave([{ section_id: 's1', section_revision_id: 'r1' }], [])]).toEqual([
      'r1',
    ]);
  });
});

describe('foldFeed', () => {
  it('folds a section change under its article only when the manifest proves it', () => {
    const items = [article('a2', { number: 2 }), section('r1'), section('r9')];
    const entries = foldFeed(items, new Map([['a2', new Set(['r1'])]]));
    expect(entries.map((e) => e.item.id)).toEqual(['a2', 'r9']);
    expect(entries[0]?.sections.map((s) => s.id)).toEqual(['r1']);
  });

  it('a shared timestamp and author are not proof: without a manifest nothing is grouped', () => {
    const items = [article('a2', { number: 2 }), section('r1')];
    expect(foldFeed(items, new Map()).map((e) => e.item.id)).toEqual(['a2', 'r1']);
    // a proof that does not list the section does not group it either
    expect(foldFeed(items, new Map([['a2', new Set(['other'])]])).map((e) => e.item.id)).toEqual([
      'a2',
      'r1',
    ]);
  });

  it('never groups across authors or times, even when the manifest lists the revision', () => {
    const items = [
      article('a2', { number: 2 }),
      section('r1', { principal: { type: 'agent', id: 'p2' } as ChangeItem['principal'] }),
      section('r2', { created_at: '2026-12-16T21:59:00.000Z' }),
    ];
    const proof = new Map([['a2', new Set(['r1', 'r2'])]]);
    expect(foldFeed(items, proof).map((e) => e.item.id)).toEqual(['a2', 'r1', 'r2']);
  });

  it('keeps the feed order and leaves other items alone', () => {
    const source = change({ id: 'src1', entity_type: 'source' });
    const items = [source, article('a2', { number: 2 }), section('r1')];
    const entries = foldFeed(items, new Map([['a2', new Set(['r1'])]]));
    expect(entries.map((e) => e.item.id)).toEqual(['src1', 'a2']);
  });

  it('candidates are only article saves that changed sections', () => {
    const noSections = article('a2', { changed: ['title'] });
    expect(sameInstantSections(noSections, [noSections, section('r1')])).toEqual([]);
  });
});
