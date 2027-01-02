/**
 * Industry-Neutral Commercial Transaction Lifecycle Service (#27).
 *
 * Bridges pre-accounting commercial commitments & fulfilment to Entry.Books:
 * - Sales (O2C): Quotes -> Acceptance -> Sales Orders -> Partial/Full Delivery
 *   -> Customer Invoice / Deposit / Credit Note -> Entry.Books GL posting.
 * - Purchasing (P2P): Purchase Requests -> 4-Eyes Approval -> Purchase Orders
 *   -> Partial Goods Received (with backorder tracking) -> 3-Way Match.
 */

import { utcNowIso, withTransaction } from '../../../packages/shared-runtime/index.js';
import { formatCentsToDecimal } from '../ledger/accounting-helpers.js';

export class CommercialError extends Error {
  constructor(message, status = 400, code = 'COMMERCIAL_ERROR') {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export function ensureCommercialSchema(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS commercial_quotes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      ledger_id INTEGER NOT NULL DEFAULT 1,
      quote_number TEXT NOT NULL,
      customer_name TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      quantity INTEGER NOT NULL DEFAULT 1 CHECK (quantity > 0),
      unit_price_cents INTEGER NOT NULL CHECK (unit_price_cents >= 0),
      subtotal_cents INTEGER NOT NULL CHECK (subtotal_cents >= 0),
      tax_cents INTEGER NOT NULL DEFAULT 0 CHECK (tax_cents >= 0),
      total_cents INTEGER NOT NULL CHECK (total_cents >= 0),
      department_id INTEGER,
      project_id INTEGER,
      status TEXT NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT', 'SENT', 'ACCEPTED', 'CONVERTED', 'REJECTED')),
      accepted_at TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS commercial_sales_orders (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      ledger_id INTEGER NOT NULL DEFAULT 1,
      order_number TEXT NOT NULL,
      quote_id INTEGER REFERENCES commercial_quotes(id),
      customer_name TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      ordered_qty INTEGER NOT NULL CHECK (ordered_qty > 0),
      delivered_qty INTEGER NOT NULL DEFAULT 0 CHECK (delivered_qty >= 0),
      unit_price_cents INTEGER NOT NULL CHECK (unit_price_cents >= 0),
      subtotal_cents INTEGER NOT NULL CHECK (subtotal_cents >= 0),
      tax_cents INTEGER NOT NULL DEFAULT 0 CHECK (tax_cents >= 0),
      total_cents INTEGER NOT NULL CHECK (total_cents >= 0),
      deposit_cents INTEGER NOT NULL DEFAULT 0 CHECK (deposit_cents >= 0),
      invoiced_cents INTEGER NOT NULL DEFAULT 0 CHECK (invoiced_cents >= 0),
      credited_cents INTEGER NOT NULL DEFAULT 0 CHECK (credited_cents >= 0),
      department_id INTEGER,
      project_id INTEGER,
      status TEXT NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN', 'PARTIALLY_DELIVERED', 'DELIVERED', 'INVOICED', 'CREDITED')),
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS commercial_deliveries (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      sales_order_id INTEGER NOT NULL REFERENCES commercial_sales_orders(id) ON DELETE CASCADE,
      delivery_date TEXT NOT NULL,
      delivered_qty INTEGER NOT NULL CHECK (delivered_qty > 0),
      notes TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS commercial_purchase_requests (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      ledger_id INTEGER NOT NULL DEFAULT 1,
      request_number TEXT NOT NULL,
      requester TEXT NOT NULL,
      supplier_name TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      quantity INTEGER NOT NULL CHECK (quantity > 0),
      unit_cost_cents INTEGER NOT NULL CHECK (unit_cost_cents >= 0),
      total_cents INTEGER NOT NULL CHECK (total_cents >= 0),
      approver TEXT,
      approved_at TEXT,
      status TEXT NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT', 'APPROVED', 'CONVERTED_TO_PO', 'REJECTED')),
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS commercial_purchase_orders (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      ledger_id INTEGER NOT NULL DEFAULT 1,
      po_number TEXT NOT NULL,
      purchase_request_id INTEGER REFERENCES commercial_purchase_requests(id),
      supplier_name TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      ordered_qty INTEGER NOT NULL CHECK (ordered_qty > 0),
      received_qty INTEGER NOT NULL DEFAULT 0 CHECK (received_qty >= 0),
      unit_cost_cents INTEGER NOT NULL CHECK (unit_cost_cents >= 0),
      total_cents INTEGER NOT NULL CHECK (total_cents >= 0),
      matched_invoice_number TEXT,
      matched_invoice_cents INTEGER,
      match_status TEXT NOT NULL DEFAULT 'UNMATCHED' CHECK (match_status IN ('UNMATCHED', 'MATCHED', 'VARIANCE_HOLD')),
      status TEXT NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN', 'PARTIALLY_RECEIVED', 'RECEIVED', 'MATCHED')),
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS commercial_goods_receipts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      purchase_order_id INTEGER NOT NULL REFERENCES commercial_purchase_orders(id) ON DELETE CASCADE,
      receipt_date TEXT NOT NULL,
      received_qty INTEGER NOT NULL CHECK (received_qty > 0),
      notes TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL
    );
  `);
}

function normalizeCommercialDate(value, label, fallbackYmd) {
  const raw = value === undefined || value === null || value === '' ? fallbackYmd : value;
  if (typeof raw !== 'string') {
    throw new CommercialError(`${label} must be an ISO date (YYYY-MM-DD).`, 400, 'INVALID_DATE');
  }
  const trimmed = raw.trim();
  const ymd = trimmed.slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(ymd) || (trimmed.length > 10 && !/^\d{4}-\d{2}-\d{2}T/.test(trimmed))) {
    throw new CommercialError(`${label} must be an ISO date (YYYY-MM-DD).`, 400, 'INVALID_DATE');
  }
  const [year, month, day] = ymd.split('-').map(Number);
  const parsed = new Date(Date.UTC(year, month - 1, day));
  if (
    parsed.getUTCFullYear() !== year ||
    parsed.getUTCMonth() !== month - 1 ||
    parsed.getUTCDate() !== day
  ) {
    throw new CommercialError(`${label} is not a valid calendar date.`, 400, 'INVALID_DATE');
  }
  return ymd;
}

function proportionalTaxCents(amountCents, taxCents, totalCents) {
  if (!taxCents || !totalCents || amountCents <= 0) return 0;
  const numerator = BigInt(amountCents) * BigInt(taxCents);
  const denominator = BigInt(totalCents);
  return Number((numerator * 2n + denominator) / (denominator * 2n));
}

export function createCommercialLifecycleService(db, ledger = null, audit = null) {
  ensureCommercialSchema(db);

  function recordAudit(actor, action, targetType, targetId, targetLabel, details = {}) {
    if (!audit || typeof audit.record !== 'function') return;
    audit.record({
      actor: actor || null,
      action,
      targetType,
      targetId: String(targetId),
      targetLabel: String(targetLabel || ''),
      details,
    });
  }

  function resolveGlAccounts(ledgerId) {
    if (!ledger || typeof ledger.listAccounts !== 'function') {
      throw new CommercialError('Books ledger is unavailable for commercial GL posting.', 503, 'GL_POSTING_UNAVAILABLE');
    }
    const accts = ledger.listAccounts(ledgerId).filter((a) => a.isActive !== false && !a.isArchived);
    const isCashOrBank = (a) =>
      a.type === 'asset' &&
      (a.cashFlowBucket === 'cash' || a.subtype === 'cash_bank') &&
      !/receiv/i.test(`${a.code} ${a.name}`);
    const arAcc = accts.find(
      (a) =>
        a.type === 'asset' &&
        !isCashOrBank(a) &&
        /(accounts?\s*receivable|trade\s*receivables?|debtors?|\bAR\b)/i.test(`${a.code} ${a.name}`)
    );
    if (!arAcc) {
      throw new CommercialError(
        'Accounts Receivable account is required for commercial GL posting.',
        422,
        'GL_ACCOUNT_MISSING'
      );
    }
    const revAcc =
      accts.find((a) => a.type === 'income' && !a.isContra && /sales|revenue|service|operating/i.test(`${a.code} ${a.name}`)) ||
      accts.find((a) => a.type === 'income' && !a.isContra);
    if (!revAcc) {
      throw new CommercialError(
        'Revenue account is required for commercial GL posting.',
        422,
        'GL_ACCOUNT_MISSING'
      );
    }
    const taxLiabAcc = accts.find((a) => a.type === 'liability' && /gst|tax/i.test(`${a.code} ${a.name}`));
    return { arAcc, revAcc, taxLiabAcc };
  }

  function createQuote({
    ledgerId = 1,
    quoteNumber,
    customerName,
    description = '',
    quantity = 1,
    unitPriceCents = 0,
    taxCents = 0,
    departmentId = null,
    projectId = null,
    actor = null,
  } = {}) {
    const cleanCustomer = String(customerName || '').trim();
    if (!cleanCustomer) throw new CommercialError('customerName is required.', 400, 'CUSTOMER_REQUIRED');
    const qty = Number(quantity);
    const unit = Number(unitPriceCents);
    const tax = Number(taxCents || 0);
    if (!Number.isSafeInteger(qty) || qty <= 0) throw new CommercialError('quantity must be a positive integer.', 400);
    if (!Number.isSafeInteger(unit) || unit < 0) throw new CommercialError('unitPriceCents must be a non-negative integer.', 400);
    if (!Number.isSafeInteger(tax) || tax < 0) throw new CommercialError('taxCents must be a non-negative integer.', 400);
    const subtotal = qty * unit;
    const total = subtotal + tax;
    if (!Number.isSafeInteger(subtotal) || !Number.isSafeInteger(total)) {
      throw new CommercialError('Quote amount exceeds safe integer bounds.', 400, 'AMOUNT_OVERFLOW');
    }
    const now = utcNowIso();
    const qNum = String(quoteNumber || `QT-${Date.now()}`).trim();
    return withTransaction(db, () => {
      const res = db
        .prepare(
          `INSERT INTO commercial_quotes (
            ledger_id, quote_number, customer_name, description, quantity, unit_price_cents,
            subtotal_cents, tax_cents, total_cents, department_id, project_id, status, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'DRAFT', ?, ?)`
        )
        .run(Number(ledgerId), qNum, cleanCustomer, String(description || ''), qty, unit, subtotal, tax, total, departmentId, projectId, now, now);
      const quote = db.prepare('SELECT * FROM commercial_quotes WHERE id = ? AND ledger_id = ?').get(Number(res.lastInsertRowid), Number(ledgerId));
      recordAudit(actor, 'commercial.quote.created', 'commercial_quote', quote.id, quote.quote_number, { ledgerId: Number(ledgerId), totalCents: total });
      return quote;
    });
  }

  function acceptQuote(quoteId, { convertToOrder = true, orderNumber = null, ledgerId = 1, actor = null } = {}) {
    return withTransaction(db, () => {
      const scopedLedgerId = Number(ledgerId || 1);
      const q = db.prepare('SELECT * FROM commercial_quotes WHERE id = ? AND ledger_id = ?').get(Number(quoteId), scopedLedgerId);
      if (!q) throw new CommercialError('Quote not found.', 404, 'QUOTE_NOT_FOUND');
      if (q.status === 'REJECTED' || q.status === 'CONVERTED') {
        throw new CommercialError(`Cannot accept quote in status ${q.status}.`, 409, 'INVALID_QUOTE_STATE');
      }
      const now = utcNowIso();
      let salesOrder = null;
      if (convertToOrder) {
        db.prepare("UPDATE commercial_quotes SET status = 'CONVERTED', accepted_at = ?, updated_at = ? WHERE id = ? AND ledger_id = ?").run(now, now, q.id, scopedLedgerId);
        const oNum = String(orderNumber || `SO-${q.quote_number}`).trim();
        const soRes = db
          .prepare(
            `INSERT INTO commercial_sales_orders (
              ledger_id, order_number, quote_id, customer_name, description, ordered_qty,
              unit_price_cents, subtotal_cents, tax_cents, total_cents, department_id, project_id, status, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'OPEN', ?, ?)`
          )
          .run(
            q.ledger_id,
            oNum,
            q.id,
            q.customer_name,
            q.description,
            q.quantity,
            q.unit_price_cents,
            q.subtotal_cents,
            q.tax_cents,
            q.total_cents,
            q.department_id,
            q.project_id,
            now,
            now
          );
        salesOrder = db.prepare('SELECT * FROM commercial_sales_orders WHERE id = ? AND ledger_id = ?').get(Number(soRes.lastInsertRowid), scopedLedgerId);
      } else {
        db.prepare("UPDATE commercial_quotes SET status = 'ACCEPTED', accepted_at = ?, updated_at = ? WHERE id = ? AND ledger_id = ?").run(now, now, q.id, scopedLedgerId);
      }
      const quote = db.prepare('SELECT * FROM commercial_quotes WHERE id = ? AND ledger_id = ?').get(q.id, scopedLedgerId);
      recordAudit(actor, 'commercial.quote.accepted', 'commercial_quote', q.id, q.quote_number, {
        ledgerId: scopedLedgerId,
        convertToOrder: Boolean(convertToOrder),
        salesOrderId: salesOrder?.id || null,
      });
      return { quote, salesOrder };
    });
  }

  function recordDelivery(salesOrderId, { deliveredQty, deliveryDate = new Date().toISOString().slice(0, 10), notes = '', ledgerId = 1, actor = null } = {}) {
    const validDeliveryDate = normalizeCommercialDate(deliveryDate, 'deliveryDate', new Date().toISOString().slice(0, 10));
    return withTransaction(db, () => {
      const scopedLedgerId = Number(ledgerId || 1);
      const so = db.prepare('SELECT * FROM commercial_sales_orders WHERE id = ? AND ledger_id = ?').get(Number(salesOrderId), scopedLedgerId);
      if (!so) throw new CommercialError('Sales order not found.', 404, 'SALES_ORDER_NOT_FOUND');
      const qty = Number(deliveredQty);
      if (!Number.isSafeInteger(qty) || qty <= 0) throw new CommercialError('deliveredQty must be a positive integer.', 400);
      const remaining = so.ordered_qty - so.delivered_qty;
      if (qty > remaining) {
        throw new CommercialError(`Delivery qty (${qty}) exceeds remaining backorder qty (${remaining}).`, 409, 'OVER_DELIVERY');
      }
      const now = utcNowIso();
      const delRes = db
        .prepare('INSERT INTO commercial_deliveries (sales_order_id, delivery_date, delivered_qty, notes, created_at) VALUES (?, ?, ?, ?, ?)')
        .run(so.id, validDeliveryDate, qty, String(notes || ''), now);
      const nextDelivered = so.delivered_qty + qty;
      const nextStatus = nextDelivered >= so.ordered_qty ? 'DELIVERED' : 'PARTIALLY_DELIVERED';
      db.prepare('UPDATE commercial_sales_orders SET delivered_qty = ?, status = ?, updated_at = ? WHERE id = ? AND ledger_id = ?').run(
        nextDelivered,
        nextStatus,
        now,
        so.id,
        scopedLedgerId
      );
      const updated = db.prepare('SELECT * FROM commercial_sales_orders WHERE id = ? AND ledger_id = ?').get(so.id, scopedLedgerId);
      const delivery = db.prepare('SELECT * FROM commercial_deliveries WHERE id = ?').get(Number(delRes.lastInsertRowid));
      recordAudit(actor, 'commercial.delivery.recorded', 'commercial_delivery', delivery.id, `${so.order_number} · ${validDeliveryDate}`, {
        ledgerId: scopedLedgerId,
        salesOrderId: so.id,
        deliveredQty: qty,
      });
      return {
        delivery,
        salesOrder: { ...updated, backorder_qty: updated.ordered_qty - updated.delivered_qty },
      };
    });
  }

  function invoiceSalesOrder(salesOrderId, { entryDate = new Date().toISOString().slice(0, 10), actor = null, ledgerId = 1 } = {}) {
    const validEntryDate = normalizeCommercialDate(entryDate, 'entryDate', new Date().toISOString().slice(0, 10));
    return withTransaction(db, () => {
      const scopedLedgerId = Number(ledgerId || 1);
      const so = db.prepare('SELECT * FROM commercial_sales_orders WHERE id = ? AND ledger_id = ?').get(Number(salesOrderId), scopedLedgerId);
      if (!so) throw new CommercialError('Sales order not found.', 404, 'SALES_ORDER_NOT_FOUND');
      if (so.delivered_qty <= 0) {
        throw new CommercialError('Cannot invoice sales order before any delivery/fulfilment.', 409, 'NOT_DELIVERED');
      }
      const deliveredRatioTotal =
        so.delivered_qty >= so.ordered_qty
          ? Number(so.total_cents)
          : Math.round((Number(so.total_cents) * Number(so.delivered_qty)) / Number(so.ordered_qty));
      const alreadyInvoiced = Number(so.invoiced_cents || 0);
      const deltaCents = deliveredRatioTotal - alreadyInvoiced;
      if (deltaCents <= 0) {
        throw new CommercialError(
          'All delivered quantity for this sales order has already been invoiced.',
          409,
          'ALREADY_INVOICED'
        );
      }

      const targetTaxCents = proportionalTaxCents(deliveredRatioTotal, Number(so.tax_cents), Number(so.total_cents));
      const alreadyTaxCents = proportionalTaxCents(alreadyInvoiced, Number(so.tax_cents), Number(so.total_cents));
      const deltaTaxCents = Math.max(0, targetTaxCents - alreadyTaxCents);
      const deltaSubtotalCents = deltaCents - deltaTaxCents;
      if (deltaSubtotalCents < 0) {
        throw new CommercialError('GST calculation exceeds invoice delta.', 409, 'GST_CALCULATION_INVALID');
      }
      const gl = resolveGlAccounts(so.ledger_id);
      if (deltaTaxCents > 0 && !gl.taxLiabAcc) {
        throw new CommercialError(
          'GST Collected liability account is required when invoice tax is non-zero.',
          422,
          'GL_ACCOUNT_MISSING'
        );
      }
      const now = utcNowIso();
      const lines = [{ accountId: gl.arAcc.id, debit: formatCentsToDecimal(deltaCents), credit: '0' }];
      if (deltaTaxCents > 0) {
        lines.push({ accountId: gl.revAcc.id, debit: '0', credit: formatCentsToDecimal(deltaSubtotalCents) });
        lines.push({ accountId: gl.taxLiabAcc.id, debit: '0', credit: formatCentsToDecimal(deltaTaxCents) });
      } else {
        lines.push({ accountId: gl.revAcc.id, debit: '0', credit: formatCentsToDecimal(deltaCents) });
      }
      const je = ledger.createJournalEntry(
        {
          entryDate: validEntryDate,
          description: `Sales Invoice ${so.order_number} — ${so.customer_name}`,
          entryType: 'standard',
          lines,
        },
        so.ledger_id,
        actor
      );
      const journalEntryId = je.id;
      const nextInvoiced = alreadyInvoiced + deltaCents;
      const nextStatus = nextInvoiced >= Number(so.total_cents) ? 'INVOICED' : so.status;
      db.prepare('UPDATE commercial_sales_orders SET invoiced_cents = ?, status = ?, updated_at = ? WHERE id = ? AND ledger_id = ?').run(
        nextInvoiced,
        nextStatus,
        now,
        so.id,
        scopedLedgerId
      );
      recordAudit(actor, 'commercial.sales_order.invoiced', 'commercial_sales_order', so.id, so.order_number, {
        ledgerId: scopedLedgerId,
        invoicedDeltaCents: deltaCents,
        taxCents: deltaTaxCents,
        journalEntryId,
      });
      return {
        salesOrder: db.prepare('SELECT * FROM commercial_sales_orders WHERE id = ? AND ledger_id = ?').get(so.id, scopedLedgerId),
        invoicedDeltaCents: deltaCents,
        journalEntryId,
      };
    });
  }

  function issueCreditNote(salesOrderId, { creditCents, reason = 'Customer return / credit note', entryDate = new Date().toISOString().slice(0, 10), actor = null, ledgerId = 1 } = {}) {
    const validEntryDate = normalizeCommercialDate(entryDate, 'entryDate', new Date().toISOString().slice(0, 10));
    return withTransaction(db, () => {
      const scopedLedgerId = Number(ledgerId || 1);
      const so = db.prepare('SELECT * FROM commercial_sales_orders WHERE id = ? AND ledger_id = ?').get(Number(salesOrderId), scopedLedgerId);
      if (!so) throw new CommercialError('Sales order not found.', 404, 'SALES_ORDER_NOT_FOUND');
      const amt = Number(creditCents || 0);
      if (!Number.isSafeInteger(amt)) {
        throw new CommercialError('creditCents must be a safe integer amount in minor units.', 400, 'INVALID_CREDIT_AMOUNT');
      }
      if (amt <= 0 || amt > so.invoiced_cents - so.credited_cents) {
        throw new CommercialError('creditCents must be > 0 and <= remaining invoiced balance.', 400, 'INVALID_CREDIT_AMOUNT');
      }
      const alreadyCredited = Number(so.credited_cents || 0);
      const targetCreditTax = proportionalTaxCents(alreadyCredited + amt, Number(so.tax_cents), Number(so.total_cents));
      const priorCreditTax = proportionalTaxCents(alreadyCredited, Number(so.tax_cents), Number(so.total_cents));
      const creditTaxCents = Math.min(amt, Math.max(0, targetCreditTax - priorCreditTax));
      const creditSubtotalCents = amt - creditTaxCents;
      const gl = resolveGlAccounts(so.ledger_id);
      if (creditTaxCents > 0 && !gl.taxLiabAcc) {
        throw new CommercialError(
          'GST Collected liability account is required when credit note tax is non-zero.',
          422,
          'GL_ACCOUNT_MISSING'
        );
      }
      const lines = [];
      if (creditTaxCents > 0) {
        lines.push({ accountId: gl.revAcc.id, debit: formatCentsToDecimal(creditSubtotalCents), credit: '0' });
        lines.push({ accountId: gl.taxLiabAcc.id, debit: formatCentsToDecimal(creditTaxCents), credit: '0' });
      } else {
        lines.push({ accountId: gl.revAcc.id, debit: formatCentsToDecimal(amt), credit: '0' });
      }
      lines.push({ accountId: gl.arAcc.id, debit: '0', credit: formatCentsToDecimal(amt) });
      const je = ledger.createJournalEntry(
        {
          entryDate: validEntryDate,
          description: `Credit Note ${so.order_number} — ${reason}`,
          entryType: 'standard',
          lines,
        },
        so.ledger_id,
        actor
      );
      const journalEntryId = je.id;
      const now = utcNowIso();
      db.prepare("UPDATE commercial_sales_orders SET credited_cents = credited_cents + ?, status = 'CREDITED', updated_at = ? WHERE id = ? AND ledger_id = ?").run(
        amt,
        now,
        so.id,
        scopedLedgerId
      );
      recordAudit(actor, 'commercial.credit_note.issued', 'commercial_sales_order', so.id, so.order_number, {
        ledgerId: scopedLedgerId,
        creditCents: amt,
        creditTaxCents,
        journalEntryId,
      });
      return {
        salesOrder: db.prepare('SELECT * FROM commercial_sales_orders WHERE id = ? AND ledger_id = ?').get(so.id, scopedLedgerId),
        creditTaxCents,
        journalEntryId,
      };
    });
  }

  function createPurchaseRequest({ ledgerId = 1, requestNumber, requester = 'buyer', supplierName, description = '', quantity = 1, unitCostCents = 0, actor = null } = {}) {
    const cleanSup = String(supplierName || '').trim();
    if (!cleanSup) throw new CommercialError('supplierName is required.', 400, 'SUPPLIER_REQUIRED');
    const qty = Number(quantity);
    const unit = Number(unitCostCents);
    if (!Number.isSafeInteger(qty) || qty <= 0) throw new CommercialError('quantity must be a positive integer.', 400);
    if (!Number.isSafeInteger(unit) || unit < 0) throw new CommercialError('unitCostCents must be a non-negative integer.', 400);
    const total = qty * unit;
    if (!Number.isSafeInteger(total)) throw new CommercialError('Purchase request amount exceeds safe integer bounds.', 400, 'AMOUNT_OVERFLOW');
    const now = utcNowIso();
    const rNum = String(requestNumber || `PR-${Date.now()}`).trim();
    return withTransaction(db, () => {
      const res = db
        .prepare(
          `INSERT INTO commercial_purchase_requests (
            ledger_id, request_number, requester, supplier_name, description, quantity, unit_cost_cents, total_cents, status, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'DRAFT', ?, ?)`
        )
        .run(Number(ledgerId), rNum, String(requester), cleanSup, String(description || ''), qty, unit, total, now, now);
      const pr = db.prepare('SELECT * FROM commercial_purchase_requests WHERE id = ? AND ledger_id = ?').get(Number(res.lastInsertRowid), Number(ledgerId));
      recordAudit(actor, 'commercial.purchase_request.created', 'commercial_purchase_request', pr.id, pr.request_number, {
        ledgerId: Number(ledgerId),
        totalCents: total,
      });
      return pr;
    });
  }

  function approvePurchaseRequest(prId, { approver, ledgerId = 1, actor = null } = {}) {
    return withTransaction(db, () => {
      const scopedLedgerId = Number(ledgerId || 1);
      const pr = db.prepare('SELECT * FROM commercial_purchase_requests WHERE id = ? AND ledger_id = ?').get(Number(prId), scopedLedgerId);
      if (!pr) throw new CommercialError('Purchase request not found.', 404, 'PR_NOT_FOUND');
      if (pr.status !== 'DRAFT') {
        throw new CommercialError(`Purchase request must be DRAFT before approval (currently ${pr.status}).`, 409, 'INVALID_PR_STATE');
      }
      const cleanApprover = String(approver || '').trim();
      if (!cleanApprover) throw new CommercialError('approver is required.', 400);
      if (cleanApprover.toLowerCase() === String(pr.requester).toLowerCase()) {
        throw new CommercialError('4-Eyes SoD violation: requester cannot approve their own Purchase Request.', 403, 'SOD_SELF_APPROVAL_FORBIDDEN');
      }
      const now = utcNowIso();
      db.prepare("UPDATE commercial_purchase_requests SET approver = ?, approved_at = ?, status = 'APPROVED', updated_at = ? WHERE id = ? AND ledger_id = ?").run(
        cleanApprover,
        now,
        now,
        pr.id,
        scopedLedgerId
      );
      const updated = db.prepare('SELECT * FROM commercial_purchase_requests WHERE id = ? AND ledger_id = ?').get(pr.id, scopedLedgerId);
      recordAudit(actor, 'commercial.purchase_request.approved', 'commercial_purchase_request', pr.id, pr.request_number, {
        ledgerId: scopedLedgerId,
        approver: cleanApprover,
      });
      return updated;
    });
  }

  function convertPurchaseRequestToPo(prId, { poNumber = null, ledgerId = 1, actor = null } = {}) {
    return withTransaction(db, () => {
      const scopedLedgerId = Number(ledgerId || 1);
      const pr = db.prepare('SELECT * FROM commercial_purchase_requests WHERE id = ? AND ledger_id = ?').get(Number(prId), scopedLedgerId);
      if (!pr) throw new CommercialError('Purchase request not found.', 404, 'PR_NOT_FOUND');
      if (pr.status !== 'APPROVED') {
        throw new CommercialError(`Purchase request must be APPROVED before converting to PO (currently ${pr.status}).`, 409, 'PR_NOT_APPROVED');
      }
      const now = utcNowIso();
      const pNum = String(poNumber || `PO-${pr.request_number}`).trim();
      const poRes = db
        .prepare(
          `INSERT INTO commercial_purchase_orders (
            ledger_id, po_number, purchase_request_id, supplier_name, description, ordered_qty, unit_cost_cents, total_cents, status, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'OPEN', ?, ?)`
        )
        .run(pr.ledger_id, pNum, pr.id, pr.supplier_name, pr.description, pr.quantity, pr.unit_cost_cents, pr.total_cents, now, now);
      db.prepare("UPDATE commercial_purchase_requests SET status = 'CONVERTED_TO_PO', updated_at = ? WHERE id = ? AND ledger_id = ?").run(now, pr.id, scopedLedgerId);
      const po = db.prepare('SELECT * FROM commercial_purchase_orders WHERE id = ? AND ledger_id = ?').get(Number(poRes.lastInsertRowid), scopedLedgerId);
      recordAudit(actor, 'commercial.purchase_request.converted', 'commercial_purchase_request', pr.id, pr.request_number, {
        ledgerId: scopedLedgerId,
        purchaseOrderId: po.id,
        poNumber: po.po_number,
      });
      return po;
    });
  }

  function receiveGoods(poId, { receivedQty, receiptDate = new Date().toISOString().slice(0, 10), notes = '', ledgerId = 1, actor = null } = {}) {
    const validReceiptDate = normalizeCommercialDate(receiptDate, 'receiptDate', new Date().toISOString().slice(0, 10));
    return withTransaction(db, () => {
      const scopedLedgerId = Number(ledgerId || 1);
      const po = db.prepare('SELECT * FROM commercial_purchase_orders WHERE id = ? AND ledger_id = ?').get(Number(poId), scopedLedgerId);
      if (!po) throw new CommercialError('Purchase order not found.', 404, 'PO_NOT_FOUND');
      const qty = Number(receivedQty);
      if (!Number.isSafeInteger(qty) || qty <= 0) throw new CommercialError('receivedQty must be a positive integer.', 400);
      const backorder = po.ordered_qty - po.received_qty;
      if (qty > backorder) {
        throw new CommercialError(`Received qty (${qty}) exceeds open backorder qty (${backorder}).`, 409, 'OVER_RECEIPT');
      }
      const now = utcNowIso();
      const grRes = db
        .prepare('INSERT INTO commercial_goods_receipts (purchase_order_id, receipt_date, received_qty, notes, created_at) VALUES (?, ?, ?, ?, ?)')
        .run(po.id, validReceiptDate, qty, String(notes || ''), now);
      const nextRec = po.received_qty + qty;
      const nextStatus = nextRec >= po.ordered_qty ? 'RECEIVED' : 'PARTIALLY_RECEIVED';
      db.prepare('UPDATE commercial_purchase_orders SET received_qty = ?, status = ?, updated_at = ? WHERE id = ? AND ledger_id = ?').run(
        nextRec,
        nextStatus,
        now,
        po.id,
        scopedLedgerId
      );
      const updated = db.prepare('SELECT * FROM commercial_purchase_orders WHERE id = ? AND ledger_id = ?').get(po.id, scopedLedgerId);
      const receipt = db.prepare('SELECT * FROM commercial_goods_receipts WHERE id = ?').get(Number(grRes.lastInsertRowid));
      recordAudit(actor, 'commercial.goods_receipt.recorded', 'commercial_goods_receipt', receipt.id, po.po_number, {
        ledgerId: scopedLedgerId,
        purchaseOrderId: po.id,
        receivedQty: qty,
      });
      return {
        receipt,
        purchaseOrder: { ...updated, backorder_qty: updated.ordered_qty - updated.received_qty },
      };
    });
  }

  function performThreeWayMatch(poId, { invoiceNumber, invoiceTotalCents, toleranceCents = 0, ledgerId = 1, actor = null } = {}) {
    return withTransaction(db, () => {
      const scopedLedgerId = Number(ledgerId || 1);
      const po = db.prepare('SELECT * FROM commercial_purchase_orders WHERE id = ? AND ledger_id = ?').get(Number(poId), scopedLedgerId);
      if (!po) throw new CommercialError('Purchase order not found.', 404, 'PO_NOT_FOUND');
      const invCents = Number(invoiceTotalCents || 0);
      const tolCents = Number(toleranceCents || 0);
      if (!Number.isSafeInteger(invCents) || invCents < 0) {
        throw new CommercialError('invoiceTotalCents must be a non-negative integer.', 400, 'INVALID_MATCH_AMOUNT');
      }
      if (!Number.isSafeInteger(tolCents) || tolCents < 0) {
        throw new CommercialError('toleranceCents must be a non-negative integer.', 400, 'INVALID_MATCH_TOLERANCE');
      }
      const expectedReceivedCents = po.received_qty * po.unit_cost_cents;
      const varianceCents = Math.abs(invCents - expectedReceivedCents);
      const matched = po.received_qty > 0 && varianceCents <= tolCents;
      const matchStatus = matched ? 'MATCHED' : 'VARIANCE_HOLD';
      const nextStatus = matched ? 'MATCHED' : po.status;
      const now = utcNowIso();
      db.prepare(
        'UPDATE commercial_purchase_orders SET matched_invoice_number = ?, matched_invoice_cents = ?, match_status = ?, status = ?, updated_at = ? WHERE id = ? AND ledger_id = ?'
      ).run(String(invoiceNumber || ''), invCents, matchStatus, nextStatus, now, po.id, scopedLedgerId);
      const updated = db.prepare('SELECT * FROM commercial_purchase_orders WHERE id = ? AND ledger_id = ?').get(po.id, scopedLedgerId);
      recordAudit(actor, 'commercial.purchase_order.matched', 'commercial_purchase_order', po.id, po.po_number, {
        ledgerId: scopedLedgerId,
        invoiceTotalCents: invCents,
        varianceCents,
        matchStatus,
      });
      return {
        purchaseOrder: updated,
        expectedReceivedCents,
        invoiceTotalCents: invCents,
        varianceCents,
        matchStatus,
      };
    });
  }

  return {
    createQuote,
    acceptQuote,
    recordDelivery,
    invoiceSalesOrder,
    issueCreditNote,
    createPurchaseRequest,
    approvePurchaseRequest,
    convertPurchaseRequestToPo,
    receiveGoods,
    performThreeWayMatch,
  };
}
