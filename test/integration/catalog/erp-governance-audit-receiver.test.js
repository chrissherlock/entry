import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openErpDatabase, createErpStore } from '../../../src/models/erp/erp-db.js';
import {
  GOVERNANCE_AUDIT_TARGET_KINDS,
  GovernanceAuditError,
  computeGovernanceEnvelopeHash,
} from '../../../src/models/erp/governance-audit-receiver.js';

function createErpFixture(t) {
  const erpGuid = '11111111-2222-4333-8444-555555555555';
  const erpDb = openErpDatabase(':memory:', { erpGuid, systemName: 'Test ERP' });
  const erp = createErpStore(erpDb, { erpGuid, systemName: 'Test ERP' });
  t.after(() => erp.close());
  return erp;
}

function signEnvelope(base) {
  return { ...base, payloadHash: computeGovernanceEnvelopeHash(base) };
}

function buildGenericConfigEnvelope(overrides = {}) {
  return signEnvelope({
    schemaVersion: 2,
    targetKind: GOVERNANCE_AUDIT_TARGET_KINDS.ACCOUNT_CONTROL_CONFIGURATION,
    eventType: 'books.control_account.configured',
    sourceEventId: 'gov_cfg_001',
    scope: {
      ledgerRef: 'ldg_au_main',
      entityRef: 'ae_0123456789abcdef0123456789abcdef',
      ownershipAssignmentRef: 'own_evt_9',
      ownershipVersion: 2,
    },
    target: { type: 'account', id: '2120' },
    actor: { id: 1, username: 'admin' },
    activeDuty: 'admin',
    reason: 'Configure PAYG payable control flag',
    occurredAt: '2026-12-28T00:05:00.000Z',
    requestId: 'req_001',
    correlationId: 'corr_001',
    before: {
      isControlAccount: false,
      ownerModuleKey: null,
      ownerModuleGuid: null,
      allowManualOverride: true,
    },
    after: {
      isControlAccount: true,
      ownerModuleKey: 'entry.pay',
      ownerModuleGuid: null,
      allowManualOverride: false,
    },
    ...overrides,
  });
}

function buildRoleAssignmentEnvelope(overrides = {}) {
  return signEnvelope({
    schemaVersion: 2,
    targetKind: GOVERNANCE_AUDIT_TARGET_KINDS.CONTROL_ACCOUNT_ROLE_ASSIGNMENT,
    eventType: 'books.control_account.role_assigned',
    sourceEventId: 'gov_role_001',
    roleId: 'payroll.payg_withholding_liability',
    assignmentRef: 'cra_001',
    scopeKey: 'ae_0123456789abcdef0123456789abcdef',
    scope: {
      ledgerRef: 'ldg_au_main',
      entityRef: 'ae_0123456789abcdef0123456789abcdef',
      ownershipAssignmentRef: 'own_evt_9',
      ownershipVersion: 2,
    },
    target: { type: 'account', id: '2120' },
    actor: { id: 1, username: 'admin' },
    activeDuty: 'admin',
    reason: 'Assign canonical PAYG liability role',
    occurredAt: '2026-12-28T00:10:00.000Z',
    requestId: 'req_002',
    correlationId: 'corr_002',
    before: null,
    after: {
      assignmentRef: 'cra_001',
      roleId: 'payroll.payg_withholding_liability',
      accountId: 2120,
      scopeKey: 'ae_0123456789abcdef0123456789abcdef',
      ownerModuleKey: 'entry.pay',
      ownerModuleGuid: null,
      effectiveFrom: '2026-01-01',
      effectiveTo: null,
      status: 'ACTIVE',
    },
    ...overrides,
  });
}

test('#609 AC-02.1 & AC-03: ACCOUNT_CONTROL_CONFIGURATION accepts nullable ownerModuleGuid, rejects roleId, preserves occurredAt, and is idempotent', (t) => {
  const erp = createErpFixture(t);
  const env = buildGenericConfigEnvelope();

  const receipt1 = erp.receiveGovernanceAuditEnvelope(env);
  assert.equal(receipt1.idempotentReplay, false);
  assert.equal(receipt1.targetKind, 'ACCOUNT_CONTROL_CONFIGURATION');
  assert.ok(receipt1.auditLogId > 0);

  // Exact replay returns the same receipt and auditLogId without duplicating erp_audit_logs
  const receipt2 = erp.receiveGovernanceAuditEnvelope(env);
  assert.equal(receipt2.idempotentReplay, true);
  assert.equal(receipt2.receiptRef, receipt1.receiptRef);
  assert.equal(receipt2.auditLogId, receipt1.auditLogId);

  // Same sourceEventId with mutated payload fails closed (409)
  const mutated = buildGenericConfigEnvelope({ reason: 'Tampered reason' });
  assert.throws(
    () => erp.receiveGovernanceAuditEnvelope(mutated),
    (err) => err instanceof GovernanceAuditError && err.status === 409 && err.code === 'GOVERNANCE_AUDIT_HASH_CONFLICT'
  );

  // Generic configuration with roleId fails closed
  const withRole = buildGenericConfigEnvelope({ sourceEventId: 'gov_cfg_bad_role', roleId: 'payroll.payg_withholding_liability' });
  assert.throws(
    () => erp.receiveGovernanceAuditEnvelope(withRole),
    (err) => err instanceof GovernanceAuditError && err.code === 'GOVERNANCE_AUDIT_UNEXPECTED_ROLE_FIELDS'
  );

  // Audit log preserves occurredAt and books.control_account.configured action
  const logs = erp.listErpAuditLogs(10);
  const saved = logs.find((l) => l.id === receipt1.auditLogId);
  assert.ok(saved);
  assert.equal(saved.action, 'books.control_account.configured');
  assert.equal(saved.createdAt, '2026-12-28T00:05:00.000Z');
  assert.equal(saved.details.targetKind, 'ACCOUNT_CONTROL_CONFIGURATION');
});

test('#609 AC-02.2 & AC-03: CONTROL_ACCOUNT_ROLE_ASSIGNMENT requires admitted canonical roleId, canonical owner, and rejects spoofed/missing targetKind', (t) => {
  const erp = createErpFixture(t);
  const validRoleEnv = buildRoleAssignmentEnvelope();
  const receipt = erp.receiveGovernanceAuditEnvelope(validRoleEnv);
  assert.equal(receipt.idempotentReplay, false);
  assert.equal(receipt.targetKind, 'CONTROL_ACCOUNT_ROLE_ASSIGNMENT');

  // Legacy/unknown roleId rejected
  const badRole = buildRoleAssignmentEnvelope({
    sourceEventId: 'gov_role_bad',
    roleId: 'PAYROLL_CLEARING',
    after: { ...validRoleEnv.after, roleId: 'PAYROLL_CLEARING' },
  });
  assert.throws(
    () => erp.receiveGovernanceAuditEnvelope(badRole),
    (err) => err instanceof GovernanceAuditError && err.code === 'GOVERNANCE_AUDIT_UNKNOWN_ROLE'
  );

  // Missing or unknown targetKind rejected
  const noKind = signEnvelope({ ...validRoleEnv, sourceEventId: 'gov_no_kind', targetKind: 'UNKNOWN_KIND' });
  assert.throws(
    () => erp.receiveGovernanceAuditEnvelope(noKind),
    (err) => err instanceof GovernanceAuditError && err.code === 'GOVERNANCE_AUDIT_INVALID_TARGET_KIND'
  );

  // Tampered payloadHash rejected
  assert.throws(
    () => erp.receiveGovernanceAuditEnvelope({ ...validRoleEnv, sourceEventId: 'gov_tampered', payloadHash: 'a'.repeat(64) }),
    (err) => err instanceof GovernanceAuditError && err.code === 'GOVERNANCE_AUDIT_HASH_MISMATCH'
  );
});

test('#609 AC-03.2: legacy untyped v1 erp_audit_logs rows remain readable without inferred targetKind or roleId', (t) => {
  const erp = createErpFixture(t);
  erp.recordErpAudit({ id: 1, username: 'legacy-admin' }, 'books.control_account.configured', 'account', '2000', {
    accountCode: '2000',
    accountName: 'Accounts Payable',
    before: { isControlAccount: false },
    after: { isControlAccount: true, ownerModuleKey: 'entry.books.ap' },
  });
  const logs = erp.listErpAuditLogs(10);
  const legacy = logs.find((l) => l.targetId === '2000');
  assert.ok(legacy);
  assert.equal(legacy.action, 'books.control_account.configured');
  assert.equal(legacy.details.targetKind, undefined);
  assert.equal(legacy.details.roleId, undefined);
});

test('#607 AC-01.2 & AC-02.1: rejects non-UTC/calendar-invalid timestamps, missing #621 scope, invalid GUIDs, and non-control owner fields before writing', (t) => {
  const erp = createErpFixture(t);
  const validGuid = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';

  // Valid generic configuration with explicit ownerModuleGuid succeeds
  const withGuid = buildGenericConfigEnvelope({
    sourceEventId: 'gov_cfg_valid_guid',
    after: {
      isControlAccount: true,
      ownerModuleKey: 'entry.pay',
      ownerModuleGuid: validGuid,
      allowManualOverride: false,
    },
  });
  const receipt = erp.receiveGovernanceAuditEnvelope(withGuid);
  assert.equal(receipt.idempotentReplay, false);

  // Valid disable control account (both owner fields null) succeeds
  const disableCtrl = buildGenericConfigEnvelope({
    sourceEventId: 'gov_cfg_disable',
    before: {
      isControlAccount: true,
      ownerModuleKey: 'entry.pay',
      ownerModuleGuid: null,
      allowManualOverride: false,
    },
    after: {
      isControlAccount: false,
      ownerModuleKey: null,
      ownerModuleGuid: null,
      allowManualOverride: true,
    },
  });
  assert.equal(erp.receiveGovernanceAuditEnvelope(disableCtrl).idempotentReplay, false);

  const countBeforeFailures = erp.listErpAuditLogs(50).length;

  // Non-UTC offset timestamp rejected
  assert.throws(
    () => erp.receiveGovernanceAuditEnvelope(buildGenericConfigEnvelope({ sourceEventId: 'gov_bad_tz', occurredAt: '2026-12-28T10:05:00+10:00' })),
    (err) => err instanceof GovernanceAuditError && err.code === 'GOVERNANCE_AUDIT_INVALID_TIMESTAMP'
  );

  // Calendar-invalid UTC timestamp (Feb 30) rejected
  assert.throws(
    () => erp.receiveGovernanceAuditEnvelope(buildGenericConfigEnvelope({ sourceEventId: 'gov_bad_cal', occurredAt: '2026-02-30T00:05:00.000Z' })),
    (err) => err instanceof GovernanceAuditError && err.code === 'GOVERNANCE_AUDIT_INVALID_TIMESTAMP'
  );

  // Missing #621 scope field rejected
  assert.throws(
    () => erp.receiveGovernanceAuditEnvelope(buildGenericConfigEnvelope({
      sourceEventId: 'gov_bad_scope',
      scope: { ledgerRef: 'ldg_au_main', entityRef: '', ownershipAssignmentRef: 'own_evt_9', ownershipVersion: 2 },
    })),
    (err) => err instanceof GovernanceAuditError && err.code === 'GOVERNANCE_AUDIT_INVALID_SCOPE'
  );

  // Invalid ownerModuleGuid format rejected
  assert.throws(
    () => erp.receiveGovernanceAuditEnvelope(buildGenericConfigEnvelope({
      sourceEventId: 'gov_bad_guid',
      after: { isControlAccount: true, ownerModuleKey: 'entry.pay', ownerModuleGuid: 'not-a-uuid', allowManualOverride: false },
    })),
    (err) => err instanceof GovernanceAuditError && err.code === 'GOVERNANCE_AUDIT_INVALID_GUID'
  );

  // Non-control account with non-null ownerModuleKey rejected (ADR-0006 invariant)
  assert.throws(
    () => erp.receiveGovernanceAuditEnvelope(buildGenericConfigEnvelope({
      sourceEventId: 'gov_bad_nonctrl',
      after: { isControlAccount: false, ownerModuleKey: 'entry.pay', ownerModuleGuid: null, allowManualOverride: true },
    })),
    (err) => err instanceof GovernanceAuditError && err.code === 'GOVERNANCE_AUDIT_INVALID_SNAPSHOT'
  );

  // Pre-write rejection verified: zero new audit rows written
  assert.equal(erp.listErpAuditLogs(50).length, countBeforeFailures);
});

test('#607 AC-02.2: rejects role-assignment owner, target accountId, assignmentRef, and scopeKey mismatches', (t) => {
  const erp = createErpFixture(t);
  const base = buildRoleAssignmentEnvelope();

  // Wrong canonical ownerModuleKey rejected
  assert.throws(
    () => erp.receiveGovernanceAuditEnvelope(buildRoleAssignmentEnvelope({
      sourceEventId: 'gov_role_wrong_owner',
      after: { ...base.after, ownerModuleKey: 'entry.books.ap' },
    })),
    (err) => err instanceof GovernanceAuditError && err.code === 'GOVERNANCE_AUDIT_INVALID_OWNER'
  );

  // Snapshot accountId != target.id rejected
  assert.throws(
    () => erp.receiveGovernanceAuditEnvelope(buildRoleAssignmentEnvelope({
      sourceEventId: 'gov_role_wrong_acct',
      after: { ...base.after, accountId: 9999 },
    })),
    (err) => err instanceof GovernanceAuditError && err.code === 'GOVERNANCE_AUDIT_TARGET_MISMATCH'
  );

  // Snapshot assignmentRef != envelope.assignmentRef rejected
  assert.throws(
    () => erp.receiveGovernanceAuditEnvelope(buildRoleAssignmentEnvelope({
      sourceEventId: 'gov_role_wrong_ref',
      after: { ...base.after, assignmentRef: 'cra_other' },
    })),
    (err) => err instanceof GovernanceAuditError && err.code === 'GOVERNANCE_AUDIT_ASSIGNMENT_MISMATCH'
  );

  // Snapshot scopeKey != envelope.scopeKey rejected
  assert.throws(
    () => erp.receiveGovernanceAuditEnvelope(buildRoleAssignmentEnvelope({
      sourceEventId: 'gov_role_wrong_scope_key',
      after: { ...base.after, scopeKey: 'ae_other_entity' },
    })),
    (err) => err instanceof GovernanceAuditError && err.code === 'GOVERNANCE_AUDIT_SCOPE_KEY_MISMATCH'
  );

  // Missing required entity scopeKey rejected
  assert.throws(
    () => erp.receiveGovernanceAuditEnvelope(buildRoleAssignmentEnvelope({
      sourceEventId: 'gov_role_missing_scope_key',
      scopeKey: '',
      after: { ...base.after, scopeKey: '' },
    })),
    (err) => err instanceof GovernanceAuditError && err.code === 'GOVERNANCE_AUDIT_SCOPE_KEY_REQUIRED'
  );
});

test('#607 AC-03.1 & AC-03.2: verifies hash sensitivity, cross-target-kind collision quarantine (409), and atomic rollback on receipt fault', (t) => {
  const erpGuid = '11111111-2222-4333-8444-555555555555';
  const erpDb = openErpDatabase(':memory:', { erpGuid, systemName: 'Test ERP' });
  const erp = createErpStore(erpDb, { erpGuid, systemName: 'Test ERP' });
  t.after(() => erp.close());

  const cfgEnv = buildGenericConfigEnvelope({ sourceEventId: 'gov_shared_evt_001' });
  const receipt = erp.receiveGovernanceAuditEnvelope(cfgEnv);
  assert.equal(receipt.idempotentReplay, false);

  // Mutating any identity/scope field changes canonical hash
  const hashOriginal = computeGovernanceEnvelopeHash(cfgEnv);
  assert.notEqual(computeGovernanceEnvelopeHash({ ...cfgEnv, scope: { ...cfgEnv.scope, entityRef: 'ae_other' } }), hashOriginal);
  assert.notEqual(computeGovernanceEnvelopeHash({ ...cfgEnv, targetKind: 'CONTROL_ACCOUNT_ROLE_ASSIGNMENT' }), hashOriginal);

  // Cross-target-kind collision with same sourceEventId is quarantined (409)
  const collidingRoleEnv = buildRoleAssignmentEnvelope({ sourceEventId: 'gov_shared_evt_001' });
  assert.throws(
    () => erp.receiveGovernanceAuditEnvelope(collidingRoleEnv),
    (err) => err instanceof GovernanceAuditError && err.status === 409 && err.code === 'GOVERNANCE_AUDIT_HASH_CONFLICT'
  );

  // Atomic rollback: inject a receipt-table write fault and verify erp_audit_logs has zero orphaned rows
  const logsBeforeFault = erp.listErpAuditLogs(50).length;
  erpDb.exec(`
    CREATE TRIGGER trg_test_receipt_fault
      BEFORE INSERT ON erp_governance_audit_receipts
      WHEN NEW.source_event_id = 'gov_fault_rollback'
      BEGIN SELECT RAISE(ABORT, 'Injected receipt fault'); END;
  `);
  assert.throws(
    () => erp.receiveGovernanceAuditEnvelope(buildRoleAssignmentEnvelope({ sourceEventId: 'gov_fault_rollback' })),
    /Injected receipt fault/
  );
  assert.equal(erp.listErpAuditLogs(50).length, logsBeforeFault);
  const orphan = erpDb.prepare(`SELECT id FROM erp_governance_audit_receipts WHERE source_event_id = ?`).get('gov_fault_rollback');
  assert.equal(orphan, undefined);
});

test('#604 AC-01–AC-04: receiveBooksGovernanceAuditIntent persists durable quarantine on collision, enforces immutability, rolls back both directions, and succeeds on retry', (t) => {
  const erpGuid = '11111111-2222-4333-8444-555555555555';
  const erpDb = openErpDatabase(':memory:', { erpGuid, systemName: 'Test ERP' });
  const erp = createErpStore(erpDb, { erpGuid, systemName: 'Test ERP' });
  t.after(() => erp.close());

  // 1. Trusted store API receiveBooksGovernanceAuditIntent() commits audit + receipt atomically
  const firstEnv = buildGenericConfigEnvelope({ sourceEventId: 'gov_604_001' });
  const r1 = erp.receiveBooksGovernanceAuditIntent(firstEnv);
  assert.equal(r1.idempotentReplay, false);
  assert.equal(erp.listGovernanceAuditReceipts(20).length, 1);

  // Sequential replay returns identical receipt and auditLogId
  const r2 = erp.receiveBooksGovernanceAuditIntent(firstEnv);
  assert.equal(r2.idempotentReplay, true);
  assert.equal(r2.receiptRef, r1.receiptRef);
  assert.equal(r2.auditLogId, r1.auditLogId);
  assert.equal(erp.listGovernanceAuditReceipts(20).length, 1);

  // 2. Conflicting payload on same sourceEventId durably quarantines without mutating original receipt
  let collisionErr = null;
  try {
    erp.receiveBooksGovernanceAuditIntent(buildGenericConfigEnvelope({ sourceEventId: 'gov_604_001', reason: 'Mutated conflict' }));
  } catch (err) {
    collisionErr = err;
  }
  assert.ok(collisionErr instanceof GovernanceAuditError);
  assert.equal(collisionErr.status, 409);
  assert.equal(collisionErr.code, 'GOVERNANCE_AUDIT_HASH_CONFLICT');
  assert.ok(collisionErr.details?.quarantineRef);
  assert.equal(collisionErr.details.originalReceiptRef, r1.receiptRef);
  assert.equal(collisionErr.details.originalAuditLogId, r1.auditLogId);

  const quarantine = erp.listGovernanceAuditQuarantine(20);
  assert.equal(quarantine.length, 1);
  assert.equal(quarantine[0].quarantineRef, collisionErr.details.quarantineRef);
  assert.equal(quarantine[0].sourceEventId, 'gov_604_001');
  assert.equal(quarantine[0].originalReceiptRef, r1.receiptRef);
  assert.equal(quarantine[0].originalAuditLogId, r1.auditLogId);

  // Immutability triggers protect both receipt and quarantine tables
  assert.throws(() => erpDb.prepare(`DELETE FROM erp_governance_audit_receipts WHERE source_event_id = ?`).run('gov_604_001'), /cannot be deleted/);
  assert.throws(() => erpDb.prepare(`UPDATE erp_governance_audit_quarantine SET conflict_reason = 'tampered' WHERE source_event_id = ?`).run('gov_604_001'), /immutable/);
  assert.throws(() => erpDb.prepare(`DELETE FROM erp_governance_audit_quarantine WHERE source_event_id = ?`).run('gov_604_001'), /cannot be deleted/);

  // 3. Rollback direction A: audit-log insert fault leaves zero receipts and retry succeeds after fault clears
  const auditCountBeforeA = erp.listErpAuditLogs(50).length;
  const receiptCountBeforeA = erp.listGovernanceAuditReceipts(50).length;
  erpDb.exec(`
    CREATE TRIGGER trg_test_audit_fault_604
      BEFORE INSERT ON erp_audit_logs
      WHEN NEW.details_json LIKE '%gov_604_audit_fault%'
      BEGIN SELECT RAISE(ABORT, 'Injected audit insert fault'); END;
  `);
  const auditFaultEnv = buildGenericConfigEnvelope({ sourceEventId: 'gov_604_audit_fault' });
  assert.throws(() => erp.receiveBooksGovernanceAuditIntent(auditFaultEnv), /Injected audit insert fault/);
  assert.equal(erp.listErpAuditLogs(50).length, auditCountBeforeA);
  assert.equal(erp.listGovernanceAuditReceipts(50).length, receiptCountBeforeA);

  erpDb.exec(`DROP TRIGGER trg_test_audit_fault_604;`);
  const retryA = erp.receiveBooksGovernanceAuditIntent(auditFaultEnv);
  assert.equal(retryA.idempotentReplay, false);
  assert.equal(erp.listGovernanceAuditReceipts(50).length, receiptCountBeforeA + 1);

  // 4. Rollback direction B: receipt insert fault leaves zero audit rows and retry succeeds after fault clears
  const auditCountBeforeB = erp.listErpAuditLogs(50).length;
  const receiptCountBeforeB = erp.listGovernanceAuditReceipts(50).length;
  erpDb.exec(`
    CREATE TRIGGER trg_test_receipt_fault_604
      BEFORE INSERT ON erp_governance_audit_receipts
      WHEN NEW.source_event_id = 'gov_604_receipt_fault'
      BEGIN SELECT RAISE(ABORT, 'Injected receipt insert fault'); END;
  `);
  const receiptFaultEnv = buildRoleAssignmentEnvelope({ sourceEventId: 'gov_604_receipt_fault' });
  assert.throws(() => erp.receiveBooksGovernanceAuditIntent(receiptFaultEnv), /Injected receipt insert fault/);
  assert.equal(erp.listErpAuditLogs(50).length, auditCountBeforeB);
  assert.equal(erp.listGovernanceAuditReceipts(50).length, receiptCountBeforeB);

  erpDb.exec(`DROP TRIGGER trg_test_receipt_fault_604;`);
  const retryB = erp.receiveBooksGovernanceAuditIntent(receiptFaultEnv);
  assert.equal(retryB.idempotentReplay, false);
  assert.equal(erp.listGovernanceAuditReceipts(50).length, receiptCountBeforeB + 1);
});
