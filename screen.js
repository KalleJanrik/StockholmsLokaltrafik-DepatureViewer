// Outputs for small screens that can't show a web page, such as ESP32 panels
// driven by Home Assistant (Tessera / ESP Screens by MaxGramser):
//   - a plain JSON state for a Home Assistant REST sensor
//   - a picture of the departure board for a Generic Camera
// Pure JavaScript (pureimage), so the same image runs on amd64 and arm64.
const PImage = require('pureimage');
const { PassThrough } = require('stream');

const TZ = 'Europe/Stockholm';
const MAX_ROWS = 10;

// ── State ─────────────────────────────────────────────────────────────────────

function fmtClock(date) {
  return date.toLocaleTimeString('sv-SE', { hour: '2-digit', minute: '2-digit', timeZone: TZ });
}

function minutesUntil(iso, now) {
  if (!iso) return null;
  const t = new Date(iso);
  if (isNaN(t)) return null;
  return Math.round((t - now) / 60000);
}

// "Nu", "3 min", or the clock time once it is an hour or more away.
function displayTime(minutes, iso, cancelled) {
  if (cancelled) return 'Inställd';
  if (minutes == null) return '–';
  if (minutes <= 0) return 'Nu';
  if (minutes < 60) return `${minutes} min`;
  return fmtClock(new Date(iso));
}

function modeColor(mode, line) {
  const m = String(mode || '').toUpperCase();
  if (m === 'METRO' || m === 'SUBWAY' || m === 'TUNNELBANA') return metroColor(line);
  if (m === 'TRAM' || m === 'SPARVAG' || m === 'LIGHT_RAIL') return '#4caf50';
  if (m === 'RAIL' || m === 'TRAIN' || m === 'PENDELTAG') return '#9c27b0';
  if (m === 'FERRY' || m === 'BAT' || m === 'SHIP') return '#00bcd4';
  return '#1877c8';
}

function metroColor(line) {
  const n = parseInt(line, 10);
  if (n === 10 || n === 11) return '#0052a5';
  if (n === 13 || n === 14) return '#e3000b';
  if (n === 17 || n === 18 || n === 19) return '#169949';
  return '#e3000b';
}

// SL Journey Planner product class: 0=pendeltåg, 2=tunnelbana, 4=spårväg, 5=buss, 9=båt
function classColor(cls, line) {
  switch (cls) {
    case 0: return '#9c27b0';
    case 2: return metroColor(line);
    case 4: return '#4caf50';
    case 9: return '#00bcd4';
    default: return '#1877c8';
  }
}

function baseState(view, now) {
  return { id: view.id, type: view.type, updated: now.toISOString() };
}

function finish(state, rows, emptyText) {
  const next = rows.find(r => !r.cancelled && r.minutes != null);
  state.state = next ? Math.max(0, next.minutes) : null;
  state.summary = next ? next.text : emptyText;
  state.departures = rows;
  return state;
}

/** Departure board or live-map view: the next departures at its stop. */
function departuresState(view, deps, now = new Date(), stopName) {
  const state = baseState(view, now);
  state.name = view.name || stopName || view.stopName || 'Avgångar';
  state.title = stopName || view.stopName || state.name;
  const rows = (deps || []).slice(0, MAX_ROWS).map(d => {
    const iso = d.expectedTime || d.scheduledTime;
    const minutes = minutesUntil(iso, now);
    const display = displayTime(minutes, iso, d.cancelled);
    return {
      line: d.line,
      destination: d.destination,
      mode: d.mode,
      color: modeColor(d.mode, d.line),
      minutes,
      time: iso ? fmtClock(new Date(iso)) : null,
      display,
      cancelled: !!d.cancelled,
      text: `${d.line} ${d.destination} · ${display}`,
    };
  });
  return finish(state, rows, 'Inga avgångar');
}

/** Journey A → B view: the next trips, with their legs and arrival time. */
function journeyState(view, data, now = new Date()) {
  const state = baseState(view, now);
  const toName = data?.to?.name || view.toName || '';
  const fromName = data?.from?.name || view.fromName || '';
  state.name = view.name || (fromName && toName ? `${fromName} – ${toName}` : 'Resa');
  state.title = toName ? `Till ${toName}` : state.name;
  state.from = fromName;
  state.to = toName;

  const rows = [];
  for (const j of data?.journeys || []) {
    const legs = (j.legs || []).filter(l => l.transportation?.disassembledName);
    if (!legs.length) continue;
    const first = legs[0];
    const last = legs[legs.length - 1];
    const iso = first.origin?.departureTimeEstimated || first.origin?.departureTimePlanned;
    const arrIso = last.destination?.arrivalTimeEstimated || last.destination?.arrivalTimePlanned;
    const minutes = minutesUntil(iso, now);
    const display = displayTime(minutes, iso, false);
    const lineNames = legs.map(l => l.transportation.disassembledName);
    const arrival = arrIso ? fmtClock(new Date(arrIso)) : null;
    rows.push({
      line: lineNames.join(' › '),
      legs: legs.map(l => ({
        line: l.transportation.disassembledName,
        color: classColor(l.transportation.product?.class ?? 5, l.transportation.disassembledName),
      })),
      destination: arrival ? `framme ${arrival}` : toName,
      color: classColor(first.transportation.product?.class ?? 5, lineNames[0]),
      minutes,
      time: iso ? fmtClock(new Date(iso)) : null,
      arrival,
      changes: j.interchanges ?? legs.length - 1,
      display,
      cancelled: false,
      text: `${lineNames.join(' › ')} · ${display}${arrival ? ` · framme ${arrival}` : ''}`,
    });
  }
  return finish(state, rows.slice(0, MAX_ROWS), 'Inga resor');
}

// Boats can be days away, so later days get a date: "17:00", "ons 11:55", "8 jan 11:55".
function boatTime(iso, now) {
  const d = new Date(iso);
  const day = x => x.toLocaleDateString('sv-SE', { timeZone: TZ });
  if (day(d) === day(now)) return fmtClock(d);
  const near = d - now < 6 * 86400_000;
  const opts = near ? { weekday: 'short' } : { day: 'numeric', month: 'short' };
  return `${d.toLocaleDateString('sv-SE', { ...opts, timeZone: TZ }).replace('.', '')} ${fmtClock(d)}`;
}

/** Island view: the next boats, in the order they leave. `view.direction` ('to' or 'from') keeps one way only. */
function boatsState(view, data, now = new Date()) {
  const state = baseState(view, now);
  const island = data?.island?.name || view.islandName || '';
  state.name = view.name || island || 'Båtar';
  const only = view.direction === 'to' || view.direction === 'from' ? view.direction : null;
  const way = direction => `${direction === 'to' ? 'Till' : 'Från'} ${island}`;
  state.title = island ? (only ? way(only) : island) : state.name;
  if (only) state.direction = only;
  const rows = (only ? [only] : ['to', 'from']).flatMap(direction => (data?.[direction] || []).map(t => {
    const minutes = minutesUntil(t.departure, now);
    const display = t.cancelled ? 'Inställd'
      : t.underway ? `Framme ${fmtClock(new Date(t.arrival))}`
      : minutes >= 60 ? boatTime(t.departure, now)
      : displayTime(minutes, t.departure, false);
    // The title already says which way when only one is shown, so name the ship instead.
    const destination = only ? (t.vessel || way(direction)) : way(direction);
    return {
      line: t.label,
      destination,
      direction,
      vessel: t.vessel,
      color: t.color,
      minutes,
      time: fmtClock(new Date(t.departure)),
      departure: t.departure,
      arrival: t.arrival,
      underway: t.underway,
      bookBefore: t.booking?.deadline || null,
      bookingRequired: !!t.booking,
      display,
      cancelled: t.cancelled,
      text: `${direction === 'to' ? `${t.label} → ${island}` : `${island} → ${t.label}`} · ${display}`,
    };
  })).sort((a, b) => Date.parse(a.departure) - Date.parse(b.departure));
  finish(state, rows.slice(0, MAX_ROWS), 'Inga båtar');
  // "Next" means the next one you can still catch, not one already on its way.
  const next = rows.find(r => !r.cancelled && !r.underway);
  state.state = next ? Math.max(0, next.minutes) : null;
  state.summary = next ? next.text : 'Inga båtar';
  return state;
}

// ── Picture ───────────────────────────────────────────────────────────────────

const THEMES = {
  dark: {
    bg: '#0f1117', header: '#1a1d27', title: '#ffffff', clock: '#8b8fa8',
    text: '#e8eaf0', dim: '#6b6f88', rule: '#23263a',
    now: '#f04a4a', soon: '#f5a623', ok: '#4ade80',
  },
  light: {
    bg: '#ffffff', header: '#eef0f5', title: '#0f1117', clock: '#5b5f78',
    text: '#1a1d27', dim: '#8b8fa8', rule: '#e2e5ee',
    now: '#d92d2d', soon: '#c77700', ok: '#16a34a',
  },
};

function clampInt(v, min, max, dflt) {
  const n = parseInt(v, 10);
  if (!Number.isFinite(n)) return dflt;
  return Math.min(max, Math.max(min, n));
}

/** Query string → render options. Defaults fit a 480 × 320 panel. */
function parseImageOptions(q = {}) {
  return {
    width: clampInt(q.w ?? q.width, 64, 1280, 480),
    height: clampInt(q.h ?? q.height, 64, 1280, 320),
    rows: q.rows != null ? clampInt(q.rows, 1, MAX_ROWS, null) : null,
    theme: q.theme === 'light' ? 'light' : 'dark',
    header: q.header !== '0',
  };
}

let fontsReady = null;
function loadFonts() {
  if (!fontsReady) {
    fontsReady = (async () => {
      const bold = PImage.registerFont(require.resolve('@fontsource/inter/files/inter-latin-700-normal.woff'), 'InterBold');
      const regular = PImage.registerFont(require.resolve('@fontsource/inter/files/inter-latin-400-normal.woff'), 'InterRegular');
      bold.loadSync();
      regular.loadSync();
    })();
  }
  return fontsReady;
}

function font(ctx, px, bold = true) {
  ctx.font = `${Math.max(6, Math.round(px))}pt ${bold ? 'InterBold' : 'InterRegular'}`;
}

function roundRect(ctx, x, y, w, h, r) {
  r = Math.min(r, h / 2, w / 2);
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + w - r, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + r);
  ctx.lineTo(x + w, y + h - r);
  ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
  ctx.lineTo(x + r, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - r);
  ctx.lineTo(x, y + r);
  ctx.quadraticCurveTo(x, y, x + r, y);
  ctx.closePath();
  ctx.fill();
}

// Characters outside the bundled latin font would draw as boxes.
function cleanText(s) {
  return String(s ?? '').replace(/[→›]/g, '>').replace(/[^\x20-\x7E\u00A0-\u024F–—…·]/g, '');
}

function fitText(ctx, text, maxWidth) {
  text = cleanText(text);
  if (maxWidth <= 0) return '';
  if (ctx.measureText(text).width <= maxWidth) return text;
  let lo = 0, hi = text.length;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (ctx.measureText(text.slice(0, mid).trimEnd() + '…').width <= maxWidth) lo = mid;
    else hi = mid - 1;
  }
  return lo > 0 ? text.slice(0, lo).trimEnd() + '…' : '';
}

function countdownColor(row, t) {
  if (row.cancelled) return t.now;
  if (row.minutes == null) return t.dim;
  if (row.minutes <= 1) return t.now;
  if (row.minutes <= 3) return t.soon;
  return t.ok;
}

function badgeWidth(ctx, label, h, maxW) {
  font(ctx, h * 0.6);
  const text = fitText(ctx, label, maxW - h * 0.6);
  return Math.min(maxW, Math.max(h * 1.5, ctx.measureText(text).width + h * 0.6));
}

function drawBadge(ctx, label, color, x, midY, h, maxW, fixedW) {
  font(ctx, h * 0.6);
  const text = fitText(ctx, label, maxW - h * 0.6);
  const w = fixedW || badgeWidth(ctx, label, h, maxW);
  ctx.fillStyle = color;
  roundRect(ctx, x, midY - h / 2, w, h, h * 0.3);
  ctx.fillStyle = '#ffffff';
  const tw = ctx.measureText(text).width;
  ctx.fillText(text, x + (w - tw) / 2, midY + h * 0.22);
  return w;
}

/**
 * Draw the board as a picture. Rows get as tall as the space allows, so the
 * text stays readable from a distance on a 320 × 240 panel as well as a
 * 1024 × 600 one. Returns a Buffer.
 */
async function renderBoard(state, opts = parseImageOptions(), format = 'png') {
  await loadFonts();
  const { width: W, height: H } = opts;
  const t = THEMES[opts.theme] || THEMES.dark;
  const img = PImage.make(W, H);
  const ctx = img.getContext('2d');
  const pad = Math.round(Math.max(6, Math.min(W, H) * 0.04));

  ctx.fillStyle = t.bg;
  ctx.fillRect(0, 0, W, H);

  // Header: stop (or destination) and the time the picture was made.
  let top = 0;
  if (opts.header) {
    const hh = Math.round(Math.max(22, Math.min(H * 0.17, 64)));
    ctx.fillStyle = t.header;
    ctx.fillRect(0, 0, W, hh);
    const clock = fmtClock(state.updated ? new Date(state.updated) : new Date());
    font(ctx, hh * 0.42, false);
    const cw = ctx.measureText(clock).width;
    ctx.fillStyle = t.clock;
    ctx.fillText(clock, W - pad - cw, hh * 0.66);
    font(ctx, hh * 0.46);
    ctx.fillStyle = t.title;
    ctx.fillText(fitText(ctx, state.title || state.name, W - pad * 3 - cw), pad, hh * 0.66);
    top = hh;
  }

  const rows = state.departures || [];
  const avail = H - top;

  if (state.error || rows.length === 0) {
    font(ctx, Math.min(avail * 0.14, W * 0.06), false);
    ctx.fillStyle = state.error ? t.now : t.dim;
    const msg = fitText(ctx, state.error || (state.type === 'journey' ? 'Inga resor hittades' : 'Inga avgångar just nu'), W - pad * 2);
    ctx.fillText(msg, (W - ctx.measureText(msg).width) / 2, top + avail / 2 + avail * 0.05);
    return encode(img, format);
  }

  // As many rows as fit at a readable height (about a fifth of a 320 px panel).
  const minRow = Math.max(26, H * 0.16);
  const fit = Math.max(1, Math.floor(avail / minRow));
  const n = Math.min(rows.length, opts.rows || fit);
  const rowH = avail / (opts.rows || fit); // same height whether 1 or n trips are left
  const bh = Math.min(rowH * 0.5, 40);

  // One badge width for the whole board, so destinations line up.
  font(ctx, rowH * 0.42);
  const widestCd = Math.max(...rows.slice(0, n).map(r => ctx.measureText(cleanText(r.display)).width));
  const singleRoom = (W - pad * 3 - widestCd) * 0.4;
  const badgeW = Math.max(...rows.slice(0, n).map(r => badgeWidth(ctx, r.line, bh, singleRoom)));

  for (let i = 0; i < n; i++) {
    const r = rows[i];
    const y = top + i * rowH;
    const mid = y + rowH / 2;
    if (i > 0) {
      ctx.fillStyle = t.rule;
      ctx.fillRect(pad, Math.round(y), W - pad * 2, 1);
    }

    // Countdown on the right, sized to the row.
    const big = rowH * 0.42;
    font(ctx, big);
    const cd = cleanText(r.display);
    const cdw = ctx.measureText(cd).width;
    ctx.fillStyle = countdownColor(r, t);
    ctx.fillText(cd, W - pad - cdw, mid + big * 0.36);

    // Line badge(s) on the left.
    let x = pad;
    const badgeRoom = (W - pad * 3 - cdw) * (r.legs ? 0.7 : 0.4);
    if (r.legs) {
      for (const [k, leg] of r.legs.entries()) {
        if (x - pad > badgeRoom - bh) break;
        if (k > 0) {
          font(ctx, bh * 0.6);
          ctx.fillStyle = t.dim;
          ctx.fillText('>', x + bh * 0.12, mid + bh * 0.22);
          x += bh * 0.6;
        }
        x += drawBadge(ctx, leg.line, leg.color, x, mid, bh, badgeRoom - (x - pad));
      }
    } else {
      x += drawBadge(ctx, r.line, r.color, x, mid, bh, badgeRoom, badgeW);
    }
    x += pad;

    // Destination (or arrival time) in the space left.
    const dest = rowH * 0.3;
    font(ctx, dest, !r.legs);
    ctx.fillStyle = r.cancelled ? t.dim : t.text;
    ctx.fillText(fitText(ctx, r.destination, W - x - pad * 2 - cdw), x, mid + dest * 0.36);
  }

  return encode(img, format);
}

function encode(img, format) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    const out = new PassThrough();
    out.on('data', c => chunks.push(c));
    out.on('end', () => resolve(Buffer.concat(chunks)));
    out.on('error', reject);
    const p = format === 'jpeg'
      ? PImage.encodeJPEGToStream(img, out, 90)
      : PImage.encodePNGToStream(img, out);
    p.catch(reject);
  });
}

module.exports = { departuresState, journeyState, boatsState, parseImageOptions, renderBoard, displayTime };
