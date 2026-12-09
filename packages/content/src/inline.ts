// Inline grammar (noetelia-markdown-1.md §4, §5.3): a CommonMark-style scanner that builds a
// linked node list, and a walk that applies the directive checks (§7.2) and produces the AST
// nodes (including citation anchoring, provenance-1.md §3).

import {
  BracketIndex,
  earlyChecks,
  hasLabel,
  isNameChar,
  isNameStart,
  lateChecks,
  scanDirective,
} from './directives.ts';
import type { DirSyntax, Placement } from './directives.ts';
import { bufferedReporter } from './run.ts';
import type { Reporter, Run } from './run.ts';
import {
  charAfter,
  charBefore,
  cpLength,
  decodeEscapes,
  isAsciiPunct,
  isUnicodePunct,
  isUnicodeWhitespace,
  parseCharRef,
  srcEnd,
  srcStart,
} from './text.ts';
import type { InText } from './text.ts';
import type { CitationNode, InlineNode, InternalLinkKind } from './types.ts';
import { checkDestination } from './urls.ts';

/** Container depth limit (§2.5); also bounds inline nesting (see README of this package). */
export const MAX_NESTING = 16;
const MAX_MATH_LENGTH = 4096;

// ---------------------------------------------------------------- scanner nodes

type Kind =
  | 'root'
  | 'text'
  | 'soft'
  | 'hard'
  | 'code'
  | 'math'
  | 'emph'
  | 'strong'
  | 'link'
  | 'ilink'
  | 'dir';

class INode {
  kind: Kind;
  value = '';
  prev: INode | null = null;
  next: INode | null = null;
  parent: INode | null = null;
  first: INode | null = null;
  last: INode | null = null;
  /** Source range of the first token of a nesting construct (for `limit_exceeded`). */
  start = 0;
  end = 0;
  url = '';
  ilink: { kind: InternalLinkKind; id: string } | null = null;
  dir: DirSyntax | null = null;
  bad = false;

  constructor(kind: Kind, value = '') {
    this.kind = kind;
    this.value = value;
  }

  appendChild(child: INode): void {
    child.unlink();
    child.parent = this;
    if (this.last !== null) {
      this.last.next = child;
      child.prev = this.last;
    } else {
      this.first = child;
    }
    this.last = child;
  }

  insertAfter(sibling: INode): void {
    sibling.unlink();
    sibling.next = this.next;
    if (sibling.next !== null) sibling.next.prev = sibling;
    sibling.prev = this;
    this.next = sibling;
    sibling.parent = this.parent;
    if (sibling.next === null && this.parent !== null) this.parent.last = sibling;
  }

  unlink(): void {
    if (this.prev !== null) this.prev.next = this.next;
    else if (this.parent !== null) this.parent.first = this.next;
    if (this.next !== null) this.next.prev = this.prev;
    else if (this.parent !== null) this.parent.last = this.prev;
    this.parent = null;
    this.next = null;
    this.prev = null;
  }
}

interface Delim {
  cc: number;
  numdelims: number;
  origdelims: number;
  node: INode;
  prev: Delim | null;
  next: Delim | null;
  canOpen: boolean;
  canClose: boolean;
}

interface Bracket {
  node: INode;
  prev: Bracket | null;
  prevDelim: Delim | null;
  /** Source index of `[` (or `!` of an image opener). */
  start: number;
  image: boolean;
  /** Creation order; a non-image opener is inactive once `seq <= Scanner.inactiveUpTo`. */
  seq: number;
  errMark: number;
}

export interface Budget {
  n: number;
}

interface Env {
  run: Run;
  rep: Reporter;
  /** Work allowance for link destination scans (bounds hostile `[a](((((` inputs). */
  budget: Budget;
}

// ---------------------------------------------------------------- destination and title scanning

interface Destination {
  /** Content range (without `<>`). */
  start: number;
  end: number;
  /** Index after the destination (after `>` for the bracketed form). */
  next: number;
}

export function scanDestination(s: string, pos: number, budget: Budget): Destination | null {
  if (s.charCodeAt(pos) === 60) {
    let j = pos + 1;
    for (;;) {
      budget.n -= 1;
      if (budget.n < 0 || j >= s.length) return null;
      const c = s.charCodeAt(j);
      if (c === 10 || c === 60) return null;
      if (c === 62) return { start: pos + 1, end: j, next: j + 1 };
      j += c === 92 && j + 1 < s.length ? 2 : 1;
    }
  }
  let depth = 0;
  let j = pos;
  while (j < s.length) {
    budget.n -= 1;
    if (budget.n < 0) return null;
    const c = s.charCodeAt(j);
    if (c === 92 && isAsciiPunct(s.charAt(j + 1))) {
      j += 2;
    } else if (c === 40) {
      depth += 1;
      if (depth > 32) return null;
      j += 1;
    } else if (c === 41) {
      if (depth < 1) break;
      depth -= 1;
      j += 1;
    } else if (c <= 32) {
      break;
    } else {
      j += 1;
    }
  }
  if (depth !== 0) return null;
  if (j === pos && s.charCodeAt(pos) !== 41) return null;
  return { start: pos, end: j, next: j };
}

/** End index (after the closing delimiter) of a link title starting at `pos`, or null. */
export function scanTitle(s: string, pos: number, budget: Budget): number | null {
  const open = s.charAt(pos);
  const close = open === '"' ? '"' : open === "'" ? "'" : open === '(' ? ')' : '';
  if (close === '') return null;
  let j = pos + 1;
  while (j < s.length) {
    budget.n -= 1;
    if (budget.n < 0) return null;
    const c = s.charAt(j);
    if (c === '\\' && isAsciiPunct(s.charAt(j + 1))) j += 2;
    else if (c === close) return j + 1;
    else if (open === '(' && c === '(') return null;
    else j += 1;
  }
  return null;
}

export function skipSpnl(s: string, pos: number): number {
  let i = pos;
  while (s.charCodeAt(i) === 32 || s.charCodeAt(i) === 9) i += 1;
  if (s.charCodeAt(i) === 10) {
    i += 1;
    while (s.charCodeAt(i) === 32 || s.charCodeAt(i) === 9) i += 1;
  }
  return i;
}

// ---------------------------------------------------------------- scanner

// eslint-disable-next-line no-control-regex -- CommonMark: no ASCII control characters or space
const AUTOLINK_URI = /<([A-Za-z][A-Za-z0-9.+-]{1,31}:[^<>\u0000-\u0020]*)>/y;
const AUTOLINK_EMAIL =
  /<([a-zA-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?(?:\.[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)*)>/y;

function isSpecial(c: number): boolean {
  return (
    c === 10 ||
    c === 96 ||
    c === 92 ||
    c === 42 ||
    c === 95 ||
    c === 91 ||
    c === 93 ||
    c === 33 ||
    c === 60 ||
    c === 38 ||
    c === 36 ||
    c === 58
  );
}

class Scanner {
  private pos = 0;
  private readonly root = new INode('root');
  private delims: Delim | null = null;
  private brackets: Bracket | null = null;
  private bracketSeq = 0;
  /**
   * Links may not contain links (§4.5): finishing a link deactivates every enclosing `[`
   * opener. A watermark on the openers' creation order does that in O(1) (a loop over the
   * bracket stack would be quadratic on hostile input).
   */
  private inactiveUpTo = 0;
  private delimHead: Delim | null = null;
  private backticks: Map<number, number[]> | null = null;
  private readonly backtickPtr = new Map<number, number>();
  private mathDeadUntil = -1;
  private lineEnd = -1;
  private bracketIndex: BracketIndex | null = null;
  private readonly t: InText;
  private readonly s: string;
  private readonly env: Env;
  private readonly depth: number;

  constructor(t: InText, env: Env, depth: number) {
    this.t = t;
    this.s = t.text;
    this.env = env;
    this.depth = depth;
  }

  parse(): INode {
    while (this.pos < this.s.length) this.step();
    this.processEmphasis(null);
    return this.root;
  }

  private text(value: string, start = -1): INode {
    const n = new INode('text', value);
    n.start = start >= 0 ? start : srcStart(this.t, Math.max(0, this.pos - value.length));
    this.root.appendChild(n);
    return n;
  }

  private step(): void {
    const s = this.s;
    const c = s.charCodeAt(this.pos);
    switch (c) {
      case 10:
        this.newline();
        return;
      case 92:
        this.backslash();
        return;
      case 96:
        this.backtick();
        return;
      case 42:
      case 95:
        this.delimiter(c);
        return;
      case 91: {
        this.pos += 1;
        const n = this.text('[', srcStart(this.t, this.pos - 1));
        this.pushBracket(n, false, n.start);
        return;
      }
      case 33:
        if (s.charCodeAt(this.pos + 1) === 91) {
          const start = srcStart(this.t, this.pos);
          this.pos += 2;
          const n = this.text('![', start);
          this.pushBracket(n, true, start);
        } else {
          this.pos += 1;
          this.text('!', srcStart(this.t, this.pos - 1));
        }
        return;
      case 93:
        this.closeBracket();
        return;
      case 60:
        this.lessThan();
        return;
      case 38:
        this.entity();
        return;
      case 36:
        this.dollar();
        return;
      case 58:
        this.colon();
        return;
      default: {
        const start = this.pos;
        this.pos += 1;
        while (this.pos < s.length && !isSpecial(s.charCodeAt(this.pos))) this.pos += 1;
        this.text(s.slice(start, this.pos), srcStart(this.t, start));
      }
    }
  }

  // ------------------------------------------------------------ simple constructs

  private newline(): void {
    const last = this.root.last;
    let hard = false;
    if (last !== null && last.kind === 'text' && last.value.endsWith(' ')) {
      hard = last.value.endsWith('  ');
      last.value = last.value.replace(/ +$/, '');
    }
    this.root.appendChild(new INode(hard ? 'hard' : 'soft'));
    this.pos += 1;
    while (this.s.charCodeAt(this.pos) === 32) this.pos += 1;
  }

  private backslash(): void {
    const s = this.s;
    const next = s.charAt(this.pos + 1);
    if (next === '\n') {
      this.pos += 2;
      this.root.appendChild(new INode('hard'));
      while (s.charCodeAt(this.pos) === 32) this.pos += 1;
    } else if (isAsciiPunct(next)) {
      this.text(next, srcStart(this.t, this.pos));
      this.pos += 2;
    } else {
      this.pos += 1;
      this.text('\\', srcStart(this.t, this.pos - 1));
    }
  }

  private entity(): void {
    const ref = parseCharRef(this.s, this.pos);
    if (ref === null) {
      this.pos += 1;
      this.text('&', srcStart(this.t, this.pos - 1));
      return;
    }
    if (ref.forbidden) {
      this.env.rep.add(
        'invalid_character',
        srcStart(this.t, this.pos),
        srcEnd(this.t, this.pos + ref.length),
      );
    }
    this.text(ref.value, srcStart(this.t, this.pos));
    this.pos += ref.length;
  }

  private backtickIndex(): Map<number, number[]> {
    if (this.backticks === null) {
      const map = new Map<number, number[]>();
      const s = this.s;
      let i = 0;
      while (i < s.length) {
        if (s.charCodeAt(i) === 96) {
          const start = i;
          while (s.charCodeAt(i) === 96) i += 1;
          const list = map.get(i - start);
          if (list === undefined) map.set(i - start, [start]);
          else list.push(start);
        } else {
          i += 1;
        }
      }
      this.backticks = map;
    }
    return this.backticks;
  }

  private backtick(): void {
    const s = this.s;
    const start = this.pos;
    while (s.charCodeAt(this.pos) === 96) this.pos += 1;
    const len = this.pos - start;
    const list = this.backtickIndex().get(len);
    let ptr = this.backtickPtr.get(len) ?? 0;
    while (list !== undefined && ptr < list.length && (list[ptr] ?? 0) < this.pos) ptr += 1;
    this.backtickPtr.set(len, ptr);
    const close = list?.[ptr];
    if (close === undefined) {
      this.text(s.slice(start, this.pos), srcStart(this.t, start));
      return;
    }
    let content = s.slice(this.pos, close).replace(/\n/g, ' ');
    if (
      content.length > 0 &&
      content.startsWith(' ') &&
      content.endsWith(' ') &&
      content.trim() !== ''
    ) {
      content = content.slice(1, -1);
    }
    const node = new INode('code', content);
    this.root.appendChild(node);
    this.pos = close + len;
  }

  private dollar(): void {
    const s = this.s;
    const start = this.pos;
    if (s.charCodeAt(start + 1) === 36) {
      let j = start;
      while (s.charCodeAt(j) === 36) j += 1;
      this.pos = j;
      this.text(s.slice(start, j), srcStart(this.t, start));
      return;
    }
    const next = charAfter(s, start + 1);
    if (start >= this.lineEnd) {
      const e = s.indexOf('\n', start);
      this.lineEnd = e < 0 ? s.length : e;
    }
    const lineEnd = this.lineEnd;
    if (start + 1 >= lineEnd || isUnicodeWhitespace(next) || start < this.mathDeadUntil) {
      this.pos += 1;
      this.text('$', srcStart(this.t, start));
      return;
    }
    let close = -1;
    for (let j = start + 2; j < lineEnd; j += 1) {
      if (s.charCodeAt(j) !== 36) continue;
      let backslashes = 0;
      while (s.charCodeAt(j - 1 - backslashes) === 92) backslashes += 1;
      if (backslashes % 2 === 1) continue;
      if (isUnicodeWhitespace(charBefore(s, j))) continue;
      const after = s.charCodeAt(j + 1);
      if ((after >= 48 && after <= 57) || after === 36) continue;
      close = j;
      break;
    }
    if (close < 0) {
      this.mathDeadUntil = lineEnd;
      this.pos += 1;
      this.text('$', srcStart(this.t, start));
      return;
    }
    const tex = s.slice(start + 1, close);
    if (cpLength(tex) > MAX_MATH_LENGTH) {
      this.env.rep.add('limit_exceeded', srcStart(this.t, start), srcEnd(this.t, close + 1), {
        limit: 'math_length',
        max: MAX_MATH_LENGTH,
      });
    }
    this.root.appendChild(new INode('math', tex));
    this.pos = close + 1;
  }

  // ------------------------------------------------------------ autolinks and raw HTML

  private lessThan(): void {
    const s = this.s;
    const start = this.pos;
    AUTOLINK_URI.lastIndex = start;
    AUTOLINK_EMAIL.lastIndex = start;
    const uri = AUTOLINK_URI.exec(s);
    const email = uri === null ? AUTOLINK_EMAIL.exec(s) : null;
    const inner = uri?.[1] ?? email?.[1];
    if (inner !== undefined) {
      const destStart = start + 1;
      const destEnd = destStart + inner.length;
      const link = new INode('link');
      link.start = srcStart(this.t, start);
      link.end = link.start + 1;
      // CommonMark autolinks neither unescape nor decode references
      const target = email === null ? inner : `mailto:${inner}`;
      this.finishLink(link, target, srcStart(this.t, destStart), srcEnd(this.t, destEnd));
      const text = new INode('text', inner);
      text.start = srcStart(this.t, destStart);
      link.appendChild(text);
      this.root.appendChild(link);
      // links may not contain links (§4.5): an autolink deactivates the enclosing `[` openers,
      // exactly as a finished inline link does (CommonMark's inner-most-link rule)
      this.inactiveUpTo = this.bracketSeq;
      this.pos = destEnd + 1;
      return;
    }
    const next = s.charAt(start + 1);
    if (/^[A-Za-z/!?]$/.test(next)) {
      this.env.rep.add('raw_html', srcStart(this.t, start), srcStart(this.t, start) + 1);
    }
    this.pos += 1;
    this.text('<', srcStart(this.t, start));
  }

  /** Judges a decoded destination and configures `link` (§4.5); reports the first failure. */
  private finishLink(link: INode, decoded: string, errStart: number, errEnd: number): void {
    const check = checkDestination(decoded);
    if (check.type === 'link') {
      link.url = check.url;
      return;
    }
    if (check.type === 'internal') {
      link.kind = 'ilink';
      link.ilink = { kind: check.kind, id: check.id };
      this.env.run.refs.push({
        t: 'link',
        kind: check.kind,
        id: check.id,
        start: errStart,
        end: errEnd,
      });
      return;
    }
    link.bad = true;
    this.env.rep.add(check.code, errStart, errEnd, check.details);
  }

  // ------------------------------------------------------------ emphasis

  private delimiter(cc: number): void {
    const s = this.s;
    const start = this.pos;
    let j = start;
    while (s.charCodeAt(j) === cc) j += 1;
    const num = j - start;
    const before = charBefore(s, start);
    const after = charAfter(s, j);
    const afterWs = isUnicodeWhitespace(after);
    const afterPunct = isUnicodePunct(after);
    const beforeWs = isUnicodeWhitespace(before);
    const beforePunct = isUnicodePunct(before);
    const left = !afterWs && (!afterPunct || beforeWs || beforePunct);
    const right = !beforeWs && (!beforePunct || afterWs || afterPunct);
    const canOpen = cc === 95 ? left && (!right || beforePunct) : left;
    const canClose = cc === 95 ? right && (!left || afterPunct) : right;
    this.pos = j;
    const node = this.text(s.slice(start, j), srcStart(this.t, start));
    if (canOpen || canClose) {
      const d: Delim = {
        cc,
        numdelims: num,
        origdelims: num,
        node,
        prev: this.delims,
        next: null,
        canOpen,
        canClose,
      };
      if (this.delims !== null) this.delims.next = d;
      else this.delimHead = d;
      this.delims = d;
    }
  }

  private removeDelimiter(d: Delim): void {
    if (d.prev !== null) d.prev.next = d.next;
    else this.delimHead = d.next;
    if (d.next === null) this.delims = d.prev;
    else d.next.prev = d.prev;
  }

  private processEmphasis(stackBottom: Delim | null): void {
    const bottoms = new Map<string, Delim | null>();
    // the first delimiter above `stackBottom` (a walk down from the top would be O(stack))
    let closer = stackBottom === null ? this.delimHead : stackBottom.next;
    while (closer !== null) {
      if (!closer.canClose) {
        closer = closer.next;
        continue;
      }
      const key = `${String(closer.cc)}:${closer.canOpen ? '1' : '0'}:${String(closer.origdelims % 3)}`;
      const limit = bottoms.has(key) ? (bottoms.get(key) ?? null) : stackBottom;
      let opener = closer.prev;
      let found = false;
      while (opener !== null && opener !== stackBottom && opener !== limit) {
        const odd =
          (closer.canOpen || opener.canClose) &&
          closer.origdelims % 3 !== 0 &&
          (opener.origdelims + closer.origdelims) % 3 === 0;
        if (opener.cc === closer.cc && opener.canOpen && !odd) {
          found = true;
          break;
        }
        opener = opener.prev;
      }
      const oldCloser: Delim = closer;
      if (!found || opener === null) {
        closer = closer.next;
        bottoms.set(key, oldCloser.prev);
        if (!oldCloser.canOpen) this.removeDelimiter(oldCloser);
        continue;
      }
      const use = closer.numdelims >= 2 && opener.numdelims >= 2 ? 2 : 1;
      const openerNode = opener.node;
      const closerNode = closer.node;
      opener.numdelims -= use;
      closer.numdelims -= use;
      openerNode.value = openerNode.value.slice(0, openerNode.value.length - use);
      closerNode.value = closerNode.value.slice(0, closerNode.value.length - use);
      const emph = new INode(use === 1 ? 'emph' : 'strong');
      emph.start = openerNode.start + openerNode.value.length;
      emph.end = emph.start + use;
      let tmp = openerNode.next;
      while (tmp !== null && tmp !== closerNode) {
        const next = tmp.next;
        emph.appendChild(tmp);
        tmp = next;
      }
      openerNode.insertAfter(emph);
      if (opener.next !== closer) {
        opener.next = closer;
        closer.prev = opener;
      }
      if (opener.numdelims === 0) {
        openerNode.unlink();
        this.removeDelimiter(opener);
      }
      if (closer.numdelims === 0) {
        closerNode.unlink();
        const after = closer.next;
        this.removeDelimiter(closer);
        closer = after;
      }
    }
    while (this.delims !== null && this.delims !== stackBottom) this.removeDelimiter(this.delims);
  }

  // ------------------------------------------------------------ links

  private pushBracket(node: INode, image: boolean, start: number): void {
    this.bracketSeq += 1;
    this.brackets = {
      node,
      prev: this.brackets,
      prevDelim: this.delims,
      start,
      image,
      seq: this.bracketSeq,
      errMark: this.env.rep.mark,
    };
  }

  private closeBracket(): void {
    const s = this.s;
    const startPos = this.pos;
    this.pos += 1;
    const opener = this.brackets;
    const literal = (): void => {
      this.text(']', srcStart(this.t, startPos));
    };
    if (opener === null) {
      literal();
      return;
    }
    if (!opener.image && opener.seq <= this.inactiveUpTo) {
      this.brackets = opener.prev;
      literal();
      return;
    }
    // inline link tail: ( destination [title] )
    let tail: { dest: Destination; titled: boolean; end: number } | null = null;
    if (s.charCodeAt(startPos + 1) === 40) {
      let i = skipSpnl(s, startPos + 2);
      const dest = scanDestination(s, i, this.env.budget);
      if (dest !== null) {
        i = dest.next;
        const beforeTitle = i;
        i = skipSpnl(s, i);
        let titled = false;
        if (i > beforeTitle) {
          const titleEnd = scanTitle(s, i, this.env.budget);
          if (titleEnd !== null) {
            titled = true;
            i = titleEnd;
          }
        }
        i = skipSpnl(s, i);
        if (s.charCodeAt(i) === 41) tail = { dest, titled, end: i + 1 };
      }
    }
    if (tail === null) {
      this.brackets = opener.prev;
      literal();
      return;
    }
    const endSrc = srcEnd(this.t, tail.end);
    this.pos = tail.end;
    if (opener.image) {
      this.env.rep.truncate(opener.errMark);
      this.env.rep.add('markdown_image_not_allowed', opener.start, endSrc);
      this.processEmphasis(opener.prevDelim);
      this.brackets = opener.prev;
      let n: INode | null = opener.node;
      while (n !== null) {
        const next: INode | null = n.next;
        n.unlink();
        n = next;
      }
      return;
    }
    const link = new INode('link');
    link.start = opener.start;
    link.end = opener.start + 1;
    let tmp = opener.node.next;
    while (tmp !== null) {
      const next = tmp.next;
      link.appendChild(tmp);
      tmp = next;
    }
    this.processEmphasis(opener.prevDelim);
    this.brackets = opener.prev;
    opener.node.unlink();
    this.root.appendChild(link);
    if (tail.titled) {
      link.bad = true;
      this.env.rep.add('link_title_not_allowed', opener.start, endSrc);
    } else {
      const decoded = decodeEscapes(this.t, tail.dest.start, tail.dest.end, (code, a, b) => {
        this.env.rep.add(code, a, b);
      });
      const errStart = srcStart(this.t, tail.dest.start);
      const errEnd = tail.dest.end > tail.dest.start ? srcEnd(this.t, tail.dest.end) : errStart;
      this.finishLink(link, decoded, errStart, errEnd);
    }
    this.inactiveUpTo = this.bracketSeq;
  }

  // ------------------------------------------------------------ text directives

  private colon(): void {
    const s = this.s;
    const start = this.pos;
    if (s.charCodeAt(start + 1) === 58) {
      let j = start;
      while (s.charCodeAt(j) === 58) j += 1;
      this.pos = j;
      this.text(s.slice(start, j), srcStart(this.t, start));
      return;
    }
    // a colon adjacent to another colon (also an escaped one) is text; so is a colon that is not
    // followed by a name immediately followed by `[` or `{` (§5.1)
    let isDirective = false;
    if (!(start > 0 && s.charCodeAt(start - 1) === 58) && isNameStart(s.charCodeAt(start + 1))) {
      let j = start + 2;
      while (isNameChar(s.charCodeAt(j))) j += 1;
      const open = s.charCodeAt(j);
      isDirective = open === 91 || open === 123;
    }
    if (!isDirective) {
      this.pos += 1;
      this.text(':', srcStart(this.t, start));
      return;
    }
    this.bracketIndex ??= new BracketIndex(s);
    const scan = scanDirective(this.t, start, 'text', 1, this.bracketIndex);
    if (!scan.ok) {
      this.env.rep.add('malformed_directive', scan.headStart, scan.headEnd, {
        reason: scan.reason,
      });
      if (scan.label !== null && this.depth < MAX_NESTING) {
        const node = new INode('dir');
        node.bad = true;
        this.adopt(node, new Scanner(scan.label, this.env, this.depth + 1).parse());
        this.root.appendChild(node);
      }
      this.pos = scan.end;
      return;
    }
    if (this.depth >= MAX_NESTING) {
      this.env.rep.add('limit_exceeded', scan.d.headStart, scan.d.headEnd, {
        limit: 'nesting_depth',
        max: MAX_NESTING,
      });
      this.pos = scan.end;
      return;
    }
    const node = new INode('dir');
    node.dir = scan.d;
    if (scan.d.label !== null) {
      this.adopt(node, new Scanner(scan.d.label, this.env, this.depth + 1).parse());
    }
    this.root.appendChild(node);
    this.pos = scan.end;
  }

  private adopt(node: INode, labelRoot: INode): void {
    let n = labelRoot.first;
    while (n !== null) {
      const next = n.next;
      node.appendChild(n);
      n = next;
    }
  }
}

// ---------------------------------------------------------------- walk: checks and AST

export interface WalkCtx {
  inLink: boolean;
  plain: boolean;
  inCiteLabel: boolean;
  /** Id of the enclosing claim (possibly invalid), or null outside claims. */
  claim: string | null;
}

class Sink {
  readonly nodes: InlineNode[] = [];
  lastCite = -1;
  private boundary = false;

  markBoundary(): void {
    this.boundary = true;
  }

  text(value: string): void {
    if (value === '') return;
    const last = this.nodes[this.nodes.length - 1];
    if (!this.boundary && last?.type === 'text') last.value += value;
    else this.nodes.push({ type: 'text', value });
    this.boundary = false;
  }

  push(node: InlineNode): void {
    this.boundary = false;
    if (node.type === 'citation') this.lastCite = this.nodes.length;
    this.nodes.push(node);
  }
}

function isBlank(node: InlineNode): boolean {
  return (
    node.type === 'softbreak' ||
    node.type === 'hardbreak' ||
    (node.type === 'text' && node.value.trim() === '')
  );
}

function depthError(env: Env, start: number, end: number): void {
  env.rep.add('limit_exceeded', start, end, { limit: 'nesting_depth', max: MAX_NESTING });
}

function walk(first: INode | null, ctx: WalkCtx, out: Sink, env: Env, depth: number): void {
  for (let n = first; n !== null; n = n.next) {
    switch (n.kind) {
      case 'text':
        out.text(n.value);
        break;
      case 'soft':
        out.push({ type: 'softbreak' });
        break;
      case 'hard':
        out.push({ type: 'hardbreak' });
        break;
      case 'code':
        out.push({ type: 'code', value: n.value });
        break;
      case 'math':
        out.push({ type: 'math_inline', tex: n.value });
        break;
      case 'emph':
      case 'strong': {
        if (depth >= MAX_NESTING) {
          depthError(env, n.start, n.end);
          break;
        }
        const child = new Sink();
        walk(n.first, ctx, child, env, depth + 1);
        // the AST has no empty inline containers (ast.schema.json: children minItems 1)
        if (child.nodes.length > 0) {
          out.push({ type: n.kind === 'emph' ? 'emphasis' : 'strong', children: child.nodes });
        }
        break;
      }
      case 'link':
      case 'ilink': {
        if (depth >= MAX_NESTING) {
          depthError(env, n.start, n.end);
          break;
        }
        const child = new Sink();
        walk(n.first, { ...ctx, inLink: true }, child, env, depth + 1);
        if (child.nodes.length === 0) {
          // a link without text has nothing to show: it is dropped (see README, "empty nodes")
        } else if (n.kind === 'ilink' && n.ilink !== null) {
          out.push({ type: 'internal_link', target: n.ilink, children: child.nodes });
        } else {
          out.push({ type: 'link', url: n.url, children: child.nodes });
        }
        break;
      }
      case 'dir':
        walkDirective(n, ctx, out, env, depth);
        break;
      case 'root':
        break;
    }
  }
}

function walkDirective(n: INode, ctx: WalkCtx, out: Sink, env: Env, depth: number): void {
  const d = n.dir;
  if (d === null) {
    // malformed directive whose label was closed before the failure: examined, nothing else
    walk(n.first, { ...ctx, plain: true }, new Sink(), env, depth + 1);
    return;
  }
  if (depth >= MAX_NESTING) {
    depthError(env, d.headStart, d.headEnd);
    return;
  }
  const place: Placement = {
    profile: env.run.profile,
    inClaim: ctx.claim !== null,
    inLink: ctx.inLink,
    plain: ctx.plain,
    inCiteLabel: ctx.inCiteLabel,
  };
  const name = earlyChecks(d, env.rep, place);
  const idAttr = d.attrs.find((a) => a.key === 'id')?.value ?? '';
  const labelCtx: WalkCtx =
    d.name === 'claim'
      ? { ...ctx, claim: idAttr }
      : d.name === 'cite'
        ? { ...ctx, inCiteLabel: true }
        : { ...ctx, plain: true };
  const wrapped = name === 'cite' && hasLabel(d);
  const startIndex = out.nodes.length;
  const labelOut = wrapped ? out : new Sink();
  if (wrapped) out.markBoundary();
  walk(n.first, labelCtx, labelOut, env, depth + 1);
  if (name === null) return;
  const data = lateChecks(d, name, env.rep, env.run);
  if (data === null) return;
  if (data.name === 'claim') {
    if (labelOut.nodes.length === 0) {
      // the label has characters but no content (e.g. only a link without text)
      env.rep.add('missing_label', d.openStart, d.openEnd, { directive: 'claim' });
      return;
    }
    out.push({ type: 'claim_span', id: data.id, children: labelOut.nodes });
    return;
  }
  if (data.name !== 'cite') return;
  const k = out.nodes.length;
  let anchor: { start: number; end: number };
  if (wrapped && k > startIndex) {
    anchor = { start: startIndex, end: k };
  } else {
    const p = out.lastCite;
    let content = false;
    for (let i = p + 1; i < k && !content; i += 1) {
      const node = out.nodes[i];
      if (node !== undefined && !isBlank(node)) content = true;
    }
    const prev = p >= 0 ? out.nodes[p] : undefined;
    if (content) {
      anchor = { start: p + 1, end: k };
    } else if (prev?.type === 'citation') {
      anchor = { ...prev.anchor };
    } else {
      env.rep.add('citation_missing_anchor', d.headStart, d.headEnd);
      return;
    }
  }
  const citation: CitationNode = {
    type: 'citation',
    id: data.id,
    kind: data.kind,
    stance: data.stance,
    sources: data.sources,
    passage: data.passage,
    note: data.note,
    target: ctx.claim === null ? { type: 'section' } : { type: 'claim', id: ctx.claim },
    anchor,
  };
  out.push(citation);
}

// ---------------------------------------------------------------- entry points

export interface InlineOptions {
  /** Id of the enclosing claim container, or null. */
  claim: string | null;
  /** Plain label content: no directives allowed (captions, titles, summaries). */
  plain: boolean;
}

/** Parses inline content, reports its errors to the run's sink and returns the AST nodes. */
export function parseInlines(
  t: InText,
  run: Run,
  suppressed: boolean,
  options: InlineOptions,
): InlineNode[] {
  const rep = bufferedReporter(run, suppressed);
  const env: Env = { run, rep, budget: { n: 4 * t.text.length + 4096 } };
  const root = new Scanner(t, env, 0).parse();
  const out = new Sink();
  walk(
    root.first,
    { inLink: false, plain: options.plain, inCiteLabel: false, claim: options.claim },
    out,
    env,
    0,
  );
  rep.flush();
  return out.nodes;
}
