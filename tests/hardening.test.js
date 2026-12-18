/**
 * Public-internet hardening: no keys in error messages, protective headers,
 * Leaflet served locally.
 */
const request = require('supertest');
const fetchMock = require('jest-fetch-mock');
fetchMock.enableMocks();

process.env.PORT = '0';
process.env.TRAFIKLAB_REALTIME_KEY = 'secret-realtime-key';
const app = require('../server');
const { safeMessage } = app;

describe('safeMessage', () => {
  test('strips API keys from fetch error messages', () => {
    const err = new Error('request to https://opendata.samtrafiken.se/gtfs-rt/sl/VehiclePositions.pb?key=abc123 failed, reason: ETIMEDOUT');
    expect(safeMessage(err)).not.toContain('abc123');
    expect(safeMessage(err)).toContain('key=***');
  });
  test('strips keys that are not the first query parameter', () => {
    expect(safeMessage(new Error('GET /x?a=1&api_key=zzz&b=2'))).toBe('GET /x?a=1&api_key=***&b=2');
  });
});

describe('public endpoints', () => {
  beforeEach(() => fetchMock.resetMocks());

  test('/api/vehicles does not leak the Trafiklab key when the feed fails', async () => {
    fetchMock.mockReject(new Error('request to https://opendata.samtrafiken.se/gtfs-rt/sl/VehiclePositions.pb?key=secret-realtime-key failed'));
    const res = await request(app).get('/api/vehicles');
    expect(res.status).toBe(500);
    expect(JSON.stringify(res.body)).not.toContain('secret-realtime-key');
  });

  test('sends protective headers and no CORS or X-Powered-By', async () => {
    const res = await request(app).get('/api/health').set('Origin', 'https://evil.example');
    expect(res.headers['referrer-policy']).toBe('strict-origin');
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['access-control-allow-origin']).toBeUndefined();
    expect(res.headers['x-powered-by']).toBeUndefined();
  });

  test('serves Leaflet from this server', async () => {
    const res = await request(app).get('/vendor/leaflet/leaflet.js');
    expect(res.status).toBe(200);
    const css = await request(app).get('/vendor/leaflet/leaflet.css');
    expect(css.status).toBe(200);
  });
});

describe('input checks and rate limits', () => {
  test('rejects stop ids that are not plain numbers', async () => {
    const res = await request(app).get('/api/departures?siteId=../../x');
    expect(res.status).toBe(400);
    const ok = await request(app).get('/api/stop-info?siteId=abc');
    expect(ok.status).toBe(400);
  });

  test('limits board pictures per client', async () => {
    let last;
    for (let i = 0; i < 62; i++) last = await request(app).get('/v/does-not-exist/image.png');
    expect(last.status).toBe(429);
  });
});

describe('map tiles and debug page', () => {
  beforeEach(() => fetchMock.resetMocks());

  test('/api/config never sends a tile key', async () => {
    const res = await request(app).get('/api/config');
    expect(res.body.cartoApiKey).toBeUndefined();
    expect(['osm', 'carto-dark']).toContain(res.body.tileStyle);
  });

  test('tiles are fetched server-side and cached', async () => {
    fetchMock.mockResponse(() => Promise.resolve({ body: 'PNG', headers: { 'Content-Type': 'image/png' } }));
    const a = await request(app).get('/tiles/10/550/300.png');
    expect(a.status).toBe(200);
    expect(a.headers['content-type']).toBe('image/png');
    const b = await request(app).get('/tiles/10/550/300.png');
    expect(b.status).toBe(200);
    expect(fetchMock.mock.calls.length).toBe(1);
    expect(fetchMock.mock.calls[0][0]).toBe('https://tile.openstreetmap.org/10/550/300.png');
  });

  test('rejects tiles outside the map', async () => {
    expect((await request(app).get('/tiles/20/1/1.png')).status).toBe(400);
    expect((await request(app).get('/tiles/2/4/0.png')).status).toBe(400);
    expect((await request(app).get('/tiles/2/a/0.png')).status).toBe(400);
  });

  test('the vehicle debug page is off unless ENABLE_DEBUG=1', async () => {
    expect((await request(app).get('/api/vehicles/debug')).status).toBe(404);
  });
});
