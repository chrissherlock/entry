import test from 'node:test';
import assert from 'node:assert/strict';
import { openPayablesDatabase } from '../../../apps/payables/db.js';
import { createPayablesService, PayablesError } from '../../../apps/payables/service.js';
import { openAssetsDatabase } from '../../../apps/assets/db.js';
import { createAssetsService, AssetsError } from '../../../apps/assets/service.js';
import { verifyModuleDispatchHeader } from '../../../packages/shared-config/index.js';
import {
  PAYABLES_CAPITAL_PURCHASE_CONTRACT_VERSION,
  validatePayablesCapitalPurchaseRequest,
} from '../../../src/models/shared/cross-module-contracts.js';

function seedApprovedInvoice(payables, { invoiceNumber = 'INV-CAP-001', subtotalCents = 250000, taxCents = 25000 } = {}) {
  const supplier = payables.createSupplier({
    supplierCode: `SUP-${invoiceNumber}`,
    legalName: `Precision Equipment ${invoiceNumber} Pty Ltd`,
    defaultCurrency: 'AUD',
  });
  const captured = payables.captureAndMatchInvoice({
    supplierId: supplier.id,
    invoiceNumber,
    invoiceDate: '2026-12-15',
    dueDate: '2027-01-14',
    currency: 'AUD',
    ledgerId: 1,
    subtotalCents,
    taxCents,
    taxTreatment: 'TAX_EXCLUSIVE',
    totalCents: subtotalCents + taxCents,
    emitOutbox: false,
  });
  return { supplier, invoice: captured.invoice };
}

function makeSignedAdapter(assetsService) {
  return async ({ payload, headers }) => {
    const verified = verifyModuleDispatchHeader(headers['X-Entry-Module-Auth'], {
      moduleKey: headers['X-Entry-Module-Key'],
      moduleGuid: headers['X-Module-Guid'],
      idempotencyKey: headers['X-Idempotency-Key'],
    });
    try {
      const out = assetsService.receiveCapitalPurchaseRequest(payload, { trustedProducer: verified });
      return { ok: true, status: out.idempotentReplay ? 200 : 201, body: out };
    } catch (err) {
      return { ok: false, status: err.status || 500, body: { error: err.message, code: err.code } };
    }
  };
}

test('#1183 AC-02.1: canonical Payables-to-Assets capital purchase contract validates cleanly and rejects non-capital or malformed payloads', () => {
  const valid = validatePayablesCapitalPurchaseRequest({
    contractVersion: PAYABLES_CAPITAL_PURCHASE_CONTRACT_VERSION,
    eventType: 'PAYABLES_CAPITAL_PURCHASE_REQUESTED',
    idempotencyKey: 'ap_capex_1_10_line1',
    sourceSystem: 'entry.books.ap',
    entityId: 'default',
    ledgerId: 1,
    sourceInvoiceId: 10,
    sourceInvoiceLineId: 'inv:10:line:1',
    supplierId: 2,
    supplierName: 'Equipment Co',
    invoiceNumber: 'INV-10',
    effectiveDate: '2026-12-15',
    currency: 'AUD',
    capitalClassification: 'CAPITAL',
    assetClass: 'EQUIPMENT',
    netAmountCents: 100000,
    taxCents: 10000,
    taxTreatment: 'TAX_EXCLUSIVE',
    allocationMode: 'SINGLE_ASSET',
    initiatingPrincipal: { id: '7', type: 'human', label: 'Alice AP', initiatedAt: '2026-12-15T00:00:00.000Z' },
  });
  assert.equal(valid.valid, true, valid.errors.join('; '));

  // Non-capital invoice must fail closed (never auto-capitalise routine expenses)
  const nonCapital = validatePayablesCapitalPurchaseRequest({
    contractVersion: '1.0',
    eventType: 'PAYABLES_CAPITAL_PURCHASE_REQUESTED',
    idempotencyKey: 'ap_capex_1_11_line1',
    sourceSystem: 'entry.books.ap',
    entityId: 'default',
    ledgerId: 1,
    sourceInvoiceId: 11,
    sourceInvoiceLineId: 'inv:11:line:1',
    supplierId: 2,
    invoiceNumber: 'INV-11',
    effectiveDate: '2026-12-15',
    currency: 'AUD',
    capitalClassification: 'EXPENSE',
    assetClass: 'EQUIPMENT',
    netAmountCents: 5000,
    initiatingPrincipal: { id: '7', type: 'human', label: 'Alice AP' },
  });
  assert.equal(nonCapital.valid, false);
  assert.ok(nonCapital.errors.some((e) => e.includes('CAPITAL')));

  // Split allocations sum mismatch must fail closed
  const badSplit = validatePayablesCapitalPurchaseRequest({
    contractVersion: '1.0',
    eventType: 'PAYABLES_CAPITAL_PURCHASE_REQUESTED',
    idempotencyKey: 'ap_capex_1_12_line1',
    sourceSystem: 'entry.books.ap',
    entityId: 'default',
    ledgerId: 1,
    sourceInvoiceId: 12,
    sourceInvoiceLineId: 'inv:12:line:1',
    supplierId: 2,
    invoiceNumber: 'INV-12',
    effectiveDate: '2026-12-15',
    currency: 'AUD',
    capitalClassification: 'CAPITAL',
    assetClass: 'IT_HARDWARE',
    netAmountCents: 100000,
    allocationMode: 'SPLIT_ASSETS',
    assetAllocations: [{ amountCents: 40000 }, { amountCents: 40000 }],
    initiatingPrincipal: { id: '7', type: 'human', label: 'Alice AP' },
  });
  assert.equal(badSplit.valid, false);
  assert.ok(badSplit.errors.some((e) => e.includes('sum')));
});

test('#1183 AC-03.1 & AC-04.1: signed Payables -> Assets hand-off, partial capitalisation, idempotent replay, and downstream Books outbox trace', async () => {
  const payablesDb = openPayablesDatabase(':memory:');
  const assetsDb = openAssetsDatabase(':memory:');
  const payables = createPayablesService(payablesDb);
  const assets = createAssetsService(assetsDb);
  const actor = { id: 7, username: 'alice.ap', displayName: 'Alice AP' };

  const { invoice } = seedApprovedInvoice(payables, { invoiceNumber: 'INV-CAP-100', subtotalCents: 300000, taxCents: 30000 });
  payablesDb.prepare("UPDATE payables_invoices SET approval_status = 'APPROVED' WHERE id = ?").run(invoice.id);

  // Partial capitalisation: 200,000 of 300,000 invoice subtotal
  const reqOut = payables.requestCapitalPurchaseForAsset({
    invoiceId: invoice.id,
    invoiceLineRef: `inv:${invoice.id}:line:1`,
    assetClass: 'EQUIPMENT',
    description: 'CNC Milling Machine',
    netAmountCents: 200000,
    taxCents: 20000,
    usefulLifeMonths: 60,
    actor,
  });
  assert.equal(reqOut.deduplicated, false);
  assert.equal(reqOut.status, 'pending');

  // Untrusted direct call into Assets receiver fails closed with 403
  assert.throws(
    () => assets.receiveCapitalPurchaseRequest(reqOut.payload, { trustedProducer: false }),
    (err) => err instanceof AssetsError && err.status === 403 && err.code === 'UNTRUSTED_CAPITAL_PURCHASE_PRODUCER',
  );

  // Signed dispatch succeeds and acknowledges in Payables outbox
  const dispatch = await payables.dispatchCapitalPurchaseOutbox({
    sendToAssets: makeSignedAdapter(assets),
    actor,
  });
  assert.equal(dispatch.dispatched, 1);
  assert.equal(dispatch.results[0].status, 'acknowledged');
  const assetsRequestId = dispatch.results[0].assetsRequestId;
  assert.ok(assetsRequestId > 0);

  // Duplicate delivery to Assets is idempotent (no duplicate request created)
  const dup = assets.receiveCapitalPurchaseRequest(reqOut.payload, { trustedProducer: true });
  assert.equal(dup.idempotentReplay, true);
  assert.equal(dup.request.id, assetsRequestId);

  // Assets operator capitalises the acquisition request -> creates fixed asset + source link + Books ASSET_CAPITALIZED outbox
  const cap = assets.capitalizeAcquisitionRequest({
    requestId: assetsRequestId,
    assetCode: 'FA-CNC-01',
    actor: { id: 12, username: 'bob.assets', displayName: 'Bob Assets' },
  });
  assert.equal(cap.idempotentReplay, false);
  assert.equal(cap.request.status, 'CAPITALIZED');
  assert.equal(cap.assets.length, 1);
  assert.equal(cap.assets[0].costCents, 200000);
  assert.equal(cap.request.sourceLinks.length, 1);
  assert.equal(cap.request.sourceLinks[0].sourceInvoiceId, invoice.id);
  assert.equal(cap.request.sourceLinks[0].sourceInvoiceLineId, `inv:${invoice.id}:line:1`);

  // AC-04.1: Verify downstream Assets-to-Books outbox event preserves durable source linkage
  assert.equal(cap.request.booksOutboxIds.length, 1);
  const booksOutboxRow = assetsDb
    .prepare('SELECT event_type, payload_json FROM asset_events_outbox WHERE id = ?')
    .get(cap.request.booksOutboxIds[0]);
  assert.equal(booksOutboxRow.event_type, 'ASSET_CAPITALIZED');
  const booksPayload = JSON.parse(booksOutboxRow.payload_json);
  assert.equal(booksPayload.sourceInvoiceId, invoice.id);
  assert.equal(booksPayload.sourceInvoiceLineId, `inv:${invoice.id}:line:1`);
  assert.equal(booksPayload.acquisitionRequestId, assetsRequestId);
  assert.equal(booksPayload.amountCents, 200000);

  payablesDb.close();
  assetsDb.close();
});

test('#1183 AC-03.1: supports SPLIT_ASSETS (1 line -> N assets), APPEND_TO_ASSET (N lines -> 1 asset), rejection, reversal, and retry recovery', async () => {
  const payablesDb = openPayablesDatabase(':memory:');
  const assetsDb = openAssetsDatabase(':memory:');
  const payables = createPayablesService(payablesDb);
  const assets = createAssetsService(assetsDb);
  const actor = { id: 7, username: 'alice.ap' };

  const { invoice } = seedApprovedInvoice(payables, { invoiceNumber: 'INV-SPLIT-200', subtotalCents: 150000, taxCents: 15000 });
  payablesDb.prepare("UPDATE payables_invoices SET approval_status = 'APPROVED' WHERE id = ?").run(invoice.id);

  // 1. SPLIT_ASSETS: 1 invoice line -> 2 laptops
  payables.requestCapitalPurchaseForAsset({
    invoiceId: invoice.id,
    invoiceLineRef: `inv:${invoice.id}:line:split`,
    assetClass: 'IT_HARDWARE',
    description: 'Engineering Laptops',
    netAmountCents: 100000,
    allocationMode: 'SPLIT_ASSETS',
    assetAllocations: [
      { assetCode: 'FA-LAP-1', name: 'Laptop #1', amountCents: 50000, usefulLifeMonths: 36 },
      { assetCode: 'FA-LAP-2', name: 'Laptop #2', amountCents: 50000, usefulLifeMonths: 36 },
    ],
    actor,
  });

  // Simulate transient dispatch failure first, then verify retry recovery succeeds
  const failedAttempt = await payables.dispatchCapitalPurchaseOutbox({
    sendToAssets: async () => ({ ok: false, status: 503, body: { error: 'Temporary outage' } }),
    actor,
  });
  assert.equal(failedAttempt.results[0].status, 'failed');

  const recovered = await payables.dispatchCapitalPurchaseOutbox({
    sendToAssets: makeSignedAdapter(assets),
    actor,
  });
  assert.equal(recovered.results[0].status, 'acknowledged');
  const splitCap = assets.capitalizeAcquisitionRequest({
    requestId: recovered.results[0].assetsRequestId,
    actor: { id: 12, username: 'bob.assets' },
  });
  assert.equal(splitCap.assets.length, 2);
  assert.equal(splitCap.assets[0].assetCode, 'FA-LAP-1');
  assert.equal(splitCap.assets[1].assetCode, 'FA-LAP-2');

  // 2. APPEND_TO_ASSET: second invoice line adds installation cost to FA-LAP-1
  payables.requestCapitalPurchaseForAsset({
    invoiceId: invoice.id,
    invoiceLineRef: `inv:${invoice.id}:line:addon`,
    assetClass: 'IT_HARDWARE',
    description: 'Docking station & setup',
    netAmountCents: 20000,
    allocationMode: 'APPEND_TO_ASSET',
    targetAssetCode: 'FA-LAP-1',
    actor,
  });
  const appendDispatch = await payables.dispatchCapitalPurchaseOutbox({
    sendToAssets: makeSignedAdapter(assets),
    actor,
  });
  const appendCap = assets.capitalizeAcquisitionRequest({
    requestId: appendDispatch.results[0].assetsRequestId,
    actor: { id: 12, username: 'bob.assets' },
  });
  assert.equal(appendCap.assets[0].costCents, 70000); // 50,000 + 20,000

  // 3. Receiver rejection + credit/reversal handling
  payables.requestCapitalPurchaseForAsset({
    invoiceId: invoice.id,
    invoiceLineRef: `inv:${invoice.id}:line:reject`,
    assetClass: 'EQUIPMENT',
    description: 'Below capitalisation threshold',
    netAmountCents: 10000,
    actor,
  });
  const rejDispatch = await payables.dispatchCapitalPurchaseOutbox({
    sendToAssets: makeSignedAdapter(assets),
    actor,
  });
  const rej = assets.rejectAcquisitionRequest({
    requestId: rejDispatch.results[0].assetsRequestId,
    reason: 'Below $500 capitalisation policy threshold',
    actor: { id: 12, username: 'bob.assets' },
  });
  assert.equal(rej.request.status, 'REJECTED');

  // Credit/reversal request reverses the Payables -> Assets link
  payables.reverseCapitalPurchaseRequest({
    invoiceId: invoice.id,
    invoiceLineRef: `inv:${invoice.id}:line:addon`,
    reason: 'Supplier credit note issued',
    actor,
  });
  const revDispatch = await payables.dispatchCapitalPurchaseOutbox({
    sendToAssets: makeSignedAdapter(assets),
    actor,
  });
  assert.equal(revDispatch.results[0].status, 'reversed');
  const reversedReq = assets.getAcquisitionRequest(appendDispatch.results[0].assetsRequestId);
  assert.equal(reversedReq.status, 'REVERSED');
  assert.equal(reversedReq.sourceLinks[0].status, 'REVERSED');

  // Unapproved invoice cannot initiate capital purchase
  const unapproved = seedApprovedInvoice(payables, { invoiceNumber: 'INV-UNAPPROVED-1', subtotalCents: 50000, taxCents: 5000 });
  assert.throws(
    () => payables.requestCapitalPurchaseForAsset({ invoiceId: unapproved.invoice.id, netAmountCents: 50000, actor }),
    (err) => err instanceof PayablesError && err.status === 409 && err.code === 'INVOICE_NOT_APPROVED',
  );

  payablesDb.close();
  assetsDb.close();
});
