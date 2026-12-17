/**
 * One-way, idempotent migration from the legacy Books AR tables into the
 * isolated Receivables subledger. Existing GL journals are never reposted.
 */
import { createReceivablesService, normalizeArDocumentNumber } from './service.js';

const getMap = (db, type, id) => db.prepare('SELECT target_id FROM ar_legacy_migration_map WHERE source_type = ? AND source_id = ?').get(type, Number(id))?.target_id || null;
const saveMap = (db, type, sourceId, targetId) => db.prepare('INSERT OR IGNORE INTO ar_legacy_migration_map (source_type, source_id, target_id) VALUES (?, ?, ?)').run(type, Number(sourceId), Number(targetId));
const dateOnly = (value, fallback) => {
  const s = String(value || fallback || '').slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : '2000-01-01';
};
const methodMap = (value) => ({ bank_transfer: 'EFT', eft: 'EFT', check: 'CHECK', card: 'CARD', cash: 'CASH', other: 'WIRE' })[String(value || '').toLowerCase()] || 'EFT';

function addMovement(db, { bookId, key, type, date, customerId, invoiceId, amountCents, creditSale = false, errorCreditMemo = false }) {
  db.prepare(`
    INSERT OR IGNORE INTO ar_subledger_movements
      (book_id, event_idempotency_key, movement_type, event_date, customer_id, invoice_id, amount_cents, is_credit_sale, is_error_credit_memo)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(String(bookId), String(key), String(type), dateOnly(date), Number(customerId), invoiceId == null ? null : Number(invoiceId),
    Number(amountCents), creditSale ? 1 : 0, errorCreditMemo ? 1 : 0);
}

export function migrateLegacyReceivables({ legacyReceivables, legacyPayables, targetDb, ledgerId, actor = 'legacy-migration' } = {}) {
  if (!legacyReceivables || !legacyPayables || !targetDb || ledgerId == null) throw new Error('legacyReceivables, legacyPayables, targetDb and ledgerId are required.');
  const bookId = String(ledgerId);
  const service = createReceivablesService(targetDb);
  const counts = { customers: 0, invoices: 0, receipts: 0, applications: 0, creditMemos: 0, skipped: 0 };

  // Customer master first so every transactional row has a valid customer.
  const contacts = legacyPayables.listContacts(ledgerId, { type: 'customer', includeArchived: true });
  for (const old of contacts) {
    if (getMap(targetDb, 'customer', old.id)) { counts.skipped += 1; continue; }
    let customer = targetDb.prepare('SELECT * FROM ar_customers WHERE book_id = ? AND external_party_id = ?').get(bookId, String(old.id));
    if (!customer) {
      customer = service.createCustomer({
        bookId, externalPartyId: String(old.id), customerCode: `LEGACY-CUS-${old.id}`,
        legalName: old.name, taxIdRef: old.taxId || '',
        billingAddress: { legacyAddress: old.address || '' },
        paymentTermsDays: Number(old.paymentTermsDays || 30),
      }, { username: actor });
      counts.customers += 1;
    }
    if (old.isActive === false || Number(old.isActive) === 0) targetDb.prepare("UPDATE ar_customers SET status = 'INACTIVE' WHERE id = ?").run(Number(customer.id));
    saveMap(targetDb, 'customer', old.id, customer.id);
  }
  const customerTarget = (id) => getMap(targetDb, 'customer', id);
  const invoiceTarget = (id) => getMap(targetDb, 'invoice', id);

  // Existing invoice journals remain authoritative. Only the subledger state is copied.
  for (const old of legacyReceivables.listInvoices(ledgerId)) {
    if (getMap(targetDb, 'invoice', old.id)) { counts.skipped += 1; continue; }
    const customerId = customerTarget(old.customerId);
    if (!customerId) throw new Error(`Invoice ${old.id} references unmigrated customer ${old.customerId}.`);
    const lines = (old.lines || []).map((line) => ({
      description: line.description || old.description || 'Migrated invoice line',
      quantityMilli: 1000, unitPriceCents: Number(line.amountCents), taxCents: 0,
      revenueAccountId: line.accountId == null ? undefined : Number(line.accountId),
    })).filter((line) => Number.isSafeInteger(line.unitPriceCents) && line.unitPriceCents > 0);
    const oldTotal = Number(old.totalCents);
    const lineTotal = lines.reduce((sum, line) => sum + line.unitPriceCents, 0);
    if (!lines.length || lineTotal !== oldTotal) {
      lines.length = 0;
      lines.push({ description: old.description || 'Migrated invoice total', quantityMilli: 1000, unitPriceCents: oldTotal, taxCents: 0 });
    }
    const created = service.createInvoice({
      bookId, customerId, invoiceNumber: String(old.invoiceNumber || `LEGACY-INV-${old.id}`),
      issueDate: dateOnly(old.invoiceDate, old.createdAt), dueDate: dateOnly(old.dueDate, old.invoiceDate), lines,
    }, { username: actor });
    const balance = Math.max(0, Number(old.balanceDueCents ?? (Number(old.totalCents) - Number(old.paidCents || 0) - Number(old.creditedCents || 0))));
    const legacyStatus = String(old.status || '').toLowerCase();
    const status = legacyStatus === 'void' ? 'VOID' : balance === 0 ? 'PAID' : (Number(old.paidCents || 0) || Number(old.creditedCents || 0) ? 'PARTIALLY_PAID' : 'ISSUED');
    targetDb.prepare('UPDATE ar_invoices SET status = ?, balance_cents = ?, gl_event_id = ?, issued_at = ?, created_by = ? WHERE id = ?')
      .run(status, status === 'VOID' ? 0 : balance, old.journalEntryId || null, dateOnly(old.invoiceDate, old.createdAt), String(old.createdByUsername || actor), Number(created.id));
    saveMap(targetDb, 'invoice', old.id, created.id);
    addMovement(targetDb, { bookId, key: `legacy:invoice:${old.id}`, type: 'AR_INVOICE_POSTED', date: old.invoiceDate || old.createdAt, customerId, invoiceId: created.id, amountCents: Number(old.totalCents), creditSale: true });
    counts.invoices += 1;
  }

  // Receipts retain their old GL journal references; only valid invoice allocations are imported.
  for (const old of legacyReceivables.listInvoicePayments(ledgerId)) {
    if (getMap(targetDb, 'receipt', old.id)) { counts.skipped += 1; continue; }
    const customerId = customerTarget(old.customerId);
    if (!customerId) throw new Error(`Payment ${old.id} references unmigrated customer ${old.customerId}.`);
    const allocations = (old.allocations || []).map((a) => ({ invoiceId: invoiceTarget(a.invoiceId), amount: Number(a.amountCents) }))
      .filter((a) => a.invoiceId && Number.isSafeInteger(a.amount) && a.amount > 0);
    const allocated = allocations.reduce((sum, a) => sum + a.amount, 0);
    const total = Number(old.totalCents);
    if (!Number.isSafeInteger(total) || total <= 0 || allocated > total) throw new Error(`Payment ${old.id} has invalid allocation totals.`);
    const info = targetDb.prepare(`
      INSERT INTO ar_receipts (book_id, customer_id, receipt_number, receipt_date, method, reference, total_cents, unapplied_cents, status, gl_event_id)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(bookId, customerId, `LEGACY-PMT-${old.id}`, dateOnly(old.paymentDate, old.createdAt), methodMap(old.paymentMethod),
      String(old.referenceNumber || ''), total, total - allocated, allocated === 0 ? 'UNAPPLIED' : allocated === total ? 'APPLIED' : 'PARTIALLY_APPLIED', old.journalEntryId || null);
    const receiptId = Number(info.lastInsertRowid);
    saveMap(targetDb, 'receipt', old.id, receiptId);
    allocations.forEach((allocation, index) => {
      const key = `legacy:payment:${old.id}:allocation:${index}`;
      targetDb.prepare(`
        INSERT INTO ar_receipt_applications (receipt_id, invoice_id, applied_cents, discount_taken_cents, write_off_cents, posting_status, idempotency_key, applied_by)
        VALUES (?, ?, ?, 0, 0, 'POSTED', ?, ?)
      `).run(receiptId, Number(allocation.invoiceId), allocation.amount, key, String(actor));
      const targetInvoice = targetDb.prepare('SELECT customer_id FROM ar_invoices WHERE id = ?').get(Number(allocation.invoiceId));
      addMovement(targetDb, { bookId, key, type: 'AR_CASH_APPLIED', date: old.paymentDate || old.createdAt, customerId: targetInvoice.customer_id, invoiceId: allocation.invoiceId, amountCents: -allocation.amount });
      counts.applications += 1;
    });
    counts.receipts += 1;
  }

  // Linked credits are already reflected in the invoice's imported balance.
  // Unlinked legacy credits remain negative AR balances until allocated.
  for (const old of legacyReceivables.listCreditMemos(ledgerId)) {
    if (getMap(targetDb, 'credit_memo', old.id)) { counts.skipped += 1; continue; }
    const customerId = customerTarget(old.customerId);
    if (!customerId) throw new Error(`Credit memo ${old.id} references an unmigrated customer.`);
    const relatedInvoiceId = old.invoiceId ? invoiceTarget(old.invoiceId) : null;
    const rawMemoNumber = String(old.memoNumber || `LEGACY-CM-${old.id}`);
    const number = /^(CM|CREDIT)[-#]/i.test(rawMemoNumber) ? rawMemoNumber : `CM-${rawMemoNumber}`;
    const amount = Number(old.amountCents);
    const linked = Boolean(relatedInvoiceId);
    const relatedType = relatedInvoiceId ? targetDb.prepare('SELECT receivable_type FROM ar_invoices WHERE id = ?').get(Number(relatedInvoiceId))?.receivable_type : 'TRADE';
    const info = targetDb.prepare(`
      INSERT INTO ar_invoices (
        book_id, customer_id, invoice_number, invoice_number_normalized, invoice_type, receivable_type, related_invoice_id,
        issue_date, due_date, currency, subtotal_cents, tax_cents, total_cents, balance_cents,
        status, reason_code, is_error_credit_memo, gl_event_id, created_by
      ) VALUES (?, ?, ?, ?, 'CREDIT_MEMO', ?, ?, ?, ?, 'AUD', ?, 0, ?, ?, ?, 'OTHER', 1, ?, ?)
    `).run(bookId, customerId, number, normalizeArDocumentNumber(number), relatedType || 'TRADE', relatedInvoiceId,
      dateOnly(old.memoDate, old.createdAt), dateOnly(old.memoDate, old.createdAt), amount, amount,
      linked ? 0 : amount, linked ? 'PAID' : 'ISSUED', old.journalEntryId || null, String(old.createdByUsername || actor));
    const targetId = Number(info.lastInsertRowid);
    saveMap(targetDb, 'credit_memo', old.id, targetId);
    addMovement(targetDb, { bookId, key: `legacy:credit-memo:${old.id}`, type: 'AR_CREDIT_MEMO_POSTED', date: old.memoDate || old.createdAt, customerId, invoiceId: targetId, amountCents: -amount, errorCreditMemo: true });
    counts.creditMemos += 1;
  }

  return { ledgerId: Number(ledgerId), migrated: counts, idempotent: true, journalsReposted: 0 };
}
