// Live map of the boats to and from an island: joins the trips from boats.js
// with positions from the realtime vehicle feed.
//
// The feed has a line and a position but neither the ship's name nor SL's trip
// number, so a boat is matched to the trip whose timetable puts it closest.

const BOAT_ROUTE_TYPE = 1000;       // GTFS "water transport"; line 19 is also a metro line
const LOOKAHEAD_MS = 60 * 60_000;   // show a boat on its way to the pier this long before it leaves
const NEAR_ROUTE_KM = 2;
const BOARDING_MS = 10 * 60_000;    // a boat at the pier this close to departure is the one to board
const AT_PIER_KM = 0.4;
const MATCH_KM = 5;                 // furthest a boat may be from where its trip should be

const rad = d => d * Math.PI / 180;
// Flat-earth kilometres; good enough for the distances between piers.
const toXY = ([lat, lon], lat0) => [lon * 111.32 * Math.cos(rad(lat0)), lat * 110.57];

function distanceKm(a, b) {
  const [ax, ay] = toXY(a, a[0]);
  const [bx, by] = toXY(b, a[0]);
  return Math.hypot(ax - bx, ay - by);
}

/** Shortest distance from a point to a line of points. */
function distanceToPathKm(point, path) {
  if (path.length === 1) return distanceKm(point, path[0]);
  const [px, py] = toXY(point, point[0]);
  let best = Infinity;
  for (let i = 1; i < path.length; i++) {
    const [ax, ay] = toXY(path[i - 1], point[0]);
    const [bx, by] = toXY(path[i], point[0]);
    const len2 = (bx - ax) ** 2 + (by - ay) ** 2;
    const f = len2 ? Math.min(1, Math.max(0, ((px - ax) * (bx - ax) + (py - ay) * (by - ay)) / len2)) : 0;
    best = Math.min(best, Math.hypot(px - ax - f * (bx - ax), py - ay - f * (by - ay)));
  }
  return best;
}

/** The point `fraction` (0-1) of the way along a line of points. */
function pointAlong(path, fraction) {
  const steps = path.slice(1).map((p, i) => distanceKm(path[i], p));
  let left = fraction * steps.reduce((a, b) => a + b, 0);
  for (let i = 0; i < steps.length; i++) {
    if (left <= steps[i] && steps[i] > 0) {
      const f = left / steps[i];
      return [0, 1].map(k => path[i][k] + f * (path[i + 1][k] - path[i][k]));
    }
    left -= steps[i];
  }
  return path[path.length - 1];
}

/** The part of a leg's path between two of its stops. */
function pathBetween(path, a, b) {
  const nearest = (p, from) => {
    let best = from;
    for (let i = from; i < path.length; i++) if (distanceKm(p, path[i]) < distanceKm(p, path[best])) best = i;
    return best;
  };
  const from = nearest(a, 0);
  return [a, ...path.slice(from, nearest(b, from) + 1), b];
}

/** Where a trip should be at `now`: { leg, point, maxKm }. Null when it is neither under way nor boarding. */
function expectedPosition(trip, now) {
  let before = null; // the last stop of an earlier leg
  for (const leg of trip.legs) {
    for (let i = 0; i < leg.stops.length; i++) {
      const stop = leg.stops[i];
      const here = [stop.lat, stop.lon];
      const leaves = Date.parse(stop.departure || stop.arrival);
      if (now >= leaves) { before = { leg, stop }; continue; }
      if (!before) return leaves - now <= BOARDING_MS ? { leg, point: here, maxKm: AT_PIER_KM } : null;
      const arrives = Date.parse(stop.arrival || stop.departure);
      // At this pier already, or waiting to change boats.
      if (now >= arrives || before.leg !== leg) return { leg, point: here, maxKm: MATCH_KM };
      const left = Date.parse(before.stop.departure || before.stop.arrival);
      const way = pathBetween(leg.path, [before.stop.lat, before.stop.lon], here);
      return { leg, point: pointAlong(way, (now - left) / (arrives - left)), maxKm: MATCH_KM };
    }
  }
  return null;
}

function nextStop(trip, now) {
  for (const leg of trip.legs) {
    for (const s of leg.stops) if (s.arrival && Date.parse(s.arrival) > now) return { name: s.name, time: s.arrival };
  }
  return null;
}

const soon = (trip, now) => !trip.cancelled && Date.parse(trip.departure) - LOOKAHEAD_MS <= now && now < Date.parse(trip.arrival);

/** False when no boat is out or about to leave, so the feed need not be read. */
function needsPositions(data, now = new Date()) {
  return [...data.to, ...data.from].some(t => soon(t, now.getTime()));
}

/**
 * Everything the map draws. `vehicles` is the whole realtime feed.
 * Adds to the trip lists: `routes` (each different way once; a trip points to
 * its own with `route`), `stops`, and `boats` near those routes. A boat matched
 * to a trip has its name, direction and next stop.
 */
function boatMap(data, vehicles, now = new Date()) {
  const t0 = now.getTime();
  const routes = [];
  const routeIndex = new Map();
  const stops = new Map();
  const active = [];
  let island = data.island;
  let home = null; // the island pier's name in the trips

  const lists = {};
  for (const direction of ['to', 'from']) {
    lists[direction] = data[direction].map(trip => {
      const { legs, ...rest } = trip;
      const path = legs.flatMap(l => l.path);
      let route = null;
      if (path.length) {
        const key = `${direction}|${trip.color}|${JSON.stringify(path)}`;
        if (!routeIndex.has(key)) { routeIndex.set(key, routes.length); routes.push({ direction, color: trip.color, path }); }
        route = routeIndex.get(key);
      }
      const calls = legs.flatMap(l => l.stops);
      for (const s of calls) if (!stops.has(s.name)) stops.set(s.name, { name: s.name, lat: s.lat, lon: s.lon, color: null });
      if (calls.length) {
        const [mine, pier] = direction === 'to' ? [calls[calls.length - 1], calls[0]] : [calls[0], calls[calls.length - 1]];
        stops.get(pier.name).color = trip.color;
        // The pier on the island as the boats use it.
        island = { ...island, lat: mine.lat, lon: mine.lon };
        home = mine.name;
      }
      if (path.length && soon(trip, t0)) active.push({ trip, direction, route, path });
      return { ...rest, route };
    });
  }

  const near = vehicles.filter(v => v.routeType === BOAT_ROUTE_TYPE && active.some(({ trip, path }) =>
    trip.legs.some(l => l.line === v.lineName) && distanceToPathKm([v.lat, v.lon], path) <= NEAR_ROUTE_KM));

  // Closest pairs first, so two ships on the same line don't swap names.
  const pairs = [];
  for (const a of active) {
    const expected = expectedPosition(a.trip, t0);
    if (!expected) continue;
    for (const v of near) {
      if (v.lineName !== expected.leg.line) continue;
      const km = distanceKm([v.lat, v.lon], expected.point);
      if (km <= expected.maxKm) pairs.push({ a, v, km, leg: expected.leg });
    }
  }
  const matched = new Map(); // vehicle → pair
  const taken = new Set();
  for (const p of pairs.sort((x, y) => x.km - y.km)) {
    if (matched.has(p.v) || taken.has(p.a)) continue;
    matched.set(p.v, p);
    taken.add(p.a);
  }

  const boats = near.map(v => {
    const boat = { id: v.tripId, line: v.lineName, lat: v.lat, lon: v.lon, bearing: v.bearing, speed: v.speed, time: v.time ?? null };
    const m = matched.get(v);
    if (!m) return boat;
    const { trip, direction, route } = m.a;
    return {
      ...boat, direction, route, vessel: m.leg.vessel, color: trip.color, to: trip.to,
      departurePlanned: trip.departurePlanned, arrival: trip.arrival, nextStop: nextStop(trip, t0),
    };
  });

  return { ...data, island, ...lists, routes, stops: [...stops.values()].filter(s => s.name !== home), boats };
}

module.exports = { boatMap, needsPositions, expectedPosition, distanceToPathKm };
