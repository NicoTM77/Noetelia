import type { Warning } from './confirmation.ts';

/**
 * Deterministic change-class warnings (docs/KNOWLEDGE_MAINTENANCE.md §5.1; D-051): under the class
 * `editorial` the server warns when numbers or units in the text of a section change. A warning is
 * advice for the person who chooses the class; it never classifies the change itself and never
 * replaces the explicit class and reason (FR-MAINT-009: no AI, no inference of meaning).
 *
 * Numbers are digit runs (a decimal separator stays inside the number, thousands separators are
 * ignored); the unit of a number is the word or symbol directly after it (`km`, `%`, `°C`). Both
 * are compared as multisets, so reordering a sentence is not a change but replacing `5 km` by
 * `5 mi` is a change of the unit and `12` by `21` a change of the number.
 */

export interface TextChange {
  /** The request member (JSON Pointer) or logical member the text belongs to. */
  readonly member: string;
  /** Plain text of the stored text (absent for a text that is new). */
  readonly before: string | null;
  readonly after: string | null;
}

/** The text nodes of a normalized AST, in document order, separated by a space. */
export function plainTextOf(node: unknown): string {
  const parts: string[] = [];
  const visit = (value: unknown): void => {
    if (Array.isArray(value)) {
      value.forEach(visit);
      return;
    }
    if (typeof value !== 'object' || value === null) return;
    const record = value as Record<string, unknown>;
    if (record['type'] === 'text' && typeof record['value'] === 'string') {
      parts.push(record['value']);
      return;
    }
    // Structure nodes carry their text in `children` (blocks, inlines, list items, cells).
    for (const [key, member] of Object.entries(record)) {
      if (key === 'children' || key === 'items' || key === 'rows' || key === 'cells') visit(member);
    }
  };
  visit(node);
  return parts.join(' ');
}

const NUMBER_WITH_UNIT = /(\d+(?:[.,]\d+)*)\s?(%|°\s?[CF]?|[\p{L}µ][\p{L}µ²³/]*)?/gu;

function figures(text: string): { numbers: string[]; units: string[] } {
  const numbers: string[] = [];
  const units: string[] = [];
  for (const match of text.matchAll(NUMBER_WITH_UNIT)) {
    numbers.push((match[1] ?? '').replaceAll(',', '.'));
    if (match[2] !== undefined) units.push(match[2].replaceAll(/\s/gu, '').toLowerCase());
  }
  return { numbers, units };
}

function sameMultiset(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  const left = [...a].sort();
  const right = [...b].sort();
  return left.every((value, index) => value === right[index]);
}

/** The warnings of an `editorial` write over the texts it changes; none for the other classes. */
export function editorialWarnings(
  changeClass: 'editorial' | 'refined' | 'superseded',
  changes: readonly TextChange[],
): Warning[] {
  if (changeClass !== 'editorial') return [];
  const numberMembers: string[] = [];
  const unitMembers: string[] = [];
  for (const change of changes) {
    if (change.before === null || change.after === null) continue;
    const before = figures(change.before);
    const after = figures(change.after);
    if (!sameMultiset(before.numbers, after.numbers)) numberMembers.push(change.member);
    else if (!sameMultiset(before.units, after.units)) unitMembers.push(change.member);
  }
  const warnings: Warning[] = [];
  if (numberMembers.length > 0) {
    warnings.push({
      code: 'numbers_changed',
      message:
        'Numbers in the text changed. If a fact changed, use the class refined or superseded with a reason.',
      details: { members: numberMembers },
    });
  }
  if (unitMembers.length > 0) {
    warnings.push({
      code: 'units_changed',
      message:
        'Units in the text changed. If a fact changed, use the class refined or superseded with a reason.',
      details: { members: unitMembers },
    });
  }
  return warnings;
}
