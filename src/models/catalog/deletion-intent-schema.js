/**
 * Durable Catalog deletion-intent and cleanup-job schema.
 *
 * #661 owns the atomic creation boundary. #656 owns all post-commit job and
 * per-entry progress transitions. The manifest is immutable and contains only
 * #660 claim identities/fingerprints, never filesystem paths.
 */

const DIRECTORY_ROLES = [
  'system-directory',
  'attachments-directory',
  'erp-directory',
];

const FILE_ROLES = [
  'books-database',
  'books-database-wal',
  'books-database-shm',
  'books-database-journal',
  'erp-database',
  'erp-database-wal',
  'erp-database-shm',
  'erp-database-journal',
  'module-database',
  'module-database-wal',
  'module-database-shm',
  'module-database-journal',
  'module-database-legacy-alias',
  'module-database-legacy-alias-wal',
  'module-database-legacy-alias-shm',
  'module-database-legacy-alias-journal',
];

const ROLE_SQL = [...DIRECTORY_ROLES, ...FILE_ROLES]
  .map((role) => "'" + role + "'")
  .join(', ');

function assertDatabase(db) {
  if (!db || typeof db.exec !== 'function' || typeof db.prepare !== 'function') {
    throw new TypeError('A Catalog SQLite database connection is required.');
  }
}

function hasTable(db, name) {
  return Boolean(db.prepare(
    "SELECT 1 AS present FROM sqlite_master WHERE type = 'table' AND name = ?"
  ).get(name));
}

function hasColumn(db, table, column) {
  return db.prepare('PRAGMA table_info("' + table.replaceAll('"', '""') + '")')
    .all().some((entry) => entry.name === column);
}

/**
 * Install the forward-only #661 persistence schema.
 * The #660 path schema and Catalog audit-event table must exist at startup.
 * #648 identity tables are a deliberate runtime prerequisite for committing
 * jobs, but their explicit migration must not become an application-startup side effect.
 */
export function ensureCatalogDeletionIntentSchema(db) {
  assertDatabase(db);
  const required = [
    'catalog_path_generations',
    'catalog_path_claims',
    'catalog_audit_events',
  ];
  const missing = required.filter((name) => !hasTable(db, name));
  if (missing.length) {
    throw new Error(
      'Catalog deletion-intent schema requires the #660 path and Catalog audit schemas: ' +
      missing.join(', ')
    );
  }

  db.exec(`
    CREATE TABLE IF NOT EXISTS catalog_deletion_operations (
      operation_id TEXT PRIMARY KEY,
      idempotency_key_hash TEXT NOT NULL
        CHECK (length(idempotency_key_hash) = 64 AND idempotency_key_hash NOT GLOB '*[^0-9a-f]*'),
      actor_kind TEXT NOT NULL CHECK (actor_kind IN ('catalog_admin', 'tutorial_user')),
      principal_id TEXT NOT NULL CHECK (length(principal_id) BETWEEN 1 AND 160),
      operation_kind TEXT NOT NULL CHECK (operation_kind IN ('system.delete', 'tutorial.factory_reset')),
      request_fingerprint TEXT NOT NULL
        CHECK (length(request_fingerprint) = 64 AND request_fingerprint NOT GLOB '*[^0-9a-f]*'),
      selector_json TEXT NOT NULL,
      target_set_json TEXT NOT NULL,
      result_json TEXT NOT NULL,
      created_at TEXT NOT NULL,
      committed_at TEXT NOT NULL,
      UNIQUE (actor_kind, principal_id, idempotency_key_hash)
    );

    CREATE TABLE IF NOT EXISTS catalog_cleanup_jobs (
      cleanup_job_id TEXT PRIMARY KEY,
      operation_id TEXT NOT NULL
        REFERENCES catalog_deletion_operations(operation_id) ON DELETE RESTRICT,
      erp_guid TEXT NOT NULL COLLATE NOCASE
        REFERENCES catalog_erp_identities(erp_guid) ON DELETE RESTRICT,
      source_audit_event_id INTEGER NOT NULL
        REFERENCES catalog_audit_events(id) ON DELETE RESTRICT UNIQUE,
      operation_kind TEXT NOT NULL
        CHECK (operation_kind IN ('system.delete', 'tutorial.factory_reset')),
      path_generation_id TEXT NOT NULL
        REFERENCES catalog_path_generations(generation_id) ON DELETE RESTRICT,
      job_schema_version INTEGER NOT NULL CHECK (job_schema_version = 1),
      status TEXT NOT NULL
        CHECK (status IN ('PENDING', 'RUNNING', 'RETRY_WAIT', 'MANUAL_REPAIR', 'COMPLETED')),
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      attempt_count INTEGER NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
      next_attempt_at TEXT NULL,
      claim_owner TEXT NULL,
      fencing_token INTEGER NOT NULL DEFAULT 0 CHECK (fencing_token >= 0),
      lease_expires_at TEXT NULL,
      last_error_code TEXT NULL
        CHECK (last_error_code IS NULL OR length(last_error_code) <= 120),
      completed_at TEXT NULL,
      UNIQUE (operation_id, erp_guid),
      CHECK (
        (status = 'COMPLETED' AND completed_at IS NOT NULL)
        OR (status <> 'COMPLETED' AND completed_at IS NULL)
      )
    );

    CREATE INDEX IF NOT EXISTS idx_catalog_cleanup_jobs_status_next_attempt
      ON catalog_cleanup_jobs(status, next_attempt_at, created_at);
    CREATE INDEX IF NOT EXISTS idx_catalog_cleanup_jobs_erp_guid
      ON catalog_cleanup_jobs(erp_guid, created_at);

    CREATE TABLE IF NOT EXISTS catalog_cleanup_manifests (
      cleanup_job_id TEXT PRIMARY KEY
        REFERENCES catalog_cleanup_jobs(cleanup_job_id) ON DELETE RESTRICT,
      manifest_schema_version INTEGER NOT NULL CHECK (manifest_schema_version = 1),
      manifest_sha256 TEXT NOT NULL
        CHECK (length(manifest_sha256) = 64 AND manifest_sha256 NOT GLOB '*[^0-9a-f]*'),
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS catalog_cleanup_manifest_entries (
      cleanup_job_id TEXT NOT NULL
        REFERENCES catalog_cleanup_manifests(cleanup_job_id) ON DELETE RESTRICT,
      claim_id TEXT NOT NULL
        REFERENCES catalog_path_claims(claim_id) ON DELETE RESTRICT,
      path_generation_id TEXT NOT NULL
        REFERENCES catalog_path_generations(generation_id) ON DELETE RESTRICT,
      erp_guid TEXT NOT NULL COLLATE NOCASE
        REFERENCES catalog_erp_identities(erp_guid) ON DELETE RESTRICT,
      target_role TEXT NOT NULL CHECK (target_role IN (${ROLE_SQL})),
      module_guid TEXT NULL COLLATE NOCASE,
      module_type TEXT NULL,
      expected_object_type TEXT NOT NULL CHECK (expected_object_type IN ('file', 'directory')),
      path_fingerprint TEXT NOT NULL
        CHECK (length(path_fingerprint) = 64 AND path_fingerprint NOT GLOB '*[^0-9a-f]*'),
      PRIMARY KEY (cleanup_job_id, claim_id),
      CHECK ((module_guid IS NULL) = (module_type IS NULL)),
      CHECK (
        (target_role IN ('system-directory', 'attachments-directory', 'erp-directory')
          AND expected_object_type = 'directory')
        OR
        (target_role NOT IN ('system-directory', 'attachments-directory', 'erp-directory')
          AND expected_object_type = 'file')
      )
    );

    CREATE UNIQUE INDEX IF NOT EXISTS idx_catalog_cleanup_manifest_role_identity
      ON catalog_cleanup_manifest_entries(
        cleanup_job_id, target_role, COALESCE(module_guid, ''), COALESCE(module_type, '')
      );

    CREATE TABLE IF NOT EXISTS catalog_cleanup_progress (
      cleanup_job_id TEXT NOT NULL,
      claim_id TEXT NOT NULL,
      status TEXT NOT NULL
        CHECK (status IN ('PENDING', 'RUNNING', 'REMOVED', 'ABSENT', 'HELD')),
      attempt_count INTEGER NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
      last_error_code TEXT NULL
        CHECK (last_error_code IS NULL OR length(last_error_code) <= 120),
      updated_at TEXT NOT NULL,
      PRIMARY KEY (cleanup_job_id, claim_id),
      FOREIGN KEY (cleanup_job_id, claim_id)
        REFERENCES catalog_cleanup_manifest_entries(cleanup_job_id, claim_id) ON DELETE RESTRICT
    );

    CREATE INDEX IF NOT EXISTS idx_catalog_cleanup_progress_status
      ON catalog_cleanup_progress(status, updated_at);
  `);

  // Reject a manifest entry unless every copied identity/fingerprint field is
  // exactly the value held by the referenced #660 claim and its owning job.
  db.exec(`
    CREATE TRIGGER IF NOT EXISTS trg_catalog_cleanup_manifest_entry_validate
    BEFORE INSERT ON catalog_cleanup_manifest_entries
    BEGIN
      SELECT CASE WHEN NOT EXISTS (
        SELECT 1
        FROM catalog_path_claims claim
        JOIN catalog_cleanup_jobs job
          ON job.cleanup_job_id = NEW.cleanup_job_id
        WHERE claim.claim_id = NEW.claim_id
          AND claim.generation_id = NEW.path_generation_id
          AND claim.erp_guid = NEW.erp_guid
          AND claim.target_role = NEW.target_role
          AND COALESCE(claim.module_guid, '') = COALESCE(NEW.module_guid, '')
          AND COALESCE(claim.module_type, '') = COALESCE(NEW.module_type, '')
          AND claim.comparison_key = NEW.path_fingerprint
          AND claim.claim_state = 'cleanup_pending'
          AND job.path_generation_id = NEW.path_generation_id
          AND job.erp_guid = NEW.erp_guid
      ) THEN RAISE(ABORT, 'Cleanup manifest entry does not match its cleanup-pending path claim') END;
    END;

    CREATE TRIGGER IF NOT EXISTS trg_catalog_cleanup_manifest_no_update
    BEFORE UPDATE ON catalog_cleanup_manifests
    BEGIN
      SELECT RAISE(ABORT, 'Catalog cleanup manifests are immutable');
    END;
    CREATE TRIGGER IF NOT EXISTS trg_catalog_cleanup_manifest_no_delete
    BEFORE DELETE ON catalog_cleanup_manifests
    BEGIN
      SELECT RAISE(ABORT, 'Catalog cleanup manifests are immutable');
    END;
    CREATE TRIGGER IF NOT EXISTS trg_catalog_cleanup_manifest_entries_no_update
    BEFORE UPDATE ON catalog_cleanup_manifest_entries
    BEGIN
      SELECT RAISE(ABORT, 'Catalog cleanup manifest entries are immutable');
    END;
    CREATE TRIGGER IF NOT EXISTS trg_catalog_cleanup_manifest_entries_no_delete
    BEFORE DELETE ON catalog_cleanup_manifest_entries
    BEGIN
      SELECT RAISE(ABORT, 'Catalog cleanup manifest entries are immutable');
    END;

    CREATE TRIGGER IF NOT EXISTS trg_catalog_deletion_operation_immutable
    BEFORE UPDATE ON catalog_deletion_operations
    BEGIN
      SELECT RAISE(ABORT, 'Catalog deletion operations are immutable');
    END;
    CREATE TRIGGER IF NOT EXISTS trg_catalog_deletion_operation_no_delete
    BEFORE DELETE ON catalog_deletion_operations
    BEGIN
      SELECT RAISE(ABORT, 'Catalog deletion operations are retained permanently');
    END;

    CREATE TRIGGER IF NOT EXISTS trg_catalog_cleanup_job_identity_immutable
    BEFORE UPDATE OF operation_id, erp_guid, source_audit_event_id, operation_kind,
      path_generation_id, job_schema_version, created_at ON catalog_cleanup_jobs
    BEGIN
      SELECT RAISE(ABORT, 'Catalog cleanup job identity fields are immutable');
    END;
    CREATE TRIGGER IF NOT EXISTS trg_catalog_cleanup_job_no_delete
    BEFORE DELETE ON catalog_cleanup_jobs
    BEGIN
      SELECT RAISE(ABORT, 'Catalog cleanup jobs are retained permanently');
    END;
  `);

  const requiredColumns = {
    catalog_deletion_operations: [
      'operation_id', 'idempotency_key_hash', 'actor_kind', 'principal_id',
      'operation_kind', 'request_fingerprint', 'selector_json', 'target_set_json', 'result_json', 'created_at', 'committed_at',
    ],
    catalog_cleanup_jobs: [
      'cleanup_job_id', 'operation_id', 'erp_guid', 'source_audit_event_id',
      'operation_kind', 'path_generation_id', 'job_schema_version', 'status',
      'created_at', 'updated_at', 'attempt_count', 'next_attempt_at',
      'claim_owner', 'fencing_token', 'lease_expires_at', 'last_error_code', 'completed_at',
    ],
    catalog_cleanup_manifests: [
      'cleanup_job_id', 'manifest_schema_version', 'manifest_sha256', 'created_at',
    ],
    catalog_cleanup_manifest_entries: [
      'cleanup_job_id', 'claim_id', 'path_generation_id', 'erp_guid', 'target_role',
      'module_guid', 'module_type', 'expected_object_type', 'path_fingerprint',
    ],
    catalog_cleanup_progress: [
      'cleanup_job_id', 'claim_id', 'status', 'attempt_count', 'last_error_code', 'updated_at',
    ],
  };
  for (const [table, columns] of Object.entries(requiredColumns)) {
    const missingColumns = columns.filter((column) => !hasColumn(db, table, column));
    if (missingColumns.length) {
      throw new Error(
        'Catalog deletion-intent schema is incomplete for ' + table + ': ' + missingColumns.join(', ')
      );
    }
  }
}

export const CATALOG_CLEANUP_MANIFEST_SCHEMA_V1 = 1;
