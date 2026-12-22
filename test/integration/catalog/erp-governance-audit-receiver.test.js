import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { openErpDatabase, createErpStore } from '../../../src/models/erp/erp-db.js';

function canonicalize(value) {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.keys(value).sort().map((key) => [key, canonicalize(value[key])]));
  }
  return value;
}

function makeIntent(overrides = {}) {
  const content = {
    schemaVersion: 1,
    eventType: 'books.control_account.configured',
    sourceEventId: 'audit-event-604-0001',
    ledgerId: 7,
    entityId: 'entity-test-7',
    target: { type: 'account', id: '42' },
    roleId: 'entry.books.ap.accounts_payable',
    ownerModuleId: 'entry.books.ap',
    ownerModuleGuid: '00000000-0000-4000-8000-000000000007',
    actor: { id: 19, username: 'books-admin' },
    activeDuty: 'ENTRY_BOOKS_MODULE_ADMIN',
    reason: 'Assign the verified accounts-payable control role.',
    occurredAt: '2026-12-22T01:02:03.000Z',
    requestId: 'req-audit-604',
    correlationId: 'corr-audit-604',
    before: { isControlAccount: false, ownerModuleKey: null, ownerModuleGuid: null },
    after: { isControlAccount: true, roleId: 'entry.books.ap.accounts_payable', ownerModuleKey: 'entry.books.ap', ownerModuleGuid: '00000000-0000-4000-8000-000000000007' },
    ...overrides,
  };
  delete content.payloadHash;
  content.payloadHash = crypto.createHash('sha256')
    .update(JSON.stringify(canonicalize(content)))
    .digest('hex');
  return content;
}

function setupStore() {
  const db = openErpDatabase(':memory:');
  const store = createErpStore(db, { erpGuid: 'erp-test-guid', systemSlug: 'audit-test', systemName: 'Audit Test' });
  return { db, store };
}

test('ERP governance audit receiver atomically stores audit record and receipt and replays idempotently', () => {
  const { db, store } = setupStore();
  try {
    const intent = makeIntent();
    const first = store.receiveBooksGovernanceAuditIntent(intent);
    assert.equal(first.sourceEventId, intent.sourceEventId);
    assert.equal(first.payloadHash, intent.payloadHash);
    assert.equal(first.idempotentReplay, false);
    assert.ok(Number.isSafeInteger(first.auditId) && first.auditId > 0);

    const replay = store.receiveBooksGovernanceAuditIntent(intent);
    assert.deepEqual(replay, { ...first, idempotentReplay: true });
    assert.equal(db.prepare("SELECT COUNT(*) AS count FROM erp_audit_logs WHERE action = 'books.control_account.configured'").get().count, 1);
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM erp_audit_delivery_receipts').get().count, 1);

    const audit = db.prepare('SELECT actor_user_id, actor_username, action, target_type, target_id, details_json, created_at FROM erp_audit_logs WHERE id = ?').get(first.auditId);
    assert.equal(audit.actor_user_id, 19);
    assert.equal(audit.actor_username, 'books-admin');
    assert.equal(audit.action, 'books.control_account.configured');
    assert.equal(audit.target_type, 'account');
    assert.equal(audit.target_id, '42');
    assert.equal(audit.created_at, intent.occurredAt, 'audit timestamp preserves event occurrence, not delivery time');
    const details = JSON.parse(audit.details_json);
    assert.equal(details.activeDuty, intent.activeDuty);
    assert.equal(details.reason, intent.reason);
    assert.equal(details.requestId, intent.requestId);
    assert.equal(details.correlationId, intent.correlationId);
    assert.deepEqual(details.before, intent.before);
    assert.deepEqual(details.after, intent.after);
    assert.equal(details.roleId, intent.roleId);
    assert.equal(details.ownerModuleId, intent.ownerModuleId);
    assert.equal(details.ownerModuleGuid, intent.ownerModuleGuid);
  } finally {
    db.close();
  }
});

test('ERP governance audit receiver quarantines source-event ID reuse with a different payload', () => {
  const { db, store } = setupStore();
  try {
    const accepted = makeIntent();
    const first = store.receiveBooksGovernanceAuditIntent(accepted);
    const conflicting = makeIntent({ reason: 'Different reason with the same source event ID.' });
    assert.throws(
      () => store.receiveBooksGovernanceAuditIntent(conflicting),
      (error) => error.code === 'ERP_AUDIT_EVENT_ID_COLLISION' && error.status === 409
    );
    const receipt = db.prepare('SELECT payload_hash, erp_audit_log_id FROM erp_audit_delivery_receipts WHERE source_event_id = ?').get(accepted.sourceEventId);
    assert.equal(receipt.payload_hash, accepted.payloadHash);
    assert.equal(Number(receipt.erp_audit_log_id), first.auditId);
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM erp_audit_logs').get().count, 1);
    const quarantine = db.prepare('SELECT source_event_id, accepted_payload_hash, conflicting_payload_hash, reason FROM erp_audit_delivery_quarantine').get();
    assert.equal(quarantine.source_event_id, accepted.sourceEventId);
    assert.equal(quarantine.accepted_payload_hash, accepted.payloadHash);
    assert.equal(quarantine.conflicting_payload_hash, conflicting.payloadHash);
    assert.equal(quarantine.reason, 'SOURCE_EVENT_ID_PAYLOAD_COLLISION');
  } finally {
    db.close();
  }
});

test('ERP governance audit receiver rejects malformed envelopes and payload hashes before writing', () => {
  const { db, store } = setupStore();
  try {
    const missingDuty = makeIntent({ activeDuty: '' });
    assert.throws(() => store.receiveBooksGovernanceAuditIntent(missingDuty), (error) => error.code === 'INVALID_GOVERNANCE_AUDIT_INTENT');
    const badHash = { ...makeIntent(), payloadHash: '0'.repeat(64) };
    assert.throws(() => store.receiveBooksGovernanceAuditIntent(badHash), (error) => error.code === 'AUDIT_PAYLOAD_HASH_MISMATCH');
    const wrongVersion = makeIntent({ schemaVersion: 99 });
    assert.throws(() => store.receiveBooksGovernanceAuditIntent(wrongVersion), (error) => error.code === 'UNSUPPORTED_AUDIT_INTENT_VERSION');
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM erp_audit_logs').get().count, 0);
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM erp_audit_delivery_receipts').get().count, 0);
  } finally {
    db.close();
  }
});

test('ERP governance audit receiver rejects missing or inconsistent canonical role and module identity', () => {
  const { db, store } = setupStore();
  try {
    const cases = [
      makeIntent({ roleId: '' }),
      makeIntent({ roleId: undefined }),
      makeIntent({ ownerModuleId: '' }),
      makeIntent({ ownerModuleId: 'Entry.Payables' }),
      makeIntent({ ownerModuleId: 'entry.unknown' }),
      makeIntent({ ownerModuleGuid: '' }),
      makeIntent({ ownerModuleGuid: 'not-a-guid' }),
      makeIntent({ after: { isControlAccount: true, roleId: 'entry.books.ap.other_role', ownerModuleKey: 'entry.books.ap', ownerModuleGuid: '00000000-0000-4000-8000-000000000007' } }),
      makeIntent({ after: { isControlAccount: true, roleId: 'entry.books.ap.accounts_payable', ownerModuleKey: 'entry.books.ap', ownerModuleGuid: '00000000-0000-4000-8000-000000000008' } }),
      makeIntent({ occurredAt: '2026-12-22 01:02:03' }),
    ];
    for (const intent of cases) {
      assert.throws(() => store.receiveBooksGovernanceAuditIntent(intent));
    }
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM erp_audit_logs').get().count, 0);
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM erp_audit_delivery_receipts').get().count, 0);
  } finally {
    db.close();
  }
});

test('ERP governance audit receiver rolls back the audit row when receipt insertion fails', () => {
  const { db, store } = setupStore();
  try {
    db.exec(`CREATE TRIGGER reject_audit_receipt BEFORE INSERT ON erp_audit_delivery_receipts
      BEGIN SELECT RAISE(ABORT, 'injected receipt failure'); END;`);
    assert.throws(() => store.receiveBooksGovernanceAuditIntent(makeIntent()), /injected receipt failure/);
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM erp_audit_logs').get().count, 0);
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM erp_audit_delivery_receipts').get().count, 0);
    assert.equal(db.isTransaction, false);
  } finally {
    db.close();
  }
});

test('ERP governance audit receiver rolls back receipt when audit insertion fails', () => {
  const { db, store } = setupStore();
  try {
    db.exec(`CREATE TRIGGER reject_audit_insert BEFORE INSERT ON erp_audit_logs
      BEGIN SELECT RAISE(ABORT, 'injected audit failure'); END;`);
    assert.throws(() => store.receiveBooksGovernanceAuditIntent(makeIntent()), /injected audit failure/);
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM erp_audit_logs').get().count, 0);
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM erp_audit_delivery_receipts').get().count, 0);
    assert.equal(db.isTransaction, false);
  } finally {
    db.close();
  }
});
