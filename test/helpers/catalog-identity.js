import { createCatalog } from '../../src/models/catalog/catalog.js';
import { applyCatalogErpIdentityMigrationV1 } from '../../src/models/catalog/erp-identity-migration.js';

/**
 * Create an isolated Catalog test database with the schema-v1 permanent
 * identity registry installed. This applies only to the caller's temporary
 * test DATA_DIR; it never touches a developer or production Catalog.
 */
export function createIdentityReadyCatalog(dataDir, options = {}) {
  const catalog = createCatalog(dataDir, options);
  applyCatalogErpIdentityMigrationV1(catalog.catalogDb);
  return catalog;
}
