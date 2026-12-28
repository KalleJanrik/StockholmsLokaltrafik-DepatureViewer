// Saved views ("favourites"), stored as one JSON file in the data folder.
// Each view belongs to an owner: the SHA-256 of a personal key that the
// owner's browsers send. Lists and edits only see the caller's own views; the
// view links (/v/<id>) work for anyone who has the link.
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const TYPES = new Set(['map', 'journey', 'departures', 'boats']);
const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const MAX_VIEWS = 5000;      // whole server
const MAX_PER_OWNER = 100;   // one personal list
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
      if (k === 'id' || k === 'type' || k === 'owner' || !/^[A-Za-z][A-Za-z0-9]{0,39}$/.test(k)) continue;
      if (v === null || typeof v === 'number' || typeof v === 'boolean') out[k] = v;
      else if (typeof v === 'string') out[k] = v.slice(0, MAX_STRING);
      else if (Array.isArray(v)) out[k] = v.filter(x => typeof x === 'string').slice(0, 20).map(x => x.slice(0, MAX_STRING));
    }
    return out;
  }

  const own = (v, owner) => !!owner && v.owner === owner;
  // Never send the owner hash to a browser.
  const pub = v => { if (!v) return v; const { owner, ...rest } = v; return rest; };

  return {
    /** Views of one owner, newest first. */
    list(owner) { return load().filter(v => own(v, owner)).map(pub); },

    /** Any view by id, for the public view links. */
    get(id) { return load().find(v => v.id === id) || null; },

    /** Create or replace one of the owner's views. Returns { view, created }.
     *  An id that belongs to someone else is reported as "not found". */
    put(id, input, owner) {
      if (!owner) throw new Error('Owner required');
      const list = load();
      const view = sanitize(id, input);
      const i = list.findIndex(v => v.id === id);
      if (i >= 0 && !own(list[i], owner)) { const e = new Error('View not found'); e.status = 404; throw e; }
      const now = Date.now();
      view.owner = owner;
      if (i >= 0) {
        view.createdAt = list[i].createdAt ?? now;
        view.updatedAt = now;
        list[i] = view;
      } else {
        if (list.length >= MAX_VIEWS) throw new Error('Too many saved views on this server');
        if (list.filter(v => own(v, owner)).length >= MAX_PER_OWNER) throw new Error('Too many saved views');
        view.createdAt = typeof input.createdAt === 'number' ? input.createdAt : now;
        list.unshift(view);
      }
      persist();
      return { view: pub(view), created: i < 0 };
    },

    /** Delete one of the owner's views. False if missing or someone else's. */
    delete(id, owner) {
      const list = load();
      const i = list.findIndex(v => v.id === id && own(v, owner));
      if (i < 0) return false;
      list.splice(i, 1);
      persist();
      return true;
    },

    /** One-time move of views that used to live in a browser's localStorage.
     *  Views whose id already exists are left alone. Returns the number added. */
    import(items, owner) {
      if (!owner) throw new Error('Owner required');
      if (!Array.isArray(items)) throw new Error('Expected an array');
      const list = load();
      let mine = list.filter(v => own(v, owner)).length;
      let added = 0;
      for (const item of items.slice(0, MAX_PER_OWNER)) {
        const id = String(item?.id ?? '');
        if (!ID_RE.test(id) || list.some(v => v.id === id)) continue;
        if (mine >= MAX_PER_OWNER || list.length >= MAX_VIEWS) break;
        try {
          const view = sanitize(id, item);
          view.owner = owner;
          view.createdAt = typeof item.createdAt === 'number' ? item.createdAt : Date.now();
          list.push(view);
          added++; mine++;
        } catch (_) { /* skip invalid entries */ }
      }
      if (added) {
        list.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
        persist();
      }
      return added;
    },

    /** Give every view without an owner to this owner (migration from the
     *  shared list). Returns the number claimed. */
    claimUnowned(owner) {
      if (!owner) throw new Error('Owner required');
      let n = 0;
      for (const v of load()) if (!v.owner) { v.owner = owner; n++; }
      if (n) persist();
      return n;
    },
  };
}

// Personal keys are 20-128 URL-safe characters; views store only a hash.
const USER_KEY_RE = /^[A-Za-z0-9_-]{20,128}$/;
const ownerOf = key => crypto.createHash('sha256').update('sl-views:' + key).digest('hex');

module.exports = { createViewsStore, ownerOf, USER_KEY_RE };
