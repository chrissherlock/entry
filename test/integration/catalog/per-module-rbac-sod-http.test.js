import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createTestCatalog as createCatalog } from '../../helpers/catalog-identity.js';
import { createApp } from '../../../src/app.js';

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
