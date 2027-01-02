import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import express from 'express';
import { createPayablesApp } from '../../../../apps/payables/app.js';

async function startServer(t) {
  const router = createPayablesApp({
    express,
    inMemory: true,
    resolveSystemSlug: () => 'default',
    requireAuth: (req, _res, next) => {
      req.user = { id: 1, username: String(req.headers['x-test-user'] || 'ap.user'), role: 'owner' };
      next();
    },
    getLedgerId: () => 1,
  });
  const app = express();
  app.use(express.json());
  app.use('/payables', router);
  app.use((err, _req, res, _next) => {
    res.status(Number(err?.status || 500)).json({ error: err?.message || 'Payables error', code: err?.code || 'PAYABLES_ERROR' });
  });
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    await new Promise((resolve) => server.close(resolve));
    router.closeAll?.();
  });
  const base = `http://127.0.0.1:${server.address().port}/payables/api/v1`;
  const request = async (method, urlPath, opts = {}) => {
    const actor = opts.actor || 'ap.user';
    let body = null;
    if (Object.prototype.hasOwnProperty.call(opts, 'body')) {
      body = opts.body;
    } else {
      const rest = Object.fromEntries(Object.entries(opts).filter(([key]) => key !== 'actor'));
      if (Object.keys(rest).length > 0) body = rest;
    }
    const res = await fetch(`${base}${urlPath}`, {
      method,
      headers: {
        'X-Requested-With': 'fetch',
        'X-Test-User': actor,
        ...(body !== null ? { 'Content-Type': 'application/json' } : {}),
      },
      ...(body !== null ? { body: JSON.stringify(body) } : {}),
    });
    return { status: res.status, body: await res.json() };
  };
  return { request };
}

test('#1030 AC-02.2: supplier bank details use masked values, reasoned changes and independent dual verification', async (t) => {
  const { request } = await startServer(t);
  const created = await request('POST', '/suppliers', {
    bookId: 'default', legalName: 'Bank Control Supplier', bankBsb: '062000',
    bankAccountNumber: '12345678', bankAccountName: 'Bank Control Supplier Pty Ltd',
  });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  const supplier = created.body.supplier;
  assert.equal(supplier.bankBsb, '062000');
  assert.equal(supplier.bankAccountLast4, '****5678');
  assert.equal(supplier.bankDetailStatus, 'UNVERIFIED');
  assert.equal(JSON.stringify(created.body).includes('12345678'), false);

  const selfVerify = await request('POST', `/suppliers/${supplier.id}/bank-details/verify`, { body: { decision: 'VERIFIED' } });
  assert.equal(selfVerify.status, 409);
  assert.equal(selfVerify.body.code, 'SUPPLIER_BANK_SELF_VERIFICATION_FORBIDDEN');
  const verified = await request('POST', `/suppliers/${supplier.id}/bank-details/verify`, {
    actor: 'ap.checker', body: { decision: 'VERIFIED', reason: 'Callback confirmed' },
  });
  assert.equal(verified.status, 200, JSON.stringify(verified.body));
  assert.equal(verified.body.supplier.bankDetailStatus, 'VERIFIED');
  assert.equal(verified.body.supplier.bankVerifiedBy, 'ap.checker');

  const missingReason = await request('POST', `/suppliers/${supplier.id}/bank-details`, {
    body: { bankBsb: '062000', bankAccountNumber: '87654321', bankAccountName: 'New Account' },
  });
  assert.equal(missingReason.status, 400);
  assert.equal(missingReason.body.code, 'BANK_CHANGE_REASON_REQUIRED');
  const updated = await request('POST', `/suppliers/${supplier.id}/bank-details`, {
    body: { bankBsb: '062000', bankAccountNumber: '87654321', bankAccountName: 'New Account', reason: 'Supplier changed bank' },
  });
  assert.equal(updated.status, 200, JSON.stringify(updated.body));
  assert.equal(updated.body.supplier.bankDetailStatus, 'UNVERIFIED');
  assert.equal(updated.body.supplier.bankAccountLast4, '****4321');
  assert.equal(updated.body.supplier.bankVerifiedBy, null);
  const selfVerifyAfterChange = await request('POST', `/suppliers/${supplier.id}/bank-details/verify`, { body: { decision: 'VERIFIED' } });
  assert.equal(selfVerifyAfterChange.status, 409);
  const reVerified = await request('POST', `/suppliers/${supplier.id}/bank-details/verify`, { actor: 'ap.checker', body: { decision: 'VERIFIED' } });
  assert.equal(reVerified.status, 200, JSON.stringify(reVerified.body));
  assert.equal(reVerified.body.supplier.bankDetailStatus, 'VERIFIED');
  const details = await request('GET', `/suppliers/${supplier.id}/bank-details`);
  assert.equal(details.status, 200, JSON.stringify(details.body));
  assert.deepEqual(details.body.history.map((row) => row.action), ['CREATED', 'VERIFIED', 'UPDATED', 'VERIFIED']);
  assert.equal(JSON.stringify(details.body).includes('12345678'), false);
  assert.equal(JSON.stringify(details.body).includes('87654321'), false);
});

test('#1030 AC-03.1/AC-03.2: PO amendments, cancellation/closure and partial/service receipts enforce lifecycle state', async (t) => {
  const { request } = await startServer(t);
  const supplier = await request('POST', '/suppliers', { bookId: 'default', legalName: 'PO Lifecycle Supplier' });
  const supplierId = supplier.body.supplier.id;
  const po = await request('POST', '/purchase-orders', {
    bookId: 'default', supplierId, poNumber: 'PO-LIFE-1', subtotalCents: 100000, taxCents: 10000, orderDate: '2026-12-01',
  });
  assert.equal(po.status, 201, JSON.stringify(po.body));
  const poId = po.body.purchaseOrder.id;
  const amended = await request('POST', `/purchase-orders/${poId}/amend`, {
    body: { subtotalCents: 120000, taxCents: 12000, reason: 'Scope increased', actorId: 'ignored' },
  });
  assert.equal(amended.status, 200, JSON.stringify(amended.body));
  assert.equal(amended.body.purchaseOrder.totalCents, 132000);
  assert.ok(amended.body.purchaseOrder.status === 'ISSUED');
  const amendments = await request('GET', `/purchase-orders/${poId}/amendments`);
  assert.equal(amendments.status, 200);
  assert.equal(amendments.body.amendments.length, 1);
  assert.equal(amendments.body.amendments[0].eventType, 'AMENDED');
  assert.equal(amendments.body.amendments[0].reason, 'Scope increased');

  const partial = await request('POST', '/receipts', {
    bookId: 'default', purchaseOrderId: poId, supplierId, receiptNumber: 'GRN-1', receivedCents: 60000, inspectionStatus: 'PASSED',
  });
  assert.equal(partial.status, 201, JSON.stringify(partial.body));
  const afterPartial = (await request('GET', '/purchase-orders')).body.purchaseOrders.find((row) => row.id === poId);
  assert.equal(afterPartial.status, 'PARTIALLY_RECEIVED');
  const over = await request('POST', '/receipts', {
    bookId: 'default', purchaseOrderId: poId, supplierId, receiptNumber: 'GRN-OVER', receivedCents: 80000,
  });
  assert.equal(over.status, 409);
  assert.equal(over.body.code, 'RECEIPT_EXCEEDS_PO');
  const finalService = await request('POST', '/receipts', {
    bookId: 'default', purchaseOrderId: poId, supplierId, receiptNumber: 'SVC-1', receiptType: 'SERVICE_SIGN_OFF', receivedCents: 72000,
  });
  assert.equal(finalService.status, 201, JSON.stringify(finalService.body));
  assert.equal(finalService.body.receipt.receiptType, 'SERVICE_SIGN_OFF');
  const afterFinal = (await request('GET', '/purchase-orders')).body.purchaseOrders.find((row) => row.id === poId);
  assert.equal(afterFinal.status, 'CLOSED');
  const afterClose = await request('POST', '/receipts', {
    bookId: 'default', purchaseOrderId: poId, supplierId, receiptNumber: 'GRN-LATE', receivedCents: 1,
  });
  assert.equal(afterClose.status, 409);
  assert.equal(afterClose.body.code, 'PO_NOT_RECEIVABLE');

  const poCancel = await request('POST', '/purchase-orders', { bookId: 'default', supplierId, poNumber: 'PO-CANCEL', subtotalCents: 5000, taxCents: 500 });
  const cancelled = await request('POST', `/purchase-orders/${poCancel.body.purchaseOrder.id}/cancel`, { body: { reason: 'No longer required' } });
  assert.equal(cancelled.status, 200, JSON.stringify(cancelled.body));
  assert.equal(cancelled.body.purchaseOrder.status, 'CANCELLED');
  const amendCancelled = await request('POST', `/purchase-orders/${poCancel.body.purchaseOrder.id}/amend`, { body: { subtotalCents: 6000, reason: 'Late' } });
  assert.equal(amendCancelled.status, 409);

  const poCancelBlocked = await request('POST', '/purchase-orders', { bookId: 'default', supplierId, poNumber: 'PO-HAS-ACT', subtotalCents: 5000, taxCents: 0 });
  await request('POST', '/receipts', { bookId: 'default', purchaseOrderId: poCancelBlocked.body.purchaseOrder.id, supplierId, receivedCents: 1000 });
  const blockedCancel = await request('POST', `/purchase-orders/${poCancelBlocked.body.purchaseOrder.id}/cancel`, { body: { reason: 'Cannot cancel' } });
  assert.equal(blockedCancel.status, 409);
  assert.equal(blockedCancel.body.code, 'PO_HAS_ACTIVITY');
  const closed = await request('POST', `/purchase-orders/${poCancelBlocked.body.purchaseOrder.id}/close`, { body: { reason: 'Remaining cancelled' } });
  assert.equal(closed.status, 200);
  assert.equal(closed.body.purchaseOrder.status, 'CLOSED');
});

test('#1030 AC-04.2/AC-07.2: held invoice waiver posts once and ageing/statement reports reconcile scoped balances', async (t) => {
  const { request } = await startServer(t);
  const supplier = await request('POST', '/suppliers', { bookId: 'default', legalName: 'Waiver Report Supplier' });
  const supplierId = supplier.body.supplier.id;
  const po = await request('POST', '/purchase-orders', { bookId: 'default', supplierId, poNumber: 'PO-WAIVE', subtotalCents: 100000, taxCents: 0 });
  await request('POST', '/receipts', { bookId: 'default', purchaseOrderId: po.body.purchaseOrder.id, supplierId, receivedCents: 100000 });
  const captured = await request('POST', '/invoices', {
    actor: 'ap.clerk',
    body: {
      bookId: 'default', supplierId, purchaseOrderId: po.body.purchaseOrder.id, invoiceNumber: 'INV-WAIVE-1',
      invoiceDate: '2026-12-01', dueDate: '2026-12-01', subtotalCents: 120000, taxCents: 0,
      taxTreatment: 'NONE', requireThreeWayMatch: true, toleranceCents: 100,
    },
  });
  assert.equal(captured.status, 201, JSON.stringify(captured.body));
  assert.equal(captured.body.invoice.matchStatus, 'EXCEPTION_HOLD');
  const invoiceId = captured.body.invoice.id;
  const selfWaive = await request('POST', `/invoices/${invoiceId}/waive-match`, { actor: 'ap.clerk', body: { reason: 'Supporting documents verified.' } });
  assert.equal(selfWaive.status, 403);
  assert.equal(selfWaive.body.code, 'INVOICE_WAIVER_SELF_APPROVAL_FORBIDDEN');
  const waived = await request('POST', `/invoices/${invoiceId}/waive-match`, {
    actor: 'ap.approver', body: { reason: 'Variance approved by controller.' },
  });
  assert.equal(waived.status, 200, JSON.stringify(waived.body));
  assert.equal(waived.body.invoice.matchStatus, 'WAIVED');
  assert.equal(waived.body.invoice.approvalStatus, 'APPROVED');
  assert.ok(waived.body.outboxEvent.outboxEventId > 0);
  const replay = await request('POST', `/invoices/${invoiceId}/waive-match`, { actor: 'ap.approver', body: { reason: 'Variance approved by controller.' } });
  assert.equal(replay.status, 200);
  assert.equal(replay.body.idempotentReplay, true);

  const ageing = await request('GET', '/reports/ap-ageing?asOf=2026-12-31&ledgerId=1&bookId=default');
  assert.equal(ageing.status, 200, JSON.stringify(ageing.body));
  assert.equal(ageing.body.totalOutstandingCents, 120000);
  assert.equal(ageing.body.openInvoiceCount, 1);
  assert.equal(ageing.body.suppliers[0].supplierId, supplierId);
  assert.equal(ageing.body.totals['1-30'], 120000);
  const statement = await request('GET', `/suppliers/${supplierId}/statement?fromDate=2026-12-01&toDate=2026-12-31&ledgerId=1&bookId=default`);
  assert.equal(statement.status, 200, JSON.stringify(statement.body));
  assert.equal(statement.body.openingBalanceCents, 0);
  assert.equal(statement.body.closingBalanceCents, 120000);
  assert.equal(statement.body.controlClosingBalanceCents, 120000);
  assert.equal(statement.body.lines.some((line) => line.type === 'INVOICE' && line.amountCents === 120000), true);

  const missingScope = await request('GET', '/reports/ap-ageing?asOf=2026-12-31&ledgerId=1');
  assert.equal(missingScope.status, 400);
  assert.equal(missingScope.body.code, 'PAYABLES_SCOPE_REQUIRED');
  const foreignBook = await request('GET', '/reports/ap-ageing?asOf=2026-12-31&ledgerId=1&bookId=other-book');
  assert.equal(foreignBook.status, 403);
  assert.equal(foreignBook.body.code, 'PAYABLES_BOOK_SCOPE_FORBIDDEN');
});
