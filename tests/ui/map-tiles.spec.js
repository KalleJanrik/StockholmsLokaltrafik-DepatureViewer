// @ts-check
const { test, expect } = require('@playwright/test');

// Carto basemaps take the key as ?key=… (not api_key, which gives an
// "API KEY REQUIRED" watermark on every tile).
test('map requests Carto tiles with ?key= when a key is configured', async ({ page }) => {
  // Later routes win in Playwright, so the catch-all goes first.
  await page.route('**/api/**', route => route.fulfill({ json: [] }));
  await page.route('**/api/config**', route => route.fulfill({ json: {
    siteId: '9325', lineDesignation: '', hasVehicleTracking: false, cartoApiKey: 'test-key',
  } }));
  await page.route('**/api/site**', route => route.fulfill({ json: { id: '9325', name: 'Telefonplan', lat: 59.298, lon: 17.997 } }));

  const tile = page.waitForRequest(r => r.url().includes('basemaps.cartocdn.com'));
  await page.route('**/*.cartocdn.com/**', route => route.fulfill({ status: 204 }));
  await page.goto('/?siteId=9325');
  const url = (await tile).url();
  expect(url).toContain('key=test-key');
  expect(url).not.toContain('api_key');
});
