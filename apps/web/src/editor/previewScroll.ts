// Keeps the live preview at the place the author is editing (card t_86cdd6f7, FR-WEB-001).
//
// The preview is the reader's renderer fed with the parsed document, and the parsed blocks carry no
// source positions. The edited place is therefore found from the source itself:
//
//   1. the heading line at or above the edit says which section it is in (the preview draws one
//      `section.section` per heading, in document order; the text before the first heading is the
//      TL;DR);
//   2. the number of top-level blocks that the section's text parses to *up to the edit* says which
//      block of that section it is in (the same parser the preview was built from, so block k of the
//      prefix is block k of the section);
//   3. when that cannot be answered (the text so far does not parse on its own, or the drawn blocks
//      do not match one to one), the share of the section's lines above the edit places it
//      proportionally.
//
// Only the preview's own scroll position is changed (`scrollTop` of the region): never the page, the
// caret or the focus. The caller invokes this for edits, never for a change of the selection alone.
import { parse } from '@noetelia/content';

export interface HeadingAt {
  /** 1-based line of the heading in the source. */
  readonly line: number;
}

/** Where an edit falls in the preview. `block` is -1 for the heading (or the start of the TL;DR). */
export interface PreviewPlace {
  /** `null` is the text before the first heading (the TL;DR); otherwise the heading's index. */
  readonly section: number | null;
  readonly block: number;
  /** Share (0…1) of the section's lines that lie above the edit, for the proportional fallback. */
  readonly fraction: number;
}

/** The section and block of `source` that the UTF-16 `offset` is in. */
export function placeOfEdit(
  source: string,
  offset: number,
  headings: readonly HeadingAt[],
): PreviewPlace {
  const at = Math.max(0, Math.min(offset, source.length));
  const before = source.slice(0, at);
  const lines = source.split('\n');
  const line = before.split('\n').length; // 1-based line of the edit
  const column = before.length - (before.lastIndexOf('\n') + 1);

  let section: number | null = null;
  for (let index = 0; index < headings.length; index += 1) {
    if ((headings[index]?.line ?? Infinity) <= line) section = index;
    else break;
  }
  const heading = section === null ? undefined : headings[section];
  if (heading?.line === line) return { section, block: -1, fraction: 0 };

  // The lines of the section's text: after its heading up to the next heading (or the start of the
  // document up to the first heading, for the TL;DR).
  const first = heading === undefined ? 1 : heading.line + 1;
  const nextHeading = headings[(section ?? -1) + 1];
  const last = nextHeading === undefined ? lines.length : nextHeading.line - 1;
  const span = Math.max(1, last - first + 1);
  const fraction = Math.min(1, Math.max(0, (line - first + column / 80) / span));

  const prefix = [...lines.slice(first - 1, line - 1), (lines[line - 1] ?? '').slice(0, column)]
    .join('\n')
    .trim();
  if (prefix === '') return { section, block: -1, fraction };
  try {
    const parsed = parse(prefix, { profile: section === null ? 'summary' : 'body' });
    if (parsed.ok) return { section, block: parsed.ast.children.length - 1, fraction };
  } catch {
    // too large to parse in pieces: the proportional place below
  }
  return { section, block: Number.NaN, fraction };
}

const MARGIN = 24;

/**
 * Brings the place into view inside the preview region. A place that is already well inside the
 * region does not move it (typing in a visible paragraph does not make the preview jump); one that
 * is not is centred, and a block taller than the region shows its end, where text is being added.
 */
export function revealInPreview(
  region: HTMLElement,
  place: PreviewPlace,
  sectionCount: number,
  blockCount: (section: number | null) => number,
): boolean {
  const reader = region.querySelector<HTMLElement>('.reader');
  if (reader === null) return false;
  const sections = Array.from(reader.querySelectorAll<HTMLElement>(':scope > section.section'));
  if (sections.length !== sectionCount) return false;
  const tldr = reader.querySelector<HTMLElement>(':scope > section.tldr');
  const zone = place.section === null ? tldr : (sections[place.section] ?? null);
  if (zone === null) return place.section === null ? scrollTo(region, 0, 0) : false;

  const regionTop = region.getBoundingClientRect().top;
  const scrolled = region.scrollTop;
  const relative = (element: Element): { top: number; bottom: number } => {
    const box = element.getBoundingClientRect();
    return { top: box.top - regionTop + scrolled, bottom: box.bottom - regionTop + scrolled };
  };

  const head =
    place.section === null ? zone.firstElementChild : zone.querySelector('.section__head');
  if (place.block === -1 && head !== null) return reveal(region, relative(head));

  const container =
    place.section === null ? zone : zone.querySelector<HTMLElement>(':scope > .body');
  if (container === null) return false;
  const children = Array.from(container.children).slice(place.section === null ? 1 : 0);
  if (!Number.isNaN(place.block) && children.length === blockCount(place.section)) {
    const child = children[Math.min(Math.max(place.block, 0), children.length - 1)];
    if (child !== undefined) return reveal(region, relative(child));
  }
  // Proportional: the same share down the section's text as down the source.
  const box = relative(container);
  const y = box.top + (box.bottom - box.top) * place.fraction;
  return reveal(region, { top: y, bottom: y });
}

function reveal(region: HTMLElement, box: { top: number; bottom: number }): boolean {
  const height = region.clientHeight;
  const view = { top: region.scrollTop, bottom: region.scrollTop + height };
  if (box.top >= view.top + MARGIN && box.bottom <= view.bottom - MARGIN) return true;
  const size = box.bottom - box.top;
  const target =
    size > height - 2 * MARGIN ? box.bottom - height + MARGIN : box.top + size / 2 - height / 2;
  return scrollTo(region, target, 0);
}

function scrollTo(region: HTMLElement, top: number, left: number): boolean {
  const max = Math.max(0, region.scrollHeight - region.clientHeight);
  // The properties, not `scrollTo`: the same in every engine, and never animated.
  region.scrollTop = Math.min(Math.max(0, top), max);
  region.scrollLeft = left;
  return true;
}
