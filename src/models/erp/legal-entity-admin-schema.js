const VERSION = 1;
const NAME = 'legal-entity-admin-v1';
const MIGRATIONS = 'erp_legal_entity_admin_schema_migrations';

function objectNames(db, type) {
  return new Set(db.prepare('SELECT name FROM sqlite_master WHERE type = ?').all(type).map((row) => String(row.name)));
}

function verify(db) {
  const tables = objectNames(db, 'table');
  const proposalTables = ['bookkeeping_system_owner_proposals', 'bookkeeping_system_owner_proposal_decisions', 'accounting_entity_lifecycle_proposals', 'accounting_entity_lifecycle_proposal_decisions', 'legacy_ownership_review_records'];
  const missingProposalTables = proposalTables.filter((name) => !tables.has(name));
  if (missingProposalTables.length) throw new Error('Legal-entity owner-proposal schema is incomplete: ' + missingProposalTables.join(', '));
  if (!tables.has(MIGRATIONS) || !tables.has('accounting_entity_descriptive_metadata')) {
    throw new Error('Legal-entity administration schema is incomplete.');
  }
  const marker = db.prepare('SELECT version,name FROM ' + MIGRATIONS + ' WHERE version = ?').get(VERSION);
  if (!marker || marker.name !== NAME) throw new Error('Legal-entity administration migration marker is missing or incompatible.');
  const triggers = objectNames(db, 'trigger');
  for (const name of [
    'trg_entity_metadata_no_update',
    'trg_entity_metadata_no_delete',
    'trg_entity_metadata_supersession_guard',
    'trg_owner_proposals_no_update', 'trg_owner_proposals_no_delete',
    'trg_owner_proposal_decisions_no_update', 'trg_owner_proposal_decisions_no_delete',
    'trg_owner_proposal_decision_guard',
    'trg_entity_lifecycle_proposals_no_update', 'trg_entity_lifecycle_proposals_no_delete',
    'trg_entity_lifecycle_decisions_no_update', 'trg_entity_lifecycle_decisions_no_delete',
    'trg_entity_lifecycle_decision_guard',
    'trg_legacy_reviews_no_update', 'trg_legacy_reviews_no_delete',
  ]) {
    if (!triggers.has(name)) throw new Error('Legal-entity administration schema guard is missing: ' + name);
  }
  const columns = new Set(db.prepare('PRAGMA table_info(accounting_entity_descriptive_metadata)').all().map((row) => String(row.name)));
  for (const column of [
    'metadata_event_ref', 'accounting_entity_ref', 'display_label', 'description',
    'version', 'recorded_at', 'actor_principal_ref', 'reason', 'supersedes_event_ref',
  ]) {
    if (!columns.has(column)) throw new Error('Entity descriptive-metadata column is missing: ' + column);
  }
  const view = db.prepare("SELECT 1 FROM sqlite_master WHERE type='view' AND name='accounting_entity_descriptive_metadata_current'").get();
  if (!view) throw new Error('Current entity descriptive-metadata projection is missing.');
  const proposalColumns = new Set(db.prepare('PRAGMA table_info(bookkeeping_system_owner_proposals)').all().map((row) => String(row.name)));
  for (const column of [
    'bookkeeping_system_ref', 'accounting_entity_ref', 'expected_owner_version',
    'expected_owner_event_ref', 'expected_owner_ref', 'claim_ref',
    'verification_decision_ref', 'maker_principal_ref', 'maker_role',
    'maker_duty', 'maker_capability', 'request_id', 'correlation_id', 'idempotency_ref',
  ]) {
    if (!proposalColumns.has(column)) throw new Error('Owner-proposal provenance column is missing: ' + column);
  }
  const decisionColumns = new Set(db.prepare('PRAGMA table_info(bookkeeping_system_owner_proposal_decisions)').all().map((row) => String(row.name)));
  for (const column of ['proposal_ref', 'decision', 'checker_principal_ref', 'checker_role', 'checker_duty', 'checker_capability', 'reason', 'decided_at']) {
    if (!decisionColumns.has(column)) throw new Error('Owner-decision provenance column is missing: ' + column);
  }
  const proposalView = db.prepare("SELECT 1 FROM sqlite_master WHERE type='view' AND name='bookkeeping_system_owner_proposals_current'").get();
  if (!proposalView) throw new Error('Current owner-proposal projection is missing.');
  const lifecycleProposalColumns = new Set(db.prepare('PRAGMA table_info(accounting_entity_lifecycle_proposals)').all().map((row) => String(row.name)));
  for (const column of ['bookkeeping_system_ref','accounting_entity_ref','event_type','related_accounting_entity_ref','effective_at','claim_ref','verification_decision_ref','expected_lifecycle_event_ref','maker_principal_ref','maker_role','maker_duty','maker_capability','request_id','correlation_id','idempotency_ref']) {
    if (!lifecycleProposalColumns.has(column)) throw new Error('Entity lifecycle proposal column is missing: ' + column);
  }
  const lifecycleDecisionColumns = new Set(db.prepare('PRAGMA table_info(accounting_entity_lifecycle_proposal_decisions)').all().map((row) => String(row.name)));
  for (const column of ['lifecycle_proposal_ref','decision','checker_principal_ref','checker_role','checker_duty','checker_capability','reason','decided_at']) {
    if (!lifecycleDecisionColumns.has(column)) throw new Error('Entity lifecycle decision column is missing: ' + column);
  }
  const lifecycleView = db.prepare("SELECT 1 FROM sqlite_master WHERE type='view' AND name='accounting_entity_lifecycle_proposals_current'").get();
  if (!lifecycleView) throw new Error('Current entity lifecycle proposal projection is missing.');


  const violations = db.prepare('PRAGMA foreign_key_check').all();
  if (violations.length) throw new Error('Legal-entity administration foreign-key check failed.');
}

function createSchema(db) {
  db.exec(`
    CREATE TABLE accounting_entity_descriptive_metadata (
      metadata_event_ref TEXT PRIMARY KEY NOT NULL DEFAULT ('aemd_' || lower(hex(randomblob(16)))),
      accounting_entity_ref TEXT NOT NULL REFERENCES accounting_entities(accounting_entity_ref) ON DELETE RESTRICT ON UPDATE RESTRICT,
      display_label TEXT NOT NULL CHECK (length(trim(display_label)) BETWEEN 1 AND 120),
      description TEXT NOT NULL DEFAULT '' CHECK (length(description) <= 2000),
      version INTEGER NOT NULL CHECK (version > 0),
      recorded_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
      actor_principal_ref TEXT NOT NULL CHECK (length(trim(actor_principal_ref)) > 0),
      reason TEXT NOT NULL CHECK (length(trim(reason)) BETWEEN 1 AND 500),
      supersedes_event_ref TEXT REFERENCES accounting_entity_descriptive_metadata(metadata_event_ref) ON DELETE RESTRICT ON UPDATE RESTRICT,
      UNIQUE (accounting_entity_ref, version),
      CHECK (length(metadata_event_ref)=37 AND substr(metadata_event_ref,1,5)='aemd_' AND substr(metadata_event_ref,6) NOT GLOB '*[^0-9a-f]*')
    );
    CREATE UNIQUE INDEX uq_entity_metadata_supersession
      ON accounting_entity_descriptive_metadata(supersedes_event_ref)
      WHERE supersedes_event_ref IS NOT NULL;
    CREATE INDEX idx_entity_metadata_current
      ON accounting_entity_descriptive_metadata(accounting_entity_ref, version DESC);
    CREATE VIEW accounting_entity_descriptive_metadata_current AS
      SELECT m.accounting_entity_ref, m.metadata_event_ref, m.display_label, m.description,
             m.version, m.recorded_at, m.actor_principal_ref, m.reason
      FROM accounting_entity_descriptive_metadata m
      WHERE NOT EXISTS (
        SELECT 1 FROM accounting_entity_descriptive_metadata successor
        WHERE successor.supersedes_event_ref = m.metadata_event_ref
      );
    CREATE TABLE bookkeeping_system_owner_proposals (
      proposal_ref TEXT PRIMARY KEY NOT NULL DEFAULT ('aop_' || lower(hex(randomblob(16)))),
      bookkeeping_system_ref TEXT NOT NULL CHECK (length(trim(bookkeeping_system_ref)) > 0),
      accounting_entity_ref TEXT NOT NULL REFERENCES accounting_entities(accounting_entity_ref) ON DELETE RESTRICT ON UPDATE RESTRICT,
      expected_owner_version INTEGER NOT NULL CHECK (expected_owner_version >= 0),
      expected_owner_event_ref TEXT REFERENCES bookkeeping_system_owner_history(owner_event_ref) ON DELETE RESTRICT ON UPDATE RESTRICT,
      expected_owner_ref TEXT REFERENCES accounting_entities(accounting_entity_ref) ON DELETE RESTRICT ON UPDATE RESTRICT,
      effective_at TEXT NOT NULL,
      claim_ref TEXT NOT NULL CHECK (length(trim(claim_ref)) > 0),
      verification_decision_ref TEXT NOT NULL CHECK (length(trim(verification_decision_ref)) > 0),
      reason TEXT NOT NULL CHECK (length(trim(reason)) BETWEEN 1 AND 500),
      maker_principal_ref TEXT NOT NULL CHECK (length(trim(maker_principal_ref)) > 0),
      maker_role TEXT NOT NULL CHECK (length(trim(maker_role)) > 0 AND maker_role <> 'admin'),
      maker_duty TEXT NOT NULL CHECK (maker_duty = 'operator'),
      maker_capability TEXT NOT NULL CHECK (maker_capability = 'legal_entity.owner.propose'),
      request_id TEXT NOT NULL CHECK (length(trim(request_id)) > 0),
      correlation_id TEXT NOT NULL CHECK (length(trim(correlation_id)) > 0),
      idempotency_ref TEXT NOT NULL CHECK (length(trim(idempotency_ref)) > 0),
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
      CHECK (length(proposal_ref)=36 AND substr(proposal_ref,1,4)='aop_' AND substr(proposal_ref,5) NOT GLOB '*[^0-9a-f]*'),
      CHECK ((expected_owner_version = 0 AND expected_owner_event_ref IS NULL AND expected_owner_ref IS NULL) OR (expected_owner_version > 0 AND expected_owner_event_ref IS NOT NULL))
    );
    CREATE INDEX idx_owner_proposals_entity ON bookkeeping_system_owner_proposals(accounting_entity_ref, created_at);
    CREATE TABLE bookkeeping_system_owner_proposal_decisions (
      proposal_decision_ref TEXT PRIMARY KEY NOT NULL DEFAULT ('aod_' || lower(hex(randomblob(16)))),
      proposal_ref TEXT NOT NULL UNIQUE REFERENCES bookkeeping_system_owner_proposals(proposal_ref) ON DELETE RESTRICT ON UPDATE RESTRICT,
      decision TEXT NOT NULL CHECK (decision IN ('APPROVED','REJECTED')),
      checker_principal_ref TEXT NOT NULL CHECK (length(trim(checker_principal_ref)) > 0),
      checker_role TEXT NOT NULL CHECK (length(trim(checker_role)) > 0 AND checker_role <> 'admin'),
      checker_duty TEXT NOT NULL CHECK (checker_duty = 'operator'),
      checker_capability TEXT NOT NULL CHECK (checker_capability = 'legal_entity.owner.approve'),
      reason TEXT NOT NULL CHECK (length(trim(reason)) BETWEEN 1 AND 500),
      decided_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
      CHECK (length(proposal_decision_ref)=36 AND substr(proposal_decision_ref,1,4)='aod_' AND substr(proposal_decision_ref,5) NOT GLOB '*[^0-9a-f]*')
    );
    CREATE VIEW bookkeeping_system_owner_proposals_current AS
      SELECT p.*, d.proposal_decision_ref, d.decision, d.checker_principal_ref,
             d.checker_role, d.checker_duty, d.checker_capability,
             d.reason AS decision_reason, d.decided_at
      FROM bookkeeping_system_owner_proposals p
      LEFT JOIN bookkeeping_system_owner_proposal_decisions d ON d.proposal_ref = p.proposal_ref;
    CREATE TABLE accounting_entity_lifecycle_proposals (
      lifecycle_proposal_ref TEXT PRIMARY KEY NOT NULL DEFAULT ('alp_' || lower(hex(randomblob(16)))),
      bookkeeping_system_ref TEXT NOT NULL CHECK (length(trim(bookkeeping_system_ref)) > 0),
      accounting_entity_ref TEXT NOT NULL REFERENCES accounting_entities(accounting_entity_ref) ON DELETE RESTRICT ON UPDATE RESTRICT,
      event_type TEXT NOT NULL CHECK (event_type IN ('ARCHIVED','REACTIVATED','SUPERSEDED')),
      related_accounting_entity_ref TEXT REFERENCES accounting_entities(accounting_entity_ref) ON DELETE RESTRICT ON UPDATE RESTRICT,
      effective_at TEXT NOT NULL,
      claim_ref TEXT NOT NULL CHECK (length(trim(claim_ref)) > 0),
      verification_decision_ref TEXT NOT NULL CHECK (length(trim(verification_decision_ref)) > 0),
      expected_lifecycle_event_ref TEXT REFERENCES accounting_entity_lifecycle_events(lifecycle_event_ref) ON DELETE RESTRICT ON UPDATE RESTRICT,
      reason TEXT NOT NULL CHECK (length(trim(reason)) BETWEEN 1 AND 500),
      maker_principal_ref TEXT NOT NULL CHECK (length(trim(maker_principal_ref)) > 0),
      maker_role TEXT NOT NULL CHECK (length(trim(maker_role)) > 0 AND maker_role <> 'admin'),
      maker_duty TEXT NOT NULL CHECK (maker_duty = 'operator'),
      maker_capability TEXT NOT NULL CHECK (maker_capability = 'legal_entity.owner.propose'),
      request_id TEXT NOT NULL CHECK (length(trim(request_id)) > 0),
      correlation_id TEXT NOT NULL CHECK (length(trim(correlation_id)) > 0),
      idempotency_ref TEXT NOT NULL CHECK (length(trim(idempotency_ref)) > 0),
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
      CHECK (length(lifecycle_proposal_ref)=36 AND substr(lifecycle_proposal_ref,1,4)='alp_' AND substr(lifecycle_proposal_ref,5) NOT GLOB '*[^0-9a-f]*'),
      CHECK ((event_type='SUPERSEDED' AND related_accounting_entity_ref IS NOT NULL AND related_accounting_entity_ref<>accounting_entity_ref)
        OR (event_type IN ('ARCHIVED','REACTIVATED') AND related_accounting_entity_ref IS NULL))
    );
    CREATE INDEX idx_entity_lifecycle_proposals_entity ON accounting_entity_lifecycle_proposals(accounting_entity_ref,created_at);
    CREATE TABLE accounting_entity_lifecycle_proposal_decisions (
      lifecycle_decision_ref TEXT PRIMARY KEY NOT NULL DEFAULT ('ald_' || lower(hex(randomblob(16)))),
      lifecycle_proposal_ref TEXT NOT NULL UNIQUE REFERENCES accounting_entity_lifecycle_proposals(lifecycle_proposal_ref) ON DELETE RESTRICT ON UPDATE RESTRICT,
      decision TEXT NOT NULL CHECK (decision IN ('APPROVED','REJECTED')),
      checker_principal_ref TEXT NOT NULL CHECK (length(trim(checker_principal_ref)) > 0),
      checker_role TEXT NOT NULL CHECK (length(trim(checker_role)) > 0 AND checker_role <> 'admin'),
      checker_duty TEXT NOT NULL CHECK (checker_duty = 'operator'),
      checker_capability TEXT NOT NULL CHECK (checker_capability = 'legal_entity.owner.approve'),
      reason TEXT NOT NULL CHECK (length(trim(reason)) BETWEEN 1 AND 500),
      decided_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
      CHECK (length(lifecycle_decision_ref)=36 AND substr(lifecycle_decision_ref,1,4)='ald_' AND substr(lifecycle_decision_ref,5) NOT GLOB '*[^0-9a-f]*')
    );
    CREATE VIEW accounting_entity_lifecycle_proposals_current AS
      SELECT p.*, d.lifecycle_decision_ref, d.decision, d.checker_principal_ref,
             d.checker_role, d.checker_duty, d.checker_capability,
             d.reason AS decision_reason, d.decided_at
      FROM accounting_entity_lifecycle_proposals p
      LEFT JOIN accounting_entity_lifecycle_proposal_decisions d
        ON d.lifecycle_proposal_ref = p.lifecycle_proposal_ref;
    CREATE TRIGGER trg_entity_lifecycle_decision_guard
    BEFORE INSERT ON accounting_entity_lifecycle_proposal_decisions
    WHEN NOT EXISTS (
      SELECT 1 FROM accounting_entity_lifecycle_proposals p
      WHERE p.lifecycle_proposal_ref = NEW.lifecycle_proposal_ref
        AND p.maker_principal_ref <> NEW.checker_principal_ref
    )
    BEGIN SELECT RAISE(ABORT, 'Entity lifecycle proposal requires a distinct maker and checker'); END;
    CREATE TRIGGER trg_entity_lifecycle_proposals_no_update
    BEFORE UPDATE ON accounting_entity_lifecycle_proposals
    BEGIN SELECT RAISE(ABORT, 'Entity lifecycle proposals are immutable'); END;
    CREATE TRIGGER trg_entity_lifecycle_proposals_no_delete
    BEFORE DELETE ON accounting_entity_lifecycle_proposals
    BEGIN SELECT RAISE(ABORT, 'Entity lifecycle proposals cannot be deleted'); END;
    CREATE TRIGGER trg_entity_lifecycle_decisions_no_update
    BEFORE UPDATE ON accounting_entity_lifecycle_proposal_decisions
    BEGIN SELECT RAISE(ABORT, 'Entity lifecycle proposal decisions are immutable'); END;
    CREATE TRIGGER trg_entity_lifecycle_decisions_no_delete
    BEFORE DELETE ON accounting_entity_lifecycle_proposal_decisions
    BEGIN SELECT RAISE(ABORT, 'Entity lifecycle proposal decisions cannot be deleted'); END;
    CREATE TRIGGER trg_owner_proposal_decision_guard
    BEFORE INSERT ON bookkeeping_system_owner_proposal_decisions
    WHEN NOT EXISTS (
      SELECT 1 FROM bookkeeping_system_owner_proposals p
      WHERE p.proposal_ref = NEW.proposal_ref
        AND p.maker_principal_ref <> NEW.checker_principal_ref
    )
    BEGIN SELECT RAISE(ABORT, 'Owner proposal requires a distinct maker and checker'); END;
    CREATE TRIGGER trg_owner_proposals_no_update
    BEFORE UPDATE ON bookkeeping_system_owner_proposals
    BEGIN SELECT RAISE(ABORT, 'Owner proposals are immutable'); END;
    CREATE TRIGGER trg_owner_proposals_no_delete
    BEFORE DELETE ON bookkeeping_system_owner_proposals
    BEGIN SELECT RAISE(ABORT, 'Owner proposals cannot be deleted'); END;
    CREATE TRIGGER trg_owner_proposal_decisions_no_update
    BEFORE UPDATE ON bookkeeping_system_owner_proposal_decisions
    BEGIN SELECT RAISE(ABORT, 'Owner proposal decisions are immutable'); END;
    CREATE TRIGGER trg_owner_proposal_decisions_no_delete
    BEFORE DELETE ON bookkeeping_system_owner_proposal_decisions
    BEGIN SELECT RAISE(ABORT, 'Owner proposal decisions cannot be deleted'); END;
    CREATE TRIGGER trg_entity_metadata_supersession_guard
    BEFORE INSERT ON accounting_entity_descriptive_metadata
    WHEN (NEW.version = 1 AND NEW.supersedes_event_ref IS NOT NULL)
      OR (NEW.version > 1 AND NOT EXISTS (
        SELECT 1 FROM accounting_entity_descriptive_metadata previous
        WHERE previous.metadata_event_ref = NEW.supersedes_event_ref
          AND previous.accounting_entity_ref = NEW.accounting_entity_ref
          AND previous.version = NEW.version - 1
      ))
    BEGIN
      SELECT RAISE(ABORT, 'Descriptive metadata must extend the entity version chain.');
    END;
    CREATE TRIGGER trg_entity_metadata_no_update
    BEFORE UPDATE ON accounting_entity_descriptive_metadata
    BEGIN SELECT RAISE(ABORT, 'Entity descriptive metadata is append-only'); END;
    CREATE TRIGGER trg_entity_metadata_no_delete
    BEFORE DELETE ON accounting_entity_descriptive_metadata
    BEGIN SELECT RAISE(ABORT, 'Entity descriptive metadata cannot be deleted'); END;
  `);
  ensureLegacyReviewTable(db);
}

function ensureLegacyReviewTable(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS legacy_ownership_review_records (
      review_ref TEXT PRIMARY KEY NOT NULL DEFAULT ('alr_' || lower(hex(randomblob(16)))),
      bookkeeping_system_ref TEXT NOT NULL CHECK (length(trim(bookkeeping_system_ref)) > 0),
      legacy_scope_ref TEXT NOT NULL CHECK (length(trim(legacy_scope_ref)) BETWEEN 1 AND 160),
      classification TEXT NOT NULL CHECK (classification IN (
        'UNASSIGNED','CONFLICTING','AMBIGUOUS','DUPLICATE_CANDIDATE',
        'MISSING_EVIDENCE','REJECTED_MAPPING','EVIDENCE_BACKED_CANDIDATE'
      )),
      disposition TEXT NOT NULL CHECK (disposition IN (
        'REMAIN_UNASSIGNED','BLOCKED_CONFLICT','NEEDS_INDEPENDENT_EVIDENCE',
        'REJECTED','READY_FOR_OWNER_PROPOSAL'
      )),
      candidate_accounting_entity_ref TEXT REFERENCES accounting_entities(accounting_entity_ref) ON DELETE RESTRICT ON UPDATE RESTRICT,
      claim_ref TEXT,
      verification_decision_ref TEXT,
      mapping_decision_ref TEXT,
      reviewer_principal_ref TEXT NOT NULL CHECK (length(trim(reviewer_principal_ref)) > 0),
      reviewer_role TEXT NOT NULL CHECK (length(trim(reviewer_role)) > 0 AND reviewer_role <> 'admin'),
      reviewer_duty TEXT NOT NULL CHECK (reviewer_duty = 'operator'),
      reviewer_capability TEXT NOT NULL CHECK (reviewer_capability = 'legal_entity.owner.approve'),
      reason TEXT NOT NULL CHECK (length(trim(reason)) BETWEEN 1 AND 500),
      request_id TEXT NOT NULL CHECK (length(trim(request_id)) > 0),
      correlation_id TEXT NOT NULL CHECK (length(trim(correlation_id)) > 0),
      idempotency_ref TEXT NOT NULL CHECK (length(trim(idempotency_ref)) > 0),
      recorded_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
      CHECK (length(review_ref)=36 AND substr(review_ref,1,4)='alr_' AND substr(review_ref,5) NOT GLOB '*[^0-9a-f]*'),
      CHECK (
        (disposition = 'READY_FOR_OWNER_PROPOSAL'
          AND classification = 'EVIDENCE_BACKED_CANDIDATE'
          AND candidate_accounting_entity_ref IS NOT NULL
          AND claim_ref IS NOT NULL AND length(trim(claim_ref)) > 0
          AND verification_decision_ref IS NOT NULL AND length(trim(verification_decision_ref)) > 0
          AND mapping_decision_ref IS NOT NULL AND length(trim(mapping_decision_ref)) > 0)
        OR (disposition <> 'READY_FOR_OWNER_PROPOSAL')
      )
    );
    CREATE INDEX IF NOT EXISTS idx_legacy_reviews_system
      ON legacy_ownership_review_records(bookkeeping_system_ref, recorded_at);
    CREATE TRIGGER IF NOT EXISTS trg_legacy_reviews_no_update
    BEFORE UPDATE ON legacy_ownership_review_records
    BEGIN SELECT RAISE(ABORT, 'Legacy ownership review records are immutable'); END;
    CREATE TRIGGER IF NOT EXISTS trg_legacy_reviews_no_delete
    BEFORE DELETE ON legacy_ownership_review_records
    BEGIN SELECT RAISE(ABORT, 'Legacy ownership review records cannot be deleted'); END;
  `);
}

export function ensureLegalEntityAdminSchemaV1(db) {
  if (!db || typeof db.exec !== 'function' || typeof db.prepare !== 'function') {
    throw new TypeError('An ERP SQLite database connection is required.');
  }
  db.exec('PRAGMA foreign_keys = ON;');
  let inTransaction = false;
  try {
    db.exec('BEGIN IMMEDIATE;');
    inTransaction = true;
    let tables = objectNames(db, 'table');
    if (!tables.has('accounting_entities')) {
      throw new Error('Canonical legal-entity registry schema must be installed before administration schema.');
    }
    if (!tables.has(MIGRATIONS)) {
      if (tables.has('accounting_entity_descriptive_metadata')) {
        throw new Error('Unregistered partial legal-entity administration schema; refusing automatic repair.');
      }
      db.exec('CREATE TABLE ' + MIGRATIONS + ' (version INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE, applied_at TEXT NOT NULL)');
    }
    const applied = db.prepare('SELECT version,name FROM ' + MIGRATIONS + ' ORDER BY version').all();
    if (applied.length) {
      if (applied.length !== 1 || Number(applied[0].version) !== VERSION || applied[0].name !== NAME) {
        throw new Error('Unknown or incompatible legal-entity administration migration history; refusing automatic repair.');
      }
      if (!tables.has('legacy_ownership_review_records')) {
        ensureLegacyReviewTable(db);
      }
      verify(db);
      db.exec('COMMIT;');
      inTransaction = false;
      return { version: VERSION, applied: false };
    }
    tables = objectNames(db, 'table');
    if (tables.has('accounting_entity_descriptive_metadata')) {
      throw new Error('Unregistered partial legal-entity administration schema; refusing automatic repair.');
    }
    createSchema(db);
    db.prepare('INSERT INTO ' + MIGRATIONS + ' (version,name,applied_at) VALUES (?,?,strftime(\'%Y-%m-%dT%H:%M:%fZ\',\'now\'))')
      .run(VERSION, NAME);
    verify(db);
    db.exec('COMMIT;');
    inTransaction = false;
    return { version: VERSION, applied: true };
  } catch (error) {
    if (inTransaction) {
      try { db.exec('ROLLBACK;'); } catch { /* preserve original error */ }
    }
    throw error;
  }
}
