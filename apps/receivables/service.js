/**
 * Entry.Receivables operational service.
 *
 * Receivables owns customer, invoice and collection subledger facts. It never
 * writes Books journal rows; financial consequences leave through the shared
 * transactional outbox and are derived by Entry.Books posting rules.
 */
import crypto from 'node:crypto';
import { dispatchSharedOutbox } from '../../packages/shared-outbox/index.js';
import { withTransaction, utcNowIso } from '../../src/models/ledger/db.js';

export const AR_DISPUTE_REASON_CODES = Object.freeze(['PRICE_VAR', 'QTY_SHORT', 'DAMAGED', 'UNEARNED_DISC', 'PROMO_ALLOW', 'TAX_VAR', 'MISSING_POD', 'OTHER']);

export class ReceivablesError extends Error {
  constructor(message, status = 400, code = 'RECEIVABLES_ERROR', details = null) {
    super(message);
    this.name = 'ReceivablesError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export function normalizeCustomerName(value) {
  return String(value || '').normalize('NFKC').trim().replace(/\s+/g, ' ').toLocaleUpperCase('en-AU');
}

export function normalizeArDocumentNumber(value) {
  const result = String(value || '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (!result) throw new ReceivablesError('A document number is required.', 400, 'DOCUMENT_NUMBER_REQUIRED');
  return result;
}

function validDate(value, field) {
  const raw = String(value || '').slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(raw) || Number.isNaN(Date.parse(`${raw}T00:00:00Z`)) || new Date(`${raw}T00:00:00Z`).toISOString().slice(0, 10) !== raw) {
    throw new ReceivablesError(`${field} must be a valid YYYY-MM-DD date.`, 400, 'INVALID_DATE');
  }
  return raw;
}

function addDays(date, days) {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + Number(days));
  return d.toISOString().slice(0, 10);
}

function addBusinessDays(date, days) {
  const d = new Date(`${date}T00:00:00Z`);
  let remaining = Number(days);
  while (remaining > 0) {
    d.setUTCDate(d.getUTCDate() + 1);
    const weekday = d.getUTCDay();
    if (weekday !== 0 && weekday !== 6) remaining -= 1;
  }
  return d.toISOString().slice(0, 10);
}

function cents(value, field, { allowZero = true } = {}) {
  const n = Number(value);
  if (!Number.isSafeInteger(n) || n < (allowZero ? 0 : 1)) {
    throw new ReceivablesError(`${field} must be a safe integer number of cents.`, 400, 'INVALID_MONEY');
  }
  return n;
}

export function createReceivablesService(db) {
  function getCustomer(customerId, bookId = 'default') {
    const row = db.prepare('SELECT * FROM ar_customers WHERE id = ? AND book_id = ?').get(Number(customerId), String(bookId));
    if (!row) throw new ReceivablesError('Customer was not found in this ledger.', 404, 'CUSTOMER_NOT_FOUND');
    return row;
  }

  function createCustomer(input = {}) {
    const bookId = String(input.bookId || 'default');
    const legalName = String(input.legalName || '').trim();
    if (legalName.length < 2) throw new ReceivablesError('Customer legalName is required.', 400, 'CUSTOMER_NAME_REQUIRED');
    const customerCode = String(input.customerCode || `CUS-${crypto.randomBytes(4).toString('hex').toUpperCase()}`).trim();
    const parentId = input.parentCustomerId == null || input.parentCustomerId === '' ? null : Number(input.parentCustomerId);
    if (parentId !== null) {
      if (!Number.isSafeInteger(parentId) || parentId <= 0) throw new ReceivablesError('parentCustomerId is invalid.', 400, 'INVALID_PARENT_CUSTOMER');
      getCustomer(parentId, bookId);
    }
    const terms = Number(input.paymentTermsDays ?? 30);
    const discountBps = Number(input.discountBps ?? 0);
    const discountDays = Number(input.discountDays ?? 0);
    const limit = cents(input.creditLimitCents ?? 0, 'creditLimitCents');
    if (!Number.isInteger(terms) || terms < 0 || terms > 3650 || !Number.isInteger(discountBps) || discountBps < 0 || discountBps >= 10000 || !Number.isInteger(discountDays) || discountDays < 0 || discountDays > terms) {
      throw new ReceivablesError('Payment terms or discount terms are invalid.', 400, 'INVALID_PAYMENT_TERMS');
    }
    const reviewDate = input.creditReviewDueDate ? validDate(input.creditReviewDueDate, 'creditReviewDueDate') : null;
    const riskClass = String(input.riskClass || 'STANDARD').toUpperCase();
    const segment = String(input.segment || 'B').toUpperCase();
    const creditScore = input.creditScore == null ? null : Number(input.creditScore);
    if (!['LOW', 'STANDARD', 'ELEVATED', 'HIGH', 'RESTRICTED'].includes(riskClass)) throw new ReceivablesError('Invalid customer risk class.', 400, 'INVALID_RISK_CLASS');
    if (!['A', 'B', 'C', 'D'].includes(segment)) throw new ReceivablesError('Invalid customer portfolio segment.', 400, 'INVALID_CUSTOMER_SEGMENT');
    if (creditScore !== null && (!Number.isInteger(creditScore) || creditScore < 0 || creditScore > 1000)) throw new ReceivablesError('Credit score must be an integer between 0 and 1000.', 400, 'INVALID_CREDIT_SCORE');
    const info = db.prepare(`
      INSERT INTO ar_customers (
        book_id, external_party_id, parent_customer_id, customer_code, legal_name,
        normalized_name, tax_id_ref, billing_address_json, shipping_address_json,
        payment_terms_days, requires_po_number, discount_bps, discount_days, credit_limit_cents,
        credit_review_due_date, risk_class, credit_score, segment, currency
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      bookId, String(input.externalPartyId || ''), parentId, customerCode, legalName,
      normalizeCustomerName(legalName), String(input.taxIdRef || ''),
      JSON.stringify(input.billingAddress || {}), JSON.stringify(input.shippingAddress || {}),
      terms, input.requiresPoNumber ? 1 : 0, discountBps, discountDays, limit, reviewDate,
      riskClass, creditScore, segment, String(input.currency || 'AUD').toUpperCase()
    );
    return db.prepare('SELECT * FROM ar_customers WHERE id = ?').get(Number(info.lastInsertRowid));
  }

  function listCustomers({ bookId = 'default', limit = 100 } = {}) {
    return db.prepare('SELECT * FROM ar_customers WHERE book_id = ? ORDER BY legal_name LIMIT ?')
      .all(String(bookId), Math.min(500, Math.max(1, Number(limit) || 100)));
  }

  function setCreditHold({ customerId, bookId = 'default', held, reason, actorId } = {}) {
    const customer = getCustomer(customerId, bookId);
    if (typeof held !== 'boolean') throw new ReceivablesError('held must be a boolean.', 400, 'INVALID_HOLD_STATE');
    const cleanReason = String(reason || '').trim();
    if (held && cleanReason.length < 5) throw new ReceivablesError('A documented reason is required to place a credit hold.', 400, 'HOLD_REASON_REQUIRED');
    withTransaction(db, () => {
      db.prepare(`UPDATE ar_customers SET credit_hold_flag = ?, hold_reason = ?, status = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now') WHERE id = ? AND book_id = ?`)
        .run(held ? 1 : 0, held ? cleanReason : '', held ? 'ON_HOLD' : 'ACTIVE', Number(customerId), String(bookId));
      db.prepare(`
        INSERT INTO ar_customer_credit_events (customer_id, event_type, previous_value_json, new_value_json, reason, actor_id)
        VALUES (?, ?, ?, ?, ?, ?)
      `).run(Number(customerId), held ? 'CREDIT_HOLD_PLACED' : 'CREDIT_HOLD_RELEASED',
        JSON.stringify({ creditHoldFlag: Number(customer.credit_hold_flag), status: customer.status }),
        JSON.stringify({ creditHoldFlag: held ? 1 : 0, status: held ? 'ON_HOLD' : 'ACTIVE' }),
        cleanReason || 'Credit hold released', String(actorId || ''));
    });
    return { ...customer, credit_hold_flag: held ? 1 : 0, hold_reason: held ? cleanReason : '', status: held ? 'ON_HOLD' : 'ACTIVE', updated_by: String(actorId || '') };
  }

  function getGroupCustomerIds(customerId, bookId) {
    return db.prepare(`
      WITH RECURSIVE group_tree(id) AS (
        SELECT id FROM ar_customers WHERE id = ? AND book_id = ?
        UNION ALL
        SELECT c.id FROM ar_customers c JOIN group_tree p ON c.parent_customer_id = p.id WHERE c.book_id = ?
      ) SELECT id FROM group_tree
    `).all(Number(customerId), String(bookId), String(bookId)).map((r) => Number(r.id));
  }

  function getCreditExposure(customerId, bookId = 'default', asOfDate = utcNowIso().slice(0, 10)) {
    const ids = getGroupCustomerIds(customerId, bookId);
    if (!ids.length) return { exposureCents: 0, overdueCents: 0, customerIds: [] };
    const placeholders = ids.map(() => '?').join(',');
    const row = db.prepare(`
      SELECT
        MAX(0, COALESCE(SUM(CASE WHEN status IN ('PENDING_POSTING','ISSUED','PARTIALLY_PAID') AND is_disputed = 0 THEN CASE WHEN invoice_type = 'CREDIT_MEMO' THEN -balance_cents ELSE balance_cents END ELSE 0 END), 0)) AS exposure,
        COALESCE(SUM(CASE WHEN status IN ('ISSUED','PARTIALLY_PAID') AND invoice_type != 'CREDIT_MEMO' AND is_disputed = 0 AND due_date < ? AND julianday(?) - julianday(due_date) >= 15 THEN balance_cents ELSE 0 END), 0) AS overdue
      FROM ar_invoices WHERE book_id = ? AND customer_id IN (${placeholders})
    `).get(asOfDate, asOfDate, String(bookId), ...ids);
    return { exposureCents: Number(row.exposure || 0), overdueCents: Number(row.overdue || 0), customerIds: ids };
  }

  function createInvoice(input = {}, actor = null) {
    const bookId = String(input.bookId || 'default');
    const customer = getCustomer(input.customerId, bookId);
    if (!Array.isArray(input.lines) || input.lines.length === 0) throw new ReceivablesError('At least one invoice line is required.', 400, 'INVOICE_LINES_REQUIRED');
    const invoiceType = String(input.invoiceType || 'INVOICE').toUpperCase();
    if (!['INVOICE', 'CREDIT_MEMO', 'DEBIT_MEMO'].includes(invoiceType)) throw new ReceivablesError('Unsupported invoice type.', 400, 'INVALID_INVOICE_TYPE');
    if (invoiceType !== 'CREDIT_MEMO' && (customer.status !== 'ACTIVE' || Number(customer.credit_hold_flag) === 1)) {
      throw new ReceivablesError('Customer is inactive or subject to a credit hold.', 409, 'CUSTOMER_CREDIT_HOLD');
    }
    const invoiceNumber = String(input.invoiceNumber || '').trim();
    const normalized = normalizeArDocumentNumber(invoiceNumber);
    const poNumber = String(input.poNumber || '').trim();
    if (Number(customer.requires_po_number) === 1 && !poNumber) throw new ReceivablesError('This customer requires a purchase-order number before billing.', 409, 'CUSTOMER_PO_REQUIRED');
    if (invoiceType === 'CREDIT_MEMO' && !AR_DISPUTE_REASON_CODES.includes(String(input.reasonCode || '').toUpperCase())) throw new ReceivablesError('Credit memos require a standardized reason code.', 400, 'CREDIT_MEMO_REASON_REQUIRED');
    const issueDate = validDate(input.issueDate || utcNowIso().slice(0, 10), 'issueDate');
    const dueDate = input.dueDate ? validDate(input.dueDate, 'dueDate') : addDays(issueDate, customer.payment_terms_days);
    const discountDueDate = customer.discount_days > 0 ? addDays(issueDate, customer.discount_days) : null;
    const lines = input.lines.map((line, index) => {
      const description = String(line.description || '').trim();
      if (!description) throw new ReceivablesError(`Line ${index + 1} requires a description.`, 400, 'LINE_DESCRIPTION_REQUIRED');
      const qty = Number(line.quantityMilli ?? 1000);
      const unit = cents(line.unitPriceCents, `lines[${index}].unitPriceCents`);
      if (!Number.isSafeInteger(qty) || qty <= 0) throw new ReceivablesError('Line quantity must be a positive integer in thousandths.', 400, 'INVALID_QUANTITY');
      const lineTotal = Number((BigInt(qty) * BigInt(unit) + 500n) / 1000n);
      const taxCents = cents(line.taxCents ?? 0, `lines[${index}].taxCents`);
      if (taxCents > lineTotal) throw new ReceivablesError('A line tax amount cannot exceed its line total.', 400, 'INVALID_LINE_TAX');
      return { sku: String(line.sku || ''), description, quantityMilli: qty, unitPriceCents: unit, lineTotalCents: lineTotal, taxCode: String(line.taxCode || ''), taxCents, revenueAccountId: line.revenueAccountId == null ? null : Number(line.revenueAccountId) };
    });
    const subtotal = lines.reduce((sum, line) => sum + line.lineTotalCents, 0);
    const tax = lines.reduce((sum, line) => sum + line.taxCents, 0);
    const total = subtotal + tax;
    if (![subtotal, tax, total].every(Number.isSafeInteger) || total <= 0) throw new ReceivablesError('Invoice total must be a positive safe integer number of cents.', 400, 'INVALID_INVOICE_TOTAL');
    const relatedInvoiceId = input.relatedInvoiceId == null ? null : Number(input.relatedInvoiceId);
    const relatedInvoice = relatedInvoiceId ? db.prepare('SELECT * FROM ar_invoices WHERE id = ? AND book_id = ?').get(relatedInvoiceId, bookId) : null;
    const receivableType = String(input.receivableType || relatedInvoice?.receivable_type || 'TRADE').toUpperCase();
    if (!['TRADE', 'OTHER'].includes(receivableType)) throw new ReceivablesError('receivableType must be TRADE or OTHER.', 400, 'INVALID_RECEIVABLE_TYPE');
    if (invoiceType === 'CREDIT_MEMO') {
      if (!relatedInvoiceId) throw new ReceivablesError('A credit memo must reference an invoice.', 400, 'CREDIT_MEMO_INVOICE_REQUIRED');
      const original = db.prepare(`SELECT * FROM ar_invoices WHERE id = ? AND customer_id = ? AND book_id = ? AND status IN ('ISSUED','PARTIALLY_PAID')`)
        .get(relatedInvoiceId, customer.id, bookId);
      if (!original || total > Number(original.balance_cents)) throw new ReceivablesError('Credit memo must reference an open invoice and cannot exceed its outstanding balance.', 409, 'INVALID_CREDIT_MEMO');
    }
    const info = withTransaction(db, () => {
      const header = db.prepare(`
        INSERT INTO ar_invoices (
          book_id, customer_id, invoice_number, invoice_number_normalized, invoice_type,
          related_invoice_id, issue_date, due_date, discount_due_date, currency,
          subtotal_cents, tax_cents, total_cents, balance_cents, status, po_number, reason_code, is_error_credit_memo, created_by
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'DRAFT', ?, ?, ?, ?)
      `).run(bookId, customer.id, invoiceNumber, normalized, invoiceType, receivableType, relatedInvoiceId, issueDate, dueDate, discountDueDate,
        String(input.currency || customer.currency || 'AUD').toUpperCase(), subtotal, tax, total, total,
        poNumber, String(input.reasonCode || '').toUpperCase(), input.isErrorCreditMemo === false ? 0 : (invoiceType === 'CREDIT_MEMO' ? 1 : 0), String(actor?.username || ''));
      const invoiceId = Number(header.lastInsertRowid);
      const insertLine = db.prepare(`
        INSERT INTO ar_invoice_lines (invoice_id, line_number, sku, description, quantity_milli, unit_price_cents, line_total_cents, tax_code, tax_cents, revenue_account_id)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      lines.forEach((line, index) => insertLine.run(invoiceId, index + 1, line.sku, line.description, line.quantityMilli, line.unitPriceCents, line.lineTotalCents, line.taxCode, line.taxCents, line.revenueAccountId));
      return invoiceId;
    });
    return getInvoice(Number(info), bookId);
  }

  function getInvoice(invoiceId, bookId = 'default') {
    const invoice = db.prepare('SELECT * FROM ar_invoices WHERE id = ? AND book_id = ?').get(Number(invoiceId), String(bookId));
    if (!invoice) throw new ReceivablesError('Invoice was not found in this ledger.', 404, 'INVOICE_NOT_FOUND');
    const lines = db.prepare('SELECT * FROM ar_invoice_lines WHERE invoice_id = ? ORDER BY line_number').all(Number(invoiceId));
    return { ...invoice, lines };
  }

  function issueInvoice({ invoiceId, bookId = 'default', ledgerId = 1, entityId = 'default', requestId = '', creditOverride = false, actor = null } = {}) {
    return withTransaction(db, () => {
      const invoice = getInvoice(invoiceId, bookId);
      if (invoice.status !== 'DRAFT') throw new ReceivablesError('Only draft invoices can be issued.', 409, 'INVOICE_NOT_DRAFT');
      const customer = getCustomer(invoice.customer_id, bookId);
      const today = utcNowIso().slice(0, 10);
      if (invoice.invoice_type !== 'CREDIT_MEMO' && customer.credit_review_due_date && customer.credit_review_due_date < today) {
        throw new ReceivablesError('Customer credit review has expired.', 409, 'CREDIT_REVIEW_EXPIRED');
      }
      if (invoice.invoice_type !== 'CREDIT_MEMO' && (Number(customer.credit_hold_flag) === 1 || customer.status !== 'ACTIVE')) {
        throw new ReceivablesError('Customer is on credit hold or inactive.', 409, 'CUSTOMER_CREDIT_HOLD');
      }
      const exposure = getCreditExposure(customer.id, bookId, today);
      const limit = Number(customer.credit_limit_cents || 0);
      if (invoice.invoice_type !== 'CREDIT_MEMO' && !creditOverride && limit > 0 && exposure.exposureCents + Number(invoice.total_cents) > Math.floor(limit * 1.05)) {
        throw new ReceivablesError('Issuing this invoice would exceed the customer group credit limit tolerance.', 409, 'CREDIT_LIMIT_EXCEEDED', { limitCents: limit, exposureCents: exposure.exposureCents });
      }
      if (invoice.invoice_type !== 'CREDIT_MEMO' && !creditOverride && exposure.overdueCents > 100000) {
        throw new ReceivablesError('Customer group has material overdue receivables and is subject to a credit hold.', 409, 'DELINQUENCY_CREDIT_HOLD', { overdueCents: exposure.overdueCents });
      }
      const lines = invoice.lines.map((line) => ({ revenueAccountId: line.revenue_account_id, amountCents: Number(line.line_total_cents) }));
      const relatedInvoice = invoice.related_invoice_id ? db.prepare('SELECT receivable_type FROM ar_invoices WHERE id = ?').get(Number(invoice.related_invoice_id)) : null;
      const payload = {
        invoiceId: Number(invoice.id), customerId: Number(customer.id), amountCents: Number(invoice.total_cents),
        subtotalCents: Number(invoice.subtotal_cents), taxCents: Number(invoice.tax_cents),
        revenueLines: lines, relatedInvoiceId: invoice.related_invoice_id || null,
        relatedReceivableType: relatedInvoice?.receivable_type || invoice.receivable_type,
        invoiceType: invoice.invoice_type, receivableType: invoice.receivable_type, reasonCode: invoice.reason_code,
        isErrorCreditMemo: Boolean(invoice.is_error_credit_memo),
      };
      const eventType = invoice.invoice_type === 'CREDIT_MEMO' ? 'AR_CREDIT_MEMO_POSTED' : 'AR_INVOICE_POSTED';
      const idem = `ar:${invoice.book_id}:${invoice.id}:${eventType}`;
      db.prepare(`UPDATE ar_invoices SET status = 'PENDING_POSTING', issued_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now') WHERE id = ?`).run(Number(invoice.id));
      db.prepare(`
        INSERT INTO ar_events_outbox (
          idempotency_key, request_id, event_type, aggregate_id, entity_id, ledger_id,
          effective_date, external_ref, description, payload_json, status
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending')
      `).run(idem, String(requestId || ''), eventType, Number(invoice.id), String(entityId || 'default'), Number(ledgerId),
        invoice.issue_date, invoice.invoice_number, `${invoice.invoice_type} ${invoice.invoice_number}`, JSON.stringify(payload));
      return { invoice: getInvoice(invoice.id, bookId), outbox: { idempotencyKey: idem, status: 'pending' } };
    });
  }

  function listInvoices({ bookId = 'default', customerId = null, limit = 100 } = {}) {
    const cap = Math.min(500, Math.max(1, Number(limit) || 100));
    if (customerId) return db.prepare('SELECT * FROM ar_invoices WHERE book_id = ? AND customer_id = ? ORDER BY issue_date DESC, id DESC LIMIT ?').all(String(bookId), Number(customerId), cap);
    return db.prepare('SELECT * FROM ar_invoices WHERE book_id = ? ORDER BY issue_date DESC, id DESC LIMIT ?').all(String(bookId), cap);
  }

  function enqueueOutboxEvent({ idempotencyKey, requestId = '', eventType, aggregateId, bookId, ledgerId = 1, entityId = 'default', effectiveDate, externalRef = '', description = '', payload }) {
    db.prepare(`
      INSERT INTO ar_events_outbox (
        idempotency_key, request_id, event_type, aggregate_id, entity_id, ledger_id,
        effective_date, external_ref, description, payload_json, status
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending')
    `).run(idempotencyKey, requestId, eventType, Number(aggregateId), String(entityId), Number(ledgerId),
      effectiveDate, externalRef, description, JSON.stringify(payload));
  }

  function recordReceipt(input = {}, actor = null) {
    const bookId = String(input.bookId || 'default');
    const customer = getCustomer(input.customerId, bookId);
    const receiptNumber = String(input.receiptNumber || '').trim();
    if (!receiptNumber) throw new ReceivablesError('receiptNumber is required.', 400, 'RECEIPT_NUMBER_REQUIRED');
    const receiptDate = validDate(input.receiptDate || utcNowIso().slice(0, 10), 'receiptDate');
    const method = String(input.method || '').toUpperCase();
    if (!['ACH', 'EFT', 'CHECK', 'CARD', 'WIRE', 'CASH', 'DIRECT_DEBIT'].includes(method)) {
      throw new ReceivablesError('Unsupported receipt method.', 400, 'INVALID_RECEIPT_METHOD');
    }
    const total = cents(input.totalCents, 'totalCents', { allowZero: false });
    const receiptId = withTransaction(db, () => {
      const info = db.prepare(`
        INSERT INTO ar_receipts (book_id, customer_id, receipt_number, receipt_date, method, reference, total_cents, unapplied_cents, status)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'PENDING_POSTING')
      `).run(bookId, customer.id, receiptNumber, receiptDate, method, String(input.reference || ''), total, total);
      const id = Number(info.lastInsertRowid);
      enqueueOutboxEvent({
        idempotencyKey: `ar:${bookId}:receipt:${id}:recorded`, requestId: input.requestId,
        eventType: 'AR_RECEIPT_RECORDED', aggregateId: id, bookId,
        ledgerId: input.ledgerId || 1, entityId: input.entityId || 'default',
        effectiveDate: receiptDate, externalRef: receiptNumber, description: `Customer receipt ${receiptNumber}`,
        payload: { receiptId: id, customerId: customer.id, amountCents: total,
          cashAccountId: input.cashAccountId || null, unappliedCashAccountId: input.unappliedCashAccountId || null },
      });
      return id;
    });
    const receipt = db.prepare('SELECT * FROM ar_receipts WHERE id = ?').get(receiptId);
    const remittance = Array.isArray(input.remittance) ? input.remittance : [];
    const applications = remittance.length ? applyReceipt({ receiptId, bookId, applications: remittance, ledgerId: input.ledgerId, entityId: input.entityId, requestId: input.requestId, idempotencyKey: input.idempotencyKey, actor }) : [];
    return { receipt, applications, autoApplied: applications.length > 0 };
  }

  function listUnappliedReceipts({ bookId = 'default', limit = 100 } = {}) {
    return db.prepare(`
      SELECT r.*, c.legal_name AS customer_name
      FROM ar_receipts r JOIN ar_customers c ON c.id = r.customer_id
      WHERE r.book_id = ? AND r.status IN ('PENDING_POSTING', 'UNAPPLIED', 'PARTIALLY_APPLIED') AND r.unapplied_cents > 0
      ORDER BY r.receipt_date, r.id LIMIT ?
    `).all(String(bookId), Math.min(500, Math.max(1, Number(limit) || 100)));
  }

  function applyReceipt({ receiptId, bookId = 'default', applications = [], ledgerId = 1, entityId = 'default', requestId = '', idempotencyKey = '', actor = null } = {}) {
    if (!Array.isArray(applications) || applications.length === 0) return [];
    return withTransaction(db, () => {
      const receipt = db.prepare('SELECT * FROM ar_receipts WHERE id = ? AND book_id = ?').get(Number(receiptId), String(bookId));
      if (!receipt || !['PENDING_POSTING', 'UNAPPLIED', 'PARTIALLY_APPLIED'].includes(receipt.status)) {
        throw new ReceivablesError('Receipt is not available for application.', 409, 'RECEIPT_NOT_APPLICABLE');
      }
      const groupIds = getGroupCustomerIds(receipt.customer_id, bookId);
      const idsSql = groupIds.map(() => '?').join(',');
      const pendingCash = Number(db.prepare("SELECT COALESCE(SUM(applied_cents), 0) AS n FROM ar_receipt_applications WHERE receipt_id = ? AND posting_status = 'PENDING'").get(Number(receiptId)).n || 0);
      let availableCash = Number(receipt.unapplied_cents) - pendingCash;
      if (availableCash < 0) throw new ReceivablesError('Receipt has inconsistent pending applications.', 409, 'RECEIPT_APPLICATION_INVARIANT');
      const results = [];
      for (const item of applications) {
        const invoiceNumber = String(item.invoiceNumber || '').trim();
        const invoiceId = item.invoiceId == null
          ? null
          : Number(item.invoiceId);
        const invoice = invoiceId
          ? db.prepare(`SELECT * FROM ar_invoices WHERE id = ? AND book_id = ? AND customer_id IN (${idsSql})`).get(invoiceId, String(bookId), ...groupIds)
          : db.prepare(`SELECT * FROM ar_invoices WHERE invoice_number_normalized = ? AND book_id = ? AND customer_id IN (${idsSql})`).get(normalizeArDocumentNumber(invoiceNumber), String(bookId), ...groupIds);
        if (!invoice || !['ISSUED', 'PARTIALLY_PAID'].includes(invoice.status) || Number(invoice.balance_cents) <= 0) {
          throw new ReceivablesError(`Remittance invoice ${invoiceNumber || invoiceId || '(unknown)'} is not open for this customer group.`, 409, 'REMITTANCE_INVOICE_NOT_OPEN');
        }
        const cashApplied = cents(item.appliedCents, 'appliedCents', { allowZero: false });
        const discount = cents(item.discountTakenCents || 0, 'discountTakenCents');
        const idem = String(item.idempotencyKey || (idempotencyKey
          ? `${idempotencyKey}:${results.length}`
          : `ar:${bookId}:receipt:${receiptId}:invoice:${invoice.id}:cash:${cashApplied}:discount:${discount}:unapplied:${receipt.unapplied_cents}:index:${results.length}`));
        const existingApplication = db.prepare('SELECT * FROM ar_receipt_applications WHERE idempotency_key = ?').get(idem);
        if (existingApplication) {
          results.push({ applicationId: Number(existingApplication.id), invoiceId: Number(existingApplication.invoice_id), appliedCents: Number(existingApplication.applied_cents), discountCents: Number(existingApplication.discount_taken_cents), status: existingApplication.posting_status });
          continue;
        }
        if (cashApplied > availableCash) throw new ReceivablesError('Receipt application exceeds unapplied cash.', 409, 'RECEIPT_CASH_EXCEEDED');
        if (discount > 0) {
          const customer = getCustomer(invoice.customer_id, bookId);
          if (!invoice.discount_due_date || receipt.receipt_date > invoice.discount_due_date) {
            throw new ReceivablesError('Prompt-payment discount is outside its earned discount period.', 409, 'DISCOUNT_NOT_EARNED');
          }
          const maxDiscount = Math.floor(Number(invoice.total_cents) * Number(customer.discount_bps || 0) / 10000);
          if (discount > maxDiscount) throw new ReceivablesError('Discount exceeds the customer terms allowance.', 409, 'DISCOUNT_EXCEEDED');
        }
        const installmentId = item.paymentPlanInstallmentId == null ? null : Number(item.paymentPlanInstallmentId);
        let installment = null;
        if (installmentId) {
          installment = db.prepare(`
            SELECT pi.*, p.customer_id, p.status AS plan_status
            FROM ar_payment_plan_installments pi JOIN ar_payment_plans p ON p.id = pi.plan_id
            WHERE pi.id = ?
          `).get(installmentId);
          if (!installment || installment.plan_status !== 'ACTIVE' || !groupIds.includes(Number(installment.customer_id))) {
            throw new ReceivablesError('Payment plan installment is not active for this payer.', 409, 'PAYMENT_PLAN_INSTALLMENT_INVALID');
          }
          const pendingInstallment = Number(db.prepare("SELECT COALESCE(SUM(applied_cents),0) AS n FROM ar_receipt_applications WHERE payment_plan_installment_id = ? AND posting_status = 'PENDING'").get(installmentId).n || 0);
          if (cashApplied + pendingInstallment > Number(installment.amount_cents) - Number(installment.paid_cents)) {
            throw new ReceivablesError('Receipt application exceeds the scheduled installment amount.', 409, 'PAYMENT_PLAN_INSTALLMENT_EXCEEDED');
          }
        }
        const priorPending = Number(db.prepare("SELECT COALESCE(SUM(applied_cents + discount_taken_cents), 0) AS n FROM ar_receipt_applications WHERE invoice_id = ? AND posting_status = 'PENDING'").get(Number(invoice.id)).n || 0);
        const remaining = Number(invoice.balance_cents) - priorPending;
        if (cashApplied + discount > remaining) throw new ReceivablesError('Application exceeds the invoice balance.', 409, 'INVOICE_APPLICATION_EXCEEDED');
        const shortPay = remaining - cashApplied - discount;
        const reasonCode = String(item.reasonCode || '').toUpperCase();
        if (shortPay > 0 && !reasonCode) {
          throw new ReceivablesError('A short payment requires a deduction reason code; otherwise leave the cash unapplied.', 400, 'DEDUCTION_REASON_REQUIRED');
        }
        const appInfo = db.prepare(`
          INSERT INTO ar_receipt_applications (receipt_id, invoice_id, applied_cents, discount_taken_cents, write_off_cents, payment_plan_installment_id, posting_status, idempotency_key, applied_by)
          VALUES (?, ?, ?, ?, 0, ?, 'PENDING', ?, ?)
        `).run(Number(receiptId), Number(invoice.id), cashApplied, discount, installmentId, idem, String(actor?.username || ''));
        const applicationId = Number(appInfo.lastInsertRowid);
        const reduction = cashApplied + discount;
        enqueueOutboxEvent({
          idempotencyKey: idem, requestId, eventType: 'AR_CASH_APPLIED',
          aggregateId: Number(receiptId), bookId, ledgerId, entityId,
          effectiveDate: receipt.receipt_date, externalRef: receipt.receipt_number,
          description: `Cash applied to invoice ${invoice.invoice_number}`,
          payload: { applicationId, receiptId: Number(receiptId), invoiceId: Number(invoice.id),
            amountCents: reduction, appliedCents: cashApplied, discountCents: discount, receivableType: invoice.receivable_type, paymentPlanInstallmentId: installmentId,
            unappliedCashAccountId: null, discountAccountId: null, arAccountId: null,
            deductionCents: shortPay, reasonCode },
        });
        availableCash -= cashApplied;
        results.push({ applicationId, invoiceId: Number(invoice.id), appliedCents: cashApplied, discountCents: discount, deductionCents: shortPay, status: 'PENDING' });
      }
      return results;
    });
  }

  function reverseReceiptApplication({ applicationId, bookId = 'default', reason, ledgerId = 1, entityId = 'default', requestId = '', actor = null } = {}) {
    const cleanReason = String(reason || '').trim();
    if (cleanReason.length < 10) throw new ReceivablesError('Application reversal requires a reason of at least 10 characters.', 400, 'REVERSAL_REASON_REQUIRED');
    return withTransaction(db, () => {
      const app = db.prepare(`
        SELECT a.*, r.book_id, r.receipt_date, r.receipt_number
        FROM ar_receipt_applications a JOIN ar_receipts r ON r.id = a.receipt_id
        WHERE a.id = ? AND r.book_id = ? AND a.posting_status = 'POSTED' AND a.reversed_at IS NULL
      `).get(Number(applicationId), String(bookId));
      if (!app) throw new ReceivablesError('Posted application was not found or has already been reversed.', 404, 'APPLICATION_NOT_REVERSIBLE');
      const amount = Number(app.applied_cents) + Number(app.discount_taken_cents);
      const idem = `ar:${bookId}:application:${applicationId}:reversed`;
      enqueueOutboxEvent({
        idempotencyKey: idem, requestId, eventType: 'AR_CASH_APPLICATION_REVERSED',
        aggregateId: Number(app.receipt_id), bookId, ledgerId, entityId,
        effectiveDate: utcNowIso().slice(0, 10), externalRef: app.receipt_number,
        description: `Reverse cash application #${applicationId}: ${cleanReason}`,
        payload: { applicationId: Number(applicationId), receiptId: Number(app.receipt_id),
          invoiceId: Number(app.invoice_id), amountCents: amount,
          appliedCents: Number(app.applied_cents), discountCents: Number(app.discount_taken_cents), receivableType: db.prepare('SELECT receivable_type FROM ar_invoices WHERE id = ?').get(Number(app.invoice_id))?.receivable_type || 'TRADE', paymentPlanInstallmentId: app.payment_plan_installment_id || null,
          reason: cleanReason },
      });
      db.prepare("UPDATE ar_receipt_applications SET posting_status = 'PENDING' WHERE id = ?").run(Number(applicationId));
      return { applicationId: Number(applicationId), status: 'REVERSAL_PENDING', idempotencyKey: idem };
    });
  }

  function getAging({ bookId = 'default', asOfDate = utcNowIso().slice(0, 10) } = {}) {
    const asOf = validDate(asOfDate, 'asOfDate');
    const rows = db.prepare(`
      SELECT i.id, i.invoice_number AS invoiceNumber, i.customer_id AS customerId,
        c.legal_name AS customerName, i.issue_date AS issueDate, i.due_date AS dueDate,
        i.balance_cents AS balanceCents, i.currency, i.is_disputed AS isDisputed,
        CASE WHEN i.due_date >= ? THEN 'CURRENT'
          WHEN julianday(?) - julianday(i.due_date) <= 30 THEN '1_30'
          WHEN julianday(?) - julianday(i.due_date) <= 60 THEN '31_60'
          WHEN julianday(?) - julianday(i.due_date) <= 90 THEN '61_90'
          ELSE '91_PLUS' END AS bucket
      FROM ar_invoices i JOIN ar_customers c ON c.id = i.customer_id
      WHERE i.book_id = ? AND i.status IN ('ISSUED','PARTIALLY_PAID') AND i.invoice_type != 'CREDIT_MEMO' AND i.balance_cents > 0 AND i.issue_date <= ?
      ORDER BY i.due_date, c.legal_name
    `).all(asOf, asOf, asOf, asOf, String(bookId), asOf);
    const totals = { CURRENT: 0, '1_30': 0, '31_60': 0, '61_90': 0, '91_PLUS': 0 };
    for (const row of rows) totals[row.bucket] += Number(row.balanceCents);
    return { asOfDate: asOf, currency: rows[0]?.currency || 'AUD', totalsCents: totals, totalCents: Object.values(totals).reduce((a, b) => a + b, 0), invoices: rows };
  }

  function createDispute(input = {}, actor = null) {
    const bookId = String(input.bookId || 'default');
    const customer = getCustomer(input.customerId, bookId);
    const invoice = input.invoiceId ? db.prepare('SELECT * FROM ar_invoices WHERE id = ? AND book_id = ? AND customer_id = ?').get(Number(input.invoiceId), bookId, customer.id) : null;
    if (input.invoiceId && !invoice) throw new ReceivablesError('Dispute invoice does not belong to this customer.', 404, 'DISPUTE_INVOICE_NOT_FOUND');
    const amount = cents(input.amountCents, 'amountCents', { allowZero: false });
    if (invoice && amount > Number(invoice.balance_cents)) throw new ReceivablesError('Dispute amount exceeds the open invoice balance.', 409, 'DISPUTE_AMOUNT_EXCEEDED');
    const reasonCode = String(input.reasonCode || '').toUpperCase();
    if (!AR_DISPUTE_REASON_CODES.includes(reasonCode)) throw new ReceivablesError('Unsupported deduction/dispute reason code.', 400, 'INVALID_DISPUTE_REASON');
    const disputeType = String(input.disputeType || 'DISPUTE').toUpperCase();
    if (!['DISPUTE', 'DEDUCTION'].includes(disputeType)) throw new ReceivablesError('Unsupported dispute type.', 400, 'INVALID_DISPUTE_TYPE');
    const assignedDept = String(input.assignedDept || ({
      PRICE_VAR: 'PRICING', QTY_SHORT: 'WAREHOUSE', DAMAGED: 'WAREHOUSE',
      UNEARNED_DISC: 'AR', PROMO_ALLOW: 'MARKETING', TAX_VAR: 'TAX',
      MISSING_POD: 'LOGISTICS', OTHER: 'AR',
    })[reasonCode]);
    const slaDueDate = input.slaDueDate ? validDate(input.slaDueDate, 'slaDueDate') : addBusinessDays(utcNowIso().slice(0, 10), 10);
    const info = withTransaction(db, () => {
      const result = db.prepare(`
        INSERT INTO ar_disputes (book_id, customer_id, invoice_id, dispute_type, reason_code, amount_cents, assigned_dept, sla_due_date, status)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'OPEN')
      `).run(bookId, customer.id, invoice?.id || null, disputeType, reasonCode, amount, assignedDept, slaDueDate);
      if (invoice) db.prepare('UPDATE ar_invoices SET is_disputed = 1 WHERE id = ?').run(Number(invoice.id));
      db.prepare(`
        INSERT INTO ar_collection_activities (customer_id, invoice_id, activity_type, notes, actor_id, next_action_date)
        VALUES (?, ?, 'NOTE', ?, ?, ?)
      `).run(customer.id, invoice?.id || null, `Dispute opened: ${reasonCode} · ${amount} cents`, String(actor?.username || ''), slaDueDate);
      return Number(result.lastInsertRowid);
    });
    return db.prepare('SELECT * FROM ar_disputes WHERE id = ?').get(info);
  }

  function listDisputes({ bookId = 'default', status = null, limit = 100 } = {}) {
    const cap = Math.min(500, Math.max(1, Number(limit) || 100));
    const rows = status
      ? db.prepare(`SELECT d.*, c.legal_name AS customer_name, i.invoice_number FROM ar_disputes d JOIN ar_customers c ON c.id = d.customer_id LEFT JOIN ar_invoices i ON i.id = d.invoice_id WHERE d.book_id = ? AND d.status = ? ORDER BY d.sla_due_date, d.id LIMIT ?`).all(String(bookId), String(status).toUpperCase(), cap)
      : db.prepare(`SELECT d.*, c.legal_name AS customer_name, i.invoice_number FROM ar_disputes d JOIN ar_customers c ON c.id = d.customer_id LEFT JOIN ar_invoices i ON i.id = d.invoice_id WHERE d.book_id = ? ORDER BY d.sla_due_date, d.id LIMIT ?`).all(String(bookId), cap);
    return rows;
  }

  function addDisputeAttachment({ disputeId, bookId = 'default', documentRef, fileName = '', contentType = '', actorId = '' } = {}) {
    const dispute = db.prepare('SELECT id FROM ar_disputes WHERE id = ? AND book_id = ?').get(Number(disputeId), String(bookId));
    if (!dispute) throw new ReceivablesError('Dispute not found.', 404, 'DISPUTE_NOT_FOUND');
    const ref = String(documentRef || '').trim();
    if (!ref) throw new ReceivablesError('A document reference is required.', 400, 'DOCUMENT_REFERENCE_REQUIRED');
    const info = db.prepare(`
      INSERT INTO ar_dispute_attachments (dispute_id, document_ref, file_name, content_type, uploaded_by)
      VALUES (?, ?, ?, ?, ?)
    `).run(Number(disputeId), ref, String(fileName), String(contentType), String(actorId));
    return db.prepare('SELECT * FROM ar_dispute_attachments WHERE id = ?').get(Number(info.lastInsertRowid));
  }

  function resolveDispute({ disputeId, bookId = 'default', resolutionType, resolutionNote = '' } = {}) {
    const dispute = db.prepare('SELECT * FROM ar_disputes WHERE id = ? AND book_id = ?').get(Number(disputeId), String(bookId));
    if (!dispute || ['CLOSED', 'RESOLVED'].includes(dispute.status)) throw new ReceivablesError('Dispute is not open.', 409, 'DISPUTE_NOT_OPEN');
    const resolution = String(resolutionType || '').toUpperCase();
    if (!['CASH_CLEARED', 'CREDIT_MEMO_POSTED', 'WRITE_OFF_POSTED', 'NO_ADJUSTMENT'].includes(resolution)) {
      throw new ReceivablesError('A valid dispute resolution type is required.', 400, 'INVALID_DISPUTE_RESOLUTION');
    }
    const invoice = dispute.invoice_id ? db.prepare('SELECT * FROM ar_invoices WHERE id = ?').get(Number(dispute.invoice_id)) : null;
    const cleared = !invoice || Number(invoice.balance_cents) === 0;
    if (!cleared && resolution !== 'NO_ADJUSTMENT') {
      throw new ReceivablesError('A dispute cannot be closed until the AR balance is cleared by cash, credit memo, or approved write-off.', 409, 'DISPUTE_AR_NOT_CLEARED');
    }
    const status = cleared ? 'CLOSED' : 'RESOLVED';
    db.prepare('UPDATE ar_disputes SET status = ?, resolution_type = ?, resolved_at = strftime(\'%Y-%m-%dT%H:%M:%SZ\', \'now\') WHERE id = ?')
      .run(status, resolution, Number(disputeId));
    if (invoice && resolution === 'NO_ADJUSTMENT') {
      const stillOpen = db.prepare("SELECT COUNT(*) AS n FROM ar_disputes WHERE invoice_id = ? AND status = 'OPEN' AND id != ?").get(Number(invoice.id), Number(disputeId));
      if (Number(stillOpen.n || 0) === 0) db.prepare('UPDATE ar_invoices SET is_disputed = 0 WHERE id = ?').run(Number(invoice.id));
    }
    return db.prepare('SELECT * FROM ar_disputes WHERE id = ?').get(Number(disputeId));
  }

  function recordCollectionActivity(input = {}, actor = null) {
    const customer = getCustomer(input.customerId, input.bookId || 'default');
    const activityType = String(input.activityType || '').toUpperCase();
    if (!['CALL', 'EMAIL', 'DUNNING', 'VISIT', 'PROMISE', 'NOTE', 'BANKRUPTCY'].includes(activityType)) {
      throw new ReceivablesError('Unsupported collection activity type.', 400, 'INVALID_COLLECTION_ACTIVITY');
    }
    const invoiceId = input.invoiceId == null ? null : Number(input.invoiceId);
    if (invoiceId) {
      const invoice = db.prepare('SELECT id FROM ar_invoices WHERE id = ? AND customer_id = ? AND book_id = ?').get(invoiceId, customer.id, String(input.bookId || 'default'));
      if (!invoice) throw new ReceivablesError('Collection invoice does not belong to this customer.', 404, 'COLLECTION_INVOICE_NOT_FOUND');
    }
    const promiseDate = input.promiseDate ? validDate(input.promiseDate, 'promiseDate') : null;
    const nextActionDate = input.nextActionDate ? validDate(input.nextActionDate, 'nextActionDate') : null;
    const promiseAmount = cents(input.promiseAmountCents || 0, 'promiseAmountCents');
    const info = db.prepare(`
      INSERT INTO ar_collection_activities (customer_id, invoice_id, activity_type, notes, promise_amount_cents, promise_date, next_action_date, actor_id)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run(customer.id, invoiceId, activityType, String(input.notes || '').trim(), promiseAmount, promiseDate, nextActionDate, String(actor?.username || ''));
    return db.prepare('SELECT * FROM ar_collection_activities WHERE id = ?').get(Number(info.lastInsertRowid));
  }

  function getCollectionsQueue({ bookId = 'default', asOfDate = utcNowIso().slice(0, 10), limit = 100 } = {}) {
    const asOf = validDate(asOfDate, 'asOfDate');
    const rows = db.prepare(`
      SELECT i.*, c.legal_name AS customer_name, c.segment, c.risk_class
      FROM ar_invoices i JOIN ar_customers c ON c.id = i.customer_id
      WHERE i.book_id = ? AND i.status IN ('ISSUED','PARTIALLY_PAID') AND i.invoice_type != 'CREDIT_MEMO' AND i.balance_cents > 0
        AND i.is_disputed = 0 AND i.due_date <= ?
      ORDER BY i.due_date, i.balance_cents DESC
    `).all(String(bookId), asOf);
    const activities = db.prepare(`
      SELECT customer_id, invoice_id, MAX(CASE WHEN activity_type = 'PROMISE' THEN promise_date END) AS promise_date,
        MAX(next_action_date) AS next_action_date
      FROM ar_collection_activities WHERE completed_at IS NULL GROUP BY customer_id, invoice_id
    `).all();
    const activityMap = new Map(activities.map((a) => [`${a.customer_id}:${a.invoice_id || 0}`, a]));
    const queue = rows.map((row) => {
      const daysPastDue = Math.max(0, Math.floor((Date.parse(`${asOf}T00:00:00Z`) - Date.parse(`${row.due_date}T00:00:00Z`)) / 86400000));
      const activity = activityMap.get(`${row.customer_id}:${row.id}`) || activityMap.get(`${row.customer_id}:0`);
      const brokenPromise = Boolean(activity?.promise_date && activity.promise_date < asOf);
      const segmentWeight = ({ A: 4, B: 3, C: 2, D: 1 })[row.segment] || 1;
      const priorityScore = Number(row.balance_cents) * Math.max(1, daysPastDue) * segmentWeight * (brokenPromise ? 2 : 1);
      return { ...row, daysPastDue, brokenPromise, nextActionDate: activity?.next_action_date || null, priorityScore };
    });
    return queue.sort((a, b) => b.priorityScore - a.priorityScore).slice(0, Math.min(500, Math.max(1, Number(limit) || 100)));
  }

  function runDunning({ bookId = 'default', asOfDate = utcNowIso().slice(0, 10) } = {}) {
    const asOf = validDate(asOfDate, 'asOfDate');
    const invoices = db.prepare(`
      SELECT i.id, i.customer_id, i.due_date, c.segment
      FROM ar_invoices i JOIN ar_customers c ON c.id = i.customer_id
      WHERE i.book_id = ? AND i.status IN ('ISSUED','PARTIALLY_PAID') AND i.invoice_type != 'CREDIT_MEMO' AND i.balance_cents > 0
        AND i.is_disputed = 0 AND i.due_date <= ?
    `).all(String(bookId), asOf);
    db.prepare("UPDATE ar_payment_plan_installments SET status = 'MISSED' WHERE due_date < ? AND status IN ('SCHEDULED','PARTIAL') AND plan_id IN (SELECT p.id FROM ar_payment_plans p JOIN ar_customers c ON c.id = p.customer_id WHERE c.book_id = ? AND p.status = 'ACTIVE')").run(asOf, String(bookId));
    db.prepare("UPDATE ar_payment_plans SET status = 'DEFAULTED' WHERE status = 'ACTIVE' AND id IN (SELECT pi.plan_id FROM ar_payment_plan_installments pi JOIN ar_customers c ON c.id = (SELECT p.customer_id FROM ar_payment_plans p WHERE p.id = pi.plan_id) WHERE c.book_id = ? AND pi.status = 'MISSED')").run(String(bookId));
    let queued = 0;
    for (const invoice of invoices) {
      const days = Math.floor((Date.parse(`${asOf}T00:00:00Z`) - Date.parse(`${invoice.due_date}T00:00:00Z`)) / 86400000);
      const rules = db.prepare('SELECT * FROM ar_dunning_rules WHERE segment = ? AND enabled = 1 AND days_past_due <= ? ORDER BY days_past_due').all(invoice.segment, days);
      for (const rule of rules) {
        const result = db.prepare(`
          INSERT OR IGNORE INTO ar_dunning_events (customer_id, invoice_id, rule_id, channel, status)
          VALUES (?, ?, ?, ?, 'QUEUED')
        `).run(Number(invoice.customer_id), Number(invoice.id), Number(rule.id), rule.channel);
        queued += Number(result.changes || 0);
      }
    }
    return { asOfDate: asOf, scannedInvoices: invoices.length, queued };
  }

  function getMissedPaymentPlanInstallments({ bookId = 'default', asOfDate = utcNowIso().slice(0, 10) } = {}) {
    const asOf = validDate(asOfDate, 'asOfDate');
    return db.prepare(`
      SELECT pi.*, p.id AS plan_id, p.total_cents, c.id AS customer_id, c.legal_name AS customer_name
      FROM ar_payment_plan_installments pi JOIN ar_payment_plans p ON p.id = pi.plan_id
      JOIN ar_customers c ON c.id = p.customer_id
      WHERE c.book_id = ? AND p.status IN ('ACTIVE','DEFAULTED')
        AND pi.due_date < ? AND pi.status IN ('SCHEDULED','PARTIAL','MISSED')
      ORDER BY pi.due_date
    `).all(String(bookId), asOf);
  }

  function getDunningQueue({ bookId = 'default', limit = 100 } = {}) {
    return db.prepare(`
      SELECT e.*, c.legal_name AS customer_name, i.invoice_number, r.template_key
      FROM ar_dunning_events e JOIN ar_customers c ON c.id = e.customer_id
      JOIN ar_invoices i ON i.id = e.invoice_id LEFT JOIN ar_dunning_rules r ON r.id = e.rule_id
      WHERE c.book_id = ? AND e.status = 'QUEUED' ORDER BY e.created_at LIMIT ?
    `).all(String(bookId), Math.min(500, Math.max(1, Number(limit) || 100)));
  }

  function createPaymentPlan(input = {}, actor = null) {
    const customer = getCustomer(input.customerId, input.bookId || 'default');
    const installments = Array.isArray(input.installments) ? input.installments : [];
    if (!installments.length) throw new ReceivablesError('At least one payment plan installment is required.', 400, 'PAYMENT_PLAN_INSTALLMENTS_REQUIRED');
    const total = cents(input.totalCents, 'totalCents', { allowZero: false });
    const exposure = getCreditExposure(customer.id, input.bookId || 'default');
    if (total > exposure.exposureCents) throw new ReceivablesError('Payment plan cannot exceed the customer group open AR exposure.', 409, 'PAYMENT_PLAN_EXCEEDS_EXPOSURE');
    const normalized = installments.map((item) => ({ dueDate: validDate(item.dueDate, 'installment dueDate'), amountCents: cents(item.amountCents, 'installment amountCents', { allowZero: false }) }));
    if (normalized.reduce((sum, item) => sum + item.amountCents, 0) !== total) throw new ReceivablesError('Payment plan installments must sum exactly to totalCents.', 400, 'PAYMENT_PLAN_TOTAL_MISMATCH');
    const info = withTransaction(db, () => {
      const plan = db.prepare(`
        INSERT INTO ar_payment_plans (customer_id, total_cents, proposed_by, start_date)
        VALUES (?, ?, ?, ?)
      `).run(customer.id, total, String(actor?.username || ''), normalized[0].dueDate);
      const planId = Number(plan.lastInsertRowid);
      const insert = db.prepare('INSERT INTO ar_payment_plan_installments (plan_id, due_date, amount_cents) VALUES (?, ?, ?)');
      normalized.forEach((item) => insert.run(planId, item.dueDate, item.amountCents));
      return planId;
    });
    return db.prepare('SELECT * FROM ar_payment_plans WHERE id = ?').get(Number(info));
  }

  function listPaymentPlans({ bookId = 'default', status = null } = {}) {
    const sql = `
      SELECT p.*, c.legal_name AS customer_name,
        (SELECT COUNT(*) FROM ar_payment_plan_installments pi WHERE pi.plan_id = p.id) AS installment_count,
        (SELECT COUNT(*) FROM ar_payment_plan_installments pi WHERE pi.plan_id = p.id AND pi.status = 'PAID') AS paid_installment_count
      FROM ar_payment_plans p JOIN ar_customers c ON c.id = p.customer_id
      WHERE c.book_id = ? ${status ? 'AND p.status = ?' : ''}
      ORDER BY p.start_date, p.id
    `;
    const plans = status ? db.prepare(sql).all(String(bookId), String(status).toUpperCase()) : db.prepare(sql).all(String(bookId));
    return plans.map((plan) => ({
      ...plan,
      installments: db.prepare('SELECT * FROM ar_payment_plan_installments WHERE plan_id = ? ORDER BY due_date, id').all(Number(plan.id)),
    }));
  }

  function approvePaymentPlan({ planId, approvalReason, actor = null } = {}) {
    const reason = String(approvalReason || '').trim();
    if (reason.length < 10) throw new ReceivablesError('Payment plan approval requires a documented reason.', 400, 'PAYMENT_PLAN_APPROVAL_REASON_REQUIRED');
    const plan = db.prepare("SELECT * FROM ar_payment_plans WHERE id = ? AND status = 'PROPOSED'").get(Number(planId));
    if (!plan) throw new ReceivablesError('Proposed payment plan not found.', 404, 'PAYMENT_PLAN_NOT_FOUND');
    db.prepare("UPDATE ar_payment_plans SET status = 'ACTIVE', approved_by = ?, approval_reason = ? WHERE id = ?")
      .run(String(actor?.username || ''), reason, Number(planId));
    return db.prepare('SELECT * FROM ar_payment_plans WHERE id = ?').get(Number(planId));
  }

  function getExpiringSecurityInstruments({ bookId = 'default', asOfDate = utcNowIso().slice(0, 10), days = 60 } = {}) {
    const asOf = validDate(asOfDate, 'asOfDate');
    const horizon = addDays(asOf, Number(days));
    return db.prepare(`
      SELECT s.*, c.legal_name AS customer_name
      FROM ar_security_instruments s JOIN ar_customers c ON c.id = s.customer_id
      WHERE c.book_id = ? AND s.status = 'ACTIVE' AND s.expiry_date IS NOT NULL
        AND s.expiry_date BETWEEN ? AND ? ORDER BY s.expiry_date
    `).all(String(bookId), asOf, horizon);
  }

  function getCreditReviewQueue({ bookId = 'default', asOfDate = utcNowIso().slice(0, 10), days = 60 } = {}) {
    const asOf = validDate(asOfDate, 'asOfDate');
    const horizon = addDays(asOf, Number(days));
    return db.prepare(`
      SELECT * FROM ar_customers WHERE book_id = ? AND credit_review_due_date IS NOT NULL
        AND credit_review_due_date <= ? AND status != 'INACTIVE' ORDER BY credit_review_due_date
    `).all(String(bookId), horizon);
  }

  function getClutterSummary({ bookId = 'default', asOfDate = utcNowIso().slice(0, 10) } = {}) {
    const asOf = validDate(asOfDate, 'asOfDate');
    const unapplied = db.prepare(`
      SELECT COUNT(*) AS count, COALESCE(SUM(unapplied_cents), 0) AS cents
      FROM ar_receipts WHERE book_id = ? AND unapplied_cents > 0 AND julianday(?) - julianday(receipt_date) > 15
    `).get(String(bookId), asOf);
    const creditMemos = db.prepare(`
      SELECT COUNT(*) AS count, COALESCE(SUM(balance_cents), 0) AS cents
      FROM ar_invoices WHERE book_id = ? AND invoice_type = 'CREDIT_MEMO' AND status IN ('ISSUED','PARTIALLY_PAID') AND balance_cents > 0
    `).get(String(bookId));
    const disputes = db.prepare("SELECT COUNT(*) AS count, COALESCE(SUM(amount_cents),0) AS cents FROM ar_disputes WHERE book_id = ? AND status IN ('OPEN','IN_REVIEW')").get(String(bookId));
    const agedUnapplied = db.prepare(`
      SELECT COUNT(*) AS count, COALESCE(SUM(unapplied_cents), 0) AS cents FROM ar_receipts
      WHERE book_id = ? AND unapplied_cents > 0 AND julianday(?) - julianday(receipt_date) > 90
    `).get(String(bookId), asOf);
    return {
      unappliedCashOver15Days: { count: Number(unapplied.count || 0), cents: Number(unapplied.cents || 0) },
      openCreditMemos: { count: Number(creditMemos.count || 0), cents: Number(creditMemos.cents || 0) },
      openDisputes: { count: Number(disputes.count || 0), cents: Number(disputes.cents || 0) },
      agedUnappliedCashOver90Days: { count: Number(agedUnapplied.count || 0), cents: Number(agedUnapplied.cents || 0) },
    };
  }

  function createSecurityInstrument(input = {}) {
    const customer = getCustomer(input.customerId, input.bookId || 'default');
    const type = String(input.instrumentType || '').toUpperCase();
    if (!['DEPOSIT', 'GUARANTEE', 'LETTER_OF_CREDIT', 'SECURITY_INTEREST', 'CREDIT_INSURANCE'].includes(type)) {
      throw new ReceivablesError('Unsupported credit security instrument type.', 400, 'INVALID_SECURITY_INSTRUMENT');
    }
    const amount = cents(input.amountCents || 0, 'amountCents');
    const effectiveDate = input.effectiveDate ? validDate(input.effectiveDate, 'effectiveDate') : null;
    const expiryDate = input.expiryDate ? validDate(input.expiryDate, 'expiryDate') : null;
    if (effectiveDate && expiryDate && expiryDate < effectiveDate) throw new ReceivablesError('Instrument expiry must be after its effective date.', 400, 'INVALID_INSTRUMENT_DATES');
    const info = db.prepare(`
      INSERT INTO ar_security_instruments (customer_id, instrument_type, reference, provider, amount_cents, effective_date, expiry_date, metadata_json)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run(customer.id, type, String(input.reference || ''), String(input.provider || ''), amount, effectiveDate, expiryDate, JSON.stringify(input.metadata || {}));
    return db.prepare('SELECT * FROM ar_security_instruments WHERE id = ?').get(Number(info.lastInsertRowid));
  }

  function listSecurityInstruments({ customerId, bookId = 'default' } = {}) {
    if (customerId) getCustomer(customerId, bookId);
    return customerId
      ? db.prepare('SELECT s.* FROM ar_security_instruments s JOIN ar_customers c ON c.id = s.customer_id WHERE c.book_id = ? AND s.customer_id = ? ORDER BY s.expiry_date').all(String(bookId), Number(customerId))
      : db.prepare('SELECT s.* FROM ar_security_instruments s JOIN ar_customers c ON c.id = s.customer_id WHERE c.book_id = ? ORDER BY s.expiry_date').all(String(bookId));
  }

  function getPortfolioAnalysis({ bookId = 'default', asOfDate = utcNowIso().slice(0, 10), persistSegments = false } = {}) {
    const asOf = validDate(asOfDate, 'asOfDate');
    const rows = db.prepare(`
      SELECT c.id, c.legal_name, c.segment, c.risk_class,
        COALESCE(SUM(CASE WHEN i.status IN ('ISSUED','PARTIALLY_PAID') AND i.invoice_type != 'CREDIT_MEMO' AND i.is_disputed = 0 AND i.issue_date <= ? THEN i.balance_cents ELSE 0 END), 0) AS open_ar
      FROM ar_customers c LEFT JOIN ar_invoices i ON i.customer_id = c.id AND i.book_id = c.book_id
      WHERE c.book_id = ? GROUP BY c.id ORDER BY open_ar DESC, c.legal_name
    `).all(asOf, String(bookId));
    const total = rows.reduce((sum, row) => sum + Number(row.open_ar), 0);
    let cumulative = 0;
    const ranked = rows.map((row, index) => {
      const exposure = Number(row.open_ar);
      cumulative += exposure;
      const share = total > 0 ? cumulative / total : 0;
      const segment = exposure <= 0 ? 'D' : (share <= 0.8 || index === 0 && rows.length === 1 ? 'A' : share <= 0.95 ? 'B' : 'C');
      if (persistSegments && row.segment !== segment) db.prepare('UPDATE ar_customers SET segment = ? WHERE id = ?').run(segment, Number(row.id));
      return { customerId: Number(row.id), customerName: row.legal_name, exposureCents: exposure, shareOfPortfolio: total > 0 ? exposure / total : 0, cumulativeShare: share, segment, riskClass: row.risk_class };
    });
    return {
      asOfDate: asOf, totalOpenArCents: total, customers: ranked,
      segments: ['A', 'B', 'C', 'D'].map((segment) => ({
        segment, customerCount: ranked.filter((r) => r.segment === segment).length,
        exposureCents: ranked.filter((r) => r.segment === segment).reduce((sum, r) => sum + r.exposureCents, 0),
      })),
    };
  }

  function calculateBadDebtProvisions({ bookId = 'default', period, riskRatesBps = {}, specificReserves = [] } = {}, actor = null) {
    const cleanPeriod = String(period || '').slice(0, 7);
    if (!/^\d{4}-\d{2}$/.test(cleanPeriod)) throw new ReceivablesError('period must be YYYY-MM.', 400, 'INVALID_PROVISION_PERIOD');
    const periodEnd = new Date(Date.UTC(Number(cleanPeriod.slice(0, 4)), Number(cleanPeriod.slice(5, 7)), 0)).toISOString().slice(0, 10);
    const posted = db.prepare("SELECT COUNT(*) AS n FROM ar_bad_debt_provisions WHERE book_id = ? AND period = ? AND status = 'POSTED'").get(String(bookId), cleanPeriod);
    if (Number(posted.n || 0) > 0) throw new ReceivablesError('A posted reserve period cannot be recalculated.', 409, 'PROVISION_PERIOD_LOCKED');
    const rates = { LOW: 100, STANDARD: 300, ELEVATED: 1000, HIGH: 2500, RESTRICTED: 5000, ...riskRatesBps };
    const specificCustomerIds = specificReserves.map((item) => Number(getCustomer(item.customerId, bookId).id));
    const excludedSql = specificCustomerIds.length ? ` AND c.id NOT IN (${specificCustomerIds.map(() => '?').join(',')})` : '';
    const balances = db.prepare(`
      SELECT c.risk_class, COALESCE(SUM(i.balance_cents), 0) AS basis
      FROM ar_customers c JOIN ar_invoices i ON i.customer_id = c.id
      WHERE c.book_id = ? AND i.book_id = ? AND i.status IN ('ISSUED','PARTIALLY_PAID')
        AND i.is_disputed = 0 AND i.issue_date <= ? ${excludedSql}
      GROUP BY c.risk_class
    `).all(String(bookId), String(bookId), periodEnd, ...specificCustomerIds);
    const provisions = balances.map((row) => {
      const rate = Number(rates[row.risk_class] ?? 0);
      if (!Number.isInteger(rate) || rate < 0 || rate > 10000) throw new ReceivablesError(`Invalid reserve rate for ${row.risk_class}.`, 400, 'INVALID_RESERVE_RATE');
      const basis = Number(row.basis || 0);
      return { riskClass: row.risk_class, basisCents: basis, lossRateBps: rate, reserveCents: Math.floor(basis * rate / 10000) };
    });
    for (const specific of specificReserves) {
      const customer = getCustomer(specific.customerId, bookId);
      provisions.push({
        riskClass: 'SPECIFIC', customerId: Number(customer.id),
        basisCents: cents(specific.basisCents, 'specific basisCents'),
        lossRateBps: 10000,
        reserveCents: cents(specific.reserveCents, 'specific reserveCents'),
      });
    }
    withTransaction(db, () => {
      db.prepare("DELETE FROM ar_bad_debt_provisions WHERE book_id = ? AND period = ? AND status = 'DRAFT'").run(String(bookId), cleanPeriod);
      const insert = db.prepare(`
        INSERT INTO ar_bad_debt_provisions (book_id, period, risk_class, customer_id, reserve_cents, basis_cents, loss_rate_bps, status, created_by)
        VALUES (?, ?, ?, ?, ?, ?, ?, 'DRAFT', ?)
      `);
      for (const p of provisions) insert.run(String(bookId), cleanPeriod, p.riskClass, p.customerId || null, p.reserveCents, p.basisCents, p.lossRateBps, String(actor?.username || ''));
    });
    const persisted = db.prepare("SELECT * FROM ar_bad_debt_provisions WHERE book_id = ? AND period = ? AND status = 'DRAFT' ORDER BY risk_class, customer_id").all(String(bookId), cleanPeriod);
    return { period: cleanPeriod, periodEnd, provisions: persisted, totalReserveCents: provisions.reduce((sum, p) => sum + p.reserveCents, 0) };
  }

  function postBadDebtProvision({ provisionId, bookId = 'default', ledgerId = 1, entityId = 'default', requestId = '' } = {}) {
    const provision = db.prepare("SELECT * FROM ar_bad_debt_provisions WHERE id = ? AND book_id = ? AND status = 'DRAFT'").get(Number(provisionId), String(bookId));
    if (!provision) throw new ReceivablesError('Draft bad-debt provision not found.', 404, 'PROVISION_NOT_FOUND');
    if (Number(provision.reserve_cents) <= 0) throw new ReceivablesError('Zero-value provisions do not need posting.', 400, 'ZERO_PROVISION');
    const idem = `ar:${bookId}:provision:${provision.id}:posted`;
    withTransaction(db, () => {
      db.prepare("UPDATE ar_bad_debt_provisions SET status = 'PENDING_POSTING' WHERE id = ?").run(Number(provision.id));
      enqueueOutboxEvent({
        idempotencyKey: idem, requestId, eventType: 'AR_BAD_DEBT_PROVISION', aggregateId: Number(provision.id),
        bookId, ledgerId, entityId, effectiveDate: `${provision.period}-${String(new Date(Date.UTC(Number(provision.period.slice(0,4)), Number(provision.period.slice(5,7)), 0)).getUTCDate()).padStart(2, '0')}`,
        externalRef: `AR-ALLOWANCE-${provision.period}`, description: `Bad debt allowance provision ${provision.risk_class}`,
        payload: { provisionId: Number(provision.id), amountCents: Number(provision.reserve_cents), customerId: provision.customer_id || null },
      });
    });
    return { provisionId: Number(provision.id), status: 'PENDING_POSTING', idempotencyKey: idem };
  }

  function requestWriteOff({ invoiceId, bookId = 'default', amountCents, reason, actor = null } = {}) {
    const invoice = getInvoice(invoiceId, bookId);
    const amount = cents(amountCents, 'amountCents', { allowZero: false });
    const cleanReason = String(reason || '').trim();
    if (amount > Number(invoice.balance_cents) || !['ISSUED', 'PARTIALLY_PAID'].includes(invoice.status)) {
      throw new ReceivablesError('Write-off amount exceeds the open invoice balance.', 409, 'INVALID_WRITE_OFF_AMOUNT');
    }
    if (cleanReason.length < 10) throw new ReceivablesError('Write-off request requires a documented reason.', 400, 'WRITE_OFF_REASON_REQUIRED');
    const info = db.prepare(`
      INSERT INTO ar_writeoff_requests (book_id, invoice_id, amount_cents, reason, requested_by)
      VALUES (?, ?, ?, ?, ?)
    `).run(String(bookId), Number(invoiceId), amount, cleanReason, String(actor?.username || ''));
    return db.prepare('SELECT * FROM ar_writeoff_requests WHERE id = ?').get(Number(info.lastInsertRowid));
  }

  function approveWriteOff({ requestId, approvalReason, actor = null, ledgerId = 1, entityId = 'default', requestTraceId = '' } = {}) {
    const reason = String(approvalReason || '').trim();
    if (reason.length < 10) throw new ReceivablesError('Write-off approval requires a documented reason.', 400, 'WRITE_OFF_APPROVAL_REASON_REQUIRED');
    const request = db.prepare("SELECT * FROM ar_writeoff_requests WHERE id = ? AND status = 'REQUESTED'").get(Number(requestId));
    if (!request) throw new ReceivablesError('Write-off request not found.', 404, 'WRITE_OFF_REQUEST_NOT_FOUND');
    const allowance = Number(db.prepare("SELECT COALESCE(SUM(reserve_cents),0) AS n FROM ar_bad_debt_provisions WHERE book_id = ? AND status = 'POSTED'").get(String(request.book_id)).n || 0);
    const previouslyWrittenOff = Number(db.prepare("SELECT COALESCE(SUM(amount_cents),0) AS n FROM ar_writeoff_requests WHERE book_id = ? AND status = 'POSTED'").get(String(request.book_id)).n || 0);
    if (Number(request.amount_cents) > allowance - previouslyWrittenOff) {
      throw new ReceivablesError('Approved write-off exceeds the available allowance for doubtful accounts.', 409, 'ALLOWANCE_INSUFFICIENT');
    }
    const invoice = getInvoice(request.invoice_id, request.book_id);
    if (!['ISSUED', 'PARTIALLY_PAID'].includes(invoice.status) || Number(request.amount_cents) > Number(invoice.balance_cents)) {
      throw new ReceivablesError('Invoice balance changed after the write-off request; review and resubmit.', 409, 'WRITE_OFF_BALANCE_CHANGED');
    }
    const idem = `ar:${request.book_id}:writeoff:${request.id}:approved`;
    withTransaction(db, () => {
      db.prepare("UPDATE ar_writeoff_requests SET status = 'PENDING_POSTING', approved_by = ?, approval_reason = ? WHERE id = ?")
        .run(String(actor?.username || ''), reason, Number(request.id));
      enqueueOutboxEvent({
        idempotencyKey: idem, requestId: requestTraceId, eventType: 'AR_WRITE_OFF', aggregateId: Number(request.id),
        bookId: request.book_id, ledgerId, entityId, effectiveDate: utcNowIso().slice(0, 10),
        externalRef: invoice.invoice_number, description: `Approved bad-debt write-off ${invoice.invoice_number}`,
        payload: { writeOffRequestId: Number(request.id), invoiceId: Number(invoice.id), customerId: Number(invoice.customer_id), amountCents: Number(request.amount_cents), receivableType: invoice.receivable_type },
      });
    });
    return { requestId: Number(request.id), status: 'PENDING_POSTING', idempotencyKey: idem };
  }

  function listWriteOffRequests({ bookId = 'default', status = null } = {}) {
    return status
      ? db.prepare('SELECT w.*, i.invoice_number FROM ar_writeoff_requests w JOIN ar_invoices i ON i.id = w.invoice_id WHERE w.book_id = ? AND w.status = ? ORDER BY w.id DESC').all(String(bookId), String(status).toUpperCase())
      : db.prepare('SELECT w.*, i.invoice_number FROM ar_writeoff_requests w JOIN ar_invoices i ON i.id = w.invoice_id WHERE w.book_id = ? ORDER BY w.id DESC').all(String(bookId));
  }

  function getCustomerStatement({ customerId, bookId = 'default', startDate, endDate } = {}) {
    const customer = getCustomer(customerId, bookId);
    const start = validDate(startDate, 'startDate');
    const end = validDate(endDate, 'endDate');
    if (end < start) throw new ReceivablesError('Statement endDate must be on or after startDate.', 400, 'INVALID_STATEMENT_PERIOD');
    const opening = Number(db.prepare(`
      SELECT COALESCE(SUM(amount_cents), 0) AS n FROM ar_subledger_movements
      WHERE book_id = ? AND customer_id = ? AND event_date < ?
    `).get(String(bookId), Number(customerId), start).n || 0);
    const rows = db.prepare(`
      SELECT m.*, i.invoice_number
      FROM ar_subledger_movements m LEFT JOIN ar_invoices i ON i.id = m.invoice_id
      WHERE m.book_id = ? AND m.customer_id = ? AND m.event_date BETWEEN ? AND ?
      ORDER BY m.event_date, m.id
    `).all(String(bookId), Number(customerId), start, end);
    let balance = opening;
    const transactions = rows.map((row) => {
      balance += Number(row.amount_cents);
      return {
        date: row.event_date, type: row.movement_type,
        reference: row.invoice_number || row.event_idempotency_key,
        debitCents: Math.max(0, Number(row.amount_cents)),
        creditCents: Math.max(0, -Number(row.amount_cents)),
        amountCents: Number(row.amount_cents), runningBalanceCents: balance,
      };
    });
    const receipts = db.prepare(`
      SELECT receipt_number, receipt_date, total_cents, unapplied_cents, status
      FROM ar_receipts WHERE book_id = ? AND customer_id = ? AND receipt_date BETWEEN ? AND ?
      ORDER BY receipt_date, id
    `).all(String(bookId), Number(customerId), start, end);
    return {
      customer: { id: Number(customer.id), code: customer.customer_code, name: customer.legal_name, currency: customer.currency },
      period: { startDate: start, endDate: end },
      openingBalanceCents: opening, transactions, receipts,
      closingBalanceCents: balance,
    };
  }

  function getMetrics({ bookId = 'default', startDate, endDate } = {}) {
    const start = validDate(startDate, 'startDate');
    const end = validDate(endDate, 'endDate');
    if (end < start) throw new ReceivablesError('endDate must be on or after startDate.', 400, 'INVALID_REPORT_PERIOD');
    const days = Math.floor((Date.parse(`${end}T00:00:00Z`) - Date.parse(`${start}T00:00:00Z`)) / 86400000) + 1;
    const beginning = Number(db.prepare('SELECT COALESCE(SUM(amount_cents), 0) AS n FROM ar_subledger_movements WHERE book_id = ? AND event_date < ?').get(String(bookId), start).n || 0);
    const ending = Number(db.prepare('SELECT COALESCE(SUM(amount_cents), 0) AS n FROM ar_subledger_movements WHERE book_id = ? AND event_date <= ?').get(String(bookId), end).n || 0);
    const sales = db.prepare(`
      SELECT COALESCE(SUM(amount_cents), 0) AS cents, COUNT(*) AS invoice_count
      FROM ar_subledger_movements
      WHERE book_id = ? AND event_date BETWEEN ? AND ? AND is_credit_sale = 1
    `).get(String(bookId), start, end);
    const quality = db.prepare(`
      SELECT COUNT(*) AS n FROM ar_subledger_movements
      WHERE book_id = ? AND event_date BETWEEN ? AND ? AND movement_type = 'AR_CREDIT_MEMO_POSTED' AND is_error_credit_memo = 1
    `).get(String(bookId), start, end);
    const writeOff = db.prepare(`
      SELECT COALESCE(SUM(ABS(amount_cents)), 0) AS cents FROM ar_subledger_movements
      WHERE book_id = ? AND event_date BETWEEN ? AND ? AND movement_type = 'AR_WRITE_OFF'
    `).get(String(bookId), start, end);
    const currentRow = db.prepare(`
      SELECT COALESCE(SUM(invoice_balance), 0) AS cents FROM (
        SELECT i.id, COALESCE(SUM(m.amount_cents), 0) AS invoice_balance
        FROM ar_invoices i JOIN ar_subledger_movements m ON m.invoice_id = i.id
        WHERE i.book_id = ? AND i.due_date >= ? AND m.event_date <= ?
        GROUP BY i.id
      ) WHERE invoice_balance > 0
    `).get(String(bookId), end, end);
    const creditSales = Number(sales.cents || 0);
    const invoiceCount = Number(sales.invoice_count || 0);
    const errorCreditMemos = Number(quality.n || 0);
    const currentAr = Number(currentRow.cents || 0);
    const dailySales = creditSales > 0 ? creditSales / days : 0;
    const averageAr = (beginning + ending) / 2;
    const ceiDenominator = beginning + dailySales - currentAr;
    const metrics = {
      period: { startDate: start, endDate: end, days },
      beginningArCents: beginning,
      endingArCents: ending,
      currentArCents: currentAr,
      creditSalesCents: creditSales,
      invoiceCount,
      dsoDays: dailySales > 0 ? Number((averageAr / dailySales).toFixed(2)) : null,
      bpdsoDays: creditSales > 0 ? Number((currentAr * days / creditSales).toFixed(2)) : null,
      ceiPercent: ceiDenominator > 0 ? Number((((beginning + dailySales - ending) / ceiDenominator) * 100).toFixed(2)) : null,
      bqiPercent: invoiceCount > 0 ? Number((errorCreditMemos / invoiceCount * 100).toFixed(2)) : null,
      errorCreditMemos,
      badDebtWriteOffsCents: Number(writeOff.cents || 0),
      badDebtPercent: creditSales > 0 ? Number((Number(writeOff.cents || 0) / creditSales * 100).toFixed(2)) : null,
    };
    return metrics;
  }

  function getControlBalancesForSlug(slug, { asOfDate = utcNowIso().slice(0, 10), ledgerId = 1, moduleGuid = null } = {}) {
    const bookId = String(ledgerId ?? 'default');
    const asOf = String(asOfDate).slice(0, 10);
    const tradeRow = db.prepare(`
      SELECT COALESCE(SUM(CASE WHEN invoice_type = 'CREDIT_MEMO' THEN -balance_cents ELSE balance_cents END), 0) AS balance, COUNT(*) AS cnt
      FROM ar_invoices WHERE book_id = ? AND status IN ('ISSUED','PARTIALLY_PAID') AND receivable_type = 'TRADE' AND issue_date <= ?
    `).get(bookId, asOf);
    const otherRow = db.prepare(`
      SELECT COALESCE(SUM(CASE WHEN invoice_type = 'CREDIT_MEMO' THEN -balance_cents ELSE balance_cents END), 0) AS balance, COUNT(*) AS cnt
      FROM ar_invoices WHERE book_id = ? AND status IN ('ISSUED','PARTIALLY_PAID') AND receivable_type = 'OTHER' AND issue_date <= ?
    `).get(bookId, asOf);
    const unapplied = db.prepare(`
      SELECT COALESCE(SUM(unapplied_cents), 0) AS balance, COUNT(*) AS cnt
      FROM ar_receipts WHERE book_id = ? AND status IN ('UNAPPLIED','PARTIALLY_APPLIED') AND receipt_date <= ?
    `).get(bookId, asOf);
    const allowance = db.prepare(`
      SELECT
        COALESCE((SELECT SUM(reserve_cents) FROM ar_bad_debt_provisions WHERE book_id = ? AND status = 'POSTED' AND period <= ?), 0)
        - COALESCE((SELECT SUM(amount_cents) FROM ar_writeoff_requests WHERE book_id = ? AND status = 'POSTED' AND substr(created_at, 1, 10) <= ?), 0) AS balance,
        (SELECT COUNT(*) FROM ar_bad_debt_provisions WHERE book_id = ? AND status = 'POSTED' AND period <= ?) AS cnt
    `).get(bookId, asOf.slice(0, 7), bookId, asOf, bookId, asOf.slice(0, 7));
    const pending = db.prepare("SELECT COUNT(*) AS cnt FROM ar_events_outbox WHERE book_id = ? AND status IN ('pending','failed') AND effective_date <= ?").get(bookId, asOf);
    const pendingCount = Number(pending.cnt || 0);
    const makeBalance = (controlAccountRole, amount, count) => ({
      controlAccountRole, subledgerBalanceCents: amount,
      subledgerBalance: Number((amount / 100).toFixed(2)), activeContractCount: count,
      pendingOutboxCount: pendingCount, pendingOutboxNetCents: 0, pendingOutboxNetAmount: 0,
    });
    return {
      asOfDate: asOf, moduleKey: 'entry.receivables', moduleGuid, ledgerId: Number(ledgerId),
      balances: [
        makeBalance('ACCOUNTS_RECEIVABLE', Number(tradeRow.balance || 0), Number(tradeRow.cnt || 0)),
        makeBalance('OTHER_RECEIVABLES', Number(otherRow.balance || 0), Number(otherRow.cnt || 0)),
        makeBalance('UNAPPLIED_CUSTOMER_CASH', Number(unapplied.balance || 0), Number(unapplied.cnt || 0)),
        makeBalance('ALLOWANCE_FOR_DOUBTFUL_ACCOUNTS', Number(allowance.balance || 0), Number(allowance.cnt || 0)),
      ],
    };
  }

  function bookIdFromInvoice(invoiceId) {
    return db.prepare('SELECT book_id FROM ar_invoices WHERE id = ?').get(Number(invoiceId))?.book_id || 'default';
  }

  async function dispatchReceivablesOutbox({ erpBooksBaseUrl, authHeaders = {}, moduleGuid = null, fetchImpl = globalThis.fetch, limit = 25 } = {}) {
    return dispatchSharedOutbox(db, {
      tableName: 'ar_events_outbox', sourceSystem: 'entry.receivables', requestPrefix: 'req_ar',
      erpBooksBaseUrl, authHeaders, moduleGuid, fetchImpl, limit,
      onPosted: (evt, payload, body) => {
        // The shared dispatcher invokes onPosted inside its transaction.
        if (evt.event_type === 'AR_RECEIPT_RECORDED') {
          db.prepare(`UPDATE ar_receipts SET status = 'UNAPPLIED', gl_event_id = ? WHERE id = ? AND status = 'PENDING_POSTING'`)
            .run(Number(body.journalEntryId || 0), Number(payload.receiptId));
          return;
        }
        if (payload.applicationId && payload.receiptId && payload.invoiceId && payload.appliedCents !== undefined) {
          if (evt.event_type === 'AR_CASH_APPLICATION_REVERSED') {
            const amount = Number(payload.amountCents || 0);
            db.prepare(`UPDATE ar_invoices SET balance_cents = balance_cents + ?, status = CASE WHEN balance_cents + ? >= total_cents THEN 'ISSUED' ELSE 'PARTIALLY_PAID' END WHERE id = ?`)
              .run(amount, amount, Number(payload.invoiceId));
            db.prepare(`UPDATE ar_receipts SET unapplied_cents = unapplied_cents + ?, status = CASE WHEN unapplied_cents + ? >= total_cents THEN 'UNAPPLIED' ELSE 'PARTIALLY_APPLIED' END WHERE id = ?`)
              .run(Number(payload.appliedCents || 0), Number(payload.appliedCents || 0), Number(payload.receiptId));
            db.prepare(`UPDATE ar_receipt_applications SET posting_status = 'REVERSED', reversed_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now') WHERE id = ?`)
              .run(Number(payload.applicationId));
            if (payload.paymentPlanInstallmentId) {
              const installmentId = Number(payload.paymentPlanInstallmentId);
              db.prepare(`
                UPDATE ar_payment_plan_installments
                SET paid_cents = MAX(0, paid_cents - ?),
                  status = CASE WHEN paid_cents - ? <= 0 THEN 'SCHEDULED' ELSE 'PARTIAL' END
                WHERE id = ?
              `).run(Number(payload.appliedCents || 0), Number(payload.appliedCents || 0), installmentId);
              db.prepare("UPDATE ar_payment_plans SET status = 'ACTIVE' WHERE id = (SELECT plan_id FROM ar_payment_plan_installments WHERE id = ?)").run(installmentId);
            }
            const invoice = db.prepare('SELECT book_id, customer_id FROM ar_invoices WHERE id = ?').get(Number(payload.invoiceId));
            db.prepare(`
              INSERT OR IGNORE INTO ar_subledger_movements (book_id, event_idempotency_key, movement_type, event_date, customer_id, invoice_id, amount_cents)
              VALUES (?, ?, 'AR_CASH_APPLICATION_REVERSED', ?, ?, ?, ?)
            `).run(String(invoice.book_id), evt.idempotency_key, evt.effective_date, Number(invoice.customer_id), Number(payload.invoiceId), amount);
          } else {
            const reduction = Number(payload.amountCents || 0);
            db.prepare(`UPDATE ar_invoices SET balance_cents = MAX(0, balance_cents - ?), status = CASE WHEN balance_cents - ? <= 0 THEN 'PAID' ELSE 'PARTIALLY_PAID' END WHERE id = ?`)
              .run(reduction, reduction, Number(payload.invoiceId));
            db.prepare(`UPDATE ar_receipts SET unapplied_cents = MAX(0, unapplied_cents - ?), status = CASE WHEN unapplied_cents - ? <= 0 THEN 'APPLIED' ELSE 'PARTIALLY_APPLIED' END WHERE id = ?`)
              .run(Number(payload.appliedCents || 0), Number(payload.appliedCents || 0), Number(payload.receiptId));
            db.prepare(`UPDATE ar_receipt_applications SET posting_status = 'POSTED' WHERE id = ?`)
              .run(Number(payload.applicationId));
            if (payload.paymentPlanInstallmentId) {
              const installmentId = Number(payload.paymentPlanInstallmentId);
              db.prepare(`
                UPDATE ar_payment_plan_installments
                SET paid_cents = MIN(amount_cents, paid_cents + ?),
                  status = CASE WHEN paid_cents + ? >= amount_cents THEN 'PAID' ELSE 'PARTIAL' END
                WHERE id = ?
              `).run(Number(payload.appliedCents || 0), Number(payload.appliedCents || 0), installmentId);
              db.prepare(`
                UPDATE ar_payment_plans SET status = 'COMPLETED'
                WHERE id = (SELECT plan_id FROM ar_payment_plan_installments WHERE id = ?)
                  AND NOT EXISTS (SELECT 1 FROM ar_payment_plan_installments WHERE plan_id = (SELECT plan_id FROM ar_payment_plan_installments WHERE id = ?) AND status != 'PAID')
              `).run(installmentId, installmentId);
            }
            const invoiceForMovement = db.prepare('SELECT book_id, customer_id FROM ar_invoices WHERE id = ?').get(Number(payload.invoiceId));
            db.prepare(`
              INSERT OR IGNORE INTO ar_subledger_movements (book_id, event_idempotency_key, movement_type, event_date, customer_id, invoice_id, amount_cents)
              VALUES (?, ?, 'AR_CASH_APPLIED', ?, ?, ?, ?)
            `).run(String(invoiceForMovement.book_id), evt.idempotency_key, evt.effective_date, Number(invoiceForMovement.customer_id), Number(payload.invoiceId), -reduction);
            if (Number(payload.deductionCents || 0) > 0) {
              const invoice = db.prepare('SELECT customer_id FROM ar_invoices WHERE id = ?').get(Number(payload.invoiceId));
              const receipt = db.prepare('SELECT book_id, receipt_date FROM ar_receipts WHERE id = ?').get(Number(payload.receiptId));
              db.prepare('UPDATE ar_invoices SET is_disputed = 1 WHERE id = ?').run(Number(payload.invoiceId));
              db.prepare(`
                INSERT INTO ar_disputes (book_id, customer_id, invoice_id, receipt_id, dispute_type, reason_code, amount_cents, assigned_dept, sla_due_date, status)
                VALUES (?, ?, ?, ?, 'DEDUCTION', ?, ?, 'AR', ?, 'OPEN')
              `).run(String(receipt.book_id), Number(invoice.customer_id), Number(payload.invoiceId), Number(payload.receiptId),
                String(payload.reasonCode || 'OTHER'), Number(payload.deductionCents), addDays(receipt.receipt_date, 10));
            }
            const remainingInvoice = db.prepare('SELECT balance_cents FROM ar_invoices WHERE id = ?').get(Number(payload.invoiceId));
            if (Number(remainingInvoice?.balance_cents || 0) === 0) {
              db.prepare(`UPDATE ar_disputes SET status = 'CLOSED', resolution_type = 'CASH_CLEARED', resolved_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now') WHERE invoice_id = ? AND status IN ('OPEN','IN_REVIEW')`)
                .run(Number(payload.invoiceId));
            }
          }
          return;
        }
        if (evt.event_type === 'AR_BAD_DEBT_PROVISION') {
          db.prepare(`UPDATE ar_bad_debt_provisions SET status = 'POSTED', gl_event_id = ? WHERE id = ? AND status = 'PENDING_POSTING'`)
            .run(Number(body.journalEntryId || 0), Number(payload.provisionId));
          return;
        }
        if (evt.event_type === 'AR_WRITE_OFF') {
          const amount = Number(payload.amountCents || 0);
          db.prepare(`UPDATE ar_invoices SET balance_cents = MAX(0, balance_cents - ?), status = CASE WHEN balance_cents - ? <= 0 THEN 'PAID' ELSE 'PARTIALLY_PAID' END, is_disputed = CASE WHEN balance_cents - ? <= 0 THEN 0 ELSE is_disputed END WHERE id = ?`)
            .run(amount, amount, amount, Number(payload.invoiceId));
          db.prepare(`UPDATE ar_writeoff_requests SET status = 'POSTED', gl_event_id = ? WHERE id = ? AND status = 'PENDING_POSTING'`)
            .run(Number(body.journalEntryId || 0), Number(payload.writeOffRequestId));
          db.prepare(`
            INSERT OR IGNORE INTO ar_subledger_movements (book_id, event_idempotency_key, movement_type, event_date, customer_id, invoice_id, amount_cents)
            VALUES (?, ?, 'AR_WRITE_OFF', ?, ?, ?, ?)
          `).run(String(bookIdFromInvoice(payload.invoiceId)), evt.idempotency_key, evt.effective_date, Number(payload.customerId), Number(payload.invoiceId), -amount);
          const remaining = db.prepare('SELECT balance_cents FROM ar_invoices WHERE id = ?').get(Number(payload.invoiceId));
          if (Number(remaining?.balance_cents || 0) === 0) {
            db.prepare(`UPDATE ar_disputes SET status = 'CLOSED', resolution_type = 'WRITE_OFF_POSTED', resolved_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now') WHERE invoice_id = ? AND status IN ('OPEN','IN_REVIEW')`)
              .run(Number(payload.invoiceId));
          }
          return;
        }
        const invoiceId = Number(payload?.invoiceId || 0);
        if (!invoiceId) return;
        if (payload.invoiceType === 'CREDIT_MEMO') {
          db.prepare(`UPDATE ar_invoices SET status = 'PAID', balance_cents = 0, gl_event_id = ?, issued_at = ? WHERE id = ? AND status = 'PENDING_POSTING'`)
            .run(Number(body.journalEntryId || 0), evt.effective_date, invoiceId);
          if (payload.relatedInvoiceId) {
            const amount = Number(payload.amountCents || 0);
            db.prepare(`UPDATE ar_invoices SET balance_cents = MAX(0, balance_cents - ?), status = CASE WHEN balance_cents - ? <= 0 THEN 'PAID' ELSE 'PARTIALLY_PAID' END, is_disputed = CASE WHEN balance_cents - ? <= 0 THEN 0 ELSE is_disputed END WHERE id = ? AND status IN ('ISSUED','PARTIALLY_PAID')`)
              .run(amount, amount, amount, Number(payload.relatedInvoiceId));
            const remaining = db.prepare('SELECT balance_cents FROM ar_invoices WHERE id = ?').get(Number(payload.relatedInvoiceId));
            if (Number(remaining?.balance_cents || 0) === 0) {
              db.prepare(`UPDATE ar_disputes SET status = 'CLOSED', resolution_type = 'CREDIT_MEMO_POSTED', resolved_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now') WHERE invoice_id = ? AND status IN ('OPEN','IN_REVIEW')`)
                .run(Number(payload.relatedInvoiceId));
            }
          }
          db.prepare(`
            INSERT OR IGNORE INTO ar_subledger_movements (book_id, event_idempotency_key, movement_type, event_date, customer_id, invoice_id, amount_cents, is_error_credit_memo)
            VALUES (?, ?, 'AR_CREDIT_MEMO_POSTED', ?, ?, ?, ?, ?)
          `).run(String(bookIdFromInvoice(invoiceId)), evt.idempotency_key, evt.effective_date, Number(payload.customerId), invoiceId,
            -Number(payload.amountCents || 0), payload.isErrorCreditMemo ? 1 : 0);
        } else {
          db.prepare(`UPDATE ar_invoices SET status = 'ISSUED', gl_event_id = ?, issued_at = ? WHERE id = ? AND status = 'PENDING_POSTING'`)
            .run(Number(body.journalEntryId || 0), evt.effective_date, invoiceId);
          db.prepare(`
            INSERT OR IGNORE INTO ar_subledger_movements (book_id, event_idempotency_key, movement_type, event_date, customer_id, invoice_id, amount_cents, is_credit_sale)
            VALUES (?, ?, 'AR_INVOICE_POSTED', ?, ?, ?, ?, 1)
          `).run(String(bookIdFromInvoice(invoiceId)), evt.idempotency_key, evt.effective_date, Number(payload.customerId), invoiceId, Number(payload.amountCents || 0));
        }
      },
    });
  }

  return { createCustomer, listCustomers, getCustomer, setCreditHold, getCreditExposure, createInvoice, getInvoice, issueInvoice, listInvoices, recordReceipt, listUnappliedReceipts, applyReceipt, reverseReceiptApplication, createDispute, listDisputes, addDisputeAttachment, resolveDispute, recordCollectionActivity, getCollectionsQueue, runDunning, getDunningQueue, getMissedPaymentPlanInstallments, createPaymentPlan, listPaymentPlans, approvePaymentPlan, getCreditReviewQueue, getExpiringSecurityInstruments, getClutterSummary, getCustomerStatement, createSecurityInstrument, listSecurityInstruments, getPortfolioAnalysis, calculateBadDebtProvisions, postBadDebtProvision, requestWriteOff, approveWriteOff, listWriteOffRequests, getAging, getMetrics, getControlBalancesForSlug, dispatchReceivablesOutbox };
}
