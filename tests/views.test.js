/**
 * Saved views API (/api/views) and short links (/v/:id).
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const request = require('supertest');

const fetchMock = require('jest-fetch-mock');
fetchMock.enableMocks();

const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'sl-views-'));
process.env.DATA_DIR = DATA_DIR;
process.env.TRAFIKLAB_STATIC_KEY = '';
process.env.PORT = '0';

const app = require('../server');
const USER_KEY = 'jest-user-key-0123456789abcdef';

const MAP_VIEW = { type: 'map', name: 'Slussen 188', siteId: '9192', stopName: 'Slussen', line: '188:1,194:2', lines: ['188', '194'] };

async function clearAll() {
  const res = await request(app).get('/api/views').set('X-User-Key', USER_KEY);
  for (const v of res.body) await request(app).delete(`/api/views/${v.id}`).set('X-User-Key', USER_KEY);
}

beforeEach(clearAll);
afterAll(() => fs.rmSync(DATA_DIR, { recursive: true, force: true }));

describe('/api/views', () => {
  test('starts empty', async () => {
    const res = await request(app).get('/api/views').set('X-User-Key', USER_KEY);
    expect(res.status).toBe(200);
    expect(res.body).toEqual([]);
  });

  test('PUT creates a view, GET lists it, and it is written to the data folder', async () => {
    const put = await request(app).put('/api/views/abc123').set('X-User-Key', USER_KEY).send(MAP_VIEW);
    expect(put.status).toBe(201);
    expect(put.body).toMatchObject({ id: 'abc123', ...MAP_VIEW });

    const list = await request(app).get('/api/views').set('X-User-Key', USER_KEY);
    expect(list.body).toHaveLength(1);
    expect(list.body[0].name).toBe('Slussen 188');

    const onDisk = JSON.parse(fs.readFileSync(path.join(DATA_DIR, 'views.json'), 'utf8'));
    expect(onDisk.views[0].id).toBe('abc123');
  });

  test('PUT on an existing id updates it and keeps createdAt', async () => {
    const first = await request(app).put('/api/views/abc123').set('X-User-Key', USER_KEY).send(MAP_VIEW);
    const res = await request(app).put('/api/views/abc123').set('X-User-Key', USER_KEY).send({ ...MAP_VIEW, name: 'Nytt namn' });
    expect(res.status).toBe(200);
    expect(res.body.name).toBe('Nytt namn');
    expect(res.body.createdAt).toBe(first.body.createdAt);
    expect(res.body.updatedAt).toEqual(expect.any(Number));
  });

  test('rejects unknown types and bad ids', async () => {
    expect((await request(app).put('/api/views/abc').set('X-User-Key', USER_KEY).send({ type: 'evil' })).status).toBe(400);
    expect((await request(app).put('/api/views/bad%20id').set('X-User-Key', USER_KEY).send(MAP_VIEW)).status).toBe(400);
  });

  test('drops fields that are not plain values', async () => {
    const res = await request(app).put('/api/views/abc').set('X-User-Key', USER_KEY).send({ ...MAP_VIEW, nested: { a: 1 }, 'bad key': 'x' });
    expect(res.body).not.toHaveProperty('nested');
    expect(res.body).not.toHaveProperty('bad key');
  });

  test('DELETE removes a view, and 404s when missing', async () => {
    await request(app).put('/api/views/abc').set('X-User-Key', USER_KEY).send(MAP_VIEW);
    expect((await request(app).delete('/api/views/abc').set('X-User-Key', USER_KEY)).status).toBe(204);
    expect((await request(app).delete('/api/views/abc').set('X-User-Key', USER_KEY)).status).toBe(404);
    expect((await request(app).get('/api/views').set('X-User-Key', USER_KEY)).body).toEqual([]);
  });

  test('import adds browser views once and skips ids that already exist', async () => {
    await request(app).put('/api/views/keep').set('X-User-Key', USER_KEY).send({ ...MAP_VIEW, name: 'Server' });
    const legacy = [
      { id: 'keep', ...MAP_VIEW, name: 'Browser copy' },
      { id: '1700000000000', type: 'journey', name: 'Hem → Jobbet', fromId: '9192', toId: '9001', createdAt: 1700000000000 },
      { id: 'broken', type: 'nope' },
    ];
    const res = await request(app).post('/api/views/import').set('X-User-Key', USER_KEY).send(legacy);
    expect(res.status).toBe(200);
    expect(res.body.added).toBe(1);

    const list = (await request(app).get('/api/views').set('X-User-Key', USER_KEY)).body;
    expect(list.map(v => v.id).sort()).toEqual(['1700000000000', 'keep']);
    expect(list.find(v => v.id === 'keep').name).toBe('Server');
  });
});

describe('/v/:id short links', () => {
  test('redirects to the view page with its settings', async () => {
    await request(app).put('/api/views/abc').set('X-User-Key', USER_KEY).send(MAP_VIEW);
    const res = await request(app).get('/v/abc');
    expect(res.status).toBe(302);
    expect(res.headers.location).toBe('/?siteId=9192&line=188%3A1%2C194%3A2&favId=abc');
  });

  test('follows edits: the same link points to the new settings', async () => {
    await request(app).put('/api/views/dep').set('X-User-Key', USER_KEY).send({ type: 'departures', siteId: '9192', line: '188' });
    await request(app).put('/api/views/dep').set('X-User-Key', USER_KEY).send({ type: 'departures', siteId: '9001', line: null });
    const res = await request(app).get('/v/dep');
    expect(res.headers.location).toBe('/departures.html?siteId=9001&favId=dep');
  });

  test('unknown id sends you to the hub', async () => {
    const res = await request(app).get('/v/missing');
    expect(res.status).toBe(302);
    expect(res.headers.location).toBe('/hub.html?missing=missing');
  });
});

describe('personal lists', () => {
  const OTHER = 'someone-else-key-0123456789';
  beforeEach(clearAll);

  test('a key is required to list or change views', async () => {
    expect((await request(app).get('/api/views')).status).toBe(401);
    expect((await request(app).get('/api/views').set('X-User-Key', 'short')).status).toBe(401);
    expect((await request(app).put('/api/views/nokey').send(MAP_VIEW)).status).toBe(401);
  });

  test("others don't see, change or delete your views", async () => {
    await request(app).put('/api/views/mine1').set('X-User-Key', USER_KEY).send(MAP_VIEW);
    const theirs = await request(app).get('/api/views').set('X-User-Key', OTHER);
    expect(theirs.body).toEqual([]);
    expect((await request(app).put('/api/views/mine1').set('X-User-Key', OTHER).send({ ...MAP_VIEW, name: 'x' })).status).toBe(404);
    expect((await request(app).delete('/api/views/mine1').set('X-User-Key', OTHER)).status).toBe(404);
    const mine = await request(app).get('/api/views').set('X-User-Key', USER_KEY);
    expect(mine.body.map(v => v.name)).toEqual(['Slussen 188']);
    expect(mine.body[0].owner).toBeUndefined();
    // The public link still works for anyone.
    expect((await request(app).get('/v/mine1')).status).toBe(302);
  });

  test('views without an owner can be claimed by one key', () => {
    const { createViewsStore, ownerOf } = require('../views-store');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sl-claim-'));
    fs.writeFileSync(path.join(dir, 'views.json'), JSON.stringify({ version: 1, views: [{ id: 'old1', type: 'map', siteId: '1' }] }));
    const store = createViewsStore(dir);
    expect(store.list(ownerOf(USER_KEY))).toEqual([]);
    expect(store.claimUnowned(ownerOf(USER_KEY))).toBe(1);
    expect(createViewsStore(dir).list(ownerOf(USER_KEY)).map(v => v.id)).toEqual(['old1']);
  });
});
