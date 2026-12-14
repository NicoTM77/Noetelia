import { fileURLToPath } from 'node:url';

import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

// Built exactly as docs/SECURITY.md §4.3.4 and §4.3.7 require:
// - `html.cspNonce` makes Vite emit `<meta property="csp-nonce">` (read by Vite's preload helper
//   and by the editor) and put the placeholder on the tags it generates; the server replaces every
//   occurrence of the placeholder per response.
// - `assetsInlineLimit: 0` keeps fonts and images as same-origin files: Vite otherwise inlines
//   small assets as `data:` URLs, which the document policy refuses.
export const NONCE_PLACEHOLDER = '__CSP_NONCE__';

// The shared parser runs from its source (the server build compiles it to dist first).
const content = fileURLToPath(new URL('../../packages/content/src/index.ts', import.meta.url));

export default defineConfig({
  plugins: [react()],
  base: '/',
  resolve: { alias: { '@noetelia/content': content } },
  html: { cspNonce: NONCE_PLACEHOLDER },
  build: { assetsInlineLimit: 0, sourcemap: false, target: 'es2023' },
  // Development only: the API and the sign-in pages are served by the application server.
  server: {
    proxy: {
      '/api': 'http://127.0.0.1:3000',
      '/login': 'http://127.0.0.1:3000',
      '/auth': 'http://127.0.0.1:3000',
    },
  },
});
