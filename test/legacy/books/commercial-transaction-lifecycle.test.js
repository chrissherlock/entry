import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createDatabase } from '../../../src/models/ledger/db.js';
import { createLedger } from '../../../src/models/ledger/ledger.js';
import { createCommercialLifecycleService } from '../../../src/models/commercial/lifecycle.js';

describe('Issue #27: Complete Industry-Neutral Commercial Transaction Lifecycle (O2C & P2P)', () => {
  it('runs Sales Quote -> Acceptance -> Sales Order -> Partial/Full Delivery -> GL Invoice -> Credit Note', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-issue27-'));
    const db = createDatabase(path.join(tmpDir, 'books.db'));
    const ledger = createLedger(db);
    const ledgerId = ledger.listLedgers()[0].id;
    ledger.createAccount(
      { code: '1150', name: 'Accounts Receivable', type: 'asset', subtype: 'current_asset' },
      ledgerId
    );
    ledger.createAccount(
      { code: '2199', name: 'GST Collected', type: 'liability', subtype: 'current_liability' },
      ledgerId
    );
    const svc = createCommercialLifecycleService(db, ledger);

    try {
      const q = svc.createQuote({
        quoteNumber: 'QT-1001',
        customerName: 'Bluegum Builders',
        description: 'Custom cabinetry units',
        quantity: 10,
        unitPriceCents: 25000,
        taxCents: 25000,
      });
      assert.equal(q.total_cents, 275000);

      const { quote, salesOrder } = svc.acceptQuote(q.id, { convertToOrder: true });
      assert.equal(quote.status, 'CONVERTED');
      assert.equal(salesOrder.status, 'OPEN');

      // Partial delivery of 4 units -> backorder = 6
      const d1 = svc.recordDelivery(salesOrder.id, { deliveredQty: 4, deliveryDate: '2026-07-05' });
      assert.equal(d1.salesOrder.status, 'PARTIALLY_DELIVERED');
      assert.equal(d1.salesOrder.backorder_qty, 6);

      // Final delivery of 6 units -> DELIVERED
      const d2 = svc.recordDelivery(salesOrder.id, { deliveredQty: 6, deliveryDate: '2026-07-08' });
      assert.equal(d2.salesOrder.status, 'DELIVERED');
      assert.equal(d2.salesOrder.backorder_qty, 0);

      // Invoice posts balanced journal entry to Entry.Books
      const inv = svc.invoiceSalesOrder(salesOrder.id, { entryDate: '2026-07-09' });
      assert.equal(inv.salesOrder.status, 'INVOICED');
      assert.ok(inv.journalEntryId > 0);

      // Issue Credit Note for $250 return
      const cn = svc.issueCreditNote(salesOrder.id, { creditCents: 25000, reason: '1 damaged unit', entryDate: '2026-07-10' });
      assert.equal(cn.salesOrder.status, 'CREDITED');
      assert.equal(cn.salesOrder.credited_cents, 25000);
      assert.ok(cn.journalEntryId > 0);
    } finally {
      db.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('runs Purchase Request -> 4-Eyes Approval -> PO -> Partial Receipts & Backorders -> 3-Way Match', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-issue27-p2p-'));
    const db = createDatabase(path.join(tmpDir, 'books.db'));
    const svc = createCommercialLifecycleService(db);

    try {
      const pr = svc.createPurchaseRequest({
        requestNumber: 'PR-500',
        requester: 'alice',
        supplierName: 'Timber Supply Co',
        description: 'Hardwood planks',
        quantity: 20,
        unitCostCents: 5000,
      });

      // 4-eyes SoD blocks self-approval
      assert.throws(
        () => svc.approvePurchaseRequest(pr.id, { approver: 'alice' }),
        (err) => err.code === 'SOD_SELF_APPROVAL_FORBIDDEN'
      );

      const approved = svc.approvePurchaseRequest(pr.id, { approver: 'bob' });
      assert.equal(approved.status, 'APPROVED');

      const po = svc.convertPurchaseRequestToPo(pr.id);
      assert.equal(po.ordered_qty, 20);

      // Partial receipt of 12 units (8 on backorder)
      const r1 = svc.receiveGoods(po.id, { receivedQty: 12, receiptDate: '2026-07-12' });
      assert.equal(r1.purchaseOrder.status, 'PARTIALLY_RECEIVED');
      assert.equal(r1.purchaseOrder.backorder_qty, 8);

      // Mismatched invoice triggers VARIANCE_HOLD
      const badMatch = svc.performThreeWayMatch(po.id, { invoiceNumber: 'SUP-99', invoiceTotalCents: 100000 });
      assert.equal(badMatch.matchStatus, 'VARIANCE_HOLD');

      // Receive remaining 8 units -> RECEIVED, then exact 3-way match succeeds
      svc.receiveGoods(po.id, { receivedQty: 8, receiptDate: '2026-07-14' });
      const goodMatch = svc.performThreeWayMatch(po.id, { invoiceNumber: 'SUP-99', invoiceTotalCents: 100000 });
      assert.equal(goodMatch.matchStatus, 'MATCHED');
      assert.equal(goodMatch.varianceCents, 0);
    } finally {
      db.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
