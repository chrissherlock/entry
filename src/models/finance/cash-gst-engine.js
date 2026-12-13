/**
 * Australian Cash-Basis vs. Accrual-Basis GST Tax-Point Allocation &
 * Immutable Lodged BAS Adjustment Engine (`src/models/finance/cash-gst-engine.js`, Issue #57).
 *
 * Implements ATO GST Act 1999 Division 29 attribution rules:
 * - Non-Cash (Accrual) Basis: GST attributed on invoice/document date (or earlier receipt of consideration).
 * - Cash Basis: GST attributed strictly on actual payment/settlement dates proportional
 *   to payment allocations (supporting partial payments, multi-payment invoices,
 *   multi-invoice payments, mixed taxable/GST-free lines, deposits, refunds,
 *   credit notes, reversals, and bad-debt rules).
 * - Lodged BAS Snapshots: Immutable frozen snapshots with explicit post-lodgement
 *   adjustment records preserving source transaction, reason, periods, and audit trail.
 */

import crypto from 'node:crypto';

export const GST_REPORTING_BASES = Object.freeze(['CASH', 'ACCRUAL']);

function inRange(dateStr, start, end) {
  const d = String(dateStr || '').slice(0, 10);
  return d >= start && d <= end;
}

/**
 * Compute proportional GST cents for a payment allocation against a document,
 * handling mixed taxable/GST-free lines and guaranteeing exact cent conservation
 * on the final payment that settles the document.
 */
export function allocateProportionalGstCents({
  documentTotalCents,
  documentGstCents,
  allocatedCents,
  priorAllocatedCents = 0,
  priorGstRecognizedCents = 0,
}) {
  const docTotal = Math.round(Number(documentTotalCents || 0));
  const docGst = Math.round(Number(documentGstCents || 0));
  const alloc = Math.round(Number(allocatedCents || 0));
  const priorAlloc = Math.round(Number(priorAllocatedCents || 0));
  const priorGst = Math.round(Number(priorGstRecognizedCents || 0));

  if (docTotal === 0 || docGst === 0 || alloc === 0) return 0;

  // If this allocation completes settlement of the document, recognize exact remaining GST cents
  if (Math.abs(priorAlloc + alloc) >= Math.abs(docTotal)) {
    return docGst - priorGst;
  }

  // Exact cumulative proportional rounding avoids drift across multiple partial payments
  const cumulativeTargetGst = Math.round(((priorAlloc + alloc) * docGst) / docTotal);
  return cumulativeTargetGst - priorGst;
}

/**
 * Calculate GST tax-point attribution for a BAS reporting period under CASH or ACCRUAL basis.
 *
 * @param {object} params
 * @param {'CASH'|'ACCRUAL'} params.basis
 * @param {string} params.periodStart YYYY-MM-DD
 * @param {string} params.periodEnd YYYY-MM-DD
 * @param {Array} params.documents Invoices, bills, credit notes, deposits, bad-debt write-offs/recoveries
 *   Each document: { id, direction: 'SALE'|'PURCHASE', kind: 'INVOICE'|'DEPOSIT'|'CREDIT_NOTE'|'REFUND'|'BAD_DEBT'|'BAD_DEBT_RECOVERY', documentDate, totalCents, taxableCents, gstFreeCents, gstCents }
 * @param {Array} params.payments Payment/settlement events with per-document allocations
 *   Each payment: { id, paymentDate, direction: 'RECEIPT'|'DISBURSEMENT'|'REFUND', allocations: [{ documentId, allocatedCents }] }
 */
export function computeGstTaxPoints({
  basis = 'CASH',
  periodStart,
  periodEnd,
  documents = [],
  payments = [],
} = {}) {
  const normBasis = String(basis || 'CASH').toUpperCase();
  if (!GST_REPORTING_BASES.includes(normBasis)) {
    throw new Error(`Unsupported GST reporting basis "${basis}". Use CASH or ACCRUAL.`);
  }

  const docById = new Map(documents.map((d) => [String(d.id), d]));
  const taxPoints = [];
  let g1TotalSalesCents = 0;
  let label1aGstCollectedCents = 0;
  let label1bGstPaidCents = 0;

  if (normBasis === 'ACCRUAL') {
    for (const doc of documents) {
      if (!inRange(doc.documentDate, periodStart, periodEnd)) continue;
      const sign =
        doc.kind === 'CREDIT_NOTE' || doc.kind === 'REFUND' || doc.kind === 'BAD_DEBT' ? -1 : 1;
      const gst = sign * Math.abs(Math.round(Number(doc.gstCents || 0)));
      const gross = sign * Math.abs(Math.round(Number(doc.totalCents || 0)));

      if (doc.direction === 'SALE') {
        g1TotalSalesCents += gross;
        label1aGstCollectedCents += gst;
      } else {
        label1bGstPaidCents += gst;
      }

      taxPoints.push({
        basis: 'ACCRUAL',
        taxPointDate: doc.documentDate,
        documentId: doc.id,
        paymentId: null,
        kind: doc.kind || 'INVOICE',
        direction: doc.direction,
        allocatedCents: gross,
        gstCents: gst,
      });
    }
  } else {
    // CASH basis: track cumulative allocations per document in chronological payment order
    const sortedPayments = [...payments].sort((a, b) =>
      String(a.paymentDate || '').localeCompare(String(b.paymentDate || ''))
    );
    const runningByDoc = new Map(); // docId -> { allocatedCents, gstRecognizedCents }

    for (const pmt of sortedPayments) {
      const pmtDate = String(pmt.paymentDate || '').slice(0, 10);
      const isRefund = String(pmt.direction || '').toUpperCase() === 'REFUND';

      for (const alloc of pmt.allocations || []) {
        const doc = docById.get(String(alloc.documentId));
        if (!doc) continue;

        // Under cash basis, bad-debt write-offs have zero GST effect (cash was never received/reported)
        if (doc.kind === 'BAD_DEBT') continue;

        const state = runningByDoc.get(String(doc.id)) || {
          allocatedCents: 0,
          gstRecognizedCents: 0,
        };

        const rawAlloc = Math.round(Number(alloc.allocatedCents || 0));
        const sign = isRefund || doc.kind === 'CREDIT_NOTE' || doc.kind === 'REFUND' ? -1 : 1;
        const absAlloc = Math.abs(rawAlloc);

        const absGst = allocateProportionalGstCents({
          documentTotalCents: Math.abs(doc.totalCents),
          documentGstCents: Math.abs(doc.gstCents),
          allocatedCents: absAlloc,
          priorAllocatedCents: state.allocatedCents,
          priorGstRecognizedCents: state.gstRecognizedCents,
        });

        state.allocatedCents += absAlloc;
        state.gstRecognizedCents += absGst;
        runningByDoc.set(String(doc.id), state);

        if (!inRange(pmtDate, periodStart, periodEnd)) continue;

        const signedAlloc = sign * absAlloc;
        const signedGst = sign * absGst;
        if (doc.direction === 'SALE') {
          g1TotalSalesCents += signedAlloc;
          label1aGstCollectedCents += signedGst;
        } else {
          label1bGstPaidCents += signedGst;
        }

        taxPoints.push({
          basis: 'CASH',
          taxPointDate: pmtDate,
          documentId: doc.id,
          paymentId: pmt.id,
          kind: doc.kind || 'INVOICE',
          direction: doc.direction,
          allocatedCents: signedAlloc,
          gstCents: signedGst,
        });
      }
    }
  }

  return {
    basis: normBasis,
    periodStart,
    periodEnd,
    g1TotalSalesCents,
    label1aGstCollectedCents,
    label1bGstPaidCents,
    netGstPayableCents: label1aGstCollectedCents - label1bGstPaidCents,
    taxPoints,
  };
}

/**
 * Freeze an immutable lodged BAS snapshot (never mutated by later corrections).
 */
export function createLodgedBasSnapshot({ basCalculation, lodgedBy, lodgedAt = new Date().toISOString() }) {
  const payload = {
    basis: basCalculation.basis,
    periodStart: basCalculation.periodStart,
    periodEnd: basCalculation.periodEnd,
    g1TotalSalesCents: basCalculation.g1TotalSalesCents,
    label1aGstCollectedCents: basCalculation.label1aGstCollectedCents,
    label1bGstPaidCents: basCalculation.label1bGstPaidCents,
    netGstPayableCents: basCalculation.netGstPayableCents,
    taxPointCount: (basCalculation.taxPoints || []).length,
    lodgedBy: String(lodgedBy || 'system'),
    lodgedAt,
  };
  const snapshotHash = crypto.createHash('sha256').update(JSON.stringify(payload)).digest('hex');
  return Object.freeze({
    ...payload,
    immutable: true,
    snapshotHash,
  });
}

/**
 * Record a post-lodgement adjustment discovered after a BAS snapshot was frozen.
 * Preserves the lodged snapshot intact and records full audit provenance.
 */
export function recordPostLodgementAdjustment({
  lodgedSnapshot,
  sourceTransactionId,
  adjustmentPeriodStart,
  adjustmentPeriodEnd,
  delta1aCents = 0,
  delta1bCents = 0,
  reason = '',
  actorId = '',
  recordedAt = new Date().toISOString(),
}) {
  if (!lodgedSnapshot || !lodgedSnapshot.snapshotHash) {
    throw new Error('A valid immutable lodged BAS snapshot is required.');
  }
  const cleanReason = String(reason || '').trim();
  if (cleanReason.length < 10) {
    throw new Error('Post-lodgement BAS adjustment requires a reason of at least 10 characters.');
  }
  const d1a = Math.round(Number(delta1aCents || 0));
  const d1b = Math.round(Number(delta1bCents || 0));

  return Object.freeze({
    originalSnapshotHash: lodgedSnapshot.snapshotHash,
    originalPeriodStart: lodgedSnapshot.periodStart,
    originalPeriodEnd: lodgedSnapshot.periodEnd,
    adjustmentPeriodStart,
    adjustmentPeriodEnd,
    sourceTransactionId: String(sourceTransactionId || ''),
    delta1aCents: d1a,
    delta1bCents: d1b,
    netDeltaPayableCents: d1a - d1b,
    reason: cleanReason,
    actorId: String(actorId || 'system'),
    recordedAt,
    mutatesLodgedSnapshot: false,
  });
}
