import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  AAC,
  H264,
  MARKER,
  SVG_PLAIN,
  animatedWebp,
  gif,
  jpeg,
  mp4,
  pdf,
  png,
  webp,
} from '../test/media-fixtures.ts';
import { defaultMediaPolicy, lookupType, type DecodedBounds } from './policy.ts';
import { processUpload } from './process.ts';
import { jpegDimensions, pngDimensions } from './raster.ts';
import { MediaRejection, type ProcessSuccess } from './types.ts';

/**
 * The processors of MEDIA_STORAGE.md §2.1 on real bytes (hostile fixtures per type, SEC-C05): what
 * is stored is what the server produced, never the upload; a file that is not what it claims, or
 * that exceeds a decoded bound, is refused with the rejection the endpoint maps to its response.
 */

let dir: string;
const policy = defaultMediaPolicy();
let counter = 0;

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'noetelia-process-'));
});
afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
});

/** Runs the processor of `type` on `bytes`, optionally with other decoded bounds. */
async function run(
  type: string,
  bytes: Uint8Array,
  bounds: DecodedBounds = {},
): Promise<ProcessSuccess> {
  const entry = lookupType(policy, type);
  if (entry === undefined) throw new Error(`unknown type ${type}`);
  counter += 1;
  const path = join(dir, `upload-${String(counter)}`);
  await writeFile(path, bytes);
  return processUpload({
    path,
    size: bytes.length,
    policy: { ...entry, decoded: { ...entry.decoded, ...bounds } },
    renditionWidths: policy.renditionWidths,
  });
}

async function rejection(promise: Promise<unknown>): Promise<MediaRejection> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof MediaRejection) return error;
    throw error;
  }
  throw new Error('expected a MediaRejection');
}

const text = (bytes: Uint8Array | undefined): string => Buffer.from(bytes ?? []).toString('latin1');

describe('PNG', () => {
  it('re-encodes: ancillary chunks and the original bytes are gone', async () => {
    const upload = await png(16, 12, true);
    expect(upload.toString('latin1')).toContain(MARKER);
    const result = await run('image/png', upload);
    expect(result.storedType).toBe('image/png');
    expect(result.width).toBe(16);
    expect(result.height).toBe(12);
    expect(text(result.stored)).not.toContain(MARKER);
    expect(text(result.stored)).not.toContain('tEXt');
    expect(pngDimensions(result.stored ?? new Uint8Array())).toEqual({ width: 16, height: 12 });
    expect(result.renditions).toEqual([]);
  });

  it('makes renditions only below the image width, never upscaled', async () => {
    const result = await run('image/png', await png(700, 500));
    expect(result.renditions.map((r) => [r.rendition, r.width, r.height, r.mediaType])).toEqual([
      ['w320', 320, 229, 'image/png'],
      ['w640', 640, 457, 'image/png'],
    ]);
    for (const entry of result.renditions) {
      expect(pngDimensions(entry.bytes).width).toBe(entry.width);
    }
  });

  it('refuses dimensions above the bound from the header, before decoding', async () => {
    // IHDR claims 40001x1000 pixels; the file holds no pixel data at all.
    const lie = await png(8, 8);
    lie.writeUInt32BE(40_001, 16);
    lie.writeUInt32BE(1000, 20);
    expect((await rejection(run('image/png', lie))).kind).toBe('decoded');
    const tall = await png(8, 8);
    tall.writeUInt32BE(8, 16);
    tall.writeUInt32BE(16_385, 20);
    expect((await rejection(run('image/png', tall))).kind).toBe('decoded');
  });

  it('enforces the decoded bound on the decoder as well', async () => {
    expect((await rejection(run('image/png', await png(40, 40), { maxPixels: 1000 }))).kind).toBe(
      'decoded',
    );
  });

  it('refuses a corrupt body behind a valid header', async () => {
    const broken = (await png(16, 12)).subarray(0, 60);
    expect((await rejection(run('image/png', broken))).kind).toBe('invalid_format');
  });
});

describe('JPEG', () => {
  it('re-encodes: EXIF, the marker and trailing bytes are gone', async () => {
    const upload = Buffer.concat([await jpeg(16, 12, {}), Buffer.from(`<html>${MARKER}`)]);
    const result = await run('image/jpeg', upload);
    expect(text(result.stored)).not.toContain(MARKER);
    expect(text(result.stored)).not.toContain('Exif');
    expect(text(result.stored)).not.toContain('<html>');
    expect(result.width).toBe(16);
  });

  it('applies the EXIF orientation before it drops the tag', async () => {
    const rotated = await run('image/jpeg', await jpeg(16, 12, { orientation: 6 }));
    expect([rotated.width, rotated.height]).toEqual([12, 16]);
    expect(jpegDimensions(rotated.stored ?? new Uint8Array())).toEqual({ width: 12, height: 16 });
  });

  it('reads the bound from the start-of-frame header and refuses before decoding', async () => {
    expect((await rejection(run('image/jpeg', await jpeg(64, 64), { maxSide: 32 }))).kind).toBe(
      'decoded',
    );
  });

  it('refuses a body that is not a JPEG', async () => {
    expect((await rejection(run('image/jpeg', Buffer.from([0xff, 0xd8, 0xff, 0x00])))).kind).toBe(
      'invalid_format',
    );
  });
});

describe('WebP', () => {
  it('drops ICC, EXIF and unknown chunks and keeps the image', async () => {
    const upload = await webp(16, 12, { metadata: true });
    expect(upload.toString('latin1')).toContain(MARKER);
    const result = await run('image/webp', upload);
    const stored = text(result.stored);
    expect(stored).not.toContain(MARKER);
    expect(stored).not.toContain('EXIF');
    expect(stored).not.toContain('ICCP');
    expect([result.width, result.height]).toEqual([16, 12]);
  });

  it('keeps animation frames, refuses too many and drops trailing metadata', async () => {
    const result = await run('image/webp', await animatedWebp(3));
    expect(result.renditions).toEqual([]);
    expect(text(result.stored)).not.toContain(MARKER);
    expect((await rejection(run('image/webp', await animatedWebp(4), { maxFrames: 3 }))).kind).toBe(
      'decoded',
    );
    expect(
      (await rejection(run('image/webp', await animatedWebp(3), { maxTotalPixels: 500 }))).kind,
    ).toBe('decoded');
  });

  it('makes renditions of a still and rejects a corrupt bitstream', async () => {
    const result = await run('image/webp', await webp(700, 400));
    expect(result.renditions.map((r) => r.rendition)).toEqual(['w320', 'w640']);
    const upload = await webp(16, 12);
    upload.fill(0xff, 40);
    expect((await rejection(run('image/webp', upload))).kind).toBe('invalid_format');
  });
});

describe('GIF', () => {
  it('is rewritten without comment, application extensions and trailing bytes', async () => {
    const upload = gif(2, 8, 6, true);
    expect(upload.toString('latin1')).toContain(MARKER);
    const result = await run('image/gif', upload);
    const stored = text(result.stored);
    expect(stored).not.toContain(MARKER);
    expect(stored).not.toContain('<html>');
    expect(stored.startsWith('GIF89a')).toBe(true);
    expect(stored.endsWith(';')).toBe(true);
    expect([result.width, result.height]).toEqual([8, 6]);
  });

  it('refuses too many frames and too many total pixels', async () => {
    expect((await rejection(run('image/gif', gif(5), { maxFrames: 4 }))).kind).toBe('decoded');
    expect((await rejection(run('image/gif', gif(3), { maxTotalPixels: 100 }))).kind).toBe(
      'decoded',
    );
  });

  it('refuses a stream that does not decode', async () => {
    const upload = gif(1);
    upload.fill(0x07, upload.length - 12, upload.length - 2);
    expect((await rejection(run('image/gif', upload.subarray(0, upload.length - 3)))).kind).toBe(
      'invalid_format',
    );
  });
});

describe('SVG', () => {
  const sanitized = async (svg: string): Promise<string> =>
    text((await run('image/svg+xml', Buffer.from(svg))).stored);
  const wrap = (inner: string, attributes = ''): string =>
    `<svg xmlns="http://www.w3.org/2000/svg" width="40" height="20"${attributes}>${inner}</svg>`;

  it('keeps a plain drawing and renders PNG renditions', async () => {
    const result = await run('image/svg+xml', Buffer.from(SVG_PLAIN));
    expect(text(result.stored)).toContain('<rect');
    expect([result.width, result.height]).toEqual([100, 50]);
    expect(result.renditions.map((r) => [r.rendition, r.width, r.height, r.mediaType])).toEqual([
      ['w320', 320, 160, 'image/png'],
      ['w640', 640, 320, 'image/png'],
      ['w1280', 1280, 640, 'image/png'],
      ['w2560', 2560, 1280, 'image/png'],
    ]);
    expect(
      Buffer.from(result.renditions[0]?.bytes ?? [])
        .subarray(1, 4)
        .toString(),
    ).toBe('PNG');
  });

  const hostile: [string, string, string[]][] = [
    [
      'script element',
      wrap('<script>alert(1)</script><rect width="5" height="5"/>'),
      ['script', 'alert'],
    ],
    [
      'event handler',
      wrap('<rect width="5" height="5" onclick="alert(1)" onload="x()"/>'),
      ['onclick', 'onload'],
    ],
    ['onload on root', wrap('<rect width="5" height="5"/>', ' onload="alert(1)"'), ['onload']],
    [
      'foreignObject',
      wrap('<foreignObject><div xmlns="http://www.w3.org/1999/xhtml">hi</div></foreignObject>'),
      ['foreignObject', 'div'],
    ],
    [
      'javascript link',
      wrap('<a href="javascript:alert(1)"><rect width="5" height="5"/></a>'),
      ['javascript', 'href'],
    ],
    [
      'xlink javascript on use',
      wrap('<use xmlns:xlink="http://www.w3.org/1999/xlink" xlink:href="javascript:alert(1)"/>'),
      ['javascript'],
    ],
    ['external use', wrap('<use href="https://evil.example/x.svg#a"/>'), ['evil']],
    [
      'image with data URI',
      wrap('<image href="data:image/svg+xml;base64,PHN2Zz48L3N2Zz4="/>'),
      ['image', 'data:'],
    ],
    ['image with remote URL', wrap('<image href="https://evil.example/a.png"/>'), ['evil']],
    [
      'style element',
      wrap('<style>@import url(https://evil.example/a.css);</style>'),
      ['style', 'evil', '@import'],
    ],
    [
      'style attribute with remote url',
      wrap('<rect width="5" height="5" style="fill:url(https://evil.example/x);stroke:red"/>'),
      ['evil'],
    ],
    [
      'presentation attribute with remote url',
      wrap('<rect width="5" height="5" fill="url(https://evil.example/x)"/>'),
      ['evil'],
    ],
    [
      'animation of href',
      wrap(
        '<a><animate attributeName="href" values="javascript:alert(1)"/><rect width="5" height="5"/></a>',
      ),
      ['animate', 'javascript'],
    ],
    ['set element', wrap('<set attributeName="onmouseover" to="alert(1)"/>'), ['set', 'alert']],
    [
      'feImage',
      wrap('<filter id="f"><feImage href="https://evil.example/i.png"/></filter>'),
      ['feImage', 'evil'],
    ],
    [
      'processing instruction stylesheet',
      `<?xml-stylesheet href="https://evil.example/a.css"?>${wrap('<rect width="5" height="5"/>')}`,
      ['evil', 'stylesheet'],
    ],
    [
      'other namespace element',
      wrap('<html:script xmlns:html="http://www.w3.org/1999/xhtml">alert(1)</html:script>'),
      ['alert', 'script'],
    ],
    [
      'comment payload',
      wrap('<!-- <script>alert(1)</script> --><rect width="5" height="5"/>'),
      ['alert', '<!--'],
    ],
    ['CDATA outside text elements', wrap('<![CDATA[<script>alert(1)</script>]]>'), ['alert']],
  ];

  it.each(hostile)('removes %s', async (_name, svg, gone) => {
    const out = await sanitized(svg);
    for (const needle of gone) expect(out).not.toContain(needle);
    expect(out.startsWith('<svg xmlns="http://www.w3.org/2000/svg"')).toBe(true);
  });

  it('keeps fragment references and safe presentation styles', async () => {
    const out = await sanitized(
      wrap(
        '<defs><linearGradient id="g"><stop offset="0" stop-color="red"/></linearGradient></defs>' +
          '<rect width="5" height="5" style="fill:url(#g);stroke:blue;behavior:x" fill="url(#g)"/>' +
          '<use href="#g"/><text x="1" y="1">a &amp; b &lt;c&gt;</text>',
      ),
    );
    expect(out).toContain('fill="url(#g)"');
    expect(out).toContain('style="fill:url(#g);stroke:blue"');
    expect(out).toContain('<use href="#g">');
    expect(out).toContain('a &amp; b &lt;c&gt;');
  });

  it('refuses malformed XML, a doctype, entities, an HTML page and a wrong root', async () => {
    const refused = [
      '<svg xmlns="http://www.w3.org/2000/svg"><rect></svg>',
      '<!DOCTYPE svg [<!ENTITY a "boom">]><svg xmlns="http://www.w3.org/2000/svg">&a;</svg>',
      '<!DOCTYPE svg SYSTEM "https://evil.example/svg.dtd"><svg xmlns="http://www.w3.org/2000/svg"/>',
      wrap('<text>&undefined;</text>'),
      '<html><body><svg xmlns="http://www.w3.org/2000/svg"/></body></html>',
      '<svg><rect width="5" height="5"/></svg>',
      '<not-svg xmlns="http://www.w3.org/2000/svg"/>',
      '',
      '<?xml version="1.0"?>',
    ];
    for (const svg of refused) {
      expect((await rejection(run('image/svg+xml', Buffer.from(svg)))).kind, svg).toBe(
        'invalid_format',
      );
    }
    expect((await rejection(run('image/svg+xml', Buffer.from([0xff, 0xfe, 0x3c])))).kind).toBe(
      'invalid_format',
    );
  });

  it('refuses documents above the element and depth bounds', async () => {
    const wide = wrap('<rect width="1" height="1"/>'.repeat(20));
    expect(
      (await rejection(run('image/svg+xml', Buffer.from(wide), { maxElements: 10 }))).kind,
    ).toBe('decoded');
    const deep = wrap('<g>'.repeat(10) + '</g>'.repeat(10));
    expect((await rejection(run('image/svg+xml', Buffer.from(deep), { maxDepth: 5 }))).kind).toBe(
      'decoded',
    );
  });

  it('refuses an SVG with no usable size', async () => {
    const zero = '<svg xmlns="http://www.w3.org/2000/svg" width="0" height="0"/>';
    expect((await rejection(run('image/svg+xml', Buffer.from(zero)))).kind).toBe('invalid_format');
    // An absurd intrinsic size is reported clamped, and still renders at the rendition widths.
    const huge = await run(
      'image/svg+xml',
      Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="1e12" height="1e12"/>'),
    );
    expect([huge.width, huge.height]).toEqual([1_000_000, 1_000_000]);
  });
});

describe('MP4 and M4A', () => {
  it('accepts H.264 video with AAC audio, stores the file as is and reports its size', async () => {
    const upload = mp4({ tracks: [H264, AAC], durationSeconds: 12 });
    const result = await run('video/mp4', upload);
    expect(result.stored).toBeUndefined();
    expect([result.width, result.height, result.durationSeconds]).toEqual([320, 240, 12]);
  });

  it('accepts AAC audio only as audio/mp4 with the M4A brand', async () => {
    const result = await run(
      'audio/mp4',
      mp4({ brand: 'M4A ', tracks: [AAC], durationSeconds: 3 }),
    );
    expect(result.durationSeconds).toBe(3);
    expect((await rejection(run('audio/mp4', mp4({ tracks: [H264, AAC] })))).kind).toBe(
      'invalid_format',
    );
    expect((await rejection(run('audio/mp4', mp4({ brand: 'isom', tracks: [AAC] })))).kind).toBe(
      'invalid_format',
    );
  });

  it('refuses other codecs, other tracks and an unaccepted brand', async () => {
    const refused: [string, Buffer][] = [
      ['hevc', mp4({ tracks: [{ ...H264, entry: 'hvc1' }] })],
      ['mp3 in mp4a', mp4({ tracks: [H264, { ...AAC, objectType: 0x6b }] })],
      ['mp4a without esds', mp4({ tracks: [H264, { ...AAC, objectType: null }] })],
      ['text track', mp4({ tracks: [H264, { handler: 'text', entry: 'tx3g' }] })],
      ['audio only as video', mp4({ tracks: [AAC] })],
      ['brand', mp4({ brand: 'qt  ', tracks: [H264] })],
      ['truncated box', mp4({ tracks: [H264] }).subarray(0, 60)],
      ['no moov', Buffer.concat([mp4({ tracks: [H264] }).subarray(0, 28)])],
    ];
    for (const [name, upload] of refused) {
      const result = await rejection(run('video/mp4', upload));
      expect(result.kind, name).toBe('invalid_format');
    }
  });

  it('enforces the track, box and duration bounds', async () => {
    const many = mp4({ tracks: [H264, AAC, AAC, AAC] });
    expect((await rejection(run('video/mp4', many, { maxTracks: 3 }))).kind).toBe('decoded');
    expect((await rejection(run('video/mp4', many, { maxBoxes: 5 }))).kind).toBe('decoded');
    expect((await rejection(run('video/mp4', many, { maxBoxDepth: 2 }))).kind).toBe('decoded');
    const long = mp4({ tracks: [H264], durationSeconds: 100 });
    expect((await rejection(run('video/mp4', long, { maxDurationSeconds: 99 }))).kind).toBe(
      'decoded',
    );
  });
});

describe('PDF', () => {
  it('is checked by signature at both ends and stored unchanged', async () => {
    const result = await run('application/pdf', pdf());
    expect(result.stored).toBeUndefined();
    expect(result.storedType).toBe('application/pdf');
    expect((await rejection(run('application/pdf', Buffer.from('%PDF-1.4\nno end')))).kind).toBe(
      'invalid_format',
    );
    expect((await rejection(run('application/pdf', Buffer.from('hello %%EOF')))).kind).toBe(
      'invalid_format',
    );
  });
});
