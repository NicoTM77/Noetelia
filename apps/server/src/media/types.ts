import type { MediaTypePolicy } from './policy.ts';

/**
 * Contract between the upload pipeline and the file processors (docs/MEDIA_STORAGE.md §2). A
 * processor receives the path of the received (still unverified) bytes and either returns the
 * bytes to store or refuses the file; it never writes into the media volume itself.
 */

/** Why a processor refused a file: it is not what it claims to be, or it exceeds a decoded bound. */
export type RejectionKind = 'invalid_format' | 'decoded';

export class MediaRejection extends Error {
  readonly kind: RejectionKind;

  constructor(kind: RejectionKind, message: string) {
    super(message);
    this.name = 'MediaRejection';
    this.kind = kind;
  }
}

export interface ProcessRequest {
  /** The received bytes, in the media volume's `incoming/` directory. */
  readonly path: string;
  readonly size: number;
  readonly policy: MediaTypePolicy;
  /** Responsive rendition widths (MEDIA_STORAGE.md §2.4). */
  readonly renditionWidths: readonly number[];
}

export interface RenditionOutput {
  /** `w320`, `w640`, `w1280` or `w2560`. */
  readonly rendition: string;
  readonly width: number;
  readonly height: number;
  readonly mediaType: string;
  readonly bytes: Uint8Array;
}

export interface ProcessSuccess {
  readonly storedType: string;
  /** The bytes to store; `undefined` when the received file is stored unchanged (MP4, M4A, PDF). */
  readonly stored: Uint8Array | undefined;
  readonly width?: number;
  readonly height?: number;
  readonly durationSeconds?: number;
  readonly renditions: readonly RenditionOutput[];
}

/** The result as it crosses the worker boundary: rejections are data, not exceptions. */
export type ProcessOutcome =
  | { readonly ok: true; readonly result: ProcessSuccess }
  | { readonly ok: false; readonly kind: RejectionKind; readonly message: string };

/** Minimal RGBA image the codecs exchange (the DOM `ImageData` shape). */
export interface Raster {
  readonly data: Uint8ClampedArray;
  readonly width: number;
  readonly height: number;
}

export function rendition(width: number): string {
  return `w${String(width)}`;
}

/** The requested width a rendition name (`w320`) stands for; it names the rendition's file. */
export function renditionWidth(name: string): number {
  return Number(name.slice(1));
}
