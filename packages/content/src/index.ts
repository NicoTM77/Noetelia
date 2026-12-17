// @noetelia/content: Noetelia Markdown parser (dialect 1.0) producing the normalized JSON AST
// (spec/markdown/noetelia-markdown-1.md; ADR-0001, D-012). Framework-independent and free of
// Node-specific APIs, so server and browser run the same code (D-040).

import { BlockParser } from './block.ts';
import { ErrorSink, Locator, toParseError } from './errors.ts';
import { checkReferences } from './layer2.ts';
import type { Run } from './run.ts';
import type { DocumentNode, ParseOptions, ParseResult, Profile } from './types.ts';

export const PACKAGE_NAME = '@noetelia/content' as const;

/** The dialect version this parser implements (`major.minor`). */
export const DIALECT_VERSION = '1.0';

/** Default source length bound in UTF-16 code units: the 1 MiB default REST body limit. */
export const DEFAULT_MAX_SOURCE_LENGTH = 1_048_576;

/** Thrown, before any parsing, for a source longer than the configured bound (hostile input). */
export class SourceTooLargeError extends Error {
  readonly length: number;
  readonly limit: number;

  constructor(length: number, limit: number) {
    super(
      `Noetelia Markdown source of ${String(length)} code units exceeds the limit of ${String(limit)}`,
    );
    this.name = 'SourceTooLargeError';
    this.length = length;
    this.limit = limit;
  }
}

export { coverageCounts, coverageOf } from './coverage.ts';
export type { Coverage, CoverageCounts, CoverageState } from './coverage.ts';
export {
  HEADING_MAX_LENGTH,
  HEADING_MAX_LEVEL,
  TLDR_MAX_LENGTH,
  checkSectionIds,
  composeDocument,
  effectiveLayouts,
  normalizeDocumentLayout,
  normalizeSectionLayout,
  parseDocument,
} from './document.ts';
export type {
  ComposableDocument,
  DocumentError,
  DocumentLayout,
  DocumentErrorCode,
  DocumentParseResult,
  DocumentSection,
  DocumentText,
  ParsedDocument,
  SectionLayout,
} from './document.ts';
export {
  CLAIM_TEXT_MAX,
  citedSources,
  computePins,
  extractProvenance,
  resolvePin,
  verifyPins,
} from './provenance.ts';
export type {
  AstPosition,
  DerivedCitation,
  DerivedCitationSource,
  DerivedClaim,
  DerivedProvenance,
  PinCheck,
  PinResolution,
  PinResult,
  SourcePin,
} from './provenance.ts';
export { extractReferences } from './references.ts';
export type { ExtractedReferences, LinkReference, MediaReference } from './references.ts';

export type {
  AudioNode,
  BlockNode,
  BlockquoteNode,
  CalloutKind,
  CalloutNode,
  CitationBlockNode,
  CitationFields,
  CitationKind,
  CitationNode,
  CitationSource,
  CitationStance,
  CitationTarget,
  ClaimBlockNode,
  ClaimSpanNode,
  CodeBlockNode,
  CodeNode,
  DetailsNode,
  DocumentNode,
  EmphasisNode,
  ErrorCode,
  ErrorDetails,
  ErrorLocation,
  HardbreakNode,
  ImageNode,
  InlineNode,
  InternalLinkKind,
  InternalLinkNode,
  LinkNode,
  ListItemNode,
  ListNode,
  Locator as CitationLocator,
  MathBlockNode,
  MathInlineNode,
  MediaKind,
  ParagraphNode,
  ParseError,
  ParseOptions,
  ParseResult,
  Position,
  Profile,
  SoftbreakNode,
  StrongNode,
  TableAlign,
  TableCellNode,
  TableNode,
  TableRowNode,
  TextNode,
  ThematicBreakNode,
  ValidationContext,
  VideoNode,
} from './types.ts';

const PROFILES: readonly string[] = ['body', 'summary'];
const VERSION = /^(0|[1-9][0-9]{0,8})\.(0|[1-9][0-9]{0,8})$/;

/** Control characters other than TAB and LF, and unpaired surrogates (§2.3). */
const FORBIDDEN =
  // eslint-disable-next-line no-control-regex -- matches the control characters that must not occur
  /[\u0000-\u0008\u000b-\u001f\u007f-\u009f]|[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g;

function supportsVersion(requested: string): boolean {
  const m = VERSION.exec(requested);
  if (m === null) return false;
  return Number(m[1]) === 1 && Number(m[2]) <= 0;
}

/**
 * Parses a Noetelia Markdown source (§1): layer 1 yields the normalized AST or located syntax
 * errors; when `options.context` is given and layer 1 found no error, layer 2 checks references
 * (§7.3). The result is a pure function of source, profile, dialect version and context.
 *
 * @throws SourceTooLargeError when the source exceeds `options.maxSourceLength`.
 */
export function parse(source: string, options: ParseOptions = {}): ParseResult {
  const profile: Profile = options.profile ?? 'body';
  if (!PROFILES.includes(profile)) throw new TypeError(`unknown profile: ${profile}`);
  const limit = options.maxSourceLength ?? DEFAULT_MAX_SOURCE_LENGTH;
  if (source.length > limit) throw new SourceTooLargeError(source.length, limit);

  const requested = options.dialectVersion ?? DIALECT_VERSION;
  if (!supportsVersion(requested)) {
    const error = toParseError(
      { code: 'unsupported_dialect_version', start: 0, end: 0, details: { requested } },
      new Locator(''),
    );
    return { ok: false, errors: [error], errors_truncated: false };
  }

  // §2.2: CRLF and lone CR become LF; a byte-order mark is not part of the text
  const normalized = (source.startsWith('\uFEFF') ? source.slice(1) : source).replace(
    /\r\n?/g,
    '\n',
  );
  const sink = new ErrorSink();
  for (const m of normalized.matchAll(FORBIDDEN)) {
    sink.add({ code: 'invalid_character', start: m.index, end: m.index + 1 });
  }
  // a forbidden character is "an ordinary non-whitespace character" for every other check (§2.3)
  const text = normalized.replace(FORBIDDEN, 'a');

  const run: Run = { profile, sink, ids: new Set(), refs: [] };
  const children = new BlockParser(text, run).parse();
  if (sink.isEmpty && options.context !== undefined) {
    checkReferences(run.refs, options.context, sink);
  }
  if (!sink.isEmpty) {
    const locator = new Locator(text);
    return {
      ok: false,
      errors: sink.kept.map((e) => toParseError(e, locator)),
      errors_truncated: sink.truncated,
    };
  }
  const ast: DocumentNode = { type: 'document', dialect_version: requested, profile, children };
  return { ok: true, ast };
}
