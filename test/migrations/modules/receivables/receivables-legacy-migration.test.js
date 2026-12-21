import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { openReceivablesDatabase } from '../../../../apps/receivables/db.js';
import { createReceivablesService } from '../../../../apps/receivables/service.js';
import { migrateLegacyReceivables } from '../../../../apps/receivables/migrate-legacy.js';

function makeLegacyBooksDb() {
  const db = new DatabaseSync(':memory:');
  db.exec(`
    CREATE TABLE contacts (
      id INTEGER PRIMARY KEY, ledger_id INTEGER, contact_type TEXT, name TEXT,
      email TEXT, phone TEXT, payment_terms_days INTEGER, tax_id TEXT,
      address TEXT, notes TEXT, is_active INTEGER
    );
    CREATE TABLE accounts (id INTEGER PRIMARY KEY, code TEXT);
    CREATE TABLE invoices (
      id INTEGER PRIMARY KEY, ledger_id INTEGER, customer_id INTEGER, ar_account_id INTEGER,
      invoice_number TEXT, invoice_date TEXT, due_date TEXT, description TEXT,
      total_cents INTEGER, paid_cents INTEGER, credited_cents INTEGER, status TEXT,
      journal_entry_id INTEGER, created_by_username TEXT, created_at TEXT
    );
    CREATE TABLE invoice_lines (
      id INTEGER PRIMARY KEY, invoice_id INTEGER, account_id INTEGER,
      description TEXT, amount_cents INTEGER, department_id INTEGER
    );
    CREATE TABLE invoice_payments (
      id INTEGER PRIMARY KEY, ledger_id INTEGER, customer_id INTEGER, payment_date TEXT,
      deposit_account_id INTEGER, payment_method TEXT, reference_number TEXT,
      total_cents INTEGER, notes TEXT, journal_entry_id INTEGER,
      created_by_username TEXT, created_at TEXT
    );
    CREATE TABLE invoice_payment_allocations (
      id INTEGER PRIMARY KEY, payment_id INTEGER, invoice_id INTEGER, amount_cents INTEGER
    );
    CREATE TABLE credit_memos (
      id INTEGER PRIMARY KEY, ledger_id INTEGER, customer_id INTEGER, invoice_id INTEGER,
      ar_account_id INTEGER, returns_account_id INTEGER, memo_number TEXT,
      memo_date TEXT, reason TEXT, amount_cents INTEGER, journal_entry_id INTEGER,
      created_by_username TEXT, created_at TEXT
    );
    INSERT INTO contacts VALUES (7, 1, 'customer', 'Legacy Customer Pty Ltd', 'ar@example.test', '0400000000', 30, 'ABN-TEST', '1 Main St', '', 1);
    INSERT INTO accounts VALUES (9, '4000');
    INSERT INTO invoices VALUES (11, 1, 7, 1200, 'INV-OLD-11', '2026-10-01', '2026-10-31', 'Legacy services', 10000, 2000, 1000, 'partial', 55, 'legacy.user', '2026-10-01T00:00:00Z');
    INSERT INTO invoice_lines VALUES (1, 11, 9, 'Legacy services', 10000, 4);
    INSERT INTO invoice_payments VALUES (21, 1, 7, '2026-11-01', 1, 'bank_transfer', 'INV-OLD-11', 2000, '', 56, 'legacy.user', '2026-11-01T00:00:00Z');
    INSERT INTO invoice_payment_allocations VALUES (1, 21, 11, 2000);
    INSERT INTO credit_memos VALUES (31, 1, 7, 11, 1200, 5000, 'CM-OLD-31', '2026-11-05', 'Price correction', 1000, 57, 'legacy.user', '2026-11-05T00:00:00Z');
  `);
  return db;
}

test('legacy AR migration is dry-run safe, idempotent and preserves Books journal references with balance parity', () => {
  const sourceDb = makeLegacyBooksDb();
  const targetDb = openReceivablesDatabase(':memory:');
  try {
    const preview = migrateLegacyReceivables({ sourceDb, targetDb, ledgerId: 1, dryRun: true });
    assert.equal(preview.dryRun, true);
    assert.equal(preview.sourceArBalanceCents, 7000);
    assert.equal(targetDb.prepare('SELECT COUNT(*) AS n FROM ar_customers').get().n, 0);
    assert.equal(targetDb.prepare('SELECT COUNT(*) AS n FROM ar_migration_log').get().n, 0);

    const migrated = migrateLegacyReceivables({ sourceDb, targetDb, ledgerId: 1 });
    assert.equal(migrated.migratedCustomers, 1);
    assert.equal(migrated.migratedInvoices, 1);
    assert.equal(migrated.migratedReceipts, 1);
    assert.equal(migrated.migratedCreditMemos, 1);
    assert.equal(migrated.sourceArBalanceCents, migrated.targetArBalanceCents);

    const invoice = targetDb.prepare("SELECT * FROM ar_invoices WHERE invoice_type = 'INVOICE'").get();
    const memo = targetDb.prepare("SELECT * FROM ar_invoices WHERE invoice_type = 'CREDIT_MEMO'").get();
    const receipt = targetDb.prepare('SELECT * FROM ar_receipts').get();
    const allocation = targetDb.prepare('SELECT * FROM ar_receipt_applications').get();
    assert.equal(invoice.journal_entry_id, 55);
    assert.equal(invoice.created_by, 'legacy.user');
    assert.equal(invoice.legacy_source_id, 11);
    assert.equal(invoice.legacy_ar_account_id, 1200);
    assert.equal(targetDb.prepare('SELECT legacy_department_id FROM ar_invoice_lines WHERE invoice_id = ?').get(invoice.id).legacy_department_id, 4);
    assert.equal(invoice.legacy_ar_account_id, 1200);
    assert.equal(invoice.balance_cents, 7000);
    assert.equal(invoice.posting_status, 'POSTED');
    assert.equal(memo.related_invoice_id, invoice.id);
    assert.equal(memo.journal_entry_id, 57);
    assert.equal(memo.legacy_returns_account_id, 5000);
    assert.equal(receipt.journal_entry_id, 56);
    assert.equal(receipt.legacy_source_id, 21);
    assert.equal(receipt.legacy_deposit_account_id, 1);
    assert.equal(receipt.posting_status, 'POSTED');
    assert.equal(allocation.posting_status, 'POSTED');
    assert.equal(allocation.posted_at.slice(0, 10), '2026-11-01', 'Accounting date must come from payment_date, not created_at');
    assert.equal(allocation.legacy_source_id, 1);

    const rerun = migrateLegacyReceivables({ sourceDb, targetDb, ledgerId: 1 });
    assert.equal(rerun.alreadyMigrated, true);
  } finally {
    sourceDb.close();
    targetDb.close();
  }
});


function makeRepresentativeLegacyBooksDb() {
  const db = makeLegacyBooksDb();
  db.exec(`
    INSERT INTO contacts VALUES
      (8, 1, 'both', 'Second Legacy Customer', 'second@example.test', '0411111111', 14, 'ABN-SECOND', '2 Main St', 'Group account', 1);
    INSERT INTO invoices VALUES
      (12, 1, 7, 1200, 'INV-OLD-11', '2026-10-02', '2026-11-01', 'Paid legacy invoice', 5000, 5000, 0, 'paid', 58, 'legacy.cashier', '2026-10-02T00:00:00Z'),
      (13, 1, 7, 1200, 'INV-VOID-13', '2026-10-03', '2026-11-02', 'Voided legacy invoice', 3000, 0, 0, 'void', 59, 'legacy.admin', '2026-10-03T00:00:00Z'),
      (14, 1, 8, 1200, 'INV-DRAFT-14', '2026-10-04', '2026-11-03', 'Draft legacy invoice', 4000, 0, 0, 'draft', NULL, 'legacy.sales', '2026-10-04T00:00:00Z'),
      (15, 1, 8, 1200, 'INV-REJECT-15', '2026-10-05', '2026-11-04', 'Rejected legacy invoice', 2500, 0, 0, 'rejected', NULL, 'legacy.sales', '2026-10-05T00:00:00Z'),
      (16, 1, 8, 1200, 'INV-PART-16', '2026-10-06', '2026-11-05', 'Partially paid and credited invoice', 10000, 500, 2500, 'partial', 60, 'legacy.user2', '2026-10-06T00:00:00Z');
    INSERT INTO invoice_lines VALUES
      (2, 12, 9, 'Paid services', 5000, NULL),
      (3, 13, 9, 'Voided services', 3000, NULL),
      (4, 14, 9, 'Draft services', 4000, NULL),
      (5, 15, 9, 'Rejected services', 2500, NULL),
      (6, 16, 9, 'Partially paid services', 10000, NULL);
    INSERT INTO invoice_payments VALUES
      (22, 1, 8, '2026-11-06', 1, 'cheque', 'PART-REMIT', 1000, 'Partially allocated receipt', NULL, 'legacy.cashier', '2026-11-06T00:00:00Z'),
      (23, 1, 8, '2026-11-07', 1, 'bank_transfer', 'UNMATCHED-REMIT', 300, 'Allocation points to missing invoice', NULL, 'legacy.cashier', '2026-11-07T00:00:00Z'),
      (24, 1, 7, '2026-11-09', 1, 'bank_transfer', 'PAID-INVOICE-SETTLEMENT', 5000, 'Settlement for paid legacy invoice', 62, 'legacy.cashier', '2026-11-10T00:00:00Z');
    INSERT INTO invoice_payment_allocations VALUES
      (2, 22, 16, 500),
      (3, 23, 999, 300),
      (4, 24, 12, 5000);
    INSERT INTO credit_memos VALUES
      (32, 1, 8, 16, 1200, 5000, 'CM-OLD-32', '2026-11-08', 'Partial credit', 2500, 61, 'legacy.approver', '2026-11-08T00:00:00Z');
  `);
  return db;
}

test('legacy AR migration scopes target emptiness to the destination ledger', () => {
  const sourceDb = makeLegacyBooksDb();
  sourceDb.exec(`
    INSERT INTO contacts VALUES (8, 2, 'customer', 'Second Ledger Customer', 'second@example.test', '0411111111', 14, 'ABN-SECOND', '2 Main St', '', 1);
    INSERT INTO invoices VALUES (12, 2, 8, 1200, 'LEDGER-2-INV', '2026-10-02', '2026-11-01', 'Second ledger services', 5000, 0, 0, 'open', 58, 'legacy.user2', '2026-10-02T00:00:00Z');
    INSERT INTO invoice_lines VALUES (2, 12, 9, 'Second ledger services', 5000, NULL);
  `);
  const targetDb = openReceivablesDatabase(':memory:');
  try {
    migrateLegacyReceivables({ sourceDb, targetDb, ledgerId: 1 });
    const second = migrateLegacyReceivables({ sourceDb, targetDb, ledgerId: 2 });
    assert.equal(second.sourceArBalanceCents, 5000);
    assert.equal(second.targetArBalanceCents, 5000);
    assert.equal(targetDb.prepare('SELECT COUNT(*) AS n FROM ar_customers WHERE ledger_id = 1').get().n, 1);
    assert.equal(targetDb.prepare('SELECT COUNT(*) AS n FROM ar_customers WHERE ledger_id = 2').get().n, 1);
    assert.equal(targetDb.prepare("SELECT invoice_number FROM ar_invoices WHERE ledger_id = 2 AND invoice_type = 'INVOICE'").get().invoice_number, 'LEDGER-2-INV');
  } finally {
    sourceDb.close();
    targetDb.close();
  }
});

test('legacy migration derives AR balances from posted movements rather than cached paid amounts', () => {
  const sourceDb = makeRepresentativeLegacyBooksDb();
  sourceDb.prepare('DELETE FROM invoice_payment_allocations WHERE payment_id = 24').run();
  sourceDb.prepare('DELETE FROM invoice_payments WHERE id = 24').run();
  const targetDb = openReceivablesDatabase(':memory:');
  try {
    const migrated = migrateLegacyReceivables({ sourceDb, targetDb, ledgerId: 1 });
    assert.equal(migrated.sourceArBalanceCents, 19500);
    assert.equal(migrated.targetArBalanceCents, 19500);
    const paidInvoice = targetDb.prepare("SELECT status, balance_cents FROM ar_invoices WHERE legacy_source_id = 12 AND invoice_type = 'INVOICE'").get();
    assert.equal(paidInvoice.status, 'OPEN');
    assert.equal(paidInvoice.balance_cents, 5000);
    assert.ok(migrated.warnings.some((warning) =>
      warning.includes('cached paid amount 5000 cents differs from posted receipt allocations 0 cents')
    ));
    const movement = createReceivablesService(targetDb).getControlBalances({
      asOfDate: '2026-12-31', ledgerId: 1, controlAccountCode: '1200',
    });
    assert.equal(movement.balanceCents, 19500);
  } finally {
    sourceDb.close();
    targetDb.close();
  }
});

test('representative legacy AR rehearsal preserves lifecycle states, references, warnings and backup rollback', () => {
  const sourceDb = makeRepresentativeLegacyBooksDb();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-ar-migration-rehearsal-'));
  const targetPath = path.join(dir, 'receivables-target.db');
  const backupPath = path.join(dir, 'receivables-target.before-migration.db');
  let targetDb = openReceivablesDatabase(targetPath);
  try {
    const preview = migrateLegacyReceivables({ sourceDb, targetDb, ledgerId: 1, dryRun: true });
    assert.equal(preview.dryRun, true);
    assert.equal(preview.migratedCustomers, 2);
    assert.equal(preview.migratedInvoices, 6);
    assert.equal(preview.migratedReceipts, 4);
    assert.equal(preview.migratedCreditMemos, 2);
    assert.equal(preview.sourceArBalanceCents, 14500);
    assert.equal(preview.targetArBalanceCents, 14500);
    assert.equal(preview.unpostedHistoricalInvoices, 2);
    assert.equal(preview.unpostedHistoricalReceipts, 2);
    assert.ok(preview.warnings.some((warning) => warning.includes('Receipt 23: skipped allocation to unmigrated invoice 999')));
    assert.equal(targetDb.prepare('SELECT COUNT(*) AS n FROM ar_customers').get().n, 0);
    assert.equal(targetDb.prepare('SELECT COUNT(*) AS n FROM ar_migration_log').get().n, 0);

    // Back up the empty target before the confirmed rehearsal. The source
    // connection is intentionally retained read-only throughout this process.
    targetDb.close();
    fs.copyFileSync(targetPath, backupPath);
    targetDb = openReceivablesDatabase(targetPath);
    const migrated = migrateLegacyReceivables({ sourceDb, targetDb, ledgerId: 1 });
    assert.equal(migrated.migratedCustomers, 2);
    assert.equal(migrated.migratedInvoices, 6);
    assert.equal(migrated.migratedReceipts, 4);
    assert.equal(migrated.migratedCreditMemos, 2);
    assert.equal(migrated.sourceArBalanceCents, migrated.targetArBalanceCents);

    const invoices = targetDb.prepare("SELECT * FROM ar_invoices WHERE invoice_type = 'INVOICE' ORDER BY legacy_source_id").all();
    const byLegacyId = new Map(invoices.map((row) => [Number(row.legacy_source_id), row]));
    assert.equal(byLegacyId.get(11).balance_cents, 7000);
    assert.equal(byLegacyId.get(11).posting_status, 'POSTED');
    assert.equal(byLegacyId.get(11).journal_entry_id, 55);
    assert.equal(byLegacyId.get(11).created_by, 'legacy.user');
    assert.equal(byLegacyId.get(12).status, 'PAID');
    assert.equal(byLegacyId.get(12).invoice_number, 'INV-OLD-11-12', 'duplicate legacy invoice numbers must be made unique deterministically');
    assert.equal(byLegacyId.get(13).status, 'VOID');
    assert.equal(byLegacyId.get(14).status, 'DRAFT');
    assert.equal(byLegacyId.get(14).posting_status, 'FAILED');
    assert.equal(byLegacyId.get(15).status, 'REJECTED');
    assert.equal(byLegacyId.get(16).balance_cents, 7500);
    assert.equal(byLegacyId.get(16).legacy_ar_account_id, 1200);

    const receipts = targetDb.prepare('SELECT * FROM ar_receipts ORDER BY legacy_source_id').all();
    assert.equal(receipts.length, 4);
    assert.equal(receipts.find((row) => row.legacy_source_id === 21).journal_entry_id, 56);
    assert.equal(receipts.find((row) => row.legacy_source_id === 22).unapplied_cents, 500);
    assert.equal(receipts.find((row) => row.legacy_source_id === 22).status, 'PARTIAL');
    assert.equal(receipts.find((row) => row.legacy_source_id === 23).unapplied_cents, 300);
    assert.equal(receipts.find((row) => row.legacy_source_id === 23).posting_status, 'FAILED');

    const allocations = targetDb.prepare('SELECT * FROM ar_receipt_applications ORDER BY legacy_source_id').all();
    assert.deepEqual(allocations.map((row) => Number(row.legacy_source_id)), [1, 2, 4]);
    const memos = targetDb.prepare("SELECT * FROM ar_invoices WHERE invoice_type = 'CREDIT_MEMO' ORDER BY legacy_source_id").all();
    assert.equal(memos.length, 2);
    assert.equal(memos[0].related_invoice_id, byLegacyId.get(11).id);
    assert.equal(memos[1].related_invoice_id, byLegacyId.get(16).id);
    assert.equal(memos[1].journal_entry_id, 61);
    assert.equal(receipts.find((row) => row.legacy_source_id === 24).journal_entry_id, 62);
    const receivables = createReceivablesService(targetDb);
    const controlBalances = receivables.getControlBalances({
      asOfDate: '2026-12-31', ledgerId: 1, controlAccountCode: '1200',
    });
    assert.equal(controlBalances.balanceCents, 14500,
      'Dated invoice, receipt and credit-memo movements must reproduce the migrated AR balance');
    assert.equal(targetDb.prepare('SELECT COUNT(*) AS n FROM ar_migration_log').get().n, 1);

    // Prove an operator can roll back the disposable target to the captured
    // pre-migration backup, then repeat the migration deterministically.
    targetDb.close();
    fs.copyFileSync(backupPath, targetPath);
    targetDb = openReceivablesDatabase(targetPath);
    assert.equal(targetDb.prepare('SELECT COUNT(*) AS n FROM ar_customers').get().n, 0);
    assert.equal(targetDb.prepare('SELECT COUNT(*) AS n FROM ar_migration_log').get().n, 0);
    targetDb.close();
    targetDb = openReceivablesDatabase(targetPath);
    const repeated = migrateLegacyReceivables({ sourceDb, targetDb, ledgerId: 1 });
    assert.equal(repeated.targetArBalanceCents, 14500);
    assert.equal(targetDb.prepare('SELECT COUNT(*) AS n FROM ar_customers').get().n, 2);
    assert.equal(targetDb.prepare('SELECT COUNT(*) AS n FROM ar_migration_log').get().n, 1);
  } finally {
    try { targetDb.close(); } catch { /* already closed */ }
    sourceDb.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
