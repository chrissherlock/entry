import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { openReceivablesDatabase } from '../apps/receivables/db.js';
import { migrateLegacyReceivables } from '../apps/receivables/migrate-legacy.js';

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
    INSERT INTO invoice_lines VALUES (1, 11, 9, 'Legacy services', 10000, NULL);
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
    assert.equal(allocation.legacy_source_id, 1);

    const rerun = migrateLegacyReceivables({ sourceDb, targetDb, ledgerId: 1 });
    assert.equal(rerun.alreadyMigrated, true);
  } finally {
    sourceDb.close();
    targetDb.close();
  }
});
