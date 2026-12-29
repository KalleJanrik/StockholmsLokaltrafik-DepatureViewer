/**
 * The boat map: which boats belong on it, and which trip each one is sailing.
 * Own file, so the server module loads with a realtime key and a trip lookup.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const request = require('supertest');
const GtfsRealtimeBindings = require('gtfs-realtime-bindings');
const fetchMock = require('jest-fetch-mock');
fetchMock.enableMocks();

const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'sl-boat-map-'));
fs.writeFileSync(path.join(DATA_DIR, '.gtfs-cache.json'), JSON.stringify({
  time: Date.now(),
  trips: [['boat', { line: '19', direction: 1, routeType: 1000 }], ['metro', { line: '19', direction: 1, routeType: 1 }]],
  routes: { 19: { segments: [], points: [] } },
}));
Object.assign(process.env, { DATA_DIR, PORT: '0', TRAFIKLAB_REALTIME_KEY: 'test-key', TRAFIKLAB_STATIC_KEY: 'test-key' });

const app = require('../server');
app.loadGtfsDiskCache(); // the server does this when it starts
const { boatMap, needsPositions, distanceToPathKm } = require('../boat-map');

afterAll(() => fs.rmSync(DATA_DIR, { recursive: true, force: true }));

// Dalarö → Söderviken → Fiversätraö, and on to Mefjärd before going back.
const P = { Dalarö: [59.1296, 18.4052], Söderviken: [59.1025, 18.4838], Fiversätraö: [59.0708, 18.5167], Mefjärd: [59.062, 18.4802] };
const T = t => `2026-12-29T${t}:00Z`;
const leg = (vessel, ...calls) => ({
  line: '19', vessel, path: calls.map(([name]) => P[name]),
  stops: calls.map(([name, arrival, departure]) => ({ name, lat: P[name][0], lon: P[name][1], arrival: arrival && T(arrival), departure: departure && T(departure) })),
});
function trip(from, to, dep, arr, legs, extra = {}) {
  return { label: 'Dalarö', color: '#007c91', from, to, departure: T(dep), departurePlanned: T(dep), arrival: T(arr), arrivalPlanned: T(arr), cancelled: false, legs, ...extra };
}
const OUT = trip('Dalarö', 'Fiversätraö', '16:00', '16:40', [leg('Waxholm II', ['Dalarö', null, '16:00'], ['Söderviken', '16:25', '16:25'], ['Fiversätraö', '16:40', null])]);
const BACK = trip('Fiversätraö', 'Dalarö', '16:40', '17:55', [
  leg('Waxholm II', ['Fiversätraö', null, '16:40'], ['Mefjärd', '16:48', null]),
  leg('Waxholm II', ['Mefjärd', null, '16:55'], ['Söderviken', '17:20', '17:20'], ['Dalarö', '17:55', null]),
]);
const data = (to = [OUT], from = [BACK]) => ({ island: { id: '228', name: 'Fiversätraö' }, piers: [], to, from });
const vehicle = (lat, lon, extra = {}) => ({ tripId: 'boat', lineName: '19', routeType: 1000, lat, lon, bearing: 180, speed: 5, time: null, ...extra });
const at = t => new Date(T(t));

test('names the boat by the trip it is sailing, with its next stop', () => {
  const map = boatMap(data(), [vehicle(59.106, 18.485)], at('16:22'));
  expect(map.boats).toMatchObject([{ direction: 'to', vessel: 'Waxholm II', to: 'Fiversätraö', route: 0, nextStop: { name: 'Söderviken' } }]);
  expect(map.routes.map(r => r.direction)).toEqual(['to', 'from']);
  expect(map.to[0].legs).toBeUndefined();
  expect(map.island).toMatchObject({ lat: 59.0708 });
  expect(map.stops.map(s => [s.name, !!s.color])).toEqual([['Dalarö', true], ['Söderviken', false], ['Mefjärd', false]]);
});

test('the way back goes through the turn at Mefjärd', () => {
  for (const [time, next] of [['16:44', 'Mefjärd'], ['16:52', 'Söderviken'], ['17:10', 'Söderviken']]) {
    const map = boatMap(data([], [BACK]), [vehicle(59.063, 18.481)], at(time));
    expect(map.boats).toMatchObject([{ direction: 'from', nextStop: { name: next } }]);
  }
});

test('a late boat still at the pier is the one to board', () => {
  const late = { ...BACK, departure: T('16:45'), legs: [leg('Waxholm II', ['Fiversätraö', null, '16:45'], ['Mefjärd', '16:53', null]), BACK.legs[1]] };
  const [boat] = boatMap(data([], [late]), [vehicle(59.0709, 18.5162, { speed: 0 })], at('16:44')).boats;
  expect(boat).toMatchObject({ direction: 'from', vessel: 'Waxholm II', nextStop: { name: 'Mefjärd' } });
  expect(boatMap(data([], [late]), [vehicle(59.08, 18.505)], at('16:44')).boats[0]).not.toHaveProperty('vessel');
});

test('leaves out the metro, other lines and boats far from the route', () => {
  const feed = [vehicle(59.106, 18.485, { routeType: 1 }), vehicle(59.106, 18.485, { lineName: '20' }), vehicle(59.4, 18.9)];
  expect(boatMap(data(), feed, at('16:22')).boats).toEqual([]);
});

test('two ships on the same line each get their own trip', () => {
  const other = { ...BACK, legs: [leg('Vindöga', ['Fiversätraö', null, '15:50'], ['Söderviken', '16:10', '16:10'], ['Dalarö', '16:40', null])], departure: T('15:50'), arrival: T('16:40') };
  const feed = [vehicle(59.128, 18.41, { tripId: 'v' }), vehicle(59.1025, 18.4838, { tripId: 'w' })];
  const boats = boatMap(data([OUT], [other]), feed, at('16:25')).boats;
  expect(boats.map(b => [b.id, b.vessel])).toEqual([['v', 'Vindöga'], ['w', 'Waxholm II']]);
});

test('before departure a boat near the pier is shown without a trip; cancelled trips count for nothing', () => {
  const near = vehicle(59.129, 18.406);
  expect(boatMap(data(), [near], at('15:30')).boats[0]).not.toHaveProperty('vessel');
  expect(needsPositions(data(), at('15:30'))).toBe(true);
  expect(needsPositions(data(), at('14:00'))).toBe(false);
  const off = data([{ ...OUT, cancelled: true }], []);
  expect(needsPositions(off, at('16:22'))).toBe(false);
  expect(boatMap(off, [near], at('16:22')).boats).toEqual([]);
});

test('trips without a route from SL still give a map', () => {
  const bare = { ...OUT, legs: [{ line: '19', vessel: null, path: [], stops: [] }] };
  expect(boatMap(data([bare], []), [vehicle(59.1, 18.4)], at('16:22'))).toMatchObject({ routes: [], boats: [], to: [{ route: null }] });
});

test('distanceToPathKm measures to the line, not only to its points', () => {
  expect(distanceToPathKm([59.05, 18.0], [[59, 18], [59.1, 18]])).toBeCloseTo(0, 3);
  expect(distanceToPathKm([59.05, 18.0175], [[59, 18], [59.1, 18]])).toBeCloseTo(1, 1);
});

describe('GET /api/boats/map', () => {
  const soon = min => new Date(Date.now() + min * 60_000).toISOString();
  let feedCalls, feedOk;
  function mock(departsIn) {
    feedCalls = 0; feedOk = true;
    const { FeedMessage } = GtfsRealtimeBindings.transit_realtime;
    const position = { latitude: 59.1025, longitude: 18.4838 };
    const buf = Buffer.from(FeedMessage.encode(FeedMessage.create({
      header: { gtfsRealtimeVersion: '2.0' },
      entity: ['boat', 'metro'].map(tripId => ({ id: tripId, vehicle: { trip: { tripId }, position, timestamp: 1798561200 } })),
    })).finish());
    const stop = (name, a, d) => ({ name: `${name}, Haninge`, coord: P[name], arrivalTimePlanned: a, departureTimePlanned: d });
    const journey = { interchanges: 0, legs: [{
      origin: { name: 'Dalarö, Haninge', departureTimePlanned: soon(departsIn) },
      destination: { name: 'Fiversätraö, Haninge', arrivalTimePlanned: soon(departsIn + 40) },
      transportation: { disassembledName: '19', product: { class: 9 }, vesselInformation: { name: 'Waxholm II' }, properties: { RealtimeTripId: 'T' } },
      coords: [P.Dalarö, P.Söderviken, P.Fiversätraö],
      stopSequence: [stop('Dalarö', undefined, soon(departsIn)), stop('Söderviken', soon(departsIn + 25), soon(departsIn + 25)), stop('Fiversätraö', soon(departsIn + 40))],
    }] };
    fetchMock.mockImplementation(async url => {
      if (String(url).includes('VehiclePositions')) { feedCalls++; return { ok: feedOk, status: feedOk ? 200 : 500, buffer: async () => buf }; }
      const json = String(url).includes('/sites') ? [{ id: 228, name: 'Fiversätraö', lat: 59.07, lon: 18.51 }] : { journeys: [journey] };
      return { ok: true, status: 200, json: async () => json };
    });
  }
  // Another pier label each time, because answers are shared for a minute.
  const get = label => request(app).get('/api/boats/map').query({ islandId: '228', piers: `8400:${label}` });

  test('no boat soon: the feed is not read', async () => {
    mock(180);
    const res = await get('a');
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ positions: 'idle', boats: [] });
    expect(res.body.routes.length).toBeGreaterThan(0);
    expect(feedCalls).toBe(0);
  });

  test('a feed that fails still gives the timetable', async () => {
    mock(-25);
    feedOk = false;
    const res = await get('b');
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ positions: 'error', boats: [] });
    expect(JSON.stringify(res.body)).not.toContain('test-key');
  });

  test('a boat out at sea has its position and the time of it', async () => {
    mock(-25);
    const res = await get('c');
    expect(res.body.positions).toBe('live');
    expect(res.body.boats).toMatchObject([{ id: 'boat', vessel: 'Waxholm II', time: new Date(1798561200e3).toISOString() }]);
    const list = await request(app).get('/api/boats').query({ islandId: '228', piers: '8400:c' });
    expect(list.body.to[0]).not.toHaveProperty('legs');
  });

  test('refuses bad input', async () => {
    expect((await request(app).get('/api/boats/map?islandId=x&piers=1')).status).toBe(400);
  });
});
