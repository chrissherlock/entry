import { defineConfig } from '@playwright/test';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const rootDir = path.dirname(fileURLToPath(import.meta.url));
const runId = process.env.ENTRY_E2E_RUN_ID || `${process.pid}`;
// Playwright evaluates configuration in more than one process. Pin the run ID
// once so server, workers and teardown refer to the same disposable directory.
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
  // Keep tests within each spec file strictly sequential (entry-fixtures.spec.js
  // builds stateful ERP workflows on its worker-scoped fixture), while allowing
  // the two independent spec files (entry-fixtures.spec.js and read-only
  // entry-smoke.spec.js) to execute concurrently across 2 workers.
  fullyParallel: false,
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
    baseURL,
    entryDataDir: dataDir,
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
  webServer: {
    command: 'bash scripts/playwright-server.sh',
    url: `${baseURL}/readyz`,
    timeout: 120_000,
    // Playwright otherwise force-kills the process group with SIGKILL, which
    // bypasses Entry's graceful shutdown and prevents CPU/event-loop profile
    // artifacts from being flushed. Allow the server to stop cleanly.
    gracefulShutdown: { signal: 'SIGTERM', timeout: 5_000 },
    reuseExistingServer: false,
    stdout: 'pipe',
    stderr: 'pipe',
    env: {
      ...process.env,
      NODE_ENV: 'test',
      HOST: '127.0.0.1',
      PORT: String(port),
      DATA_DIR: dataDir,
      ENTRY_E2E_ARTIFACT_DIR: artifactDir,
    },
  },
  globalTeardown: './tests/browser/global-teardown.js',
});
