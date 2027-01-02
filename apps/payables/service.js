/**
 * Entry.Payables Core P2P Service (`apps/payables/service.js`).
 *
 * Implements supplier normalization/deduplication, deterministic invoice-number
 * normalization, duplicate invoice blocking, 2-way/3-way PO+Receipt tolerance
 * matching, early-payment discount APR calculations, dual-control payment batches,
 * and transactional outbox dispatch to Entry.Books.
 */

import crypto from 'node:crypto';
import { dispatchSharedOutbox, attachOutboxProvenance } from '../../packages/shared-outbox/index.js';
import { withTransaction, utcNowIso } from '../../packages/shared-runtime/index.js';
import { signModuleDispatchHeader } from '../../packages/shared-config/index.js';
import { getCurrentTraceContext, serializeCurrentTraceContext } from '../../packages/shared-runtime/index.js';
import {
  PAYABLES_CAPITAL_PURCHASE_CONTRACT_VERSION,
  validatePayablesCapitalPurchaseRequest,
  validateStockGoodsReceiptConfirmation,
} from '../../src/models/shared/cross-module-contracts.js';
import {
  deriveAuthenticatedActorContext,
  recordModuleAuditEvent,
  recordIntegrationLifecycleEvent,
} from '../../src/models/shared/module-audit-adapter.js';

export class PayablesError extends Error {
  constructor(message, status = 400, code = 'PAYABLES_ERROR', details = null) {
    super(message);
    this.name = 'PayablesError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export function normalizeSupplierName(raw) {
  return String(raw || '')
    .toUpperCase()
    .replace(/^THE\s+/, '')
    .replace(/\b(PTY|LTD|LIMITED|INC|LLC|CORP|CO)\b\.?/g, '')
    .replace(/[^A-Z0-9]+/g, ' ')
    .trim();
}

export function normalizeInvoiceNumber(raw) {
  const stripped = String(raw || '')
    .toUpperCase()
    .replace(/^(?:INV|INVOICE)[-#:\s]*/i, '')
    .replace(/[^A-Z0-9]/g, '')
    .replace(/^0+/, '');
  return stripped || '0';
}

/**
 * Compute annualized effective interest rate (in bps) of an early-payment discount
 * such as 2/10 net 30: APR = (discount / (1 - discount)) * (365 / (netDays - discountDays)).
 */
export function computeEarlyPayDiscountAprBps({ discountBps = 0, discountDays = 0, netDays = 30 } = {}) {
  const dBps = Math.max(0, Math.round(Number(discountBps || 0)));
  const gapDays = Math.round(Number(netDays || 0)) - Math.round(Number(discountDays || 0));
  if (dBps <= 0 || gapDays <= 0 || dBps >= 10000) return 0;
  // Exact BigInt: round(dBps * 365 * 10000 / ((10000 - dBps) * gapDays))
  const num = BigInt(dBps) * 365n * 10000n;
  const den = BigInt(10000 - dBps) * BigInt(gapDays);
  const q = num / den;
  const r = num % den;
  return Number(r * 2n >= den ? q + 1n : q);
}

export function createPayablesService(db) {
  function normalizeBankDigits(value) {
    return String(value ?? '').replace(/\D/g, '');
  }

  function maskBankAccount(value) {
    const digits = normalizeBankDigits(value);
    if (!digits) return '';
    return digits.length <= 4 ? `****${digits}` : `****${digits.slice(-4)}`;
  }

  function hashBankAccount(value) {
    const digits = normalizeBankDigits(value);
    return digits ? crypto.createHash('sha256').update(digits).digest('hex') : '';
  }

  function cleanBankDetails({ bankBsb = '', bankAccountNumber = '', bankAccountName = '' } = {}) {
    const bsb = normalizeBankDigits(bankBsb);
    const account = normalizeBankDigits(bankAccountNumber);
    if ((bsb || account) && (!bsb || !account)) {
      throw new PayablesError('Both bankBsb and bankAccountNumber are required when supplying bank details.', 400, 'INVALID_BANK_DETAILS');
    }
    if (bsb && bsb.length !== 6) {
      throw new PayablesError('bankBsb must contain exactly 6 digits.', 400, 'INVALID_BANK_BSB');
    }
    if (account && (account.length < 4 || account.length > 20)) {
      throw new PayablesError('bankAccountNumber must contain 4 to 20 digits.', 400, 'INVALID_BANK_ACCOUNT');
    }
    return { bsb, account, accountName: String(bankAccountName || '').trim() };
  }

  function supplierBankSnapshot(supplierId) {
    const row = db.prepare(`
      SELECT id, bank_bsb AS bankBsb, bank_account_number AS bankAccountNumber,
             bank_account_name AS bankAccountName, bank_detail_status AS bankDetailStatus,
             bank_details_updated_by AS bankDetailsUpdatedBy, bank_verified_by AS bankVerifiedBy,
             bank_verified_at AS bankVerifiedAt
      FROM payables_suppliers WHERE id = ?
    `).get(Number(supplierId));
    if (!row) throw new PayablesError(`Supplier #${supplierId} not found.`, 404, 'SUPPLIER_NOT_FOUND');
    return {
      supplierId: Number(row.id),
      bankBsb: row.bankBsb || '',
      bankAccountLast4: maskBankAccount(row.bankAccountNumber),
      bankAccountHash: hashBankAccount(row.bankAccountNumber),
      bankAccountName: row.bankAccountName || '',
      bankDetailStatus: row.bankDetailStatus || 'UNVERIFIED',
      bankDetailsUpdatedBy: row.bankDetailsUpdatedBy || '',
      bankVerifiedBy: row.bankVerifiedBy || null,
      bankVerifiedAt: row.bankVerifiedAt || null,
    };
  }

  function getSupplierBankDetails(supplierId) {
    return supplierBankSnapshot(supplierId);
  }

  function listSupplierBankHistory(supplierId) {
    if (!db.prepare('SELECT id FROM payables_suppliers WHERE id = ?').get(Number(supplierId))) {
      throw new PayablesError(`Supplier #${supplierId} not found.`, 404, 'SUPPLIER_NOT_FOUND');
    }
    return db.prepare(`
      SELECT id, supplier_id AS supplierId, action, bank_bsb AS bankBsb,
             bank_account_last4 AS bankAccountLast4, bank_detail_status AS bankDetailStatus,
             actor_id AS actorId, reason, created_at AS createdAt
      FROM payables_supplier_bank_history WHERE supplier_id = ? ORDER BY id ASC
    `).all(Number(supplierId));
  }

  function createSupplier({
    bookId = 'default',
    supplierCode,
    legalName,
    taxIdRef = '',
    taxFormStatus = 'VERIFIED',
    defaultCurrency = 'AUD',
    discountBps = 0,
    discountDays = 0,
    netDays = 30,
    bankBsb = '',
    bankAccountNumber = '',
    bankAccountName = '',
    actor = null,
  } = {}) {
    if (!String(legalName || '').trim()) {
      throw new PayablesError('Supplier legalName is required.', 400, 'SUPPLIER_NAME_REQUIRED');
    }
    const norm = normalizeSupplierName(legalName);
    const dup = db
      .prepare('SELECT id, supplier_code AS supplierCode FROM payables_suppliers WHERE book_id = ? AND normalized_name = ?')
      .get(String(bookId), norm);
    if (dup) {
      throw new PayablesError(
        `Duplicate supplier detected ("${legalName}" matches existing ${dup.supplierCode}).`,
        409,
        'DUPLICATE_SUPPLIER'
      );
    }
    const code = String(supplierCode || `SUP-${crypto.randomBytes(3).toString('hex').toUpperCase()}`).trim();
    const bank = cleanBankDetails({ bankBsb, bankAccountNumber, bankAccountName });
    const actorId = String(actor?.username || actor?.id || 'system').trim();
    return withTransaction(db, () => {
      const info = db
        .prepare(`
          INSERT INTO payables_suppliers (
            book_id, supplier_code, legal_name, normalized_name, tax_id_ref,
            tax_form_status, default_currency, discount_bps, discount_days, net_days,
            bank_bsb, bank_account_number, bank_account_name, bank_detail_status,
            bank_details_updated_by
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'UNVERIFIED', ?)
        `)
        .run(
          String(bookId),
          code,
          String(legalName).trim(),
          norm,
          String(taxIdRef || ''),
          String(taxFormStatus || 'VERIFIED').toUpperCase(),
          String(defaultCurrency || 'AUD').toUpperCase(),
          Math.max(0, Math.round(Number(discountBps || 0))),
          Math.max(0, Math.round(Number(discountDays || 0))),
          Math.max(0, Math.round(Number(netDays || 30))),
          bank.bsb,
          bank.account,
          bank.accountName,
          actorId
        );
      const supplierId = Number(info.lastInsertRowid);
      db.prepare(`
        INSERT INTO payables_supplier_bank_history (
          supplier_id, action, bank_bsb, bank_account_last4, bank_account_hash,
          bank_detail_status, actor_id, reason
        ) VALUES (?, 'CREATED', ?, ?, ?, 'UNVERIFIED', ?, 'Supplier created')
      `).run(supplierId, bank.bsb, maskBankAccount(bank.account).replace(/^\*+/, ''), hashBankAccount(bank.account), actorId);
      const supplier = db
        .prepare(`
          SELECT id, book_id AS bookId, supplier_code AS supplierCode, legal_name AS legalName,
                 normalized_name AS normalizedName, tax_form_status AS taxFormStatus,
                 discount_bps AS discountBps, discount_days AS discountDays, net_days AS netDays, status,
                 bank_detail_status AS bankDetailStatus, bank_verified_by AS bankVerifiedBy,
                 bank_verified_at AS bankVerifiedAt
          FROM payables_suppliers WHERE id = ?
        `)
        .get(supplierId);
      return { ...supplier, bankBsb: bank.bsb, bankAccountLast4: maskBankAccount(bank.account), bankAccountName: bank.accountName };
    });
  }

  function updateSupplierBankDetails({ supplierId, bankBsb, bankAccountNumber, bankAccountName = '', actorId = 'system', reason = '' } = {}) {
    const supplier = db.prepare('SELECT id, book_id AS bookId FROM payables_suppliers WHERE id = ?').get(Number(supplierId));
    if (!supplier) throw new PayablesError(`Supplier #${supplierId} not found.`, 404, 'SUPPLIER_NOT_FOUND');
    const cleanReason = String(reason || '').trim();
    if (!cleanReason) throw new PayablesError('A reason is required for supplier bank-detail changes.', 400, 'BANK_CHANGE_REASON_REQUIRED');
    const bank = cleanBankDetails({ bankBsb, bankAccountNumber, bankAccountName });
    if (!bank.bsb || !bank.account) throw new PayablesError('Both bankBsb and bankAccountNumber are required.', 400, 'INVALID_BANK_DETAILS');
    const existing = supplierBankSnapshot(supplier.id);
    if (existing.bankBsb === bank.bsb && existing.bankAccountHash === hashBankAccount(bank.account) && existing.bankAccountName === bank.accountName && existing.bankDetailStatus === 'UNVERIFIED') {
      return { supplier: existing, history: listSupplierBankHistory(supplier.id), idempotentReplay: true };
    }
    return withTransaction(db, () => {
      db.prepare(`
        UPDATE payables_suppliers
        SET bank_bsb = ?, bank_account_number = ?, bank_account_name = ?,
            bank_detail_status = 'UNVERIFIED', bank_details_updated_by = ?,
            bank_verified_by = NULL, bank_verified_at = NULL
        WHERE id = ?
      `).run(bank.bsb, bank.account, bank.accountName, String(actorId), supplier.id);
      db.prepare(`
        INSERT INTO payables_supplier_bank_history (
          supplier_id, action, bank_bsb, bank_account_last4, bank_account_hash,
          bank_detail_status, actor_id, reason
        ) VALUES (?, 'UPDATED', ?, ?, ?, 'UNVERIFIED', ?, ?)
      `).run(supplier.id, bank.bsb, maskBankAccount(bank.account).replace(/^\*+/, ''), hashBankAccount(bank.account), String(actorId), cleanReason);
      return { supplier: supplierBankSnapshot(supplier.id), history: listSupplierBankHistory(supplier.id), idempotentReplay: false };
    });
  }

  function verifySupplierBankDetails({ supplierId, verifiedBy, decision = 'VERIFIED', reason = '' } = {}) {
    const supplier = db.prepare('SELECT id FROM payables_suppliers WHERE id = ?').get(Number(supplierId));
    if (!supplier) throw new PayablesError(`Supplier #${supplierId} not found.`, 404, 'SUPPLIER_NOT_FOUND');
    const snapshot = supplierBankSnapshot(supplier.id);
    if (!snapshot.bankBsb || !snapshot.bankAccountHash) {
      throw new PayablesError('Supplier has no bank details to verify.', 409, 'SUPPLIER_BANK_DETAILS_MISSING');
    }
    const actor = String(verifiedBy || '').trim();
    if (!actor) throw new PayablesError('verifiedBy is required.', 400, 'VERIFIER_REQUIRED');
    if (snapshot.bankDetailsUpdatedBy && String(snapshot.bankDetailsUpdatedBy).toLowerCase() === actor.toLowerCase()) {
      throw new PayablesError('The actor who last changed bank details cannot verify the same details.', 409, 'SUPPLIER_BANK_SELF_VERIFICATION_FORBIDDEN');
    }
    const cleanDecision = String(decision || 'VERIFIED').trim().toUpperCase();
    if (!['VERIFIED', 'REJECTED'].includes(cleanDecision)) {
      throw new PayablesError('decision must be VERIFIED or REJECTED.', 400, 'INVALID_BANK_DECISION');
    }
    if (snapshot.bankDetailStatus === cleanDecision) {
      return { supplier: snapshot, history: listSupplierBankHistory(supplier.id), idempotentReplay: true };
    }
    return withTransaction(db, () => {
      const now = utcNowIso();
      db.prepare(`
        UPDATE payables_suppliers SET bank_detail_status = ?, bank_verified_by = ?, bank_verified_at = ? WHERE id = ?
      `).run(cleanDecision, actor, now, supplier.id);
      db.prepare(`
        INSERT INTO payables_supplier_bank_history (
          supplier_id, action, bank_bsb, bank_account_last4, bank_account_hash,
          bank_detail_status, actor_id, reason
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        supplier.id,
        cleanDecision === 'VERIFIED' ? 'VERIFIED' : 'REJECTED',
        snapshot.bankBsb,
        snapshot.bankAccountLast4.replace(/^\*+/, ''),
        snapshot.bankAccountHash,
        cleanDecision,
        actor,
        String(reason || '')
      );
      return { supplier: supplierBankSnapshot(supplier.id), history: listSupplierBankHistory(supplier.id), idempotentReplay: false };
    });
  }

  function createPurchaseOrder({
    bookId = 'default',
    supplierId,
    poNumber,
    orderType = 'STANDARD',
    orderDate = utcNowIso().slice(0, 10),
    subtotalCents = 0,
    taxCents = 0,
  } = {}) {
    const sub = Math.max(0, Math.round(Number(subtotalCents || 0)));
    const tax = Math.max(0, Math.round(Number(taxCents || 0)));
    const total = sub + tax;
    const poNo = String(poNumber || `PO-${crypto.randomBytes(3).toString('hex').toUpperCase()}`).trim();
    const info = db
      .prepare(`
        INSERT INTO payables_purchase_orders (
          book_id, supplier_id, po_number, order_type, order_date,
          subtotal_cents, tax_cents, total_cents, status
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'ISSUED')
      `)
      .run(String(bookId), Number(supplierId), poNo, String(orderType).toUpperCase(), String(orderDate).slice(0, 10), sub, tax, total);
    return db
      .prepare(`
        SELECT id, book_id AS bookId, supplier_id AS supplierId, po_number AS poNumber,
               order_type AS orderType, order_date AS orderDate,
               subtotal_cents AS subtotalCents, tax_cents AS taxCents, total_cents AS totalCents, status
        FROM payables_purchase_orders WHERE id = ?
      `)
      .get(Number(info.lastInsertRowid));
  }

  function recordReceipt({
    bookId = 'default',
    purchaseOrderId,
    supplierId,
    receiptNumber,
    receiptType = 'GOODS_RECEIPT',
    receivedCents,
    receivedBy = 'receiver',
    inspectionStatus = 'PASSED',
  } = {}) {
    const po = db
      .prepare('SELECT id, book_id AS bookId, supplier_id AS supplierId, total_cents AS totalCents, status FROM payables_purchase_orders WHERE id = ?')
      .get(Number(purchaseOrderId));
    if (!po) throw new PayablesError(`PO #${purchaseOrderId} not found.`, 404, 'PO_NOT_FOUND');
    if (String(po.bookId) !== String(bookId) || Number(po.supplierId) !== Number(supplierId)) {
      throw new PayablesError(
        `Receipt supplier/book does not match PO #${purchaseOrderId} ownership.`,
        409,
        'SUPPLIER_PO_MISMATCH'
      );
    }
    if (['CANCELLED', 'CLOSED'].includes(String(po.status || '').toUpperCase())) {
      throw new PayablesError(`PO #${purchaseOrderId} is ${po.status} and cannot accept receipts.`, 409, 'PO_NOT_RECEIVABLE');
    }
    const amount = Math.round(Number(receivedCents || 0));
    if (!Number.isSafeInteger(amount) || amount <= 0) {
      throw new PayablesError('receivedCents must be a positive integer.', 400, 'INVALID_RECEIPT_AMOUNT');
    }
    const receiptTypeValue = String(receiptType || 'GOODS_RECEIPT').trim().toUpperCase();
    if (!['GOODS_RECEIPT', 'SERVICE_SIGN_OFF'].includes(receiptTypeValue)) {
      throw new PayablesError('receiptType must be GOODS_RECEIPT or SERVICE_SIGN_OFF.', 400, 'INVALID_RECEIPT_TYPE');
    }
    const existingReceived = Number(db.prepare(
      'SELECT COALESCE(SUM(received_cents), 0) AS total FROM payables_receipts WHERE purchase_order_id = ?'
    ).get(Number(purchaseOrderId)).total);
    if (existingReceived + amount > Number(po.totalCents)) {
      throw new PayablesError('Receipt amount exceeds the remaining purchase-order value.', 409, 'RECEIPT_EXCEEDS_PO');
    }
    const rNo = String(receiptNumber || `GRN-${crypto.randomBytes(3).toString('hex').toUpperCase()}`).trim();
    return withTransaction(db, () => {
      const info = db
        .prepare(`
          INSERT INTO payables_receipts (
            book_id, purchase_order_id, supplier_id, receipt_number,
            receipt_type, received_cents, received_by, inspection_status
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        `)
        .run(
          String(bookId),
          Number(purchaseOrderId),
          Number(supplierId),
          rNo,
          receiptTypeValue,
          amount,
          String(receivedBy),
          String(inspectionStatus).toUpperCase()
        );
      const nextStatus = existingReceived + amount >= Number(po.totalCents) ? 'CLOSED' : 'PARTIALLY_RECEIVED';
      db.prepare('UPDATE payables_purchase_orders SET status = ? WHERE id = ?').run(nextStatus, Number(purchaseOrderId));
      return db
        .prepare(`
          SELECT id, purchase_order_id AS purchaseOrderId, supplier_id AS supplierId,
                 receipt_number AS receiptNumber, receipt_type AS receiptType,
                 received_cents AS receivedCents, received_by AS receivedBy,
                 inspection_status AS inspectionStatus
          FROM payables_receipts WHERE id = ?
        `)
        .get(Number(info.lastInsertRowid));
    });
  }

  function listPurchaseOrderAmendments(purchaseOrderId) {
    if (!db.prepare('SELECT id FROM payables_purchase_orders WHERE id = ?').get(Number(purchaseOrderId))) {
      throw new PayablesError(`PO #${purchaseOrderId} not found.`, 404, 'PO_NOT_FOUND');
    }
    return db.prepare(`
      SELECT id, purchase_order_id AS purchaseOrderId, event_type AS eventType,
             old_total_cents AS oldTotalCents, new_total_cents AS newTotalCents,
             reason, changed_by AS changedBy, created_at AS createdAt
      FROM payables_purchase_order_amendments WHERE purchase_order_id = ? ORDER BY id ASC
    `).all(Number(purchaseOrderId));
  }

  function amendPurchaseOrder({ purchaseOrderId, subtotalCents = null, taxCents = null, orderDate = null, reason = '', actorId = 'system' } = {}) {
    const po = db.prepare('SELECT * FROM payables_purchase_orders WHERE id = ?').get(Number(purchaseOrderId));
    if (!po) throw new PayablesError(`PO #${purchaseOrderId} not found.`, 404, 'PO_NOT_FOUND');
    if (['CANCELLED', 'CLOSED'].includes(String(po.status))) {
      throw new PayablesError('Cancelled or closed purchase orders cannot be amended.', 409, 'PO_NOT_AMENDABLE');
    }
    const cleanReason = String(reason || '').trim();
    if (!cleanReason) throw new PayablesError('A reason is required for purchase-order amendments.', 400, 'PO_AMEND_REASON_REQUIRED');
    const newSub = subtotalCents === null || subtotalCents === undefined ? Number(po.subtotal_cents) : Math.round(Number(subtotalCents));
    const newTax = taxCents === null || taxCents === undefined ? Number(po.tax_cents) : Math.round(Number(taxCents));
    if (!Number.isSafeInteger(newSub) || newSub < 0 || !Number.isSafeInteger(newTax) || newTax < 0) {
      throw new PayablesError('Purchase-order subtotal and tax must be non-negative integer-cent amounts.', 400, 'INVALID_PO_AMOUNT');
    }
    const newTotal = newSub + newTax;
    if (!Number.isSafeInteger(newTotal) || newTotal <= 0) {
      throw new PayablesError('Purchase-order total must be positive.', 400, 'INVALID_PO_AMOUNT');
    }
    const received = Number(db.prepare('SELECT COALESCE(SUM(received_cents), 0) AS total FROM payables_receipts WHERE purchase_order_id = ?').get(po.id).total);
    if (newTotal < received) {
      throw new PayablesError('Amended PO total cannot be less than already received value.', 409, 'PO_AMEND_BELOW_RECEIPTS');
    }
    const cleanDate = orderDate ? String(orderDate).slice(0, 10) : po.order_date;
    return withTransaction(db, () => {
      db.prepare(`
        UPDATE payables_purchase_orders SET subtotal_cents = ?, tax_cents = ?, total_cents = ?, order_date = ? WHERE id = ?
      `).run(newSub, newTax, newTotal, cleanDate, po.id);
      db.prepare(`
        INSERT INTO payables_purchase_order_amendments (purchase_order_id, event_type, old_total_cents, new_total_cents, reason, changed_by)
        VALUES (?, 'AMENDED', ?, ?, ?, ?)
      `).run(po.id, Number(po.total_cents), newTotal, cleanReason, String(actorId));
      return db.prepare(`
        SELECT id, book_id AS bookId, supplier_id AS supplierId, po_number AS poNumber,
               order_type AS orderType, order_date AS orderDate,
               subtotal_cents AS subtotalCents, tax_cents AS taxCents, total_cents AS totalCents, status
        FROM payables_purchase_orders WHERE id = ?
      `).get(po.id);
    });
  }

  function cancelPurchaseOrder({ purchaseOrderId, reason = '', actorId = 'system' } = {}) {
    const po = db.prepare('SELECT * FROM payables_purchase_orders WHERE id = ?').get(Number(purchaseOrderId));
    if (!po) throw new PayablesError(`PO #${purchaseOrderId} not found.`, 404, 'PO_NOT_FOUND');
    if (['CLOSED', 'CANCELLED'].includes(String(po.status))) {
      throw new PayablesError('Purchase order is already closed or cancelled.', 409, 'PO_NOT_CANCELLABLE');
    }
    const cleanReason = String(reason || '').trim();
    if (!cleanReason) throw new PayablesError('A reason is required to cancel a purchase order.', 400, 'PO_CANCEL_REASON_REQUIRED');
    const received = Number(db.prepare('SELECT COALESCE(SUM(received_cents), 0) AS total FROM payables_receipts WHERE purchase_order_id = ?').get(po.id).total);
    const invoices = Number(db.prepare('SELECT COUNT(*) AS count FROM payables_invoices WHERE purchase_order_id = ?').get(po.id).count);
    if (received > 0 || invoices > 0) {
      throw new PayablesError('Purchase orders with receipts or invoices cannot be cancelled.', 409, 'PO_HAS_ACTIVITY');
    }
    return withTransaction(db, () => {
      db.prepare("UPDATE payables_purchase_orders SET status = 'CANCELLED' WHERE id = ?").run(po.id);
      db.prepare(`
        INSERT INTO payables_purchase_order_amendments (purchase_order_id, event_type, old_total_cents, new_total_cents, reason, changed_by)
        VALUES (?, 'CANCELLED', ?, ?, ?, ?)
      `).run(po.id, Number(po.total_cents), Number(po.total_cents), cleanReason, String(actorId));
      return db.prepare('SELECT id, status FROM payables_purchase_orders WHERE id = ?').get(po.id);
    });
  }

  function closePurchaseOrder({ purchaseOrderId, reason = '', actorId = 'system' } = {}) {
    const po = db.prepare('SELECT * FROM payables_purchase_orders WHERE id = ?').get(Number(purchaseOrderId));
    if (!po) throw new PayablesError(`PO #${purchaseOrderId} not found.`, 404, 'PO_NOT_FOUND');
    if (['CLOSED', 'CANCELLED'].includes(String(po.status))) {
      throw new PayablesError('Purchase order is already closed or cancelled.', 409, 'PO_NOT_CLOSABLE');
    }
    return withTransaction(db, () => {
      db.prepare("UPDATE payables_purchase_orders SET status = 'CLOSED' WHERE id = ?").run(po.id);
      db.prepare(`
        INSERT INTO payables_purchase_order_amendments (purchase_order_id, event_type, old_total_cents, new_total_cents, reason, changed_by)
        VALUES (?, 'CLOSED', ?, ?, ?, ?)
      `).run(po.id, Number(po.total_cents), Number(po.total_cents), String(reason || ''), String(actorId));
      return db.prepare('SELECT id, status FROM payables_purchase_orders WHERE id = ?').get(po.id);
    });
  }

  /**
   * Capture supplier invoice with multi-layer duplicate prevention and 2-way/3-way tolerance matching.
   */
  function captureAndMatchInvoice({
    bookId = 'default',
    supplierId,
    purchaseOrderId = null,
    invoiceNumber,
    invoiceDate = utcNowIso().slice(0, 10),
    dueDate = utcNowIso().slice(0, 10),
    subtotalCents = 0,
    taxCents = 0,
    taxTreatment = 'NONE',
    toleranceCents = 100,
    requireThreeWayMatch = false,
    emitOutboxOnMatch = true,
    ledgerId = 1,
    lines = [],
    actor = null,
  } = {}) {
    const normInv = normalizeInvoiceNumber(invoiceNumber);
    const existing = db
      .prepare(`
        SELECT id, invoice_number_raw AS invoiceNumberRaw
        FROM payables_invoices
        WHERE book_id = ? AND supplier_id = ? AND invoice_number_normalized = ?
      `)
      .get(String(bookId), Number(supplierId), normInv);
    if (existing) {
      throw new PayablesError(
        `Duplicate invoice "${invoiceNumber}" (normalized "${normInv}") already exists for supplier #${supplierId}.`,
        409,
        'DUPLICATE_INVOICE'
      );
    }

    const sub = Number(subtotalCents);
    const tax = Number(taxCents);
    const treatment = String(taxTreatment || 'NONE').trim().toUpperCase();
    if (!Number.isSafeInteger(sub) || sub <= 0 || !Number.isSafeInteger(tax) || tax < 0) {
      throw new PayablesError('Supplier invoice subtotal and tax must be valid integer-cent amounts; subtotal must be positive.', 400, 'INVALID_INVOICE_AMOUNTS');
    }
    if (!['NONE', 'GST_FREE', 'TAX_EXCLUSIVE'].includes(treatment)) {
      throw new PayablesError('Supplier invoice taxTreatment must be NONE, GST_FREE or TAX_EXCLUSIVE.', 400, 'INVALID_INVOICE_TAX_TREATMENT');
    }
    if ((tax > 0 && treatment !== 'TAX_EXCLUSIVE') || (tax === 0 && treatment === 'TAX_EXCLUSIVE')) {
      throw new PayablesError('A positive invoice tax amount requires TAX_EXCLUSIVE treatment; a zero-tax invoice must use NONE or GST_FREE.', 422, 'INVOICE_TAX_TREATMENT_MISMATCH');
    }
    const total = sub + tax;
    if (!Number.isSafeInteger(total)) {
      throw new PayablesError('Supplier invoice gross amount exceeds the supported integer-cent range.', 400, 'INVALID_INVOICE_AMOUNTS');
    }
    if (lines !== undefined && lines !== null && !Array.isArray(lines)) {
      throw new PayablesError('Supplier invoice lines must be an array.', 400, 'INVALID_INVOICE_LINES');
    }
    const rawLines = Array.isArray(lines) ? lines : [];
    const plannedLines = [];
    if (rawLines.length > 0) {
      const seenLineNos = new Set();
      let lineNetSum = 0;
      let lineTaxSum = 0;
      for (const rawLine of rawLines) {
        if (!rawLine || typeof rawLine !== 'object' || Array.isArray(rawLine)) {
          throw new PayablesError('Each supplier invoice line must be an object.', 400, 'INVALID_INVOICE_LINES');
        }
        const lineNo = Number(rawLine.lineNo);
        const lineAmount = Number(rawLine.amountCents);
        const lineTax = Number(rawLine.taxCents ?? 0);
        if (!Number.isSafeInteger(lineNo) || lineNo <= 0 || seenLineNos.has(lineNo)) {
          throw new PayablesError('Invoice lineNo values must be unique positive integers.', 400, 'INVALID_INVOICE_LINE_NUMBER');
        }
        if (!Number.isSafeInteger(lineAmount) || lineAmount <= 0 || !Number.isSafeInteger(lineTax) || lineTax < 0) {
          throw new PayablesError('Invoice line amountCents must be positive and taxCents non-negative integer cents.', 400, 'INVALID_INVOICE_LINE_AMOUNTS');
        }
        const gross = lineAmount + lineTax;
        if (!Number.isSafeInteger(gross)) {
          throw new PayablesError('Invoice line gross amount exceeds the supported integer-cent range.', 400, 'INVALID_INVOICE_LINE_AMOUNTS');
        }
        if (rawLine.allocations !== undefined && rawLine.allocations !== null && !Array.isArray(rawLine.allocations)) {
          throw new PayablesError('Invoice line allocations must be an array.', 400, 'INVALID_PROJECT_COST_ALLOCATIONS');
        }
        const rawAllocations = Array.isArray(rawLine.allocations) ? rawLine.allocations : [];
        const allocations = [];
        if (rawAllocations.length > 0) {
          const seenTargets = new Set();
          let allocationSum = 0;
          for (const rawAllocation of rawAllocations) {
            if (!rawAllocation || typeof rawAllocation !== 'object' || Array.isArray(rawAllocation)) {
              throw new PayablesError('Each project/WBS allocation must be an object.', 400, 'INVALID_PROJECT_COST_ALLOCATIONS');
            }
            const projectId = Number(rawAllocation.projectId);
            const wbsElementId = Number(rawAllocation.wbsElementId);
            const amount = Number(rawAllocation.amountCents);
            if (!Number.isSafeInteger(projectId) || projectId <= 0 || !Number.isSafeInteger(wbsElementId) || wbsElementId <= 0) {
              throw new PayablesError('Allocation projectId and wbsElementId must be positive integers.', 400, 'INVALID_PROJECT_COST_ALLOCATIONS');
            }
            if (!Number.isSafeInteger(amount) || amount <= 0 || !Number.isSafeInteger(allocationSum + amount)) {
              throw new PayablesError('Allocation amountCents must be a positive integer-cent amount.', 400, 'INVALID_PROJECT_COST_ALLOCATIONS');
            }
            const targetKey = `${projectId}:${wbsElementId}`;
            if (seenTargets.has(targetKey)) {
              throw new PayablesError('A line cannot contain duplicate project/WBS allocations.', 422, 'DUPLICATE_PROJECT_COST_ALLOCATION');
            }
            seenTargets.add(targetKey);
            allocationSum += amount;
            allocations.push({
              projectId,
              wbsElementId,
              amountCents: amount,
              description: String(rawAllocation.description || rawLine.description || '').trim(),
            });
          }
          if (allocationSum !== gross) {
            throw new PayablesError('Invoice line project/WBS allocations must sum exactly to the line gross amount.', 422, 'INVOICE_LINE_ALLOCATION_MISMATCH');
          }
        }
        seenLineNos.add(lineNo);
        lineNetSum += lineAmount;
        lineTaxSum += lineTax;
        plannedLines.push({
          lineNo,
          description: String(rawLine.description || '').trim(),
          amountCents: lineAmount,
          taxCents: lineTax,
          isAbnormalRework: Boolean(rawLine.isAbnormalRework),
          allocations,
          grossCents: gross,
        });
      }
      if (lineNetSum !== sub || lineTaxSum !== tax) {
        throw new PayablesError('Invoice line net and tax totals must equal the invoice header amounts.', 422, 'INVOICE_LINE_TOTAL_MISMATCH');
      }
    }
    const supplierRow = db.prepare(
      'SELECT id, default_currency AS currency FROM payables_suppliers WHERE id = ? AND book_id = ?'
    ).get(Number(supplierId), String(bookId));
    const invoiceCurrency = String(supplierRow?.currency || 'AUD').trim().toUpperCase();

    return withTransaction(db, () => {
      let matchStatus = 'UNMATCHED';
      let matchVarianceCents = 0;
      const plannedReceiptAllocations = [];

      if (purchaseOrderId) {
        const po = db
          .prepare('SELECT id, book_id AS bookId, supplier_id AS supplierId, total_cents AS totalCents FROM payables_purchase_orders WHERE id = ?')
          .get(Number(purchaseOrderId));
        if (!po) throw new PayablesError(`PO #${purchaseOrderId} not found.`, 404, 'PO_NOT_FOUND');
        if (String(po.bookId) !== String(bookId) || Number(po.supplierId) !== Number(supplierId)) {
          throw new PayablesError(
            `Invoice supplier/book does not match PO #${purchaseOrderId} ownership.`,
            409,
            'SUPPLIER_PO_MISMATCH'
          );
        }

        const poDiff = Math.abs(total - Number(po.totalCents));
        matchVarianceCents = total - Number(po.totalCents);

        if (requireThreeWayMatch) {
          const receipts = db.prepare(`
            SELECT r.id, r.received_cents AS receivedCents,
                   COALESCE((
                     SELECT SUM(a.allocated_cents)
                     FROM payables_invoice_receipt_allocations a
                     WHERE a.receipt_id = r.id AND a.status = 'ACTIVE'
                   ), 0) AS allocatedCents
            FROM payables_receipts r
            WHERE r.purchase_order_id = ? AND r.supplier_id = ? AND r.book_id = ? AND r.inspection_status = 'PASSED'
            ORDER BY r.id ASC
          `).all(Number(purchaseOrderId), Number(supplierId), String(bookId));
          const returnedRow = db.prepare(`
            SELECT COALESCE(SUM(confirmed_value_cents), 0) AS returnedCents
            FROM payables_stock_receipt_links
            WHERE purchase_order_id = ? AND supplier_id = ? AND book_id = ?
              AND event_type = 'STOCK_GOODS_RECEIPT_RETURNED'
          `).get(Number(purchaseOrderId), Number(supplierId), String(bookId));
          const returnedCents = Math.max(0, Number(returnedRow?.returnedCents || 0));
          const grossAvailableSum = receipts.reduce((sum, r) => sum + Math.max(0, Number(r.receivedCents) - Number(r.allocatedCents)), 0);
          const availableSum = Math.max(0, grossAvailableSum - returnedCents);
          const recDiff = Math.abs(total - availableSum);
          matchStatus =
            availableSum > 0 && poDiff <= toleranceCents && recDiff <= toleranceCents ? 'MATCHED' : 'EXCEPTION_HOLD';
          if (matchStatus === 'MATCHED') {
            let remainingToAllocate = Math.min(total, availableSum);
            for (const r of receipts) {
              if (remainingToAllocate <= 0) break;
              const avail = Math.max(0, Number(r.receivedCents) - Number(r.allocatedCents));
              if (avail <= 0) continue;
              const take = Math.min(avail, remainingToAllocate);
              plannedReceiptAllocations.push({ receiptId: Number(r.id), allocatedCents: take });
              remainingToAllocate -= take;
            }
          }
        } else {
          matchStatus = poDiff <= toleranceCents ? 'MATCHED' : 'EXCEPTION_HOLD';
        }
      }

      const approvalStatus = matchStatus === 'MATCHED' ? 'APPROVED' : 'PENDING_APPROVAL';

      const capturedBy = String(actor?.username || actor?.id || 'system').trim();
      const info = db
        .prepare(`
          INSERT INTO payables_invoices (
            book_id, supplier_id, purchase_order_id, invoice_number_raw,
            invoice_number_normalized, invoice_date, due_date,
            subtotal_cents, tax_cents, tax_treatment, total_cents, ledger_id,
            match_status, approval_status, captured_by
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `)
        .run(
          String(bookId),
          Number(supplierId),
          purchaseOrderId ? Number(purchaseOrderId) : null,
          String(invoiceNumber || '').trim(),
          normInv,
          String(invoiceDate).slice(0, 10),
          String(dueDate).slice(0, 10),
          sub,
          tax,
          treatment,
          total,
          Number(ledgerId),
          matchStatus,
          approvalStatus,
          capturedBy
        );
      const invId = Number(info.lastInsertRowid);
      db.prepare(`
        INSERT INTO payables_invoice_events (invoice_id, event_type, actor_id, payload_json)
        VALUES (?, 'CAPTURED', ?, ?)
      `).run(invId, capturedBy, JSON.stringify({ matchStatus, varianceCents: matchVarianceCents }));

      const persistedLines = [];
      const persistedAllocations = [];
      const effectiveDate = String(invoiceDate).slice(0, 10);
      for (const line of plannedLines) {
        const lineInfo = db.prepare(`
          INSERT INTO payables_invoice_lines (
            invoice_id, line_no, description, amount_cents, tax_cents, is_abnormal_rework
          ) VALUES (?, ?, ?, ?, ?, ?)
        `).run(
          invId,
          line.lineNo,
          line.description,
          line.amountCents,
          line.taxCents,
          line.isAbnormalRework ? 1 : 0
        );
        const lineId = Number(lineInfo.lastInsertRowid);
        persistedLines.push({
          id: lineId,
          invoiceId: invId,
          lineNo: line.lineNo,
          description: line.description,
          amountCents: line.amountCents,
          taxCents: line.taxCents,
          grossCents: line.grossCents,
          isAbnormalRework: line.isAbnormalRework,
          allocations: [],
        });
        for (const allocation of line.allocations) {
          const idemKey = `ap_pca_${invId}_${lineId}_${allocation.projectId}_${allocation.wbsElementId}`;
          const allocationInfo = db.prepare(`
            INSERT INTO payables_project_cost_allocations (
              idempotency_key, allocation_kind, invoice_id, invoice_line_id,
              project_id, wbs_element_id, entity_id, ledger_id, amount_cents,
              currency, tax_treatment, effective_date, is_abnormal_rework,
              description, status
            ) VALUES (?, 'COST', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending')
          `).run(
            idemKey,
            invId,
            lineId,
            allocation.projectId,
            allocation.wbsElementId,
            String(bookId),
            Number(ledgerId),
            allocation.amountCents,
            invoiceCurrency,
            treatment,
            effectiveDate,
            line.isAbnormalRework ? 1 : 0,
            allocation.description
          );
          const allocationRow = db.prepare('SELECT * FROM payables_project_cost_allocations WHERE id = ?').get(Number(allocationInfo.lastInsertRowid));
          const mappedAllocation = mapProjectCostAllocation(allocationRow);
          persistedAllocations.push(mappedAllocation);
          persistedLines[persistedLines.length - 1].allocations.push(mappedAllocation);
        }
      }

      for (const alloc of plannedReceiptAllocations) {
        db.prepare(`
          INSERT INTO payables_invoice_receipt_allocations (invoice_id, receipt_id, purchase_order_id, allocated_cents, status)
          VALUES (?, ?, ?, ?, 'ACTIVE')
        `).run(invId, alloc.receiptId, Number(purchaseOrderId), alloc.allocatedCents);
      }

      let outboxEvent = null;
      if (emitOutboxOnMatch && matchStatus === 'MATCHED') {
        const idem = `ap_inv_${invId}_${normInv}`;
        const oInfo = db
          .prepare(`
            INSERT INTO payables_events_outbox (
              idempotency_key, event_type, aggregate_id, entity_id, ledger_id,
              effective_date, external_ref, description, payload_json, status
            ) VALUES (?, 'PAYABLES_INVOICE_POSTED', ?, ?, ?, ?, ?, ?, ?, 'pending')
          `)
          .run(
            idem,
            invId,
            String(bookId),
            Number(ledgerId),
            String(invoiceDate).slice(0, 10),
            String(invoiceNumber),
            `Supplier Invoice ${invoiceNumber}`,
            JSON.stringify({ invoiceId: invId, supplierId: Number(supplierId), subtotalCents: sub, taxCents: tax, taxTreatment: treatment, amountCents: total })
          );
        outboxEvent = { outboxEventId: Number(oInfo.lastInsertRowid), idempotencyKey: idem, status: 'pending' };
        attachOutboxProvenance(db, 'payables_events_outbox', outboxEvent.outboxEventId, actor, {
          sourceActionRef: 'payables.invoice.capture_and_match',
          sourceRecordRef: `payables_invoices:${invId}`,
          sourceEventRef: `payables_events_outbox:${outboxEvent.outboxEventId}`,
          fallbackSystemActorId: 'system:payables.internal',
        });
      }

      return {
        invoice: db
          .prepare(`
            SELECT id, book_id AS bookId, supplier_id AS supplierId, purchase_order_id AS purchaseOrderId,
                   invoice_number_raw AS invoiceNumberRaw, invoice_number_normalized AS invoiceNumberNormalized,
                   total_cents AS totalCents, tax_treatment AS taxTreatment, match_status AS matchStatus,
                   approval_status AS approvalStatus, posting_status AS postingStatus,
                   journal_entry_id AS journalEntryId, books_event_id AS booksEventId
            FROM payables_invoices WHERE id = ?
          `)
          .get(invId),
        matchVarianceCents,
        outboxEvent,
        lines: persistedLines,
        projectAllocations: persistedAllocations,
      };
    });
  }

  function waiveInvoiceMatchException({ invoiceId, waivedBy, reason, ledgerId = 1 } = {}) {
    const invoice = db.prepare('SELECT * FROM payables_invoices WHERE id = ?').get(Number(invoiceId));
    if (!invoice) throw new PayablesError(`Supplier invoice #${invoiceId} not found.`, 404, 'INVOICE_NOT_FOUND');
    if (Number(invoice.ledger_id) !== Number(ledgerId)) {
      throw new PayablesError('Invoice is outside the authorized ledger context.', 403, 'INVOICE_LEDGER_SCOPE_MISMATCH');
    }
    const actor = String(waivedBy || '').trim();
    if (!actor) throw new PayablesError('waivedBy is required.', 400, 'WAIVER_ACTOR_REQUIRED');
    const cleanReason = String(reason || '').trim();
    if (!cleanReason) throw new PayablesError('A reason is required to waive an invoice match exception.', 400, 'WAIVER_REASON_REQUIRED');
    if (invoice.match_status === 'WAIVED' && invoice.approval_status === 'APPROVED') {
      return {
        invoice: db.prepare(`
          SELECT id, book_id AS bookId, ledger_id AS ledgerId, supplier_id AS supplierId,
                 invoice_number_raw AS invoiceNumberRaw, total_cents AS totalCents,
                 match_status AS matchStatus, approval_status AS approvalStatus,
                 posting_status AS postingStatus, waived_by AS waivedBy, waived_at AS waivedAt,
                 waiver_reason AS waiverReason
          FROM payables_invoices WHERE id = ?
        `).get(invoice.id),
        outboxEvent: db.prepare("SELECT id AS outboxEventId, status FROM payables_events_outbox WHERE idempotency_key = ?").get(`ap_inv_${invoice.id}_${invoice.invoice_number_normalized}_waived`) || null,
        idempotentReplay: true,
      };
    }
    if (invoice.match_status !== 'EXCEPTION_HOLD' || invoice.approval_status !== 'PENDING_APPROVAL') {
      throw new PayablesError('Only an EXCEPTION_HOLD invoice awaiting approval can be waived.', 409, 'INVOICE_NOT_WAIVABLE');
    }
    if (invoice.captured_by && String(invoice.captured_by).toLowerCase() === actor.toLowerCase()) {
      throw new PayablesError('The invoice capturer cannot waive their own match exception.', 403, 'INVOICE_WAIVER_SELF_APPROVAL_FORBIDDEN');
    }
    return withTransaction(db, () => {
      const now = utcNowIso();
      db.prepare(`
        UPDATE payables_invoices
        SET match_status = 'WAIVED', approval_status = 'APPROVED', waived_by = ?, waived_at = ?, waiver_reason = ?
        WHERE id = ?
      `).run(actor, now, cleanReason, invoice.id);
      db.prepare(`
        INSERT INTO payables_invoice_events (invoice_id, event_type, actor_id, reason, payload_json)
        VALUES (?, 'EXCEPTION_WAIVED', ?, ?, ?)
      `).run(invoice.id, actor, cleanReason, JSON.stringify({ previousMatchStatus: invoice.match_status }));
      const idem = `ap_inv_${invoice.id}_${invoice.invoice_number_normalized}_waived`;
      let outbox = db.prepare('SELECT id AS outboxEventId, status, idempotency_key AS idempotencyKey FROM payables_events_outbox WHERE idempotency_key = ?').get(idem);
      if (!outbox) {
        const payload = {
          invoiceId: Number(invoice.id),
          supplierId: Number(invoice.supplier_id),
          subtotalCents: Number(invoice.subtotal_cents),
          taxCents: Number(invoice.tax_cents),
          taxTreatment: invoice.tax_treatment,
          amountCents: Number(invoice.total_cents),
        };
        const outboxResult = db.prepare(`
          INSERT INTO payables_events_outbox (
            idempotency_key, event_type, aggregate_id, entity_id, ledger_id,
            effective_date, external_ref, description, payload_json, status
          ) VALUES (?, 'PAYABLES_INVOICE_POSTED', ?, ?, ?, ?, ?, ?, ?, 'pending')
        `).run(
          idem,
          invoice.id,
          String(invoice.book_id),
          Number(invoice.ledger_id),
          String(invoice.invoice_date).slice(0, 10),
          String(invoice.invoice_number_raw),
          `Waived Supplier Invoice ${invoice.invoice_number_raw} (${cleanReason})`,
          JSON.stringify(payload)
        );
        const outboxEventId = Number(outboxResult.lastInsertRowid);
        attachOutboxProvenance(db, 'payables_events_outbox', outboxEventId, { username: actor }, {
          sourceActionRef: 'payables.invoice.waive_match_exception',
          sourceRecordRef: `payables_invoices:${invoice.id}`,
          sourceEventRef: `payables_events_outbox:${outboxEventId}`,
          fallbackSystemActorId: 'system:payables.internal',
        });
        outbox = { outboxEventId, status: 'pending', idempotencyKey: idem };
      }
      return {
        invoice: db.prepare(`
          SELECT id, book_id AS bookId, ledger_id AS ledgerId, supplier_id AS supplierId,
                 invoice_number_raw AS invoiceNumberRaw, total_cents AS totalCents,
                 match_status AS matchStatus, approval_status AS approvalStatus,
                 posting_status AS postingStatus, waived_by AS waivedBy, waived_at AS waivedAt,
                 waiver_reason AS waiverReason
          FROM payables_invoices WHERE id = ?
        `).get(invoice.id),
        outboxEvent: outbox,
        idempotentReplay: false,
      };
    });
  }

  function createPaymentBatch({
    bookId = 'default',
    batchNumber,
    paymentDate = utcNowIso().slice(0, 10),
    paymentRail = 'ACH_EFT',
    isOffCycleRush = false,
    rushReason = '',
    totalCents = 0,
    ledgerId = 1,
    preparedBy = 'ap.processor',
  } = {}) {
    if (Number(totalCents || 0) !== 0) {
      throw new PayablesError('Payment batch totals are derived from immutable payment items; do not submit totalCents.', 422, 'BATCH_TOTAL_DERIVED');
    }
    if (!Number.isSafeInteger(Number(ledgerId)) || Number(ledgerId) <= 0) {
      throw new PayablesError('A valid authorized ledgerId is required for a payment batch.', 400, 'PAYABLES_LEDGER_REQUIRED');
    }
    if (isOffCycleRush && String(rushReason || '').trim().length < 5) {
      throw new PayablesError('Rush/off-cycle payment batches require an explicit rushReason.', 400, 'RUSH_REASON_REQUIRED');
    }
    const bNo = String(batchNumber || `PAY-${crypto.randomBytes(3).toString('hex').toUpperCase()}`).trim();
    return withTransaction(db, () => {
      const info = db
        .prepare(`
          INSERT INTO payables_payment_batches (
            book_id, batch_number, payment_date, payment_rail, is_off_cycle_rush,
            rush_reason, total_cents, ledger_id, currency, status, prepared_by
          ) VALUES (?, ?, ?, ?, ?, ?, 0, ?, NULL, 'DRAFT', ?)
        `)
        .run(
          String(bookId),
          bNo,
          String(paymentDate).slice(0, 10),
          String(paymentRail),
          isOffCycleRush ? 1 : 0,
          String(rushReason || ''),
          Number(ledgerId),
          String(preparedBy)
        );
      const batchId = Number(info.lastInsertRowid);
      db.prepare(`
        INSERT INTO payables_payment_batch_events (batch_id, event_type, actor_id, payload_json)
        VALUES (?, 'BATCH_PREPARED', ?, ?)
      `).run(batchId, String(preparedBy), JSON.stringify({ batchNumber: bNo, ledgerId: Number(ledgerId) }));
      return db.prepare(`
        SELECT id, book_id AS bookId, batch_number AS batchNumber, payment_date AS paymentDate,
               payment_rail AS paymentRail, total_cents AS totalCents, ledger_id AS ledgerId,
               currency, status, prepared_by AS preparedBy, approved_by AS approvedBy
        FROM payables_payment_batches WHERE id = ?
      `).get(batchId);
    });
  }

  function addPaymentItem({ batchId, invoiceId, createdBy = 'ap.processor', ledgerId = 1 } = {}) {
    return withTransaction(db, () => {
      const batch = db.prepare(`
        SELECT id, book_id AS bookId, ledger_id AS ledgerId, currency, status
        FROM payables_payment_batches WHERE id = ?
      `).get(Number(batchId));
      if (!batch) throw new PayablesError(`Payment batch #${batchId} not found.`, 404, 'BATCH_NOT_FOUND');
      if (Number(batch.ledgerId) !== Number(ledgerId)) {
        throw new PayablesError('Payment batch is outside the authorized ledger context.', 403, 'PAYMENT_BATCH_LEDGER_SCOPE_MISMATCH');
      }
      if (batch.status !== 'DRAFT') {
        throw new PayablesError('Payment items can only be added to a draft batch.', 409, 'BATCH_NOT_DRAFT');
      }

      const existing = db.prepare(`
        SELECT id, batch_id AS batchId, invoice_id AS invoiceId, supplier_id AS supplierId,
               ledger_id AS ledgerId, currency, amount_cents AS amountCents,
               idempotency_key AS idempotencyKey, status, created_by AS createdBy
        FROM payables_payment_items WHERE batch_id = ? AND invoice_id = ?
      `).get(Number(batchId), Number(invoiceId));
      if (existing) return existing;

      const batchItemCount = Number(db.prepare(`
        SELECT COUNT(*) AS count FROM payables_payment_items
        WHERE batch_id = ? AND status != 'VOIDED'
      `).get(Number(batchId)).count);
      if (batchItemCount >= 1) {
        throw new PayablesError('The initial supplier-payment slice supports one invoice item per batch.', 422, 'BATCH_ITEM_LIMIT_REACHED', { maxItems: 1 });
      }

      const invoice = db.prepare(`
        SELECT id, book_id AS bookId, supplier_id AS supplierId, ledger_id AS ledgerId,
               currency, total_cents AS totalCents, match_status AS matchStatus,
               approval_status AS approvalStatus, posting_status AS postingStatus,
               books_event_id AS booksEventId, journal_entry_id AS journalEntryId
        FROM payables_invoices WHERE id = ?
      `).get(Number(invoiceId));
      if (!invoice) throw new PayablesError(`Supplier invoice #${invoiceId} not found.`, 404, 'INVOICE_NOT_FOUND');
      if (invoice.bookId !== batch.bookId || Number(invoice.ledgerId) !== Number(batch.ledgerId)) {
        throw new PayablesError('Supplier invoice and payment batch must belong to the same entity and ledger.', 409, 'PAYMENT_ITEM_SCOPE_MISMATCH');
      }
      if (invoice.postingStatus !== 'POSTED' || invoice.approvalStatus !== 'APPROVED' || invoice.matchStatus !== 'MATCHED') {
        throw new PayablesError('Only matched, approved and Books-posted supplier invoices can be paid.', 409, 'INVOICE_NOT_PAYABLE');
      }
      if (!Number.isSafeInteger(Number(invoice.booksEventId)) || Number(invoice.booksEventId) <= 0 ||
          !Number.isSafeInteger(Number(invoice.journalEntryId)) || Number(invoice.journalEntryId) <= 0) {
        throw new PayablesError('Supplier invoice is missing its original Books event and journal provenance.', 409, 'INVOICE_BOOKS_PROVENANCE_REQUIRED');
      }
      if (batch.currency && batch.currency !== invoice.currency) {
        throw new PayablesError('Payment batch currency must match its supplier invoice currency.', 409, 'PAYMENT_CURRENCY_MISMATCH');
      }

      const alreadyAllocated = Number(db.prepare(`
        SELECT COALESCE(SUM(amount_cents), 0) AS amount
        FROM payables_payment_items
        WHERE invoice_id = ? AND status NOT IN ('VOIDED', 'RETURNED')
      `).get(Number(invoiceId)).amount);
      const outstanding = Number(invoice.totalCents) - alreadyAllocated;
      if (!Number.isSafeInteger(outstanding) || outstanding <= 0) {
        throw new PayablesError('Supplier invoice has no remaining payable balance.', 409, 'INVOICE_NO_OUTSTANDING_BALANCE');
      }
      // Initial slice is full-balance only. Partial payments require a separate approved allocation model.
      if (alreadyAllocated !== 0) {
        throw new PayablesError('Supplier invoice already has an active payment allocation.', 409, 'INVOICE_ALREADY_ALLOCATED');
      }

      const idempotencyKey = `ap_payment_item_${Number(batchId)}_${Number(invoiceId)}`;
      const info = db.prepare(`
        INSERT INTO payables_payment_items (
          batch_id, invoice_id, supplier_id, ledger_id, currency, amount_cents,
          idempotency_key, status, created_by
        ) VALUES (?, ?, ?, ?, ?, ?, ?, 'RESERVED', ?)
      `).run(
        Number(batchId), Number(invoiceId), Number(invoice.supplierId), Number(invoice.ledgerId),
        String(invoice.currency), outstanding, idempotencyKey, String(createdBy)
      );
      db.prepare('UPDATE payables_payment_batches SET currency = ? WHERE id = ? AND currency IS NULL')
        .run(String(invoice.currency), Number(batchId));
      const itemId = Number(info.lastInsertRowid);
      db.prepare(`
        INSERT INTO payables_payment_batch_events (batch_id, event_type, actor_id, payload_json)
        VALUES (?, 'ITEM_ADDED', ?, ?)
      `).run(Number(batchId), String(createdBy), JSON.stringify({ paymentItemId: itemId, invoiceId: Number(invoiceId), amountCents: outstanding, currency: invoice.currency }));
      return db.prepare(`
        SELECT id, batch_id AS batchId, invoice_id AS invoiceId, supplier_id AS supplierId,
               ledger_id AS ledgerId, currency, amount_cents AS amountCents,
               idempotency_key AS idempotencyKey, status, created_by AS createdBy
        FROM payables_payment_items WHERE id = ?
      `).get(itemId);
    });
  }

  function listPaymentBatchItems(batchId, ledgerId = null) {
    if (ledgerId !== null) {
      const batch = db.prepare('SELECT ledger_id AS ledgerId FROM payables_payment_batches WHERE id = ?').get(Number(batchId));
      if (!batch) throw new PayablesError(`Payment batch #${batchId} not found.`, 404, 'BATCH_NOT_FOUND');
      if (Number(batch.ledgerId) !== Number(ledgerId)) throw new PayablesError('Payment batch is outside the authorized ledger context.', 403, 'PAYMENT_BATCH_LEDGER_SCOPE_MISMATCH');
    }
    return db.prepare(`
      SELECT pi.id, pi.batch_id AS batchId, pi.invoice_id AS invoiceId,
             pi.supplier_id AS supplierId, s.legal_name AS supplierName,
             i.invoice_number_raw AS invoiceNumber, pi.ledger_id AS ledgerId,
             pi.currency, pi.amount_cents AS amountCents, pi.idempotency_key AS idempotencyKey,
             pi.status, pi.created_by AS createdBy, pi.created_at AS createdAt,
             i.books_event_id AS booksEventId, i.journal_entry_id AS journalEntryId
      FROM payables_payment_items pi
      JOIN payables_invoices i ON i.id = pi.invoice_id
      JOIN payables_suppliers s ON s.id = pi.supplier_id
      WHERE pi.batch_id = ?
      ORDER BY pi.id
    `).all(Number(batchId));
  }

  function submitPaymentBatchForApproval({ batchId, actorId, ledgerId = 1 } = {}) {
    return withTransaction(db, () => {
      const batch = db.prepare('SELECT id, status, total_cents AS totalCents, ledger_id AS ledgerId, prepared_by AS preparedBy FROM payables_payment_batches WHERE id = ?')
        .get(Number(batchId));
      if (!batch) throw new PayablesError(`Payment batch #${batchId} not found.`, 404, 'BATCH_NOT_FOUND');
      if (Number(batch.ledgerId) !== Number(ledgerId)) throw new PayablesError('Payment batch is outside the authorized ledger context.', 403, 'PAYMENT_BATCH_LEDGER_SCOPE_MISMATCH');
      if (batch.status !== 'DRAFT') throw new PayablesError('Only a draft payment batch can be submitted for approval.', 409, 'BATCH_NOT_DRAFT');
      const submitActor = String(actorId || '').trim();
      if (!submitActor) throw new PayablesError('A stable actor identity is required to submit a payment batch.', 400, 'PAYMENT_BATCH_ACTOR_REQUIRED');
      const items = listPaymentBatchItems(batchId).filter((item) => item.status !== 'VOIDED');
      if (items.length !== 1 || Number(batch.totalCents) !== Number(items[0]?.amountCents)) {
        throw new PayablesError('The initial payment batch must contain exactly one fully allocated invoice item.', 422, 'BATCH_ITEM_REQUIRED');
      }
      const changed = db.prepare("UPDATE payables_payment_batches SET status = 'PENDING_APPROVAL' WHERE id = ? AND status = 'DRAFT'")
        .run(Number(batchId));
      if (Number(changed.changes) !== 1) throw new PayablesError('Payment batch changed before submission.', 409, 'BATCH_STATE_CHANGED');
      db.prepare(`
        INSERT INTO payables_payment_batch_events (batch_id, event_type, actor_id, payload_json)
        VALUES (?, 'SUBMITTED_FOR_APPROVAL', ?, ?)
      `).run(Number(batchId), submitActor, JSON.stringify({ totalCents: Number(batch.totalCents), itemCount: items.length }));
      return db.prepare(`
        SELECT id, batch_number AS batchNumber, total_cents AS totalCents, currency,
               status, prepared_by AS preparedBy, approved_by AS approvedBy
        FROM payables_payment_batches WHERE id = ?
      `).get(Number(batchId));
    });
  }

  function approvePaymentBatch({ batchId, approverId, ledgerId = 1 } = {}) {
    return withTransaction(db, () => {
      const batch = db.prepare(`
        SELECT id, status, total_cents AS totalCents, ledger_id AS ledgerId, prepared_by AS preparedBy
        FROM payables_payment_batches WHERE id = ?
      `).get(Number(batchId));
      if (!batch) throw new PayablesError(`Payment batch #${batchId} not found.`, 404, 'BATCH_NOT_FOUND');
      if (Number(batch.ledgerId) !== Number(ledgerId)) throw new PayablesError('Payment batch is outside the authorized ledger context.', 403, 'PAYMENT_BATCH_LEDGER_SCOPE_MISMATCH');
      if (batch.status !== 'PENDING_APPROVAL') {
        throw new PayablesError('Payment batch must be submitted for approval before it can be approved.', 409, 'BATCH_NOT_PENDING_APPROVAL');
      }
      const approver = String(approverId || '').trim();
      if (!approver) throw new PayablesError('A stable approver identity is required.', 400, 'PAYMENT_BATCH_APPROVER_REQUIRED');
      if (approver.toLowerCase() === String(batch.preparedBy || '').trim().toLowerCase()) {
        throw new PayablesError(
          'Segregation of Duties violation: batch preparer cannot approve their own payment batch.',
          403,
          'SOD_SELF_APPROVAL_FORBIDDEN'
        );
      }
      const items = listPaymentBatchItems(batchId).filter((item) => item.status !== 'VOIDED');
      if (items.length !== 1 || Number(batch.totalCents) !== Number(items[0]?.amountCents)) {
        throw new PayablesError('Payment batch no longer satisfies the one-item full-balance contract.', 409, 'BATCH_ALLOCATION_INVALID');
      }
      const invoice = db.prepare(`
        SELECT total_cents AS totalCents, posting_status AS postingStatus,
               approval_status AS approvalStatus, match_status AS matchStatus
        FROM payables_invoices WHERE id = ?
      `).get(Number(items[0].invoiceId));
      if (!invoice || invoice.postingStatus !== 'POSTED' || invoice.approvalStatus !== 'APPROVED' || invoice.matchStatus !== 'MATCHED') {
        throw new PayablesError('Supplier invoice is no longer eligible for payment.', 409, 'INVOICE_NOT_PAYABLE');
      }
      const otherAllocations = Number(db.prepare(`
        SELECT COALESCE(SUM(amount_cents), 0) AS amount FROM payables_payment_items
        WHERE invoice_id = ? AND id != ? AND status NOT IN ('VOIDED', 'RETURNED')
      `).get(Number(items[0].invoiceId), Number(items[0].id)).amount);
      if (Number(invoice.totalCents) - otherAllocations !== Number(items[0].amountCents)) {
        throw new PayablesError('Supplier invoice balance changed after payment item preparation.', 409, 'INVOICE_BALANCE_CHANGED');
      }
      const changed = db.prepare("UPDATE payables_payment_batches SET status = 'APPROVED', approved_by = ? WHERE id = ? AND status = 'PENDING_APPROVAL'")
        .run(approver, Number(batchId));
      if (Number(changed.changes) !== 1) throw new PayablesError('Payment batch changed before approval.', 409, 'BATCH_STATE_CHANGED');
      db.prepare(`
        INSERT INTO payables_payment_batch_events (batch_id, event_type, actor_id, payload_json)
        VALUES (?, 'APPROVED', ?, ?)
      `).run(Number(batchId), approver, JSON.stringify({ totalCents: Number(batch.totalCents), itemCount: items.length }));
      return db.prepare(`
        SELECT id, batch_number AS batchNumber, total_cents AS totalCents, currency,
               status, prepared_by AS preparedBy, approved_by AS approvedBy
        FROM payables_payment_batches WHERE id = ?
      `).get(Number(batchId));
    });
  }

  function voidPaymentBatch({ batchId, actorId, reason, ledgerId = 1 } = {}) {
    return withTransaction(db, () => {
      const batch = db.prepare('SELECT id, status, ledger_id AS ledgerId FROM payables_payment_batches WHERE id = ?').get(Number(batchId));
      if (!batch) throw new PayablesError(`Payment batch #${batchId} not found.`, 404, 'BATCH_NOT_FOUND');
      if (Number(batch.ledgerId) !== Number(ledgerId)) throw new PayablesError('Payment batch is outside the authorized ledger context.', 403, 'PAYMENT_BATCH_LEDGER_SCOPE_MISMATCH');
      if (!['DRAFT', 'PENDING_APPROVAL', 'APPROVED'].includes(batch.status)) {
        throw new PayablesError('A payment batch cannot be voided after Treasury hand-off.', 409, 'BATCH_CANNOT_BE_VOIDED');
      }
      const voidActor = String(actorId || '').trim();
      if (!voidActor) throw new PayablesError('A stable actor identity is required to void a payment batch.', 400, 'PAYMENT_BATCH_ACTOR_REQUIRED');
      const cleanReason = String(reason || '').trim();
      if (cleanReason.length < 5) throw new PayablesError('Voiding a payment batch requires a reason.', 400, 'VOID_REASON_REQUIRED');
      const reservedItems = db.prepare(`
        SELECT id, invoice_id AS invoiceId, amount_cents AS amountCents, currency
        FROM payables_payment_items WHERE batch_id = ? AND status = 'RESERVED'
      `).all(Number(batchId));
      db.prepare("UPDATE payables_payment_items SET status = 'VOIDED' WHERE batch_id = ? AND status = 'RESERVED'")
        .run(Number(batchId));
      // Also clear legacy header-only totals when an old batch is voided.
      db.prepare(`
        UPDATE payables_payment_batches
        SET total_cents = (
          SELECT COALESCE(SUM(amount_cents), 0) FROM payables_payment_items
          WHERE batch_id = ? AND status != 'VOIDED'
        )
        WHERE id = ?
      `).run(Number(batchId), Number(batchId));
      for (const item of reservedItems) {
        db.prepare(`
          INSERT INTO payables_payment_batch_events (batch_id, event_type, actor_id, reason, payload_json)
          VALUES (?, 'ITEM_VOIDED', ?, ?, ?)
        `).run(Number(batchId), voidActor, cleanReason, JSON.stringify(item));
      }
      const changed = db.prepare("UPDATE payables_payment_batches SET status = 'VOIDED' WHERE id = ? AND status IN ('DRAFT', 'PENDING_APPROVAL', 'APPROVED')")
        .run(Number(batchId));
      if (Number(changed.changes) !== 1) throw new PayablesError('Payment batch changed before voiding.', 409, 'BATCH_STATE_CHANGED');
      db.prepare(`
        INSERT INTO payables_payment_batch_events (batch_id, event_type, actor_id, reason)
        VALUES (?, 'VOIDED', ?, ?)
      `).run(Number(batchId), voidActor, cleanReason);
      return db.prepare(`
        SELECT id, batch_number AS batchNumber, total_cents AS totalCents, currency,
               status, prepared_by AS preparedBy, approved_by AS approvedBy
        FROM payables_payment_batches WHERE id = ?
      `).get(Number(batchId));
    });
  }

  async function dispatchPayablesOutbox({ erpBooksBaseUrl, authHeaders = {}, moduleGuid = null, fetchImpl = globalThis.fetch, limit = 25, requestTracing = null, traceContext = null, ledgerId = null } = {}) {
    return dispatchSharedOutbox(db, {
      tableName: 'payables_events_outbox',
      sourceSystem: 'entry.books.ap',
      requestPrefix: 'req_ap',
      erpBooksBaseUrl,
      authHeaders,
      moduleGuid,
      fetchImpl,
      limit,
      requestTracing,
      traceContext,
      ledgerId,
      onPosted: (_evt, payload, _body, acknowledgement) => {
        if (payload?.invoiceId) {
          const booksEventId = Number(acknowledgement?.eventId);
          const journalEntryId = Number(acknowledgement?.journalEntryId);
          if (!Number.isSafeInteger(booksEventId) || booksEventId <= 0
            || !Number.isSafeInteger(journalEntryId) || journalEntryId <= 0) {
            throw new PayablesError('Books invoice acknowledgement is missing valid event and journal IDs.', 502, 'INVALID_BOOKS_ACKNOWLEDGEMENT');
          }
          db.prepare("UPDATE payables_invoices SET posting_status = 'POSTED', journal_entry_id = ?, books_event_id = ? WHERE id = ?")
            .run(journalEntryId, booksEventId, Number(payload.invoiceId));
        }
      },
    });
  }

  function handoffPaymentBatchToTreasury({ batchId, releaserId, entityId = null, ledgerId = 1 } = {}) {
    return withTransaction(db, () => {
      const batch = db.prepare(`
        SELECT id, book_id AS bookId, batch_number AS batchNumber, payment_date AS paymentDate,
               payment_rail AS paymentRail, total_cents AS totalCents, ledger_id AS ledgerId,
               currency, status, prepared_by AS preparedBy, approved_by AS approvedBy
        FROM payables_payment_batches WHERE id = ?
      `).get(Number(batchId));
      if (!batch) throw new PayablesError(`Payment batch #${batchId} not found.`, 404, 'BATCH_NOT_FOUND');
      const cleanEntity = String(entityId || batch.bookId || 'default').trim() || 'default';
      if (Number(batch.ledgerId) !== Number(ledgerId)) {
        throw new PayablesError('Payment batch is outside the authorized ledger context.', 403, 'PAYMENT_BATCH_LEDGER_SCOPE_MISMATCH');
      }
      const releaser = String(releaserId || '').trim();
      if (!releaser) throw new PayablesError('A stable releaser identity is required for Treasury hand-off.', 400, 'PAYMENT_BATCH_RELEASER_REQUIRED');
      if (releaser.toLowerCase() === String(batch.preparedBy || '').trim().toLowerCase()) {
        throw new PayablesError(
          'Segregation of Duties violation: batch preparer cannot release their own payment batch to Treasury.',
          403,
          'SOD_SELF_RELEASE_FORBIDDEN'
        );
      }

      const items = listPaymentBatchItems(batchId).filter((item) => !['VOIDED', 'RETURNED'].includes(item.status));
      if (items.length !== 1 || Number(batch.totalCents) !== Number(items[0]?.amountCents)) {
        throw new PayablesError('Payment batch does not satisfy the one-item full-balance hand-off contract.', 409, 'BATCH_ALLOCATION_INVALID');
      }
      const item = items[0];

      const existing = db.prepare('SELECT * FROM payables_treasury_handoffs WHERE payment_item_id = ?').get(Number(item.id));
      if (existing) {
        return {
          handoffId: Number(existing.id),
          idempotencyKey: existing.idempotency_key,
          handoffEventId: existing.handoff_event_id,
          batchId: Number(existing.batch_id),
          paymentItemId: Number(existing.payment_item_id),
          invoiceId: Number(existing.invoice_id),
          supplierId: Number(existing.supplier_id),
          entityId: existing.entity_id,
          ledgerId: Number(existing.ledger_id),
          amountCents: Number(existing.amount_cents),
          currency: existing.currency,
          payloadSha256: existing.payload_sha256,
          payload: JSON.parse(existing.payload_json),
          status: existing.status,
          treasuryPaymentId: existing.treasury_payment_id ? Number(existing.treasury_payment_id) : null,
          idempotentReplay: true,
        };
      }

      if (batch.status !== 'APPROVED') {
        throw new PayablesError('Only APPROVED payment batches can be handed off to Treasury.', 409, 'BATCH_NOT_APPROVED');
      }

      const invoice = db.prepare(`
        SELECT id, supplier_id AS supplierId, invoice_number_raw AS invoiceNumber, total_cents AS totalCents,
               currency, ledger_id AS ledgerId, posting_status AS postingStatus,
               approval_status AS approvalStatus, match_status AS matchStatus,
               books_event_id AS booksEventId, journal_entry_id AS journalEntryId
        FROM payables_invoices WHERE id = ?
      `).get(Number(item.invoiceId));
      if (
        !invoice ||
        invoice.postingStatus !== 'POSTED' ||
        invoice.approvalStatus !== 'APPROVED' ||
        invoice.matchStatus !== 'MATCHED' ||
        !Number.isSafeInteger(Number(invoice.booksEventId)) || Number(invoice.booksEventId) <= 0 ||
        !Number.isSafeInteger(Number(invoice.journalEntryId)) || Number(invoice.journalEntryId) <= 0
      ) {
        throw new PayablesError('Supplier invoice must be POSTED in Books with authoritative event and journal IDs before Treasury hand-off.', 409, 'INVOICE_BOOKS_PROVENANCE_REQUIRED');
      }

      const supplier = db.prepare(
        'SELECT id, legal_name AS legalName, supplier_code AS supplierCode FROM payables_suppliers WHERE id = ?'
      ).get(Number(item.supplierId));
      if (!supplier) throw new PayablesError(`Supplier #${item.supplierId} not found.`, 404, 'SUPPLIER_NOT_FOUND');

      const handoffEventId = `ap-handoff-b${batch.id}-i${item.id}`;
      const idempotencyKey = `ap_treasury_handoff_${item.id}`;
      const payload = {
        contractVersion: 1,
        eventType: 'PAYABLES_PAYMENT_BATCH_HANDED_OFF',
        handoffEventId,
        entityId: cleanEntity,
        ledgerId: Number(ledgerId),
        paymentBatchId: Number(batch.id),
        batchNumber: batch.batchNumber,
        paymentItemId: Number(item.id),
        paymentItemIdempotencyKey: item.idempotencyKey,
        invoiceId: Number(invoice.id),
        invoiceNumber: invoice.invoiceNumber,
        supplierId: Number(supplier.id),
        supplierName: supplier.legalName,
        beneficiaryRef: supplier.supplierCode || '',
        amountCents: Number(item.amountCents),
        currency: String(item.currency || batch.currency || 'AUD').toUpperCase(),
        paymentDate: batch.paymentDate,
        paymentRail: batch.paymentRail,
        booksInvoiceEventId: Number(invoice.booksEventId),
        booksInvoiceJournalEntryId: Number(invoice.journalEntryId),
        preparedBy: batch.preparedBy,
        approvedBy: batch.approvedBy,
        releasedBy: releaser,
      };
      const payloadJson = JSON.stringify(payload);
      const payloadSha256 = crypto.createHash('sha256').update(payloadJson).digest('hex');

      const info = db.prepare(`
        INSERT INTO payables_treasury_handoffs (
          idempotency_key, handoff_event_id, batch_id, payment_item_id, invoice_id, supplier_id,
          entity_id, ledger_id, amount_cents, currency, payload_json, payload_sha256,
          trace_context_json, status, released_by
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?)
      `).run(
        idempotencyKey, handoffEventId, Number(batch.id), Number(item.id), Number(invoice.id), Number(supplier.id),
        cleanEntity, Number(ledgerId), Number(item.amountCents), payload.currency,
        payloadJson, payloadSha256, serializeCurrentTraceContext(), releaser
      );

      return {
        handoffId: Number(info.lastInsertRowid),
        idempotencyKey,
        handoffEventId,
        batchId: Number(batch.id),
        paymentItemId: Number(item.id),
        invoiceId: Number(invoice.id),
        supplierId: Number(supplier.id),
        entityId: cleanEntity,
        ledgerId: Number(ledgerId),
        amountCents: Number(item.amountCents),
        currency: payload.currency,
        payloadSha256,
        payload,
        status: 'pending',
        treasuryPaymentId: null,
        idempotentReplay: false,
      };
    });
  }

  async function dispatchPayablesTreasuryHandoffs({
    deliverFn,
    treasuryBaseUrl = null,
    authHeaders = {},
    moduleGuid = '',
    fetchImpl = globalThis.fetch,
    limit = 25,
    ledgerId = null,
    actor = null,
    traceContext = null,
  } = {}) {
    if (typeof deliverFn !== 'function' && !treasuryBaseUrl) {
      throw new PayablesError('A Payables-to-Treasury operational delivery adapter (deliverFn or treasuryBaseUrl) is required.', 400, 'TREASURY_DELIVERY_ADAPTER_REQUIRED');
    }
    const dispatchTrace = getCurrentTraceContext() || (traceContext?.traceId ? traceContext : null);
    const pending = db.prepare(`
      SELECT * FROM payables_treasury_handoffs
      WHERE status IN ('pending', 'failed') AND (? IS NULL OR ledger_id = ?)
      ORDER BY id ASC LIMIT ?
    `).all(ledgerId, ledgerId, Math.max(1, Math.min(100, Number(limit) || 25)));

    const results = [];
    for (const row of pending) {
      const rowTrace = (() => { try { const p = row.trace_context_json ? JSON.parse(row.trace_context_json) : null; return p && /^[a-f0-9]{32}$/i.test(String(p.traceId || '')) ? p : null; } catch { return null; } })() || dispatchTrace;
      const payload = JSON.parse(row.payload_json);
      const delivery = {
        handoffId: Number(row.id),
        idempotencyKey: row.idempotency_key,
        handoffEventId: row.handoff_event_id,
        payloadSha256: row.payload_sha256,
        payload,
      };
      try {
        let ack;
        if (typeof deliverFn === 'function') {
          ack = await deliverFn(delivery, { traceContext: rowTrace });
        } else {
          const signature = signModuleDispatchHeader({
            moduleKey: 'entry.books.ap',
            moduleGuid: String(moduleGuid || ''),
            idempotencyKey: row.idempotency_key,
          });
          const signedHeaders = {
            ...authHeaders,
            'Content-Type': 'application/json',
            'X-Entry-Module-Key': 'entry.books.ap',
            'X-Module-Guid': String(moduleGuid || ''),
            'X-Idempotency-Key': row.idempotency_key,
            ...(rowTrace?.traceId ? { 'X-Trace-Id': rowTrace.traceId } : {}),
            'X-Entry-Module-Auth': signature,
          };
          const response = await fetchImpl(`${String(treasuryBaseUrl).replace(/\/+$/, '')}/treasury/api/v1/payables-handoffs`, {
            method: 'POST',
            headers: signedHeaders,
            body: JSON.stringify(delivery),
          });
          const body = await response.json().catch(() => ({}));
          if (!response.ok) {
            const message = typeof body?.error === 'string'
              ? body.error
              : body?.error?.message || `Treasury hand-off delivery failed (${response.status}).`;
            const error = new PayablesError(message, response.status, body?.code || 'TREASURY_HANDOFF_DELIVERY_FAILED');
            if (response.status >= 400 && response.status < 500 && response.status !== 408 && response.status !== 429) {
              error.nonRetryable = true;
            }
            throw error;
          }
          ack = body;
        }
        const treasuryPaymentId = Number(ack?.treasuryPaymentId);
        if (!Number.isSafeInteger(treasuryPaymentId) || treasuryPaymentId <= 0) {
          throw new PayablesError('Treasury hand-off acknowledgement is missing a valid treasuryPaymentId.', 502, 'INVALID_TREASURY_HANDOFF_ACK');
        }
        withTransaction(db, () => {
          const now = utcNowIso();
          db.prepare(`
            UPDATE payables_treasury_handoffs
            SET status = 'handed_off', attempts = attempts + 1, treasury_payment_id = ?, last_error = '', handed_off_at = ?
            WHERE id = ?
          `).run(treasuryPaymentId, now, Number(row.id));
          db.prepare("UPDATE payables_payment_batches SET status = 'HANDED_TO_TREASURY' WHERE id = ? AND status = 'APPROVED'")
            .run(Number(row.batch_id));
          db.prepare("UPDATE payables_payment_items SET status = 'HANDED_TO_TREASURY' WHERE id = ? AND status = 'RESERVED'")
            .run(Number(row.payment_item_id));
          db.prepare(`
            INSERT INTO payables_payment_batch_events (batch_id, event_type, actor_id, payload_json)
            VALUES (?, 'HANDED_TO_TREASURY', ?, ?)
          `).run(Number(row.batch_id), row.released_by, JSON.stringify({
            handoffId: Number(row.id),
            handoffEventId: row.handoff_event_id,
            paymentItemId: Number(row.payment_item_id),
            treasuryPaymentId,
          }));
        });
        recordIntegrationLifecycleEvent(db, {
          moduleKey: 'entry.books.ap',
          lifecycleStage: 'acknowledged',
          outcome: 'success',
          entityId: row.entity_id,
          ledgerId: Number(row.ledger_id),
          initiatingPrincipal: payload.initiatingPrincipal || null,
          dispatcherActorId: actor?.id ? String(actor.id) : (actor?.username || 'worker:payables-treasury-dispatcher'),
          postingAuthority: 'entry.treasury.payables_handoff_receiver',
          sourceEventRef: `payables_treasury_handoffs:${row.id}`,
          idempotencyKey: `${row.idempotency_key}:ack:${Number(row.attempts) + 1}`,
          details: { treasuryPaymentId, handoffEventId: row.handoff_event_id },
        });
        results.push({ handoffId: Number(row.id), status: 'handed_off', treasuryPaymentId });
      } catch (err) {
        const permanent = Boolean(err?.nonRetryable) || (err?.status >= 400 && err?.status < 500 && err?.status !== 408 && err?.status !== 429);
        db.prepare(`
          UPDATE payables_treasury_handoffs
          SET status = ?, attempts = attempts + 1, last_error = ?
          WHERE id = ?
        `).run(permanent ? 'dead_letter' : 'failed', String(err?.message || err), Number(row.id));
        results.push({ handoffId: Number(row.id), status: permanent ? 'dead_letter' : 'failed', error: String(err?.message || err) });
      }
    }
    return { dispatched: results.length, results };
  }

  function listTreasuryHandoffs({ ledgerId = null, status = '' } = {}) {
    const cleanStatus = String(status || '').trim();
    return db
      .prepare(`
        SELECT id, idempotency_key AS idempotencyKey, handoff_event_id AS handoffEventId,
               batch_id AS batchId, payment_item_id AS paymentItemId, invoice_id AS invoiceId,
               supplier_id AS supplierId, entity_id AS entityId, ledger_id AS ledgerId,
               amount_cents AS amountCents, currency, payload_sha256 AS payloadSha256,
               status, attempts, last_error AS lastError,
               treasury_payment_id AS treasuryPaymentId, released_by AS releasedBy,
               handed_off_at AS handedOffAt, created_at AS createdAt
        FROM payables_treasury_handoffs
        WHERE (? IS NULL OR ledger_id = ?) AND (? = '' OR status = ?)
        ORDER BY id DESC LIMIT 100
      `)
      .all(ledgerId, ledgerId, cleanStatus, cleanStatus);
  }

  function recordPaymentSettled({
    paymentBatchId,
    paymentItemId,
    treasuryPaymentId,
    booksLedgerEventId,
    booksJournalEntryId,
    booksSettlementRegisterId,
    entityId = 'default',
    ledgerId = 1,
    actorId = 'treasury-callback',
  } = {}) {
    return withTransaction(db, () => {
      const ids = [paymentBatchId, paymentItemId, treasuryPaymentId, booksLedgerEventId, booksJournalEntryId, booksSettlementRegisterId];
      if (ids.some((v) => !Number.isSafeInteger(Number(v)) || Number(v) <= 0)) {
        throw new PayablesError('Settlement acknowledgement requires valid Payables, Treasury and Books settlement IDs.', 422, 'INVALID_SETTLEMENT_ACK');
      }
      const handoff = db.prepare(
        'SELECT * FROM payables_treasury_handoffs WHERE batch_id = ? AND payment_item_id = ? AND entity_id = ? AND ledger_id = ?'
      ).get(Number(paymentBatchId), Number(paymentItemId), String(entityId), Number(ledgerId));
      if (!handoff || handoff.status !== 'handed_off' || Number(handoff.treasury_payment_id) !== Number(treasuryPaymentId)) {
        throw new PayablesError('Payment item has no matching accepted Treasury hand-off.', 409, 'HANDOFF_MISMATCH');
      }
      const item = db.prepare('SELECT id, status FROM payables_payment_items WHERE id = ?').get(Number(paymentItemId));
      if (item?.status === 'SETTLED') {
        return { paymentBatchId: Number(paymentBatchId), paymentItemId: Number(paymentItemId), status: 'SETTLED', idempotentReplay: true };
      }
      if (item?.status !== 'HANDED_TO_TREASURY') {
        throw new PayablesError(`Payment item #${paymentItemId} cannot transition to SETTLED from ${item?.status}.`, 409, 'INVALID_PAYMENT_ITEM_STATE');
      }
      db.prepare("UPDATE payables_payment_items SET status = 'SETTLED' WHERE id = ?").run(Number(paymentItemId));
      db.prepare("UPDATE payables_payment_batches SET status = 'SETTLED' WHERE id = ?").run(Number(paymentBatchId));
      db.prepare(`
        INSERT INTO payables_payment_batch_events (batch_id, event_type, actor_id, payload_json)
        VALUES (?, 'SETTLED', ?, ?)
      `).run(Number(paymentBatchId), String(actorId), JSON.stringify({
        paymentItemId: Number(paymentItemId),
        treasuryPaymentId: Number(treasuryPaymentId),
        booksLedgerEventId: Number(booksLedgerEventId),
        booksJournalEntryId: Number(booksJournalEntryId),
        booksSettlementRegisterId: Number(booksSettlementRegisterId),
      }));
      return { paymentBatchId: Number(paymentBatchId), paymentItemId: Number(paymentItemId), status: 'SETTLED', idempotentReplay: false };
    });
  }

  function recordSupplierPaymentReturn({
    idempotencyKey,
    entityId = 'default',
    ledgerId = 1,
    paymentBatchId,
    paymentItemId,
    invoiceId,
    supplierId,
    amountCents,
    currency,
    treasuryPaymentId,
    treasuryReturnTransactionId,
    booksReturnEventId,
    booksReturnJournalEntryId,
    booksReturnRegisterId,
    bankValueDate,
    postingDate,
    returnEvidenceSha256,
    recordedBy = 'treasury-callback',
  } = {}) {
    return withTransaction(db, () => {
      const cleanKey = String(idempotencyKey || '').trim();
      if (!cleanKey) throw new PayablesError('idempotencyKey is required for supplier payment return.', 400, 'RETURN_IDEMPOTENCY_KEY_REQUIRED');

      const requiredBooksIds = [booksReturnEventId, booksReturnJournalEntryId, booksReturnRegisterId];
      if (requiredBooksIds.some((v) => !Number.isSafeInteger(Number(v)) || Number(v) <= 0) || !/^\d{4}-\d{2}-\d{2}$/.test(String(postingDate || ''))) {
        throw new PayablesError(
          'Payables cannot record a supplier payment return before Books acknowledges the compensating journal.',
          422,
          'BOOKS_RETURN_ACKNOWLEDGEMENT_REQUIRED'
        );
      }

      const existingByKey = db.prepare('SELECT * FROM payables_payment_returns WHERE idempotency_key = ?').get(cleanKey);
      if (existingByKey) {
        if (
          Number(existingByKey.payment_item_id) !== Number(paymentItemId) ||
          Number(existingByKey.books_return_event_id) !== Number(booksReturnEventId) ||
          Number(existingByKey.books_return_journal_entry_id) !== Number(booksReturnJournalEntryId) ||
          Number(existingByKey.books_return_register_id) !== Number(booksReturnRegisterId)
        ) {
          throw new PayablesError('Return idempotencyKey was already used for a different return outcome.', 409, 'RETURN_IDEMPOTENCY_CONFLICT');
        }
        return {
          returnId: Number(existingByKey.id),
          paymentBatchId: Number(existingByKey.payment_batch_id),
          paymentItemId: Number(existingByKey.payment_item_id),
          invoiceId: Number(existingByKey.invoice_id),
          status: 'RETURNED',
          allocationReleased: true,
          idempotentReplay: true,
        };
      }

      const requiredIds = [paymentBatchId, paymentItemId, invoiceId, supplierId, amountCents, treasuryPaymentId, treasuryReturnTransactionId];
      if (
        requiredIds.some((v) => !Number.isSafeInteger(Number(v)) || Number(v) <= 0) ||
        !/^[a-f0-9]{64}$/.test(String(returnEvidenceSha256 || '').trim().toLowerCase()) ||
        !/^\d{4}-\d{2}-\d{2}$/.test(String(bankValueDate || ''))
      ) {
        throw new PayablesError('Supplier payment return payload is missing required canonical identifiers or evidence.', 400, 'RETURN_PAYLOAD_INVALID');
      }

      const handoff = db.prepare(
        'SELECT * FROM payables_treasury_handoffs WHERE batch_id = ? AND payment_item_id = ? AND entity_id = ? AND ledger_id = ?'
      ).get(Number(paymentBatchId), Number(paymentItemId), String(entityId), Number(ledgerId));
      if (
        !handoff ||
        Number(handoff.invoice_id) !== Number(invoiceId) ||
        Number(handoff.supplier_id) !== Number(supplierId) ||
        Number(handoff.treasury_payment_id) !== Number(treasuryPaymentId)
      ) {
        throw new PayablesError('Return references do not match the canonical Payables hand-off in this entity and ledger.', 409, 'RETURN_HANDOFF_MISMATCH');
      }

      const item = db.prepare('SELECT * FROM payables_payment_items WHERE id = ? AND batch_id = ?').get(Number(paymentItemId), Number(paymentBatchId));
      if (!item || item.status !== 'SETTLED') {
        throw new PayablesError(`Payment item #${paymentItemId} must be SETTLED before recording a post-settlement return (current: ${item?.status || 'MISSING'}).`, 409, 'PAYMENT_ITEM_NOT_SETTLED');
      }

      const cleanCurrency = String(currency || '').trim().toUpperCase();
      if (Number(item.amount_cents) !== Number(amountCents) || String(item.currency).toUpperCase() !== cleanCurrency) {
        throw new PayablesError('Only an exact full-amount, same-currency return is supported under v1; partial, net-of-fee or FX returns are held.', 422, 'UNSUPPORTED_RETURN_AMOUNT_OR_CURRENCY');
      }

      const invoice = db.prepare('SELECT * FROM payables_invoices WHERE id = ?').get(Number(invoiceId));
      if (!invoice || invoice.posting_status !== 'POSTED' || Number(invoice.total_cents) !== Number(amountCents)) {
        throw new PayablesError('Invoice balance no longer matches the exact full-gross v1 return contract; held for manual reconciliation.', 409, 'INVOICE_BALANCE_HELD');
      }

      const otherActiveItems = Number(db.prepare(
        "SELECT COUNT(*) AS cnt FROM payables_payment_items WHERE invoice_id = ? AND id != ? AND status NOT IN ('VOIDED', 'RETURNED')"
      ).get(Number(invoiceId), Number(paymentItemId)).cnt);
      if (otherActiveItems > 0) {
        throw new PayablesError('Invoice has another active payment item; held for manual reconciliation.', 409, 'INVOICE_HAS_OTHER_ACTIVE_ALLOCATION');
      }

      const info = db.prepare(`
        INSERT INTO payables_payment_returns (
          idempotency_key, payment_batch_id, payment_item_id, invoice_id, supplier_id,
          entity_id, ledger_id, amount_cents, currency, treasury_payment_id,
          treasury_return_transaction_id, books_return_event_id, books_return_journal_entry_id,
          books_return_register_id, bank_value_date, posting_date, return_evidence_sha256, recorded_by
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        cleanKey, Number(paymentBatchId), Number(paymentItemId), Number(invoiceId), Number(supplierId),
        String(entityId), Number(ledgerId), Number(amountCents), cleanCurrency, Number(treasuryPaymentId),
        Number(treasuryReturnTransactionId), Number(booksReturnEventId), Number(booksReturnJournalEntryId),
        Number(booksReturnRegisterId), String(bankValueDate), String(postingDate),
        String(returnEvidenceSha256).trim().toLowerCase(), String(recordedBy || 'treasury-callback')
      );

      db.prepare("UPDATE payables_payment_items SET status = 'RETURNED' WHERE id = ?").run(Number(paymentItemId));
      db.prepare("UPDATE payables_payment_batches SET status = 'RETURNED' WHERE id = ?").run(Number(paymentBatchId));
      const eventPayload = JSON.stringify({
        returnId: Number(info.lastInsertRowid),
        paymentItemId: Number(paymentItemId),
        invoiceId: Number(invoiceId),
        amountCents: Number(amountCents),
        booksReturnEventId: Number(booksReturnEventId),
        booksReturnJournalEntryId: Number(booksReturnJournalEntryId),
        booksReturnRegisterId: Number(booksReturnRegisterId),
        bankValueDate: String(bankValueDate),
        postingDate: String(postingDate),
      });
      db.prepare(`
        INSERT INTO payables_payment_batch_events (batch_id, event_type, actor_id, payload_json)
        VALUES (?, 'RETURNED', ?, ?)
      `).run(Number(paymentBatchId), String(recordedBy || 'treasury-callback'), eventPayload);
      db.prepare(`
        INSERT INTO payables_payment_batch_events (batch_id, event_type, actor_id, payload_json)
        VALUES (?, 'ALLOCATION_RELEASED', ?, ?)
      `).run(Number(paymentBatchId), String(recordedBy || 'treasury-callback'), eventPayload);

      return {
        returnId: Number(info.lastInsertRowid),
        paymentBatchId: Number(paymentBatchId),
        paymentItemId: Number(paymentItemId),
        invoiceId: Number(invoiceId),
        status: 'RETURNED',
        allocationReleased: true,
        idempotentReplay: false,
      };
    });
  }

  /**
   * Enqueue a versioned Payables-to-Assets capital purchase request for an
   * approved supplier invoice line (#1183 AC-03.1).
   */
  function requestCapitalPurchaseForAsset({
    invoiceId,
    invoiceLineRef,
    capitalClassification = 'CAPITAL',
    assetClass = 'EQUIPMENT',
    description = '',
    netAmountCents = null,
    taxCents = null,
    taxTreatment = null,
    allocationMode = 'SINGLE_ASSET',
    assetAllocations = null,
    targetAssetId = null,
    targetAssetCode = null,
    usefulLifeMonths = 60,
    depreciationMethod = 'STRAIGHT_LINE',
    residualValueCents = 0,
    idempotencyKey = null,
    actor = null,
  } = {}) {
    const inv = db
      .prepare(`
        SELECT i.id, i.book_id AS bookId, i.supplier_id AS supplierId,
               s.legal_name AS supplierName, i.invoice_number_raw AS invoiceNumber,
               i.invoice_date AS invoiceDate, i.currency, i.ledger_id AS ledgerId,
               i.subtotal_cents AS subtotalCents, i.tax_cents AS taxCents,
               i.tax_treatment AS taxTreatment, i.approval_status AS approvalStatus
        FROM payables_invoices i
        JOIN payables_suppliers s ON s.id = i.supplier_id
        WHERE i.id = ?
      `)
      .get(Number(invoiceId));
    if (!inv) throw new PayablesError(`Supplier invoice #${invoiceId} not found.`, 404, 'INVOICE_NOT_FOUND');
    if (inv.approvalStatus !== 'APPROVED') {
      throw new PayablesError('Only APPROVED supplier invoices may initiate a capital-purchase request.', 409, 'INVOICE_NOT_APPROVED');
    }

    const lineRef = String(invoiceLineRef || `inv:${inv.id}:line:1`).trim();
    const resolvedNet = netAmountCents !== null && netAmountCents !== undefined
      ? Math.round(Number(netAmountCents))
      : inv.subtotalCents;
    if (resolvedNet <= 0 || resolvedNet > inv.subtotalCents) {
      throw new PayablesError(
        `Capital purchase netAmountCents (${resolvedNet}) must be positive and not exceed invoice subtotal (${inv.subtotalCents}).`,
        400,
        'INVALID_CAPITAL_AMOUNT',
      );
    }

    const resolvedTax = taxCents !== null && taxCents !== undefined ? Math.round(Number(taxCents)) : inv.taxCents;
    const resolvedTaxTreatment = String(taxTreatment || inv.taxTreatment || 'NONE').toUpperCase();
    const mode = String(allocationMode || 'SINGLE_ASSET').toUpperCase();
    const idem = String(idempotencyKey || `ap_capex_${inv.ledgerId}_${inv.id}_${lineRef}`).trim();

    const actorCtx = deriveAuthenticatedActorContext({ user: actor }, { moduleKey: 'entry.books.ap', allowSystem: true });
    const payload = {
      contractVersion: PAYABLES_CAPITAL_PURCHASE_CONTRACT_VERSION,
      eventType: 'PAYABLES_CAPITAL_PURCHASE_REQUESTED',
      idempotencyKey: idem,
      sourceSystem: 'entry.books.ap',
      entityId: inv.bookId,
      ledgerId: inv.ledgerId,
      sourceInvoiceId: inv.id,
      sourceInvoiceLineId: lineRef,
      supplierId: inv.supplierId,
      supplierName: inv.supplierName,
      invoiceNumber: inv.invoiceNumber,
      effectiveDate: inv.invoiceDate,
      currency: inv.currency,
      capitalClassification: String(capitalClassification || '').toUpperCase(),
      assetClass: String(assetClass || 'EQUIPMENT').toUpperCase(),
      description: String(description || `Capital purchase from ${inv.supplierName} (${inv.invoiceNumber})`).trim(),
      netAmountCents: resolvedNet,
      taxCents: resolvedTax,
      taxTreatment: resolvedTaxTreatment,
      allocationMode: mode,
      ...(Array.isArray(assetAllocations) ? { assetAllocations } : {}),
      ...(targetAssetId ? { targetAssetId: Number(targetAssetId) } : {}),
      ...(targetAssetCode ? { targetAssetCode: String(targetAssetCode).trim() } : {}),
      usefulLifeMonths: Math.max(1, Math.round(Number(usefulLifeMonths || 60))),
      depreciationMethod: String(depreciationMethod || 'STRAIGHT_LINE').toUpperCase(),
      residualValueCents: Math.max(0, Math.round(Number(residualValueCents || 0))),
      initiatingPrincipal: actorCtx.initiatingPrincipal,
    };

    const validation = validatePayablesCapitalPurchaseRequest(payload);
    if (!validation.valid) {
      throw new PayablesError(validation.errors.join(' '), 400, 'INVALID_CAPITAL_PURCHASE_CONTRACT', { errors: validation.errors });
    }

    return withTransaction(db, () => {
      const existing = db
        .prepare('SELECT * FROM payables_capital_purchase_outbox WHERE idempotency_key = ?')
        .get(idem);
      if (existing) {
        return {
          deduplicated: true,
          outboxId: existing.id,
          idempotencyKey: existing.idempotency_key,
          status: existing.status,
          payload: JSON.parse(existing.payload_json),
        };
      }

      const info = db
        .prepare(`
          INSERT INTO payables_capital_purchase_outbox (
            idempotency_key, event_type, invoice_id, invoice_line_ref, supplier_id,
            entity_id, ledger_id, effective_date, currency, net_amount_cents,
            tax_cents, tax_treatment, asset_class, allocation_mode, payload_json, trace_context_json
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `)
        .run(
          idem,
          payload.eventType,
          inv.id,
          lineRef,
          inv.supplierId,
          inv.bookId,
          inv.ledgerId,
          inv.invoiceDate,
          inv.currency,
          resolvedNet,
          resolvedTax,
          resolvedTaxTreatment,
          payload.assetClass,
          mode,
          JSON.stringify(payload),
          serializeCurrentTraceContext(),
        );
      const outboxId = Number(info.lastInsertRowid);

      recordModuleAuditEvent(db, {
        moduleKey: 'entry.books.ap',
        category: 'operational.mutation',
        action: 'entry.books.ap.capital_purchase.request',
        outcome: 'success',
        tenantScope: { entityId: inv.bookId, ledgerId: inv.ledgerId },
        identities: actorCtx,
        links: {
          sourceActionRef: 'entry.books.ap.capital_purchase.request',
          sourceRecordRef: `payables_invoices:${inv.id}:${lineRef}`,
          sourceEventRef: `payables_capital_purchase_outbox:${outboxId}`,
          idempotencyKey: idem,
        },
        details: { invoiceId: inv.id, invoiceLineRef: lineRef, netAmountCents: resolvedNet, allocationMode: mode },
      });

      return {
        deduplicated: false,
        outboxId,
        idempotencyKey: idem,
        status: 'pending',
        payload,
      };
    });
  }

  /**
   * Enqueue a capital-purchase reversal / credit-note notice to Assets (#1183 AC-03.1).
   */
  function reverseCapitalPurchaseRequest({
    invoiceId,
    invoiceLineRef,
    reason,
    effectiveDate = utcNowIso().slice(0, 10),
    idempotencyKey = null,
    actor = null,
  } = {}) {
    const inv = db
      .prepare('SELECT id, book_id AS bookId, supplier_id AS supplierId, ledger_id AS ledgerId, currency FROM payables_invoices WHERE id = ?')
      .get(Number(invoiceId));
    if (!inv) throw new PayablesError(`Supplier invoice #${invoiceId} not found.`, 404, 'INVOICE_NOT_FOUND');

    const lineRef = String(invoiceLineRef || `inv:${inv.id}:line:1`).trim();
    const idem = String(idempotencyKey || `ap_capex_rev_${inv.ledgerId}_${inv.id}_${lineRef}`).trim();
    const actorCtx = deriveAuthenticatedActorContext({ user: actor }, { moduleKey: 'entry.books.ap', allowSystem: true });

    const payload = {
      contractVersion: PAYABLES_CAPITAL_PURCHASE_CONTRACT_VERSION,
      eventType: 'PAYABLES_CAPITAL_PURCHASE_REVERSED',
      idempotencyKey: idem,
      sourceSystem: 'entry.books.ap',
      entityId: inv.bookId,
      ledgerId: inv.ledgerId,
      sourceInvoiceId: inv.id,
      sourceInvoiceLineId: lineRef,
      effectiveDate: String(effectiveDate).slice(0, 10),
      reason: String(reason || '').trim(),
      initiatingPrincipal: actorCtx.initiatingPrincipal,
    };

    const validation = validatePayablesCapitalPurchaseRequest(payload);
    if (!validation.valid) {
      throw new PayablesError(validation.errors.join(' '), 400, 'INVALID_CAPITAL_PURCHASE_REVERSAL', { errors: validation.errors });
    }

    return withTransaction(db, () => {
      const existing = db
        .prepare('SELECT * FROM payables_capital_purchase_outbox WHERE idempotency_key = ?')
        .get(idem);
      if (existing) {
        return { deduplicated: true, outboxId: existing.id, idempotencyKey: existing.idempotency_key, status: existing.status, payload: JSON.parse(existing.payload_json) };
      }

      const info = db
        .prepare(`
          INSERT INTO payables_capital_purchase_outbox (
            idempotency_key, event_type, invoice_id, invoice_line_ref, supplier_id,
            entity_id, ledger_id, effective_date, currency, net_amount_cents,
            tax_cents, tax_treatment, asset_class, allocation_mode, payload_json, trace_context_json
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0, 'NONE', 'REVERSAL', 'SINGLE_ASSET', ?, ?)
        `)
        .run(idem, payload.eventType, inv.id, lineRef, inv.supplierId, inv.bookId, inv.ledgerId, payload.effectiveDate, inv.currency, JSON.stringify(payload), serializeCurrentTraceContext());
      const outboxId = Number(info.lastInsertRowid);

      return { deduplicated: false, outboxId, idempotencyKey: idem, status: 'pending', payload };
    });
  }

  function listCapitalPurchaseOutbox({ ledgerId = null, status = '' } = {}) {
    const cleanStatus = String(status || '').trim();
    return db
      .prepare(`
        SELECT id, idempotency_key AS idempotencyKey, event_type AS eventType,
               invoice_id AS invoiceId, invoice_line_ref AS invoiceLineRef,
               supplier_id AS supplierId, entity_id AS entityId, ledger_id AS ledgerId,
               effective_date AS effectiveDate, currency, net_amount_cents AS netAmountCents,
               tax_cents AS taxCents, tax_treatment AS taxTreatment, asset_class AS assetClass,
               allocation_mode AS allocationMode, status, attempts, last_error AS lastError,
               assets_request_id AS assetsRequestId, assets_asset_ids_json AS assetsAssetIdsJson,
               acknowledged_at AS acknowledgedAt, created_at AS createdAt
        FROM payables_capital_purchase_outbox
        WHERE (? IS NULL OR ledger_id = ?) AND (? = '' OR status = ?)
        ORDER BY id DESC LIMIT 100
      `)
      .all(ledgerId, ledgerId, cleanStatus, cleanStatus)
      .map((r) => ({ ...r, assetsAssetIds: JSON.parse(r.assetsAssetIdsJson || '[]') }));
  }

  /**
   * Dispatch pending/failed Payables capital-purchase requests to Assets over the
   * signed inter-module boundary (#1183 AC-03.1).
   */
  async function dispatchCapitalPurchaseOutbox({
    assetsBaseUrl = null,
    authHeaders = {},
    moduleGuid = '',
    fetchImpl = globalThis.fetch,
    sendToAssets = null,
    limit = 25,
    ledgerId = null,
    actor = null,
    traceContext = null,
  } = {}) {
    const dispatchTrace = getCurrentTraceContext() || (traceContext?.traceId ? traceContext : null);
    const rows = db
      .prepare(`
        SELECT * FROM payables_capital_purchase_outbox
        WHERE status IN ('pending', 'failed') AND (? IS NULL OR ledger_id = ?)
        ORDER BY id ASC LIMIT ?
      `)
      .all(ledgerId, ledgerId, Math.max(1, Math.min(100, Number(limit) || 25)));

    const results = [];
    for (const row of rows) {
      const rowTrace = (() => { try { const p = row.trace_context_json ? JSON.parse(row.trace_context_json) : null; return p && /^[a-f0-9]{32}$/i.test(String(p.traceId || '')) ? p : null; } catch { return null; } })() || dispatchTrace;
      const payload = JSON.parse(row.payload_json);
      const sig = signModuleDispatchHeader({
        moduleKey: 'entry.books.ap',
        moduleGuid: String(moduleGuid || ''),
        idempotencyKey: row.idempotency_key,
      });
      const signedHeaders = {
        ...authHeaders,
        'Content-Type': 'application/json',
        'X-Entry-Module-Key': 'entry.books.ap',
        'X-Module-Guid': String(moduleGuid || ''),
        'X-Idempotency-Key': row.idempotency_key,
        ...(rowTrace?.traceId ? { 'X-Trace-Id': rowTrace.traceId } : {}),
        'X-Entry-Module-Auth': sig,
      };

      try {
        let resp;
        if (typeof sendToAssets === 'function') {
          resp = await sendToAssets({ payload, headers: signedHeaders, traceContext: rowTrace });
        } else {
          if (!assetsBaseUrl) {
            throw new PayablesError('assetsBaseUrl or sendToAssets adapter is required.', 500, 'ASSETS_ENDPOINT_UNCONFIGURED');
          }
          const httpRes = await fetchImpl(`${String(assetsBaseUrl).replace(/\/+$/, '')}/assets/api/v1/capital-purchase-requests`, {
            method: 'POST',
            headers: signedHeaders,
            body: JSON.stringify(payload),
          });
          const body = await httpRes.json().catch(() => ({}));
          resp = { ok: httpRes.ok, status: httpRes.status, body };
        }

        if (resp?.ok) {
          const reqData = resp.body?.request || resp.body || {};
          const nextStatus = row.event_type === 'PAYABLES_CAPITAL_PURCHASE_REVERSED' ? 'reversed' : 'acknowledged';
          db.prepare(`
            UPDATE payables_capital_purchase_outbox
            SET status = ?, attempts = attempts + 1, last_error = '',
                assets_request_id = ?, assets_asset_ids_json = ?, acknowledged_at = ?
            WHERE id = ?
          `).run(
            nextStatus,
            reqData.id ? Number(reqData.id) : null,
            JSON.stringify(reqData.assetIds || []),
            utcNowIso(),
            row.id,
          );
          recordIntegrationLifecycleEvent(db, {
            moduleKey: 'entry.books.ap',
            lifecycleStage: 'acknowledged',
            outcome: 'success',
            entityId: row.entity_id,
            ledgerId: row.ledger_id,
            initiatingPrincipal: payload.initiatingPrincipal,
            dispatcherActorId: actor?.id ? String(actor.id) : 'worker:payables-capex-dispatcher',
            postingAuthority: 'entry.assets.capital_purchase_receiver',
            sourceEventRef: `payables_capital_purchase_outbox:${row.id}`,
            idempotencyKey: `${row.idempotency_key}:ack:${row.attempts + 1}`,
          });
          results.push({ outboxId: row.id, status: nextStatus, assetsRequestId: reqData.id || null });
        } else if (Number(resp?.status) >= 400 && Number(resp?.status) < 500) {
          const errMsg = String(resp?.body?.error || `Receiver rejected (${resp?.status})`);
          db.prepare(`
            UPDATE payables_capital_purchase_outbox
            SET status = 'rejected', attempts = attempts + 1, last_error = ?
            WHERE id = ?
          `).run(errMsg, row.id);
          results.push({ outboxId: row.id, status: 'rejected', error: errMsg });
        } else {
          const errMsg = String(resp?.body?.error || `Transient delivery failure (${resp?.status || 'network'})`);
          db.prepare(`
            UPDATE payables_capital_purchase_outbox
            SET status = 'failed', attempts = attempts + 1, last_error = ?
            WHERE id = ?
          `).run(errMsg, row.id);
          results.push({ outboxId: row.id, status: 'failed', error: errMsg });
        }
      } catch (err) {
        const errMsg = String(err?.message || 'Dispatch failed');
        db.prepare(`
          UPDATE payables_capital_purchase_outbox
          SET status = 'failed', attempts = attempts + 1, last_error = ?
          WHERE id = ?
        `).run(errMsg, row.id);
        results.push({ outboxId: row.id, status: 'failed', error: errMsg });
      }
    }
    return { dispatched: results.length, results };
  }

  function ingestStockGoodsReceiptConfirmation(payload = {}) {
    const check = validateStockGoodsReceiptConfirmation(payload);
    if (!check.valid) {
      throw new PayablesError(
        `Invalid Stock goods-receipt confirmation: ${check.errors.join(' ')}`,
        422,
        'PAYABLES_STOCK_CONTRACT_INVALID',
        { errors: check.errors }
      );
    }

    const payloadHash = crypto.createHash('sha256').update(JSON.stringify(payload)).digest('hex');
    const existing = db
      .prepare(`
        SELECT id, idempotency_key AS idempotencyKey, event_type AS eventType,
               receipt_id AS receiptId, purchase_order_id AS purchaseOrderId,
               supplier_id AS supplierId, stock_movement_id AS stockMovementId,
               confirmed_value_cents AS confirmedValueCents, payload_sha256 AS payloadSha256
        FROM payables_stock_receipt_links
        WHERE idempotency_key = ?
      `)
      .get(String(payload.idempotencyKey).trim());

    if (existing) {
      if (existing.payloadSha256 !== payloadHash) {
        throw new PayablesError(
          `Idempotency key "${payload.idempotencyKey}" was already used for a different Stock receipt payload.`,
          409,
          'IDEMPOTENCY_KEY_CONFLICT'
        );
      }
      const receipt = existing.receiptId
        ? db
            .prepare(`
              SELECT id, purchase_order_id AS purchaseOrderId, supplier_id AS supplierId,
                     receipt_number AS receiptNumber, received_cents AS receivedCents,
                     inspection_status AS inspectionStatus
              FROM payables_receipts WHERE id = ?
            `)
            .get(Number(existing.receiptId))
        : null;
      return {
        link: existing,
        receipt,
        payablesReceiptId: existing.receiptId ? Number(existing.receiptId) : Number(existing.id),
        idempotentReplay: true,
      };
    }

    const bookId = String(payload.bookId || 'default').trim();
    const po = db
      .prepare('SELECT id, book_id AS bookId, supplier_id AS supplierId, total_cents AS totalCents, status FROM payables_purchase_orders WHERE id = ?')
      .get(Number(payload.purchaseOrderId));
    if (!po) {
      throw new PayablesError(`PO #${payload.purchaseOrderId} not found.`, 404, 'PO_NOT_FOUND');
    }
    if (String(po.bookId) !== bookId || Number(po.supplierId) !== Number(payload.supplierId)) {
      throw new PayablesError(
        `Stock receipt supplier/book does not match PO #${payload.purchaseOrderId} ownership.`,
        409,
        'SUPPLIER_PO_MISMATCH'
      );
    }

    return withTransaction(db, () => {
      let receipt = null;
      if (payload.eventType === 'STOCK_GOODS_RECEIPT_CONFIRMED') {
        const recInfo = db
          .prepare(`
            INSERT INTO payables_receipts (
              book_id, purchase_order_id, supplier_id, receipt_number,
              receipt_type, received_cents, received_by, inspection_status
            ) VALUES (?, ?, ?, ?, 'GOODS_RECEIPT', ?, 'entry.stock', ?)
          `)
          .run(
            bookId,
            Number(payload.purchaseOrderId),
            Number(payload.supplierId),
            String(payload.receiptNumber).trim(),
            Number(payload.confirmedValueCents),
            String(payload.inspectionStatus || 'PASSED').toUpperCase()
          );
        receipt = db
          .prepare(`
            SELECT id, purchase_order_id AS purchaseOrderId, supplier_id AS supplierId,
                   receipt_number AS receiptNumber, received_cents AS receivedCents,
                   inspection_status AS inspectionStatus
            FROM payables_receipts WHERE id = ?
          `)
          .get(Number(recInfo.lastInsertRowid));
      }

      const linkInfo = db
        .prepare(`
          INSERT INTO payables_stock_receipt_links (
            idempotency_key, event_type, receipt_id, purchase_order_id, supplier_id,
            book_id, entity_id, ledger_id, stock_movement_id, sku,
            accepted_quantity, rejected_quantity, uom, warehouse_code,
            unit_cost_cents, landed_cost_cents, confirmed_value_cents,
            inspection_status, effective_date, payload_sha256
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `)
        .run(
          String(payload.idempotencyKey).trim(),
          payload.eventType,
          receipt ? Number(receipt.id) : null,
          Number(payload.purchaseOrderId),
          Number(payload.supplierId),
          bookId,
          String(payload.entityId).trim(),
          Number(payload.ledgerId),
          Number(payload.stockMovementId),
          String(payload.sku).trim(),
          Number(payload.acceptedQuantity),
          Number(payload.rejectedQuantity ?? 0),
          String(payload.uom || 'EA').trim(),
          String(payload.warehouseCode || 'MAIN').trim(),
          Number(payload.unitCostCents),
          Number(payload.landedCostCents ?? 0),
          Number(payload.confirmedValueCents),
          String(payload.inspectionStatus || 'PASSED').toUpperCase(),
          String(payload.effectiveDate).slice(0, 10),
          payloadHash
        );

      // Update PO receipt lifecycle status from authoritative net Stock confirmations
      const netConfirmed = db
        .prepare(`
          SELECT
            COALESCE(SUM(CASE WHEN event_type = 'STOCK_GOODS_RECEIPT_CONFIRMED' AND inspection_status = 'PASSED' THEN confirmed_value_cents ELSE 0 END), 0) -
            COALESCE(SUM(CASE WHEN event_type = 'STOCK_GOODS_RECEIPT_RETURNED' THEN confirmed_value_cents ELSE 0 END), 0) AS netCents
          FROM payables_stock_receipt_links
          WHERE purchase_order_id = ? AND supplier_id = ? AND book_id = ?
        `)
        .get(Number(payload.purchaseOrderId), Number(payload.supplierId), bookId);
      const netCents = Number(netConfirmed?.netCents || 0);
      const nextPoStatus =
        netCents >= Number(po.totalCents) && Number(po.totalCents) > 0
          ? 'CLOSED'
          : netCents > 0
            ? 'PARTIALLY_RECEIVED'
            : 'ISSUED';
      db.prepare('UPDATE payables_purchase_orders SET status = ? WHERE id = ?').run(nextPoStatus, Number(po.id));

      return {
        link: {
          id: Number(linkInfo.lastInsertRowid),
          idempotencyKey: String(payload.idempotencyKey).trim(),
          eventType: payload.eventType,
          receiptId: receipt ? Number(receipt.id) : null,
          purchaseOrderId: Number(payload.purchaseOrderId),
          supplierId: Number(payload.supplierId),
          stockMovementId: Number(payload.stockMovementId),
          confirmedValueCents: Number(payload.confirmedValueCents),
        },
        receipt,
        payablesReceiptId: receipt ? Number(receipt.id) : Number(linkInfo.lastInsertRowid),
        purchaseOrderStatus: nextPoStatus,
        idempotentReplay: false,
      };
    });
  }

  function loadApOutstandingData({ asOfDate, bookId, ledgerId, supplierId = null }) {
    const cleanDate = String(asOfDate || '').trim().slice(0, 10);
    const parsedDate = new Date(`${cleanDate}T00:00:00.000Z`);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(cleanDate) || Number.isNaN(parsedDate.getTime()) || parsedDate.toISOString().slice(0, 10) !== cleanDate) {
      throw new PayablesError('asOfDate must be a valid YYYY-MM-DD date.', 400, 'PAYABLES_INVALID_AS_OF_DATE');
    }
    const cleanBookId = String(bookId || '').trim();
    const cleanLedgerId = Number(ledgerId);
    if (!cleanBookId || !Number.isSafeInteger(cleanLedgerId) || cleanLedgerId <= 0) {
      throw new PayablesError('An authorized bookId and positive integer ledgerId are required for Payables reporting.', 400, 'PAYABLES_SCOPE_REQUIRED');
    }
    const invoices = db.prepare(`
      SELECT i.id, i.supplier_id AS supplierId, s.legal_name AS supplierName,
             i.invoice_date AS invoiceDate, i.due_date AS dueDate, i.total_cents AS totalCents,
             i.currency, i.posting_status AS postingStatus, i.approval_status AS approvalStatus
      FROM payables_invoices i
      LEFT JOIN payables_suppliers s ON s.id = i.supplier_id
      WHERE i.book_id = ? AND i.ledger_id = ? AND i.invoice_date <= ?
        AND i.approval_status = 'APPROVED' AND i.posting_status IN ('UNPOSTED', 'POSTED')
        ${supplierId ? 'AND i.supplier_id = ?' : ''}
      ORDER BY i.id ASC
    `).all(...(supplierId ? [cleanBookId, cleanLedgerId, cleanDate, Number(supplierId)] : [cleanBookId, cleanLedgerId, cleanDate]));
    const currencies = new Set(invoices.map((row) => String(row.currency || '').trim().toUpperCase()).filter(Boolean));
    if (currencies.size > 1) {
      throw new PayablesError('Payables reporting supports one currency for a book and ledger scope.', 409, 'PAYABLES_CONTROL_BALANCE_CURRENCY_UNSUPPORTED');
    }
    const paymentRows = db.prepare(`
      SELECT pi.invoice_id AS invoiceId, pi.amount_cents AS amountCents, pi.status,
             COALESCE((SELECT MIN(substr(e.created_at, 1, 10)) FROM payables_payment_batch_events e
                       WHERE e.batch_id = pi.batch_id AND e.event_type = 'SETTLED'), substr(pi.created_at, 1, 10)) AS settledDate,
             COALESCE((SELECT r.posting_date FROM payables_payment_returns r WHERE r.payment_item_id = pi.id),
                      (SELECT MIN(substr(e.created_at, 1, 10)) FROM payables_payment_batch_events e
                       WHERE e.batch_id = pi.batch_id AND e.event_type = 'RETURNED')) AS returnDate
      FROM payables_payment_items pi
      JOIN payables_invoices i ON i.id = pi.invoice_id
      WHERE i.book_id = ? AND i.ledger_id = ? AND i.invoice_date <= ?
        AND i.approval_status = 'APPROVED' AND i.posting_status IN ('UNPOSTED', 'POSTED')
        AND pi.status IN ('SETTLED', 'RETURNED')
        ${supplierId ? 'AND i.supplier_id = ?' : ''}
    `).all(...(supplierId ? [cleanBookId, cleanLedgerId, cleanDate, Number(supplierId)] : [cleanBookId, cleanLedgerId, cleanDate]));
    const reductions = new Map();
    for (const row of paymentRows) {
      const amount = Number(row.amountCents);
      const settledDate = String(row.settledDate || '').slice(0, 10);
      const returnDate = row.returnDate ? String(row.returnDate).slice(0, 10) : null;
      const reduces = row.status === 'SETTLED'
        ? settledDate <= cleanDate
        : (Boolean(returnDate) && settledDate <= cleanDate && cleanDate < returnDate);
      if (reduces) reductions.set(Number(row.invoiceId), (reductions.get(Number(row.invoiceId)) || 0) + amount);
    }
    const rows = invoices.map((invoice) => ({
      ...invoice,
      totalCents: Number(invoice.totalCents),
      outstandingCents: Number(invoice.totalCents) - (reductions.get(Number(invoice.id)) || 0),
    }));
    return { asOfDate: cleanDate, bookId: cleanBookId, ledgerId: cleanLedgerId, currency: [...currencies][0] || 'AUD', invoices: rows };
  }

  function getApAgeing({ asOfDate, bookId, ledgerId, entityId = null, moduleGuid = null } = {}) {
    const data = loadApOutstandingData({ asOfDate, bookId, ledgerId });
    const cleanEntityId = entityId ? String(entityId).trim() : data.bookId;
    if (cleanEntityId !== data.bookId) {
      throw new PayablesError('Payables entityId must match the selected bookId.', 422, 'PAYABLES_SCOPE_MISMATCH');
    }
    const bucketKeys = ['current', '1-30', '31-60', '61-90', '90+'];
    const asOfMs = Date.parse(`${data.asOfDate}T00:00:00.000Z`);
    const bySupplier = new Map();
    const totals = Object.fromEntries(bucketKeys.map((key) => [key, 0]));
    let openInvoiceCount = 0;
    for (const invoice of data.invoices) {
      if (invoice.outstandingCents === 0) continue;
      openInvoiceCount += 1;
      const dueMs = Date.parse(`${String(invoice.dueDate).slice(0, 10)}T00:00:00.000Z`);
      const overdueDays = Math.floor((asOfMs - dueMs) / 86400000);
      const bucket = overdueDays <= 0 ? 'current' : overdueDays <= 30 ? '1-30' : overdueDays <= 60 ? '31-60' : overdueDays <= 90 ? '61-90' : '90+';
      if (!bySupplier.has(invoice.supplierId)) {
        bySupplier.set(invoice.supplierId, {
          supplierId: Number(invoice.supplierId),
          supplierName: invoice.supplierName || '',
          buckets: Object.fromEntries(bucketKeys.map((key) => [key, 0])),
          totalOutstandingCents: 0,
        });
      }
      const supplier = bySupplier.get(invoice.supplierId);
      supplier.buckets[bucket] += invoice.outstandingCents;
      supplier.totalOutstandingCents += invoice.outstandingCents;
      totals[bucket] += invoice.outstandingCents;
    }
    return {
      asOfDate: data.asOfDate,
      bookId: data.bookId,
      entityId: cleanEntityId,
      ledgerId: data.ledgerId,
      moduleKey: 'entry.books.ap',
      moduleGuid: moduleGuid || null,
      currency: data.currency,
      bucketKeys,
      suppliers: [...bySupplier.values()],
      totals,
      totalOutstandingCents: Object.values(totals).reduce((sum, value) => sum + value, 0),
      openInvoiceCount,
    };
  }

  function getSupplierStatement({ supplierId, fromDate, toDate, bookId, ledgerId, entityId = null } = {}) {
    const supplier = db.prepare('SELECT id, legal_name AS legalName FROM payables_suppliers WHERE id = ?').get(Number(supplierId));
    if (!supplier) throw new PayablesError(`Supplier #${supplierId} not found.`, 404, 'SUPPLIER_NOT_FOUND');
    const cleanFrom = String(fromDate || '').trim().slice(0, 10);
    const cleanTo = String(toDate || '').trim().slice(0, 10);
    const parsedFrom = new Date(`${cleanFrom}T00:00:00.000Z`);
    const parsedTo = new Date(`${cleanTo}T00:00:00.000Z`);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(cleanFrom) || Number.isNaN(parsedFrom.getTime()) || parsedFrom.toISOString().slice(0, 10) !== cleanFrom ||
        !/^\d{4}-\d{2}-\d{2}$/.test(cleanTo) || Number.isNaN(parsedTo.getTime()) || parsedTo.toISOString().slice(0, 10) !== cleanTo || cleanFrom > cleanTo) {
      throw new PayablesError('fromDate and toDate must be valid ordered YYYY-MM-DD dates.', 400, 'PAYABLES_INVALID_STATEMENT_DATES');
    }
    const dayBefore = new Date(parsedFrom.getTime() - 86400000).toISOString().slice(0, 10);
    const cleanBookId = String(bookId || '').trim();
    const cleanLedgerId = Number(ledgerId);
    const cleanEntityId = entityId ? String(entityId).trim() : cleanBookId;
    if (cleanEntityId !== cleanBookId) throw new PayablesError('Payables entityId must match the selected bookId.', 422, 'PAYABLES_SCOPE_MISMATCH');
    const opening = loadApOutstandingData({ asOfDate: dayBefore, bookId: cleanBookId, ledgerId: cleanLedgerId, supplierId: supplier.id });
    const closing = loadApOutstandingData({ asOfDate: cleanTo, bookId: cleanBookId, ledgerId: cleanLedgerId, supplierId: supplier.id });
    const invoiceRows = db.prepare(`
      SELECT i.id, i.invoice_date AS effectiveDate, i.invoice_number_raw AS reference,
             i.total_cents AS amountCents
      FROM payables_invoices i
      WHERE i.supplier_id = ? AND i.book_id = ? AND i.ledger_id = ?
        AND i.invoice_date >= ? AND i.invoice_date <= ?
        AND i.approval_status = 'APPROVED' AND i.posting_status IN ('UNPOSTED', 'POSTED')
    `).all(supplier.id, cleanBookId, cleanLedgerId, cleanFrom, cleanTo);
    const paymentRows = db.prepare(`
      SELECT pi.id, MIN(substr(e.created_at, 1, 10)) AS effectiveDate, pi.amount_cents AS amountCents,
             b.batch_number AS reference
      FROM payables_payment_items pi
      JOIN payables_payment_batches b ON b.id = pi.batch_id
      JOIN payables_invoices i ON i.id = pi.invoice_id
      JOIN payables_payment_batch_events e ON e.batch_id = pi.batch_id AND e.event_type = 'SETTLED'
      WHERE i.supplier_id = ? AND i.book_id = ? AND i.ledger_id = ? AND pi.status = 'SETTLED'
        AND substr(e.created_at, 1, 10) >= ? AND substr(e.created_at, 1, 10) <= ?
      GROUP BY pi.id
    `).all(supplier.id, cleanBookId, cleanLedgerId, cleanFrom, cleanTo);
    const returnRows = db.prepare(`
      SELECT r.id, r.posting_date AS effectiveDate, r.amount_cents AS amountCents,
             ('RET-' || r.id) AS reference
      FROM payables_payment_returns r
      JOIN payables_invoices i ON i.id = r.invoice_id
      WHERE r.supplier_id = ? AND r.entity_id = ? AND r.ledger_id = ?
        AND r.posting_date >= ? AND r.posting_date <= ?
    `).all(supplier.id, cleanBookId, cleanLedgerId, cleanFrom, cleanTo);
    const lines = [
      ...invoiceRows.map((row) => ({ effectiveDate: row.effectiveDate, type: 'INVOICE', reference: row.reference, amountCents: Number(row.amountCents), sortKey: 1 })),
      ...paymentRows.map((row) => ({ effectiveDate: row.effectiveDate, type: 'PAYMENT_SETTLED', reference: row.reference, amountCents: -Number(row.amountCents), sortKey: 2 })),
      ...returnRows.map((row) => ({ effectiveDate: row.effectiveDate, type: 'PAYMENT_RETURNED', reference: row.reference, amountCents: Number(row.amountCents), sortKey: 3 })),
    ].sort((a, b) => a.effectiveDate.localeCompare(b.effectiveDate) || a.sortKey - b.sortKey);
    let running = opening.invoices.reduce((sum, invoice) => sum + invoice.outstandingCents, 0);
    const statementLines = lines.map((line) => {
      running += line.amountCents;
      return { effectiveDate: line.effectiveDate, type: line.type, reference: line.reference, amountCents: line.amountCents, runningBalanceCents: running };
    });
    return {
      supplier: { id: Number(supplier.id), legalName: supplier.legalName },
      fromDate: cleanFrom,
      toDate: cleanTo,
      bookId: cleanBookId,
      entityId: cleanEntityId,
      ledgerId: cleanLedgerId,
      openingBalanceCents: statementLines.length > 0 ? statementLines[0].runningBalanceCents - statementLines[0].amountCents : running,
      lines: statementLines,
      closingBalanceCents: running,
      controlClosingBalanceCents: closing.invoices.reduce((sum, invoice) => sum + invoice.outstandingCents, 0),
    };
  }

  function getControlBalances({
    asOfDate = utcNowIso().slice(0, 10),
    moduleGuid = null,
    bookId = null,
    ledgerId = null,
    entityId = null,
  } = {}) {
    const cleanDate = String(asOfDate || '').trim().slice(0, 10);
    const parsedDate = new Date(`${cleanDate}T00:00:00.000Z`);
    if (
      !/^\d{4}-\d{2}-\d{2}$/.test(cleanDate) ||
      Number.isNaN(parsedDate.getTime()) ||
      parsedDate.toISOString().slice(0, 10) !== cleanDate
    ) {
      throw new PayablesError('asOfDate must be a valid YYYY-MM-DD date.', 400, 'PAYABLES_INVALID_AS_OF_DATE');
    }
    const cleanBookId = String(bookId || '').trim();
    const cleanLedgerId = Number(ledgerId);
    if (!cleanBookId || !Number.isSafeInteger(cleanLedgerId) || cleanLedgerId <= 0) {
      throw new PayablesError(
        'An authorized bookId and positive integer ledgerId are required for Payables control-balance reconciliation.',
        400,
        'PAYABLES_SCOPE_REQUIRED'
      );
    }
    const cleanEntityId = entityId ? String(entityId).trim() : cleanBookId;
    if (cleanEntityId !== cleanBookId) {
      throw new PayablesError('Payables entityId must match the selected bookId.', 422, 'PAYABLES_SCOPE_MISMATCH');
    }

    // Recognised AP population: approved invoices in the selected book/ledger up to the as-of date.
    const invoices = db
      .prepare(
        `SELECT id, book_id AS bookId, ledger_id AS ledgerId, total_cents AS totalCents,
                currency, posting_status AS postingStatus, approval_status AS approvalStatus,
                invoice_date AS invoiceDate
         FROM payables_invoices
         WHERE book_id = ? AND ledger_id = ? AND invoice_date <= ?
           AND approval_status = 'APPROVED' AND posting_status IN ('UNPOSTED', 'POSTED')`
      )
      .all(cleanBookId, cleanLedgerId, cleanDate);

    const currencies = new Set(
      invoices
        .map((invoice) => String(invoice.currency || '').trim().toUpperCase())
        .filter(Boolean)
    );
    if (currencies.size > 1) {
      throw new PayablesError(
        'Payables control balance supports one currency for a book and ledger scope.',
        409,
        'PAYABLES_CONTROL_BALANCE_CURRENCY_UNSUPPORTED'
      );
    }

    const mismatchedPayments = Number(
      db
        .prepare(
          `SELECT COUNT(*) AS cnt
           FROM payables_payment_items pi
           JOIN payables_payment_batches b ON b.id = pi.batch_id
           JOIN payables_invoices i ON i.id = pi.invoice_id
           WHERE i.book_id = ? AND i.ledger_id = ? AND i.invoice_date <= ?
             AND i.approval_status = 'APPROVED' AND i.posting_status IN ('UNPOSTED', 'POSTED')
             AND (
               pi.ledger_id != i.ledger_id OR pi.currency != i.currency OR
               b.ledger_id != i.ledger_id OR b.book_id != i.book_id
             )`
        )
        .get(cleanBookId, cleanLedgerId, cleanDate).cnt
    );
    const mismatchedReturns = Number(
      db
        .prepare(
          `SELECT COUNT(*) AS cnt
           FROM payables_payment_returns r
           JOIN payables_payment_items pi ON pi.id = r.payment_item_id
           JOIN payables_invoices i ON i.id = r.invoice_id
           WHERE i.book_id = ? AND i.ledger_id = ? AND i.invoice_date <= ?
             AND i.approval_status = 'APPROVED' AND i.posting_status IN ('UNPOSTED', 'POSTED')
             AND (r.ledger_id != i.ledger_id OR r.entity_id != i.book_id OR r.amount_cents != pi.amount_cents)`
        )
        .get(cleanBookId, cleanLedgerId, cleanDate).cnt
    );
    if (mismatchedPayments > 0 || mismatchedReturns > 0) {
      throw new PayablesError(
        'Payables payment, return or scope records do not match the selected book and ledger scope.',
        409,
        'PAYABLES_CONTROL_BALANCE_SCOPE_INTEGRITY'
      );
    }

    // Only settled payments reduce AP liability. A returned settlement restores
    // the liability from its Books posting date.
    const paymentRows = db
      .prepare(
        `SELECT pi.invoice_id AS invoiceId, pi.amount_cents AS amountCents, pi.status,
                COALESCE(
                  (SELECT MIN(substr(e.created_at, 1, 10))
                   FROM payables_payment_batch_events e
                   WHERE e.batch_id = pi.batch_id AND e.event_type = 'SETTLED'),
                  substr(pi.created_at, 1, 10)
                ) AS settledDate,
                COALESCE(
                  (SELECT r.posting_date
                   FROM payables_payment_returns r
                   WHERE r.payment_item_id = pi.id),
                  (SELECT MIN(substr(e.created_at, 1, 10))
                   FROM payables_payment_batch_events e
                   WHERE e.batch_id = pi.batch_id AND e.event_type = 'RETURNED')
                ) AS returnDate
         FROM payables_payment_items pi
         JOIN payables_invoices i ON i.id = pi.invoice_id
         WHERE i.book_id = ? AND i.ledger_id = ? AND i.invoice_date <= ?
           AND i.approval_status = 'APPROVED' AND i.posting_status IN ('UNPOSTED', 'POSTED')
           AND pi.status IN ('SETTLED', 'RETURNED')`
      )
      .all(cleanBookId, cleanLedgerId, cleanDate);

    const reductionsByInvoice = new Map();
    for (const row of paymentRows) {
      const amount = Number(row.amountCents);
      if (!Number.isSafeInteger(amount) || amount <= 0) {
        throw new PayablesError(
          'Payables payment amount is invalid for control-balance reconciliation.',
          503,
          'PAYABLES_CONTROL_BALANCE_UNAVAILABLE'
        );
      }
      const settledDate = String(row.settledDate || '').slice(0, 10);
      const returnDate = row.returnDate ? String(row.returnDate).slice(0, 10) : null;
      let reduces = false;
      if (row.status === 'SETTLED') {
        reduces = settledDate <= cleanDate;
      } else if (row.status === 'RETURNED') {
        reduces = Boolean(returnDate) && settledDate <= cleanDate && cleanDate < returnDate;
      }
      if (reduces) {
        const invoiceId = Number(row.invoiceId);
        reductionsByInvoice.set(invoiceId, (reductionsByInvoice.get(invoiceId) || 0) + amount);
      }
    }

    let outstandingCents = 0;
    let openInvoiceCount = 0;
    for (const invoice of invoices) {
      const total = Number(invoice.totalCents);
      if (!Number.isSafeInteger(total) || total < 0) {
        throw new PayablesError(
          'Payables invoice amount is invalid for control-balance reconciliation.',
          503,
          'PAYABLES_CONTROL_BALANCE_UNAVAILABLE'
        );
      }
      const outstanding = total - (reductionsByInvoice.get(Number(invoice.id)) || 0);
      outstandingCents += outstanding;
      if (outstanding !== 0) openInvoiceCount += 1;
    }
    if (!Number.isSafeInteger(outstandingCents)) {
      throw new PayablesError(
        'Payables control balance exceeds the safe integer-cent range.',
        503,
        'PAYABLES_CONTROL_BALANCE_UNAVAILABLE'
      );
    }

    const outboxRows = db
      .prepare(
        `SELECT o.status, o.event_type AS eventType, o.payload_json AS payloadJson
         FROM payables_events_outbox o
         JOIN payables_invoices i ON i.id = o.aggregate_id
         WHERE o.entity_id = ? AND o.ledger_id = ? AND o.effective_date <= ?
           AND i.book_id = ? AND i.ledger_id = ?
           AND i.approval_status = 'APPROVED' AND i.posting_status IN ('UNPOSTED', 'POSTED')
           AND o.status IN ('pending', 'failed', 'dead_letter')`
      )
      .all(cleanBookId, cleanLedgerId, cleanDate, cleanBookId, cleanLedgerId);

    let pendingOutboxCount = 0;
    let pendingOutboxNetCents = 0;
    let deadLetterOutboxCount = 0;
    for (const row of outboxRows) {
      if (row.status === 'dead_letter') {
        deadLetterOutboxCount += 1;
        continue;
      }
      let payload = {};
      try {
        payload = JSON.parse(row.payloadJson || '{}');
      } catch {
        payload = null;
      }
      const amount = Number(payload?.amountCents);
      if (!payload || !Number.isSafeInteger(amount) || amount <= 0) {
        throw new PayablesError(
          'Payables outbox payload is invalid for control-balance reconciliation.',
          503,
          'PAYABLES_CONTROL_BALANCE_UNAVAILABLE'
        );
      }
      pendingOutboxCount += 1;
      pendingOutboxNetCents += amount;
    }
    if (!Number.isSafeInteger(pendingOutboxNetCents)) {
      throw new PayablesError(
        'Payables pending outbox amount exceeds the safe integer-cent range.',
        503,
        'PAYABLES_CONTROL_BALANCE_UNAVAILABLE'
      );
    }

    const reasons = [];
    if (deadLetterOutboxCount > 0) reasons.push('PAYABLES_OUTBOX_DEAD_LETTER');
    return {
      asOfDate: cleanDate,
      ledgerId: cleanLedgerId,
      bookId: cleanBookId,
      entityId: cleanEntityId,
      moduleKey: 'entry.books.ap',
      moduleGuid: moduleGuid || null,
      status: 'AVAILABLE',
      completeness: {
        status: deadLetterOutboxCount > 0 ? 'INCOMPLETE' : 'COMPLETE',
        reasons,
        deadLetterOutboxCount,
        creditNotes: 'UNSUPPORTED',
      },
      balances: [
        {
          controlAccountRole: 'ACCOUNTS_PAYABLE',
          subledgerBalanceCents: outstandingCents,
          subledgerBalance: Number((outstandingCents / 100).toFixed(2)),
          activeContractCount: openInvoiceCount,
          pendingOutboxCount,
          pendingOutboxNetCents,
          pendingOutboxNetAmount: Number((pendingOutboxNetCents / 100).toFixed(2)),
        },
      ],
    };
  }

  function mapProjectCostAllocation(row) {
    if (!row) return null;
    const id = Number(row.id);
    const kind = row.allocation_kind;
    return {
      id,
      idempotencyKey: row.idempotency_key,
      allocationKind: kind,
      sourceAllocationId: kind === 'REVERSAL' ? `ap_rev_${id}` : `ap_cost_${id}`,
      reversesAllocationId: row.reverses_allocation_id ? Number(row.reverses_allocation_id) : null,
      invoiceId: Number(row.invoice_id),
      invoiceLineId: Number(row.invoice_line_id),
      projectId: Number(row.project_id),
      wbsElementId: Number(row.wbs_element_id),
      entityId: row.entity_id,
      ledgerId: Number(row.ledger_id),
      amountCents: Number(row.amount_cents),
      currency: row.currency,
      taxTreatment: row.tax_treatment,
      effectiveDate: row.effective_date,
      isAbnormalRework: Boolean(row.is_abnormal_rework),
      description: row.description,
      reason: row.reason,
      status: row.status,
      projectCostEntryId: row.project_cost_entry_id ? Number(row.project_cost_entry_id) : null,
      projectCostOutboxEventId: row.project_cost_outbox_event_id ? Number(row.project_cost_outbox_event_id) : null,
      reversalProjectCostEntryId: row.reversal_project_cost_entry_id ? Number(row.reversal_project_cost_entry_id) : null,
      reversalProjectOutboxEventId: row.reversal_project_outbox_event_id ? Number(row.reversal_project_outbox_event_id) : null,
      attempts: Number(row.attempts || 0),
      lastError: row.last_error || '',
      deliveredAt: row.delivered_at || null,
      createdAt: row.created_at,
    };
  }

  function listInvoiceLines(invoiceId) {
    const invId = Number(invoiceId);
    const invoice = db.prepare('SELECT id FROM payables_invoices WHERE id = ?').get(invId);
    if (!invoice) throw new PayablesError(`Supplier invoice #${invoiceId} not found.`, 404, 'INVOICE_NOT_FOUND');
    const allocations = db.prepare(
      'SELECT * FROM payables_project_cost_allocations WHERE invoice_id = ? ORDER BY id ASC'
    ).all(invId).map(mapProjectCostAllocation);
    const byLine = new Map();
    for (const allocation of allocations) {
      if (!byLine.has(allocation.invoiceLineId)) byLine.set(allocation.invoiceLineId, []);
      byLine.get(allocation.invoiceLineId).push(allocation);
    }
    return db.prepare(
      'SELECT * FROM payables_invoice_lines WHERE invoice_id = ? ORDER BY line_no ASC'
    ).all(invId).map((row) => {
      const lineId = Number(row.id);
      const amountCents = Number(row.amount_cents);
      const taxCents = Number(row.tax_cents);
      return {
        id: lineId,
        invoiceId: invId,
        lineNo: Number(row.line_no),
        description: row.description,
        amountCents,
        taxCents,
        grossCents: amountCents + taxCents,
        isAbnormalRework: Boolean(row.is_abnormal_rework),
        allocations: byLine.get(lineId) || [],
        createdAt: row.created_at,
      };
    });
  }

  function listProjectCostAllocations({ invoiceId = null, status = '', ledgerId = null } = {}) {
    const cleanStatus = String(status || '').trim();
    const rows = db.prepare(`
      SELECT * FROM payables_project_cost_allocations
      WHERE (? IS NULL OR invoice_id = ?)
        AND (? IS NULL OR ledger_id = ?)
        AND (? = '' OR status = ?)
      ORDER BY id ASC
    `).all(
      invoiceId === null || invoiceId === undefined ? null : Number(invoiceId),
      invoiceId === null || invoiceId === undefined ? null : Number(invoiceId),
      ledgerId === null || ledgerId === undefined ? null : Number(ledgerId),
      ledgerId === null || ledgerId === undefined ? null : Number(ledgerId),
      cleanStatus,
      cleanStatus
    );
    return rows.map(mapProjectCostAllocation);
  }

  function reverseInvoiceProjectCostAllocations({ invoiceId, reason, actorId = 'system', effectiveDate = null, ledgerId = null } = {}) {
    const invoice = db.prepare('SELECT * FROM payables_invoices WHERE id = ?').get(Number(invoiceId));
    if (!invoice) throw new PayablesError(`Supplier invoice #${invoiceId} not found.`, 404, 'INVOICE_NOT_FOUND');
    if (ledgerId !== null && ledgerId !== undefined && Number(invoice.ledger_id) !== Number(ledgerId)) {
      throw new PayablesError('Invoice is outside the authorized ledger context.', 403, 'INVOICE_LEDGER_SCOPE_MISMATCH');
    }
    const cleanReason = String(reason || '').trim();
    if (!cleanReason) {
      throw new PayablesError('A reason is required to reverse project cost allocations.', 400, 'PROJECT_COST_REVERSAL_REASON_REQUIRED');
    }
    const deliveredCosts = db.prepare(
      "SELECT * FROM payables_project_cost_allocations WHERE invoice_id = ? AND allocation_kind = 'COST' AND status = 'delivered' ORDER BY id ASC"
    ).all(Number(invoice.id));
    if (deliveredCosts.length === 0) {
      throw new PayablesError('No delivered project cost allocations exist for reversal.', 409, 'NO_DELIVERED_PROJECT_COST_ALLOCATIONS');
    }
    return withTransaction(db, () => {
      const created = [];
      const reversalEffectiveDate = String(effectiveDate || utcNowIso().slice(0, 10)).slice(0, 10);
      for (const cost of deliveredCosts) {
        const existing = db.prepare(
          "SELECT * FROM payables_project_cost_allocations WHERE allocation_kind = 'REVERSAL' AND reverses_allocation_id = ?"
        ).get(Number(cost.id));
        if (existing) continue;
        const idemKey = `ap_pcr_${cost.id}`;
        const info = db.prepare(`
          INSERT INTO payables_project_cost_allocations (
            idempotency_key, allocation_kind, reverses_allocation_id, invoice_id,
            invoice_line_id, project_id, wbs_element_id, entity_id, ledger_id,
            amount_cents, currency, tax_treatment, effective_date, is_abnormal_rework,
            description, reason, status
          ) VALUES (?, 'REVERSAL', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending')
        `).run(
          idemKey,
          Number(cost.id),
          Number(cost.invoice_id),
          Number(cost.invoice_line_id),
          Number(cost.project_id),
          Number(cost.wbs_element_id),
          cost.entity_id,
          Number(cost.ledger_id),
          Number(cost.amount_cents),
          cost.currency,
          cost.tax_treatment,
          reversalEffectiveDate,
          Number(cost.is_abnormal_rework),
          cost.description,
          cleanReason
        );
        created.push(mapProjectCostAllocation(
          db.prepare('SELECT * FROM payables_project_cost_allocations WHERE id = ?').get(Number(info.lastInsertRowid))
        ));
      }
      const reversals = db.prepare(
        "SELECT * FROM payables_project_cost_allocations WHERE invoice_id = ? AND allocation_kind = 'REVERSAL' ORDER BY id ASC"
      ).all(Number(invoice.id)).map(mapProjectCostAllocation);
      return {
        invoiceId: Number(invoice.id),
        createdCount: created.length,
        reversals,
        created,
        idempotentReplay: created.length === 0,
      };
    });
  }

  function dispatchProjectCostAllocations(projectsService, { actor = null, ledgerId = null, invoiceId = null } = {}) {
    if (
      !projectsService ||
      typeof projectsService.receiveSupplierInvoiceCost !== 'function' ||
      typeof projectsService.reverseSupplierInvoiceCost !== 'function'
    ) {
      throw new PayablesError(
        'A mounted Entry.Projects cost service is required for project cost allocation dispatch.',
        503,
        'PROJECTS_COST_SERVICE_UNAVAILABLE'
      );
    }
    const rows = db.prepare(`
      SELECT * FROM payables_project_cost_allocations
      WHERE status = 'pending'
        AND (? IS NULL OR ledger_id = ?)
        AND (? IS NULL OR invoice_id = ?)
      ORDER BY id ASC
    `).all(
      ledgerId === null || ledgerId === undefined ? null : Number(ledgerId),
      ledgerId === null || ledgerId === undefined ? null : Number(ledgerId),
      invoiceId === null || invoiceId === undefined ? null : Number(invoiceId),
      invoiceId === null || invoiceId === undefined ? null : Number(invoiceId)
    );
    const delivered = [];
    const failed = [];
    for (const row of rows) {
      const allocation = mapProjectCostAllocation(row);
      try {
        const invoice = db.prepare('SELECT * FROM payables_invoices WHERE id = ?').get(Number(row.invoice_id));
        if (!invoice) throw new PayablesError(`Supplier invoice #${row.invoice_id} not found.`, 404, 'INVOICE_NOT_FOUND');
        if (Number(invoice.ledger_id) !== Number(row.ledger_id)) {
          throw new PayablesError('Invoice ledger does not match the allocation ledger.', 409, 'INVOICE_LEDGER_SCOPE_MISMATCH');
        }
        if (invoice.approval_status !== 'APPROVED' || !['MATCHED', 'WAIVED'].includes(String(invoice.match_status))) {
          throw new PayablesError('Only an approved matched or waived supplier invoice can deliver project costs.', 409, 'INVOICE_NOT_APPROVED_FOR_PROJECT_COST');
        }
        const booksEventId = Number(invoice.books_event_id);
        if (invoice.posting_status !== 'POSTED' || !Number.isSafeInteger(booksEventId) || booksEventId <= 0) {
          throw new PayablesError('Supplier invoice must be posted to Books before project cost delivery.', 409, 'INVOICE_BOOKS_SOURCE_PENDING');
        }
        let result;
        if (row.allocation_kind === 'COST') {
          result = projectsService.receiveSupplierInvoiceCost({
            sourceSystem: 'entry.books.ap',
            sourceAllocationId: allocation.sourceAllocationId,
            sourceVersion: 1,
            sourceInvoiceId: Number(invoice.id),
            sourceLineId: Number(row.invoice_line_id),
            sourceBooksEventId: String(booksEventId),
            projectId: Number(row.project_id),
            wbsElementId: Number(row.wbs_element_id),
            amountCents: Number(row.amount_cents),
            currency: row.currency,
            taxTreatment: row.tax_treatment,
            effectiveDate: row.effective_date,
            description: row.description,
            isAbnormalRework: Boolean(row.is_abnormal_rework),
            bookId: row.entity_id,
            ledgerId: Number(row.ledger_id),
            actor,
          });
          const costEntryId = Number(result?.costEntryId);
          const outboxEventId = Number(result?.outboxEvent?.outboxEventId);
          if (!Number.isSafeInteger(costEntryId) || costEntryId <= 0 || !Number.isSafeInteger(outboxEventId) || outboxEventId <= 0) {
            throw new PayablesError('Projects did not return a valid cost entry and outbox acknowledgement.', 502, 'PROJECTS_COST_ACK_INVALID');
          }
          db.prepare(`
            UPDATE payables_project_cost_allocations
            SET status = 'delivered', project_cost_entry_id = ?, project_cost_outbox_event_id = ?,
                attempts = attempts + 1, last_error = '', delivered_at = ?
            WHERE id = ? AND status = 'pending'
          `).run(costEntryId, outboxEventId, utcNowIso(), Number(row.id));
          delivered.push({
            allocationId: Number(row.id),
            sourceAllocationId: allocation.sourceAllocationId,
            allocationKind: 'COST',
            status: 'delivered',
            projectCostEntryId: costEntryId,
            projectCostOutboxEventId: outboxEventId,
            idempotentReplay: Boolean(result.idempotentReplay),
          });
        } else {
          const originalId = Number(row.reverses_allocation_id);
          const original = db.prepare('SELECT * FROM payables_project_cost_allocations WHERE id = ?').get(originalId);
          if (!original) throw new PayablesError('Original project cost allocation was not found.', 404, 'PROJECT_COST_ALLOCATION_NOT_FOUND');
          result = projectsService.reverseSupplierInvoiceCost({
            sourceSystem: 'entry.books.ap',
            sourceAllocationId: `ap_cost_${originalId}`,
            reversalAllocationId: allocation.sourceAllocationId,
            sourceInvoiceId: Number(invoice.id),
            sourceLineId: Number(row.invoice_line_id),
            sourceBooksEventId: String(booksEventId),
            reason: row.reason,
            effectiveDate: row.effective_date,
            ledgerId: Number(row.ledger_id),
            actor,
          });
          const reversalEntryId = Number(result?.reversalCostEntryId ?? result?.costEntryId);
          const reversalOutboxId = Number(result?.outboxEvent?.outboxEventId);
          if (!Number.isSafeInteger(reversalEntryId) || reversalEntryId <= 0 || !Number.isSafeInteger(reversalOutboxId) || reversalOutboxId <= 0) {
            throw new PayablesError('Projects did not return a valid reversal cost entry and outbox acknowledgement.', 502, 'PROJECTS_COST_ACK_INVALID');
          }
          db.prepare(`
            UPDATE payables_project_cost_allocations
            SET status = 'delivered', project_cost_entry_id = ?, project_cost_outbox_event_id = ?,
                attempts = attempts + 1, last_error = '', delivered_at = ?
            WHERE id = ? AND status = 'pending'
          `).run(reversalEntryId, reversalOutboxId, utcNowIso(), Number(row.id));
          db.prepare(`
            UPDATE payables_project_cost_allocations
            SET reversal_project_cost_entry_id = ?, reversal_project_outbox_event_id = ?, attempts = attempts + 1
            WHERE id = ?
          `).run(reversalEntryId, reversalOutboxId, originalId);
          delivered.push({
            allocationId: Number(row.id),
            sourceAllocationId: allocation.sourceAllocationId,
            allocationKind: 'REVERSAL',
            reversesAllocationId: originalId,
            status: 'delivered',
            projectCostEntryId: reversalEntryId,
            projectCostOutboxEventId: reversalOutboxId,
            idempotentReplay: Boolean(result.idempotentReplay),
          });
        }
      } catch (err) {
        const message = String(err?.message || 'Project cost allocation delivery failed.').slice(0, 1000);
        db.prepare(`
          UPDATE payables_project_cost_allocations
          SET attempts = attempts + 1, last_error = ?, status = 'pending'
          WHERE id = ?
        `).run(message, Number(row.id));
        failed.push({
          allocationId: Number(row.id),
          sourceAllocationId: allocation.sourceAllocationId,
          allocationKind: allocation.allocationKind,
          status: 'pending',
          errorCode: err?.code || 'PROJECT_COST_ALLOCATION_DISPATCH_FAILED',
          error: message,
        });
      }
    }
    return {
      processedCount: rows.length,
      deliveredCount: delivered.length,
      failedCount: failed.length,
      delivered,
      failed,
    };
  }

  return {
    createSupplier,
    getSupplierBankDetails,
    updateSupplierBankDetails,
    verifySupplierBankDetails,
    listSupplierBankHistory,
    createPurchaseOrder,
    amendPurchaseOrder,
    cancelPurchaseOrder,
    closePurchaseOrder,
    listPurchaseOrderAmendments,
    recordReceipt,
    ingestStockGoodsReceiptConfirmation,
    captureAndMatchInvoice,
    waiveInvoiceMatchException,
    requestCapitalPurchaseForAsset,
    reverseCapitalPurchaseRequest,
    listCapitalPurchaseOutbox,
    dispatchCapitalPurchaseOutbox,
    createPaymentBatch,
    addPaymentItem,
    listPaymentBatchItems,
    submitPaymentBatchForApproval,
    approvePaymentBatch,
    voidPaymentBatch,
    handoffPaymentBatchToTreasury,
    dispatchPayablesTreasuryHandoffs,
    listTreasuryHandoffs,
    recordPaymentSettled,
    recordSupplierPaymentReturn,
    dispatchPayablesOutbox,
    getControlBalances,
    getApAgeing,
    getSupplierStatement,
    mapProjectCostAllocation,
    listInvoiceLines,
    listProjectCostAllocations,
    reverseInvoiceProjectCostAllocations,
    dispatchProjectCostAllocations,
  };
}
