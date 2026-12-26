import { expect, expectNoOverflow, test } from './fixtures';

const openPanel = async (page: import('@playwright/test').Page, name: string) => {
  const tab = page.locator('.tabs').getByRole('button', { name });
  if (await tab.isVisible()) await tab.click();
};

test('page basics: metadata, home link, robots.txt', async ({ page, request }) => {
  await page.goto('/');
  await expect(page.getByRole('link', { name: '← Ervic Labs' })).toHaveAttribute('href', 'https://erviclabs.com');
  await expect(page.getByRole('link', { name: '← Ervic Labs' })).toBeVisible();
  await expect(page.locator('link[rel=canonical]')).toHaveAttribute('href', 'https://system-atlas.erviclabs.com/');
  await expect(page.locator('meta[property="og:title"]')).toHaveAttribute('content', /SystemAtlas/);
  await expect(page.locator('meta[property="og:description"]')).toHaveAttribute('content', /.{40,}/);
  expect(await (await request.get('/robots.txt')).text()).toContain('User-agent: *');
  const og = await request.get('/og.png');
  expect(og.headers()['content-type']).toBe('image/png');
  await expectNoOverflow(page);
});

test('Play streams packets and fills in the metrics', async ({ page }) => {
  await page.goto('/');
  await page.getByTestId('play').click();
  await expect(page.getByTestId('metric-throughput').locator('.value')).toHaveText(/^3\d\d req\/s|^4\d\d req\/s/, { timeout: 12_000 });
  await expect(page.getByTestId('metric-latency')).toContainText(/p50\d+ ms.*p95\d+ ms.*p99\d+ ms/);
  await expect(page.getByTestId('metric-hits').locator('.value')).toHaveText(/\d+%/);
  const lit = await page.locator('.canvas canvas').evaluate((c: HTMLCanvasElement) => {
    const d = c.getContext('2d')!.getImageData(0, 0, c.width, c.height).data;
    let n = 0;
    for (let i = 3; i < d.length; i += 4) if (d[i] > 40) n++;
    return n;
  });
  expect(lit).toBeGreaterThan(100);
});

for (const id of ['commerce', 'streaming', 'saas'])
  test(`${id}: every fault runs and clears without overflow`, async ({ page }) => {
    await page.goto('/');
    await page.getByTestId('preset').selectOption(id);
    await page.getByTestId('play').click();
    await page.waitForTimeout(800);
    for (const f of ['spike', 'kill', 'flush', 'latency']) {
      await openPanel(page, 'Chaos');
      await page.getByTestId(`fault-${f}`).click();
      await expect(page.getByTestId(`fault-${f}`)).toHaveAttribute('aria-pressed', 'true');
      await page.waitForTimeout(500);
      await expectNoOverflow(page);
    }
    await page.getByRole('button', { name: 'Clear 3 faults' }).click();
    await expect(page.getByTestId('fault-kill')).toHaveAttribute('aria-pressed', 'false');
    for (const t of ['Metrics', 'Parts', 'Timeline']) {
      await openPanel(page, t);
      await expectNoOverflow(page);
    }
  });

test('killing the primary cascades to open breakers, then recovers', async ({ page }) => {
  await page.goto('/');
  await openPanel(page, 'Chaos');
  await page.getByTestId('fault-kill').click(); // also starts the simulation
  await openPanel(page, 'Timeline');
  await expect(page.getByTestId('log')).toContainText('Breaker open: Checkout → Orders DB', { timeout: 15_000 });
  await expect(page.locator('[data-node="orders"]')).toHaveAttribute('aria-label', /Failing/);
  await expect(page.locator('[data-node="checkout"]')).toHaveAttribute('aria-label', /Failing/);
  await openPanel(page, 'Chaos');
  await page.getByRole('button', { name: 'Clear 1 fault' }).click();
  await page.getByRole('button', { name: '4×' }).click();
  await openPanel(page, 'Timeline');
  await expect(page.getByTestId('log')).toContainText('Breaker closed: Checkout → Orders DB', { timeout: 20_000 });
  await expect(page.locator('[data-node="orders"]')).toHaveAttribute('aria-label', /Healthy/, { timeout: 15_000 });
});
