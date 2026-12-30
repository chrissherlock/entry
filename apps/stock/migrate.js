/**
 * Automatic, idempotent lossless migration of legacy inventory rows
 * (`inventory_items`, `inventory_movements`) from an existing Entry SQLite
 * database into Entry.Stock's isolated database.
 */

import { runInTransaction, utcNowIso } from '../../packages/shared-runtime/index.js';

const MIGRATION_KEY = 'legacy_entry_inventory_v1';

const TABLES_IN_ORDER = [
  {
    name: 'inventory_items',
    cols: [
      'id', 'ledger_id', 'sku', 'name', 'costing_method',
      'inventory_account_id', 'cogs_account_id', 'shrinkage_account_id',
      'quantity_on_hand', 'total_value_cents', 'unit_cost_cents',
      'fifo_layers_json', 'is_active', 'created_at',
    ],
  },
  {
    name: 'inventory_movements',
    cols: [
      'id', 'item_id', 'ledger_id', 'movement_type', 'movement_date',
      'quantity_delta', 'unit_cost_cents', 'total_cost_cents',
      'journal_entry_id', 'notes', 'created_by_username', 'created_at',
    ],
  },
];

export function migrateStockFromEntryDb(sourceEntryDb, targetStockDb) {
  if (!sourceEntryDb || !targetStockDb) {
    return { skipped: true, reason: 'missing_db', migratedRows: 0 };
  }

  const alreadyDone = targetStockDb
    .prepare('SELECT key, migrated_rows AS migratedRows FROM stock_migrations WHERE key = ?')
    .get(MIGRATION_KEY);
  if (alreadyDone) {
    return { skipped: true, reason: 'already_migrated', migratedRows: Number(alreadyDone.migratedRows || 0) };
  }

  const hasSourceTable = sourceEntryDb
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'inventory_items'")
    .get();
  if (!hasSourceTable) {
    targetStockDb
      .prepare('INSERT OR IGNORE INTO stock_migrations (key, migrated_rows, completed_at) VALUES (?, 0, ?)')
      .run(MIGRATION_KEY, utcNowIso());
    return { skipped: false, migratedRows: 0 };
  }

  let totalMigrated = 0;
  runInTransaction(targetStockDb, () => {
    const existingTargetCount = Number(
      targetStockDb.prepare('SELECT COUNT(*) AS count FROM inventory_items').get().count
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
        const insert = targetStockDb.prepare(
          `INSERT OR IGNORE INTO ${tbl.name} (${tbl.cols.join(', ')}) VALUES (${placeholders})`
        );
        for (const row of rows) {
          insert.run(...tbl.cols.map((c) => row[c]));
          totalMigrated += 1;
        }
      }
    }
    targetStockDb
      .prepare('INSERT OR IGNORE INTO stock_migrations (key, migrated_rows, completed_at) VALUES (?, ?, ?)')
      .run(MIGRATION_KEY, totalMigrated, utcNowIso());
  });

  return { skipped: false, migratedRows: totalMigrated };
}
