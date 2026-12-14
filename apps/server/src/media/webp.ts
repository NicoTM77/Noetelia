import * as codecs from './codecs.ts';
import type { DecodedBounds } from './policy.ts';
import { checkDimensions } from './raster.ts';
import { MediaRejection, type Raster } from './types.ts';

/**
 * WebP (MEDIA_STORAGE.md §2.1): the RIFF container is parsed under the canvas, frame and pixel
 * bounds, every image (each animation frame included) is fully decoded as proof that its
 * bitstream is sound, and the stored file is **written by the server** from what was parsed:
 * only the image, alpha and animation chunks survive. ICC profile, EXIF and XMP chunks, unknown
 * chunks and any byte beyond the RIFF size are dropped. The bitstreams are not recompressed, so a
 * lossy file does not lose another generation.
 */

export interface WebpResult {
  readonly bytes: Uint8Array;
  readonly width: number;
  readonly height: number;
  readonly frames: number;
  /** The decoded pixels of a still image, for renditions; `undefined` for an animation. */
  readonly still: Raster | undefined;
  /** Whether a still image uses the lossless bitstream (VP8L). */
  readonly lossless: boolean;
}

interface Chunk {
  readonly id: string;
  readonly payload: Uint8Array;
}

const FLAG_ANIMATION = 0x02;
const FLAG_ALPHA = 0x10;

function invalid(): MediaRejection {
  return new MediaRejection('invalid_format', 'The WebP is malformed.');
}

const u16 = (b: Uint8Array, o: number): number => (b[o] ?? 0) | ((b[o + 1] ?? 0) << 8);
const u24 = (b: Uint8Array, o: number): number => u16(b, o) | ((b[o + 2] ?? 0) << 16);
const u32 = (b: Uint8Array, o: number): number => u24(b, o) + (b[o + 3] ?? 0) * 0x1000000;

function fourcc(bytes: Uint8Array, offset: number): string {
  return String.fromCharCode(
    bytes[offset] ?? 0,
    bytes[offset + 1] ?? 0,
    bytes[offset + 2] ?? 0,
    bytes[offset + 3] ?? 0,
  );
}

/** The chunks between `start` and `end`, each size checked against its parent. */
function chunksIn(bytes: Uint8Array, start: number, end: number): Chunk[] {
  const chunks: Chunk[] = [];
  let offset = start;
  while (offset < end) {
    if (offset + 8 > end) throw invalid();
    const size = u32(bytes, offset + 4);
    const payloadStart = offset + 8;
    if (payloadStart + size > end) throw invalid();
    chunks.push({
      id: fourcc(bytes, offset),
      payload: bytes.subarray(payloadStart, payloadStart + size),
    });
    offset = payloadStart + size + (size & 1);
  }
  return chunks;
}

function chunkBytes(id: string, payload: Uint8Array): Uint8Array {
  const out = new Uint8Array(8 + payload.length + (payload.length & 1));
  out.set(Buffer.from(id, 'latin1'), 0);
  new DataView(out.buffer).setUint32(4, payload.length, true);
  out.set(payload, 8);
  return out;
}

function riff(parts: readonly Uint8Array[]): Uint8Array {
  const body = Buffer.concat(parts);
  const head = Buffer.alloc(12);
  head.write('RIFF', 0, 'latin1');
  head.writeUInt32LE(body.length + 4, 4);
  head.write('WEBP', 8, 'latin1');
  return Buffer.concat([head, body]);
}

function extendedHeader(flags: number, width: number, height: number): Uint8Array {
  const payload = new Uint8Array(10);
  payload[0] = flags;
  const w = width - 1;
  const h = height - 1;
  payload.set(
    [w & 0xff, (w >> 8) & 0xff, (w >> 16) & 0xff, h & 0xff, (h >> 8) & 0xff, (h >> 16) & 0xff],
    4,
  );
  return chunkBytes('VP8X', payload);
}

interface ImageGroup {
  readonly alpha: Chunk | undefined;
  readonly image: Chunk;
  readonly width: number;
  readonly height: number;
}

/** Dimensions in a `VP8 ` (lossy key frame) or `VP8L` (lossless) bitstream header. */
function bitstreamSize(image: Chunk): { width: number; height: number } {
  const p = image.payload;
  if (image.id === 'VP8L') {
    if (p.length < 5 || p[0] !== 0x2f) throw invalid();
    const bits = u32(p, 1);
    return { width: (bits & 0x3fff) + 1, height: ((bits >>> 14) & 0x3fff) + 1 };
  }
  if (p.length < 10 || ((p[0] ?? 0) & 1) !== 0 || p[3] !== 0x9d || p[4] !== 0x01 || p[5] !== 0x2a) {
    throw invalid();
  }
  return { width: u16(p, 6) & 0x3fff, height: u16(p, 8) & 0x3fff };
}

function groupOf(chunks: readonly Chunk[]): ImageGroup {
  const images = chunks.filter((c) => c.id === 'VP8 ' || c.id === 'VP8L');
  const alphas = chunks.filter((c) => c.id === 'ALPH');
  const image = images[0];
  if (images.length !== 1 || image === undefined || alphas.length > 1) throw invalid();
  const alpha = alphas[0];
  if (alpha !== undefined && image.id === 'VP8L') throw invalid();
  return { alpha, image, ...bitstreamSize(image) };
}

/** A standalone file with one image, used to decode it. */
function standalone(group: ImageGroup): Uint8Array {
  const image = chunkBytes(group.image.id, group.image.payload);
  if (group.alpha === undefined) return riff([image]);
  return riff([
    extendedHeader(FLAG_ALPHA, group.width, group.height),
    chunkBytes('ALPH', group.alpha.payload),
    image,
  ]);
}

async function decodeGroup(group: ImageGroup): Promise<Raster> {
  let decoded: Raster;
  try {
    decoded = await (await codecs.webp()).decode(standalone(group));
  } catch {
    throw invalid();
  }
  if (decoded.width !== group.width || decoded.height !== group.height) throw invalid();
  return decoded;
}

export async function processWebp(bytes: Uint8Array, bounds: DecodedBounds): Promise<WebpResult> {
  if (bytes.length < 20 || fourcc(bytes, 0) !== 'RIFF' || fourcc(bytes, 8) !== 'WEBP') {
    throw invalid();
  }
  const declared = u32(bytes, 4) + 8;
  if (declared < 20 || declared > bytes.length) throw invalid();
  const chunks = chunksIn(bytes, 12, declared);
  const first = chunks[0];
  if (first === undefined) throw invalid();

  if (first.id !== 'VP8X') {
    // Simple format: exactly one bitstream chunk.
    if (chunks.length !== 1) throw invalid();
    const group = groupOf(chunks);
    checkDimensions(group, bounds, 'The WebP');
    const still = await decodeGroup(group);
    return {
      bytes: riff([chunkBytes(group.image.id, group.image.payload)]),
      width: group.width,
      height: group.height,
      frames: 1,
      still,
      lossless: group.image.id === 'VP8L',
    };
  }

  if (first.payload.length < 10) throw invalid();
  const flags = first.payload[0] ?? 0;
  const width = u24(first.payload, 4) + 1;
  const height = u24(first.payload, 7) + 1;
  checkDimensions({ width, height }, bounds, 'The WebP');
  const rest = chunks.slice(1);

  if ((flags & FLAG_ANIMATION) === 0) {
    const group = groupOf(rest);
    if (group.width !== width || group.height !== height) throw invalid();
    const still = await decodeGroup(group);
    const parts = [extendedHeader(flags & FLAG_ALPHA, width, height)];
    if (group.alpha !== undefined) parts.push(chunkBytes('ALPH', group.alpha.payload));
    parts.push(chunkBytes(group.image.id, group.image.payload));
    return {
      bytes: riff(parts),
      width,
      height,
      frames: 1,
      still,
      lossless: group.image.id === 'VP8L',
    };
  }

  const anim = rest.find((c) => c.id === 'ANIM');
  const frames = rest.filter((c) => c.id === 'ANMF');
  if (anim?.payload.length !== 6 || frames.length === 0) throw invalid();
  if (rest.some((c) => c.id === 'VP8 ' || c.id === 'VP8L' || c.id === 'ALPH')) throw invalid();
  if (frames.length > (bounds.maxFrames ?? 1)) {
    throw new MediaRejection('decoded', 'The WebP has too many frames.');
  }
  if (
    bounds.maxTotalPixels !== undefined &&
    frames.length * width * height > bounds.maxTotalPixels
  ) {
    throw new MediaRejection('decoded', 'The WebP exceeds the total decoded size bound.');
  }
  const parts = [
    extendedHeader(FLAG_ANIMATION | (flags & FLAG_ALPHA), width, height),
    chunkBytes('ANIM', anim.payload),
  ];
  for (const frame of frames) {
    const p = frame.payload;
    if (p.length < 16) throw invalid();
    const x = u24(p, 0) * 2;
    const y = u24(p, 3) * 2;
    const w = u24(p, 6) + 1;
    const h = u24(p, 9) + 1;
    if (x + w > width || y + h > height) throw invalid();
    checkDimensions({ width: w, height: h }, bounds, 'A WebP frame');
    const group = groupOf(chunksIn(p, 16, p.length));
    if (group.width !== w || group.height !== h) throw invalid();
    await decodeGroup(group);
    const inner: Uint8Array[] = [];
    if (group.alpha !== undefined) inner.push(chunkBytes('ALPH', group.alpha.payload));
    inner.push(chunkBytes(group.image.id, group.image.payload));
    parts.push(chunkBytes('ANMF', Buffer.concat([p.subarray(0, 16), ...inner])));
  }
  return {
    bytes: riff(parts),
    width,
    height,
    frames: frames.length,
    still: undefined,
    lossless: false,
  };
}
