// Citations as text (spec/markdown/noetelia-markdown-1.md §5, provenance-1.md §2): finding the
// `:cite{…}` directives of a document so that one use of a source can be edited in context, and
// writing a citation back. The parser of `@noetelia/content` stays authoritative on save; this
// reads only what the editor needs to offer "Edit citation" and rewrites only the attribute list of
// the citation that was chosen, so the label and the text around it are never touched.

export type CiteKind = 'quote' | 'paraphrase' | 'synthesis';
export type Stance = 'supports' | 'contradicts' | 'qualifies' | 'background';

export const LOCATOR_KEYS = [
  'pages',
  'chapter',
  'section',
  'figure',
  'table',
  'paragraph',
  'timestamp',
] as const;
export type LocatorKey = (typeof LOCATOR_KEYS)[number];
export type Locator = Partial<Record<LocatorKey, string>>;

export interface CitationSourceRef {
  readonly sourceId: string;
  readonly locator: Locator;
}

export interface CitationDirective {
  /** Offsets in the document (UTF-16 code units): the whole directive, `:cite[label]{…}`. */
  readonly from: number;
  readonly to: number;
  /** The `{…}` attribute list, braces included. */
  readonly attrsFrom: number;
  readonly attrsTo: number;
  readonly line: number;
  readonly label: string | null;
  readonly id: string;
  readonly kind: CiteKind;
  readonly stance: Stance;
  readonly sources: readonly CitationSourceRef[];
  readonly passage: string | null;
  readonly note: string | null;
}

const SOURCE_URI = /^noetelia:source\/([0-9a-fA-F-]{36})(?:#(.*))?$/u;

/** `pages=12..14&chapter=Two` to a map; unknown or malformed pairs are dropped (the server judges). */
export function parseLocator(fragment: string | undefined): Locator {
  const locator: Locator = {};
  if (fragment === undefined || fragment === '') return locator;
  for (const pair of fragment.split('&')) {
    const at = pair.indexOf('=');
    if (at <= 0) continue;
    const key = pair.slice(0, at);
    if (!(LOCATOR_KEYS as readonly string[]).includes(key)) continue;
    try {
      locator[key as LocatorKey] = decodeURIComponent(pair.slice(at + 1));
    } catch {
      // malformed percent-encoding: leave this key out
    }
  }
  return locator;
}

/** The locator as the fragment after `#`, in the order of the registry, values percent-encoded. */
export function formatLocator(locator: Locator): string {
  return LOCATOR_KEYS.filter((key) => (locator[key] ?? '').trim() !== '')
    .map((key) => `${key}=${encodeURIComponent((locator[key] ?? '').trim())}`)
    .join('&');
}

export function locatorSummary(locator: Locator): string {
  const parts: string[] = [];
  if (locator.pages !== undefined) parts.push(`p. ${locator.pages}`);
  for (const key of LOCATOR_KEYS) {
    if (key === 'pages') continue;
    const value = locator[key];
    if (value !== undefined && value !== '') parts.push(`${key} ${value}`);
  }
  return parts.join(', ');
}

// --- scanning -------------------------------------------------------------------------------------

export interface ParsedAttributes {
  readonly attrs: Map<string, string[]>;
  readonly end: number;
}

/**
 * Parses `{key=value key="quoted \"value\""}` starting at the `{`; `undefined` if it is not well
 * formed. With `flags`, a key without a value (`decorative`) is accepted and has the value `''`.
 */
export function parseAttributes(
  text: string,
  open: number,
  options: { flags?: boolean } = {},
): ParsedAttributes | undefined {
  const attrs = new Map<string, string[]>();
  let at = open + 1;
  for (;;) {
    while (at < text.length && /[ \t]/u.test(text.charAt(at))) at += 1;
    if (at >= text.length || text.charAt(at) === '\n') return undefined;
    if (text.charAt(at) === '}') return { attrs, end: at + 1 };
    const keyStart = at;
    while (at < text.length && /[A-Za-z0-9_-]/u.test(text.charAt(at))) at += 1;
    const key = text.slice(keyStart, at);
    if (key === '') return undefined;
    if (text.charAt(at) !== '=') {
      const next = text.charAt(at);
      if (options.flags === true && (next === '}' || next === ' ' || next === '\t')) {
        attrs.set(key, [...(attrs.get(key) ?? []), '']);
        continue;
      }
      return undefined;
    }
    at += 1;
    let value = '';
    if (text.charAt(at) === '"') {
      at += 1;
      for (;;) {
        if (at >= text.length || text.charAt(at) === '\n') return undefined;
        const char = text.charAt(at);
        if (char === '\\') {
          const next = text.charAt(at + 1);
          value += next === 'n' ? '\n' : next;
          at += 2;
        } else if (char === '"') {
          at += 1;
          break;
        } else {
          value += char;
          at += 1;
        }
      }
    } else {
      const valueStart = at;
      while (at < text.length && !/[\s}]/u.test(text.charAt(at))) at += 1;
      value = text.slice(valueStart, at);
    }
    attrs.set(key, [...(attrs.get(key) ?? []), value]);
  }
}

/** The end of a `[label]` that starts at `open`, with nested brackets and `\` escapes. */
export function labelEnd(text: string, open: number): number | undefined {
  let depth = 0;
  for (let at = open; at < text.length; at += 1) {
    const char = text.charAt(at);
    if (char === '\n') return undefined;
    if (char === '\\') at += 1;
    else if (char === '[') depth += 1;
    else if (char === ']') {
      depth -= 1;
      if (depth === 0) return at + 1;
    }
  }
  return undefined;
}

/** A label as typed: the `\` escapes of `\`, `[` and `]` taken out. */
export function unescapeLabel(label: string): string {
  return label.replace(/\\([\\[\]])/gu, '$1');
}

/** Blanks out code spans, so a `:cite` that is only shown as code is not found. */
function maskInlineCode(line: string): string {
  return line.replace(/(`+)[^`]*?\1/gu, (span) => ' '.repeat(span.length));
}

const kindOf = (value: string | undefined): CiteKind =>
  value === 'quote' || value === 'synthesis' ? value : 'paraphrase';
const stanceOf = (value: string | undefined): Stance =>
  value === 'contradicts' || value === 'qualifies' || value === 'background' ? value : 'supports';

/** Every well-formed citation directive outside fenced code, in document order. */
export function findCitations(source: string): CitationDirective[] {
  const found: CitationDirective[] = [];
  let offset = 0;
  let fence: { char: string; size: number } | null = null;
  const lines = source.split('\n');
  lines.forEach((raw, lineIndex) => {
    const start = offset;
    offset += raw.length + 1;
    const marker = /^ {0,3}(`{3,}|~{3,})/u.exec(raw)?.[1];
    if (fence !== null) {
      // A closing fence: the same character, at least as long as the opening one, nothing else.
      if (
        marker !== undefined &&
        marker.startsWith(fence.char) &&
        marker.length >= fence.size &&
        raw.trim().length === marker.length
      ) {
        fence = null;
      }
      return;
    }
    if (marker !== undefined) {
      fence = { char: marker.charAt(0), size: marker.length };
      return;
    }
    const line = maskInlineCode(raw);
    let from = line.indexOf(':cite');
    while (from !== -1) {
      const before = from > 0 ? line.charAt(from - 1) : '';
      const after = line.charAt(from + 5);
      const escaped = before === '\\';
      const blockForm = before === ':' && from === 1 && line.startsWith(':');
      if (!escaped && (before !== ':' || blockForm) && (after === '[' || after === '{')) {
        let cursor = from + 5;
        let label: string | null = null;
        if (after === '[') {
          const end = labelEnd(line, cursor);
          if (end === undefined) {
            from = line.indexOf(':cite', from + 5);
            continue;
          }
          label = raw.slice(cursor + 1, end - 1);
          cursor = end;
        }
        if (line.charAt(cursor) === '{') {
          const parsed = parseAttributes(raw, cursor);
          if (parsed !== undefined) {
            const id = parsed.attrs.get('id')?.[0];
            const sources: CitationSourceRef[] = [];
            for (const value of parsed.attrs.get('src') ?? []) {
              const match = SOURCE_URI.exec(value);
              if (match?.[1] !== undefined) {
                sources.push({ sourceId: match[1].toLowerCase(), locator: parseLocator(match[2]) });
              }
            }
            if (id !== undefined && sources.length > 0) {
              const directiveFrom = blockForm ? from - 1 : from;
              found.push({
                from: start + directiveFrom,
                to: start + parsed.end,
                attrsFrom: start + cursor,
                attrsTo: start + parsed.end,
                line: lineIndex + 1,
                label,
                id,
                kind: kindOf(parsed.attrs.get('kind')?.[0]),
                stance: stanceOf(parsed.attrs.get('stance')?.[0]),
                sources,
                passage: parsed.attrs.get('passage')?.[0] ?? null,
                note: parsed.attrs.get('note')?.[0] ?? null,
              });
            }
            from = line.indexOf(':cite', parsed.end);
            continue;
          }
        }
      }
      from = line.indexOf(':cite', from + 5);
    }
  });
  return found;
}

/**
 * Does running text of the same paragraph stand before the offset? A citation without text of its
 * own supports that text (provenance-1 §3.2); with none it is `citation_missing_anchor`. Headings,
 * directive lines and code fences are not paragraph text, and a blank line ends the paragraph.
 */
export function hasPrecedingText(source: string, offset: number): boolean {
  const before = source.slice(0, offset);
  const paragraph = before.split(/\n[ \t]*\n/u).pop() ?? '';
  return paragraph.split('\n').some((line) => {
    const text = line.trim();
    return text !== '' && !/^(#{1,6}\s|:{2,}|`{3,}|~{3,})/u.test(text);
  });
}

const HEADING_LINE = /^ {0,3}#{1,6}(?:[ \t]|$)/u;
const FENCE_LINE = /^ {0,3}(`{3,}|~{3,})/u;
const MATH_LINE = /^ {0,3}\$\$[ \t]*$/u;

/**
 * True when the offset is in the introduction: the text before the first heading (the TL;DR) or a
 * document without any heading. The summary profile allows no directive there, so a citation, a
 * claim, a callout or an image placed in it is `directive_context` (NMD-E020). Fenced code and
 * `$$` math lines do not count as headings, the same rule the document parser applies.
 */
export function inIntroduction(source: string, offset: number): boolean {
  let position = 0;
  let fence: { char: string; length: number } | null = null;
  let math = false;
  for (const line of source.split('\n')) {
    if (fence !== null) {
      const close = FENCE_LINE.exec(line);
      if (
        close?.[1] !== undefined &&
        /^ {0,3}[`~]+[ \t]*$/u.test(line) &&
        close[1].startsWith(fence.char) &&
        close[1].length >= fence.length
      ) {
        fence = null;
      }
    } else if (math) {
      if (MATH_LINE.test(line)) math = false;
    } else {
      const open = FENCE_LINE.exec(line);
      if (open?.[1] !== undefined) fence = { char: open[1].charAt(0), length: open[1].length };
      else if (MATH_LINE.test(line)) math = true;
      else if (HEADING_LINE.test(line)) return offset < position;
    }
    position += line.length + 1;
  }
  return true;
}

/** The citation whose directive contains the offset, if any. */
export function citationAt(source: string, offset: number): CitationDirective | undefined {
  return findCitations(source).find((c) => offset >= c.from && offset <= c.to);
}

// --- writing --------------------------------------------------------------------------------------

export interface CitationValues {
  readonly id: string;
  readonly kind: CiteKind;
  readonly stance: Stance;
  readonly sources: readonly CitationSourceRef[];
  readonly passage: string | null;
  readonly note: string | null;
}

const quote = (text: string): string =>
  `"${text.replace(/\\/gu, '\\\\').replace(/"/gu, '\\"').replace(/\n/gu, '\\n')}"`;

/** The `{…}` attribute list of a citation. */
export function formatAttributes(values: CitationValues): string {
  const parts = [`id=${values.id}`, `kind=${values.kind}`];
  if (values.stance !== 'supports') parts.push(`stance=${values.stance}`);
  for (const source of values.sources) {
    const fragment = formatLocator(source.locator);
    parts.push(
      `src=${quote(`noetelia:source/${source.sourceId}${fragment === '' ? '' : `#${fragment}`}`)}`,
    );
  }
  if (values.passage !== null && values.passage !== '')
    parts.push(`passage=${quote(values.passage)}`);
  if (values.note !== null && values.note !== '') parts.push(`note=${quote(values.note)}`);
  return `{${parts.join(' ')}}`;
}

/** A whole new citation, with or without a label (the text it supports). */
export function formatCitation(values: CitationValues, label: string | null): string {
  const attrs = formatAttributes(values);
  return label === null || label === '' ? `:cite${attrs}` : `:cite[${label}]${attrs}`;
}
