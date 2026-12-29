/**
 * Process entrypoint for the Entry bookkeeping server.
 *
 * Validates startup environment configuration, opens or migrates the SQLite
 * catalog at `DATA_DIR`, starts the HTTP listener, and binds `SIGINT`/`SIGTERM`
 * to graceful shutdown.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { performance, monitorEventLoopDelay } from 'node:perf_hooks';
import { spawnSync } from 'node:child_process';
import inspector from 'node:inspector';
import { DEFAULT_DATA_DIR } from './models/catalog/catalog.js';
import { openOrMigrateCatalog } from './models/catalog/migrate-to-catalog.js';
import { createApp } from './app.js';
import { createGracefulShutdown, validateRuntimeConfig } from './runtime.js';
import { assertSupportedNodeRuntime } from './utils/node-runtime-contract.js';
import { createCatalogStorageTrustAuditor, ensureCatalogDataDirectory } from '../scripts/catalog-storage-trust.mjs';

const startupProfile = process.env.ENTRY_E2E_PROFILE === '1';
const startupStartedAt = performance.now();
const startupPhases = [];
let startupPhaseStartedAt = startupStartedAt;
const eventLoopDelay = startupProfile ? monitorEventLoopDelay({ resolution: 10 }) : null;
eventLoopDelay?.enable();

function recordStartupPhase(name) {
  if (!startupProfile) return;
  const now = performance.now();
  startupPhases.push({
    phase: name,
    elapsedMs: Math.round(now - startupPhaseStartedAt),
    sinceStartMs: Math.round(now - startupStartedAt),
  });
  startupPhaseStartedAt = now;
}

assertSupportedNodeRuntime({ version: process.versions.node });
recordStartupPhase('runtime-contract');

// Enforce owner-only creation for Catalog data, SQLite files and attachments,
// even when the server is launched directly rather than through start-entry.sh.
process.umask(0o077);

const runtimeCheck = validateRuntimeConfig(process.env);
for (const warning of runtimeCheck.warnings) {
  console.warn(`[config warning] ${warning}`);
}
if (!runtimeCheck.ok) {
  console.error('[config error] Invalid startup configuration:', runtimeCheck.errors.join('; '));
  process.exit(1);
}
recordStartupPhase('runtime-configuration');

const PORT = runtimeCheck.config.port;
const HOST = runtimeCheck.config.host;
const DATA_DIR = process.env.DATA_DIR
  ? path.resolve(process.env.DATA_DIR)
  : DEFAULT_DATA_DIR;

// Establish the running service identity and verify Catalog storage trust
// before creating a missing DATA_DIR or opening/migrating the Catalog. Destructive
// lifecycle operations reuse this platform-aware auditor and fail closed if it
// cannot be established.
const serviceIdentity = os.userInfo();
let serviceGroup;
if (process.platform === 'linux') {
  const effectiveUid = process.geteuid();
  const effectiveGid = process.getegid();
  if (effectiveUid !== serviceIdentity.uid) {
    throw new Error('Entry real and effective user identities differ; refusing Catalog startup.');
  }
  const groupResult = spawnSync('getent', ['group', String(effectiveGid)], { encoding: 'utf8' });
  const groupFields = String(groupResult.stdout || '').trim().split(':');
  if (groupResult.status !== 0 || groupFields.length < 4
    || !/^\d+$/.test(groupFields[2] || '')
    || Number(groupFields[2]) !== effectiveGid
    || !groupFields[0]) {
    throw new Error('Cannot resolve the Entry service primary group; refusing Catalog startup.');
  }
  serviceGroup = groupFields[0];
}
ensureCatalogDataDirectory({
  dataDir: DATA_DIR,
  platform: process.platform,
  serviceUser: serviceIdentity.username,
  serviceGroup,
  uid: typeof process.geteuid === 'function' ? process.geteuid() : serviceIdentity.uid,
  username: serviceIdentity.username,
});
const storageTrustAuditor = createCatalogStorageTrustAuditor({
  dataDir: DATA_DIR,
  platform: process.platform,
  serviceUser: serviceIdentity.username,
  serviceGroup,
  uid: typeof process.geteuid === 'function' ? process.geteuid() : serviceIdentity.uid,
  username: serviceIdentity.username,
});
recordStartupPhase('catalog-storage-trust');
const catalog = await openOrMigrateCatalog(DATA_DIR, {
  traceConfig: runtimeCheck.config.tracing,
  storageTrustAuditor,
  requireStorageTrust: true,
});
recordStartupPhase('catalog-open-and-migrations');
const app = createApp(catalog, {
  nodeEnv: runtimeCheck.config.nodeEnv,
  disableRateLimit: runtimeCheck.config.disableRateLimit,
  disableAuthLockout: runtimeCheck.config.disableAuthLockout,
  trustProxy: runtimeCheck.config.trustProxy,
  traceConfig: runtimeCheck.config.tracing,
});

recordStartupPhase('application-composition');

const onListen = () => {
  recordStartupPhase('http-listen');
  if (startupProfile) {
    console.log('[e2e-profile] server startup', JSON.stringify({
      totalMs: Math.round(performance.now() - startupStartedAt),
      phases: startupPhases,
    }));
  }
  const displayHost = HOST && HOST !== '0.0.0.0' && HOST !== '::' ? HOST : 'localhost';
  const sysCount = catalog.listSystems({ includeArchived: true }).length;
  const effectivePort = server.address()?.port ?? PORT;
  console.log(`Entry bookkeeping server running at http://${displayHost}:${effectivePort}`);
  console.log(`Catalog database: ${catalog.catalogDbPath} (${sysCount} bookkeeping system${sysCount === 1 ? '' : 's'})`);
  console.log(`System databases folder: ${catalog.systemsDir}`);
  if (typeof catalog.isSetupRequired === 'function' && catalog.isSetupRequired()) {
    const tokenFile = catalog.getSetupTokenFilePath?.() || path.join(DATA_DIR, '.first-run-setup-token');
    console.log('');
    console.log('=== FIRST-RUN ADMINISTRATOR SETUP REQUIRED ===');
    console.log(`Open http://${displayHost}:${effectivePort} to create your initial named Administrator account.`);
    console.log(`One-time setup token file (0600): ${tokenFile}`);
    console.log('The token file is deleted automatically as soon as first-run setup completes.');
    console.log('==============================================');
  }
};

let cpuProfileSession = null;
if (startupProfile) {
  // Use the Inspector API so the profile is explicitly stopped and written
  // before graceful shutdown, rather than relying on process-exit hooks.
  cpuProfileSession = new inspector.Session();
  cpuProfileSession.connect();
  await new Promise((resolve, reject) => {
    cpuProfileSession.post('Profiler.enable', (error) => (error ? reject(error) : resolve()));
  });
  await new Promise((resolve, reject) => {
    cpuProfileSession.post('Profiler.start', (error) => (error ? reject(error) : resolve()));
  });
}

const server = HOST ? app.listen(PORT, HOST, onListen) : app.listen(PORT, onListen);

const shutdown = createGracefulShutdown({
  server,
  catalog,
  app,
  timeoutMs: 10_000,
  onExit(code) {
    process.exit(code);
  },
});

let shutdownStarted = false;
async function stopProfileAndShutdown(signal) {
  if (shutdownStarted) return;
  shutdownStarted = true;

  if (startupProfile) {
    console.log('[e2e-profile] shutdown signal', signal);
    try {
      const { profile } = await new Promise((resolve, reject) => {
        cpuProfileSession.post('Profiler.stop', (error, result) => (
          error ? reject(error) : resolve(result)
        ));
      });
      const profileDir = path.join(process.env.ENTRY_E2E_ARTIFACT_DIR, 'cpu-profile');
      fs.mkdirSync(profileDir, { recursive: true });
      const profilePath = path.join(profileDir, `entry-server-${process.pid}.cpuprofile`);
      fs.writeFileSync(profilePath, JSON.stringify(profile));
      console.log('[e2e-profile] CPU profile saved', profilePath);
    } catch (error) {
      console.error('[e2e-profile] CPU profile flush failed', error?.stack || error);
    }

    eventLoopDelay?.disable();
    console.log('[e2e-profile] server event loop', JSON.stringify({
      meanMs: Number((eventLoopDelay.mean / 1e6).toFixed(2)),
      p95Ms: Number((eventLoopDelay.percentile(95) / 1e6).toFixed(2)),
      p99Ms: Number((eventLoopDelay.percentile(99) / 1e6).toFixed(2)),
      maxMs: Number((eventLoopDelay.max / 1e6).toFixed(2)),
    }));
    cpuProfileSession.disconnect();
  }

  const shutdownPromise = shutdown(signal);
  if (startupProfile) server.closeAllConnections?.();
  await shutdownPromise;
}

process.on('SIGINT', () => {
  void stopProfileAndShutdown('SIGINT');
});
process.on('SIGTERM', () => {
  void stopProfileAndShutdown('SIGTERM');
});
