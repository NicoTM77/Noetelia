import { GifReader } from 'omggif';

import { checkDimensions } from './raster.ts';
import type { DecodedBounds } from './policy.ts';
import { MediaRejection } from './types.ts';

/**
 * GIF (MEDIA_STORAGE.md §2.1): the container is parsed block by block under the frame and pixel
 * bounds, every frame is fully decoded as proof that its LZW stream is sound, and the stored file
 * is **written by the server** from what was parsed: header, screen descriptor, colour tables, a
 * canonical loop block, and per frame the graphic-control block, descriptor and image data.
 * Comment, plain-text and every other application extension are dropped, as is any byte after the
 * trailer, so metadata and appended payloads cannot survive. The image data is not recompressed
 * (that would need a quantiser and lose nothing but time); it is the decoder-verified original.
 */

export interface GifResult {
  readonly bytes: Uint8Array;
  readonly width: number;
  readonly height: number;
  readonly frames: number;
}

interface Frame {
  readonly control: Uint8Array | undefined;
  readonly descriptor: Uint8Array; // 9 bytes
  readonly localTable: Uint8Array;
  readonly minCodeSize: number;
  readonly blocks: Uint8Array[];
}

function invalid(): MediaRejection {
  return new MediaRejection('invalid_format', 'The GIF is malformed.');
}

export async function processGif(bytes: Uint8Array, bounds: DecodedBounds): Promise<GifResult> {
  await Promise.resolve();
  if (bytes.length < 14) throw invalid();
  const width = (bytes[6] ?? 0) | ((bytes[7] ?? 0) << 8);
  const height = (bytes[8] ?? 0) | ((bytes[9] ?? 0) << 8);
  checkDimensions({ width, height }, bounds, 'The GIF');
  const flags = bytes[10] ?? 0;
  const globalTable = flags & 0x80 ? 3 * 2 ** ((flags & 0x07) + 1) : 0;
  let offset = 13 + globalTable;
  if (offset > bytes.length) throw invalid();
  const screen = bytes.subarray(10, 13);
  const table = bytes.subarray(13, 13 + globalTable);

  const frames: Frame[] = [];
  let control: Uint8Array | undefined;
  let loop: number | undefined;
  let trailer = false;
  const maxFrames = bounds.maxFrames ?? 1;

  while (offset < bytes.length && !trailer) {
    const introducer = bytes[offset];
    offset += 1;
    if (introducer === 0x3b) {
      trailer = true;
    } else if (introducer === 0x21) {
      const label = bytes[offset];
      offset += 1;
      const blocks: Uint8Array[] = [];
      offset = readSubBlocks(bytes, offset, blocks);
      if (label === 0xf9) {
        const block = blocks[0];
        if (block?.length !== 4 || blocks.length !== 1) throw invalid();
        control = block;
      } else if (label === 0xff) {
        const id = blocks[0];
        const data = blocks[1];
        const netscape = id !== undefined && Buffer.from(id).toString('latin1') === 'NETSCAPE2.0';
        if (netscape && data?.length === 3 && data[0] === 1)
          loop = (data[1] ?? 0) | ((data[2] ?? 0) << 8);
      }
      // Comment (0xFE), plain text (0x01) and unknown extensions are dropped.
    } else if (introducer === 0x2c) {
      if (offset + 9 > bytes.length) throw invalid();
      const descriptor = bytes.subarray(offset, offset + 9);
      offset += 9;
      const local = descriptor[8] ?? 0;
      const tableBytes = local & 0x80 ? 3 * 2 ** ((local & 0x07) + 1) : 0;
      if (offset + tableBytes + 1 > bytes.length) throw invalid();
      const localTable = bytes.subarray(offset, offset + tableBytes);
      offset += tableBytes;
      const minCodeSize = bytes[offset] ?? 0;
      offset += 1;
      if (minCodeSize < 2 || minCodeSize > 8) throw invalid();
      const blocks: Uint8Array[] = [];
      offset = readSubBlocks(bytes, offset, blocks);
      frames.push({ control, descriptor, localTable, minCodeSize, blocks });
      control = undefined;
      if (frames.length > maxFrames) {
        throw new MediaRejection('decoded', 'The GIF has too many frames.');
      }
    } else {
      throw invalid();
    }
  }
  if (!trailer || frames.length === 0) throw invalid();

  for (const frame of frames) {
    const d = frame.descriptor;
    const w = (d[4] ?? 0) | ((d[5] ?? 0) << 8);
    const h = (d[6] ?? 0) | ((d[7] ?? 0) << 8);
    const x = (d[0] ?? 0) | ((d[1] ?? 0) << 8);
    const y = (d[2] ?? 0) | ((d[3] ?? 0) << 8);
    if (w === 0 || h === 0 || x + w > width || y + h > height) throw invalid();
  }
  if (
    bounds.maxTotalPixels !== undefined &&
    frames.length * width * height > bounds.maxTotalPixels
  ) {
    throw new MediaRejection('decoded', 'The GIF exceeds the total decoded size bound.');
  }

  verifyDecodes(bytes.subarray(0, offset), width, height, frames.length);
  return {
    bytes: serialize(width, height, screen, table, loop, frames),
    width,
    height,
    frames: frames.length,
  };
}

/** Reads data sub-blocks up to the zero-length terminator; returns the offset after it. */
function readSubBlocks(bytes: Uint8Array, start: number, into: Uint8Array[]): number {
  let offset = start;
  for (;;) {
    const length = bytes[offset];
    if (length === undefined) throw invalid();
    offset += 1;
    if (length === 0) return offset;
    if (offset + length > bytes.length) throw invalid();
    into.push(bytes.subarray(offset, offset + length));
    offset += length;
  }
}

/** Decodes every frame once (the decoder reads into one canvas-sized buffer). */
function verifyDecodes(bytes: Uint8Array, width: number, height: number, frames: number): void {
  try {
    const reader = new GifReader(Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength));
    if (reader.numFrames() !== frames) throw invalid();
    const canvas = new Uint8Array(width * height * 4);
    for (let index = 0; index < frames; index += 1) {
      reader.decodeAndBlitFrameRGBA(index, canvas);
    }
  } catch (error) {
    if (error instanceof MediaRejection) throw error;
    throw invalid();
  }
}

function serialize(
  width: number,
  height: number,
  screen: Uint8Array,
  table: Uint8Array,
  loop: number | undefined,
  frames: readonly Frame[],
): Uint8Array {
  const out: Uint8Array[] = [];
  const push = (data: ArrayLike<number>): void => {
    out.push(Uint8Array.from(data));
  };
  push(Buffer.from('GIF89a', 'latin1'));
  push([width & 0xff, width >> 8, height & 0xff, height >> 8]);
  push([screen[0] ?? 0, screen[1] ?? 0, 0]); // flags and background index kept, aspect ratio cleared
  out.push(table);
  if (loop !== undefined) {
    push([0x21, 0xff, 0x0b]);
    push(Buffer.from('NETSCAPE2.0', 'latin1'));
    push([0x03, 0x01, loop & 0xff, loop >> 8, 0x00]);
  }
  for (const frame of frames) {
    if (frame.control !== undefined) {
      push([0x21, 0xf9, 0x04]);
      out.push(frame.control);
      push([0x00]);
    }
    push([0x2c]);
    out.push(frame.descriptor, frame.localTable);
    push([frame.minCodeSize]);
    for (const block of frame.blocks) {
      push([block.length]);
      out.push(block);
    }
    push([0x00]);
  }
  push([0x3b]);
  return Buffer.concat(out);
}
