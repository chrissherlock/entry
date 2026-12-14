import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  MODULE_ROLE_CATALOG,
  JOB_ROLE_TEMPLATES,
  mapLegacyGlobalRoleToModuleGrants,
  validateDomainRole,
  validateWaiverSubmission,
  evaluateSodConflicts,
} from '../src/models/erp/sod-conflict-matrix.js';

describe('Per-Module RBAC & Cross-Module SoD Conflict Matrix — Unit Tests (ADR-0012)', () => {
  it('provides clean SoD-compliant Job Role Templates for segregated roles (Controller, Bookkeeper, Treasury Reconciler, External Auditor)', () => {
    for (const key of ['controller', 'bookkeeper', 'ap_clerk', 'payroll_officer', 'treasury_reconciler', 'external_auditor']) {
      const tpl = JOB_ROLE_TEMPLATES[key];
      assert.ok(tpl, `Expected template ${key}`);
      const res = evaluateSodConflicts({
        targetUserId: 10,
        actorUserId: 1,
        grants: { isErpAdmin: false, modules: tpl.modules },
        governanceMode: 'DUAL_DUTY_MAKER_CHECKER',
      });
      assert.equal(res.canSave, true, `Template ${key} should have zero blocking conflicts, got: ${JSON.stringify(res.conflicts)}`);
      assert.equal(res.summary.critical, 0);
      assert.equal(res.summary.unwaivedHigh, 0);
    }
  });

  it('hard-blocks CRITICAL conflicts (SOD-CRIT-01 self-escalation, SOD-CRIT-02 same-module admin + approver) in DUAL_DUTY_MAKER_CHECKER', () => {
    const selfEsc = evaluateSodConflicts({
      targetUserId: 5,
      actorUserId: 5,
      previousGrants: { isErpAdmin: true, modules: { books: { operationalRole: 'viewer', isModuleAdmin: false } } },
      grants: { isErpAdmin: true, modules: { books: { operationalRole: 'approver', isModuleAdmin: false } } },
      governanceMode: 'DUAL_DUTY_MAKER_CHECKER',
    });
    assert.equal(selfEsc.canSave, false);
    assert.equal(selfEsc.blockingCode, 'SOD_CRITICAL_CONFLICT_FORBIDDEN');
    assert.ok(selfEsc.conflicts.some((c) => c.ruleCode === 'SOD-CRIT-01' && c.status === 'BLOCKED'));

    const sameModAdmin = evaluateSodConflicts({
      targetUserId: 9,
      actorUserId: 1,
      grants: { isErpAdmin: false, modules: { leases: { operationalRole: 'approver', isModuleAdmin: true } } },
      governanceMode: 'DUAL_DUTY_MAKER_CHECKER',
    });
    assert.equal(sameModAdmin.canSave, false);
    assert.equal(sameModAdmin.blockingCode, 'SOD_CRITICAL_CONFLICT_FORBIDDEN');
    assert.ok(sameModAdmin.conflicts.some((c) => c.ruleCode === 'SOD-CRIT-02' && c.status === 'BLOCKED'));
  });

  it('detects HIGH cross-module conflicts (Payables+Treasury, Payroll+Treasury, Subledger+Books Control Override) and unblocks when valid waivers are supplied', () => {
    const toxicGrants = {
      isErpAdmin: false,
      modules: {
        books: { operationalRole: 'approver', domainRole: 'control_overrider' },
        payables: { operationalRole: 'operator', domainRole: 'ap_clerk' },
        payroll: { operationalRole: 'operator', domainRole: '' },
        treasury: { operationalRole: 'approver', domainRole: 'bank_reconciler' },
      },
    };

    const blocked = evaluateSodConflicts({
      targetUserId: 7,
      actorUserId: 1,
      grants: toxicGrants,
      governanceMode: 'DUAL_DUTY_MAKER_CHECKER',
    });
    assert.equal(blocked.canSave, false);
    assert.equal(blocked.blockingCode, 'SOD_WAIVER_REQUIRED');
    const codes = blocked.conflicts.map((c) => c.ruleCode);
    assert.ok(codes.includes('SOD-HIGH-01'));
    assert.ok(codes.includes('SOD-HIGH-02'));
    assert.ok(codes.includes('SOD-HIGH-03'));

    // Supply active future waivers for all 3 HIGH rules
    const futureExpiry = new Date(Date.now() + 90 * 24 * 60 * 60 * 1000).toISOString();
    const waived = evaluateSodConflicts({
      targetUserId: 7,
      actorUserId: 1,
      grants: toxicGrants,
      governanceMode: 'DUAL_DUTY_MAKER_CHECKER',
      activeWaivers: ['SOD-HIGH-01', 'SOD-HIGH-02', 'SOD-HIGH-03'].map((ruleCode) => ({
        ruleCode,
        mitigatingControl: 'Director reviews signed monthly bank statements and payroll batches.',
        expiresAt: futureExpiry,
        approvedByUsername: 'director.admin',
      })),
    });
    assert.equal(waived.canSave, true);
    assert.equal(waived.summary.unwaivedHigh, 0);
    assert.ok(waived.conflicts.filter((c) => c.severity === 'HIGH').every((c) => c.status === 'WAIVED'));
  });

  it('treats all conflicts as non-blocking INFORMATIONAL in SINGLE_OWNER (Personal) mode', () => {
    const ownerGrants = {
      isErpAdmin: true,
      modules: JOB_ROLE_TEMPLATES.business_owner.modules,
    };
    const res = evaluateSodConflicts({
      targetUserId: 1,
      actorUserId: 1,
      grants: ownerGrants,
      governanceMode: 'SINGLE_OWNER',
    });
    assert.equal(res.canSave, true);
    assert.equal(res.blockingCode, null);
    assert.ok(res.conflicts.length > 0);
    assert.ok(res.conflicts.every((c) => c.status === 'INFORMATIONAL'));
  });

  it('validates domain roles, legacy global role mapping, and waiver submission constraints', () => {
    assert.equal(validateDomainRole('treasury', 'bank_reconciler'), 'bank_reconciler');
    assert.throws(() => validateDomainRole('treasury', 'ap_clerk'), (err) => err.code === 'INVALID_DOMAIN_ROLE');
    assert.equal(Object.keys(MODULE_ROLE_CATALOG).length, 11);

    const mapped = mapLegacyGlobalRoleToModuleGrants('payroll_clerk');
    assert.equal(mapped.payroll.operationalRole, 'operator');

    assert.throws(
      () => validateWaiverSubmission({ ruleCode: 'SOD-HIGH-01', mitigatingControl: 'too short', expiresAt: '2099-01-01T00:00:00Z' }),
      (err) => err.code === 'INVALID_SOD_WAIVER'
    );
    assert.throws(
      () => validateWaiverSubmission({ ruleCode: 'SOD-HIGH-01', mitigatingControl: 'Director signs monthly statements.', expiresAt: '2020-01-01T00:00:00Z' }),
      (err) => err.code === 'INVALID_SOD_WAIVER'
    );
  });
});
