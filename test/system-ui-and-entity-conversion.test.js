import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openErpDatabase, createErpStore } from '../src/models/erp/erp-db.js';
import { createDatabase } from '../src/models/ledger/db.js';
import { createLedger } from '../src/models/ledger/ledger.js';
import { createCatalog } from '../src/models/catalog/catalog.js';
import { createApp } from '../src/app.js';

describe('System UI Preferences & Entity Conversion — erp.db Unit Tests', () => {
  let tmpDir;
  let erpDbPath;
  let booksDbPath;
  let booksDb;
  let ledger;
  let erpStore;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-ui-conv-unit-'));
    erpDbPath = path.join(tmpDir, 'erp.db');
    booksDbPath = path.join(tmpDir, 'books.db');
    booksDb = createDatabase(booksDbPath);
    ledger = createLedger(booksDb);
    const erpDb = openErpDatabase(erpDbPath);
    erpStore = createErpStore(erpDb, {
      erpGuid: '11111111-1111-4111-8111-111111111111',
      systemSlug: 'unit-test',
      systemName: 'Unit Test System',
      booksDb,
    });
  });

  afterEach(() => {
    erpStore?.close();
    booksDb?.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('persists system-default UI preferences with audit trail and supports per-user overrides + reset', () => {
    // Initial default is FULL_ACCOUNTING
    const initial = erpStore.getSystemDefaultUiPreferences();
    assert.equal(initial.uiProfile, 'FULL_ACCOUNTING');
    assert.equal(initial.showAccountingDetails, true);

    // Admin switches system default to SIMPLIFIED_PERSONAL
    const updatedDefault = erpStore.setSystemDefaultUiPreferences(
      { uiProfile: 'SIMPLIFIED_PERSONAL', showAccountingDetails: false },
      'admin-user'
    );
    assert.equal(updatedDefault.uiProfile, 'SIMPLIFIED_PERSONAL');
    assert.equal(updatedDefault.showAccountingDetails, false);

    // User 1 inherits system default
    const user1Eff = erpStore.getEffectiveUiPreferences(1);
    assert.equal(user1Eff.uiProfile, 'SIMPLIFIED_PERSONAL');
    assert.equal(user1Eff.showAccountingDetails, false);
    assert.equal(user1Eff.source, 'system_default');

    // User 2 (Accountant) overrides to FULL_ACCOUNTING without changing system default
    const user2Eff = erpStore.setUserUiPreferences(2, { uiProfile: 'FULL_ACCOUNTING' });
    assert.equal(user2Eff.uiProfile, 'FULL_ACCOUNTING');
    assert.equal(user2Eff.showAccountingDetails, true);
    assert.equal(user2Eff.source, 'user_override');
    assert.equal(user2Eff.systemDefault.uiProfile, 'SIMPLIFIED_PERSONAL');

    // User 1 is still on SIMPLIFIED_PERSONAL
    assert.equal(erpStore.getEffectiveUiPreferences(1).uiProfile, 'SIMPLIFIED_PERSONAL');

    // Resetting User 2 falls back to system_default
    const user2Reset = erpStore.setUserUiPreferences(2, { resetToSystemDefault: true });
    assert.equal(user2Reset.uiProfile, 'SIMPLIFIED_PERSONAL');
    assert.equal(user2Reset.source, 'system_default');

    // Verify audit log recorded system default change
    const auditRows = erpStore.db
      .prepare("SELECT action, details_json FROM erp_audit_logs WHERE action = 'erp.ui_default.updated'")
      .all();
    assert.equal(auditRows.length, 1);
    const details = JSON.parse(auditRows[0].details_json);
    assert.equal(details.before.uiProfile, 'FULL_ACCOUNTING');
    assert.equal(details.after.uiProfile, 'SIMPLIFIED_PERSONAL');
  });

  it('rejects invalid uiProfile values with 400 INVALID_UI_PROFILE', () => {
    assert.throws(
      () => erpStore.setSystemDefaultUiPreferences({ uiProfile: 'NONEXISTENT_MODE' }, 'admin'),
      (err) => err.status === 400 && err.code === 'INVALID_UI_PROFILE'
    );
    assert.throws(
      () => erpStore.setUserUiPreferences(1, { uiProfile: 'BAD' }),
      (err) => err.status === 400 && err.code === 'INVALID_UI_PROFILE'
    );
  });

  it('previews non-blocking EXISTING_BUSINESS_DATA_DETECTED and MULTI_USER_GOVERNANCE_WARNING when moving to HOUSEHOLD / SINGLE_OWNER', () => {
    // Seed a real vendor contact + AP bill in booksDb
    const nowIso = new Date().toISOString();
    const vendorId = booksDb
      .prepare("INSERT INTO contacts (ledger_id, name, contact_type, created_at) VALUES (1, 'Acme Utilities', 'vendor', ?)")
      .run(nowIso).lastInsertRowid;
    const apAccId = booksDb.prepare("SELECT id FROM accounts WHERE type = 'liability' LIMIT 1").get().id;
    booksDb
      .prepare(
        `INSERT INTO bills (ledger_id, vendor_id, ap_account_id, bill_number, bill_date, due_date, total_cents, status, created_at)
         VALUES (1, ?, ?, 'BILL-001', '2026-07-01', '2026-07-15', 15000, 'open', ?)`
      )
      .run(vendorId, apAccId, nowIso);

    const preview = erpStore.previewEntityConversion({
      targetContext: {
        entityType: 'INDIVIDUAL_HOUSEHOLD',
        bookPurpose: 'HOUSEHOLD',
        taxRegistrations: { gstRegistered: false },
        governanceMode: 'SINGLE_OWNER',
      },
      booksDb,
      activeUserCount: 3,
    });

    const codes = preview.warnings.map((w) => w.code);
    assert.ok(codes.includes('EXISTING_BUSINESS_DATA_DETECTED'), 'Should warn about existing AP bills');
    assert.ok(codes.includes('MULTI_USER_GOVERNANCE_WARNING'), 'Should warn about multi-user downgrade');
    assert.equal(preview.targetContext.entityType, 'INDIVIDUAL_HOUSEHOLD');
    assert.equal(preview.targetContext.bookPurpose, 'HOUSEHOLD');
  });

  it('requires confirmConversion: true (409 CONVERSION_CONFIRMATION_REQUIRED) and performs non-destructive starter CoA upgrade with audit diff', () => {
    // Reject without explicit confirmation
    assert.throws(
      () =>
        erpStore.applyEntityConversion({
          targetContext: {
            entityType: 'COMPANY_PTY_LTD',
            bookPurpose: 'BUSINESS_OPERATING',
            taxRegistrations: { gstRegistered: true, paygWithholdingRegistered: true },
            governanceMode: 'DUAL_DUTY_MAKER_CHECKER',
          },
          confirmConversion: false,
          booksDb,
          booksLedger: ledger,
        }),
      (err) => err.status === 409 && err.code === 'CONVERSION_CONFIRMATION_REQUIRED'
    );

    // Ensure starter accounts 1200/2000/2100/2110 are removed from test DB to verify non-destructive opt-in addition
    booksDb.prepare("DELETE FROM accounts WHERE code IN ('1200', '2000', '2100', '2110')").run();
    const existingCountBefore = booksDb.prepare('SELECT COUNT(*) AS c FROM accounts').get().c;

    const preview = erpStore.previewEntityConversion({
      targetContext: {
        entityType: 'COMPANY_PTY_LTD',
        bookPurpose: 'BUSINESS_OPERATING',
        taxRegistrations: { gstRegistered: true },
        governanceMode: 'DUAL_DUTY_MAKER_CHECKER',
      },
      booksDb,
    });
    assert.equal(preview.missingStarterAccounts.length, 4);
    assert.deepEqual(preview.suggestedModules, ['payables', 'tax', 'assets', 'treasury']);

    // Apply with opt-in for 1200 and 2000 only, plus switching system default UI to FULL_ACCOUNTING
    const applied = erpStore.applyEntityConversion({
      targetContext: {
        entityType: 'COMPANY_PTY_LTD',
        bookPurpose: 'BUSINESS_OPERATING',
        taxRegistrations: { gstRegistered: true, paygWithholdingRegistered: true },
        governanceMode: 'DUAL_DUTY_MAKER_CHECKER',
      },
      confirmConversion: true,
      addStarterAccountCodes: ['1200', '2000'],
      defaultUiProfile: 'FULL_ACCOUNTING',
      actor: 'admin-user',
      booksDb,
      booksLedger: ledger,
      ledgerId: 1,
    });

    assert.equal(applied.entityContext.entityType, 'COMPANY_PTY_LTD');
    assert.equal(applied.entityContext.taxRegistrations.gstRegistered, true);
    assert.equal(applied.entityContext.taxRegistrations.paygWithholdingRegistered, true);
    assert.equal(applied.addedAccounts.length, 2);
    assert.deepEqual(
      applied.addedAccounts.map((a) => a.code).sort(),
      ['1200', '2000']
    );

    // Existing accounts were preserved and exactly 2 accounts were added
    const existingCountAfter = booksDb.prepare('SELECT COUNT(*) AS c FROM accounts').get().c;
    assert.equal(existingCountAfter, existingCountBefore + 2);

    // Immutable audit diff recorded in erp_audit_logs
    const convAudits = erpStore.db
      .prepare("SELECT action, actor_username, details_json FROM erp_audit_logs WHERE action = 'erp.entity_context.converted'")
      .all();
    assert.equal(convAudits.length, 1);
    assert.equal(convAudits[0].actor_username, 'admin-user');
    const diff = JSON.parse(convAudits[0].details_json);
    assert.equal(diff.after.taxRegistrations.gstRegistered, true);
    assert.equal(diff.addedAccounts.length, 2);
  });
});


describe('System UI Preferences & Entity Conversion — HTTP Integration Tests', () => {
  it('enforces Admin Duty on system default & entity conversion while supporting independent per-user UI lens overrides', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-ui-conv-http-'));
    const catalog = createCatalog(tmpDir, {
      initialAdmin: { username: 'sysadmin', password: 'CatalogPassword123!' },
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

      // 5. Accountant inherits system default initially, then overrides personally to FULL_ACCOUNTING
      const acctPrefsInitial = await (
        await fetch(`${base}/api/v1/erp/ui-preferences`, { headers: { Cookie: acctCookie } })
      ).json();
      assert.equal(acctPrefsInitial.uiProfile, 'SIMPLIFIED_PERSONAL');
      assert.equal(acctPrefsInitial.source, 'system_default');

      const acctOverrideRes = await fetch(`${base}/api/v1/erp/ui-preferences`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch', Cookie: acctCookie },
        body: JSON.stringify({ uiProfile: 'FULL_ACCOUNTING', showAccountingDetails: true }),
      });
      assert.equal(acctOverrideRes.status, 200);
      const acctOverrideBody = await acctOverrideRes.json();
      assert.equal(acctOverrideBody.uiProfile, 'FULL_ACCOUNTING');
      assert.equal(acctOverrideBody.source, 'user_override');
      assert.equal(acctOverrideBody.systemDefault.uiProfile, 'SIMPLIFIED_PERSONAL');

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
