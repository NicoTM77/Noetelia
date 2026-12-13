import { mkdir, open, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { GifWriter } from 'omggif';

import * as codecs from '../media/codecs.ts';
import { defaultMediaPolicy, lookupType } from '../media/policy.ts';
import { createWorkerRunner } from '../media/runner.ts';
import { box, H264, iccProfile, trak, withIccProfile } from './media-fixtures.ts';

/**
 * The files and the measurement behind `bounds.integration.test.ts` (MEDIA_STORAGE.md §2.6,
 * item 1): one file per media type at the largest size its bounds allow, and the peak memory and
 * time of the real worker runner on it. Run as a child process so that every measurement starts
 * from a fresh process and its peak is that of the job alone:
 *
 *   node bounds-probe.ts generate <case> <directory>   -> prints {"path","type","bytes"}
 *   node bounds-probe.ts measure <case> <path>         -> prints {"ok","seconds","peakBytes",...}
 */

/** Largest decoded size of a still image: the bound is 40 000 000 pixels, 6324 x 6324 fits it. */
const SIDE = 6324;
/** Three frames more than the total bound allows would be refused, so animations stay at it. */
const FULL_FRAMES = 5;

const POLICY = defaultMediaPolicy();

export interface ProbeCase {
  readonly type: string;
  readonly generate: (path: string) => Promise<void>;
}

/** A smooth picture with a little deterministic noise, so no codec finds it trivial. */
function picture(width: number, height: number, noise: number): ReturnType<typeof codecs.raster> {
  const data = new Uint8ClampedArray(width * height * 4);
  let state = 12345;
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const i = (y * width + x) * 4;
      state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
      const jitter = noise === 0 ? 0 : ((state >>> 24) % (2 * noise + 1)) - noise;
      data[i] = ((x >> 4) & 255) + jitter;
      data[i + 1] = ((y >> 4) & 255) + jitter;
      data[i + 2] = ((x + y) >> 5) + jitter;
      data[i + 3] = 255;
    }
  }
  return codecs.raster(data, width, height);
}

async function write(path: string, bytes: Uint8Array): Promise<void> {
  await writeFile(path, bytes);
}

/** A JPEG as large as the byte limit allows: the quality drops until the file fits. */
async function jpegWithin(limit: number, sampling: 1 | 2): Promise<Uint8Array> {
  const image = picture(SIDE, SIDE, 6);
  const encoder = await codecs.jpeg();
  for (const quality of [90, 75, 60, 45, 30, 15]) {
    const bytes = new Uint8Array(
      await encoder.encode(image, { quality, auto_subsample: false, chroma_subsample: sampling }),
    );
    if (bytes.length <= limit) return bytes;
  }
  throw new Error('no JPEG quality fits the byte limit');
}

function riffChunk(id: string, payload: Uint8Array): Buffer {
  const head = Buffer.alloc(8);
  head.write(id, 0, 'latin1');
  head.writeUInt32LE(payload.length, 4);
  return Buffer.concat([head, payload, Buffer.alloc(payload.length & 1)]);
}

/** An animated WebP of `frames` equal lossless frames of `side` x `side` pixels. */
async function animatedWebp(frames: number, side: number): Promise<Buffer> {
  const simple = Buffer.from(
    await (await codecs.webp()).encode(picture(side, side, 0), { quality: 85, lossless: 1 }),
  );
  const id = simple.toString('latin1', 12, 16);
  const payload = simple.subarray(20, 20 + simple.readUInt32LE(16));
  const header = Buffer.alloc(16);
  header.writeUIntLE(side - 1, 6, 3);
  header.writeUIntLE(side - 1, 9, 3);
  header.writeUIntLE(100, 12, 3);
  const frame = riffChunk('ANMF', Buffer.concat([header, riffChunk(id, payload)]));
  const vp8x = Buffer.alloc(10);
  vp8x[0] = 0x02;
  vp8x.writeUIntLE(side - 1, 4, 3);
  vp8x.writeUIntLE(side - 1, 7, 3);
  const body = Buffer.concat([
    riffChunk('VP8X', vp8x),
    riffChunk('ANIM', Buffer.alloc(6)),
    ...Array.from({ length: frames }, () => frame),
  ]);
  const head = Buffer.alloc(12);
  head.write('RIFF', 0, 'latin1');
  head.writeUInt32LE(body.length + 4, 4);
  head.write('WEBP', 8, 'latin1');
  return Buffer.concat([head, body]);
}

/** A GIF of `frames` frames of `width` x `height` pixels, with a pattern that compresses well. */
function animatedGif(frames: number, width: number, height: number): Buffer {
  const buffer = Buffer.alloc(20 * 1024 * 1024);
  const writer = new GifWriter(buffer, width, height, { loop: 0 });
  const palette = [0x000000, 0xff0000, 0x00ff00, 0x0000ff];
  const pixels = new Uint8Array(width * height);
  for (let frame = 0; frame < frames; frame += 1) {
    for (let i = 0; i < pixels.length; i += 1) pixels[i] = ((i % width) >> 3) % 4;
    writer.addFrame(0, 0, width, height, pixels, { palette, delay: 10 });
  }
  return Buffer.from(buffer.subarray(0, writer.end()));
}

function svg(
  width: number,
  height: number,
  body: string,
  viewBox = `0 0 ${String(width)} ${String(height)}`,
): string {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${String(width)}" height="${String(height)}" viewBox="${viewBox}">${body}</svg>`;
}

/** An MP4 whose `moov` is as large as it may be read (128 MiB) and holds many small boxes. */
async function largeMoov(path: string): Promise<void> {
  const mvhd = Buffer.alloc(100);
  mvhd.writeUInt32BE(1000, 12);
  mvhd.writeUInt32BE(2000, 16);
  const small = box('free');
  const many = Buffer.concat(Array.from({ length: 1000 }, () => small));
  const ftyp = box(
    'ftyp',
    Buffer.from('isom', 'latin1'),
    Buffer.alloc(4),
    Buffer.from('isom', 'latin1'),
  );
  const padding = 100 * 1024 * 1024;
  const smallBoxes = 150_000;
  const track = trak(H264);
  const moovSize = 8 + 108 + track.length + (8 + padding) + smallBoxes * 8;
  const head = Buffer.alloc(8);
  head.writeUInt32BE(moovSize, 0);
  head.write('moov', 4, 'latin1');
  const handle = await open(path, 'w');
  try {
    await handle.write(ftyp);
    await handle.write(head);
    await handle.write(box('mvhd', mvhd));
    await handle.write(track);
    const pad = Buffer.alloc(8);
    pad.writeUInt32BE(8 + padding, 0);
    pad.write('free', 4, 'latin1');
    await handle.write(pad);
    await handle.write(Buffer.alloc(padding));
    for (let i = 0; i < smallBoxes / 1000; i += 1) await handle.write(many);
    await handle.write(box('mdat', Buffer.from('media data')));
  } finally {
    await handle.close();
  }
}

export const CASES: Readonly<Record<string, ProbeCase>> = {
  'png-40mp': {
    type: 'image/png',
    generate: async (path) => {
      // As much noise as the byte limit lets through: noise-free first would understate the work.
      const encoder = await codecs.png();
      for (const noise of [1, 0]) {
        const bytes = new Uint8Array(await encoder.encode(picture(SIDE, SIDE, noise)));
        if (bytes.length <= 26_214_400) {
          await write(path, bytes);
          return;
        }
      }
      throw new Error('no PNG fits the byte limit');
    },
  },
  'jpeg-40mp-420': {
    type: 'image/jpeg',
    generate: async (path) => {
      await write(path, await jpegWithin(26_214_400, 2));
    },
  },
  // The heaviest JPEG: progressive, no chroma subsampling, and a wide-gamut profile whose pixels
  // are converted to sRGB (§2.1).
  'jpeg-40mp-444': {
    type: 'image/jpeg',
    generate: async (path) => {
      const bytes = Buffer.from(await jpegWithin(26_214_400 - 4096, 1));
      await write(path, withIccProfile(bytes, iccProfile('display-p3')));
    },
  },
  'webp-40mp': {
    type: 'image/webp',
    generate: async (path) => {
      const bytes = await (
        await codecs.webp()
      ).encode(picture(SIDE, SIDE, 0), {
        quality: 85,
        lossless: 1,
      });
      await write(path, new Uint8Array(bytes));
    },
  },
  'webp-animated-5-frames-40mp': {
    type: 'image/webp',
    generate: async (path) => {
      await write(path, await animatedWebp(FULL_FRAMES, SIDE));
    },
  },
  'webp-animated-300-frames': {
    type: 'image/webp',
    generate: async (path) => {
      await write(path, await animatedWebp(300, 816));
    },
  },
  'gif-5-frames-40mp': {
    type: 'image/gif',
    generate: async (path) => {
      await write(path, animatedGif(FULL_FRAMES, SIDE, SIDE));
    },
  },
  'gif-300-frames': {
    type: 'image/gif',
    generate: async (path) => {
      await write(path, animatedGif(300, 816, 816));
    },
  },
  'svg-100k-elements': {
    type: 'image/svg+xml',
    generate: async (path) => {
      // The element bound (100 000) and the byte limit (2 MiB) together: drawn rectangles and
      // empty groups. The root element counts too.
      const rects = Array.from(
        { length: 38_000 },
        (_, i) => `<rect x="${String(i % 4096)}" y="${String(i % 4001)}" width="3" height="3"/>`,
      ).join('');
      await writeFile(path, svg(4096, 4096, rects + '<g/>'.repeat(61_990)));
    },
  },
  'svg-tall': {
    type: 'image/svg+xml',
    generate: async (path) => {
      await writeFile(path, svg(1, 100_000, '<rect width="1" height="100000" fill="red"/>'));
    },
  },
  // 40 times taller than wide: drawn at 2560 pixels wide it would be 102 400 pixels high.
  'svg-narrow': {
    type: 'image/svg+xml',
    generate: async (path) => {
      await writeFile(path, svg(10, 400, '<rect width="10" height="400" fill="red"/>'));
    },
  },
  'svg-filter': {
    type: 'image/svg+xml',
    generate: async (path) => {
      await writeFile(
        path,
        svg(
          4096,
          4096,
          '<filter id="f"><feTurbulence baseFrequency="0.9" numOctaves="10"/><feGaussianBlur stdDeviation="200"/></filter><rect width="4096" height="4096" filter="url(#f)"/>',
        ),
      );
    },
  },
  'mp4-large-moov': {
    type: 'video/mp4',
    generate: largeMoov,
  },
};

async function generate(name: string, directory: string): Promise<void> {
  const probe = CASES[name];
  if (probe === undefined) throw new Error(`unknown case ${name}`);
  await mkdir(directory, { recursive: true });
  const path = join(directory, name);
  await probe.generate(path);
  console.log(JSON.stringify({ path, type: probe.type, bytes: (await stat(path)).size }));
}

async function measure(name: string, path: string, budgetSeconds?: number): Promise<void> {
  const probe = CASES[name];
  if (probe === undefined) throw new Error(`unknown case ${name}`);
  const policy = lookupType(POLICY, probe.type);
  if (policy === undefined) throw new Error(`no policy for ${probe.type}`);
  const size = (await stat(path)).size;
  const started = Date.now();
  const outcome = await createWorkerRunner().run(
    { path, size, policy, renditionWidths: POLICY.renditionWidths },
    (budgetSeconds ?? POLICY.timings.processingBudgetSeconds) * 1000,
  );
  const seconds = (Date.now() - started) / 1000;
  // The peak resident set of this process (kibibytes on Linux), which has done nothing else.
  const peakBytes = process.resourceUsage().maxRSS * 1024;
  console.log(
    JSON.stringify({
      ok: outcome.ok,
      kind: outcome.ok ? undefined : outcome.kind,
      seconds,
      peakBytes,
      uploadBytes: size,
      limitBytes: policy.maxUploadBytes,
      renditions: outcome.ok ? outcome.result.renditions.length : 0,
    }),
  );
}

const [mode, name = '', target = '', budget] = process.argv.slice(2);
if (mode === 'generate') await generate(name, target);
else if (mode === 'measure')
  await measure(name, target, budget === undefined ? undefined : Number(budget));
else throw new Error('usage: bounds-probe.ts generate|measure <case> <directory|path> [budget-s]');
