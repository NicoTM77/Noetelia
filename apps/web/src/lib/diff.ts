// Display-only line diff (D-052: snapshots are authoritative, diffs are computed for display).
// Common prefix and suffix are trimmed; the middle uses a longest-common-subsequence table. A
// middle that would need a table above CELL_LIMIT is shown as one removed and one added block, so
// a huge rewrite never freezes the page.

export type DiffSign = ' ' | '+' | '−';

export interface DiffLine {
  readonly sign: DiffSign;
  readonly text: string;
}

const CELL_LIMIT = 4_000_000;

export function diffLines(before: string, after: string): DiffLine[] {
  const a = before === '' ? [] : before.split('\n');
  const b = after === '' ? [] : after.split('\n');
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start += 1;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA -= 1;
    endB -= 1;
  }
  const out: DiffLine[] = a.slice(0, start).map((text) => ({ sign: ' ', text }));
  const midA = a.slice(start, endA);
  const midB = b.slice(start, endB);
  out.push(...diffMiddle(midA, midB));
  out.push(...a.slice(endA).map((text): DiffLine => ({ sign: ' ', text })));
  return out;
}

function diffMiddle(a: readonly string[], b: readonly string[]): DiffLine[] {
  if (a.length === 0) return b.map((text) => ({ sign: '+', text }));
  if (b.length === 0) return a.map((text) => ({ sign: '−', text }));
  if (a.length * b.length > CELL_LIMIT) {
    return [
      ...a.map((text): DiffLine => ({ sign: '−', text })),
      ...b.map((text): DiffLine => ({ sign: '+', text })),
    ];
  }
  const width = b.length + 1;
  const table = new Uint32Array((a.length + 1) * width);
  for (let i = a.length - 1; i >= 0; i -= 1) {
    for (let j = b.length - 1; j >= 0; j -= 1) {
      table[i * width + j] =
        a[i] === b[j]
          ? (table[(i + 1) * width + j + 1] ?? 0) + 1
          : Math.max(table[(i + 1) * width + j] ?? 0, table[i * width + j + 1] ?? 0);
    }
  }
  const out: DiffLine[] = [];
  let i = 0;
  let j = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) {
      out.push({ sign: ' ', text: a[i] ?? '' });
      i += 1;
      j += 1;
    } else if ((table[(i + 1) * width + j] ?? 0) >= (table[i * width + j + 1] ?? 0)) {
      out.push({ sign: '−', text: a[i] ?? '' });
      i += 1;
    } else {
      out.push({ sign: '+', text: b[j] ?? '' });
      j += 1;
    }
  }
  while (i < a.length) out.push({ sign: '−', text: a[i++] ?? '' });
  while (j < b.length) out.push({ sign: '+', text: b[j++] ?? '' });
  return out;
}

/** Lines to show: every changed line with up to `context` unchanged lines around it. */
export function withContext(lines: readonly DiffLine[], context = 2): DiffLine[] {
  const keep = new Array<boolean>(lines.length).fill(false);
  lines.forEach((line, index) => {
    if (line.sign === ' ') return;
    for (
      let k = Math.max(0, index - context);
      k <= Math.min(lines.length - 1, index + context);
      k += 1
    ) {
      keep[k] = true;
    }
  });
  return lines.filter((_, index) => keep[index] === true);
}

export function changedCount(lines: readonly DiffLine[]): number {
  return lines.filter((line) => line.sign !== ' ').length;
}
