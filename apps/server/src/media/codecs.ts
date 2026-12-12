import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';

import type { Raster } from './types.ts';

/**
 * WebAssembly image codecs (jsquash: libpng-style PNG, MozJPEG, libwebp, resize) and the SVG
 * renderer (resvg). They run in the processing worker (`worker.ts`), never in the request
 * thread, and are initialised from the files of their npm packages (the packages' own loaders
 * cannot fetch a `file:` URL in Node). Modules are loaded once per thread.
 */

const require = createRequire(import.meta.url);

/** A DOM-style `ImageData`, which Node does not provide and the Rust codecs construct. */
class NodeImageData implements Raster {
  readonly data: Uint8ClampedArray;
  readonly width: number;
  readonly height: number;
  readonly colorSpace = 'srgb';

  constructor(data: Uint8ClampedArray, width: number, height: number) {
    this.data = data;
    this.width = width;
    this.height = height;
  }
}

function ensureImageData(): void {
  const scope = globalThis as { ImageData?: unknown };
  scope.ImageData ??= NodeImageData;
}

export function raster(data: Uint8ClampedArray, width: number, height: number): Raster {
  ensureImageData();
  return new NodeImageData(data, width, height);
}

async function compile(specifier: string): Promise<WebAssembly.Module> {
  return WebAssembly.compile(await readFile(require.resolve(specifier)));
}

type InitFn = (module: WebAssembly.Module) => unknown;

interface PngModule {
  decode(bytes: Uint8Array): Promise<Raster>;
  encode(image: Raster): Promise<ArrayBuffer>;
}
interface JpegModule {
  decode(bytes: Uint8Array, options?: { preserveOrientation?: boolean }): Promise<Raster>;
  encode(image: Raster, options?: { quality?: number }): Promise<ArrayBuffer>;
}
interface WebpModule {
  decode(bytes: Uint8Array): Promise<Raster>;
  encode(image: Raster, options?: { quality?: number; lossless?: number }): Promise<ArrayBuffer>;
}
interface ResizeModule {
  resize(
    image: Raster,
    options: { width: number; height: number; method?: string },
  ): Promise<Raster>;
}

/** A jsquash codec entry point: its `init` and its default export (the codec function). */
interface DecodeModule<T> {
  readonly default: T;
  readonly init: InitFn;
}

let pngPromise: Promise<PngModule> | undefined;
let jpegPromise: Promise<JpegModule> | undefined;
let webpPromise: Promise<WebpModule> | undefined;
let resizePromise: Promise<ResizeModule> | undefined;

export function png(): Promise<PngModule> {
  pngPromise ??= (async () => {
    ensureImageData();
    const wasm = await compile('@jsquash/png/codec/pkg/squoosh_png_bg.wasm');
    const dec = (await import('@jsquash/png/decode.js')) as unknown as DecodeModule<
      PngModule['decode']
    >;
    const enc = (await import('@jsquash/png/encode.js')) as unknown as DecodeModule<
      PngModule['encode']
    >;
    await dec.init(wasm);
    await enc.init(wasm);
    return { decode: dec.default, encode: enc.default };
  })();
  return pngPromise;
}

export function jpeg(): Promise<JpegModule> {
  jpegPromise ??= (async () => {
    ensureImageData();
    const dec = (await import('@jsquash/jpeg/decode.js')) as unknown as DecodeModule<
      JpegModule['decode']
    >;
    const enc = (await import('@jsquash/jpeg/encode.js')) as unknown as DecodeModule<
      JpegModule['encode']
    >;
    await dec.init(await compile('@jsquash/jpeg/codec/dec/mozjpeg_dec.wasm'));
    await enc.init(await compile('@jsquash/jpeg/codec/enc/mozjpeg_enc.wasm'));
    return { decode: dec.default, encode: enc.default };
  })();
  return jpegPromise;
}

export function webp(): Promise<WebpModule> {
  webpPromise ??= (async () => {
    ensureImageData();
    const dec = (await import('@jsquash/webp/decode.js')) as unknown as DecodeModule<
      WebpModule['decode']
    >;
    const enc = (await import('@jsquash/webp/encode.js')) as unknown as DecodeModule<
      WebpModule['encode']
    >;
    await dec.init(await compile('@jsquash/webp/codec/dec/webp_dec.wasm'));
    await enc.init(await compile('@jsquash/webp/codec/enc/webp_enc.wasm'));
    return { decode: dec.default, encode: enc.default };
  })();
  return webpPromise;
}

export function resizer(): Promise<ResizeModule> {
  resizePromise ??= (async () => {
    ensureImageData();
    const mod = (await import('@jsquash/resize')) as unknown as {
      default: ResizeModule['resize'];
      initResize: InitFn;
    };
    await mod.initResize(await compile('@jsquash/resize/lib/resize/pkg/squoosh_resize_bg.wasm'));
    return { resize: mod.default };
  })();
  return resizePromise;
}

export interface SvgRenderer {
  /** Intrinsic size of the document. */
  measure(svg: string): { width: number; height: number };
  /** Renders to PNG at the given width (the height follows the aspect ratio). */
  renderPng(svg: string, width: number): { png: Uint8Array; width: number; height: number };
}

interface ResvgModule {
  initWasm(module: WebAssembly.Module): Promise<void>;
  Resvg: new (
    svg: string,
    options?: { fitTo?: { mode: 'width'; value: number }; font?: { loadSystemFonts: boolean } },
  ) => {
    readonly width: number;
    readonly height: number;
    render(): {
      asPng(): Uint8Array;
      readonly width: number;
      readonly height: number;
      free(): void;
    };
    free(): void;
  };
}

let svgPromise: Promise<SvgRenderer> | undefined;

export function svgRenderer(): Promise<SvgRenderer> {
  svgPromise ??= (async () => {
    const mod = (await import('@resvg/resvg-wasm')) as unknown as ResvgModule;
    await mod.initWasm(await compile('@resvg/resvg-wasm/index_bg.wasm'));
    // No system fonts and no network or file access exist inside the WebAssembly sandbox:
    // external references cannot be loaded, text without an embedded font is not drawn.
    const options = { font: { loadSystemFonts: false } };
    return {
      measure(svg) {
        const doc = new mod.Resvg(svg, options);
        try {
          return { width: doc.width, height: doc.height };
        } finally {
          doc.free();
        }
      },
      renderPng(svg, width) {
        const doc = new mod.Resvg(svg, { ...options, fitTo: { mode: 'width', value: width } });
        try {
          const image = doc.render();
          try {
            return { png: image.asPng(), width: image.width, height: image.height };
          } finally {
            image.free();
          }
        } finally {
          doc.free();
        }
      },
    };
  })();
  return svgPromise;
}
