// Which renditions of an image exist, and the `src`/`srcset` that use only those.
//
// The server makes responsive renditions at 320, 640, 1280 and 2560 px "never upscaled and never
// wider than the stored image" (docs/MEDIA_STORAGE.md §2.4), and a rendition that does not exist
// answers 404. So a small image (a 64 px icon, a 900 px screenshot) has no `w1280`, and asking for
// one shows a broken image. The media record lists the renditions that exist (`MediaDescriptor.
// renditions`); the page asks for those and for `original`, nothing else.
import { mediaUrl } from './api.ts';
import type { MediaDescriptor } from './types.ts';

/** The widths the server can make, used only when a record does not list its renditions. */
const ALL_WIDTHS = [320, 640, 1280, 2560] as const;

export interface ImageSources {
  readonly src: string;
  /** Empty when only the original exists. */
  readonly srcSet: string;
}

interface Candidate {
  readonly width: number;
  readonly url: string;
}

/**
 * The sources of an image: every existing rendition (and the original, which is a candidate by its
 * own width) in `srcset`, and a `src` of at most `preferred` pixels so a single-resolution
 * fallback is not the largest file.
 */
export function imageSources(descriptor: MediaDescriptor, preferred = 1280): ImageSources {
  const listed = descriptor.renditions;
  const candidates: Candidate[] = [];
  if (listed === undefined) {
    // An older record or a fixture without the list: the widths the server may have made.
    for (const width of ALL_WIDTHS) {
      candidates.push({ width, url: mediaUrl(descriptor.id, `w${String(width)}`) });
    }
  } else {
    for (const entry of listed) {
      candidates.push({
        width: entry.width,
        url: mediaUrl(descriptor.id, entry.rendition === 'original' ? undefined : entry.rendition),
      });
    }
    // A record that lists nothing for a raster still has its original.
    if (!listed.some((entry) => entry.rendition === 'original') && descriptor.width !== undefined) {
      candidates.push({ width: descriptor.width, url: mediaUrl(descriptor.id) });
    }
  }
  const sorted = [...candidates].sort((a, b) => a.width - b.width);
  if (sorted.length === 0) return { src: mediaUrl(descriptor.id), srcSet: '' };
  // The largest candidate that is not above `preferred`; if all are, the smallest.
  const fallback = [...sorted].reverse().find((c) => c.width <= preferred) ?? sorted[0];
  return {
    src: fallback?.url ?? mediaUrl(descriptor.id),
    srcSet: sorted.length > 1 ? sorted.map((c) => `${c.url} ${String(c.width)}w`).join(', ') : '',
  };
}
