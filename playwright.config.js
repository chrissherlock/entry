import { defineConfig } from '@playwright/test';
const requestedRunId = process.env.ENTRY_E2E_RUN_ID || `${process.pid}`;
const runId = requestedRunId.replace(/[^A-Za-z0-9_-]/g, '_');
// Playwright evaluates configuration in more than one process. Pin the run ID
// once so each worker can derive a unique disposable directory.
process.env.ENTRY_E2E_RUN_ID = runId;
export default defineConfig({
  testDir: './tests/browser',
  testMatch: '**/*.spec.js',
  // Each worker owns a separate Entry server and disposable database, so tests
  // can be scheduled independently without sharing mutable ERP state.
  fullyParallel: true,
  forbidOnly: Boolean(process.env.CI),
  retries: 0,
  workers: 2,
  timeout: 30_000,
  expect: { timeout: 5_000 },
  outputDir: 'test-results',
  // CI shards emit mergeable blob reports; local runs retain the list and HTML reporters.
  reporter: process.env.CI
    ? [['blob', { outputDir: 'blob-report' }]]
    : [['list'], ['html', { outputFolder: 'playwright-report', open: 'never' }]],
  use: {
    browserName: 'chromium',
    // In CI, run Playwright's pinned chromium-headless-shell (cached alongside
    // ffmpeg and restored into warm page cache, avoiding cold AWS EBS stalls
    // on the 296 MB desktop Chrome binary). Locally, default to Google Chrome
    // unless ENTRY_E2E_CHANNEL overrides it (use 'none' for bundled Chromium).
    ...(process.env.ENTRY_E2E_CHANNEL
      ? (process.env.ENTRY_E2E_CHANNEL === 'none' ? {} : { channel: process.env.ENTRY_E2E_CHANNEL })
      : (process.env.CI ? {} : { channel: 'chrome' })),
    contextOptions: {
      reducedMotion: 'reduce',
    },
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    video: 'retain-on-failure',
    actionTimeout: 10_000,
    navigationTimeout: 15_000,
  },
});
