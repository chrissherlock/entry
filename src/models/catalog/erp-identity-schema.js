/**
 * Schema-v1 permanent Catalog ERP/module identity registries.
 *
 * This module deliberately does not backfill or invoke itself during startup.
 * The caller must first complete the read-only legacy preflight, then perform
 * verified inserts and this schema installation in one migration transaction.
 */

const MODULE_TYPES = [
  'books', 'leases', 'loans', 'stock', 'payroll', 'treasury',
  'payables', 'receivables', 'tax', 'assets', 'projects', 'investments',
];

const MODULE_TYPE_SQL = MODULE_TYPES.map((value) => `'${value}'`).join(', ');

/**
 * Install permanent identity tables and database-enforced lifecycle rules.
 * Must be called inside the caller's migration transaction, after verified
 * identity backfill rows have been inserted.
 *
 * Operational-row guards are triggers because the existing operational tables
 * are not yet rebuilt with the approved composite foreign keys.
 *
 * @param {import('node:sqlite').DatabaseSync} db
 */
export function installCatalogIdentityRegistrySchemaV1(db) {
  if (!db || typeof db.exec !== 'function') {
    throw new TypeError('A Catalog SQLite database connection is required.');
  }

  db.exec(`
    CREATE TABLE catalog_erp_identities (
      erp_guid TEXT PRIMARY KEY COLLATE NOCASE,
      created_at TEXT NOT NULL,
      lifecycle_state TEXT NOT NULL CHECK (lifecycle_state IN ('ACTIVE', 'TOMBSTONED')),
      tombstoned_at TEXT NULL,
      origin_system_id INTEGER NULL,
      CHECK (
        (lifecycle_state = 'ACTIVE' AND tombstoned_at IS NULL)
        OR
        (lifecycle_state = 'TOMBSTONED' AND tombstoned_at IS NOT NULL)
      )
    );

    CREATE TABLE catalog_module_identities (
      module_guid TEXT PRIMARY KEY COLLATE NOCASE,
      erp_guid TEXT NOT NULL COLLATE NOCASE
        REFERENCES catalog_erp_identities(erp_guid) ON DELETE RESTRICT ON UPDATE RESTRICT,
      module_type TEXT NOT NULL CHECK (module_type IN (${MODULE_TYPE_SQL})),
      created_at TEXT NOT NULL,
      lifecycle_state TEXT NOT NULL CHECK (lifecycle_state IN ('ACTIVE', 'TOMBSTONED')),
      tombstoned_at TEXT NULL,
      UNIQUE (erp_guid, module_type),
      UNIQUE (module_guid, erp_guid, module_type),
      CHECK (
        (lifecycle_state = 'ACTIVE' AND tombstoned_at IS NULL)
        OR
        (lifecycle_state = 'TOMBSTONED' AND tombstoned_at IS NOT NULL)
      )
    );

    CREATE INDEX idx_catalog_module_identities_erp
      ON catalog_module_identities(erp_guid);

    CREATE TABLE IF NOT EXISTS catalog_schema_migrations (
      version INTEGER PRIMARY KEY,
      name TEXT NOT NULL UNIQUE,
      applied_at TEXT NOT NULL
    );

    CREATE TRIGGER trg_catalog_erp_identity_insert_once
    BEFORE INSERT ON catalog_erp_identities
    WHEN EXISTS (
      SELECT 1 FROM catalog_erp_identities WHERE erp_guid = NEW.erp_guid
    ) OR NEW.lifecycle_state <> 'ACTIVE' OR NEW.tombstoned_at IS NOT NULL
    BEGIN
      SELECT RAISE(ABORT, 'ERP identity must be new and initially ACTIVE');
    END;

    CREATE TRIGGER trg_catalog_module_identity_insert_once
    BEFORE INSERT ON catalog_module_identities
    WHEN EXISTS (
      SELECT 1 FROM catalog_module_identities
      WHERE module_guid = NEW.module_guid
         OR (erp_guid = NEW.erp_guid AND module_type = NEW.module_type)
    ) OR NEW.lifecycle_state <> 'ACTIVE' OR NEW.tombstoned_at IS NOT NULL
      OR NOT EXISTS (
        SELECT 1 FROM catalog_erp_identities
        WHERE erp_guid = NEW.erp_guid AND lifecycle_state = 'ACTIVE'
      )
    BEGIN
      SELECT RAISE(ABORT, 'Module identity must be new under an ACTIVE ERP identity');
    END;

    CREATE TRIGGER trg_catalog_erp_identity_no_delete
    BEFORE DELETE ON catalog_erp_identities
    BEGIN
      SELECT RAISE(ABORT, 'ERP identity history cannot be deleted');
    END;

    CREATE TRIGGER trg_catalog_erp_identity_immutable
    BEFORE UPDATE OF erp_guid, created_at, origin_system_id ON catalog_erp_identities
    BEGIN
      SELECT RAISE(ABORT, 'ERP identity fields are immutable');
    END;

    CREATE TRIGGER trg_catalog_erp_identity_lifecycle
    BEFORE UPDATE OF lifecycle_state, tombstoned_at ON catalog_erp_identities
    WHEN NOT (
      OLD.lifecycle_state = 'ACTIVE'
      AND NEW.lifecycle_state = 'TOMBSTONED'
      AND OLD.tombstoned_at IS NULL
      AND NEW.tombstoned_at IS NOT NULL
    )
    BEGIN
      SELECT RAISE(ABORT, 'ERP identity lifecycle permits only ACTIVE to TOMBSTONED');
    END;

    CREATE TRIGGER trg_catalog_erp_identity_tombstone_modules
    BEFORE UPDATE OF lifecycle_state ON catalog_erp_identities
    WHEN OLD.lifecycle_state = 'ACTIVE' AND NEW.lifecycle_state = 'TOMBSTONED'
      AND (
        EXISTS (
          SELECT 1 FROM catalog_module_identities
          WHERE erp_guid = OLD.erp_guid AND lifecycle_state = 'ACTIVE'
        )
        OR EXISTS (
          SELECT 1 FROM systems WHERE erp_guid = OLD.erp_guid
        )
      )
    BEGIN
      SELECT RAISE(ABORT, 'Operational system and module rows must be retired before ERP identity');
    END;

    CREATE TRIGGER trg_catalog_module_identity_no_delete
    BEFORE DELETE ON catalog_module_identities
    BEGIN
      SELECT RAISE(ABORT, 'Module identity history cannot be deleted');
    END;

    CREATE TRIGGER trg_catalog_module_identity_immutable
    BEFORE UPDATE OF module_guid, erp_guid, module_type, created_at ON catalog_module_identities
    BEGIN
      SELECT RAISE(ABORT, 'Module identity fields are immutable');
    END;

    CREATE TRIGGER trg_catalog_module_identity_lifecycle
    BEFORE UPDATE OF lifecycle_state, tombstoned_at ON catalog_module_identities
    WHEN NOT (
      OLD.lifecycle_state = 'ACTIVE'
      AND NEW.lifecycle_state = 'TOMBSTONED'
      AND OLD.tombstoned_at IS NULL
      AND NEW.tombstoned_at IS NOT NULL
    )
    BEGIN
      SELECT RAISE(ABORT, 'Module identity lifecycle permits only ACTIVE to TOMBSTONED');
    END;

    CREATE TRIGGER trg_catalog_module_identity_retire_operational_first
    BEFORE UPDATE OF lifecycle_state ON catalog_module_identities
    WHEN OLD.lifecycle_state = 'ACTIVE' AND NEW.lifecycle_state = 'TOMBSTONED'
      AND EXISTS (
        SELECT 1 FROM erp_modules
        WHERE module_guid = OLD.module_guid
      )
    BEGIN
      SELECT RAISE(ABORT, 'Operational module row must be retired before module identity');
    END;

    CREATE TRIGGER trg_catalog_system_identity_insert
    BEFORE INSERT ON systems
    WHEN NOT EXISTS (
      SELECT 1 FROM catalog_erp_identities identity
      WHERE identity.erp_guid = NEW.erp_guid
        AND identity.lifecycle_state = 'ACTIVE'
    )
    BEGIN
      SELECT RAISE(ABORT, 'System ERP identity is missing or tombstoned');
    END;

    CREATE TRIGGER trg_catalog_system_identity_update
    BEFORE UPDATE OF erp_guid ON systems
    WHEN NOT EXISTS (
      SELECT 1 FROM catalog_erp_identities identity
      WHERE identity.erp_guid = NEW.erp_guid
        AND identity.lifecycle_state = 'ACTIVE'
    )
    BEGIN
      SELECT RAISE(ABORT, 'System ERP identity is missing or tombstoned');
    END;

    CREATE TRIGGER trg_catalog_module_identity_insert
    BEFORE INSERT ON erp_modules
    WHEN NOT EXISTS (
      SELECT 1 FROM catalog_module_identities identity
      JOIN catalog_erp_identities erp ON erp.erp_guid = identity.erp_guid
      WHERE identity.module_guid = NEW.module_guid
        AND identity.erp_guid = NEW.erp_guid
        AND identity.module_type = NEW.module_type
        AND identity.lifecycle_state = 'ACTIVE'
        AND erp.lifecycle_state = 'ACTIVE'
    )
    BEGIN
      SELECT RAISE(ABORT, 'Module identity is missing, mismatched or tombstoned');
    END;

    CREATE TRIGGER trg_catalog_module_identity_update
    BEFORE UPDATE OF module_guid, erp_guid, module_type ON erp_modules
    WHEN NOT EXISTS (
      SELECT 1 FROM catalog_module_identities identity
      JOIN catalog_erp_identities erp ON erp.erp_guid = identity.erp_guid
      WHERE identity.module_guid = NEW.module_guid
        AND identity.erp_guid = NEW.erp_guid
        AND identity.module_type = NEW.module_type
        AND identity.lifecycle_state = 'ACTIVE'
        AND erp.lifecycle_state = 'ACTIVE'
    )
    BEGIN
      SELECT RAISE(ABORT, 'Module identity is missing, mismatched or tombstoned');
    END;
  `);
}

export const CATALOG_IDENTITY_SCHEMA_V1_MODULE_TYPES = Object.freeze([...MODULE_TYPES]);
