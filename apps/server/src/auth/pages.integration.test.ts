import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  ORIGIN,
  runCliOn,
  startHarness,
  tokenFromLink,
  type Harness,
} from '../test/auth-harness.ts';
import { AUTH_PAGE_HEADERS } from './pages.ts';

/**
 * The sign-in pages as the real server (start-up path included) delivers them, and the operator
 * journey they complete: the link the CLI prints opens a page that the server actually serves
 * (D-083; docs/SECURITY.md §2.1).
 */

let harness: Harness;

beforeEach(async () => {
  harness = await startHarness();
});

afterEach(async () => {
  await harness.close();
});

describe('sign-in pages on the running server', () => {
  it('serves each of the four URLs without a session, with the approved headers', async () => {
    for (const path of ['/login', '/auth/link', '/auth/assets/auth.js', '/auth/assets/auth.css']) {
      const response = await harness.http('GET', path);
      expect(response.status, path).toBe(200);
      for (const [name, value] of Object.entries(AUTH_PAGE_HEADERS)) {
        expect(response.headers[name], path).toBe(value);
      }
      expect(response.headers['x-content-type-options'], path).toBe('nosniff');
      expect(response.headers['set-cookie'], path).toBeUndefined();
    }
  });

  it('serves the page the CLI setup link points to; a browser sends only its path', async () => {
    const setup = await runCliOn(harness, ['auth', 'setup']);
    expect(setup.status).toBe(0);
    const link = new URL(setup.out.trim());
    expect(link.origin).toBe(ORIGIN);

    // A browser never sends the fragment, so the server sees (and logs) only the path.
    const page = await harness.http('GET', link.pathname);
    expect(page.status).toBe(200);
    expect(page.text).toContain('id="link-form"');
    const token = tokenFromLink(setup.out);
    expect(harness.logs.join('\n')).not.toContain(token);
    expect(page.text).not.toContain(token);
  });

  it('keeps unknown paths and wrong methods in problem form', async () => {
    const missing = await harness.http('GET', '/auth/links');
    expect(missing.status).toBe(404);
    expect(missing.headers['content-type']).toContain('application/problem+json');
    const post = await harness.http('POST', '/login', { body: {} });
    expect(post.status).toBe(405);
  });
});
