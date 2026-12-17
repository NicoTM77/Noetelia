// The shared renderer of the normalized Noetelia Markdown AST (spec/markdown/noetelia-markdown-1.md
// §8; docs/SECURITY.md §4.3.1). Reading mode and the editor preview use these same components.
//
// Safety rules kept here, each pinned by a test (render.test.tsx, e2e/csp-render.spec.ts):
//  1. Every string of the AST reaches the DOM as a React child or as `alt`/`title`/`aria-label`.
//     No markup sink is used; no `style` or `on*` value comes from the AST.
//  2. Attribute values from the AST are checked again here: URLs (http, https, mailto), lower-case
//     UUIDs, and enumerations.
//  3. Math goes through `katex.render` (DOM construction), non-trusting; a formula that throws is
//     shown as its source in a <code> element.
//  4. Media come from the application's own media route. External video is a click-to-load facade
//     for an allow-listed provider origin only.
//  5. An unknown node is an error of that block: the block shows a notice, never markup.
import { Component, useEffect, useId, useRef, useState, type ReactNode } from 'react';

import type {
  BlockNode,
  CalloutKind,
  CitationBlockNode,
  CitationFields,
  CitationNode,
  InlineNode,
  InternalLinkKind,
} from '@noetelia/content';
import { Link } from '../app/nav.tsx';
import type katexModule from 'katex';

import { Icon } from '../components/ui.tsx';
import { mediaUrl } from '../lib/api.ts';
import { locatorText } from '../lib/locator.ts';
import { imageSources } from '../lib/media.ts';
import { useResetOnChange } from '../lib/hooks.ts';
import { S } from '../lib/strings.ts';

import { internalRoute, useReaderEnv, type ReaderEnv } from './env.ts';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const LANGUAGE = /^[a-z0-9_+-]{1,32}$/;
const EXTERNAL_PROTOCOLS = new Set(['http:', 'https:', 'mailto:']);
const CALLOUT_KINDS: ReadonlySet<string> = new Set(['note', 'tip', 'warning', 'important']);
const LINK_KINDS: ReadonlySet<string> = new Set<InternalLinkKind>([
  'article',
  'section',
  'objective',
  'source',
  'path',
]);
const CALLOUT_TITLES: Record<CalloutKind, string> = {
  note: 'Note',
  tip: 'Tip',
  warning: 'Warning',
  important: 'Important',
};

function calloutIcon(kind: CalloutKind): 'info' | 'alert' {
  return kind === 'note' || kind === 'tip' ? 'info' : 'alert';
}

function calloutKind(kind: string): CalloutKind {
  return CALLOUT_KINDS.has(kind) ? (kind as CalloutKind) : 'note';
}

/** Returns the destination only when it may become an anchor; never for javascript:, data:, … */
export function safeExternalUrl(destination: string): string | null {
  let url: URL;
  try {
    url = new URL(destination);
  } catch {
    return null;
  }
  return EXTERNAL_PROTOCOLS.has(url.protocol) ? url.href : null;
}

// --- failure of one block ----------------------------------------------------------------------

class BlockBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  override state = { failed: false };

  static getDerivedStateFromError(): { failed: boolean } {
    return { failed: true };
  }

  override componentDidCatch(): void {
    // The notice below is the whole reaction: an unknown node never falls back to markup.
  }

  override render(): ReactNode {
    if (this.state.failed) return <p className="media-unavailable">{S.article.cannotDisplay}</p>;
    return this.props.children;
  }
}

// --- blocks ------------------------------------------------------------------------------------

export function Blocks({ blocks }: { blocks: readonly BlockNode[] }) {
  const ranges = quoteRanges(
    blocks.map((block, index) => ({
      quote: block.type === 'citation_block' && block.kind === 'quote',
      anchor: block.type === 'citation_block' ? block.anchor : null,
      index,
    })),
  );
  const view = (block: BlockNode, index: number): ReactNode => (
    <BlockBoundary key={index}>
      <BlockView node={block} />
    </BlockBoundary>
  );
  if (ranges.length === 0) return <>{blocks.map(view)}</>;
  return (
    <>
      {segments(blocks.length, ranges).map((part) =>
        part.quote ? (
          <div className="quote-block" key={part.start}>
            {blocks
              .slice(part.start, part.end)
              .map((block, offset) => view(block, part.start + offset))}
          </div>
        ) : (
          blocks.slice(part.start, part.end).map((block) => view(block, part.start))
        ),
      )}
    </>
  );
}

// --- directly quoted text ------------------------------------------------------------------------
//
// A citation of kind `quote` supports the sibling nodes of its `anchor` range (provenance-1 §3):
// that run is the quoted text. It is drawn between visible quotation marks, so where a quotation
// starts and ends is never a guess and a paraphrase (no marks) is told apart at a glance. The
// range never contains a citation, so the slice is rendered as plain nodes.

interface QuoteRange {
  readonly start: number;
  readonly end: number;
}

interface CitationLike {
  readonly quote: boolean;
  readonly anchor: { start: number; end: number } | null;
  readonly index: number;
}

/** The distinct, non-overlapping, valid anchor ranges of the quote citations, by start. */
function quoteRanges(items: readonly CitationLike[]): QuoteRange[] {
  const found = new Map<string, QuoteRange>();
  for (const item of items) {
    if (!item.quote || item.anchor === null) continue;
    const { start, end } = item.anchor;
    if (!Number.isInteger(start) || !Number.isInteger(end)) continue;
    if (start < 0 || end <= start || end > item.index) continue;
    found.set(`${String(start)}:${String(end)}`, { start, end });
  }
  const sorted = [...found.values()].sort((a, b) => a.start - b.start || a.end - b.end);
  const kept: QuoteRange[] = [];
  for (const range of sorted) {
    const last = kept[kept.length - 1];
    if (last === undefined || range.start >= last.end) kept.push(range);
  }
  return kept;
}

interface Segment extends QuoteRange {
  readonly quote: boolean;
}

/** Splits `0…count` into single nodes and quoted runs, in order. */
function segments(count: number, ranges: readonly QuoteRange[]): Segment[] {
  const parts: Segment[] = [];
  let at = 0;
  for (const range of ranges) {
    while (at < range.start) {
      parts.push({ start: at, end: at + 1, quote: false });
      at += 1;
    }
    parts.push({ ...range, quote: true });
    at = range.end;
  }
  while (at < count) {
    parts.push({ start: at, end: at + 1, quote: false });
    at += 1;
  }
  return parts;
}

function BlockView({ node }: { node: BlockNode }) {
  switch (node.type) {
    case 'paragraph':
      return (
        <p>
          <Inlines nodes={node.children} />
        </p>
      );
    case 'blockquote':
      return (
        <blockquote>
          <Blocks blocks={node.children} />
        </blockquote>
      );
    case 'list': {
      const items = node.children.map((item, index) => (
        <li key={index}>
          <Blocks blocks={item.children} />
        </li>
      ));
      return node.ordered ? (
        <ol {...(node.start !== null && Number.isInteger(node.start) ? { start: node.start } : {})}>
          {items}
        </ol>
      ) : (
        <ul>{items}</ul>
      );
    }
    case 'code_block': {
      const lang = node.lang !== null && LANGUAGE.test(node.lang) ? node.lang : null;
      return (
        <pre tabIndex={0} role="region" aria-label={lang === null ? 'Code' : `Code: ${lang}`}>
          <code {...(lang === null ? {} : { className: `language-${lang}` })}>{node.value}</code>
        </pre>
      );
    }
    case 'math_block':
      return <Tex tex={node.tex} display />;
    case 'table':
      return (
        <div className="table-wrap" tabIndex={0} role="region" aria-label="Table">
          <table>
            <tbody>
              {node.children.map((row, rowIndex) => (
                <tr key={rowIndex}>
                  {row.children.map((cell, cellIndex) => {
                    const align = node.align[cellIndex];
                    const Cell = row.header ? 'th' : 'td';
                    return (
                      <Cell
                        key={cellIndex}
                        {...(row.header ? { scope: 'col' as const } : {})}
                        {...(align === 'left' || align === 'center' || align === 'right'
                          ? { 'data-align': align }
                          : {})}
                      >
                        <Inlines nodes={cell.children} />
                      </Cell>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );
    case 'thematic_break':
      return <hr />;
    case 'callout': {
      const kind = calloutKind(node.kind);
      return (
        <div className="callout" role="note" data-kind={kind}>
          <p className="callout__title">
            <Icon name={calloutIcon(kind)} />
            {node.title.length > 0 ? <Inlines nodes={node.title} /> : CALLOUT_TITLES[kind]}
          </p>
          <div className="callout__body">
            <Blocks blocks={node.children} />
          </div>
        </div>
      );
    }
    case 'details': {
      // The collapsible callout is `::::details[Title]` around one `:::callout` (InsertDialogs).
      // It reads as one object, like Obsidian's: the coloured box and its header stay in both
      // states and only the text inside folds. A details block of anything else is a plain
      // disclosure.
      const only = node.children.length === 1 ? node.children[0] : undefined;
      if (only?.type === 'callout') {
        const kind = calloutKind(only.kind);
        return (
          <details className="callout callout--collapsible" data-kind={kind}>
            <summary className="callout__title">
              <Icon name={calloutIcon(kind)} />
              <span>
                <Inlines nodes={node.summary} />
              </span>
            </summary>
            <div className="callout__body">
              {only.title.length > 0 && (
                <p>
                  <strong>
                    <Inlines nodes={only.title} />
                  </strong>
                </p>
              )}
              <Blocks blocks={only.children} />
            </div>
          </details>
        );
      }
      return (
        <details className="disclosure-block">
          <summary>
            <Inlines nodes={node.summary} />
          </summary>
          <Blocks blocks={node.children} />
        </details>
      );
    }
    case 'claim_block':
      return (
        <div className="claim">
          <Blocks blocks={node.children} />
        </div>
      );
    case 'image':
      return <ImageBlock node={node} />;
    case 'audio':
      return <AudioBlock node={node} />;
    case 'video':
      return <VideoBlock node={node} />;
    case 'citation_block':
      return (
        <p className="citation-block">
          <Citation node={node} />
        </p>
      );
    default:
      return assertNever(node);
  }
}

function assertNever(node: never): never {
  throw new Error(`unknown AST node: ${JSON.stringify(node).slice(0, 80)}`);
}

// --- inlines -----------------------------------------------------------------------------------

export function Inlines({ nodes }: { nodes: readonly InlineNode[] }) {
  const ranges = quoteRanges(
    nodes.map((node, index) => ({
      quote: node.type === 'citation' && node.kind === 'quote',
      anchor: node.type === 'citation' ? node.anchor : null,
      index,
    })),
  );
  if (ranges.length === 0) {
    return (
      <>
        {nodes.map((node, index) => (
          <InlineView key={index} node={node} />
        ))}
      </>
    );
  }
  return (
    <>
      {segments(nodes.length, ranges).map((part) =>
        part.quote ? (
          <q className="quote" key={part.start}>
            {nodes.slice(part.start, part.end).map((node, offset) => (
              <InlineView key={part.start + offset} node={node} />
            ))}
          </q>
        ) : (
          nodes
            .slice(part.start, part.end)
            .map((node) => <InlineView key={part.start} node={node} />)
        ),
      )}
    </>
  );
}

function InlineView({ node }: { node: InlineNode }) {
  switch (node.type) {
    case 'text':
      return <>{node.value}</>;
    case 'emphasis':
      return (
        <em>
          <Inlines nodes={node.children} />
        </em>
      );
    case 'strong':
      return (
        <strong>
          <Inlines nodes={node.children} />
        </strong>
      );
    case 'code':
      return <code>{node.value}</code>;
    case 'math_inline':
      return <Tex tex={node.tex} display={false} />;
    case 'link': {
      const href = safeExternalUrl(node.url);
      const label = <Inlines nodes={node.children} />;
      if (href === null) return label;
      return (
        <a href={href} target="_blank" rel="noopener noreferrer" referrerPolicy="no-referrer">
          {label}
        </a>
      );
    }
    case 'internal_link':
      return <InternalLink node={node} />;
    case 'softbreak':
      return <> </>;
    case 'hardbreak':
      return <br />;
    case 'claim_span':
      return (
        <span className="claim">
          <Inlines nodes={node.children} />
        </span>
      );
    case 'citation':
      return <Citation node={node} />;
    default:
      return assertNever(node);
  }
}

function InternalLink({ node }: { node: Extract<InlineNode, { type: 'internal_link' }> }) {
  const env = useReaderEnv();
  const { kind, id } = node.target;
  const label = <Inlines nodes={node.children} />;
  if (!LINK_KINDS.has(kind) || !UUID.test(id)) return label;
  const state = env.linkTargets.get(id)?.state;
  if (state === 'trashed') {
    return (
      <Link className="link-broken" to="/trash">
        {label} ({S.article.unavailableTrash})
      </Link>
    );
  }
  if (state === 'unavailable') {
    return (
      <span className="link-broken">
        {label} ({S.article.unavailableMissing})
      </span>
    );
  }
  const route = internalRoute(kind, id);
  if (route === null) return label;
  if (kind === 'article')
    return (
      <Link to="/articles/$articleId" params={{ articleId: id }}>
        {label}
      </Link>
    );
  return (
    <Link to="/sections/$sectionId" params={{ sectionId: id }}>
      {label}
    </Link>
  );
}

// --- citations ---------------------------------------------------------------------------------

export function sourceLabel(env: ReaderEnv, sourceId: string): string {
  const source = env.sources.get(sourceId);
  if (source === undefined) return 'unavailable source';
  const author = source.authors[0] ?? source.title;
  return `${author}${source.year === null ? '' : ` ${String(source.year)}`}`;
}

const CITATION_KINDS: ReadonlySet<string> = new Set<CitationFields['kind']>([
  'quote',
  'paraphrase',
  'synthesis',
]);
const CITATION_STANCES: ReadonlySet<string> = new Set<CitationFields['stance']>([
  'supports',
  'contradicts',
  'qualifies',
  'background',
]);

function Citation({ node }: { node: CitationNode | CitationBlockNode }) {
  const env = useReaderEnv();
  const numbers = node.sources
    .map((s) => env.citeNumbers.get(s.source_id))
    .filter((n) => n !== undefined);
  const first = node.sources[0];
  if (first === undefined || numbers.length === 0) return null;
  const kind = CITATION_KINDS.has(node.kind) ? node.kind : 'paraphrase';
  const stance = CITATION_STANCES.has(node.stance) ? node.stance : 'supports';
  const target = numbers[0] ?? 0;
  // The marker carries the pinpoint of THIS citation: the same source cited on p. 12 and on
  // pp. 15–17 reads `[1, p. 12]` and `[1, pp. 15–17]`.
  const marks = node.sources.flatMap((s) => {
    const n = env.citeNumbers.get(s.source_id);
    if (n === undefined) return [];
    const where = locatorText(s.locator);
    return [{ n, where, label: sourceLabel(env, s.source_id) }];
  });
  const text = marks.map((m) => (m.where === '' ? String(m.n) : `${String(m.n)}, ${m.where}`));
  const label = marks.map((m) => (m.where === '' ? m.label : `${m.label}, ${m.where}`)).join('; ');
  return (
    <button
      className="btn btn--quiet btn--sm cite"
      type="button"
      data-kind={kind}
      data-stance={stance}
      aria-label={`${S.article.citation(target, label)}${kind === 'quote' ? ` (${S.article.citationQuote})` : ''}`}
      onClick={() => {
        const entry = document.getElementById(`source-${String(target)}`);
        entry?.scrollIntoView({ block: 'center' });
        entry?.focus();
      }}
    >
      {`[${text.join('; ')}]`}
    </button>
  );
}

// --- math --------------------------------------------------------------------------------------

type Katex = typeof katexModule;
let katexPromise: Promise<Katex> | undefined;

/** KaTeX is a lazy chunk; a page without a formula never downloads it. */
export function loadKatex(): Promise<Katex> {
  katexPromise ??= import('./katex-entry.ts').then((module) => module.default);
  return katexPromise;
}

export function Tex({ tex, display }: { tex: string; display: boolean }) {
  const target = useRef<HTMLSpanElement>(null);
  const [state, setState] = useState<'loading' | 'rendered' | 'failed'>('loading');
  useResetOnChange(`${display ? 'd' : 'i'}${tex}`, () => {
    setState('loading');
  });
  useEffect(() => {
    let cancelled = false;
    loadKatex().then(
      (katex) => {
        const element = target.current;
        if (cancelled || element === null) return;
        try {
          katex.render(tex, element, {
            displayMode: display,
            throwOnError: true,
            trust: false,
            strict: 'error',
            maxExpand: 1000,
            maxSize: 50,
            output: 'htmlAndMathml',
          });
          setState('rendered');
        } catch {
          element.replaceChildren();
          setState('failed');
        }
      },
      () => {
        if (!cancelled) setState('failed');
      },
    );
    return () => {
      cancelled = true;
    };
  }, [tex, display]);

  const Wrapper = display ? 'div' : 'span';
  return (
    <Wrapper className={display ? 'math-block' : 'math'} data-math={state}>
      {state !== 'rendered' && <code>{tex}</code>}
      <span ref={target} hidden={state !== 'rendered'} />
    </Wrapper>
  );
}

// --- media -------------------------------------------------------------------------------------

type MediaProblem = 'retryable' | 'final';

/** After an <img> error: was it a transient failure (try again) or a final one (404, file missing)? */
export async function probeMedia(url: string): Promise<MediaProblem> {
  const controller = new AbortController();
  try {
    const response = await fetch(url, {
      credentials: 'same-origin',
      cache: 'no-store',
      signal: controller.signal,
    });
    if (response.ok) return 'retryable';
    let retryable = response.status === 503 || response.status === 429 || response.status === 408;
    try {
      const body = (await response.json()) as { retryable?: unknown };
      if (typeof body.retryable === 'boolean') retryable = body.retryable;
    } catch {
      // no problem body: the status decides
    }
    return retryable ? 'retryable' : 'final';
  } catch {
    return 'retryable';
  } finally {
    controller.abort();
  }
}

function MediaUnavailable({
  title,
  text,
  caption,
  retry,
}: {
  title: string;
  text: ReactNode;
  caption: ReactNode;
  retry?: (() => void) | undefined;
}) {
  return (
    <figure>
      <div className="media-ph media-ph--unavailable">
        <span>
          <strong>{title}</strong> {S.media.unavailableBody}
          <br />
          {text}
          {retry !== undefined && (
            <>
              <br />
              <button className="btn btn--sm" type="button" onClick={retry}>
                {S.media.tryAgain}
              </button>
            </>
          )}
        </span>
      </div>
      {caption}
    </figure>
  );
}

function Caption({
  nodes,
  attribution,
  licence,
}: {
  nodes: readonly InlineNode[];
  attribution?: string | null;
  licence?: string | null;
}) {
  const extra = [attribution, licence].filter(
    (x): x is string => typeof x === 'string' && x !== '',
  );
  if (nodes.length === 0 && extra.length === 0) return null;
  return (
    <figcaption>
      <Inlines nodes={nodes} />
      {extra.length > 0 && (
        <>
          {nodes.length > 0 ? ' ' : ''}
          <span className="attribution">{extra.join(' · ')}</span>
        </>
      )}
    </figcaption>
  );
}

function ImageBlock({ node }: { node: Extract<BlockNode, { type: 'image' }> }) {
  const env = useReaderEnv();
  const [failure, setFailure] = useState<MediaProblem | null>(null);
  const [attempt, setAttempt] = useState(0);
  const descriptor = UUID.test(node.media_id) ? env.media.get(node.media_id) : undefined;
  const alt = node.decorative ? '' : (node.alt ?? '');
  const caption = (
    <Caption nodes={node.caption} attribution={node.attribution} licence={node.licence} />
  );
  const altText = node.decorative ? null : alt;

  if (descriptor === undefined) {
    return <MediaUnavailable title={S.media.unavailable} text={altText} caption={caption} />;
  }
  if (failure !== null) {
    return (
      <MediaUnavailable
        title={S.media.unavailable}
        text={altText}
        caption={caption}
        retry={
          failure === 'retryable'
            ? () => {
                setFailure(null);
                setAttempt((n) => n + 1);
              }
            : undefined
        }
      />
    );
  }
  // Only renditions that exist are requested: the server makes none wider than the stored image,
  // and a missing one is a 404 (lib/media.ts).
  const { src, srcSet } =
    descriptor.kind === 'raster'
      ? imageSources(descriptor)
      : { src: mediaUrl(node.media_id), srcSet: '' };
  return (
    <figure>
      <img
        key={attempt}
        src={src}
        {...(srcSet === '' ? {} : { srcSet, sizes: '(min-width: 64rem) 68ch, 100vw' })}
        alt={alt}
        {...(descriptor.width === undefined ? {} : { width: descriptor.width })}
        {...(descriptor.height === undefined ? {} : { height: descriptor.height })}
        loading="lazy"
        decoding="async"
        onError={() => {
          void probeMedia(src).then(setFailure);
        }}
      />
      {caption}
    </figure>
  );
}

function AudioBlock({ node }: { node: Extract<BlockNode, { type: 'audio' }> }) {
  const env = useReaderEnv();
  const [failed, setFailed] = useState(false);
  const known = UUID.test(node.media_id) && env.media.has(node.media_id);
  const caption = <Caption nodes={node.caption} />;
  if (!known || failed) {
    return (
      <MediaUnavailable title={S.media.audioUnavailable} text={node.title} caption={caption} />
    );
  }
  return (
    <figure>
      <audio
        controls
        preload="none"
        src={mediaUrl(node.media_id)}
        aria-label={node.title}
        onError={() => {
          setFailed(true);
        }}
      />
      {caption}
    </figure>
  );
}

function VideoBlock({ node }: { node: Extract<BlockNode, { type: 'video' }> }) {
  const env = useReaderEnv();
  const [loaded, setLoaded] = useState(false);
  const [failed, setFailed] = useState(false);
  const caption = <Caption nodes={node.caption} />;
  if (node.media_id !== null) {
    const known = UUID.test(node.media_id) && env.media.has(node.media_id);
    if (!known || failed) {
      return (
        <MediaUnavailable title={S.media.videoUnavailable} text={node.title} caption={caption} />
      );
    }
    return (
      <figure>
        <video
          controls
          preload="none"
          src={mediaUrl(node.media_id)}
          aria-label={node.title}
          onError={() => {
            setFailed(true);
          }}
        />
        {caption}
      </figure>
    );
  }
  const provider = providerUrl(node.url, env.videoFrameOrigins);
  if (provider === null) {
    return (
      <figure>
        <div className="media-ph">
          <button className="btn" type="button" disabled>
            {S.media.videoNotAllowed}
          </button>
        </div>
        {caption}
      </figure>
    );
  }
  return (
    <figure>
      {loaded ? (
        <iframe
          title={node.title}
          src={provider}
          sandbox="allow-scripts allow-same-origin allow-presentation"
          referrerPolicy="no-referrer"
          allow="fullscreen"
        />
      ) : (
        <div className="media-ph">
          <button
            className="btn"
            type="button"
            onClick={() => {
              setLoaded(true);
            }}
          >
            {S.media.videoLoad(node.title)}
          </button>
          <span className="meta">{S.media.videoNote}</span>
        </div>
      )}
      {caption}
    </figure>
  );
}

/** A provider URL is framed only when its origin is on the allow-list and it is https. */
export function providerUrl(url: string | null, allowed: readonly string[]): string | null {
  if (url === null) return null;
  try {
    const parsed = new URL(url);
    if (!allowed.includes(parsed.origin)) return null;
    if (
      parsed.protocol !== 'https:' &&
      !(parsed.protocol === 'http:' && isLoopback(parsed.hostname))
    )
      return null;
    return parsed.href;
  } catch {
    return null;
  }
}

function isLoopback(host: string): boolean {
  return host === 'localhost' || host === '127.0.0.1' || host === '[::1]';
}

// --- sections ----------------------------------------------------------------------------------

export interface SectionData {
  readonly id: string;
  readonly title: string;
  /** Section depth 1…6; the heading is one level lower than the page title (h2 for depth 1). */
  readonly depth: number;
  readonly summary: readonly BlockNode[] | null;
  readonly body: readonly BlockNode[];
  readonly language?: string | null;
}

export function SectionView({
  section,
  anchor,
  action,
}: {
  section: SectionData;
  anchor?: boolean;
  /** A control beside the heading (reading mode: write or edit the section summary). */
  action?: ReactNode;
}) {
  const generated = useId();
  const headingId = anchor === true ? `section-${section.id}` : generated;
  const level = Math.min(Math.max(section.depth, 1) + 1, 6);
  const Heading = `h${String(level)}` as 'h2' | 'h3' | 'h4' | 'h5' | 'h6';
  const summary = section.summary !== null && section.summary.length > 0 ? section.summary : null;
  return (
    <section
      aria-labelledby={headingId}
      className="section"
      data-depth={Math.min(Math.max(section.depth, 1), 6)}
      data-summary={summary === null ? 'none' : 'some'}
      {...(section.language === null || section.language === undefined
        ? {}
        : { lang: section.language })}
    >
      <div className="section__head">
        <Heading id={headingId}>{section.title}</Heading>
        {action}
      </div>
      {summary !== null && (
        <div className="summary" role="group" aria-label={S.article.sectionSummary}>
          <Blocks blocks={summary} />
        </div>
      )}
      <div className={summary === null ? 'body' : 'detail'}>
        <Blocks blocks={section.body} />
      </div>
    </section>
  );
}
