/**
 * /api/vehicles line filtering.
 * Runs in its own file so the server module loads with a realtime key set.
 */

const request = require('supertest');
const GtfsRealtimeBindings = require('gtfs-realtime-bindings');

const fetchMock = require('jest-fetch-mock');
fetchMock.enableMocks();

process.env.SITE_ID                = '9325';
process.env.LINE_DESIGNATION       = '';
process.env.TRAFIKLAB_REALTIME_KEY = 'test-key';
process.env.TRAFIKLAB_STATIC_KEY   = '';
process.env.PORT                   = '0';

const app = require('../server');

// Vehicles as the SL feed sends them: trip IDs only, no route_id.
function feedBuffer() {
  const { FeedMessage } = GtfsRealtimeBindings.transit_realtime;
  const msg = FeedMessage.create({
    header: { gtfsRealtimeVersion: '2.0', timestamp: Math.floor(Date.now() / 1000) },
    entity: [
      { id: 'v1', vehicle: { trip: { tripId: 't1' }, position: { latitude: 59.31, longitude: 18.07 } } },
      { id: 'v2', vehicle: { trip: { tripId: 't2' }, position: { latitude: 59.40, longitude: 17.95 } } },
    ],
  });
  return Buffer.from(FeedMessage.encode(msg).finish());
}

beforeEach(() => {
  fetchMock.resetMocks();
  const buf = feedBuffer();
  fetchMock.mockImplementation(async () => ({ ok: true, status: 200, buffer: async () => buf }));
});

describe('GET /api/vehicles', () => {
  test('?all=1 returns every vehicle in the feed', async () => {
    const res = await request(app).get('/api/vehicles?all=1');
    expect(res.status).toBe(200);
    expect(res.body.vehicles).toHaveLength(2);
    expect(res.body.total).toBe(2);
  });

  test('a line filter with no trip lookup and no route shape matches nothing', async () => {
    const res = await request(app).get('/api/vehicles?line=188');
    expect(res.status).toBe(200);
    expect(res.body.total).toBe(2);
    expect(res.body.vehicles).toHaveLength(0);
  });
});
