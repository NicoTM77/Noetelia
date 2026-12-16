// KaTeX and its style sheet are one lazy chunk: pages without a formula never download them (D-078).
// The fonts are bundled and served from the same origin (`font-src 'self'`).
import katex from 'katex';
import 'katex/dist/katex.min.css';

export default katex;
