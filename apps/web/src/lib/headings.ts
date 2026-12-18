// Mapping of the headings of an edited document to the hidden section IDs (D-013, D-019,
// API_SPECIFICATION.md §14.3 "Whole-article document"). The user never sees IDs. A heading that
// keeps its level and title keeps its section, wherever it moved to; a heading that was only
// renamed or re-levelled in place keeps it too; a new heading gets `null` (the server creates the
// section) and a heading that disappeared is simply absent (the server decides what that means).

export interface KnownHeading {
  readonly sectionId: string;
  readonly level: number;
  readonly title: string;
}

export interface EditedHeading {
  readonly level: number;
  readonly title: string;
}

const key = (h: { level: number; title: string }): string => `${String(h.level)}\u0000${h.title}`;

interface Gap {
  readonly old: number[];
  readonly added: number[];
}

/**
 * 1. The longest common subsequence of identical (level, title) pairs keeps its sections in place.
 * 2. Identical headings that moved keep theirs as well.
 * 3. Inside each remaining gap between two kept headings, the leftover old and new headings are
 *    paired in order: a rename or a level change edits the section in place.
 */
export function alignSectionIds(
  known: readonly KnownHeading[],
  edited: readonly EditedHeading[],
): (string | null)[] {
  const n = known.length;
  const m = edited.length;
  const width = m + 1;
  const table = new Uint16Array((n + 1) * width);
  const at = (i: number, j: number): number => table[i * width + j] ?? 0;
  for (let i = n - 1; i >= 0; i -= 1) {
    for (let j = m - 1; j >= 0; j -= 1) {
      const a = known[i];
      const b = edited[j];
      table[i * width + j] =
        a !== undefined && b !== undefined && key(a) === key(b)
          ? at(i + 1, j + 1) + 1
          : Math.max(at(i + 1, j), at(i, j + 1));
    }
  }

  const result: (string | null)[] = new Array<string | null>(m).fill(null);
  const gaps: Gap[] = [{ old: [], added: [] }];
  const lastGap = (): Gap => gaps[gaps.length - 1] ?? { old: [], added: [] };
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    const a = known[i];
    const b = edited[j];
    if (a !== undefined && b !== undefined && key(a) === key(b)) {
      result[j] = a.sectionId;
      gaps.push({ old: [], added: [] });
      i += 1;
      j += 1;
    } else if (at(i + 1, j) >= at(i, j + 1)) {
      lastGap().old.push(i);
      i += 1;
    } else {
      lastGap().added.push(j);
      j += 1;
    }
  }
  while (i < n) lastGap().old.push(i++);
  while (j < m) lastGap().added.push(j++);

  // 2. moved headings
  const free = new Map<string, number[]>();
  for (const gap of gaps) {
    for (const o of gap.old) {
      const heading = known[o];
      if (heading !== undefined) free.set(key(heading), [...(free.get(key(heading)) ?? []), o]);
    }
  }
  const used = new Set<number>();
  for (const gap of gaps) {
    for (const added of gap.added) {
      const heading = edited[added];
      const candidates = heading === undefined ? undefined : free.get(key(heading));
      const o = candidates?.shift();
      if (o !== undefined) {
        result[added] = known[o]?.sectionId ?? null;
        used.add(o);
      }
    }
  }

  // 3. renamed or re-levelled in place
  for (const gap of gaps) {
    const olds = gap.old.filter((o) => !used.has(o));
    const news = gap.added.filter((added) => result[added] === null);
    const pairs = Math.min(olds.length, news.length);
    for (let k = 0; k < pairs; k += 1) {
      const target = news[k];
      const source = olds[k];
      if (target !== undefined && source !== undefined) {
        result[target] = known[source]?.sectionId ?? null;
      }
    }
  }
  return result;
}

export interface HeadingNode<T> {
  readonly item: T;
  readonly children: HeadingNode<T>[];
}

/**
 * Headings in document order as a tree by level: `##` nests under the nearest `#` before it, `###`
 * under the nearest `##`, and a level that skips (`#` then `###`) nests under what is there. Reading
 * mode builds its outline the same way (`outlineTree` in `screens/Article.tsx`, by section depth),
 * so the editor's outline and the reader's indent alike.
 */
export function nestByLevel<T extends { readonly level: number }>(
  items: readonly T[],
): HeadingNode<T>[] {
  const roots: HeadingNode<T>[] = [];
  const stack: HeadingNode<T>[] = [];
  for (const item of items) {
    const node: HeadingNode<T> = { item, children: [] };
    while ((stack[stack.length - 1]?.item.level ?? 0) >= item.level) stack.pop();
    const parent = stack[stack.length - 1];
    if (parent === undefined) roots.push(node);
    else parent.children.push(node);
    stack.push(node);
  }
  return roots;
}
