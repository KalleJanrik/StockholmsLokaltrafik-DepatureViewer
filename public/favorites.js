/**
 * SL Viewer — shared favorites library
 * All pages include this via <script src="/favorites.js">
 */

const SL_FAV_KEY = 'sl-favorites';

window.Favs = {
  /* ── CRUD ─────────────────────────────────────────────────────────────── */
  getAll() {
    try { return JSON.parse(localStorage.getItem(SL_FAV_KEY) || '[]'); }
    catch(_) { return []; }
  },

  _save(favs) {
    localStorage.setItem(SL_FAV_KEY, JSON.stringify(favs));
  },

  get(id) {
    return this.getAll().find(f => f.id === id) || null;
  },

  add(fav) {
    const favs = this.getAll();
    fav.id        = String(Date.now());
    fav.createdAt = Date.now();
    favs.unshift(fav);   // newest first
    this._save(favs);
    return fav.id;
  },

  update(id, updates) {
    const favs = this.getAll();
    const i = favs.findIndex(f => f.id === id);
    if (i >= 0) {
      Object.assign(favs[i], updates, { updatedAt: Date.now() });
      this._save(favs);
      return true;
    }
    return false;
  },

  delete(id) {
    this._save(this.getAll().filter(f => f.id !== id));
  },

  /* ── URL builders ─────────────────────────────────────────────────────── */
  viewUrl(fav) {
    if (fav.type === 'map') {
      const p = new URLSearchParams({ siteId: fav.siteId });
      if (fav.line)            p.set('line',          fav.line);
      if (fav.directionCode != null) p.set('directionCode', String(fav.directionCode));
      p.set('favId', fav.id);
      return '/?' + p.toString();
    }
    if (fav.type === 'journey') {
      return `/journey.html?fromSiteId=${fav.fromId}&toSiteId=${fav.toId}&favId=${fav.id}`;
    }
    return '/hub.html';
  },

  editUrl(fav) {
    return fav.type === 'map'
      ? `/setup.html?favId=${fav.id}`
      : `/journey-setup.html?favId=${fav.id}`;
  },

  /* ── Default name generators ──────────────────────────────────────────── */
  defaultName(fav) {
    if (fav.type === 'map') {
      return fav.stopName
        ? (fav.line ? `${fav.stopName} · ${fav.line}` : fav.stopName)
        : 'Avgångstavla';
    }
    if (fav.type === 'journey') {
      return (fav.fromName && fav.toName)
        ? `${fav.fromName} → ${fav.toName}`
        : 'Resa';
    }
    return 'Vy';
  },
};
