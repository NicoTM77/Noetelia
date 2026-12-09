// Block grammar (noetelia-markdown-1.md §3, §5.1 block forms): a line-by-line CommonMark-style
// container parser (after commonmark.js) extended with display math, tables and directives.

import { BracketIndex, earlyChecks, isNameStart, lateChecks, scanDirective } from './directives.ts';
import type { DirData, DirSyntax, Placement } from './directives.ts';
import { MAX_NESTING, parseInlines, scanDestination, scanTitle, skipSpnl } from './inline.ts';
import type { Budget } from './inline.ts';
import { directReporter } from './run.ts';
import type { Run } from './run.ts';
import { cellText, isDelimiterRow, parseAlign, splitRow } from './tables.ts';
import type { Cell } from './tables.ts';
import { cpLength, identityText, isSpaceOrTab, sliceText, srcEnd, srcStart } from './text.ts';
import type { InText } from './text.ts';
import type {
  BlockNode,
  CitationBlockNode,
  ErrorCode,
  ErrorDetails,
  InlineNode,
  ListItemNode,
  Profile,
  TableRowNode,
} from './types.ts';

const MAX_TABLE_COLUMNS = 32;
const MAX_MATH_LENGTH = 4096;

type BType =
  | 'document'
  | 'blockquote'
  | 'list'
  | 'item'
  | 'paragraph'
  | 'code'
  | 'math'
  | 'table'
  | 'dir'
  | 'leaf'
  | 'hr'
  | 'skip';

interface Line {
  text: string;
  /** Source index of `text[0]`. */
  start: number;
}

class Block {
  type: BType;
  parent: Block | null;
  children: Block[] = [];
  open = true;
  lastLineBlank = false;
  lastLineChecked = false;
  /** Errors are suppressed and nodes ignored inside a skipped construct (§7.2 recovery). */
  skipped: boolean;
  /** Container nesting depth (blockquote, list item, directive container). */
  depth: number;
  startLine = 0;
  lines: Line[] = [];
  // list and item
  ordered = false;
  listStart: number | null = null;
  bulletChar = '';
  delimiter = '';
  tight = true;
  markerOffset = 0;
  padding = 0;
  // fenced code and math
  fenceChar = '';
  fenceLength = 0;
  fenceOffset = 0;
  openStart = 0;
  openEnd = 0;
  closeEnd = 0;
  closed = false;
  infoBad = false;
  lang: string | null = null;
  single = false;
  // directives
  colons = 0;
  headStart = 0;
  headEnd = 0;
  dir: DirSyntax | null = null;
  data: DirData | null = null;
  label: InlineNode[] = [];
  hadError = false;
  /** Summary profile: this paragraph holds the "first paragraph" slot (§7.2). */
  claimedFirst = false;
  /**
   * Summary profile: a non-first top-level paragraph whose violation is decided once its type
   * is final (it may still become a table, a setext heading or definitions). The block is
   * `skipped` meanwhile, so nothing inside it is reported.
   */
  pendingProfile: [number, number] | null = null;
  /** Source index of the first character of the line that opened the block. */
  start = 0;
  // finished leaf node
  node: BlockNode | null = null;

  constructor(type: BType, parent: Block | null) {
    this.type = type;
    this.parent = parent;
    this.skipped = parent?.skipped ?? false;
    this.depth = parent?.depth ?? 0;
  }
}

function canContain(parent: BType, child: BType): boolean {
  switch (parent) {
    case 'document':
    case 'blockquote':
    case 'item':
    case 'dir':
      return child !== 'item';
    case 'list':
      return child === 'item';
    default:
      return false;
  }
}

function acceptsLines(t: BType): boolean {
  return t === 'paragraph' || t === 'code' || t === 'math' || t === 'table';
}

function endsWithBlankLine(start: Block): boolean {
  let b: Block | null = start;
  while (b !== null) {
    if (b.lastLineBlank) return true;
    if (!b.lastLineChecked && (b.type === 'list' || b.type === 'item')) {
      b.lastLineChecked = true;
      b = b.children[b.children.length - 1] ?? null;
    } else {
      b.lastLineChecked = true;
      break;
    }
  }
  return false;
}

const THEMATIC = /^(?:\*[ \t]*){3,}$|^(?:_[ \t]*){3,}$|^(?:-[ \t]*){3,}$/;
const SETEXT = /^(?:=+|-+)[ \t]*$/;
const LANG = /^[a-z0-9][a-z0-9_+#.-]{0,31}$/;
const SPECIAL_STARTS = '>#`~$:=-+*_|0123456789';

function isSpecialStart(c: string): boolean {
  return c !== '' && SPECIAL_STARTS.includes(c);
}

/** Id of the nearest enclosing claim container (possibly invalid), or null. */
function claimOf(b: Block | null): string | null {
  for (let p = b; p !== null; p = p.parent) {
    if (p.type === 'dir' && p.dir?.name === 'claim') {
      return p.dir.attrs.find((a) => a.key === 'id')?.value ?? '';
    }
  }
  return null;
}

// ---------------------------------------------------------------- reference definitions

/** A link reference definition at `pos`: end index after its line end, and the line end itself. */
function refDefEnd(s: string, pos: number, budget: Budget): { end: number; last: number } | null {
  if (s.charCodeAt(pos) !== 91) return null;
  let j = pos + 1;
  let nonBlank = false;
  for (;;) {
    if (j >= s.length || j - pos > 1000) return null;
    const c = s.charCodeAt(j);
    if (c === 91) return null;
    if (c === 93) break;
    if (c === 92) j += 1;
    else if (c !== 32 && c !== 9 && c !== 10) nonBlank = true;
    j += 1;
  }
  if (!nonBlank || s.charCodeAt(j + 1) !== 58) return null;
  let i = skipSpnl(s, j + 2);
  const dest = scanDestination(s, i, budget);
  if (dest === null || (dest.end === dest.start && s.charCodeAt(i) !== 60)) return null;
  i = dest.next;
  const beforeTitle = i;
  let title = false;
  i = skipSpnl(s, i);
  if (i > beforeTitle) {
    const te = scanTitle(s, i, budget);
    if (te !== null) {
      title = true;
      i = te;
    }
  }
  const lineEndAt = (from: number): number => {
    let k = from;
    while (s.charCodeAt(k) === 32 || s.charCodeAt(k) === 9) k += 1;
    return k >= s.length || s.charCodeAt(k) === 10 ? k : -1;
  };
  // without a title the definition ends with the destination's line (CommonMark §4.7)
  let at = title ? lineEndAt(i) : lineEndAt(beforeTitle);
  if (at < 0) {
    if (!title) return null;
    at = lineEndAt(beforeTitle);
    if (at < 0) return null;
  }
  return { end: Math.min(at + 1, s.length), last: at };
}

// ---------------------------------------------------------------- parser

export class BlockParser {
  private readonly src: string;
  private readonly run: Run;
  private readonly profile: Profile;
  private readonly doc: Block;
  private tip: Block;
  private oldtip: Block;
  private lastMatched: Block;
  private allClosed = true;
  private line = '';
  private lineStart = 0;
  private lineNumber = 0;
  private offset = 0;
  private column = 0;
  private nextNonspace = 0;
  private nextNonspaceColumn = 0;
  private indent = 0;
  private indented = false;
  private blank = false;
  private partiallyConsumedTab = false;
  private firstParagraphSeen = false;

  constructor(src: string, run: Run) {
    this.src = src;
    this.run = run;
    this.profile = run.profile;
    this.doc = new Block('document', null);
    this.tip = this.doc;
    this.oldtip = this.doc;
    this.lastMatched = this.doc;
  }

  parse(): BlockNode[] {
    const src = this.src;
    let pos = 0;
    while (pos < src.length) {
      let end = src.indexOf('\n', pos);
      if (end < 0) end = src.length;
      this.lineNumber += 1;
      this.lineStart = pos;
      this.line = src.slice(pos, end);
      this.incorporateLine();
      pos = end + 1;
    }
    while (this.tip !== this.doc) this.finalize(this.tip);
    return this.build(this.doc, null);
  }

  // ------------------------------------------------------------ line helpers

  private report(
    skipped: boolean,
    code: ErrorCode,
    start: number,
    end: number,
    details?: ErrorDetails,
  ): void {
    if (skipped) return;
    this.run.sink.add(details === undefined ? { code, start, end } : { code, start, end, details });
  }

  private findNextNonspace(): void {
    const ln = this.line;
    let i = this.offset;
    let cols = this.column;
    let c = ln.charCodeAt(i);
    while (c === 32 || c === 9) {
      if (c === 32) cols += 1;
      else cols += 4 - (cols % 4);
      i += 1;
      c = ln.charCodeAt(i);
    }
    this.blank = i >= ln.length;
    this.nextNonspace = i;
    this.nextNonspaceColumn = cols;
    this.indent = cols - this.column;
    this.indented = this.indent >= 4;
  }

  private advanceNextNonspace(): void {
    this.offset = this.nextNonspace;
    this.column = this.nextNonspaceColumn;
    this.partiallyConsumedTab = false;
  }

  private advanceOffset(count: number, columns: boolean): void {
    const ln = this.line;
    let n = count;
    while (n > 0 && this.offset < ln.length) {
      if (ln.charCodeAt(this.offset) === 9) {
        const toTab = 4 - (this.column % 4);
        if (columns) {
          this.partiallyConsumedTab = toTab > n;
          const adv = Math.min(n, toTab);
          this.column += adv;
          if (!this.partiallyConsumedTab) this.offset += 1;
          n -= adv;
        } else {
          this.partiallyConsumedTab = false;
          this.column += toTab;
          this.offset += 1;
          n -= 1;
        }
      } else {
        this.partiallyConsumedTab = false;
        this.offset += 1;
        this.column += 1;
        n -= 1;
      }
    }
  }

  /** Source range of the current line from `from` to its last non-blank character. */
  private lineSpan(from: number): [number, number] {
    let end = this.line.length;
    while (end > from && isSpaceOrTab(this.line[end - 1])) end -= 1;
    return [this.lineStart + from, this.lineStart + end];
  }

  // ------------------------------------------------------------ tree operations

  private addChild(type: BType): Block {
    while (!canContain(this.tip.type, type)) this.finalize(this.tip);
    const parent = this.tip;
    const block = new Block(type, parent);
    block.startLine = this.lineNumber;
    block.start = this.lineStart;
    if (type === 'blockquote' || type === 'item' || type === 'dir') block.depth = parent.depth + 1;
    parent.children.push(block);
    this.tip = block;
    return block;
  }

  /** The block a new block of `type` would be attached to, without changing the tree. */
  private parentFor(type: BType): Block {
    let p = this.tip;
    while (!canContain(p.type, type)) p = p.parent ?? this.doc;
    return p;
  }

  private closeUnmatchedBlocks(): void {
    if (!this.allClosed) {
      while (this.oldtip !== this.lastMatched) {
        const parent = this.oldtip.parent ?? this.doc;
        this.finalize(this.oldtip);
        this.oldtip = parent;
      }
      this.allClosed = true;
    }
  }

  private addLine(): void {
    const t = this.tip;
    if ((t.type === 'code' || t.type === 'math') && t.startLine === this.lineNumber) return;
    // an empty remainder is never content of a paragraph or table (the line was consumed)
    if ((t.type === 'paragraph' || t.type === 'table') && this.offset >= this.line.length) return;
    let text: string;
    let start: number;
    if (this.partiallyConsumedTab) {
      this.offset += 1;
      const spaces = 4 - (this.column % 4);
      text = ' '.repeat(spaces) + this.line.slice(this.offset);
      start = this.lineStart + this.offset - spaces;
    } else {
      text = this.line.slice(this.offset);
      start = this.lineStart + this.offset;
    }
    t.lines.push({ text, start });
  }

  /** Summary profile: every top-level block but the first paragraph is rejected (§7.2). */
  private checkProfile(block: Block, construct: string, span: [number, number]): void {
    if (this.profile !== 'summary' || block.parent !== this.doc || block.skipped) return;
    if (block.type === 'paragraph' && !this.firstParagraphSeen) {
      this.firstParagraphSeen = true;
      block.claimedFirst = true;
      return;
    }
    if (block.type === 'paragraph') {
      block.pendingProfile = span;
    } else {
      this.report(false, 'profile_violation', span[0], span[1], { construct });
    }
    block.skipped = true;
  }

  /** `skipped` for errors about the block's own type (not those hidden by a pending violation). */
  private ownSkipped(block: Block): boolean {
    return block.skipped && block.pendingProfile === null;
  }

  /** The paragraph turned out to be no paragraph (table, setext heading, only definitions). */
  private releaseFirstParagraph(block: Block): void {
    if (block.claimedFirst) {
      block.claimedFirst = false;
      this.firstParagraphSeen = false;
    }
  }

  private startDepthCheck(block: Block, start: number, end: number): void {
    if (block.depth > MAX_NESTING && !block.skipped) {
      this.report(false, 'limit_exceeded', start, end, {
        limit: 'nesting_depth',
        max: MAX_NESTING,
      });
      block.skipped = true;
    }
  }

  // ------------------------------------------------------------ line processing

  private continueBlock(b: Block): 0 | 1 | 2 {
    switch (b.type) {
      case 'document':
      case 'list':
      case 'dir':
        return 0;
      case 'blockquote':
        if (!this.indented && this.line.charCodeAt(this.nextNonspace) === 62) {
          this.advanceNextNonspace();
          this.advanceOffset(1, false);
          if (isSpaceOrTab(this.line[this.offset])) this.advanceOffset(1, true);
          return 0;
        }
        return 1;
      case 'item':
        if (this.blank) {
          if (b.children.length === 0) return 1;
          this.advanceNextNonspace();
        } else if (this.indent >= b.markerOffset + b.padding) {
          this.advanceOffset(b.markerOffset + b.padding, true);
        } else {
          return 1;
        }
        return 0;
      case 'paragraph':
      case 'table':
        return this.blank ? 1 : 0;
      case 'code': {
        const rest = this.line.slice(this.nextNonspace);
        if (
          !this.indented &&
          rest.startsWith(b.fenceChar) &&
          /^(?:`{3,}|~{3,})[ \t]*$/.test(rest) &&
          rest.trimEnd().length >= b.fenceLength
        ) {
          b.closed = true;
          this.finalize(b);
          return 2;
        }
        let i = b.fenceOffset;
        while (i > 0 && isSpaceOrTab(this.line[this.offset])) {
          this.advanceOffset(1, true);
          i -= 1;
        }
        return 0;
      }
      case 'math':
        if (b.single) return 1;
        if (!this.indented && this.line.slice(this.nextNonspace).trim() === '$$') {
          b.closed = true;
          b.closeEnd = this.lineSpan(this.nextNonspace)[1];
          this.finalize(b);
          return 2;
        }
        return 0;
      default:
        return 1;
    }
  }

  private incorporateLine(): void {
    this.oldtip = this.tip;
    this.offset = 0;
    this.column = 0;
    this.partiallyConsumedTab = false;
    let container = this.doc;
    for (;;) {
      const last = container.children[container.children.length - 1];
      if (!last?.open) break;
      container = last;
      this.findNextNonspace();
      const r = this.continueBlock(container);
      if (r === 2) return;
      if (r === 1) {
        container = container.parent ?? this.doc;
        break;
      }
    }
    this.allClosed = container === this.oldtip;
    this.lastMatched = container;
    let matchedLeaf = container.type === 'code' || container.type === 'math';

    if (!matchedLeaf && this.directiveClosing(container)) return;

    while (!matchedLeaf) {
      this.findNextNonspace();
      if (!this.indented && !isSpecialStart(this.line.charAt(this.nextNonspace))) {
        this.advanceNextNonspace();
        break;
      }
      const res = this.blockStarts(container);
      if (res === 0) {
        this.advanceNextNonspace();
        break;
      }
      container = this.tip;
      if (res === 2) matchedLeaf = true;
    }

    if (!this.allClosed && !this.blank && this.tip.type === 'paragraph') {
      this.addLine(); // lazy continuation
      return;
    }
    this.closeUnmatchedBlocks();
    const lastChild = container.children[container.children.length - 1];
    if (this.blank && lastChild !== undefined) lastChild.lastLineBlank = true;
    const t = container.type;
    const lastLineBlank =
      this.blank &&
      !(
        t === 'blockquote' ||
        t === 'code' ||
        (t === 'item' && container.children.length === 0 && container.startLine === this.lineNumber)
      );
    for (let c: Block | null = container; c !== null; c = c.parent) c.lastLineBlank = lastLineBlank;
    if (acceptsLines(t)) {
      this.addLine();
    } else if (this.offset < this.line.length && !this.blank) {
      const p = this.addChild('paragraph');
      this.checkProfile(p, 'paragraph', this.lineSpan(this.nextNonspace));
      this.advanceNextNonspace();
      this.addLine();
    }
  }

  /** A colon-only line of three or more colons (§5.1). Returns the colon count or 0. */
  private colonFence(from: number): number {
    let i = from;
    while (this.line.charCodeAt(i) === 58) i += 1;
    const n = i - from;
    if (n < 3) return 0;
    while (isSpaceOrTab(this.line[i])) i += 1;
    return i >= this.line.length ? n : 0;
  }

  /** Closing fence of the innermost directive container, or a stray fence (§3.8, §5.1). */
  private directiveClosing(container: Block): boolean {
    this.findNextNonspace();
    if (this.indented || this.line.charCodeAt(this.nextNonspace) !== 58) return false;
    const n = this.colonFence(this.nextNonspace);
    if (n === 0) return false;
    let owner: Block | null = container;
    while (
      owner !== null &&
      (owner.type === 'paragraph' || owner.type === 'table' || owner.type === 'list')
    ) {
      owner = owner.parent;
    }
    this.closeUnmatchedBlocks();
    if (owner !== null && owner.type === 'dir' && n === owner.colons) {
      owner.closed = true;
      while (this.tip !== owner) this.finalize(this.tip);
      this.finalize(owner);
      return true;
    }
    const at = this.lineStart + this.nextNonspace;
    this.report(container.skipped, 'malformed_directive', at, at + n, { reason: 'stray_fence' });
    this.addChild('skip');
    this.offset = this.line.length;
    for (let c: Block | null = container; c !== null; c = c.parent) c.lastLineBlank = false;
    return true;
  }

  // ------------------------------------------------------------ block starts

  /** 0: no start, 1: container started, 2: leaf started. */
  private blockStarts(container: Block): 0 | 1 | 2 {
    const ln = this.line;
    const rest = ln.slice(this.nextNonspace);
    const first = rest.charAt(0);
    const indented = this.indented;
    const at = this.lineStart + this.nextNonspace;

    if (!indented && first === '>') {
      if (container.skipped && container.depth >= MAX_NESTING) return 0;
      this.advanceNextNonspace();
      this.advanceOffset(1, false);
      if (isSpaceOrTab(ln[this.offset])) this.advanceOffset(1, true);
      this.closeUnmatchedBlocks();
      const b = this.addChild('blockquote');
      this.checkProfile(b, 'blockquote', this.lineSpan(at - this.lineStart));
      this.startDepthCheck(b, at, at + 1);
      return 1;
    }
    if (!indented && first === '#' && /^#{1,6}(?:[ \t]|$)/.test(rest)) {
      this.closeUnmatchedBlocks();
      const [a, z] = this.lineSpan(this.nextNonspace);
      this.report(container.skipped, 'heading_not_allowed', a, z);
      this.addChild('skip');
      this.offset = ln.length;
      return 2;
    }
    if (!indented && (first === '`' || first === '~')) {
      const m = first === '`' ? /^`{3,}(?!.*`)/.exec(rest) : /^~{3,}/.exec(rest);
      if (m !== null) return this.startFence(m[0].length, first);
    }
    if (!indented && first === '$' && rest.startsWith('$$')) {
      const r = this.startMath(rest);
      if (r !== 0) return r;
    }
    if (!indented && first === ':') {
      const r = this.startDirective(container, rest);
      if (r !== 0) return r;
    }
    if (
      !indented &&
      container.type === 'paragraph' &&
      container.lines.length === 1 &&
      isDelimiterRow(rest)
    ) {
      this.closeUnmatchedBlocks();
      this.convertToTable(container, rest, at);
      this.offset = ln.length;
      return 2;
    }
    if (!indented && container.type === 'paragraph' && SETEXT.test(rest)) {
      this.closeUnmatchedBlocks();
      const start = container.lines[0]?.start ?? at;
      this.report(
        this.ownSkipped(container),
        'heading_not_allowed',
        start,
        this.lineSpan(this.nextNonspace)[1],
      );
      container.pendingProfile = null;
      container.type = 'skip';
      this.releaseFirstParagraph(container);
      container.lines = [];
      this.offset = ln.length;
      return 2;
    }
    if (!indented && THEMATIC.test(rest)) {
      this.closeUnmatchedBlocks();
      const b = this.addChild('hr');
      this.checkProfile(b, 'thematic_break', this.lineSpan(this.nextNonspace));
      this.offset = ln.length;
      return 2;
    }
    if (!indented || container.type === 'list') {
      const r = this.startListItem(container, rest);
      if (r !== 0) return r;
    }
    if (indented && this.tip.type !== 'paragraph' && !this.blank) {
      this.closeUnmatchedBlocks();
      const [a, z] = this.lineSpan(this.nextNonspace);
      this.report(container.skipped, 'indented_code_not_allowed', a, z);
      this.addChild('skip');
      this.offset = ln.length;
      return 2;
    }
    return 0;
  }

  /** The single-line paragraph `block` and the delimiter row `rest` form a table (§3.6). */
  private convertToTable(block: Block, rest: string, at: number): void {
    block.type = 'table';
    this.releaseFirstParagraph(block);
    const header = block.lines[0];
    if (header !== undefined && this.profile === 'summary' && block.parent === this.doc) {
      let z = header.text.length;
      while (z > 0 && isSpaceOrTab(header.text[z - 1])) z -= 1;
      this.report(this.ownSkipped(block), 'profile_violation', header.start, header.start + z, {
        construct: 'table',
      });
      block.pendingProfile = null;
      block.skipped = true;
    }
    block.lines.push({ text: rest, start: at });
  }

  private startFence(length: number, char: string): 2 {
    const ln = this.line;
    const indent = this.indent;
    const [lineA, lineZ] = this.lineSpan(this.nextNonspace);
    let infoA = this.nextNonspace + length;
    while (isSpaceOrTab(ln[infoA])) infoA += 1;
    let infoZ = ln.length;
    while (infoZ > infoA && isSpaceOrTab(ln[infoZ - 1])) infoZ -= 1;
    this.closeUnmatchedBlocks();
    const b = this.addChild('code');
    this.checkProfile(b, 'code_block', [lineA, lineZ]);
    b.fenceChar = char;
    b.fenceLength = length;
    b.fenceOffset = indent;
    b.openStart = lineA;
    b.openEnd = lineZ;
    const info = ln.slice(infoA, infoZ);
    if (info !== '') {
      const infoStart = this.lineStart + infoA;
      const infoEnd = this.lineStart + infoZ;
      if (/[ \t]/.test(info)) {
        this.report(b.skipped, 'invalid_code_info', infoStart, infoEnd, { reason: 'extra_tokens' });
        b.infoBad = true;
      } else if (!LANG.test(info.toLowerCase())) {
        this.report(b.skipped, 'invalid_code_info', infoStart, infoEnd, {
          reason: 'invalid_language',
        });
        b.infoBad = true;
      } else {
        b.lang = info.toLowerCase();
      }
    }
    this.offset = ln.length;
    return 2;
  }

  private startMath(rest: string): 0 | 2 {
    const trimmed = rest.trimEnd();
    const inner = trimmed.length >= 5 ? trimmed.slice(2, -2) : '';
    let single = false;
    if (trimmed !== '$$') {
      if (!(trimmed.endsWith('$$') && inner.trim() !== '')) return 0;
      single = true;
    }
    const [a, z] = this.lineSpan(this.nextNonspace);
    this.closeUnmatchedBlocks();
    const b = this.addChild('math');
    this.checkProfile(b, 'math_block', [a, z]);
    b.openStart = a;
    b.openEnd = z;
    b.single = single;
    if (single) {
      b.lines.push({ text: inner.trim(), start: a + 2 });
      b.closed = true;
      b.closeEnd = z;
    }
    this.offset = this.line.length;
    return 2;
  }

  private startListItem(container: Block, rest: string): 0 | 1 {
    if (this.indent >= 4) return 0;
    let m = /^[*+-]/.exec(rest);
    let ordered = false;
    let startNum: number | null = null;
    let bullet = '';
    let delimiter = '';
    if (m !== null) {
      bullet = m[0];
    } else {
      m = /^(\d{1,9})([.)])/.exec(rest);
      if (m === null || (container.type === 'paragraph' && Number(m[1]) !== 1)) return 0;
      ordered = true;
      startNum = Number(m[1]);
      delimiter = m[2] ?? '';
    }
    const markerLen = m[0].length;
    const next = this.line.charAt(this.nextNonspace + markerLen);
    if (!(next === '' || next === ' ' || next === '\t')) return 0;
    if (
      container.type === 'paragraph' &&
      this.line.slice(this.nextNonspace + markerLen).trim() === ''
    ) {
      return 0;
    }
    if (container.skipped && container.depth >= MAX_NESTING) return 0;
    const markerOffset = this.indent;
    const span = this.lineSpan(this.nextNonspace);
    const at = this.lineStart + this.nextNonspace;
    this.advanceNextNonspace();
    this.advanceOffset(markerLen, true);
    const spacesStartCol = this.column;
    const spacesStartOffset = this.offset;
    do {
      this.advanceOffset(1, true);
    } while (this.column - spacesStartCol < 5 && isSpaceOrTab(this.line[this.offset]));
    const blankItem = this.offset >= this.line.length;
    const spaces = this.column - spacesStartCol;
    let padding: number;
    if (spaces >= 5 || spaces < 1 || blankItem) {
      padding = markerLen + 1;
      this.column = spacesStartCol;
      this.offset = spacesStartOffset;
      if (isSpaceOrTab(this.line[this.offset])) this.advanceOffset(1, true);
    } else {
      padding = markerLen + spaces;
    }
    this.closeUnmatchedBlocks();
    const tip = this.tip;
    const matches =
      tip.type === 'list' &&
      tip.ordered === ordered &&
      tip.bulletChar === bullet &&
      tip.delimiter === delimiter;
    if (!matches) {
      const list = this.addChild('list');
      this.checkProfile(list, 'list', span);
      list.ordered = ordered;
      list.listStart = startNum;
      list.bulletChar = bullet;
      list.delimiter = delimiter;
    }
    const item = this.addChild('item');
    item.markerOffset = markerOffset;
    item.padding = padding;
    this.startDepthCheck(item, at, at + markerLen);
    return 1;
  }

  // ------------------------------------------------------------ block directives

  private startDirective(container: Block, rest: string): 0 | 1 | 2 {
    let colons = 0;
    while (rest.charCodeAt(colons) === 58) colons += 1;
    if (colons < 2 || !isNameStart(rest.charCodeAt(colons))) return 0;
    const container3 = colons >= 3;
    if (container3 && container.skipped && container.depth >= MAX_NESTING) return 0;
    this.closeUnmatchedBlocks();
    const at = this.lineStart + this.nextNonspace;
    const parent = this.parentFor(container3 ? 'dir' : 'leaf');
    const t = identityText(this.src, at, this.lineStart + this.line.length);
    const scan = scanDirective(
      t,
      0,
      container3 ? 'container' : 'leaf',
      colons,
      new BracketIndex(t.text),
    );
    const headStart = scan.ok ? scan.d.headStart : scan.headStart;
    const headEnd = scan.ok ? scan.d.headEnd : scan.headEnd;
    const hasPrevSibling = parent.children.length > 0;
    // `addChild` finalizes an open paragraph first, so its errors precede those of the directive
    const block = this.addChild(container3 ? 'dir' : 'leaf');
    this.offset = this.line.length;
    block.colons = colons;
    block.headStart = headStart;
    block.headEnd = headEnd;
    if (container3) this.startDepthCheck(block, headStart, headEnd);
    const result = container3 ? 1 : 2;
    const fail = (): 1 | 2 => {
      block.hadError = true;
      if (!container3) block.type = 'skip';
      return result;
    };
    if (block.skipped) return fail();
    const rep = directReporter(this.run, false);
    if (container3) {
      for (let a: Block | null = block.parent; a !== null; a = a.parent) {
        if (a.type === 'dir' && a.colons <= colons) {
          rep.add('malformed_directive', headStart, headEnd, { reason: 'fence_length' });
          return fail();
        }
      }
    }
    const claim = claimOf(block.parent);
    if (!scan.ok) {
      rep.add('malformed_directive', headStart, headEnd, { reason: scan.reason });
      if (scan.label !== null) this.parseLabel(scan.label, block, claim);
      return fail();
    }
    const d = scan.d;
    block.dir = d;
    const place: Placement = {
      profile: this.profile,
      inClaim: claim !== null,
      inLink: false,
      plain: false,
      inCiteLabel: false,
    };
    const name = earlyChecks(d, rep, place);
    if (d.label !== null) this.parseLabel(d.label, block, claim);
    if (name === null) return fail();
    const data = lateChecks(d, name, rep, this.run);
    if (data === null) return fail();
    if (data.name === 'details' && block.label.length === 0) {
      rep.add('missing_label', d.openStart, d.openEnd, { directive: 'details' });
      return fail();
    }
    if (data.name === 'cite' && !hasPrevSibling) {
      rep.add('citation_missing_anchor', d.headStart, d.headEnd);
      return fail();
    }
    block.data = data;
    if (!container3) this.finishLeaf(block, data);
    return result;
  }

  private parseLabel(label: InText, block: Block, claim: string | null): void {
    block.label = parseInlines(label, this.run, block.skipped, { claim, plain: true });
  }

  private finishLeaf(block: Block, data: DirData): void {
    const caption = block.label;
    switch (data.name) {
      case 'image':
        block.node = {
          type: 'image',
          media_id: data.media,
          alt: data.alt,
          decorative: data.decorative,
          caption,
          attribution: data.attribution,
          licence: data.licence,
        };
        break;
      case 'audio':
        block.node = { type: 'audio', media_id: data.media, title: data.title, caption };
        break;
      case 'video':
        block.node = {
          type: 'video',
          media_id: data.media,
          url: data.url,
          title: data.title,
          caption,
        };
        break;
      default:
        break;
    }
  }

  // ------------------------------------------------------------ finalization

  private finalize(block: Block): void {
    block.open = false;
    this.tip = block.parent ?? this.doc;
    switch (block.type) {
      case 'paragraph':
        this.finishParagraph(block);
        break;
      case 'table':
        this.finishTable(block);
        break;
      case 'code':
        this.finishCode(block);
        break;
      case 'math':
        this.finishMath(block);
        break;
      case 'dir':
        if (!block.closed && !block.hadError && !block.skipped) {
          this.report(false, 'unterminated_container', block.headStart, block.headEnd);
        }
        break;
      case 'list':
        this.finishList(block);
        break;
      default:
        break;
    }
  }

  private finishList(block: Block): void {
    block.tight = true;
    const items = block.children;
    for (let i = 0; i < items.length; i += 1) {
      const item = items[i];
      if (item === undefined) continue;
      if (endsWithBlankLine(item) && i < items.length - 1) {
        block.tight = false;
        return;
      }
      for (let j = 0; j < item.children.length; j += 1) {
        const sub = item.children[j];
        if (
          sub !== undefined &&
          endsWithBlankLine(sub) &&
          (i < items.length - 1 || j < item.children.length - 1)
        ) {
          block.tight = false;
          return;
        }
      }
    }
  }

  private finishCode(block: Block): void {
    if (!block.closed && !block.infoBad) {
      this.report(block.skipped, 'unterminated_fence', block.openStart, block.openEnd);
    }
    block.node = {
      type: 'code_block',
      lang: block.lang,
      value: block.lines.map((l) => l.text).join('\n'),
    };
  }

  private finishMath(block: Block): void {
    const skipped = block.skipped;
    if (!block.closed) {
      this.report(skipped, 'unterminated_math_block', block.openStart, block.openEnd);
      return;
    }
    const tex = block.single
      ? (block.lines[0]?.text ?? '')
      : block.lines
          .map((l) => l.text)
          .join('\n')
          .trim();
    if (cpLength(tex) > MAX_MATH_LENGTH) {
      this.report(skipped, 'limit_exceeded', block.openStart, block.closeEnd, {
        limit: 'math_length',
        max: MAX_MATH_LENGTH,
      });
      return;
    }
    if (tex === '') {
      // `$$` around nothing is not a math block; the delimiters stay literal text
      block.node = {
        type: 'paragraph',
        children: [
          { type: 'text', value: '$$' },
          { type: 'softbreak' },
          { type: 'text', value: '$$' },
        ],
      };
      return;
    }
    block.node = { type: 'math_block', tex };
  }

  private paragraphText(lines: Line[]): InText {
    let total = 0;
    for (const l of lines) total += l.text.length + 1;
    const map = new Int32Array(Math.max(0, total - 1));
    let text = '';
    let k = 0;
    lines.forEach((l, idx) => {
      if (idx > 0) {
        const prev = lines[idx - 1];
        map[k] = prev === undefined ? l.start : prev.start + prev.text.length;
        k += 1;
        text += '\n';
      }
      for (let i = 0; i < l.text.length; i += 1) {
        map[k] = l.start + i;
        k += 1;
      }
      text += l.text;
    });
    // trailing blanks of the paragraph are not content
    let end = text.length;
    while (end > 0 && (text[end - 1] === ' ' || text[end - 1] === '\t')) end -= 1;
    return { text: text.slice(0, end), map: map.subarray(0, end), origin: lines[0]?.start ?? 0 };
  }

  private finishParagraph(block: Block): void {
    let t = this.paragraphText(block.lines);
    const skipped = block.skipped;
    const ownSkipped = this.ownSkipped(block);
    // link reference definitions are rejected, one error each (§3.9)
    const budget: Budget = { n: 4 * t.text.length + 4096 };
    let pos = 0;
    while (pos < t.text.length) {
      const def = refDefEnd(t.text, pos, budget);
      if (def === null) break;
      let last = def.last;
      while (last > pos && (t.text[last - 1] === ' ' || t.text[last - 1] === '\t')) last -= 1;
      this.report(
        ownSkipped,
        'reference_definition_not_allowed',
        srcStart(t, pos),
        srcEnd(t, last),
      );
      pos = def.end;
    }
    if (pos > 0) t = sliceText(t, Math.min(pos, t.text.length), t.text.length);
    if (t.text.trim() === '') {
      block.type = 'skip';
      // a paragraph of nothing but (rejected) definitions is not the first paragraph
      if (pos > 0) this.releaseFirstParagraph(block);
      block.pendingProfile = null;
      return;
    }
    if (block.pendingProfile !== null) {
      // after leading definitions the violation is the first line of the remaining text
      let span = block.pendingProfile;
      if (pos > 0) {
        let z = t.text.indexOf('\n');
        if (z < 0) z = t.text.length;
        span = [srcStart(t, 0), srcEnd(t, z)];
      }
      this.report(false, 'profile_violation', span[0], span[1], { construct: 'paragraph' });
      block.pendingProfile = null;
    }
    const nodes = parseInlines(t, this.run, skipped, {
      claim: claimOf(block.parent),
      plain: false,
    });
    if (nodes.length === 0) block.type = 'skip';
    else block.node = { type: 'paragraph', children: nodes };
  }

  private finishTable(block: Block): void {
    const skipped = block.skipped;
    const [headerLine, delimLine, ...rows] = block.lines;
    if (headerLine === undefined || delimLine === undefined) return;
    const header = splitRow(headerLine.text, headerLine.start);
    const lineOf = (l: Line): [number, number] => {
      let a = 0;
      let z = l.text.length;
      while (a < z && isSpaceOrTab(l.text[a])) a += 1;
      while (z > a && isSpaceOrTab(l.text[z - 1])) z -= 1;
      return [l.start + a, l.start + z];
    };
    if (header.length > MAX_TABLE_COLUMNS) {
      const [a, z] = lineOf(headerLine);
      this.report(skipped, 'limit_exceeded', a, z, {
        limit: 'table_columns',
        max: MAX_TABLE_COLUMNS,
      });
      return;
    }
    const delim = splitRow(delimLine.text, delimLine.start);
    if (delim.length !== header.length) {
      const [a, z] = lineOf(delimLine);
      this.report(skipped, 'table_column_mismatch', a, z);
      return;
    }
    const body: Cell[][] = [];
    for (const row of rows) {
      const cells = splitRow(row.text, row.start);
      if (cells.length !== header.length) {
        const [a, z] = lineOf(row);
        this.report(skipped, 'table_column_mismatch', a, z);
        return;
      }
      body.push(cells);
    }
    const claim = claimOf(block.parent);
    const toRow = (cells: Cell[], isHeader: boolean): TableRowNode => ({
      type: 'table_row',
      header: isHeader,
      children: cells.map((cell) => ({
        type: 'table_cell' as const,
        children:
          cell.text === ''
            ? []
            : parseInlines(cellText(cell), this.run, skipped, { claim, plain: false }),
      })),
    });
    block.node = {
      type: 'table',
      align: parseAlign(delim),
      children: [toRow(header, true), ...body.map((cells) => toRow(cells, false))],
    };
  }

  // ------------------------------------------------------------ AST

  private build(parent: Block, claim: string | null): BlockNode[] {
    const out: BlockNode[] = [];
    let prev: Block | null = null;
    let prevNode: BlockNode | null = null;
    for (const child of parent.children) {
      const node = this.buildOne(child, claim, out.length, prev, prevNode);
      if (node !== null) out.push(node);
      prev = child;
      prevNode = node;
    }
    return out;
  }

  /** Whether an error was reported in the source from the start of `prev` up to `before`. */
  private hasErrorBetween(prev: Block, before: number): boolean {
    const sink = this.run.sink;
    return sink.truncated || sink.kept.some((e) => e.start >= prev.start && e.start < before);
  }

  /**
   * `index` is the position the node takes in the output; `prev`/`prevNode` are the immediately
   * preceding source sibling and the node it produced (null: it produced none).
   */
  private buildOne(
    b: Block,
    claim: string | null,
    index: number,
    prev: Block | null,
    prevNode: BlockNode | null,
  ): BlockNode | null {
    switch (b.type) {
      case 'paragraph':
      case 'code':
      case 'math':
      case 'table':
        return b.node;
      case 'hr':
        return { type: 'thematic_break' };
      // The AST has no empty containers (ast.schema.json: children minItems 1): a container
      // without content is dropped (README, "empty nodes").
      case 'blockquote': {
        const children = this.build(b, claim);
        return children.length === 0 ? null : { type: 'blockquote', children };
      }
      case 'list': {
        const items: ListItemNode[] = [];
        for (const item of b.children) {
          const children = this.build(item, claim);
          if (children.length > 0) items.push({ type: 'list_item', children });
        }
        if (items.length === 0) return null;
        return {
          type: 'list',
          ordered: b.ordered,
          start: b.ordered ? b.listStart : null,
          tight: b.tight,
          children: items,
        };
      }
      case 'leaf': {
        const data = b.data;
        if (data === null) return null;
        if (data.name !== 'cite') return b.node;
        const i = index;
        if (prevNode === null) {
          // The immediately preceding sibling block produced no node (dropped as empty): it is
          // the block this citation supports and there is nothing to anchor to (provenance
          // §3.3); the citation never falls back to an earlier block. If the sibling was dropped
          // because of an error, that error already makes the document invalid.
          if (prev === null || !this.hasErrorBetween(prev, b.headStart)) {
            this.report(b.skipped, 'citation_missing_anchor', b.headStart, b.headEnd);
          }
          return null;
        }
        const citation: CitationBlockNode = {
          type: 'citation_block',
          id: data.id,
          kind: data.kind,
          stance: data.stance,
          sources: data.sources,
          passage: data.passage,
          note: data.note,
          target: claim === null ? { type: 'section' } : { type: 'claim', id: claim },
          anchor:
            prevNode.type === 'citation_block' ? { ...prevNode.anchor } : { start: i - 1, end: i },
        };
        return citation;
      }
      case 'dir': {
        const data = b.data;
        if (data === null) return null;
        const children = this.build(b, data.name === 'claim' ? data.id : claim);
        if (children.length === 0) return null;
        if (data.name === 'callout') {
          return { type: 'callout', kind: data.kind, title: b.label, children };
        }
        if (data.name === 'details') return { type: 'details', summary: b.label, children };
        if (data.name === 'claim') return { type: 'claim_block', id: data.id, children };
        return null;
      }
      default:
        return null;
    }
  }
}
