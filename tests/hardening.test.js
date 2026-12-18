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
