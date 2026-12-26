import { readFileSync } from 'node:fs';
import type { Page } from '@playwright/test';
import { expect, test } from './fixtures';

const box = async (page: Page, sel: string) => (await page.locator(sel).first().boundingBox())!;
const drag = async (page: Page, a: { x: number; y: number }, b: { x: number; y: number }) => {
  await page.mouse.move(a.x, a.y);
  await page.mouse.down();
  await page.mouse.move((a.x + b.x) / 2, (a.y + b.y) / 2, { steps: 5 });
  await page.mouse.move(b.x, b.y, { steps: 5 });
  await page.mouse.up();
};
const mid = (b: { x: number; y: number; width: number; height: number }) => ({ x: b.x + b.width / 2, y: b.y + b.height / 2 });
const port = async (page: Page, id: string) => mid(await box(page, `[data-port="${id}"] .port-dot`));
const at = async (page: Page, id: string) =>
  (await page.locator(`[data-node="${id}"]`).getAttribute('transform'))!.match(/-?\d+/g)!.map(Number);

async function exported(page: Page, item: string) {
  await page.getByTestId('file-menu').click();
  const [d] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: item }).click()]);
  return { name: d.suggestedFilename(), bytes: readFileSync(await d.path()) };
}

test('drag parts in, wire them by hand and send traffic through', async ({ page }) => {
  await page.goto('/');
  await page.getByTestId('preset').selectOption('blank');
  const c = await box(page, '.canvas');
  await drag(page, mid(await box(page, '[data-testid=part-client]')), { x: c.x + 200, y: c.y + 200 });
  await drag(page, mid(await box(page, '[data-testid=part-service]')), { x: c.x + 560, y: c.y + 213 });
  await expect(page.locator('[data-node]')).toHaveCount(2);
  for (const id of ['client-1', 'service-1']) for (const v of await at(page, id)) expect(Math.abs(v % 20)).toBe(0);

  await drag(page, await port(page, 'client-1'), mid(await box(page, '[data-node="service-1"]')));
  await expect(page.locator('[data-edge]')).toHaveCount(1);
  await drag(page, await port(page, 'service-1'), mid(await box(page, '[data-node="client-1"]')));
  await expect(page.getByRole('status').filter({ hasText: 'nothing can connect into them' })).toBeVisible();
  await expect(page.locator('[data-edge]')).toHaveCount(1);

  await page.getByTestId('play').click();
  await expect(page.locator('[data-node="service-1"]')).toHaveAttribute('aria-label', /Healthy, [23]\d\d\/s/, { timeout: 10_000 });
});

test('move, undo, redo, delete and keyboard nudge', async ({ page }) => {
  await page.goto('/');
  const start = await at(page, 'redis');
  const b = mid(await box(page, '[data-node="redis"]'));
  await drag(page, b, { x: b.x - 30, y: b.y - 60 });
  const moved = await at(page, 'redis');
  expect(moved).not.toEqual(start);
  await page.getByRole('button', { name: 'Undo' }).click();
  expect(await at(page, 'redis')).toEqual(start);
  await page.getByRole('button', { name: 'Redo' }).click();
  expect(await at(page, 'redis')).toEqual(moved);
  await page.locator('[data-node="redis"]').focus();
  await page.keyboard.press('ArrowRight');
  expect((await at(page, 'redis'))[0]).toBe(moved[0] + 20);
  await page.keyboard.press('Delete');
  await expect(page.locator('[data-node="redis"]')).toHaveCount(0);
  await expect(page.locator('[data-edge="storefront>redis"]')).toHaveCount(0);
});

test('wheel pans, ctrl+wheel zooms around the pointer, Fit resets', async ({ page }) => {
  await page.goto('/');
  const before = await box(page, '[data-node="checkout"]');
  await page.mouse.move(before.x + 60, before.y + 30);
  await page.mouse.wheel(0, 120);
  await expect.poll(async () => Math.round((await box(page, '[data-node="checkout"]')).y - before.y)).toBe(-120);
  await page.keyboard.down('Control');
  await page.mouse.wheel(0, -100);
  await page.keyboard.up('Control');
  await expect.poll(async () => (await box(page, '[data-node="checkout"]')).width / before.width).toBeGreaterThan(1.5);
  await page.getByRole('button', { name: 'Fit' }).click();
  await expect.poll(async () => Math.round((await box(page, '[data-node="checkout"]')).y - before.y)).toBe(0);
});

test('settings edits reach the running simulation', async ({ page }) => {
  await page.goto('/');
  await page.getByTestId('play').click();
  await page.locator('[data-node="shoppers"]').click();
  await page.getByLabel('Request rate').fill('50');
  await page.getByLabel('Request rate').press('Enter');
  await expect(page.locator('[data-node="shoppers"]')).toHaveAttribute('aria-label', /, [3-7]\d req\/s/, { timeout: 10_000 });
  await page.getByLabel('Request rate').fill('999999');
  await page.getByLabel('Request rate').press('Enter');
  await expect(page.getByLabel('Request rate')).toHaveValue('3000');
});

test('JSON round trip, bad import, SVG and PNG export', async ({ page }) => {
  await page.goto('/');
  await page.getByTestId('preset').selectOption('saas');
  await page.getByTestId('play').click();
  await page.waitForTimeout(1200);

  const json = await exported(page, 'Export JSON');
  expect(json.name).toBe('multi-region-saas-api.json');
  await page.getByTestId('preset').selectOption('commerce');
  await page.getByTestId('import').setInputFiles({ name: 'a.json', mimeType: 'application/json', buffer: json.bytes });
  await expect(page.locator('[data-node="db-eu"]')).toBeVisible();
  expect(JSON.parse((await exported(page, 'Export JSON')).bytes.toString())).toEqual(JSON.parse(json.bytes.toString()));

  await page.getByTestId('import').setInputFiles({ name: 'b.json', mimeType: 'application/json', buffer: Buffer.from('{"nope":1}') });
  await expect(page.getByText('That file isn’t a SystemAtlas diagram')).toBeVisible();
  await expect(page.locator('[data-node="db-eu"]')).toBeVisible();

  const svg = await exported(page, 'Export SVG');
  const text = svg.bytes.toString();
  expect(text).toMatch(/^<svg xmlns="http:\/\/www.w3.org\/2000\/svg"/);
  expect(text).toContain('EU Replica');
  expect(text).toContain('data:font/woff2');

  const png = await exported(page, 'Export PNG');
  expect(png.bytes.subarray(1, 4).toString()).toBe('PNG');
  expect(png.bytes.readUInt32BE(16)).toBeGreaterThan(2000);
});

test('the diagram survives a reload', async ({ page }) => {
  await page.goto('/');
  await page.getByTestId('part-dlq').click();
  await expect(page.locator('[data-node]')).toHaveCount(12);
  await page.waitForTimeout(600);
  await page.reload();
  await expect(page.locator('[data-node]')).toHaveCount(12);
});
