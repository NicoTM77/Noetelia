import { crc32 } from 'node:zlib';

import { GifWriter } from 'omggif';

import * as codecs from '../media/codecs.ts';

/**
 * Builders of small, valid media files for the tests (no binary blobs in the repository): real
 * encoders where one exists (PNG, JPEG, WebP), hand-written containers where it does not (GIF
 * with injected metadata, MP4, animated WebP, PDF). Every builder can add the hostile payload a
 * processor must remove or refuse, with a marker string the tests search for.
 */

export const MARKER = 'GPS-SECRET-MARKER-4711';

export function gradient(width: number, height: number): ReturnType<typeof codecs.raster> {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < width * height; i += 1) {
    data[i * 4] = (i * 7) % 256;
    data[i * 4 + 1] = (i * 3) % 256;
    data[i * 4 + 2] = 90;
    data[i * 4 + 3] = 255;
  }
  return codecs.raster(data, width, height);
}

function u32be(value: number): Buffer {
  const buffer = Buffer.alloc(4);
  buffer.writeUInt32BE(value);
  return buffer;
}

export async function png(width = 16, height = 12, withMetadata = false): Promise<Buffer> {
  const bytes = Buffer.from(await (await codecs.png()).encode(gradient(width, height)));
  if (!withMetadata) return bytes;
  // A `tEXt` chunk after IHDR (8 signature + 25 IHDR bytes): an ancillary chunk a re-encode drops.
  const type = Buffer.from('tEXt');
  const body = Buffer.concat([Buffer.from(`Comment\0${MARKER}`)]);
  const chunk = Buffer.concat([
    u32be(body.length),
    type,
    body,
    u32be(crc32(Buffer.concat([type, body]))),
  ]);
  return Buffer.concat([bytes.subarray(0, 33), chunk, bytes.subarray(33)]);
}

/** A JPEG; `exif` adds an APP1 segment with the marker and, optionally, an EXIF orientation. */
export async function jpeg(
  width = 16,
  height = 12,
  exif?: { orientation?: number },
): Promise<Buffer> {
  const bytes = Buffer.from(
    await (await codecs.jpeg()).encode(gradient(width, height), { quality: 80 }),
  );
  if (exif === undefined) return bytes;
  const entries = exif.orientation === undefined ? 0 : 1;
  const tiff = Buffer.concat([
    Buffer.from('II*\0'),
    Buffer.from([8, 0, 0, 0]),
    Buffer.from([entries, 0]),
    entries === 0
      ? Buffer.alloc(0)
      : Buffer.from([0x12, 0x01, 3, 0, 1, 0, 0, 0, exif.orientation ?? 1, 0, 0, 0]),
    Buffer.from([0, 0, 0, 0]),
  ]);
  const payload = Buffer.concat([Buffer.from('Exif\0\0'), tiff, Buffer.from(MARKER)]);
  const segment = Buffer.concat([
    Buffer.from([0xff, 0xe1]),
    Buffer.from([(payload.length + 2) >> 8, (payload.length + 2) & 0xff]),
    payload,
  ]);
  return Buffer.concat([bytes.subarray(0, 2), segment, bytes.subarray(2)]);
}

function riffChunk(id: string, payload: Buffer): Buffer {
  const head = Buffer.alloc(8);
  head.write(id, 0, 'latin1');
  head.writeUInt32LE(payload.length, 4);
  return Buffer.concat([
    head,
    payload,
    payload.length % 2 === 1 ? Buffer.alloc(1) : Buffer.alloc(0),
  ]);
}

function riff(chunks: Buffer[]): Buffer {
  const body = Buffer.concat(chunks);
  const head = Buffer.alloc(12);
  head.write('RIFF', 0, 'latin1');
  head.writeUInt32LE(body.length + 4, 4);
  head.write('WEBP', 8, 'latin1');
  return Buffer.concat([head, body]);
}

function vp8x(flags: number, width: number, height: number): Buffer {
  const payload = Buffer.alloc(10);
  payload[0] = flags;
  payload.writeUIntLE(width - 1, 4, 3);
  payload.writeUIntLE(height - 1, 7, 3);
  return riffChunk('VP8X', payload);
}

/** The bitstream chunk (`VP8 ` or `VP8L`) of a simple WebP file. */
function bitstreamOf(simple: Buffer): { id: string; payload: Buffer } {
  const id = simple.toString('latin1', 12, 16);
  const size = simple.readUInt32LE(16);
  return { id, payload: simple.subarray(20, 20 + size) };
}

export async function webp(
  width = 16,
  height = 12,
  options: { metadata?: boolean; lossless?: boolean } = {},
): Promise<Buffer> {
  const simple = Buffer.from(
    await (
      await codecs.webp()
    ).encode(gradient(width, height), {
      quality: 80,
      lossless: options.lossless === true ? 1 : 0,
    }),
  );
  if (options.metadata !== true) return simple;
  const { id, payload } = bitstreamOf(simple);
  return riff([
    vp8x(0x08 | 0x20, width, height),
    riffChunk('ICCP', Buffer.from('not a real profile')),
    riffChunk(id, payload),
    riffChunk('EXIF', Buffer.from(MARKER)),
  ]);
}

export async function animatedWebp(frames: number, width = 16, height = 12): Promise<Buffer> {
  const simple = Buffer.from(
    await (await codecs.webp()).encode(gradient(width, height), { quality: 80 }),
  );
  const { id, payload } = bitstreamOf(simple);
  const header = Buffer.alloc(16);
  header.writeUIntLE(width - 1, 6, 3);
  header.writeUIntLE(height - 1, 9, 3);
  header.writeUIntLE(100, 12, 3);
  const frame = riffChunk('ANMF', Buffer.concat([header, riffChunk(id, payload)]));
  return riff([
    vp8x(0x02, width, height),
    riffChunk('ANIM', Buffer.alloc(6)),
    ...Array.from({ length: frames }, () => frame),
    riffChunk('EXIF', Buffer.from(MARKER)),
  ]);
}

/** A GIF with `frames` frames; `metadata` adds a comment and an application extension. */
export function gif(frames = 1, width = 8, height = 6, metadata = false): Buffer {
  const buffer = Buffer.alloc(width * height * frames * 2 + 1024);
  const writer = new GifWriter(buffer, width, height, { loop: 0 });
  const palette = [0x000000, 0xff0000, 0x00ff00, 0x0000ff];
  for (let frame = 0; frame < frames; frame += 1) {
    const pixels = Array.from({ length: width * height }, (_, i) => (i + frame) % 4);
    writer.addFrame(0, 0, width, height, pixels, { palette, delay: 10 });
  }
  const bytes = Buffer.from(buffer.subarray(0, writer.end()));
  if (!metadata) return bytes;
  const text = Buffer.from(MARKER);
  const comment = Buffer.concat([Buffer.from([0x21, 0xfe, text.length]), text, Buffer.from([0])]);
  const app = Buffer.concat([
    Buffer.from([0x21, 0xff, 0x0b]),
    Buffer.from('XMP DataXMP'),
    Buffer.from([text.length]),
    text,
    Buffer.from([0]),
  ]);
  const body = bytes.subarray(0, bytes.length - 1);
  return Buffer.concat([body, comment, app, Buffer.from([0x3b]), Buffer.from(`<html>${MARKER}`)]);
}

export function box(type: string, ...payloads: Buffer[]): Buffer {
  const body = Buffer.concat(payloads);
  const head = Buffer.alloc(8);
  head.writeUInt32BE(8 + body.length, 0);
  head.write(type, 4, 'latin1');
  return Buffer.concat([head, body]);
}

export interface TrackSpec {
  readonly handler: 'vide' | 'soun' | 'text';
  /** Sample entry type, `avc1` for H.264 or `mp4a` for AAC. */
  readonly entry: string;
  /** Object type indication of the audio `esds` (0x40 is AAC); `null` omits the box. */
  readonly objectType?: number | null;
  readonly width?: number;
  readonly height?: number;
}

function esds(objectType: number): Buffer {
  const decoderConfig = Buffer.from([0x04, 13, objectType, 0x15, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
  const es = Buffer.concat([Buffer.from([0x03, 3 + decoderConfig.length, 0, 1, 0]), decoderConfig]);
  return box('esds', Buffer.alloc(4), es);
}

export function trak(spec: TrackSpec): Buffer {
  const tkhd = Buffer.alloc(84);
  tkhd.writeUInt32BE((spec.width ?? 0) * 65_536, 76);
  tkhd.writeUInt32BE((spec.height ?? 0) * 65_536, 80);
  const hdlr = Buffer.alloc(24);
  hdlr.write(spec.handler, 8, 'latin1');
  const entryHeader = Buffer.alloc(spec.entry === 'mp4a' ? 28 : 78);
  const entry = box(
    spec.entry,
    entryHeader,
    spec.entry === 'mp4a' && spec.objectType !== null
      ? esds(spec.objectType ?? 0x40)
      : Buffer.alloc(0),
  );
  const stsd = box('stsd', Buffer.from([0, 0, 0, 0, 0, 0, 0, 1]), entry);
  return box(
    'trak',
    box('tkhd', tkhd),
    box('mdia', box('hdlr', hdlr), box('minf', box('stbl', stsd))),
  );
}

/** An MP4/M4A with the given tracks. `moovBytes` pads the `moov` box for size-bound tests. */
export function mp4(options: {
  brand?: string;
  tracks: readonly TrackSpec[];
  durationSeconds?: number;
  trailing?: Buffer;
}): Buffer {
  const ftyp = box(
    'ftyp',
    Buffer.from(options.brand ?? 'isom', 'latin1'),
    Buffer.alloc(4),
    Buffer.from('isom', 'latin1'),
  );
  const mvhd = Buffer.alloc(100);
  mvhd.writeUInt32BE(1000, 12);
  mvhd.writeUInt32BE(Math.round((options.durationSeconds ?? 2) * 1000), 16);
  const moov = box('moov', box('mvhd', mvhd), ...options.tracks.map((track) => trak(track)));
  return Buffer.concat([
    ftyp,
    moov,
    box('mdat', Buffer.from('media data')),
    options.trailing ?? Buffer.alloc(0),
  ]);
}

export const H264: TrackSpec = { handler: 'vide', entry: 'avc1', width: 320, height: 240 };
export const AAC: TrackSpec = { handler: 'soun', entry: 'mp4a' };

export function pdf(text = 'hello'): Buffer {
  return Buffer.from(
    `%PDF-1.7\n1 0 obj\n<< /Type /Catalog >>\nendobj\n% ${text}\ntrailer\n<< >>\n%%EOF\n`,
  );
}

export const SVG_PLAIN =
  '<svg xmlns="http://www.w3.org/2000/svg" width="100" height="50" viewBox="0 0 100 50"><rect width="100" height="50" fill="#ff0000"/></svg>';

const fixed16 = (value: number): Buffer => {
  const buffer = Buffer.alloc(4);
  buffer.writeInt32BE(Math.round(value * 65536));
  return buffer;
};

function xyzTag(x: number, y: number, z: number): Buffer {
  return Buffer.concat([Buffer.from('XYZ \0\0\0\0'), fixed16(x), fixed16(y), fixed16(z)]);
}

/** The sRGB transfer function as an ICC parametric curve (type 3). */
function srgbCurve(): Buffer {
  const head = Buffer.alloc(12);
  head.write('para', 0, 'latin1');
  head.writeUInt16BE(3, 8);
  const parameters = [2.4, 1 / 1.055, 0.055 / 1.055, 1 / 12.92, 0.04045].map(fixed16);
  return Buffer.concat([head, ...parameters]);
}

/** A pure-gamma `curv` tone curve. */
function gammaCurve(gamma: number): Buffer {
  const head = Buffer.alloc(14);
  head.write('curv', 0, 'latin1');
  head.writeUInt32BE(1, 8);
  head.writeUInt16BE(Math.round(gamma * 256), 12);
  return Buffer.concat([head, Buffer.alloc(2)]);
}

export type ColourSpace = 'srgb' | 'display-p3' | 'adobe-rgb';

/**
 * A minimal ICC matrix/TRC profile (D50 colorants, as real profiles carry them). `colourSpace`
 * of the header can be changed to build the profile kinds the converter must not apply.
 */
export function iccProfile(space: ColourSpace, header: { colourSpace?: string } = {}): Buffer {
  const primaries: Record<ColourSpace, readonly (readonly [number, number, number])[]> = {
    srgb: [
      [0.43607, 0.22249, 0.01392],
      [0.38515, 0.71687, 0.09708],
      [0.14307, 0.06061, 0.7141],
    ],
    'display-p3': [
      [0.51512, 0.2412, -0.00105],
      [0.29198, 0.69225, 0.04189],
      [0.1571, 0.06657, 0.78407],
    ],
    'adobe-rgb': [
      [0.60974, 0.31111, 0.01947],
      [0.20528, 0.62567, 0.06087],
      [0.14919, 0.06322, 0.74457],
    ],
  };
  const curve = space === 'adobe-rgb' ? gammaCurve(2.19921875) : srgbCurve();
  const [red, green, blue] = primaries[space];
  const tags: [string, Buffer][] = [
    ['rXYZ', xyzTag(...(red ?? [0, 0, 0]))],
    ['gXYZ', xyzTag(...(green ?? [0, 0, 0]))],
    ['bXYZ', xyzTag(...(blue ?? [0, 0, 0]))],
    ['rTRC', curve],
    ['gTRC', curve],
    ['bTRC', curve],
  ];
  const table = Buffer.alloc(4 + tags.length * 12);
  table.writeUInt32BE(tags.length, 0);
  let offset = 128 + table.length;
  const bodies: Buffer[] = [];
  tags.forEach(([name, body], index) => {
    const padded = Buffer.concat([body, Buffer.alloc((4 - (body.length % 4)) % 4)]);
    table.write(name, 4 + index * 12, 'latin1');
    table.writeUInt32BE(offset, 8 + index * 12);
    table.writeUInt32BE(body.length, 12 + index * 12);
    bodies.push(padded);
    offset += padded.length;
  });
  const head = Buffer.alloc(128);
  head.writeUInt32BE(offset, 0);
  head.writeUInt32BE(0x04200000, 8);
  head.write('mntr', 12, 'latin1');
  head.write(header.colourSpace ?? 'RGB ', 16, 'latin1');
  head.write('XYZ ', 20, 'latin1');
  head.write('acsp', 36, 'latin1');
  return Buffer.concat([head, table, ...bodies]);
}

/** `jpeg` bytes with an ICC profile in APP2 segments (split in chunks, as large profiles are). */
export function withIccProfile(jpegBytes: Buffer, profile: Buffer, chunk = 60_000): Buffer {
  const parts: Buffer[] = [];
  for (let at = 0; at < profile.length; at += chunk) parts.push(profile.subarray(at, at + chunk));
  const segments = parts.map((part, index) => {
    const payload = Buffer.concat([
      Buffer.from('ICC_PROFILE\0', 'latin1'),
      Buffer.from([index + 1, parts.length]),
      part,
    ]);
    return Buffer.concat([
      Buffer.from([0xff, 0xe2, (payload.length + 2) >> 8, (payload.length + 2) & 0xff]),
      payload,
    ]);
  });
  return Buffer.concat([jpegBytes.subarray(0, 2), ...segments, jpegBytes.subarray(2)]);
}
