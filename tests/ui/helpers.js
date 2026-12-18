// @ts-check
const base = require('@playwright/test');

// Every test browser and API call uses this personal key, so they all see the
// same saved-view list. Contexts made with browser.newContext() don't get it,
// like a second device.
const TEST_KEY = 'ui-test-key-0123456789abcdef';

const test = base.test.extend({
  context: async ({ context }, use) => {
    await context.addInitScript(k => {
      if (!sessionStorage.getItem('sl-test-key-set')) {
        localStorage.setItem('sl-user-key', k);
        sessionStorage.setItem('sl-test-key-set', '1');
      }
    }, TEST_KEY);
    await use(context);
  },
  request: async ({ playwright, baseURL }, use) => {
    const r = await playwright.request.newContext({ baseURL, extraHTTPHeaders: { 'X-User-Key': TEST_KEY } });
    await use(r);
    await r.dispose();
  },
});

// Remove every saved view so each test starts from an empty hub.
async function clearViews(request) {
  const res = await request.get('/api/views');
  for (const v of await res.json()) await request.delete(`/api/views/${v.id}`);
}

module.exports = { test, expect: base.expect, clearViews, TEST_KEY };
