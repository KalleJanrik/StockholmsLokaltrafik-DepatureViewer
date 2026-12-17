/**
 * SL Viewer — API integration tests
 * Run: npm test
 *
 * All SL API calls are mocked so tests work offline.
 */

const request = require('supertest');

// ── Mock fetch before loading server ──────────────────────────────────────────
const fetchMock = require('jest-fetch-mock');
fetchMock.enableMocks();

// Minimal .env so server doesn't crash on missing vars
process.env.SITE_ID            = '9325';
process.env.LINE_DESIGNATION   = '';
process.env.PORT               = '0'; // random port, avoids conflicts

const app = require('../server');

// ── Sample SL API fixtures ─────────────────────────────────────────────────────

const SITES_FIXTURE = [
  { id: '9325',  name: 'Telefonplan (Stockholm)' },
  { id: '1002',  name: 'T-Centralen (Stockholm)' },
];

const DEPARTURES_FIXTURE = [
  {
    line: { designation: '188', transport_mode: 'BUS', towards: 'Telefonplan' },
    scheduled: new Date(Date.now() + 3 * 60000).toISOString(),
    expected:  new Date(Date.now() + 3 * 60000).toISOString(),
    direction_code: 1,
  },
  {
    line: { designation: '188', transport_mode: 'BUS', towards: 'Mörby centrum' },
    scheduled: new Date(Date.now() + 7 * 60000).toISOString(),
    expected:  new Date(Date.now() + 7 * 60000).toISOString(),
    direction_code: 2,
  },
  {
    line: { designation: '194', transport_mode: 'BUS', towards: 'Farsta strand' },
    scheduled: new Date(Date.now() + 5 * 60000).toISOString(),
    expected:  new Date(Date.now() + 5 * 60000).toISOString(),
    direction_code: 1,
  },
  {
    line: { designation: '194', transport_mode: 'BUS', towards: 'Kista' },
    scheduled: new Date(Date.now() + 9 * 60000).toISOString(),
    expected:  new Date(Date.now() + 9 * 60000).toISOString(),
    direction_code: 2,
  },
];

const STOP_INFO_FIXTURE = {
  id: '9325',
  name: 'Telefonplan (Stockholm)',
  lines: [
    { designation: '188', transport_mode: 'BUS', directions: [
      { directionCode: 1, destination: 'Telefonplan' },
      { directionCode: 2, destination: 'Mörby centrum' },
    ]},
    { designation: '194', transport_mode: 'BUS', directions: [
      { directionCode: 1, destination: 'Farsta strand' },
      { directionCode: 2, destination: 'Kista' },
    ]},
  ],
};

// ── Helpers ───────────────────────────────────────────────────────────────────

function mockSLApi(responseBody, status = 200) {
  fetch.mockResponseOnce(
    JSON.stringify(responseBody),
    { status, headers: { 'Content-Type': 'application/json' } }
  );
}

beforeEach(() => {
  fetch.resetMocks();
  // Sites cache is populated on first call; pre-seed it for most tests
  fetch.mockResponse(req => {
    const url = req.url || '';
    if (url.includes('/sites') && !url.includes('/departures') && !url.includes('/departures')) {
      return Promise.resolve({ body: JSON.stringify(SITES_FIXTURE), status: 200 });
    }
    return Promise.resolve({ body: JSON.stringify({}), status: 200 });
  });
});

// ── /api/search ───────────────────────────────────────────────────────────────

describe('GET /api/search', () => {
  test('returns matching stops for a query', async () => {
    fetch.mockResponseOnce(JSON.stringify(SITES_FIXTURE));

    const res = await request(app).get('/api/search?q=Telefon');
    expect(res.status).toBe(200);
    expect(Array.isArray(res.body)).toBe(true);
    const names = res.body.map(s => s.name);
    expect(names.some(n => n.includes('Telefonplan'))).toBe(true);
  });

  test('returns empty array when q is missing or too short', async () => {
    const res = await request(app).get('/api/search');
    expect(res.status).toBe(200);
    expect(res.body).toEqual([]);
  });

  test('returns empty array for no matches', async () => {
    fetch.mockResponseOnce(JSON.stringify(SITES_FIXTURE));
    const res = await request(app).get('/api/search?q=XYZXYZXYZ');
    expect(res.status).toBe(200);
    expect(res.body).toEqual([]);
  });
});

// ── /api/stop-info ────────────────────────────────────────────────────────────

describe('GET /api/stop-info', () => {
  test('returns stop with lines and directions', async () => {
    fetch.mockResponseOnce(JSON.stringify({ departures: DEPARTURES_FIXTURE })); // departures
    fetch.mockResponseOnce(JSON.stringify(SITES_FIXTURE)); // sites name lookup

    const res = await request(app).get('/api/stop-info?siteId=9325');
    expect(res.status).toBe(200);
    expect(res.body.siteId).toBe('9325');
    expect(Array.isArray(res.body.lines)).toBe(true);
    const lines = res.body.lines.map(l => l.designation);
    expect(lines).toContain('188');
    expect(lines).toContain('194');
  });

  test('each line has directions array', async () => {
    fetch.mockResponseOnce(JSON.stringify({ departures: DEPARTURES_FIXTURE }));
    fetch.mockResponseOnce(JSON.stringify(SITES_FIXTURE));

    const res = await request(app).get('/api/stop-info?siteId=9325');
    expect(res.status).toBe(200);
    const line188 = res.body.lines.find(l => l.designation === '188');
    expect(line188).toBeDefined();
    expect(Array.isArray(line188.directions)).toBe(true);
    expect(line188.directions.length).toBeGreaterThan(0);
    expect(line188.directions[0]).toHaveProperty('directionCode');
    expect(line188.directions[0]).toHaveProperty('destination');
  });
});

// ── /api/departures ───────────────────────────────────────────────────────────

describe('GET /api/departures', () => {
  test('returns departures for a stop', async () => {
    fetch.mockResponseOnce(JSON.stringify({ departures: DEPARTURES_FIXTURE }));

    const res = await request(app).get('/api/departures?siteId=9325');
    expect(res.status).toBe(200);
    expect(Array.isArray(res.body)).toBe(true);
    expect(res.body.length).toBeGreaterThan(0);
  });

  test('each departure has seconds_until', async () => {
    fetch.mockResponseOnce(JSON.stringify({ departures: DEPARTURES_FIXTURE }));

    const res = await request(app).get('/api/departures?siteId=9325');
    expect(res.status).toBe(200);
    res.body.forEach(dep => {
      expect(dep).toHaveProperty('seconds_until');
      expect(typeof dep.seconds_until).toBe('number');
    });
  });

  test('filters by single line', async () => {
    fetch.mockResponseOnce(JSON.stringify({ departures: DEPARTURES_FIXTURE }));

    const res = await request(app).get('/api/departures?siteId=9325&line=188');
    expect(res.status).toBe(200);
    res.body.forEach(dep => {
      expect(dep.line.designation).toBe('188');
    });
  });

  test('filters by multiple lines (comma-separated)', async () => {
    fetch.mockResponseOnce(JSON.stringify({ departures: DEPARTURES_FIXTURE }));

    const res = await request(app).get('/api/departures?siteId=9325&line=188,194');
    expect(res.status).toBe(200);
    expect(res.body.length).toBeGreaterThan(0);
    const designations = [...new Set(res.body.map(d => d.line.designation))];
    expect(designations).toContain('188');
    expect(designations).toContain('194');
  });

  test('per-line direction filter: 188:1 returns only line 188 direction 1', async () => {
    fetch.mockResponseOnce(JSON.stringify({ departures: DEPARTURES_FIXTURE }));

    const res = await request(app).get('/api/departures?siteId=9325&line=188:1');
    expect(res.status).toBe(200);
    res.body.forEach(dep => {
      expect(dep.line.designation).toBe('188');
      expect(dep.direction_code).toBe(1);
    });
  });

  test('per-line direction filter: opposite directions 188:1,194:2', async () => {
    fetch.mockResponseOnce(JSON.stringify({ departures: DEPARTURES_FIXTURE }));

    const res = await request(app).get('/api/departures?siteId=9325&line=188:1,194:2');
    expect(res.status).toBe(200);
    expect(res.body.length).toBeGreaterThan(0);

    const line188 = res.body.filter(d => d.line.designation === '188');
    const line194 = res.body.filter(d => d.line.designation === '194');

    // 188 should only be direction 1
    line188.forEach(d => expect(d.direction_code).toBe(1));
    // 194 should only be direction 2
    line194.forEach(d => expect(d.direction_code).toBe(2));
  });

  test('per-line null direction (both): 188:both returns all 188 directions', async () => {
    fetch.mockResponseOnce(JSON.stringify({ departures: DEPARTURES_FIXTURE }));

    // No colon = both directions
    const res = await request(app).get('/api/departures?siteId=9325&line=188');
    expect(res.status).toBe(200);
    const dirs = [...new Set(res.body.map(d => d.direction_code))];
    expect(dirs).toContain(1);
    expect(dirs).toContain(2);
  });

  test('returns at most 5 departures', async () => {
    // Add extra departures to fixture
    const many = [...DEPARTURES_FIXTURE, ...DEPARTURES_FIXTURE, ...DEPARTURES_FIXTURE];
    fetch.mockResponseOnce(JSON.stringify({ departures: many }));

    const res = await request(app).get('/api/departures?siteId=9325');
    expect(res.status).toBe(200);
    expect(res.body.length).toBeLessThanOrEqual(5);
  });

  test('returns 500 when SL API is down', async () => {
    fetch.mockRejectOnce(new Error('Network error'));

    const res = await request(app).get('/api/departures?siteId=9325');
    expect(res.status).toBe(500);
    expect(res.body).toHaveProperty('error');
  });
});

// ── /api/site ─────────────────────────────────────────────────────────────────

describe('GET /api/site', () => {
  test('returns site info for a known siteId', async () => {
    fetch.mockResponseOnce(JSON.stringify(SITES_FIXTURE));

    const res = await request(app).get('/api/site?siteId=9325');
    expect(res.status).toBe(200);
    expect(res.body.id).toBe('9325');
    expect(res.body.name).toMatch(/Telefonplan/);
  });

  test('returns 404 for unknown siteId', async () => {
    fetch.mockResponseOnce(JSON.stringify(SITES_FIXTURE));

    const res = await request(app).get('/api/site?siteId=99999');
    expect(res.status).toBe(404);
  });
});

// ── /api/stop-departures (departure board) ────────────────────────────────────

describe('GET /api/stop-departures', () => {
  test('returns departure board entries', async () => {
    fetch.mockResponseOnce(JSON.stringify({ departures: DEPARTURES_FIXTURE }));

    const res = await request(app).get('/api/stop-departures?siteId=9325');
    expect(res.status).toBe(200);
    expect(Array.isArray(res.body)).toBe(true);
    expect(res.body.length).toBeGreaterThan(0);
  });

  test('each entry has required fields', async () => {
    fetch.mockResponseOnce(JSON.stringify({ departures: DEPARTURES_FIXTURE }));

    const res = await request(app).get('/api/stop-departures?siteId=9325');
    expect(res.status).toBe(200);
    res.body.forEach(dep => {
      expect(dep).toHaveProperty('line');
      expect(dep).toHaveProperty('destination');
      expect(dep).toHaveProperty('mode');
      expect(dep).toHaveProperty('cancelled');
    });
  });

  test('filters by line', async () => {
    fetch.mockResponseOnce(JSON.stringify({ departures: DEPARTURES_FIXTURE }));

    const res = await request(app).get('/api/stop-departures?siteId=9325&line=188');
    expect(res.status).toBe(200);
    res.body.forEach(dep => {
      expect(dep.line).toBe('188');
    });
  });

  test('filters by directionCode', async () => {
    fetch.mockResponseOnce(JSON.stringify({ departures: DEPARTURES_FIXTURE }));

    const res = await request(app).get('/api/stop-departures?siteId=9325&directionCode=1');
    expect(res.status).toBe(200);
    expect(res.body.length).toBeGreaterThan(0);
    res.body.forEach(dep => {
      expect(dep.direction_code).not.toBe(2);
    });
  });

  test('filters by line with per-line direction (188:1)', async () => {
    fetch.mockResponseOnce(JSON.stringify({ departures: DEPARTURES_FIXTURE }));

    const res = await request(app).get('/api/stop-departures?siteId=9325&line=188:1');
    expect(res.status).toBe(200);
    res.body.forEach(dep => {
      expect(dep.line).toBe('188');
      expect(dep.direction_code).toBe(1);
    });
  });

  test('returns sorted by expected time', async () => {
    fetch.mockResponseOnce(JSON.stringify({ departures: DEPARTURES_FIXTURE }));

    const res = await request(app).get('/api/stop-departures?siteId=9325');
    expect(res.status).toBe(200);
    const times = res.body
      .map(d => new Date(d.expectedTime || d.scheduledTime || 0).getTime())
      .filter(t => t > 0);
    for (let i = 1; i < times.length; i++) {
      expect(times[i]).toBeGreaterThanOrEqual(times[i - 1]);
    }
  });
});

// ── /api/config ───────────────────────────────────────────────────────────────

describe('GET /api/config', () => {
  test('returns siteId and line from env', async () => {
    const res = await request(app).get('/api/config');
    expect(res.status).toBe(200);
    expect(res.body).toHaveProperty('siteId');
  });
});

// ── /api/health ───────────────────────────────────────────────────────────────

describe('GET /api/health', () => {
  test('returns ok without calling SL', async () => {
    fetch.resetMocks();
    const res = await request(app).get('/api/health');
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('ok');
    expect(res.body).toHaveProperty('uptime');
    expect(res.body.version).toBe(require('../package.json').version);
    expect(res.body).toHaveProperty('realtime');
    expect(res.body).toHaveProperty('gtfsStatic');
    expect(fetch).not.toHaveBeenCalled();
  });
});
