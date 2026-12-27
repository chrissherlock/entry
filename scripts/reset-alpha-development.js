#!/usr/bin/env node
/**
 * Destructive reset for a local Entry alpha development installation.
 * The shell wrapper stops the server before invoking this script.
 */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { DEFAULT_DATA_DIR, createCatalog } from '../src/models/catalog/catalog.js';
import { applyCatalogErpIdentityMigrationV1 } from '../src/models/catalog/erp-identity-migration.js';
import { createEntryCoreService, openCoreDatabase } from '../src/models/core/index.js';

const args = new Set(process.argv.slice(2));
const includeProd = args.has('--include-prod');
const assumeYes = args.has('--yes');
const nodeEnv = String(process.env.NODE_ENV || '').trim().toLowerCase();
const releaseChannel = String(process.env.ENTRY_RELEASE_CHANNEL || '').trim().toLowerCase();
const destructiveEnabled = process.env.ENTRY_ALLOW_DESTRUCTIVE_RESET === '1';

function refuse(message) {
  console.error(`[dev-reset] REFUSED: ${message}`);
  process.exit(1);
}

if (releaseChannel !== 'alpha') refuse('ENTRY_RELEASE_CHANNEL must be exactly "alpha".');
if (nodeEnv !== 'development') refuse('NODE_ENV must be exactly "development".');
if (!destructiveEnabled) refuse('Set ENTRY_ALLOW_DESTRUCTIVE_RESET=1 explicitly.');
if ([...args].some((arg) => !['--include-prod', '--yes'].includes(arg))) {
  refuse('Unknown option. Supported options: --include-prod, --yes.');
}

const dataDir = path.resolve(process.env.DATA_DIR || DEFAULT_DATA_DIR);
const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const allowedDefault = path.resolve(DEFAULT_DATA_DIR);
const explicitlyAllowed = process.env.ENTRY_DEV_RESET_DATA_DIR
  ? path.resolve(process.env.ENTRY_DEV_RESET_DATA_DIR)
  : null;
if (dataDir !== allowedDefault && dataDir !== explicitlyAllowed) {
  refuse(`DATA_DIR (${dataDir}) is not the default data directory. To allow a custom local path, set ENTRY_DEV_RESET_DATA_DIR to that exact path.`);
}
if (
  dataDir === path.parse(dataDir).root ||
  dataDir === path.resolve(process.cwd()) ||
  dataDir === repoRoot ||
  dataDir === os.homedir() ||
  repoRoot.startsWith(dataDir + path.sep)
) {
  refuse('Refusing to reset a filesystem root, home directory, repository root, current working directory, or a parent containing the repository.');
}
if (fs.existsSync(dataDir) && fs.lstatSync(dataDir).isSymbolicLink()) {
  refuse('DATA_DIR must not be a symbolic link.');
}

let productionSystems = [];
const catalogPath = path.join(dataDir, 'catalog.db');
if (fs.existsSync(catalogPath)) {
  let catalogDb;
  try {
    catalogDb = new DatabaseSync(catalogPath, { readOnly: true });
    const cols = catalogDb.prepare('PRAGMA table_info(systems)').all().map((row) => row.name);
    if (cols.includes('environment')) {
      productionSystems = catalogDb.prepare(
        "SELECT name, slug FROM systems WHERE lower(environment) = 'prod' ORDER BY name"
      ).all();
    }
  } catch (error) {
    refuse(`Could not safely inspect catalog.db: ${error.message}`);
  } finally {
    try { catalogDb?.close(); } catch {}
  }
}

if (productionSystems.length && !includeProd) {
  refuse(`Found ${productionSystems.length} PROD-stage system(s). Re-run with --include-prod to explicitly include them.`);
}
if (!includeProd) {
  refuse('A whole-installation reset requires the explicit --include-prod option, even when no PROD systems were found.');
}

console.log(`[dev-reset] Data directory: ${dataDir}`);
console.log(`[dev-reset] This will permanently remove the Catalog, all systems (including ${productionSystems.length} PROD-stage systems), module databases, attachments, and trace data.`);
if (!assumeYes) {
  if (!process.stdin.isTTY) refuse('Non-interactive reset requires --yes.');
  const readline = await import('node:readline/promises');
  const terminal = readline.createInterface({ input: process.stdin, output: process.stdout });
  const answer = await terminal.question('Type RESET-ALPHA-DATABASES to continue: ');
  terminal.close();
  if (answer !== 'RESET-ALPHA-DATABASES') refuse('Confirmation did not match.');
}

fs.rmSync(dataDir, { recursive: true, force: true });
fs.mkdirSync(dataDir, { recursive: true });

const catalog = createCatalog(dataDir);
const coreDb = openCoreDatabase(path.join(dataDir, 'core.db'));
const coreService = createEntryCoreService(coreDb);
catalog.setCoreCurrencyProvisioner(coreService);
try {
  // The destructive reset has just created a new empty Catalog; initialise its
  // identity registry before the default DEV system is registered.
  applyCatalogErpIdentityMigrationV1(catalog.catalogDb);
  const system = catalog.createSystem({
    name: 'Development',
    currency: 'AUD',
    accountingMethod: 'accrual',
    environment: 'dev',
    description: 'Blank default system created by the alpha development reset.',
  }, 'dev-reset');
  catalog.setDefaultSystem(system.id, 'dev-reset');
  console.log('[dev-reset] Created blank DEV system: Development');
  console.log(`[dev-reset] Default system ID: ${system.id}`);
  console.log(`[dev-reset] Catalog setup token: ${catalog.getSetupTokenFilePath?.() || path.join(dataDir, '.first-run-setup-token')}`);
} finally {
  try {
    await catalog.closeAll();
  } finally {
    coreDb.close();
  }
}
console.log('[dev-reset] Complete. Start Entry normally and complete first-run administrator setup.');
