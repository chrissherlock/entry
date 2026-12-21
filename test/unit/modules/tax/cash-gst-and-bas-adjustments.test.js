import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeGstTaxPoints,
  createLodgedBasSnapshot,
  recordPostLodgementAdjustment,
} from '../../../../src/models/finance/cash-gst-engine.js';

test('#57: Cash basis vs Accrual basis attributes GST to payment dates across quarter boundaries with exact partial-payment cent conservation', () => {
  // Invoice issued in Q1 (2026-09-25) for $1,100.00 ($100.00 GST)
  // Paid in 3 partial instalments: $333.33 in Q1, $333.33 in Q2, $433.34 in Q2
  const documents = [
    {
      id: 'INV-100',
      direction: 'SALE',
      kind: 'INVOICE',
      documentDate: '2026-09-25',
      totalCents: 110000,
      taxableCents: 100000,
      gstFreeCents: 0,
      gstCents: 10000,
    },
  ];
  const payments = [
    { id: 'PMT-1', paymentDate: '2026-09-28', direction: 'RECEIPT', allocations: [{ documentId: 'INV-100', allocatedCents: 33333 }] },
    { id: 'PMT-2', paymentDate: '2026-10-15', direction: 'RECEIPT', allocations: [{ documentId: 'INV-100', allocatedCents: 33333 }] },
    { id: 'PMT-3', paymentDate: '2026-11-01', direction: 'RECEIPT', allocations: [{ documentId: 'INV-100', allocatedCents: 43334 }] },
  ];

  // Accrual basis reports full $100.00 GST in Q1 and $0.00 in Q2
  const accQ1 = computeGstTaxPoints({ basis: 'ACCRUAL', periodStart: '2026-07-01', periodEnd: '2026-09-30', documents, payments });
  const accQ2 = computeGstTaxPoints({ basis: 'ACCRUAL', periodStart: '2026-10-01', periodEnd: '2026-12-31', documents, payments });
  assert.equal(accQ1.label1aGstCollectedCents, 10000);
  assert.equal(accQ2.label1aGstCollectedCents, 0);

  // Cash basis splits GST across Q1 ($30.30) and Q2 ($69.70), summing to exact $100.00 (10000 cents)
  const cashQ1 = computeGstTaxPoints({ basis: 'CASH', periodStart: '2026-07-01', periodEnd: '2026-09-30', documents, payments });
  const cashQ2 = computeGstTaxPoints({ basis: 'CASH', periodStart: '2026-10-01', periodEnd: '2026-12-31', documents, payments });
  assert.equal(cashQ1.label1aGstCollectedCents, 3030);
  assert.equal(cashQ2.label1aGstCollectedCents, 6970);
  assert.equal(cashQ1.label1aGstCollectedCents + cashQ2.label1aGstCollectedCents, 10000);
});

test('#57: Single lump-sum payment allocated across multiple mixed taxable/GST-free invoices + refund & bad debt handling', () => {
  const documents = [
    // Mixed invoice: $550 taxable ($50 GST) + $450 GST-free = $1,000 total, $50 GST (5% effective ratio)
    { id: 'INV-MIX', direction: 'SALE', kind: 'INVOICE', documentDate: '2026-10-01', totalCents: 100000, taxableCents: 50000, gstFreeCents: 45000, gstCents: 5000 },
    // Standard purchase bill: $220 ($20 GST)
    { id: 'BILL-1', direction: 'PURCHASE', kind: 'INVOICE', documentDate: '2026-10-02', totalCents: 22000, taxableCents: 20000, gstFreeCents: 0, gstCents: 2000 },
    // Customer refund: $110 ($10 GST)
    { id: 'REF-1', direction: 'SALE', kind: 'REFUND', documentDate: '2026-10-10', totalCents: 11000, taxableCents: 10000, gstFreeCents: 0, gstCents: 1000 },
    // Bad debt write-off (should have zero cash-basis GST impact)
    { id: 'BD-1', direction: 'SALE', kind: 'BAD_DEBT', documentDate: '2026-10-12', totalCents: 11000, taxableCents: 10000, gstFreeCents: 0, gstCents: 1000 },
  ];
  const payments = [
    // 50% payment on mixed invoice ($500 -> $25 GST) + full payment on BILL-1 ($220 -> $20 GST)
    {
      id: 'PMT-MULTI',
      paymentDate: '2026-10-05',
      direction: 'RECEIPT',
      allocations: [
        { documentId: 'INV-MIX', allocatedCents: 50000 },
        { documentId: 'BILL-1', allocatedCents: 22000 },
      ],
    },
    { id: 'PMT-REF', paymentDate: '2026-10-11', direction: 'REFUND', allocations: [{ documentId: 'REF-1', allocatedCents: 11000 }] },
    { id: 'PMT-BD', paymentDate: '2026-10-12', direction: 'RECEIPT', allocations: [{ documentId: 'BD-1', allocatedCents: 11000 }] },
  ];

  const q2 = computeGstTaxPoints({ basis: 'CASH', periodStart: '2026-10-01', periodEnd: '2026-12-31', documents, payments });
  // 1A: +$25.00 (half of mixed invoice) - $10.00 (refund) + $0 (bad debt) = $15.00 (1500 cents)
  assert.equal(q2.label1aGstCollectedCents, 1500);
  // 1B: $20.00 (2000 cents)
  assert.equal(q2.label1bGstPaidCents, 2000);
  assert.equal(q2.netGstPayableCents, -500);
});

test('#57: Pure lodged-BAS helper determinism, freezing and adjustment input validation', () => {
  const bas = computeGstTaxPoints({
    basis: 'CASH',
    periodStart: '2026-07-01',
    periodEnd: '2026-09-30',
    documents: [{ id: 'INV-1', direction: 'SALE', kind: 'INVOICE', documentDate: '2026-08-01', totalCents: 110000, gstCents: 10000 }],
    payments: [{ id: 'P-1', paymentDate: '2026-08-05', direction: 'RECEIPT', allocations: [{ documentId: 'INV-1', allocatedCents: 110000 }] }],
  });
  const snapshotInput = { basCalculation: bas, lodgedBy: 'matthew', lodgedAt: '2026-10-01T00:00:00.000Z' };
  const snapshot = createLodgedBasSnapshot(snapshotInput);
  const repeatedSnapshot = createLodgedBasSnapshot(snapshotInput);

  // The pure factory produces a deterministic hash for the same canonical payload and freezes its result.
  assert.equal(snapshot.snapshotHash, repeatedSnapshot.snapshotHash);
  assert.equal(snapshot.immutable, true);
  assert.equal(Object.isFrozen(snapshot), true);
  assert.equal(snapshot.label1aGstCollectedCents, 10000);
  assert.equal(snapshot.snapshotHash.length, 64);
  assert.throws(() => { snapshot.label1aGstCollectedCents = 99999; }, TypeError);

  assert.throws(
    () => recordPostLodgementAdjustment({ lodgedSnapshot: null, reason: 'A sufficiently detailed reason' }),
    /valid immutable lodged BAS snapshot/i
  );
  assert.throws(
    () => recordPostLodgementAdjustment({ lodgedSnapshot: snapshot, reason: 'too short' }),
    /reason of at least 10 characters/i
  );

  const adjustmentInput = {
    lodgedSnapshot: snapshot,
    sourceTransactionId: 'JE-412',
    adjustmentPeriodStart: '2026-10-01',
    adjustmentPeriodEnd: '2026-12-31',
    reason: 'Late-discovered Q1 customer credit note and missing supplier tax invoice',
    actorId: 'accountant_sam',
    recordedAt: '2026-10-02T00:00:00.000Z',
  };
  // Preserve the negative post-lodgement adjustment regression: a credit-note
  // correction reduces net GST payable without mutating the lodged snapshot.
  const adj = recordPostLodgementAdjustment({
    ...adjustmentInput,
    delta1aCents: -1000,
    delta1bCents: 500,
  });
  assert.equal(adj.originalSnapshotHash, snapshot.snapshotHash);
  assert.equal(adj.mutatesLodgedSnapshot, false);
  assert.equal(adj.netDeltaPayableCents, -1500);
  assert.equal(Object.isFrozen(adj), true);

  // Pure adjustment input normalisation rounds each delta to whole cents.
  const roundedAdj = recordPostLodgementAdjustment({
    ...adjustmentInput,
    sourceTransactionId: 'JE-413',
    delta1aCents: -1000.4,
    delta1bCents: 500.6,
  });
  assert.equal(roundedAdj.delta1aCents, -1000);
  assert.equal(roundedAdj.delta1bCents, 501);
});


test('Wave 0.5 tax: tiny multi-payment GST allocations conserve every cent across BAS periods', () => {
  const documents = [{
    id: 'ROUND-7',
    direction: 'SALE',
    kind: 'INVOICE',
    documentDate: '2026-09-28',
    totalCents: 7,
    taxableCents: 4,
    gstFreeCents: 0,
    gstCents: 3,
  }];
  const payments = [
    { id: 'P1', paymentDate: '2026-09-29', direction: 'RECEIPT', allocations: [{ documentId: 'ROUND-7', allocatedCents: 1 }] },
    { id: 'P2', paymentDate: '2026-09-30', direction: 'RECEIPT', allocations: [{ documentId: 'ROUND-7', allocatedCents: 1 }] },
    { id: 'P3', paymentDate: '2026-10-01', direction: 'RECEIPT', allocations: [{ documentId: 'ROUND-7', allocatedCents: 1 }] },
    { id: 'P4', paymentDate: '2026-10-02', direction: 'RECEIPT', allocations: [{ documentId: 'ROUND-7', allocatedCents: 4 }] },
  ];

  // Independent cumulative proportional rounding: round(3/7)=0, round(6/7)=1,
  // round(9/7)=1, and the final payment receives the exact remaining 2 GST cents.
  const q1 = computeGstTaxPoints({
    basis: 'CASH', periodStart: '2026-07-01', periodEnd: '2026-09-30', documents, payments,
  });
  const q2 = computeGstTaxPoints({
    basis: 'CASH', periodStart: '2026-10-01', periodEnd: '2026-12-31', documents, payments,
  });
  assert.deepEqual(q1.taxPoints.map((point) => point.gstCents), [0, 1]);
  assert.deepEqual(q2.taxPoints.map((point) => point.gstCents), [0, 2]);
  assert.equal(q1.label1aGstCollectedCents, 1);
  assert.equal(q2.label1aGstCollectedCents, 2);
  assert.equal(q1.g1TotalSalesCents + q2.g1TotalSalesCents, 7);
  assert.equal(q1.label1aGstCollectedCents + q2.label1aGstCollectedCents, 3);
});
