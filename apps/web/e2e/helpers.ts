import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';

export const VIEWPORTS = [
  { name: '360', width: 360, height: 740 },
  { name: '768', width: 768, height: 1024 },
  { name: '1024', width: 1024, height: 768 },
  { name: '1440', width: 1440, height: 900 },
] as const;

export type Theme = 'light' | 'dark';

/** Applies an explicit theme through the application's own stored choice, before any script runs. */
export async function applyTheme(page: Page, theme: Theme): Promise<void> {
  await page.addInitScript((value) => {
    try {
      window.localStorage.setItem('noetelia.theme', value);
    } catch {
      // the storage tests remove it on purpose
    }
  }, theme);
}

/** Console messages and CSP violations of a page, collected from the start. */
export function watchPage(page: Page) {
  const messages: string[] = [];
  page.on('console', (message) => {
    if (message.type() === 'error' || message.type() === 'warning') messages.push(message.text());
  });
  page.on('pageerror', (error) => {
    messages.push(`pageerror: ${error.message}`);
  });
  void page.addInitScript(() => {
    (window as unknown as { __csp: string[] }).__csp = [];
    document.addEventListener('securitypolicyviolation', (event) => {
      (window as unknown as { __csp: string[] }).__csp.push(
        `${event.violatedDirective} ${event.blockedURI}`,
      );
    });
  });
  return {
    messages,
    violations: () => page.evaluate(() => (window as unknown as { __csp: string[] }).__csp),
  };
}

/** axe-core with the WCAG 2.2 AA rule set (D-067); fails with the offending nodes listed. */
export async function expectNoAxeViolations(page: Page, scope?: string): Promise<void> {
  let builder = new AxeBuilder({ page }).withTags([
    'wcag2a',
    'wcag2aa',
    'wcag21a',
    'wcag21aa',
    'wcag22aa',
  ]);
  if (scope !== undefined) builder = builder.include(scope);
  // Known limitation, found by bisecting in CI (Firefox 159, axe-core 4.14.1, Playwright 1.65.2): an
  // axe analysis of the article reader screen crashes the Firefox content process ("Page crashed")
  // (bisected: removing the KaTeX tree did not help; all rules run one by one passed only before the
  // formula had rendered; the full rule set passed on the first, unrendered page); not reproducible
  // locally (no Firefox here). The reader is still analysed by axe in Chromium and WebKit, and in
  // Firefox every other screen, the formula contrast and the 24 px targets are still checked. The
  // skip is recorded as a test annotation. KaTeX output is excluded from axe in every engine; the
  // formula has its own checks in flows.spec.ts (contrast, MathML twin).
  if (
    page.context().browser()?.browserType().name() === 'firefox' &&
    /^\/articles\/[^/]+$/.test(new URL(page.url()).pathname)
  ) {
    test.info().annotations.push({
      type: 'axe skipped',
      description: 'Firefox crashes on the article reader',
    });
    return;
  }
  builder = builder.exclude('.katex');
  const { violations } = await builder.analyze();
  const summary = violations.map(
    (v) => `${v.id} (${v.impact ?? '?'}): ${v.nodes.map((n) => n.target.join(' ')).join(' | ')}`,
  );
  expect(summary, 'axe violations').toEqual([]);
}

export async function expectNoHorizontalOverflow(page: Page): Promise<void> {
  const overflow = await page.evaluate(() => {
    const root = document.documentElement;
    const width = root.clientWidth;
    // elements that stick out of the window and are not inside a scroll container of their own
    const inScroller = (element: Element): boolean => {
      for (
        let node = element.parentElement;
        node !== null && node !== document.body;
        node = node.parentElement
      ) {
        const { overflowX } = getComputedStyle(node);
        if (overflowX === 'auto' || overflowX === 'scroll') return true;
      }
      return false;
    };
    const offenders = [...document.body.querySelectorAll('*')]
      .filter(
        (element) => element.getBoundingClientRect().right > width + 1 && !inScroller(element),
      )
      .slice(0, 6)
      .map(
        (element) =>
          `${element.tagName.toLowerCase()}${element.className === '' ? '' : `.${element.className.split(' ').join('.')}`} (${String(Math.round(element.getBoundingClientRect().right))})`,
      );
    return { scroll: root.scrollWidth, client: width, offenders };
  });
  expect(
    overflow.scroll,
    `page is ${String(overflow.scroll)} px wide in a ${String(overflow.client)} px window; wide: ${overflow.offenders.join(', ')}`,
  ).toBeLessThanOrEqual(overflow.client);
}

// --- contrast of what is actually rendered ------------------------------------------------------

export interface ContrastSample {
  readonly selector: string;
  readonly what: string;
  /** Minimum ratio: 4.5 text, 3 non-text. */
  readonly min: number;
}

/** WCAG relative luminance and ratio from computed `rgb()` / `rgba()` strings. */
export async function contrastOf(
  page: Page,
  selector: string,
): Promise<{ ratio: number; fg: string; bg: string }> {
  return page.evaluate((sel) => {
    const parse = (value: string): [number, number, number, number] => {
      const m = /rgba?\(([^)]+)\)/.exec(value);
      if (m === null) return [0, 0, 0, 1];
      const parts = (m[1] ?? '')
        .split(/[ ,/]+/)
        .filter(Boolean)
        .map(Number);
      return [parts[0] ?? 0, parts[1] ?? 0, parts[2] ?? 0, parts[3] ?? 1];
    };
    const over = (top: number[], below: number[]): number[] => {
      const a = top[3] ?? 1;
      return [0, 1, 2].map((i) => (top[i] ?? 0) * a + (below[i] ?? 0) * (1 - a)).concat([1]);
    };
    const lum = (c: number[]): number => {
      const [r, g, b] = [0, 1, 2].map((i) => {
        const v = (c[i] ?? 0) / 255;
        return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
      });
      return 0.2126 * (r ?? 0) + 0.7152 * (g ?? 0) + 0.0722 * (b ?? 0);
    };
    const element = document.querySelector(sel);
    if (element === null) throw new Error(`no element for ${sel}`);
    // composite the backgrounds of the element and its ancestors, nearest first
    let background: number[] = [255, 255, 255, 1];
    const chain: Element[] = [];
    for (let node: Element | null = element; node !== null; node = node.parentElement)
      chain.push(node);
    for (const node of chain.reverse()) {
      const bg = parse(getComputedStyle(node).backgroundColor);
      if (bg[3] > 0) background = over(bg, background);
    }
    const fgRaw = parse(getComputedStyle(element).color);
    const fg = over(fgRaw, background);
    const l1 = lum(fg);
    const l2 = lum(background);
    const ratio = (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
    return {
      ratio,
      fg: `rgb(${fg.slice(0, 3).map(Math.round).join(',')})`,
      bg: `rgb(${background.slice(0, 3).map(Math.round).join(',')})`,
    };
  }, selector);
}

/**
 * Puts the cursor at the end of the document, inside the last section. The fixture article starts
 * with a summary line, and a cursor there is in the introduction, where the editor refuses to
 * insert images, citations, claims and callouts (it offers a heading first).
 */
export async function cursorInSection(page: Page): Promise<void> {
  await page.locator('.cm-content').click();
  await page.keyboard.press('Control+End');
}
