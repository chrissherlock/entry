import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createCatalog } from '../src/models/catalog/catalog.js';
import { createApp } from '../src/app.js';
import { PREDEFINED_ROLES } from '../src/models/auth/permissions.js';
import {
  MODULE_ROLE_CATALOG,
  JOB_ROLE_TEMPLATES,
  mapLegacyGlobalRoleToModuleGrants,
  validateDomainRole,
  validateModuleGrant,
  DOMAIN_ROLE_TIER_COMPATIBILITY,
  validateWaiverSubmission,
  evaluateSodConflicts,
} from '../src/models/erp/sod-conflict-matrix.js';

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

    const arBillingClerk = evaluateSodConflicts({
      grants: {
        modules: {
          receivables: { operationalRole: 'approver', domainRole: 'ar_billing_clerk' },
        },
      },
      governanceMode: 'DUAL_DUTY_MAKER_CHECKER',
    });
    assert.ok(!arBillingClerk.conflicts.some((conflict) => conflict.ruleCode === 'SOD-HIGH-07'));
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


describe('Per-Module RBAC & Cross-Module SoD — HTTP Integration Tests (ADR-0012)', () => {
  it('serves RBAC catalog, previews SoD conflicts, enforces CRITICAL hard-blocks & HIGH waivers, and audits waiver lifecycle', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-sod-http-'));
    const catalog = createCatalog(tmpDir, {
      initialAdmin: { username: 'sysadmin', password: 'CatalogPassword123!' },
    });

    const sys = catalog.createSystem(
      {
        name: 'SoD Corp Pty Ltd',
        currency: 'AUD',
        environment: 'prod',
        initialAdmin: {
          username: 'erp.admin',
          givenName: 'Alex',
          familyName: 'Admin',
          password: 'ErpAdminPassword123!',
          adminRole: 'admin',
        },
      },
      'sysadmin'
    );

    const ctx = catalog.getSystemContext(sys.slug);
    const staff = ctx.auth.createUser({
      username: 'finance.staff',
      givenName: 'Taylor',
      familyName: 'Staff',
      password: 'StaffPassword123!',
      role: 'bookkeeper',
      hasAdminDuty: false,
      allSystemsAccess: true,
      allAppsAccess: false,
      allowedAppKeys: ['entry'],
    });

    const app = createApp(catalog, { erpDataDir: tmpDir });
    const server = app.listen(0);
    const base = `http://127.0.0.1:${server.address().port}`;

    try {
      const loginRes = await fetch(`${base}/api/v1/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          username: 'erp.admin',
          password: 'ErpAdminPassword123!',
          duty: 'admin',
          systemSlug: sys.slug,
        }),
      });
      assert.equal(loginRes.status, 200);
      const adminCookie = loginRes.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
      const hdrs = { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch', Cookie: adminCookie };

      // 1. RBAC catalog endpoint
      const catRes = await fetch(`${base}/api/v1/erp/rbac/catalog`, { headers: { Cookie: adminCookie } });
      assert.equal(catRes.status, 200);
      const catBody = await catRes.json();
      assert.equal(Object.keys(catBody.moduleRoleCatalog).length, 12);
      assert.ok(catBody.jobRoleTemplates.length >= 9);
      assert.ok(catBody.sodRules.length >= 12);

      // 2. Preview toxic cross-module combo: Payables ap_clerk + Treasury bank_reconciler -> SOD-HIGH-01
      const toxicModules = {
        books: { operationalRole: 'viewer', domainRole: '' },
        payables: { operationalRole: 'operator', domainRole: 'ap_clerk' },
        treasury: { operationalRole: 'approver', domainRole: 'bank_reconciler' },
      };
      const prevRes = await fetch(`${base}/api/v1/erp/users/${staff.id}/grants/preview-sod`, {
        method: 'POST',
        headers: hdrs,
        body: JSON.stringify({ isErpAdmin: false, modules: toxicModules }),
      });
      assert.equal(prevRes.status, 200);
      const prevBody = await prevRes.json();
      assert.equal(prevBody.sodEvaluation.canSave, false);
      assert.equal(prevBody.sodEvaluation.blockingCode, 'SOD_WAIVER_REQUIRED');
      assert.ok(prevBody.sodEvaluation.conflicts.some((c) => c.ruleCode === 'SOD-HIGH-01'));

      // 3. Saving without waiver returns 409 SOD_WAIVER_REQUIRED
      const blockedPatch = await fetch(`${base}/api/v1/erp/users/${staff.id}/grants`, {
        method: 'PATCH',
        headers: hdrs,
        body: JSON.stringify({ isErpAdmin: false, modules: toxicModules }),
      });
      assert.equal(blockedPatch.status, 409);
      const blockedPatchBody = await blockedPatch.json();
      assert.equal(blockedPatchBody.code, 'SOD_WAIVER_REQUIRED');

      // 4. Saving WITH valid Risk Acceptance Waiver succeeds and persists domainRole + waiver
      const expiry = new Date(Date.now() + 60 * 24 * 60 * 60 * 1000).toISOString();
      const waivedPatch = await fetch(`${base}/api/v1/erp/users/${staff.id}/grants`, {
        method: 'PATCH',
        headers: hdrs,
        body: JSON.stringify({
          isErpAdmin: false,
          modules: toxicModules,
          waivers: [
            {
              ruleCode: 'SOD-HIGH-01',
              mitigatingControl: 'Managing Director reviews and co-signs all bank reconciliations and AP batch runs monthly.',
              expiresAt: expiry,
            },
          ],
        }),
      });
      assert.equal(waivedPatch.status, 200);
      const waivedBody = await waivedPatch.json();
      assert.equal(waivedBody.grants.modules.payables.domainRole, 'ap_clerk');
      assert.equal(waivedBody.grants.modules.treasury.domainRole, 'bank_reconciler');
      assert.equal(waivedBody.sodEvaluation.canSave, true);
      assert.equal(waivedBody.grants.activeWaivers.length, 1);

      const waiverId = waivedBody.grants.activeWaivers[0].id;

      // 5. Revoke waiver via DELETE /api/v1/erp/users/:id/sod-waivers/:waiverId
      const revokeRes = await fetch(`${base}/api/v1/erp/users/${staff.id}/sod-waivers/${waiverId}`, {
        method: 'DELETE',
        headers: hdrs,
      });
      assert.equal(revokeRes.status, 200);
      const revokeBody = await revokeRes.json();
      assert.equal(revokeBody.revoked, true);

      // 6. CRITICAL conflict (SOD-CRIT-02: same-module admin + approver) is hard-blocked even with a waiver
      const critRes = await fetch(`${base}/api/v1/erp/users/${staff.id}/grants`, {
        method: 'PATCH',
        headers: hdrs,
        body: JSON.stringify({
          isErpAdmin: false,
          modules: { leases: { operationalRole: 'approver', isModuleAdmin: true } },
          waivers: [
            {
              ruleCode: 'SOD-CRIT-02',
              mitigatingControl: 'Attempted waiver on a non-waivable CRITICAL conflict.',
              expiresAt: expiry,
            },
          ],
        }),
      });
      assert.equal(critRes.status, 409);
      const critBody = await critRes.json();
      assert.equal(critBody.code, 'SOD_CRITICAL_CONFLICT_FORBIDDEN');

      // 7. Verify audit log captured both grant and revocation
      const auditBody = await (await fetch(`${base}/api/v1/erp/audit-logs`, { headers: { Cookie: adminCookie } })).json();
      assert.ok(auditBody.auditLogs.some((a) => a.action === 'erp.sod_waiver.granted'));
      assert.ok(auditBody.auditLogs.some((a) => a.action === 'erp.sod_waiver.revoked'));
    } finally {
      server.close();
      catalog.closeAll?.();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
