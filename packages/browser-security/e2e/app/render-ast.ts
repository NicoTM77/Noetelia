// Reference renderer of the normalized Noetelia Markdown AST (spec/markdown/noetelia-markdown-1.md
// §8; docs/SECURITY.md §4.3). It demonstrates the rules the real renderer must follow:
//
//  1. Elements are created with `document.createElement` from a fixed set of tag names; text is
//     only ever set through `createTextNode`/`textContent`. No `innerHTML`, `outerHTML`,
//     `insertAdjacentHTML`, `document.write`, `DOMParser` on content or `dangerouslySetInnerHTML`.
//  2. Attribute names are fixed by the renderer. Attribute *values* from the AST are either plain
//     text in `alt`, `title` (never a URL, handler, style or markup attribute) or a checked URL,
//     UUID or enumerated word; anything else is dropped. No `style`, `on*` or `srcdoc` attribute;
//     presentation is by class and `data-*` attribute with a static style sheet.
//  3. Link destinations are re-checked here (defence in depth; the parser already refuses other
//     schemes): only http, https and mailto become anchors, internal links go through the router.
//  4. Math goes through `katex.render` (DOM construction, not `renderToString`), non-trusting,
//     with bounded macro expansion; a TeX error shows the source as plain text.
//  5. Media come from the application's own media route; external video is a click-to-load
//     facade that creates a sandboxed iframe only for an allow-listed provider origin.
import katex from 'katex';

import type {
  BlockNode,
  CitationFields,
  DocumentNode,
  InlineNode,
  InternalLinkKind,
} from '../../../content/src/index.ts';

export interface RenderContext {
  /** URL of the stored media file of an id (application media route). */
  mediaUrl(id: string): string;
  /** In-application URL of an internal link target. */
  routeHref(kind: InternalLinkKind, id: string): string;
  /** Provider origins that may be framed after a click (the server's allow-list, D-016). */
  readonly videoFrameOrigins: readonly string[];
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const LANGUAGE = /^[a-z0-9_+-]{1,32}$/;
const EXTERNAL_PROTOCOLS = new Set(['http:', 'https:', 'mailto:']);
const CALLOUT_KINDS: ReadonlySet<string> = new Set(['note', 'tip', 'warning', 'important']);
// The enumerations of @noetelia/content, checked again at render time (SECURITY.md §4.3.1 item 2).
const LINK_KINDS: ReadonlySet<string> = new Set<InternalLinkKind>([
  'article',
  'section',
  'objective',
  'source',
  'path',
]);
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

function parseUrl(value: string): URL | null {
  try {
    return new URL(value);
  } catch {
    return null;
  }
}

function create<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  text?: string,
  className?: string,
): HTMLElementTagNameMap[K] {
  const element = document.createElement(tag);
  if (text !== undefined) element.textContent = text;
  if (className !== undefined) element.className = className;
  return element;
}

/** Media ids are lower-case UUIDs; anything else never reaches a URL. */
function mediaSource(id: string, ctx: RenderContext): string | null {
  return UUID.test(id) ? ctx.mediaUrl(id) : null;
}

function unavailable(what: string): HTMLElement {
  return create('p', `${what} unavailable`, 'media-unavailable');
}

function inline(nodes: readonly InlineNode[], parent: Node, ctx: RenderContext): void {
  for (const node of nodes) parent.appendChild(inlineNode(node, ctx));
}

function inlineNode(node: InlineNode, ctx: RenderContext): Node {
  switch (node.type) {
    case 'text':
      return document.createTextNode(node.value);
    case 'emphasis': {
      const el = create('em');
      inline(node.children, el, ctx);
      return el;
    }
    case 'strong': {
      const el = create('strong');
      inline(node.children, el, ctx);
      return el;
    }
    case 'code':
      return create('code', node.value);
    case 'math_inline':
      return math(node.tex, false);
    case 'link': {
      const href = safeExternalUrl(node.url);
      if (href === null) {
        // not an allowed destination: keep the label, drop the link
        const span = create('span', undefined, 'link-refused');
        inline(node.children, span, ctx);
        return span;
      }
      const a = create('a');
      a.setAttribute('href', href);
      a.setAttribute('rel', 'noopener noreferrer');
      a.setAttribute('referrerpolicy', 'no-referrer');
      a.setAttribute('target', '_blank');
      inline(node.children, a, ctx);
      return a;
    }
    case 'internal_link': {
      if (!UUID.test(node.target.id) || !LINK_KINDS.has(node.target.kind)) {
        // not a valid target: keep the label, drop the link (same as an external link)
        const span = create('span', undefined, 'link-refused');
        inline(node.children, span, ctx);
        return span;
      }
      const a = create('a');
      a.setAttribute('href', ctx.routeHref(node.target.kind, node.target.id));
      inline(node.children, a, ctx);
      return a;
    }
    case 'softbreak':
      return document.createTextNode('\n');
    case 'hardbreak':
      return create('br');
    case 'claim_span': {
      const el = create('span', undefined, 'claim');
      inline(node.children, el, ctx);
      return el;
    }
    case 'citation':
      return citation(node, 'span');
    default:
      return assertNever(node);
  }
}

function citation(node: CitationFields, tag: 'span' | 'div'): HTMLElement {
  const el = create(tag, undefined, 'citation');
  // enumerations are checked here as well: a stored AST may not have passed through the parser
  if (CITATION_KINDS.has(node.kind)) el.setAttribute('data-kind', node.kind);
  if (CITATION_STANCES.has(node.stance)) el.setAttribute('data-stance', node.stance);
  if (node.passage !== null) el.appendChild(create('q', node.passage));
  if (node.note !== null) el.appendChild(create('small', node.note));
  return el;
}

/** KaTeX in its non-trusting mode: `\href`, `\url`, `\includegraphics`, `\html*` stay inert. */
export function math(tex: string, display: boolean): HTMLElement {
  const host = create(display ? 'div' : 'span', undefined, 'math');
  try {
    katex.render(tex, host, {
      displayMode: display,
      throwOnError: true,
      trust: false,
      strict: 'error',
      maxExpand: 1000,
      maxSize: 50,
      output: 'htmlAndMathml',
    });
  } catch {
    host.replaceChildren(create('code', tex, 'math-fallback'));
  }
  return host;
}

function blocks(nodes: readonly BlockNode[], parent: Node, ctx: RenderContext): void {
  for (const node of nodes) parent.appendChild(blockNode(node, ctx));
}

function video(node: Extract<BlockNode, { type: 'video' }>, ctx: RenderContext): HTMLElement {
  const figure = create('figure');
  const stored = node.media_id === null ? null : mediaSource(node.media_id, ctx);
  if (node.media_id !== null && stored === null) return unavailable('Video');
  if (stored !== null) {
    const el = create('video');
    el.setAttribute('src', stored);
    el.setAttribute('controls', '');
    el.setAttribute('preload', 'none');
    el.setAttribute('title', node.title);
    figure.appendChild(el);
  } else if (node.url !== null) {
    const target = parseUrl(node.url);
    const allowed = target !== null && ctx.videoFrameOrigins.includes(target.origin);
    const button = create('button', `Load video: ${node.title}`, 'video-facade');
    button.setAttribute('type', 'button');
    if (target === null || !allowed) {
      button.setAttribute('disabled', '');
      button.textContent = `Video provider not allowed: ${target?.host ?? 'invalid address'}`;
    } else {
      button.setAttribute('data-host', target.host);
      // No request to the provider happens before this click (D-016).
      button.addEventListener('click', () => {
        const frame = create('iframe', undefined, 'video-frame');
        frame.setAttribute('src', target.href);
        frame.setAttribute('title', node.title);
        frame.setAttribute('sandbox', 'allow-scripts allow-same-origin allow-presentation');
        frame.setAttribute('referrerpolicy', 'no-referrer');
        frame.setAttribute('allow', 'fullscreen');
        button.replaceWith(frame);
      });
    }
    figure.appendChild(button);
  }
  if (node.caption.length > 0) inline(node.caption, figure.appendChild(create('figcaption')), ctx);
  return figure;
}

function blockNode(node: BlockNode, ctx: RenderContext): Node {
  switch (node.type) {
    case 'paragraph': {
      const el = create('p');
      inline(node.children, el, ctx);
      return el;
    }
    case 'blockquote': {
      const el = create('blockquote');
      blocks(node.children, el, ctx);
      return el;
    }
    case 'list': {
      const el = create(node.ordered ? 'ol' : 'ul');
      if (node.ordered && node.start !== null && Number.isInteger(node.start)) {
        el.setAttribute('start', String(node.start));
      }
      for (const item of node.children) blocks(item.children, el.appendChild(create('li')), ctx);
      return el;
    }
    case 'code_block': {
      const pre = create('pre');
      const code = create('code', node.value);
      if (node.lang !== null && LANGUAGE.test(node.lang)) code.className = `language-${node.lang}`;
      pre.appendChild(code);
      return pre;
    }
    case 'math_block':
      return math(node.tex, true);
    case 'table': {
      const table = create('table');
      for (const row of node.children) {
        const tr = table.appendChild(create('tr'));
        row.children.forEach((cell, column) => {
          const td = tr.appendChild(create(row.header ? 'th' : 'td'));
          const align = node.align[column];
          if (align === 'left' || align === 'center' || align === 'right') {
            td.className = `align-${align}`;
          }
          inline(cell.children, td, ctx);
        });
      }
      return table;
    }
    case 'thematic_break':
      return create('hr');
    case 'callout': {
      const kind = CALLOUT_KINDS.has(node.kind) ? node.kind : 'note';
      const el = create('aside', undefined, `callout callout-${kind}`);
      const title = el.appendChild(create('strong'));
      inline(node.title, title, ctx);
      blocks(node.children, el, ctx);
      return el;
    }
    case 'details': {
      const el = create('details');
      inline(node.summary, el.appendChild(create('summary')), ctx);
      blocks(node.children, el, ctx);
      return el;
    }
    case 'claim_block': {
      const el = create('div', undefined, 'claim');
      blocks(node.children, el, ctx);
      return el;
    }
    case 'image': {
      const source = mediaSource(node.media_id, ctx);
      if (source === null) return unavailable('Image');
      const figure = create('figure');
      const img = create('img');
      img.setAttribute('src', source);
      img.setAttribute('alt', node.decorative ? '' : (node.alt ?? ''));
      img.setAttribute('loading', 'lazy');
      img.setAttribute('referrerpolicy', 'no-referrer');
      figure.appendChild(img);
      if (node.caption.length > 0) {
        inline(node.caption, figure.appendChild(create('figcaption')), ctx);
      }
      if (node.attribution !== null || node.licence !== null) {
        figure.appendChild(
          create('small', [node.attribution, node.licence].filter(Boolean).join(' · ')),
        );
      }
      return figure;
    }
    case 'audio': {
      const source = mediaSource(node.media_id, ctx);
      if (source === null) return unavailable('Audio');
      const figure = create('figure');
      const audio = create('audio');
      audio.setAttribute('src', source);
      audio.setAttribute('controls', '');
      audio.setAttribute('preload', 'none');
      audio.setAttribute('title', node.title);
      figure.appendChild(audio);
      if (node.caption.length > 0) {
        inline(node.caption, figure.appendChild(create('figcaption')), ctx);
      }
      return figure;
    }
    case 'video':
      return video(node, ctx);
    case 'citation_block':
      return citation(node, 'div');
    default:
      return assertNever(node);
  }
}

function assertNever(value: never): never {
  throw new Error(`unhandled AST node: ${JSON.stringify(value)}`);
}

/** Replaces the children of `container` with the rendering of `document`. */
export function renderDocument(
  document_: DocumentNode,
  container: HTMLElement,
  ctx: RenderContext,
): void {
  const fragment = document.createDocumentFragment();
  blocks(document_.children, fragment, ctx);
  container.replaceChildren(fragment);
}
