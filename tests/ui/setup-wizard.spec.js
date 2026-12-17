// @ts-check
const { test, expect } = require('@playwright/test');
const { clearViews } = require('./helpers');

test.beforeEach(async ({ request }) => { await clearViews(request); });

// ── Shared mock fixtures ───────────────────────────────────────────────────────

const MOCK_SEARCH = [
  { id: '9325', name: 'Telefonplan (Stockholm)' },
];

const MOCK_STOP_INFO = {
  siteId: '9325',
  name: 'Telefonplan (Stockholm)',
  lines: [
    {
      designation: '188', mode: 'BUS',
      directions: [
        { directionCode: 1, destination: 'Telefonplan' },
        { directionCode: 2, destination: 'Mörby centrum' },
      ],
    },
    {
      designation: '194', mode: 'BUS',
      directions: [
        { directionCode: 1, destination: 'Farsta strand' },
        { directionCode: 2, destination: 'Kista' },
      ],
    },
  ],
};

// Intercept SL API calls so tests run offline and are non-flaky
test.beforeEach(async ({ page }) => {
  await page.route('**/api/search**',    route => route.fulfill({ json: MOCK_SEARCH }));
  await page.route('**/api/stop-info**', route => route.fulfill({ json: MOCK_STOP_INFO }));
  await page.route('**/api/site**',      route => route.fulfill({ json: { id: '9325', name: 'Telefonplan (Stockholm)' } }));
});

// ── Test 1: Output card appears after completing setup ─────────────────────────

test('output card appears after picking stop → line → direction', async ({ page }) => {
  await page.goto('/setup.html');

  // Step 1 — search for stop
  await page.fill('#stop-search', 'Telefon');
  await page.waitForSelector('.result-item[data-id]');
  await page.click('.result-item[data-id="9325"]');

  // Step 2 — line card must appear, select line 188
  await page.waitForSelector('#card-line', { state: 'visible' });
  await page.click('.line-btn[data-designation="188"]');

  // Confirm button must be visible (this caught the display:'' CSS bug)
  await expect(page.locator('#confirm-lines-btn')).toBeVisible();
  await page.click('#confirm-lines-btn');

  // Step 3 — direction card must appear
  await page.waitForSelector('#card-dir', { state: 'visible' });
  await page.click('.dir-btn[data-dir-code="1"]');

  // Output card must be visible (the other display:'' CSS bug)
  await expect(page.locator('#output-card')).toBeVisible();
  await expect(page.locator('#save-hub-btn')).toBeVisible();

  // The raw URL lives under "Avancerat"; saving (and the hub's /v/ link) is the main path.
  await expect(page.locator('#url-block')).toBeHidden();
  await page.click('#dev-toggle');
  await expect(page.locator('#url-block')).toBeVisible();

  // URL block should contain the stop and line
  const url = await page.locator('#url-block').textContent();
  expect(url).toContain('siteId=9325');
  expect(url).toContain('line=188');
});

// ── Test 2: Multi-line confirm button appears ──────────────────────────────────

test('confirm button appears when multiple lines are selected', async ({ page }) => {
  await page.goto('/setup.html');

  await page.fill('#stop-search', 'Telefon');
  await page.waitForSelector('.result-item[data-id]');
  await page.click('.result-item[data-id="9325"]');
  await page.waitForSelector('#card-line', { state: 'visible' });

  // Select two lines
  await page.click('.line-btn[data-designation="188"]');
  await page.click('.line-btn[data-designation="194"]');

  // Confirm button must appear
  await expect(page.locator('#confirm-lines-btn')).toBeVisible();

  // Label should mention 2 lines
  const label = await page.locator('#confirm-lines-btn').textContent();
  expect(label).toContain('2');
});

// ── Test 3: Multi-line per-line direction step ─────────────────────────────────

test('per-line direction step appears after confirming multiple lines', async ({ page }) => {
  await page.goto('/setup.html');

  await page.fill('#stop-search', 'Telefon');
  await page.waitForSelector('.result-item[data-id]');
  await page.click('.result-item[data-id="9325"]');
  await page.waitForSelector('#card-line', { state: 'visible' });

  await page.click('.line-btn[data-designation="188"]');
  await page.click('.line-btn[data-designation="194"]');
  await page.click('#confirm-lines-btn');

  // Direction step must show per-line rows
  await page.waitForSelector('#card-dir', { state: 'visible' });

  // Should have a direction button for each line
  await expect(page.locator('.dir-btn[data-line="188"]').first()).toBeVisible();
  await expect(page.locator('.dir-btn[data-line="194"]').first()).toBeVisible();

  // Pick directions and confirm
  await page.click('.dir-btn[data-line="188"][data-dir-code="1"]');
  await page.click('.dir-btn[data-line="194"][data-dir-code="2"]');
  await page.click('#confirm-dir-btn');

  // Output card must appear with encoded line param
  await expect(page.locator('#output-card')).toBeVisible();
  const url = await page.locator('#url-block').textContent();
  expect(url).toContain('188');
  expect(url).toContain('194');
});

// ── Test 4: Save redirects to hub ─────────────────────────────────────────────

test('saving a setup redirects to hub.html', async ({ page }) => {
  await page.goto('/setup.html');

  await page.fill('#stop-search', 'Telefon');
  await page.waitForSelector('.result-item[data-id]');
  await page.click('.result-item[data-id="9325"]');
  await page.waitForSelector('#card-line', { state: 'visible' });

  await page.click('.line-btn[data-designation="188"]');
  await page.click('#confirm-lines-btn');
  await page.waitForSelector('#card-dir', { state: 'visible' });
  await page.click('.dir-btn[data-dir-code="1"]');

  await expect(page.locator('#output-card')).toBeVisible();

  // Click save and expect redirect to hub
  await page.click('#save-hub-btn');
  await expect(page).toHaveURL(/hub\.html/);
});

// ── Test 5: Editing an existing favourite pre-fills the form ──────────────────

test('loading a favId pre-fills the form', async ({ page }) => {
  // Seed a favourite in localStorage before navigating
  await page.goto('/hub.html');
  await page.evaluate(() => {
    const fav = {
      id: 'test-fav-1', type: 'map', name: 'Min test-vy',
      siteId: '9325', stopName: 'Telefonplan (Stockholm)',
      line: '188', lines: ['188'], directionCode: 1,
    };
    const existing = JSON.parse(localStorage.getItem('sl-favorites') || '[]');
    localStorage.setItem('sl-favorites', JSON.stringify([...existing, fav]));
  });

  await page.goto('/setup.html?favId=test-fav-1');
  await page.waitForSelector('#output-card', { state: 'visible' });

  // Name field should be pre-filled
  const name = await page.locator('#fav-name').inputValue();
  expect(name).toBe('Min test-vy');

  // Save button should say "Uppdatera"
  const btnText = await page.locator('#save-hub-btn').textContent();
  expect(btnText).toContain('Uppdatera');
});
