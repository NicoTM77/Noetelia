// Whole-article document grammar (docs/API_SPECIFICATION.md §14.3 "Document grammar", proposal P-1;
// D-019): one parser from the document source to the TL;DR and the heading sections, and one
// composer in the other direction. Server (save, dry run, `include=document`, revision snapshots)
// and web client (live diagnostics, history compare) use this code, so both sides agree on where a
// section starts and ends. The text of a section is validated separately with the `body` profile.
//
// Rule namespace `NDG` (document grammar) is distinct from the dialect's own `NMD` rules.

import type { ErrorLocation, Position } from './types.ts';

/** Longest TL;DR in Unicode code points (§14.3). */
export const TLDR_MAX_LENGTH = 4000;
/** Longest heading text in Unicode code points: the title limit of a section. */
export const HEADING_MAX_LENGTH = 200;
/** Deepest heading level (ATX `#`…`######`). */
export const HEADING_MAX_LEVEL = 6;

export type DocumentErrorCode =
  | 'first_heading_level'
  | 'heading_level_jump'
  | 'tldr_too_long'
  | 'section_ids_mismatch'
  | 'duplicate_section_id'
  | 'empty_heading'
  | 'heading_too_long';

const RULES: Readonly<Record<DocumentErrorCode, string>> = {
  first_heading_level: 'NDG-E001',
  heading_level_jump: 'NDG-E002',
  tldr_too_long: 'NDG-E003',
  section_ids_mismatch: 'NDG-E004',
  duplicate_section_id: 'NDG-E005',
  empty_heading: 'NDG-E006',
  heading_too_long: 'NDG-E007',
};

export interface DocumentError {
  readonly code: DocumentErrorCode;
  /** Stable rule identifier `NDG-Exxx`. */
  readonly rule: string;
  /** Informative English text; not part of the contract. */
  readonly message: string;
  /** Position in the normalized document source; absent for the `section_ids` rules. */
  readonly location?: ErrorLocation;
  /** JSON Pointer relative to the `document` member of the request, for the `section_ids` rules. */
  readonly path?: string;
  readonly details?: Readonly<Record<string, number>>;
}

/** A text of the document with its position, so errors of its own validation can be re-based. */
export interface DocumentText {
  /** The text with surrounding blank lines removed; inner text is untouched. */
  readonly source: string;
  /** 1-based line of the first line of `source` in the normalized document source. */
  readonly startLine: number;
  /** Code-point offset of the first character of `source` in the normalized document source. */
  readonly startOffset: number;
}

/**
 * How the author laid out the text around one heading, where it differs from the canonical form
 * (a heading line `## Title`, one blank line before the heading and between heading and text).
 * Every member is optional and absent when canonical; a section without any is `null`.
 */
export interface SectionLayout {
  /** The exact heading line (leading spaces, closing `#` run, several spaces after the `#`). */
  readonly heading?: string;
  /**
   * The separator before the heading line: `\n` plus the lines between the previous text and the
   * heading, each with its own `\n` (canonical `\n\n`, one blank line). Unused for the first text
   * of the document, whose separator is `DocumentLayout.lead`.
   */
  readonly before?: string;
  /** The same between the heading line and its text (used only when the section has text). */
  readonly gap?: string;
}

/** The layout of the whole document that belongs to no section; `null` when canonical. */
export interface DocumentLayout {
  /** Blank lines before the first text or heading (each with its `\n`); canonical `''`. */
  readonly lead?: string;
  /** What follows the last text or heading (`\n` plus the lines, no final `\n`); canonical `''`. */
  readonly tail?: string;
}

export interface DocumentSection {
  /** Heading level 1…6; equals the depth of the section (§14.3). */
  readonly level: number;
  /** Heading text taken verbatim (surrounding white space and a closing `#` run removed). */
  readonly title: string;
  /** The text up to the next heading; `source` is empty for a heading without text. */
  readonly body: DocumentText;
  /** 1-based line of the heading in the normalized document source. */
  readonly line: number;
  /** The author's formatting around the heading, `null` when it is the canonical one. */
  readonly layout: SectionLayout | null;
}

export interface ParsedDocument {
  /** The text before the first heading; `null` when there is none. */
  readonly tldr: DocumentText | null;
  readonly sections: readonly DocumentSection[];
  /** The author's formatting outside the sections, `null` when it is the canonical one. */
  readonly layout: DocumentLayout | null;
}

export type DocumentParseResult =
  | { readonly ok: true; readonly document: ParsedDocument }
  | { readonly ok: false; readonly errors: readonly DocumentError[] };

export interface ComposableDocument {
  readonly tldr: string | null;
  /** Stored layout of the document (absent or `null`: canonical). */
  readonly layout?: DocumentLayout | null;
  readonly sections: readonly {
    readonly level: number;
    readonly title: string;
    readonly body: string;
    /** Stored layout of the section (absent or `null`: canonical). */
    readonly layout?: SectionLayout | null;
  }[];
}

/** A separator between two texts: `\n` and whole lines of blanks. */
const SEPARATOR = /^\n(?:[ \t]*\n)*$/u;
const LEAD = /^(?:[ \t]*\n)*$/u;
const TAIL = /^(?:\n[ \t]*)*$/u;
const CANONICAL_SEPARATOR = '\n\n';

function codePoints(text: string): number {
  return Array.from(text).length;
}

const HEADING = /^ {0,3}(#{1,6})(?:[ \t]+(.*))?$/u;
const FENCE_OPEN = /^( {0,3})(`{3,}|~{3,})/u;
const MATH_DELIMITER = /^ {0,3}\$\$[ \t]*$/u;

/** Heading text of an ATX line: surrounding white space and a closing `#` run removed. */
function headingText(rest: string): string {
  let text = rest.replace(/[ \t]+$/u, '');
  if (/^#+$/u.test(text)) return '';
  text = text.replace(/[ \t]+#+$/u, '');
  return text.replace(/^[ \t]+|[ \t]+$/gu, '');
}

function isBlank(line: string): boolean {
  return /^[ \t]*$/u.test(line);
}

/**
 * Parses a whole-article document (§14.3). Line endings are normalized and a byte-order mark
 * dropped first, exactly as the dialect parser does (`noetelia-markdown-1.md` §2.2); positions
 * count code points of that normalized source. Every violation is reported, not just the first.
 */
export function parseDocument(source: string): DocumentParseResult {
  const normalized = (source.startsWith('\uFEFF') ? source.slice(1) : source).replace(
    /\r\n?/gu,
    '\n',
  );
  const lines = normalized.split('\n');
  const lineOffsets: number[] = [];
  const lineLengths: number[] = [];
  let running = 0;
  for (const line of lines) {
    lineOffsets.push(running);
    const length = codePoints(line);
    lineLengths.push(length);
    running += length + 1;
  }

  const position = (index: number, column: number): Position => ({
    line: index + 1,
    column: column + 1,
    offset: (lineOffsets[index] ?? 0) + column,
  });
  /** Span of the non-blank characters of one line. */
  const lineSpan = (index: number): ErrorLocation => {
    const line = lines[index] ?? '';
    const lead = codePoints(/^[ \t]*/u.exec(line)?.[0] ?? '');
    const trail = codePoints(/[ \t]*$/u.exec(line)?.[0] ?? '');
    return {
      start: position(index, lead),
      end: position(index, Math.max(lead, (lineLengths[index] ?? 0) - trail)),
    };
  };

  // Which lines start a heading: ATX lines outside fenced code and display math (§14.3).
  const headings: { index: number; level: number; text: string }[] = [];
  let fence: { char: string; length: number } | null = null;
  let inMath = false;
  lines.forEach((line, index) => {
    if (fence !== null) {
      const close = /^ {0,3}(`{3,}|~{3,})[ \t]*$/u.exec(line);
      if (
        close?.[1] !== undefined &&
        close[1].startsWith(fence.char) &&
        close[1].length >= fence.length
      ) {
        fence = null;
      }
      return;
    }
    if (inMath) {
      if (MATH_DELIMITER.test(line)) inMath = false;
      return;
    }
    const open = FENCE_OPEN.exec(line);
    if (open?.[2] !== undefined) {
      fence = { char: open[2].charAt(0), length: open[2].length };
      return;
    }
    if (MATH_DELIMITER.test(line)) {
      inMath = true;
      return;
    }
    const match = HEADING.exec(line);
    if (match?.[1] !== undefined) {
      headings.push({ index, level: match[1].length, text: headingText(match[2] ?? '') });
    }
  });

  const errors: DocumentError[] = [];
  /** The first and last non-blank line of `[from, to)`, `null` when all are blank. */
  const range = (from: number, to: number): { first: number; last: number } | null => {
    let first = from;
    let last = to - 1;
    while (first <= last && isBlank(lines[first] ?? '')) first += 1;
    while (last >= first && isBlank(lines[last] ?? '')) last -= 1;
    return first > last ? null : { first, last };
  };
  const text = (from: number, to: number): DocumentText | null => {
    const found = range(from, to);
    if (found === null) return null;
    return {
      source: lines.slice(found.first, found.last + 1).join('\n'),
      startLine: found.first + 1,
      startOffset: lineOffsets[found.first] ?? 0,
    };
  };
  /** What lies between the end of line `after` and the start of line `before`: `\n` + whole lines. */
  const between = (after: number, before: number): string =>
    `\n${lines.slice(after + 1, before).join('\n')}${before > after + 1 ? '\n' : ''}`;

  const firstHeading = headings[0]?.index ?? lines.length;
  const tldr = text(0, firstHeading);
  const tldrRange = range(0, firstHeading);
  if (tldr !== null && codePoints(tldr.source) > TLDR_MAX_LENGTH) {
    const lastLine = tldr.startLine - 1 + tldr.source.split('\n').length - 1;
    errors.push({
      code: 'tldr_too_long',
      rule: RULES.tldr_too_long,
      message: 'The text before the first heading (the TL;DR) is too long.',
      location: { start: lineSpan(tldr.startLine - 1).start, end: lineSpan(lastLine).end },
      details: { max: TLDR_MAX_LENGTH },
    });
  }

  const sections: DocumentSection[] = [];
  // The layout: the last line of the text before (`previousEnd`, -1 before the first one), the
  // first line of the document's first text and the separators between them, so that the
  // document can be composed again byte for byte.
  let previousEnd = tldrRange?.last ?? -1;
  let firstText = tldrRange?.first ?? -1;
  let previousLevel = 0;
  headings.forEach((heading, n) => {
    const { level, index } = heading;
    if (n === 0 && level !== 1) {
      errors.push({
        code: 'first_heading_level',
        rule: RULES.first_heading_level,
        message: 'The first heading must be level 1.',
        location: lineSpan(index),
        details: { level },
      });
    } else if (n > 0 && level > previousLevel + 1) {
      errors.push({
        code: 'heading_level_jump',
        rule: RULES.heading_level_jump,
        message: 'A heading may be at most one level deeper than the previous one.',
        location: lineSpan(index),
        details: { level, previous_level: previousLevel },
      });
    }
    previousLevel = level;
    if (heading.text === '') {
      errors.push({
        code: 'empty_heading',
        rule: RULES.empty_heading,
        message: 'A heading needs text: it is the title of the section.',
        location: lineSpan(index),
      });
    } else if (codePoints(heading.text) > HEADING_MAX_LENGTH) {
      errors.push({
        code: 'heading_too_long',
        rule: RULES.heading_too_long,
        message: `A heading may have at most ${String(HEADING_MAX_LENGTH)} characters.`,
        location: lineSpan(index),
        details: { max: HEADING_MAX_LENGTH },
      });
    }
    const end = headings[n + 1]?.index ?? lines.length;
    const body = text(index + 1, end);
    const bodyRange = range(index + 1, end);

    const layout: { heading?: string; before?: string; gap?: string } = {};
    const headingLine = lines[index] ?? '';
    if (headingLine !== `${'#'.repeat(level)} ${headingLineText(heading.text)}`) {
      layout.heading = headingLine;
    }
    if (firstText < 0) {
      firstText = index; // a heading opens the document: `DocumentLayout.lead` is its separator
    } else {
      const before = between(previousEnd, index);
      if (before !== CANONICAL_SEPARATOR) layout.before = before;
    }
    previousEnd = index;
    if (bodyRange !== null) {
      const gap = between(index, bodyRange.first);
      if (gap !== CANONICAL_SEPARATOR) layout.gap = gap;
      previousEnd = bodyRange.last;
    }
    sections.push({
      level,
      title: heading.text,
      body: body ?? {
        source: '',
        startLine: index + 2,
        startOffset: lineOffsets[index + 1] ?? running,
      },
      line: index + 1,
      layout: Object.keys(layout).length === 0 ? null : layout,
    });
  });

  if (errors.length > 0) return { ok: false, errors };
  let documentLayout: DocumentLayout | null = null;
  if (previousEnd >= 0) {
    const lead = lines
      .slice(0, firstText)
      .map((line) => `${line}\n`)
      .join('');
    const tail =
      previousEnd === lines.length - 1 ? '' : `\n${lines.slice(previousEnd + 1).join('\n')}`;
    if (lead !== '' || tail !== '') {
      documentLayout = { ...(lead === '' ? {} : { lead }), ...(tail === '' ? {} : { tail }) };
    }
  }
  return { ok: true, document: { tldr, sections, layout: documentLayout } };
}

/**
 * The `section_ids` member of a document save: one entry per heading (`null` for a new section),
 * no ID twice. Whether an ID belongs to the article is the caller's check (`invalid_reference`).
 */
export function checkSectionIds(
  headingCount: number,
  sectionIds: readonly (string | null)[],
): DocumentError[] {
  const errors: DocumentError[] = [];
  if (sectionIds.length !== headingCount) {
    errors.push({
      code: 'section_ids_mismatch',
      rule: RULES.section_ids_mismatch,
      message: 'section_ids needs one entry per heading.',
      path: '/section_ids',
      details: { headings: headingCount, section_ids: sectionIds.length },
    });
  }
  const seen = new Set<string>();
  sectionIds.forEach((id, index) => {
    if (id === null) return;
    if (seen.has(id)) {
      errors.push({
        code: 'duplicate_section_id',
        rule: RULES.duplicate_section_id,
        message: 'A section ID may appear only once in section_ids.',
        path: `/section_ids/${String(index)}`,
      });
    }
    seen.add(id);
  });
  return errors;
}

/** One line, no surrounding white space: the only title forms a heading line can carry. */
function headingLineText(title: string): string {
  let text = title.replace(/[\r\n\u2028\u2029\u0085\v\f]+/gu, ' ').replace(/^[ \t]+|[ \t]+$/gu, '');
  // a trailing `#` run preceded by white space (or the whole text) would be read as a closing run
  if (/^#+$/u.test(text) || /[ \t]#+$/u.test(text)) text = `${text} #`;
  return text;
}

const textOf = (value: unknown, pattern: RegExp): string | undefined =>
  typeof value === 'string' && pattern.test(value) ? value : undefined;

/** The stored heading line when it still says the same level and title, else `undefined`. */
function usableHeading(raw: unknown, level: number, title: string): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const match = HEADING.exec(raw);
  if (match === null || match[1]?.length !== level) return undefined;
  return headingText(match[2] ?? '') === title ? raw : undefined;
}

/**
 * Composes the document source of a stored article or of an article snapshot: the TL;DR, then
 * every section as its ATX heading followed by its text. Without layout the parts are separated
 * by single blank lines (canonical form: `compose` of two equal articles is byte-identical, no
 * phantom differences). With the layout `parseDocument` reported for the author's source, the
 * result is that source again, byte for byte (the document is in the normalized form: LF line
 * endings, no byte-order mark). A layout member that does not fit what it describes (a heading
 * line that no longer carries the section's level and title, a malformed separator) is ignored,
 * so a title edited outside the document never produces a heading with the old title. The
 * inverse of `parseDocument` for every document that parses: `parse(compose(parse(s)))` equals
 * `parse(s)`.
 */
export function composeDocument(document: ComposableDocument): string {
  const pieces: { text: string; gap: string }[] = [];
  if (document.tldr !== null && document.tldr !== '') {
    pieces.push({ text: document.tldr, gap: '' });
  }
  for (const section of document.sections) {
    const layout = section.layout ?? null;
    pieces.push({
      text:
        usableHeading(layout?.heading, section.level, section.title) ??
        `${'#'.repeat(section.level)} ${headingLineText(section.title)}`,
      gap: textOf(layout?.before, SEPARATOR) ?? CANONICAL_SEPARATOR,
    });
    if (section.body !== '') {
      pieces.push({
        text: section.body,
        gap: textOf(layout?.gap, SEPARATOR) ?? CANONICAL_SEPARATOR,
      });
    }
  }
  const [first, ...rest] = pieces;
  if (first === undefined) return '';
  const layout = document.layout ?? null;
  return [
    textOf(layout?.lead, LEAD) ?? '',
    first.text,
    ...rest.map((piece) => `${piece.gap}${piece.text}`),
    textOf(layout?.tail, TAIL) ?? '',
  ].join('');
}

/** A section layout without the members that equal the canonical form, `null` if none remains. */
export function normalizeSectionLayout(
  layout: SectionLayout | null | undefined,
  level: number,
  title: string,
): SectionLayout | null {
  if (layout === null || layout === undefined) return null;
  const heading = usableHeading(layout.heading, level, title);
  const before = textOf(layout.before, SEPARATOR);
  const gap = textOf(layout.gap, SEPARATOR);
  const out: { heading?: string; before?: string; gap?: string } = {};
  if (heading !== undefined && heading !== `${'#'.repeat(level)} ${headingLineText(title)}`) {
    out.heading = heading;
  }
  if (before !== undefined && before !== CANONICAL_SEPARATOR) out.before = before;
  if (gap !== undefined && gap !== CANONICAL_SEPARATOR) out.gap = gap;
  return Object.keys(out).length === 0 ? null : out;
}

/** A document layout without the members that equal the canonical form, `null` if none remains. */
export function normalizeDocumentLayout(
  layout: DocumentLayout | null | undefined,
): DocumentLayout | null {
  if (layout === null || layout === undefined) return null;
  const lead = textOf(layout.lead, LEAD);
  const tail = textOf(layout.tail, TAIL);
  const out: { lead?: string; tail?: string } = {};
  if (lead !== undefined && lead !== '') out.lead = lead;
  if (tail !== undefined && tail !== '') out.tail = tail;
  return Object.keys(out).length === 0 ? null : out;
}

/**
 * The layout of a stored document as `composeDocument` actually uses it, in context: a heading
 * line only where it still says the section's level and title, a separator before a heading only
 * where a text precedes it, a gap only where the section has text, and the document's lead and
 * tail only where the document has any text. Members the composer ignores (they are left behind
 * when a section is retitled, emptied, moved or its predecessor deleted) are dropped, so the
 * result equals what `parseDocument` reports for the composed source: two documents that compose
 * to the same source have equal effective layouts.
 */
export function effectiveLayouts(document: ComposableDocument): {
  readonly layout: DocumentLayout | null;
  readonly sections: readonly (SectionLayout | null)[];
} {
  const hasTldr = document.tldr !== null && document.tldr !== '';
  const sections = document.sections.map((section, index) => {
    const normalized = normalizeSectionLayout(section.layout, section.level, section.title);
    if (normalized === null) return null;
    const out: { heading?: string; before?: string; gap?: string } = {};
    if (normalized.heading !== undefined) out.heading = normalized.heading;
    if (normalized.before !== undefined && (hasTldr || index > 0)) out.before = normalized.before;
    if (normalized.gap !== undefined && section.body !== '') out.gap = normalized.gap;
    return Object.keys(out).length === 0 ? null : out;
  });
  const hasText = hasTldr || document.sections.length > 0;
  return { layout: hasText ? normalizeDocumentLayout(document.layout) : null, sections };
}
