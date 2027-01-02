import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { createPayablesApp } from '../../../apps/payables/app.js';
import { createStockApp } from '../../../apps/stock/app.js';
import { createRequireSubroleMiddleware } from '../../../src/middleware/require-subrole.js';
import { resolveActorCapabilities } from '../../../src/models/auth/permission-graph.js';
import {
  PAYABLES_STOCK_RECEIPT_CONTRACT_VERSION,
  validatePayablesExpectedReceiptPayload,
  validateStockGoodsReceiptConfirmation,
} from '../../../src/models/shared/cross-module-contracts.js';
import {
  CROSS_MODULE_ENVELOPE_HEADER,
  signCrossModuleEnvelope,
  signModuleDispatchHeader,
} from '../../../packages/shared-config/index.js';

const STOCK_MODULE_GUID = '12345678-1234-4123-8123-123456789abc';

test('#1120 AC-02.1: Payables-Stock 1.0 contract validators enforce schema, exact integer-cent math, and forbidden keys', () => {
  const validExpected = validatePayablesExpectedReceiptPayload({
    contractVersion: PAYABLES_STOCK_RECEIPT_CONTRACT_VERSION,
    eventType: 'PAYABLES_PURCHASE_ORDER_EXPECTED_RECEIPT',
    sourceSystem: 'entry.books.ap',
    idempotencyKey: 'ap-exp-rcpt-001',
    entityId: 'tenant-1',
    ledgerId: 1,
    supplierId: 10,
    purchaseOrderId: 20,
    poNumber: 'PO-1001',
    expectedDate: '2027-01-01',
    lines: [{ sku: 'WIDGET-A', orderedQuantity: 10, unitCostCents: 10000, landedCostCents: 5000 }],
  });
  assert.equal(validExpected.valid, true, JSON.stringify(validExpected.errors));

  const badMath = validateStockGoodsReceiptConfirmation({
    contractVersion: PAYABLES_STOCK_RECEIPT_CONTRACT_VERSION,
    eventType: 'STOCK_GOODS_RECEIPT_CONFIRMED',
    sourceSystem: 'entry.stock',
    idempotencyKey: 'stk-rcpt-bad-math',
    entityId: 'tenant-1',
    ledgerId: 1,
    supplierId: 10,
    purchaseOrderId: 20,
    poNumber: 'PO-1001',
    receiptNumber: 'GRN-001',
    stockMovementId: 55,
    sku: 'WIDGET-A',
    acceptedQuantity: 10,
    rejectedQuantity: 0,
    unitCostCents: 10000,
    landedCostCents: 5000,
    confirmedValueCents: 99999,
    inspectionStatus: 'PASSED',
    effectiveDate: '2027-01-01',
  });
  assert.equal(badMath.valid, false);
  assert.ok(badMath.errors.some((e) => e.includes('confirmedValueCents')));

  const forbiddenTrust = validateStockGoodsReceiptConfirmation({
    contractVersion: PAYABLES_STOCK_RECEIPT_CONTRACT_VERSION,
    eventType: 'STOCK_GOODS_RECEIPT_CONFIRMED',
    sourceSystem: 'entry.stock',
    idempotencyKey: 'stk-rcpt-forged',
    entityId: 'tenant-1',
    ledgerId: 1,
    supplierId: 10,
    purchaseOrderId: 20,
    poNumber: 'PO-1001',
    receiptNumber: 'GRN-002',
    stockMovementId: 56,
    sku: 'WIDGET-A',
    acceptedQuantity: 1,
    unitCostCents: 1000,
    landedCostCents: 0,
    confirmedValueCents: 1000,
    inspectionStatus: 'PASSED',
    effectiveDate: '2027-01-01',
    trustedProducer: true,
    journalLines: [],
  });
  assert.equal(forbiddenTrust.valid, false);
  assert.ok(forbiddenTrust.errors.some((e) => e.includes('trustedProducer')));
  assert.ok(forbiddenTrust.errors.some((e) => e.includes('journalLines')));

  const badVersion = validateStockGoodsReceiptConfirmation({
    contractVersion: '2.0',
    eventType: 'STOCK_GOODS_RECEIPT_CONFIRMED',
    sourceSystem: 'entry.stock',
    idempotencyKey: 'stk-rcpt-bad-version',
    entityId: 'tenant-1',
    ledgerId: 1,
    supplierId: 10,
    purchaseOrderId: 20,
    poNumber: 'PO-1001',
    receiptNumber: 'GRN-003',
    stockMovementId: 57,
    sku: 'WIDGET-A',
    acceptedQuantity: 1,
    unitCostCents: 1000,
    landedCostCents: 0,
    confirmedValueCents: 1000,
    inspectionStatus: 'PASSED',
    effectiveDate: '2027-01-01',
  });
  assert.equal(badVersion.valid, false);
  assert.ok(badVersion.errors.some((e) => e.includes('contractVersion')));

  const negativeQty = validateStockGoodsReceiptConfirmation({
    contractVersion: PAYABLES_STOCK_RECEIPT_CONTRACT_VERSION,
    eventType: 'STOCK_GOODS_RECEIPT_CONFIRMED',
    sourceSystem: 'entry.stock',
    idempotencyKey: 'stk-rcpt-negative-qty',
    entityId: 'tenant-1',
    ledgerId: 1,
    supplierId: 10,
    purchaseOrderId: 20,
    poNumber: 'PO-1001',
    receiptNumber: 'GRN-004',
    stockMovementId: 58,
    sku: 'WIDGET-A',
    acceptedQuantity: -1,
    rejectedQuantity: 0,
    unitCostCents: 1000,
    landedCostCents: 0,
    confirmedValueCents: 0,
    inspectionStatus: 'PASSED',
    effectiveDate: '2027-01-01',
  });
  assert.equal(negativeQty.valid, false);
  assert.ok(negativeQty.errors.some((e) => e.includes('acceptedQuantity')));
});

test('#1120 AC-03 & AC-04: Mounted Stock -> Payables signed HTTP receipt confirmation, partial receipt, landed cost, return, idempotency, and 3-way match', async (t) => {
  const originalPayablesUrl = process.env.ENTRY_PAYABLES_BASE_URL;

  const app = express();
  app.use(express.json());

  let actorCapabilities = ['stock:outbox:release', 'stock:movement:create'];
  const capturedRequests = [];
  let loseAckOnce = false;
  const instrumentedFetch = async (url, init) => {
    const resp = await fetch(url, init);
    if (String(url).includes('/payables/api/v1/internal/stock-receipt-confirmations')) {
      const responseBody = await resp.clone().json().catch(() => null);
      capturedRequests.push({ url: String(url), init, status: resp.status, responseBody });
      if (loseAckOnce) {
        loseAckOnce = false;
        throw new Error('Simulated lost acknowledgement after Payables commit');
      }
    }
    return resp;
  };
  const requireAuth = (req, _res, next) => {
    req.user = {
      id: 1,
      username: 'ops.user',
      permissions: ['journal.create'],
      capabilities: actorCapabilities,
    };
    req.identityContext = { tenantErpGuid: 'tenant-1120' };
    next();
  };

  const payablesRouter = createPayablesApp({
    express,
    dataDir: '/tmp/entry-payables-1120-test',
    inMemory: true,
    resolveSystemSlug: () => 'default',
    requireAuth,
    getLedgerId: () => 1,
  });

  const stockRouter = createStockApp({
    express,
    dataDir: '/tmp/entry-stock-1120-test',
    inMemory: true,
    resolveSystemSlug: () => 'default',
    resolveSourceEntryDb: () => null,
    resolveAudit: () => ({ record() {} }),
    requireAuth,
    requirePermission: () => (_req, _res, next) => next(),
    requireSubrole: createRequireSubroleMiddleware((req) =>
      resolveActorCapabilities({
        customCapabilities: req.user?.capabilities || [],
        activeDuty: 'operational',
      })
    ),
    requireAppAccess: () => (_req, _res, next) => next(),
    getLedgerId: () => 1,
    resolveModuleGuid: () => STOCK_MODULE_GUID,
    fetchImpl: instrumentedFetch,
  });

  app.use('/payables', payablesRouter);
  app.use('/stock', stockRouter);

  const server = app.listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  process.env.ENTRY_PAYABLES_BASE_URL = `${baseUrl}/payables`;

  t.after(async () => {
    payablesRouter.closeAll();
    stockRouter.closeAll();
    await new Promise((resolve) => server.close(resolve));
    if (originalPayablesUrl === undefined) delete process.env.ENTRY_PAYABLES_BASE_URL;
    else process.env.ENTRY_PAYABLES_BASE_URL = originalPayablesUrl;
  });

  // 1. Unsigned direct call to Payables internal Stock receiver MUST fail closed with 403 UNTRUSTED_STOCK_PRODUCER
  const unsignedRes = await fetch(`${baseUrl}/payables/api/v1/internal/stock-receipt-confirmations`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Idempotency-Key': 'unsigned-attempt-1' },
    body: JSON.stringify({ eventType: 'STOCK_GOODS_RECEIPT_CONFIRMED' }),
  });
  assert.equal(unsignedRes.status, 403);
  assert.equal((await unsignedRes.json()).code, 'UNTRUSTED_STOCK_PRODUCER');

  // 2. Create Supplier + PO ($1,500 = 150000 cents) in Payables
  const supRes = await fetch(`${baseUrl}/payables/api/v1/suppliers`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ legalName: 'Acme Components Pty Ltd', supplierCode: 'ACME-1120' }),
  });
  assert.equal(supRes.status, 201);
  const { supplier } = await supRes.json();

  const poRes = await fetch(`${baseUrl}/payables/api/v1/purchase-orders`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      supplierId: supplier.id,
      poNumber: 'PO-1120-01',
      orderDate: '2027-01-01',
      subtotalCents: 150000,
      taxCents: 0,
    }),
  });
  assert.equal(poRes.status, 201);
  const { purchaseOrder: po } = await poRes.json();

  // 3. Stock confirms partial receipt #1 (10 units @ $100 + $100 landed cost = $1,100; 1 unit rejected)
  const receipt1Payload = {
    supplierId: supplier.id,
    purchaseOrderId: po.id,
    poNumber: po.poNumber,
    receiptNumber: 'GRN-STK-001',
    stockMovementId: 101,
    sku: 'WIDGET-1120',
    acceptedQuantity: 10,
    rejectedQuantity: 1,
    uom: 'EA',
    warehouseCode: 'SYD-MAIN',
    unitCostCents: 10000,
    landedCostCents: 10000,
    confirmedValueCents: 110000,
    inspectionStatus: 'PASSED',
    effectiveDate: '2027-01-01',
  };
  const confirm1 = await fetch(`${baseUrl}/stock/api/v1/payables-receipts/confirm`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Idempotency-Key': 'stk-grn-1120-01' },
    body: JSON.stringify(receipt1Payload),
  });
  assert.equal(confirm1.status, 201);
  const confirm1Body = await confirm1.json();
  assert.equal(confirm1Body.payload.landedCostCents, 10000);
  assert.equal(confirm1Body.payload.confirmedValueCents, 110000);
  assert.equal(confirm1Body.idempotentReplay, false);

  // Identical enqueue replay returns the original outbox identity without duplicating the row.
  const confirm1Replay = await fetch(`${baseUrl}/stock/api/v1/payables-receipts/confirm`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Idempotency-Key': 'stk-grn-1120-01' },
    body: JSON.stringify(receipt1Payload),
  });
  assert.equal(confirm1Replay.status, 200);
  const confirm1ReplayBody = await confirm1Replay.json();
  assert.equal(confirm1ReplayBody.idempotentReplay, true);
  assert.equal(confirm1ReplayBody.id, confirm1Body.id);

  // Conflicting reuse of same idempotency key with different payload -> 409 IDEMPOTENCY_KEY_CONFLICT
  const conflict1 = await fetch(`${baseUrl}/stock/api/v1/payables-receipts/confirm`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Idempotency-Key': 'stk-grn-1120-01' },
    body: JSON.stringify({
      supplierId: supplier.id,
      purchaseOrderId: po.id,
      poNumber: po.poNumber,
      receiptNumber: 'GRN-STK-001',
      stockMovementId: 101,
      sku: 'WIDGET-1120',
      acceptedQuantity: 9,
      unitCostCents: 10000,
      landedCostCents: 0,
      confirmedValueCents: 90000,
      inspectionStatus: 'PASSED',
      effectiveDate: '2027-01-01',
    }),
  });
  assert.equal(conflict1.status, 409);
  assert.equal((await conflict1.json()).code, 'IDEMPOTENCY_KEY_CONFLICT');

  // 4. Stock dispatches partial receipt #1 over signed HTTP to Payables
  const dispatch1 = await fetch(`${baseUrl}/stock/api/v1/payables-receipts/dispatch`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({}),
  });
  assert.equal(dispatch1.status, 200);
  const dispatch1Body = await dispatch1.json();
  assert.equal(dispatch1Body.delivered, 1);
  assert.ok(dispatch1Body.results[0].payablesReceiptId > 0);
  assert.equal(capturedRequests.length, 1);
  assert.match(String(capturedRequests[0].init.headers[CROSS_MODULE_ENVELOPE_HEADER]), /^v2\./);
  assert.match(String(capturedRequests[0].init.headers['X-Entry-Module-Auth']), /^v1\./);
  assert.equal(JSON.parse(capturedRequests[0].init.body).landedCostCents, 10000);
  assert.equal(capturedRequests[0].responseBody.idempotentReplay, false);

  // Receiver idempotent replay of the exact signed request returns 200 and the same receipt.
  const receiverReplay = await fetch(capturedRequests[0].url, capturedRequests[0].init);
  assert.equal(receiverReplay.status, 200);
  const receiverReplayBody = await receiverReplay.json();
  assert.equal(receiverReplayBody.idempotentReplay, true);
  assert.equal(receiverReplayBody.payablesReceiptId, dispatch1Body.results[0].payablesReceiptId);

  // Valid dispatch HMAC without the v2 security envelope is rejected.
  const noEnvelopeHeaders = { ...capturedRequests[0].init.headers };
  delete noEnvelopeHeaders[CROSS_MODULE_ENVELOPE_HEADER];
  const noEnvelopeRes = await fetch(capturedRequests[0].url, {
    method: 'POST',
    headers: noEnvelopeHeaders,
    body: capturedRequests[0].init.body,
  });
  assert.equal(noEnvelopeRes.status, 403);
  assert.equal((await noEnvelopeRes.json()).code, 'UNTRUSTED_STOCK_PRODUCER');

  // Wrong-producer HMAC and wrong-producer envelope are rejected.
  const wrongHmacRes = await fetch(`${baseUrl}/payables/api/v1/internal/stock-receipt-confirmations`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Idempotency-Key': 'wrong-producer-hmac-1120',
      'X-Module-Guid': STOCK_MODULE_GUID,
      'X-Entry-Module-Auth': signModuleDispatchHeader({
        moduleKey: 'entry.treasury',
        moduleGuid: STOCK_MODULE_GUID,
        idempotencyKey: 'wrong-producer-hmac-1120',
      }),
      [CROSS_MODULE_ENVELOPE_HEADER]: signCrossModuleEnvelope({
        producerModule: 'entry.treasury',
        producerGuid: STOCK_MODULE_GUID,
        recipientModule: 'entry.books.ap',
        capability: 'payables:stock_receipt:confirm',
        idempotencyKey: 'wrong-producer-hmac-1120',
        tenantErpGuid: 'tenant-1120',
        ledgerId: 1,
        transport: 'async',
      }),
    },
    body: JSON.stringify({ ...receipt1Payload, contractVersion: '1.0', eventType: 'STOCK_GOODS_RECEIPT_CONFIRMED', sourceSystem: 'entry.stock', idempotencyKey: 'wrong-producer-hmac-1120' }),
  });
  assert.equal(wrongHmacRes.status, 403);
  assert.equal((await wrongHmacRes.json()).code, 'UNTRUSTED_STOCK_PRODUCER');

  const wrongEnvelopeRes = await fetch(`${baseUrl}/payables/api/v1/internal/stock-receipt-confirmations`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Idempotency-Key': 'wrong-producer-envelope-1120',
      'X-Module-Guid': STOCK_MODULE_GUID,
      'X-Entry-Module-Auth': signModuleDispatchHeader({
        moduleKey: 'entry.stock',
        moduleGuid: STOCK_MODULE_GUID,
        idempotencyKey: 'wrong-producer-envelope-1120',
      }),
      [CROSS_MODULE_ENVELOPE_HEADER]: signCrossModuleEnvelope({
        producerModule: 'entry.treasury',
        producerGuid: STOCK_MODULE_GUID,
        recipientModule: 'entry.books.ap',
        capability: 'payables:stock_receipt:confirm',
        idempotencyKey: 'wrong-producer-envelope-1120',
        tenantErpGuid: 'tenant-1120',
        ledgerId: 1,
        transport: 'async',
      }),
    },
    body: JSON.stringify({ ...receipt1Payload, contractVersion: '1.0', eventType: 'STOCK_GOODS_RECEIPT_CONFIRMED', sourceSystem: 'entry.stock', idempotencyKey: 'wrong-producer-envelope-1120' }),
  });
  assert.equal(wrongEnvelopeRes.status, 403);
  assert.equal((await wrongEnvelopeRes.json()).code, 'UNTRUSTED_STOCK_PRODUCER');

  // 5. Stock confirms partial receipt #2 (4 units @ $100 = $400 -> cumulative $1,500) and dispatches
  const confirm2 = await fetch(`${baseUrl}/stock/api/v1/payables-receipts/confirm`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Idempotency-Key': 'stk-grn-1120-02' },
    body: JSON.stringify({
      supplierId: supplier.id,
      purchaseOrderId: po.id,
      poNumber: po.poNumber,
      receiptNumber: 'GRN-STK-002',
      stockMovementId: 102,
      sku: 'WIDGET-1120',
      acceptedQuantity: 4,
      rejectedQuantity: 0,
      unitCostCents: 10000,
      landedCostCents: 0,
      confirmedValueCents: 40000,
      inspectionStatus: 'PASSED',
      effectiveDate: '2027-01-01',
    }),
  });
  assert.equal(confirm2.status, 201);

  // Also record a Stock return (2 units @ $100 = $200 returned)
  const returnRes = await fetch(`${baseUrl}/stock/api/v1/payables-receipts/confirm`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Idempotency-Key': 'stk-ret-1120-01' },
    body: JSON.stringify({
      eventType: 'STOCK_GOODS_RECEIPT_RETURNED',
      supplierId: supplier.id,
      purchaseOrderId: po.id,
      poNumber: po.poNumber,
      receiptNumber: 'RET-STK-001',
      stockMovementId: 103,
      sku: 'WIDGET-1120',
      acceptedQuantity: 2,
      rejectedQuantity: 0,
      unitCostCents: 10000,
      landedCostCents: 0,
      confirmedValueCents: 20000,
      inspectionStatus: 'PASSED',
      effectiveDate: '2027-01-01',
      reason: 'Damaged cartons returned to supplier',
    }),
  });
  assert.equal(returnRes.status, 201);

  // Held inspection confirmation is persisted but excluded from net PO receipt value.
  const holdRes = await fetch(`${baseUrl}/stock/api/v1/payables-receipts/confirm`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Idempotency-Key': 'stk-hold-1120-01' },
    body: JSON.stringify({
      supplierId: supplier.id,
      purchaseOrderId: po.id,
      poNumber: po.poNumber,
      receiptNumber: 'GRN-STK-HOLD-001',
      stockMovementId: 104,
      sku: 'WIDGET-1120',
      acceptedQuantity: 0,
      rejectedQuantity: 1,
      unitCostCents: 10000,
      landedCostCents: 0,
      confirmedValueCents: 0,
      inspectionStatus: 'HOLD',
      effectiveDate: '2027-01-01',
    }),
  });
  assert.equal(holdRes.status, 201);

  const dispatch2 = await fetch(`${baseUrl}/stock/api/v1/payables-receipts/dispatch`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({}),
  });
  assert.equal(dispatch2.status, 200);
  const dispatch2Body = await dispatch2.json();
  assert.equal(dispatch2Body.delivered, 3);

  // 6. Payables 3-way match: net Stock confirmed receipt value is $1,500 - $200 return = $1,300 (130000 cents).
  // An invoice for full unreduced $1,500 must be held (EXCEPTION_HOLD) because $200 was returned in Stock!
  const overInvoiceRes = await fetch(`${baseUrl}/payables/api/v1/invoices`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      supplierId: supplier.id,
      purchaseOrderId: po.id,
      invoiceNumber: 'INV-1120-OVER',
      invoiceDate: '2027-01-01',
      dueDate: '2027-01-31',
      subtotalCents: 150000,
      taxCents: 0,
      requireThreeWayMatch: true,
      toleranceCents: 100,
      emitOutboxOnMatch: false,
    }),
  });
  assert.equal(overInvoiceRes.status, 201);
  const overInvoice = await overInvoiceRes.json();
  assert.equal(overInvoice.invoice.matchStatus, 'EXCEPTION_HOLD');

  // An invoice matching the net Stock-confirmed value ($1,300) within PO tolerance matches cleanly!
  const netInvoiceRes = await fetch(`${baseUrl}/payables/api/v1/invoices`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      supplierId: supplier.id,
      purchaseOrderId: po.id,
      invoiceNumber: 'INV-1120-NET',
      invoiceDate: '2027-01-01',
      dueDate: '2027-01-31',
      subtotalCents: 130000,
      taxCents: 0,
      requireThreeWayMatch: true,
      toleranceCents: 25000,
      emitOutboxOnMatch: false,
    }),
  });
  assert.equal(netInvoiceRes.status, 201);
  const netInvoice = await netInvoiceRes.json();
  assert.equal(netInvoice.invoice.matchStatus, 'MATCHED');

  // Supplier/book mismatch is rejected by the authenticated receiver with 409.
  const mismatchKey = 'supplier-mismatch-1120';
  const mismatchRes = await fetch(`${baseUrl}/payables/api/v1/internal/stock-receipt-confirmations`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Idempotency-Key': mismatchKey,
      'X-Module-Guid': STOCK_MODULE_GUID,
      'X-Entry-Module-Auth': signModuleDispatchHeader({
        moduleKey: 'entry.stock',
        moduleGuid: STOCK_MODULE_GUID,
        idempotencyKey: mismatchKey,
      }),
      [CROSS_MODULE_ENVELOPE_HEADER]: signCrossModuleEnvelope({
        producerModule: 'entry.stock',
        producerGuid: STOCK_MODULE_GUID,
        recipientModule: 'entry.books.ap',
        capability: 'payables:stock_receipt:confirm',
        idempotencyKey: mismatchKey,
        tenantErpGuid: 'tenant-1120',
        ledgerId: 1,
        transport: 'async',
      }),
    },
    body: JSON.stringify({
      contractVersion: '1.0',
      eventType: 'STOCK_GOODS_RECEIPT_CONFIRMED',
      sourceSystem: 'entry.stock',
      idempotencyKey: mismatchKey,
      entityId: 'tenant-1120',
      ledgerId: 1,
      bookId: 'default',
      supplierId: supplier.id + 5000,
      purchaseOrderId: po.id,
      poNumber: po.poNumber,
      receiptNumber: 'GRN-MISMATCH-001',
      stockMovementId: 299,
      sku: 'WIDGET-1120',
      acceptedQuantity: 1,
      rejectedQuantity: 0,
      uom: 'EA',
      warehouseCode: 'SYD-MAIN',
      unitCostCents: 1000,
      landedCostCents: 0,
      confirmedValueCents: 1000,
      inspectionStatus: 'PASSED',
      effectiveDate: '2027-01-01',
    }),
  });
  assert.equal(mismatchRes.status, 409);
  assert.equal((await mismatchRes.json()).code, 'SUPPLIER_PO_MISMATCH');

  // Lost-ack retry: Payables commits, Stock loses the response, retry replays idempotently.
  const lostKey = 'stk-grn-1120-lostack';
  const lostConfirm = await fetch(`${baseUrl}/stock/api/v1/payables-receipts/confirm`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Idempotency-Key': lostKey },
    body: JSON.stringify({
      supplierId: supplier.id,
      purchaseOrderId: po.id,
      poNumber: po.poNumber,
      receiptNumber: 'GRN-STK-LOSTACK-001',
      stockMovementId: 201,
      sku: 'WIDGET-1120',
      acceptedQuantity: 1,
      rejectedQuantity: 0,
      unitCostCents: 10000,
      landedCostCents: 0,
      confirmedValueCents: 10000,
      inspectionStatus: 'PASSED',
      effectiveDate: '2027-01-01',
    }),
  });
  assert.equal(lostConfirm.status, 201);
  loseAckOnce = true;
  const lostDispatch = await fetch(`${baseUrl}/stock/api/v1/payables-receipts/dispatch`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}',
  });
  assert.equal(lostDispatch.status, 200);
  const lostDispatchBody = await lostDispatch.json();
  assert.equal(lostDispatchBody.delivered, 0);
  assert.equal(lostDispatchBody.failed, 1);
  const retryDispatch = await fetch(`${baseUrl}/stock/api/v1/payables-receipts/dispatch`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}',
  });
  assert.equal(retryDispatch.status, 200);
  const retryDispatchBody = await retryDispatch.json();
  assert.equal(retryDispatchBody.delivered, 1);
  assert.equal(retryDispatchBody.results[0].idempotentReplay, true);
  const lostAckRequests = capturedRequests.filter((r) => String(r.init?.headers?.['Idempotency-Key']) === lostKey);
  assert.equal(lostAckRequests.length, 2);
  assert.equal(lostAckRequests[0].responseBody.idempotentReplay, false);
  assert.equal(lostAckRequests[1].responseBody.idempotentReplay, true);
  assert.equal(lostAckRequests[0].responseBody.payablesReceiptId, lostAckRequests[1].responseBody.payablesReceiptId);

  // Dispatch requires stock:outbox:releaser.
  actorCapabilities = ['stock:movement:create'];
  const deniedDispatch = await fetch(`${baseUrl}/stock/api/v1/payables-receipts/dispatch`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}',
  });
  assert.equal(deniedDispatch.status, 403);
  assert.equal((await deniedDispatch.json()).code, 'MISSING_SUBROLE');
  actorCapabilities = ['stock:outbox:release', 'stock:movement:create'];
});
