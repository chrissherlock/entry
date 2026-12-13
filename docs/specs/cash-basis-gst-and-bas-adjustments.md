# Australian Cash-Basis GST Tax-Point Allocation & Lodged BAS Adjustments

> **Status:** Authoritative Specification (Issue `#57`)
> **Implementation:** [`src/models/finance/cash-gst-engine.js`](../../src/models/finance/cash-gst-engine.js)
> **Statutory Reference:** *A New Tax System (Goods and Services Tax) Act 1999* (Cth), Division 29 (Attribution Rules)

---

## 1. Attribution Rules: Cash vs. Accrual (Non-Cash)

- **Accrual (Non-Cash) Basis:** GST on sales (`1A`) and creditable acquisitions (`1B`) is attributed to the tax period containing the invoice/document date. Bad-debt write-offs generate a decreasing adjustment on the accrual basis, and recoveries generate an increasing adjustment.
- **Cash Basis:** GST is attributed strictly to the tax period in which **payment or consideration is actually received or paid**:
  - **Partial & Multiple Payments:** `allocateProportionalGstCents()` attributes GST in exact proportion to the payment allocation against the document total, reconciling any rounding remainder on final settlement so cumulative GST equals the exact invoice GST cents.
  - **One Payment Across Multiple Invoices:** Each allocation row in `payment.allocations` is tracked independently with full allocation history.
  - **Mixed Taxable & GST-Free Lines:** Because allocation scales `documentGstCents / documentTotalCents`, GST-free lines are never over-taxed.
  - **Deposits & Prepayments:** Attributed on receipt date.
  - **Credit Notes, Refunds & Reversals:** Negative GST attribution on settlement/refund date.
  - **Bad Debts (Cash Basis):** Zero GST adjustment (uncollected cash was never reported on a cash-basis BAS).

---

## 2. Immutable Lodged BAS Snapshots & Post-Lodgement Adjustments

- `createLodgedBasSnapshot()` freezes the lodged BAS figures (`G1`, `1A`, `1B`, `netGstPayableCents`, `basis`, `periodStart`, `periodEnd`) with a SHA-256 `snapshotHash`.
- Changes discovered after lodgement **never** mutate historical lodged snapshots. Instead, `recordPostLodgementAdjustment()` creates an audited adjustment linked to `originalSnapshotHash` and `sourceTransactionId` carrying `delta1aCents`, `delta1bCents`, `adjustmentPeriodStart`/`End`, `reason`, and `actorId` for inclusion in the next open BAS or ATO revision.
