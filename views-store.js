// Saved views ("favourites"), stored as one JSON file in the data folder so
// every browser and Home Assistant dashboard sees the same list.
const fs = require('fs');
const path = require('path');

const TYPES = new Set(['map', 'journey', 'departures']);
const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const MAX_VIEWS = 500;
const MAX_STRING = 200;

function createViewsStore(dataDir) {
  const file = path.join(dataDir, 'views.json');
  let views = null; // lazy-loaded array, newest first

  function load() {
    if (views) return views;
    try {
      const data = JSON.parse(fs.readFileSync(file, 'utf8'));
      views = Array.isArray(data.views) ? data.views : [];
    } catch (e) {
      if (e.code !== 'ENOENT') console.warn('[views] Could not read views.json:', e.message);
      views = [];
    }
    return views;
  }

  function persist() {
    fs.mkdirSync(dataDir, { recursive: true });
    const tmp = file + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify({ version: 1, views }, null, 2));
    fs.renameSync(tmp, file); // atomic replace, no half-written file on crash
  }

  // Keep only known, plain fields so the file can't grow unbounded or hold junk.
  function sanitize(id, input) {
    if (!ID_RE.test(id)) throw new Error('Invalid view id');
    if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('View must be an object');
    if (!TYPES.has(input.type)) throw new Error('Unknown view type');
    const out = { id, type: input.type };
    for (const [k, v] of Object.entries(input)) {
      if (k === 'id' || k === 'type' || !/^[A-Za-z][A-Za-z0-9]{0,39}$/.test(k)) continue;
      if (v === null || typeof v === 'number' || typeof v === 'boolean') out[k] = v;
      else if (typeof v === 'string') out[k] = v.slice(0, MAX_STRING);
      else if (Array.isArray(v)) out[k] = v.filter(x => typeof x === 'string').slice(0, 20).map(x => x.slice(0, MAX_STRING));
    }
    return out;
  }

  return {
    list() { return load(); },

    get(id) { return load().find(v => v.id === id) || null; },

    // Create or replace a view. Returns { view, created }.
    put(id, input) {
      const list = load();
      const view = sanitize(id, input);
      const i = list.findIndex(v => v.id === id);
      const now = Date.now();
      if (i >= 0) {
        view.createdAt = list[i].createdAt ?? now;
        view.updatedAt = now;
        list[i] = view;
      } else {
        if (list.length >= MAX_VIEWS) throw new Error('Too many saved views');
        view.createdAt = typeof input.createdAt === 'number' ? input.createdAt : now;
        list.unshift(view);
      }
      persist();
      return { view, created: i < 0 };
    },

    delete(id) {
      const list = load();
      const i = list.findIndex(v => v.id === id);
      if (i < 0) return false;
      list.splice(i, 1);
      persist();
      return true;
    },

    // One-time move of views that used to live in a browser's localStorage.
    // Views whose id already exists are left alone. Returns the number added.
    import(items) {
      if (!Array.isArray(items)) throw new Error('Expected an array');
      const list = load();
      let added = 0;
      for (const item of items.slice(0, MAX_VIEWS)) {
        const id = String(item?.id ?? '');
        if (!ID_RE.test(id) || list.some(v => v.id === id)) continue;
        try {
          const view = sanitize(id, item);
          view.createdAt = typeof item.createdAt === 'number' ? item.createdAt : Date.now();
          list.push(view);
          added++;
        } catch (_) { /* skip invalid entries */ }
      }
      if (added) {
        list.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
        persist();
      }
      return added;
    },
  };
}

module.exports = { createViewsStore };
