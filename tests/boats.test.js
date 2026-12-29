/**
 * Boats to and from an island: reading SL's trips, merging piers, /api/boats
 * and the screen output for a "boats" view.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const request = require('supertest');

const fetchMock = require('jest-fetch-mock');
fetchMock.enableMocks();

const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'sl-boats-'));
process.env.DATA_DIR = DATA_DIR;
process.env.TRAFIKLAB_STATIC_KEY = '';
process.env.PORT = '0';

const app = require('../server');
const { parsePiers, getBoats, bookingDeadline, toTrip } = require('../boats');
const { boatsState } = require('../screen');

const HOUR_NOTE = 'Beställ resan i SL-appen, på Waxholmsbolagets webb eller via kundtjänst 08-600 10 00 minst 1 timme innan avgång från aktuell brygga, dock senast kl. 17.00.';
const DAY_NOTE = 'Beställ resan i SL-appen, på Waxholmsbolagets webb eller via kundtjänst 08-600 10 00 senast kl. 19.00 dag före resdag.';
const GOODS = 'Gods ombord, förseningar på upp till 30 minuter kan förekomma.';

function leg(from, dep, to, arr, { trip = 'T1', vessel = 'Waxholm II', hints = [], cls = 9, ...rest } = {}) {
  return {
    origin: { name: `${from}, Haninge`, departureTimePlanned: dep, departureTimeEstimated: dep },
    destination: { name: `${to}, Haninge`, arrivalTimePlanned: arr, arrivalTimeEstimated: arr },
    transportation: { disassembledName: '19', product: { class: cls }, vesselInformation: { name: vessel }, properties: { RealtimeTripId: trip } },
    hints: hints.map(content => ({ content })),
    ...rest,
  };
}
const journey = (...legs) => ({ interchanges: 0, legs });
const NOW = new Date('2026-12-29T15:00:00Z'); // 16:00 in Stockholm

/** SL stand-in: answers by "from>to" with the trips that leave within a day of the searched time. */
function planner(routes) {
  return async url => {
    const q = new URL(url).searchParams;
    const d = q.get('itd_date'), t = q.get('itd_time');
    const start = Date.parse(`${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6)}T${t.slice(0, 2)}:${t.slice(2)}:00+01:00`);
    const all = routes[`${q.get('name_origin')}>${q.get('name_destination')}`] || [];
    return { journeys: all.filter(j => {
      const dep = Date.parse(j.legs[0].origin.departureTimePlanned);
      return dep >= start && dep < start + 86400_000;
    }).slice(0, 3) };
  };
}
// Unique ids per call, because later days are cached between calls.
let n = 0;
const run = (routes, opts = {}) => {
  const k = `x${++n}-`;
  const keyed = Object.fromEntries(Object.entries(routes).map(([r, v]) => [r.split('>').map(s => k + s).join('>'), v]));
  return getBoats({ fetchJson: planner(keyed), base: 'http://sl', stopId: id => k + id, islandId: '228', piers: parsePiers('8400:Dalarö,301:Stockholm'), now: NOW, ...opts });
};

afterAll(() => fs.rmSync(DATA_DIR, { recursive: true, force: true }));

test('parsePiers accepts ids with names and refuses junk', () => {
  expect(parsePiers('8400:Dalarö,301:Stockholm')).toMatchObject([{ id: '8400', label: 'Dalarö' }, { id: '301', label: 'Stockholm' }]);
  expect(parsePiers('301')).toMatchObject([{ id: '301', label: '' }]);
  for (const bad of ['', undefined, 'abc', '1&x=2', '1,2,3,4,5']) expect(parsePiers(bad)).toBeNull();
});

describe('bookingDeadline', () => {
  test('an hour before departure', () => expect(bookingDeadline(HOUR_NOTE, '2026-12-30T11:40:00Z')).toBe('2026-12-30T10:40:00.000Z'));
  test('never later than 17:00', () => expect(bookingDeadline(HOUR_NOTE, '2026-12-30T18:35:00Z')).toBe('2026-12-30T16:00:00.000Z'));
  test('19:00 the day before, across a clock change', () => {
    expect(bookingDeadline(DAY_NOTE, '2027-01-04T06:47:00Z')).toBe('2027-01-03T18:00:00.000Z');
    expect(bookingDeadline(DAY_NOTE, '2027-03-28T05:47:00Z')).toBe('2027-03-27T18:00:00.000Z');
  });
  test('unknown wording gives no time', () => expect(bookingDeadline('Måste förbeställas.', '2026-12-30T11:40:00Z')).toBeNull());
});

describe('toTrip', () => {
  test('reads ship, times, booking and notes', () => {
    const t = toTrip(journey(
      leg('Fiversätraö', '2026-12-30T11:40:00Z', 'Mefjärd', '2026-12-30T11:57:00Z', { hints: [HOUR_NOTE, GOODS] }),
      leg('Mefjärd', '2026-12-30T11:57:00Z', 'Dalarö', '2026-12-30T12:50:00Z', { trip: 'T2', hints: [GOODS] })));
    expect(t).toMatchObject({ from: 'Fiversätraö', to: 'Dalarö', vessel: 'Waxholm II', arrival: '2026-12-30T12:50:00Z', changes: 0, cancelled: false, notes: [GOODS] });
    expect(t.booking.deadline).toBe('2026-12-30T10:40:00.000Z');
  });
  test('a booking note on a later leg is not a deadline for this boat', () => {
    const t = toTrip(journey(leg('A', '2026-12-30T11:40:00Z', 'B', '2026-12-30T11:57:00Z'), leg('B', '2026-12-30T11:57:00Z', 'C', '2026-12-30T12:50:00Z', { hints: [HOUR_NOTE] })));
    expect(t.booking).toBeNull();
  });
  test('ignores trips that need a bus, and sees cancellations', () => {
    expect(toTrip(journey(leg('A', '2026-12-30T11:40:00Z', 'B', '2026-12-30T11:57:00Z', { cls: 5 })))).toBeNull();
    expect(toTrip(journey(leg('A', '2026-12-30T11:40:00Z', 'B', '2026-12-30T11:57:00Z', { realtimeStatus: ['TRIP_CANCELLED'] }))).cancelled).toBe(true);
  });
});

describe('getBoats', () => {
  test('several days, with a boat already on its way but not one that has arrived', async () => {
    const data = await run({ '8400>228': [
      journey(leg('Dalarö', '2026-12-29T12:00:00Z', 'Fiversätraö', '2026-12-29T12:45:00Z', { trip: 'gone' })),
      journey(leg('Dalarö', '2026-12-29T14:40:00Z', 'Fiversätraö', '2026-12-29T15:20:00Z', { trip: 'now' })),
      journey(leg('Dalarö', '2026-12-29T17:00:00Z', 'Fiversätraö', '2026-12-29T17:40:00Z', { trip: 'a' })),
      journey(leg('Dalarö', '2026-12-29T19:00:00Z', 'Fiversätraö', '2026-12-29T19:40:00Z', { trip: 'b' })),
      journey(leg('Dalarö', '2027-01-01T09:00:00Z', 'Fiversätraö', '2027-01-01T09:40:00Z', { trip: 'c' })),
    ] });
    expect(data.to.map(t => [t.departure, t.underway])).toEqual([
      ['2026-12-29T14:40:00Z', true], ['2026-12-29T17:00:00Z', false], ['2026-12-29T19:00:00Z', false], ['2027-01-01T09:00:00Z', false]]);
    expect(data.from).toEqual([]);
    expect(data.piers.map(p => p.empty)).toEqual([false, true]);
  });

  test('the Stockholm boat that also calls at Dalarö is listed once, as a Stockholm boat', async () => {
    const data = await run({
      '8400>228': [journey(leg('Dalarö', '2026-12-30T11:00:00Z', 'Fiversätraö', '2026-12-30T11:40:00Z', { trip: 'S' })),
        journey(leg('Dalarö', '2026-12-30T16:00:00Z', 'Fiversätraö', '2026-12-30T16:40:00Z', { trip: 'D' }))],
      '301>228': [journey(leg('Strömkajen', '2026-12-30T08:00:00Z', 'Fiversätraö', '2026-12-30T11:40:00Z', { trip: 'S' }))],
    });
    expect(data.to.map(t => t.label)).toEqual(['Stockholm', 'Dalarö']);
    expect(data.to[0].also).toEqual([{ name: 'Dalarö', time: '2026-12-30T11:00:00Z' }]);
    expect(data.to[0].color).not.toBe(data.to[1].color);
  });

  test('one failing pier is marked, all failing throws', async () => {
    const ok = [journey(leg('Dalarö', '2026-12-29T17:00:00Z', 'Fiversätraö', '2026-12-29T17:40:00Z'))];
    const data = await run({}, { stopId: id => `f${id}`, fetchJson: async url => {
      if (url.includes('f301')) throw new Error('down');
      return { journeys: url.includes('name_origin=f8400') && url.includes('20261229') ? ok : [] };
    } });
    expect(data.piers.map(p => p.failed)).toEqual([false, true]);
    expect(data.to).toHaveLength(1);
    await expect(run({}, { fetchJson: async () => { throw new Error('down'); } })).rejects.toThrow('down');
  });
});

describe('HTTP', () => {
  const inMin = m => new Date(Date.now() + m * 60000 + 5000).toISOString();
  beforeEach(() => {
    fetch.resetMocks();
    fetch.mockResponse(req => Promise.resolve(JSON.stringify(req.url.includes('/trips')
      ? { journeys: req.url.includes('name_origin=9091001000008400') ? [journey(leg('Dalarö', inMin(20), 'Fiversätraö', inMin(60)))] : [] }
      : [{ id: 228, name: 'Fiversätraö' }])));
  });

  test('/api/boats answers, shares the answer, and only asks SL for boats', async () => {
    const res = await request(app).get('/api/boats').query({ islandId: '228', piers: '8400:Dalarö' });
    expect(res.status).toBe(200);
    expect(res.body.island).toMatchObject({ id: '228', name: 'Fiversätraö' });
    expect(res.body.to[0]).toMatchObject({ label: 'Dalarö', vessel: 'Waxholm II' });
    const trips = fetch.mock.calls.map(c => String(c[0])).filter(u => u.includes('/trips'));
    expect(trips.every(u => u.includes('incl_mot_9=true') && u.includes('incl_mot_5=false'))).toBe(true);
    const calls = fetch.mock.calls.length;
    await request(app).get('/api/boats').query({ islandId: '228', piers: '8400:Dalarö' });
    expect(fetch.mock.calls.length).toBe(calls);
  });

  test('refuses bad input', async () => {
    for (const q of [{}, { islandId: '228' }, { islandId: 'x', piers: '1' }, { islandId: '228', piers: 'x' }]) {
      expect((await request(app).get('/api/boats').query(q)).status).toBe(400);
    }
  });

  test('a saved view gives a page link, a sensor and a picture', async () => {
    const view = { type: 'boats', name: 'Ön', islandId: '228', islandName: 'Fiversätraö', piers: '8400:Dalarö,301:Stockholm' };
    const put = await request(app).put('/api/views/boat1').set('X-User-Key', 'jest-user-key-0123456789abcdef').send(view);
    expect(put.status).toBe(201);
    const link = await request(app).get('/v/boat1');
    expect(new URL(link.headers.location, 'http://x').searchParams.get('piers')).toBe(view.piers);
    const state = await request(app).get('/api/views/boat1/state');
    expect(state.body).toMatchObject({ title: 'Fiversätraö', state: 20, summary: 'Dalarö → Fiversätraö · 20 min' });
    const img = await request(app).get('/v/boat1/image.png');
    expect(img.status).toBe(200);
    expect(img.headers['content-type']).toBe('image/png');
  });
});

test('boatsState: a view with one direction shows only those boats, with the ship name', () => {
  const trip = (departure, vessel) => ({ label: 'Dalarö', color: '#000', vessel, departure, arrival: '2026-12-30T12:00:00Z', underway: false, cancelled: false, booking: null });
  const data = { island: { name: 'Fiversätraö' }, to: [trip('2026-12-29T16:00:00Z', 'Waxholm II')], from: [trip('2026-12-29T15:30:00Z', 'Vindöga')] };
  const to = boatsState({ id: 'a', type: 'boats', direction: 'to' }, data, NOW);
  expect(to).toMatchObject({ title: 'Till Fiversätraö', direction: 'to', state: 60 });
  expect(to.departures.map(r => r.destination)).toEqual(['Waxholm II']);
  expect(boatsState({ id: 'a', type: 'boats', direction: 'from' }, data, NOW)).toMatchObject({ title: 'Från Fiversätraö', state: 30 });
  expect(boatsState({ id: 'a', type: 'boats', direction: '' }, data, NOW).departures).toHaveLength(2);
});

test('boatsState: later days get a weekday, and "next" skips a boat already under way', () => {
  const trip = (departure, arrival, extra) => ({ label: 'Dalarö', color: '#000', departure, arrival, underway: false, cancelled: false, booking: null, ...extra });
  const state = boatsState({ id: 'a', type: 'boats' }, { island: { name: 'Fiversätraö' },
    to: [trip('2026-12-29T14:40:00Z', '2026-12-29T15:20:00Z', { underway: true }), trip('2026-12-30T10:55:00Z', '2026-12-30T11:40:00Z')],
    from: [trip('2026-12-29T17:00:00Z', '2026-12-29T18:00:00Z', { cancelled: true })] }, NOW);
  expect(state.departures.map(r => r.display)).toEqual(['Framme 16:20', 'Inställd', 'ons 11:55']);
  expect(state.summary).toBe('Dalarö → Fiversätraö · ons 11:55');
});
