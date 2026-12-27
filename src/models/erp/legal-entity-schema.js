const VERSION = 1;
const NAME = 'legal-entity-registry-v1';
const MIGRATIONS = 'erp_legal_entity_schema_migrations';
const TABLES = [
  'accounting_entities',
  'accounting_entity_basis_relationships',
  'accounting_entity_basis_evidence_refs',
  'accounting_entity_lifecycle_events',
  'accounting_entity_lineage',
  'bookkeeping_system_owner_history',
  'bookkeeping_system_accounting_entity',
];
const TRIGGERS = [
  'trg_accounting_entities_no_update', 'trg_accounting_entities_no_delete',
  'trg_accounting_entity_basis_supersession_guard',
  'trg_accounting_entity_basis_no_update', 'trg_accounting_entity_basis_no_delete',
  'trg_accounting_entity_basis_evidence_no_update', 'trg_accounting_entity_basis_evidence_no_delete',
  'trg_accounting_entity_lifecycle_supersession_guard',
  'trg_accounting_entity_lifecycle_no_update', 'trg_accounting_entity_lifecycle_no_delete',
  'trg_accounting_entity_lineage_no_update', 'trg_accounting_entity_lineage_no_delete',
  'trg_accounting_entity_lineage_no_cycle',
  'trg_bookkeeping_owner_history_basis_guard', 'trg_bookkeeping_owner_history_effective_unique',
  'trg_bookkeeping_owner_history_chain_guard',
  'trg_bookkeeping_owner_history_no_update', 'trg_bookkeeping_owner_history_no_delete',
  'trg_bookkeeping_system_owner_insert_guard', 'trg_bookkeeping_system_owner_update_guard',
  'trg_bookkeeping_system_owner_delete_guard',
];

function names(db, type) {
  return new Set(db.prepare("SELECT name FROM sqlite_master WHERE type = ?").all(type)
    .map((row) => String(row.name)));
}

function verify(db) {
  const tables = names(db, 'table');
  const missingTables = [MIGRATIONS, ...TABLES].filter((name) => !tables.has(name));
  if (missingTables.length) throw new Error('Legal-entity schema is incomplete: ' + missingTables.join(', '));
  const marker = db.prepare('SELECT version, name FROM ' + MIGRATIONS + ' WHERE version = ?').get(VERSION);
  if (!marker || marker.name !== NAME) throw new Error('Legal-entity schema migration marker is missing or incompatible.');
  const triggers = names(db, 'trigger');
  const missingTriggers = TRIGGERS.filter((name) => !triggers.has(name));
  if (missingTriggers.length) throw new Error('Legal-entity schema guards are missing: ' + missingTriggers.join(', '));
  const columns = new Set(db.prepare('PRAGMA table_info(bookkeeping_system_accounting_entity)').all()
    .map((row) => String(row.name)));
  for (const column of ['id', 'accounting_entity_ref', 'owner_event_ref', 'version', 'updated_at']) {
    if (!columns.has(column)) throw new Error('Legal-entity system-owner column is missing: ' + column);
  }
  const basisColumns = new Set(db.prepare('PRAGMA table_info(accounting_entity_basis_relationships)').all()
    .map((row) => String(row.name)));
  for (const column of [
    'accounting_entity_ref', 'subject_kind', 'subject_ref', 'jurisdiction_profile_ref',
    'profile_version', 'legal_form_ref', 'legal_form_version', 'identifier_assignment_ref',
    'identifier_type_ref', 'identifier_type_version', 'claim_ref', 'claim_version',
    'verification_decision_ref', 'valid_from', 'valid_to', 'recorded_at',
  ]) {
    if (!basisColumns.has(column)) throw new Error('Legal-entity basis column is missing: ' + column);
  }
  const ownerHistoryColumns = new Set(db.prepare('PRAGMA table_info(bookkeeping_system_owner_history)').all()
    .map((row) => String(row.name)));
  for (const column of [
    'event_type', 'accounting_entity_ref', 'effective_at', 'recorded_at',
    'actor_principal_ref', 'approver_principal_ref', 'reason',
    'claim_ref', 'verification_decision_ref', 'supersedes_event_ref',
  ]) {
    if (!ownerHistoryColumns.has(column)) throw new Error('System-owner history column is missing: ' + column);
  }
  const ownerView = db.prepare("SELECT 1 AS present FROM sqlite_master WHERE type = 'view' AND name = ?")
    .get('bookkeeping_system_accounting_entity_owner');
  if (!ownerView) throw new Error('System-owner projection view is missing.');
  const indexes = names(db, 'index');
  for (const index of ['uq_accounting_entity_basis_supersession', 'uq_bookkeeping_owner_event_supersession']) {
    if (!indexes.has(index)) throw new Error('Legal-entity integrity index is missing: ' + index);
  }
  const forbiddenOwnerTables = ['ledger_accounting_entity_owners', 'ledger_owner_history'];
  const presentForbidden = forbiddenOwnerTables.filter((name) => tables.has(name));
  if (presentForbidden.length) throw new Error('Independent per-ledger ownership tables are prohibited: ' + presentForbidden.join(', '));
  const violations = db.prepare('PRAGMA foreign_key_check').all();
  if (violations.length) throw new Error('Legal-entity schema foreign-key check failed: ' + JSON.stringify(violations));
}

function createSchema(db) {
  const ddl = [
    "CREATE TABLE accounting_entities (accounting_entity_ref TEXT PRIMARY KEY NOT NULL DEFAULT ('ae_' || lower(hex(randomblob(16)))), created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')), CHECK(length(accounting_entity_ref)=35 AND substr(accounting_entity_ref,1,3)='ae_' AND substr(accounting_entity_ref,4) NOT GLOB '*[^0-9a-f]*'))",
    "CREATE TABLE accounting_entity_basis_relationships (basis_relationship_ref TEXT PRIMARY KEY NOT NULL DEFAULT ('aeb_' || lower(hex(randomblob(16)))), accounting_entity_ref TEXT NOT NULL REFERENCES accounting_entities(accounting_entity_ref) ON DELETE RESTRICT ON UPDATE RESTRICT, subject_kind TEXT NOT NULL CHECK(subject_kind IN ('LEGAL_PERSON','LEGAL_ARRANGEMENT')), subject_ref TEXT NOT NULL CHECK(length(trim(subject_ref))>0), jurisdiction_profile_ref TEXT NOT NULL, profile_version TEXT NOT NULL, legal_form_ref TEXT NOT NULL, legal_form_version TEXT NOT NULL, authority_ref TEXT NOT NULL, authority_version TEXT NOT NULL, verification_channel_ref TEXT NOT NULL, channel_version TEXT NOT NULL, verifier_eligibility_rule_ref TEXT NOT NULL, rule_version TEXT NOT NULL, identifier_assignment_ref TEXT, identifier_type_ref TEXT, identifier_type_version TEXT, claim_ref TEXT NOT NULL, claim_version TEXT NOT NULL, verification_decision_ref TEXT NOT NULL, valid_from TEXT NOT NULL, valid_to TEXT, recorded_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')), actor_principal_ref TEXT NOT NULL, reason TEXT NOT NULL, supersedes_relationship_ref TEXT REFERENCES accounting_entity_basis_relationships(basis_relationship_ref) ON DELETE RESTRICT ON UPDATE RESTRICT, CHECK(valid_to IS NULL OR valid_to>valid_from), CHECK((identifier_assignment_ref IS NULL AND identifier_type_ref IS NULL AND identifier_type_version IS NULL) OR (identifier_assignment_ref IS NOT NULL AND identifier_type_ref IS NOT NULL AND identifier_type_version IS NOT NULL)), CHECK(length(basis_relationship_ref)=36 AND substr(basis_relationship_ref,1,4)='aeb_' AND substr(basis_relationship_ref,5) NOT GLOB '*[^0-9a-f]*'))",
    "CREATE UNIQUE INDEX uq_accounting_entity_basis_supersession ON accounting_entity_basis_relationships(supersedes_relationship_ref) WHERE supersedes_relationship_ref IS NOT NULL",
    "CREATE INDEX idx_accounting_entity_basis_current ON accounting_entity_basis_relationships(accounting_entity_ref,valid_from,valid_to)",
    "CREATE TABLE accounting_entity_basis_evidence_refs (basis_evidence_ref TEXT PRIMARY KEY NOT NULL DEFAULT ('aee_' || lower(hex(randomblob(16)))), basis_relationship_ref TEXT NOT NULL REFERENCES accounting_entity_basis_relationships(basis_relationship_ref) ON DELETE RESTRICT ON UPDATE RESTRICT, evidence_document_ref TEXT NOT NULL, evidence_role_ref TEXT NOT NULL, evidence_role_version TEXT NOT NULL, recorded_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')), UNIQUE(basis_relationship_ref,evidence_document_ref,evidence_role_ref))",
    "CREATE TABLE accounting_entity_lifecycle_events (lifecycle_event_ref TEXT PRIMARY KEY NOT NULL DEFAULT ('ael_' || lower(hex(randomblob(16)))), accounting_entity_ref TEXT NOT NULL REFERENCES accounting_entities(accounting_entity_ref) ON DELETE RESTRICT ON UPDATE RESTRICT, event_type TEXT NOT NULL CHECK(event_type IN ('ARCHIVED','REACTIVATED','SUPERSEDED')), effective_at TEXT NOT NULL, recorded_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')), actor_principal_ref TEXT NOT NULL, approver_principal_ref TEXT NOT NULL, reason TEXT NOT NULL, claim_ref TEXT, verification_decision_ref TEXT, related_accounting_entity_ref TEXT REFERENCES accounting_entities(accounting_entity_ref) ON DELETE RESTRICT ON UPDATE RESTRICT, supersedes_event_ref TEXT REFERENCES accounting_entity_lifecycle_events(lifecycle_event_ref) ON DELETE RESTRICT ON UPDATE RESTRICT, CHECK(actor_principal_ref<>approver_principal_ref), CHECK((event_type='SUPERSEDED' AND related_accounting_entity_ref IS NOT NULL) OR (event_type IN ('ARCHIVED','REACTIVATED') AND related_accounting_entity_ref IS NULL)), CHECK((claim_ref IS NULL AND verification_decision_ref IS NULL) OR (claim_ref IS NOT NULL AND verification_decision_ref IS NOT NULL)))",
    "CREATE UNIQUE INDEX uq_accounting_entity_lifecycle_supersession ON accounting_entity_lifecycle_events(supersedes_event_ref) WHERE supersedes_event_ref IS NOT NULL",
    "CREATE INDEX idx_accounting_entity_lifecycle_entity ON accounting_entity_lifecycle_events(accounting_entity_ref,effective_at,recorded_at)",
    "CREATE TABLE accounting_entity_lineage (lineage_relationship_ref TEXT PRIMARY KEY NOT NULL DEFAULT ('aer_' || lower(hex(randomblob(16)))), predecessor_accounting_entity_ref TEXT NOT NULL REFERENCES accounting_entities(accounting_entity_ref) ON DELETE RESTRICT ON UPDATE RESTRICT, successor_accounting_entity_ref TEXT NOT NULL REFERENCES accounting_entities(accounting_entity_ref) ON DELETE RESTRICT ON UPDATE RESTRICT, relationship_type_ref TEXT NOT NULL, relationship_type_version TEXT NOT NULL, effective_at TEXT NOT NULL, recorded_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')), actor_principal_ref TEXT NOT NULL, approver_principal_ref TEXT NOT NULL, reason TEXT NOT NULL, verification_decision_ref TEXT NOT NULL, CHECK(predecessor_accounting_entity_ref<>successor_accounting_entity_ref), CHECK(actor_principal_ref<>approver_principal_ref), UNIQUE(predecessor_accounting_entity_ref,successor_accounting_entity_ref))",
    "CREATE TABLE bookkeeping_system_owner_history (owner_event_ref TEXT PRIMARY KEY NOT NULL DEFAULT ('aow_' || lower(hex(randomblob(16)))), event_type TEXT NOT NULL CHECK(event_type IN ('ASSIGNMENT','REVOCATION','CORRECTION')), accounting_entity_ref TEXT REFERENCES accounting_entities(accounting_entity_ref) ON DELETE RESTRICT ON UPDATE RESTRICT, effective_at TEXT NOT NULL, recorded_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')), actor_principal_ref TEXT NOT NULL, approver_principal_ref TEXT NOT NULL, reason TEXT NOT NULL, claim_ref TEXT NOT NULL, verification_decision_ref TEXT NOT NULL, supersedes_event_ref TEXT REFERENCES bookkeeping_system_owner_history(owner_event_ref) ON DELETE RESTRICT ON UPDATE RESTRICT, CHECK(actor_principal_ref<>approver_principal_ref), CHECK((event_type='ASSIGNMENT' AND accounting_entity_ref IS NOT NULL) OR (event_type='CORRECTION' AND accounting_entity_ref IS NOT NULL AND supersedes_event_ref IS NOT NULL) OR (event_type='REVOCATION' AND accounting_entity_ref IS NULL AND supersedes_event_ref IS NOT NULL)))",
    "CREATE UNIQUE INDEX uq_bookkeeping_owner_event_supersession ON bookkeeping_system_owner_history(supersedes_event_ref) WHERE supersedes_event_ref IS NOT NULL",
    "CREATE INDEX idx_bookkeeping_owner_event_effective ON bookkeeping_system_owner_history(effective_at,recorded_at)",
    "CREATE TABLE bookkeeping_system_accounting_entity (id INTEGER PRIMARY KEY CHECK(id=1), accounting_entity_ref TEXT NOT NULL REFERENCES accounting_entities(accounting_entity_ref) ON DELETE RESTRICT ON UPDATE RESTRICT, owner_event_ref TEXT NOT NULL UNIQUE REFERENCES bookkeeping_system_owner_history(owner_event_ref) ON DELETE RESTRICT ON UPDATE RESTRICT, version INTEGER NOT NULL DEFAULT 1 CHECK(version>0), updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')))",
    "CREATE VIEW bookkeeping_system_accounting_entity_owner AS SELECT accounting_entity_ref,owner_event_ref,version,updated_at FROM bookkeeping_system_accounting_entity WHERE id=1",
    "CREATE TRIGGER trg_accounting_entities_no_update BEFORE UPDATE ON accounting_entities BEGIN SELECT RAISE(ABORT,'Canonical accounting-entity identity is immutable'); END",
    "CREATE TRIGGER trg_accounting_entities_no_delete BEFORE DELETE ON accounting_entities BEGIN SELECT RAISE(ABORT,'Canonical accounting-entity identity cannot be deleted'); END",
    "CREATE TRIGGER trg_accounting_entity_basis_supersession_guard BEFORE INSERT ON accounting_entity_basis_relationships WHEN NEW.supersedes_relationship_ref IS NOT NULL AND NOT EXISTS (SELECT 1 FROM accounting_entity_basis_relationships previous WHERE previous.basis_relationship_ref=NEW.supersedes_relationship_ref AND previous.accounting_entity_ref=NEW.accounting_entity_ref AND previous.subject_kind=NEW.subject_kind AND previous.subject_ref=NEW.subject_ref) BEGIN SELECT RAISE(ABORT,'Legal-basis correction must supersede a record for the same entity and typed subject'); END",
    "CREATE TRIGGER trg_accounting_entity_basis_no_update BEFORE UPDATE ON accounting_entity_basis_relationships BEGIN SELECT RAISE(ABORT,'Legal-basis history is append-only'); END",
    "CREATE TRIGGER trg_accounting_entity_basis_no_delete BEFORE DELETE ON accounting_entity_basis_relationships BEGIN SELECT RAISE(ABORT,'Legal-basis history cannot be deleted'); END",
    "CREATE TRIGGER trg_accounting_entity_basis_evidence_no_update BEFORE UPDATE ON accounting_entity_basis_evidence_refs BEGIN SELECT RAISE(ABORT,'Evidence references are append-only'); END",
    "CREATE TRIGGER trg_accounting_entity_basis_evidence_no_delete BEFORE DELETE ON accounting_entity_basis_evidence_refs BEGIN SELECT RAISE(ABORT,'Evidence references cannot be deleted'); END",
    "CREATE TRIGGER trg_accounting_entity_lifecycle_supersession_guard BEFORE INSERT ON accounting_entity_lifecycle_events WHEN NEW.supersedes_event_ref IS NOT NULL AND NOT EXISTS (SELECT 1 FROM accounting_entity_lifecycle_events previous WHERE previous.lifecycle_event_ref=NEW.supersedes_event_ref AND previous.accounting_entity_ref=NEW.accounting_entity_ref) BEGIN SELECT RAISE(ABORT,'Lifecycle correction must supersede an event for the same entity'); END",
    "CREATE TRIGGER trg_accounting_entity_lifecycle_no_update BEFORE UPDATE ON accounting_entity_lifecycle_events BEGIN SELECT RAISE(ABORT,'Entity lifecycle history is append-only'); END",
    "CREATE TRIGGER trg_accounting_entity_lifecycle_no_delete BEFORE DELETE ON accounting_entity_lifecycle_events BEGIN SELECT RAISE(ABORT,'Entity lifecycle history cannot be deleted'); END",
    "CREATE TRIGGER trg_accounting_entity_lineage_no_update BEFORE UPDATE ON accounting_entity_lineage BEGIN SELECT RAISE(ABORT,'Entity lineage is append-only'); END",
    "CREATE TRIGGER trg_accounting_entity_lineage_no_delete BEFORE DELETE ON accounting_entity_lineage BEGIN SELECT RAISE(ABORT,'Entity lineage cannot be deleted'); END",
    "CREATE TRIGGER trg_accounting_entity_lineage_no_cycle BEFORE INSERT ON accounting_entity_lineage WHEN EXISTS (WITH RECURSIVE reachable(entity_ref) AS (SELECT NEW.successor_accounting_entity_ref UNION SELECT l.successor_accounting_entity_ref FROM accounting_entity_lineage l JOIN reachable r ON l.predecessor_accounting_entity_ref=r.entity_ref) SELECT 1 FROM reachable WHERE entity_ref=NEW.predecessor_accounting_entity_ref) BEGIN SELECT RAISE(ABORT,'Entity lineage cannot contain a cycle'); END",
    "CREATE TRIGGER trg_bookkeeping_owner_history_basis_guard BEFORE INSERT ON bookkeeping_system_owner_history WHEN NEW.event_type IN ('ASSIGNMENT','CORRECTION') AND NOT EXISTS (SELECT 1 FROM accounting_entity_basis_relationships b WHERE b.accounting_entity_ref=NEW.accounting_entity_ref AND b.claim_ref=NEW.claim_ref AND b.verification_decision_ref=NEW.verification_decision_ref AND b.valid_from<=NEW.effective_at AND (b.valid_to IS NULL OR b.valid_to>NEW.effective_at)) BEGIN SELECT RAISE(ABORT,'System owner assignment requires a matching effective legal-basis relationship and verification decision'); END",
    "CREATE TRIGGER trg_bookkeeping_owner_history_effective_unique BEFORE INSERT ON bookkeeping_system_owner_history WHEN EXISTS (SELECT 1 FROM bookkeeping_system_owner_history existing WHERE existing.effective_at=NEW.effective_at AND (NEW.supersedes_event_ref IS NULL OR existing.owner_event_ref<>NEW.supersedes_event_ref) AND NOT EXISTS (SELECT 1 FROM bookkeeping_system_owner_history successor WHERE successor.supersedes_event_ref=existing.owner_event_ref)) BEGIN SELECT RAISE(ABORT,'Only one unsuperseded system ownership event may exist at an effective instant'); END",
    "CREATE TRIGGER trg_bookkeeping_owner_history_chain_guard BEFORE INSERT ON bookkeeping_system_owner_history WHEN (NOT EXISTS (SELECT 1 FROM bookkeeping_system_owner_history) AND NEW.supersedes_event_ref IS NOT NULL) OR (EXISTS (SELECT 1 FROM bookkeeping_system_owner_history) AND NEW.supersedes_event_ref IS NOT (SELECT latest.owner_event_ref FROM bookkeeping_system_owner_history latest WHERE NOT EXISTS (SELECT 1 FROM bookkeeping_system_owner_history successor WHERE successor.supersedes_event_ref=latest.owner_event_ref) ORDER BY latest.recorded_at DESC LIMIT 1)) OR (NEW.event_type<>'CORRECTION' AND EXISTS (SELECT 1 FROM bookkeeping_system_owner_history previous WHERE previous.owner_event_ref=NEW.supersedes_event_ref AND NEW.effective_at<=previous.effective_at)) BEGIN SELECT RAISE(ABORT,'Ownership history must extend one chronological event chain; only corrections may backdate'); END",
    "CREATE TRIGGER trg_bookkeeping_owner_history_no_update BEFORE UPDATE ON bookkeeping_system_owner_history BEGIN SELECT RAISE(ABORT,'System ownership history is append-only'); END",
    "CREATE TRIGGER trg_bookkeeping_owner_history_no_delete BEFORE DELETE ON bookkeeping_system_owner_history BEGIN SELECT RAISE(ABORT,'System ownership history cannot be deleted'); END",
    "CREATE TRIGGER trg_bookkeeping_system_owner_insert_guard BEFORE INSERT ON bookkeeping_system_accounting_entity WHEN NOT EXISTS (SELECT 1 FROM bookkeeping_system_owner_history e WHERE e.owner_event_ref=NEW.owner_event_ref AND e.event_type IN ('ASSIGNMENT','CORRECTION') AND e.accounting_entity_ref=NEW.accounting_entity_ref AND e.effective_at<=strftime('%Y-%m-%dT%H:%M:%fZ','now') AND NOT EXISTS (SELECT 1 FROM bookkeeping_system_owner_history successor WHERE successor.supersedes_event_ref=e.owner_event_ref)) BEGIN SELECT RAISE(ABORT,'System owner requires matching latest effective ownership event'); END",
    "CREATE TRIGGER trg_bookkeeping_system_owner_update_guard BEFORE UPDATE ON bookkeeping_system_accounting_entity WHEN NEW.id<>OLD.id OR NEW.version<>OLD.version+1 OR NOT EXISTS (SELECT 1 FROM bookkeeping_system_owner_history e WHERE e.owner_event_ref=NEW.owner_event_ref AND e.event_type IN ('ASSIGNMENT','CORRECTION') AND e.accounting_entity_ref=NEW.accounting_entity_ref AND e.supersedes_event_ref=OLD.owner_event_ref AND e.effective_at<=strftime('%Y-%m-%dT%H:%M:%fZ','now') AND NOT EXISTS (SELECT 1 FROM bookkeeping_system_owner_history successor WHERE successor.supersedes_event_ref=e.owner_event_ref)) BEGIN SELECT RAISE(ABORT,'System owner change requires matching latest superseding event and next version'); END",
    "CREATE TRIGGER trg_bookkeeping_system_owner_delete_guard BEFORE DELETE ON bookkeeping_system_accounting_entity WHEN NOT EXISTS (SELECT 1 FROM bookkeeping_system_owner_history e WHERE e.event_type='REVOCATION' AND e.supersedes_event_ref=OLD.owner_event_ref AND e.effective_at<=strftime('%Y-%m-%dT%H:%M:%fZ','now') AND NOT EXISTS (SELECT 1 FROM bookkeeping_system_owner_history successor WHERE successor.supersedes_event_ref=e.owner_event_ref)) BEGIN SELECT RAISE(ABORT,'System owner removal requires matching latest revocation event'); END",
  ];
  db.exec(ddl.join(';\n') + ';');
}

export function ensureLegalEntityRegistrySchemaV1(db) {
  if (!db || typeof db.exec !== 'function' || typeof db.prepare !== 'function') {
    throw new TypeError('An ERP SQLite database connection is required.');
  }
  db.exec('PRAGMA foreign_keys = ON;');
  let inTransaction = false;
  try {
    db.exec('BEGIN IMMEDIATE;');
    inTransaction = true;
    let tables = names(db, 'table');
    if (!tables.has(MIGRATIONS)) {
      const partial = TABLES.filter((name) => tables.has(name));
      if (partial.length) throw new Error('Unregistered partial legal-entity schema; refusing automatic repair: ' + partial.join(', '));
      db.exec("CREATE TABLE " + MIGRATIONS + " (version INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE, applied_at TEXT NOT NULL)");
    }
    const applied = db.prepare('SELECT version,name FROM ' + MIGRATIONS + ' ORDER BY version').all();
    if (applied.length) {
      if (applied.length !== 1 || Number(applied[0].version) !== VERSION || applied[0].name !== NAME) {
        throw new Error('Unknown or incompatible legal-entity schema migration history; refusing automatic repair.');
      }
      verify(db);
      db.exec('COMMIT;');
      inTransaction = false;
      return { version: VERSION, applied: false };
    }
    tables = names(db, 'table');
    const partial = TABLES.filter((name) => tables.has(name));
    if (partial.length) throw new Error('Unregistered partial legal-entity schema; refusing automatic repair: ' + partial.join(', '));
    createSchema(db);
    db.prepare('INSERT INTO ' + MIGRATIONS + ' (version,name,applied_at) VALUES (?,?,strftime(\'%Y-%m-%dT%H:%M:%fZ\',\'now\'))')
      .run(VERSION, NAME);
    verify(db);
    db.exec('COMMIT;');
    inTransaction = false;
    return { version: VERSION, applied: true };
  } catch (error) {
    if (inTransaction) {
      try { db.exec('ROLLBACK;'); } catch { /* preserve original failure */ }
    }
    throw error;
  }
}
