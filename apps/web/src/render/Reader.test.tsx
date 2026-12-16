// The renderer shows unavailable media as a state, never as a broken box, and treats every AST
// string as inert text (docs/SECURITY.md §4.3.1).
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';

import type { BlockNode } from '@noetelia/content';

import { S } from '../lib/strings.ts';
import type { MediaDescriptor } from '../lib/types.ts';
import { mockFetch, problem } from '../test/utils.tsx';

import { makeEnv, ReaderEnvContext } from './env.ts';
import { Blocks } from './Reader.tsx';

const KNOWN = '0198a000-0000-7000-8000-0000000000b1';
const UNKNOWN = '0198a000-0000-7000-8000-0000000000b2';
const DESCRIPTOR: MediaDescriptor = {
  id: KNOWN,
  media_type: 'image/png',
  kind: 'raster',
  width: 800,
  height: 600,
};

function image(
  media_id: string,
  alt: string | null = 'A diagram of the forgetting curve',
): BlockNode {
  return {
    type: 'image',
    media_id,
    alt,
    decorative: false,
    caption: [{ type: 'text', value: 'Figure 1' }],
    attribution: null,
    licence: null,
  };
}

function show(blocks: BlockNode[], media: MediaDescriptor[] = [DESCRIPTOR]) {
  const env = makeEnv({ link_targets: [], sources: [], media }, blocks, { language: 'en' });
  return render(
    <ReaderEnvContext.Provider value={env}>
      <Blocks blocks={blocks} />
    </ReaderEnvContext.Provider>,
  );
}

describe('unavailable media', () => {
  it('an image that is not in the included bundle shows the state, the alt text and the caption', () => {
    show([image(UNKNOWN)]);
    expect(screen.getByText(S.media.unavailable)).toBeTruthy();
    expect(document.body.textContent).toContain('A diagram of the forgetting curve');
    expect(screen.getByText('Figure 1')).toBeTruthy();
    expect(document.querySelector('img')).toBeNull();
  });

  it('an invalid media id never becomes a URL', () => {
    show([image('../../etc/passwd')], [{ ...DESCRIPTOR, id: '../../etc/passwd' }]);
    expect(screen.getByText(S.media.unavailable)).toBeTruthy();
    expect(document.querySelector('img')).toBeNull();
  });

  it('a known image is loaded from the same-origin media route with a responsive set', () => {
    show([image(KNOWN)]);
    const img = document.querySelector('img');
    expect(img?.getAttribute('src')).toBe(`/api/v1/media/${KNOWN}?rendition=w1280`);
    expect(img?.getAttribute('srcset')).toContain(`/api/v1/media/${KNOWN}?rendition=w320 320w`);
    expect(img?.getAttribute('alt')).toBe('A diagram of the forgetting curve');
    expect(img?.getAttribute('width')).toBe('800');
  });

  it('a file that fails to load (404, final) turns into the unavailable state without a retry', async () => {
    mockFetch({ [`GET /api/v1/media/${KNOWN}`]: () => problem(404, 'not_found') });
    show([image(KNOWN)]);
    document.querySelector('img')?.dispatchEvent(new Event('error'));
    expect(await screen.findByText(S.media.unavailable)).toBeTruthy();
    expect(screen.queryByRole('button', { name: S.media.tryAgain })).toBeNull();
  });

  it('a transient failure offers "Try again", and only the user retries', async () => {
    const http = mockFetch({
      [`GET /api/v1/media/${KNOWN}`]: () => problem(503, 'unavailable', { retryable: true }),
    });
    const user = userEvent.setup();
    show([image(KNOWN)]);
    document.querySelector('img')?.dispatchEvent(new Event('error'));
    const retry = await screen.findByRole('button', { name: S.media.tryAgain });
    // exactly one probe request so far: nothing retries by itself
    expect(http.calls).toHaveLength(1);
    await user.click(retry);
    await waitFor(() => {
      expect(document.querySelector('img')).not.toBeNull();
    });
  });

  it('audio and video that are not available say so', () => {
    show([
      { type: 'audio', media_id: UNKNOWN, title: 'Lecture 1', caption: [] },
      { type: 'video', media_id: UNKNOWN, url: null, title: 'Demo', caption: [] },
    ]);
    expect(screen.getByText(S.media.audioUnavailable)).toBeTruthy();
    expect(screen.getByText(S.media.videoUnavailable)).toBeTruthy();
    expect(document.querySelector('audio, video')).toBeNull();
  });
});

describe('inert rendering', () => {
  it('renders hostile text as text', () => {
    const hostile = '<img src=x onerror=alert(1)><script>alert(2)</script>';
    show([
      {
        type: 'paragraph',
        children: [
          { type: 'text', value: hostile },
          {
            type: 'link',
            url: 'javascript:alert(3)',
            children: [{ type: 'text', value: 'click' }],
          },
        ],
      },
    ]);
    expect(document.querySelector('script')).toBeNull();
    expect(document.querySelector('img')).toBeNull();
    expect(screen.getByText(hostile, { exact: false })).toBeTruthy();
    // a refused link keeps its label and loses its target
    expect(document.querySelector('a')).toBeNull();
    expect(document.body.textContent).toContain('click');
  });

  it('opens external links in no-referrer, no-opener mode', () => {
    show([
      {
        type: 'paragraph',
        children: [
          {
            type: 'link',
            url: 'https://example.org/a',
            children: [{ type: 'text', value: 'site' }],
          },
        ],
      },
    ]);
    const anchor = screen.getByText('site').closest('a');
    expect(anchor?.getAttribute('href')).toBe('https://example.org/a');
    expect(anchor?.getAttribute('rel')).toContain('noopener');
    expect(anchor?.getAttribute('rel')).toContain('noreferrer');
  });

  it('a video URL stays a disabled button while no provider is allowed, and makes no request', () => {
    const http = mockFetch({});
    show([
      {
        type: 'video',
        media_id: null,
        url: 'https://player.vimeo.com/video/1',
        title: 'Talk',
        caption: [],
      },
    ]);
    expect(http.calls).toHaveLength(0);
    expect(document.querySelector('iframe')).toBeNull();
    expect(screen.getByText(S.media.videoNotAllowed)).toBeTruthy();
  });
});
