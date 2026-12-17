// @ts-check
const path = require('path');
const fs = require('fs');
const { defineConfig } = require('@playwright/test');

// Saved views go to a throwaway folder, never the real data/ folder.
const DATA_DIR = path.join(__dirname, 'test-results', 'ui-data');
fs.rmSync(DATA_DIR, { recursive: true, force: true });

module.exports = defineConfig({
  testDir: './tests/ui',
  timeout: 15000,
  retries: 0,
  workers: 1, // tests share one server and its saved views
  use: {
    baseURL: 'http://localhost:3001',
    headless: true,
  },
  // Start the server automatically before UI tests
  webServer: {
    command: 'node server.js',
    url: 'http://localhost:3001/api/health',
    reuseExistingServer: false,
    env: { PORT: '3001', DATA_DIR, TRAFIKLAB_STATIC_KEY: '', TRAFIKLAB_REALTIME_KEY: '' },
    timeout: 10000,
  },
});
