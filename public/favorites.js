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
  if (fav.type === 'boats') {
    const p = new URLSearchParams({ islandId: fav.islandId, piers: fav.piers || '' });
    if (fav.direction) p.set('direction', fav.direction);
    p.set('favId', fav.id);
    return (fav.show === 'map' ? '/boat-map.html?' : '/boats.html?') + p.toString();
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

    // View ids double as the secret in view links (/v/<id>), so make them
    // unguessable: 16 random characters, about 80 bits.
    function newId() {
      const chars = 'abcdefghijklmnopqrstuvwxyz0123456789';
      const bytes = crypto.getRandomValues(new Uint8Array(16));
      return Array.from(bytes, b => chars[b % 36]).join('');
    }

    // Personal key: identifies this browser's list on the server. Made on
    // first use and kept in this browser; enter it on another device to see
    // the same list there.
    const KEY_STORAGE = 'sl-user-key';
    const KEY_RE = /^[A-Za-z0-9_-]{20,128}$/;
    function makeKey() {
      const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789';
      const bytes = crypto.getRandomValues(new Uint8Array(24));
      return Array.from(bytes, b => chars[b % chars.length]).join('');
    }
    let userKey = '';
    try { userKey = localStorage.getItem(KEY_STORAGE) || ''; } catch (_) {}
    if (!KEY_RE.test(userKey)) {
      userKey = makeKey();
      try { localStorage.setItem(KEY_STORAGE, userKey); } catch (_) {}
    }

    async function api(method, url, body) {
      const headers = { 'X-User-Key': userKey };
      if (body) headers['Content-Type'] = 'application/json';
      const r = await fetch(url, {
        method,
        headers,
        body: body ? JSON.stringify(body) : undefined,
      });
      if (!r.ok) {
        let msg = `HTTP ${r.status}`;
        try { msg = (await r.json()).error || msg; } catch (_) {}
        const err = new Error(msg);
        err.status = r.status;
        throw err;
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

      /** This browser's personal key. */
      userKey() { return userKey; },

      /** Switches to another personal key (from another device) and loads its
       *  list. Throws on a malformed key. */
      async useKey(key) {
        key = String(key || '').trim();
        if (!KEY_RE.test(key)) throw new Error('Nyckeln ska vara minst 20 tecken: bokstäver, siffror, - eller _.');
        await window.Favs.flush().catch(() => {});
        const prev = userKey;
        userKey = key;
        try {
          cache = await api('GET', '/api/views');
        } catch (e) {
          userKey = prev;
          throw e;
        }
        try { localStorage.setItem(KEY_STORAGE, key); } catch (_) {}
        window.Favs.loadError = null;
        return cache.length;
      },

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
        if (fav.type === 'boats')      return `/boats-setup.html?favId=${fav.id}`;
        return '/hub.html';
      },

      /* -- Labels ----------------------------------------------------------- */
      typeLabel(type) {
        return { map: 'Live-karta', departures: 'Avgångstavla', journey: 'Resa A → B', boats: 'Båtar' }[type] || 'Vy';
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
        if (fav.type === 'boats') {
          const way = { to: 'till ', from: 'från ' }[fav.direction] || '';
          const what = fav.show === 'map' ? 'Båtkarta ' : 'Båtar ';
          return fav.islandName ? what + way + fav.islandName : what.trim();
        }
        return 'Vy';
      },
    };
  })();
}
