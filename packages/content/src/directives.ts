// Directive syntax (noetelia-markdown-1.md §5.1), registry (§5.2) and the check order of §7.2.

import type { Reporter, Run } from './run.ts';
import { cpLength, sliceText, srcEnd, srcStart } from './text.ts';
import type { InText } from './text.ts';
import type {
  CalloutKind,
  CitationKind,
  CitationSource,
  CitationStance,
  Locator,
  MediaKind,
  Profile,
} from './types.ts';
import { checkHttpsUrl, UUID7 } from './urls.ts';

export type DirForm = 'text' | 'leaf' | 'container';
export type MalformedReason =
  'fence_length' | 'unterminated_label' | 'attribute_syntax' | 'trailing_content' | 'stray_fence';

export interface Attribute {
  key: string;
  /** Decoded value; `null` for a flag (key without `=`). */
  value: string | null;
  /** Source range of `key` or `key=value` including quotes. */
  start: number;
  end: number;
}

export interface DirSyntax {
  name: string;
  form: DirForm;
  colons: number;
  headStart: number;
  headEnd: number;
  openStart: number;
  openEnd: number;
  label: InText | null;
  attrs: Attribute[];
}

export type Scan =
  | { ok: true; d: DirSyntax; end: number }
  | {
      ok: false;
      reason: Exclude<MalformedReason, 'stray_fence' | 'fence_length'>;
      headStart: number;
      headEnd: number;
      label: InText | null;
      end: number;
    };

// ---------------------------------------------------------------- scanning

/** Matching `]` of every `[` of a text (balanced, `\` escapes, never across a line end). */
export class BracketIndex {
  private match: Int32Array | null = null;
  private readonly s: string;

  constructor(s: string) {
    this.s = s;
  }

  closeOf(open: number): number {
    if (this.match === null) this.build();
    return this.match?.[open] ?? -1;
  }

  private build(): void {
    const s = this.s;
    const match = new Int32Array(s.length).fill(-1);
    const stack = new Int32Array(s.length);
    let sp = 0;
    for (let i = 0; i < s.length; i += 1) {
      const c = s.charCodeAt(i);
      if (c === 92) {
        if (s.charCodeAt(i + 1) !== 10) i += 1;
      } else if (c === 91) {
        stack[sp] = i;
        sp += 1;
      } else if (c === 93) {
        if (sp > 0) {
          sp -= 1;
          match[stack[sp] ?? 0] = i;
        }
      } else if (c === 10) {
        sp = 0;
      }
    }
    this.match = match;
  }
}

export function isNameStart(c: number): boolean {
  return c >= 97 && c <= 122;
}
export function isNameChar(c: number): boolean {
  return (c >= 97 && c <= 122) || (c >= 48 && c <= 57) || c === 95 || c === 45;
}
function isBareChar(c: number): boolean {
  return (
    (c >= 97 && c <= 122) ||
    (c >= 65 && c <= 90) ||
    (c >= 48 && c <= 57) ||
    c === 95 ||
    c === 46 ||
    c === 45
  );
}

function lineEnd(s: string, from: number): number {
  const e = s.indexOf('\n', from);
  return e < 0 ? s.length : e;
}

function scanAttributes(t: InText, open: number): { attrs: Attribute[]; end: number } | null {
  const s = t.text;
  const attrs: Attribute[] = [];
  let i = open + 1;
  for (;;) {
    while (s.charCodeAt(i) === 32) i += 1;
    if (i >= s.length || s.charCodeAt(i) === 10) return null;
    if (s.charCodeAt(i) === 125) return { attrs, end: i + 1 };
    if (!isNameStart(s.charCodeAt(i))) return null;
    const keyStart = i;
    i += 1;
    while (isNameChar(s.charCodeAt(i))) i += 1;
    const key = s.slice(keyStart, i);
    let value: string | null = null;
    if (s.charCodeAt(i) === 61) {
      i += 1;
      if (s.charCodeAt(i) === 34) {
        i += 1;
        let v = '';
        for (;;) {
          const c = s.charCodeAt(i);
          if (i >= s.length || c === 10) return null;
          if (c === 34) {
            i += 1;
            break;
          }
          if (c === 92) {
            const n = s.charAt(i + 1);
            if (n === '"' || n === '\\') v += n;
            else if (n === 'n') v += '\n';
            else return null;
            i += 2;
          } else {
            v += s.charAt(i);
            i += 1;
          }
        }
        value = v;
      } else {
        const vs = i;
        while (isBareChar(s.charCodeAt(i))) i += 1;
        if (i === vs) return null;
        value = s.slice(vs, i);
      }
    }
    const next = s.charCodeAt(i);
    if (next !== 32 && next !== 125) return null;
    attrs.push({ key, value, start: srcStart(t, keyStart), end: srcEnd(t, i) });
  }
}

/**
 * Scans `:name[label]{attributes}` (and the block forms) starting at the first colon `at`.
 * The caller has verified that a name follows. A text directive ends after its label/attributes;
 * a block directive extends to the end of the text and allows only trailing blanks.
 */
export function scanDirective(
  t: InText,
  at: number,
  form: DirForm,
  colons: number,
  brackets: BracketIndex,
): Scan {
  const s = t.text;
  let i = at + colons + 1;
  while (isNameChar(s.charCodeAt(i))) i += 1;
  const name = s.slice(at + colons, i);
  const headStart = srcStart(t, at);
  const headEnd = srcEnd(t, i);
  const eol = lineEnd(s, i);
  let label: InText | null = null;
  let attrs: Attribute[] = [];
  let last = i;
  if (s.charCodeAt(i) === 91) {
    const close = brackets.closeOf(i);
    if (close < 0) {
      return { ok: false, reason: 'unterminated_label', headStart, headEnd, label: null, end: eol };
    }
    label = sliceText(t, i + 1, close);
    i = close + 1;
    last = i;
  }
  if (s.charCodeAt(i) === 123) {
    const r = scanAttributes(t, i);
    if (r === null) {
      return { ok: false, reason: 'attribute_syntax', headStart, headEnd, label, end: eol };
    }
    attrs = r.attrs;
    i = r.end;
    last = i;
  }
  if (form !== 'text') {
    let j = i;
    while (s.charCodeAt(j) === 32 || s.charCodeAt(j) === 9) j += 1;
    if (j < eol) {
      return { ok: false, reason: 'trailing_content', headStart, headEnd, label, end: eol };
    }
    i = eol;
  }
  const d: DirSyntax = {
    name,
    form,
    colons,
    headStart,
    headEnd,
    openStart: srcStart(t, at),
    openEnd: srcEnd(t, last),
    label,
    attrs,
  };
  return { ok: true, d, end: i };
}

export function hasLabel(d: DirSyntax): boolean {
  return d.label !== null && d.label.text.trim() !== '';
}

// ---------------------------------------------------------------- registry

export type DirName = 'claim' | 'cite' | 'image' | 'audio' | 'video' | 'callout' | 'details';

interface Spec {
  forms: readonly DirForm[];
  attrs: readonly string[];
}

const SPECS: Readonly<Record<DirName, Spec>> = {
  claim: { forms: ['text', 'container'], attrs: ['id'] },
  cite: { forms: ['text', 'leaf'], attrs: ['id', 'kind', 'stance', 'src', 'passage', 'note'] },
  image: { forms: ['leaf'], attrs: ['media', 'alt', 'decorative', 'attribution', 'licence'] },
  audio: { forms: ['leaf'], attrs: ['media', 'title'] },
  video: { forms: ['leaf'], attrs: ['title', 'media', 'url'] },
  callout: { forms: ['container'], attrs: ['kind'] },
  details: { forms: ['container'], attrs: [] },
};

export function specOf(name: string): Spec | null {
  return Object.hasOwn(SPECS, name) ? SPECS[name as DirName] : null;
}

/** Placement of a directive for the checks 5.4-5.6 of §7.2. */
export interface Placement {
  profile: Profile;
  /** Inside a claim (claim label or claim container). */
  inClaim: boolean;
  /** Inside link text. */
  inLink: boolean;
  /** Inside the label of a non-cite directive (plain inline content). */
  plain: boolean;
  /** Inside the label of a wrapping `cite`. */
  inCiteLabel: boolean;
}

/** Checks 5.2-5.6: returns the registered name, or null after reporting the error. */
export function earlyChecks(d: DirSyntax, rep: Reporter, p: Placement): DirName | null {
  const spec = specOf(d.name);
  if (spec === null) {
    rep.add('unknown_directive', d.headStart, d.headEnd, { directive: d.name });
    return null;
  }
  const name = d.name as DirName;
  // A label where the registry lists none (`claim` container, `cite` leaf) is a wrong form too.
  const unlabelled =
    d.label !== null &&
    ((name === 'claim' && d.form === 'container') || (name === 'cite' && d.form === 'leaf'));
  if (!spec.forms.includes(d.form) || unlabelled) {
    rep.add('directive_context', d.headStart, d.headEnd, { directive: name, reason: 'wrong_form' });
    return null;
  }
  if (p.profile === 'summary') {
    rep.add('directive_context', d.headStart, d.headEnd, {
      directive: name,
      reason: 'not_allowed_in_profile',
    });
    return null;
  }
  if (name === 'claim' && p.inClaim) {
    rep.add('nested_claim', d.headStart, d.headEnd);
    return null;
  }
  if (d.form === 'text' && (p.inLink || p.plain || (p.inCiteLabel && name !== 'claim'))) {
    rep.add('directive_context', d.headStart, d.headEnd, {
      directive: name,
      reason: 'not_allowed_here',
    });
    return null;
  }
  return name;
}

export type DirData =
  | { name: 'claim'; id: string }
  | {
      name: 'cite';
      id: string;
      kind: CitationKind;
      stance: CitationStance;
      sources: CitationSource[];
      passage: string | null;
      note: string | null;
    }
  | {
      name: 'image';
      media: string;
      alt: string | null;
      decorative: boolean;
      attribution: string | null;
      licence: string | null;
    }
  | { name: 'audio'; media: string; title: string }
  | { name: 'video'; media: string | null; url: string | null; title: string }
  | { name: 'callout'; kind: CalloutKind }
  | { name: 'details' };

type ValueError =
  | { code: 'invalid_attribute_value' }
  | { code: 'invalid_source_reference' }
  | { code: 'invalid_locator'; reason: string; key?: string };

const CITATION_KINDS: readonly string[] = ['quote', 'paraphrase', 'synthesis'];
const STANCES: readonly string[] = ['supports', 'contradicts', 'qualifies', 'background'];
const CALLOUT_KINDS: readonly string[] = ['note', 'tip', 'warning', 'important'];

function lengthBetween(v: string, min: number, max: number, singleLine: boolean): boolean {
  if (singleLine && v.includes('\n')) return false;
  const n = cpLength(v);
  return n >= min && n <= max;
}

// ---------------------------------------------------------------- locators (provenance-1.md §2.3)

const LOCATOR_KEYS: readonly string[] = [
  'pages',
  'chapter',
  'section',
  'figure',
  'table',
  'paragraph',
  'timestamp',
];
const DECIMAL = /^[0-9]+(?:\.[0-9]+)?$/;
// eslint-disable-next-line no-control-regex -- matches the control characters that must not occur (§2.3)
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/;

function decodeLabel(raw: string): string | null {
  let decoded: string;
  try {
    decoded = decodeURIComponent(raw);
  } catch {
    return null;
  }
  if (CONTROL.test(decoded) || !lengthBetween(decoded, 1, 100, false)) return null;
  return decoded;
}

type LocatorResult = { locator: Locator } | { error: { reason: string; key?: string } };

export function parseLocator(fragment: string): LocatorResult {
  if (fragment === '') return { error: { reason: 'empty' } };
  const locator: Locator = {};
  const seen = new Set<string>();
  for (const pair of fragment.split('&')) {
    const eq = pair.indexOf('=');
    const key = eq < 0 ? pair : pair.slice(0, eq);
    if (pair === '' || key === '') return { error: { reason: 'invalid_value' } };
    if (!LOCATOR_KEYS.includes(key)) return { error: { reason: 'unknown_key', key } };
    if (seen.has(key)) return { error: { reason: 'duplicate_key', key } };
    seen.add(key);
    if (eq < 0) return { error: { reason: 'invalid_value', key } };
    const raw = pair.slice(eq + 1);
    const bad = { error: { reason: 'invalid_value', key } };
    if (key === 'pages') {
      const dots = raw.indexOf('..');
      const fromRaw = dots < 0 ? raw : raw.slice(0, dots);
      const toRaw = dots < 0 ? null : raw.slice(dots + 2);
      if (toRaw?.includes('..') === true) return bad;
      const from = decodeLabel(fromRaw);
      const to = toRaw === null ? null : decodeLabel(toRaw);
      if (from === null || (toRaw !== null && to === null)) return bad;
      locator.pages = { from, to };
    } else if (key === 'timestamp') {
      const dots = raw.indexOf('..');
      const startRaw = dots < 0 ? raw : raw.slice(0, dots);
      const endRaw = dots < 0 ? null : raw.slice(dots + 2);
      if (!DECIMAL.test(startRaw) || (endRaw !== null && !DECIMAL.test(endRaw))) return bad;
      const start = Number(startRaw);
      const end = endRaw === null ? null : Number(endRaw);
      if (!Number.isFinite(start) || (end !== null && !Number.isFinite(end))) return bad;
      if (end !== null && end < start) return { error: { reason: 'range_order', key } };
      locator.timestamp = { start, end };
    } else {
      const label = decodeLabel(raw);
      if (label === null) return bad;
      locator[key as 'chapter' | 'section' | 'figure' | 'table' | 'paragraph'] = label;
    }
  }
  return { locator };
}

const SOURCE_PREFIX = 'noetelia:source/';

function parseSourceValue(value: string): { id: string; locator: Locator | null } | ValueError {
  if (!value.startsWith(SOURCE_PREFIX)) return { code: 'invalid_source_reference' };
  const id = value.slice(SOURCE_PREFIX.length, SOURCE_PREFIX.length + 36);
  const rest = value.slice(SOURCE_PREFIX.length + 36);
  if (!UUID7.test(id) || (rest !== '' && !rest.startsWith('#'))) {
    return { code: 'invalid_source_reference' };
  }
  if (rest === '') return { id, locator: null };
  const parsed = parseLocator(rest.slice(1));
  if ('error' in parsed) return { code: 'invalid_locator', ...parsed.error };
  return { id, locator: parsed.locator };
}

// ---------------------------------------------------------------- late checks (5.7-5.12)

/**
 * Checks 5.7-5.12 of §7.2 for a directive that passed `earlyChecks`: the attribute walk, then
 * missing and conflicting attributes, the label, source count and passage. Reports the first
 * failure and returns null, or returns the validated data. Registers claim/citation ids and the
 * references of layer 2.
 */
export function lateChecks(d: DirSyntax, name: DirName, rep: Reporter, run: Run): DirData | null {
  const spec = SPECS[name];
  const seen = new Map<string, Attribute>();
  const sources: CitationSource[] = [];
  const values = new Map<string, string | null>();
  let srcCount = 0;

  for (const a of d.attrs) {
    const detail = { directive: name, attribute: a.key };
    if (!spec.attrs.includes(a.key)) {
      rep.add('unknown_attribute', a.start, a.end, detail);
      return null;
    }
    if (seen.has(a.key) && !(name === 'cite' && a.key === 'src')) {
      rep.add('duplicate_attribute', a.start, a.end, detail);
      return null;
    }
    if (!seen.has(a.key)) seen.set(a.key, a);
    const err = checkValue(name, a, values, sources, run);
    if (err !== null) {
      if (err.code === 'invalid_attribute_value') rep.add(err.code, a.start, a.end, detail);
      else if (err.code === 'invalid_source_reference') rep.add(err.code, a.start, a.end);
      else {
        rep.add(
          err.code,
          a.start,
          a.end,
          err.key === undefined ? { reason: err.reason } : { reason: err.reason, key: err.key },
        );
      }
      return null;
    }
    if (a.key === 'src') srcCount += 1;
    if (a.key === 'id' && (name === 'claim' || name === 'cite')) {
      const id = a.value ?? '';
      if (run.ids.has(id)) {
        rep.add('duplicate_id', a.start, a.end, {
          entity: name === 'claim' ? 'claim' : 'citation',
          id,
        });
        return null;
      }
      run.ids.add(id);
      run.refs.push({
        t: 'id',
        entity: name === 'claim' ? 'claim' : 'citation',
        id,
        start: a.start,
        end: a.end,
      });
    }
    if (a.key === 'src') {
      const id = sources[sources.length - 1]?.source_id ?? '';
      run.refs.push({ t: 'source', id, start: a.start, end: a.end });
    }
  }

  const missing = (attribute: string): null => {
    rep.add('missing_attribute', d.openStart, d.openEnd, { directive: name, attribute });
    return null;
  };
  const has = (key: string): boolean => seen.has(key);
  // the later of two attributes in source order
  const later = (x: string, y: string): { start: number; end: number } =>
    d.attrs.filter((a) => a.key === x || a.key === y).at(-1) ?? {
      start: d.openStart,
      end: d.openEnd,
    };

  switch (name) {
    case 'claim':
      if (!has('id')) return missing('id');
      if (d.form === 'text' && !hasLabel(d)) {
        rep.add('missing_label', d.openStart, d.openEnd, { directive: name });
        return null;
      }
      return { name, id: values.get('id') ?? '' };
    case 'cite': {
      if (!has('id')) return missing('id');
      if (!has('kind')) return missing('kind');
      if (!has('src')) return missing('src');
      const kind = (values.get('kind') ?? '') as CitationKind;
      if ((kind === 'synthesis' && srcCount > 10) || (kind !== 'synthesis' && srcCount > 1)) {
        rep.add('citation_sources_count', d.openStart, d.openEnd, { kind, count: srcCount });
        return null;
      }
      const passage = values.get('passage') ?? null;
      if (kind === 'quote' && passage === null) {
        rep.add('citation_passage', d.openStart, d.openEnd, { reason: 'missing' });
        return null;
      }
      if (kind !== 'quote' && passage !== null) {
        rep.add('citation_passage', d.openStart, d.openEnd, { reason: 'unexpected' });
        return null;
      }
      return {
        name,
        id: values.get('id') ?? '',
        kind,
        stance: (values.get('stance') ?? 'supports') as CitationStance,
        sources,
        passage,
        note: values.get('note') ?? null,
      };
    }
    case 'image': {
      if (!has('media')) return missing('media');
      if (!has('alt') && !has('decorative')) return missing('alt_or_decorative');
      if (has('alt') && has('decorative')) {
        const a = later('alt', 'decorative');
        rep.add('conflicting_attributes', a.start, a.end, {
          directive: name,
          attributes: ['alt', 'decorative'],
        });
        return null;
      }
      return {
        name,
        media: values.get('media') ?? '',
        alt: values.get('alt') ?? null,
        decorative: has('decorative'),
        attribution: values.get('attribution') ?? null,
        licence: values.get('licence') ?? null,
      };
    }
    case 'audio':
      if (!has('media')) return missing('media');
      if (!has('title')) return missing('title');
      return { name, media: values.get('media') ?? '', title: values.get('title') ?? '' };
    case 'video': {
      if (!has('title')) return missing('title');
      if (!has('media') && !has('url')) return missing('media_or_url');
      if (has('media') && has('url')) {
        const a = later('media', 'url');
        rep.add('conflicting_attributes', a.start, a.end, {
          directive: name,
          attributes: ['media', 'url'],
        });
        return null;
      }
      return {
        name,
        media: values.get('media') ?? null,
        url: values.get('url') ?? null,
        title: values.get('title') ?? '',
      };
    }
    case 'callout':
      if (!has('kind')) return missing('kind');
      return { name, kind: (values.get('kind') ?? 'note') as CalloutKind };
    case 'details':
      if (!hasLabel(d)) {
        rep.add('missing_label', d.openStart, d.openEnd, { directive: name });
        return null;
      }
      return { name };
  }
}

function checkValue(
  name: DirName,
  a: Attribute,
  values: Map<string, string | null>,
  sources: CitationSource[],
  run: Run,
): ValueError | null {
  const bad: ValueError = { code: 'invalid_attribute_value' };
  const v = a.value;
  if (a.key === 'decorative') {
    if (v !== null) return bad;
    values.set('decorative', null);
    return null;
  }
  if (v === null) return bad;
  switch (a.key) {
    case 'id':
      if (!UUID7.test(v)) return bad;
      break;
    case 'media': {
      if (!UUID7.test(v)) return bad;
      const expected: MediaKind = name === 'image' ? 'image' : name === 'audio' ? 'audio' : 'video';
      run.refs.push({ t: 'media', id: v, expected, start: a.start, end: a.end });
      break;
    }
    case 'kind':
      if (!(name === 'cite' ? CITATION_KINDS : CALLOUT_KINDS).includes(v)) return bad;
      break;
    case 'stance':
      if (!STANCES.includes(v)) return bad;
      break;
    case 'src': {
      const parsed = parseSourceValue(v);
      if ('code' in parsed) return parsed;
      sources.push({ source_id: parsed.id, locator: parsed.locator });
      break;
    }
    case 'passage':
      if (!lengthBetween(v, 1, 2000, false)) return bad;
      break;
    case 'note':
      if (!lengthBetween(v, 1, 500, true)) return bad;
      break;
    case 'alt':
      if (!lengthBetween(v, 1, 500, true)) return bad;
      break;
    case 'attribution':
    case 'licence':
    case 'title':
      if (!lengthBetween(v, 1, 200, true)) return bad;
      break;
    case 'url': {
      const checked = checkHttpsUrl(v);
      if (checked === null) return bad;
      run.refs.push({ t: 'video_url', host: checked.host, start: a.start, end: a.end });
      values.set('url', checked.url);
      return null;
    }
    default:
      return bad;
  }
  if (a.key !== 'src') values.set(a.key, v);
  return null;
}
