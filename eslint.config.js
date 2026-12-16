import js from '@eslint/js';
import reactHooks from 'eslint-plugin-react-hooks';
import globals from 'globals';
import tseslint from 'typescript-eslint';

import { webSinkRestrictions } from './eslint-web-sinks.js';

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
    files: [
      'apps/server/src/auth/pages/*.js',
      'packages/browser-security/e2e/app/public/*.js',
      'apps/web/public/*.js',
    ],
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
