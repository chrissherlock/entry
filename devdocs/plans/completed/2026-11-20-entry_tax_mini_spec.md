# `entry.tax` Mini Specification (v0.1 — Redraw Deductibility & Core Tax Engine)

<!-- lifecycle-metadata -->
> **Status:** `Implemented`
> **Owner:** entry.tax
> **Updated:** 2026-12-14
> **Roadmap Stage:** Wave 3 / Layer 3 (Statutory Tax & Redraw Deductibility — Implemented in `apps/tax/*`)
> **Linked Issues:** #68, #69

## 1. Purpose & Architectural Boundaries

`entry.tax` classifies, aggregates, and packages tax-relevant financial facts across `erp.books` and operational subledgers (`entry.loan`, `entry.lease`, `entry.payables`, `entry.receivables`, `entry.assets`, `entry.investments`) into audit-ready workpapers and accountant review packs.

### Non-Negotiable Boundaries
* **`erp.books` remains the sole authoritative General Ledger:** `entry.tax` never mutates ledger journals or bypasses control-account locks.
* **Subledgers own domain calculations:** `entry.loan` owns daily micro-cent interest and purpose-lot principal balances; `entry.lease` owns ROU/lease schedules and novated packaging splits; `entry.treasury` owns settled/cleared cash balances. `entry.tax` consumes read projections and event summaries from those modules.
* **`entry.core` owns cross-cutting primitives:** Uses `book_id`, governance profile (`MULTI_USER_SOD`, `SOLE_TRADER`, `PERSONAL_BOOK`), `party_id`, `evidence_doc_id`, baseline confidence (`VERIFIED`, `ESTIMATED`, `NEEDS_RESEARCH`), and `X-Request-Id` / `Idempotency-Key` conventions.
* **Exact integer money:** All monetary amounts are stored in integer cents (`*_cents`); tax rates/ratios use integer basis points (`*_bps`, `100 bps = 1.00%`).

---

## 2. Primary Focus: Loan Interest Deductibility & Redraw Tainting

Under purpose-based interest deductibility rules (such as ATO rules on redraw facilities), withdrawing redrawn funds from a loan is treated as a **new borrowing** whose deductibility depends on the **use of the redrawn funds**, not the property securing the loan. Mixing private spending into a facility creates a mixed-purpose ("contaminated") debt balance requiring ongoing apportionment.

### Deductibility Classifications
* `DEDUCTIBLE_INCOME`: Used to produce assessable business or investment income (e.g., rental property, business working capital).
* `NON_DEDUCTIBLE_PRIVATE`: Used for private/domestic purposes (e.g., home renovation, personal vehicle, family living expenses).
* `APPORTIONED_MIXED`: Dual-use or mixed-purpose balance governed by an explicit deterministic apportionment rule (`apportionment_ratio_bps`).
* `UNCLASSIFIED_NEEDS_RESEARCH`: Redraw or balance movement whose purpose is not yet verified; excluded from automatic "100% deductible" claims until resolved.

### Handling Redraws, Reversals & Offset Accounts
1. **Redraw (`REDRAW`):** Treated as a new borrowing leg from `entry.loan`. If `purpose_tag` is `PRIVATE_NON_DEDUCTIBLE` (or `UNCLASSIFIED_NEEDS_RESEARCH`), the deductible share of that facility drops accordingly.
2. **Bank Error / Erroneous Transfer Reversal:** A mistaken transfer later reversed by the bank should be linked to its `error_event_id` / `reversal_event_id` pair in `entry.loan` so temporary bank errors do not permanently taint long-term deductibility lots once resolved.
3. **Offset Account vs. Redraw:** Cash movements in a linked offset account (`entry.treasury`) change daily net interest-bearing principal (`loan_principal - cleared_offset`) without creating a new loan borrowing or adding a private redraw lot.

---

## 3. Core Tax Domains & Data Model

### A. `tax_codes` & `tax_periods`
* `tax_code_id` (PK), `book_id`, `code` (e.g., `GST_10`, `GST_FREE`, `INPUT_TAXED`, `EXPORT`, `NO_TAX`), `tax_type` (`GST`, `VAT`, `SALES_TAX`, `INCOME_DEDUCTION`, `FBT`, `CGT`), `rate_bps` (INT), `reporting_basis` (`ACCRUAL`, `CASH`).
* `tax_period_id` (PK), `book_id`, `period_type` (`MONTHLY`, `QUARTERLY`, `ANNUAL`, `FBT_YEAR`), `start_date`, `end_date`, `status` (`OPEN`, `REVIEW`, `LODGED`, `LOCKED`).

### B. `loan_interest_tax_summaries` (Consumed From `entry.loan`)
* `summary_id` (PK), `book_id`, `facility_id`, `tax_period_id` (FK)
* `total_accrued_interest_cents` (BIGINT)
* `deductible_interest_cents` (BIGINT)
* `non_deductible_interest_cents` (BIGINT)
* `unclassified_interest_cents` (BIGINT)
* `active_deductible_ratio_bps` (INT — end-of-period or weighted ratio)
* `redraw_events_count` (INT), `unverified_redraw_cents` (BIGINT)
* `source_snapshot_hash` (TEXT — checksum over `entry.loan` lot/accrual rows for auditability)

### C. `cgt_parcels` & `cgt_disposals` (Coordinated With `entry.investments` & `entry.assets`)
* `parcel_id` (PK), `book_id`, `asset_ref_type` (`INVESTMENT_HOLDING`, `FIXED_ASSET`), `asset_ref_id`, `acquired_date` (DATE), `cost_base_cents` (BIGINT), `incidental_costs_cents` (BIGINT), `remaining_units_scaled` (BIGINT), `evidence_doc_id` (FK).
* `disposal_id` (PK), `parcel_id` (FK), `disposed_date` (DATE), `proceeds_cents` (BIGINT), `allocated_cost_base_cents` (BIGINT), `capital_gain_loss_cents` (BIGINT), `held_over_12_months` (BOOLEAN).

### D. `fbt_packaging_records` (Coordinated With `entry.lease` & `entry.payroll`)
* `fbt_record_id` (PK), `book_id`, `fbt_year` (TEXT, e.g., `2026-2027`), `employee_party_id` (FK), `lease_contract_id` (nullable), `packaging_mode` (`NOVATED_PACKAGING`, `EXEMPT_EV`, `STANDARD_BENEFIT`), `gross_taxable_value_cents` (BIGINT), `pre_tax_sacrifice_cents` (BIGINT), `post_tax_ecm_cents` (BIGINT), `net_fbt_exposure_cents` (BIGINT), `rfba_cents` (BIGINT).

---

## 4. API & Integration Contracts

* **`POST /api/v1/tax/loan-interest-summaries/ingest`** (Idempotent via `Idempotency-Key` + `X-Request-Id`):
  * Receives period interest roll-ups from `entry.loan` broken down by purpose lot (`DEDUCTIBLE_INCOME`, `NON_DEDUCTIBLE_PRIVATE`, `APPORTIONED_MIXED`, `UNCLASSIFIED_NEEDS_RESEARCH`), rejecting updates if the target `tax_period` is `LOCKED` (requiring a period-adjustment workflow instead).
* **`GET /api/v1/tax/periods/{period_id}/workpaper`**:
  * Returns indirect tax (GST/BAS/IAS) totals, loan interest deductibility splits, FBT/RFBA summaries, CGT parcel roll-forwards, and any `UNCLASSIFIED_NEEDS_RESEARCH` warnings blocking clean sign-off.
* **`POST /api/v1/tax/periods/{period_id}/review-pack`**:
  * Bundles period schedules, GL reconciliation references, and `entry.core` Evidence Vault document links into an immutable accountant review artifact.

---

## 5. Minimum Verification Checklist

1. **Redraw Tainting & Apportionment:** A `$400,000` investment loan with a `$50,000` private redraw calculates a reduced deductible interest share and flags any untagged redraw as `UNCLASSIFIED_NEEDS_RESEARCH`.
2. **Reversed Erroneous Transfer:** A mistaken transfer later reversed by the bank (linked via `entry.loan` transfer-correction metadata) does not permanently pollute long-term purpose lots once resolved.
3. **Period Lock Enforcement:** Attempting to overwrite a `LOCKED` tax period's summary without an explicit adjustment/reversal record fails cleanly.
4. **End-to-End Traceability:** Every figure in a `review-pack` traces back to `book_id`, `X-Request-Id`, subledger IDs, and `evidence_doc_id`.
