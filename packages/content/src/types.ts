// Public types of the Noetelia Markdown parser: normalized AST, located errors, options.
// Contract owners: spec/schemas/content/ast.schema.json, validation-error.schema.json,
// validation-context.schema.json (spec/markdown/noetelia-markdown-1.md §6, §7).

export type Profile = 'body' | 'summary';

// ---------------------------------------------------------------- AST (noetelia-markdown-1.md §6)

export interface TextNode {
  type: 'text';
  value: string;
}
export interface EmphasisNode {
  type: 'emphasis';
  children: InlineNode[];
}
export interface StrongNode {
  type: 'strong';
  children: InlineNode[];
}
export interface CodeNode {
  type: 'code';
  value: string;
}
export interface MathInlineNode {
  type: 'math_inline';
  tex: string;
}
export interface LinkNode {
  type: 'link';
  url: string;
  children: InlineNode[];
}
export type InternalLinkKind = 'article' | 'section' | 'objective' | 'source' | 'path';
export interface InternalLinkNode {
  type: 'internal_link';
  target: { kind: InternalLinkKind; id: string };
  children: InlineNode[];
}
export interface SoftbreakNode {
  type: 'softbreak';
}
export interface HardbreakNode {
  type: 'hardbreak';
}
export interface ClaimSpanNode {
  type: 'claim_span';
  id: string;
  children: InlineNode[];
}

export type CitationKind = 'quote' | 'paraphrase' | 'synthesis';
export type CitationStance = 'supports' | 'contradicts' | 'qualifies' | 'background';

export interface Locator {
  pages?: { from: string; to: string | null };
  chapter?: string;
  section?: string;
  figure?: string;
  table?: string;
  paragraph?: string;
  timestamp?: { start: number; end: number | null };
}
export interface CitationSource {
  source_id: string;
  locator: Locator | null;
}
export type CitationTarget = { type: 'section' } | { type: 'claim'; id: string };
export interface CitationFields {
  id: string;
  kind: CitationKind;
  stance: CitationStance;
  sources: CitationSource[];
  passage: string | null;
  note: string | null;
  target: CitationTarget;
  anchor: { start: number; end: number };
}
export interface CitationNode extends CitationFields {
  type: 'citation';
}
export interface CitationBlockNode extends CitationFields {
  type: 'citation_block';
}

export type InlineNode =
  | TextNode
  | EmphasisNode
  | StrongNode
  | CodeNode
  | MathInlineNode
  | LinkNode
  | InternalLinkNode
  | SoftbreakNode
  | HardbreakNode
  | ClaimSpanNode
  | CitationNode;

export interface ParagraphNode {
  type: 'paragraph';
  children: InlineNode[];
}
export interface BlockquoteNode {
  type: 'blockquote';
  children: BlockNode[];
}
export interface ListItemNode {
  type: 'list_item';
  children: BlockNode[];
}
export interface ListNode {
  type: 'list';
  ordered: boolean;
  start: number | null;
  tight: boolean;
  children: ListItemNode[];
}
export interface CodeBlockNode {
  type: 'code_block';
  lang: string | null;
  value: string;
}
export interface MathBlockNode {
  type: 'math_block';
  tex: string;
}
export type TableAlign = 'left' | 'center' | 'right' | null;
export interface TableCellNode {
  type: 'table_cell';
  children: InlineNode[];
}
export interface TableRowNode {
  type: 'table_row';
  header: boolean;
  children: TableCellNode[];
}
export interface TableNode {
  type: 'table';
  align: TableAlign[];
  children: TableRowNode[];
}
export interface ThematicBreakNode {
  type: 'thematic_break';
}
export type CalloutKind = 'note' | 'tip' | 'warning' | 'important';
export interface CalloutNode {
  type: 'callout';
  kind: CalloutKind;
  title: InlineNode[];
  children: BlockNode[];
}
export interface DetailsNode {
  type: 'details';
  summary: InlineNode[];
  children: BlockNode[];
}
export interface ClaimBlockNode {
  type: 'claim_block';
  id: string;
  children: BlockNode[];
}
export interface ImageNode {
  type: 'image';
  media_id: string;
  alt: string | null;
  decorative: boolean;
  caption: InlineNode[];
  attribution: string | null;
  licence: string | null;
}
export interface AudioNode {
  type: 'audio';
  media_id: string;
  title: string;
  caption: InlineNode[];
}
export interface VideoNode {
  type: 'video';
  media_id: string | null;
  url: string | null;
  title: string;
  caption: InlineNode[];
}

export type BlockNode =
  | ParagraphNode
  | BlockquoteNode
  | ListNode
  | CodeBlockNode
  | MathBlockNode
  | TableNode
  | ThematicBreakNode
  | CalloutNode
  | DetailsNode
  | ClaimBlockNode
  | ImageNode
  | AudioNode
  | VideoNode
  | CitationBlockNode;

export interface DocumentNode {
  type: 'document';
  dialect_version: string;
  profile: Profile;
  children: BlockNode[];
}

// ---------------------------------------------------------------- located errors (§7)

export type ErrorCode =
  | 'invalid_character'
  | 'limit_exceeded'
  | 'unsupported_dialect_version'
  | 'profile_violation'
  | 'raw_html'
  | 'heading_not_allowed'
  | 'indented_code_not_allowed'
  | 'markdown_image_not_allowed'
  | 'reference_definition_not_allowed'
  | 'link_title_not_allowed'
  | 'url_scheme_not_allowed'
  | 'invalid_url'
  | 'invalid_internal_link'
  | 'unterminated_fence'
  | 'invalid_code_info'
  | 'unterminated_math_block'
  | 'table_column_mismatch'
  | 'unknown_directive'
  | 'malformed_directive'
  | 'directive_context'
  | 'unterminated_container'
  | 'unknown_attribute'
  | 'missing_attribute'
  | 'invalid_attribute_value'
  | 'duplicate_attribute'
  | 'conflicting_attributes'
  | 'missing_label'
  | 'duplicate_id'
  | 'nested_claim'
  | 'citation_missing_anchor'
  | 'citation_sources_count'
  | 'citation_passage'
  | 'invalid_source_reference'
  | 'invalid_locator'
  | 'unknown_reference'
  | 'media_kind_mismatch'
  | 'video_provider_not_allowed'
  | 'id_conflict';

/** Position in the normalized source; `line`/`column` 1-based, `offset` 0-based, all in code points. */
export interface Position {
  line: number;
  column: number;
  offset: number;
}
export interface ErrorLocation {
  start: Position;
  end: Position;
}
export type ErrorDetails = Record<string, string | number | string[]>;

export interface ParseError {
  code: ErrorCode;
  /** Stable rule identifier `NMD-Exxx` (§7.4). */
  rule: string;
  /** Informative English text; not part of the contract. */
  message: string;
  /** Informative remedy; not part of the contract. */
  hint: string | null;
  location: ErrorLocation;
  details?: ErrorDetails;
}

export type ParseResult =
  { ok: true; ast: DocumentNode } | { ok: false; errors: ParseError[]; errors_truncated: boolean };

// ---------------------------------------------------------------- layer 2 context (§7.3)

export type MediaKind = 'image' | 'video' | 'audio';

/** Snapshot of application data for referential validation (`validation-context.schema.json`). */
export interface ValidationContext {
  section_id: string;
  known: {
    article: readonly string[];
    section: readonly string[];
    objective: readonly string[];
    source: readonly string[];
    path: readonly string[];
  };
  media: Readonly<Record<string, MediaKind>>;
  claims: Readonly<Record<string, string>>;
  citations: Readonly<Record<string, string>>;
  video_hosts: readonly string[];
}

export interface ParseOptions {
  /** Grammar profile; default `body`. */
  profile?: Profile;
  /** Dialect version the source declares (`major.minor`); default: the parser's own version. */
  dialectVersion?: string;
  /** Layer-2 snapshot. When given and layer 1 finds no error, references are checked (§7.3). */
  context?: ValidationContext;
  /**
   * Upper bound of the source length in UTF-16 code units (hostile-input guard). Default
   * `DEFAULT_MAX_SOURCE_LENGTH` (1 MiB, the REST default body limit); larger sources throw
   * `SourceTooLargeError` before any parsing.
   */
  maxSourceLength?: number;
}
