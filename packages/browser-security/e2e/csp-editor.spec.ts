// Editor interaction under the real, enforced server CSP (docs/SECURITY.md §4.3.4): typing,
// autocomplete, search and theme changes, asserting the *computed* styling of CodeMirror's own
// rules and of our theme tokens, and that the browser reported no CSP violation at all.
// Runs for both style mechanisms that do not need 'unsafe-inline':
//   nonce  - editor in the light DOM, style-src 'self' 'nonce-<per response>'
//   shadow - editor in a shadow root, style-src 'self' (constructable style sheet)
import { computed, contrast, expect, openVariant, rgb, test } from './fixtures.ts';

const LIGHT = {
  editorBg: rgb('#fbfbfd'),
  editorFg: rgb('#1b1b1f'),
  gutterBg: rgb('#eeeef3'),
  gutterFg: rgb('#4a4a55'),
  activeLine: rgb('#e6edf9'),
  emphasis: rgb('#7a2e8f'),
  match: rgb('#ffe08a'),
  matchSelected: rgb('#ffb347'),
  panelBg: rgb('#e9e9ef'),
  tooltipSelectedBg: rgb('#0b4a8f'),
  pageBg: rgb('#ffffff'),
};
const DARK = {
  editorBg: rgb('#1b1b22'),
  editorFg: rgb('#ececf1'),
  gutterBg: rgb('#26262f'),
  gutterFg: rgb('#b4b4c0'),
  emphasis: rgb('#d9a0ee'),
  panelBg: rgb('#2b2b35'),
  pageBg: rgb('#15151a'),
};

for (const variant of ['nonce', 'shadow'] as const) {
  test.describe(`editor under enforced CSP: ${variant}`, () => {
    test('typing, autocomplete, search and theme changes are styled and violation-free', async ({
      page,
      evidence,
    }, testInfo) => {
      await openVariant(page, variant);
      const editor = page.locator('.cm-content');

      await test.step('CodeMirror base styles and our theme are applied', async () => {
        const scroller = await computed(page, '.cm-scroller', ['display', 'overflow-x']);
        expect(scroller['display']).toBe('flex');
        expect(scroller['overflow-x']).toBe('auto');
        const content = await computed(page, '.cm-content', ['white-space', 'color']);
        expect(content['white-space']).toMatch(/pre-wrap|break-spaces/);
        expect(content['color']).toBe(LIGHT.editorFg);
        expect((await computed(page, '.cm-editor', ['background-color']))['background-color']).toBe(
          LIGHT.editorBg,
        );
        const gutters = await computed(page, '.cm-gutters', [
          'display',
          'background-color',
          'color',
          'border-right-width',
        ]);
        expect(gutters['display']).toBe('flex');
        expect(gutters['background-color']).toBe(LIGHT.gutterBg);
        expect(gutters['color']).toBe(LIGHT.gutterFg);
        expect(gutters['border-right-width']).toBe('1px'); // `&light` rule of the base theme
        const token = await page
          .locator('.cm-line span')
          .filter({ hasText: /^\*emphasis\*$/ })
          .first()
          .evaluate((element) => {
            const style = getComputedStyle(element);
            return { color: style.color, fontStyle: style.fontStyle };
          });
        expect(token).toEqual({ color: LIGHT.emphasis, fontStyle: 'italic' });
        expect(contrast(content['color'] ?? '', LIGHT.editorBg)).toBeGreaterThanOrEqual(7);
        expect(contrast(gutters['color'] ?? '', LIGHT.gutterBg)).toBeGreaterThanOrEqual(4.5);
      });

      await test.step('typing updates the document and the live preview (KaTeX included)', async () => {
        await editor.click();
        await page.keyboard.press('ControlOrMeta+End');
        const before = await page.locator('#preview .katex').count();
        await page.keyboard.type('\n\nTyped $\\alpha^2$ math.');
        await expect(page.locator('#preview .katex')).toHaveCount(before + 1);
        await expect(page.locator('.cm-content')).toContainText('Typed $\\alpha^2$ math.');
        const active = await computed(page, '.cm-activeLine', ['background-color']);
        expect(active['background-color']).toBe(LIGHT.activeLine);
        // the caret is drawn by CodeMirror's own cursor layer
        await expect(page.locator('.cm-cursor').first()).toBeVisible();
      });

      await test.step('autocomplete popup is positioned, styled, navigable and inserts', async () => {
        await page.keyboard.type('\n\n::');
        const popup = page.locator('.cm-tooltip-autocomplete');
        await expect(popup).toBeVisible();
        const viewport = page.viewportSize();
        const box = await popup.boundingBox();
        expect(box).not.toBeNull();
        expect(box?.width).toBeGreaterThan(40);
        expect(box?.x).toBeGreaterThanOrEqual(0);
        expect((box?.x ?? 0) + (box?.width ?? 0)).toBeLessThanOrEqual(viewport?.width ?? 0);
        expect(
          (await computed(page, '.cm-tooltip-autocomplete', ['position']))['position'],
        ).toMatch(/fixed|absolute/);
        const selected = page.locator('.cm-tooltip-autocomplete li[aria-selected="true"]');
        expect(
          (
            await computed(page, '.cm-tooltip-autocomplete li[aria-selected="true"]', [
              'background-color',
            ])
          )['background-color'],
        ).toBe(LIGHT.tooltipSelectedBg);
        const first = (await selected.locator('.cm-completionLabel').textContent()) ?? '';
        // CodeMirror ignores Enter/arrow keys for `interactionDelay` (75 ms) after the popup opens
        await page.waitForTimeout(200);
        await page.keyboard.press('ArrowDown');
        await expect(selected.locator('.cm-completionLabel')).not.toHaveText(first);
        const label = (await selected.locator('.cm-completionLabel').textContent()) ?? '';
        expect(label).toMatch(/^:{2,3}[a-z]+$/);
        await expect(page.locator('.cm-completionInfo')).toBeVisible();
        await page.keyboard.press('Enter');
        await expect(popup).toBeHidden();
        await expect(page.locator('.cm-content')).toContainText(label);
      });

      await test.step('search panel opens, finds, highlights and closes', async () => {
        await page.keyboard.press('ControlOrMeta+f');
        const panel = page.locator('.cm-search');
        await expect(panel).toBeVisible();
        expect(
          (await computed(page, '.cm-panels', ['position', 'background-color']))[
            'background-color'
          ],
        ).toBe(LIGHT.panelBg);
        await page.locator('.cm-search input[name="search"]').focus();
        await page.keyboard.type('math');
        await expect(page.locator('.cm-searchMatch').first()).toBeVisible();
        expect(await page.locator('.cm-searchMatch').count()).toBeGreaterThanOrEqual(2);
        expect(
          (
            await computed(page, '.cm-searchMatch:not(.cm-searchMatch-selected)', [
              'background-color',
            ])
          )['background-color'],
        ).toBe(LIGHT.match);
        await page.keyboard.press('Enter');
        expect(
          (await computed(page, '.cm-searchMatch-selected', ['background-color']))[
            'background-color'
          ],
        ).toBe(LIGHT.matchSelected);
        const button = await computed(page, '.cm-search button', ['border-top-width', 'display']);
        expect(button['border-top-width']).toBe('1px');
        await page.keyboard.press('Escape');
        await expect(panel).toBeHidden();
      });

      await test.step('theme: Dark, then System follows the OS, Light ignores it', async () => {
        await page.selectOption('#theme', 'dark');
        await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
        expect((await computed(page, '.cm-editor', ['background-color']))['background-color']).toBe(
          DARK.editorBg,
        );
        const gutters = await computed(page, '.cm-gutters', [
          'background-color',
          'color',
          'border-right-width',
        ]);
        expect(gutters['background-color']).toBe(DARK.gutterBg);
        expect(gutters['color']).toBe(DARK.gutterFg);
        // the `&dark` flag of the base theme was switched by reconfiguring the compartment
        expect(gutters['border-right-width']).toBe('0px');
        expect((await computed(page, '.cm-content', ['color']))['color']).toBe(DARK.editorFg);
        const token = await page
          .locator('.cm-line span')
          .filter({ hasText: /^\*emphasis\*$/ })
          .first()
          .evaluate((element) => getComputedStyle(element).color);
        expect(token).toBe(DARK.emphasis);
        expect((await computed(page, 'body', ['background-color']))['background-color']).toBe(
          DARK.pageBg,
        );
        expect(contrast(DARK.editorFg, DARK.editorBg)).toBeGreaterThanOrEqual(7);
        expect(await page.evaluate(() => localStorage.getItem('noetelia.theme'))).toBe('dark');

        // System: no attribute, follows the operating system live
        await page.selectOption('#theme', 'system');
        await expect(page.locator('html')).not.toHaveAttribute('data-theme', /.+/);
        await page.emulateMedia({ colorScheme: 'light' });
        expect((await computed(page, '.cm-editor', ['background-color']))['background-color']).toBe(
          LIGHT.editorBg,
        );
        await page.emulateMedia({ colorScheme: 'dark' });
        await expect
          .poll(
            async () =>
              (await computed(page, '.cm-editor', ['background-color']))['background-color'],
          )
          .toBe(DARK.editorBg);
        await expect
          .poll(
            async () =>
              (await computed(page, '.cm-gutters', ['border-right-width']))['border-right-width'],
          )
          .toBe('0px');
        // explicit Light: the operating system no longer matters
        await page.selectOption('#theme', 'light');
        await page.emulateMedia({ colorScheme: 'dark' });
        expect((await computed(page, '.cm-editor', ['background-color']))['background-color']).toBe(
          LIGHT.editorBg,
        );
        await page.emulateMedia({ colorScheme: 'light' });
      });

      await test.step('typing still works after the theme changes', async () => {
        await editor.click();
        await page.keyboard.press('ControlOrMeta+End');
        await page.keyboard.type(' done');
        await expect(page.locator('.cm-content')).toContainText('done');
      });

      const violations = await evidence.violations();
      await testInfo.attach('summary', {
        body: JSON.stringify({ variant, violations, requests: evidence.requests.length }, null, 2),
        contentType: 'application/json',
      });
      expect(violations).toEqual([]);
      expect(evidence.pageErrors).toEqual([]);
      expect(evidence.consoleErrors).toEqual([]);
      const origin = new URL(page.url()).origin;
      for (const url of evidence.requests) {
        expect(new URL(url).origin, url).toBe(origin);
      }
    });
  });
}
