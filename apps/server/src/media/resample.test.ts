import { describe, expect, it } from 'vitest';

import { raster } from './codecs.ts';
import { resizeArea } from './resample.ts';

/** Deterministic pseudo-random bytes (no dependency, same on every run). */
function noise(count: number, seed: number): Uint8ClampedArray {
  const out = new Uint8ClampedArray(count);
  let state = seed;
  for (let i = 0; i < count; i += 1) {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    out[i] = state >>> 24;
  }
  return out;
}

/** The definition of the filter, computed pixel by pixel: the area-weighted mean, premultiplied. */
function reference(
  source: Uint8ClampedArray,
  sw: number,
  sh: number,
  tw: number,
  th: number,
): number[] {
  const out: number[] = [];
  for (let ty = 0; ty < th; ty += 1) {
    for (let tx = 0; tx < tw; tx += 1) {
      const x0 = (tx * sw) / tw;
      const x1 = ((tx + 1) * sw) / tw;
      const y0 = (ty * sh) / th;
      const y1 = ((ty + 1) * sh) / th;
      let weight = 0;
      let a = 0;
      const sum = [0, 0, 0];
      for (let y = Math.floor(y0); y < Math.ceil(y1); y += 1) {
        for (let x = Math.floor(x0); x < Math.ceil(x1); x += 1) {
          const w =
            (Math.min(x + 1, x1) - Math.max(x, x0)) * (Math.min(y + 1, y1) - Math.max(y, y0));
          const i = (y * sw + x) * 4;
          const alpha = (source[i + 3] ?? 0) / 255;
          for (let c = 0; c < 3; c += 1) sum[c] = (sum[c] ?? 0) + w * alpha * (source[i + c] ?? 0);
          a += w * alpha;
          weight += w;
        }
      }
      for (let c = 0; c < 3; c += 1) out.push(a > 0 ? Math.round((sum[c] ?? 0) / a) : 0);
      out.push(Math.round((a / weight) * 255));
    }
  }
  return out;
}

describe('resizeArea (renditions, MEDIA_STORAGE.md §2.4)', () => {
  it('returns the same pixels for the same size', () => {
    const data = noise(7 * 5 * 4, 1);
    for (let i = 3; i < data.length; i += 4) data[i] = 255;
    const out = resizeArea(raster(data, 7, 5), 7, 5);
    expect(Array.from(out.data)).toEqual(Array.from(data));
  });

  it('averages exact 2x2 blocks', () => {
    // Two 2x2 blocks in one row: (0,0,0,255) x4 and (200,100,40,255) x4.
    const data = new Uint8ClampedArray(4 * 2 * 4);
    for (let y = 0; y < 2; y += 1) {
      for (let x = 0; x < 4; x += 1) {
        data.set(x < 2 ? [0, 0, 0, 255] : [200, 100, 40, 255], (y * 4 + x) * 4);
      }
    }
    const out = resizeArea(raster(data, 4, 2), 2, 1);
    expect(Array.from(out.data)).toEqual([0, 0, 0, 255, 200, 100, 40, 255]);
  });

  it('weights fractional edges by their overlap', () => {
    // 3 source pixels into 2: the middle pixel is shared half and half.
    const data = new Uint8ClampedArray([0, 0, 0, 255, 90, 90, 90, 255, 180, 180, 180, 255]);
    const out = resizeArea(raster(data, 3, 1), 2, 1);
    // First: (0*1 + 90*0.5) / 1.5 = 30; second: (90*0.5 + 180*1) / 1.5 = 150.
    expect(Array.from(out.data)).toEqual([30, 30, 30, 255, 150, 150, 150, 255]);
  });

  it('matches the definition of the filter on random images at awkward ratios', () => {
    for (const [sw, sh, tw, th] of [
      [13, 9, 5, 4],
      [64, 40, 17, 11],
      [31, 31, 30, 7],
      [10, 3, 1, 1],
    ] as const) {
      const data = noise(sw * sh * 4, sw * 31 + sh);
      const out = resizeArea(raster(data, sw, sh), tw, th);
      const expected = reference(data, sw, sh, tw, th);
      expect(out.width).toBe(tw);
      expect(out.height).toBe(th);
      for (let i = 0; i < expected.length; i += 1) {
        expect(Math.abs((out.data[i] ?? 0) - (expected[i] ?? 0))).toBeLessThanOrEqual(1);
      }
    }
  });

  it('does not bleed the colour of a transparent pixel into the result', () => {
    // A red opaque pixel next to a fully transparent one with a green colour value.
    const data = new Uint8ClampedArray([255, 0, 0, 255, 0, 255, 0, 0]);
    const out = resizeArea(raster(data, 2, 1), 1, 1);
    expect(Array.from(out.data)).toEqual([255, 0, 0, 128]);
  });

  it('refuses to scale up', () => {
    const image = raster(new Uint8ClampedArray(4 * 4), 2, 2);
    expect(() => resizeArea(image, 3, 2)).toThrow(RangeError);
    expect(() => resizeArea(image, 2, 3)).toThrow(RangeError);
  });
});
