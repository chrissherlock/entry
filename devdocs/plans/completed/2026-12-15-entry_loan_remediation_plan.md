# Entry.Loan Remediation Plan (SAP TRM / FS-CML & Oracle ERP Gap Closure)

<!-- lifecycle-metadata -->
> **Status:** `Implemented`
> **Owner:** entry.loan
> **Updated:** 2026-12-15
> **Roadmap Stage:** Remediation Wave 1 (All Phases 1–6 Complete; Tier 3 Retail Origination/Collections Explicitly Deferred)

This plan outlines the phased remediation of Entry's `Entry.Loan` (`Loan`) module to close the functional, statutory, and treasury-risk gaps identified against **SAP S/4HANA Treasury & Risk Management (TRM) / Loans Management (FS-CML)** and **Oracle ERP (Oracle Loans / Fusion Cloud)** while preserving Entry's native **AASB 9 / AASB 101 / AASB 7** and **ITAA 1997** dual-basis architecture.

## 1. Executive Summary & Gap Baseline

Entry's `Entry.Loan` module already covers foundational corporate debt accounting (single-tranche term loans, floating-rate resets, `AASB 9` Effective Interest Rate (`EIR`) amortization of upfront establishment fees, and `ITAA 1997` 5-year borrowing-cost tax deductions). However, to reach enterprise corporate-treasury parity and full Australian statutory compliance, key structural gaps—plus missing reporting packs and operational tools—must be closed across two delivery tiers:

* **Tier 1 (Core Corporate Debt & AASB Compliance):** Current vs. Non-Current debt reclassification (`AASB 101`), master facility and multi-tranche revolving drawdown management (including undrawn commitment fees and syndicate splits), early repayment / refinancing (`AASB 9` 10% modification test), and statutory `AASB 7` / `AASB 107` disclosure packs.
* **Tier 2 (Treasury, Risk & Multi-Entity Parity):** Automated covenant monitoring and compliance certificates, formal Loan-to-Hedge linkage with `Entry.Investments` swaps, collateral / PPSR security and guarantee registers, and `AASB 121` foreign-currency debt revaluation.
* **Tier 3 (Explicitly Deferred):** External commercial lending origination, borrower credit scoring, and arrears/dunning collections workflows (SAP FS-CML / Oracle Advanced Collections).

## 2. Governing Invariants & Controls

All remediation work in `Entry.Loan` must enforce Entry's platform invariants:

1. **Bi-Temporal Immutability:** Rate resets, partial prepayments, drawdowns, and refinancing modifications never overwrite historical amortization schedules; they append versioned schedule slices effective from the event date (`effective_date` vs. `recorded_at`).
2. **Fixed-Point Precision:** All `EIR` calculations, day-count interest accruals (`ACT/365`, `ACT/360`, `30/360`), commitment fees, and FX revaluations use `NUMERIC(28,10)` in storage and fixed-point decimal math in application code.
3. **Dual-Basis Statutory & Tax Posting:** Every debt event simultaneously posts to `AASB` (amortized cost via `EIR`, interest expense, modification gain/loss) and `ITAA_TAX` (`s 25-25` 5-year borrowing-cost deductions, `Div 230 TOFA` accruals, `Div 775` FX realization events) to keep `DTA`/`DTL` workpapers reconciled.
4. **Access Control & Segregation of Duties:** All new routes must enforce `requireAppAccess('loan')`, derive actor identity exclusively from the authenticated user (`req.user`), and enforce server-side maker-checker approval on facility creation, drawdown requests, rate resets, early payoffs, and refinancing modifications.

## 3. Tier 1 — Core Corporate Debt & AASB Compliance (Priority: High)

### 3.1 Current vs. Non-Current Debt Reclassification (`AASB 101`)

* **Gap:** Borrowings are tracked without automated period-end splitting between Current ($\le 12$ months) and Non-Current ($> 12$ months) Balance Sheet lines.
* **Design:**
  * Add a period-end reclassification job (`reclassify_loan_liabilities`) that sums scheduled principal repayments due within the next 12 months (net of proportionate unamortized borrowing costs, where applicable) across all active tranches as at the reporting date.
  * Automatically reclassify the entire facility to **Current** if an unresolved covenant breach exists at reporting date without a pre-balance-date lender waiver (per `AASB 101.74`).
  * Post an automated, auto-reversing period-end journal batch:
    * `DR Borrowings – Non-Current` / `CR Borrowings – Current`.
* **Acceptance Criteria:** Statutory Balance Sheet accurately presents Current and Non-Current borrowings at every month-end and year-end close, with zero net impact on total carrying value.

### 3.2 Master Facility & Multi-Tranche Drawdown Engine

* **Gap:** Only single-tranche term loans are modeled; revolving credit facilities, undrawn commitment fees, and syndicated lender shares are missing.
* **Design:**
  * Separate the master **Facility Agreement** (`loan_facility`: total commitment limit, facility type `TERM` / `REVOLVING` / `WORKING_CAPITAL` / `CHATTEL_MORTGAGE`, expiry date, undrawn commitment fee bps, syndicate lender allocations) from individual **Drawdown Tranches** (`loan_tranche`).
  * Track real-time `available_limit = total_commitment - sum(active_tranche_principal)` and accrue daily **undrawn commitment fees** (typically 35%–45% of margin) on the unutilized balance.
  * Support multi-lender syndicate splits so interest, principal, and fee payments generate per-lender settlement advices (or single agent-bank wire instructions) in `Treasury`.
* **Acceptance Criteria:** Drawing, repaying, and redrawing on a revolving facility dynamically updates available headroom and daily commitment-fee accruals without manual intervention.

### 3.3 Early Repayment, Refinancing & `AASB 9` Modification Engine

* **Gap:** Mid-term partial/full early payoffs, break costs, loan extensions, and `AASB 9` debt-modification accounting are missing.
* **Design:**
  * Implement a versioned `loan_modification` workflow supporting:
    1. **Partial / Full Early Repayment:** Calculates accrued interest to settlement date, records lender break costs, writes off proportionate unamortized establishment fees to P&L, and recalculates the remaining schedule.
    2. **Debt Modification / Refinancing (`AASB 9.3.3.2` 10% Test):** Automatically computes the discounted present value of modified cash flows (including fees paid/received) using the **original `EIR`**:
       $$
       \Delta_{\text{PV}} = \frac{\left|\text{PV}_{\text{new}}(\text{EIR}_{\text{orig}}) - \text{Carrying Value}_{\text{old}}\right|}{\text{Carrying Value}_{\text{old}}}
       $$
       * If $\Delta_{\text{PV}} \ge 10\%$ (substantial modification): derecognize the old liability, recognize the new liability at fair value, and post extinguishment gain/loss to P&L.
       * If $\Delta_{\text{PV}} < 10\%$ (non-substantial modification): retain the original `EIR`, adjust the carrying amount to $\text{PV}_{\text{new}}$, and recognize the immediate modification gain/loss in P&L.
* **Acceptance Criteria:** Historical posted periods remain immutable; both extinguishment and non-substantial modification journals tie out deterministically.

### 3.4 Statutory Disclosure Pack (`AASB 7` & `AASB 107`)

* **Gap:** Missing standardized statutory debt disclosure tables required for Australian financial statements.
* **Design:**
  * Build read-only reporting endpoints and warehouse views generating:
    * **Undiscounted Debt Maturity Analysis (`AASB 7`):** Contractual principal and future floating/fixed interest cash flows bucketed into `< 1 year`, `1–2 years`, `2–5 years`, and `> 5 years`, reconciled to Balance Sheet carrying value.
    * **Financing Cash-Flow Roll-Forward (`AASB 107.44A`):** Reconciliation of opening-to-closing liabilities from financing activities separating cash changes (drawdowns, repayments) from non-cash changes (`EIR` amortization, FX translation, new leases, acquisitions).
    * **Net Debt Summary:** Consolidated view combining `Entry.Loan` borrowings, `ERP.Leasing` lease liabilities, less unrestricted `Treasury` cash and cash equivalents.
* **Acceptance Criteria:** Disclosure totals reconcile 100% to the `AASB` General Ledger Trial Balance and Cash Flow Statement.

## 4. Tier 2 — Treasury, Risk & Multi-Entity Parity (Priority: Medium)

### 4.1 Automated Covenant Monitoring & Compliance Engine

* **Gap:** Covenant tracking is manual; automated ratio computation, headroom alerts, and compliance-certificate generation are missing.
* **Design:**
  * Define structured covenant rules per facility (`LEVERAGE_RATIO = Net Debt / EBITDA`, `INTEREST_COVERAGE = EBITDA / Net Interest`, `GEARING_RATIO`, `MIN_LIQUIDITY`) pulling live actuals from Entry's GL/BI layer.
  * Compute period-end actuals, covenant headroom (bps / dollar buffer), and trigger automated warnings when headroom drops within 15% of breach threshold.
  * Generate auditable quarterly **Covenant Compliance Certificates** for executive sign-off.

### 4.2 Loan-to-Hedge Linkage (`Entry.Investments` Integration)

* **Gap:** Floating-rate debt in `Entry.Loan` and Interest Rate Swaps (`AONIA` IRS) in `Entry.Investments` operate independently without formal hedge designation.
* **Design:**
  * Add a `loan_hedge_link` mapping table linking specific floating-rate tranches to derivative instruments in `Entry.Investments` with designated hedge ratios (`%`).
  * Compute combined **all-in effective hedged interest rate** (floating loan margin + fixed swap leg) and feed `AASB 9` cash-flow hedge effectiveness testing (`OCI` reserve vs. P&L ineffectiveness).

### 4.3 Collateral, PPSR Security & Guarantee Register

* **Gap:** Chattel mortgages and cross-entity guarantees lack a structured security register linked to underlying assets.
* **Design:**
  * Add `loan_collateral_link` linking facilities/tranches to specific `Entry.Assets` records (e.g., `KIP` heavy fleet/equipment), recording PPSR registration numbers, expiry dates, and LTV ratios.
  * Track intercompany parent/subsidiary deeds of cross-guarantee (`KHL` guaranteeing `KIP` / `KGM` facilities) for statutory note disclosures.

### 4.4 Foreign-Currency Debt Revaluation (`AASB 121`)

* **Gap:** Foreign-denominated borrowings and accrued interest require automated period-end monetary FX revaluation.
* **Design:**
  * Revalue foreign-currency loan principal and accrued interest at period-end closing spot rates, posting unrealized FX gains/losses to P&L under `AASB 121` (or `OCI` where designated as a net-investment hedge) and tracking `Div 775` FX realization events in `ITAA_TAX` upon principal/interest repayment.

## 5. Tier 3 — Explicitly Deferred / Out of Scope

To avoid unnecessary complexity, the following commercial-lender capabilities from SAP FS-CML and Oracle Loans / Advanced Collections are **deferred** unless Entry targets non-bank lenders or finance companies:

* **External Loan Origination & Credit Scoring:** Retail/commercial borrower application pipelines, credit-bureau integrations, and underwriting decision engines.
* **Arrears, Dunning & Collections:** Delinquency staging, automated dunning notices, promise-to-pay workflows, hardship restructures, and retail `IFRS 9` ECL staging on external loan books.

## 6. Missing Reporting Packs & Operational Tools

Beyond core accounting engine gaps, treasury and finance teams require three reporting layers and eight interactive operational tools to manage corporate debt without spreadsheets.

### 6.1 Reporting Packs

#### A. Statutory `AASB 7` & `AASB 107` Disclosure Pack
* **Undiscounted Maturity Analysis:** Principal and projected interest outflows bucketed into `< 1 year`, `1–2 years`, `2–5 years`, and `> 5 years`, reconciled to carrying value.
* **Financing Liabilities Roll-Forward (`AASB 107.44A`):** Cash vs. non-cash movement bridge for all borrowings.
* **Facility Utilization & Undrawn Headroom Schedule:** Total committed limits, drawn principal, bank guarantees/LCs utilized, and undrawn available liquidity by lender and expiry date.

#### B. Reconciliation & Audit Reports
* **Sub-Ledger to GL Reconciliation:** Automated tie-out comparing `Entry.Loan` carrying balances, unamortized borrowing costs, accrued interest, and Current/Non-Current splits against GL control accounts.
* **Book-to-Tax (`DTA`/`DTL`) Borrowing-Cost Workpaper:** Compares `AASB 9` `EIR` fee amortization against `ITAA 1997 s 25-25` 5-year straight-line tax deductions, feeding directly into Entry's `Tax` module.
* **Intercompany Loan Elimination Report:** Matches principal, accrued interest, and interest income/expense between lender (`KHL`) and borrower (`KGM`) entities for zero-variance consolidation.

#### C. Management & Treasury Analytics
* **Debt Maturity & Refinancing Wall:** Visualizes upcoming facility expiries and balloon repayments over 1–5+ years to prevent refinancing cliffs.
* **Fixed vs. Floating Rate Exposure:** Breaks down gross debt into fixed, floating-unhedged, and floating-hedged (via `Entry.Investments` IRS), with `+50 bps` / `+100 bps` annual interest sensitivity.

### 6.2 Operational & Analytical Tools

| Tool | Functional Scope | Business & Control Value |
| :--- | :--- | :--- |
| **Refinancing & Prepayment Simulator** | Models early payoff break costs, `AASB 9` 10% modification test outcomes, and interest savings before executing a refinance | Enables CFO/Treasury to evaluate refinancing terms and P&L extinguishment impact prior to signing |
| **Floating-Rate Reset Batch Runner** | Pulls published `BBSW` / `AONIA` / `SOFR` benchmark rates on reset dates, recalculates next-period interest, and previews journals | Eliminates manual quarterly rate-reset calculations and prevents accrual errors |
| **Period-End Batch Runner** | Executes monthly interest accruals, `EIR` fee amortization, commitment-fee accruals, FX revaluations, and Current/Non-Current splits with dry-run preview | Replaces per-loan posting and enforces maker-checker review before GL commit |
| **Covenant Compliance Certificate Generator** | Populates quarterly lender compliance certificates with live GL ratios, headroom calculations, and executive sign-off workflow | Eliminates spreadsheet covenant packs and provides an immutable audit trail for lenders |
| **Syndicated Lender Split Calculator** | Splits drawdowns, repayments, interest, and commitment fees across syndicate banks by commitment percentage | Automates multi-lender settlement advices and agent-bank wire instructions in `Treasury` |
| **Benchmark Rate Curve Table** | Maintains date-effective `BBSW`, `AONIA`, and `SOFR` reference rates (shared with `Entry.Investments` / `ERP.Leasing`) | Guarantees consistent, auditable benchmark rates across loans, swaps, and valuations |
| **Critical-Date Alerting Engine** | Triggers automated reminders ahead of rate-reset dates, covenant reporting deadlines, facility expiries, and PPSR renewals | Prevents missed covenant filings, lapsed security registrations, or unexpected maturity walls |
| **Facility Document Vault** | Stores executed facility deeds, syndicate fee letters, lender waivers, and signed compliance certificates on each facility/modification | Keeps source legal evidence attached to accounting schedules for single-click audit verification |

## 7. High-Level Schema & API Additions

### Proposed OLTP Schema Additions (`loan` schema)

* `loan.loan_facility`: Master facility header (`facility_code`, `legal_entity_id`, `facility_type`, `currency`, `total_commitment`, `undrawn_fee_bps`, `maturity_date`, `agent_bank_party_id`).
* `loan.loan_syndicate_member`: Syndicate lender allocations (`facility_id`, `lender_party_id`, `commitment_amount`, `share_pct`).
* `loan.loan_tranche`: Individual drawdowns (`tranche_id`, `facility_id`, `drawdown_date`, `maturity_date`, `principal_amount`, `rate_type`, `benchmark_code`, `margin_bps`, `day_count_convention`, `eir_rate`, `unamortized_fee_balance`).
* `loan.loan_modification`: Append-only modification/prepayment header (`modification_type`, `effective_date`, `break_cost`, `pv_delta_pct`, `is_substantial_10pct`, `approved_by`, `approved_at`).
* `loan.loan_schedule_version`: Versioned amortization rows (`version_no`, `period_end`, `opening_principal`, `interest_accrued`, `eir_fee_amort`, `cash_interest`, `cash_principal`, `closing_principal`).
* `loan.loan_covenant_rule` & `loan.loan_covenant_check`: Covenant definitions, thresholds, and historical period-end compliance results.
* `loan.loan_collateral_link` & `loan.loan_hedge_link`: Links to `Entry.Assets` / PPSR registrations and `Entry.Investments` interest-rate swaps.

### Proposed API Endpoints (Protected by `requireAppAccess('loan')`)

* `POST /api/loan/facilities` & `POST /api/loan/facilities/:id/tranches` — Create master facility and draft drawdown tranches (Maker).
* `POST /api/loan/tranches/:id/approve` — Approve and disburse/post drawdown (Checker; `approver !== preparer`).
* `POST /api/loan/tranches/:id/modifications` & `.../approve` — Draft and approve early repayments, extensions, or refinancings (auto-running the `AASB 9` 10% test).
* `POST /api/loan/simulator/refinance` — Run stateless prepayment, break-cost, and 10% modification-test simulation.
* `POST /api/loan/batch/rate-reset` — Preview and execute floating-rate (`BBSW`/`AONIA`) benchmark resets across active tranches.
* `POST /api/loan/period-end/run-batch` — Dry-run or post monthly interest/EIR/commitment-fee accruals, FX revaluations, and Current/Non-Current reclassifications.
* `GET /api/loan/covenants/status?asOfDate=YYYY-MM-DD` — Return live covenant ratios, headroom, and compliance-certificate payload.
* `GET /api/loan/disclosures/aasb7-107?asOfDate=YYYY-MM-DD` — Return maturity analysis, financing roll-forward, and Net Debt summary.

## 8. Verification & Kestrel Consolidated Group Test Scenarios

Extend `packages/seed-kestrel` with deterministic golden fixtures exercising every remediated capability:

1. **Syndicated Multi-Tranche Facility (`KHL`):** Convert `KHL`'s `$15M` facility into a `$20M` syndicated facility (2 banks: 60% / 40% split) with `$15M` drawn term tranche (`BBSW + 215 bps`, `$180k` upfront fee) and a `$5M` revolving tranche (`$2M` drawn, `$3M` undrawn accruing `85 bps` commitment fee). Verify `EIR`, commitment-fee accruals, and Current/Non-Current split at `30 June 2026`.
2. **Early Partial Repayment & `AASB 9` 10% Test (`KIP`):** Execute a `$400,000` partial early payoff with `$4,500` break fee on `KIP`'s `$2M` green equipment chattel mortgage; verify proportionate fee write-off, PPSR collateral link to `Entry.Assets`, and audit trail.
3. **Loan-to-Hedge Linkage (`KHL`):** Link `KHL`'s `$15M` floating term tranche to its `AONIA` Interest Rate Swap in `Entry.Investments`; verify all-in hedged rate reporting and `+100 bps` sensitivity shock.
4. **Covenant Monitoring & Alerting (`KHL`):** Seed `Leverage <= 3.0x` and `Interest Coverage >= 4.0x` covenants on the syndicated facility; verify `FY2026` compliance certificate generation and headroom calculation (integrating with `ERP.Leasing`'s What-If simulator).
5. **Intercompany Loan Elimination (`KHL` $\rightarrow$ `KGM`):** Verify the `$3.5M` intercompany loan principal and interest eliminate cleanly on group consolidation with zero variance.
6. **Security & SoD Negative Tests:** Verify `403 Forbidden` for unauthorized personas (e.g., Liam O'Connor, Hannah Abbott, Marcus Silva) and block self-approval on all drawdown, rate-reset, and modification endpoints.

## 9. Phased Implementation Roadmap

| Phase | Target Scope | Est. Effort | Exit Gate |
| :--- | :--- | :--- | :--- |
| **Phase 1** | Master Facility / Multi-Tranche Schema + Undrawn Commitment Fees + Current/Non-Current Reclassification | 2 weeks | Balanced GL journals & Kestrel FY2026 Balance Sheet tie-out |
| **Phase 2** | Early Repayment, Refinancing & `AASB 9` 10% Modification Engine + Syndicate Splits | 2 weeks | Bi-temporal schedule immutability & SoD maker-checker tests green |
| **Phase 3** | `AASB 7` / `AASB 107` Disclosure Pack, Sub-Ledger/GL & Book-to-Tax (`s 25-25`) Reconciliations | 1.5 weeks | 100% reconciliation between disclosure tables, Tax workpapers, and Trial Balance |
| **Phase 4** | Automated Covenant Engine, Compliance Certificates & `Entry.Investments` Loan-to-Hedge Linkage | 2 weeks | Live Kestrel covenant headroom & all-in hedged rate verified |
| **Phase 5** | Collateral / PPSR Security Register (`Entry.Assets` sync) + `AASB 121` FX Debt Revaluation | 1.5 weeks | Chattel mortgage collateral links & FX debt revaluation proof passing |
| **Phase 6** | Operational Tooling (Refinancing Simulator, Floating-Rate Reset Batch, Period-End Runner, Alerts, Document Vault) | 2 weeks | End-to-end Kestrel treasury & audit workflows verified |