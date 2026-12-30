/**
 * SL's timetable is read again while the app runs, and the old list is kept
 * until a new one is ready.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const request = require('supertest');
const fetchMock = require('jest-fetch-mock');
fetchMock.enableMocks();

let zip; // file name → content, as inside sl.zip
jest.mock('unzipper', () => ({ Open: { buffer: async () => ({ files: Object.entries(zip).map(([p, text]) => ({ path: p, buffer: async () => Buffer.from(text) })) }) } }));

const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'sl-gtfs-'));
const CACHE = path.join(DATA_DIR, '.gtfs-cache.json');
Object.assign(process.env, { DATA_DIR, PORT: '0', TRAFIKLAB_STATIC_KEY: 'test-key', TRAFIKLAB_REALTIME_KEY: 'test-key' });
const app = require('../server');
afterAll(() => fs.rmSync(DATA_DIR, { recursive: true, force: true }));

const HOUR = 3600_000;
const timetable = (...trips) => ({
  'routes.txt': 'route_id,route_short_name,route_type\nR,19,1000',
  'trips.txt': ['trip_id,route_id,direction_id,shape_id', ...trips.map(t => `${t},R,0,S`)].join('\n'),
  'shapes.txt': 'shape_id,shape_pt_lat,shape_pt_lon,shape_pt_sequence\nS,59.1,18.4,1\nS,59.0,18.5,2',
});
const answer = ok => fetchMock.mockImplementation(async () => ({ ok, status: ok ? 200 : 500, buffer: async () => Buffer.from('zip') }));
const trips = async () => (await request(app).get('/api/health')).body.gtfsStatic.trips;
const saved = () => JSON.parse(fs.readFileSync(CACHE, 'utf8'));

test('downloads, saves with the route shapes, and knows when to refresh', async () => {
  expect(app.gtfsRefreshDue()).toBe(true);
  zip = timetable('old');
  answer(true);
  await app.buildStaticLookup();
  expect(await trips()).toBe(1);
  expect(saved().routes['19'].points).toHaveLength(2);

  // Built "now"; look at the first hour 03 and 14 (Stockholm) after some hours.
  const { time } = saved();
  const next = (hours, localHour) => {
    const d = new Date(time + hours * HOUR);
    while (Number(new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Stockholm', hour: 'numeric', hourCycle: 'h23' }).format(d)) !== localHour) d.setTime(d.getTime() + HOUR);
    return d;
  };
  expect(app.gtfsRefreshDue(next(1, 3))).toBe(false);         // at most 25 hours old
  expect(app.gtfsRefreshDue(next(37, 3))).toBe(true);
  expect(app.gtfsRefreshDue(next(37, 14))).toBe(false);       // wait for the night
  expect(app.gtfsRefreshDue(next(37, 14), true)).toBe(true);  // unless just started
  expect(app.gtfsRefreshDue(next(73, 14))).toBe(true);        // or overdue
});

test('a refresh brings the new trips', async () => {
  zip = timetable('new1', 'new2');
  answer(true);
  await app.buildStaticLookup();
  expect(saved().trips.map(t => t[0])).toEqual(['new1', 'new2']);
  expect(await trips()).toBe(2);
});

test('an old saved list is still used at startup', async () => {
  fs.writeFileSync(CACHE, JSON.stringify({ ...saved(), time: Date.now() - 20 * 24 * HOUR }));
  expect(app.loadGtfsDiskCache()).toBe(true);
  expect(await trips()).toBe(2);
  expect(app.gtfsRefreshDue()).toBe(true);
});

test('a failed or empty download keeps the old list and waits before trying again', async () => {
  answer(true);
  zip = timetable();
  await app.buildStaticLookup();
  expect(await trips()).toBe(2);
  answer(false);
  await app.buildStaticLookup();
  expect(await trips()).toBe(2);
  expect(app.gtfsRefreshDue()).toBe(false);
  expect(app.gtfsRefreshDue(new Date(Date.now() + 7 * HOUR))).toBe(true);
});
