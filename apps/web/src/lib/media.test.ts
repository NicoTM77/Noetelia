// Regression: an image narrower than the responsive widths was shown broken, because the server
// makes no rendition wider than the stored image and answers 404 for a missing one
// (docs/MEDIA_STORAGE.md §2.4), while the page always asked for `w1280` and `w320…w2560`.
import { describe, expect, it } from 'vitest';

import { imageSources } from './media.ts';
import type { MediaDescriptor } from './types.ts';

const ID = '01a28100-98d4-7c91-93e8-f030a609110e';
const url = (rendition?: string): string =>
  `/api/v1/media/${ID}${rendition === undefined ? '' : `?rendition=${rendition}`}`;
const base: MediaDescriptor = { id: ID, media_type: 'image/png', kind: 'raster' };
const entry = (rendition: 'original' | 'w320' | 'w640' | 'w1280' | 'w2560', width: number) => ({
  rendition,
  width,
  height: Math.round(width * 0.75),
  media_type: 'image/png',
});

describe('imageSources', () => {
  it('a 64 px image has only its original: no rendition is requested', () => {
    expect(imageSources({ ...base, width: 64, renditions: [entry('original', 64)] })).toEqual({
      src: url(),
      srcSet: '',
    });
  });

  it('a 900 px image offers the renditions below it and its original, never w1280', () => {
    const result = imageSources({
      ...base,
      width: 900,
      renditions: [entry('original', 900), entry('w320', 320), entry('w640', 640)],
    });
    expect(result.src).toBe(url());
    expect(result.srcSet).toBe(`${url('w320')} 320w, ${url('w640')} 640w, ${url()} 900w`);
    expect(result.srcSet).not.toContain('w1280');
  });

  it('a large image falls back to the w1280 rendition and offers all of them', () => {
    const result = imageSources({
      ...base,
      width: 4000,
      renditions: [
        entry('original', 4000),
        entry('w320', 320),
        entry('w640', 640),
        entry('w1280', 1280),
        entry('w2560', 2560),
      ],
    });
    expect(result.src).toBe(url('w1280'));
    expect(result.srcSet.split(', ')).toHaveLength(5);
  });

  it('a record without the list keeps the former behaviour (all four widths)', () => {
    const result = imageSources(base);
    expect(result.src).toBe(url('w1280'));
    expect(result.srcSet).toContain(`${url('w320')} 320w`);
  });

  it('a raster whose record lists no original still has it, by its own width', () => {
    const result = imageSources({ ...base, width: 200, renditions: [] });
    expect(result).toEqual({ src: url(), srcSet: '' });
  });
});
