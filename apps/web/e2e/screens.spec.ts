// Every screen, in Light and Dark, at the reference viewports: no axe violations (WCAG 2.2 AA,
// D-067), no console or CSP problems, no horizontal page overflow (reflow, D-078).
import { expect, test, type Page } from '@playwright/test';

import { IDS, mockApi } from './api.ts';
import {
  VIEWPORTS,
  expectNoAxeViolations,
  expectNoHorizontalOverflow,
  applyTheme,
  watchPage,
  type Theme,
} from './helpers.ts';

interface Screen {
  readonly name: string;
  readonly path: string;
  readonly ready: (page: Page) => Promise<void>;
}

const SCREENS: readonly Screen[] = [
  {
    name: 'library',
    path: '/library',
    ready: async (page) => {
      await expect(page.getByRole('link', { name: 'Spaced repetition' })).toBeVisible();
    },
  },
  {
    name: 'article',
    path: `/articles/${IDS.article}`,
    ready: async (page) => {
      await expect(
        page.getByRole('heading', { level: 1, name: 'Spaced repetition' }),
      ).toBeVisible();
      // the formula (lazy KaTeX chunk) is rendered, the missing image is a state
      await expect(page.locator('[data-math="rendered"]').first()).toBeVisible();
      await expect(page.getByText('Image unavailable.')).toBeVisible();
    },
  },
  {
    name: 'editor',
    path: `/articles/${IDS.article}/edit`,
    ready: async (page) => {
      await expect(page.getByTestId('source-editor')).toBeVisible();
    },
  },
  {
    name: 'history',
    path: `/articles/${IDS.article}/history`,
    ready: async (page) => {
      await expect(
        page.getByRole('heading', { name: /Revision 2 compared with revision 1/ }),
      ).toBeVisible();
    },
  },
  {
    name: 'trash',
    path: '/trash',
    ready: async (page) => {
      await expect(page.getByRole('heading', { name: 'Interleaving' })).toBeVisible();
    },
  },
  {
    name: 'search',
    path: '/search?q=spaced',
    ready: async (page) => {
      await expect(page.getByRole('link', { name: 'Spaced repetition' })).toBeVisible();
    },
  },
  {
    name: 'settings',
    path: '/settings',
    ready: async (page) => {
      await expect(page.getByRole('radio', { name: /System/ })).toBeVisible();
    },
  },
  {
    name: 'changes',
    path: '/changes',
    ready: async (page) => {
      await expect(page.getByRole('heading', { level: 1, name: 'Recent changes' })).toBeVisible();
    },
  },
];

for (const theme of ['light', 'dark'] satisfies Theme[]) {
  for (const viewport of VIEWPORTS) {
    for (const screen of SCREENS) {
      test(`${screen.name} · ${theme} · ${viewport.name} px: axe, console, CSP, overflow`, async ({
        page,
      }) => {
        await page.setViewportSize({ width: viewport.width, height: viewport.height });
        await applyTheme(page, theme);
        const watch = watchPage(page);
        await mockApi(page);
        await page.goto(screen.path);
        await screen.ready(page);
        await page.waitForLoadState('networkidle');

        expect(await page.evaluate(() => document.documentElement.dataset['theme'])).toBe(theme);
        await expectNoAxeViolations(page);
        await expectNoHorizontalOverflow(page);
        expect(await watch.violations(), 'CSP violations').toEqual([]);
        expect(watch.messages, 'console errors and warnings').toEqual([]);
      });
    }
  }
}

// WCAG 1.4.10 Reflow: 320 CSS px wide is what a 400 % zoom of a 1280 px window gives.
for (const screen of SCREENS) {
  test(`${screen.name} reflows at 320 px (400 % zoom) without horizontal page scroll`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 320, height: 256 });
    await mockApi(page);
    await page.goto(screen.path);
    await screen.ready(page);
    await page.waitForLoadState('networkidle');
    await expectNoHorizontalOverflow(page);
  });
}

// WCAG 1.4.4 Resize text: a 200 % browser zoom of a 1024 px window is a 512 px layout viewport
// (and of a 1440 px window 720 px). The rem-based breakpoints respond exactly as they do to zoom.
for (const width of [512, 720]) {
  for (const screen of SCREENS) {
    test(`${screen.name} at 200 % zoom (${String(width)} px layout width): no horizontal scroll`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: 400 });
      await mockApi(page);
      await page.goto(screen.path);
      await screen.ready(page);
      await page.waitForLoadState('networkidle');
      await expectNoHorizontalOverflow(page);
      await expectNoAxeViolations(page);
    });
  }
}

// WCAG 1.4.12 Text spacing: the four overrides lose no content and cause no horizontal scroll.
for (const width of [360, 1024]) {
  for (const screen of SCREENS) {
    test(`${screen.name} keeps all content with the text-spacing overrides at ${String(width)} px`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: 800 });
      await mockApi(page);
      await page.goto(screen.path);
      await screen.ready(page);
      // Constructable style sheets are CSSOM, not inline styles: the enforced policy allows them.
      await page.evaluate(() => {
        const sheet = new CSSStyleSheet();
        sheet.replaceSync(`
          * { line-height: 1.5 !important; letter-spacing: 0.12em !important; word-spacing: 0.16em !important; }
          p { margin-bottom: 2em !important; }`);
        document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
      });
      await page.waitForTimeout(100);
      await expectNoHorizontalOverflow(page);
      // the page content is still there
      await expect(page.locator('main h1').first()).toBeVisible();
    });
  }
}
