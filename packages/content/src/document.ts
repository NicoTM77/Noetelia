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

export interface DocumentSection {
  /** Heading level 1…6; equals the depth of the section (§14.3). */
  readonly level: number;
  /** Heading text taken verbatim (surrounding white space and a closing `#` run removed). */
  readonly title: string;
  /** The text up to the next heading; `source` is empty for a heading without text. */
  readonly body: DocumentText;
  /** 1-based line of the heading in the normalized document source. */
  readonly line: number;
}

export interface ParsedDocument {
  /** The text before the first heading; `null` when there is none. */
  readonly tldr: DocumentText | null;
  readonly sections: readonly DocumentSection[];
}

export type DocumentParseResult =
  | { readonly ok: true; readonly document: ParsedDocument }
  | { readonly ok: false; readonly errors: readonly DocumentError[] };

export interface ComposableDocument {
  readonly tldr: string | null;
  readonly sections: readonly {
    readonly level: number;
    readonly title: string;
    readonly body: string;
  }[];
}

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
  const text = (from: number, to: number): DocumentText | null => {
    let first = from;
    let last = to - 1;
    while (first <= last && isBlank(lines[first] ?? '')) first += 1;
    while (last >= first && isBlank(lines[last] ?? '')) last -= 1;
    if (first > last) return null;
    return {
      source: lines.slice(first, last + 1).join('\n'),
      startLine: first + 1,
      startOffset: lineOffsets[first] ?? 0,
    };
  };

  const firstHeading = headings[0]?.index ?? lines.length;
  const tldr = text(0, firstHeading);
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
    sections.push({
      level,
      title: heading.text,
      body: body ?? {
        source: '',
        startLine: index + 2,
        startOffset: lineOffsets[index + 1] ?? running,
      },
      line: index + 1,
    });
  });

  if (errors.length > 0) return { ok: false, errors };
  return { ok: true, document: { tldr, sections } };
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

/**
 * Composes the document source of a stored article or of an article snapshot: the TL;DR, then
 * every section as its ATX heading followed by its text, separated by single blank lines. The
 * inverse of `parseDocument` for every document that parses: `parse(compose(parse(s)))` equals
 * `parse(s)`, and `compose` of two equal articles is byte-identical (no phantom differences).
 */
export function composeDocument(document: ComposableDocument): string {
  const parts: string[] = [];
  if (document.tldr !== null && document.tldr !== '') parts.push(document.tldr);
  for (const section of document.sections) {
    parts.push(`${'#'.repeat(section.level)} ${headingLineText(section.title)}`);
    if (section.body !== '') parts.push(section.body);
  }
  return parts.join('\n\n');
}
