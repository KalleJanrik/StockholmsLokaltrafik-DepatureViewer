// @ts-check
// The server on port 3002 runs with EDIT_KEY=test-edit-key.
const { test, expect } = require('@playwright/test');

test.use({ baseURL: 'http://localhost:3002' });

const VIEW = { type: 'departures', name: 'Hemma', siteId: '9325', stopName: 'Telefonplan', line: '188' };
const KEY = { 'X-Edit-Key': 'test-edit-key' };

test('the hub asks for the edit key and remembers it', async ({ page, request }) => {
  await request.put('/api/views/keyview1', { data: VIEW, headers: KEY });

  await page.goto('/hub.html');
  await expect(page.locator('#key-panel')).toBeVisible();
  await expect(page.locator('.card-name')).toHaveCount(0);

  await page.fill('#key-input', 'wrong');
  await page.click('#key-submit');
  await expect(page.locator('#key-error')).toHaveText('Fel nyckel.');

  await page.fill('#key-input', 'test-edit-key');
  await page.click('#key-submit');
  await expect(page.locator('#key-panel')).toBeHidden();
  await expect(page.locator('.card-name')).toHaveText('Hemma');

  // Remembered after a reload.
  await page.reload();
  await expect(page.locator('.card-name')).toHaveText('Hemma');
});

test('a view link works without the key', async ({ page, request }) => {
  await request.put('/api/views/keyview2', { data: VIEW, headers: KEY });
  await page.route('**/api/stop-departures**', r => r.fulfill({ json: { departures: [] } }));
  await page.goto('/v/keyview2');
  await expect(page).toHaveURL(/departures\.html\?siteId=9325/);
  await expect(page.locator('#key-panel')).toHaveCount(0);
});
