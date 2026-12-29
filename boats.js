// Boats to and from an island (Waxholmsbolaget and SL's commuter boats).
//
// The departures API only knows boats leaving a pier, at most 20 hours ahead.
// Archipelago piers can go a day without a boat, so this uses SL Journey
// Planner instead: it lists trips days ahead in both directions, with the name
// of the ship and SL's notes about booking.

const TZ = 'Europe/Stockholm';
const BOAT_CLASS = 9;
const DAYS = 5;                // today and four more
const MAX_PAGES = 6;           // per day; one answer holds at most 3 trips
const LOOKBACK_MS = 6 * 3600_000; // so a boat already on its way is still listed
const MAX_PIERS = 4;
// One colour per pier, so the two kinds of boat are easy to tell apart.
const PIER_COLORS = ['#007c91', '#8e4ec6', '#2e7d32', '#a8480b'];
// Without this the planner prefers bus and train wherever they are faster, and
// a direct boat from Stockholm would never show up.
const BOATS_ONLY = '&incl_mot_9=true' + [0, 2, 4, 5].map(m => `&incl_mot_${m}=false`).join('');

/** "8400:Dalarö,301:Stockholm" → [{ id, label }]. Null if malformed. */
function parsePiers(raw) {
  const parts = String(raw || '').split(',').map(s => s.trim()).filter(Boolean);
  if (!parts.length || parts.length > MAX_PIERS) return null;
  const piers = [];
  for (const part of parts) {
    const m = part.match(/^(\d{1,12})(?::(.{0,40}))?$/);
    if (!m) return null;
    if (!piers.some(p => p.id === m[1])) {
      piers.push({ id: m[1], label: (m[2] || '').trim(), color: PIER_COLORS[piers.length] });
    }
  }
  return piers;
}

// ── Time in Stockholm ─────────────────────────────────────────────────────────

function localParts(date) {
  const p = {};
  for (const { type, value } of new Intl.DateTimeFormat('en-GB', {
    timeZone: TZ, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
  }).formatToParts(date)) p[type] = value;
  return p;
}

/** Stockholm wall-clock time on the date of `date` (plus `dayOffset`) → Date. */
function atLocal(date, hour, minute, dayOffset = 0) {
  const p = localParts(date);
  const wall = Date.UTC(+p.year, +p.month - 1, +p.day + dayOffset, hour, minute);
  const q = localParts(new Date(wall));
  const offset = Date.UTC(+q.year, +q.month - 1, +q.day, +q.hour, +q.minute) - wall;
  return new Date(wall - offset);
}

function searchTime(date) {
  const p = localParts(date);
  return `&itd_date=${p.year}${p.month}${p.day}&itd_time=${p.hour}${p.minute}`;
}

// ── Reading SL's answer ───────────────────────────────────────────────────────

/**
 * Latest booking time from SL's note, or null when the wording is unknown.
 *   "… minst 1 timme innan avgång från aktuell brygga, dock senast kl. 17.00."
 *   "… senast kl. 19.00 dag före resdag."
 */
function bookingDeadline(text, departure) {
  const dep = new Date(departure);
  const clock = text.match(/senast kl\.?\s*(\d{1,2})[.:](\d{2})/i);
  if (clock && /dag(en)? före/i.test(text)) return atLocal(dep, +clock[1], +clock[2], -1).toISOString();
  const lead = text.match(/minst\s+(\d+)\s+timm(?:e|ar)\s+(?:innan|före)/i);
  if (!lead) return null;
  let t = dep.getTime() - lead[1] * 3600_000;
  if (clock) t = Math.min(t, atLocal(dep, +clock[1], +clock[2]).getTime());
  return new Date(t).toISOString();
}

const isBooking = text => /beställ|förbeställ|\bboka/i.test(text);
const isCancelled = leg => [].concat(leg.realtimeStatus || []).some(s => /CANCELLED/.test(s)) || leg.isCancelled === true;
// "Strömkajen, Stockholm"; disassembledName is sometimes just the berth number.
const placeName = p => (p?.name || p?.disassembledName || '').split(',')[0];

/** A leg as the map needs it: its way over the water and the piers it calls at. */
function toLeg(leg) {
  return {
    line: leg.transportation.disassembledName,
    vessel: leg.transportation.vesselInformation?.name || null,
    path: leg.coords || [],
    stops: (leg.stopSequence || []).filter(s => Array.isArray(s.coord)).map(s => ({
      name: placeName(s),
      lat: s.coord[0],
      lon: s.coord[1],
      arrival: s.arrivalTimeEstimated || s.arrivalTimePlanned || null,
      departure: s.departureTimeEstimated || s.departureTimePlanned || null,
    })),
  };
}

/** One journey → one boat trip, or null if it needs anything but boats. */
function toTrip(journey) {
  const legs = (journey.legs || []).filter(l => l.transportation?.disassembledName);
  if (!legs.length || legs.some(l => l.transportation.product?.class !== BOAT_CLASS)) return null;
  const first = legs[0];
  const last = legs[legs.length - 1];
  const o = first.origin || {};
  const d = last.destination || {};
  const departurePlanned = o.departureTimePlanned || o.departureTimeEstimated;
  const arrivalPlanned = d.arrivalTimePlanned || d.arrivalTimeEstimated;
  if (!departurePlanned || !arrivalPlanned) return null;

  // Only a note on the leg you board can say when to book; a later leg's note
  // is about boarding there.
  const texts = leg => [...(leg.hints || []).map(h => h.content), ...(leg.infos || []).map(i => i.subtitle || i.title)].filter(Boolean);
  const bookingText = texts(first).find(isBooking) || null;
  const notes = [...new Set(legs.flatMap(texts))].filter(t => !isBooking(t));

  return {
    line: first.transportation.disassembledName,
    vessel: first.transportation.vesselInformation?.name || null,
    from: placeName(o),
    to: placeName(d),
    departurePlanned,
    departure: o.departureTimeEstimated || departurePlanned,
    arrivalPlanned,
    arrival: d.arrivalTimeEstimated || arrivalPlanned,
    // Same ship and still aboard counts as no change (SL splits some trips).
    changes: journey.interchanges ?? 0,
    cancelled: legs.some(isCancelled),
    booking: bookingText && { text: bookingText, deadline: bookingDeadline(bookingText, departurePlanned) },
    notes,
    legs: legs.map(toLeg), // for the map; not part of /api/boats
    firstTrip: first.transportation.properties?.RealtimeTripId || '',
    lastTrip: last.transportation.properties?.RealtimeTripId || '',
  };
}

// Trips on the days after today change rarely, so they are kept for an hour.
const DAY_TTL_MS = 3600_000;
const DAY_CACHE_MAX = 500;
const dayCache = new Map(); // "from|to|start" → { at, trips }

/** Trips that leave between `start` and `end`. */
async function searchTrips(fetchJson, base, fromStop, toStop, start, end) {
  const trips = [];
  let after = start;
  for (let page = 0; page < MAX_PAGES && after < end; page++) {
    const data = await fetchJson(`${base}/trips?type_origin=any&name_origin=${fromStop}` +
      `&type_destination=any&name_destination=${toStop}` +
      `&calc_number_of_trips=3&language=sv&calc_one_direction=true${BOATS_ONLY}${searchTime(after)}`);
    const journeys = data.journeys || [];
    const problem = (data.systemMessages || []).find(m => m.type === 'error');
    if (!journeys.length && problem) throw new Error(`SL Journey Planner: ${problem.text}`);
    const found = journeys.map(toTrip).filter(Boolean);
    trips.push(...found);
    if (journeys.length < 3 || !found.length) break;
    const lastDeparture = Math.max(...found.map(t => Date.parse(t.departurePlanned)));
    after = new Date(Math.max(lastDeparture, after.getTime()) + 60_000);
  }
  return trips.filter(t => Date.parse(t.departurePlanned) < end.getTime());
}

/**
 * Boat trips from one stop to another over the next `DAYS` days. One search
 * only looks about a day ahead, so every day is searched on its own.
 */
async function fetchTrips(fetchJson, base, fromStop, toStop, now) {
  const trips = new Map();
  for (let day = 0; day < DAYS; day++) {
    const end = atLocal(now, 0, 0, day + 1);
    let found;
    if (day === 0) {
      found = await searchTrips(fetchJson, base, fromStop, toStop, new Date(now.getTime() - LOOKBACK_MS), end);
    } else {
      const start = atLocal(now, 0, 0, day);
      const key = `${fromStop}|${toStop}|${start.getTime()}`;
      const hit = dayCache.get(key);
      if (hit && now.getTime() - hit.at < DAY_TTL_MS) {
        found = hit.trips;
      } else {
        found = await searchTrips(fetchJson, base, fromStop, toStop, start, end);
        dayCache.delete(key);
        dayCache.set(key, { at: now.getTime(), trips: found });
        if (dayCache.size > DAY_CACHE_MAX) dayCache.delete(dayCache.keys().next().value);
      }
    }
    for (const t of found) trips.set(`${t.departurePlanned}|${t.firstTrip}`, t);
  }
  return [...trips.values()];
}

/**
 * One list for one direction. The boat from Stockholm also calls at Dalarö, so
 * the same boat can be found from several piers: keep the longest trip and list
 * the other piers under `also`.
 */
function mergeTrips(perPier, direction, now) {
  const boats = new Map();
  for (const { pier, trips } of perPier) {
    for (const t of trips) {
      const [islandTime, islandTrip] = direction === 'to' ? [t.arrivalPlanned, t.lastTrip] : [t.departurePlanned, t.firstTrip];
      const trip = { pierId: pier.id, color: pier.color, label: pier.label || (direction === 'to' ? t.from : t.to), ...t };
      const key = `${islandTime}|${islandTrip}`;
      if (!boats.has(key)) boats.set(key, []);
      boats.get(key).push(trip);
    }
  }
  const length = t => Date.parse(t.arrivalPlanned) - Date.parse(t.departurePlanned);
  return [...boats.values()]
    .map(same => {
      const [main, ...rest] = same.sort((a, b) => length(b) - length(a));
      const { firstTrip, lastTrip, ...trip } = main;
      trip.also = rest.map(r => direction === 'to' ? { name: r.from, time: r.departure } : { name: r.to, time: r.arrival });
      trip.underway = !trip.cancelled && Date.parse(trip.departure) <= now.getTime();
      return trip;
    })
    .filter(t => Date.parse(t.arrival) > now.getTime())
    .sort((a, b) => Date.parse(a.departure) - Date.parse(b.departure));
}

/**
 * Boats between an island and one or more piers, both directions.
 * `stopId` turns a site id into the planner's stop id. Throws only when every
 * search fails; a pier that failed is marked `failed`.
 */
async function getBoats({ fetchJson, base, stopId, islandId, piers, now = new Date() }) {
  const island = stopId(islandId);
  const searches = await Promise.all(piers.flatMap(pier => ['to', 'from'].map(async direction => {
    const stops = direction === 'to' ? [stopId(pier.id), island] : [island, stopId(pier.id)];
    try {
      return { pier, direction, trips: await fetchTrips(fetchJson, base, ...stops, now) };
    } catch (error) {
      return { pier, direction, trips: [], error };
    }
  })));
  if (searches.every(s => s.error)) throw searches[0].error;
  const of = direction => mergeTrips(searches.filter(s => s.direction === direction), direction, now);
  return {
    updated: now.toISOString(),
    piers: piers.map(p => {
      const mine = searches.filter(s => s.pier === p);
      return { ...p, failed: mine.some(s => s.error), empty: mine.every(s => !s.trips.length) };
    }),
    to: of('to'),
    from: of('from'),
  };
}

module.exports = { parsePiers, getBoats, bookingDeadline, toTrip };
