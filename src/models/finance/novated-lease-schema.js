/**
 * Standalone SQLite DDL for the Salary-Packaged Novated Lease & Tax Savings
 * module. Kept dependency-free to avoid module cycles with `db.js`.
 */

export function ensureNovatedLeaseSchema(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS packaging_accounts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      ledger_id INTEGER NOT NULL REFERENCES ledgers(id) ON DELETE CASCADE,
      employee_name TEXT NOT NULL,
      employer_name TEXT NOT NULL DEFAULT '',
      provider_name TEXT NOT NULL,
      account_ref TEXT NOT NULL DEFAULT '',
      pay_frequency TEXT NOT NULL DEFAULT 'fortnightly'
        CHECK (pay_frequency IN ('weekly', 'fortnightly', 'monthly')),
      account_admin_fee_pretax REAL NOT NULL DEFAULT 0,
      notes TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
      updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
    );

    CREATE TABLE IF NOT EXISTS novated_leases (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      packaging_account_id INTEGER NOT NULL REFERENCES packaging_accounts(id) ON DELETE CASCADE,
      vehicle_label TEXT NOT NULL,
      financier_name TEXT NOT NULL DEFAULT '',
      contract_ref TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'active'
        CHECK (status IN ('quoted', 'active', 'terminating', 'written_off', 'closed')),
      lease_start_date TEXT NOT NULL,
      lease_end_date TEXT NOT NULL,
      termination_date TEXT,
      fbt_base_cost REAL NOT NULL DEFAULT 0,
      fbt_treatment TEXT NOT NULL DEFAULT 'statutory_fraction'
        CHECK (fbt_treatment IN ('statutory_fraction', 'operating_cost', 'ev_exempt')),
      statutory_rate REAL NOT NULL DEFAULT 0.20,
      annual_ecm_target REAL NOT NULL DEFAULT 0,
      monthly_lease_net REAL NOT NULL DEFAULT 0,
      monthly_lease_gst REAL NOT NULL DEFAULT 0,
      residual_value_ex_gst REAL NOT NULL DEFAULT 0,
      residual_value_inc_gst REAL NOT NULL DEFAULT 0,
      residual_asset_account_id INTEGER REFERENCES accounts(id) ON DELETE SET NULL,
      pool_liability_account_id INTEGER REFERENCES accounts(id) ON DELETE SET NULL,
      settlement_insurer_payout REAL,
      settlement_contract_payout REAL,
      settlement_pool_refund REAL,
      settlement_notes TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
      updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
    );

    CREATE TABLE IF NOT EXISTS lease_deduction_schedules (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      packaging_account_id INTEGER NOT NULL REFERENCES packaging_accounts(id) ON DELETE CASCADE,
      novated_lease_id INTEGER REFERENCES novated_leases(id) ON DELETE CASCADE,
      effective_from TEXT NOT NULL,
      effective_to TEXT,
      component_type TEXT NOT NULL
        CHECK (component_type IN (
          'lease_finance', 'fuel', 'maintenance', 'rego_ctp', 'tyres',
          'insurance', 'roadside', 'vmp_fee', 'contribution_gst', 'admin_fee', 'other'
        )),
      tax_type TEXT NOT NULL CHECK (tax_type IN ('pre_tax', 'post_tax')),
      amount_per_pay REAL NOT NULL CHECK (amount_per_pay >= 0)
    );

    CREATE TABLE IF NOT EXISTS lease_ledger_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      packaging_account_id INTEGER NOT NULL REFERENCES packaging_accounts(id) ON DELETE CASCADE,
      novated_lease_id INTEGER REFERENCES novated_leases(id) ON DELETE SET NULL,
      journal_entry_id INTEGER REFERENCES journal_entries(id) ON DELETE SET NULL,
      event_date TEXT NOT NULL,
      event_type TEXT NOT NULL
        CHECK (event_type IN (
          'payroll_deduction', 'financier_payment', 'running_cost_disbursement',
          'employee_reimbursement', 'write_off_settlement', 'pool_adjustment'
        )),
      pre_tax_amount REAL NOT NULL DEFAULT 0,
      post_tax_amount REAL NOT NULL DEFAULT 0,
      gst_credit_amount REAL NOT NULL DEFAULT 0,
      memo TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
    );

    CREATE INDEX IF NOT EXISTS idx_packaging_accounts_ledger
      ON packaging_accounts (ledger_id, id);
    CREATE INDEX IF NOT EXISTS idx_novated_leases_account
      ON novated_leases (packaging_account_id, status, id);
    CREATE INDEX IF NOT EXISTS idx_lease_schedules_lookup
      ON lease_deduction_schedules (packaging_account_id, novated_lease_id, effective_from);
    CREATE INDEX IF NOT EXISTS idx_lease_events_lookup
      ON lease_ledger_events (packaging_account_id, event_date DESC, id DESC);
  `);
}
