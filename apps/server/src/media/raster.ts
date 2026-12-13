import * as codecs from './codecs.ts';
import { convertToSrgb, jpegIccProfile } from './icc.ts';
import type { DecodedBounds } from './policy.ts';
import { resizeArea } from './resample.ts';
import { MediaRejection, rendition, type Raster, type RenditionOutput } from './types.ts';

/**
 * Raster images (PNG, JPEG and the still WebP path): the dimensions are read from the headers and
 * checked **before** any pixel is allocated; the decoder then runs on the same bounds, so a header
 * that lies cannot make it exceed them (MEDIA_STORAGE.md §2.2). Output is decoded and re-encoded,
 * which drops every ancillary chunk, EXIF/GPS/XMP block, embedded thumbnail and trailing byte.
 */

export const JPEG_QUALITY = 90;
export const WEBP_QUALITY = 85;

export interface Dimensions {
  readonly width: number;
  readonly height: number;
}

export function checkDimensions(size: Dimensions, bounds: DecodedBounds, what: string): void {
  const { width, height } = size;
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1) {
    throw new MediaRejection('invalid_format', `${what} has an invalid size.`);
  }
  if (
    (bounds.maxSide !== undefined && (width > bounds.maxSide || height > bounds.maxSide)) ||
    (bounds.maxPixels !== undefined && width * height > bounds.maxPixels)
  ) {
    throw new MediaRejection('decoded', `${what} exceeds the decoded size bounds.`);
  }
}

/** Width and height from the IHDR chunk, which must come first. */
export function pngDimensions(bytes: Uint8Array): Dimensions {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const ihdr = bytes.length >= 33 && view.getUint32(8) === 13 && view.getUint32(12) === 0x49484452;
  if (!ihdr) throw new MediaRejection('invalid_format', 'The PNG has no IHDR chunk.');
  return { width: view.getUint32(16), height: view.getUint32(20) };
}

const SOF_MARKERS = new Set([
  0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf,
]);

/** Width and height from the first start-of-frame segment; segments are walked, never skipped blindly. */
export function jpegDimensions(bytes: Uint8Array): Dimensions {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let offset = 2;
  while (offset + 4 <= bytes.length) {
    if (bytes[offset] !== 0xff)
      throw new MediaRejection('invalid_format', 'The JPEG is malformed.');
    const marker = bytes[offset + 1] ?? 0;
    if (marker === 0xff) {
      offset += 1;
      continue;
    }
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      offset += 2;
      continue;
    }
    if (marker === 0xd9 || marker === 0xda) break;
    const length = view.getUint16(offset + 2);
    if (length < 2) throw new MediaRejection('invalid_format', 'The JPEG is malformed.');
    if (SOF_MARKERS.has(marker)) {
      if (length < 8 || offset + 9 > bytes.length) {
        throw new MediaRejection('invalid_format', 'The JPEG is malformed.');
      }
      return { height: view.getUint16(offset + 5), width: view.getUint16(offset + 7) };
    }
    offset += 2 + length;
  }
  throw new MediaRejection('invalid_format', 'The JPEG has no frame header.');
}

function guard<T>(what: string, action: () => Promise<T>): Promise<T> {
  return action().catch((error: unknown) => {
    if (error instanceof MediaRejection) throw error;
    throw new MediaRejection('invalid_format', `The ${what} could not be decoded.`);
  });
}

export async function decodePng(bytes: Uint8Array, bounds: DecodedBounds): Promise<Raster> {
  checkDimensions(pngDimensions(bytes), bounds, 'The PNG');
  const image = await guard('PNG', async () => (await codecs.png()).decode(bytes));
  checkDimensions(image, bounds, 'The PNG');
  return image;
}

export async function decodeJpeg(bytes: Uint8Array, bounds: DecodedBounds): Promise<Raster> {
  checkDimensions(jpegDimensions(bytes), bounds, 'The JPEG');
  // `preserveOrientation: true` makes the decoder rotate the pixels to the EXIF orientation (the
  // option's name is the codec's; `false` leaves them as stored). The re-encode then writes no
  // orientation tag, so the picture still shows upright. A test pins this.
  const image = await guard('JPEG', async () =>
    (await codecs.jpeg()).decode(bytes, { preserveOrientation: true }),
  );
  checkDimensions(image, bounds, 'The JPEG');
  // The tag is dropped on re-encoding, so the pixels are brought to sRGB first (§2.1).
  const profile = jpegIccProfile(bytes);
  if (profile !== undefined) convertToSrgb(image.data, profile);
  return image;
}

export async function encodePng(image: Raster): Promise<Uint8Array> {
  return new Uint8Array(await (await codecs.png()).encode(image));
}

export async function encodeJpeg(image: Raster): Promise<Uint8Array> {
  return new Uint8Array(await (await codecs.jpeg()).encode(image, { quality: JPEG_QUALITY }));
}

export async function encodeWebp(image: Raster, lossless: boolean): Promise<Uint8Array> {
  return new Uint8Array(
    await (
      await codecs.webp()
    ).encode(image, {
      quality: WEBP_QUALITY,
      lossless: lossless ? 1 : 0,
    }),
  );
}

export type Encoder = (image: Raster) => Promise<Uint8Array>;

/**
 * Responsive renditions of one decoded image (§2.4): the configured widths that are strictly
 * smaller than the image (never upscaled, never wider than the stored image), in the stored
 * format. Each is produced from the full-size pixels, not from a smaller rendition, by the
 * streaming area filter of `resample.ts`, whose working memory is the rendition itself.
 */
export async function renditionsOf(
  image: Raster,
  widths: readonly number[],
  mediaType: string,
  encode: Encoder,
): Promise<RenditionOutput[]> {
  const outputs: RenditionOutput[] = [];
  for (const width of widths) {
    if (width >= image.width) continue;
    const height = Math.min(
      image.height,
      Math.max(1, Math.round((image.height * width) / image.width)),
    );
    const scaled = resizeArea(image, width, height);
    outputs.push({
      rendition: rendition(width),
      width: scaled.width,
      height: scaled.height,
      mediaType,
      bytes: await encode(scaled),
    });
  }
  return outputs;
}
