# ERP.Leasing Remediation Plan (SAP CLM / RE-FX-LA Gap Closure)

<!-- lifecycle-metadata -->
> **Status:** `Implemented`
> **Owner:** entry.lease
> **Updated:** 2026-12-15
> **Roadmap Stage:** Remediation Wave 1 (All Phases 1–6 Complete; Tier 3 CAM/Turnover Rent Explicitly Deferred)

This plan outlines the phased remediation of Entry's `ERP.Leasing` (`Lease`) module to close the functional, statutory, and multi-entity gaps identified against **SAP Contract and Lease Management (CLM / RE-FX-LA)** while preserving Entry's native **AASB 16** and **ITAA 1997** dual-basis architecture.

## 1. Executive Summary & Gap Baseline

Entry's `ERP.Leasing` module already covers foundational lessee accounting (PV lease liability, Right-of-Use asset amortization, short-term/low-value exemptions, basic escalations, and Australian cash-rent tax temporary differences). However, to reach enterprise parity and full statutory AASB 16 compliance, six high- and medium-severity gaps—plus a suite of missing reporting packs and operational tools—must be closed across two delivery tiers:

* **Tier 1 (Core AASB 16 Compliance):** Current vs. Non-Current liability reclassification, full contract modification engine (terminations, extensions, scope reductions), complete initial RoU valuation components, and statutory AASB 16 disclosure schedules.

* **Tier 2 (Enterprise & Multi-Entity Parity):** Automated `Assets` router RoU provisioning/retirement, sublease & lessor accounting, `AASB 121` foreign-currency lease liability remeasurement, and operational/analytical tooling (what-if simulator, batch runners, IBR curve table, and alerting).

* **Tier 3 (Explicitly Deferred):** Commercial real-estate CAM/service-charge settlements and retail turnover rent.

## 2. Governing Invariants & Controls

All remediation work in `ERP.Leasing` must enforce Entry's platform invariants:

1. **Bi-Temporal Immutability:** Modifications, remeasurements, and terminations never overwrite historical amortization schedules; they append versioned schedule slices effective from the modification date (`effective_date` vs. `recorded_at`).

2. **Fixed-Point Precision:** All PV calculations, discount rates, interest accruals, and FX remeasurements use `NUMERIC(28,10)` in storage and fixed-point decimal math in application code.

3. **Dual-Basis Statutory & Tax Posting:** Every lease event simultaneously posts to `AASB` (RoU asset, lease liability, interest, depreciation) and `ITAA_TAX` (deductible cash rent, make-good timing) to keep `DTA`/`DTL` workpapers reconciled.

4. **Access Control & Segregation of Duties:** All new routes must enforce `requireAppAccess('lease')`, derive actor identity exclusively from the authenticated user (`req.user`), and enforce server-side maker-checker approval on contract activation, modifications, and early terminations.

## 3. Tier 1 — Core AASB 16 Compliance (Priority: High)

### 3.1 Current vs. Non-Current Liability Reclassification

* **Gap:** Lease liability is tracked as a single balance-sheet account without automated periodic splitting between Current ($\le 12$ months) and Non-Current ($> 12$ months).

* **Design:**

  * Add a period-end reclassification job (`reclassify_lease_liabilities`) that sums the scheduled principal reduction over the next 12 months from the active amortization schedule as at the reporting date.

  * Post an automated, auto-reversing period-end journal batch:

    * `DR Lease Liability – Non-Current` / `CR Lease Liability – Current` (for the next 12 months' principal portion).

* **Acceptance Criteria:** Balance sheet presentation accurately reflects Current and Non-Current lease liabilities at every month-end and year-end close, with zero net impact on total lease liability.

### 3.2 Full Contract Modification Engine

* **Gap:** Only routine escalation remeasurements are supported; mid-term extensions, early terminations, partial scope reductions, and incremental borrowing rate (IBR) revisions are missing.

* **Design:**

  * Implement a versioned `lease_modification` workflow supporting four modification types:

    1. **Early Termination:** Derecognize remaining RoU asset carrying value and lease liability; post the net difference to `P&L Gain/Loss on Lease Termination`.

    2. **Partial Scope Reduction (e.g., reducing leased floor space by 30%):** Proportionately reduce RoU asset and lease liability (posting the proportionate difference to P&L), then remeasure the remaining liability at the revised IBR with the adjustment booked to RoU asset.

    3. **Term Extension / Renewal / Purchase Option Reassessment:** Remeasure lease liability using the revised IBR and adjust the RoU asset carrying amount prospectively.

    4. **Index / CPI Escalation (Batch):** Support mass CPI index-adjustment runs using the original discount rate (per AASB 16.42(b)).

* **Acceptance Criteria:** Historical posted periods remain untouched; prospective interest and depreciation schedules recalculate deterministically from the modification effective date.

### 3.3 Complete Initial RoU Asset Valuation Formula

* **Gap:** Initial RoU capitalization currently models PV lease liability and make-good provisions, omitting initial direct costs, prepayments, and lease incentives.

* **Design:**

  * Extend `lease_contract` and initial recognition calculation to enforce the complete AASB 16.24 formula:

    $$
    \text{RoU}_{\text{initial}} = \text{PV}(\text{Lease Payments}) + \text{Initial Direct Costs} + \text{Prepayments} - \text{Lease Incentives} + \text{PV}(\text{Restoration / Make-Good})
    $$

  * Add structured condition lines (`INITIAL_DIRECT_COST`, `PREPAID_RENT`, `LEASE_INCENTIVE`, `RESTORATION_PROVISION`) that link directly to `Payables` bills or `Treasury` receipts.

* **Acceptance Criteria:** Initial capitalization journal balances across all five components and feeds the correct depreciable base.

### 3.4 AASB 16 Statutory Disclosure Pack

* **Gap:** Missing standardized statutory disclosure tables required for Australian financial statements.

* **Design:**

  * Build read-only reporting endpoints and warehouse views generating:

    * **Undiscounted Maturity Analysis:** Contractual cash flows bucketed into `< 1 year`, `1–2 years`, `2–5 years`, and `> 5 years`, reconciled to the discounted Balance Sheet lease liability.

    * **RoU Asset & Lease Liability Roll-Forward:** Opening balance, additions, modifications, depreciation/interest, payments, FX translation, terminations, and closing balance by asset class.

    * **Weighted-Average Portfolio Metrics:** Weighted-average remaining lease term and weighted-average incremental borrowing rate (IBR) across active contracts.

    * **Expense & Cash Outflow Summary:** Breakdown of RoU depreciation, lease interest expense, short-term lease expense, low-value lease expense, variable payments, and sublease income.

* **Acceptance Criteria:** Disclosure totals tie out 100% to the `AASB` General Ledger Trial Balance at period-end.

## 4. Tier 2 — Enterprise & Multi-Entity Parity (Priority: Medium)

### 4.1 Automated `Assets` Router Synchronization

* **Gap:** RoU depreciation is calculated inside `ERP.Leasing` without guaranteed lifecycle synchronization with Entry's `Assets` router.

* **Design:**

  * Publish domain events (`lease.activated`, `lease.modified`, `lease.terminated`) consumed by the `Assets` module to automatically create, revalue/adjust, and retire corresponding `ROU_ASSET` master records.

  * Consolidate depreciation runs so `Assets` serves as the single fixed-asset register for both owned PPE and leased RoU assets.

### 4.2 Sublease & Lessor Accounting

* **Gap:** Only Lessee (`LEASE_IN`) contracts are supported.

* **Design:**

  * Add `contract_direction` (`LEASE_IN`, `LEASE_OUT`, `SUBLEASE`) and `parent_lease_id` linking a sublease to its head lease.

  * For **Finance Subleases** (evaluated against the head lease's RoU asset term, per AASB 16.B58): derecognize the proportionate RoU asset, recognize a `Net Investment in Sublease` receivable, post any net difference to P&L, and recognize interest income over the sublease term.

  * For **Operating Subleases / Lease-Out**: retain the underlying/RoU asset and recognize straight-line lease income.

### 4.3 Foreign-Currency Lease Remeasurement (`AASB 121`)

* **Gap:** Foreign-currency leases (e.g., `USD` equipment leases or `SGD` leases in `KPL`) require asymmetric monetary/non-monetary translation.

* **Design:**

  * Maintain the **RoU Asset** (non-monetary) at the historical spot rate on commencement/modification date.

  * Revalue the **Lease Liability** (monetary) at the period-end closing spot rate, posting unrealized FX gains/losses to P&L under `AASB 121` (and tracking `Div 775` FX realization events in `ITAA_TAX` upon cash rent settlement).

## 5. Tier 3 — Explicitly Deferred / Out of Scope

To avoid unnecessary complexity, the following SAP RE-FX commercial real-estate features are **deferred** unless Entry targets commercial landlords or retail-chain tenants:

* **CAM / Service-Charge Cost Settlements:** Non-lease components (outgoings, utilities, cleaning) will continue to be expensed directly via `Payables`.

* **Sales-Based / Turnover Rent:** Variable lease payments linked to retail store revenue are out of scope for corporate industrial/treasury clients.

## 6. Missing Reporting Packs & Operational Tools

Beyond core accounting engine gaps, finance, treasury, and property teams require three dedicated reporting layers and nine interactive operational tools to eliminate spreadsheet workarounds.

### 6.1 Reporting Packs

#### A. Statutory AASB 16 Disclosure Pack
* **Undiscounted Maturity Analysis:** Future contractual cash flows bucketed into `< 1 year`, `1–5 years`, and `> 5 years` with a reconciliation line to the discounted Balance Sheet lease liability.
* **RoU Asset & Lease Liability Roll-Forwards:** Period-movement tables (opening, additions, modifications, interest/depreciation, payments, terminations, FX translation, closing) grouped by underlying asset class (property, equipment, vehicles).
* **Weighted-Average Portfolio Metrics:** Automated weighted-average remaining lease term and weighted-average IBR across the active portfolio.
* **Cash Outflow & Expense Summary:** Consolidated disclosure separating lease interest, RoU depreciation, short-term/low-value expenses, variable payments, and sublease income.

#### B. Reconciliation & Audit Reports
* **Sub-Ledger to GL Reconciliation:** Automated tie-out comparing `ERP.Leasing` balances against GL control accounts (RoU Asset, Accumulated Depreciation, Current/Non-Current Lease Liability, Lease Clearing/AP).
* **Book-to-Tax (`DTA`/`DTL`) Workpaper:** Period-by-period comparison of `AASB 16` accounting expense (interest + depreciation) against `ITAA 1997` deductible cash rent, feeding directly into Entry's `Tax` module.
* **Timestamped Modification & Event Audit Trail:** Immutable log recording who altered a lease term, rate, or CPI index, when it changed, and the before/after journal impact for external auditors.

#### C. Management & Portfolio Analytics
* **Critical-Date & Expiry Pipeline:** Forward-looking pipeline of upcoming lease expiries, renewal-option windows, break-clause notice cutoffs, and rent-review dates over the next 3, 6, 12, and 24 months.
* **Unified Leased vs. Owned Asset View:** Cross-module movement report combining RoU leased assets with owned and chattel-mortgaged assets from Entry's `Assets` and `Loan` modules.

### 6.2 Operational & Analytical Tools

| Tool | Functional Scope | Business & Control Value |
| :--- | :--- | :--- |
| **What-If Scenario Simulator** | Models Balance Sheet, P&L (EBITDA vs. interest/depreciation), and debt-covenant impact of a proposed lease, renewal, or termination before saving | Enables CFO/Treasury to test syndicated loan covenant headroom prior to signing new property or equipment leases |
| **Mass CPI / Index Remeasurement Utility** | Applies a newly published CPI or market-index rate across all linked contracts in a single batch run with preview journals | Eliminates manual contract-by-contract remeasurement on quarterly or annual review dates |
| **Batch Period-End Runner** | Executes monthly interest/depreciation postings and Current/Non-Current reclassifications across entities with a dry-run preview | Replaces per-lease posting and supports maker-checker review before GL commit |
| **Reference Discount-Rate (IBR) Table** | Maintains a centralized, date-effective curve of Incremental Borrowing Rates by legal entity, currency, and tenor | Prevents inconsistent free-text discount rates and provides audit evidence for rate selection |
| **Lease Classification & Exemption Wizard** | Guided intake check evaluating short-term ($\le 12$ months), low-value, embedded-lease, and purchase-option criteria | Enforces consistent `AASB 16` classification and blocks vehicles or long-term equipment from invalid exemptions |
| **Invoice vs. Contract Verification Tool** | Compares incoming landlord/lessor bills in `Payables` against scheduled lease conditions to flag overbilling or unapproved pass-through charges | Catches rent-escalation errors and separates non-lease outgoings/maintenance from base rent before payment |
| **Critical-Date Alerting Engine** | Triggers automated notifications ahead of option-exercise deadlines, break-clause cutoffs, rent reviews, and make-good dates | Prevents accidental auto-renewals or missed notice windows on high-value contracts |
| **Bulk Contract Migration / Import Tool** | Validated CSV/Excel uploader for onboarding legacy lease portfolios and transition balances in bulk | Accelerates ERP onboarding and aligns with `packages/seed-kestrel` fixture loading |
| **Contract Document Vault** | Attaches signed lease PDFs, variation deeds, CPI notices, and make-good estimates directly to lease records and modification events | Keeps source evidence linked to accounting schedules for single-click audit verification |

## 7. High-Level Schema & API Additions

### Proposed OLTP Schema Additions (`leasing` schema)

* `leasing.lease_condition`: Stores `BASE_RENT`, `INITIAL_DIRECT_COST`, `PREPAID_RENT`, `LEASE_INCENTIVE`, `RESTORATION_PROVISION`, and `CPI_INDEX` terms.

* `leasing.lease_modification`: Append-only modification header (`modification_type`, `effective_date`, `revised_ibr`, `scope_reduction_pct`, `approved_by`, `approved_at`).

* `leasing.lease_schedule_version`: Versioned monthly amortization rows (`version_no`, `period_end`, `opening_liability`, `interest_expense`, `cash_payment`, `principal_reduction`, `closing_liability`, `rou_depreciation`, `closing_rou`).

* `leasing.sublease_link`: Maps `sublease_id` to `head_lease_id`, `sublease_classification` (`FINANCE` / `OPERATING`), and `proportion_pct`.

* `leasing.ibr_rate_curve`: Date-effective Incremental Borrowing Rate lookup table keyed by `legal_entity_id`, `currency`, `tenor_months`, and `effective_from`.

* `leasing.lease_alert_rule` & `leasing.lease_document`: Stores critical-date reminder rules and immutable document-vault metadata linked to contracts and modifications.

### Proposed API Endpoints (Protected by `requireAppAccess('lease')`)

* `POST /api/lease/contracts/:id/modifications` — Draft a modification (Maker).

* `POST /api/lease/contracts/:id/modifications/:modId/approve` — Approve and post modification journals (Checker; `approver !== preparer`).

* `POST /api/lease/simulator/what-if` — Run stateless Balance Sheet, P&L, and covenant-impact simulation.

* `POST /api/lease/batch/cpi-remeasure` — Preview and execute mass CPI/index remeasurement across linked contracts.

* `POST /api/lease/period-end/run-batch` — Dry-run or post monthly interest/depreciation and Current/Non-Current liability reclassification.

* `POST /api/lease/period-end/fx-remeasure` — Run `AASB 121` monetary liability FX revaluation.

* `GET /api/lease/disclosures/aasb16?asOfDate=YYYY-MM-DD` — Return maturity analysis, roll-forward schedules, and weighted-average metrics.

* `GET /api/lease/reconciliations/gl-and-tax?asOfDate=YYYY-MM-DD` — Return sub-ledger-to-GL tie-out and `DTA`/`DTL` book-to-tax workpaper.

* `GET /api/lease/alerts/critical-dates?horizonMonths=12` — Return upcoming expiry, renewal, and rent-review pipeline.

## 8. Verification & Kestrel Consolidated Group Test Scenarios

Extend `packages/seed-kestrel` with deterministic golden fixtures exercising every remediated capability:

1. **Newcastle Warehouse Lease (`KGM`):** Add `$25,000` initial direct legal fees and a `$40,000` fit-out lease incentive to the existing 7-year `$38,000/mo` warehouse lease; verify initial RoU formula, Current/Non-Current split at `30 June 2026`, and GL/Tax reconciliation workpapers.

2. **Mid-Term Scope Reduction (`KGM`):** In `FY2026 Q3`, reduce leased annex space by 20% with a revised IBR (`+50 bps`) pulled from `ibr_rate_curve`; verify proportionate P&L gain/loss, prospective schedule recalculation, and audit-trail log.

3. **Intercompany Sublease (`KHL` $\rightarrow$ `KIP`):** Sublease a portion of Sydney office space to `KIP` as a finance sublease; verify head-lease RoU partial derecognition and intercompany elimination on consolidation.

4. **Foreign-Currency Equipment Lease (`KPL`):** Seed a `USD`-denominated specialist test-equipment lease in Singapore (`SGD` functional currency); verify month-end `AASB 121` liability FX revaluation while RoU remains at historical rate.

5. **What-If & Critical-Date Checks:** Run the What-If Simulator on a proposed 5-year equipment lease to verify `KHL` syndicated loan covenant headroom, and verify critical-date alerts fire for upcoming `KGM` CPI reviews.

6. **Security & SoD Negative Tests:** Verify `403 Forbidden` for unauthorized personas (e.g., Liam O'Connor, Marcus Silva) and block self-approval on all modification, termination, and batch-posting endpoints.

## 9. Phased Implementation Roadmap

| Phase | Target Scope | Est. Effort | Exit Gate | 
| ----- | ----- | ----- | ----- | 
| **Phase 1** | Complete Initial RoU Formula + Current/Non-Current Reclassification + Reference IBR Curve | 1.5 weeks | Balanced GL journals & Kestrel FY2026 Balance Sheet tie-out | 
| **Phase 2** | Full Contract Modification Engine (Termination, Scope Reduction, Extension, Mass CPI Batch) | 2.5 weeks | Bi-temporal schedule immutability & SoD maker-checker tests green | 
| **Phase 3** | AASB 16 Disclosure Pack, Sub-Ledger/GL & Book-to-Tax Reconciliations, Audit Trail | 1.5 weeks | 100% reconciliation between disclosure tables, Tax workpapers, and Trial Balance | 
| **Phase 4** | `Assets` Router Auto-Sync + `AASB 121` FX Remeasurement + Batch Period-End Runner | 2 weeks | Automated RoU asset lifecycle sync & `KPL` USD lease FX proof | 
| **Phase 5** | Sublease & Lessor Accounting (`FINANCE` / `OPERATING`) | 2 weeks | Intercompany sublease & consolidation elimination passing | 
| **Phase 6** | Operational & Analytical Tooling (What-If Simulator, Exemption Wizard, Invoice Verification, Critical-Date Alerts, Bulk Import, Document Vault) | 2 weeks | End-to-end Kestrel operational & audit workflows verified | 