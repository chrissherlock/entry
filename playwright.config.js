import { defineConfig } from '@playwright/test';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const rootDir = path.dirname(fileURLToPath(import.meta.url));
const runId = `${process.pid}`;
const dataDir = path.join(rootDir, '.tmp', `playwright-data-${runId}`);
const artifactDir = path.join(rootDir, '.artifacts', 'playwright', runId);
const port = Number(process.env.ENTRY_E2E_PORT || 4173);
const baseURL = process.env.ENTRY_E2E_BASE_URL || `http://127.0.0.1:${port}`;

process.env.ENTRY_E2E_DATA_DIR = dataDir;
process.env.ENTRY_E2E_ARTIFACT_DIR = artifactDir;

export default defineConfig({
  testDir: './tests/browser',
  testMatch: '**/*.spec.js',
  fullyParallel: false,
  forbidOnly: Boolean(process.env.CI),
  retries: 0,
  workers: 1,
  timeout: 30_000,
  expect: { timeout: 5_000 },
  outputDir: 'test-results',
  reporter: [
    ['list'],
    ['html', { outputFolder: 'playwright-report', open: 'never' }],
  ],
  use: {
    baseURL,
    browserName: 'chromium',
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
