import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { ensurePayrollAppSchema } from '../../../apps/payroll/db.js';

test('Payroll schema adds calculation-batch posting identity to an existing posting-operations table', () => {
  const db = new DatabaseSync(':memory:');
  try {
    db.exec(`
      CREATE TABLE payroll_posting_operations (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        ledger_id INTEGER NOT NULL,
        idempotency_key TEXT NOT NULL,
        payload_hash TEXT NOT NULL,
        payload_json TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'PENDING_BOOKS',
        journal_entry_id INTEGER,
        payroll_run_id INTEGER,
        response_json TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        UNIQUE (ledger_id, idempotency_key)
      );
    `);
    ensurePayrollAppSchema(db);
    const columns = new Set(db.prepare('PRAGMA table_info(payroll_posting_operations)').all().map((row) => row.name));
    assert.ok(columns.has('calculation_batch_id'));
    const batchColumns = new Set(db.prepare('PRAGMA table_info(payroll_calculation_batches)').all().map((row) => row.name));
    const lineColumns = new Set(db.prepare('PRAGMA table_info(payroll_calculation_lines)').all().map((row) => row.name));
    const deductionColumns = new Set(db.prepare('PRAGMA table_info(payroll_calculation_deductions)').all().map((row) => row.name));
    assert.ok(batchColumns.has('currency'));
    assert.ok(lineColumns.has('employee_ref'));
    assert.ok(deductionColumns.has('profile_id') && deductionColumns.has('deed_id'));
    assert.ok(db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'payroll_acknowledgement_outbox'").get());
    const indexes = db.prepare('PRAGMA index_list(payroll_posting_operations)').all().map((row) => row.name);
    assert.ok(indexes.includes('idx_payroll_posting_operations_calculation_batch'));
    db.prepare(
      "INSERT INTO payroll_posting_operations (ledger_id, idempotency_key, payload_hash, payload_json, created_at, updated_at) VALUES (1, 'legacy-op', 'hash', '{}', '2026-01-01', '2026-01-01')"
    ).run();
    assert.throws(
      () => db.prepare('DELETE FROM payroll_posting_operations WHERE idempotency_key = ?').run('legacy-op'),
      /history cannot be deleted/i
    );
  } finally {
    db.close();
  }
});
