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

export function createCommercialLifecycleService(db, ledger = null) {
  ensureCommercialSchema(db);

  function resolveGlAccounts(ledgerId) {
    if (!ledger || typeof ledger.listAccounts !== 'function') return null;
    const accts = ledger.listAccounts(ledgerId).filter((a) => a.isActive !== false && !a.isControlAccount);
    const arAcc =
      accts.find((a) => a.type === 'asset' && /receivable|cash|bank/i.test(`${a.code} ${a.name}`)) ||
      accts.find((a) => a.type === 'asset');
    const revAcc =
      accts.find((a) => a.type === 'income' && /sales|revenue|service|operating/i.test(`${a.code} ${a.name}`)) ||
      accts.find((a) => a.type === 'income');
    const cashAcc =
      accts.find((a) => a.type === 'asset' && /cash|bank/i.test(`${a.code} ${a.name}`)) || arAcc;
    const taxLiabAcc = accts.find((a) => a.type === 'liability' && /gst|tax/i.test(`${a.code} ${a.name}`));
    if (!arAcc || !revAcc) return null;
    return { arAcc, revAcc, cashAcc, taxLiabAcc };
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
  } = {}) {
    const cleanCustomer = String(customerName || '').trim();
    if (!cleanCustomer) throw new CommercialError('customerName is required.', 400, 'CUSTOMER_REQUIRED');
    const qty = Number(quantity);
    const unit = Math.round(Number(unitPriceCents));
    const tax = Math.round(Number(taxCents || 0));
    if (!Number.isInteger(qty) || qty <= 0) throw new CommercialError('quantity must be a positive integer.', 400);
    const subtotal = qty * unit;
    const total = subtotal + tax;
    const now = utcNowIso();
    const qNum = String(quoteNumber || `QT-${Date.now()}`).trim();
    const res = db
      .prepare(
        `INSERT INTO commercial_quotes (
          ledger_id, quote_number, customer_name, description, quantity, unit_price_cents,
          subtotal_cents, tax_cents, total_cents, department_id, project_id, status, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'DRAFT', ?, ?)`
      )
      .run(ledgerId, qNum, cleanCustomer, String(description || ''), qty, unit, subtotal, tax, total, departmentId, projectId, now, now);
    return db.prepare('SELECT * FROM commercial_quotes WHERE id = ?').get(Number(res.lastInsertRowid));
  }

  function acceptQuote(quoteId, { convertToOrder = true, orderNumber = null } = {}) {
    const q = db.prepare('SELECT * FROM commercial_quotes WHERE id = ?').get(Number(quoteId));
    if (!q) throw new CommercialError('Quote not found.', 404, 'QUOTE_NOT_FOUND');
    if (q.status === 'REJECTED' || q.status === 'CONVERTED') {
      throw new CommercialError(`Cannot accept quote in status ${q.status}.`, 409, 'INVALID_QUOTE_STATE');
    }
    const now = utcNowIso();
    let salesOrder = null;
    if (convertToOrder) {
      db.prepare("UPDATE commercial_quotes SET status = 'CONVERTED', accepted_at = ?, updated_at = ? WHERE id = ?").run(now, now, q.id);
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
      salesOrder = db.prepare('SELECT * FROM commercial_sales_orders WHERE id = ?').get(Number(soRes.lastInsertRowid));
    } else {
      db.prepare("UPDATE commercial_quotes SET status = 'ACCEPTED', accepted_at = ?, updated_at = ? WHERE id = ?").run(now, now, q.id);
    }
    return { quote: db.prepare('SELECT * FROM commercial_quotes WHERE id = ?').get(q.id), salesOrder };
  }

  function recordDelivery(salesOrderId, { deliveredQty, deliveryDate = new Date().toISOString().slice(0, 10), notes = '' } = {}) {
    const so = db.prepare('SELECT * FROM commercial_sales_orders WHERE id = ?').get(Number(salesOrderId));
    if (!so) throw new CommercialError('Sales order not found.', 404, 'SALES_ORDER_NOT_FOUND');
    const qty = Number(deliveredQty);
    if (!Number.isInteger(qty) || qty <= 0) throw new CommercialError('deliveredQty must be a positive integer.', 400);
    const remaining = so.ordered_qty - so.delivered_qty;
    if (qty > remaining) {
      throw new CommercialError(`Delivery qty (${qty}) exceeds remaining backorder qty (${remaining}).`, 409, 'OVER_DELIVERY');
    }
    const now = utcNowIso();
    const delRes = db
      .prepare('INSERT INTO commercial_deliveries (sales_order_id, delivery_date, delivered_qty, notes, created_at) VALUES (?, ?, ?, ?, ?)')
      .run(so.id, String(deliveryDate).slice(0, 10), qty, String(notes || ''), now);
    const nextDelivered = so.delivered_qty + qty;
    const nextStatus = nextDelivered >= so.ordered_qty ? 'DELIVERED' : 'PARTIALLY_DELIVERED';
    db.prepare('UPDATE commercial_sales_orders SET delivered_qty = ?, status = ?, updated_at = ? WHERE id = ?').run(
      nextDelivered,
      nextStatus,
      now,
      so.id
    );
    const updated = db.prepare('SELECT * FROM commercial_sales_orders WHERE id = ?').get(so.id);
    return {
      delivery: db.prepare('SELECT * FROM commercial_deliveries WHERE id = ?').get(Number(delRes.lastInsertRowid)),
      salesOrder: { ...updated, backorder_qty: updated.ordered_qty - updated.delivered_qty },
    };
  }

  function invoiceSalesOrder(salesOrderId, { entryDate = new Date().toISOString().slice(0, 10), actor = null } = {}) {
    return withTransaction(db, () => {
      const so = db.prepare('SELECT * FROM commercial_sales_orders WHERE id = ?').get(Number(salesOrderId));
      if (!so) throw new CommercialError('Sales order not found.', 404, 'SALES_ORDER_NOT_FOUND');
      if (so.delivered_qty <= 0) {
        throw new CommercialError('Cannot invoice sales order before any delivery/fulfilment.', 409, 'NOT_DELIVERED');
      }
      // Invoice strictly proportional to delivered quantity and prevent double-invoicing (#92)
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

      const deltaTaxCents =
        so.tax_cents > 0 && so.total_cents > 0
          ? Math.round((deltaCents * Number(so.tax_cents)) / Number(so.total_cents))
          : 0;
      const deltaSubtotalCents = deltaCents - deltaTaxCents;

      const now = utcNowIso();
      let journalEntryId = null;
      const gl = resolveGlAccounts(so.ledger_id);
      if (gl && ledger && deltaCents > 0) {
        const lines = [
          { accountId: gl.arAcc.id, debit: formatCentsToDecimal(deltaCents), credit: '0' },
        ];
        if (deltaTaxCents > 0 && gl.taxLiabAcc) {
          lines.push({ accountId: gl.revAcc.id, debit: '0', credit: formatCentsToDecimal(deltaSubtotalCents) });
          lines.push({ accountId: gl.taxLiabAcc.id, debit: '0', credit: formatCentsToDecimal(deltaTaxCents) });
        } else {
          lines.push({ accountId: gl.revAcc.id, debit: '0', credit: formatCentsToDecimal(deltaCents) });
        }
        const je = ledger.createJournalEntry(
          {
            entryDate: String(entryDate).slice(0, 10),
            description: `Sales Invoice ${so.order_number} — ${so.customer_name}`,
            entryType: 'standard',
            lines,
          },
          so.ledger_id,
          actor
        );
        journalEntryId = je.id;
      }
      const nextInvoiced = alreadyInvoiced + deltaCents;
      const nextStatus = nextInvoiced >= Number(so.total_cents) ? 'INVOICED' : so.status;
      db.prepare('UPDATE commercial_sales_orders SET invoiced_cents = ?, status = ?, updated_at = ? WHERE id = ?').run(
        nextInvoiced,
        nextStatus,
        now,
        so.id
      );
      return {
        salesOrder: db.prepare('SELECT * FROM commercial_sales_orders WHERE id = ?').get(so.id),
        invoicedDeltaCents: deltaCents,
        journalEntryId,
      };
    });
  }

  function issueCreditNote(salesOrderId, { creditCents, reason = 'Customer return / credit note', entryDate = new Date().toISOString().slice(0, 10), actor = null } = {}) {
    return withTransaction(db, () => {
      const so = db.prepare('SELECT * FROM commercial_sales_orders WHERE id = ?').get(Number(salesOrderId));
      if (!so) throw new CommercialError('Sales order not found.', 404, 'SALES_ORDER_NOT_FOUND');
      const amt = Math.round(Number(creditCents || 0));
      if (amt <= 0 || amt > so.invoiced_cents - so.credited_cents) {
        throw new CommercialError('creditCents must be > 0 and <= remaining invoiced balance.', 400, 'INVALID_CREDIT_AMOUNT');
      }
      // Reverse proportional GST Collected on taxed sales orders (#92)
      const creditTaxCents =
        so.tax_cents > 0 && so.total_cents > 0
          ? Math.round((amt * Number(so.tax_cents)) / Number(so.total_cents))
          : 0;
      const creditSubtotalCents = amt - creditTaxCents;

      let journalEntryId = null;
      const gl = resolveGlAccounts(so.ledger_id);
      if (gl && ledger) {
        const lines = [];
        if (creditTaxCents > 0 && gl.taxLiabAcc) {
          lines.push({ accountId: gl.revAcc.id, debit: formatCentsToDecimal(creditSubtotalCents), credit: '0' });
          lines.push({ accountId: gl.taxLiabAcc.id, debit: formatCentsToDecimal(creditTaxCents), credit: '0' });
        } else {
          lines.push({ accountId: gl.revAcc.id, debit: formatCentsToDecimal(amt), credit: '0' });
        }
        lines.push({ accountId: gl.arAcc.id, debit: '0', credit: formatCentsToDecimal(amt) });

        const je = ledger.createJournalEntry(
          {
            entryDate: String(entryDate).slice(0, 10),
            description: `Credit Note ${so.order_number} — ${reason}`,
            entryType: 'standard',
            lines,
          },
          so.ledger_id,
          actor
        );
        journalEntryId = je.id;
      }
      const now = utcNowIso();
      db.prepare("UPDATE commercial_sales_orders SET credited_cents = credited_cents + ?, status = 'CREDITED', updated_at = ? WHERE id = ?").run(
        amt,
        now,
        so.id
      );
      return {
        salesOrder: db.prepare('SELECT * FROM commercial_sales_orders WHERE id = ?').get(so.id),
        creditTaxCents,
        journalEntryId,
      };
    });
  }

  function createPurchaseRequest({ ledgerId = 1, requestNumber, requester = 'buyer', supplierName, description = '', quantity = 1, unitCostCents = 0 } = {}) {
    const cleanSup = String(supplierName || '').trim();
    if (!cleanSup) throw new CommercialError('supplierName is required.', 400, 'SUPPLIER_REQUIRED');
    const qty = Number(quantity);
    const unit = Math.round(Number(unitCostCents));
    if (!Number.isInteger(qty) || qty <= 0) throw new CommercialError('quantity must be a positive integer.', 400);
    const total = qty * unit;
    const now = utcNowIso();
    const rNum = String(requestNumber || `PR-${Date.now()}`).trim();
    const res = db
      .prepare(
        `INSERT INTO commercial_purchase_requests (
          ledger_id, request_number, requester, supplier_name, description, quantity, unit_cost_cents, total_cents, status, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'DRAFT', ?, ?)`
      )
      .run(ledgerId, rNum, String(requester), cleanSup, String(description || ''), qty, unit, total, now, now);
    return db.prepare('SELECT * FROM commercial_purchase_requests WHERE id = ?').get(Number(res.lastInsertRowid));
  }

  function approvePurchaseRequest(prId, { approver } = {}) {
    const pr = db.prepare('SELECT * FROM commercial_purchase_requests WHERE id = ?').get(Number(prId));
    if (!pr) throw new CommercialError('Purchase request not found.', 404, 'PR_NOT_FOUND');
    const cleanApprover = String(approver || '').trim();
    if (!cleanApprover) throw new CommercialError('approver is required.', 400);
    if (cleanApprover.toLowerCase() === String(pr.requester).toLowerCase()) {
      throw new CommercialError('4-Eyes SoD violation: requester cannot approve their own Purchase Request.', 403, 'SOD_SELF_APPROVAL_FORBIDDEN');
    }
    const now = utcNowIso();
    db.prepare("UPDATE commercial_purchase_requests SET approver = ?, approved_at = ?, status = 'APPROVED', updated_at = ? WHERE id = ?").run(
      cleanApprover,
      now,
      now,
      pr.id
    );
    return db.prepare('SELECT * FROM commercial_purchase_requests WHERE id = ?').get(pr.id);
  }

  function convertPurchaseRequestToPo(prId, { poNumber = null } = {}) {
    const pr = db.prepare('SELECT * FROM commercial_purchase_requests WHERE id = ?').get(Number(prId));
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
    db.prepare("UPDATE commercial_purchase_requests SET status = 'CONVERTED_TO_PO', updated_at = ? WHERE id = ?").run(now, pr.id);
    return db.prepare('SELECT * FROM commercial_purchase_orders WHERE id = ?').get(Number(poRes.lastInsertRowid));
  }

  function receiveGoods(poId, { receivedQty, receiptDate = new Date().toISOString().slice(0, 10), notes = '' } = {}) {
    const po = db.prepare('SELECT * FROM commercial_purchase_orders WHERE id = ?').get(Number(poId));
    if (!po) throw new CommercialError('Purchase order not found.', 404, 'PO_NOT_FOUND');
    const qty = Number(receivedQty);
    if (!Number.isInteger(qty) || qty <= 0) throw new CommercialError('receivedQty must be a positive integer.', 400);
    const backorder = po.ordered_qty - po.received_qty;
    if (qty > backorder) {
      throw new CommercialError(`Received qty (${qty}) exceeds open backorder qty (${backorder}).`, 409, 'OVER_RECEIPT');
    }
    const now = utcNowIso();
    const grRes = db
      .prepare('INSERT INTO commercial_goods_receipts (purchase_order_id, receipt_date, received_qty, notes, created_at) VALUES (?, ?, ?, ?, ?)')
      .run(po.id, String(receiptDate).slice(0, 10), qty, String(notes || ''), now);
    const nextRec = po.received_qty + qty;
    const nextStatus = nextRec >= po.ordered_qty ? 'RECEIVED' : 'PARTIALLY_RECEIVED';
    db.prepare('UPDATE commercial_purchase_orders SET received_qty = ?, status = ?, updated_at = ? WHERE id = ?').run(
      nextRec,
      nextStatus,
      now,
      po.id
    );
    const updated = db.prepare('SELECT * FROM commercial_purchase_orders WHERE id = ?').get(po.id);
    return {
      receipt: db.prepare('SELECT * FROM commercial_goods_receipts WHERE id = ?').get(Number(grRes.lastInsertRowid)),
      purchaseOrder: { ...updated, backorder_qty: updated.ordered_qty - updated.received_qty },
    };
  }

  function performThreeWayMatch(poId, { invoiceNumber, invoiceTotalCents, toleranceCents = 0 } = {}) {
    const po = db.prepare('SELECT * FROM commercial_purchase_orders WHERE id = ?').get(Number(poId));
    if (!po) throw new CommercialError('Purchase order not found.', 404, 'PO_NOT_FOUND');
    const expectedReceivedCents = po.received_qty * po.unit_cost_cents;
    const invCents = Math.round(Number(invoiceTotalCents || 0));
    const varianceCents = Math.abs(invCents - expectedReceivedCents);
    const matched = po.received_qty > 0 && varianceCents <= Math.max(0, Number(toleranceCents || 0));
    const matchStatus = matched ? 'MATCHED' : 'VARIANCE_HOLD';
    const nextStatus = matched ? 'MATCHED' : po.status;
    const now = utcNowIso();
    db.prepare(
      'UPDATE commercial_purchase_orders SET matched_invoice_number = ?, matched_invoice_cents = ?, match_status = ?, status = ?, updated_at = ? WHERE id = ?'
    ).run(String(invoiceNumber || ''), invCents, matchStatus, nextStatus, now, po.id);
    return {
      purchaseOrder: db.prepare('SELECT * FROM commercial_purchase_orders WHERE id = ?').get(po.id),
      expectedReceivedCents,
      invoiceTotalCents: invCents,
      varianceCents,
      matchStatus,
    };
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
