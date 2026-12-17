/**
 * SL Viewer -- saved views ("favourites"), shared by all pages.
 *
 * Views are stored on the server (/api/views → data/views.json), so every
 * browser and Home Assistant dashboard sees the same list. Pages must wait for
 * `await Favs.ready` before reading, and `await Favs.flush()` before leaving
 * the page after a change. Views from the old browser-only storage are moved
 * to the server automatically the first time a page loads.
 *
 * Also loaded by server.js (Node) for viewPath(), so keep the top part free of
 * browser globals.
 */

/* -- URL of the page that shows a view (shared with the server) ---------- */
function slViewPath(fav) {
  if (fav.type === 'map') {
    const p = new URLSearchParams({ siteId: fav.siteId });
    const lineStr = fav.line || (Array.isArray(fav.lines) ? fav.lines.join(',') : null);
    if (lineStr) p.set('line', lineStr);
    if (fav.directionCode != null) p.set('directionCode', String(fav.directionCode));
    p.set('favId', fav.id);
    return '/?' + p.toString();
  }
  if (fav.type === 'journey') {
    const p = new URLSearchParams({ fromSiteId: fav.fromId, toSiteId: fav.toId, favId: fav.id });
    return '/journey.html?' + p.toString();
  }
  if (fav.type === 'departures') {
    const p = new URLSearchParams({ siteId: fav.siteId });
    if (fav.line) p.set('line', fav.line);
    if (fav.directionCode != null) p.set('directionCode', String(fav.directionCode));
    p.set('favId', fav.id);
    return '/departures.html?' + p.toString();
  }
  return '/hub.html';
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = { viewPath: slViewPath };
} else {
  (function () {
    const LEGACY_KEY = 'sl-favorites';
    let cache = [];
    const inflight = new Set();

    function newId() {
      return Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
    }

    async function api(method, url, body) {
      const r = await fetch(url, {
        method,
        headers: body ? { 'Content-Type': 'application/json' } : undefined,
        body: body ? JSON.stringify(body) : undefined,
      });
      if (!r.ok) {
        let msg = `HTTP ${r.status}`;
        try { msg = (await r.json()).error || msg; } catch (_) {}
        throw new Error(msg);
      }
      return r.status === 204 ? null : r.json();
    }

    function track(promise) {
      inflight.add(promise);
      promise.catch(() => {}).finally(() => inflight.delete(promise));
      return promise;
    }

    async function moveLegacyViews() {
      let legacy;
      try { legacy = JSON.parse(localStorage.getItem(LEGACY_KEY) || '[]'); } catch (_) { return; }
      if (!Array.isArray(legacy) || legacy.length === 0) return;
      await api('POST', '/api/views/import', legacy);
      // Keep a backup copy for safety, but stop using it.
      localStorage.setItem(LEGACY_KEY + '-backup', JSON.stringify(legacy));
      localStorage.removeItem(LEGACY_KEY);
    }

    async function init() {
      try { await moveLegacyViews(); } catch (e) { console.warn('[views] Could not move browser views:', e.message); }
      cache = await api('GET', '/api/views');
    }

    window.Favs = {
      /** Resolves once views are loaded from the server. */
      ready: init().catch(e => {
        console.error('[views] Could not load saved views:', e.message);
        window.Favs.loadError = e.message;
      }),

      /** Resolves when all changes are saved; rejects if one failed. */
      async flush() {
        await Promise.all([...inflight]);
      },

      getAll() { return cache.slice(); },

      get(id) { return cache.find(f => f.id === id) || null; },

      add(fav) {
        const view = Object.assign({}, fav, { id: newId(), createdAt: Date.now() });
        cache.unshift(view);
        track(api('PUT', `/api/views/${view.id}`, view));
        return view.id;
      },

      update(id, updates) {
        const i = cache.findIndex(f => f.id === id);
        if (i < 0) return false;
        cache[i] = Object.assign({}, cache[i], updates, { id, updatedAt: Date.now() });
        track(api('PUT', `/api/views/${id}`, cache[i]));
        return true;
      },

      delete(id) {
        cache = cache.filter(f => f.id !== id);
        track(api('DELETE', `/api/views/${id}`));
      },

      /* -- URLs ------------------------------------------------------------- */
      viewUrl: slViewPath,

      /** Short, stable link for dashboards. Keeps working after the view is edited. */
      shareUrl(fav) { return `${location.origin}/v/${fav.id}`; },

      editUrl(fav) {
        if (fav.type === 'map')        return `/setup.html?favId=${fav.id}`;
        if (fav.type === 'journey')    return `/journey-setup.html?favId=${fav.id}`;
        if (fav.type === 'departures') return `/departures-setup.html?favId=${fav.id}`;
        return '/hub.html';
      },

      /* -- Labels ----------------------------------------------------------- */
      typeLabel(type) {
        return { map: 'Live-karta', departures: 'Avgångstavla', journey: 'Resa A → B' }[type] || 'Vy';
      },

      defaultName(fav) {
        if (fav.type === 'map') {
          const lineDisplay = Array.isArray(fav.lines) ? fav.lines.join(', ') : fav.line;
          return fav.stopName ? (lineDisplay ? `${fav.stopName} · ${lineDisplay}` : fav.stopName) : 'Live-karta';
        }
        if (fav.type === 'journey') {
          return (fav.fromName && fav.toName) ? fav.fromName + ' → ' + fav.toName : 'Resa';
        }
        if (fav.type === 'departures') {
          return fav.stopName ? (fav.line ? fav.stopName + ' · ' + fav.line : fav.stopName) : 'Avgångstavla';
        }
        return 'Vy';
      },
    };
  })();
}
