# `Entry.Books` — Audited Architectural & Functional Gap Analysis

<!-- lifecycle-metadata -->
> **Status:** `Implemented`
> **Owner:** entry.books
> **Updated:** 2026-12-15
> **Roadmap Stage:** Layer 0 / Wave 1 (Core Books Hardening)
> **Linked Issues:** #55-#69

> **Context:** `Entry.Books` (`books.db` v4, `books-api 1.2`) serves as the mandatory financial foundation and single system of record for Entry.ERP.
> **Last Audited Against Codebase:** 2026-12-15 (all "Do Soon" gaps implemented and moved to Section 6; remaining rows are strictly "Defer Until Felt" / "Skip for Now").
>
> **Historical note (2026-12-22):** The staged Books operational-retirement process described in this document was superseded by [#159](https://github.com/chrissherlock/entry/issues/159). Its parity endpoint and generic Stage 4 archive/drop CLI are not current retirement authority and have been removed. Current local-data migration and schema retirement must use the module-specific, reviewed migration paths under #159.

---

## 1. Financial-Authority Integration Layer *(Highest Architectural Leverage)*

Because `Entry.Books` is the central financial authority for all isolated Tier 3 modules (`Entry.Lease`, `Entry.Loan`, `Entry.Stock`, `Entry.Pay`), tightening the integration contract prevents hardcoded account assumptions as more modules post events.

| Gap | Current State / Risk | What Needs to Be Built | Triage |
| :--- | :--- | :--- | :---: |
| **Multi-Entity Consolidation** | Catalog Admin isolates multiple ERP systems cleanly, but there is no cross-system rollup. | Intercompany due-to/due-from account linking, elimination rules, and consolidated P&L / Balance Sheet rollups across multiple ERP systems (e.g., trading company + trust + personal books). | **Defer Until Needed** |

---

## 2. Banking & Cash Management Ergonomics *(Extensions to Existing Reconciliation)*

> *Already built:* Bank & Credit Card Reconciliation with CSV/OFX import, auto-clear matching, bank-fee adjustments, completion, and reopen (`src/models/ledger/reconciliation.js`).

| Gap | Current State / Risk | What Needs to Be Built | Triage |
| :--- | :--- | :--- | :---: |
| **Extended Statement Formats & Overlap Fingerprinting** | Supports CSV and OFX; lacks QIF/MT940/CAMT.053 and deterministic row-level overlap deduplication hashes across re-imported date ranges. | Deterministic transaction fingerprinting (hash of account, date, amount, narration, sequence) and optional QIF / MT940 / CAMT.053 parsers. | **Defer Until Felt** |

---

## 3. Tax & Statutory Compliance Extensions *(Australian Business Books)*

> *Already built:* Jurisdiction presets (AU GST/BAS, UK VAT, US Sales Tax), custom basis-point tax codes, inclusive/exclusive taxed transactions, BAS box reporting (`G1`, `G10`, `G11`, `1A`, `1B`, `W1`, `W2`, `NET`), Cash-Basis GST worksheet, immutable SHA-256 lodged BAS snapshots + prior-period adjustments (`src/models/finance/tax.js`, `src/models/finance/bas-snapshots.js`, `public/tax.js`), and one-click tax settlement posting.

*All "Do Soon" Tax & Statutory Compliance gaps are now implemented.*

---

## 4. Reporting, Dimensions & Multi-Currency Extensions

> *Already built:* Classified Balance Sheet, Multi/Single-Step Income Statement, Indirect Cash Flow, Statement of Equity, As-Of Trial Balance, 12-Month Budgets & Budget vs. Actual, Control Account Tie-Out, `departments` + `projects` + `locations` (`src/controllers/dimensions.js`), and Multi-Currency FX Phase 1 (ISO-4217 registry, nanounit FX rates, CSV import, conversion in `src/models/finance/fx.js`).

| Gap | Current State / Risk | What Needs to Be Built | Triage |
| :--- | :--- | :--- | :---: |
| **Project & Location Filtering Across Statements** | `GET /api/v1/dimensions/summary` reports by `project` and `location`, and P&L supports `departmentId`, but Balance Sheet & Income Statement do not yet filter or break out columns by `projectId` / `locationId`. | Extend `projectId` and `locationId` query filters (and optional side-by-side dimensional columns) to Balance Sheet and Income Statement endpoints and UI. | **Defer Until Felt** |
| **Multi-Currency FX Phase 2 (Automated Settlement & Revaluation)** | Phase 1 currency registry/FX engine (`src/models/finance/fx.js`) and `books.db` v4 transaction-currency `journal_lines` (`tx_currency`, `tx_amount_cents`, `fx_rate`, `fx_rate_date`, `fx_rate_source`, `#61`) are implemented; automated realized/unrealized FX postings are deferred. | Automatic **realized FX gain/loss** on AP/AR settlement and period-end **unrealized FX revaluation** runs (`fx.revalue`). | **Skip for Now** *(Unless FX is required)* |
| **Direct-Method Cash Flow & Multi-Scenario Budgets** | Indirect-method Cash Flow and single-scenario 12-month Budgets are implemented. | Optional Direct-Method Cash Flow view and named budget versions (Original Budget vs. Reforecast). | **Defer Until Felt** |

---

## 5. Internal Controls, Operational Hygiene & Scale

| Gap | Current State / Risk | What Needs to Be Built | Triage |
| :--- | :--- | :--- | :---: |
| **Final Removal of Retired Legacy Operational Tables (`books.db` Stage 4)** | **Superseded by #159.** The former Stage 3 parity endpoint and generic Stage 4 drop CLI are removed; do not use the old 2027 sunset or `stage4Ready` model. | Use the current module-specific, reviewed migration and retirement sequence under #159. | **Superseded** |
| **Tamper-Evident Audit Hash Chaining & Accountant Export Pack** | Structured audit logs exist in `books.db` and `erp.db`, and attachments store SHA-256 checksums, but `audit_logs` rows are not hash-chained and there is no one-click auditor ZIP bundle. | Cryptographic `prev_hash` + `row_hash` chaining on `audit_logs`, plus a one-click **Auditor Export Package** (ZIP containing Trial Balance, GL CSV, CoA, Audit Log, and attachments). | **Defer Until Felt** |
| **SQLite Batch-Write Contention** | Adequate for single-user / small-team load, but concurrent heavy batch imports (payroll + lease accruals + bank CSV) could contend on SQLite write locks. | Busy-timeout tuning and serialized write-queue / batch-posting endpoints for `books.db` under high concurrency. | **Defer Until Felt** |

---

## 6. Already Implemented (Verified & Pruned From Gap List)

The following capabilities were previously listed as gaps and are **verified as implemented** in the codebase:

- **Bank Categorization Rules & Auto-Transfer Pairing:** `bank_categorization_rules` table (`src/models/ledger/bank-rules.js`, `/api/v1/reconciliations/rules/*`) with priority-ordered narration matching (`contains`/`starts_with`/`regex`, direction, amount bounds) and `detectInterAccountTransfers()` pairing equal-and-opposite credit card repayments and offset sweeps within ±3 days.
- **Cash-Basis GST Worksheet & Immutable Lodged BAS Snapshots (`#57`):** `src/models/finance/bas-snapshots.js`, `/api/v1/tax/bas-worksheet`, `/api/v1/tax/bas-snapshots`, `/api/v1/tax/bas-snapshots/:id/adjustments`, SQLite `BEFORE UPDATE`/`BEFORE DELETE` immutability triggers, SHA-256 digest verification, and **Operations → Tax / BAS** UI panel (`public/tax.js`).
- **Stage 3 Legacy Operational Parity Inspector (`#64`):** Historical staged-retirement tooling, superseded by #159 and removed on 22 December 2026. It is not a current API or safety gate.
- **Configurable Posting Rules Engine (`books.db` v3, `books-api 1.2`):** `posting_rules` table (`src/models/accounting/posting-rules.js`, `/api/v1/posting-rules/*`, Settings → **Posting Rules** tab) mapping `(moduleKey, eventType, roleScope, taxTreatment)` to Debit/Credit/Tax GL accounts with exact integer-cent tax splits, control-account ownership validation, dry-run preview, and `422 UNMAPPED_EVENT_TYPE` (`nonRetryable: true`).
- **Deterministic `PERIOD_LOCKED`, `SYSTEM_CLOSE` & Outbox Recovery (`#65`, `ADR-0010`):** `assertDateNotLocked` returns `423 PERIOD_LOCKED` (`nonRetryable: true`), `closeFiscalYear` tags `source_channel = 'SYSTEM_CLOSE'`, and `apps/leasing/outbox-dispatcher.js` implements the 7-state outbox lifecycle (worker leases, `dead_letter`, controlled `replayed`, linked `corrected`, and `/api/v1/outbox/recovery`).
- **Cash-Basis GST Allocation & Immutable Lodged BAS Engine (`#57`):** `src/models/finance/cash-gst-engine.js` implements ATO Div 29 cash vs. accrual GST attribution (partial payments, multi-invoice allocations, mixed taxable/GST-free lines, refunds, bad debts) and SHA-256 frozen lodged BAS snapshots + post-lodgement adjustments.
- **Transaction-Currency Aware `journal_lines` (`books.db` v4, `#61`):** Forward-only migration v4 adds `tx_currency`, `tx_amount_cents`, `fx_rate`, `fx_rate_date`, `fx_rate_source`, and `fx_rounding_cents` to `journal_lines`.
- **Legacy Operational Deprecation & Write-Freeze Guard (`#64`):** `src/middleware/legacy-operational-deprecation.js` emits RFC 8594 `Deprecation`/`Sunset`/`X-Canonical-Module` headers and supports `ENTRY_BLOCK_LEGACY_OPERATIONAL_WRITES=1` (`410 LEGACY_OPERATIONAL_WRITE_RETIRED`).
- **`entry.core` Platform Foundation (`core.db` v1, `/api/v1/core/*`):** Shared Book Tenancy & SoD Governance, Scoped Idempotency, Universal Party Master, SHA-256 Evidence Vault, BigInt FX Conversion, Baseline Calibration, and SHA-256 Hash-Chained Audit Trail (`src/models/core/*`, `src/controllers/core.js`).
- **Control Account Enforcement & Subledger Tie-Out (`ADR-0006`):** `books.db` v2 migration, `is_control_account` / `owner_module_key` / `owner_module_guid` / `allow_manual_override`, manual posting/ownership/reversal guards, Admin Duty CoA locks, `books:control_account_override` RBAC, dead-lettered `CONTROL_ACCOUNT_OWNER_MISMATCH`, and `GET /api/v1/reports/control-account-tie-out` (`src/models/ledger/control-accounts.js`).
- **Formal Year-End Close & Soft/Hard Period Locks:** Monthly `open` → `soft_closed` → `closed` fiscal periods with dependency-enforced checklists (`src/models/ledger/periods.js`), `assertDateNotLocked` (`423`, allowing only adjusting/closing entries by authorized roles in `soft_closed`), and automated `closeFiscalYear` sweeping P&L into Retained Earnings (`src/models/ledger/ledger.js`).
- **Auto-Reversing Accruals & Recurring Templates:** Supported via `auto_reverse` / `reverse_date` on `journal_entries` and `src/models/ledger/recurring.js`.
- **Tracking Dimensions (Core Model):** `departments`, `projects`, `locations`, and `external_references` tables & `/api/v1/dimensions/*` endpoints (`src/controllers/dimensions.js`), with `departmentId`, `projectId`, `locationId` on journal lines.
- **Core Financial Statements & Budgeting:** Classified Balance Sheet, Multi/Single-Step Income Statement, Indirect Cash Flow Statement, Statement of Equity, As-Of Trial Balance, comparative periods, and 12-month Budgets & Budget vs. Actual (`src/controllers/reports.js`, `src/controllers/budgets.js`).
- **Maker-Checker 4-Eyes Approvals & Attachment Vault:** Database-enforced `created_by_user_id != approved_by_user_id` approvals (`src/controllers/approvals.js`) and magic-byte validated PNG/JPEG/WebP/GIF/PDF receipt attachments with SHA-256 checksums + offline OCR (`src/controllers/ledger.js`).
- **Multi-Currency & FX (Phase 1):** ISO-4217 currency registry, nanounit exchange rates, CSV import, and deterministic conversion (`src/models/finance/fx.js`, `src/controllers/fx.js`).

---

## 7. Updated Priority Roadmap (True Remaining Gaps Only)

| Priority | Focus Area | Why It Matters |
| :---: | :--- | :--- |
| **1** | **Posting Rules Engine & Period-Lock / Inactive-Account DLQ Recovery** | Eliminates regex/hardcoded GL account assumptions for `Entry.Loan`, `Entry.Stock`, and `Entry.Pay`, and makes outbox rejection recovery rock-solid. |
| **2** | **Bank Categorization Rules & Auto-Transfer Pairing** | Biggest remaining day-to-day time-saver on top of the existing CSV/OFX bank reconciliation engine. |
| **3** | **Cash-Basis GST Tax-Point Tracking & Locked BAS Snapshots** | Closes the last Australian statutory compliance gaps for cash-basis business books. |
| **4** | **Retire Legacy Operational Stubs & Add Project/Location Statement Filters** | Keeps `Entry.Books` laser-focused on financial authority and completes dimensional reporting. |
| **5** | **Tamper-Evident Audit Hash Chaining & Auditor Export Pack** | Elevates audit readiness for external accountants and compliance reviews. |
| **6** | **Multi-Currency FX Phase 2 (Foreign-Currency Lines & Revaluation) & Multi-Entity Consolidation** | Defer until foreign-currency transactions or multi-entity group rollups are actively needed. |
