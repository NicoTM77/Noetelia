// The inserts of the editor that have a dialog, found again in the text: a citation, a claim, a
// callout (also the collapsible one), an image, audio or video, and an internal link. The Insert
// menu writes them as Markdown directives; this reads them back so the SAME dialog can be opened
// on an existing one and rewrite only that insert (docs/design/knowledge-ui/README.md §4.3). The
// parser of `@noetelia/content` stays authoritative on save: nothing here decides validity, and an
// insert this scan cannot read safely is simply not offered for editing in a dialog.
import {
  findCitations,
  labelEnd,
  parseAttributes,
  unescapeLabel,
  type CitationDirective,
} from './citations.ts';

export type CalloutKind = 'note' | 'tip' | 'warning' | 'important';
export type MediaDirective = 'image' | 'audio' | 'video';

interface Located {
  /** Offsets in the document (UTF-16 code units) of the whole insert. */
  readonly from: number;
  readonly to: number;
  readonly line: number;
}

export interface CitationInsert extends Located {
  readonly type: 'citation';
  readonly citation: CitationDirective;
}

export interface ClaimInsert extends Located {
  readonly type: 'claim';
  /** The label between the brackets, as written, and where it is. */
  readonly labelFrom: number;
  readonly labelTo: number;
  readonly statement: string;
  /** False when the statement holds other directives: its text is edited in the source. */
  readonly editable: boolean;
}

export interface CalloutInsert extends Located {
  readonly type: 'callout';
  readonly kind: CalloutKind;
  readonly text: string;
  /** The title of the `details` block around the callout (the collapsible form), if any. */
  readonly collapsibleTitle: string | null;
  /**
   * The callout's own title (`:::callout[Title]{…}`, noetelia-markdown-1 §5), exactly as written
   * (escapes kept), or null. The Insert dialog has no field for it, so editing carries it through.
   */
  readonly label: string | null;
  /** Colons of the callout fence; the `details` fence around it is one more. */
  readonly fence: number;
}

export interface MediaInsert extends Located {
  readonly type: 'media';
  readonly directive: MediaDirective;
  readonly attrsFrom: number;
  readonly attrsTo: number;
  /** `alt` of an image, `title` of audio and video. */
  readonly text: string;
  readonly decorative: boolean;
  readonly attributes: readonly (readonly [string, string | true])[];
}

export interface LinkInsert extends Located {
  readonly type: 'link';
  readonly label: string;
  readonly target: { readonly kind: 'article' | 'section'; readonly id: string };
  /** The range of `noetelia:kind/id` inside the parentheses. */
  readonly targetFrom: number;
  readonly targetTo: number;
}

export type EditableInsert =
  CitationInsert | ClaimInsert | CalloutInsert | MediaInsert | LinkInsert;

export type InsertType = EditableInsert['type'];

interface Line {
  readonly text: string;
  readonly start: number;
  readonly number: number;
  /** Inside a fenced code block (the fences included): nothing in it is an insert. */
  readonly code: boolean;
}

function splitLines(source: string): Line[] {
  const lines: Line[] = [];
  let offset = 0;
  let fence: { char: string; size: number } | null = null;
  source.split('\n').forEach((text, index) => {
    const marker = /^ {0,3}(`{3,}|~{3,})/u.exec(text)?.[1];
    let code = fence !== null;
    if (fence !== null) {
      if (
        marker !== undefined &&
        marker.startsWith(fence.char) &&
        marker.length >= fence.size &&
        text.trim().length === marker.length
      ) {
        fence = null;
      }
    } else if (marker !== undefined) {
      fence = { char: marker.charAt(0), size: marker.length };
      code = true;
    }
    lines.push({ text, start: offset, number: index + 1, code });
    offset += text.length + 1;
  });
  return lines;
}

const OPEN = /^( {0,3})(:{3,})([a-z][a-z0-9_-]*)(.*)$/u;
const CLOSE = /^ {0,3}(:{3,})[ \t]*$/u;
const CALLOUT_KINDS: ReadonlySet<string> = new Set(['note', 'tip', 'warning', 'important']);

interface Container {
  readonly name: string;
  readonly colons: number;
  readonly open: number;
  readonly close: number;
  readonly label: string | null;
  readonly attrs: Map<string, string[]>;
}

/** Name, label and attributes of what follows a container's name on its opening line. */
function openingRest(rest: string): { label: string | null; attrs: Map<string, string[]> } | null {
  let at = 0;
  let label: string | null = null;
  if (rest.startsWith('[')) {
    const end = labelEnd(rest, 0);
    if (end === undefined) return null;
    label = rest.slice(1, end - 1);
    at = end;
  }
  while (rest.charAt(at) === ' ') at += 1;
  if (at >= rest.length) return { label, attrs: new Map<string, string[]>() };
  if (rest.charAt(at) !== '{') return null;
  const parsed = parseAttributes(rest, at, { flags: true });
  if (parsed === undefined || rest.slice(parsed.end).trim() !== '') return null;
  return { label, attrs: parsed.attrs };
}

function containers(lines: readonly Line[]): Container[] {
  const done: Container[] = [];
  const open: {
    name: string;
    colons: number;
    at: number;
    label: string | null;
    attrs: Map<string, string[]>;
  }[] = [];
  lines.forEach((line, index) => {
    if (line.code) return;
    const close = CLOSE.exec(line.text);
    if (close?.[1] !== undefined) {
      const top = open[open.length - 1];
      if (top?.colons === close[1].length) {
        open.pop();
        done.push({
          name: top.name,
          colons: top.colons,
          open: top.at,
          close: index,
          label: top.label,
          attrs: top.attrs,
        });
      }
      return;
    }
    const match = OPEN.exec(line.text);
    if (match?.[2] === undefined || match[3] === undefined) return;
    const rest = openingRest(match[4] ?? '');
    open.push({
      name: match[3],
      colons: match[2].length,
      at: index,
      label: rest?.label ?? null,
      attrs: rest?.attrs ?? new Map<string, string[]>(),
    });
  });
  return done;
}

const endOf = (line: Line): number => line.start + line.text.length;

function calloutInserts(lines: readonly Line[]): CalloutInsert[] {
  const found: CalloutInsert[] = [];
  const all = containers(lines);
  for (const callout of all) {
    if (callout.name !== 'callout') continue;
    const kindValue = callout.attrs.get('kind')?.[0] ?? 'note';
    if (!CALLOUT_KINDS.has(kindValue)) continue;
    const first = lines[callout.open];
    const last = lines[callout.close];
    if (first === undefined || last === undefined) continue;
    // The collapsible form: a `details` block whose only content is this callout.
    const wrapper = all.find(
      (c) =>
        c.name === 'details' &&
        c.colons === callout.colons + 1 &&
        c.open === callout.open - 1 &&
        c.close === callout.close + 1,
    );
    const outerFirst = wrapper === undefined ? first : (lines[wrapper.open] ?? first);
    const outerLast = wrapper === undefined ? last : (lines[wrapper.close] ?? last);
    found.push({
      type: 'callout',
      from: outerFirst.start,
      to: endOf(outerLast),
      line: outerFirst.number,
      kind: kindValue as CalloutKind,
      text: lines
        .slice(callout.open + 1, callout.close)
        .map((l) => l.text)
        .join('\n'),
      collapsibleTitle: wrapper === undefined ? null : unescapeLabel(wrapper.label ?? ''),
      label: callout.label,
      fence: callout.colons,
    });
  }
  return found;
}

const MEDIA_LINE = /^( {0,3})::(image|audio|video)(.*?)[ \t]*$/u;

function mediaInserts(lines: readonly Line[]): MediaInsert[] {
  const found: MediaInsert[] = [];
  for (const line of lines) {
    if (line.code) continue;
    const match = MEDIA_LINE.exec(line.text);
    if (match?.[2] === undefined) continue;
    const directive = match[2] as MediaDirective;
    const rest = match[3] ?? '';
    const base = (match[1] ?? '').length + 2 + directive.length;
    let at = 0;
    if (rest.startsWith('[')) {
      const end = labelEnd(rest, 0);
      if (end === undefined) continue;
      at = end;
    }
    if (rest.charAt(at) !== '{') continue;
    const parsed = parseAttributes(line.text, base + at, { flags: true });
    if (parsed === undefined || line.text.slice(parsed.end).trim() !== '') continue;
    const attributes: (readonly [string, string | true])[] = [];
    for (const [key, values] of parsed.attrs) {
      for (const value of values)
        attributes.push([key, value === '' && key === 'decorative' ? true : value]);
    }
    const textKey = directive === 'image' ? 'alt' : 'title';
    found.push({
      type: 'media',
      directive,
      from: line.start,
      to: endOf(line),
      line: line.number,
      attrsFrom: line.start + base + at,
      attrsTo: line.start + parsed.end,
      text: parsed.attrs.get(textKey)?.[0] ?? '',
      decorative: parsed.attrs.has('decorative'),
      attributes,
    });
  }
  return found;
}

const CLAIM = /(?<![:\w\\]):claim\[/gu;
const NESTED_DIRECTIVE = /(?<![:\w\\]):[a-z][a-z0-9_-]*[[{]/u;

function claimInserts(lines: readonly Line[]): ClaimInsert[] {
  const found: ClaimInsert[] = [];
  for (const line of lines) {
    if (line.code) continue;
    for (const match of line.text.matchAll(CLAIM)) {
      const open = match.index + 6;
      const end = labelEnd(line.text, open);
      if (end === undefined || line.text.charAt(end) !== '{') continue;
      const parsed = parseAttributes(line.text, end);
      if (parsed?.attrs.get('id')?.[0] === undefined) continue;
      const raw = line.text.slice(open + 1, end - 1);
      found.push({
        type: 'claim',
        from: line.start + match.index,
        to: line.start + parsed.end,
        line: line.number,
        labelFrom: line.start + open + 1,
        labelTo: line.start + end - 1,
        statement: unescapeLabel(raw),
        editable: !NESTED_DIRECTIVE.test(raw),
      });
    }
  }
  return found;
}

const LINK = /\[((?:[^\][\\]|\\.)*)\]\((noetelia:(article|section)\/([0-9a-f-]{36}))\)/gu;

function linkInserts(lines: readonly Line[]): LinkInsert[] {
  const found: LinkInsert[] = [];
  for (const line of lines) {
    if (line.code) continue;
    for (const match of line.text.matchAll(LINK)) {
      const uri = match[2];
      const kind = match[3];
      const id = match[4];
      if (uri === undefined || (kind !== 'article' && kind !== 'section') || id === undefined) {
        continue;
      }
      const targetFrom = line.start + match.index + match[0].length - 1 - uri.length;
      found.push({
        type: 'link',
        from: line.start + match.index,
        to: line.start + match.index + match[0].length,
        line: line.number,
        label: unescapeLabel(match[1] ?? ''),
        target: { kind, id },
        targetFrom,
        targetTo: targetFrom + uri.length,
      });
    }
  }
  return found;
}

/** Every insert with a dialog, in document order. */
export function findInserts(source: string): EditableInsert[] {
  const lines = splitLines(source);
  const citations: CitationInsert[] = findCitations(source).map((citation) => ({
    type: 'citation',
    from: citation.from,
    to: citation.to,
    line: citation.line,
    citation,
  }));
  return [
    ...citations,
    ...claimInserts(lines),
    ...calloutInserts(lines),
    ...mediaInserts(lines),
    ...linkInserts(lines),
  ].sort((a, b) => a.from - b.from || b.to - a.to);
}

/**
 * The insert under the cursor: the innermost one that contains the offset (a citation inside a
 * callout is the citation), or `undefined`.
 */
export function insertAt(source: string, offset: number): EditableInsert | undefined {
  const containing = findInserts(source).filter((i) => offset >= i.from && offset <= i.to);
  return containing.sort((a, b) => a.to - a.from - (b.to - b.from))[0];
}

// --- writing ---------------------------------------------------------------------------------------

const ATTRIBUTE_BARE = /^[A-Za-z0-9_.-]+$/u;

function quoted(value: string): string {
  return `"${value.replace(/\\/gu, '\\\\').replace(/"/gu, '\\"').replace(/\n/gu, '\\n')}"`;
}

/**
 * The `{…}` list of a media directive with the changed text (`alt` or `title`) or the decorative
 * flag; every other attribute (the media, attribution, licence) is written back as it was.
 */
export function mediaAttributes(
  insert: MediaInsert,
  change: { text: string; decorative: boolean },
): string {
  const textKey = insert.directive === 'image' ? 'alt' : 'title';
  const parts: string[] = [];
  let wrote = false;
  for (const [key, value] of insert.attributes) {
    if (key === 'alt' || key === 'title' || key === 'decorative') continue;
    parts.push(
      value === true
        ? key
        : `${key}=${ATTRIBUTE_BARE.test(value) && key === 'media' ? value : quoted(value)}`,
    );
  }
  if (insert.directive === 'image' && change.decorative) {
    parts.push('decorative');
    wrote = true;
  }
  if (!wrote) parts.push(`${textKey}=${quoted(change.text.trim())}`);
  return `{${parts.join(' ')}}`;
}

/** The callout (and its collapsible wrapper) as Markdown, without surrounding blank lines. */
export function calloutBlock(
  kind: CalloutKind,
  text: string,
  collapsible: { title: string } | null,
  fence = 3,
  placeholder = '',
  label: string | null = null,
): string {
  const body = text.trim() === '' ? placeholder : text.trim();
  const inner = ':'.repeat(fence);
  const own = label === null ? '' : `[${label}]`;
  const core = `${inner}callout${own}{kind=${kind}}\n${body}\n${inner}`;
  if (collapsible === null) return core;
  const outer = ':'.repeat(fence + 1);
  const title = collapsible.title
    .trim()
    .replace(/\\/gu, '\\\\')
    .replace(/\[/gu, '\\[')
    .replace(/\]/gu, '\\]')
    .replace(/\s*\n\s*/gu, ' ');
  return `${outer}details[${title}]\n${core}\n${outer}`;
}
