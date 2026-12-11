import js from '@eslint/js';
import reactHooks from 'eslint-plugin-react-hooks';
import globals from 'globals';
import tseslint from 'typescript-eslint';

// Framework-independent packages (docs/ARCHITECTURE.md §4, dependency rules 1-2; D-040).
// They must not import HTTP, UI, or database frameworks, nor anything from the apps.
const frameworkImports = [
  'fastify',
  '@fastify/*',
  'react',
  'react/*',
  'react-dom',
  'react-dom/*',
  '@tanstack/*',
  'react-aria-components',
  'pg',
  'pg-*',
  'kysely',
  'vite',
];

// Sinks the web application must never use (docs/SECURITY.md §4.3.2, SEC-P4): content reaches
// the DOM only through text nodes and fixed element/attribute names, so the enforced CSP is the
// second line of defence, not the first. Exported for scripts/eslint-web-sinks.test.js.
export const webSinkRestrictions = [
  {
    selector: 'AssignmentExpression[left.property.name=/^(innerHTML|outerHTML)$/]',
    message: 'Markup sink: build elements with createElement/textContent (SECURITY.md §4.3.2).',
  },
  {
    selector: "CallExpression[callee.property.name='insertAdjacentHTML']",
    message: 'Markup sink: build elements with createElement/textContent (SECURITY.md §4.3.2).',
  },
  {
    selector:
      "CallExpression[callee.object.name='document'][callee.property.name=/^(write|writeln)$/]",
    message: 'Markup sink: document.write is not allowed (SECURITY.md §4.3.2).',
  },
  {
    selector: "JSXAttribute[name.name='dangerouslySetInnerHTML']",
    message: 'Markup sink: dangerouslySetInnerHTML is not allowed (SECURITY.md §4.3.2).',
  },
  {
    selector: "CallExpression[callee.property.name='renderToString'][callee.object.name='katex']",
    message:
      'KaTeX HTML strings carry style attributes and need a markup sink: use katex.render (SECURITY.md §4.3.2).',
  },
  {
    selector:
      "CallExpression[callee.property.name='setAttribute'][arguments.0.value=/^(style|srcdoc|on.*)$/i]",
    message:
      'style, srcdoc and on* attributes are refused by the CSP: use classes or the CSSOM (SECURITY.md §4.3.2).',
  },
  {
    selector: "CallExpression[callee.name='eval'], NewExpression[callee.name='Function']",
    message: 'Dynamic code evaluation is refused by the CSP (SECURITY.md §4.3.2).',
  },
  {
    selector:
      "CallExpression[callee.name=/^(setTimeout|setInterval)$/][arguments.0.type='Literal']",
    message: 'String timers evaluate code and are refused by the CSP (SECURITY.md §4.3.2).',
  },
];

export default tseslint.config(
  {
    ignores: [
      '**/node_modules/**',
      '**/dist/**',
      '**/coverage/**',
      '.worktrees/**',
      'docs/**',
      'spec/**',
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.strictTypeChecked,
  ...tseslint.configs.stylisticTypeChecked,
  {
    languageOptions: {
      parserOptions: { projectService: true, tsconfigRootDir: import.meta.dirname },
    },
    rules: {
      '@typescript-eslint/consistent-type-imports': 'error',
    },
  },
  { files: ['**/*.js'], ...tseslint.configs.disableTypeChecked },
  { files: ['**/*.js'], languageOptions: { globals: globals.node } },
  // Served to browsers by the sign-in pages (D-083) and the evidence page (SECURITY.md §4.3);
  // these run in the page, not in Node.
  {
    files: ['apps/server/src/auth/pages/*.js', 'packages/browser-security/e2e/app/public/*.js'],
    languageOptions: { globals: { ...globals.browser } },
  },
  {
    files: ['apps/server/**/*.ts', '**/vite.config.ts'],
    languageOptions: { globals: globals.node },
  },
  {
    files: ['apps/web/**/*.{ts,tsx}'],
    ...reactHooks.configs.flat.recommended,
    languageOptions: { globals: globals.browser },
  },
  {
    files: ['apps/web/**/*.{ts,tsx}'],
    rules: { 'no-restricted-syntax': ['error', ...webSinkRestrictions] },
  },
  {
    files: ['packages/*/src/**/*.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: frameworkImports,
              message:
                'packages/* are framework-independent (ARCHITECTURE.md §4, D-040): no HTTP, UI or database framework imports.',
            },
            {
              group: ['**/apps/**', '@noetelia/server', '@noetelia/web'],
              message: 'packages/* must not depend on apps/* (ARCHITECTURE.md §4).',
            },
          ],
        },
      ],
    },
  },
);
