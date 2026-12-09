import { readFileSync } from 'node:fs';

import type { App } from '../app.ts';

/**
 * The two pages a browser needs to get in (v0.1.0, D-082): `/login` and `/auth/link` (the target
 * of the CLI setup/recovery link, docs/SECURITY.md §2.1), plus their one script and one style
 * sheet. They are static files read at start-up and served with the owner-approved header
 * profile; everything dynamic goes through the REST API. This is deliberately no web
 * application: the application UI is a separate card and brings its own, wider CSP profile.
 */

/** SEC-P4 disposition for these pages (D-082): no inline code, same-origin assets only. */
export const AUTH_PAGE_HEADERS: Readonly<Record<string, string>> = {
  'content-security-policy':
    "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; form-action 'none'; base-uri 'none'; frame-ancestors 'none'",
  'referrer-policy': 'no-referrer',
  'cache-control': 'no-store',
};

export const ASSET_PATH = '/auth/assets';

interface PageFile {
  readonly url: string;
  readonly file: string;
  readonly contentType: string;
}

const FILES: readonly PageFile[] = [
  { url: '/login', file: 'login.html', contentType: 'text/html; charset=utf-8' },
  { url: '/auth/link', file: 'link.html', contentType: 'text/html; charset=utf-8' },
  {
    url: `${ASSET_PATH}/auth.js`,
    file: 'auth.js',
    contentType: 'text/javascript; charset=utf-8',
  },
  { url: `${ASSET_PATH}/auth.css`, file: 'auth.css', contentType: 'text/css; charset=utf-8' },
];

const PAGES_DIRECTORY = new URL('./pages/', import.meta.url);

export function registerAuthPages(app: App): void {
  for (const page of FILES) {
    const content = readFileSync(new URL(page.file, PAGES_DIRECTORY));
    app.get(page.url, (_request, reply) => {
      void reply.headers(AUTH_PAGE_HEADERS).type(page.contentType);
      return reply.send(content);
    });
  }
}
