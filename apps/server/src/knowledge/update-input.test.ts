import { describe, expect, it } from 'vitest';

import type { ValidationItem } from '../http/problem.ts';
import { editorialWarnings, plainTextOf } from './warnings.ts';
import {
  readArticleUpdate,
  readRevertRequest,
  readSectionUpdate,
  readSourceUpdate,
} from './update-input.ts';

/**
 * Strict patch validation and deterministic change-class warnings of the revisioned writes
 * (docs/KNOWLEDGE_MAINTENANCE.md §5.1; docs/API_SPECIFICATION.md §14.3; card v0.2-6).
 */

const ID = '0190a000-0000-7000-8000-000000000001';

function run<T>(read: (body: unknown, issues: ValidationItem[]) => T, body: unknown) {
  const issues: ValidationItem[] = [];
  const value = read(body, issues);
  return { value, issues: issues.map((item) => `${item.location}:${item.path}:${item.code}`) };
}

describe('change class and reason (D-051, D-052)', () => {
  it('requires the class on revisioned members and a reason for refined and superseded', () => {
    expect(run(readSectionUpdate, { title: 'x' }).issues).toEqual(['body:/change_class:required']);
    for (const changeClass of ['refined', 'superseded']) {
      expect(run(readSectionUpdate, { title: 'x', change_class: changeClass }).issues).toEqual([
        'body:/reason:required',
      ]);
      expect(
        run(readSectionUpdate, { title: 'x', change_class: changeClass, reason: 'Because' }).issues,
      ).toEqual([]);
    }
    expect(run(readSectionUpdate, { title: 'x', change_class: 'editorial' }).issues).toEqual([]);
    expect(run(readSectionUpdate, { title: 'x', change_class: 'major' }).issues).toEqual([
      'body:/change_class:not_one_of',
    ]);
    expect(run(readRevertRequest, { change_class: 'refined' }).issues).toEqual([
      'body:/reason:required',
    ]);
    expect(run(readRevertRequest, { change_class: 'editorial' }).value).toEqual({
      changeClass: 'editorial',
      reason: null,
    });
  });

  it('does not require a class for a tags-only article patch', () => {
    const { value, issues } = run(readArticleUpdate, { tag_ids: [ID] });
    expect(issues).toEqual([]);
    expect(value?.declaration).toBeUndefined();
    expect(run(readArticleUpdate, { title: 'x' }).issues).toEqual(['body:/change_class:required']);
  });
});

describe('strict bodies', () => {
  it('rejects empty and unknown members and never echoes values', () => {
    expect(run(readArticleUpdate, {}).issues).toEqual(['body::required']);
    const { issues } = run(readSourceUpdate, {
      change_class: 'editorial',
      surprise: 'secret-value',
      notes: 5,
    });
    expect(issues.sort()).toEqual(['body:/notes:invalid_type', 'body:/surprise:unknown_field']);
    expect(run(readSectionUpdate, [] as unknown).issues).toEqual(['body::invalid_type']);
  });

  it('distinguishes null (clear) from absent (keep) in section and source patches', () => {
    const section = run(readSectionUpdate, {
      summary_source: null,
      language: null,
      parent_id: null,
      change_class: 'editorial',
    });
    expect(section.issues).toEqual([]);
    expect(section.value).toMatchObject({
      summarySource: null,
      language: null,
      parentId: null,
      title: undefined,
      bodySource: undefined,
    });
    const source = run(readSourceUpdate, {
      notes: null,
      private_copy_media_id: null,
      change_class: 'editorial',
    });
    expect(source.value).toMatchObject({ notes: null, privateCopyMediaId: null, csl: undefined });
  });

  it('reads csl as a merge patch: partial and null members are fine, the shape and size are bounded', () => {
    const patch = { DOI: null, author: [{ literal: 'A' }], nested: { b: null } };
    const ok = run(readSourceUpdate, { csl: patch, change_class: 'editorial' });
    expect(ok.issues).toEqual([]);
    expect(ok.value).toMatchObject({ csl: patch });
    expect(run(readSourceUpdate, { csl: {}, change_class: 'editorial' }).issues).toEqual([]);
    for (const csl of [['x'], 'x', null, 5]) {
      expect(run(readSourceUpdate, { csl, change_class: 'editorial' }).issues).toEqual([
        'body:/csl:invalid_type',
      ]);
    }
    let deep: Record<string, unknown> = { leaf: 1 };
    for (let level = 0; level < 12; level += 1) deep = { n: deep };
    expect(run(readSourceUpdate, { csl: deep, change_class: 'editorial' }).issues).toEqual([
      'body:/csl:too_deep',
    ]);
    const huge = { text: 'x'.repeat(70_000) };
    expect(run(readSourceUpdate, { csl: huge, change_class: 'editorial' }).issues).toEqual([
      'body:/csl:too_long',
    ]);
  });

  it('bounds positions and validates identifiers', () => {
    expect(run(readSectionUpdate, { position: -1, change_class: 'editorial' }).issues).toEqual([
      'body:/position:out_of_range',
    ]);
    expect(run(readSectionUpdate, { position: 1.5, change_class: 'editorial' }).issues).toEqual([
      'body:/position:invalid_type',
    ]);
    expect(run(readSectionUpdate, { article_id: 'x', change_class: 'editorial' }).issues).toEqual([
      'body:/article_id:invalid_format',
    ]);
  });
});

describe('editorial warnings are deterministic and advisory', () => {
  const change = (before: string, after: string) => [{ member: '/body_source', before, after }];

  it('warns when a number changes and when a unit changes, never both for one text', () => {
    expect(editorialWarnings('editorial', change('12 km', '21 km')).map((w) => w.code)).toEqual([
      'numbers_changed',
    ]);
    expect(editorialWarnings('editorial', change('5 km', '5 mi')).map((w) => w.code)).toEqual([
      'units_changed',
    ]);
    expect(editorialWarnings('editorial', change('5 km', '6 mi')).map((w) => w.code)).toEqual([
      'numbers_changed',
    ]);
  });

  it('compares numbers as multisets: reordering is not a change; separators are normalised', () => {
    expect(editorialWarnings('editorial', change('3 m and 12 km', '12 km and 3 m'))).toEqual([]);
    expect(editorialWarnings('editorial', change('1,5 %', '1.5 %'))).toEqual([]);
    expect(editorialWarnings('editorial', change('3 m', '3 m and 3 m')).map((w) => w.code)).toEqual(
      ['numbers_changed'],
    );
  });

  it('is silent for the other classes, new texts and unchanged figures', () => {
    expect(editorialWarnings('refined', change('12 km', '21 km'))).toEqual([]);
    expect(editorialWarnings('superseded', change('12 km', '21 km'))).toEqual([]);
    expect(
      editorialWarnings('editorial', [{ member: '/x', before: null, after: '12 km' }]),
    ).toEqual([]);
    expect(editorialWarnings('editorial', change('Plain words.', 'Other words.'))).toEqual([]);
  });

  it('names the members that changed', () => {
    const warnings = editorialWarnings('editorial', [
      { member: '/a', before: '1', after: '2' },
      { member: '/b', before: '1', after: '1' },
      { member: '/c', before: '3', after: '4' },
    ]);
    expect(warnings[0]?.details).toEqual({ members: ['/a', '/c'] });
  });

  it('reads the plain text of an AST', () => {
    expect(
      plainTextOf({
        type: 'document',
        children: [
          {
            type: 'paragraph',
            children: [
              { type: 'text', value: 'a' },
              { type: 'strong', children: [{ type: 'text', value: 'b' }] },
            ],
          },
        ],
      }),
    ).toBe('a b');
  });
});
