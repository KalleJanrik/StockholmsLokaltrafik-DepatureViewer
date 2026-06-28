require('dotenv').config();
const express = require('express');
const fetch = require('node-fetch');
const cors = require('cors');
const GtfsRealtimeBindings = require('gtfs-realtime-bindings');
const path = require('path');

const app = express();
app.use(cors());
app.use(express.static(path.join(__dirname, 'public')));

const PORT             = process.env.PORT || 3000;
const SITE_ID          = process.env.SITE_ID || '9192';
const LINE_DESIGNATION = process.env.LINE_DESIGNATION || '';
const TRAFIKLAB_REALTIME_KEY = process.env.TRAFIKLAB_REALTIME_KEY || process.env.TRAFIKLAB_API_KEY || '';
const TRAFIKLAB_STATIC_KEY   = process.env.TRAFIKLAB_STATIC_KEY   || process.env.TRAFIKLAB_API_KEY || '';
// DIRECTION_ID: 0 or 1 to filter buses by GTFS direction (omit to show both directions)
const DIRECTION_ID = (process.env.DIRECTION_ID !== undefined && process.env.DIRECTION_ID !== '')
  ? parseInt(process.env.DIRECTION_ID, 10) : -1;

const SL_BASE = 'https://transport.integration.sl.se/v1';

// ── GTFS static trip → line lookup ───────────────────────────────────────────
// When available, gives exact matching (tripId → "188").
// Falls back to OSM proximity when static key returns 403.
let tripToLine = new Map();
let gtfsBuildTime = 0;
let gtfsLoading = false;
const GTFS_TTL = 24 * 60 * 60 * 1000;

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

async function buildStaticLookup() {
  if (!TRAFIKLAB_STATIC_KEY) return;
  if (Date.now() - gtfsBuildTime < GTFS_TTL && tripToLine.size > 0) return;
  if (gtfsLoading) return;
  gtfsLoading = true;

  console.log('[GTFS static] Downloading SL zip (once per 24h)…');
  try {
    const unzipper = require('unzipper');
    const r = await fetch(`https://opendata.samtrafiken.se/gtfs/sl/sl.zip?key=${TRAFIKLAB_STATIC_KEY}`);
    if (!r.ok) throw new Error(`HTTP ${r.status} — check TRAFIKLAB_STATIC_KEY has GTFS Regional access`);

    const buffer = await r.buffer();
    const dir = await unzipper.Open.buffer(buffer);

    const readFile = async name => {
      const f = dir.files.find(x => x.path === name);
      if (!f) throw new Error(`${name} not found in zip`);
      return (await f.buffer()).toString('utf8');
    };

    // routes.txt → route_id : short_name
    const routeLines = (await readFile('routes.txt')).split(/\r?\n/);
    const rh = parseCsvLine(routeLines[0]);
    const rIdI = rh.indexOf('route_id'), rNameI = rh.indexOf('route_short_name');
    const routeMap = new Map();
    for (const row of routeLines.slice(1)) {
      if (!row.trim()) continue;
      const c = parseCsvLine(row);
      if (c[rIdI] && c[rNameI]) routeMap.set(c[rIdI], c[rNameI]);
    }

    // trips.txt → trip_id : { line, direction }
    const tripLines = (await readFile('trips.txt')).split(/\r?\n/);
    const th = parseCsvLine(tripLines[0]);
    const tIdI = th.indexOf('trip_id'), tRIdI = th.indexOf('route_id'), tDirI = th.indexOf('direction_id');
    const lookup = new Map();
    for (const row of tripLines.slice(1)) {
      if (!row.trim()) continue;
      const c = parseCsvLine(row);
      if (c[tIdI] && c[tRIdI]) {
        lookup.set(c[tIdI], {
          line: routeMap.get(c[tRIdI]) || '',
          direction: tDirI >= 0 && c[tDirI] !== '' ? parseInt(c[tDirI], 10) : -1,
        });
      }
    }

    tripToLine = lookup;
    gtfsBuildTime = Date.now();
    console.log(`[GTFS static] ${tripToLine.size} trips indexed ✓ — using exact line matching`);
  } catch (err) {
    console.warn(`[GTFS static] Failed: ${err.message} — OSM proximity filter remains active`);
  } finally {
    gtfsLoading = false;
  }
}

// ── OSM route shape ───────────────────────────────────────────────────────────
// Fetches the polyline of the configured line from OpenStreetMap (Overpass API).
// No API key required. Refreshed once per 24 h.
// Used to filter GTFS-RT vehicles by proximity instead of relying on route_id
// (which SL doesn't populate for most vehicles).

let routePolylines = [];   // array of [lat,lon] arrays, one per OSM way segment
let routePoints = [];      // flat array of [lat,lon] for proximity checks
let routeFetchTime = 0;
const ROUTE_TTL = 24 * 60 * 60 * 1000;

async function fetchRouteShape(lineRef) {
  if (!lineRef) return;
  if (Date.now() - routeFetchTime < ROUTE_TTL && routePoints.length > 0) return;

  console.log(`[OSM] Fetching route shape for line ${lineRef}…`);
  // Query: SL bus route relations with this ref number in Stockholm area
  const query = `
[out:json][timeout:30];
(
  relation["type"="route"]["route"="bus"]["ref"="${lineRef}"]["network"~"SL|Storstockholms Lokaltrafik",i];
  relation["type"="route"]["route"="bus"]["ref"="${lineRef}"]["operator"~"SL|Storstockholms",i];
);
out geom;
  `.trim();

  try {
    const r = await fetch('https://overpass-api.de/api/interpreter', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: `data=${encodeURIComponent(query)}`,
    });
    if (!r.ok) throw new Error(`Overpass HTTP ${r.status}`);
    const data = await r.json();

    const segments = [];
    const flat = [];
    const seen = new Set();

    for (const el of data.elements) {
      if (el.type !== 'relation' || !el.members) continue;
      for (const m of el.members) {
        if (m.type !== 'way' || !m.geometry) continue;
        const seg = m.geometry.map(n => [n.lat, n.lon]);
        segments.push(seg);
        for (const pt of seg) {
          const key = `${pt[0].toFixed(5)},${pt[1].toFixed(5)}`;
          if (!seen.has(key)) { seen.add(key); flat.push(pt); }
        }
      }
    }

    if (flat.length === 0) {
      console.warn(`[OSM] No geometry found for line ${lineRef} — vehicles will not be geo-filtered`);
    } else {
      routePolylines = segments;
      routePoints = flat;
      routeFetchTime = Date.now();
      console.log(`[OSM] Line ${lineRef}: ${segments.length} segments, ${flat.length} unique points ✓`);
    }
  } catch (err) {
    console.warn(`[OSM] Route fetch failed: ${err.message}`);
  }
}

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
  const R = 111_320; // metres per degree latitude
  return Math.sqrt(ex * ex * cosLat * cosLat + ey * ey) * R;
}

function isNearRoute(lat, lon, maxMeters = 120) {
  if (routePolylines.length === 0) return true; // no shape yet, let everything through
  for (const seg of routePolylines) {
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

function matchesLine(vehicle, lineDesignation) {
  if (!lineDesignation) return true;
  // Line match
  let lineMatches;
  if (tripToLine.size > 0) {
    lineMatches = matchesLineExact(vehicle, lineDesignation);
  } else {
    lineMatches = matchesLineExact(vehicle, lineDesignation) || isNearRoute(vehicle.lat, vehicle.lon);
  }
  if (!lineMatches) return false;
  // Direction filter (only applied when DIRECTION_ID is set and vehicle has direction info)
  if (DIRECTION_ID >= 0 && vehicle.direction >= 0 && vehicle.direction !== DIRECTION_ID) return false;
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
      };
    });

  vehicleCache = vehicles;
  vehicleCacheTime = now;
  return vehicles;
}

// ── /api/config ───────────────────────────────────────────────────────────────
app.get('/api/config', (req, res) => {
  res.json({
    siteId: SITE_ID,
    lineDesignation: LINE_DESIGNATION,
    hasVehicleTracking: !!TRAFIKLAB_REALTIME_KEY,
    matchingMethod: tripToLine.size > 0 ? 'gtfs-static' : 'osm-proximity',
    gtfsTrips: tripToLine.size,
    routePointCount: routePoints.length,
    directionId: DIRECTION_ID,
  });
});

// ── /api/site ─────────────────────────────────────────────────────────────────
app.get('/api/site', async (req, res) => {
  try {
    const r = await fetch(`${SL_BASE}/sites?expand=false`);
    if (!r.ok) throw new Error(`SL sites HTTP ${r.status}`);
    const sites = await r.json();
    const site = sites.find(s => String(s.id) === String(SITE_ID));
    if (!site) return res.status(404).json({ error: `Site ${SITE_ID} not found` });
    res.json(site);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ── /api/departures ───────────────────────────────────────────────────────────
app.get('/api/departures', async (req, res) => {
  try {
    const r = await fetch(`${SL_BASE}/sites/${SITE_ID}/departures`);
    if (!r.ok) throw new Error(`SL departures HTTP ${r.status}`);
    const data = await r.json();
    let deps = data.departures || [];

    if (LINE_DESIGNATION) deps = deps.filter(d => d.line?.designation === LINE_DESIGNATION);

    const now = new Date();
    deps = deps.map(d => {
      const expected = d.expected ? new Date(d.expected) : new Date(d.scheduled);
      return { ...d, seconds_until: Math.round((expected - now) / 1000) };
    });

    res.json(deps.slice(0, 5));
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ── /api/route ────────────────────────────────────────────────────────────────
// Returns the route polyline for the frontend to draw on the map
app.get('/api/route', (req, res) => {
  res.json({ segments: routePolylines, pointCount: routePoints.length });
});

// ── /api/vehicles ─────────────────────────────────────────────────────────────
// ?all=1  → skip line filter, return every vehicle in the feed
app.get('/api/vehicles', async (req, res) => {
  if (!TRAFIKLAB_REALTIME_KEY) {
    return res.json({ vehicles: [], message: 'No TRAFIKLAB_REALTIME_KEY set in .env' });
  }
  try {
    const all = await fetchAllVehicles();
    const showAll = req.query.all === '1';
    const vehicles = (!showAll && LINE_DESIGNATION) ? all.filter(v => matchesLine(v, LINE_DESIGNATION)) : all;
    res.json({ vehicles, total: all.length, routePointCount: routePoints.length });
  } catch (err) {
    res.status(500).json({ error: err.message, vehicles: [] });
  }
});

// ── /api/vehicles/debug ───────────────────────────────────────────────────────
app.get('/api/vehicles/debug', async (req, res) => {
  if (!TRAFIKLAB_REALTIME_KEY) return res.json({ error: 'No TRAFIKLAB_REALTIME_KEY' });
  try {
    const all = await fetchAllVehicles();
    const matched = LINE_DESIGNATION ? all.filter(v => matchesLine(v, LINE_DESIGNATION)) : [];
    res.json({
      matchingMethod: tripToLine.size > 0 ? 'gtfs-static (exact)' : 'osm-proximity (fallback)',
      gtfsTrips: tripToLine.size,
      routePointCount: routePoints.length,
      totalVehicles: all.length,
      currentLineDesignation: LINE_DESIGNATION || '(not set)',
      matchedVehicles: matched.length,
      matchedSample: matched.slice(0, 5),
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ── Boot ──────────────────────────────────────────────────────────────────────
app.listen(PORT, () => {
  console.log(`SL Bus Tracker → http://localhost:${PORT}`);
  console.log(`  Stop    : ${SITE_ID}`);
  console.log(`  Line    : ${LINE_DESIGNATION || '(all)'}`);
  console.log(`  Direction: ${DIRECTION_ID >= 0 ? DIRECTION_ID : '(both)'}`);
  console.log(`  GTFS-RT : ${TRAFIKLAB_REALTIME_KEY ? 'enabled ✓' : 'disabled — add TRAFIKLAB_REALTIME_KEY to .env'}`);

  if (LINE_DESIGNATION) {
    fetchRouteShape(LINE_DESIGNATION)
      .catch(e => console.warn('[OSM] Error:', e.message));
  }
  if (TRAFIKLAB_STATIC_KEY) {
    buildStaticLookup()
      .catch(e => console.warn('[GTFS static] Error:', e.message));
  }
});
