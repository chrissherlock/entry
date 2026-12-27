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
