/**
 * Catalog schema migration for binding operational identities to a path generation.
 *
 * Existing rows remain unbound (empty path_generation_id) until an explicitly
 * reviewed legacy import is authorized. New provisioning rows must reference a
 * provisioning generation whose complete path manifest already exists.
 */
export function ensureCatalogPathProvisioningSchema(db) {
  const systemsColumns = new Set(
    db.prepare('PRAGMA table_info(systems)').all().map((column) => column.name)
  );
  if (!systemsColumns.has('path_generation_id')) {
    db.exec("ALTER TABLE systems ADD COLUMN path_generation_id TEXT NOT NULL DEFAULT ''");
  }

  const moduleColumns = new Set(
    db.prepare('PRAGMA table_info(erp_modules)').all().map((column) => column.name)
  );
  if (!moduleColumns.has('path_generation_id')) {
    db.exec("ALTER TABLE erp_modules ADD COLUMN path_generation_id TEXT NOT NULL DEFAULT ''");
  }

  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_systems_path_generation_id
      ON systems(path_generation_id);

    CREATE UNIQUE INDEX IF NOT EXISTS idx_systems_unique_path_generation
      ON systems(path_generation_id)
      WHERE path_generation_id <> '';

    CREATE INDEX IF NOT EXISTS idx_erp_modules_path_generation_id
      ON erp_modules(path_generation_id);

    CREATE UNIQUE INDEX IF NOT EXISTS idx_erp_modules_generation_module
      ON erp_modules(path_generation_id, module_guid)
      WHERE path_generation_id <> '';

    CREATE TRIGGER IF NOT EXISTS trg_catalog_system_path_generation_insert
    BEFORE INSERT ON systems
    WHEN NEW.path_generation_id <> ''
    BEGIN
      SELECT CASE WHEN NOT EXISTS (
        SELECT 1 FROM catalog_path_generations generation
        WHERE generation.generation_id = NEW.path_generation_id
          AND generation.erp_guid = NEW.erp_guid
          AND generation.lifecycle_state = 'provisioning'
      ) THEN RAISE(ABORT, 'Catalog system path generation does not match its ERP identity') END;

      SELECT CASE WHEN NOT EXISTS (
        SELECT 1 FROM catalog_path_claims claim
        WHERE claim.generation_id = NEW.path_generation_id
          AND claim.erp_guid = NEW.erp_guid
          AND claim.target_role = 'system-directory'
          AND claim.canonical_relative_path = 'systems/' || NEW.slug
          AND claim.claim_state = 'reserved'
      ) THEN RAISE(ABORT, 'Catalog system directory is not reserved') END;

      SELECT CASE WHEN NOT EXISTS (
        SELECT 1 FROM catalog_path_claims claim
        WHERE claim.generation_id = NEW.path_generation_id
          AND claim.erp_guid = NEW.erp_guid
          AND claim.target_role = 'attachments-directory'
          AND claim.canonical_relative_path = 'systems/' || NEW.attachments_dirname
          AND claim.claim_state = 'reserved'
      ) THEN RAISE(ABORT, 'Catalog attachments directory is not reserved') END;

      SELECT CASE WHEN NOT EXISTS (
        SELECT 1 FROM catalog_path_claims claim
        WHERE claim.generation_id = NEW.path_generation_id
          AND claim.erp_guid = NEW.erp_guid
          AND claim.target_role = 'books-database'
          AND claim.canonical_relative_path = 'systems/' || NEW.db_filename
          AND claim.claim_state = 'reserved'
      ) THEN RAISE(ABORT, 'Catalog Books database is not reserved') END;

      SELECT CASE WHEN NOT EXISTS (
        SELECT 1 FROM catalog_path_claims claim
        WHERE claim.generation_id = NEW.path_generation_id
          AND claim.erp_guid = NEW.erp_guid
          AND claim.target_role = 'erp-directory'
          AND claim.canonical_relative_path = 'erps/' || NEW.erp_guid
          AND claim.claim_state = 'reserved'
      ) THEN RAISE(ABORT, 'Catalog ERP directory is not reserved') END;

      SELECT CASE WHEN NOT EXISTS (
        SELECT 1 FROM catalog_path_claims claim
        WHERE claim.generation_id = NEW.path_generation_id
          AND claim.erp_guid = NEW.erp_guid
          AND claim.target_role = 'erp-database'
          AND claim.canonical_relative_path = NEW.erp_db_filename
          AND claim.claim_state = 'reserved'
      ) THEN RAISE(ABORT, 'Catalog ERP database is not reserved') END;
    END;

    CREATE TRIGGER IF NOT EXISTS trg_catalog_system_path_generation_bind_update
    BEFORE UPDATE OF path_generation_id ON systems
    WHEN OLD.path_generation_id = '' AND NEW.path_generation_id <> ''
    BEGIN
      SELECT CASE WHEN NOT EXISTS (
        SELECT 1 FROM catalog_path_generations generation
        WHERE generation.generation_id = NEW.path_generation_id
          AND generation.erp_guid = NEW.erp_guid
          AND generation.lifecycle_state IN ('provisioning', 'active', 'cleanup_pending', 'manual_repair')
      ) THEN RAISE(ABORT, 'Catalog system path generation does not match its ERP identity') END;

      SELECT CASE WHEN NOT EXISTS (
        SELECT 1 FROM catalog_path_claims claim
        WHERE claim.generation_id = NEW.path_generation_id
          AND claim.erp_guid = NEW.erp_guid
          AND claim.target_role = 'system-directory'
          AND claim.canonical_relative_path = 'systems/' || NEW.slug
          AND claim.claim_state NOT IN ('released', 'tombstoned')
      ) THEN RAISE(ABORT, 'Catalog system directory is not reserved') END;

      SELECT CASE WHEN NOT EXISTS (
        SELECT 1 FROM catalog_path_claims claim
        WHERE claim.generation_id = NEW.path_generation_id
          AND claim.erp_guid = NEW.erp_guid
          AND claim.target_role = 'attachments-directory'
          AND claim.canonical_relative_path = 'systems/' || NEW.attachments_dirname
          AND claim.claim_state NOT IN ('released', 'tombstoned')
      ) THEN RAISE(ABORT, 'Catalog attachments directory is not reserved') END;

      SELECT CASE WHEN NOT EXISTS (
        SELECT 1 FROM catalog_path_claims claim
        WHERE claim.generation_id = NEW.path_generation_id
          AND claim.erp_guid = NEW.erp_guid
          AND claim.target_role = 'books-database'
          AND claim.canonical_relative_path = 'systems/' || NEW.db_filename
          AND claim.claim_state NOT IN ('released', 'tombstoned')
      ) THEN RAISE(ABORT, 'Catalog Books database is not reserved') END;

      SELECT CASE WHEN NOT EXISTS (
        SELECT 1 FROM catalog_path_claims claim
        WHERE claim.generation_id = NEW.path_generation_id
          AND claim.erp_guid = NEW.erp_guid
          AND claim.target_role = 'erp-directory'
          AND claim.canonical_relative_path = 'erps/' || NEW.erp_guid
          AND claim.claim_state NOT IN ('released', 'tombstoned')
      ) THEN RAISE(ABORT, 'Catalog ERP directory is not reserved') END;

      SELECT CASE WHEN NOT EXISTS (
        SELECT 1 FROM catalog_path_claims claim
        WHERE claim.generation_id = NEW.path_generation_id
          AND claim.erp_guid = NEW.erp_guid
          AND claim.target_role = 'erp-database'
          AND claim.canonical_relative_path = NEW.erp_db_filename
          AND claim.claim_state NOT IN ('released', 'tombstoned')
      ) THEN RAISE(ABORT, 'Catalog ERP database is not reserved') END;
    END;

    CREATE TRIGGER IF NOT EXISTS trg_catalog_system_path_generation_immutable
    BEFORE UPDATE OF path_generation_id, erp_guid, slug, db_filename, attachments_dirname, erp_db_filename
    ON systems
    WHEN OLD.path_generation_id <> '' AND (
      NEW.path_generation_id <> OLD.path_generation_id OR
      NEW.erp_guid <> OLD.erp_guid OR
      NEW.slug <> OLD.slug OR
      NEW.db_filename <> OLD.db_filename OR
      NEW.attachments_dirname <> OLD.attachments_dirname OR
      NEW.erp_db_filename <> OLD.erp_db_filename
    )
    BEGIN
      SELECT RAISE(ABORT, 'Catalog system path generation and target identity are immutable');
    END;

    CREATE TRIGGER IF NOT EXISTS trg_catalog_module_path_generation_insert
    BEFORE INSERT ON erp_modules
    WHEN NEW.path_generation_id <> ''
    BEGIN
      SELECT CASE WHEN NOT EXISTS (
        SELECT 1 FROM catalog_path_generations generation
        WHERE generation.generation_id = NEW.path_generation_id
          AND generation.erp_guid = NEW.erp_guid
          AND generation.lifecycle_state = 'provisioning'
      ) THEN RAISE(ABORT, 'Catalog module path generation does not match its ERP identity') END;

      SELECT CASE WHEN NOT EXISTS (
        SELECT 1 FROM catalog_path_claims claim
        WHERE claim.generation_id = NEW.path_generation_id
          AND claim.erp_guid = NEW.erp_guid
          AND claim.module_guid = NEW.module_guid
          AND claim.module_type = NEW.module_type
          AND claim.target_role = CASE
            WHEN NEW.module_type = 'books' THEN 'books-database'
            ELSE 'module-database'
          END
          AND claim.canonical_relative_path = CASE
            WHEN NEW.module_type = 'books' THEN 'systems/' || NEW.db_filename
            ELSE NEW.db_filename
          END
          AND claim.claim_state = 'reserved'
      ) THEN RAISE(ABORT, 'Catalog module database is not reserved for its immutable identity') END;
    END;

    CREATE TRIGGER IF NOT EXISTS trg_catalog_module_path_generation_bind_update
    BEFORE UPDATE OF path_generation_id ON erp_modules
    WHEN OLD.path_generation_id = '' AND NEW.path_generation_id <> ''
    BEGIN
      SELECT CASE WHEN NOT EXISTS (
        SELECT 1 FROM catalog_path_generations generation
        WHERE generation.generation_id = NEW.path_generation_id
          AND generation.erp_guid = NEW.erp_guid
          AND generation.lifecycle_state IN ('provisioning', 'active', 'cleanup_pending', 'manual_repair')
      ) THEN RAISE(ABORT, 'Catalog module path generation does not match its ERP identity') END;

      SELECT CASE WHEN NOT EXISTS (
        SELECT 1 FROM catalog_path_claims claim
        WHERE claim.generation_id = NEW.path_generation_id
          AND claim.erp_guid = NEW.erp_guid
          AND claim.module_guid = NEW.module_guid
          AND claim.module_type = NEW.module_type
          AND claim.target_role = CASE
            WHEN NEW.module_type = 'books' THEN 'books-database'
            ELSE 'module-database'
          END
          AND claim.canonical_relative_path = CASE
            WHEN NEW.module_type = 'books' THEN 'systems/' || NEW.db_filename
            ELSE NEW.db_filename
          END
          AND claim.claim_state NOT IN ('released', 'tombstoned')
      ) THEN RAISE(ABORT, 'Catalog module database is not reserved for its immutable identity') END;
    END;

    CREATE TRIGGER IF NOT EXISTS trg_catalog_module_path_generation_immutable
    BEFORE UPDATE OF path_generation_id, module_guid, erp_guid, module_type, db_filename
    ON erp_modules
    WHEN OLD.path_generation_id <> '' AND (
      NEW.path_generation_id <> OLD.path_generation_id OR
      NEW.module_guid <> OLD.module_guid OR
      NEW.erp_guid <> OLD.erp_guid OR
      NEW.module_type <> OLD.module_type OR
      NEW.db_filename <> OLD.db_filename
    )
    BEGIN
      SELECT RAISE(ABORT, 'Catalog module path generation and target identity are immutable');
    END;
  `);

  const currentVersion = Number(
    db.prepare('SELECT MAX(version) AS version FROM catalog_path_schema_migrations').get()?.version || 0
  );
  if (currentVersion > 6) {
    throw new Error(`Catalog path schema version ${currentVersion} is newer than this application supports.`);
  }
  db.prepare('INSERT OR IGNORE INTO catalog_path_schema_migrations (version, applied_at) VALUES (4, ?)')
    .run(new Date().toISOString());
}
