import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { ensureLegalEntityRegistrySchemaV1 } from '../../../src/models/erp/legal-entity-schema.js';
import { ensureLegalEntityAdminSchemaV1 } from '../../../src/models/erp/legal-entity-admin-schema.js';
import { createLegalEntityAdministrationService } from '../../../src/models/erp/legal-entity-admin.js';

function database() {
  const db = new DatabaseSync(':memory:');
  ensureLegalEntityRegistrySchemaV1(db);
  db.exec(`
    CREATE TABLE erp_audit_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      actor_user_id INTEGER,
      actor_username TEXT NOT NULL DEFAULT 'system',
      action TEXT NOT NULL,
      target_type TEXT NOT NULL DEFAULT '',
      target_id TEXT NOT NULL DEFAULT '',
      details_json TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL
    );
  `);
  return db;
}

function auditWriter(db) {
  return (actor, action, targetType, targetId, details) => {
    db.prepare(`
      INSERT INTO erp_audit_logs
        (actor_user_id,actor_username,action,target_type,target_id,details_json,created_at)
      VALUES (?,?,?,?,?,?,strftime('%Y-%m-%dT%H:%M:%fZ','now'))
    `).run(Number(actor?.id) || null, String(actor?.username || 'test'), action,
      targetType, targetId, JSON.stringify(details));
  };
}

const actor = { id: 7, username: 'entity-maker' };
const principal = 'human:7';

test('administration schema is additive, empty and idempotent', () => {
  const db = database();
  try {
    assert.deepEqual(ensureLegalEntityAdminSchemaV1(db), { version: 1, applied: true });
    assert.deepEqual(ensureLegalEntityAdminSchemaV1(db), { version: 1, applied: false });
    assert.equal(Number(db.prepare('SELECT COUNT(*) AS count FROM accounting_entity_descriptive_metadata').get().count), 0);
    assert.equal(Number(db.prepare('SELECT COUNT(*) AS count FROM accounting_entities').get().count), 0);
  } finally { db.close(); }
});

test('entity creation and descriptive metadata updates are append-only and versioned', () => {
  const db = database();
  try {
    const service = createLegalEntityAdministrationService(db, { recordAudit: auditWriter(db) });
    const created = service.createAccountingEntity({
      displayLabel: 'Primary operating entity',
      description: 'Non-identity operator label.',
      actorPrincipalRef: principal,
      actor,
      reason: 'Create canonical registry record.',
    });
    assert.match(created.accountingEntityRef, /^ae_[0-9a-f]{32}$/);
    assert.equal(created.displayLabel, 'Primary operating entity');
    assert.equal(created.metadataVersion, 1);

    const updated = service.updateDescriptiveMetadata({
      accountingEntityRef: created.accountingEntityRef,
      displayLabel: 'Operating entity',
      description: 'Updated operator label.',
      expectedVersion: 1,
      actorPrincipalRef: 'human:8',
      actor: { id: 8, username: 'entity-checker' },
      reason: 'Clarify internal display label.',
    });
    assert.equal(updated.displayLabel, 'Operating entity');
    assert.equal(updated.metadataVersion, 2);
    assert.equal(Number(db.prepare('SELECT COUNT(*) AS count FROM accounting_entity_descriptive_metadata').get().count), 2);
    assert.equal(Number(db.prepare('SELECT COUNT(*) AS count FROM erp_audit_logs').get().count), 2);
    assert.throws(() => db.prepare('UPDATE accounting_entity_descriptive_metadata SET display_label = ?').run('rewrite'), /append-only/i);
    assert.throws(() => db.prepare('DELETE FROM accounting_entity_descriptive_metadata').run(), /cannot be deleted/i);
  } finally { db.close(); }
});

test('descriptive metadata updates reject stale versions without writing audit', () => {
  const db = database();
  try {
    const service = createLegalEntityAdministrationService(db, { recordAudit: auditWriter(db) });
    const created = service.createAccountingEntity({
      displayLabel: 'Entity',
      actorPrincipalRef: principal,
      actor,
      reason: 'Create.',
    });
    assert.throws(() => service.updateDescriptiveMetadata({
      accountingEntityRef: created.accountingEntityRef,
      displayLabel: 'Stale update',
      expectedVersion: 0,
      actorPrincipalRef: 'human:8',
      actor: { id: 8, username: 'checker' },
      reason: 'Stale version.',
    }), (error) => error.code === 'ENTITY_METADATA_VERSION_CONFLICT');
    assert.equal(Number(db.prepare('SELECT COUNT(*) AS count FROM accounting_entity_descriptive_metadata').get().count), 1);
    assert.equal(Number(db.prepare('SELECT COUNT(*) AS count FROM erp_audit_logs').get().count), 1);
  } finally { db.close(); }
});

test('entity and audit writes roll back together when durable audit persistence fails', () => {
  const db = database();
  try {
    const service = createLegalEntityAdministrationService(db, {
      recordAudit() { throw new Error('synthetic audit persistence failure'); },
    });
    assert.throws(() => service.createAccountingEntity({
      displayLabel: 'Must not persist',
      actorPrincipalRef: principal,
      actor,
      reason: 'Failure injection.',
    }), /synthetic audit persistence failure/i);
    assert.equal(Number(db.prepare('SELECT COUNT(*) AS count FROM accounting_entities').get().count), 0);
    assert.equal(Number(db.prepare('SELECT COUNT(*) AS count FROM accounting_entity_descriptive_metadata').get().count), 0);
  } finally { db.close(); }
});

test('descriptive metadata is separate from legal identity and protected/evidence values', () => {
  const db = database();
  try {
    const service = createLegalEntityAdministrationService(db, { recordAudit: auditWriter(db) });
    const created = service.createAccountingEntity({
      displayLabel: 'Internal label only',
      description: 'Not a legal name, identifier or trading name.',
      actorPrincipalRef: principal,
      actor,
      reason: 'Synthetic metadata fixture.',
    });
    const columns = new Set(db.prepare('PRAGMA table_info(accounting_entity_descriptive_metadata)').all().map((row) => row.name));
    for (const forbidden of [
      'legal_name', 'trading_name', 'identifier_value', 'protected_value_ref',
      'comparison_token', 'evidence_payload', 'storage_uri', 'claim_ref',
      'verification_decision_ref',
    ]) assert.equal(columns.has(forbidden), false);
    assert.equal(service.getAccountingEntity(created.accountingEntityRef).displayLabel, 'Internal label only');
  } finally { db.close(); }
});
