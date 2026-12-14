import { describe, expect, it } from 'vitest';

import { iccProfile, jpeg, withIccProfile } from '../test/media-fixtures.ts';
import { convertToSrgb, jpegIccProfile } from './icc.ts';
import { decodeJpeg } from './raster.ts';

/**
 * Colour conversion to sRGB (MEDIA_STORAGE.md §2.1, JPEG row): the embedded profile is read from
 * the file, applied to the pixels and then dropped with the other metadata.
 */

const pixel = (r: number, g: number, b: number): Uint8ClampedArray =>
  new Uint8ClampedArray([r, g, b, 255]);

describe('jpegIccProfile', () => {
  it('reassembles a profile split over several APP2 segments, in sequence order', async () => {
    const profile = iccProfile('display-p3');
    const file = withIccProfile(await jpeg(16, 12), profile, 100);
    expect(Buffer.from(jpegIccProfile(file) ?? []).equals(profile)).toBe(true);
  });

  it('returns nothing for a JPEG without a profile', async () => {
    expect(jpegIccProfile(await jpeg(16, 12))).toBeUndefined();
  });

  it('refuses an incomplete or inconsistent sequence', async () => {
    const base = await jpeg(16, 12);
    const profile = iccProfile('display-p3');
    const whole = withIccProfile(base, profile, 100);
    // Drop the first APP2 segment: sequence 1 of N is missing.
    const first = whole.indexOf(Buffer.from([0xff, 0xe2]));
    const length = whole.readUInt16BE(first + 2);
    const missing = Buffer.concat([whole.subarray(0, first), whole.subarray(first + 2 + length)]);
    expect(jpegIccProfile(missing)).toBeUndefined();
  });
});

describe('convertToSrgb', () => {
  it('leaves sRGB pixels alone when the profile is sRGB', () => {
    const data = pixel(12, 200, 99);
    expect(convertToSrgb(data, iccProfile('srgb'))).toBe('unchanged');
    expect(Array.from(data)).toEqual([12, 200, 99, 255]);
  });

  it('converts a Display P3 colour to the sRGB colour that looks the same', () => {
    // Display P3 (128, 64, 64) is linear (0.2158, 0.0513, 0.0513); in linear sRGB that is about
    // (0.2527, 0.0444, 0.0481), which encodes to sRGB (138, 59, 62).
    const data = pixel(128, 64, 64);
    expect(convertToSrgb(data, iccProfile('display-p3'))).toBe('converted');
    expect(data[0]).toBeGreaterThanOrEqual(137);
    expect(data[0]).toBeLessThanOrEqual(139);
    expect(data[1]).toBeGreaterThanOrEqual(58);
    expect(data[1]).toBeLessThanOrEqual(60);
    expect(data[2]).toBeGreaterThanOrEqual(61);
    expect(data[2]).toBeLessThanOrEqual(63);
    expect(data[3]).toBe(255);
  });

  it('keeps neutral greys and white on the grey axis', () => {
    for (const space of ['display-p3', 'adobe-rgb'] as const) {
      const grey = pixel(100, 100, 100);
      const white = pixel(255, 255, 255);
      convertToSrgb(grey, iccProfile(space));
      convertToSrgb(white, iccProfile(space));
      expect(Math.abs((grey[0] ?? 0) - (grey[1] ?? 0))).toBeLessThanOrEqual(1);
      expect(Math.abs((grey[1] ?? 0) - (grey[2] ?? 0))).toBeLessThanOrEqual(1);
      expect(Array.from(white.subarray(0, 3))).toEqual([255, 255, 255]);
    }
  });

  it('clips what sRGB cannot show instead of wrapping around', () => {
    // The most saturated Adobe RGB green lies outside sRGB.
    const data = pixel(0, 255, 0);
    convertToSrgb(data, iccProfile('adobe-rgb'));
    expect(Array.from(data)).toEqual([0, 255, 0, 255]);
  });

  it('does not touch the pixels of a profile it cannot apply', () => {
    for (const profile of [
      iccProfile('display-p3', { colourSpace: 'GRAY' }),
      iccProfile('display-p3', { colourSpace: 'CMYK' }),
      Buffer.from('this is not a profile'),
      Buffer.alloc(0),
      iccProfile('display-p3').subarray(0, 140),
    ]) {
      const data = pixel(128, 64, 64);
      expect(convertToSrgb(data, profile)).toBe('unsupported');
      expect(Array.from(data)).toEqual([128, 64, 64, 255]);
    }
  });
});

describe('decodeJpeg', () => {
  it('delivers sRGB pixels for a wide-gamut JPEG and the same pixels without a profile', async () => {
    const plain = await decodeJpeg(await jpeg(16, 12), {});
    const tagged = await decodeJpeg(
      withIccProfile(await jpeg(16, 12), iccProfile('display-p3')),
      {},
    );
    expect(tagged.width).toBe(plain.width);
    expect(Array.from(tagged.data)).not.toEqual(Array.from(plain.data));
    const same = await decodeJpeg(withIccProfile(await jpeg(16, 12), iccProfile('srgb')), {});
    expect(Array.from(same.data)).toEqual(Array.from(plain.data));
  });
});
