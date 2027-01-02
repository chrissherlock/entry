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
});

test('#1120 AC-03 & AC-04: Mounted Stock -> Payables signed HTTP receipt confirmation, partial receipt, landed cost, return, idempotency, and 3-way match', async (t) => {
  const originalPayablesUrl = process.env.ENTRY_PAYABLES_BASE_URL;

  const app = express();
  app.use(express.json());

  const requireAuth = (req, _res, next) => {
    req.user = {
      id: 1,
      username: 'ops.user',
      permissions: ['journal.create'],
      capabilities: ['stock:outbox:release', 'stock:movement:create'],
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
  const confirm1 = await fetch(`${baseUrl}/stock/api/v1/payables-receipts/confirm`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Idempotency-Key': 'stk-grn-1120-01' },
    body: JSON.stringify({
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
    }),
  });
  assert.equal(confirm1.status, 201);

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

  const dispatch2 = await fetch(`${baseUrl}/stock/api/v1/payables-receipts/dispatch`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({}),
  });
  assert.equal(dispatch2.status, 200);
  const dispatch2Body = await dispatch2.json();
  assert.equal(dispatch2Body.delivered, 2);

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
});
