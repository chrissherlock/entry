import { createCatalog } from '../../src/models/catalog/catalog.js';
import { applyCatalogErpIdentityMigrationV1 } from '../../src/models/catalog/erp-identity-migration.js';

export function createTestCatalog(dataDir, options = {}) {
  return createCatalog(dataDir, options);
}

/**
 * Install the schema-v1 identity registry in an isolated test Catalog after
 * fixture systems have been created. The migration touches only the temporary
 * test DATA_DIR and is never run against a developer or production Catalog.
 */
export function installTestCatalogIdentityRegistry(catalog) {
  applyCatalogErpIdentityMigrationV1(catalog.catalogDb);
}
