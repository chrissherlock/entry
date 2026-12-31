import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import {
  resolveGovernanceAndSodState,
  normalizeCommonAuditEvent,
  verifyAuditChainIntegrity,
} from '../../../src/models/shared/cross-module-audit-contract.js';
import {
  recordModuleAuditEvent,
  listModuleAuditEvents,
  createModuleMutationAuditMiddleware,
} from '../../../src/models/shared/module-audit-adapter.js';
import { createAuditLog } from '../../../src/models/auth/audit.js';
import { sealAuditLogChain, verifyAuditLogChain } from '../../../src/models/ledger/audit-chain.js';
import { createCoreAuditService } from '../../../src/models/core/audit.js';

function createMinimalAuditLogsDb() {
  const db = new DatabaseSync(':memory:');
  db.exec(`
    CREATE TABLE users (id INTEGER PRIMARY KEY, username TEXT, timezone TEXT);
    INSERT INTO users (id, username, timezone) VALUES (1, 'alice', 'Australia/Sydney');
    CREATE TABLE audit_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      actor_user_id INTEGER,
      actor_username TEXT NOT NULL,
      actor_duty TEXT NOT NULL DEFAULT 'operator',
      actor_role TEXT NOT NULL DEFAULT '',
      actor_timezone TEXT NOT NULL DEFAULT 'UTC',
      actor_tz_name TEXT NOT NULL DEFAULT 'UTC',
      action TEXT NOT NULL,
      target_type TEXT NOT NULL,
      target_id TEXT NOT NULL DEFAULT '',
      target_label TEXT NOT NULL DEFAULT '',
      details_json TEXT NOT NULL DEFAULT '{}',
      created_at_local TEXT,
      created_at TEXT NOT NULL
    );
  `);
  return db;
}

function createMinimalCoreAuditDb() {
  const db = new DatabaseSync(':memory:');
  db.exec(`
    CREATE TABLE audit_log_entries (
      seq_id            INTEGER PRIMARY KEY AUTOINCREMENT,
      audit_entry_id    TEXT NOT NULL UNIQUE,
      book_id           TEXT NOT NULL,
      occurred_at       TEXT NOT NULL,
      actor_id          TEXT NOT NULL,
      profile_mode      TEXT NOT NULL,
      self_attested     INTEGER NOT NULL DEFAULT 0,
      module_key        TEXT NOT NULL,
      action_type       TEXT NOT NULL,
      entity_type       TEXT NOT NULL,
      entity_id         TEXT NOT NULL,
      request_id        TEXT NOT NULL,
      correlation_id    TEXT NULL,
      batch_id          TEXT NULL,
      idempotency_key   TEXT NULL,
      before_state_json TEXT NULL,
      after_state_json  TEXT NULL,
      prev_hash         TEXT NOT NULL DEFAULT '',
      row_hash          TEXT NOT NULL
    );
  `);
  return db;
}

test('#1217 AC-01.1: resolveGovernanceAndSodState maps all 4 governance modes and unknown fallback canonically', () => {
  assert.deepEqual(resolveGovernanceAndSodState('SINGLE_OWNER'), {
    governanceMode: 'SINGLE_OWNER',
    sodMode: 'SOLO_ADVISORY',
  });
  assert.deepEqual(resolveGovernanceAndSodState('TWO_PARTY_FOUR_EYES'), {
    governanceMode: 'TWO_PARTY_FOUR_EYES',
    sodMode: 'FOUR_EYES',
  });
  assert.deepEqual(resolveGovernanceAndSodState('DUAL_DUTY_MAKER_CHECKER'), {
    governanceMode: 'DUAL_DUTY_MAKER_CHECKER',
    sodMode: 'STRICT_MAKER_CHECKER',
  });
  assert.deepEqual(resolveGovernanceAndSodState('SOD_DISABLED'), {
    governanceMode: 'SOD_DISABLED',
    sodMode: 'DISABLED_OVERRIDE',
  });
  assert.deepEqual(resolveGovernanceAndSodState(null), {
    governanceMode: 'UNKNOWN',
    sodMode: 'UNKNOWN',
  });
});

test('#1217 AC-01.2: audit_logs records live governance/SoD mode and detects out-of-band tampering in SHA-256 chain', () => {
  const db = createMinimalAuditLogsDb();
  let currentMode = 'DUAL_DUTY_MAKER_CHECKER';
  const audit = createAuditLog(db, { getGovernanceMode: () => currentMode });

  const e1 = audit.record({
    actor: { id: 1, username: 'alice', role: 'accountant' },
    action: 'journal.create',
    targetType: 'journal',
    targetId: 'J-1',
  });
  assert.equal(e1.governanceMode, 'DUAL_DUTY_MAKER_CHECKER');
  assert.equal(e1.sodMode, 'STRICT_MAKER_CHECKER');

  currentMode = 'SOD_DISABLED';
  const e2 = audit.record({
    actor: { id: 1, username: 'alice', role: 'admin' },
    action: 'bill.approve',
    targetType: 'bill',
    targetId: 'B-9',
  });
  assert.equal(e2.governanceMode, 'SOD_DISABLED');
  assert.equal(e2.sodMode, 'DISABLED_OVERRIDE');

  const listed = audit.list({ limit: 10 });
  assert.equal(listed[0].governanceMode, 'SOD_DISABLED');
  assert.equal(listed[0].sodMode, 'DISABLED_OVERRIDE');
  assert.equal(listed[1].governanceMode, 'DUAL_DUTY_MAKER_CHECKER');

  const sealed = sealAuditLogChain(db);
  assert.equal(sealed.totalRows, 2);
  assert.equal(verifyAuditLogChain(db).valid, true);

  // Tamper out-of-band with governance_mode to disguise an SOD_DISABLED entry as strict Maker/Checker
  db.prepare("UPDATE audit_logs SET governance_mode = 'DUAL_DUTY_MAKER_CHECKER' WHERE id = ?").run(e2.id);
  const tampered = verifyAuditLogChain(db);
  assert.equal(tampered.valid, false);
  assert.equal(tampered.brokenAtId, e2.id);
});

test('#1217 AC-02.1: module_audit_events & mutation middleware persist and digest-bind governance/SoD mode', () => {
  const db = new DatabaseSync(':memory:');
  const middleware = createModuleMutationAuditMiddleware({
    moduleKey: 'entry.books.ap',
    getDb: () => db,
  });

  // Simulate Express POST request under TWO_PARTY_FOUR_EYES
  let finishCb = null;
  const req = {
    method: 'POST',
    path: '/bills/42/approve',
    user: { id: 7, username: 'bob', displayName: 'Bob Checker' },
    system: { slug: 'acme' },
    ctx: { erpStore: { getEntityContext: () => ({ governanceMode: 'TWO_PARTY_FOUR_EYES' }) } },
  };
  const res = {
    statusCode: 200,
    on: (ev, cb) => {
      if (ev === 'finish') finishCb = cb;
    },
  };
  middleware(req, res, () => {});
  finishCb();

  // Record second event under SOD_DISABLED directly
  recordModuleAuditEvent(db, {
    moduleKey: 'entry.books.ap',
    category: 'operational.mutation',
    action: 'entry.books.ap.batch.release',
    outcome: 'success',
    governanceMode: 'SOD_DISABLED',
    tenantScope: { entityId: 'acme', ledgerId: 1 },
    identities: {
      initiatingPrincipal: { id: '7', type: 'human', label: 'Bob Checker', initiatedAt: new Date().toISOString() },
    },
  });

  const { events, integrity } = listModuleAuditEvents(db);
  assert.equal(events.length, 2);
  assert.equal(integrity.valid, true);
  assert.deepEqual(events[0].governanceContext, {
    governanceMode: 'TWO_PARTY_FOUR_EYES',
    sodMode: 'FOUR_EYES',
  });
  assert.deepEqual(events[1].governanceContext, {
    governanceMode: 'SOD_DISABLED',
    sodMode: 'DISABLED_OVERRIDE',
  });

  // Out-of-band tampering with governance_mode breaks digest chain
  db.prepare("UPDATE module_audit_events SET governance_mode = 'SINGLE_OWNER' WHERE id = 2").run();
  const afterTamper = listModuleAuditEvents(db);
  assert.equal(afterTamper.integrity.valid, false);
});

test('#1217 AC-02.2: Core audit_log_entries records governance/SoD mode and detects chain tampering', () => {
  const db = createMinimalCoreAuditDb();
  const coreAudit = createCoreAuditService(db);

  const row = coreAudit.appendAuditEntry({
    bookId: 'book_1',
    actorId: 'usr_1',
    profileMode: 'SOLO_OWNER',
    governanceMode: 'SOD_DISABLED',
    actionType: 'POST_JOURNAL',
    entityType: 'journal',
    entityId: 'j_100',
    requestId: 'req_1',
  });

  assert.equal(row.governanceMode, 'SOD_DISABLED');
  assert.equal(row.sodMode, 'DISABLED_OVERRIDE');
  assert.equal(coreAudit.verifyAuditChain('book_1').valid, true);

  // Tamper with recorded governance_mode
  db.prepare("UPDATE audit_log_entries SET governance_mode = 'SINGLE_OWNER' WHERE audit_entry_id = ?").run(row.auditEntryId);
  const check = coreAudit.verifyAuditChain('book_1');
  assert.equal(check.valid, false);
  assert.equal(check.reason, 'ROW_HASH_MISMATCH');
});

test('#1217 contract compatibility: normalizeCommonAuditEvent preserves integrity verification with governanceContext', () => {
  const ev = normalizeCommonAuditEvent({
    auditRecordId: 'rec-1',
    moduleKey: 'entry.books',
    category: 'financial.posting',
    action: 'journal.post',
    outcome: 'success',
    governanceMode: 'SINGLE_OWNER',
    identities: {
      initiatingPrincipal: { id: '1', type: 'human', label: 'Owner', initiatedAt: '2026-12-31T00:00:00.000Z' },
    },
  });
  assert.deepEqual(ev.governanceContext, {
    governanceMode: 'SINGLE_OWNER',
    sodMode: 'SOLO_ADVISORY',
  });
  assert.equal(verifyAuditChainIntegrity([ev]).valid, true);
});
