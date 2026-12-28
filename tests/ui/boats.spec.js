// @ts-check
const { test, expect, clearViews } = require('./helpers');

const at = h => new Date(Date.now() + h * 3600_000).toISOString();
const boat = (label, from, to, dep, arr, extra = {}) => ({
  label, color: label === 'Stockholm' ? '#8e4ec6' : '#007c91', line: '19', vessel: 'Waxholm II', from, to,
  departure: at(dep), departurePlanned: at(dep), arrival: at(arr), arrivalPlanned: at(arr),
  changes: 0, cancelled: false, underway: dep < 0, booking: null, notes: [], also: [], ...extra,
});
const DATA = {
  island: { id: '228', name: 'Fiversätraö' }, updated: at(0),
  piers: [{ id: '8400', label: 'Dalarö' }, { id: '301', label: 'Stockholm', empty: false }],
  to: [boat('Dalarö', 'Dalarö', 'Fiversätraö', -0.2, 0.5), boat('Stockholm', 'Strömkajen', 'Fiversätraö', 30, 34)],
  from: [boat('Dalarö', 'Fiversätraö', 'Dalarö', 0.5, 1.5, { booking: { text: 'Beställ resan i SL-appen.', deadline: at(0.2) } })],
};

test('shows both directions, both kinds of boat and when to book', async ({ page }) => {
  await page.route('**/api/boats**', r => r.fulfill({ json: DATA }));
  await page.goto('/boats.html?islandId=228&piers=8400:Dalar%C3%B6,301:Stockholm');
  await expect(page.locator('#title-to')).toHaveText('Till Fiversätraö');
  await expect(page.locator('#boats-to .label')).toHaveText(['Dalarö', 'Stockholm']);
  await expect(page.locator('#boats-to .count').first()).toHaveText('På väg');
  await expect(page.locator('#boats-from .booking summary')).toContainText('Boka senast');
  await expect(page.locator('#messages')).toBeHidden();
});

test('on a phone the lists follow each other without overlapping', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 700 });
  const many = Array.from({ length: 8 }, (_, i) => boat('Dalarö', 'Dalarö', 'Fiversätraö', i + 1, i + 2));
  await page.route('**/api/boats**', r => r.fulfill({ json: { ...DATA, to: many } }));
  await page.goto('/boats.html?islandId=228&piers=8400');
  await expect(page.locator('#boats-to .boat')).toHaveCount(8);
  const last = await page.locator('#boats-to .boat').last().boundingBox();
  const next = await page.locator('#title-from').boundingBox();
  expect(next.y).toBeGreaterThanOrEqual(last.y + last.height);
});

test('says so when a pier has no direct boats', async ({ page }) => {
  await page.route('**/api/boats**', r => r.fulfill({ json: { ...DATA, piers: [DATA.piers[0], { id: '301', label: 'Stockholm', empty: true }] } }));
  await page.goto('/boats.html?islandId=228&piers=8400,301');
  await expect(page.locator('#messages')).toContainText('Stockholm: SL har inga direktbåtar');
});

test('create the view from the hub, then edit it', async ({ page, request }) => {
  await clearViews(request);
  await page.route('**/api/search**', r => r.fulfill({ json: [{ id: 228, name: 'Fiversätraö' }] }));
  await page.goto('/hub.html');
  await page.locator('#empty-state .add-btn').click();
  await page.click('a[href="/boats-setup.html"]');
  await page.click('#save-btn');
  await expect(page.locator('#error')).toContainText('Välj din brygga');
  await page.fill('#island-search', 'Fivers');
  await page.click('.result-item');
  await page.click('#save-btn');
  await expect(page.locator('.card-name')).toHaveText('Båtar Fiversätraö');
  await expect(page.locator('.card-info')).toContainText('Dalarö, Stockholm');
  await page.locator('.card-action', { hasText: 'Ändra' }).click();
  await expect(page.locator('#island-name')).toHaveText('Fiversätraö');
  await page.getByRole('button', { name: 'Ta bort Strömkajen, Stockholm' }).click();
  await page.click('#save-btn');
  await expect(page.locator('.card-info')).not.toContainText('Stockholm');
  const [view] = await (await request.get('/api/views')).json();
  expect(view.piers).toBe('8400:Dalarö');
});

test('a view for one direction: set up, saved and shown on its own', async ({ page, request }) => {
  await clearViews(request);
  await page.route('**/api/search**', r => r.fulfill({ json: [{ id: 228, name: 'Fiversätraö' }] }));
  await page.route('**/api/boats**', r => r.fulfill({ json: DATA }));
  await page.goto('/boats-setup.html');
  await page.fill('#island-search', 'Fivers');
  await page.click('.result-item');
  await expect(page.locator('#view-name')).toHaveValue('Båtar Fiversätraö');
  await page.getByLabel('Bara från ön').check();
  await expect(page.locator('#view-name')).toHaveValue('Båtar från Fiversätraö');
  await page.click('#save-btn');
  await expect(page.locator('.card-info')).toContainText('Från Fiversätraö');
  const [view] = await (await request.get('/api/views')).json();

  await page.setViewportSize({ width: 360, height: 320 });
  await page.goto(`/v/${view.id}`);
  await expect(page.locator('#island-name')).toHaveText('Från Fiversätraö');
  await expect(page.locator('#boats-from .boat')).toHaveCount(1);
  await expect(page.locator('#boats-to')).toBeHidden();

  await page.goto(`/boats-setup.html?favId=${view.id}`);
  await expect(page.getByLabel('Bara från ön')).toBeChecked();
  await page.getByLabel('Båda hållen').check();
  await expect(page.locator('#view-name')).toHaveValue('Båtar Fiversätraö');
});
