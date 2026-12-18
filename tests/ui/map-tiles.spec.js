// @ts-check
const { test, expect } = require('./helpers');

// Tiles go through this server, so no key or third-party host shows up in the
// browser.
test('map loads tiles from this server, without any key', async ({ page }) => {
  // Later routes win in Playwright, so the catch-all goes first.
  await page.route('**/api/**', route => route.fulfill({ json: [] }));
  await page.route('**/api/config**', route => route.fulfill({ json: {
    siteId: '9325', lineDesignation: '', hasVehicleTracking: false, tileStyle: 'carto-dark',
  } }));
  await page.route('**/api/site**', route => route.fulfill({ json: { id: '9325', name: 'Telefonplan', lat: 59.298, lon: 17.997 } }));

  const outside = [];
  page.on('request', r => { if (!r.url().startsWith('http://localhost')) outside.push(r.url()); });
  await page.route('**/tiles/**', route => route.fulfill({ status: 204 }));
  const tile = page.waitForRequest(r => r.url().includes('/tiles/'));
  await page.goto('/?siteId=9325');
  const url = (await tile).url();
  expect(url).toMatch(/^http:\/\/localhost:\d+\/tiles\/\d+\/\d+\/\d+(@2x)?\.png$/);
  expect(outside).toEqual([]);
  await expect(page.locator('#debug-link')).toBeHidden();
});
