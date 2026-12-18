/**
 * Screen outputs: /api/views/:id/state (REST sensor JSON), /v/:id/image.png
 * (picture for a Generic Camera) and display options on /v/:id.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const request = require('supertest');

const fetchMock = require('jest-fetch-mock');
fetchMock.enableMocks();

const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'sl-screen-'));
process.env.DATA_DIR = DATA_DIR;
process.env.TRAFIKLAB_STATIC_KEY = '';
process.env.PORT = '0';

const app = require('../server');
const USER_KEY = 'jest-user-key-0123456789abcdef';
const { displayTime, parseImageOptions } = require('../screen');

const inMin = m => new Date(Date.now() + m * 60000 + 5000).toISOString();

const SL_DEPARTURES = {
  departures: [
    { line: { designation: '188', transport_mode: 'BUS', towards: 'Telefonplan' }, expected: inMin(3), scheduled: inMin(3), direction_code: 1 },
    { line: { designation: '194', transport_mode: 'BUS', towards: 'Farsta strand' }, expected: inMin(7), scheduled: inMin(7), direction_code: 1, cancelled: true },
    { line: { designation: '13', transport_mode: 'METRO', towards: 'Norsborg' }, expected: inMin(9), scheduled: inMin(9), direction_code: 2 },
  ],
};

const SITES = [{ id: '9192', name: 'Slussen' }, { id: '9001', name: 'T-Centralen' }];

function respondByUrl() {
  fetch.mockResponse(req => {
    if (req.url.includes('/departures')) return Promise.resolve(JSON.stringify(SL_DEPARTURES));
    if (req.url.includes('/trips')) {
      return Promise.resolve(JSON.stringify({ journeys: [{
        interchanges: 1,
        legs: [
          { transportation: { disassembledName: '14', product: { class: 2 } }, origin: { departureTimePlanned: inMin(4) }, destination: {} },
          { transportation: { disassembledName: '11', product: { class: 2 } }, origin: {}, destination: { arrivalTimePlanned: inMin(30) } },
        ],
      }] }));
    }
    return Promise.resolve(JSON.stringify(SITES));
  });
}

let n = 0;
const newId = () => `scr${++n}`; // fresh id per test, so the 15 s state cache never leaks between tests

beforeEach(() => { fetch.resetMocks(); respondByUrl(); });
afterAll(() => fs.rmSync(DATA_DIR, { recursive: true, force: true }));

describe('/api/views/:id/state', () => {
  test('departure board: next departure, a summary and the rows', async () => {
    const id = newId();
    await request(app).put(`/api/views/${id}`).set('X-User-Key', USER_KEY).send({ type: 'departures', siteId: '9192', stopName: 'Slussen' });
    const res = await request(app).get(`/api/views/${id}/state`).set('X-User-Key', USER_KEY);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ id, type: 'departures', title: 'Slussen', state: 3, summary: '188 Telefonplan · 3 min' });
    expect(res.body.departures).toHaveLength(3);
    expect(res.body.departures[1]).toMatchObject({ line: '194', cancelled: true, display: 'Inställd' });
    expect(res.body.departures[2]).toMatchObject({ line: '13', color: '#e3000b', minutes: 9 });
  });

  test('applies the view line filter', async () => {
    const id = newId();
    await request(app).put(`/api/views/${id}`).set('X-User-Key', USER_KEY).send({ type: 'departures', siteId: '9192', line: '13:2' });
    const res = await request(app).get(`/api/views/${id}/state`).set('X-User-Key', USER_KEY);
    expect(res.body.departures.map(d => d.line)).toEqual(['13']);
    expect(res.body.title).toBe('Slussen'); // looked up from the sites list
  });

  test('live-map views use the departures at their stop', async () => {
    const id = newId();
    await request(app).put(`/api/views/${id}`).set('X-User-Key', USER_KEY).send({ type: 'map', siteId: '9192', lines: ['188'] });
    const res = await request(app).get(`/api/views/${id}/state`).set('X-User-Key', USER_KEY);
    expect(res.body.departures.map(d => d.line)).toEqual(['188']);
  });

  test('journey views list trips with their legs and arrival', async () => {
    const id = newId();
    await request(app).put(`/api/views/${id}`).set('X-User-Key', USER_KEY).send({ type: 'journey', fromId: '9192', toId: '9001' });
    const res = await request(app).get(`/api/views/${id}/state`).set('X-User-Key', USER_KEY);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ title: 'Till T-Centralen', state: 4 });
    expect(res.body.departures[0]).toMatchObject({ line: '14 › 11', changes: 1, display: '4 min' });
    expect(res.body.departures[0].legs.map(l => l.line)).toEqual(['14', '11']);
  });

  test('caches SL answers briefly, so polling screens do not hammer SL', async () => {
    const id = newId();
    await request(app).put(`/api/views/${id}`).set('X-User-Key', USER_KEY).send({ type: 'departures', siteId: '9192', stopName: 'Slussen' });
    await request(app).get(`/api/views/${id}/state`).set('X-User-Key', USER_KEY);
    const calls = fetch.mock.calls.length;
    await request(app).get(`/api/views/${id}/state`).set('X-User-Key', USER_KEY);
    await request(app).get(`/v/${id}/image.png`);
    expect(fetch.mock.calls.length).toBe(calls);
  });

  test('404 for an unknown view, 502 when SL fails', async () => {
    expect((await request(app).get('/api/views/nope/state').set('X-User-Key', USER_KEY)).status).toBe(404);
    const id = newId();
    await request(app).put(`/api/views/${id}`).set('X-User-Key', USER_KEY).send({ type: 'departures', siteId: '9192', stopName: 'Slussen' });
    fetch.resetMocks();
    fetch.mockResponse('', { status: 503 });
    expect((await request(app).get(`/api/views/${id}/state`).set('X-User-Key', USER_KEY)).status).toBe(502);
  });
});

describe('/v/:id/image', () => {
  const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47]);
  const dims = buf => [buf.readUInt32BE(16), buf.readUInt32BE(20)];
  const binary = (res, cb) => { const c = []; res.on('data', d => c.push(d)); res.on('end', () => cb(null, Buffer.concat(c))); };

  test('PNG at the default 480 × 320', async () => {
    const id = newId();
    await request(app).put(`/api/views/${id}`).set('X-User-Key', USER_KEY).send({ type: 'departures', siteId: '9192', stopName: 'Slussen' });
    const res = await request(app).get(`/v/${id}/image.png`).buffer(true).parse(binary);
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toBe('image/png');
    expect(res.body.subarray(0, 4)).toEqual(PNG);
    expect(dims(res.body)).toEqual([480, 320]);
  });

  test('size, theme and JPEG', async () => {
    const id = newId();
    await request(app).put(`/api/views/${id}`).set('X-User-Key', USER_KEY).send({ type: 'journey', fromId: '9192', toId: '9001' });
    const png = await request(app).get(`/v/${id}/image.png?w=320&h=240&theme=light`).buffer(true).parse(binary);
    expect(dims(png.body)).toEqual([320, 240]);
    const jpg = await request(app).get(`/v/${id}/image.jpg`).buffer(true).parse(binary);
    expect(jpg.headers['content-type']).toBe('image/jpeg');
    expect(jpg.body.subarray(0, 2)).toEqual(Buffer.from([0xff, 0xd8]));
  });

  test('still draws a picture (with the error) when SL is down', async () => {
    const id = newId();
    await request(app).put(`/api/views/${id}`).set('X-User-Key', USER_KEY).send({ type: 'departures', siteId: '9192', stopName: 'Slussen' });
    fetch.resetMocks();
    fetch.mockResponse('', { status: 500 });
    const res = await request(app).get(`/v/${id}/image.png`).buffer(true).parse(binary);
    expect(res.status).toBe(200);
    expect(res.body.subarray(0, 4)).toEqual(PNG);
  });

  test('404 for an unknown view', async () => {
    expect((await request(app).get('/v/nope/image.png')).status).toBe(404);
  });
});

describe('/v/:id display options', () => {
  test('passes kiosk and friends through, drops anything else', async () => {
    const id = newId();
    await request(app).put(`/api/views/${id}`).set('X-User-Key', USER_KEY).send({ type: 'departures', siteId: '9001' });
    const res = await request(app).get(`/v/${id}?kiosk=1&scale=1.5&evil=x&theme=%3Cscript%3E`);
    expect(res.headers.location).toBe(`/departures.html?siteId=9001&favId=${id}&kiosk=1&scale=1.5`);
  });
});

describe('helpers', () => {
  test('displayTime', () => {
    expect(displayTime(0, null, false)).toBe('Nu');
    expect(displayTime(-1, null, false)).toBe('Nu');
    expect(displayTime(5, null, false)).toBe('5 min');
    expect(displayTime(5, null, true)).toBe('Inställd');
    expect(displayTime(null, null, false)).toBe('–');
    expect(displayTime(90, '2026-01-01T12:30:00Z', false)).toBe('13:30');
  });

  test('parseImageOptions clamps sizes', () => {
    expect(parseImageOptions({})).toMatchObject({ width: 480, height: 320, theme: 'dark', rows: null });
    expect(parseImageOptions({ w: '99999', h: '1', rows: '50', theme: 'light' }))
      .toMatchObject({ width: 1280, height: 64, rows: 10, theme: 'light' });
  });
});

describe('/v/:id/manifest.webmanifest', () => {
  test('opens the view full screen in kiosk mode', async () => {
    const id = newId();
    await request(app).put(`/api/views/${id}`).set('X-User-Key', USER_KEY).send({ type: 'departures', siteId: '9001', name: 'Hallen' });
    const res = await request(app).get(`/v/${id}/manifest.webmanifest?scale=1.4`);
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toMatch(/manifest\+json/);
    expect(JSON.parse(res.text)).toMatchObject({ name: 'Hallen', display: 'fullscreen', start_url: `/v/${id}?kiosk=1&scale=1.4` });
  });
});
