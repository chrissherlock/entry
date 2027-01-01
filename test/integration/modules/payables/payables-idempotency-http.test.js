import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { createPayablesApp } from '../../../../apps/payables/app.js';

test('Payables invoice HTTP operation replays identical keys and rejects changed or concurrent payloads', async () => {
  const app = express();
  app.use(express.json());

  const payables = createPayablesApp({
    express,
    inMemory: true,
    resolveSystemSlug: () => 'default',
    requireAuth: (req, _res, next) => {
      req.user = { id: 101, username: 'ap.idempotency.test', role: 'ap_clerk' };
      next();
    },
    requireAppAccess: () => (_req, _res, next) => next(),
    getLedgerId: () => 7,
    idempotencyTtlMs: 60_000,
    idempotencyClock: () => new Date('2027-01-01T00:00:00.000Z'),
  });

  app.use('/payables', payables);
  const server = app.listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  const base = `http://127.0.0.1:${server.address().port}/payables`;

  async function request(method, path, body, idempotencyKey = null) {
    const headers = { 'X-Entity-ID': 'entity-1' };
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    if (idempotencyKey !== null) headers['Idempotency-Key'] = idempotencyKey;
    const response = await fetch(`${base}${path}`, {
      method,
      headers,
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    return {
      status: response.status,
      headers: response.headers,
      body: await response.json(),
    };
  }

  async function createMatchedInvoiceInput(prefix, invoiceNumber, subtotalCents = 100_000) {
    const supplierResponse = await request('POST', '/api/v1/suppliers', {
      bookId: 'b1',
      legalName: `${prefix} Idempotency Supplier`,
    });
    assert.equal(supplierResponse.status, 201);
    const supplierId = supplierResponse.body.supplier.id;

    const purchaseOrderResponse = await request('POST', '/api/v1/purchase-orders', {
      bookId: 'b1',
      supplierId,
      poNumber: `${prefix}-PO`,
      subtotalCents,
      taxCents: subtotalCents / 10,
    });
    assert.equal(purchaseOrderResponse.status, 201);
    const purchaseOrderId = purchaseOrderResponse.body.purchaseOrder.id;

    const receiptResponse = await request('POST', '/api/v1/receipts', {
      bookId: 'b1',
      purchaseOrderId,
      supplierId,
      receivedCents: subtotalCents + subtotalCents / 10,
      inspectionStatus: 'PASSED',
    });
    assert.equal(receiptResponse.status, 201);

    return {
      bookId: 'b1',
      supplierId,
      purchaseOrderId,
      invoiceNumber,
      subtotalCents,
      taxCents: subtotalCents / 10,
      taxTreatment: 'TAX_EXCLUSIVE',
      requireThreeWayMatch: true,
    };
  }

  try {
    const missingKey = await request('POST', '/api/v1/invoices', {
      invoiceNumber: 'INV-NO-KEY',
    });
    assert.equal(missingKey.status, 400);
    assert.equal(missingKey.body.code, 'IDEMPOTENCY_KEY_REQUIRED');

    const firstInput = await createMatchedInvoiceInput('IDEM-ONE', 'INV-IDEM-ONE');
    const first = await request('POST', '/api/v1/invoices', firstInput, 'payables-invoice-operation-1');
    assert.equal(first.status, 201);
    assert.equal(first.body.invoice.matchStatus, 'MATCHED');
    assert.ok(first.body.outboxEvent?.outboxEventId > 0);

    const replay = await request('POST', '/api/v1/invoices', firstInput, 'payables-invoice-operation-1');
    assert.equal(replay.status, 201);
    assert.equal(replay.headers.get('idempotent-replayed'), 'true');
    assert.deepEqual(replay.body, first.body);

    const changedPayload = await request('POST', '/api/v1/invoices', {
      ...firstInput,
      invoiceNumber: 'INV-IDEM-CHANGED',
    }, 'payables-invoice-operation-1');
    assert.equal(changedPayload.status, 422);
    assert.match(changedPayload.body.error, /different request payload/i);

    const firstOutbox = await request('GET', '/api/v1/outbox');
    assert.equal(firstOutbox.status, 200);
    assert.equal(firstOutbox.body.events.filter((event) => event.eventType === 'PAYABLES_INVOICE_POSTED').length, 1);

    const concurrentInputA = await createMatchedInvoiceInput('CONCURRENT-A', 'INV-CONCURRENT-A');
    const concurrentInputB = await createMatchedInvoiceInput('CONCURRENT-B', 'INV-CONCURRENT-B', 120_000);
    const [concurrentA, concurrentB] = await Promise.all([
      request('POST', '/api/v1/invoices', concurrentInputA, 'payables-concurrent-operation-1'),
      request('POST', '/api/v1/invoices', concurrentInputB, 'payables-concurrent-operation-1'),
    ]);
    assert.deepEqual([concurrentA.status, concurrentB.status].sort((a, b) => a - b), [201, 422]);

    const invoices = await request('GET', '/api/v1/invoices');
    assert.equal(invoices.status, 200);
    const concurrentInvoices = invoices.body.invoices.filter((invoice) => (
      invoice.invoiceNumber === 'INV-CONCURRENT-A' || invoice.invoiceNumber === 'INV-CONCURRENT-B'
    ));
    assert.equal(concurrentInvoices.length, 1, 'same key with concurrent different payloads creates only one invoice');

    const finalOutbox = await request('GET', '/api/v1/outbox');
    assert.equal(finalOutbox.status, 200);
    assert.equal(finalOutbox.body.events.filter((event) => event.eventType === 'PAYABLES_INVOICE_POSTED').length, 2);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    payables.closeAll();
  }
});
