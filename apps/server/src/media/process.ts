import { open, readFile } from 'node:fs/promises';

import { processGif } from './gif.ts';
import { inspectMp4 } from './mp4.ts';
import {
  decodeJpeg,
  decodePng,
  encodeJpeg,
  encodePng,
  encodeWebp,
  renditionsOf,
} from './raster.ts';
import { processSvg } from './svg.ts';
import {
  MediaRejection,
  type ProcessOutcome,
  type ProcessRequest,
  type ProcessSuccess,
} from './types.ts';
import { processWebp } from './webp.ts';

/**
 * The processor of one received file, by its verified type (MEDIA_STORAGE.md §2.1). It runs in a
 * worker thread under the processing budget (`runner.ts`) but has no dependency on it, so tests
 * can call it directly. A processor either returns what to store or throws `MediaRejection`.
 */

const PDF_WINDOW = 1024;

async function checkPdf(path: string, size: number): Promise<void> {
  const handle = await open(path, 'r');
  try {
    const head = Buffer.alloc(Math.min(PDF_WINDOW, size));
    await handle.read(head, 0, head.length, 0);
    const tail = Buffer.alloc(Math.min(PDF_WINDOW, size));
    await handle.read(tail, 0, tail.length, size - tail.length);
    const headOk = /%PDF-[12]\./u.test(head.toString('latin1'));
    const tailOk = tail.toString('latin1').includes('%%EOF');
    if (!headOk || !tailOk) throw new MediaRejection('invalid_format', 'The PDF is malformed.');
  } finally {
    await handle.close();
  }
}

export async function processUpload(request: ProcessRequest): Promise<ProcessSuccess> {
  const { policy, path, size, renditionWidths } = request;
  const bounds = policy.decoded;
  switch (policy.sniff) {
    case 'png': {
      const image = await decodePng(await readFile(path), bounds);
      const stored = await encodePng(image);
      return {
        storedType: policy.type,
        stored,
        width: image.width,
        height: image.height,
        renditions: await renditionsOf(image, renditionWidths, policy.type, encodePng),
      };
    }
    case 'jpeg': {
      const image = await decodeJpeg(await readFile(path), bounds);
      const stored = await encodeJpeg(image);
      return {
        storedType: policy.type,
        stored,
        width: image.width,
        height: image.height,
        renditions: await renditionsOf(image, renditionWidths, policy.type, encodeJpeg),
      };
    }
    case 'webp': {
      const result = await processWebp(await readFile(path), bounds);
      const { still, lossless } = result;
      return {
        storedType: policy.type,
        stored: result.bytes,
        width: result.width,
        height: result.height,
        renditions:
          still === undefined
            ? []
            : await renditionsOf(still, renditionWidths, policy.type, (image) =>
                encodeWebp(image, lossless),
              ),
      };
    }
    case 'gif': {
      const result = await processGif(await readFile(path), bounds);
      return {
        storedType: policy.type,
        stored: result.bytes,
        width: result.width,
        height: result.height,
        renditions: [],
      };
    }
    case 'svg': {
      const result = await processSvg(await readFile(path), bounds, renditionWidths);
      return {
        storedType: policy.type,
        stored: result.bytes,
        width: result.width,
        height: result.height,
        renditions: result.renditions,
      };
    }
    case 'mp4-video':
    case 'mp4-audio': {
      const info = await inspectMp4(
        path,
        size,
        policy.sniff === 'mp4-video' ? 'video' : 'audio',
        bounds,
      );
      return {
        storedType: policy.type,
        stored: undefined,
        ...(info.width === undefined ? {} : { width: info.width }),
        ...(info.height === undefined ? {} : { height: info.height }),
        durationSeconds: info.durationSeconds,
        renditions: [],
      };
    }
    case 'pdf':
      await checkPdf(path, size);
      return { storedType: policy.type, stored: undefined, renditions: [] };
  }
}

/** `processUpload` with rejections as data, for the worker boundary. */
export async function runProcess(request: ProcessRequest): Promise<ProcessOutcome> {
  try {
    return { ok: true, result: await processUpload(request) };
  } catch (error) {
    if (error instanceof MediaRejection) {
      return { ok: false, kind: error.kind, message: error.message };
    }
    // Anything unexpected from a codec is a file the pipeline cannot vouch for: refuse it.
    return { ok: false, kind: 'invalid_format', message: 'The file could not be processed.' };
  }
}
