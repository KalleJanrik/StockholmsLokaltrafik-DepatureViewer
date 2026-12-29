// Times and texts shared by the boat list (boats.html) and the boat map (boat-map.html).

const TZ = 'Europe/Stockholm';

function esc(s) {
  return String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}
const clock = iso => new Date(iso).toLocaleTimeString('sv-SE', { hour: '2-digit', minute: '2-digit', timeZone: TZ });
const dayKey = d => new Date(d).toLocaleDateString('sv-SE', { timeZone: TZ });

function dayName(iso) {
  const key = dayKey(iso);
  if (key === dayKey(Date.now())) return 'I dag';
  // Noon plus a day, so a clock change can't skip or repeat a date.
  const tomorrow = new Date(dayKey(Date.now()) + 'T12:00:00Z').getTime() + 86400_000;
  if (key === dayKey(tomorrow)) return 'I morgon';
  const s = new Date(iso).toLocaleDateString('sv-SE', { weekday: 'long', day: 'numeric', month: 'long', timeZone: TZ });
  return s[0].toUpperCase() + s.slice(1);
}

function countdown(t) {
  if (t.cancelled) return 'Inställd';
  if (Date.parse(t.departure) <= Date.now()) return 'På väg';
  const min = Math.round((Date.parse(t.departure) - Date.now()) / 60000);
  if (min < 1) return 'Nu';
  if (min < 60) return `om ${min} min`;
  if (min < 12 * 60) return `om ${Math.floor(min / 60)} h ${min % 60} min`;
  return '';
}

// Shows the old time crossed out when the boat is late or early.
function timeHtml(actual, planned) {
  return clock(actual) === clock(planned) ? clock(actual)
    : `<span class="late">${clock(actual)}</span> <span class="was">${clock(planned)}</span>`;
}

function bookingHtml(t) {
  if (!t.booking || t.cancelled) return '';
  let text = 'Måste bokas';
  if (t.booking.deadline) {
    const d = t.booking.deadline;
    const when = dayKey(d) === dayKey(t.departure) ? `kl. ${clock(d)}` : `${dayName(d).toLowerCase()} kl. ${clock(d)}`;
    text = Date.parse(d) > Date.now() ? `Boka senast ${when}` : `Bokningen stängde ${when}`;
  }
  return `<details class="booking"><summary>${esc(text)}</summary><p>${esc(t.booking.text)}</p></details>`;
}
