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
import { spawnSync } from 'node:child_process';
import { DEFAULT_DATA_DIR } from './models/catalog/catalog.js';
import { openOrMigrateCatalog } from './models/catalog/migrate-to-catalog.js';
import { createApp } from './app.js';
import { createGracefulShutdown, validateRuntimeConfig } from './runtime.js';
import { assertProductionSecretProvisioning } from '../packages/shared-config/index.js';
import { assertSupportedNodeRuntime } from './utils/node-runtime-contract.js';
import { createCatalogStorageTrustAuditor, ensureCatalogDataDirectory } from '../scripts/catalog-storage-trust.mjs';

assertSupportedNodeRuntime({ version: process.versions.node });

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
try {
  assertProductionSecretProvisioning({
    nodeEnv: runtimeCheck.config.nodeEnv,
    identitySecret: process.env.ENTRY_IDENTITY_SECRET,
    dispatchSecret: process.env.ENTRY_INTERNAL_DISPATCH_SECRET,
  });
} catch (error) {
  console.error('[config error] Unsafe production secret provisioning:', error.message);
  process.exit(1);
}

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
const catalog = await openOrMigrateCatalog(DATA_DIR, {
  traceConfig: runtimeCheck.config.tracing,
  storageTrustAuditor,
  requireStorageTrust: true,
});
const app = createApp(catalog, {
  nodeEnv: runtimeCheck.config.nodeEnv,
  disableRateLimit: runtimeCheck.config.disableRateLimit,
  disableAuthLockout: runtimeCheck.config.disableAuthLockout,
  catalogAdminHost: runtimeCheck.config.catalogAdminHost,
  tenantHost: runtimeCheck.config.tenantHost,
  trustProxy: runtimeCheck.config.trustProxy,
  traceConfig: runtimeCheck.config.tracing,
});

const onListen = () => {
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

process.on('SIGINT', () => {
  void shutdown('SIGINT');
});
process.on('SIGTERM', () => {
  void shutdown('SIGTERM');
});
