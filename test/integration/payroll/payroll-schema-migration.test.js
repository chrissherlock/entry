import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { ensurePayrollAppSchema } from '../../../apps/payroll/db.js';
import { classifyLegacyPayrollCurrency } from '../../../apps/payroll/payroll-currency.js';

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
    db.exec(`
      CREATE TABLE payroll_runs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        ledger_id INTEGER NOT NULL,
        pay_date TEXT NOT NULL
      );
      INSERT INTO payroll_runs (ledger_id, pay_date) VALUES (1, '2025-12-15');
      CREATE TABLE payroll_calculation_batches (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        ledger_id INTEGER NOT NULL,
        pay_date TEXT NOT NULL,
        currency TEXT NOT NULL DEFAULT 'AUD',
        idempotency_key TEXT NOT NULL
      );
      INSERT INTO payroll_calculation_batches (ledger_id, pay_date, idempotency_key)
      VALUES (1, '2025-12-15', 'legacy-default-currency');
    `);
    ensurePayrollAppSchema(db);
    const columns = new Set(db.prepare('PRAGMA table_info(payroll_posting_operations)').all().map((row) => row.name));
    assert.ok(columns.has('calculation_batch_id'));
    const runColumns = new Set(db.prepare('PRAGMA table_info(payroll_runs)').all().map((row) => row.name));
    const batchColumns = new Set(db.prepare('PRAGMA table_info(payroll_calculation_batches)').all().map((row) => row.name));
    const lineColumns = new Set(db.prepare('PRAGMA table_info(payroll_calculation_lines)').all().map((row) => row.name));
    const deductionColumns = new Set(db.prepare('PRAGMA table_info(payroll_calculation_deductions)').all().map((row) => row.name));
    assert.ok(batchColumns.has('currency'));
    assert.ok(batchColumns.has('currency_verified'));
    assert.ok(runColumns.has('currency'));
    assert.ok(runColumns.has('currency_verified'));
    const legacyBatch = db.prepare('SELECT currency, currency_verified FROM payroll_calculation_batches WHERE id = 1').get();
    assert.equal(legacyBatch.currency, 'AUD', 'the old migration default remains visible as raw legacy data');
    assert.equal(legacyBatch.currency_verified, 0, 'existing defaulted currency is not promoted to verified');
    assert.equal(classifyLegacyPayrollCurrency({ currency: legacyBatch.currency, currencyVerified: legacyBatch.currency_verified }), 'UNKNOWN');
    const legacyRun = db.prepare('SELECT currency, currency_verified FROM payroll_runs WHERE id = 1').get();
    assert.equal(legacyRun.currency, null, 'legacy run currency remains NULL/UNKNOWN');
    assert.equal(legacyRun.currency_verified, 0, 'legacy run currency marker remains unverified');
    assert.throws(
      () => db.prepare('UPDATE payroll_runs SET currency = ?, currency_verified = 1 WHERE id = 1').run('AUD'),
      /currency is immutable/i,
      'legacy NULL run currency cannot be silently promoted'
    );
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
