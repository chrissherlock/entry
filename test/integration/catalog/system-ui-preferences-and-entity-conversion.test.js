import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openErpDatabase, createErpStore, reserveNewErpDatabase } from '../../../src/models/erp/erp-db.js';
import { createDatabase } from '../../../src/models/ledger/db.js';
import { createLedger } from '../../../src/models/ledger/ledger.js';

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
    const erpGuid = '11111111-1111-4111-8111-111111111111';
    const creationCapability = reserveNewErpDatabase(erpDbPath);
    const erpDb = openErpDatabase(erpDbPath, {
      erpGuid,
      systemSlug: 'unit-test',
      systemName: 'Unit Test System',
      creationCapability,
    });
    erpStore = createErpStore(erpDb, {
      erpGuid,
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

    // User 1 inherits system default + platform default UI release (v2.0 Daintree)
    const user1Eff = erpStore.getEffectiveUiPreferences(1);
    assert.equal(user1Eff.uiProfile, 'SIMPLIFIED_PERSONAL');
    assert.equal(user1Eff.showAccountingDetails, false);
    assert.equal(user1Eff.uiVersion, '2.0');
    assert.equal(user1Eff.uiCodename, 'Daintree');
    assert.equal(user1Eff.source, 'system_default');

    // User 2 (Accountant) overrides to FULL_ACCOUNTING + v1.0 Kosciuszko without affecting User 1
    const user2Eff = erpStore.setUserUiPreferences(2, { uiProfile: 'FULL_ACCOUNTING', uiVersion: '1.0' });
    assert.equal(user2Eff.uiProfile, 'FULL_ACCOUNTING');
    assert.equal(user2Eff.showAccountingDetails, true);
    assert.equal(user2Eff.uiVersion, '1.0');
    assert.equal(user2Eff.uiCodename, 'Kosciuszko');
    assert.equal(user2Eff.source, 'user_override');
    assert.equal(user2Eff.systemDefault.uiProfile, 'SIMPLIFIED_PERSONAL');

    // User 1 is still on SIMPLIFIED_PERSONAL and v2.0 Daintree
    const user1After = erpStore.getEffectiveUiPreferences(1);
    assert.equal(user1After.uiProfile, 'SIMPLIFIED_PERSONAL');
    assert.equal(user1After.uiVersion, '2.0');
    assert.equal(user1After.uiCodename, 'Daintree');

    // Resetting User 2 falls back to system_default + v2.0 Daintree
    const user2Reset = erpStore.setUserUiPreferences(2, { resetToSystemDefault: true });
    assert.equal(user2Reset.uiProfile, 'SIMPLIFIED_PERSONAL');
    assert.equal(user2Reset.uiVersion, '2.0');
    assert.equal(user2Reset.uiCodename, 'Daintree');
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
    assert.throws(
      () => erpStore.setUserUiPreferences(1, { uiVersion: '99.0' }),
      (err) => err.status === 400 && err.code === 'INVALID_UI_VERSION'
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
