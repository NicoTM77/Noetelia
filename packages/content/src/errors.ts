// Error catalogue (noetelia-markdown-1.md §7.4), bounded error collection (§7.2) and locations.

import type { ErrorCode, ErrorDetails, ParseError, Position } from './types.ts';

export const RULES: Readonly<Record<ErrorCode, string>> = {
  invalid_character: 'NMD-E001',
  limit_exceeded: 'NMD-E002',
  unsupported_dialect_version: 'NMD-E003',
  profile_violation: 'NMD-E004',
  raw_html: 'NMD-E005',
  heading_not_allowed: 'NMD-E006',
  indented_code_not_allowed: 'NMD-E007',
  markdown_image_not_allowed: 'NMD-E008',
  reference_definition_not_allowed: 'NMD-E009',
  link_title_not_allowed: 'NMD-E010',
  url_scheme_not_allowed: 'NMD-E011',
  invalid_url: 'NMD-E012',
  invalid_internal_link: 'NMD-E013',
  unterminated_fence: 'NMD-E014',
  invalid_code_info: 'NMD-E015',
  unterminated_math_block: 'NMD-E016',
  table_column_mismatch: 'NMD-E017',
  unknown_directive: 'NMD-E018',
  malformed_directive: 'NMD-E019',
  directive_context: 'NMD-E020',
  unterminated_container: 'NMD-E021',
  unknown_attribute: 'NMD-E022',
  missing_attribute: 'NMD-E023',
  invalid_attribute_value: 'NMD-E024',
  duplicate_attribute: 'NMD-E025',
  conflicting_attributes: 'NMD-E026',
  missing_label: 'NMD-E027',
  duplicate_id: 'NMD-E028',
  nested_claim: 'NMD-E029',
  citation_missing_anchor: 'NMD-E030',
  citation_sources_count: 'NMD-E031',
  citation_passage: 'NMD-E032',
  invalid_source_reference: 'NMD-E033',
  invalid_locator: 'NMD-E034',
  unknown_reference: 'NMD-E035',
  media_kind_mismatch: 'NMD-E036',
  video_provider_not_allowed: 'NMD-E037',
  id_conflict: 'NMD-E038',
};

/** Number of errors reported at most (§7.2 cap; `validation_errors_max` of the REST conventions). */
export const MAX_ERRORS = 100;

/** An error as found by the parser: UTF-16 index range into the normalized source. */
export interface RawError {
  code: ErrorCode;
  start: number;
  end: number;
  details?: ErrorDetails;
}

function compare(a: RawError, b: RawError): number {
  if (a.start !== b.start) return a.start - b.start;
  if (a.end !== b.end) return a.end - b.end;
  const ra = RULES[a.code];
  const rb = RULES[b.code];
  return ra < rb ? -1 : ra > rb ? 1 : 0;
}

/**
 * Keeps the `MAX_ERRORS` smallest errors in the order of §7.2 (start, end, rule) and counts the
 * rest, so hostile input cannot make the error list grow without bound.
 */
export class ErrorSink {
  readonly kept: RawError[] = [];
  total = 0;

  add(error: RawError): void {
    this.total += 1;
    const kept = this.kept;
    if (kept.length >= MAX_ERRORS) {
      const last = kept[kept.length - 1];
      if (last === undefined || compare(error, last) >= 0) return;
      kept.pop();
    }
    // insert after the last element that is not greater (stable for equal keys)
    let lo = 0;
    let hi = kept.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      const probe = kept[mid];
      if (probe !== undefined && compare(probe, error) <= 0) lo = mid + 1;
      else hi = mid;
    }
    kept.splice(lo, 0, error);
  }

  get truncated(): boolean {
    return this.total > this.kept.length;
  }

  get isEmpty(): boolean {
    return this.total === 0;
  }
}

/** Maps UTF-16 indexes of the normalized source to line, column and code-point offset. */
export class Locator {
  private readonly lineStarts: number[] = [0];
  private readonly cp: Int32Array | null;

  constructor(text: string) {
    let astral = false;
    for (let i = 0; i < text.length; i += 1) {
      const c = text.charCodeAt(i);
      if (c === 10) this.lineStarts.push(i + 1);
      else if (c >= 0xd800 && c <= 0xdbff) astral = true;
    }
    if (astral) {
      const cp = new Int32Array(text.length + 1);
      let n = 0;
      for (let i = 0; i < text.length; i += 1) {
        cp[i] = n;
        const c = text.charCodeAt(i);
        const next = text.charCodeAt(i + 1);
        if (c >= 0xd800 && c <= 0xdbff && next >= 0xdc00 && next <= 0xdfff) {
          cp[i + 1] = n;
          i += 1;
        }
        n += 1;
      }
      cp[text.length] = n;
      this.cp = cp;
    } else {
      this.cp = null;
    }
  }

  private offsetOf(index: number): number {
    return this.cp === null ? index : (this.cp[index] ?? index);
  }

  locate(index: number): Position {
    const starts = this.lineStarts;
    let lo = 0;
    let hi = starts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >>> 1;
      if ((starts[mid] ?? 0) <= index) lo = mid;
      else hi = mid - 1;
    }
    const lineStart = starts[lo] ?? 0;
    const offset = this.offsetOf(index);
    return { line: lo + 1, column: offset - this.offsetOf(lineStart) + 1, offset };
  }
}

const MESSAGES: Readonly<Record<ErrorCode, [string, string | null]>> = {
  invalid_character: [
    'A control character or a reference to a forbidden character is not allowed.',
    'Remove the character.',
  ],
  limit_exceeded: ['A dialect limit is exceeded.', 'Shorten or simplify the content.'],
  unsupported_dialect_version: [
    'The dialect version is not supported by this parser.',
    'Use a dialect version up to 1.0.',
  ],
  profile_violation: [
    'This construct is not allowed in a single-paragraph summary.',
    'Write one paragraph only.',
  ],
  raw_html: [
    'Raw HTML is not allowed.',
    'Write \\< or &lt; for a literal less-than sign, or use code or math.',
  ],
  heading_not_allowed: [
    'Headings are not allowed in a section body.',
    'Use a separate section for a heading.',
  ],
  indented_code_not_allowed: ['Indented code blocks are not allowed.', 'Use a fenced code block.'],
  markdown_image_not_allowed: [
    'Markdown image syntax is not allowed.',
    'Use the image directive with a media ID.',
  ],
  reference_definition_not_allowed: [
    'Link reference definitions are not allowed.',
    'Use an inline link.',
  ],
  link_title_not_allowed: ['A link title is not allowed.', 'Remove the title.'],
  url_scheme_not_allowed: [
    'This URL scheme is not allowed.',
    'Use http, https, mailto or a noetelia: link.',
  ],
  invalid_url: ['This URL is not valid.', 'Use an absolute http, https or mailto URL.'],
  invalid_internal_link: [
    'This internal link is not valid.',
    'Use noetelia:<kind>/<lower-case UUIDv7>.',
  ],
  unterminated_fence: ['The code fence is not closed.', 'Add a closing fence.'],
  invalid_code_info: [
    'The code fence info string is not valid.',
    'Use at most one language tag matching [a-z0-9][a-z0-9_+#.-]{0,31}.',
  ],
  unterminated_math_block: ['The display math block is not closed.', 'Add a closing $$ line.'],
  table_column_mismatch: [
    'A table row has a different number of cells than the header.',
    'Give every row the same number of cells.',
  ],
  unknown_directive: ['Unknown directive.', null],
  malformed_directive: ['Malformed directive.', null],
  directive_context: ['This directive is not allowed here.', null],
  unterminated_container: ['The container directive is not closed.', 'Add a closing fence.'],
  unknown_attribute: ['Unknown attribute.', null],
  missing_attribute: ['A required attribute is missing.', null],
  invalid_attribute_value: ['The attribute value is not valid.', null],
  duplicate_attribute: ['Duplicate attribute.', 'Remove the repeated attribute.'],
  conflicting_attributes: ['These attributes exclude each other.', 'Keep one of them.'],
  missing_label: ['A required label is missing.', 'Add a non-empty [label].'],
  duplicate_id: ['This ID is already used in the body.', 'Use a new UUIDv7.'],
  nested_claim: ['A claim must not contain another claim.', 'Remove the inner claim.'],
  citation_missing_anchor: [
    'The citation has nothing to support.',
    'Place it after the supported text or wrap the text in a label.',
  ],
  citation_sources_count: [
    'The number of sources does not fit the citation kind.',
    'quote and paraphrase take one source, synthesis one to ten.',
  ],
  citation_passage: [
    'The passage attribute does not fit the citation kind.',
    'A quote requires a passage; other kinds must not have one.',
  ],
  invalid_source_reference: [
    'The source reference is not valid.',
    'Use "noetelia:source/<lower-case UUIDv7>" optionally followed by #<locator>.',
  ],
  invalid_locator: ['The locator is not valid.', null],
  unknown_reference: ['The referenced entity does not exist.', null],
  media_kind_mismatch: ['The media object has a different kind.', null],
  video_provider_not_allowed: ['The video provider is not allowed.', null],
  id_conflict: ['This ID belongs to another section.', 'Use a new UUIDv7.'],
};

export function toParseError(raw: RawError, locator: Locator): ParseError {
  const [message, hint] = MESSAGES[raw.code];
  const error: ParseError = {
    code: raw.code,
    rule: RULES[raw.code],
    message,
    hint,
    location: { start: locator.locate(raw.start), end: locator.locate(raw.end) },
  };
  if (raw.details !== undefined) error.details = raw.details;
  return error;
}
