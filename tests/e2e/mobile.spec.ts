import { expect, expectNoOverflow, test } from './fixtures';

test('build a diagram by tapping', async ({ page }) => {
  await page.goto('/');
  await page.getByTestId('preset').selectOption('blank');
  const tabs = page.locator('.tabs');
  await tabs.getByRole('button', { name: 'Parts' }).tap();
  await page.getByTestId('part-service').tap();
  await page.getByTestId('part-client').tap();
  await expect(page.locator('[data-node]')).toHaveCount(2);
  await tabs.getByRole('button', { name: 'Inspect' }).tap();
  await page.getByLabel('Connect to').selectOption({ label: 'Microservice' });
  await expect(page.locator('[data-edge]')).toHaveCount(1);
  await expectNoOverflow(page);
  await page.getByTestId('play').tap();
  await expect(page.locator('[data-node="service-1"]')).toHaveAttribute('aria-label', /Healthy/, { timeout: 10_000 });
});

test('two fingers pinch to zoom', async ({ page }) => {
  await page.goto('/');
  const node = page.locator('[data-node="checkout"]');
  const w = (await node.boundingBox())!.width;
  const cdp = await page.context().newCDPSession(page);
  const touch = (type: 'touchStart' | 'touchMove' | 'touchEnd', d: number) =>
    cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x: 195 - d, y: 330, id: 1 }, { x: 195 + d, y: 330, id: 2 }] });
  await touch('touchStart', 40);
  for (const d of [60, 80, 100]) await touch('touchMove', d);
  await touch('touchEnd', 0);
  await expect.poll(async () => (await node.boundingBox())!.width / w).toBeGreaterThan(2);
  await expectNoOverflow(page);
});

test('controls are large enough to tap', async ({ page }) => {
  await page.goto('/');
  for (const tab of ['Chaos', 'Parts']) {
    await page.locator('.tabs').getByRole('button', { name: tab }).tap();
    for (const b of await page.locator('button:visible').all()) {
      const r = (await b.boundingBox())!;
      expect(r.height, await b.innerText()).toBeGreaterThanOrEqual(38);
    }
  }
});
