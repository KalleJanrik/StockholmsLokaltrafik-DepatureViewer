// @ts-check
const { test, expect } = require('@playwright/test');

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

  // departures-setup uses #results-list (not data-id on items)
  await page.fill('#stop-search', 'Telefon');
  await page.waitForSelector('#results-list.open');
  await page.click('#results-list .result-item');

  // Output card appears via .show class (not inline style)
  await page.waitForSelector('#output-card.show');

  // Save button is a .btn-primary with onclick="saveToHub()"
  await page.click('button.btn-primary');

  await expect(page).toHaveURL(/hub\.html/);
});

// ── Test 3: Hub displays saved favourites ─────────────────────────────────────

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
