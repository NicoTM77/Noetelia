// Ambient declarations for what the media processors use and no installed type package provides.

declare module 'omggif' {
  /** The decoder of the `omggif` package (MIT): only the calls the GIF verifier makes. */
  export class GifReader {
    constructor(buffer: Uint8Array);
    readonly width: number;
    readonly height: number;
    numFrames(): number;
    decodeAndBlitFrameRGBA(frameNum: number, pixels: Uint8Array | Uint8ClampedArray): void;
  }
}

declare module 'omggif' {
  /** The encoder of the same package, used by test fixtures only. */
  export class GifWriter {
    constructor(
      buffer: Uint8Array,
      width: number,
      height: number,
      options?: { loop?: number; palette?: number[] },
    );
    addFrame(
      x: number,
      y: number,
      width: number,
      height: number,
      indexedPixels: ArrayLike<number>,
      options?: { palette?: number[]; delay?: number },
    ): number;
    end(): number;
  }
}

// The Node runtime provides WebAssembly; `lib: ES2024` without DOM does not declare it.
declare namespace WebAssembly {
  // eslint-disable-next-line @typescript-eslint/no-empty-object-type -- opaque handle
  interface Module {}
  function compile(bytes: Uint8Array): Promise<Module>;
}
