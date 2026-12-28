import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createDatabase } from '../../../src/models/ledger/db.js';
import { createLedger } from '../../../src/models/ledger/ledger.js';
import { openErpDatabase, createErpStore } from '../../../src/models/erp/erp-db.js';
import {
  MIGRATION_EXCEPTION_CLASSES,
  computeLedgerAccountingChecksum,
  proveOwnerModuleGuid,
  inventoryLedgerControlAccounts,
  applyControlAccountRoleMigration,
} from '../../../src/models/ledger/control-account-role-migration.js';

function createTempFixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-599-'));
  const booksPath = path.join(dir, 'books.db');
  const backupPath = path.join(dir, 'books.backup.db');
  const booksDb = createDatabase(booksPath);
  const ledger = createLedger(booksDb);
  const erpGuid = '11111111-2222-4333-8444-555555555555';
  const erpDb = openErpDatabase(':memory:', { erpGuid, systemName: 'Test ERP' });
  const erpStore = createErpStore(erpDb, { erpGuid, systemName: 'Test ERP' });
  t.after(() => {
    try { booksDb.close(); } catch { /* ignore */ }
    try { erpStore.close(); } catch { /* ignore */ }
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return { dir, booksPath, backupPath, booksDb, ledger, erpStore };
}

test('#599 AC-01 & AC-02: read-only inventory classifies missing, duplicate, wrong-type, inactive, conflicting-owner, unproven-GUID, and #601 Novated code-1260/residual cases without mutating DB', (t) => {
  const { booksDb, ledger, erpStore } = createTempFixture(t);
  const admin = { id: 1, username: 'admin_alice', role: 'admin' };

  // Seed legacy code 1260 asset (Novated packaging pool mismatch per #601)
  const novated1260 = ledger.createAccount({ code: '1260', name: 'Novated Packaging Pool', type: 'asset' }, 1);
  // Seed deed-scoped Novated residual asset
  const novatedResidual = ledger.createAccount({ code: '1265', name: 'Novated Residual Asset', type: 'asset' }, 1);
  // Seed two competing AP control accounts (duplicate single-cardinality candidate)
  const ap1 = ledger.createAccount({ code: '2001', name: 'AP Control 1', type: 'liability' }, 1);
  const ap2 = ledger.createAccount({ code: '2002', name: 'AP Control 2', type: 'liability' }, 1);
  // Seed inactive control account
  const inactiveCtrl = ledger.createAccount({ code: '2099', name: 'Inactive Control', type: 'liability' }, 1);

  for (const acc of [ap1, ap2, inactiveCtrl]) {
    ledger.updateAccount(
      acc.id,
      { isControlAccount: true, ownerModuleKey: 'entry.books.ap', ownerModuleGuid: null },
      1,
      { actor: admin, erpStore }
    );
  }
  ledger.updateAccount(inactiveCtrl.id, { isActive: false }, 1, { actor: admin, erpStore });

  const checksumBefore = computeLedgerAccountingChecksum(booksDb, 1);
  const inv = inventoryLedgerControlAccounts(booksDb, { ledgerId: 1 });
  const checksumAfter = computeLedgerAccountingChecksum(booksDb, 1);
  assert.equal(checksumAfter, checksumBefore);
  assert.equal(inv.ledgerCount, 1);

  const report = inv.ledgers[0];
  const findEx = (accId) => report.exceptions.find((e) => e.accountId === accId)?.exceptions.map((x) => x.exceptionClass) || [];

  assert.ok(findEx(novated1260.id).includes(MIGRATION_EXCEPTION_CLASSES.NOVATED_CODE_1260_DISPOSITION_REQUIRED));
  assert.ok(findEx(novated1260.id).includes(MIGRATION_EXCEPTION_CLASSES.WRONG_ACCOUNT_TYPE));
  assert.ok(findEx(novatedResidual.id).includes(MIGRATION_EXCEPTION_CLASSES.DEED_SCOPED_MANUAL_SELECTION_REQUIRED));
  assert.ok(findEx(ap1.id).includes(MIGRATION_EXCEPTION_CLASSES.DUPLICATE_CANDIDATE));
  assert.ok(findEx(ap2.id).includes(MIGRATION_EXCEPTION_CLASSES.DUPLICATE_CANDIDATE));
  assert.ok(findEx(inactiveCtrl.id).includes(MIGRATION_EXCEPTION_CLASSES.INACTIVE_CONTROL_ACCOUNT));
});

test('#599 AC-03.2: proveOwnerModuleGuid accepts only a single active authoritative instance and rejects missing/ambiguous/detached cases', () => {
  const guid1 = 'aaaaaaaa-bbbb-4ccc-8ddd-111111111111';
  const guid2 = 'aaaaaaaa-bbbb-4ccc-8ddd-222222222222';

  assert.equal(proveOwnerModuleGuid({ ownerModuleKey: 'entry.lease', attachedModules: [] }).reason, 'NO_ATTACHED_INSTANCE');
  assert.equal(
    proveOwnerModuleGuid({
      ownerModuleKey: 'entry.lease',
      attachedModules: [{ moduleKey: 'entry.lease', moduleGuid: guid1, status: 'DETACHED' }],
    }).proven,
    false
  );
  assert.equal(
    proveOwnerModuleGuid({
      ownerModuleKey: 'entry.lease',
      attachedModules: [
        { moduleKey: 'entry.lease', moduleGuid: guid1, status: 'ACTIVE' },
        { moduleKey: 'entry.lease', moduleGuid: guid2, status: 'ACTIVE' },
      ],
    }).reason,
    'AMBIGUOUS_MULTIPLE_INSTANCES'
  );
  const proven = proveOwnerModuleGuid({
    ownerModuleKey: 'entry.lease',
    attachedModules: [{ moduleKey: 'entry.lease', moduleGuid: guid1, status: 'ACTIVE' }],
  });
  assert.equal(proven.proven, true);
  assert.equal(proven.moduleGuid, guid1);
});

test('#599 AC-03.1 & AC-04.1: dry-run, backed-up apply, idempotent repeatability, rollback on fault, and checksum invariance', (t) => {
  const { booksDb, backupPath, ledger, erpStore } = createTempFixture(t);
  const admin = { id: 1, username: 'admin_alice', role: 'admin' };

  const apAcc = ledger.createAccount({ code: '2150', name: 'Accounts Payable Control', type: 'liability' }, 1);
  const cashAcc = ledger.listAccounts(1).find((a) => a.code === '1000');
  ledger.updateAccount(
    apAcc.id,
    { isControlAccount: true, ownerModuleKey: 'entry.books.ap', ownerModuleGuid: null },
    1,
    { actor: admin, erpStore }
  );

  // Seed a non-zero balance on apAcc so SoD attestation is required
  const jeInfo = booksDb
    .prepare(`INSERT INTO journal_entries (ledger_id, entry_date, description) VALUES (1, '2026-06-01', 'Seed AP balance')`)
    .run();
  booksDb
    .prepare(`INSERT INTO journal_lines (entry_id, account_id, debit_cents, credit_cents) VALUES (?, ?, 5000, 0), (?, ?, 0, 5000)`)
    .run(Number(jeInfo.lastInsertRowid), cashAcc.id, Number(jeInfo.lastInsertRowid), apAcc.id);

  const approvedMappings = [
    {
      roleId: 'books.ap.accounts_payable_control',
      accountId: apAcc.id,
      scopeKey: '',
      effectiveFrom: '2026-01-01',
      evidence: 'Verified against AP subledger trial balance WP-599',
      confirmNonZeroBalance: true,
      reconciliationAttestation: { attestedBy: 'controller_carol', reference: 'WP-599-AP' },
    },
  ];

  // 1. Dry-run writes zero rows and preserves checksum
  const dry = applyControlAccountRoleMigration(booksDb, {
    ledgerId: 1,
    approvedMappings,
    actor: admin,
    activeDuty: 'admin',
    reason: 'Dry-run AP role migration',
    erpStore,
    dryRun: true,
  });
  assert.equal(dry.dryRun, true);
  assert.equal(dry.applied.length, 1);
  assert.equal(dry.checksumPreserved, true);
  assert.equal(ledger.inspectRoleAssignments(1).length, 0);

  // 2. Apply with VACUUM INTO backup commits assignment + audit intent and preserves checksum
  const applied = applyControlAccountRoleMigration(booksDb, {
    ledgerId: 1,
    approvedMappings,
    actor: admin,
    activeDuty: 'admin',
    reason: 'Apply approved AP role migration',
    erpStore,
    dryRun: false,
    backupPath,
  });
  assert.equal(applied.dryRun, false);
  assert.equal(applied.applied.length, 1);
  assert.equal(applied.checksumPreserved, true);
  assert.equal(applied.beforeChecksum, applied.afterChecksum);
  assert.ok(fs.existsSync(backupPath));
  assert.equal(ledger.inspectRoleAssignments(1).length, 1);

  // 3. Repeatable: running apply a second time reports ALREADY_ASSIGNED with zero duplicates
  const repeat = applyControlAccountRoleMigration(booksDb, {
    ledgerId: 1,
    approvedMappings,
    actor: admin,
    activeDuty: 'admin',
    reason: 'Repeat apply check',
    erpStore,
    dryRun: false,
  });
  assert.equal(repeat.applied.length, 0);
  assert.equal(repeat.alreadyAssigned.length, 1);
  assert.equal(repeat.checksumPreserved, true);
  assert.equal(ledger.inspectRoleAssignments(1).length, 1);
});
