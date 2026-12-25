import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createTestCatalog as createCatalog } from '../../helpers/catalog-identity.js';
import { createApp } from '../../../src/app.js';

describe('System UI Preferences & Entity Conversion — HTTP Integration Tests', () => {
  it('enforces Admin Duty on system default & entity conversion while supporting independent per-user UI lens overrides', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-ui-conv-http-'));
    const catalog = createCatalog(tmpDir, {
      initialAdmin: { username: 'sysadmin', password: 'CatalogPassword123!' },
      disableTraceStore: true,
    });

    const sys = catalog.createSystem(
      {
        name: 'Household & Consulting',
        currency: 'AUD',
        environment: 'prod',
        initialAdmin: {
          username: 'owner.admin',
          givenName: 'Pat',
          familyName: 'Owner',
          password: 'OwnerAdminPassword123!',
          adminRole: 'admin',
        },
      },
      'sysadmin'
    );

    const ctx = catalog.getSystemContext(sys.slug);
    // Create an Operational-Duty Accountant user in the same ERP system
    ctx.auth.createUser({
      username: 'acct.user',
      givenName: 'Sam',
      familyName: 'Accountant',
      password: 'AcctPassword123!',
      role: 'accountant',
      hasAdminDuty: false,
      allSystemsAccess: true,
      allAppsAccess: true,
    });

    // Remove 1200 & 2000 (and any auto-seeded posting rules referencing them) so we can verify opt-in starter CoA creation over HTTP
    ctx.db
      .prepare(
        `DELETE FROM posting_rules
         WHERE debit_account_id IN (SELECT id FROM accounts WHERE code IN ('1200', '2000'))
            OR credit_account_id IN (SELECT id FROM accounts WHERE code IN ('1200', '2000'))
            OR tax_account_id IN (SELECT id FROM accounts WHERE code IN ('1200', '2000'))`
      )
      .run();
    ctx.db.prepare("DELETE FROM accounts WHERE code IN ('1200', '2000')").run();

    const app = createApp(catalog, { erpDataDir: tmpDir });
    const server = app.listen(0);
    const base = `http://127.0.0.1:${server.address().port}`;

    try {
      // 1. Login as ERP Admin (Admin Duty)
      const adminLogin = await fetch(`${base}/api/v1/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          username: 'owner.admin',
          password: 'OwnerAdminPassword123!',
          duty: 'admin',
          systemSlug: sys.slug,
        }),
      });
      assert.equal(adminLogin.status, 200);
      const adminCookie = adminLogin.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');

      // 2. Login as Accountant (Operational Duty)
      const acctLogin = await fetch(`${base}/api/v1/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          username: 'acct.user',
          password: 'AcctPassword123!',
          duty: 'operator',
          systemSlug: sys.slug,
        }),
      });
      assert.equal(acctLogin.status, 200);
      const acctCookie = acctLogin.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');

      // 3. Operational-Duty user cannot mutate system default UI or convert entity context
      const deniedDefault = await fetch(`${base}/api/v1/erp/settings/ui-default`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch', Cookie: acctCookie },
        body: JSON.stringify({ uiProfile: 'SIMPLIFIED_PERSONAL' }),
      });
      assert.equal(deniedDefault.status, 403);

      const deniedConv = await fetch(`${base}/api/v1/erp/entity-conversion/preview`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch', Cookie: acctCookie },
        body: JSON.stringify({ targetContext: { bookPurpose: 'HOUSEHOLD' } }),
      });
      assert.equal(deniedConv.status, 403);

      // 4. Admin sets system default UI to SIMPLIFIED_PERSONAL
      const setDefaultRes = await fetch(`${base}/api/v1/erp/settings/ui-default`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch', Cookie: adminCookie },
        body: JSON.stringify({ uiProfile: 'SIMPLIFIED_PERSONAL', showAccountingDetails: false }),
      });
      assert.equal(setDefaultRes.status, 200);
      const setDefaultBody = await setDefaultRes.json();
      assert.equal(setDefaultBody.systemDefaultUiPreferences.uiProfile, 'SIMPLIFIED_PERSONAL');

      // 5. Accountant inherits system default initially, then overrides personally to FULL_ACCOUNTING + v1.0 Kosciuszko
      const acctPrefsInitial = await (
        await fetch(`${base}/api/v1/erp/ui-preferences`, { headers: { Cookie: acctCookie } })
      ).json();
      assert.equal(acctPrefsInitial.uiProfile, 'SIMPLIFIED_PERSONAL');
      assert.equal(acctPrefsInitial.uiVersion, '2.0');
      assert.equal(acctPrefsInitial.uiCodename, 'Daintree');
      assert.equal(acctPrefsInitial.source, 'system_default');

      const acctOverrideRes = await fetch(`${base}/api/v1/erp/ui-preferences`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch', Cookie: acctCookie },
        body: JSON.stringify({ uiProfile: 'FULL_ACCOUNTING', showAccountingDetails: true, uiVersion: '1.0' }),
      });
      assert.equal(acctOverrideRes.status, 200);
      const acctOverrideBody = await acctOverrideRes.json();
      assert.equal(acctOverrideBody.uiProfile, 'FULL_ACCOUNTING');
      assert.equal(acctOverrideBody.uiVersion, '1.0');
      assert.equal(acctOverrideBody.uiCodename, 'Kosciuszko');
      assert.equal(acctOverrideBody.source, 'user_override');
      assert.equal(acctOverrideBody.systemDefault.uiProfile, 'SIMPLIFIED_PERSONAL');

      // /api/v1/me/capabilities reflects each user's independent uiVersion & uiCodename
      const acctCaps = await (
        await fetch(`${base}/api/v1/me/capabilities`, { headers: { Cookie: acctCookie } })
      ).json();
      assert.equal(acctCaps.uiVersion, '1.0');
      assert.equal(acctCaps.uiCodename, 'Kosciuszko');

      const adminCaps = await (
        await fetch(`${base}/api/v1/me/capabilities`, { headers: { Cookie: adminCookie } })
      ).json();
      assert.equal(adminCaps.uiVersion, '2.0');
      assert.equal(adminCaps.uiCodename, 'Daintree');

      // Invalid uiVersion is rejected with 400 INVALID_UI_VERSION
      const badUiVerRes = await fetch(`${base}/api/v1/erp/ui-preferences`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch', Cookie: acctCookie },
        body: JSON.stringify({ uiVersion: '9.9' }),
      });
      assert.equal(badUiVerRes.status, 400);
      assert.equal((await badUiVerRes.json()).code, 'INVALID_UI_VERSION');

      // Owner still sees SIMPLIFIED_PERSONAL via /api/v1/erp/apps
      const ownerApps = await (
        await fetch(`${base}/api/v1/erp/apps`, { headers: { Cookie: adminCookie } })
      ).json();
      assert.equal(ownerApps.uiPreferences.uiProfile, 'SIMPLIFIED_PERSONAL');
      assert.equal(ownerApps.uiPreferences.source, 'system_default');

      // Accountant sees FULL_ACCOUNTING via /api/v1/erp/apps
      const acctApps = await (
        await fetch(`${base}/api/v1/erp/apps`, { headers: { Cookie: acctCookie } })
      ).json();
      assert.equal(acctApps.uiPreferences.uiProfile, 'FULL_ACCOUNTING');
      assert.equal(acctApps.uiPreferences.source, 'user_override');

      // Accountant resets to system default
      const acctResetBody = await (
        await fetch(`${base}/api/v1/erp/ui-preferences`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch', Cookie: acctCookie },
          body: JSON.stringify({ resetToSystemDefault: true }),
        })
      ).json();
      assert.equal(acctResetBody.uiProfile, 'SIMPLIFIED_PERSONAL');
      assert.equal(acctResetBody.source, 'system_default');

      // 6. Admin previews conversion to BUSINESS_OPERATING (sees missing starter accounts 1200 & 2000)
      const previewRes = await fetch(`${base}/api/v1/erp/entity-conversion/preview`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch', Cookie: adminCookie },
        body: JSON.stringify({
          targetContext: {
            entityType: 'COMPANY_PTY_LTD',
            bookPurpose: 'BUSINESS_OPERATING',
            taxRegistrations: { gstRegistered: true },
            governanceMode: 'DUAL_DUTY_MAKER_CHECKER',
          },
        }),
      });
      assert.equal(previewRes.status, 200);
      const previewBody = await previewRes.json();
      const missingCodes = previewBody.missingStarterAccounts.map((a) => a.code).sort();
      assert.ok(missingCodes.includes('1200') && missingCodes.includes('2000'));

      // 7. Apply without confirmConversion: true returns 409 CONVERSION_CONFIRMATION_REQUIRED
      const unconfirmedRes = await fetch(`${base}/api/v1/erp/entity-conversion/apply`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch', Cookie: adminCookie },
        body: JSON.stringify({
          targetContext: { entityType: 'COMPANY_PTY_LTD', bookPurpose: 'BUSINESS_OPERATING' },
        }),
      });
      assert.equal(unconfirmedRes.status, 409);
      const unconfirmedBody = await unconfirmedRes.json();
      assert.equal(unconfirmedBody.code, 'CONVERSION_CONFIRMATION_REQUIRED');

      // 8. Apply with confirmConversion: true + opt-in starter accounts + defaultUiProfile
      const applyRes = await fetch(`${base}/api/v1/erp/entity-conversion/apply`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch', Cookie: adminCookie },
        body: JSON.stringify({
          targetContext: {
            entityType: 'COMPANY_PTY_LTD',
            bookPurpose: 'BUSINESS_OPERATING',
            taxRegistrations: { gstRegistered: true, paygWithholdingRegistered: true },
            governanceMode: 'DUAL_DUTY_MAKER_CHECKER',
          },
          confirmConversion: true,
          addStarterAccountCodes: ['1200', '2000'],
          defaultUiProfile: 'FULL_ACCOUNTING',
        }),
      });
      assert.equal(applyRes.status, 200);
      const applyBody = await applyRes.json();
      assert.equal(applyBody.entityContext.taxRegistrations.gstRegistered, true);
      assert.equal(applyBody.systemDefaultUiPreferences.uiProfile, 'FULL_ACCOUNTING');
      assert.equal(applyBody.addedAccounts.length, 2);

      // 9. Verify GET /api/v1/erp/settings and GET /api/v1/erp/audit-logs reflect the conversion
      const settingsRes = await (
        await fetch(`${base}/api/v1/erp/settings`, { headers: { Cookie: adminCookie } })
      ).json();
      assert.equal(settingsRes.entityContext.entityType, 'COMPANY_PTY_LTD');
      assert.equal(settingsRes.systemDefaultUiPreferences.uiProfile, 'FULL_ACCOUNTING');

      const auditsRes = await (
        await fetch(`${base}/api/v1/erp/audit-logs`, { headers: { Cookie: adminCookie } })
      ).json();
      assert.ok(auditsRes.auditLogs.some((a) => a.action === 'erp.entity_context.converted'));
      assert.ok(auditsRes.auditLogs.some((a) => a.action === 'erp.ui_default.updated'));
    } finally {
      server.close();
      catalog.closeAll?.();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
