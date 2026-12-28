/**
 * SL Viewer -- display modes for the view pages (departure board, journey, map).
 *
 * Load in <head> together with /display.css. It sets classes on <html>:
 *
 *   size-sm / size-xs  the page is small (a Home Assistant Webpage card): less
 *                      chrome, tighter rows, no scrolling. Set from the window
 *                      size and updated on resize.
 *   narrow             narrower than 480 px (the map hides its side panel).
 *   stacked            narrow and at least 480 px tall, like a phone held
 *                      upright: the map puts its departures under the map
 *                      instead of hiding them.
 *   kiosk              ?kiosk=1: a wall tablet or screen. No buttons, no status
 *                      bar, text that scales with the screen, no scrolling,
 *                      cursor hidden when idle, the screen kept awake, and a
 *                      tap goes full screen.
 *   fit                rows that don't fit are hidden instead of scrolling
 *                      (on in kiosk and small sizes).
 *
 * URL options (also on the short link: /v/<id>?kiosk=1):
 *   kiosk=1        kiosk mode
 *   compact=1|0    force the small layout on, or keep the normal one
 *   scale=1.3      text size factor in kiosk mode (0.5 - 3)
 */
(function () {
  const params = new URLSearchParams(location.search);
  const root = document.documentElement;
  const kiosk = params.get('kiosk') === '1';
  const compact = params.get('compact'); // '1', '0' or null (auto)
  const scale = Math.min(3, Math.max(0.5, parseFloat(params.get('scale')) || 1));

  const ROWS = '.dep-row, .journey, .departure, .boat';
  const LISTS = ['dep-list', 'journey-list', 'panel-body', 'boats-to', 'boats-from'];

  root.classList.toggle('kiosk', kiosk);
  root.style.setProperty('--display-scale', String(scale));

  function sizeClasses() {
    const w = window.innerWidth, h = window.innerHeight;
    let xs = h < 200 || w < 260;
    let sm = xs || h < 340 || w < 380;
    if (compact === '1') sm = true;
    if (compact === '0') sm = xs = false;
    root.classList.toggle('size-sm', sm && !kiosk);
    root.classList.toggle('size-xs', xs && !kiosk);
    root.classList.toggle('narrow', w < 480);
    root.classList.toggle('stacked', w < 480 && h >= 480);
    root.classList.toggle('fit', kiosk || sm);
  }

  // Show only whole rows: hide the first row that is cut off, and all after it.
  function fitRows() {
    for (const id of LISTS) {
      const list = document.getElementById(id);
      if (!list) continue;
      const rows = list.querySelectorAll(ROWS);
      rows.forEach(r => r.classList.remove('fit-hidden'));
      if (!root.classList.contains('fit')) continue;
      const bottom = list.getBoundingClientRect().bottom + 1;
      let cut = false;
      rows.forEach((r, i) => {
        // Always keep the first row, even when the card is tiny.
        if (!cut && i > 0 && r.getBoundingClientRect().bottom > bottom) cut = true;
        if (cut) r.classList.add('fit-hidden');
      });
    }
  }

  let queued = false;
  function refit() {
    if (queued) return;
    queued = true;
    requestAnimationFrame(() => { queued = false; sizeClasses(); fitRows(); });
  }

  sizeClasses();
  window.addEventListener('resize', refit);

  document.addEventListener('DOMContentLoaded', () => {
    // Pages re-render their lists on every refresh; fit again each time.
    const mo = new MutationObserver(refit);
    for (const id of LISTS) {
      const el = document.getElementById(id);
      if (el) mo.observe(el, { childList: true, subtree: true });
    }
    refit();
    if (kiosk) setupKiosk();
  });

  function setupKiosk() {
    // Hide the cursor after a few seconds without movement.
    let idle;
    const wake = () => {
      root.classList.remove('idle');
      clearTimeout(idle);
      idle = setTimeout(() => root.classList.add('idle'), 3000);
    };
    ['mousemove', 'touchstart', 'keydown'].forEach(ev => document.addEventListener(ev, wake, { passive: true }));
    wake();

    // Keep the screen on while the page is visible (where the browser allows it).
    let lock = null;
    async function keepAwake() {
      if (!('wakeLock' in navigator) || document.visibilityState !== 'visible' || lock) return;
      try {
        lock = await navigator.wakeLock.request('screen');
        lock.addEventListener('release', () => { lock = null; });
      } catch (_) { /* not allowed (e.g. plain http); the device's own setting applies */ }
    }
    document.addEventListener('visibilitychange', keepAwake);
    keepAwake();

    // Browsers only allow full screen after a tap, so the first tap does it.
    document.addEventListener('click', () => {
      keepAwake();
      const el = document.documentElement;
      if (!document.fullscreenElement && el.requestFullscreen) el.requestFullscreen().catch(() => {});
    });

    // "Add to Home screen" from this page opens the same view without browser bars.
    const favId = params.get('favId');
    if (favId) {
      const link = document.createElement('link');
      link.rel = 'manifest';
      link.href = `/v/${encodeURIComponent(favId)}/manifest.webmanifest` + (scale !== 1 ? `?scale=${scale}` : '');
      document.head.appendChild(link);
    }
  }

  window.SLDisplay = { refit, kiosk };
})();
