/**
 * EDIT_KEY: the hub and editing need the key, view links stay open.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const request = require('supertest');
const fetchMock = require('jest-fetch-mock');
fetchMock.enableMocks();

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'sl-editkey-'));
process.env.TRAFIKLAB_STATIC_KEY = '';
process.env.PORT = '0';
process.env.EDIT_KEY = 'correct horse battery staple';
const app = require('../server');

const KEY = { 'X-Edit-Key': 'correct horse battery staple' };
const VIEW = { type: 'departures', name: 'Hem', siteId: '9192', stopName: 'Slussen' };

test('listing views needs the key', async () => {
  expect((await request(app).get('/api/views')).status).toBe(401);
  expect((await request(app).get('/api/views').set('X-Edit-Key', 'nope')).status).toBe(401);
  expect((await request(app).get('/api/views').set(KEY)).status).toBe(200);
});

test('creating, importing and deleting need the key', async () => {
  expect((await request(app).put('/api/views/abc').send(VIEW)).status).toBe(401);
  expect((await request(app).post('/api/views/import').send([{ ...VIEW, id: 'imp' }])).status).toBe(401);
  expect((await request(app).put('/api/views/abc').set(KEY).send(VIEW)).status).toBe(201);
  expect((await request(app).delete('/api/views/abc')).status).toBe(401);
  const list = await request(app).get('/api/views').set(KEY);
  expect(list.body.map(v => v.id)).toEqual(['abc']);
});

test('view links stay open without the key', async () => {
  await request(app).put('/api/views/open1').set(KEY).send(VIEW);
  const link = await request(app).get('/v/open1');
  expect(link.status).toBe(302);
  expect(link.headers.location).toContain('/departures.html?siteId=9192');
  expect((await request(app).get('/v/open1/manifest.webmanifest')).status).toBe(200);
  fetchMock.mockResponse(JSON.stringify({ departures: [] }));
  expect((await request(app).get('/api/views/open1/state')).status).toBe(200);
});

test('too many wrong keys are throttled', async () => {
  let last;
  for (let i = 0; i < 25; i++) last = await request(app).get('/api/views').set('X-Edit-Key', 'wrong' + i);
  expect(last.status).toBe(429);
});
