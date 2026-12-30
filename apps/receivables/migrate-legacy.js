/**
 * One-way, idempotent migration from the legacy in-core Books AR tables
 * into the tenant-isolated Entry.Receivables database.
 *
 * The source Books database is read-only. Existing journal_entry_id references
 * are preserved; historical rows are not re-posted.
 */
import { withTransaction } from '../../packages/shared-runtime/index.js';
import { createReceivablesService, normalizeCustomerName } from './service.js';

class DryRunRollback extends Error {
  constructor(result) { super('Dry run rollback'); this.result = result; }
}

function hasTable(db, name) {
  return db.prepare("SELECT 1 AS found FROM sqlite_master WHERE type = 'table' AND name = ?").get(name);
}

function legacyInvoiceNumber(value, id, used) {
  const base = String(value || '').trim().toUpperCase() || `LEGACY-INV-${id}`;
  let result = base;
  if (used.has(result)) result = `${base}-${id}`;
  used.add(result);
  return result;
}

function mapPaymentMethod(value) {
  const method = String(value || '').trim().toLowerCase();
  if (['ach', 'eft', 'bank_transfer', 'bank transfer', 'direct_debit'].includes(method)) return 'EFT';
  if (['check', 'cheque'].includes(method)) return 'CHECK';
  if (['card', 'credit_card', 'debit_card'].includes(method)) return 'CARD';
  if (method === 'cash') return 'CASH';
  if (method === 'wire') return 'WIRE';
  return 'OTHER';
}

export function migrateLegacyReceivables({
  sourceDb, targetDb, ledgerId = 1, targetLedgerId = ledgerId, dryRun = false,
} = {}) {
  if (!sourceDb || !targetDb || sourceDb === targetDb) throw new Error('Distinct sourceDb and targetDb connections are required.');
  const sourceLedgerId = Number(ledgerId);
  const targetLedger = Number(targetLedgerId);
  if (!Number.isSafeInteger(sourceLedgerId) || sourceLedgerId <= 0 ||
      !Number.isSafeInteger(targetLedger) || targetLedger <= 0) throw new Error('Valid source and target ledger IDs are required.');
  for (const table of ['contacts', 'invoices', 'invoice_lines', 'invoice_payments', 'invoice_payment_allocations', 'credit_memos', 'accounts']) {
    if (!hasTable(sourceDb, table)) throw new Error(`Legacy source table "${table}" is missing.`);
  }

  const migrationKey = `legacy-receivables-v1:${sourceLedgerId}`;
  const existing = targetDb.prepare('SELECT * FROM ar_migration_log WHERE migration_key = ?').get(migrationKey);
  if (existing) return { alreadyMigrated: true, migration: existing, dryRun: Boolean(dryRun) };

  const targetCounts = {
    customers: Number(targetDb.prepare('SELECT COUNT(*) AS n FROM ar_customers WHERE ledger_id = ?').get(targetLedger).n),
    invoices: Number(targetDb.prepare('SELECT COUNT(*) AS n FROM ar_invoices WHERE ledger_id = ?').get(targetLedger).n),
    receipts: Number(targetDb.prepare('SELECT COUNT(*) AS n FROM ar_receipts WHERE ledger_id = ?').get(targetLedger).n),
  };
  if (targetCounts.customers || targetCounts.invoices || targetCounts.receipts) {
    throw new Error('Target Receivables database is not empty and has no matching migration marker; refusing to mix legacy and newly-created records.');
  }

  const contacts = sourceDb.prepare(`
    SELECT id, name, email, phone, payment_terms_days, tax_id, address, notes, is_active
    FROM contacts WHERE ledger_id = ? AND contact_type IN ('customer', 'both')
    ORDER BY id
  `).all(sourceLedgerId);
  const invoices = sourceDb.prepare('SELECT * FROM invoices WHERE ledger_id = ? ORDER BY id').all(sourceLedgerId);
  const payments = sourceDb.prepare('SELECT * FROM invoice_payments WHERE ledger_id = ? ORDER BY id').all(sourceLedgerId);
  const creditMemos = sourceDb.prepare('SELECT * FROM credit_memos WHERE ledger_id = ? ORDER BY id').all(sourceLedgerId);

  // Legacy paid_cents / credited_cents are mutable caches. Only posted
  // receipt allocations and posted credit memos reduce the Books AR balance.
  const postedPaidByInvoice = new Map();
  for (const payment of payments.filter((row) => row.journal_entry_id)) {
    const allocations = sourceDb.prepare(`
      SELECT invoice_id AS invoiceId, SUM(amount_cents) AS amountCents
      FROM invoice_payment_allocations WHERE payment_id = ? GROUP BY invoice_id
    `).all(Number(payment.id));
    for (const allocation of allocations) {
      const id = Number(allocation.invoiceId);
      postedPaidByInvoice.set(id, (postedPaidByInvoice.get(id) || 0) + Number(allocation.amountCents || 0));
    }
  }
  const postedCreditedByInvoice = new Map();
  for (const memo of creditMemos.filter((row) => row.journal_entry_id && row.invoice_id)) {
    const id = Number(memo.invoice_id);
    postedCreditedByInvoice.set(id, (postedCreditedByInvoice.get(id) || 0) + Number(memo.amount_cents || 0));
  }
  const isPostedArInvoice = (row) => Boolean(row.journal_entry_id) &&
    ['open', 'partial', 'unpaid', 'overdue', 'paid'].includes(String(row.status || '').toLowerCase());
  const sourceBalance = invoices.filter(isPostedArInvoice).reduce((sum, row) => {
    const paid = postedPaidByInvoice.get(Number(row.id)) || 0;
    const credited = postedCreditedByInvoice.get(Number(row.id)) || 0;
    return sum + Math.max(0, Number(row.total_cents) - paid - credited);
  }, 0);

  const result = {
    alreadyMigrated: false, dryRun: Boolean(dryRun), migrationKey,
    migratedCustomers: 0, migratedInvoices: 0, migratedReceipts: 0, migratedCreditMemos: 0,
    sourceArBalanceCents: sourceBalance, targetArBalanceCents: 0,
    unpostedHistoricalInvoices: 0, unpostedHistoricalReceipts: 0,
    warnings: [],
  };

  const execute = () => {
    const customerMap = new Map();
    for (const contact of contacts) {
      const code = `LEGACY-CUST-${contact.id}`;
      const normalized = normalizeCustomerName(contact.name) || `LEGACY CUSTOMER ${contact.id}`;
      const info = targetDb.prepare(`
        INSERT INTO ar_customers (
          ledger_id, customer_code, legal_name, normalized_name, external_party_id,
          tax_id_ref, billing_address_json, shipping_address_json, payment_terms_days, status
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        targetLedger, code, String(contact.name || `Legacy Customer ${contact.id}`),
        normalized, String(contact.id), String(contact.tax_id || ''),
        JSON.stringify({ text: String(contact.address || '') }), '{}',
        Math.max(0, Math.min(3650, Number(contact.payment_terms_days || 30))),
        Number(contact.is_active) === 0 ? 'INACTIVE' : 'ACTIVE'
      );
      customerMap.set(Number(contact.id), Number(info.lastInsertRowid));
      result.migratedCustomers += 1;
    }

    const invoiceMap = new Map();
    const usedNumbers = new Set();
    const insertInvoice = targetDb.prepare(`
      INSERT INTO ar_invoices (
        ledger_id, customer_id, invoice_number, invoice_type, issue_date, due_date,
        subtotal_cents, tax_cents, total_cents, balance_cents, status, posting_status,
        po_number, description, legacy_source_id, legacy_ar_account_id,
        legacy_returns_account_id, journal_entry_id, created_by, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, '', ?, ?, ?, ?, ?, ?, ?)
    `);
    const insertLine = targetDb.prepare(`
      INSERT INTO ar_invoice_lines (
        invoice_id, line_number, sku, description, quantity_milli,
        unit_price_cents, line_total_cents, tax_code, revenue_account_code,
        legacy_account_id, legacy_department_id
      ) VALUES (?, ?, '', ?, 1000, ?, ?, '', ?, ?, ?)
    `);

    for (const invoice of invoices) {
      const customerId = customerMap.get(Number(invoice.customer_id));
      if (!customerId) throw new Error(`Legacy invoice ${invoice.id} references a customer that was not migrated.`);
      const number = legacyInvoiceNumber(invoice.invoice_number, invoice.id, usedNumbers);
      const total = Number(invoice.total_cents);
      const oldStatus = String(invoice.status || 'open').toLowerCase();
      const postedPaid = postedPaidByInvoice.get(Number(invoice.id)) || 0;
      const postedCredited = postedCreditedByInvoice.get(Number(invoice.id)) || 0;
      const balance = ['void', 'cancelled', 'draft', 'rejected'].includes(oldStatus)
        ? 0
        : Math.max(0, total - postedPaid - postedCredited);
      if (Number(invoice.paid_cents || 0) !== postedPaid) {
        result.warnings.push(`Invoice ${number}: cached paid amount ${Number(invoice.paid_cents || 0)} cents differs from posted receipt allocations ${postedPaid} cents; migration balance uses posted allocations only.`);
      }
      if (Number(invoice.credited_cents || 0) !== postedCredited) {
        result.warnings.push(`Invoice ${number}: cached credited amount ${Number(invoice.credited_cents || 0)} cents differs from posted credit memos ${postedCredited} cents; migration balance uses posted credit memos only.`);
      }
      const status = ['void', 'cancelled'].includes(oldStatus) ? 'VOID'
        : oldStatus === 'draft' ? 'DRAFT' : oldStatus === 'rejected' ? 'REJECTED'
        : balance === 0 ? 'PAID'
        : (postedPaid + postedCredited > 0 ? 'PARTIAL' : 'OPEN');
      const postingStatus = invoice.journal_entry_id ? 'POSTED' : 'FAILED';
      if (!invoice.journal_entry_id) result.unpostedHistoricalInvoices += 1;
      const issueDate = invoice.invoice_date;
      const info = insertInvoice.run(
        targetLedger, customerId, number, 'INVOICE', issueDate, invoice.due_date,
        total, total, balance, status, postingStatus, String(invoice.description || ''),
        Number(invoice.id),
        invoice.ar_account_id == null ? null : Number(invoice.ar_account_id),
        invoice.returns_account_id == null ? null : Number(invoice.returns_account_id),
        invoice.journal_entry_id || null, String(invoice.created_by_username || ''),
        invoice.created_at || new Date().toISOString()
      );
      const newId = Number(info.lastInsertRowid);
      invoiceMap.set(Number(invoice.id), newId);
      const lines = sourceDb.prepare('SELECT account_id, department_id, description, amount_cents FROM invoice_lines WHERE invoice_id = ? ORDER BY id').all(Number(invoice.id));
      let lineSum = 0;
      let lineNumber = 0;
      for (const line of lines) {
        const amount = Number(line.amount_cents);
        if (!Number.isSafeInteger(amount) || amount <= 0) continue;
        const account = sourceDb.prepare('SELECT code FROM accounts WHERE id = ?').get(Number(line.account_id));
        insertLine.run(newId, ++lineNumber, String(line.description || 'Legacy invoice line'),
          amount, amount, String(account?.code || ''), Number(line.account_id), line.department_id === null || line.department_id === undefined ? null : Number(line.department_id));
        lineSum += amount;
      }
      if (lineSum < total) {
        const remainder = total - lineSum;
        insertLine.run(newId, ++lineNumber, 'Legacy invoice unitemized balance', remainder, remainder, '', null, null);
        result.warnings.push(`Invoice ${number}: source line totals were below invoice total; added an unitemized migration line.`);
      } else if (lineSum > total) {
        result.warnings.push(`Invoice ${number}: source line totals exceed invoice total; source lines were preserved without adjustment.`);
      }
      result.migratedInvoices += 1;
    }

    const paymentMap = new Map();
    for (const payment of payments) {
      const customerId = customerMap.get(Number(payment.customer_id));
      if (!customerId) throw new Error(`Legacy receipt ${payment.id} references a customer that was not migrated.`);
      const allocations = sourceDb.prepare('SELECT id, invoice_id, amount_cents FROM invoice_payment_allocations WHERE payment_id = ? ORDER BY id').all(Number(payment.id));
      const validAllocations = allocations.filter((row) => invoiceMap.has(Number(row.invoice_id)));
      const allocated = validAllocations.reduce((sum, row) => sum + Number(row.amount_cents), 0);
      for (const skipped of allocations.filter((row) => !invoiceMap.has(Number(row.invoice_id)))) {
        result.warnings.push(`Receipt ${payment.id}: skipped allocation to unmigrated invoice ${skipped.invoice_id}; amount remains unapplied cash.`);
      }
      const total = Number(payment.total_cents);
      if (allocated > total) throw new Error(`Legacy receipt ${payment.id} has allocations greater than its total.`);
      const unapplied = total - allocated;
      const postingStatus = payment.journal_entry_id ? 'POSTED' : 'FAILED';
      if (!payment.journal_entry_id) result.unpostedHistoricalReceipts += 1;
      const info = targetDb.prepare(`
        INSERT INTO ar_receipts (
          ledger_id, customer_id, receipt_date, method, reference, total_cents,
          unapplied_cents, status, posting_status, journal_entry_id,
          notes, legacy_source_id, legacy_deposit_account_id
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        targetLedger, customerId, payment.payment_date, mapPaymentMethod(payment.payment_method),
        String(payment.reference_number || ''), total, unapplied,
        unapplied === 0 ? 'APPLIED' : allocated > 0 ? 'PARTIAL' : 'UNAPPLIED',
        postingStatus, payment.journal_entry_id || null, String(payment.notes || ''),
        Number(payment.id), payment.deposit_account_id === null ? null : Number(payment.deposit_account_id)
      );
      const newReceiptId = Number(info.lastInsertRowid);
      paymentMap.set(Number(payment.id), newReceiptId);
      for (const allocation of validAllocations) {
        const invoiceId = invoiceMap.get(Number(allocation.invoice_id));
        targetDb.prepare(`
          INSERT INTO ar_receipt_applications (
            receipt_id, invoice_id, applied_cents, posting_status, journal_entry_id, posted_at, legacy_source_id
          ) VALUES (?, ?, ?, ?, ?, ?, ?)
        `).run(newReceiptId, invoiceId, Number(allocation.amount_cents),
          postingStatus, payment.journal_entry_id || null, payment.payment_date || payment.created_at || null, Number(allocation.id));
      }
      result.migratedReceipts += 1;
    }

    for (const memo of creditMemos) {
      const customerId = customerMap.get(Number(memo.customer_id));
      if (!customerId) throw new Error(`Legacy credit memo ${memo.id} references a customer that was not migrated.`);
      const relatedInvoiceId = memo.invoice_id ? invoiceMap.get(Number(memo.invoice_id)) || null : null;
      const number = legacyInvoiceNumber(memo.memo_number || `LEGACY-CM-${memo.id}`, memo.id, usedNumbers);
      const amount = Number(memo.amount_cents);
      const info = insertInvoice.run(
        targetLedger, customerId, number, 'CREDIT_MEMO', memo.memo_date, memo.memo_date,
        amount, amount, 0, 'PAID', memo.journal_entry_id ? 'POSTED' : 'FAILED',
        String(memo.reason || ''), Number(memo.id), memo.ar_account_id === null ? null : Number(memo.ar_account_id),
        memo.returns_account_id === null ? null : Number(memo.returns_account_id), memo.journal_entry_id || null,
        String(memo.created_by_username || ''), memo.created_at || new Date().toISOString()
      );
      const memoId = Number(info.lastInsertRowid);
      targetDb.prepare('UPDATE ar_invoices SET related_invoice_id = ? WHERE id = ?').run(relatedInvoiceId, memoId);
      insertLine.run(memoId, 1, String(memo.reason || 'Legacy credit memo'), amount, amount, '', memo.returns_account_id === null || memo.returns_account_id === undefined ? null : Number(memo.returns_account_id), null);
      result.migratedCreditMemos += 1;
    }

    result.targetArBalanceCents = Number(targetDb.prepare(`
      SELECT COALESCE(SUM(balance_cents), 0) AS total
      FROM ar_invoices WHERE ledger_id = ? AND invoice_type = 'INVOICE'
        AND posting_status = 'POSTED' AND status NOT IN ('VOID', 'REJECTED', 'DRAFT')
    `).get(targetLedger).total || 0);
    if (result.targetArBalanceCents !== result.sourceArBalanceCents) {
      throw new Error(`AR balance parity failed: source ${result.sourceArBalanceCents} cents vs target ${result.targetArBalanceCents} cents.`);
    }
    // The cached balance check above is necessary but not sufficient: Books
    // reconciliation reconstructs AR from posted, dated invoice, receipt,
    // credit-memo and write-off movements. Refuse to declare migration parity
    // when the legacy source lacks settlement movements for its paid balances.
    const movementBalance = createReceivablesService(targetDb).getControlBalances({
      asOfDate: '9999-12-31',
      ledgerId: targetLedger,
      controlAccountCode: 'MIGRATION_VALIDATION',
    }).balanceCents;
    if (movementBalance !== result.sourceArBalanceCents) {
      throw new Error(
        `AR movement parity failed: source ${result.sourceArBalanceCents} cents vs reconstructed target ${movementBalance} cents. Check legacy payment allocations, credit memos and posting references before retrying migration.`
      );
    }

    targetDb.prepare(`
      INSERT INTO ar_migration_log (
        migration_key, source_ledger_id, migrated_customers, migrated_invoices,
        migrated_receipts, migrated_credit_memos, source_ar_balance_cents,
        target_ar_balance_cents, status
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'COMPLETED')
    `).run(
      migrationKey, sourceLedgerId, result.migratedCustomers, result.migratedInvoices,
      result.migratedReceipts, result.migratedCreditMemos,
      result.sourceArBalanceCents, result.targetArBalanceCents
    );
    return result;
  };

  if (!dryRun) return withTransaction(targetDb, execute);
  try {
    return withTransaction(targetDb, () => {
      const preview = execute();
      throw new DryRunRollback(preview);
    });
  } catch (err) {
    if (err instanceof DryRunRollback) return { ...err.result, dryRun: true };
    throw err;
  }
}
