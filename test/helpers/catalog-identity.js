import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createCatalog } from '../../src/models/catalog/catalog.js';
import { applyCatalogErpIdentityMigrationV1 } from '../../src/models/catalog/erp-identity-migration.js';

/**
 * Create an isolated test Catalog with the #648 identity registry installed
 * before callers provision any systems. Existing legacy fixture databases are
 * migrated before createCatalog opens them; fresh fixtures are initialised
 * after createCatalog creates their base schema. This helper only touches
 * temporary test DATA_DIRs, never a developer or production Catalog.
 */
export function createTestCatalog(dataDir, options = {}) {
  const catalogDbPath = path.resolve(dataDir, 'catalog.db');
  let migrationAppliedBeforeOpen = false;

  if (fs.existsSync(catalogDbPath)) {
    const probe = new DatabaseSync(catalogDbPath);
    try {
      const tables = new Set(probe.prepare(
        "SELECT name FROM sqlite_master WHERE type = 'table'"
      ).all().map((row) => row.name));
      if (tables.has('systems') && tables.has('erp_modules')) {
        applyCatalogErpIdentityMigrationV1(probe);
        migrationAppliedBeforeOpen = true;
      }
    } finally {
      probe.close();
    }
  }

  const catalog = createCatalog(dataDir, options);
  if (!migrationAppliedBeforeOpen) {
    applyCatalogErpIdentityMigrationV1(catalog.catalogDb);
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
