import { test as base, expect, type Page } from '@playwright/test';

/** Every test fails on a console error, a page error, a CSP violation or a failed request. */
export const test = base.extend<{ problems: string[] }>({
  problems: [
    async ({ page }, use) => {
      const problems: string[] = [];
      page.on('console', (m) => {
        if (m.type() === 'error' || m.type() === 'warning') problems.push(`${m.type()}: ${m.text()}`);
      });
      page.on('pageerror', (e) => problems.push(`pageerror: ${e.message}`));
      page.on('requestfailed', (r) => problems.push(`failed: ${r.url()}`));
      await use(problems);
      expect(problems).toEqual([]);
    },
    { auto: true },
  ],
});

export { expect };

export async function expectNoOverflow(page: Page) {
  const wide = await page.evaluate(() => {
    const w = document.documentElement.clientWidth;
    const out = [...document.querySelectorAll('body *')].filter((el) => {
      if (el.closest('.canvas, .sr')) return false; // the canvas clips a larger world on purpose
      const r = el.getBoundingClientRect();
      return r.width > 0 && (r.right > w + 0.5 || r.left < -0.5);
    });
    return { page: document.documentElement.scrollWidth - w, body: document.body.scrollWidth - w, out: out.map((e) => e.className || e.tagName) };
  });
  expect(wide).toEqual({ page: 0, body: 0, out: [] });
}
