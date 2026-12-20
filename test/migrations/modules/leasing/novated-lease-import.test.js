import test from 'node:test';
import assert from 'node:assert/strict';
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

    const first = migrateLegacyNovatedToLeasing(legacyDb, targetDb);
    assert.equal(first.migratedContracts, 1);
    assert.equal(first.migratedSchedules, 1);
    assert.equal(first.migratedTransactions, 2);

    const migratedContract = targetDb.prepare("SELECT * FROM lease_contracts WHERE arrangement_type = 'NOVATED'").get();
    assert.equal(migratedContract.title, '2026 BYD Sealion 7');
    const deed = targetDb.prepare('SELECT * FROM novated_deeds WHERE contract_id = ?').get(migratedContract.id);
    assert.equal(deed.residual_value_inc_gst_cents, 2175000);
    const sched = targetDb.prepare('SELECT * FROM packaging_deduction_schedules WHERE deed_id = ?').get(deed.id);
    assert.equal(sched.pre_tax_amount_cents, 60000);
    assert.equal(sched.fbt_method, 'EV_FBT_EXEMPT');
    const lastTx = targetDb.prepare('SELECT * FROM packaging_pool_transactions WHERE deed_id = ? ORDER BY id DESC LIMIT 1').get(deed.id);
    assert.equal(lastTx.running_pool_balance_cents, 12000);

    // Second run is strictly idempotent (zero duplicates)
    const second = migrateLegacyNovatedToLeasing(legacyDb, targetDb);
    assert.equal(second.migratedContracts, 0);
  } finally {
    legacyDb.close();
    targetDb.close();
  }
});
