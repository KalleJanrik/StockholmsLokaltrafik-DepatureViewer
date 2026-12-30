require('dotenv').config();
const express = require('express');
const fetch = require('node-fetch');
const GtfsRealtimeBindings = require('gtfs-realtime-bindings');
const path = require('path');
const fs = require('fs');
const { createViewsStore, ownerOf, USER_KEY_RE } = require('./views-store');
const { viewPath } = require('./public/favorites');
const { parsePiers, getBoats } = require('./boats');
const { boatMap, needsPositions } = require('./boat-map');
const { departuresState, journeyState, boatsState, parseImageOptions, renderBoard } = require('./screen');

const app = express();
app.disable('x-powered-by');

// The app is reachable from the internet, so send a few protective headers.
// Referrer-Policy keeps the page URL (which holds the stop you look at) away
// from the map tile servers; they only see the site's origin.
// No CORS: Home Assistant and ESP screens fetch server-side or in an iframe,
// so no other website needs to call this API from a browser.
app.use((req, res, next) => {
  res.set({
    'Referrer-Policy': 'strict-origin',
    'X-Content-Type-Options': 'nosniff',
    'Cross-Origin-Opener-Policy': 'same-origin',
    'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), interest-cohort=()',
  });
  next();
});
// Behind a reverse proxy, set TRUST_PROXY (e.g. 1 = one proxy hop) so the
// rate limits below see each visitor's own address instead of the proxy's.
if (process.env.TRUST_PROXY) {
  const v = process.env.TRUST_PROXY;
  app.set('trust proxy', /^\d+$/.test(v) ? parseInt(v, 10) : v === 'true' ? true : v);
}

// Simple fixed-window rate limit per client address, kept in memory. Stops one
// client from hammering SL through this server or keeping the Pi busy
// rendering board pictures. Limits are generous for dashboards and screens.
function rateLimit(name, max, windowMs = 60_000) {
  const hits = new Map();
  setInterval(() => hits.clear(), windowMs).unref();
  return (req, res, next) => {
    const key = req.ip || 'unknown';
    const n = (hits.get(key) || 0) + 1;
    hits.set(key, n);
    if (n > max) {
      return res.status(429).set('Retry-After', String(Math.ceil(windowMs / 1000)))
        .json({ error: `Too many requests (${name}), try again in a minute` });
    }
    next();
  };
}
app.use('/api', rateLimit('api', Number(process.env.RATE_LIMIT_API) || 300));
const imageLimit = rateLimit('image', Number(process.env.RATE_LIMIT_IMAGE) || 60);

// Stop ids go into SL request paths, so only accept plain numbers.
app.use('/api', (req, res, next) => {
  for (const k of ['siteId', 'fromSiteId', 'toSiteId', 'islandId']) {
    const v = req.query[k];
    if (v !== undefined && !(typeof v === 'string' && /^\d{1,12}$/.test(v))) {
      return res.status(400).json({ error: `Invalid ${k}` });
    }
  }
  next();
});

app.use(express.static(path.join(__dirname, 'public')));
// Leaflet is served from our own server instead of a CDN, so visitors' browsers
// don't contact a third party just to load the map library.
app.use('/vendor/leaflet', express.static(path.dirname(require.resolve('leaflet/dist/leaflet.js')), { maxAge: '7d' }));

// Upstream URLs carry the Trafiklab keys as ?key=…, and fetch errors quote the
// URL. Strip keys before an error message is logged or sent to a browser.
function safeMessage(err) {
  return String(err?.message ?? err ?? 'Error').replace(/([?&](?:key|api_key|token)=)[^&\s"']+/gi, '$1***');
}

// Caches and saved views live here (a Docker volume in production).
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');

const PORT             = process.env.PORT || 3000;
const SITE_ID          = process.env.SITE_ID || '9192';
const LINE_DESIGNATION = process.env.LINE_DESIGNATION || '';
const TRAFIKLAB_REALTIME_KEY = process.env.TRAFIKLAB_REALTIME_KEY || process.env.TRAFIKLAB_API_KEY || '';
const TRAFIKLAB_STATIC_KEY   = process.env.TRAFIKLAB_STATIC_KEY   || process.env.TRAFIKLAB_API_KEY || '';
const CARTO_API_KEY          = process.env.CARTO_API_KEY || '';
const ENABLE_DEBUG           = process.env.ENABLE_DEBUG === '1';
// Set by the Docker build (APP_VERSION build arg); falls back to package.json.
const APP_VERSION = process.env.APP_VERSION || require('./package.json').version;
const SL_JP_BASE = 'https://journeyplanner.integration.sl.se/v2';

// SL site IDs (e.g. 9192) → Journey Planner global stop ID (e.g. 9091001000009192)
function toJpStopId(siteId) {
  return '9091001' + String(siteId).padStart(9, '0');
}
// DIRECTION_CODE: SL Transport API direction (1 or 2) — filters departure board.
// Set by the setup wizard via URL param; can also be set in .env as a server-wide default.
const DIRECTION_CODE = (process.env.DIRECTION_CODE !== undefined && process.env.DIRECTION_CODE !== '')
  ? parseInt(process.env.DIRECTION_CODE, 10) : null;
// DIRECTION_ID: GTFS direction (0 or 1) — filters vehicle positions on the map.
// Advanced use only; set in .env, not exposed via setup wizard.
const DIRECTION_ID = (process.env.DIRECTION_ID !== undefined && process.env.DIRECTION_ID !== '')
  ? parseInt(process.env.DIRECTION_ID, 10) : -1;

const SL_BASE = 'https://transport.integration.sl.se/v1';

// ── Per-request param helper ──────────────────────────────────────────────────
// Lets URL query params override env defaults so one server can power
// multiple Home Assistant cards for different stops / lines.
function getParams(req) {
  // directionCode: SL Transport API direction_code (1 or 2). Set by setup wizard via URL param.
  // directionId:   GTFS direction_id (0 or 1). Advanced use only, comes from .env DIRECTION_ID.
  const directionCode = (req.query.directionCode !== undefined && req.query.directionCode !== '')
    ? parseInt(req.query.directionCode, 10) : DIRECTION_CODE;

  // line may be "188" (single), "188,194" (multi, same dir), or "188:1,194:2" (per-line dirs).
  // Parse into lineSpecs: [{ desig, dir }] where dir=null means both directions.
  const rawLine = req.query.line || LINE_DESIGNATION;
  const lineSpecs = rawLine
    ? rawLine.split(',').map(s => {
        const [desig, dir] = s.trim().split(':');
        return { desig: desig.trim(), dir: dir ? parseInt(dir, 10) : null };
      })
    : [];
  const lineDesigs = lineSpecs.map(s => s.desig).join(','); // plain "188,194" for backward compat

  return {
    siteId:        req.query.siteId || SITE_ID,
    line:          lineDesigs || rawLine,
    lineSpecs,           // [{ desig, dir }] — per-line direction control
    directionCode,       // SL API: 1 or 2 — used as fallback for departure filtering
    directionId: DIRECTION_ID, // GTFS: 0 or 1 — used for vehicle filtering (env only)
  };
}

// ── SL sites cache (used for stop search) ────────────────────────────────────
let sitesCache = null;
let sitesCacheTime = 0;

async function getSites() {
  if (sitesCache && Date.now() - sitesCacheTime < 3_600_000) return sitesCache;
  console.log('[SL sites] Fetching all stops…');
  const r = await fetch(`${SL_BASE}/sites?expand=false`);
  if (!r.ok) throw new Error(`SL sites HTTP ${r.status}`);
  const raw = await r.json();
  // API may return a plain array or a wrapped object
  const arr = Array.isArray(raw) ? raw : (raw.data ?? raw.sites ?? raw.ResponseData ?? Object.values(raw).find(Array.isArray) ?? []);
  console.log(`[SL sites] ${arr.length} stops loaded ✓`);
  sitesCache = arr;
  sitesCacheTime = Date.now();
  return sitesCache;
}

// ── GTFS static trip → line lookup ───────────────────────────────────────────
// When available, gives exact matching (tripId → "188").
// Falls back to OSM proximity when static key returns 403.
// Disk cache avoids re-downloading on every server restart (Trafiklab rate limit: 60/30d).
let tripToLine = new Map();
let gtfsBuildTime = 0;
let gtfsLoading = false;
let gtfsRetryAt = 0;
// SL gives trips new ids when the timetable changes, so a list that is too old
// no longer knows the vehicles in the live feed. Reading the zip keeps the
// server busy for a while, so a refresh runs at night: every second night, or
// at any hour once the list is three days old.
const HOUR = 3600_000;
const GTFS_REFRESH_AGE = 36 * HOUR;
const GTFS_OVERDUE_AGE = 72 * HOUR;
const GTFS_RETRY       = 6 * HOUR;  // after a failed download
const GTFS_CACHE_FILE = path.join(DATA_DIR, '.gtfs-cache.json');

/** Reads the saved list, however old: an old one still knows most vehicles.
 *  False if there is none, or if it has no route shapes. */
function loadGtfsDiskCache() {
  try {
    const raw  = fs.readFileSync(GTFS_CACHE_FILE, 'utf8');
    const data = JSON.parse(raw);
    if (data.time && Array.isArray(data.trips)) {
      tripToLine    = new Map(data.trips);
      gtfsBuildTime = data.time;
      const routes = data.routes || {};
      const routeKeys = Object.keys(routes);
      if (routeKeys.length > 0) {
        for (const [lineRef, entry] of Object.entries(routes)) routeCache.set(lineRef, entry);
        console.log(`[GTFS static] Loaded ${tripToLine.size} trips + ${routeKeys.length} route shape(s) from disk cache ✓`);
        return true;
      }
      // Old cache format — has trips but no route shapes. Re-download to build shapes.
      console.log('[GTFS static] Cache has no route shapes — re-downloading to build them (one-time)…');
      return false;
    }
  } catch (_) {}
  return false;
}

function saveGtfsDiskCache() {
  try {
    const routes = {};
    for (const [lineRef, entry] of routeCache.entries()) routes[lineRef] = entry;
    fs.writeFileSync(GTFS_CACHE_FILE, JSON.stringify({ time: gtfsBuildTime, trips: [...tripToLine.entries()], routes }));
    console.log('[GTFS static] Disk cache saved ✓');
  } catch (e) {
    console.warn('[GTFS static] Could not save disk cache:', e.message);
  }
}

function parseCsvLine(line) {
  const fields = [];
  let cur = '', inQ = false;
  for (const ch of line) {
    if (ch === '"') { inQ = !inQ; continue; }
    if (ch === ',' && !inQ) { fields.push(cur.trim()); cur = ''; continue; }
    cur += ch;
  }
  fields.push(cur.trim());
  return fields;
}

/** Time for a new list? At startup the hour doesn't matter. */
function gtfsRefreshDue(now = new Date(), startup = false) {
  if (now.getTime() < gtfsRetryAt) return false;
  if (!tripToLine.size || !routeCache.size) return true;
  const age = now.getTime() - gtfsBuildTime;
  const hour = Number(new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Stockholm', hour: 'numeric', hourCycle: 'h23' }).format(now));
  return age > GTFS_OVERDUE_AGE || (age > GTFS_REFRESH_AGE && (startup || hour === 3));
}

/** Downloads SL's timetable and replaces the list. The old one stays in use
 *  until the new one is ready, and for good if this fails. */
async function buildStaticLookup() {
  if (!TRAFIKLAB_STATIC_KEY || gtfsLoading) return;
  gtfsLoading = true;

  console.log('[GTFS static] Downloading SL zip…');
  try {
    const unzipper = require('unzipper');
    const r = await fetch(`https://opendata.samtrafiken.se/gtfs/sl/sl.zip?key=${TRAFIKLAB_STATIC_KEY}`, { timeout: 5 * 60_000 });
    if (!r.ok) throw new Error(`HTTP ${r.status} — check TRAFIKLAB_STATIC_KEY has GTFS Regional access`);

    const buffer = await r.buffer();
    const dir = await unzipper.Open.buffer(buffer);

    const readFile = async name => {
      const f = dir.files.find(x => x.path === name);
      if (!f) throw new Error(`${name} not found in zip`);
      return (await f.buffer()).toString('utf8');
    };

    // routes.txt → route_id : { name, routeType }
    const routeLines = (await readFile('routes.txt')).split(/\r?\n/);
    const rh = parseCsvLine(routeLines[0]);
    const rIdI = rh.indexOf('route_id'), rNameI = rh.indexOf('route_short_name'), rTypeI = rh.indexOf('route_type');
    const routeMap = new Map();
    for (const row of routeLines.slice(1)) {
      if (!row.trim()) continue;
      const c = parseCsvLine(row);
      if (c[rIdI] && c[rNameI]) {
        routeMap.set(c[rIdI], {
          name: c[rNameI],
          routeType: rTypeI >= 0 && c[rTypeI] !== '' ? parseInt(c[rTypeI], 10) : 3,
        });
      }
    }

    // trips.txt → trip_id : { line, direction, routeType }
    const tripLines = (await readFile('trips.txt')).split(/\r?\n/);
    const th = parseCsvLine(tripLines[0]);
    const tIdI = th.indexOf('trip_id'), tRIdI = th.indexOf('route_id'), tDirI = th.indexOf('direction_id');
    const lookup = new Map();
    for (const row of tripLines.slice(1)) {
      if (!row.trim()) continue;
      const c = parseCsvLine(row);
      if (c[tIdI] && c[tRIdI]) {
        const routeInfo = routeMap.get(c[tRIdI]);
        lookup.set(c[tIdI], {
          line: routeInfo?.name || '',
          direction: tDirI >= 0 && c[tDirI] !== '' ? parseInt(c[tDirI], 10) : -1,
          routeType: routeInfo?.routeType ?? 3,
        });
      }
    }

    if (!lookup.size) throw new Error('trips.txt has no trips');
    tripToLine = lookup;
    gtfsBuildTime = Date.now();
    console.log(`[GTFS static] ${tripToLine.size} trips indexed ✓ — using exact line matching`);

    // ── Build route shapes from shapes.txt ───────────────────────────────────
    // Collect one shape_id per line name from trips.txt (prefer direction_id 0)
    const shIdxInTrips = th.indexOf('shape_id');
    if (shIdxInTrips >= 0) {
      const lineShapeIds = new Map(); // lineName → shape_id
      for (const row of tripLines.slice(1)) {
        if (!row.trim()) continue;
        const c = parseCsvLine(row);
        const routeInfo = routeMap.get(c[tRIdI]);
        if (!routeInfo || !c[shIdxInTrips]) continue;
        const lineName = routeInfo.name;
        if (!lineShapeIds.has(lineName)) {
          lineShapeIds.set(lineName, c[shIdxInTrips]);
        } else if (tDirI >= 0 && c[tDirI] === '0') {
          // Prefer direction 0 (outbound) so we always get a consistent shape
          lineShapeIds.set(lineName, c[shIdxInTrips]);
        }
      }

      // Invert to shape_id → lineName for fast lookup while scanning shapes.txt
      const neededShapes = new Map();
      for (const [lineName, shapeId] of lineShapeIds.entries()) neededShapes.set(shapeId, lineName);

      try {
        const shapeLines = (await readFile('shapes.txt')).split(/\r?\n/);
        const sh = parseCsvLine(shapeLines[0]);
        const sIdI  = sh.indexOf('shape_id');
        const sLatI = sh.indexOf('shape_pt_lat');
        const sLonI = sh.indexOf('shape_pt_lon');
        const sSeqI = sh.indexOf('shape_pt_sequence');

        // Collect points only for the shape_ids we care about
        const collector = new Map(); // shape_id → [{seq,lat,lon}]
        for (const row of shapeLines.slice(1)) {
          if (!row.trim()) continue;
          const c = parseCsvLine(row);
          const sid = c[sIdI];
          if (!sid || !neededShapes.has(sid)) continue;
          if (!collector.has(sid)) collector.set(sid, []);
          collector.get(sid).push({ seq: parseInt(c[sSeqI], 10), lat: parseFloat(c[sLatI]), lon: parseFloat(c[sLonI]) });
        }

        let built = 0;
        for (const [shapeId, pts] of collector.entries()) {
          const lineName = neededShapes.get(shapeId);
          if (!lineName) continue;
          pts.sort((a, b) => a.seq - b.seq);
          const points = pts.map(p => [p.lat, p.lon]);
          const segments = [];
          for (let i = 0; i < points.length - 1; i++) segments.push([points[i], points[i + 1]]);
          routeCache.set(lineName, { segments, points, fetchTime: Date.now() });
          built++;
        }
        if (built > 0) {
          console.log(`[GTFS static] Built ${built} route shape(s) from shapes.txt ✓`);
          saveRouteDiskCache();
        }
      } catch (e) {
        console.warn('[GTFS static] Could not parse shapes.txt:', e.message);
      }
    }
    saveGtfsDiskCache(); // after the shapes, which it includes
  } catch (err) {
    gtfsRetryAt = Date.now() + GTFS_RETRY;
    console.warn(`[GTFS static] Failed: ${safeMessage(err)} — ${tripToLine.size ? 'keeping the previous list' : 'OSM proximity filter remains active'}`);
  } finally {
    gtfsLoading = false;
  }
}

// ── OSM route shape ───────────────────────────────────────────────────────────
// Cached per line so multiple lines (via URL params) can be served from one server.
// Also used to proximity-filter GTFS-RT vehicles when static GTFS is not loaded.

const routeCache = new Map(); // lineRef → { segments, points, fetchTime }
const ROUTE_TTL       = 30 * 24 * 60 * 60 * 1000; // 30 days — routes rarely change
const ROUTE_CACHE_FILE = path.join(DATA_DIR, '.route-cache.json');

function loadRouteDiskCache() {
  try {
    const raw  = fs.readFileSync(ROUTE_CACHE_FILE, 'utf8');
    const data = JSON.parse(raw);
    let loaded = 0;
    for (const [lineRef, entry] of Object.entries(data)) {
      if (entry.fetchTime && Date.now() - entry.fetchTime < ROUTE_TTL && entry.segments) {
        routeCache.set(lineRef, entry);
        loaded++;
      }
    }
    if (loaded > 0) console.log(`[OSM] Loaded ${loaded} route shape(s) from disk cache ✓`);
  } catch (_) {}
}

function saveRouteDiskCache() {
  try {
    const obj = {};
    for (const [lineRef, entry] of routeCache.entries()) obj[lineRef] = entry;
    fs.writeFileSync(ROUTE_CACHE_FILE, JSON.stringify(obj));
  } catch (e) {
    console.warn('[OSM] Could not save route cache:', e.message);
  }
}

// Route shapes are built from GTFS shapes.txt during buildStaticLookup().
// No external API calls needed — routeCache is populated at startup.

// ── Point-to-route proximity ──────────────────────────────────────────────────
function ptToSegDist(lat, lon, lat1, lon1, lat2, lon2) {
  const cosLat = Math.cos(((lat1 + lat2) / 2) * Math.PI / 180);
  const dx = (lon2 - lon1) * cosLat;
  const dy = lat2 - lat1;
  const lenSq = dx * dx + dy * dy;
  const px = (lon - lon1) * cosLat;
  const py = lat - lat1;
  const t = lenSq > 0 ? Math.max(0, Math.min(1, (px * dx + py * dy) / lenSq)) : 0;
  const ex = px - t * dx;
  const ey = py - t * dy;
  const R = 111_320;
  return Math.sqrt(ex * ex * cosLat * cosLat + ey * ey) * R;
}

function isNearRoute(lat, lon, lineRef = LINE_DESIGNATION, maxMeters = 120) {
  const cached = routeCache.get(lineRef);
  // No shape (static GTFS missing or still loading): we can't tell which line a
  // vehicle is on, so match nothing rather than showing every vehicle in the region.
  if (!cached) return false;
  for (const seg of cached.segments) {
    for (let i = 0; i < seg.length - 1; i++) {
      if (ptToSegDist(lat, lon, seg[i][0], seg[i][1], seg[i+1][0], seg[i+1][1]) < maxMeters) {
        return true;
      }
    }
  }
  return false;
}

// ── GID-based exact match (works for the few routes that do have route_id) ───
function matchesLineExact(vehicle, lineDesignation) {
  if (!lineDesignation) return true;
  const line = lineDesignation.replace(/^0+/, '');
  const gid  = `9011001${line.padStart(4, '0')}00000`;
  return (
    vehicle.lineName === line ||
    vehicle.lineName === lineDesignation ||
    vehicle.routeId  === gid  ||
    vehicle.routeId  === line ||
    vehicle.routeId.endsWith(`_${line}`)
  );
}

function matchesLine(vehicle, lineDesignation, directionId = DIRECTION_ID) {
  if (!lineDesignation) return true;
  // Line match
  let lineMatches;
  if (tripToLine.size > 0) {
    lineMatches = matchesLineExact(vehicle, lineDesignation);
  } else {
    lineMatches = matchesLineExact(vehicle, lineDesignation) || isNearRoute(vehicle.lat, vehicle.lon, lineDesignation);
  }
  if (!lineMatches) return false;
  // Direction filter (only applied when directionId is set and vehicle has direction info)
  if (directionId >= 0 && vehicle.direction >= 0 && vehicle.direction !== directionId) return false;
  return true;
}

// ── GTFS-RT vehicle positions cache ──────────────────────────────────────────
let vehicleCache = null;
let vehicleCacheTime = 0;
const VEHICLE_CACHE_TTL = 10_000;

async function fetchAllVehicles() {
  const now = Date.now();
  if (vehicleCache && now - vehicleCacheTime < VEHICLE_CACHE_TTL) return vehicleCache;

  const url = `https://opendata.samtrafiken.se/gtfs-rt/sl/VehiclePositions.pb?key=${TRAFIKLAB_REALTIME_KEY}`;
  const r = await fetch(url);
  if (!r.ok) throw new Error(`VehiclePositions HTTP ${r.status}`);

  const buffer = await r.buffer();
  const feed = GtfsRealtimeBindings.transit_realtime.FeedMessage.decode(buffer);

  const vehicles = feed.entity
    .filter(e => e.vehicle && e.vehicle.position)
    .map(e => {
      const v = e.vehicle;
      const tripId      = v.trip?.tripId  || v.trip?.trip_id  || '';
      const routeId     = v.trip?.routeId || v.trip?.route_id || '';
      // 1. Exact match from static GTFS lookup
      // 2. Decode GID for routes that do have route_id in the feed
      const tripInfo = (tripToLine.size > 0 && tripId) ? tripToLine.get(tripId) : null;
      let lineName = tripInfo?.line || '';
      const direction = tripInfo?.direction ?? -1;
      const routeType = tripInfo?.routeType ?? 3; // 0=tram,1=metro,2=rail,3=bus,4=ferry
      if (!lineName && routeId) {
        const m = routeId.match(/^9011\d{3}(\d{4})00000$/);
        lineName = m ? String(parseInt(m[1], 10)) : routeId;
      }
      return {
        id: e.id,
        lat: v.position.latitude,
        lon: v.position.longitude,
        bearing: v.position.bearing || 0,
        speed: v.position.speed || 0,
        tripId,
        routeId,
        lineName,
        direction,
        routeType,
        time: Number(v.timestamp) ? new Date(Number(v.timestamp) * 1000).toISOString() : null,
      };
    });

  vehicleCache = vehicles;
  vehicleCacheTime = now;
  return vehicles;
}

// ── /api/health ───────────────────────────────────────────────────────────────
// Liveness check for Docker / Home Assistant. Never calls SL, so it stays fast
// and doesn't fail when SL is down.
app.get('/api/health', (req, res) => {
  res.json({
    status: 'ok',
    version: APP_VERSION,
    uptime: Math.round(process.uptime()),
    realtime: !!TRAFIKLAB_REALTIME_KEY,
    gtfsStatic: {
      enabled: !!TRAFIKLAB_STATIC_KEY,
      loading: gtfsLoading,
      trips: tripToLine.size,
      routeShapes: routeCache.size,
    },
  });
});

// ── /api/views ────────────────────────────────────────────────────────────────
// Saved views, shared by every browser and dashboard. Stored in DATA_DIR.
const views = createViewsStore(DATA_DIR);
const jsonBody = express.json({ limit: '256kb' });

// Personal lists: every browser sends its own random key in X-User-Key. A
// view belongs to the SHA-256 of that key, so listing and editing only reach
// the caller's own views. Link a second device by entering the same key.
// The view links (/v/<id>, its picture and sensor JSON) stay open, because
// Home Assistant and ESP screens use them and the ids are random.

function requireUserKey(req, res, next) {
  const key = req.get('X-User-Key');
  if (!key || !USER_KEY_RE.test(key)) {
    return res.status(401).json({ error: 'Personal key required', userKeyRequired: true });
  }
  req.owner = ownerOf(key);
  next();
}

app.get('/api/views', requireUserKey, (req, res) => {
  res.set('Cache-Control', 'no-store').json(views.list(req.owner));
});

app.put('/api/views/:id', requireUserKey, jsonBody, (req, res) => {
  try {
    const { view, created } = views.put(req.params.id, req.body, req.owner);
    res.status(created ? 201 : 200).json(view);
  } catch (err) {
    res.status(err.status || 400).json({ error: err.message });
  }
});

app.delete('/api/views/:id', requireUserKey, (req, res) => {
  if (!views.delete(req.params.id, req.owner)) return res.status(404).json({ error: 'View not found' });
  res.status(204).end();
});

// One-time move of views from a browser's old localStorage list.
app.post('/api/views/import', requireUserKey, jsonBody, (req, res) => {
  try {
    res.json({ added: views.import(req.body, req.owner) });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// Display options for the view pages (see public/display.js).
const DISPLAY_PARAMS = ['kiosk', 'compact', 'scale'];

// Short, stable link for dashboards: /v/<id> → the view's page. Editing the
// view changes where it points, so Home Assistant cards never need updating.
app.get('/v/:id', (req, res) => {
  const view = views.get(req.params.id);
  if (!view) return res.redirect(302, '/hub.html?missing=' + encodeURIComponent(req.params.id));
  // Display options ride along, e.g. /v/<id>?kiosk=1 for a wall tablet.
  let target = viewPath(view);
  for (const key of DISPLAY_PARAMS) {
    const v = req.query[key];
    if (typeof v === 'string' && /^[A-Za-z0-9.]{1,8}$/.test(v)) {
      target += (target.includes('?') ? '&' : '?') + key + '=' + encodeURIComponent(v);
    }
  }
  res.redirect(302, target);
});

// Web app manifest per view, so "Add to Home screen" on a wall tablet opens
// this view full screen in kiosk mode, without browser bars.
app.get('/v/:id/manifest.webmanifest', (req, res) => {
  const view = views.get(req.params.id);
  if (!view) return res.status(404).json({ error: 'View not found' });
  const scale = typeof req.query.scale === 'string' && /^[0-9.]{1,4}$/.test(req.query.scale) ? `&scale=${req.query.scale}` : '';
  const name = view.name || view.stopName || (view.toName ? `Till ${view.toName}` : 'SL');
  res.type('application/manifest+json').json({
    name,
    short_name: name.slice(0, 12),
    id: `/v/${view.id}`,
    start_url: `/v/${view.id}?kiosk=1${scale}`,
    scope: '/',
    display: 'fullscreen',
    display_override: ['fullscreen', 'standalone'],
    orientation: 'any',
    background_color: '#0f1117',
    theme_color: '#0f1117',
    icons: [{ src: '/icon.svg', sizes: 'any', type: 'image/svg+xml', purpose: 'any' }],
  });
});

// ── /tiles/<z>/<x>/<y>.png ────────────────────────────────────────────────────
// Map tiles are fetched by this server, so the Carto key never reaches a
// browser and the tile servers never see visitors' addresses. Recent tiles are
// kept in memory.
const TILE_CACHE_MAX = 800;
const tileCache = new Map(); // key → { buf, type, at }
const TILE_TTL = 24 * 3600_000;
const tileLimit = rateLimit('tiles', Number(process.env.RATE_LIMIT_TILES) || 1200);

app.get('/tiles/:z/:x/:y.png', tileLimit, async (req, res) => {
  const m = /^(\d+)(@2x)?$/.exec(req.params.y);
  const z = Number(req.params.z), x = Number(req.params.x), y = m ? Number(m[1]) : NaN;
  const retina = !!(m && m[2]);
  const max = 2 ** z;
  if (!/^\d+$/.test(req.params.z) || !/^\d+$/.test(req.params.x) || !m || z > 19 || x >= max || y >= max) {
    return res.status(400).json({ error: 'Invalid tile' });
  }
  const key = `${CARTO_API_KEY ? 'c' : 'o'}/${z}/${x}/${y}${retina ? '@2x' : ''}`;
  const hit = tileCache.get(key);
  if (hit && Date.now() - hit.at < TILE_TTL) {
    tileCache.delete(key); tileCache.set(key, hit); // keep recently used tiles
    return res.set('Cache-Control', 'public, max-age=86400').type(hit.type).send(hit.buf);
  }
  const url = CARTO_API_KEY
    ? `https://${'abcd'[(x + y) % 4]}.basemaps.cartocdn.com/dark_all/${z}/${x}/${y}${retina ? '@2x' : ''}.png?key=${encodeURIComponent(CARTO_API_KEY)}`
    : `https://tile.openstreetmap.org/${z}/${x}/${y}.png`;
  try {
    const r = await fetch(url, {
      timeout: 10_000,
      headers: {
        'User-Agent': `sl-departure-viewer/${APP_VERSION} (self-hosted; github.com/KalleJanrik/StockholmsLokaltrafik-DepatureViewer)`,
        // OSM's tile policy asks web apps to send their site as Referer.
        ...(req.get('host') ? { Referer: `${req.protocol}://${req.get('host')}/` } : {}),
      },
    });
    if (!r.ok) return res.status(r.status === 404 ? 404 : 502).json({ error: `Tile server HTTP ${r.status}` });
    const buf = await r.buffer();
    const type = r.headers.get('content-type') || 'image/png';
    tileCache.set(key, { buf, type, at: Date.now() });
    if (tileCache.size > TILE_CACHE_MAX) tileCache.delete(tileCache.keys().next().value);
    res.set('Cache-Control', 'public, max-age=86400').type(type).send(buf);
  } catch (err) {
    res.status(502).json({ error: safeMessage(err) });
  }
});

// ── /api/config ───────────────────────────────────────────────────────────────
app.get('/api/config', (req, res) => {
  const { siteId, line, directionCode, directionId } = getParams(req);
  res.json({
    siteId,
    lineDesignation: line,
    hasVehicleTracking: !!TRAFIKLAB_REALTIME_KEY,
    matchingMethod: tripToLine.size > 0 ? 'gtfs-static' : 'osm-proximity',
    gtfsTrips: tripToLine.size,
    routePointCount: routeCache.get(line)?.points?.length ?? 0,
    directionCode,   // SL API direction (1 or 2) — for departure filtering
    directionId,     // GTFS direction (0 or 1) — for vehicle filtering (env only)
    tileStyle: CARTO_API_KEY ? 'carto-dark' : 'osm', // tiles come from /tiles, the key stays here
    debug: ENABLE_DEBUG,
  });
});

// ── /api/site ─────────────────────────────────────────────────────────────────
app.get('/api/site', async (req, res) => {
  const { siteId } = getParams(req);
  try {
    const sites = await getSites();
    const site = sites.find(s => String(s.id) === String(siteId));
    if (!site) return res.status(404).json({ error: `Site ${siteId} not found` });
    res.json(site);
  } catch (err) {
    res.status(500).json({ error: safeMessage(err) });
  }
});

// ── /api/departures ───────────────────────────────────────────────────────────
app.get('/api/departures', async (req, res) => {
  const { siteId, line, lineSpecs, directionCode } = getParams(req);
  try {
    const r = await fetch(`${SL_BASE}/sites/${siteId}/departures`, { timeout: 10_000 });
    if (!r.ok) throw new Error(`SL departures HTTP ${r.status}`);
    const data = await r.json();
    let deps = data.departures || [];

    if (lineSpecs.length > 0) {
      deps = deps.filter(d => {
        const spec = lineSpecs.find(s => s.desig === d.line?.designation);
        if (!spec) return false;
        // spec.dir null = both directions; otherwise filter by that direction code
        if (spec.dir == null) return true;
        return d.direction_code == null || d.direction_code == spec.dir;
      });
    } else if (line) {
      // Fallback: plain line string, apply global directionCode
      deps = deps.filter(d => d.line?.designation === line);
      if (directionCode != null) {
        const byDir = deps.filter(d => d.direction_code == null || d.direction_code == directionCode);
        if (byDir.length > 0) deps = byDir;
      }
    }

    const now = new Date();
    deps = deps.map(d => {
      const expected = d.expected ? new Date(d.expected) : new Date(d.scheduled);
      return { ...d, seconds_until: Math.round((expected - now) / 1000) };
    });

    res.json(deps.slice(0, 5));
  } catch (err) {
    res.status(500).json({ error: safeMessage(err) });
  }
});

// ── /api/route ────────────────────────────────────────────────────────────────
// Returns the route polyline for the requested line.
// Fetches from OSM on demand and caches per line for 24 h.
app.get('/api/route', (req, res) => {
  const { line } = getParams(req);
  if (!line) return res.json({ segments: [], pointCount: 0 });
  const cached = routeCache.get(line);
  res.json({ segments: cached?.segments ?? [], pointCount: cached?.points?.length ?? 0 });
});

// ── /api/vehicles ─────────────────────────────────────────────────────────────
// ?all=1  → skip line filter, return every vehicle in the feed
app.get('/api/vehicles', async (req, res) => {
  if (!TRAFIKLAB_REALTIME_KEY) {
    return res.json({ vehicles: [], message: 'No TRAFIKLAB_REALTIME_KEY set in .env' });
  }
  const { line, directionId } = getParams(req);
  try {
    const all = await fetchAllVehicles();
    const showAll = req.query.all === '1';
    const vehicles = (!showAll && line) ? all.filter(v => matchesLine(v, line, directionId)) : all;
    res.json({ vehicles, total: all.length, routePointCount: routeCache.get(line)?.points?.length ?? 0 });
  } catch (err) {
    res.status(500).json({ error: safeMessage(err), vehicles: [] });
  }
});

// ── /api/vehicles/debug ───────────────────────────────────────────────────────
app.get('/api/vehicles/debug', async (req, res) => {
  if (!ENABLE_DEBUG) return res.status(404).json({ error: 'Not found' });
  if (!TRAFIKLAB_REALTIME_KEY) return res.json({ error: 'No TRAFIKLAB_REALTIME_KEY' });
  try {
    const all = await fetchAllVehicles();
    const matched = LINE_DESIGNATION ? all.filter(v => matchesLine(v, LINE_DESIGNATION)) : [];
    res.json({
      matchingMethod: tripToLine.size > 0 ? 'gtfs-static (exact)' : 'osm-proximity (fallback)',
      gtfsTrips: tripToLine.size,
      routePointCount: routeCache.get(LINE_DESIGNATION)?.points?.length ?? 0,
      totalVehicles: all.length,
      currentLineDesignation: LINE_DESIGNATION || '(not set)',
      matchedVehicles: matched.length,
      matchedSample: matched.slice(0, 5),
    });
  } catch (err) {
    res.status(500).json({ error: safeMessage(err) });
  }
});

// ── /api/search?q=<name> ──────────────────────────────────────────────────────
// Returns up to 15 SL stops whose name contains the query string.
app.get('/api/search', async (req, res) => {
  const q = (req.query.q || '').toLowerCase().trim();
  if (q.length < 2) return res.json([]);
  try {
    const sites = await getSites();
    const matches = sites
      .filter(s => s.name?.toLowerCase().includes(q))
      .slice(0, 15)
      .map(s => ({ id: s.id, name: s.name }));
    res.json(matches);
  } catch (err) {
    res.status(500).json({ error: safeMessage(err) });
  }
});

// ── /api/stop-info?siteId=<id> ────────────────────────────────────────────────
// Returns lines and their directions (with real destination names) for a stop.
app.get('/api/stop-info', async (req, res) => {
  const siteId = req.query.siteId;
  if (!siteId) return res.status(400).json({ error: 'siteId required' });
  try {
    const r = await fetch(`${SL_BASE}/sites/${siteId}/departures`, { timeout: 15_000 });
    if (!r.ok) throw new Error(`SL departures HTTP ${r.status}`);
    const data = await r.json();
    const deps = data.departures || [];

    const linesMap = new Map();
    for (const d of deps) {
      const key = d.line?.designation;
      if (!key) continue;
      if (!linesMap.has(key)) {
        linesMap.set(key, { designation: key, mode: d.line?.transport_mode, directions: new Map() });
      }
      const code = d.direction_code;
      const dest = d.destination || d.direction || '';
      if (code != null && !linesMap.get(key).directions.has(code)) {
        linesMap.get(key).directions.set(code, dest);
      }
    }

    const lines = Array.from(linesMap.values())
      .sort((a, b) => a.designation.localeCompare(b.designation, undefined, { numeric: true }))
      .map(l => ({
        designation: l.designation,
        mode: l.mode,
        // directionCode is the raw SL direction_code (1 or 2) — not converted to GTFS direction_id
        directions: Array.from(l.directions.entries()).map(([code, dest]) => ({
          directionCode: code,
          destination: dest,
        })),
      }));

    // Look up the stop name from the sites cache (best-effort)
    let stopName;
    try {
      const sites = await getSites();
      stopName = sites.find(s => String(s.id) === String(siteId))?.name;
    } catch (_) {}

    res.json({ siteId, name: stopName || null, lines });
  } catch (err) {
    res.status(500).json({ error: safeMessage(err) });
  }
});

// ── Journeys and stop departures ─────────────────────────────────────────────
// Shared by the JSON endpoints below and by the screen outputs (/api/views/:id/state,
// /v/:id/image.png). Errors carry .status so routes can pass it on.
function httpError(status, message) {
  const e = new Error(message);
  e.status = status;
  return e;
}

async function getJourneys(fromSiteId, toSiteId) {
  if (!toSiteId) throw httpError(400, 'toSiteId required');
  const sites    = await getSites();
  const fromSite = sites.find(s => String(s.id) === String(fromSiteId));
  const toSite   = sites.find(s => String(s.id) === String(toSiteId));
  if (!fromSite) throw httpError(404, `From stop ${fromSiteId} not found`);
  if (!toSite)   throw httpError(404, `To stop ${toSiteId} not found`);

  const url = `${SL_JP_BASE}/trips` +
    `?type_origin=any&name_origin=${toJpStopId(fromSiteId)}` +
    `&type_destination=any&name_destination=${toJpStopId(toSiteId)}` +
    `&calc_number_of_trips=3&language=sv&calc_one_direction=true`;

  const r = await fetch(url);
  if (!r.ok) throw new Error(`SL Journey Planner HTTP ${r.status}`);
  const data = await r.json();

  return {
    from:     { id: fromSiteId, name: fromSite.name },
    to:       { id: toSiteId,   name: toSite.name },
    journeys: data.journeys || [],
  };
}

// rawLine supports "188:1,194:2" (line:direction) encoding.
async function getStopDepartures(siteId, rawLine = '', directionCode = null) {
  rawLine = String(rawLine || '').trim();
  const lineSpecs = rawLine
    ? rawLine.split(',').map(s => {
        const [desig, dir] = s.trim().split(':');
        return { desig: desig.trim().toUpperCase(), dir: dir ? parseInt(dir, 10) : null };
      })
    : [];

  const url = `${SL_BASE}/sites/${encodeURIComponent(siteId)}/departures`;
  console.log(`[departures] GET ${url}`);
  const r = await fetch(url);
  if (!r.ok) {
    const txt = await r.text().catch(() => '');
    console.error(`[departures] HTTP ${r.status}: ${txt.slice(0, 200)}`);
    throw httpError(r.status, `SL API HTTP ${r.status}`);
  }

  const raw = await r.json();
  let all = Array.isArray(raw) ? raw
    : (raw.departures ?? raw.data ?? raw.ResponseData ?? []);

  // Apply line + direction filter
  if (lineSpecs.length > 0) {
    all = all.filter(d => {
      const lineDesig = (d.line?.designation || d.LineNumber || '').toString().toUpperCase();
      const spec = lineSpecs.find(s => s.desig === lineDesig);
      if (!spec) return false;
      if (spec.dir == null) return true;
      return d.direction_code == null || d.direction_code == spec.dir;
    });
  } else if (directionCode != null) {
    // Direction-only filter (no line filter)
    const byDir = all.filter(d => d.direction_code == null || d.direction_code == directionCode);
    if (byDir.length > 0) all = byDir;
  }

  return all
    .map(d => {
      const line = d.line || {};
      return {
        line:           line.designation || d.LineNumber || '',
        destination:    line.towards || d.Destination || d.destination || '',
        scheduledTime:  d.scheduled || d.scheduled_departure || d.ExpectedDateTime || null,
        expectedTime:   d.expected  || d.expected_departure  || d.ExpectedDateTime || null,
        mode:           line.transport_mode || d.TransportMode || 'BUS',
        cancelled:      !!(d.cancelled || d.isCancelled || false),
        journeyNumber:  d.journey?.id || d.JourneyNumber || null,
        direction_code: d.direction_code ?? null,
      };
    })
    .sort((a, b) => {
      const ta = new Date(a.expectedTime || a.scheduledTime || 0);
      const tb = new Date(b.expectedTime || b.scheduledTime || 0);
      return ta - tb;
    });
}

// ── /api/journey ──────────────────────────────────────────────────────────────
// Returns next journeys from one SL stop to another using SL Journey Planner v2.
// No API key required. URL params: fromSiteId (defaults to SITE_ID), toSiteId (required)
app.get('/api/journey', async (req, res) => {
  const fromSiteId = req.query.fromSiteId || req.query.siteId || SITE_ID;
  try {
    res.json(await getJourneys(fromSiteId, req.query.toSiteId));
  } catch (err) {
    res.status(err.status || 500).json({ error: safeMessage(err) });
  }
});

// ── /api/boats ────────────────────────────────────────────────────────────────
// Boats to and from an island. Query params: islandId, piers ("8400:Dalarö,301:Stockholm").
// One view needs several SL searches, so answers are shared for a minute, or
// ten when no boat leaves within three hours.
const BOATS_CACHE_MAX = 200;
const boatsCache = new Map(); // "island|piers" → { until, promise }

function loadBoats(islandId, rawPiers) {
  const piers = parsePiers(rawPiers);
  if (!/^\d{1,12}$/.test(String(islandId || '')) || !piers) throw httpError(400, 'islandId and piers required');
  const key = `${islandId}|${JSON.stringify(piers)}`;
  const hit = boatsCache.get(key);
  if (hit && Date.now() < hit.until) return hit.promise;

  const entry = { until: Date.now() + 60_000 };
  entry.promise = (async () => {
    // The stop list is only needed for the name, so a failure there is no reason to show no boats.
    const sites = await getSites().catch(() => null);
    const island = sites?.find(s => String(s.id) === String(islandId));
    if (sites && !island) throw httpError(404, `Stop ${islandId} not found`);
    const data = await getBoats({
      base: SL_JP_BASE, stopId: toJpStopId, islandId, piers,
      fetchJson: async url => {
        const r = await fetch(url, { timeout: 15_000 });
        if (!r.ok) throw new Error(`SL Journey Planner HTTP ${r.status}`);
        return r.json();
      },
    });
    const soon = [...data.to, ...data.from].some(t => Date.parse(t.departure) < Date.now() + 3 * 3600_000);
    if (!soon && !data.piers.some(p => p.failed)) entry.until = Date.now() + 600_000;
    return { island: { id: String(islandId), name: island?.name || data.to[0]?.to || data.from[0]?.from || '', lat: island?.lat ?? null, lon: island?.lon ?? null }, ...data };
  })();
  entry.promise.catch(() => { if (boatsCache.get(key) === entry) boatsCache.delete(key); });
  boatsCache.delete(key);
  boatsCache.set(key, entry);
  if (boatsCache.size > BOATS_CACHE_MAX) boatsCache.delete(boatsCache.keys().next().value);
  return entry.promise;
}

app.get('/api/boats', async (req, res) => {
  try {
    const data = await loadBoats(req.query.islandId, req.query.piers);
    const plain = ({ legs, ...trip }) => trip;
    res.json({ ...data, to: data.to.map(plain), from: data.from.map(plain) });
  } catch (err) {
    res.status(err.status || 502).json({ error: safeMessage(err) });
  }
});

// ── /api/boats/map ────────────────────────────────────────────────────────────
// The same boats with their routes and, while one is out or about to leave,
// live positions. `positions` says whether those could be read:
//   live | idle (no boat soon, feed not asked) | off (no Trafiklab keys) | error
app.get('/api/boats/map', async (req, res) => {
  try {
    const data = await loadBoats(req.query.islandId, req.query.piers);
    let positions = 'idle';
    let vehicles = [];
    // Without the static timetable a vehicle's line and type are unknown.
    if (!TRAFIKLAB_REALTIME_KEY || !tripToLine.size) positions = 'off';
    else if (needsPositions(data)) {
      try {
        vehicles = await fetchAllVehicles();
        positions = 'live';
      } catch (err) {
        console.warn('[/api/boats/map]', safeMessage(err));
        positions = 'error';
      }
    }
    res.json({ ...boatMap(data, vehicles), positions });
  } catch (err) {
    res.status(err.status || 502).json({ error: safeMessage(err) });
  }
});

// ── /api/stop-departures ──────────────────────────────────────────────────────
// Returns next departures from a stop. No API key needed.
// Query params: siteId, line (optional, supports "188:1,194:2" encoding), directionCode
app.get('/api/stop-departures', async (req, res) => {
  try {
    const siteId = req.query.siteId || SITE_ID;
    const directionCode = (req.query.directionCode !== undefined && req.query.directionCode !== '')
      ? parseInt(req.query.directionCode, 10) : null;
    res.json(await getStopDepartures(siteId, req.query.line, directionCode));
  } catch (e) {
    console.error('[/api/stop-departures]', safeMessage(e));
    res.status(e.status || 500).json({ error: safeMessage(e) });
  }
});

// ── Screen outputs: /api/views/:id/state and /v/:id/image.(png|jpg) ───────────
// For small screens that can't show a web page, such as ESP32 panels driven by
// Home Assistant (Tessera / ESP Screens): a JSON state for a REST sensor, and a
// picture of the board for a Generic Camera. See docs/esp-screens.md.
const STATE_TTL_MS = 15_000;
const stateCache = new Map(); // view id → { key, at, promise }

async function loadViewState(view) {
  const now = Date.now();
  const key = JSON.stringify(view);
  const hit = stateCache.get(view.id);
  if (hit && hit.key === key && now - hit.at < STATE_TTL_MS) return hit.promise;

  const promise = (async () => {
    if (view.type === 'journey') {
      const data = await getJourneys(view.fromId, view.toId);
      return journeyState(view, data, new Date());
    }
    if (view.type === 'boats') {
      return boatsState(view, await loadBoats(view.islandId, view.piers), new Date());
    }
    const lineStr = view.line || (Array.isArray(view.lines) ? view.lines.join(',') : '');
    const deps = await getStopDepartures(view.siteId, lineStr, view.directionCode ?? null);
    let stopName = view.stopName;
    if (!stopName) {
      try { stopName = (await getSites()).find(s => String(s.id) === String(view.siteId))?.name; } catch (_) {}
    }
    return departuresState(view, deps, new Date(), stopName);
  })();
  stateCache.set(view.id, { key, at: now, promise });
  promise.catch(() => stateCache.delete(view.id));
  return promise;
}

app.get('/api/views/:id/state', async (req, res) => {
  const view = views.get(req.params.id);
  if (!view) return res.status(404).json({ error: 'View not found' });
  try {
    res.set('Cache-Control', 'no-store').json(await loadViewState(view));
  } catch (err) {
    res.status(err.status && err.status < 500 ? err.status : 502).json({ error: safeMessage(err) });
  }
});

app.get('/v/:id/image.:ext(png|jpg|jpeg)', imageLimit, async (req, res) => {
  const view = views.get(req.params.id);
  if (!view) return res.status(404).json({ error: 'View not found' });
  const opts = parseImageOptions(req.query);
  let state;
  try {
    state = await loadViewState(view);
  } catch (err) {
    console.warn(`[image] ${view.id}: ${safeMessage(err)}`);
    state = {
      type: view.type,
      title: view.stopName || view.islandName || (view.toName ? `Till ${view.toName}` : view.name) || '',
      error: view.type === 'journey' ? 'Kunde inte hämta resor' : 'Kunde inte hämta avgångar',
      departures: [],
    };
  }
  try {
    const jpeg = req.params.ext !== 'png';
    const buf = await renderBoard(state, opts, jpeg ? 'jpeg' : 'png');
    res.set('Cache-Control', 'no-store').type(jpeg ? 'jpeg' : 'png').send(buf);
  } catch (err) {
    console.error('[image]', err);
    res.status(500).json({ error: safeMessage(err) });
  }
});


// ── Boot ──────────────────────────────────────────────────────────────────────
if (require.main === module) {
  app.listen(PORT, () => {
    console.log(`SL Bus Tracker ${APP_VERSION} → http://localhost:${PORT}`);
    console.log(`  Stop    : ${SITE_ID}`);
    console.log(`  Line    : ${LINE_DESIGNATION || '(all)'}`);
    console.log(`  Direction: ${DIRECTION_ID >= 0 ? DIRECTION_ID : '(both)'}`);
    console.log(`  GTFS-RT : ${TRAFIKLAB_REALTIME_KEY ? 'enabled ✓' : 'disabled — add TRAFIKLAB_REALTIME_KEY to .env'}`);

    loadRouteDiskCache();

    if (TRAFIKLAB_STATIC_KEY) {
      loadGtfsDiskCache();
      if (gtfsRefreshDue(new Date(), true)) buildStaticLookup();
      setInterval(() => { if (gtfsRefreshDue()) buildStaticLookup(); }, HOUR / 2);
    }
  });
}

module.exports = app;
module.exports.safeMessage = safeMessage;
module.exports.ownerOf = ownerOf;
Object.assign(module.exports, { loadGtfsDiskCache, gtfsRefreshDue, buildStaticLookup });
