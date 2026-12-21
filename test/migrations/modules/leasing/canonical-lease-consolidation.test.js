import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { openLeasingDatabase } from '../../../../apps/leasing/db.js';
import { openLeaseDatabase } from '../../../../apps/leases/db.js';
import { migrateLegacyNovatedToLeasing } from '../../../../apps/leasing/migrate-novated.js';

test('#66: Lossless idempotent migration from legacy novated DB to canonical leasing DB', (t) => {
  const legacyDb = openLeaseDatabase(':memory:');
  const canonicalDb = openLeasingDatabase(':memory:');
  t.after(() => legacyDb.close());
  t.after(() => canonicalDb.close());

  const accInfo = legacyDb
    .prepare(
      `INSERT INTO packaging_accounts (ledger_id, employee_name, employer_name, provider_name, pay_frequency)
       VALUES (1, 'Chris Sherlock', 'Acme Corp', 'Smartleasing', 'fortnightly')`
    )
    .run();
  const accId = Number(accInfo.lastInsertRowid);

  legacyDb
    .prepare(
      `INSERT INTO novated_leases (
         packaging_account_id, vehicle_label, financier_name, status,
         lease_start_date, lease_end_date, fbt_base_cost, fbt_treatment, residual_value_inc_gst
       ) VALUES (?, '2026 Polestar 2', 'Smartleasing Finance', 'active', '2026-07-01', '2030-06-30', 62000, 'ev_exempt', 23250)`
    )
    .run(accId);

  const first = migrateLegacyNovatedToLeasing(legacyDb, canonicalDb, 'apps-leases');
  assert.equal(first.migratedContracts, 1);
  assert.equal(first.complete, true);
  assert.equal(first.reconciliation.packaging_accounts.mappedRows, 1);
  assert.equal(first.reconciliation.novated_leases.mappedRows, 1);

  // Second run is strictly idempotent (zero duplicates)
  const second = migrateLegacyNovatedToLeasing(legacyDb, canonicalDb, 'apps-leases');
  assert.equal(second.migratedContracts, 0);

  const contracts = canonicalDb.prepare('SELECT * FROM lease_contracts').all();
  assert.equal(contracts.length, 1);
  assert.equal(contracts[0].role, 'LESSEE');
  assert.match(contracts[0].contract_number, /^NOV-MIG-/);

});


test('Novated migration reports unsafe deed collisions and every dependent source row as unresolved', (t) => {
  const legacyDb = openLeaseDatabase(':memory:');
  const canonicalDb = openLeasingDatabase(':memory:');
  t.after(() => legacyDb.close());
  t.after(() => canonicalDb.close());

  const accountId = Number(legacyDb.prepare(
    "INSERT INTO packaging_accounts (ledger_id, employee_name, employer_name, provider_name, pay_frequency) VALUES (1, 'Collision employee', 'Acme', 'FleetCo', 'fortnightly')"
  ).run().lastInsertRowid);
  const deedId = Number(legacyDb.prepare(
    "INSERT INTO novated_leases (packaging_account_id, vehicle_label, financier_name, status, lease_start_date, lease_end_date, fbt_base_cost, fbt_treatment, residual_value_inc_gst) VALUES (?, 'Collision vehicle', 'Fleet Finance', 'active', '2026-01-01', '2030-12-31', 50000, 'ev_exempt', 18000)"
  ).run(accountId).lastInsertRowid);
  legacyDb.prepare(
    "INSERT INTO lease_deduction_schedules (packaging_account_id, novated_lease_id, effective_from, component_type, tax_type, amount_per_pay) VALUES (?, ?, '2026-01-01', 'lease_finance', 'pre_tax', 520)"
  ).run(accountId, deedId);
  legacyDb.prepare(
    "INSERT INTO lease_ledger_events (packaging_account_id, novated_lease_id, event_date, event_type, pre_tax_amount, post_tax_amount, gst_credit_amount, memo) VALUES (?, ?, '2026-01-14', 'payroll_deduction', 520, 0, 0, 'Collision payroll')"
  ).run(accountId, deedId);

  // A marker without a source-aware map must never be adopted as this deed.
  canonicalDb.prepare(
    "INSERT INTO lease_contracts (entity_id, ledger_id, role, lease_type, contract_number, title) VALUES ('default', 1, 'LESSEE', 'novated', ?, 'Unrelated prior marker')"
  ).run('NOV-MIG-' + deedId);

  const report = migrateLegacyNovatedToLeasing(legacyDb, canonicalDb, 'apps-leases');
  assert.equal(report.complete, false);
  assert.equal(report.reconciliation.packaging_accounts.mappedRows, 1);
  assert.equal(report.reconciliation.novated_leases.unresolvedRows, 1);
  assert.equal(report.reconciliation.lease_deduction_schedules.unresolvedRows, 1);
  assert.equal(report.reconciliation.lease_ledger_events.unresolvedRows, 1);
  assert.equal(report.reconciliation.novated_leases.unaccountedRows, 0);
  assert.equal(report.reconciliation.lease_deduction_schedules.unaccountedRows, 0);
  assert.equal(report.reconciliation.lease_ledger_events.unaccountedRows, 0);
  assert.ok(report.unresolved.some((row) => row.sourceTable === 'lease_deduction_schedules'));
  assert.ok(report.unresolved.some((row) => row.sourceTable === 'lease_ledger_events'));
});


test('Novated migration rolls back a whole account on child-row failure and retries cleanly', (t) => {
  const legacyDb = openLeaseDatabase(':memory:');
  const canonicalDb = openLeasingDatabase(':memory:');
  t.after(() => legacyDb.close());
  t.after(() => canonicalDb.close());

  const accountId = Number(legacyDb.prepare(
    "INSERT INTO packaging_accounts (ledger_id, employee_name, employer_name, provider_name, pay_frequency) VALUES (1, 'Rollback employee', 'Acme', 'FleetCo', 'fortnightly')"
  ).run().lastInsertRowid);
  const deedId = Number(legacyDb.prepare(
    "INSERT INTO novated_leases (packaging_account_id, vehicle_label, financier_name, status, lease_start_date, lease_end_date, fbt_base_cost, fbt_treatment, residual_value_inc_gst) VALUES (?, 'Rollback vehicle', 'Fleet Finance', 'active', '2026-01-01', '2030-12-31', 50000, 'ev_exempt', 18000)"
  ).run(accountId).lastInsertRowid);
  legacyDb.prepare(
    "INSERT INTO lease_deduction_schedules (packaging_account_id, novated_lease_id, effective_from, component_type, tax_type, amount_per_pay) VALUES (?, ?, '2026-01-01', 'lease_finance', 'pre_tax', 520)"
  ).run(accountId, deedId);
  legacyDb.prepare(
    "INSERT INTO lease_ledger_events (packaging_account_id, novated_lease_id, event_date, event_type, pre_tax_amount, post_tax_amount, gst_credit_amount, memo) VALUES (?, ?, '2026-01-14', 'payroll_deduction', 520, 0, 0, 'Rollback payroll')"
  ).run(accountId, deedId);

  canonicalDb.exec(
    "CREATE TRIGGER reject_novated_pool_insert BEFORE INSERT ON packaging_pool_transactions " +
    "BEGIN SELECT RAISE(ABORT, 'injected pool transaction failure'); END;"
  );
  assert.throws(
    () => migrateLegacyNovatedToLeasing(legacyDb, canonicalDb, 'apps-leases'),
    /injected pool transaction failure/
  );
  assert.equal(canonicalDb.prepare('SELECT COUNT(*) AS c FROM novated_packaging_profiles').get().c, 0);
  assert.equal(canonicalDb.prepare('SELECT COUNT(*) AS c FROM lease_contracts').get().c, 0);
  assert.equal(canonicalDb.prepare('SELECT COUNT(*) AS c FROM novated_deeds').get().c, 0);
  assert.equal(canonicalDb.prepare('SELECT COUNT(*) AS c FROM packaging_deduction_schedules').get().c, 0);
  assert.equal(canonicalDb.prepare('SELECT COUNT(*) AS c FROM packaging_pool_transactions').get().c, 0);
  assert.equal(canonicalDb.prepare('SELECT COUNT(*) AS c FROM novated_migration_map').get().c, 0);

  canonicalDb.exec('DROP TRIGGER reject_novated_pool_insert;');
  const retry = migrateLegacyNovatedToLeasing(legacyDb, canonicalDb, 'apps-leases');
  assert.equal(retry.complete, true);
  assert.equal(retry.migratedProfiles, 1);
  assert.equal(retry.migratedDeeds, 1);
  assert.equal(retry.migratedSchedules, 1);
  assert.equal(retry.migratedTransactions, 1);
  assert.equal(canonicalDb.prepare('SELECT COUNT(*) AS c FROM novated_packaging_profiles').get().c, 1);
  assert.equal(canonicalDb.prepare('SELECT COUNT(*) AS c FROM novated_deeds').get().c, 1);
  assert.equal(canonicalDb.prepare('SELECT COUNT(*) AS c FROM packaging_deduction_schedules').get().c, 1);
  assert.equal(canonicalDb.prepare('SELECT COUNT(*) AS c FROM packaging_pool_transactions').get().c, 1);
});
