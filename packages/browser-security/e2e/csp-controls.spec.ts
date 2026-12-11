// Negative controls (docs/SECURITY.md §4.3.4): the recorder must see violations when there are
// some, otherwise "no violation" in the other specs proves nothing. Also proves that the policy is
// really enforced in every engine: no inline script, no inline style, no eval, no handler
// attribute, no javascript: URL, and an un-nonced <style> is refused even where a nonce exists.
import { computed, expect, openVariant, test } from './fixtures.ts';

test.describe('style mechanism controls', () => {
  test('editor in the light DOM without a nonce is refused and visibly broken', async ({
    page,
    evidence,
  }) => {
    await openVariant(page, 'control');
    const violations = await evidence.violations();
    expect(violations.length).toBeGreaterThan(0);
    expect(violations.every((v) => v.directive.startsWith('style-src'))).toBe(true);
    // CodeMirror's own rules never applied: the scroller is not the flex/auto box it should be
    const scroller = await computed(page, '.cm-scroller', ['display', 'overflow-x']);
    expect(scroller['display']).not.toBe('flex');
  });

  test('shadow DOM editor needs no nonce and the document has no nonce to leak', async ({
    page,
    evidence,
  }) => {
    await openVariant(page, 'shadow');
    expect(await evidence.violations()).toEqual([]);
    const csp = await page.evaluate(async () => {
      const response = await fetch(location.href);
      return response.headers.get('content-security-policy');
    });
    expect(csp).toContain("style-src 'self';");
    expect(csp).not.toContain('nonce-');
    const mechanism = await page.evaluate(() => ({
      adopted: document.querySelector('#editor')?.shadowRoot?.adoptedStyleSheets.length ?? 0,
      styleElements: document.querySelectorAll('style').length,
    }));
    expect(mechanism.adopted).toBeGreaterThan(0);
    expect(mechanism.styleElements).toBe(0);
  });

  test('nonce variant: exactly one nonced <style> element, nonce fresh per response', async ({
    page,
    request,
  }) => {
    const nonces = new Set<string>();
    for (let i = 0; i < 3; i += 1) {
      const response = await request.get('/nonce');
      const header = response.headers()['content-security-policy'] ?? '';
      const nonce = /'nonce-([^']+)'/.exec(header)?.[1];
      expect(nonce).toBeDefined();
      expect(await response.text()).toContain(`nonce="${nonce ?? ''}"`);
      expect(await response.text()).not.toContain('__CSP_NONCE__');
      nonces.add(nonce ?? '');
    }
    expect(nonces.size).toBe(3);
    await openVariant(page, 'nonce');
    expect(await page.locator('style').count()).toBe(1);
    // the nonce attribute is hidden from the DOM but the property still reads it
    expect(await page.locator('style').evaluate((el) => (el as HTMLStyleElement).nonce)).toMatch(
      /^[A-Za-z0-9+/]{22}==$/,
    );
    expect(await page.locator('style').getAttribute('nonce')).toBe('');
  });
});

test.describe('enforcement', () => {
  for (const variant of ['nonce', 'shadow'] as const) {
    test(`${variant}: injected inline code, styles, handlers and eval are refused`, async ({
      page,
      evidence,
    }) => {
      await openVariant(page, variant);
      const result = await page.evaluate(async () => {
        const w = window as unknown as Record<string, unknown>;
        // 1. inline <script> inserted into the DOM
        const script = document.createElement('script');
        script.textContent = 'window.pwned_script = 1';
        document.body.appendChild(script);
        // 2. event-handler attribute through markup
        const host = document.createElement('div');
        host.innerHTML =
          '<img src="/media/00000000-0000-0000-0000-000000000000" onload="window.pwned_handler = 1">';
        document.body.appendChild(host);
        // 3. style attribute through markup
        const styled = document.createElement('p');
        styled.id = 'styled';
        styled.textContent = 'x';
        styled.setAttribute('style', 'color: rgb(255, 0, 0)');
        document.body.appendChild(styled);
        // 4. <style> element without the nonce
        const sheet = document.createElement('style');
        sheet.textContent = '#styled2 { color: rgb(0, 255, 0) }';
        document.head.appendChild(sheet);
        const styled2 = document.createElement('p');
        styled2.id = 'styled2';
        styled2.textContent = 'y';
        document.body.appendChild(styled2);
        // 5. eval and Function, run by the page's own script from a timer (see `evalProbe`):
        //    code run inside this evaluate() call is exempt from the eval check (CDP
        //    `allowUnsafeEvalBlockedByCSP`), a timer callback is not
        const probe = await new Promise<Record<string, boolean>>((resolve) => {
          setTimeout(() => {
            resolve(
              (
                window as unknown as { evalProbe: (code: string) => Record<string, boolean> }
              ).evalProbe('window.pwned_eval = 1; window.pwned_function = 1'),
            );
          }, 0);
        });
        const evalBlocked = probe['eval'] === false;
        const functionBlocked = probe['function'] === false;
        // 6. javascript: URL
        const link = document.createElement('a');
        link.href = 'javascript:window.pwned_url = 1';
        document.body.appendChild(link);
        link.click();
        // 7. style set through the CSSOM stays allowed (React `style` props, KaTeX, CodeMirror)
        const cssom = document.createElement('p');
        cssom.id = 'cssom';
        cssom.textContent = 'z';
        cssom.style.color = 'rgb(0, 0, 255)';
        document.body.appendChild(cssom);
        await new Promise((resolve) => setTimeout(resolve, 300));
        return {
          pwned: [
            'pwned_script',
            'pwned_handler',
            'pwned_eval',
            'pwned_function',
            'pwned_url',
          ].filter((name) => w[name] !== undefined),
          evalBlocked,
          functionBlocked,
          attribute: getComputedStyle(styled).color,
          element: getComputedStyle(styled2).color,
          cssom: getComputedStyle(cssom).color,
        };
      });
      expect(result.pwned).toEqual([]);
      expect(result.evalBlocked).toBe(true);
      expect(result.functionBlocked).toBe(true);
      expect(result.attribute).not.toBe('rgb(255, 0, 0)');
      expect(result.element).not.toBe('rgb(0, 255, 0)');
      expect(result.cssom).toBe('rgb(0, 0, 255)');
      const directives = new Set((await evidence.violations()).map((v) => v.directive));
      for (const expected of [
        'script-src-elem',
        'script-src-attr',
        'style-src-attr',
        'style-src-elem',
      ]) {
        // engines differ in whether they report the fallback name `script-src`/`style-src`
        const fallback = expected.slice(0, expected.indexOf('-', 6));
        expect(directives.has(expected) || directives.has(fallback), expected).toBe(true);
      }
    });
  }

  test('an inline theme bootstrap is refused; the external one is not', async ({
    page,
    evidence,
  }) => {
    await page.addInitScript(() => {
      window.localStorage.setItem('noetelia.theme', 'dark');
    });
    await page.goto('/inline-bootstrap');
    await page.locator('html[data-ready]').waitFor({ state: 'attached' });
    const directives = (await evidence.violations()).map((v) => v.directive);
    expect(directives.some((d) => d.startsWith('script-src'))).toBe(true);
  });
});
