// @ts-check
// Small Webpage cards and kiosk mode (public/display.js + display.css).
const { test, expect } = require('@playwright/test');

const inMin = m => new Date(Date.now() + m * 60000 + 5000).toISOString();
const DEPARTURES = Array.from({ length: 10 }, (_, i) => ({
  line: String(100 + i), destination: `Mål ${i}`, mode: 'BUS', cancelled: false,
  scheduledTime: inMin(2 + i * 3), expectedTime: inMin(2 + i * 3),
}));

test.beforeEach(async ({ page }) => {
  await page.route('**/api/stop-departures**', r => r.fulfill({ json: DEPARTURES }));
  await page.route('**/api/site**', r => r.fulfill({ json: { id: '9192', name: 'Slussen' } }));
});

async function visibleRows(page) {
  return page.locator('.dep-row:not(.fit-hidden)').count();
}

test('a small card drops the status bar and shows only whole rows, without scrolling', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 240 });
  await page.goto('/departures.html?siteId=9192');
  await expect(page.locator('.dep-row').first()).toBeVisible();
  await expect(page.locator('html')).toHaveClass(/size-sm/);
  await expect(page.locator('#statusbar')).toBeHidden();

  const n = await visibleRows(page);
  expect(n).toBeGreaterThan(1);
  expect(n).toBeLessThan(DEPARTURES.length);
  const fits = await page.evaluate(() => {
    const list = document.getElementById('dep-list').getBoundingClientRect();
    return [...document.querySelectorAll('.dep-row:not(.fit-hidden)')]
      .every(r => r.getBoundingClientRect().bottom <= list.bottom + 1);
  });
  expect(fits).toBe(true);
});

test('a tiny card hides the top bar too', async ({ page }) => {
  await page.setViewportSize({ width: 240, height: 160 });
  await page.goto('/departures.html?siteId=9192');
  await expect(page.locator('.dep-row').first()).toBeVisible();
  await expect(page.locator('#topbar')).toBeHidden();
});

test('a large window keeps the normal layout', async ({ page }) => {
  await page.setViewportSize({ width: 900, height: 700 });
  await page.goto('/departures.html?siteId=9192');
  await expect(page.locator('.dep-row').first()).toBeVisible();
  await expect(page.locator('#statusbar')).toBeVisible();
  expect(await visibleRows(page)).toBe(DEPARTURES.length);
});

test('kiosk mode hides the buttons and scales text with the screen', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto('/departures.html?siteId=9192&kiosk=1');
  await expect(page.locator('.dep-row').first()).toBeVisible();
  await expect(page.locator('html')).toHaveClass(/kiosk/);
  await expect(page.locator('.topbar-btn').first()).toBeHidden();
  await expect(page.locator('#statusbar')).toBeHidden();
  const rootPx = await page.evaluate(() => parseFloat(getComputedStyle(document.documentElement).fontSize));
  expect(rootPx).toBeGreaterThan(25);
  expect(await visibleRows(page)).toBeLessThan(DEPARTURES.length);
});

test('the short link carries kiosk mode to the view page', async ({ page, request }) => {
  await request.put('/api/views/kiosk1', { data: { type: 'departures', siteId: '9192', stopName: 'Slussen' } });
  await page.goto('/v/kiosk1?kiosk=1');
  await expect(page).toHaveURL(/departures\.html\?.*kiosk=1/);
  await expect(page.locator('html')).toHaveClass(/kiosk/);
  await expect(page.locator('link[rel="manifest"]')).toHaveAttribute('href', '/v/kiosk1/manifest.webmanifest');
  await request.delete('/api/views/kiosk1');
});
