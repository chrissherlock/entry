import crypto from 'node:crypto';

/**
 * Catalog-owned schema for durable path generations and namespace claims.
 *
 * Call inside createCatalog()'s existing Catalog write transaction, after the
 * singleton catalog_settings row has been ensured. Fingerprints are opaque
 * keyed HMACs; callers must canonicalise paths and derive all prefix digests
 * through the shared path-hardening contract before inserting claims.
 */
export function ensureCatalogPathClaimsSchema(db) {
  const settingsColumns = new Set(
    db.prepare('PRAGMA table_info(catalog_settings)').all().map((column) => column.name)
  );
  if (!settingsColumns.has('path_claim_hmac_secret')) {
    db.exec("ALTER TABLE catalog_settings ADD COLUMN path_claim_hmac_secret TEXT NOT NULL DEFAULT ''");
  }

  db.exec(`
    CREATE TABLE IF NOT EXISTS catalog_path_schema_migrations (
      version INTEGER PRIMARY KEY,
      applied_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS catalog_path_generations (
      generation_id TEXT PRIMARY KEY,
      erp_guid TEXT NOT NULL,
      lifecycle_state TEXT NOT NULL CHECK (
        lifecycle_state IN ('provisioning', 'active', 'cleanup_pending', 'manual_repair', 'retired')
      ),
      schema_version INTEGER NOT NULL CHECK (schema_version > 0),
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      terminal_metadata_json TEXT NOT NULL DEFAULT '{}'
    );

    CREATE INDEX IF NOT EXISTS idx_catalog_path_generations_erp_guid
      ON catalog_path_generations(erp_guid);

    CREATE TABLE IF NOT EXISTS catalog_path_claims (
      claim_id TEXT PRIMARY KEY,
      generation_id TEXT NOT NULL
        REFERENCES catalog_path_generations(generation_id) ON DELETE RESTRICT,
      erp_guid TEXT NOT NULL,
      module_guid TEXT,
      module_type TEXT,
      target_role TEXT NOT NULL,
      canonical_relative_path TEXT,
      comparison_key TEXT NOT NULL CHECK (length(comparison_key) = 64 AND comparison_key NOT GLOB '*[^0-9a-f]*'),
      component_depth INTEGER NOT NULL CHECK (component_depth > 0),
      claim_state TEXT NOT NULL CHECK (
        claim_state IN ('reserved', 'active', 'cleanup_pending', 'manual_repair', 'tombstoned', 'released')
      ),
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      CHECK ((module_guid IS NULL) = (module_type IS NULL)),
      CHECK ((claim_state = 'tombstoned' AND canonical_relative_path IS NULL) OR
             (claim_state <> 'tombstoned' AND canonical_relative_path IS NOT NULL))
    );

    CREATE UNIQUE INDEX IF NOT EXISTS idx_catalog_path_claims_live_exact_key
      ON catalog_path_claims(comparison_key)
      WHERE claim_state <> 'released';

    CREATE INDEX IF NOT EXISTS idx_catalog_path_claims_generation
      ON catalog_path_claims(generation_id);

    CREATE INDEX IF NOT EXISTS idx_catalog_path_claims_erp_guid
      ON catalog_path_claims(erp_guid);

    CREATE TABLE IF NOT EXISTS catalog_path_claim_prefixes (
      claim_id TEXT NOT NULL
        REFERENCES catalog_path_claims(claim_id) ON DELETE RESTRICT,
      generation_id TEXT NOT NULL,
      component_depth INTEGER NOT NULL CHECK (component_depth > 0),
      prefix_hmac TEXT NOT NULL CHECK (length(prefix_hmac) = 64 AND prefix_hmac NOT GLOB '*[^0-9a-f]*'),
      PRIMARY KEY (claim_id, component_depth)
    );

    CREATE INDEX IF NOT EXISTS idx_catalog_path_claim_prefixes_fingerprint
      ON catalog_path_claim_prefixes(prefix_hmac, component_depth);

    CREATE INDEX IF NOT EXISTS idx_catalog_path_claim_prefixes_generation
      ON catalog_path_claim_prefixes(generation_id);
  `);

  // Enforce exact full-path and ancestor/descendant namespace conflicts in
  // Catalog itself. The API still inserts a claim and all its prefix rows in
  // one BEGIN IMMEDIATE transaction; these triggers are the final DB guard.
  db.exec(`
    CREATE TRIGGER IF NOT EXISTS trg_catalog_path_claims_identity_insert
    BEFORE INSERT ON catalog_path_claims
    BEGIN
      SELECT CASE WHEN NOT EXISTS (
        SELECT 1 FROM catalog_path_generations generation
        WHERE generation.generation_id = NEW.generation_id
          AND generation.erp_guid = NEW.erp_guid
      ) THEN RAISE(ABORT, 'Catalog path claim ERP identity does not match its generation') END;
    END;

    CREATE TRIGGER IF NOT EXISTS trg_catalog_path_claims_module_identity_insert
    BEFORE INSERT ON catalog_path_claims
    WHEN NEW.module_guid IS NOT NULL
    BEGIN
      SELECT CASE WHEN EXISTS (
        SELECT 1 FROM catalog_path_claims other
        WHERE other.module_guid = NEW.module_guid
          AND (other.erp_guid <> NEW.erp_guid OR other.module_type <> NEW.module_type)
      ) THEN RAISE(ABORT, 'Catalog module GUID is already bound to a different ERP identity or module type') END;
    END;

    CREATE TRIGGER IF NOT EXISTS trg_catalog_path_claims_no_overlap_insert
    BEFORE INSERT ON catalog_path_claims
    WHEN NEW.claim_state <> 'released'
    BEGIN
      SELECT CASE WHEN EXISTS (
        SELECT 1
        FROM catalog_path_claims other
        WHERE other.generation_id <> NEW.generation_id
          AND other.claim_state <> 'released'
          AND other.comparison_key = NEW.comparison_key
      ) OR EXISTS (
        SELECT 1
        FROM catalog_path_claim_prefixes prefix
        JOIN catalog_path_claims other ON other.claim_id = prefix.claim_id
        WHERE other.generation_id <> NEW.generation_id
          AND other.claim_state <> 'released'
          AND prefix.prefix_hmac = NEW.comparison_key
      )
      THEN RAISE(ABORT, 'Catalog path claim overlaps another generation') END;
    END;

    CREATE TRIGGER IF NOT EXISTS trg_catalog_path_claims_no_overlap_update
    BEFORE UPDATE OF generation_id, comparison_key, claim_state ON catalog_path_claims
    WHEN NEW.claim_state <> 'released'
    BEGIN
      SELECT CASE WHEN EXISTS (
        SELECT 1
        FROM catalog_path_claims other
        WHERE other.claim_id <> NEW.claim_id
          AND other.generation_id <> NEW.generation_id
          AND other.claim_state <> 'released'
          AND other.comparison_key = NEW.comparison_key
      ) OR EXISTS (
        SELECT 1
        FROM catalog_path_claim_prefixes prefix
        JOIN catalog_path_claims other ON other.claim_id = prefix.claim_id
        WHERE other.generation_id <> NEW.generation_id
          AND other.claim_state <> 'released'
          AND prefix.prefix_hmac = NEW.comparison_key
      ) OR EXISTS (
        SELECT 1
        FROM catalog_path_claim_prefixes own_prefix
        JOIN catalog_path_claims other
          ON other.comparison_key = own_prefix.prefix_hmac
        WHERE own_prefix.claim_id = NEW.claim_id
          AND other.claim_id <> NEW.claim_id
          AND other.generation_id <> NEW.generation_id
          AND other.claim_state <> 'released'
      )
      THEN RAISE(ABORT, 'Catalog path claim overlaps another generation') END;
    END;

    CREATE TRIGGER IF NOT EXISTS trg_catalog_path_prefixes_validate_insert
    BEFORE INSERT ON catalog_path_claim_prefixes
    BEGIN
      SELECT CASE WHEN NOT EXISTS (
        SELECT 1 FROM catalog_path_claims candidate
        WHERE candidate.claim_id = NEW.claim_id
          AND candidate.generation_id = NEW.generation_id
          AND NEW.component_depth <= candidate.component_depth
      ) THEN RAISE(ABORT, 'Catalog path prefix does not match its claim') END;
    END;

    CREATE TRIGGER IF NOT EXISTS trg_catalog_path_prefixes_match_full_path
    BEFORE INSERT ON catalog_path_claim_prefixes
    WHEN NEW.component_depth = (
      SELECT component_depth FROM catalog_path_claims WHERE claim_id = NEW.claim_id
    )
    BEGIN
      SELECT CASE WHEN NEW.prefix_hmac <> (
        SELECT comparison_key FROM catalog_path_claims WHERE claim_id = NEW.claim_id
      ) THEN RAISE(ABORT, 'Final Catalog path prefix must match the full-path fingerprint') END;
    END;

    CREATE TRIGGER IF NOT EXISTS trg_catalog_path_prefixes_no_overlap_insert
    BEFORE INSERT ON catalog_path_claim_prefixes
    BEGIN
      SELECT CASE WHEN EXISTS (
        SELECT 1
        FROM catalog_path_claims candidate
        JOIN catalog_path_claims other
          ON other.comparison_key = NEW.prefix_hmac
        WHERE candidate.claim_id = NEW.claim_id
          AND candidate.claim_state <> 'released'
          AND other.generation_id <> NEW.generation_id
          AND other.claim_state <> 'released'
      ) OR EXISTS (
        SELECT 1
        FROM catalog_path_claims candidate
        JOIN catalog_path_claim_prefixes other_prefix
          ON other_prefix.prefix_hmac = candidate.comparison_key
        JOIN catalog_path_claims other
          ON other.claim_id = other_prefix.claim_id
        WHERE candidate.claim_id = NEW.claim_id
          AND candidate.claim_state <> 'released'
          AND other.generation_id <> NEW.generation_id
          AND other.claim_state <> 'released'
      )
      THEN RAISE(ABORT, 'Catalog path claim overlaps another generation') END;
    END;

    CREATE TRIGGER IF NOT EXISTS trg_catalog_path_prefix_fingerprint_immutable
    BEFORE UPDATE ON catalog_path_claim_prefixes
    BEGIN
      SELECT RAISE(ABORT, 'Catalog path prefix fingerprints are immutable');
    END;

    CREATE TRIGGER IF NOT EXISTS trg_catalog_path_prefix_tombstone_retained
    BEFORE DELETE ON catalog_path_claim_prefixes
    WHEN EXISTS (
      SELECT 1 FROM catalog_path_claims claim
      WHERE claim.claim_id = OLD.claim_id
        AND claim.claim_state <> 'released'
    )
    BEGIN
      SELECT RAISE(ABORT, 'Non-released Catalog path prefix fingerprints must be retained');
    END;

    CREATE TRIGGER IF NOT EXISTS trg_catalog_path_claim_generations_immutable
    BEFORE UPDATE OF generation_id, erp_guid ON catalog_path_generations
    BEGIN
      SELECT RAISE(ABORT, 'Catalog path generation identity is immutable');
    END;

    CREATE TRIGGER IF NOT EXISTS trg_catalog_path_claim_path_immutable
    BEFORE UPDATE OF canonical_relative_path ON catalog_path_claims
    WHEN NEW.canonical_relative_path IS NOT OLD.canonical_relative_path
      AND NOT (
        OLD.claim_state <> 'tombstoned'
        AND NEW.claim_state = 'tombstoned'
        AND NEW.canonical_relative_path IS NULL
      )
    BEGIN
      SELECT RAISE(ABORT, 'Catalog path claim path may only be cleared when tombstoned');
    END;

    CREATE TRIGGER IF NOT EXISTS trg_catalog_path_claim_tombstone_retained
    BEFORE DELETE ON catalog_path_claims
    WHEN OLD.claim_state <> 'released'
    BEGIN
      SELECT RAISE(ABORT, 'Non-released Catalog path claims must be retained');
    END;

    CREATE TRIGGER IF NOT EXISTS trg_catalog_path_claim_identity_immutable
    BEFORE UPDATE OF claim_id, generation_id, erp_guid, module_guid, module_type, target_role, comparison_key, component_depth
    ON catalog_path_claims
    BEGIN
      SELECT RAISE(ABORT, 'Catalog path claim identity is immutable');
    END;
  `);

  const claimCount = Number(
    db.prepare('SELECT COUNT(*) AS count FROM catalog_path_claims').get()?.count || 0
  );
  const secret = db.prepare(
    'SELECT path_claim_hmac_secret AS secret FROM catalog_settings WHERE id = 1'
  ).get()?.secret;

  if (!secret) {
    if (claimCount > 0) {
      throw new Error('Catalog path-claim HMAC key is missing while path claims exist; refusing to regenerate it.');
    }
    db.prepare('UPDATE catalog_settings SET path_claim_hmac_secret = ? WHERE id = 1')
      .run(crypto.randomBytes(32).toString('hex'));
  } else if (!/^[a-f0-9]{64}$/i.test(secret)) {
    throw new Error('Catalog path-claim HMAC key is invalid; refusing to start.');
  }

  const currentVersion = Number(
    db.prepare('SELECT MAX(version) AS version FROM catalog_path_schema_migrations').get()?.version || 0
  );
  if (currentVersion > 2) {
    throw new Error(`Catalog path-claim schema version ${currentVersion} is newer than this application supports.`);
  }
  db.prepare('INSERT OR IGNORE INTO catalog_path_schema_migrations (version, applied_at) VALUES (1, ?)')
    .run(new Date().toISOString());
}
