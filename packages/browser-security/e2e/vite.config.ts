import { defineConfig } from 'vite';

// Build of the evidence page exactly as the application is expected to be built:
// - `html.cspNonce` makes Vite emit `<meta property="csp-nonce">` (read by Vite's own preload
//   helper and by the editor) and put the placeholder on the tags it generates; the server
//   replaces every occurrence of the placeholder per response.
// - `assetsInlineLimit: 0` keeps fonts and images as same-origin files: Vite otherwise inlines
//   small assets as `data:` URLs, which `font-src 'self'` / `img-src 'self'` refuse.
export const NONCE_PLACEHOLDER = '__CSP_NONCE__';

export default defineConfig({
  root: new URL('./app/', import.meta.url).pathname,
  base: '/',
  html: { cspNonce: NONCE_PLACEHOLDER },
  build: {
    outDir: new URL('../dist/app/', import.meta.url).pathname,
    emptyOutDir: true,
    assetsInlineLimit: 0,
    sourcemap: false,
  },
});
