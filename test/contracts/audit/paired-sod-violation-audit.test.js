import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import {
  SOD_VIOLATION_ALLOWANCE_REASONS,
  resolveSodAllowanceReason,
  buildPairedSodViolationPayload,
} from '../../../src/models/shared/cross-module-audit-contract.js';
import { createAuditLog } from '../../../src/models/auth/audit.js';
import {
  sealAuditLogChain,
  verifyAuditLogChain,
  buildAuditorExportBundle,
} from '../../../src/models/ledger/audit-chain.js';
import {
  recordModuleActionWithSodViolation,
  listModuleAuditEvents,
} from '../../../src/models/shared/module-audit-adapter.js';

function createAuditTestDb() {
  const db = new DatabaseSync(':memory:');
  db.exec(`
    CREATE TABLE users (id INTEGER PRIMARY KEY, username TEXT, timezone TEXT);
    INSERT INTO users (id, username, timezone) VALUES (1, 'owner1', 'Australia/Sydney');
    CREATE TABLE journal_entries (id INTEGER PRIMARY KEY, ledger_id INTEGER, entry_date TEXT);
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

test('#1218 AC-01.1: allowance reason taxonomy distinguishes legitimate allowances vs deliberate override and fails closed on missing fields', () => {
  assert.equal(SOD_VIOLATION_ALLOWANCE_REASONS.LEGITIMATE_SINGLE_OWNER.legitimate, true);
  assert.equal(SOD_VIOLATION_ALLOWANCE_REASONS.LEGITIMATE_COMPENSATING_CONTROL.legitimate, true);
  assert.equal(SOD_VIOLATION_ALLOWANCE_REASONS.LEGITIMATE_APPROVED_WAIVER.legitimate, true);
  assert.equal(SOD_VIOLATION_ALLOWANCE_REASONS.LEGITIMATE_BREAK_GLASS_OVERRIDE.legitimate, true);
  assert.equal(SOD_VIOLATION_ALLOWANCE_REASONS.DELIBERATE_SOD_DISABLED.legitimate, false);
  assert.equal(SOD_VIOLATION_ALLOWANCE_REASONS.DENIED_FAIL_CLOSED.legitimate, false);

  assert.equal(resolveSodAllowanceReason({ governanceMode: 'SINGLE_OWNER' }), 'LEGITIMATE_SINGLE_OWNER');
  assert.equal(resolveSodAllowanceReason({ governanceMode: 'TWO_PARTY_FOUR_EYES' }), 'LEGITIMATE_COMPENSATING_CONTROL');
  assert.equal(resolveSodAllowanceReason({ governanceMode: 'DUAL_DUTY_MAKER_CHECKER', waiverRef: 'WAIV-2026-01' }), 'LEGITIMATE_APPROVED_WAIVER');
  assert.equal(resolveSodAllowanceReason({ governanceMode: 'SOD_DISABLED' }), 'DELIBERATE_SOD_DISABLED');
  assert.equal(resolveSodAllowanceReason({ governanceMode: 'DUAL_DUTY_MAKER_CHECKER', blocked: true }), 'DENIED_FAIL_CLOSED');

  // Fail closed when conflictRuleId, conflictingDuties, or pairedAuditRef is missing
  assert.throws(
    () => buildPairedSodViolationPayload({ conflictingDuties: ['a', 'b'], pairedAuditRef: 'audit_logs:1' }),
    /conflictRuleId/,
  );
  assert.throws(
    () => buildPairedSodViolationPayload({ conflictRuleId: 'SOD-AP-01', conflictingDuties: ['only-one'], pairedAuditRef: 'audit_logs:1' }),
    /conflictingDuties/,
  );
  assert.throws(
    () => buildPairedSodViolationPayload({ conflictRuleId: 'SOD-AP-01', conflictingDuties: ['bill.create', 'bill.approve'] }),
    /pairedAuditRef/,
  );
});

test('#1218 AC-02.1 & AC-02.2: audit_logs commits paired SoD violation atomically, rolls back on error, and detects SHA-256 tampering', () => {
  const db = createAuditTestDb();
  let govMode = 'SINGLE_OWNER';
  const audit = createAuditLog(db, { getGovernanceMode: () => govMode });

  // 1. Legitimate Single Owner allowance
  const soloPair = audit.recordWithPairedSodViolation({
    primary: {
      actor: { id: 1, username: 'owner1', role: 'business_owner' },
      action: 'bill.approve',
      targetType: 'supplier_bill',
      targetId: 'BILL-101',
    },
    sodViolation: {
      conflictRuleId: 'SOD-AP-001',
      conflictingDuties: ['payables:bill:create', 'payables:bill:approve'],
    },
  });
  assert.equal(soloPair.pairedViolationEntry.pairedAuditId, soloPair.primaryEntry.id);
  assert.equal(soloPair.pairedViolationEntry.action, 'sod.violation.allowed');
  assert.equal(soloPair.pairedViolationEntry.sodViolation.allowanceReason, 'LEGITIMATE_SINGLE_OWNER');
  assert.equal(soloPair.pairedViolationEntry.sodViolation.legitimateAllowance, true);
  assert.match(soloPair.pairedViolationEntry.sodViolation.explanation, /Single Owner/);

  // 2. Deliberate SOD_DISABLED override
  govMode = 'SOD_DISABLED';
  const disabledPair = audit.recordWithPairedSodViolation({
    primary: {
      actor: { id: 1, username: 'owner1', role: 'admin' },
      action: 'payment_batch.release',
      targetType: 'payment_batch',
      targetId: 'BATCH-7',
    },
    sodViolation: {
      conflictRuleId: 'SOD-AP-002',
      conflictingDuties: ['payables:batch:draft', 'payables:batch:release'],
    },
  });
  assert.equal(disabledPair.pairedViolationEntry.sodViolation.allowanceReason, 'DELIBERATE_SOD_DISABLED');
  assert.equal(disabledPair.pairedViolationEntry.sodViolation.legitimateAllowance, false);

  // 3. Atomic rollback when paired SoD violation metadata is invalid (primary must NOT persist)
  const countBefore = db.prepare('SELECT COUNT(*) AS c FROM audit_logs').get().c;
  assert.throws(() => {
    audit.recordWithPairedSodViolation({
      primary: {
        actor: { id: 1, username: 'owner1' },
        action: 'journal.approve',
        targetType: 'journal',
        targetId: 'J-999',
      },
      sodViolation: {
        conflictRuleId: '', // invalid — forces rollback
        conflictingDuties: ['books:journal:create', 'books:journal:approve'],
      },
    });
  }, /conflictRuleId/);
  const countAfter = db.prepare('SELECT COUNT(*) AS c FROM audit_logs').get().c;
  assert.equal(countAfter, countBefore);

  // 4. Auditor Export Package categorizes legitimate vs deliberate overrides
  const mockLedger = {
    resolveLedger: () => ({ id: 1, name: 'Main Ledger', currency: 'AUD' }),
    listAccounts: () => [],
  };
  const mockReports = {
    getTrialBalance: () => ({}),
    getBalanceSheet: () => ({}),
    getIncomeStatement: () => ({}),
  };
  const bundle = buildAuditorExportBundle(db, mockLedger, mockReports, 1);
  assert.equal(bundle.auditChainVerification.valid, true);
  assert.equal(bundle.sodViolations.total, 2);
  assert.equal(bundle.sodViolations.legitimateAllowances.length, 1);
  assert.equal(bundle.sodViolations.deliberateOverrides.length, 1);

  // 5. Out-of-band tampering disguising DELIBERATE_SOD_DISABLED as LEGITIMATE_SINGLE_OWNER breaks SHA-256 chain
  const tamperedJson = JSON.stringify({
    ...disabledPair.pairedViolationEntry.sodViolation,
    allowanceReason: 'LEGITIMATE_SINGLE_OWNER',
    legitimateAllowance: true,
  });
  db.prepare('UPDATE audit_logs SET sod_violation_json = ? WHERE id = ?').run(
    tamperedJson,
    disabledPair.pairedViolationEntry.id,
  );
  const check = verifyAuditLogChain(db);
  assert.equal(check.valid, false);
  assert.equal(check.brokenAtId, disabledPair.pairedViolationEntry.id);
});

test('#1218 AC-02.1 & AC-02.2: module_audit_events commits paired SoD violation atomically and detects digest tampering', () => {
  const db = new DatabaseSync(':memory:');
  const { primary, paired } = recordModuleActionWithSodViolation(db, {
    primaryInput: {
      moduleKey: 'entry.pay',
      category: 'operational.mutation',
      action: 'entry.pay.run.post',
      outcome: 'success',
      governanceMode: 'TWO_PARTY_FOUR_EYES',
      tenantScope: { entityId: 'acme', ledgerId: 1 },
      identities: {
        initiatingPrincipal: { id: '4', type: 'human', label: 'Payroll Lead', initiatedAt: new Date().toISOString() },
      },
    },
    sodViolation: {
      conflictRuleId: 'SOD-PAY-001',
      conflictingDuties: ['payroll:employee:manage', 'payroll:run:post'],
      compensatingControlRef: 'CTRL-DIRECTOR-BANK-RELEASE',
    },
  });

  assert.equal(paired.event.sodViolation.pairedAuditRef, primary.event.auditRecordId);
  assert.equal(paired.event.sodViolation.allowanceReason, 'LEGITIMATE_COMPENSATING_CONTROL');
  assert.equal(paired.event.sodViolation.legitimateAllowance, true);
  assert.match(paired.event.sodViolation.explanation, /CTRL-DIRECTOR-BANK-RELEASE/);

  const beforeTamper = listModuleAuditEvents(db);
  assert.equal(beforeTamper.integrity.valid, true);

  // Tamper with sod_violation_json out-of-band
  db.prepare('UPDATE module_audit_events SET sod_violation_json = ? WHERE id = 2').run(
    JSON.stringify({ ...paired.event.sodViolation, explanation: 'Forged explanation' }),
  );
  const afterTamper = listModuleAuditEvents(db);
  assert.equal(afterTamper.integrity.valid, false);
});
