import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ensureLegalEntityRegistrySchemaV1 } from '../../../src/models/erp/legal-entity-schema.js';

function database() {
  return new DatabaseSync(':memory:');
}

function addEntity(db) {
  db.prepare('INSERT INTO accounting_entities DEFAULT VALUES').run();
  return db.prepare('SELECT accounting_entity_ref FROM accounting_entities ORDER BY rowid DESC LIMIT 1').get().accounting_entity_ref;
}

function addBasis(db, entityRef) {
  db.prepare("INSERT INTO accounting_entity_basis_relationships (accounting_entity_ref,subject_kind,subject_ref,jurisdiction_profile_ref,profile_version,legal_form_ref,legal_form_version,authority_ref,authority_version,verification_channel_ref,channel_version,verifier_eligibility_rule_ref,rule_version,claim_ref,claim_version,verification_decision_ref,valid_from,actor_principal_ref,reason) VALUES (?,'LEGAL_PERSON','subject:company:1','urn:entry:jurisdiction-profile:AU:NSW','1','AU_COMPANY','1','urn:entry:authority:AU:ASIC','1','urn:entry:verification-channel:AU:ASIC-ORG-REGISTER','1','urn:entry:verifier-rule:AU:COMPANY','1','claim:1','1','decision:1','2000-01-01T00:00:00.000Z','principal:maker','source-backed basis')").run(entityRef);
}

function addOwnerEvent(db, entityRef, eventType = 'ASSIGNMENT', supersedes = null, effectiveAt = '2000-01-01T00:00:00.000Z') {
  db.prepare("INSERT INTO bookkeeping_system_owner_history (event_type,accounting_entity_ref,effective_at,actor_principal_ref,approver_principal_ref,reason,claim_ref,verification_decision_ref,supersedes_event_ref) VALUES (?,?,?,'principal:maker','principal:checker','approved source-backed decision','claim:1','decision:1',?)")
    .run(eventType, entityRef, effectiveAt, supersedes);
  return db.prepare('SELECT owner_event_ref FROM bookkeeping_system_owner_history ORDER BY rowid DESC LIMIT 1').get().owner_event_ref;
}

test('legal-entity schema migration is additive, empty and idempotent', () => {
  const db = database();
  try {
    db.exec('CREATE TABLE erp_metadata (id INTEGER PRIMARY KEY, erp_guid TEXT NOT NULL);');
    db.exec("INSERT INTO erp_metadata (id, erp_guid) VALUES (1, 'tenant-guid');");
    db.exec('CREATE TABLE user_erp_grants (user_id INTEGER PRIMARY KEY, is_erp_admin INTEGER NOT NULL);');
    db.exec('INSERT INTO user_erp_grants (user_id, is_erp_admin) VALUES (7, 1);');
    assert.deepEqual(ensureLegalEntityRegistrySchemaV1(db), { version: 1, applied: true });
    assert.deepEqual(ensureLegalEntityRegistrySchemaV1(db), { version: 1, applied: false });
    assert.equal(db.prepare('SELECT erp_guid FROM erp_metadata WHERE id = 1').get().erp_guid, 'tenant-guid');
    assert.equal(Number(db.prepare('SELECT is_erp_admin FROM user_erp_grants WHERE user_id = 7').get().is_erp_admin), 1);
    assert.equal(Number(db.prepare('SELECT COUNT(*) AS count FROM accounting_entities').get().count), 0);
    assert.equal(Number(db.prepare('SELECT COUNT(*) AS count FROM bookkeeping_system_accounting_entity').get().count), 0);
    assert.equal(Number(db.prepare('SELECT COUNT(*) AS count FROM bookkeeping_system_accounting_entity_owner').get().count), 0);
    assert.equal(db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name LIKE '%ledger%owner%'").get(), undefined);
  } finally { db.close(); }
});

test('canonical entity IDs are opaque and identity rows are immutable', () => {
  const db = database();
  try {
    ensureLegalEntityRegistrySchemaV1(db);
    const ref = addEntity(db);
    assert.match(ref, /^ae_[0-9a-f]{32}$/);
    assert.throws(() => db.prepare('UPDATE accounting_entities SET created_at = ? WHERE accounting_entity_ref = ?').run('2001-01-01T00:00:00Z', ref), /immutable/i);
    assert.throws(() => db.prepare('DELETE FROM accounting_entities WHERE accounting_entity_ref = ?').run(ref), /cannot be deleted/i);
  } finally { db.close(); }
});

test('legal-basis and evidence references are typed, temporal and append-only', () => {
  const db = database();
  try {
    ensureLegalEntityRegistrySchemaV1(db);
    const ref = addEntity(db);
    addBasis(db, ref);
    const basis = db.prepare('SELECT basis_relationship_ref FROM accounting_entity_basis_relationships').get();
    db.prepare("INSERT INTO accounting_entity_basis_evidence_refs (basis_relationship_ref,evidence_document_ref,evidence_role_ref,evidence_role_version) VALUES (?,'evidence:1','role:registration-proof','1')").run(basis.basis_relationship_ref);
    assert.throws(() => db.prepare('UPDATE accounting_entity_basis_relationships SET reason = ? WHERE basis_relationship_ref = ?').run('rewritten', basis.basis_relationship_ref), /append-only/i);
    assert.throws(() => db.prepare('DELETE FROM accounting_entity_basis_evidence_refs').run(), /cannot be deleted/i);
    const columns = new Set(db.prepare('PRAGMA table_info(accounting_entity_basis_relationships)').all().map((row) => row.name));
    for (const forbidden of ['raw_identifier_value', 'protected_value_ref', 'comparison_token', 'evidence_payload', 'storage_uri']) assert.equal(columns.has(forbidden), false);
  } finally { db.close(); }
});

test('system ownership cannot be assigned without a matching effective verified legal-basis reference', () => {
  const db = database();
  try {
    ensureLegalEntityRegistrySchemaV1(db);
    const ref = addEntity(db);
    assert.throws(() => addOwnerEvent(db, ref), /matching effective legal-basis relationship/i);
    addBasis(db, ref);
    const eventRef = addOwnerEvent(db, ref);
    assert.ok(eventRef);
    assert.throws(() => addOwnerEvent(db, ref, 'ASSIGNMENT', null, '2001-01-01T00:00:00.000Z'), /chronological event chain/i);
  } finally { db.close(); }
});

test('legal-basis corrections remain append-only and cannot cross entity or subject boundaries', () => {
  const db = database();
  try {
    ensureLegalEntityRegistrySchemaV1(db);
    const entity = addEntity(db), otherEntity = addEntity(db);
    addBasis(db, entity);
    const original = db.prepare('SELECT basis_relationship_ref FROM accounting_entity_basis_relationships').get().basis_relationship_ref;
    db.prepare("INSERT INTO accounting_entity_basis_relationships (accounting_entity_ref,subject_kind,subject_ref,jurisdiction_profile_ref,profile_version,legal_form_ref,legal_form_version,authority_ref,authority_version,verification_channel_ref,channel_version,verifier_eligibility_rule_ref,rule_version,claim_ref,claim_version,verification_decision_ref,valid_from,actor_principal_ref,reason,supersedes_relationship_ref) VALUES (?,'LEGAL_PERSON','subject:company:1','urn:entry:jurisdiction-profile:AU:NSW','1','AU_COMPANY','1','urn:entry:authority:AU:ASIC','1','urn:entry:verification-channel:AU:ASIC-ORG-REGISTER','1','urn:entry:verifier-rule:AU:COMPANY','1','claim:2','1','decision:2','2001-01-01T00:00:00Z','principal:maker','corrected source-backed basis',?)").run(entity, original);
    assert.equal(Number(db.prepare('SELECT COUNT(*) AS count FROM accounting_entity_basis_relationships').get().count), 2);
    addBasis(db, otherEntity);
    const otherOriginal = db.prepare('SELECT basis_relationship_ref FROM accounting_entity_basis_relationships WHERE accounting_entity_ref = ?').get(otherEntity).basis_relationship_ref;
    assert.throws(() => db.prepare("INSERT INTO accounting_entity_basis_relationships (accounting_entity_ref,subject_kind,subject_ref,jurisdiction_profile_ref,profile_version,legal_form_ref,legal_form_version,authority_ref,authority_version,verification_channel_ref,channel_version,verifier_eligibility_rule_ref,rule_version,claim_ref,claim_version,verification_decision_ref,valid_from,actor_principal_ref,reason,supersedes_relationship_ref) VALUES (?,'LEGAL_PERSON','subject:company:1','urn:entry:jurisdiction-profile:AU:NSW','1','AU_COMPANY','1','urn:entry:authority:AU:ASIC','1','urn:entry:verification-channel:AU:ASIC-ORG-REGISTER','1','urn:entry:verifier-rule:AU:COMPANY','1','claim:3','1','decision:3','2002-01-01T00:00:00Z','principal:maker','cross-entity correction',?)").run(entity, otherOriginal), /same entity and typed subject/i);
  } finally { db.close(); }
});

test('lifecycle archive, reactivation and supersession are attributed and append-only', () => {
  const db = database();
  try {
    ensureLegalEntityRegistrySchemaV1(db);
    const entity = addEntity(db), successor = addEntity(db);
    const insert = db.prepare("INSERT INTO accounting_entity_lifecycle_events (accounting_entity_ref,event_type,effective_at,actor_principal_ref,approver_principal_ref,reason,claim_ref,verification_decision_ref,related_accounting_entity_ref,supersedes_event_ref) VALUES (?,?,?,'principal:maker','principal:checker','documented lifecycle event',NULL,NULL,?,?)");
    insert.run(entity, 'ARCHIVED', '2001-01-01T00:00:00Z', null, null);
    const archived = db.prepare('SELECT lifecycle_event_ref FROM accounting_entity_lifecycle_events ORDER BY rowid DESC LIMIT 1').get().lifecycle_event_ref;
    insert.run(entity, 'REACTIVATED', '2002-01-01T00:00:00Z', null, archived);
    const reactivated = db.prepare('SELECT lifecycle_event_ref FROM accounting_entity_lifecycle_events ORDER BY rowid DESC LIMIT 1').get().lifecycle_event_ref;
    insert.run(entity, 'SUPERSEDED', '2003-01-01T00:00:00Z', successor, reactivated);
    const superseded = db.prepare('SELECT lifecycle_event_ref FROM accounting_entity_lifecycle_events ORDER BY rowid DESC LIMIT 1').get().lifecycle_event_ref;
    assert.ok(superseded);
    assert.equal(Number(db.prepare('SELECT COUNT(*) AS count FROM accounting_entity_lifecycle_events').get().count), 3);
    insert.run(successor, 'ARCHIVED', '2004-01-01T00:00:00Z', null, null);
    const successorArchived = db.prepare('SELECT lifecycle_event_ref FROM accounting_entity_lifecycle_events ORDER BY rowid DESC LIMIT 1').get().lifecycle_event_ref;
    assert.throws(() => insert.run(entity, 'REACTIVATED', '2005-01-01T00:00:00Z', null, successorArchived), /same entity/i);
    assert.throws(() => db.prepare('UPDATE accounting_entity_lifecycle_events SET reason = ?').run('rewritten'), /append-only/i);
    assert.throws(() => db.prepare('DELETE FROM accounting_entity_lifecycle_events').run(), /cannot be deleted/i);
  } finally { db.close(); }
});

test('system ownership is one system-level binding and requires independent approval', () => {
  const db = database();
  try {
    ensureLegalEntityRegistrySchemaV1(db);
    const ref = addEntity(db);
    addBasis(db, ref);
    const eventRef = addOwnerEvent(db, ref);
    db.prepare('INSERT INTO bookkeeping_system_accounting_entity (id,accounting_entity_ref,owner_event_ref) VALUES (1,?,?)').run(ref, eventRef);
    assert.equal(db.prepare('SELECT accounting_entity_ref FROM bookkeeping_system_accounting_entity_owner').get().accounting_entity_ref, ref);
    assert.throws(() => db.prepare('INSERT INTO bookkeeping_system_accounting_entity (id,accounting_entity_ref,owner_event_ref) VALUES (2,?,?)').run(ref, eventRef), /CHECK constraint failed/i);
    assert.throws(() => db.prepare('UPDATE bookkeeping_system_accounting_entity SET accounting_entity_ref = ?, version = version + 1 WHERE id = 1').run(ref), /matching latest superseding event/i);
    assert.throws(() => db.prepare('DELETE FROM bookkeeping_system_accounting_entity WHERE id = 1').run(), /matching latest revocation event/i);
    assert.throws(() => db.prepare('UPDATE bookkeeping_system_owner_history SET reason = ? WHERE owner_event_ref = ?').run('rewritten', eventRef), /append-only/i);
    const revokeRef = addOwnerEvent(db, null, 'REVOCATION', eventRef, '2001-01-01T00:00:00.000Z');
    assert.ok(revokeRef);
    db.prepare('DELETE FROM bookkeeping_system_accounting_entity WHERE id = 1').run();
    assert.equal(db.prepare('SELECT * FROM bookkeeping_system_accounting_entity_owner').get(), undefined);
    assert.equal(Number(db.prepare('SELECT COUNT(*) AS count FROM bookkeeping_system_owner_history').get().count), 2);
  } finally { db.close(); }
});

test('system owner events form one chronological chain and each ERP database has one owner', () => {
  const first = database(), second = database();
  try {
    ensureLegalEntityRegistrySchemaV1(first);
    ensureLegalEntityRegistrySchemaV1(second);
    const firstEntity = addEntity(first), secondEntity = addEntity(second);
    addBasis(first, firstEntity);
    addBasis(second, secondEntity);
    const firstEvent = addOwnerEvent(first, firstEntity);
    const secondEvent = addOwnerEvent(second, secondEntity);
    first.prepare('INSERT INTO bookkeeping_system_accounting_entity (id,accounting_entity_ref,owner_event_ref) VALUES (1,?,?)').run(firstEntity, firstEvent);
    second.prepare('INSERT INTO bookkeeping_system_accounting_entity (id,accounting_entity_ref,owner_event_ref) VALUES (1,?,?)').run(secondEntity, secondEvent);
    assert.equal(first.prepare('SELECT accounting_entity_ref FROM bookkeeping_system_accounting_entity_owner').get().accounting_entity_ref, firstEntity);
    assert.equal(second.prepare('SELECT accounting_entity_ref FROM bookkeeping_system_accounting_entity_owner').get().accounting_entity_ref, secondEntity);
    assert.notEqual(firstEntity, secondEntity);
    assert.equal(first.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name LIKE '%ledger%owner%'").get(), undefined);
    assert.throws(() => addOwnerEvent(first, firstEntity, 'ASSIGNMENT', null, '2001-01-01T00:00:00.000Z'), /chronological event chain/i);
  } finally { first.close(); second.close(); }
});

test('lineage preserves succession, merger and split links and rejects duplicate, cyclic or rewritten links', () => {
  const db = database();
  try {
    ensureLegalEntityRegistrySchemaV1(db);
    const a = addEntity(db), b = addEntity(db), c = addEntity(db), d = addEntity(db);
    const insert = db.prepare("INSERT INTO accounting_entity_lineage (predecessor_accounting_entity_ref,successor_accounting_entity_ref,relationship_type_ref,relationship_type_version,effective_at,actor_principal_ref,approver_principal_ref,reason,verification_decision_ref) VALUES (?,?,'relationship:predecessor-of','1','2000-01-01T00:00:00Z','principal:maker','principal:checker','documented succession','decision:lineage')");
    insert.run(a, b);
    insert.run(a, c);
    insert.run(d, c);
    assert.throws(() => insert.run(a, b), /UNIQUE constraint failed/i);
    assert.throws(() => insert.run(c, a), /cannot contain a cycle/i);
    assert.throws(() => insert.run(a, a), /cannot contain a cycle/i);
    const ref = db.prepare('SELECT lineage_relationship_ref FROM accounting_entity_lineage ORDER BY rowid LIMIT 1').get().lineage_relationship_ref;
    assert.throws(() => db.prepare('UPDATE accounting_entity_lineage SET reason = ? WHERE lineage_relationship_ref = ?').run('rewritten', ref), /append-only/i);
    assert.throws(() => db.prepare('DELETE FROM accounting_entity_lineage WHERE lineage_relationship_ref = ?').run(ref), /cannot be deleted/i);
    assert.equal(Number(db.prepare('SELECT COUNT(*) AS count FROM accounting_entity_lineage').get().count), 3);
  } finally { db.close(); }
});

test('competing ERP database connections cannot fork the owner event chain or overwrite a newer version', () => {
  const dir = mkdtempSync(join(tmpdir(), 'entry-legal-entity-'));
  const file = join(dir, 'erp.db');
  const first = new DatabaseSync(file), second = new DatabaseSync(file);
  try {
    first.exec('PRAGMA busy_timeout = 0;');
    second.exec('PRAGMA busy_timeout = 0;');
    ensureLegalEntityRegistrySchemaV1(first);
    ensureLegalEntityRegistrySchemaV1(second);
    const originalEntity = addEntity(first);
    addBasis(first, originalEntity);
    const originalEvent = addOwnerEvent(first, originalEntity);
    first.prepare('INSERT INTO bookkeeping_system_accounting_entity (id,accounting_entity_ref,owner_event_ref) VALUES (1,?,?)').run(originalEntity, originalEvent);

    first.exec('BEGIN IMMEDIATE;');
    assert.throws(() => second.exec('BEGIN IMMEDIATE;'), /database is locked/i);
    first.exec('ROLLBACK;');

    const replacementEntity = addEntity(first);
    addBasis(first, replacementEntity);
    const replacementEvent = addOwnerEvent(first, replacementEntity, 'ASSIGNMENT', originalEvent, '2001-01-01T00:00:00.000Z');
    first.exec('BEGIN IMMEDIATE;');
    first.prepare('UPDATE bookkeeping_system_accounting_entity SET accounting_entity_ref = ?, owner_event_ref = ?, version = version + 1, updated_at = strftime(\'%Y-%m-%dT%H:%M:%fZ\',\'now\') WHERE id = 1 AND version = 1')
      .run(replacementEntity, replacementEvent);
    first.exec('COMMIT;');

    const staleWrite = second.prepare('UPDATE bookkeeping_system_accounting_entity SET accounting_entity_ref = ?, owner_event_ref = ?, version = version + 1 WHERE id = 1 AND version = 1')
      .run(originalEntity, originalEvent);
    assert.equal(Number(staleWrite.changes), 0);
    assert.equal(second.prepare('SELECT version FROM bookkeeping_system_accounting_entity WHERE id = 1').get().version, 2);
    assert.throws(() => addOwnerEvent(second, originalEntity, 'ASSIGNMENT', originalEvent, '2002-01-01T00:00:00.000Z'), /UNIQUE constraint failed|chronological event chain/i);
  } finally {
    first.close();
    second.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('failed schema migration rolls back every table created by the attempt', () => {
  const db = database();
  try {
    db.exec("CREATE TABLE erp_legal_entity_schema_migrations (version INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE, applied_at TEXT NOT NULL); CREATE TRIGGER reject_legal_entity_migration BEFORE INSERT ON erp_legal_entity_schema_migrations BEGIN SELECT RAISE(ABORT, 'injected migration failure'); END;");
    assert.throws(() => ensureLegalEntityRegistrySchemaV1(db), /injected migration failure/i);
    const tables = new Set(db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map((row) => row.name));
    for (const name of ['accounting_entities','accounting_entity_basis_relationships','accounting_entity_basis_evidence_refs','accounting_entity_lifecycle_events','accounting_entity_lineage','bookkeeping_system_owner_history','bookkeeping_system_accounting_entity']) assert.equal(tables.has(name), false, name + ' should have rolled back');
    assert.equal(Number(db.prepare('SELECT COUNT(*) AS count FROM erp_legal_entity_schema_migrations').get().count), 0);
  } finally { db.close(); }
});
