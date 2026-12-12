import { open } from 'node:fs/promises';

import type { DecodedBounds } from './policy.ts';
import { MediaRejection } from './types.ts';

/**
 * MP4 and M4A (MEDIA_STORAGE.md §2.1): a read-only walk of the ISO base media boxes within the
 * box, depth, track and duration bounds. Only H.264 (`avc1`/`avc3`) video and AAC (`mp4a` with an
 * MPEG-4 audio `esds`) tracks are accepted; the file is stored byte for byte, never re-encoded.
 * Only the `moov` box is read into memory (bounded); media data is never read.
 */

const VIDEO_BRANDS = new Set(['isom', 'iso2', 'mp41', 'mp42', 'avc1']);
const AUDIO_BRANDS = new Set(['M4A ', 'mp42']);
/** A larger `moov` is refused as a decoded-size bound (it holds the sample tables). */
const MAX_MOOV_BYTES = 128 * 1024 * 1024;

const CONTAINERS = new Set(['moov', 'trak', 'mdia', 'minf', 'stbl']);

export interface Mp4Info {
  readonly durationSeconds: number;
  readonly width: number | undefined;
  readonly height: number | undefined;
}

function invalid(message = 'The MP4 file is malformed.'): MediaRejection {
  return new MediaRejection('invalid_format', message);
}

function type(bytes: Uint8Array, offset: number): string {
  return String.fromCharCode(
    bytes[offset] ?? 0,
    bytes[offset + 1] ?? 0,
    bytes[offset + 2] ?? 0,
    bytes[offset + 3] ?? 0,
  );
}

interface Box {
  readonly type: string;
  readonly start: number;
  readonly headerSize: number;
  readonly end: number;
}

/** Reads one box header from `view`, checked against `limit` (the end of the parent). */
function boxAt(view: DataView, offset: number, limit: number): Box {
  if (offset + 8 > limit) throw invalid();
  let size = view.getUint32(offset);
  let headerSize = 8;
  if (size === 1) {
    if (offset + 16 > limit) throw invalid();
    const large = view.getBigUint64(offset + 8);
    if (large > BigInt(Number.MAX_SAFE_INTEGER)) throw invalid();
    size = Number(large);
    headerSize = 16;
  } else if (size === 0) {
    size = limit - offset;
  }
  if (size < headerSize || offset + size > limit) throw invalid();
  return {
    type: String.fromCharCode(
      view.getUint8(offset + 4),
      view.getUint8(offset + 5),
      view.getUint8(offset + 6),
      view.getUint8(offset + 7),
    ),
    start: offset,
    headerSize,
    end: offset + size,
  };
}

interface Track {
  handler: string | undefined;
  sampleTypes: string[];
  audioObjectType: number | undefined;
  width: number | undefined;
  height: number | undefined;
}

interface Counters {
  boxes: number;
}

/** MPEG-4 descriptor length: 1 to 4 bytes of 7 bits each. */
function descriptorLength(bytes: Uint8Array, offset: number): { length: number; next: number } {
  let length = 0;
  let next = offset;
  for (let i = 0; i < 4; i += 1) {
    const byte = bytes[next];
    if (byte === undefined) throw invalid();
    next += 1;
    length = (length << 7) | (byte & 0x7f);
    if ((byte & 0x80) === 0) return { length, next };
  }
  throw invalid();
}

/** The object type indication of an `esds` payload (0x40: MPEG-4 audio, i.e. AAC). */
function objectType(esds: Uint8Array): number | undefined {
  let offset = 4; // version and flags
  if (esds[offset] !== 0x03) return undefined;
  const es = descriptorLength(esds, offset + 1);
  offset = es.next + 2; // ES_ID
  const flags = esds[offset] ?? 0;
  offset += 1;
  if (flags & 0x80) offset += 2;
  if (flags & 0x40) offset += 1 + (esds[offset] ?? 0);
  if (flags & 0x20) offset += 2;
  if (esds[offset] !== 0x04) return undefined;
  const config = descriptorLength(esds, offset + 1);
  return esds[config.next];
}

function readSampleEntries(
  payload: Uint8Array,
  track: Track,
  bounds: DecodedBounds,
  counters: Counters,
): void {
  const view = new DataView(payload.buffer, payload.byteOffset, payload.byteLength);
  if (payload.length < 8) throw invalid();
  const count = view.getUint32(4);
  if (count === 0 || count > 8) throw invalid();
  let offset = 8;
  for (let i = 0; i < count; i += 1) {
    const entry = boxAt(view, offset, payload.length);
    counters.boxes += 1;
    track.sampleTypes.push(entry.type);
    if (entry.type === 'mp4a') {
      // AudioSampleEntry: 8 + 28 bytes, then child boxes.
      let child = entry.start + entry.headerSize + 28;
      while (child + 8 <= entry.end) {
        const box = boxAt(view, child, entry.end);
        counters.boxes += 1;
        if (counters.boxes > (bounds.maxBoxes ?? 200_000)) {
          throw new MediaRejection('decoded', 'The MP4 file has too many boxes.');
        }
        if (box.type === 'esds') {
          track.audioObjectType = objectType(payload.subarray(box.start + box.headerSize, box.end));
        }
        child = box.end;
      }
    }
    offset = entry.end;
  }
}

function walk(
  bytes: Uint8Array,
  start: number,
  end: number,
  depth: number,
  bounds: DecodedBounds,
  counters: Counters,
  state: { tracks: Track[]; current: Track | undefined; duration: number | undefined },
): void {
  if (depth > (bounds.maxBoxDepth ?? 16)) {
    throw new MediaRejection('decoded', 'The MP4 file nests boxes too deeply.');
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let offset = start;
  while (offset < end) {
    const box = boxAt(view, offset, end);
    counters.boxes += 1;
    if (counters.boxes > (bounds.maxBoxes ?? 200_000)) {
      throw new MediaRejection('decoded', 'The MP4 file has too many boxes.');
    }
    const payload = bytes.subarray(box.start + box.headerSize, box.end);
    if (box.type === 'trak') {
      if (state.tracks.length >= (bounds.maxTracks ?? 16)) {
        throw new MediaRejection('decoded', 'The MP4 file has too many tracks.');
      }
      state.current = {
        handler: undefined,
        sampleTypes: [],
        audioObjectType: undefined,
        width: undefined,
        height: undefined,
      };
      state.tracks.push(state.current);
    }
    if (CONTAINERS.has(box.type)) {
      walk(bytes, box.start + box.headerSize, box.end, depth + 1, bounds, counters, state);
    } else if (box.type === 'mvhd' && payload.length >= 28) {
      const pv = new DataView(payload.buffer, payload.byteOffset, payload.byteLength);
      const version = pv.getUint8(0);
      const timescale = version === 1 ? pv.getUint32(20) : pv.getUint32(12);
      const duration = version === 1 ? Number(pv.getBigUint64(24)) : pv.getUint32(16);
      if (timescale === 0) throw invalid();
      state.duration = duration / timescale;
    } else if (box.type === 'tkhd' && state.current !== undefined) {
      const pv = new DataView(payload.buffer, payload.byteOffset, payload.byteLength);
      const base = pv.getUint8(0) === 1 ? 88 : 76;
      if (payload.length >= base + 8) {
        state.current.width = pv.getUint32(base) / 65_536;
        state.current.height = pv.getUint32(base + 4) / 65_536;
      }
    } else if (box.type === 'hdlr' && state.current !== undefined && payload.length >= 12) {
      state.current.handler = type(payload, 8);
    } else if (box.type === 'stsd' && state.current !== undefined) {
      readSampleEntries(payload, state.current, bounds, counters);
    }
    offset = box.end;
  }
}

export async function inspectMp4(
  path: string,
  size: number,
  kind: 'video' | 'audio',
  bounds: DecodedBounds,
): Promise<Mp4Info> {
  const handle = await open(path, 'r');
  try {
    const counters: Counters = { boxes: 0 };
    const header = Buffer.alloc(16);
    let offset = 0;
    let moov: Uint8Array | undefined;
    let first = true;
    while (offset < size) {
      const { bytesRead } = await handle.read(header, 0, 16, offset);
      if (bytesRead < 8) throw invalid();
      const view = new DataView(header.buffer, header.byteOffset, bytesRead);
      let boxSize = view.getUint32(0);
      let headerSize = 8;
      if (boxSize === 1) {
        if (bytesRead < 16) throw invalid();
        const large = view.getBigUint64(8);
        if (large > BigInt(Number.MAX_SAFE_INTEGER)) throw invalid();
        boxSize = Number(large);
        headerSize = 16;
      } else if (boxSize === 0) {
        boxSize = size - offset;
      }
      const box = { type: type(header, 4), headerSize };
      if (boxSize < headerSize || offset + boxSize > size) throw invalid();
      counters.boxes += 1;
      if (counters.boxes > (bounds.maxBoxes ?? 200_000)) {
        throw new MediaRejection('decoded', 'The MP4 file has too many boxes.');
      }
      if (first) {
        if (box.type !== 'ftyp' || boxSize < box.headerSize + 8 || boxSize > 4096) throw invalid();
        const brands = Buffer.alloc(boxSize - box.headerSize);
        await handle.read(brands, 0, brands.length, offset + box.headerSize);
        const major = type(brands, 0);
        if (!(kind === 'video' ? VIDEO_BRANDS : AUDIO_BRANDS).has(major)) {
          throw invalid('The MP4 brand is not accepted for this media type.');
        }
        first = false;
      } else if (box.type === 'moov') {
        if (moov !== undefined) throw invalid();
        if (boxSize > MAX_MOOV_BYTES)
          throw new MediaRejection('decoded', 'The MP4 header is too large.');
        const body = Buffer.alloc(boxSize);
        const { bytesRead: read } = await handle.read(body, 0, boxSize, offset);
        if (read !== boxSize) throw invalid();
        moov = body;
      }
      offset += boxSize;
    }
    if (first || moov === undefined) throw invalid();

    const state: { tracks: Track[]; current: Track | undefined; duration: number | undefined } = {
      tracks: [],
      current: undefined,
      duration: undefined,
    };
    walk(moov, 0, moov.length, 1, bounds, counters, state);
    return summarize(state.tracks, state.duration, kind, bounds);
  } finally {
    await handle.close();
  }
}

function summarize(
  tracks: readonly Track[],
  duration: number | undefined,
  kind: 'video' | 'audio',
  bounds: DecodedBounds,
): Mp4Info {
  if (duration === undefined || !Number.isFinite(duration)) throw invalid();
  if (duration > (bounds.maxDurationSeconds ?? Infinity)) {
    throw new MediaRejection('decoded', 'The MP4 duration exceeds the bound.');
  }
  let video: Track | undefined;
  let audio = false;
  for (const track of tracks) {
    if (track.handler === 'vide') {
      if (
        track.sampleTypes.length === 0 ||
        track.sampleTypes.some((t) => t !== 'avc1' && t !== 'avc3')
      ) {
        throw invalid('Only H.264 video is accepted.');
      }
      video ??= track;
    } else if (track.handler === 'soun') {
      if (
        track.sampleTypes.length === 0 ||
        track.sampleTypes.some((t) => t !== 'mp4a') ||
        track.audioObjectType !== 0x40
      ) {
        throw invalid('Only AAC audio is accepted.');
      }
      audio = true;
    } else {
      throw invalid('Only H.264 video and AAC audio tracks are accepted.');
    }
  }
  if (kind === 'video' && video === undefined) throw invalid('The file has no video track.');
  if (kind === 'audio' && (video !== undefined || !audio))
    throw invalid('The file is not audio only.');
  return {
    durationSeconds: duration,
    width: video?.width === undefined ? undefined : Math.max(1, Math.round(video.width)),
    height: video?.height === undefined ? undefined : Math.max(1, Math.round(video.height)),
  };
}
