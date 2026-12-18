// @ts-check
// The map page on a phone: zoomed to the stop, departures under the map.
const { test, expect } = require('@playwright/test');

const STOP = { lat: 59.298, lon: 17.997 };
// One bus close to the stop, the rest spread out along the line (3-9 km away).
const VEHICLES = [[0.003, 0.004], [0.03, 0.05], [-0.04, 0.08], [0.06, -0.07], [-0.02, -0.1]]
  .map(([a, o], i) => ({ id: `v${i}`, lat: STOP.lat + a, lon: STOP.lon + o, bearing: 90, speed: 8, direction: 0, lineName: '161' }));
const DEPARTURES = [2, 6, 11].map(m => ({
  seconds_until: m * 60, destination: 'Fruängen', line: { designation: '161', transport_mode: 'BUS' },
}));

test.beforeEach(async ({ page }) => {
  // Later routes win in Playwright, so the catch-all goes first.
  await page.route('**/api/**', r => r.fulfill({ json: [] }));
  await page.route('**/api/config**', r => r.fulfill({ json: { siteId: '9325', lineDesignation: '161', hasVehicleTracking: true } }));
  await page.route('**/api/site**', r => r.fulfill({ json: { id: '9325', name: 'Telefonplan', ...STOP } }));
  await page.route('**/api/vehicles**', r => r.fulfill({ json: { vehicles: VEHICLES } }));
  await page.route('**/api/route**', r => r.fulfill({ json: { segments: [] } }));
  await page.route('**/api/departures**', r => r.fulfill({ json: DEPARTURES }));
  await page.route('**/tile.openstreetmap.org/**', r => r.fulfill({ status: 204 }));
});

async function waitForFit(page) {
  await expect(page.locator('#status-right')).toContainText('fordon');
}

test('on a phone the map zooms to the stop, not the whole line', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/?siteId=9325&line=161');
  await waitForFit(page);
  const { zoom, center } = await page.evaluate(() => ({ zoom: map.getZoom(), center: map.getCenter() }));
  expect(zoom).toBeGreaterThanOrEqual(13);
  expect(Math.abs(center.lat - STOP.lat)).toBeLessThan(0.001);
  expect(Math.abs(center.lng - STOP.lon)).toBeLessThan(0.001);
});

test('on a phone the departures sit under the map and the stop name shows', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/?siteId=9325&line=161');
  await waitForFit(page);
  await expect(page.locator('html')).toHaveClass(/stacked/);
  await expect(page.locator('.departure').first()).toBeVisible();
  const mapBox = await page.locator('#map').boundingBox();
  const panelBox = await page.locator('#departures-panel').boundingBox();
  expect(panelBox.y).toBeGreaterThanOrEqual(mapBox.y + mapBox.height - 1);
  expect((await page.locator('#stop-name').boundingBox()).width).toBeGreaterThan(100);
});

test('a small Home Assistant card still hides the departures panel', async ({ page }) => {
  await page.setViewportSize({ width: 400, height: 300 });
  await page.goto('/?siteId=9325&line=161');
  await waitForFit(page);
  await expect(page.locator('html')).not.toHaveClass(/stacked/);
  await expect(page.locator('#departures-panel')).toBeHidden();
});
