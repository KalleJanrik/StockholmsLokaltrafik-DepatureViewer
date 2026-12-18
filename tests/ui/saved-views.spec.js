// @ts-check
const { test, expect } = require('./helpers');
const { clearViews, TEST_KEY } = require('./helpers');

test.beforeEach(async ({ request }) => { await clearViews(request); });

const DEP_VIEW = { type: 'departures', name: 'Hallen', siteId: '9325', stopName: 'Telefonplan', line: '188', directionCode: 1 };

test('saved views are private to a personal key', async ({ browser, request }) => {
  await request.put('/api/views/shared1', { data: DEP_VIEW });

  // A fresh context has its own localStorage and key, like a stranger or a
  // second device: it sees none of the views.
  const other = await browser.newContext();
  const page = await other.newPage();
  await page.goto('/hub.html');
  await expect(page.locator('#key-panel')).toBeVisible();
  await expect(page.locator('#empty-state')).toBeVisible();
  await expect(page.locator('.card-name')).toHaveCount(0);

  // Entering the key links the device to the list, also after a reload.
  await page.fill('#key-input', TEST_KEY);
  await page.click('#key-submit');
  await expect(page.locator('.card-name')).toHaveText('Hallen');
  await page.reload();
  await expect(page.locator('.card-name')).toHaveText('Hallen');

  // The view link itself works without any key.
  await page.route('**/api/stop-departures**', r => r.fulfill({ json: [] }));
  const stranger = await (await browser.newContext()).newPage();
  await stranger.route('**/api/stop-departures**', r => r.fulfill({ json: [] }));
  await stranger.goto('/v/shared1');
  await expect(stranger).toHaveURL(/departures\.html\?siteId=9325/);
  await other.close();
});

test('a malformed key is refused', async ({ page }) => {
  await page.goto('/hub.html');
  await page.fill('#key-input', 'short');
  await page.click('#key-submit');
  await expect(page.locator('#key-error')).toContainText('minst 20 tecken');
});

test('views from the old browser-only list are moved to the server', async ({ page, request }) => {
  await page.goto('/hub.html');
  await page.evaluate(() => {
    localStorage.setItem('sl-favorites', JSON.stringify([
      { id: '1700000000000', type: 'journey', name: 'Hem → Jobbet', fromId: '9325', fromName: 'Telefonplan', toId: '1002', toName: 'T-Centralen' },
    ]));
  });
  await page.reload();

  await expect(page.locator('.card-name')).toHaveText('Hem → Jobbet');
  expect(await page.evaluate(() => localStorage.getItem('sl-favorites'))).toBeNull();
  const onServer = await (await request.get('/api/views')).json();
  expect(onServer.map(v => v.id)).toEqual(['1700000000000']);
});

test('after saving, the hub highlights the new view and shows its link', async ({ page }) => {
  await page.route('**/api/search**',    route => route.fulfill({ json: [{ id: '9325', name: 'Telefonplan' }] }));
  await page.route('**/api/stop-info**', route => route.fulfill({ json: {
    siteId: '9325', name: 'Telefonplan',
    lines: [{ designation: '188', mode: 'BUS', directions: [{ directionCode: 1, destination: 'Mörby' }] }],
  } }));
  await page.route('**/api/stop-departures**', route => route.fulfill({ json: [] }));

  await page.goto('/departures-setup.html');
  await page.fill('#stop-search', 'Telefon');
  await page.click('#results-list .result-item');
  await page.click('.line-btn[data-designation="188"]');
  await page.click('.dir-btn[data-dir-code="1"]');
  await page.click('#save-btn');

  await expect(page).toHaveURL(/\/hub\.html$/);
  await expect(page.locator('#saved-banner')).toBeVisible();
  const card = page.locator('.fav-card.just-saved');
  await expect(card).toHaveCount(1);
  await expect(card.locator('.share-url:not(.extra-url)')).toContainText('/v/');
});

test('the short link opens the view and follows later edits', async ({ page, request }) => {
  await page.route('**/api/stop-departures**', route => route.fulfill({ json: [] }));
  await page.route('**/api/site**', route => route.fulfill({ json: { id: '9325', name: 'Telefonplan' } }));
  await request.put('/api/views/short1', { data: DEP_VIEW });

  await page.goto('/v/short1');
  await expect(page).toHaveURL(/departures\.html\?siteId=9325&line=188/);

  await request.put('/api/views/short1', { data: { ...DEP_VIEW, line: '194' } });
  await page.goto('/v/short1');
  await expect(page).toHaveURL(/line=194/);
});

test('a deleted view link explains what happened', async ({ page }) => {
  await page.goto('/v/gone');
  await expect(page.locator('#missing-banner')).toBeVisible();
});
