import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createCatalog } from '../../src/models/catalog/catalog.js';
import { createEntryCoreService, openCoreDatabase } from '../../src/models/core/index.js';
import { applyCatalogErpIdentityMigrationV1 } from '../../src/models/catalog/erp-identity-migration.js';

/**
 * Create an isolated test Catalog with the #648 identity registry installed
 * before callers provision any systems. Existing legacy fixture databases are
 * migrated before createCatalog opens them; fresh fixtures are initialised
 * after createCatalog creates their base schema. Symlinked or non-file Catalog
 * paths are deliberately left for createCatalog's storage-trust checks.
 */
export function createTestCatalog(dataDir, options = {}) {
  const { withCoreCurrencyProvisioner = false, ...catalogOptions } = options;
  const catalogDbPath = path.resolve(dataDir, 'catalog.db');
  let migrationAppliedBeforeOpen = false;
  let catalogStat = null;

  try {
    catalogStat = fs.lstatSync(catalogDbPath);
  } catch (error) {
    if (error.code !== 'ENOENT' && error.code !== 'ENOTDIR') throw error;
  }

  if (catalogStat?.isFile() && !catalogStat.isSymbolicLink()) {
    const probe = new DatabaseSync(catalogDbPath);
    try {
      probe.exec('PRAGMA busy_timeout = 5000');
      const tables = new Set(probe.prepare(
        "SELECT name FROM sqlite_master WHERE type = 'table'"
      ).all().map((row) => row.name));
      const marker = tables.has('catalog_identity_schema_migrations')
        ? probe.prepare(
          'SELECT version FROM catalog_identity_schema_migrations WHERE version = ?'
        ).get(1)
        : null;
      const registryTablesExist = [
        'catalog_erp_identities',
        'catalog_module_identities',
        'catalog_identity_schema_migrations',
      ].every((name) => tables.has(name));
      if (marker && registryTablesExist) {
        migrationAppliedBeforeOpen = true;
      } else if (tables.has('systems') && tables.has('erp_modules')) {
        applyCatalogErpIdentityMigrationV1(probe);
        migrationAppliedBeforeOpen = true;
      }
    } finally {
      probe.close();
    }
  }

  const catalog = createCatalog(dataDir, catalogOptions);
  if (!migrationAppliedBeforeOpen) {
    applyCatalogErpIdentityMigrationV1(catalog.catalogDb);
  }
  if (withCoreCurrencyProvisioner) {
    const coreDb = openCoreDatabase(path.resolve(dataDir, 'core.db'));
    const coreService = createEntryCoreService(coreDb);
    catalog.setCoreCurrencyProvisioner(coreService);
    const closeCatalog = catalog.closeAll.bind(catalog);
    catalog.closeAll = async () => {
      try {
        await closeCatalog();
      } finally {
        try { coreDb.close(); } catch { /* best-effort test fixture shutdown */ }
      }
    };
  }
  return catalog;
}

/**
 * Idempotent explicit hook for tests that need to make the migration boundary
 * visible at a particular point in their setup.
 */
export function installTestCatalogIdentityRegistry(catalog) {
  applyCatalogErpIdentityMigrationV1(catalog.catalogDb);
}
