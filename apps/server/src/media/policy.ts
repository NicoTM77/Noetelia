/**
 * Media policy constants (docs/MEDIA_STORAGE.md §2; machine-readable form
 * `spec/openapi/media-policy.json`, which a unit test compares with this module so the two cannot
 * drift apart). The numeric values are adjustable starting defaults (D-085, O-9): an operator may
 * lower or raise the per-type byte limits up to the 2 GiB ceiling (`MEDIA_UPLOAD_LIMITS`).
 */

export type MediaKind = 'raster' | 'vector' | 'video' | 'audio' | 'document';
export type SniffKey = 'png' | 'jpeg' | 'webp' | 'gif' | 'svg' | 'mp4-video' | 'mp4-audio' | 'pdf';

export interface DecodedBounds {
  readonly maxPixels?: number;
  readonly maxSide?: number;
  readonly maxFrames?: number;
  readonly maxTotalPixels?: number;
  readonly maxElements?: number;
  readonly maxDepth?: number;
  readonly maxRenditionSide?: number;
  readonly maxDurationSeconds?: number;
  readonly maxTracks?: number;
  readonly maxBoxes?: number;
  readonly maxBoxDepth?: number;
}

export interface MediaTypePolicy {
  readonly type: string;
  readonly kind: MediaKind;
  readonly sniff: SniffKey;
  /** `inline`, or `attachment` for the download-only private source copies (PDF). */
  readonly disposition: 'inline' | 'attachment';
  readonly maxUploadBytes: number;
  readonly decoded: DecodedBounds;
}

export interface MediaTimings {
  readonly pendingTtlSeconds: number;
  readonly uploadRequestDeadlineSeconds: number;
  readonly uploadIdleTimeoutSeconds: number;
  readonly processingBudgetSeconds: number;
  readonly sweepMarginSeconds: number;
  readonly claimLeaseSeconds: number;
}

export interface MediaConcurrency {
  readonly maxInFlightPerPrincipal: number;
  readonly maxInFlightTotal: number;
  readonly processingSlots: number;
}

/** Collection (docs/MEDIA_STORAGE.md §6.2): the minimum age before a copy may be collected. */
export interface MediaCollection {
  /** `gc_grace_seconds`: minimum age of an unreferenced or withdrawn copy (seven days). */
  readonly graceSeconds: number;
  /** `gc_grace_min_seconds`: the lowest value an operator may configure (24 hours). */
  readonly graceMinSeconds: number;
}

export interface MediaPolicy {
  readonly types: readonly MediaTypePolicy[];
  readonly uploadByteCeiling: number;
  readonly renditionWidths: readonly number[];
  readonly timings: MediaTimings;
  readonly collection: MediaCollection;
  readonly concurrency: MediaConcurrency;
  readonly freeSpaceReserveBytes: number;
}

export const UPLOAD_BYTE_CEILING = 2_147_483_648;
export const RENDITION_WIDTHS: readonly number[] = [320, 640, 1280, 2560];

const RASTER_STILL: DecodedBounds = { maxPixels: 40_000_000, maxSide: 16_384 };
const RASTER_ANIMATED: DecodedBounds = {
  ...RASTER_STILL,
  maxFrames: 300,
  maxTotalPixels: 200_000_000,
};
const CONTAINER = { maxTracks: 16, maxBoxes: 200_000, maxBoxDepth: 16 } as const;

export const DEFAULT_TYPES: readonly MediaTypePolicy[] = [
  {
    type: 'image/png',
    kind: 'raster',
    sniff: 'png',
    disposition: 'inline',
    maxUploadBytes: 26_214_400,
    decoded: RASTER_STILL,
  },
  {
    type: 'image/jpeg',
    kind: 'raster',
    sniff: 'jpeg',
    disposition: 'inline',
    maxUploadBytes: 26_214_400,
    decoded: RASTER_STILL,
  },
  {
    type: 'image/webp',
    kind: 'raster',
    sniff: 'webp',
    disposition: 'inline',
    maxUploadBytes: 26_214_400,
    decoded: RASTER_ANIMATED,
  },
  {
    type: 'image/gif',
    kind: 'raster',
    sniff: 'gif',
    disposition: 'inline',
    maxUploadBytes: 26_214_400,
    decoded: RASTER_ANIMATED,
  },
  {
    type: 'image/svg+xml',
    kind: 'vector',
    sniff: 'svg',
    disposition: 'inline',
    maxUploadBytes: 2_097_152,
    decoded: { maxElements: 100_000, maxDepth: 64, maxRenditionSide: 4096 },
  },
  {
    type: 'video/mp4',
    kind: 'video',
    sniff: 'mp4-video',
    disposition: 'inline',
    maxUploadBytes: 536_870_912,
    decoded: { maxDurationSeconds: 21_600, ...CONTAINER },
  },
  {
    type: 'audio/mp4',
    kind: 'audio',
    sniff: 'mp4-audio',
    disposition: 'inline',
    maxUploadBytes: 134_217_728,
    decoded: { maxDurationSeconds: 43_200, ...CONTAINER },
  },
  {
    type: 'application/pdf',
    kind: 'document',
    sniff: 'pdf',
    disposition: 'attachment',
    maxUploadBytes: 104_857_600,
    decoded: {},
  },
];

export const DEFAULT_TIMINGS: MediaTimings = {
  pendingTtlSeconds: 1800,
  uploadRequestDeadlineSeconds: 1200,
  uploadIdleTimeoutSeconds: 30,
  processingBudgetSeconds: 60,
  sweepMarginSeconds: 300,
  claimLeaseSeconds: 600,
};

export const DEFAULT_COLLECTION: MediaCollection = {
  graceSeconds: 604_800,
  graceMinSeconds: 86_400,
};

export const DEFAULT_CONCURRENCY: MediaConcurrency = {
  maxInFlightPerPrincipal: 2,
  maxInFlightTotal: 4,
  processingSlots: 1,
};

export const FREE_SPACE_RESERVE_BYTES = 1_073_741_824;

export function defaultMediaPolicy(): MediaPolicy {
  return {
    types: DEFAULT_TYPES,
    uploadByteCeiling: UPLOAD_BYTE_CEILING,
    renditionWidths: RENDITION_WIDTHS,
    timings: DEFAULT_TIMINGS,
    collection: DEFAULT_COLLECTION,
    concurrency: DEFAULT_CONCURRENCY,
    freeSpaceReserveBytes: FREE_SPACE_RESERVE_BYTES,
  };
}

/** The allow-listed media types, in policy order (`accepted_media_types`). */
export function acceptedTypes(policy: MediaPolicy): string[] {
  return policy.types.map((entry) => entry.type);
}

/**
 * Looks up a declared `Content-Type`: compared case-insensitively and without parameters; a type
 * with a parameter, a missing type or an unlisted one is not allow-listed (API_SPECIFICATION §8.5.1).
 */
export function lookupType(
  policy: MediaPolicy,
  header: string | undefined,
): MediaTypePolicy | undefined {
  if (header === undefined) return undefined;
  const value = header.trim().toLowerCase();
  return policy.types.find((entry) => entry.type === value);
}

/**
 * Applies `type=bytes` overrides (`MEDIA_UPLOAD_LIMITS`): each type must be allow-listed and each
 * value an integer from 1 up to the ceiling.
 */
export function withUploadLimits(policy: MediaPolicy, raw: string | undefined): MediaPolicy {
  if (raw === undefined || raw.trim() === '') return policy;
  const overrides = new Map<string, number>();
  for (const part of raw.split(',')) {
    const [type, value, ...rest] = part.split('=').map((piece) => piece.trim());
    const bytes = Number(value);
    if (
      type === undefined ||
      value === undefined ||
      rest.length > 0 ||
      !policy.types.some((entry) => entry.type === type) ||
      !/^\d{1,10}$/u.test(value) ||
      bytes < 1 ||
      bytes > policy.uploadByteCeiling
    ) {
      throw new Error(`Invalid MEDIA_UPLOAD_LIMITS entry: ${part.trim()}`);
    }
    overrides.set(type, bytes);
  }
  return {
    ...policy,
    types: policy.types.map((entry) => {
      const bytes = overrides.get(entry.type);
      return bytes === undefined ? entry : { ...entry, maxUploadBytes: bytes };
    }),
  };
}

/**
 * Applies `MEDIA_GC_GRACE_SECONDS`: the minimum age of a copy before collection may remove it. An
 * integer from `graceMinSeconds` (24 hours, so a replayed upload never names a collected copy)
 * up to ten years.
 */
export const MAX_GC_GRACE_SECONDS = 10 * 365 * 86_400;

export function withGcGrace(policy: MediaPolicy, raw: string | undefined): MediaPolicy {
  if (raw === undefined || raw.trim() === '') return policy;
  const text = raw.trim();
  const seconds = Number(text);
  if (
    !/^\d{1,10}$/u.test(text) ||
    seconds < policy.collection.graceMinSeconds ||
    seconds > MAX_GC_GRACE_SECONDS
  ) {
    throw new Error(
      `Invalid MEDIA_GC_GRACE_SECONDS: ${text} (an integer from ${String(policy.collection.graceMinSeconds)} to ${String(MAX_GC_GRACE_SECONDS)})`,
    );
  }
  return { ...policy, collection: { ...policy.collection, graceSeconds: seconds } };
}
