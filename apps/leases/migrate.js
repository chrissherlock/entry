/**
 * Automatic, idempotent lossless migration of legacy novated-lease rows
 * (`packaging_accounts`, `novated_leases`, `lease_deduction_schedules`,
 * `lease_ledger_events`) from an existing Entry SQLite database into
 * Entry.Lease's isolated database.
 */

import { runInTransaction, utcNowIso } from '../../packages/shared-runtime/index.js';

const MIGRATION_KEY = 'legacy_entry_novated_leases_v1';

const TABLES_IN_ORDER = [
  {
    name: 'packaging_accounts',
    cols: [
      'id', 'ledger_id', 'employee_name', 'employer_name', 'provider_name',
      'account_ref', 'pay_frequency', 'account_admin_fee_pretax', 'notes',
      'created_at', 'updated_at',
    ],
  },
  {
    name: 'novated_leases',
    cols: [
      'id', 'packaging_account_id', 'vehicle_label', 'financier_name', 'contract_ref',
      'status', 'lease_start_date', 'lease_end_date', 'termination_date', 'fbt_base_cost',
      'fbt_treatment', 'statutory_rate', 'annual_ecm_target', 'monthly_lease_net',
      'monthly_lease_gst', 'residual_value_ex_gst', 'residual_value_inc_gst',
      'residual_asset_account_id', 'pool_liability_account_id',
      'settlement_insurer_payout', 'settlement_contract_payout',
      'settlement_pool_refund', 'settlement_notes', 'created_at', 'updated_at',
    ],
  },
  {
    name: 'lease_deduction_schedules',
    cols: [
      'id', 'packaging_account_id', 'novated_lease_id', 'effective_from',
      'effective_to', 'component_type', 'tax_type', 'amount_per_pay',
    ],
  },
  {
    name: 'lease_ledger_events',
    cols: [
      'id', 'packaging_account_id', 'novated_lease_id', 'journal_entry_id',
      'event_date', 'event_type', 'pre_tax_amount', 'post_tax_amount',
      'gst_credit_amount', 'memo', 'created_at',
    ],
  },
];

export function migrateLeasesFromEntryDb(sourceEntryDb, targetLeaseDb) {
  if (!sourceEntryDb || !targetLeaseDb) {
    return { skipped: true, reason: 'missing_db', migratedRows: 0 };
  }

  const alreadyDone = targetLeaseDb
    .prepare('SELECT key, migrated_rows AS migratedRows FROM lease_migrations WHERE key = ?')
    .get(MIGRATION_KEY);
  if (alreadyDone) {
    return { skipped: true, reason: 'already_migrated', migratedRows: Number(alreadyDone.migratedRows || 0) };
  }

  // Check if source Entry DB has legacy packaging_accounts table
  const hasSourceTable = sourceEntryDb
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'packaging_accounts'")
    .get();
  if (!hasSourceTable) {
    targetLeaseDb
      .prepare('INSERT OR IGNORE INTO lease_migrations (key, migrated_rows, completed_at) VALUES (?, 0, ?)')
      .run(MIGRATION_KEY, utcNowIso());
    return { skipped: false, migratedRows: 0 };
  }

  let totalMigrated = 0;
  runInTransaction(targetLeaseDb, () => {
    const existingTargetCount = Number(
      targetLeaseDb.prepare('SELECT COUNT(*) AS count FROM packaging_accounts').get().count
    );
    if (existingTargetCount === 0) {
      for (const tbl of TABLES_IN_ORDER) {
        const exists = sourceEntryDb
          .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?")
          .get(tbl.name);
        if (!exists) continue;
        const rows = sourceEntryDb.prepare(`SELECT ${tbl.cols.join(', ')} FROM ${tbl.name}`).all();
        if (rows.length === 0) continue;
        const placeholders = tbl.cols.map(() => '?').join(', ');
        const insert = targetLeaseDb.prepare(
          `INSERT OR IGNORE INTO ${tbl.name} (${tbl.cols.join(', ')}) VALUES (${placeholders})`
        );
        for (const row of rows) {
          insert.run(...tbl.cols.map((c) => row[c]));
          totalMigrated += 1;
        }
      }
    }
    targetLeaseDb
      .prepare('INSERT OR IGNORE INTO lease_migrations (key, migrated_rows, completed_at) VALUES (?, ?, ?)')
      .run(MIGRATION_KEY, totalMigrated, utcNowIso());
  });

  return { skipped: false, migratedRows: totalMigrated };
}
