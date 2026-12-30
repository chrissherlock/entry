import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import { spawn } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { test as base, expect } from '@playwright/test';
import { provisionEntryEnvironment } from './entry-environment.js';

async function reservePort() {
  const server = net.createServer();
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const { port } = server.address();
  await new Promise((resolve, reject) => server.close((error) => (
    error ? reject(error) : resolve()
  )));
  return port;
}

async function waitForReady(url, child, logFile, getSpawnError) {
  const deadline = Date.now() + 120_000;
  let lastError;
  while (Date.now() < deadline) {
    if (getSpawnError() || child.exitCode !== null || child.signalCode !== null) {
      let log = '';
      try {
        log = fs.readFileSync(logFile, 'utf8').slice(-12_000);
      } catch {}
      throw new Error(`Isolated Entry server exited before readiness (code=${child.exitCode}, signal=${child.signalCode}).\n${log}`);
    }
    try {
      const response = await fetch(url);
      if (response.ok) {
        const body = await response.json();
        if (body?.ok === true && body?.status === 'ready') return;
      }
    } catch (error) {
      lastError = error;
    }
    await delay(100);
  }
  let log = '';
  try {
    log = fs.readFileSync(logFile, 'utf8').slice(-12_000);
  } catch {}
  throw new Error(`Timed out waiting for isolated Entry server at ${url}: ${lastError?.message || 'readiness endpoint did not become ready'}.\n${log}`);
}

function signalServerProcessGroup(child, signal) {
  if (process.platform !== 'win32' && child.pid) {
    try {
      process.kill(-child.pid, signal);
      return;
    } catch (error) {
      if (error.code !== 'ESRCH') throw error;
    }
  }
  if (child.exitCode === null && child.signalCode === null) child.kill(signal);
}

async function stopServer(child) {
  if (child.exitCode !== null || child.signalCode !== null) return;
  const exited = new Promise((resolve) => child.once('exit', resolve));
  signalServerProcessGroup(child, 'SIGTERM');
  const stoppedGracefully = await Promise.race([
    exited.then(() => true),
    delay(10_000).then(() => false),
  ]);
  if (!stoppedGracefully) {
    signalServerProcessGroup(child, 'SIGKILL');
    await Promise.race([exited, delay(2_000)]);
  }
}

const test = base.extend({
  context: async ({ context }, use, testInfo) => {
    const acquiredAt = performance.now();
    console.log(`[e2e-timing] browser context acquired: ${testInfo.title}`);
    await use(context);
    console.log('[e2e-timing] browser context released', JSON.stringify({
      title: testInfo.title,
      contextLifetimeMs: Math.round(performance.now() - acquiredAt),
      pageCount: context.pages().length,
    }));
  },
  page: async ({ page }, use, testInfo) => {
    const acquiredAt = performance.now();
    console.log(`[e2e-timing] page fixture acquired: ${testInfo.title}`);
    await use(page);
    console.log('[e2e-timing] page fixture released', JSON.stringify({
      title: testInfo.title,
      fixtureLifetimeMs: Math.round(performance.now() - acquiredAt),
      pageCount: page.context().pages().length,
    }));
  },
  entryServer: [async ({}, use, workerInfo) => {
    const rootDir = process.cwd();
    const runId = process.env.ENTRY_E2E_RUN_ID || String(process.pid);
    const workerId = workerInfo.workerIndex;
    const dataDir = path.join(rootDir, '.tmp', `playwright-data-${runId}-worker-${workerId}`);
    const artifactDir = path.join(rootDir, '.artifacts', 'playwright', runId, `worker-${workerId}`);
    const logFile = path.join(artifactDir, 'entry-server.log');
    const port = await reservePort();
    const baseURL = `http://127.0.0.1:${port}`;

    fs.mkdirSync(artifactDir, { recursive: true, mode: 0o700 });
    const logFd = fs.openSync(logFile, 'a');
    const child = spawn('bash', ['scripts/playwright-server.sh'], {
      cwd: rootDir,
      detached: process.platform !== 'win32',
      env: {
        ...process.env,
        NODE_ENV: 'test',
        HOST: '127.0.0.1',
        PORT: String(port),
        DATA_DIR: dataDir,
        ENTRY_E2E_DATA_DIR: dataDir,
        ENTRY_E2E_ARTIFACT_DIR: artifactDir,
      },
      stdio: ['ignore', logFd, logFd],
    });
    fs.closeSync(logFd);
    let spawnError;
    child.once('error', (error) => { spawnError = error; });

    try {
      await waitForReady(`${baseURL}/readyz`, child, logFile, () => spawnError);
      console.log('[e2e-timing] isolated Entry worker ready', JSON.stringify({
        workerIndex: workerId,
        port,
        dataDir,
      }));
      await use({ baseURL, dataDir, artifactDir, port });
    } finally {
      const shutdownStartedAt = performance.now();
      await stopServer(child);
      fs.rmSync(dataDir, { recursive: true, force: true });
      console.log('[e2e-timing] isolated Entry worker stopped', JSON.stringify({
        workerIndex: workerId,
        shutdownMs: Math.round(performance.now() - shutdownStartedAt),
      }));
    }
  }, { scope: 'worker' }],
  entryEnvironment: [async ({ entryServer }, use) => {
    const startedAt = performance.now();
    const environment = await provisionEntryEnvironment({
      baseURL: entryServer.baseURL,
      dataDir: entryServer.dataDir,
    });
    console.log('[e2e-timing] entryEnvironment fixture ready', JSON.stringify({
      elapsedMs: Math.round(performance.now() - startedAt),
      systemSlug: environment.system.slug,
    }));
    await use(environment);
  }, { scope: 'worker' }],
  baseURL: async ({ entryServer }, use) => {
    await use(entryServer.baseURL);
  },
});

export { test, expect };
