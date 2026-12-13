import { SaxesParser, type SaxesTagNS } from 'saxes';

import * as codecs from './codecs.ts';
import type { DecodedBounds } from './policy.ts';
import { MediaRejection, rendition, type RenditionOutput } from './types.ts';

/**
 * SVG (MEDIA_STORAGE.md §2.1): parsed with a validating-free XML parser that never expands
 * entities, refuses any document type declaration, then rebuilt from an **allow-list**: only
 * known elements of the SVG namespace and known attributes survive, with their values checked.
 * Scripts, `foreignObject`, event handlers, `style` elements, animation (which can rewrite a link
 * target), `image`, `feImage` and every external or non-fragment reference are removed; the
 * result is parsed and checked once more before it is stored (defence in depth, SEC-C05).
 */

const SVG_NS = 'http://www.w3.org/2000/svg';
const XLINK_NS = 'http://www.w3.org/1999/xlink';
const XML_NS = 'http://www.w3.org/XML/1998/namespace';

const ELEMENTS = new Set(
  (
    'svg g defs symbol use path rect circle ellipse line polyline polygon text tspan textPath title desc ' +
    'linearGradient radialGradient stop pattern clipPath mask marker filter feBlend feColorMatrix ' +
    'feComponentTransfer feComposite feConvolveMatrix feDiffuseLighting feDisplacementMap feDistantLight ' +
    'feDropShadow feFlood feFuncA feFuncB feFuncG feFuncR feGaussianBlur feMerge feMergeNode feMorphology ' +
    'feOffset fePointLight feSpecularLighting feSpotLight feTile feTurbulence'
  ).split(' '),
);

/** Elements that may carry character data. */
const TEXT_ELEMENTS = new Set(['text', 'tspan', 'textPath', 'title', 'desc']);

/** Elements whose own link (`href`) may point at a fragment of the same document. */
const LINK_ELEMENTS = new Set(['use', 'linearGradient', 'radialGradient', 'pattern', 'textPath']);

/** Presentation properties: valid as attributes and inside a `style` attribute. */
const PRESENTATION = new Set(
  (
    'fill fill-opacity fill-rule stroke stroke-width stroke-linecap stroke-linejoin stroke-miterlimit ' +
    'stroke-dasharray stroke-dashoffset stroke-opacity opacity color display visibility clip-path clip-rule ' +
    'mask filter marker-start marker-mid marker-end font-family font-size font-style font-weight font-variant ' +
    'font-stretch text-anchor text-decoration letter-spacing word-spacing dominant-baseline alignment-baseline ' +
    'baseline-shift writing-mode direction unicode-bidi stop-color stop-opacity flood-color flood-opacity ' +
    'lighting-color color-interpolation color-interpolation-filters shape-rendering text-rendering ' +
    'image-rendering paint-order vector-effect mix-blend-mode isolation'
  ).split(' '),
);

const ATTRIBUTES = new Set([
  ...PRESENTATION,
  ...(
    'id class transform x y width height cx cy r rx ry x1 y1 x2 y2 d points viewBox preserveAspectRatio ' +
    'pathLength refX refY markerWidth markerHeight markerUnits orient dx dy rotate textLength lengthAdjust ' +
    'startOffset method spacing offset gradientUnits gradientTransform spreadMethod fx fy fr patternUnits ' +
    'patternContentUnits patternTransform clipPathUnits maskUnits maskContentUnits filterUnits primitiveUnits ' +
    'in in2 result mode type values stdDeviation k1 k2 k3 k4 operator radius scale xChannelSelector ' +
    'yChannelSelector baseFrequency numOctaves seed stitchTiles surfaceScale diffuseConstant specularConstant ' +
    'specularExponent kernelMatrix order divisor bias targetX targetY edgeMode kernelUnitLength preserveAlpha ' +
    'azimuth elevation z pointsAtX pointsAtY pointsAtZ limitingConeAngle tableValues slope intercept amplitude ' +
    'exponent dx dy systemLanguage version baseProfile'
  ).split(' '),
]);

const MAX_REPORTED_SIDE = 1_000_000;

const FRAGMENT = /^#[A-Za-z_][A-Za-z0-9_.:-]*$/u;
const ID = /^[A-Za-z_][A-Za-z0-9_.:-]*$/u;

/** A value is safe when it holds no script scheme, no CSS escape or import, and only `url(#id)` references. */
export function safeValue(value: string): boolean {
  if (value.length > 20_000) return false;
  const squashed = value.replaceAll(/[\s\p{Cc}]+/gu, '').toLowerCase();
  if (/(?:javascript|vbscript|data|file|http|https|ftp):/u.test(squashed)) return false;
  if (/expression\(|@import|\\|\/\*|-moz-binding|behavior:/u.test(squashed)) return false;
  for (const match of value.matchAll(/url\(([^)]*)\)/giu)) {
    const target = (match[1] ?? '')
      .trim()
      .replace(/^(['"])(.*)\1$/u, '$2')
      .trim();
    if (!FRAGMENT.test(target)) return false;
  }
  // `url` must always be followed by a reference we have just checked.
  const urls = (squashed.match(/url/gu) ?? []).length;
  return urls === (value.match(/url\(/giu) ?? []).length;
}

function safeStyle(value: string): string | undefined {
  const kept: string[] = [];
  for (const declaration of value.split(';')) {
    const colon = declaration.indexOf(':');
    if (colon < 0) continue;
    const property = declaration.slice(0, colon).trim().toLowerCase();
    const body = declaration.slice(colon + 1).trim();
    if (PRESENTATION.has(property) && safeValue(body)) kept.push(`${property}:${body}`);
  }
  return kept.length === 0 ? undefined : kept.join(';');
}

function escapeText(text: string): string {
  return text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
}

function escapeAttribute(text: string): string {
  return escapeText(text).replaceAll('"', '&quot;');
}

function cleanAttributes(tag: SaxesTagNS): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const attribute of Object.values(tag.attributes)) {
    let name: string | undefined;
    let value = attribute.value;
    if (attribute.uri === '' && attribute.prefix === '') {
      if (attribute.local === 'href') {
        if (LINK_ELEMENTS.has(tag.local) && FRAGMENT.test(value.trim())) {
          name = 'href';
          value = value.trim();
        }
      } else if (attribute.local === 'style') {
        const style = safeStyle(value);
        if (style !== undefined) {
          name = 'style';
          value = style;
        }
      } else if (attribute.local === 'id') {
        if (ID.test(value)) name = 'id';
      } else if (ATTRIBUTES.has(attribute.local) && safeValue(value)) {
        name = attribute.local;
      }
    } else if (attribute.uri === XLINK_NS && attribute.local === 'href') {
      if (LINK_ELEMENTS.has(tag.local) && FRAGMENT.test(value.trim())) {
        name = 'href';
        value = value.trim();
      }
    } else if (
      attribute.uri === XML_NS &&
      (attribute.local === 'space' || attribute.local === 'lang')
    ) {
      if (safeValue(value)) name = `xml:${attribute.local}`;
    }
    if (name === undefined || seen.has(name)) continue;
    seen.add(name);
    out.push(`${name}="${escapeAttribute(value)}"`);
  }
  return out;
}

export interface SvgSanitized {
  readonly text: string;
}

/** Parses and rebuilds `source`; throws `MediaRejection` for malformed, oversized or wrong-root input. */
export function sanitizeSvg(source: Uint8Array, bounds: DecodedBounds): SvgSanitized {
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: false }).decode(source);
  } catch {
    throw new MediaRejection('invalid_format', 'The SVG is not UTF-8 text.');
  }
  const maxElements = bounds.maxElements ?? 100_000;
  const maxDepth = bounds.maxDepth ?? 64;

  const parser = new SaxesParser({ xmlns: true, position: false });
  const out: string[] = [];
  /** One entry per open element: `keep` = emitted, `skip` = dropped with its subtree, `unwrap` = children only. */
  const stack: ('keep' | 'skip' | 'unwrap')[] = [];
  const names: string[] = [];
  let skipDepth = 0;
  let elements = 0;
  let rootSeen = false as boolean;
  let failure: MediaRejection | undefined;

  const fail = (rejection: MediaRejection): void => {
    failure ??= rejection;
  };
  parser.on('error', () => {
    fail(new MediaRejection('invalid_format', 'The SVG is not well-formed XML.'));
  });
  parser.on('doctype', () => {
    fail(new MediaRejection('invalid_format', 'The SVG has a document type declaration.'));
  });
  parser.on('opentag', (tag: SaxesTagNS) => {
    elements += 1;
    if (elements > maxElements || stack.length + 1 > maxDepth) {
      fail(new MediaRejection('decoded', 'The SVG exceeds the element or depth bound.'));
      stack.push('skip');
      skipDepth += 1;
      return;
    }
    if (!rootSeen) {
      rootSeen = true;
      if (tag.uri !== SVG_NS || tag.local !== 'svg') {
        fail(new MediaRejection('invalid_format', 'The root element is not an SVG element.'));
      }
    }
    if (skipDepth > 0) {
      stack.push('skip');
      skipDepth += 1;
      return;
    }
    if (tag.uri === SVG_NS && tag.local === 'a') {
      stack.push('unwrap');
      return;
    }
    if (tag.uri !== SVG_NS || !ELEMENTS.has(tag.local)) {
      stack.push('skip');
      skipDepth += 1;
      return;
    }
    const attributes = cleanAttributes(tag);
    if (stack.length === 0) attributes.unshift(`xmlns="${SVG_NS}"`);
    out.push(`<${tag.local}${attributes.length === 0 ? '' : ` ${attributes.join(' ')}`}>`);
    names.push(tag.local);
    stack.push('keep');
  });
  parser.on('closetag', () => {
    const kind = stack.pop();
    if (kind === 'skip') skipDepth -= 1;
    else if (kind === 'keep') out.push(`</${names.pop() ?? ''}>`);
  });
  const onText = (value: string): void => {
    if (skipDepth > 0) return;
    const current = names.at(-1);
    if (current !== undefined && TEXT_ELEMENTS.has(current)) {
      out.push(escapeText(value));
    }
  };
  parser.on('text', onText);
  parser.on('cdata', onText);

  try {
    parser.write(text).close();
  } catch {
    fail(new MediaRejection('invalid_format', 'The SVG is not well-formed XML.'));
  }
  if (failure !== undefined) throw failure;
  if (!rootSeen) throw new MediaRejection('invalid_format', 'The SVG has no root element.');
  const sanitized = out.join('');
  verifySanitized(sanitized, bounds);
  return { text: sanitized };
}

/** Second pass: the stored text must itself satisfy every rule of the allow-list. */
export function verifySanitized(text: string, bounds: DecodedBounds): void {
  const parser = new SaxesParser({ xmlns: true, position: false });
  let bad = false;
  let depth = 0;
  let root = true;
  parser.on('error', () => {
    bad = true;
  });
  parser.on('doctype', () => {
    bad = true;
  });
  parser.on('processinginstruction', () => {
    bad = true;
  });
  parser.on('comment', () => {
    bad = true;
  });
  parser.on('cdata', () => {
    bad = true;
  });
  parser.on('opentag', (tag: SaxesTagNS) => {
    depth += 1;
    if (depth > (bounds.maxDepth ?? 64)) bad = true;
    if (tag.uri !== SVG_NS || !ELEMENTS.has(tag.local) || (root && tag.local !== 'svg')) bad = true;
    root = false;
    for (const attribute of Object.values(tag.attributes)) {
      if (attribute.prefix === 'xmlns' || attribute.name === 'xmlns') continue;
      const known =
        (attribute.uri === '' &&
          (ATTRIBUTES.has(attribute.local) ||
            attribute.local === 'style' ||
            attribute.local === 'href')) ||
        (attribute.uri === XML_NS && (attribute.local === 'space' || attribute.local === 'lang'));
      if (!known || !safeValue(attribute.value)) bad = true;
      if (attribute.local === 'href' && !FRAGMENT.test(attribute.value)) bad = true;
      if (
        attribute.local === 'style' &&
        attribute.value.split(';').some((d) => !PRESENTATION.has(d.split(':')[0]?.trim() ?? ''))
      ) {
        bad = true;
      }
    }
  });
  parser.on('closetag', () => {
    depth -= 1;
  });
  try {
    parser.write(text).close();
  } catch {
    bad = true;
  }
  if (bad) throw new MediaRejection('invalid_format', 'The SVG could not be sanitized safely.');
}

export interface SvgResult {
  readonly bytes: Uint8Array;
  readonly width: number;
  readonly height: number;
  readonly renditions: RenditionOutput[];
}

/**
 * Sanitizes and renders: the stored file is the sanitized text, plus PNG renditions drawn by a
 * renderer that has no network or file access (the WebAssembly build of resvg). A vector has no
 * resolution, so the widths of §2.4 are rendered whatever the intrinsic size, within
 * `max_rendition_side`.
 */
export async function processSvg(
  source: Uint8Array,
  bounds: DecodedBounds,
  widths: readonly number[],
): Promise<SvgResult> {
  const { text } = sanitizeSvg(source, bounds);
  const renderer = await codecs.svgRenderer();
  const maxSide = bounds.maxRenditionSide ?? 4096;
  let size: { width: number; height: number };
  try {
    size = renderer.measure(text);
  } catch {
    throw new MediaRejection('invalid_format', 'The SVG has no usable size.');
  }
  if (!(size.width > 0) || !(size.height > 0)) {
    throw new MediaRejection('invalid_format', 'The SVG has no usable size.');
  }
  const renditions: RenditionOutput[] = [];
  for (const width of widths) {
    // A rendition taller than the bound is never kept, so it is never drawn: the pixmap of a
    // narrow, tall document at 2560 pixels wide would otherwise be allocated first.
    if (width > maxSide || (size.height * width) / size.width > maxSide) continue;
    let drawn: { png: Uint8Array; width: number; height: number };
    try {
      drawn = renderer.renderPng(text, width);
    } catch {
      throw new MediaRejection('invalid_format', 'The SVG could not be rendered.');
    }
    if (drawn.height > maxSide) continue;
    renditions.push({
      rendition: rendition(width),
      width: drawn.width,
      height: drawn.height,
      mediaType: 'image/png',
      bytes: drawn.png,
    });
  }
  return {
    bytes: new TextEncoder().encode(text),
    // The intrinsic size is advisory; it is clamped so that it always fits the descriptor.
    width: Math.min(MAX_REPORTED_SIDE, Math.max(1, Math.round(size.width))),
    height: Math.min(MAX_REPORTED_SIDE, Math.max(1, Math.round(size.height))),
    renditions,
  };
}
