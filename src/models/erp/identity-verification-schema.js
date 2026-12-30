/**
 * Explicit, additive #630 identity-claims/evidence/verification schema.
 *
 * This migration is deliberately NOT called by openErpDatabase(). Installing it
 * in an existing ERP database requires a separately approved operator plan.
 * The runtime stores opaque references and provenance only; it never stores
 * protected identifier values, evidence payloads, storage URIs or credentials.
 */
import { withTransaction } from '../../../packages/shared-runtime/index.js';

const TABLES = [
  'erp_identity_schema_migrations',
  'erp_identity_idempotency',
  'erp_identity_claims',
  'erp_identity_claim_versions',
  'erp_identity_evidence_documents',
  'erp_identity_claim_evidence_links',
  'erp_identity_verification_decisions',
  'erp_identity_decision_evidence',
  'erp_identity_lifecycle_events',
  'erp_identity_current_decisions',
];

function assertSystemIdentity(db, systemRef) {
  const ref = String(systemRef ?? '').trim().toLowerCase();
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(ref)) {
    throw new TypeError('A canonical ERP system GUID is required.');
  }
  const rows = db.prepare('SELECT erp_guid FROM erp_metadata').all();
  if (rows.length !== 1 || String(rows[0].erp_guid || '').toLowerCase() !== ref) {
    const error = new Error('Identity schema system identity does not match the ERP database.');
    error.code = 'ERP_IDENTITY_MISMATCH';
    throw error;
  }
  return ref;
}

function verifyInstalled(db) {
  const tables = new Set(db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map((row) => row.name));
  const triggers = new Set(db.prepare("SELECT name FROM sqlite_master WHERE type='trigger'").all().map((row) => row.name));
  for (const name of TABLES) {
    if (!tables.has(name)) throw new Error('Identity verification schema is incomplete: ' + name);
  }
  for (const name of [
    'erp_identity_claim_versions_no_update',
    'erp_identity_claim_versions_no_delete',
    'erp_identity_evidence_no_update',
    'erp_identity_evidence_no_delete',
    'erp_identity_claim_evidence_no_update',
    'erp_identity_claim_evidence_no_delete',
    'erp_identity_decisions_no_update',
    'erp_identity_decisions_no_delete',
    'erp_identity_decision_evidence_no_update',
    'erp_identity_decision_evidence_no_delete',
    'erp_identity_lifecycle_no_update',
    'erp_identity_lifecycle_no_delete',
    'erp_identity_claim_pointer_guard',
    'erp_identity_claim_pointer_no_delete',
    'erp_identity_decision_pointer_insert_guard',
    'erp_identity_decision_pointer_update_guard',
    'erp_identity_decision_pointer_no_delete',
    'erp_identity_idempotency_no_update',
    'erp_identity_idempotency_no_delete',
    'erp_identity_migrations_no_update',
    'erp_identity_migrations_no_delete',
    'erp_identity_claims_no_delete',
  ]) {
    if (!triggers.has(name)) throw new Error('Identity verification schema integrity trigger is missing: ' + name);
  }
}

export function ensureIdentityVerificationSchemaV1(db, { systemRef } = {}) {
  if (!db || typeof db.prepare !== 'function' || typeof db.exec !== 'function') {
    throw new TypeError('An ERP SQLite database connection is required.');
  }
  const ref = assertSystemIdentity(db, systemRef);
  db.exec('PRAGMA foreign_keys = ON;');
  const migrationTable = db.prepare(
    "SELECT name FROM sqlite_master WHERE type='table' AND name='erp_identity_schema_migrations'"
  ).get();
  if (!migrationTable) {
    const existing = db.prepare(
      "SELECT name FROM sqlite_master WHERE type IN ('table','view','trigger') AND name LIKE 'erp_identity_%'"
    ).all();
    if (existing.length) throw new Error('Partial identity verification schema detected; automatic repair is forbidden.');
  }
  if (migrationTable) {
    const applied = db.prepare('SELECT version, name FROM erp_identity_schema_migrations ORDER BY version').all();
    if (applied.length !== 1 || Number(applied[0].version) !== 1 ||
        applied[0].name !== 'system_scoped_identity_claims_evidence_verification_v1') {
      throw new Error('Identity verification schema migration history is unknown or incomplete; automatic repair is forbidden.');
    }
    verifyInstalled(db);
    return { version: 1, applied: false, systemRef: ref };
  }
  return withTransaction(db, () => {
    db.exec(`
      CREATE TABLE IF NOT EXISTS erp_identity_schema_migrations (
        version INTEGER PRIMARY KEY,
        name TEXT NOT NULL UNIQUE,
        applied_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS erp_identity_idempotency (
        system_ref TEXT NOT NULL,
        request_ref TEXT NOT NULL,
        operation TEXT NOT NULL,
        request_digest TEXT NOT NULL,
        result_ref TEXT NOT NULL,
        created_at TEXT NOT NULL,
        PRIMARY KEY (system_ref, request_ref)
      );

      CREATE TABLE IF NOT EXISTS erp_identity_claims (
        claim_ref TEXT PRIMARY KEY,
        system_ref TEXT NOT NULL,
        current_version INTEGER NOT NULL CHECK (current_version > 0),
        created_at TEXT NOT NULL,
        UNIQUE (system_ref, claim_ref)
      );

      CREATE TABLE IF NOT EXISTS erp_identity_claim_versions (
        claim_ref TEXT NOT NULL,
        version INTEGER NOT NULL CHECK (version > 0),
        system_ref TEXT NOT NULL,
        subject_kind TEXT NOT NULL CHECK (subject_kind IN ('LEGAL_PERSON','LEGAL_ARRANGEMENT','ACCOUNTING_ENTITY','CAPACITY_RELATIONSHIP')),
        subject_ref TEXT NOT NULL,
        predicate_ref TEXT NOT NULL,
        predicate_version TEXT NOT NULL,
        value_kind TEXT NOT NULL CHECK (value_kind IN ('REFERENCE','BOOLEAN','DATE','ENUM')),
        value_ref TEXT NOT NULL,
        value_version TEXT NOT NULL,
        identifier_type_ref TEXT,
        identifier_type_version TEXT,
        origin TEXT NOT NULL CHECK (origin IN ('CUSTOMER_ASSERTED','THIRD_PARTY_ASSERTED','AUTHORITY_SOURCED','LEGACY_IMPORTED','INTERNAL_DERIVED')),
        asserting_principal_ref TEXT NOT NULL,
        asserted_at TEXT NOT NULL,
        recorded_at TEXT NOT NULL,
        reason_code TEXT NOT NULL,
        reason TEXT NOT NULL,
        supersedes_version INTEGER,
        PRIMARY KEY (claim_ref, version),
        UNIQUE (system_ref, claim_ref, version),
        FOREIGN KEY (system_ref, claim_ref) REFERENCES erp_identity_claims(system_ref, claim_ref),
        FOREIGN KEY (claim_ref, supersedes_version) REFERENCES erp_identity_claim_versions(claim_ref, version),
        CHECK (supersedes_version IS NULL OR supersedes_version = version - 1),
        CHECK ((identifier_type_ref IS NULL) = (identifier_type_version IS NULL))
      );

      CREATE TABLE IF NOT EXISTS erp_identity_evidence_documents (
        evidence_document_ref TEXT PRIMARY KEY,
        system_ref TEXT NOT NULL,
        evidence_kind TEXT NOT NULL CHECK (evidence_kind IN ('DOCUMENT','SOURCE_RECORD','AUTHORITY_RESPONSE','OTHER_REFERENCE')),
        source_record_ref TEXT NOT NULL,
        source_authority_ref TEXT,
        source_authority_version TEXT,
        verification_channel_ref TEXT,
        channel_version TEXT,
        acquisition_method TEXT NOT NULL CHECK (acquisition_method IN ('CLAIMANT_UPLOAD','CUSTOMER_SUPPLIED','CERTIFIED_COPY','OFFICIAL_PORTAL_RETRIEVAL','OFFICIAL_API_RETRIEVAL','DIRECT_AUTHORITY_CONFIRMATION','OTHER_APPROVED_METHOD')),
        acquired_by_principal_ref TEXT NOT NULL,
        submitter_principal_ref TEXT,
        acquired_at TEXT NOT NULL,
        source_issued_at TEXT,
        source_valid_from TEXT,
        source_valid_to TEXT,
        digest_algorithm TEXT,
        content_digest TEXT,
        recorded_at TEXT NOT NULL,
        reason_code TEXT NOT NULL,
        reason TEXT NOT NULL,
        CHECK ((source_authority_ref IS NULL) = (source_authority_version IS NULL)),
        CHECK ((verification_channel_ref IS NULL) = (channel_version IS NULL)),
        CHECK ((digest_algorithm IS NULL) = (content_digest IS NULL)),
        CHECK (source_valid_to IS NULL OR source_valid_from IS NULL OR source_valid_to > source_valid_from),
        UNIQUE (system_ref, evidence_document_ref)
      );

      CREATE TABLE IF NOT EXISTS erp_identity_claim_evidence_links (
        evidence_link_ref TEXT PRIMARY KEY,
        system_ref TEXT NOT NULL,
        claim_ref TEXT NOT NULL,
        claim_version INTEGER NOT NULL,
        evidence_document_ref TEXT NOT NULL,
        evidence_version INTEGER NOT NULL DEFAULT 1 CHECK (evidence_version = 1),
        evidence_role_ref TEXT NOT NULL,
        evidence_role_version TEXT NOT NULL,
        linked_by_principal_ref TEXT NOT NULL,
        linked_at TEXT NOT NULL,
        reason_code TEXT NOT NULL,
        reason TEXT NOT NULL,
        UNIQUE (system_ref, claim_ref, claim_version, evidence_document_ref, evidence_role_ref, evidence_role_version),
        FOREIGN KEY (system_ref, claim_ref, claim_version) REFERENCES erp_identity_claim_versions(system_ref, claim_ref, version),
        FOREIGN KEY (system_ref, evidence_document_ref) REFERENCES erp_identity_evidence_documents(system_ref, evidence_document_ref)
      );

      CREATE TABLE IF NOT EXISTS erp_identity_verification_decisions (
        decision_ref TEXT PRIMARY KEY,
        system_ref TEXT NOT NULL,
        claim_ref TEXT NOT NULL,
        claim_version INTEGER NOT NULL,
        finding TEXT NOT NULL CHECK (finding IN ('SUPPORTED','NOT_SUPPORTED','INCONCLUSIVE')),
        assessment_method TEXT NOT NULL CHECK (assessment_method IN ('DOCUMENT_REVIEW','INDEPENDENT_AUTHORITY_CONFIRMATION')),
        assurance_level TEXT NOT NULL CHECK (assurance_level IN ('DOCUMENT_REVIEWED','INDEPENDENTLY_AUTHORITY_CONFIRMED')),
        jurisdiction_profile_ref TEXT NOT NULL,
        profile_version TEXT NOT NULL,
        legal_form_ref TEXT,
        legal_form_version TEXT,
        authority_ref TEXT NOT NULL,
        authority_version TEXT NOT NULL,
        verification_channel_ref TEXT NOT NULL,
        channel_version TEXT NOT NULL,
        verifier_eligibility_rule_ref TEXT NOT NULL,
        verifier_rule_version TEXT NOT NULL,
        verifier_principal_ref TEXT NOT NULL,
        rationale_code TEXT NOT NULL,
        rationale TEXT NOT NULL,
        effective_from TEXT NOT NULL,
        effective_to TEXT,
        recorded_at TEXT NOT NULL,
        supersedes_decision_ref TEXT,
        UNIQUE (system_ref, decision_ref),
        FOREIGN KEY (system_ref, claim_ref, claim_version) REFERENCES erp_identity_claim_versions(system_ref, claim_ref, version),
        FOREIGN KEY (system_ref, supersedes_decision_ref) REFERENCES erp_identity_verification_decisions(system_ref, decision_ref),
        CHECK ((legal_form_ref IS NULL) = (legal_form_version IS NULL)),
        CHECK (effective_to IS NULL OR effective_to > effective_from)
      );

      CREATE TABLE IF NOT EXISTS erp_identity_decision_evidence (
        decision_ref TEXT NOT NULL,
        system_ref TEXT NOT NULL,
        claim_ref TEXT NOT NULL,
        claim_version INTEGER NOT NULL,
        evidence_document_ref TEXT NOT NULL,
        evidence_version INTEGER NOT NULL DEFAULT 1 CHECK (evidence_version = 1),
        evidence_role_ref TEXT NOT NULL,
        evidence_role_version TEXT NOT NULL,
        PRIMARY KEY (decision_ref, evidence_document_ref, evidence_role_ref),
        FOREIGN KEY (system_ref, decision_ref) REFERENCES erp_identity_verification_decisions(system_ref, decision_ref),
        FOREIGN KEY (system_ref, claim_ref, claim_version, evidence_document_ref, evidence_role_ref, evidence_role_version)
          REFERENCES erp_identity_claim_evidence_links(system_ref, claim_ref, claim_version, evidence_document_ref, evidence_role_ref, evidence_role_version),
        FOREIGN KEY (system_ref, evidence_document_ref) REFERENCES erp_identity_evidence_documents(system_ref, evidence_document_ref)
      );

      CREATE TABLE IF NOT EXISTS erp_identity_lifecycle_events (
        event_ref TEXT PRIMARY KEY,
        system_ref TEXT NOT NULL,
        target_kind TEXT NOT NULL CHECK (target_kind IN ('CLAIM','EVIDENCE','DECISION')),
        target_ref TEXT NOT NULL,
        event_type TEXT NOT NULL CHECK (event_type IN ('WITHDRAWN','SUPERSEDED','INVALIDATED','DISPUTE_OPENED','DISPUTE_RESOLVED','REVOKED','EXPIRED')),
        affected_purpose TEXT NOT NULL,
        effective_at TEXT NOT NULL,
        recorded_at TEXT NOT NULL,
        actor_principal_ref TEXT NOT NULL,
        reason_code TEXT NOT NULL,
        reason TEXT NOT NULL,
        correlation_ref TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS erp_identity_current_decisions (
        system_ref TEXT NOT NULL,
        claim_ref TEXT NOT NULL,
        claim_version INTEGER NOT NULL,
        decision_ref TEXT NOT NULL UNIQUE,
        version INTEGER NOT NULL CHECK (version > 0),
        updated_at TEXT NOT NULL,
        PRIMARY KEY (system_ref, claim_ref, claim_version),
        FOREIGN KEY (system_ref, claim_ref, claim_version) REFERENCES erp_identity_claim_versions(system_ref, claim_ref, version),
        FOREIGN KEY (system_ref, decision_ref) REFERENCES erp_identity_verification_decisions(system_ref, decision_ref)
      );

      CREATE INDEX IF NOT EXISTS erp_identity_claim_versions_subject_idx
        ON erp_identity_claim_versions(system_ref, subject_kind, subject_ref, predicate_ref, recorded_at);
      CREATE INDEX IF NOT EXISTS erp_identity_evidence_source_idx
        ON erp_identity_evidence_documents(system_ref, source_authority_ref, source_record_ref);
      CREATE INDEX IF NOT EXISTS erp_identity_decisions_claim_idx
        ON erp_identity_verification_decisions(system_ref, claim_ref, claim_version, recorded_at);
      CREATE INDEX IF NOT EXISTS erp_identity_lifecycle_target_idx
        ON erp_identity_lifecycle_events(system_ref, target_kind, target_ref, effective_at);

      CREATE TRIGGER IF NOT EXISTS erp_identity_idempotency_no_update
      BEFORE UPDATE ON erp_identity_idempotency BEGIN
        SELECT RAISE(ABORT, 'Identity idempotency records are immutable');
      END;
      CREATE TRIGGER IF NOT EXISTS erp_identity_idempotency_no_delete
      BEFORE DELETE ON erp_identity_idempotency BEGIN
        SELECT RAISE(ABORT, 'Identity idempotency records cannot be deleted');
      END;
      CREATE TRIGGER IF NOT EXISTS erp_identity_migrations_no_update
      BEFORE UPDATE ON erp_identity_schema_migrations BEGIN
        SELECT RAISE(ABORT, 'Identity schema migration history is immutable');
      END;
      CREATE TRIGGER IF NOT EXISTS erp_identity_migrations_no_delete
      BEFORE DELETE ON erp_identity_schema_migrations BEGIN
        SELECT RAISE(ABORT, 'Identity schema migration history cannot be deleted');
      END;
      CREATE TRIGGER IF NOT EXISTS erp_identity_claims_no_delete
      BEFORE DELETE ON erp_identity_claims BEGIN
        SELECT RAISE(ABORT, 'Identity claim identity cannot be deleted');
      END;
      CREATE TRIGGER IF NOT EXISTS erp_identity_claim_versions_no_update
      BEFORE UPDATE ON erp_identity_claim_versions BEGIN
        SELECT RAISE(ABORT, 'Identity claim versions are append-only');
      END;
      CREATE TRIGGER IF NOT EXISTS erp_identity_claim_versions_no_delete
      BEFORE DELETE ON erp_identity_claim_versions BEGIN
        SELECT RAISE(ABORT, 'Identity claim versions cannot be deleted');
      END;
      CREATE TRIGGER IF NOT EXISTS erp_identity_evidence_no_update
      BEFORE UPDATE ON erp_identity_evidence_documents BEGIN
        SELECT RAISE(ABORT, 'Identity evidence records are append-only');
      END;
      CREATE TRIGGER IF NOT EXISTS erp_identity_evidence_no_delete
      BEFORE DELETE ON erp_identity_evidence_documents BEGIN
        SELECT RAISE(ABORT, 'Identity evidence records cannot be deleted');
      END;
      CREATE TRIGGER IF NOT EXISTS erp_identity_claim_evidence_no_update
      BEFORE UPDATE ON erp_identity_claim_evidence_links BEGIN
        SELECT RAISE(ABORT, 'Claim evidence associations are append-only');
      END;
      CREATE TRIGGER IF NOT EXISTS erp_identity_claim_evidence_no_delete
      BEFORE DELETE ON erp_identity_claim_evidence_links BEGIN
        SELECT RAISE(ABORT, 'Claim evidence associations cannot be deleted');
      END;
      CREATE TRIGGER IF NOT EXISTS erp_identity_decisions_no_update
      BEFORE UPDATE ON erp_identity_verification_decisions BEGIN
        SELECT RAISE(ABORT, 'Verification decisions are immutable');
      END;
      CREATE TRIGGER IF NOT EXISTS erp_identity_decisions_no_delete
      BEFORE DELETE ON erp_identity_verification_decisions BEGIN
        SELECT RAISE(ABORT, 'Verification decisions cannot be deleted');
      END;
      CREATE TRIGGER IF NOT EXISTS erp_identity_decision_evidence_no_update
      BEFORE UPDATE ON erp_identity_decision_evidence BEGIN
        SELECT RAISE(ABORT, 'Decision evidence sets are immutable');
      END;
      CREATE TRIGGER IF NOT EXISTS erp_identity_decision_evidence_no_delete
      BEFORE DELETE ON erp_identity_decision_evidence BEGIN
        SELECT RAISE(ABORT, 'Decision evidence sets cannot be deleted');
      END;
      CREATE TRIGGER IF NOT EXISTS erp_identity_lifecycle_no_update
      BEFORE UPDATE ON erp_identity_lifecycle_events BEGIN
        SELECT RAISE(ABORT, 'Identity lifecycle events are append-only');
      END;
      CREATE TRIGGER IF NOT EXISTS erp_identity_lifecycle_no_delete
      BEFORE DELETE ON erp_identity_lifecycle_events BEGIN
        SELECT RAISE(ABORT, 'Identity lifecycle events cannot be deleted');
      END;

      CREATE TRIGGER IF NOT EXISTS erp_identity_claim_pointer_guard
      BEFORE UPDATE ON erp_identity_claims
      WHEN NEW.system_ref <> OLD.system_ref
        OR NEW.claim_ref <> OLD.claim_ref
        OR NEW.current_version <> OLD.current_version + 1
        OR NOT EXISTS (
          SELECT 1 FROM erp_identity_claim_versions v
          WHERE v.claim_ref = NEW.claim_ref AND v.version = NEW.current_version
            AND v.supersedes_version = OLD.current_version
        )
      BEGIN
        SELECT RAISE(ABORT, 'Identity claim current-version pointer must advance by one to an appended superseding version');
      END;
      CREATE TRIGGER IF NOT EXISTS erp_identity_claim_pointer_no_delete
      BEFORE DELETE ON erp_identity_claims BEGIN
        SELECT RAISE(ABORT, 'Identity claim identity cannot be deleted');
      END;

      CREATE TRIGGER IF NOT EXISTS erp_identity_decision_pointer_insert_guard
      BEFORE INSERT ON erp_identity_current_decisions
      WHEN NEW.version <> 1
        OR NOT EXISTS (
          SELECT 1 FROM erp_identity_verification_decisions d
          WHERE d.decision_ref = NEW.decision_ref
            AND d.system_ref = NEW.system_ref
            AND d.claim_ref = NEW.claim_ref
            AND d.claim_version = NEW.claim_version
            AND d.supersedes_decision_ref IS NULL
        )
      BEGIN
        SELECT RAISE(ABORT, 'Initial current decision pointer must reference the first decision for the exact claim version');
      END;
      CREATE TRIGGER IF NOT EXISTS erp_identity_decision_pointer_update_guard
      BEFORE UPDATE ON erp_identity_current_decisions
      WHEN NEW.system_ref <> OLD.system_ref
        OR NEW.claim_ref <> OLD.claim_ref
        OR NEW.claim_version <> OLD.claim_version
        OR NEW.version <> OLD.version + 1
        OR NOT EXISTS (
          SELECT 1 FROM erp_identity_verification_decisions d
          WHERE d.decision_ref = NEW.decision_ref
            AND d.system_ref = NEW.system_ref
            AND d.claim_ref = NEW.claim_ref
            AND d.claim_version = NEW.claim_version
            AND d.supersedes_decision_ref = OLD.decision_ref
        )
      BEGIN
        SELECT RAISE(ABORT, 'Current decision pointer must advance to an immutable decision that supersedes the prior decision');
      END;
      CREATE TRIGGER IF NOT EXISTS erp_identity_decision_pointer_no_delete
      BEFORE DELETE ON erp_identity_current_decisions BEGIN
        SELECT RAISE(ABORT, 'Current decision pointer cannot be deleted');
      END;
    `);

    const existing = db.prepare('SELECT version, name FROM erp_identity_schema_migrations ORDER BY version').all();
    if (existing.length) {
      if (existing.length !== 1 || Number(existing[0].version) !== 1 ||
          existing[0].name !== 'system_scoped_identity_claims_evidence_verification_v1') {
        throw new Error('Identity verification schema migration history is unknown or inconsistent.');
      }
      verifyInstalled(db);
      return { version: 1, applied: false, systemRef: ref };
    }
    db.prepare('INSERT INTO erp_identity_schema_migrations (version,name,applied_at) VALUES (1,?,?)')
      .run('system_scoped_identity_claims_evidence_verification_v1', new Date().toISOString());
    verifyInstalled(db);
    return { version: 1, applied: true, systemRef: ref };
  });
}

/** Read-only runtime guard. Unlike ensureIdentityVerificationSchemaV1, this never mutates the database. */
export function assertIdentityVerificationSchemaV1(db, { systemRef } = {}) {
  if (!db || typeof db.prepare !== 'function') throw new TypeError('An ERP SQLite database connection is required.');
  const ref = assertSystemIdentity(db, systemRef);
  const foreignKeys = db.prepare('PRAGMA foreign_keys').get();
  if (Number(foreignKeys?.foreign_keys) !== 1) {
    const error = new Error('SQLite foreign-key enforcement must be enabled for the identity-verification runtime.');
    error.code = 'ERP_FOREIGN_KEYS_DISABLED';
    throw error;
  }
  const migrationTable = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='erp_identity_schema_migrations'").get();
  if (!migrationTable) {
    const error = new Error('The explicit identity-verification schema migration has not been installed.');
    error.code = 'IDENTITY_SCHEMA_NOT_INSTALLED';
    throw error;
  }
  const applied = db.prepare('SELECT version,name FROM erp_identity_schema_migrations ORDER BY version').all();
  if (applied.length !== 1 || Number(applied[0].version) !== 1 || applied[0].name !== 'system_scoped_identity_claims_evidence_verification_v1') {
    const error = new Error('Identity verification schema migration history is unknown or inconsistent.');
    error.code = 'IDENTITY_SCHEMA_NOT_INSTALLED';
    throw error;
  }
  verifyInstalled(db);
  const invalidClaimPointer = db.prepare('SELECT 1 FROM erp_identity_claims c LEFT JOIN erp_identity_claim_versions v ON v.system_ref=c.system_ref AND v.claim_ref=c.claim_ref AND v.version=c.current_version WHERE v.claim_ref IS NULL LIMIT 1').get();
  const invalidDecisionPointer = db.prepare('SELECT 1 FROM erp_identity_current_decisions p LEFT JOIN erp_identity_verification_decisions d ON d.system_ref=p.system_ref AND d.decision_ref=p.decision_ref AND d.claim_ref=p.claim_ref AND d.claim_version=p.claim_version WHERE d.decision_ref IS NULL LIMIT 1').get();
  if (invalidClaimPointer || invalidDecisionPointer) {
    const error = new Error('Identity verification current projections do not match their immutable history.');
    error.code = 'ERP_IDENTITY_SCHEMA_PROJECTION_MISMATCH';
    throw error;
  }
  if (db.prepare('PRAGMA foreign_key_check').all().length) {
    const error = new Error('Identity verification schema contains foreign-key integrity violations.');
    error.code = 'ERP_IDENTITY_SCHEMA_FOREIGN_KEY_VIOLATION';
    throw error;
  }
  return { version: 1, systemRef: ref, verified: true };
}