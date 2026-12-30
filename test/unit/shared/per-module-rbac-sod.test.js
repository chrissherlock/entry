import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { PREDEFINED_ROLES } from '../../../src/models/auth/permissions.js';
import { MODULE_ROLE_CATALOG, JOB_ROLE_TEMPLATES, mapLegacyGlobalRoleToModuleGrants, validateDomainRole, validateModuleGrant, DOMAIN_ROLE_TIER_COMPATIBILITY, validateWaiverSubmission, evaluateSodConflicts } from '../../../src/models/erp/sod-conflict-matrix.js';

describe('Per-Module RBAC & Cross-Module SoD Conflict Matrix — Unit Tests (ADR-0012)', () => {
  it('provides clean SoD-compliant Job Role Templates for segregated roles (Controller, Bookkeeper, Treasury Reconciler, External Auditor)', () => {
    for (const key of ['controller', 'bookkeeper', 'ap_clerk', 'payroll_officer', 'treasury_reconciler', 'external_auditor', 'ar_specialist']) {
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

  it('validates specialist domain roles against active operational tiers', () => {
    for (const [moduleType, moduleSpec] of Object.entries(MODULE_ROLE_CATALOG)) {
      for (const { key: domainRole } of moduleSpec.domainRoles.filter((role) => role.key)) {
        const compatibleTiers = DOMAIN_ROLE_TIER_COMPATIBILITY[moduleType]?.[domainRole] || [];
        assert.ok(compatibleTiers.length > 0, `Missing compatibility policy for ${moduleType}:${domainRole}`);
        for (const tier of ['none', 'viewer']) {
          assert.throws(
            () => validateModuleGrant(moduleType, tier, domainRole),
            (error) => error.code === 'INACTIVE_TIER_DOMAIN_ROLE',
            `${moduleType}:${tier} must reject ${domainRole}`
          );
        }
        for (const tier of compatibleTiers) {
          assert.equal(validateModuleGrant(moduleType, tier, domainRole), domainRole);
        }
        for (const tier of ['operator', 'approver', 'owner'].filter((candidate) => !compatibleTiers.includes(candidate))) {
          assert.throws(
            () => validateModuleGrant(moduleType, tier, domainRole),
            (error) => error.code === 'INCOMPATIBLE_DOMAIN_ROLE_TIER',
            `${moduleType}:${tier} must reject incompatible ${domainRole}`
          );
        }
      }
    }
    assert.equal(validateModuleGrant('payables', 'viewer', ''), '');
    assert.equal(validateModuleGrant('books', 'none', ''), '');
    // Higher operational tiers are valid ceilings; the specialist role still
    // narrows effective authority (for example, AP Clerk + approver tier).
    assert.equal(validateModuleGrant('payables', 'approver', 'ap_clerk'), 'ap_clerk');
    assert.equal(validateModuleGrant('receivables', 'approver', 'ar_billing_clerk'), 'ar_billing_clerk');
    // Treasury reconciliation is an operator-level duty; the specialist role
    // blocks cash/payment actions independently of the general tier.
    assert.equal(validateModuleGrant('treasury', 'operator', 'bank_reconciler'), 'bank_reconciler');
    assert.throws(
      () => validateModuleGrant('payables', 'operator', 'ap_approver'),
      (error) => error.code === 'INCOMPATIBLE_DOMAIN_ROLE_TIER'
    );
    assert.throws(
      () => validateModuleGrant('payables', 'operator', 'not_a_role'),
      (error) => error.code === 'INVALID_DOMAIN_ROLE'
    );
  });

  it('does not count inactive Payables specialist grants as creators or approvers in SoD', () => {
    for (const operationalRole of ['none', 'viewer']) {
      for (const domainRole of ['ap_clerk', 'ap_approver']) {
        const result = evaluateSodConflicts({
          grants: {
            modules: {
              payables: { operationalRole, domainRole },
            },
          },
          governanceMode: 'DUAL_DUTY_MAKER_CHECKER',
        });
        assert.ok(
          !result.conflicts.some((conflict) => conflict.ruleCode === 'SOD-HIGH-05'),
          `${operationalRole} + ${domainRole} must not create a Payables creator/approver conflict`
        );
      }
    }

    const separatedClerk = evaluateSodConflicts({
      grants: { modules: { payables: { operationalRole: 'operator', domainRole: 'ap_clerk' } } },
    });
    const separatedApprover = evaluateSodConflicts({
      grants: { modules: { payables: { operationalRole: 'approver', domainRole: 'ap_approver' } } },
    });
    assert.ok(!separatedClerk.conflicts.some((conflict) => conflict.ruleCode === 'SOD-HIGH-05'));
    assert.ok(!separatedApprover.conflicts.some((conflict) => conflict.ruleCode === 'SOD-HIGH-05'));
  });

  it('lets specialist domain roles narrow higher tiers without inheriting other specialist duties', () => {
    const apClerk = evaluateSodConflicts({
      grants: {
        modules: {
          payables: { operationalRole: 'approver', domainRole: 'ap_clerk' },
        },
      },
      governanceMode: 'DUAL_DUTY_MAKER_CHECKER',
    });
    assert.ok(!apClerk.conflicts.some((conflict) => conflict.ruleCode === 'SOD-HIGH-05'));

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

  it('does not let specialist domain roles suppress owner-tier SoD authority', () => {
    for (const domainRole of ['cash_handler', 'bank_reconciler']) {
      const treasuryOwner = evaluateSodConflicts({
        grants: { modules: { treasury: { operationalRole: 'owner', domainRole } } },
        governanceMode: 'DUAL_DUTY_MAKER_CHECKER',
      });
      assert.ok(
        treasuryOwner.conflicts.some((conflict) => conflict.ruleCode === 'SOD-HIGH-04'),
        `Treasury owner with ${domainRole} must retain both cash and reconciliation authority`
      );
    }

    for (const domainRole of ['journal_preparer', 'journal_approver']) {
      const booksOwnerWithStock = evaluateSodConflicts({
        grants: {
          modules: {
            books: { operationalRole: 'owner', domainRole },
            stock: { operationalRole: 'operator', domainRole: '' },
          },
        },
        governanceMode: 'DUAL_DUTY_MAKER_CHECKER',
      });
      assert.ok(
        booksOwnerWithStock.conflicts.some((conflict) => conflict.ruleCode === 'SOD-HIGH-03'),
        `Books owner with ${domainRole} must retain control-override authority against subledger operators`
      );

      const booksOwnerWithTax = evaluateSodConflicts({
        grants: {
          modules: {
            books: { operationalRole: 'owner', domainRole },
            tax: { operationalRole: 'operator', domainRole: '' },
          },
        },
        governanceMode: 'DUAL_DUTY_MAKER_CHECKER',
      });
      assert.ok(
        booksOwnerWithTax.conflicts.some((conflict) => conflict.ruleCode === 'SOD-HIGH-06'),
        `Books owner with ${domainRole} must retain control-override authority against Tax filers`
      );
    }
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

  it('detects the Receivables cash-applier and approver SoD conflict', () => {
    const conflict = evaluateSodConflicts({
      grants: {
        isErpAdmin: false,
        modules: {
          receivables: {
            operationalRole: 'operator',
            domainRoles: ['ar_cash_applier', 'ar_approver'],
          },
        },
      },
      governanceMode: 'DUAL_DUTY_MAKER_CHECKER',
    });
    assert.ok(conflict.conflicts.some((item) => item.ruleCode === 'SOD-HIGH-07'));

    const separated = evaluateSodConflicts({
      grants: {
        isErpAdmin: false,
        modules: {
          receivables: { operationalRole: 'operator', domainRole: 'ar_cash_applier' },
        },
      },
      governanceMode: 'DUAL_DUTY_MAKER_CHECKER',
    });
    assert.ok(!separated.conflicts.some((item) => item.ruleCode === 'SOD-HIGH-07'));
  });

  it('detects all conflicts in SINGLE_OWNER mode, keeps HIGH/MEDIUM overlaps INFORMATIONAL, and still hard-blocks CRITICAL non-waivable conflicts (#1050)', () => {
    const ownerGrants = {
      isErpAdmin: true,
      modules: JOB_ROLE_TEMPLATES.business_owner.modules,
    };
    // Operational HIGH/MEDIUM overlaps remain visible as INFORMATIONAL (never suppressed)
    const res = evaluateSodConflicts({
      targetUserId: 1,
      actorUserId: 2,
      grants: ownerGrants,
      governanceMode: 'SINGLE_OWNER',
    });
    assert.equal(res.canSave, true);
    assert.equal(res.blockingCode, null);
    assert.ok(res.conflicts.length > 0);
    assert.equal(res.summary.critical, 0);
    assert.ok(res.conflicts.every((c) => c.status === 'INFORMATIONAL'));

    // CRITICAL non-waivable conflicts remain hard-blocked even in SINGLE_OWNER mode
    const selfEsc = evaluateSodConflicts({
      targetUserId: 1,
      actorUserId: 1,
      previousGrants: { isErpAdmin: false, modules: { books: { operationalRole: 'viewer', isModuleAdmin: false } } },
      grants: { isErpAdmin: true, modules: { books: { operationalRole: 'owner', isModuleAdmin: false } } },
      governanceMode: 'SINGLE_OWNER',
    });
    assert.equal(selfEsc.canSave, false);
    assert.equal(selfEsc.blockingCode, 'SOD_CRITICAL_CONFLICT_FORBIDDEN');
    assert.ok(selfEsc.conflicts.some((c) => c.ruleCode === 'SOD-CRIT-01' && c.status === 'BLOCKED'));

    const sameModAdmin = evaluateSodConflicts({
      targetUserId: 1,
      actorUserId: 2,
      grants: { isErpAdmin: false, modules: { payables: { operationalRole: 'owner', isModuleAdmin: true } } },
      governanceMode: 'SINGLE_OWNER',
    });
    assert.equal(sameModAdmin.canSave, false);
    assert.equal(sameModAdmin.blockingCode, 'SOD_CRITICAL_CONFLICT_FORBIDDEN');
    assert.ok(sameModAdmin.conflicts.some((c) => c.ruleCode === 'SOD-CRIT-02' && c.status === 'BLOCKED'));
  });

  it('maps every predefined legacy role explicitly and fails closed for unmapped roles', () => {
    for (const { key } of PREDEFINED_ROLES) {
      const grants = mapLegacyGlobalRoleToModuleGrants(key);
      assert.ok(grants && typeof grants === 'object', `Expected an explicit mapping for ${key}`);
      assert.ok(Object.keys(grants).length > 0 || ['it_admin', 'security_admin'].includes(key), `Expected a deliberate module mapping or explicit isolation for ${key}`);
      if (['it_admin', 'security_admin', 'compliance_officer', 'treasurer', 'ap_specialist', 'ar_specialist', 'payroll_admin', 'clerk'].includes(key)) {
        assert.notDeepEqual(grants.books, { operationalRole: 'operator', domainRole: 'journal_preparer' }, `${key} must not inherit the unsafe fallback`);
      }
    }

    assert.deepEqual(mapLegacyGlobalRoleToModuleGrants('it_admin'), {});
    assert.deepEqual(mapLegacyGlobalRoleToModuleGrants('security_admin'), {});
    assert.equal(mapLegacyGlobalRoleToModuleGrants('compliance_officer').books.operationalRole, 'approver');
    assert.equal(mapLegacyGlobalRoleToModuleGrants('treasurer').treasury.domainRole, 'bank_reconciler');
    assert.equal(mapLegacyGlobalRoleToModuleGrants('ap_specialist').payables.domainRole, 'ap_clerk');
    assert.equal(mapLegacyGlobalRoleToModuleGrants('payroll_admin').payroll.operationalRole, 'operator');
    assert.equal(mapLegacyGlobalRoleToModuleGrants('ar_specialist').books.operationalRole, 'viewer');
    assert.equal(mapLegacyGlobalRoleToModuleGrants('clerk').books.operationalRole, 'viewer');
    assert.deepEqual(mapLegacyGlobalRoleToModuleGrants('role-that-does-not-exist'), {});
  });

  it('validates domain roles, legacy global role mapping, and waiver submission constraints', () => {
    assert.equal(validateDomainRole('treasury', 'bank_reconciler'), 'bank_reconciler');
    assert.throws(() => validateDomainRole('treasury', 'ap_clerk'), (err) => err.code === 'INVALID_DOMAIN_ROLE');
    assert.equal(Object.keys(MODULE_ROLE_CATALOG).length, 12);
    assert.equal(validateDomainRole('receivables', 'ar_cash_applier'), 'ar_cash_applier');
    assert.throws(() => validateDomainRole('receivables', 'ap_clerk'), (err) => err.code === 'INVALID_DOMAIN_ROLE');

    assert.equal(mapLegacyGlobalRoleToModuleGrants('user').books.operationalRole, 'operator');
    const mapped = mapLegacyGlobalRoleToModuleGrants('payroll_clerk');
    assert.equal(mapped.payroll.operationalRole, 'operator');
    const arMapped = mapLegacyGlobalRoleToModuleGrants('ar_specialist');
    assert.equal(arMapped.receivables.operationalRole, 'operator');
    assert.equal(arMapped.receivables.domainRole, 'ar_billing_clerk');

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
