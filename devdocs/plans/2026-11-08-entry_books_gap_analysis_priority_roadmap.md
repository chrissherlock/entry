# `Entry.Books` — Audited Architectural & Functional Gap Analysis

> **Context:** `Entry.Books` (`books.db` v2, `books-api 1.1`) serves as the mandatory financial foundation and single system of record for Entry.ERP.
> **Last Audited Against Codebase:** 2026-12-08 (pruned to reflect only **true remaining gaps**; already-implemented capabilities are summarized in Section 6 for reference).

---

## 1. Financial-Authority Integration Layer *(Highest Architectural Leverage)*

Because `Entry.Books` is the central financial authority for all isolated Tier 3 modules (`Entry.Lease`, `Entry.Loan`, `Entry.Stock`, `Entry.Pay`), tightening the integration contract prevents hardcoded account assumptions as more modules post events.

| Gap | Current State / Risk | What Needs to Be Built | Triage |
| :--- | :--- | :--- | :---: |
| **Configurable Posting Rules Engine (`Event Intent → Journal`)** | `src/models/accounting/ledger-events.js` resolves target accounts via explicit payload account IDs or regex name fallbacks. | Per-ERP **Posting Rules & Account-Mapping Registry** mapping `(module_key, event_type, tax_treatment)` to explicit GL accounts so satellite modules never hardcode CoA IDs or rely on regex matching. | **Do Next** |
| **Deterministic Period-Lock / Inactive-Account Rejection & DLQ Recovery** | `CONTROL_ACCOUNT_OWNER_MISMATCH` returns a machine code and dead-letters cleanly, but `assertDateNotLocked` (`423`) and inactive-account rejections lack structured `nonRetryable` codes and a UI recovery queue. | Add deterministic error codes (`PERIOD_LOCKED`, `ACCOUNT_INACTIVE`, `UNMAPPED_EVENT_TYPE`) with `details.nonRetryable`, tag `closeFiscalYear` entries with `source_channel = 'SYSTEM_CLOSE'`, and add a **Dead-Letter Queue (DLQ) & Posting-Date Override** workflow. | **Do Next** |
| **Multi-Entity Consolidation** | Catalog Admin isolates multiple ERP systems cleanly, but there is no cross-system rollup. | Intercompany due-to/due-from account linking, elimination rules, and consolidated P&L / Balance Sheet rollups across multiple ERP systems (e.g., trading company + trust + personal books). | **Defer Until Needed** |

---

## 2. Banking & Cash Management Ergonomics *(Extensions to Existing Reconciliation)*

> *Already built:* Bank & Credit Card Reconciliation with CSV/OFX import, auto-clear matching, bank-fee adjustments, completion, and reopen (`src/models/ledger/reconciliation.js`).

| Gap | Current State / Risk | What Needs to Be Built | Triage |
| :--- | :--- | :--- | :---: |
| **Categorization Rules & Auto-Transfer Pairing** | Imported bank lines must be matched against existing entries or posted manually; inter-account sweeps (credit card repayments, offset sweeps) can be accidentally double-counted. | Rule engine mapping bank narration patterns to default Account, Merchant, Tax Code, and Dimension, plus automatic pairing of inter-account transfers. | **Do Soon** |
| **Extended Statement Formats & Overlap Fingerprinting** | Supports CSV and OFX; lacks QIF/MT940/CAMT.053 and deterministic row-level overlap deduplication hashes across re-imported date ranges. | Deterministic transaction fingerprinting (hash of account, date, amount, narration, sequence) and optional QIF / MT940 / CAMT.053 parsers. | **Defer Until Felt** |

---

## 3. Tax & Statutory Compliance Extensions *(Australian Business Books)*

> *Already built:* Jurisdiction presets (AU GST/BAS, UK VAT, US Sales Tax), custom basis-point tax codes, inclusive/exclusive taxed transactions, BAS box reporting (`G1`, `G10`, `G11`, `1A`, `1B`, `W1`, `W2`, `NET`), and one-click tax settlement posting (`src/models/finance/tax.js`).

| Gap | Current State / Risk | What Needs to Be Built | Triage |
| :--- | :--- | :--- | :---: |
| **True Cash-Basis GST Tax-Point Tracking** | `reportingBasis: 'cash'` is stored in `tax_settings`, but GST return totals still aggregate by journal/invoice date rather than actual cash settlement date on AP/AR. | Track GST tax-point timing against actual cash receipt/payment settlements when `reportingBasis = 'cash'`. | **Do Soon** *(Business Books)* |
| **Immutable Lodged BAS Snapshots & Prior-Period Adjustments** | Re-running a historical BAS query recalculates live from current ledger lines; a backdated entry into an already-lodged quarter silently changes prior BAS figures. | Persist immutable **lodged BAS snapshots** and surface any subsequent backdated entries in a lodged period as explicit **prior-period BAS adjustments**. | **Do Soon** *(Business Books)* |

---

## 4. Reporting, Dimensions & Multi-Currency Extensions

> *Already built:* Classified Balance Sheet, Multi/Single-Step Income Statement, Indirect Cash Flow, Statement of Equity, As-Of Trial Balance, 12-Month Budgets & Budget vs. Actual, Control Account Tie-Out, `departments` + `projects` + `locations` (`src/controllers/dimensions.js`), and Multi-Currency FX Phase 1 (ISO-4217 registry, nanounit FX rates, CSV import, conversion in `src/models/finance/fx.js`).

| Gap | Current State / Risk | What Needs to Be Built | Triage |
| :--- | :--- | :--- | :---: |
| **Project & Location Filtering Across Statements** | `GET /api/v1/dimensions/summary` reports by `project` and `location`, and P&L supports `departmentId`, but Balance Sheet & Income Statement do not yet filter or break out columns by `projectId` / `locationId`. | Extend `projectId` and `locationId` query filters (and optional side-by-side dimensional columns) to Balance Sheet and Income Statement endpoints and UI. | **Defer Until Felt** |
| **Multi-Currency FX Phase 2 (Foreign-Currency Lines & Revaluation)** | Phase 1 currency registry & exchange-rate engine exist, but journal lines remain functional-currency only and automated realized/unrealized FX revaluation postings are not yet implemented. | Transaction vs. functional currency amounts on `journal_lines`, automatic **realized FX gain/loss** on AP/AR settlement, and period-end **unrealized FX revaluation** runs (`fx.revalue`). | **Skip for Now** *(Unless FX is required)* |
| **Direct-Method Cash Flow & Multi-Scenario Budgets** | Indirect-method Cash Flow and single-scenario 12-month Budgets are implemented. | Optional Direct-Method Cash Flow view and named budget versions (Original Budget vs. Reforecast). | **Defer Until Felt** |

---

## 5. Internal Controls, Operational Hygiene & Scale

| Gap | Current State / Risk | What Needs to Be Built | Triage |
| :--- | :--- | :--- | :---: |
| **Retiring Legacy Operational Stubs inside `Entry.Books`** | Legacy `novated_leases` / `stock` routes and tables still coexist inside `Entry.Books` alongside the extracted Tier 3 apps (`Entry.Lease`, `Entry.Stock`, `Entry.Loan`, `Entry.Pay`). | Deprecate and cleanly sever legacy operational endpoints once all users and tests migrate exclusively to Tier 3 apps. | **Do Soon** |
| **Tamper-Evident Audit Hash Chaining & Accountant Export Pack** | Structured audit logs exist in `books.db` and `erp.db`, and attachments store SHA-256 checksums, but `audit_logs` rows are not hash-chained and there is no one-click auditor ZIP bundle. | Cryptographic `prev_hash` + `row_hash` chaining on `audit_logs`, plus a one-click **Auditor Export Package** (ZIP containing Trial Balance, GL CSV, CoA, Audit Log, and attachments). | **Defer Until Felt** |
| **SQLite Batch-Write Contention** | Adequate for single-user / small-team load, but concurrent heavy batch imports (payroll + lease accruals + bank CSV) could contend on SQLite write locks. | Busy-timeout tuning and serialized write-queue / batch-posting endpoints for `books.db` under high concurrency. | **Defer Until Felt** |

---

## 6. Already Implemented (Verified & Pruned From Gap List)

The following capabilities were previously listed as gaps and are **verified as implemented** in the codebase:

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
