// @ts-check
const { test, expect, clearViews } = require('./helpers');

const at = h => new Date(Date.now() + h * 3600_000).toISOString();
const trip = (from, to, dep, arr, route) => ({
  label: 'Dalarö', color: '#007c91', line: '19', vessel: 'Waxholm II', from, to, route,
  departure: at(dep), departurePlanned: at(dep), arrival: at(arr), arrivalPlanned: at(arr),
  changes: 0, cancelled: false, underway: dep < 0, booking: null, notes: [], also: [],
});
const way = [[59.1296, 18.4052], [59.1025, 18.4838], [59.0708, 18.5167]];
function answer({ out = true, ...extra } = {}) {
  const to = trip('Dalarö', 'Fiversätraö', out ? -0.4 : 0.5, out ? 0.3 : 1.2, 0);
  return {
    island: { id: '228', name: 'Fiversätraö', lat: 59.0708, lon: 18.5167 }, updated: at(0), piers: [{ id: '8400', label: 'Dalarö' }],
    to: [to], from: [trip('Fiversätraö', 'Dalarö', 1.3, 2.5, 1)],
    routes: [{ direction: 'to', color: '#007c91', path: way }, { direction: 'from', color: '#007c91', path: [...way].reverse() }],
    stops: [{ name: 'Dalarö', lat: 59.1296, lon: 18.4052, color: '#007c91' }, { name: 'Söderviken', lat: 59.1025, lon: 18.4838, color: null }],
    boats: out ? [{ id: 'b', line: '19', lat: 59.106, lon: 18.48, bearing: 170, speed: 5, time: at(0), direction: 'to', route: 0, vessel: 'Waxholm II',
      color: '#007c91', to: 'Fiversätraö', departurePlanned: to.departurePlanned, arrival: to.arrival, nextStop: { name: 'Söderviken', time: at(0.05) } }] : [],
    positions: 'live', ...extra,
  };
}
const URL = '/boat-map.html?islandId=228&piers=8400:Dalar%C3%B6';
async function open(page, json, url = URL) {
  await page.route('**/tiles/**', r => r.fulfill({ status: 204 }));
  await page.route('**/api/boats/map**', r => r.fulfill({ json }));
  await page.goto(url);
}

test('a boat at sea: on the map, in words and in the list', async ({ page }) => {
  await open(page, answer());
  await expect(page.locator('#now')).toContainText('Waxholm II är på väg till Fiversätraö. Nästa brygga Söderviken');
  await expect(page.locator('.boat-name')).toHaveText('Waxholm II');
  await expect(page.locator('#panel-body .boat')).toHaveCount(2);
  await page.locator('#map svg[viewBox="0 0 30 30"]').click();
  await expect(page.locator('.leaflet-popup-content')).toContainText('10 knop');
});

test('no boat at sea: the next departure and the route', async ({ page }) => {
  await open(page, answer({ out: false, positions: 'idle' }));
  await expect(page.locator('#now')).toContainText('Nästa båt till Fiversätraö går från Dalarö');
  await expect(page.locator('.boat-name')).toHaveCount(0);
  await expect(page.locator('#map path.leaflet-interactive, #map .leaflet-overlay-pane path')).toHaveCount(2);
});

test('says so when positions are missing or old', async ({ page }) => {
  await open(page, answer({ boats: [] }));
  await expect(page.locator('#now')).toContainText('Båten skickar ingen position just nu');
  await open(page, answer({ boats: [], positions: 'off' }));
  await expect(page.locator('#now')).toContainText('inte påslagna');
  const old = answer();
  old.boats[0].time = at(-0.2);
  await open(page, old);
  await expect(page.locator('#now')).toContainText('Senaste positionen är från');
});

test('one direction: a boat going the other way is left out', async ({ page }) => {
  await open(page, answer(), URL + '&direction=from');
  await expect(page.locator('#island-name')).toHaveText('Från Fiversätraö');
  await expect(page.locator('#now')).toContainText('Nästa båt till Dalarö');
  await expect(page.locator('.boat-name')).toHaveCount(0);
  await expect(page.locator('#panel-body .boat')).toHaveCount(1);
});

test('a narrow card shows the text and the map, and the list page links here', async ({ page }) => {
  await page.setViewportSize({ width: 460, height: 320 });
  await open(page, answer());
  await expect(page.locator('#now')).toBeVisible();
  await expect(page.locator('#departures-panel')).toBeHidden();
  expect((await page.locator('#map').boundingBox()).height).toBeGreaterThan(150);
  await page.route('**/api/boats?**', r => r.fulfill({ json: answer() }));
  await page.click('#list-link');
  await expect(page).toHaveURL(/\/boats\.html/);
  await page.click('#map-link');
  await expect(page).toHaveURL(/\/boat-map\.html\?islandId=228/);
});

test('saved as a map view, and changed back to a list', async ({ page, request }) => {
  await clearViews(request);
  await page.route('**/api/search**', r => r.fulfill({ json: [{ id: 228, name: 'Fiversätraö' }] }));
  await page.route('**/api/boats/map**', r => r.fulfill({ json: answer() }));
  await page.goto('/boats-setup.html');
  await page.fill('#island-search', 'Fivers');
  await page.click('.result-item');
  await page.getByLabel('Karta med båtarna live').check();
  await expect(page.locator('#view-name')).toHaveValue('Båtkarta Fiversätraö');
  await page.click('#save-btn');
  await expect(page.locator('.card-info')).toContainText('karta');
  const [view] = await (await request.get('/api/views')).json();
  await page.goto(`/v/${view.id}`);
  await expect(page).toHaveURL(/\/boat-map\.html/);
  await page.goto(`/boats-setup.html?favId=${view.id}`);
  await expect(page.getByLabel('Karta med båtarna live')).toBeChecked();
  await page.getByLabel('Lista').check();
  await expect(page.locator('#view-name')).toHaveValue('Båtar Fiversätraö');
});
