import test from 'node:test';
import assert from 'node:assert/strict';
import { openPayablesDatabase } from '../apps/payables/db.js';
import {
  createPayablesService,
  PayablesError,
  normalizeSupplierName,
  normalizeInvoiceNumber,
  computeEarlyPayDiscountAprBps,
} from '../apps/payables/service.js';

test('Layer 3 Slice 1: Supplier/invoice normalization, duplicate blocking, and 2/10 net 30 discount APR', () => {
  assert.equal(normalizeSupplierName('The Acme Supplies Pty Ltd.'), 'ACME SUPPLIES');
  assert.equal(normalizeInvoiceNumber('INV-0004521'), '4521');
  assert.equal(normalizeInvoiceNumber('004521'), '4521');
  // 2/10 net 30 -> (200 / 9800) * (365 / 20) = 37.24% (3724 bps)
  assert.equal(computeEarlyPayDiscountAprBps({ discountBps: 200, discountDays: 10, netDays: 30 }), 3724);
});

test('Layer 3 Slice 1: 3-way PO+Receipt matching, duplicate invoice blocking, and SoD payment batch approvals', () => {
  const db = openPayablesDatabase(':memory:');
  const svc = createPayablesService(db);
  try {
    const sup = svc.createSupplier({ bookId: 'b1', legalName: 'The Pacific Packaging Pty Ltd', discountBps: 200, discountDays: 10, netDays: 30 });
    // Duplicate normalized supplier name blocked
    assert.throws(
      () => svc.createSupplier({ bookId: 'b1', legalName: 'Pacific Packaging Limited' }),
      (err) => err instanceof PayablesError && err.code === 'DUPLICATE_SUPPLIER'
    );

    const po = svc.createPurchaseOrder({ bookId: 'b1', supplierId: sup.id, poNumber: 'PO-100', subtotalCents: 100000, taxCents: 10000 });
    svc.recordReceipt({ bookId: 'b1', purchaseOrderId: po.id, supplierId: sup.id, receivedCents: 110000, inspectionStatus: 'PASSED' });

    // Exact 3-way match -> MATCHED + outbox event queued
    const matched = svc.captureAndMatchInvoice({
      bookId: 'b1',
      supplierId: sup.id,
      purchaseOrderId: po.id,
      invoiceNumber: 'INV-00077',
      subtotalCents: 100000,
      taxCents: 10000,
      requireThreeWayMatch: true,
    });
    assert.equal(matched.invoice.matchStatus, 'MATCHED');
    assert.ok(matched.outboxEvent);

    // Normalized duplicate invoice ('0077' == 'INV-00077') blocked!
    assert.throws(
      () =>
        svc.captureAndMatchInvoice({
          bookId: 'b1',
          supplierId: sup.id,
          invoiceNumber: '0077',
          subtotalCents: 100000,
          taxCents: 10000,
        }),
      (err) => err instanceof PayablesError && err.code === 'DUPLICATE_INVOICE'
    );

    // Out-of-tolerance invoice -> EXCEPTION_HOLD
    const held = svc.captureAndMatchInvoice({
      bookId: 'b1',
      supplierId: sup.id,
      purchaseOrderId: po.id,
      invoiceNumber: 'INV-00078',
      subtotalCents: 120000,
      taxCents: 12000,
      toleranceCents: 100,
      requireThreeWayMatch: true,
    });
    assert.equal(held.invoice.matchStatus, 'EXCEPTION_HOLD');

    // SoD payment batch approval
    const batch = svc.createPaymentBatch({ bookId: 'b1', totalCents: 110000, preparedBy: 'ap.jane' });
    assert.throws(
      () => svc.approvePaymentBatch({ batchId: batch.id, approverId: 'ap.jane' }),
      (err) => err instanceof PayablesError && err.code === 'SOD_SELF_APPROVAL_FORBIDDEN'
    );
    const approved = svc.approvePaymentBatch({ batchId: batch.id, approverId: 'controller.sam' });
    assert.equal(approved.status, 'APPROVED');
  } finally {
    db.close();
  }
});
