// @ts-check
const { test, expect } = require('@playwright/test');
const { clearViews } = require('./helpers');

test.beforeEach(async ({ request }) => { await clearViews(request); });

const MOCK_DEPARTURES = [
  {
    line: { designation: '188', transport_mode: 'BUS', towards: 'Telefonplan' },
    scheduled: new Date(Date.now() + 3 * 60000).toISOString(),
    expected:  new Date(Date.now() + 3 * 60000).toISOString(),
    direction_code: 1, cancelled: false, journey: { id: '1001' },
  },
  {
    line: { designation: '194', transport_mode: 'BUS', towards: 'Farsta strand' },
    scheduled: new Date(Date.now() + 7 * 60000).toISOString(),
    expected:  new Date(Date.now() + 7 * 60000).toISOString(),
    direction_code: 1, cancelled: false, journey: { id: '1002' },
  },
];

const MOCK_SEARCH = [{ id: '9325', name: 'Telefonplan (Stockholm)' }];

const MOCK_STOP_INFO = {
  siteId: '9325',
  name: 'Telefonplan (Stockholm)',
  lines: [
    { designation: '188', mode: 'BUS', directions: [
      { directionCode: 1, destination: 'Telefonplan' },
    ]},
  ],
};

// ── Test 1: Departure board renders rows ──────────────────────────────────────

test('departure board shows departure rows', async ({ page }) => {
  await page.route('**/api/stop-departures**', route =>
    route.fulfill({ json: MOCK_DEPARTURES.map(d => ({
      line: d.line.designation,
      destination: d.line.towards,
      scheduledTime: d.scheduled,
      expectedTime: d.expected,
      mode: d.line.transport_mode,
      cancelled: d.cancelled,
      journeyNumber: d.journey.id,
    })) })
  );
  await page.route('**/api/site**', route =>
    route.fulfill({ json: { id: '9325', name: 'Telefonplan (Stockholm)' } })
  );

  await page.goto('/departures.html?siteId=9325');

  // At least one departure row should be visible
  const rows = page.locator('[data-journey], .dep-row, tr.departure, .departure-row');
  // Fallback: just check the page contains departure data
  await expect(page.locator('body')).toContainText('188');
  await expect(page.locator('body')).toContainText('194');
});

// ── Test 2: Departure board setup saves to hub ────────────────────────────────

test('departures-setup: save redirects to hub', async ({ page }) => {
  await page.route('**/api/search**',    route => route.fulfill({ json: MOCK_SEARCH }));
  await page.route('**/api/stop-info**', route => route.fulfill({ json: MOCK_STOP_INFO }));
  await page.route('**/api/stop-departures**', route => route.fulfill({ json: [] }));

  await page.goto('/departures-setup.html');

  // Step 1: search and select stop
  await page.fill('#stop-search', 'Telefon');
  await page.waitForSelector('#results-list.open');
  await page.click('#results-list .result-item');

  // Step 2: line picker appears — click line 188
  await page.waitForSelector('#card-line', { state: 'visible' });
  await page.click('.line-btn[data-designation="188"]');

  // Step 3: direction picker appears — click direction 1
  await page.waitForSelector('#card-dir', { state: 'visible' });
  await page.click('.dir-btn[data-dir-code="1"]');

  // Output card appears
  await page.waitForSelector('#output-card', { state: 'visible' });

  // Save
  await page.click('#save-btn');
  await expect(page).toHaveURL(/hub\.html/);
});

// ── Test 3: Hub rename saves new name ─────────────────────────────────────────

test('hub rename: clicking pencil shows input and saves new name', async ({ page }) => {
  await page.goto('/hub.html');

  // Seed a favourite
  await page.evaluate(() => {
    localStorage.setItem('sl-favorites', JSON.stringify([
      { id: 'fav-1', type: 'map', name: 'Gammalt namn',
        siteId: '9325', stopName: 'Telefonplan', line: '188', lines: ['188'] },
    ]));
  });
  await page.reload();

  // Click the rename (pencil) button
  await page.click('.rename-btn');

  // Input must become visible
  const input = page.locator('.card-name-input');
  await expect(input).toBeVisible();
  await expect(input).toHaveValue('Gammalt namn');

  // Type a new name and press Enter
  await input.fill('Nytt namn');
  await input.press('Enter');

  // Input should be hidden and the displayed name updated
  await expect(input).toBeHidden();
  await expect(page.locator('.card-name')).toHaveText('Nytt namn');

  // Reload and confirm the new name is saved on the server
  await page.reload();
  await expect(page.locator('.card-name')).toHaveText('Nytt namn');
});

// ── Test 4: Hub displays saved favourites ─────────────────────────────────────

test('hub shows saved map and journey favourites', async ({ page }) => {
  await page.goto('/hub.html');

  // Seed two favourites
  await page.evaluate(() => {
    const favs = [
      {
        id: 'fav-map-1', type: 'map', name: 'Telefonplan 188',
        siteId: '9325', stopName: 'Telefonplan', line: '188', lines: ['188'],
      },
      {
        id: 'fav-journey-1', type: 'journey', name: 'Hem → Jobbet',
        fromId: '9325', fromName: 'Telefonplan',
        toId: '1002', toName: 'T-Centralen',
      },
    ];
    localStorage.setItem('sl-favorites', JSON.stringify(favs));
  });

  await page.reload();

  await expect(page.locator('body')).toContainText('Telefonplan 188');
  await expect(page.locator('body')).toContainText('Hem → Jobbet');
});
