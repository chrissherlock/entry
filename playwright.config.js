import { defineConfig } from '@playwright/test';
const runId = process.env.ENTRY_E2E_RUN_ID || `${process.pid}`;
// Playwright evaluates configuration in more than one process. Pin the run ID
// once so each worker can derive a unique disposable directory.
process.env.ENTRY_E2E_RUN_ID = runId;
const dataDir = path.join(rootDir, '.tmp', `playwright-data-${runId}`);
const artifactDir = path.join(rootDir, '.artifacts', 'playwright', runId);
const port = Number(process.env.ENTRY_E2E_PORT || 4173);
if (!Number.isInteger(port) || port < 1 || port > 65535) {
  throw new Error(`ENTRY_E2E_PORT must be an integer from 1 to 65535 (received "${process.env.ENTRY_E2E_PORT}").`);
}
const baseURL = `http://127.0.0.1:${port}`;
process.env.ENTRY_E2E_DATA_DIR = dataDir;
process.env.ENTRY_E2E_ARTIFACT_DIR = artifactDir;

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
  reporter: [
    ['list'],
    ['html', { outputFolder: 'playwright-report', open: 'never' }],
  ],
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
