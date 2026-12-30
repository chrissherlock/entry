import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import { spawn } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { test as base, expect } from '@playwright/test';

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

async function waitForReady(url, child, logFile) {
  const deadline = Date.now() + 120_000;
  let lastError;
  while (Date.now() < deadline) {
    if (child.exitCode !== null || child.signalCode !== null) {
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

async function stopServer(child) {
  if (child.exitCode !== null || child.signalCode !== null) return;
  child.kill('SIGTERM');
  let timer;
  await Promise.race([
    new Promise((resolve) => child.once('exit', resolve)),
    new Promise((resolve) => {
      timer = setTimeout(() => {
        child.kill('SIGKILL');
        resolve();
      }, 10_000);
    }),
  ]);
  clearTimeout(timer);
}

const test = base.extend({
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

    try {
      await waitForReady(`${baseURL}/readyz`, child, logFile);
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
  baseURL: async ({ entryServer }, use) => {
    await use(entryServer.baseURL);
  },
});

export { test, expect };
