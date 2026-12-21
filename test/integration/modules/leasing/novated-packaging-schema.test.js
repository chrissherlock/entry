import assert from 'node:assert/strict';
import test from 'node:test';
import { openLeasingDatabase, ensureLeasingSchema } from '../../../../apps/leasing/db.js';

test('canonical Novated schema upgrades deed-linked schedules and pool rows to profile ownership', () => {
  const db = openLeasingDatabase(':memory:');
  try {
    const contract = db.prepare(`
      INSERT INTO lease_contracts (entity_id, ledger_id, role, lease_type, contract_number, title, status)
      VALUES ('entity-1', 1, 'LESSEE', 'novated', 'NV-LEGACY-1', 'Legacy vehicle', 'active')
    `).run();
    const deed = db.prepare(`
      INSERT INTO novated_deeds (
        contract_id, employer_entity_id, packaging_provider_entity_id, employee_ref,
        deed_start_date, residual_value_inc_gst_cents, packaging_profile_id
      ) VALUES (?, 'employer-1', 'provider-1', 'EMP-001', '2025-07-01', 1200000, NULL)
    `).run(Number(contract.lastInsertRowid));
    const deedId = Number(deed.lastInsertRowid);

    // Simulate the previous canonical schema, where schedules and pool transactions
    // were deed-only and could not represent shared packaging-account activity.
    db.exec('DROP TABLE packaging_deduction_schedules;');
    db.exec(`
      CREATE TABLE packaging_deduction_schedules (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        deed_id INTEGER NOT NULL REFERENCES novated_deeds(id) ON DELETE CASCADE,
        effective_from TEXT NOT NULL,
        effective_to TEXT,
        pay_frequency TEXT NOT NULL DEFAULT 'FORTNIGHTLY',
        pre_tax_amount_cents INTEGER NOT NULL DEFAULT 0,
        post_tax_ecm_amount_cents INTEGER NOT NULL DEFAULT 0,
        fbt_method TEXT NOT NULL DEFAULT 'ECM_STATUTORY',
        gst_credit_eligible INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
      );
    `);
    db.prepare(`
      INSERT INTO packaging_deduction_schedules (
        deed_id, effective_from, pre_tax_amount_cents, post_tax_ecm_amount_cents
      ) VALUES (?, '2025-07-01', 50000, 10000)
    `).run(deedId);

    db.exec('DROP TABLE packaging_pool_transactions;');
    db.exec(`
      CREATE TABLE packaging_pool_transactions (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        deed_id INTEGER NOT NULL REFERENCES novated_deeds(id) ON DELETE CASCADE,
        tx_date TEXT NOT NULL,
        tx_type TEXT NOT NULL,
        gross_amount_cents INTEGER NOT NULL DEFAULT 0,
        gst_amount_cents INTEGER NOT NULL DEFAULT 0,
        net_amount_cents INTEGER NOT NULL DEFAULT 0,
        running_pool_balance_cents INTEGER NOT NULL DEFAULT 0,
        external_ref TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
      );
    `);
    db.prepare(`
      INSERT INTO packaging_pool_transactions (
        deed_id, tx_date, tx_type, gross_amount_cents, gst_amount_cents,
        net_amount_cents, running_pool_balance_cents, external_ref
      ) VALUES (?, '2025-07-14', 'DEDUCTION_INFLOW', 60000, 0, 60000, 60000, 'LEGACY-POOL-1')
    `).run(deedId);

    ensureLeasingSchema(db);

    const profileId = db.prepare('SELECT packaging_profile_id FROM novated_deeds WHERE id = ?').get(deedId).packaging_profile_id;
    const profile = db.prepare('SELECT * FROM novated_packaging_profiles WHERE id = ?').get(profileId);
    assert.ok(profile);
    assert.equal(profile.employee_ref, 'EMP-001');
    assert.equal(profile.employer_entity_id, 'employer-1');

    const schedule = db.prepare('SELECT * FROM packaging_deduction_schedules').get();
    assert.equal(schedule.deed_id, deedId);
    assert.equal(schedule.packaging_profile_id, profile.id);
    assert.equal(schedule.pre_tax_amount_cents, 50000);
    assert.equal(schedule.post_tax_ecm_amount_cents, 10000);

    const transaction = db.prepare('SELECT * FROM packaging_pool_transactions').get();
    assert.equal(transaction.deed_id, deedId);
    assert.equal(transaction.packaging_profile_id, profile.id);
    assert.equal(transaction.running_pool_balance_cents, 60000);
    assert.equal(transaction.external_ref, 'LEGACY-POOL-1');
  } finally {
    db.close();
  }
});
