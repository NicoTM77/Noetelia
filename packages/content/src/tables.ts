// GFM table rows (noetelia-markdown-1.md §3.6).

import type { InText } from './text.ts';
import type { TableAlign } from './types.ts';

export interface Cell {
  /** Cell text without surrounding blanks (still containing `\|` escapes). */
  text: string;
  /** Index in the normalized source of the first character of `text`. */
  start: number;
}

const DELIMITER_ROW = /^\|?[ \t]*:?-+:?[ \t]*(?:\|[ \t]*:?-+:?[ \t]*)*\|?[ \t]*$/;

/** A delimiter row needs at least one pipe (a lone `---` is a thematic break or setext underline). */
export function isDelimiterRow(text: string): boolean {
  return text.includes('|') && DELIMITER_ROW.test(text);
}

function isBlankChar(c: string | undefined): boolean {
  return c === ' ' || c === '\t';
}

/** Splits a table row at unescaped pipes; `start` is the source index of `text[0]`. */
export function splitRow(text: string, start: number): Cell[] {
  let a = 0;
  let b = text.length;
  while (a < b && isBlankChar(text[a])) a += 1;
  while (b > a && isBlankChar(text[b - 1])) b -= 1;
  const cells: Cell[] = [];
  const push = (from: number, to: number): void => {
    let x = from;
    let y = to;
    while (x < y && isBlankChar(text[x])) x += 1;
    while (y > x && isBlankChar(text[y - 1])) y -= 1;
    cells.push({ text: text.slice(x, y), start: start + x });
  };
  let i = a;
  if (text[i] === '|') i += 1;
  let cellStart = i;
  while (i < b) {
    const c = text[i];
    if (c === '\\') {
      i += 2;
      continue;
    }
    if (c === '|') {
      push(cellStart, i);
      cellStart = i + 1;
    }
    i += 1;
  }
  if (cellStart < b) push(cellStart, b);
  return cells;
}

export function parseAlign(cells: Cell[]): TableAlign[] {
  return cells.map((cell) => {
    const left = cell.text.startsWith(':');
    const right = cell.text.endsWith(':');
    if (left && right) return 'center';
    if (left) return 'left';
    return right ? 'right' : null;
  });
}

/** The inline text of a cell: `\|` becomes `|`, every other character is kept. */
export function cellText(cell: Cell): InText {
  const s = cell.text;
  const map: number[] = [];
  let out = '';
  for (let i = 0; i < s.length; i += 1) {
    const c = s[i] ?? '';
    if (c === '\\' && i + 1 < s.length) {
      const n = s[i + 1] ?? '';
      if (n === '|') {
        out += '|';
        map.push(cell.start + i + 1);
      } else {
        out += c + n;
        map.push(cell.start + i, cell.start + i + 1);
      }
      i += 1;
    } else {
      out += c;
      map.push(cell.start + i);
    }
  }
  return { text: out, map: Int32Array.from(map), origin: cell.start };
}
