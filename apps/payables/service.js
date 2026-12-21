/**
 * Entry.Payables Core P2P Service (`apps/payables/service.js`).
 *
 * Implements supplier normalization/deduplication, deterministic invoice-number
 * normalization, duplicate invoice blocking, 2-way/3-way PO+Receipt tolerance
 * matching, early-payment discount APR calculations, dual-control payment batches,
 * and transactional outbox dispatch to Entry.Books.
 */

import crypto from 'node:crypto';
import { dispatchSharedOutbox } from '../../packages/shared-outbox/index.js';
import { withTransaction, utcNowIso } from '../../src/models/ledger/db.js';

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
    const info = db
      .prepare(`
        INSERT INTO payables_suppliers (
          book_id, supplier_code, legal_name, normalized_name, tax_id_ref,
          tax_form_status, default_currency, discount_bps, discount_days, net_days
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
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
        Math.max(0, Math.round(Number(netDays || 30)))
      );
    return db
      .prepare(`
        SELECT id, book_id AS bookId, supplier_code AS supplierCode, legal_name AS legalName,
               normalized_name AS normalizedName, tax_form_status AS taxFormStatus,
               discount_bps AS discountBps, discount_days AS discountDays, net_days AS netDays, status
        FROM payables_suppliers WHERE id = ?
      `)
      .get(Number(info.lastInsertRowid));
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
    const rNo = String(receiptNumber || `GRN-${crypto.randomBytes(3).toString('hex').toUpperCase()}`).trim();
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
        String(receiptType).toUpperCase(),
        Math.max(0, Math.round(Number(receivedCents || 0))),
        String(receivedBy),
        String(inspectionStatus).toUpperCase()
      );
    return db
      .prepare(`
        SELECT id, purchase_order_id AS purchaseOrderId, supplier_id AS supplierId,
               receipt_number AS receiptNumber, received_cents AS receivedCents,
               inspection_status AS inspectionStatus
        FROM payables_receipts WHERE id = ?
      `)
      .get(Number(info.lastInsertRowid));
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

    const sub = Math.max(0, Math.round(Number(subtotalCents || 0)));
    const tax = Math.max(0, Math.round(Number(taxCents || 0)));
    const total = sub + tax;

    let matchStatus = 'UNMATCHED';
    let matchVarianceCents = 0;

    if (purchaseOrderId) {
      const po = db
        .prepare('SELECT id, total_cents AS totalCents FROM payables_purchase_orders WHERE id = ?')
        .get(Number(purchaseOrderId));
      if (!po) throw new PayablesError(`PO #${purchaseOrderId} not found.`, 404, 'PO_NOT_FOUND');

      const poDiff = Math.abs(total - Number(po.totalCents));
      matchVarianceCents = total - Number(po.totalCents);

      if (requireThreeWayMatch) {
        const recSum = Number(
          db
            .prepare("SELECT COALESCE(SUM(received_cents), 0) AS s FROM payables_receipts WHERE purchase_order_id = ? AND inspection_status = 'PASSED'")
            .get(Number(purchaseOrderId)).s
        );
        const recDiff = Math.abs(total - recSum);
        matchStatus =
          poDiff <= toleranceCents && recDiff <= toleranceCents ? 'MATCHED' : 'EXCEPTION_HOLD';
      } else {
        matchStatus = poDiff <= toleranceCents ? 'MATCHED' : 'EXCEPTION_HOLD';
      }
    }

    const approvalStatus = matchStatus === 'MATCHED' ? 'APPROVED' : 'PENDING_APPROVAL';

    return withTransaction(db, () => {
      const info = db
        .prepare(`
          INSERT INTO payables_invoices (
            book_id, supplier_id, purchase_order_id, invoice_number_raw,
            invoice_number_normalized, invoice_date, due_date,
            subtotal_cents, tax_cents, tax_treatment, total_cents, match_status, approval_status
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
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
          matchStatus,
          approvalStatus
        );
      const invId = Number(info.lastInsertRowid);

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
    preparedBy = 'ap.processor',
  } = {}) {
    if (isOffCycleRush && String(rushReason || '').trim().length < 5) {
      throw new PayablesError('Rush/off-cycle payment batches require an explicit rushReason.', 400, 'RUSH_REASON_REQUIRED');
    }
    const bNo = String(batchNumber || `PAY-${crypto.randomBytes(3).toString('hex').toUpperCase()}`).trim();
    const info = db
      .prepare(`
        INSERT INTO payables_payment_batches (
          book_id, batch_number, payment_date, payment_rail, is_off_cycle_rush,
          rush_reason, total_cents, status, prepared_by
        ) VALUES (?, ?, ?, ?, ?, ?, ?, 'PENDING_APPROVAL', ?)
      `)
      .run(
        String(bookId),
        bNo,
        String(paymentDate).slice(0, 10),
        String(paymentRail),
        isOffCycleRush ? 1 : 0,
        String(rushReason || ''),
        Math.max(0, Math.round(Number(totalCents || 0))),
        String(preparedBy)
      );
    return db
      .prepare(`
        SELECT id, batch_number AS batchNumber, payment_date AS paymentDate, total_cents AS totalCents,
               status, prepared_by AS preparedBy, approved_by AS approvedBy
        FROM payables_payment_batches WHERE id = ?
      `)
      .get(Number(info.lastInsertRowid));
  }

  function approvePaymentBatch({ batchId, approverId } = {}) {
    return withTransaction(db, () => {
      const batch = db
        .prepare('SELECT id, status, prepared_by AS preparedBy FROM payables_payment_batches WHERE id = ?')
        .get(Number(batchId));
      if (!batch) throw new PayablesError(`Payment batch #${batchId} not found.`, 404, 'BATCH_NOT_FOUND');
      if (String(approverId || '').trim().toLowerCase() === String(batch.preparedBy || '').trim().toLowerCase()) {
        throw new PayablesError(
          'Segregation of Duties violation: batch preparer cannot approve their own payment batch.',
          403,
          'SOD_SELF_APPROVAL_FORBIDDEN'
        );
      }
      db.prepare("UPDATE payables_payment_batches SET status = 'APPROVED', approved_by = ? WHERE id = ?").run(
        String(approverId),
        Number(batchId)
      );
      return db
        .prepare(`
          SELECT id, batch_number AS batchNumber, total_cents AS totalCents,
                 status, prepared_by AS preparedBy, approved_by AS approvedBy
          FROM payables_payment_batches WHERE id = ?
        `)
        .get(Number(batchId));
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

  return {
    createSupplier,
    createPurchaseOrder,
    recordReceipt,
    captureAndMatchInvoice,
    createPaymentBatch,
    approvePaymentBatch,
    dispatchPayablesOutbox,
  };
}
