require('dotenv').config();
const express = require('express');
const fetch = require('node-fetch');
const cors = require('cors');
const GtfsRealtimeBindings = require('gtfs-realtime-bindings');
const path = require('path');

const app = express();
app.use(cors());
app.use(express.static(path.join(__dirname, 'public')));

const PORT = process.env.PORT || 3000;
const SITE_ID = process.env.SITE_ID || '9192';
const LINE_DESIGNATION = process.env.LINE_DESIGNATION || '';
const TRAFIKLAB_API_KEY = process.env.TRAFIKLAB_API_KEY || '';

const SL_BASE = 'https://transport.integration.sl.se/v1';

// ── /api/config ───────────────────────────────────────────────────────────────
// Sends config to the frontend so it knows which stop/line to highlight
app.get('/api/config', (req, res) => {
  res.json({
    siteId: SITE_ID,
    lineDesignation: LINE_DESIGNATION,
    hasVehicleTracking: !!TRAFIKLAB_API_KEY,
  });
});

// ── /api/site ─────────────────────────────────────────────────────────────────
// Returns lat/lon and name for the configured stop
app.get('/api/site', async (req, res) => {
  try {
    const r = await fetch(`${SL_BASE}/sites?expand=false`);
    if (!r.ok) throw new Error(`SL sites error ${r.status}`);
    const sites = await r.json();
    const site = sites.find(s => String(s.id) === String(SITE_ID));
    if (!site) return res.status(404).json({ error: `Site ${SITE_ID} not found` });
    res.json(site);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ── /api/departures ───────────────────────────────────────────────────────────
// Returns next departures (filtered to configured line if set)
app.get('/api/departures', async (req, res) => {
  try {
    const r = await fetch(`${SL_BASE}/sites/${SITE_ID}/departures`);
    if (!r.ok) throw new Error(`SL departures error ${r.status}`);
    const data = await r.json();
    let deps = data.departures || [];

    // Filter to configured line if specified
    if (LINE_DESIGNATION) {
      deps = deps.filter(d => d.line?.designation === LINE_DESIGNATION);
    }

    // Add seconds_until for convenience
    const now = new Date();
    deps = deps.map(d => {
      const expected = d.expected ? new Date(d.expected) : new Date(d.scheduled);
      const secondsUntil = Math.round((expected - now) / 1000);
      return { ...d, seconds_until: secondsUntil };
    });

    // Return first 5
    res.json(deps.slice(0, 5));
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ── /api/vehicles ─────────────────────────────────────────────────────────────
// Returns vehicle positions from GTFS-RT (requires TRAFIKLAB_API_KEY)
app.get('/api/vehicles', async (req, res) => {
  if (!TRAFIKLAB_API_KEY) {
    return res.json({ vehicles: [], message: 'No TRAFIKLAB_API_KEY configured' });
  }

  try {
    const url = `https://opendata.samtrafiken.se/gtfs-rt/sl/VehiclePositions.pb?key=${TRAFIKLAB_API_KEY}`;
    const r = await fetch(url);
    if (!r.ok) throw new Error(`GTFS-RT error ${r.status}`);

    const buffer = await r.buffer();
    const feed = GtfsRealtimeBindings.transit_realtime.FeedMessage.decode(buffer);

    // Extract vehicle positions, optionally filtered by line
    let vehicles = feed.entity
      .filter(e => e.vehicle && e.vehicle.position)
      .map(e => {
        const v = e.vehicle;
        return {
          id: e.id,
          lat: v.position.latitude,
          lon: v.position.longitude,
          bearing: v.position.bearing || 0,
          speed: v.position.speed || 0,
          routeId: v.trip?.routeId || '',
          label: v.vehicle?.label || e.id,
          tripId: v.trip?.tripId || '',
        };
      });

    // Filter by line designation if configured — route IDs in SL GTFS follow pattern like "1_65" for line 65
    if (LINE_DESIGNATION) {
      vehicles = vehicles.filter(v =>
        v.routeId.includes(`_${LINE_DESIGNATION}`) ||
        v.routeId === LINE_DESIGNATION ||
        v.label === LINE_DESIGNATION
      );
    }

    res.json({ vehicles });
  } catch (err) {
    res.status(500).json({ error: err.message, vehicles: [] });
  }
});

app.listen(PORT, () => {
  console.log(`SL Bus Tracker running at http://localhost:${PORT}`);
  console.log(`  Stop site ID : ${SITE_ID}`);
  console.log(`  Line filter  : ${LINE_DESIGNATION || '(all lines)'}`);
  console.log(`  Vehicle GPS  : ${TRAFIKLAB_API_KEY ? 'enabled' : 'disabled (add TRAFIKLAB_API_KEY to .env)'}`);
});
