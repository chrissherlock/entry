#!/usr/bin/env node

import path from 'node:path';
import { createCatalog } from '../src/models/catalog/catalog.js';
import { runCatalogErpIdentityMigrationCommand } from './migrate-catalog-erp-identities.mjs';

const [requestedDataDir, requestedBackupPath] = process.argv.slice(2);
if (!requestedDataDir || !requestedBackupPath) {
  throw new Error('Usage: node scripts/prepare-playwright-catalog.mjs <data-dir> <verified-backup-path>');
}

const dataDir = path.resolve(requestedDataDir);
const catalog = createCatalog(dataDir, { skipAutoSeed: true });
await catalog.closeAll();

const result = await runCatalogErpIdentityMigrationCommand([
  '--catalog', path.join(dataDir, 'catalog.db'),
  '--apply',
  '--confirm-catalog-identity-migration',
  '--backup', path.resolve(requestedBackupPath),
]);
process.stdout.write(JSON.stringify(result, null, 2) + '\n');
