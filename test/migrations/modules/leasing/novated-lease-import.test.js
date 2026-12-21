import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openLeasingDatabase } from '../../../../apps/leasing/db.js';
import { migrateLegacyNovatedToLeasing } from '../../../../apps/leasing/migrate-novated.js';
import { createDatabase } from '../../../../src/models/ledger/db.js';

test('Entry Leasing Module: idempotent migration of legacy novated leases into NOVATED_PACKAGING schema', () => {
  const legacyDb = createDatabase(':memory:', {
    initialAdmin: { username: 'admin.mig', password: 'AdminPassword123!' },
  });
  const targetDb = openLeasingDatabase(':memory:');
  try {
    const accInfo = legacyDb
      .prepare(
        `INSERT INTO packaging_accounts (ledger_id, employee_name, employer_name, provider_name, pay_frequency)
         VALUES (1, 'Chris Sherlock', 'Acme Corp', 'SG Fleet', 'fortnightly')`
      )
      .run();
    const accId = Number(accInfo.lastInsertRowid);

    const leaseInfo = legacyDb
      .prepare(
        `INSERT INTO novated_leases (
           packaging_account_id, vehicle_label, financier_name, status,
           lease_start_date, lease_end_date, fbt_base_cost, fbt_treatment, residual_value_inc_gst
         ) VALUES (?, '2026 BYD Sealion 7', 'SG Fleet Finance', 'active', '2026-07-01', '2030-06-30', 58000, 'ev_exempt', 21750)`
      )
      .run(accId);
    const leaseId = Number(leaseInfo.lastInsertRowid);

    legacyDb
      .prepare(
        `INSERT INTO lease_deduction_schedules (packaging_account_id, novated_lease_id, effective_from, component_type, tax_type, amount_per_pay)
         VALUES (?, ?, '2026-07-01', 'lease_finance', 'pre_tax', 520.00),
                (?, ?, '2026-07-01', 'insurance', 'pre_tax', 80.00)`
      )
      .run(accId, leaseId, accId, leaseId);

    legacyDb
      .prepare(
        `INSERT INTO lease_ledger_events (packaging_account_id, novated_lease_id, event_date, event_type, pre_tax_amount, post_tax_amount, gst_credit_amount, memo)
         VALUES (?, ?, '2026-07-14', 'payroll_deduction', 600.00, 0, 0, 'Fortnight 1'),
                (?, ?, '2026-07-15', 'financier_payment', 480.00, 0, 43.64, 'Monthly finance')`
      )
      .run(accId, leaseId, accId, leaseId);

    const first = migrateLegacyNovatedToLeasing(legacyDb, targetDb, 'books');
    assert.equal(first.complete, true);
    assert.equal(first.reconciliation.packaging_accounts.mappedRows, 1);
    assert.equal(first.reconciliation.novated_leases.mappedRows, 1);
    assert.equal(first.migratedContracts, 1);
    assert.equal(first.migratedSchedules, 2);
    assert.equal(first.migratedTransactions, 2);

    const migratedContract = targetDb.prepare("SELECT * FROM lease_contracts WHERE arrangement_type = 'NOVATED'").get();
    assert.equal(migratedContract.title, '2026 BYD Sealion 7');
    const deed = targetDb.prepare('SELECT * FROM novated_deeds WHERE contract_id = ?').get(migratedContract.id);
    assert.equal(migratedContract.accounting_standard, null, 'legacy Novated wrapper must not imply employer AASB 16 lessee accounting');
    const agreement = targetDb.prepare('SELECT * FROM employee_vehicle_agreements WHERE deed_id = ?').get(deed.id);
    assert.ok(agreement);
    assert.equal(agreement.legal_wrapper_type, 'NOVATED_DEED');
    assert.equal(
      targetDb.prepare('SELECT COUNT(*) AS count FROM employee_vehicle_accounting_assessments WHERE agreement_id = ?').get(agreement.agreement_id).count,
      0,
      'migration preserves the agreement as unassessed rather than inventing an accounting conclusion'
    );
    assert.equal(deed.residual_value_inc_gst_cents, 2175000);
    const schedules = targetDb.prepare('SELECT * FROM packaging_deduction_schedules WHERE deed_id = ? ORDER BY id').all(deed.id);
    assert.equal(schedules.length, 2);
    assert.deepEqual(schedules.map((row) => row.component_type), ['lease_finance', 'insurance']);
    assert.deepEqual(schedules.map((row) => row.pre_tax_amount_cents), [52000, 8000]);
    assert.ok(schedules.every((row) => row.fbt_method === 'EV_FBT_EXEMPT'));
    const lastTx = targetDb.prepare('SELECT * FROM packaging_pool_transactions WHERE deed_id = ? ORDER BY id DESC LIMIT 1').get(deed.id);
    assert.equal(lastTx.running_pool_balance_cents, 12000);

    // Second run is strictly idempotent (zero duplicates)
    const second = migrateLegacyNovatedToLeasing(legacyDb, targetDb, 'books');
    assert.equal(second.complete, true);
    assert.equal(second.migratedContracts, 0);
    assert.equal(second.skippedAlreadyMigrated, 6);
  } finally {
    legacyDb.close();
    targetDb.close();
  }
});


test('Novated migration preserves one multi-vehicle packaging profile and imports account-level rows once', () => {
  const legacyDb = createDatabase(':memory:', {
    initialAdmin: { username: 'admin.multi', password: 'AdminPassword123!' },
  });
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-novated-profile-opening-migration-'));
  const targetDbPath = path.join(tempDir, 'leasing.db');
  let targetDb = openLeasingDatabase(targetDbPath);
  try {
    const account = legacyDb.prepare(
      "INSERT INTO packaging_accounts (ledger_id, employee_name, employer_name, provider_name, pay_frequency, account_admin_fee_pretax) VALUES (1, 'Alex Employee', 'Acme', 'FleetCo', 'fortnightly', 12.50)"
    ).run();
    const accountId = Number(account.lastInsertRowid);
    const insertLease = legacyDb.prepare(
      "INSERT INTO novated_leases (packaging_account_id, vehicle_label, financier_name, status, lease_start_date, lease_end_date, fbt_base_cost, fbt_treatment, residual_value_inc_gst) VALUES (?, ?, 'Fleet Finance', 'active', '2026-01-01', '2030-12-31', 50000, 'ev_exempt', 18000)"
    );
    const firstLease = Number(insertLease.run(accountId, 'Vehicle One').lastInsertRowid);
    const secondLease = Number(insertLease.run(accountId, 'Vehicle Two').lastInsertRowid);

    const insertSchedule = legacyDb.prepare(
      'INSERT INTO lease_deduction_schedules (packaging_account_id, novated_lease_id, effective_from, component_type, tax_type, amount_per_pay) VALUES (?, ?, ?, ?, ?, ?)'
    );
    insertSchedule.run(accountId, null, '2026-01-01', 'admin_fee', 'pre_tax', 25);
    insertSchedule.run(accountId, firstLease, '2026-01-01', 'lease_finance', 'pre_tax', 520);
    insertSchedule.run(accountId, secondLease, '2026-01-01', 'insurance', 'post_tax', 80);

    const insertEvent = legacyDb.prepare(
      'INSERT INTO lease_ledger_events (packaging_account_id, novated_lease_id, event_date, event_type, pre_tax_amount, post_tax_amount, gst_credit_amount, memo) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
    );
    insertEvent.run(accountId, null, '2026-01-14', 'payroll_deduction', 600, 0, 0, 'Shared payroll deduction');
    insertEvent.run(accountId, firstLease, '2026-01-15', 'financier_payment', 480, 0, 43.64, 'Vehicle one finance');
    insertEvent.run(accountId, secondLease, '2026-01-16', 'running_cost_disbursement', 75, 0, 6.82, 'Vehicle two running cost');

    const report = migrateLegacyNovatedToLeasing(legacyDb, targetDb, 'books');
    assert.equal(report.migratedProfiles, 1);
    assert.equal(report.migratedDeeds, 2);
    assert.equal(report.migratedSchedules, 3);
    assert.equal(report.migratedTransactions, 3);
    assert.deepEqual(report.unresolved, []);

    const profiles = targetDb.prepare('SELECT * FROM novated_packaging_profiles').all();
    assert.equal(profiles.length, 1);
    assert.equal(profiles[0].pre_tax_admin_fee_cents, 1250);
    const deeds = targetDb.prepare('SELECT * FROM novated_deeds WHERE profile_id = ? ORDER BY id').all(profiles[0].id);
    assert.equal(deeds.length, 2);

    const schedules = targetDb.prepare('SELECT * FROM packaging_deduction_schedules WHERE profile_id = ? ORDER BY id').all(profiles[0].id);
    assert.equal(schedules.length, 3);
    assert.equal(schedules.filter((row) => row.deed_id === null).length, 1);
    assert.equal(schedules.find((row) => row.component_type === 'lease_finance').deed_id, deeds[0].id);
    assert.equal(schedules.find((row) => row.component_type === 'insurance').deed_id, deeds[1].id);

    const events = targetDb.prepare('SELECT * FROM packaging_pool_transactions WHERE profile_id = ? ORDER BY tx_date, id').all(profiles[0].id);
    assert.equal(events.length, 3);
    assert.equal(events.filter((row) => row.deed_id === null).length, 1);
    assert.equal(events[0].source_event_type, 'payroll_deduction');
    assert.equal(events[0].pre_tax_amount_cents, 60000);
    assert.equal(events[1].journal_entry_id, null);
    assert.equal(events[2].source_event_type, 'running_cost_disbursement');
    assert.equal(events[2].post_tax_amount_cents, 0);
    assert.equal(events[2].running_pool_balance_cents, 4500);

    const secondRun = migrateLegacyNovatedToLeasing(legacyDb, targetDb, 'books');
    assert.equal(secondRun.migratedProfiles, 0);
    assert.equal(secondRun.migratedDeeds, 0);
    assert.equal(secondRun.migratedSchedules, 0);
    assert.equal(secondRun.migratedTransactions, 0);
    assert.equal(targetDb.prepare('SELECT COUNT(*) AS c FROM novated_packaging_profiles').get().c, 1);
    assert.equal(targetDb.prepare('SELECT COUNT(*) AS c FROM novated_deeds').get().c, 2);

    // The historical deed-level pool field may have been copied onto each vehicle.
    // Do not sum two such values into the one profile-level opening balance.
    targetDb.prepare(
      'UPDATE novated_deeds SET opening_packaging_pool_cents = 125000, pool_liability_account_id = 1310, midterm_as_of_date = ? WHERE profile_id = ?'
    ).run('2026-01-01', profiles[0].id);
    targetDb.prepare(
      "UPDATE novated_packaging_profiles SET opening_pool_migration_status = 'NOT_REVIEWED' WHERE id = ?"
    ).run(profiles[0].id);
    targetDb.close();
    targetDb = openLeasingDatabase(targetDbPath);
    const reopenedProfile = targetDb.prepare('SELECT * FROM novated_packaging_profiles WHERE id = ?').get(profiles[0].id);
    assert.equal(reopenedProfile.opening_pool_migration_status, 'REVIEW_REQUIRED');
    assert.equal(reopenedProfile.opening_packaging_pool_cents, 0,
      'ambiguous per-deed pool values must not be summed or automatically posted');
    assert.equal(reopenedProfile.pool_liability_account_id, null,
      'ambiguous legacy account selections must remain unresolved');
    const preservedLegacyRows = targetDb.prepare(
      'SELECT opening_packaging_pool_cents FROM novated_deeds WHERE profile_id = ? ORDER BY id'
    ).all(profiles[0].id);
    assert.deepEqual(preservedLegacyRows.map((row) => row.opening_packaging_pool_cents), [125000, 125000]);

    // A single legacy source value is safe to migrate to the profile exactly once.
    const singleAccount = legacyDb.prepare(
      "INSERT INTO packaging_accounts (ledger_id, employee_name, employer_name, provider_name, pay_frequency) VALUES (1, 'Single employee', 'Acme', 'FleetCo', 'fortnightly')"
    ).run();
    legacyDb.prepare(
      "INSERT INTO novated_leases (packaging_account_id, vehicle_label, financier_name, status, lease_start_date, lease_end_date, fbt_base_cost, fbt_treatment, residual_value_inc_gst) VALUES (?, 'Single vehicle', 'Fleet Finance', 'active', '2026-01-01', '2030-12-31', 50000, 'ev_exempt', 18000)"
    ).run(Number(singleAccount.lastInsertRowid));
    const singleMigration = migrateLegacyNovatedToLeasing(legacyDb, targetDb, 'books');
    assert.equal(singleMigration.migratedProfiles, 1);
    const singleDeed = targetDb.prepare(
      "SELECT d.id FROM novated_deeds d JOIN novated_packaging_profiles p ON p.id = d.profile_id WHERE p.employee_name = 'Single employee'"
    ).get();
    const singleProfile = targetDb.prepare(
      "SELECT id FROM novated_packaging_profiles WHERE employee_name = 'Single employee'"
    ).get();
    assert.ok(singleDeed && singleProfile);
    targetDb.prepare(
      'UPDATE novated_deeds SET opening_packaging_pool_cents = 84000, pool_liability_account_id = 1310, midterm_as_of_date = ? WHERE id = ?'
    ).run('2026-02-01', singleDeed.id);
    targetDb.prepare(
      "UPDATE novated_packaging_profiles SET opening_pool_migration_status = 'NOT_REVIEWED' WHERE id = ?"
    ).run(singleProfile.id);
    targetDb.close();
    targetDb = openLeasingDatabase(targetDbPath);
    const migratedSingleProfile = targetDb.prepare(
      'SELECT * FROM novated_packaging_profiles WHERE id = ?'
    ).get(singleProfile.id);
    assert.equal(migratedSingleProfile.opening_pool_migration_status, 'MIGRATED');
    assert.equal(migratedSingleProfile.opening_packaging_pool_cents, 84000);
    assert.equal(migratedSingleProfile.opening_pool_as_of_date, '2026-02-01');
    assert.equal(migratedSingleProfile.pool_liability_account_id, 1310);

    const configuredProfile = targetDb.prepare(
      "INSERT INTO novated_packaging_profiles (entity_id, ledger_id, employee_name, opening_packaging_pool_cents, opening_pool_as_of_date, pool_liability_account_id) VALUES ('default', 1, 'New profile', 99000, '2026-03-01', 1310)"
    ).run();
    targetDb.close();
    targetDb = openLeasingDatabase(targetDbPath);
    const persistedConfiguredProfile = targetDb.prepare(
      'SELECT * FROM novated_packaging_profiles WHERE id = ?'
    ).get(Number(configuredProfile.lastInsertRowid));
    assert.equal(persistedConfiguredProfile.opening_pool_migration_status, 'NO_LEGACY_DATA');
    assert.equal(persistedConfiguredProfile.opening_packaging_pool_cents, 99000,
      'normal database startup must not reset profile opening balances entered after migration');
    assert.equal(persistedConfiguredProfile.opening_pool_as_of_date, '2026-03-01');
    assert.equal(persistedConfiguredProfile.pool_liability_account_id, 1310);
  } finally {
    legacyDb.close();
    targetDb?.close();
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test('Novated migration source keys prevent collisions between Books and old apps/leases databases', () => {
  const booksDb = createDatabase(':memory:', {
    initialAdmin: { username: 'admin.books.origin', password: 'AdminPassword123!' },
  });
  const leasesDb = createDatabase(':memory:', {
    initialAdmin: { username: 'admin.leases.origin', password: 'AdminPassword123!' },
  });
  const targetDb = openLeasingDatabase(':memory:');
  try {
    for (const [source, label] of [[booksDb, 'Books origin'], [leasesDb, 'apps/leases origin']]) {
      const account = source.prepare(
        "INSERT INTO packaging_accounts (ledger_id, employee_name, employer_name, provider_name, pay_frequency) VALUES (1, ?, 'Acme', 'FleetCo', 'fortnightly')"
      ).run(label);
      source.prepare(
        "INSERT INTO novated_leases (packaging_account_id, vehicle_label, financier_name, status, lease_start_date, lease_end_date, fbt_base_cost, fbt_treatment, residual_value_inc_gst) VALUES (?, ?, 'Fleet Finance', 'active', '2026-01-01', '2030-12-31', 50000, 'ev_exempt', 18000)"
      ).run(Number(account.lastInsertRowid), label + ' vehicle');
    }
    const books = migrateLegacyNovatedToLeasing(booksDb, targetDb, 'books');
    const oldLeases = migrateLegacyNovatedToLeasing(leasesDb, targetDb, 'apps-leases');
    assert.equal(books.migratedProfiles, 1);
    assert.equal(oldLeases.migratedProfiles, 1);
    assert.equal(books.migratedDeeds, 1);
    assert.equal(oldLeases.migratedDeeds, 1);
    assert.equal(targetDb.prepare('SELECT COUNT(*) AS c FROM novated_packaging_profiles').get().c, 2);
    assert.equal(targetDb.prepare('SELECT COUNT(*) AS c FROM novated_deeds').get().c, 2);
    assert.equal(targetDb.prepare('SELECT COUNT(DISTINCT source_key) AS c FROM novated_migration_map').get().c, 2);
  } finally {
    booksDb.close();
    leasesDb.close();
    targetDb.close();
  }
});


test('Books-origin Novated migration rolls back a whole account on child-row failure and retries cleanly', () => {
  const legacyDb = createDatabase(':memory:', {
    initialAdmin: { username: 'admin.books.rollback', password: 'AdminPassword123!' },
  });
  const targetDb = openLeasingDatabase(':memory:');
  try {
    const accountId = Number(legacyDb.prepare(
      "INSERT INTO packaging_accounts (ledger_id, employee_name, employer_name, provider_name, pay_frequency) VALUES (1, 'Books rollback employee', 'Acme', 'FleetCo', 'fortnightly')"
    ).run().lastInsertRowid);
    const deedId = Number(legacyDb.prepare(
      "INSERT INTO novated_leases (packaging_account_id, vehicle_label, financier_name, status, lease_start_date, lease_end_date, fbt_base_cost, fbt_treatment, residual_value_inc_gst) VALUES (?, 'Books rollback vehicle', 'Fleet Finance', 'active', '2026-01-01', '2030-12-31', 50000, 'ev_exempt', 18000)"
    ).run(accountId).lastInsertRowid);
    legacyDb.prepare(
      "INSERT INTO lease_deduction_schedules (packaging_account_id, novated_lease_id, effective_from, component_type, tax_type, amount_per_pay) VALUES (?, ?, '2026-01-01', 'lease_finance', 'pre_tax', 520)"
    ).run(accountId, deedId);
    legacyDb.prepare(
      "INSERT INTO lease_ledger_events (packaging_account_id, novated_lease_id, event_date, event_type, pre_tax_amount, post_tax_amount, gst_credit_amount, memo) VALUES (?, ?, '2026-01-14', 'payroll_deduction', 520, 0, 0, 'Books rollback payroll')"
    ).run(accountId, deedId);

    targetDb.exec(
      "CREATE TRIGGER reject_books_novated_pool_insert BEFORE INSERT ON packaging_pool_transactions " +
      "BEGIN SELECT RAISE(ABORT, 'injected Books-origin pool transaction failure'); END;"
    );
    assert.throws(
      () => migrateLegacyNovatedToLeasing(legacyDb, targetDb, 'books'),
      /injected Books-origin pool transaction failure/
    );
    assert.equal(targetDb.prepare('SELECT COUNT(*) AS c FROM novated_packaging_profiles').get().c, 0);
    assert.equal(targetDb.prepare('SELECT COUNT(*) AS c FROM lease_contracts').get().c, 0);
    assert.equal(targetDb.prepare('SELECT COUNT(*) AS c FROM novated_deeds').get().c, 0);
    assert.equal(targetDb.prepare('SELECT COUNT(*) AS c FROM packaging_deduction_schedules').get().c, 0);
    assert.equal(targetDb.prepare('SELECT COUNT(*) AS c FROM packaging_pool_transactions').get().c, 0);
    assert.equal(targetDb.prepare('SELECT COUNT(*) AS c FROM novated_migration_map').get().c, 0);

    targetDb.exec('DROP TRIGGER reject_books_novated_pool_insert;');
    const retry = migrateLegacyNovatedToLeasing(legacyDb, targetDb, 'books');
    assert.equal(retry.complete, true);
    assert.equal(retry.migratedProfiles, 1);
    assert.equal(retry.migratedDeeds, 1);
    assert.equal(retry.migratedSchedules, 1);
    assert.equal(retry.migratedTransactions, 1);
    assert.equal(targetDb.prepare('SELECT COUNT(*) AS c FROM novated_packaging_profiles').get().c, 1);
    assert.equal(targetDb.prepare('SELECT COUNT(*) AS c FROM novated_deeds').get().c, 1);
    assert.equal(targetDb.prepare('SELECT COUNT(*) AS c FROM packaging_deduction_schedules').get().c, 1);
    assert.equal(targetDb.prepare('SELECT COUNT(*) AS c FROM packaging_pool_transactions').get().c, 1);
  } finally {
    legacyDb.close();
    targetDb.close();
  }
});


test('Novated settlement and pool-adjustment migration preserves signed inflow and outflow direction', () => {
  const legacyDb = createDatabase(':memory:', {
    initialAdmin: { username: 'admin.settlement.migration', password: 'AdminPassword123!' },
  });
  const targetDb = openLeasingDatabase(':memory:');
  try {
    const accountId = Number(legacyDb.prepare(
      "INSERT INTO packaging_accounts (ledger_id, employee_name, employer_name, provider_name, pay_frequency) VALUES (1, 'Settlement employee', 'Acme', 'FleetCo', 'fortnightly')"
    ).run().lastInsertRowid);
    const deedId = Number(legacyDb.prepare(
      "INSERT INTO novated_leases (packaging_account_id, vehicle_label, financier_name, status, lease_start_date, lease_end_date, fbt_base_cost, fbt_treatment, residual_value_inc_gst) VALUES (?, 'Settlement vehicle', 'Fleet Finance', 'active', '2026-01-01', '2030-12-31', 50000, 'ev_exempt', 18000)"
    ).run(accountId).lastInsertRowid);
    const insertEvent = legacyDb.prepare(
      'INSERT INTO lease_ledger_events (packaging_account_id, novated_lease_id, event_date, event_type, pre_tax_amount, post_tax_amount, gst_credit_amount, memo) VALUES (?, ?, ?, ?, ?, ?, 0, ?)'
    );
    insertEvent.run(accountId, deedId, '2026-01-14', 'payroll_deduction', 100, 0, 'Opening pool inflow');
    insertEvent.run(accountId, deedId, '2026-02-01', 'write_off_settlement', 0, 25, 'Settlement surplus');
    insertEvent.run(accountId, deedId, '2026-03-01', 'write_off_settlement', 0, -10, 'Settlement shortfall');
    insertEvent.run(accountId, deedId, '2026-04-01', 'pool_adjustment', 0, 5, 'Positive pool adjustment');
    insertEvent.run(accountId, deedId, '2026-05-01', 'pool_adjustment', 0, -2, 'Negative pool adjustment');

    const report = migrateLegacyNovatedToLeasing(legacyDb, targetDb, 'books');
    assert.equal(report.complete, true);
    const transactions = targetDb.prepare(
      'SELECT tx_type, source_event_type, gross_amount_cents, net_amount_cents, post_tax_amount_cents, running_pool_balance_cents ' +
      'FROM packaging_pool_transactions ORDER BY tx_date, id'
    ).all();
    assert.deepEqual(transactions.map((row) => row.tx_type),
      ['DEDUCTION_INFLOW', 'REFUND', 'ADMIN_FEE', 'REFUND', 'ADMIN_FEE']);
    assert.deepEqual(transactions.map((row) => row.source_event_type),
      ['payroll_deduction', 'write_off_settlement', 'write_off_settlement', 'pool_adjustment', 'pool_adjustment']);
    assert.deepEqual(transactions.map((row) => row.gross_amount_cents), [10000, 2500, 1000, 500, 200]);
    assert.deepEqual(transactions.map((row) => row.net_amount_cents), [10000, 2500, -1000, 500, -200]);
    assert.deepEqual(transactions.map((row) => row.post_tax_amount_cents), [0, 2500, -1000, 500, -200]);
    assert.deepEqual(transactions.map((row) => row.running_pool_balance_cents), [10000, 12500, 11500, 12000, 11800]);
  } finally {
    legacyDb.close();
    targetDb.close();
  }
});


test('Novated migration preserves all legacy lifecycle labels and quarantines unresolved states', () => {
  const legacyDb = createDatabase(':memory:', {
    initialAdmin: { username: 'admin.lifecycle.migration', password: 'AdminPassword123!' },
  });
  const targetDb = openLeasingDatabase(':memory:');
  try {
    const accountId = Number(legacyDb.prepare(
      "INSERT INTO packaging_accounts (ledger_id, employee_name, employer_name, provider_name, pay_frequency) VALUES (1, 'Lifecycle employee', 'Acme', 'FleetCo', 'fortnightly')"
    ).run().lastInsertRowid);
    const insertLease = legacyDb.prepare(
      'INSERT INTO novated_leases (packaging_account_id, vehicle_label, financier_name, status, lease_start_date, lease_end_date, fbt_base_cost) VALUES (?, ?, ?, ?, ?, ?, ?)'
    );
    const legacyStatuses = ['quoted', 'active', 'terminating', 'written_off', 'closed'];
    for (const status of legacyStatuses) {
      insertLease.run(accountId, 'Vehicle ' + status, 'Fleet Finance', status, '2026-01-01', '2030-12-31', 50000);
    }

    const report = migrateLegacyNovatedToLeasing(legacyDb, targetDb, 'apps-leases');
    assert.equal(report.complete, false, 'unresolved legacy lifecycle states must keep the migration incomplete');
    assert.equal(report.lifecycleReviewRequired, 4);
    const rows = targetDb.prepare(
      'SELECT d.legacy_lifecycle_status, d.lifecycle_reconciliation_status, d.status AS deed_status, c.status AS contract_status ' +
      'FROM novated_deeds d JOIN lease_contracts c ON c.id = d.contract_id ORDER BY d.id'
    ).all();
    assert.deepEqual(rows.map((row) => row.legacy_lifecycle_status), legacyStatuses);
    assert.deepEqual(rows.map((row) => row.lifecycle_reconciliation_status),
      ['REVIEW_REQUIRED', 'NOT_REQUIRED', 'REVIEW_REQUIRED', 'REVIEW_REQUIRED', 'REVIEW_REQUIRED']);
    assert.deepEqual(rows.map((row) => row.deed_status), ['ACTIVE', 'ACTIVE', 'ACTIVE', 'ACTIVE', 'ACTIVE']);
    assert.deepEqual(rows.map((row) => row.contract_status),
      ['draft', 'active', 'active', 'casualty_settled', 'expired']);
  } finally {
    legacyDb.close();
    targetDb.close();
  }
});


test('Novated migration replay backfills lifecycle review onto deeds created by the earlier lossy importer', () => {
  const legacyDb = createDatabase(':memory:', {
    initialAdmin: { username: 'admin.lifecycle.backfill', password: 'AdminPassword123!' },
  });
  const targetDb = openLeasingDatabase(':memory:');
  try {
    const accountId = Number(legacyDb.prepare(
      "INSERT INTO packaging_accounts (ledger_id, employee_name, employer_name, provider_name, pay_frequency) VALUES (1, 'Backfill employee', 'Acme', 'FleetCo', 'fortnightly')"
    ).run().lastInsertRowid);
    const deedId = Number(legacyDb.prepare(
      "INSERT INTO novated_leases (packaging_account_id, vehicle_label, financier_name, status, lease_start_date, lease_end_date, fbt_base_cost) VALUES (?, 'Backfill vehicle', 'Fleet Finance', 'terminating', '2026-01-01', '2030-12-31', 50000)"
    ).run(accountId).lastInsertRowid);

    migrateLegacyNovatedToLeasing(legacyDb, targetDb, 'apps-leases');
    const deed = targetDb.prepare('SELECT * FROM novated_deeds').get();
    targetDb.prepare(
      "UPDATE novated_deeds SET legacy_lifecycle_status = '', lifecycle_reconciliation_status = 'NOT_REQUIRED', status = 'TERMINATED' WHERE id = ?"
    ).run(deed.id);
    targetDb.prepare("UPDATE lease_contracts SET status = 'terminated_early' WHERE id = ?").run(deed.contract_id);
    targetDb.prepare("UPDATE lease_assets SET status = 'disposed' WHERE contract_id = ?").run(deed.contract_id);

    const replay = migrateLegacyNovatedToLeasing(legacyDb, targetDb, 'apps-leases');
    assert.equal(replay.lifecycleReviewRequired, 1);
    assert.equal(replay.complete, false);
    const backfilled = targetDb.prepare(
      'SELECT d.legacy_lifecycle_status, d.lifecycle_reconciliation_status, d.status AS deed_status, c.status AS contract_status ' +
      'FROM novated_deeds d JOIN lease_contracts c ON c.id = d.contract_id WHERE d.id = ?'
    ).get(deed.id);
    assert.equal(backfilled.legacy_lifecycle_status, 'terminating');
    assert.equal(backfilled.lifecycle_reconciliation_status, 'REVIEW_REQUIRED');
    assert.equal(backfilled.deed_status, 'ACTIVE');
    assert.equal(backfilled.contract_status, 'active');
    assert.equal(targetDb.prepare('SELECT status FROM lease_assets WHERE contract_id = ?').get(deed.contract_id).status,
      'active', 'replay must restore the pending vehicle asset to an active state for later reconciliation');
  } finally {
    legacyDb.close();
    targetDb.close();
  }
});
