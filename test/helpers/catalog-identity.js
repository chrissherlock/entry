import { createCatalog } from '../../src/models/catalog/catalog.js';
import { applyCatalogErpIdentityMigrationV1 } from '../../src/models/catalog/erp-identity-migration.js';

/**
 * Create an isolated test Catalog with the #648 identity registry installed
 * before callers provision any systems. The migration touches only this
 * temporary test DATA_DIR, never a developer or production Catalog.
 */
export function createTestCatalog(dataDir, options = {}) {
  const catalog = createCatalog(dataDir, options);
  applyCatalogErpIdentityMigrationV1(catalog.catalogDb);
  return catalog;
}

/**
 * Idempotent explicit hook for tests that need to make the migration boundary
 * visible at a particular point in their setup.
 */
export function installTestCatalogIdentityRegistry(catalog) {
  applyCatalogErpIdentityMigrationV1(catalog.catalogDb);
}
