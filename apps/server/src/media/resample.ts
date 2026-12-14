import { raster } from './codecs.ts';
import type { Raster } from './types.ts';

/**
 * Area-averaging downscale for the responsive renditions (MEDIA_STORAGE.md §2.4).
 *
 * Every destination pixel is the exact average of the source area it covers (fractional edges
 * weighted by their overlap), computed on premultiplied alpha so a transparent pixel never bleeds
 * its colour into its neighbours. The work is streamed: each source row is reduced horizontally
 * once and added into the destination row or two it overlaps, so the working memory is the
 * destination image plus a few rows, never a second copy of the source. That is what keeps the
 * processing memory within the budget at the decoded bounds (§2.6, item 1); a WebAssembly
 * resizer needed roughly as much memory again as the source image (several hundred megabytes at
 * 40 megapixels).
 */

interface Span {
  /** First source index covered by one destination index. */
  readonly start: number;
  /** The overlap of each covered source index with the destination pixel, in source pixels. */
  readonly weights: Float64Array;
  readonly total: number;
}

/** For each destination index, the source indexes it covers and by how much. */
function spans(sourceLength: number, targetLength: number): Span[] {
  const scale = sourceLength / targetLength;
  const result: Span[] = [];
  for (let t = 0; t < targetLength; t += 1) {
    const from = t * scale;
    const to = t === targetLength - 1 ? sourceLength : (t + 1) * scale;
    const start = Math.min(sourceLength - 1, Math.floor(from));
    const end = Math.min(sourceLength, Math.max(start + 1, Math.ceil(to)));
    const weights = new Float64Array(end - start);
    let total = 0;
    for (let s = start; s < end; s += 1) {
      const weight = Math.max(0, Math.min(s + 1, to) - Math.max(s, from));
      weights[s - start] = weight;
      total += weight;
    }
    result.push({ start, weights, total });
  }
  return result;
}

/** The weight of source row `y` in `span`, or 0 when the row lies outside it. */
function weightOf(span: Span, y: number): number {
  return span.weights[y - span.start] ?? 0;
}

function addScaled(into: Float64Array, row: Float64Array, weight: number): void {
  for (let i = 0; i < into.length; i += 1) into[i] = (into[i] ?? 0) + (row[i] ?? 0) * weight;
}

/** Scales `image` down to `width` x `height`, neither larger than the source. */
export function resizeArea(image: Raster, width: number, height: number): Raster {
  const { width: sourceWidth, height: sourceHeight, data: source } = image;
  if (width < 1 || height < 1 || width > sourceWidth || height > sourceHeight) {
    throw new RangeError('resizeArea only scales down.');
  }
  const columns = spans(sourceWidth, width);
  const rows = spans(sourceHeight, height);
  const out = new Uint8ClampedArray(width * height * 4);
  const reduced = new Float64Array(width * 4);
  let current = new Float64Array(width * 4);
  let following = new Float64Array(width * 4);
  let target = 0;

  const finish = (): void => {
    const span = rows[target];
    if (span === undefined) return;
    const base = target * width * 4;
    for (let x = 0; x < width; x += 1) {
      const o = x * 4;
      const alpha = current[o + 3] ?? 0;
      if (alpha > 0) {
        const factor = 255 / alpha;
        out[base + o] = Math.round((current[o] ?? 0) * factor);
        out[base + o + 1] = Math.round((current[o + 1] ?? 0) * factor);
        out[base + o + 2] = Math.round((current[o + 2] ?? 0) * factor);
      }
      out[base + o + 3] = Math.round(alpha / span.total);
    }
    const spare = current;
    current = following;
    following = spare;
    following.fill(0);
    target += 1;
  };

  for (let y = 0; y < sourceHeight && target < height; y += 1) {
    // This row reduced horizontally: the weighted sums of the covered pixels, premultiplied.
    const rowOffset = y * sourceWidth * 4;
    for (let x = 0; x < width; x += 1) {
      const column = columns[x];
      if (column === undefined) continue;
      let r = 0;
      let g = 0;
      let b = 0;
      let a = 0;
      let index = rowOffset + column.start * 4;
      for (const columnWeight of column.weights) {
        const weight = columnWeight / 255;
        const alpha = (source[index + 3] ?? 0) * weight;
        r += (source[index] ?? 0) * alpha;
        g += (source[index + 1] ?? 0) * alpha;
        b += (source[index + 2] ?? 0) * alpha;
        a += alpha * 255;
        index += 4;
      }
      const o = x * 4;
      reduced[o] = r / column.total;
      reduced[o + 1] = g / column.total;
      reduced[o + 2] = b / column.total;
      reduced[o + 3] = a / column.total;
    }
    const mine = rows[target];
    if (mine !== undefined) addScaled(current, reduced, weightOf(mine, y));
    const next = rows[target + 1];
    if (next !== undefined && y >= next.start) addScaled(following, reduced, weightOf(next, y));
    // A source row ends one or more destination rows; each is complete once its last row is in.
    while (target < height) {
      const span = rows[target];
      if (span === undefined || y < span.start + span.weights.length - 1) break;
      finish();
    }
  }
  while (target < height) finish();
  return raster(out, width, height);
}
