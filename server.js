require('dotenv').config();
const express = require('express');
const fetch = require('node-fetch');
const cors = require('cors');
const path = require('path');
const fs = require('fs');

const app = express();
app.use(cors());
app.use(express.static(path.join(__dirname, 'public')));

const PORT             = process.env.PORT || 3000;
const SITE_ID          = process.env.SITE_ID || '9192';
const LINE_DESIGNATION = process.env.LINE_DESIGNATION || '';
const TRAFIKLAB_REALTIME_KEY = process.env.TRAFIKLAB_REALTIME_KEY || process.env.TRAFIKLAB_API_KEY || '';
const TRAFIKLAB_STATIC_KEY   = process.env.TRAFIKLAB_STATIC_KEY   || process.env.TRAFIKLAB_API_KEY || '';
const SL_JP_BASE = 'https://journeyplanner.integration.sl.se/v2';

// SL site IDs (e.g. 9192) -> Journey Planner global stop ID (e.g. 9091001000009192)
function toJpStopId(siteId) {
  return '9091001' + String(siteId).padStart(9, '0');
}

const DIRECTION_CODE = (process.env.DIRECTION_CODE !== undefined && process.env.DIRECTION_CODE !== '')
  ? parseInt(process.env.DIRECTION_CODE, 10) : null;
const DIRECTION_ID = (process.env.DIRECTION_ID !== undefined && process.env.DIRECTION_ID !== '')
  ? parseInt(process.env.DIRECTION_ID, 10) : -1;

const SL_BASE = 'https://transport.integration.sl.se/v1';

// Per-request param helper
function getParams(req) {
  const directionCode = (req.query.directionCode !== undefined && req.query.directionCode !== '')
    ? parseInt(req.query.directionCode, 10) : DIRECTION_CODE;
  return {
    siteId:        req.query.siteId || SITE_ID,
    line:          req.query.line   || LINE_DESIGNATION,
    directionCode,
    directionId: DIRECTION_ID,
  };
}

// SL sites cache
let sitesCache = null;
let sitesCacheTime = 0;

async function getSites() {
  if (sitesCache && Date.now() - sitesCacheTime < 3_600_000) return sitesCache;
  console.log('[SL sites] Fetching all stops...');
  const r = await fetch(`${SL_BASE}/sites?expand=false`);
  if (!r.ok) throw new Error(`SL sites HTTP ${r.status}`);
  const raw = await r.json();
  const arr = Array.isArray(raw) ? raw : (raw.data ?? raw.sites ?? raw.ResponseData ?? Object.values(raw).find(Array.isArray) ?? []);
  console.log(`[SL sites] ${arr.length} stops loaded`);
  sitesCache = arr;
  sitesCacheTime = Date.now();
  return sitesCache;
}

// ── /api/search ──────────────────────────────────────────────────────────────
app.get('/api/search', async (req, res) => {
  try {
    const q = (req.query.q || '').trim().toLowerCase();
    if (!q) return res.json([]);
    const sites = await getSites();
    const results = sites
      .filter(s => s.name && s.name.toLowerCase().includes(q))
      .slice(0, 20)
      .map(s => ({ id: String(s.id), name: s.name }));
    res.json(results);
  } catch (e) {
    console.error('[/api/search]', e.message);
    res.status(500).json({ error: e.message });
  }
});

// ── /api/site ─────────────────────────────────────────────────────────────────
// Returns basic info for a single site by siteId
app.get('/api/site', async (req, res) => {
  try {
    const siteId = req.query.siteId || SITE_ID;
    const sites = await getSites();
    const site = sites.find(s => String(s.id) === String(siteId));
    if (!site) return res.status(404).json({ error: 'Site not found' });
    res.json({ id: String(site.id), name: site.name });
  } catch (e) {
    console.error('[/api/site]', e.message);
    res.status(500).json({ error: e.message });
  }
});

// ── /api/stop-departures ─────────────────────────────────────────────────────
// Returns next departures from a stop. No API key needed.
// Query params: siteId, line (optional filter)
app.get('/api/stop-departures', async (req, res) => {
  try {
    const siteId = req.query.siteId || SITE_ID;
    const lineFilter = (req.query.line || '').trim().toUpperCase();

    const url = `${SL_BASE}/sites/${encodeURIComponent(siteId)}/departures`;
    console.log(`[departures] GET ${url}`);
    const r = await fetch(url);
    if (!r.ok) {
      const txt = await r.text().catch(() => '');
      console.error(`[departures] HTTP ${r.status}: ${txt.slice(0, 200)}`);
      return res.status(r.status).json({ error: `SL API HTTP ${r.status}` });
    }

    const raw = await r.json();
    // The SL departures API returns { departures: [...] } or a plain array
    const all = Array.isArray(raw) ? raw
      : (raw.departures ?? raw.data ?? raw.ResponseData ?? []);

    const departures = all
      .filter(d => {
        if (!lineFilter) return true;
        const line = (d.line?.designation || d.LineNumber || '').toString().toUpperCase();
        return line === lineFilter;
      })
      .map(d => {
        const line = d.line || {};
        const times = d.display || {};
        return {
          line:          line.designation || d.LineNumber || '',
          destination:   line.towards || d.Destination || d.destination || '',
          scheduledTime: d.scheduled || d.scheduled_departure || d.ExpectedDateTime || null,
          expectedTime:  d.expected  || d.expected_departure  || d.ExpectedDateTime || null,
          mode:          line.transport_mode || d.TransportMode || 'BUS',
          cancelled:     !!(d.cancelled || d.isCancelled || false),
          journeyNumber: d.journey?.id || d.JourneyNumber || null,
        };
      })
      .sort((a, b) => {
        const ta = new Date(a.expectedTime || a.scheduledTime || 0);
        const tb = new Date(b.expectedTime || b.scheduledTime || 0);
        return ta - tb;
      });

    res.json(departures);
  } catch (e) {
    console.error('[/api/stop-departures]', e.message);
    res.status(500).json({ error: e.message });
  }
});

// ── /api/stop-info ────────────────────────────────────────────────────────────
app.get('/api/stop-info', async (req, res) => {
  try {
    const { siteId } = getParams(req);
    const url = `${SL_BASE}/sites/${encodeURIComponent(siteId)}`;
    const r = await fetch(url);
    if (!r.ok) throw new Error(`SL stop-info HTTP ${r.status}`);
    const data = await r.json();
    res.json(data);
  } catch (e) {
    console.error('[/api/stop-info]', e.message);
    res.status(500).json({ error: e.message });
  }
});

// ── /api/departures ───────────────────────────────────────────────────────────
// Legacy endpoint used by the map view (index.html)
app.get('/api/departures', async (req, res) => {
  try {
    const { siteId, line, directionCode } = getParams(req);
    const url = `${SL_BASE}/sites/${encodeURIComponent(siteId)}/departures`;
    const r = await fetch(url);
    if (!r.ok) throw new Error(`SL departures HTTP ${r.status}`);
    const raw = await r.json();
    let all = Array.isArray(raw) ? raw
      : (raw.departures ?? raw.data ?? raw.ResponseData ?? []);

    // Filter by line designation
    if (line) {
      const lineUpper = line.toString().toUpperCase();
      all = all.filter(d => {
        const dl = (d.line?.designation || d.LineNumber || '').toString().toUpperCase();
        return dl === lineUpper;
      });
    }
    // Filter by directionCode
    if (directionCode != null) {
      all = all.filter(d => {
        const dc = d.direction_code ?? d.DirectionCode ?? d.directionCode;
        return dc == null || Number(dc) === directionCode;
      });
    }

    res.json(all.slice(0, 20));
  } catch (e) {
    console.error('[/api/departures]', e.message);
    res.status(500).json({ error: e.message });
  }
});

// ── /api/journey ──────────────────────────────────────────────────────────────
app.get('/api/journey', async (req, res) => {
  try {
    const fromSiteId = req.query.fromSiteId || req.query.siteId || SITE_ID;
    const toSiteId   = req.query.toSiteId   || '';
    if (!toSiteId) return res.status(400).json({ error: 'toSiteId required' });

    const fromId = toJpStopId(fromSiteId);
    const toId   = toJpStopId(toSiteId);
    const url    = `${SL_JP_BASE}/journeys?originId=${fromId}&destId=${toId}&date=${new Date().toISOString().slice(0,10)}&time=${new Date().toLocaleTimeString('sv-SE',{hour:'2-digit',minute:'2-digit'})}&lang=sv`;

    const r = await fetch(url, {
      headers: { 'Content-Type': 'application/json' }
    });
    if (!r.ok) throw new Error(`SL journey HTTP ${r.status}`);
    const data = await r.json();
    res.json(data);
  } catch (e) {
    console.error('[/api/journey]', e.message);
    res.status(500).json({ error: e.message });
  }
});

// ── Disruptions cache ─────────────────────────────────────────────────────────
const disruptionsCache = new Map(); // key → { time, data }
const DISRUPTIONS_TTL = 5 * 60 * 1000; // 5 minutes

app.get('/api/disruptions', async (req, res) => {
  const siteId = req.query.siteId || SITE_ID;
  const line   = req.query.line   || LINE_DESIGNATION;
  const cacheKey = `${siteId}:${line}`;

  const hit = disruptionsCache.get(cacheKey);
  if (hit && Date.now() - hit.time < DISRUPTIONS_TTL) return res.json(hit.data);

  try {
    const url = `${SL_BASE}/sites/${encodeURIComponent(siteId)}/deviations`;
    const r   = await fetch(url);
    let disruptions = [];
    if (r.ok) {
      const raw  = await r.json();
      const now  = Date.now();
      const items = Array.isArray(raw) ? raw : (raw.deviations ?? raw.data ?? []);
      disruptions = items
        .filter(d => {
          if (d.validUntilDateTime && new Date(d.validUntilDateTime) < now) return false;
          if (d.validFromDateTime  && new Date(d.validFromDateTime)  > now) return false;
          return true;
        })
        .map(d => ({
          id:       d.id ?? d.deviationId ?? null,
          header:   d.header ?? d.description ?? d.message ?? 'Störning',
          details:  d.details ?? d.scope ?? null,
          severity: d.severity ?? d.level ?? 'normal',
        }));
    }
    const result = { disruptions };
    disruptionsCache.set(cacheKey, { time: Date.now(), data: result });
    res.json(result);
  } catch (e) {
    console.error('[/api/disruptions]', e.message);
    res.json({ disruptions: [] }); // fail silently — banner stays hidden
  }
});

// ── Start ─────────────────────────────────────────────────────────────────────
app.listen(PORT, () => {
  console.log(`SL Viewer running on http://localhost:${PORT}`);
});
