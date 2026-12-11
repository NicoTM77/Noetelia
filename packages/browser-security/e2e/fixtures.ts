// Shared Playwright fixture: records every CSP violation (`securitypolicyviolation` events in the
// page and in every frame), page errors, console errors and network requests from before the
// first script of the page runs. A test "has no CSP violation" only if all of them are empty.
import { test as base, expect, type Page } from '@playwright/test';

export interface Violation {
  readonly directive: string;
  readonly blocked: string;
  readonly source: string;
  readonly frame: string;
}

export interface Evidence {
  violations(): Promise<Violation[]>;
  readonly pageErrors: string[];
  readonly consoleErrors: string[];
  readonly requests: string[];
  /** URLs whose request failed, e.g. refused by the CSP (`net::ERR_BLOCKED_BY_CSP`). */
  readonly failedRequests: string[];
}

const RECORDER = `
(() => {
  const top = window.top === window;
  const store = (window.__violations = []);
  document.addEventListener('securitypolicyviolation', (event) => {
    const record = {
      directive: event.effectiveDirective || event.violatedDirective,
      blocked: event.blockedURI,
      source: event.sourceFile || '',
      frame: location.href,
    };
    if (top) store.push(record);
    else window.top.postMessage({ type: 'violation', record }, '*');
  }, true);
  if (top) {
    window.addEventListener('message', (event) => {
      if (event.data && event.data.type === 'violation') store.push(event.data.record);
    });
  }
})();
`;

export const test = base.extend<{ evidence: Evidence }>({
  evidence: async ({ page, browser }, use, testInfo) => {
    testInfo.annotations.push({
      type: 'browser',
      description: `${browser.browserType().name()} ${browser.version()}`,
    });
    const pageErrors: string[] = [];
    const consoleErrors: string[] = [];
    const requests: string[] = [];
    const failedRequests: string[] = [];
    page.on('pageerror', (error) => pageErrors.push(error.message));
    page.on('console', (message) => {
      if (message.type() === 'error' || message.type() === 'warning') {
        consoleErrors.push(`${message.type()}: ${message.text()}`);
      }
    });
    page.on('request', (request) => requests.push(request.url()));
    page.on('requestfailed', (request) => failedRequests.push(request.url()));
    await page.addInitScript(RECORDER);
    await use({
      // `securitypolicyviolation` events (and the postMessage relay of frames) are queued tasks:
      // let them run before the list is read, so a read right after a script cannot miss one
      violations: () =>
        page.evaluate(async () => {
          await new Promise((resolve) => setTimeout(resolve, 100));
          return (window as unknown as { __violations: Violation[] }).__violations;
        }),
      pageErrors,
      consoleErrors,
      requests,
      failedRequests,
    });
  },
});

export { expect };

/** Opens an evidence variant and waits until the editor and preview are ready. */
export async function openVariant(page: Page, variant: string): Promise<void> {
  await page.goto(`/${variant}`);
  await page.locator(`html[data-ready="${variant}"]`).waitFor({ state: 'attached' });
  await page.locator('.cm-editor').waitFor();
}

export async function computed(
  page: Page,
  selector: string,
  properties: readonly string[],
): Promise<Record<string, string>> {
  return page
    .locator(selector)
    .first()
    .evaluate((element, names) => {
      const style = getComputedStyle(element);
      return Object.fromEntries(names.map((name) => [name, style.getPropertyValue(name)]));
    }, properties);
}

export function rgb(hex: string): string {
  const value = Number.parseInt(hex.slice(1), 16);
  return `rgb(${String((value >> 16) & 255)}, ${String((value >> 8) & 255)}, ${String(value & 255)})`;
}

/** WCAG 2.x contrast ratio of two `rgb(r, g, b)` strings. */
export function contrast(a: string, b: string): number {
  const luminance = (color: string): number => {
    const channels = (color.match(/\d+/g) ?? []).slice(0, 3).map(Number);
    const [r = 0, g = 0, bl = 0] = channels.map((channel) => {
      const c = channel / 255;
      return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * bl;
  };
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}
