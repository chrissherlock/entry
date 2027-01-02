import test from 'node:test';
import assert from 'node:assert/strict';
import { createDatabase } from '../../../src/models/ledger/db.js';
import { createLedger } from '../../../src/models/ledger/ledger.js';
import { createCommercialLifecycleService } from '../../../src/models/commercial/lifecycle.js';

test('#92: Commercial Lifecycle invoices only delivered qty, blocks double-invoicing, and reverses proportional GST on credit notes', () => {
  const db = createDatabase(':memory:');
  try {
    const ledger = createLedger(db);
    const l = ledger.listLedgers()[0];
    const existing = ledger.listAccounts(l.id);
    if (!existing.some((a) => a.type === 'asset' && /accounts receivable/i.test(a.name))) {
      ledger.createAccount({ code: '1150', name: 'Accounts Receivable', type: 'asset', subtype: 'current_asset' }, l.id);
    }
    const gstAcc =
      existing.find((a) => a.type === 'liability' && /gst|tax/i.test(a.name)) ||
      ledger.createAccount({ code: '2199', name: 'GST Collected', type: 'liability', subtype: 'current_liability' }, l.id);

    const svc = createCommercialLifecycleService(db, ledger);
    const quote = svc.createQuote({
      ledgerId: l.id,
      customerName: 'Acme Buyer',
      quantity: 10,
      unitPriceCents: 10000, // $100 each => $1,000 subtotal
      taxCents: 10000, // $100 GST => $1,100 total
    });
    const { salesOrder } = svc.acceptQuote(quote.id);

    // Partial delivery of 4 out of 10 units => max invoicable is $440 ($400 + $40 GST)
    svc.recordDelivery(salesOrder.id, { deliveredQty: 4, deliveryDate: '2026-07-05' });
    const inv1 = svc.invoiceSalesOrder(salesOrder.id, { entryDate: '2026-07-05' });
    assert.equal(inv1.invoicedDeltaCents, 44000);
    assert.equal(inv1.salesOrder.invoiced_cents, 44000);

    // Immediate double-invoice attempt must fail with 409 ALREADY_INVOICED
    assert.throws(
      () => svc.invoiceSalesOrder(salesOrder.id, { entryDate: '2026-07-05' }),
      (err) => err.code === 'ALREADY_INVOICED'
    );

    // Credit note for $220 ($200 revenue + $20 GST Collected) must debit GST Collected by $20
    const cn = svc.issueCreditNote(salesOrder.id, { creditCents: 22000, entryDate: '2026-07-06' });
    assert.equal(cn.creditTaxCents, 2000);
    const gstAfter = ledger.listAccounts(l.id).find((a) => a.id === gstAcc.id);
    assert.equal(gstAfter.balanceCents, 2000, 'GST Collected should be $40 - $20 = $20');
  } finally {
    db.close();
  }
});
