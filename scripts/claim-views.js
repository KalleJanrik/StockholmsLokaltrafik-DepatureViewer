#!/usr/bin/env node
// Moves saved views that have no owner (from before personal lists) to one
// personal key, and prints that key. Enter it in the hub under "Din nyckel"
// on each device that should see those views.
//
// Run it while the app is stopped, or the app overwrites the change:
//
//   docker compose stop
//   docker compose run --rm sl-departures node scripts/claim-views.js [key]
//   docker compose up -d
//
// Without [key] a new random key is made.
const crypto = require('crypto');
const path = require('path');
const { createViewsStore, ownerOf, USER_KEY_RE } = require('../views-store');

const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, '..', 'data');
const key = process.argv[2] || crypto.randomBytes(18).toString('base64url');
if (!USER_KEY_RE.test(key)) {
  console.error('A key is 20 to 128 letters, digits, - or _.');
  process.exit(1);
}
const n = createViewsStore(DATA_DIR).claimUnowned(ownerOf(key));
console.log(`Moved ${n} view(s) to the key below.`);
console.log(key);
