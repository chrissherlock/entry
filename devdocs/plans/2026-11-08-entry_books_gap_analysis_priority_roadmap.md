# `Entry.Books` — Architectural & Functional Gap Analysis

> **Context:** `Entry.Books` (`books.db`) serves as the mandatory financial foundation and single system of record for Entry.ERP. You already have strong core invariants in place—including **immutable posted journals**, double-entry enforcement, period locks, Australian Financial Year helpers, merchant metadata, and DGR giving tracking. This document outlines the remaining functional, integration, compliance, and operational gaps between `Entry.Books` today and a full-featured personal and business ERP general ledger.

---

## 1. Core General Ledger Mechanics

| Gap | Current State / Risk | What Needs to Be Built | Triage |
| :--- | :--- | :--- | :--- |
| **Control Account Enforcement** | Any user can manually post journals to Balance Sheet accounts owned by Tier 3 subledgers (e.g., `Entry.Lease` Lease Liability or ROU Asset), causing silent subledger drift. | `is_control_account`, `owner_module_key`, and `owner_module_guid` flags on `accounts`; server-side guard blocking manual UI posts and manual reversals of subledger journals unless an audited override is invoked; subledger tie-out report. | **Do Now** |
| **Formal Year-End Close & Soft/Hard Locks** | Period locks prevent backdating, but business books lack an automated year-end close sweep and multi-stage close states. | Automated year-end close command sweeping P&L balances into Retained Earnings and rolling opening balances into the new FY; optional **soft-lock** (Accountants can post adjusting entries while Operators are locked out) vs. **hard-lock**. | **Do Soon** *(Business Books)* |
| **Auto-Reversing Accruals** | Month-end accruals (e.g., unbilled expenses, accrued interest) must be reversed manually in the next period. | Optional `auto_reverse_date` on journal headers that automatically schedules and posts a linked reversal entry on day one of the following period. | **Defer Until Felt** |
| **Tracking Dimensions** | Merchant metadata handles personal expense slicing well, but business/investment books lack structured multi-dimensional reporting. | Optional dimension tags on journal lines (e.g., Cost Centre, Department, Project, Property, Location) with dimensional P&L and Balance Sheet filtering. | **Defer Until Felt** |
| **Multi-Currency & FX Revaluation** | Single-currency (AUD) ledger cannot natively track foreign-currency bank accounts, invoices, or cross-border leases. | Transaction vs. functional currency amounts on journal lines, dated FX rate tables, automatic **realized FX gain/loss** on settlement, and period-end **unrealized FX revaluation** journals. | **Skip for Now** *(Unless FX is required)* |

---

## 2. Banking, Cash Management & Reconciliation

Banking is currently the largest day-to-day ergonomic gap for both personal and business books.

* **Bank Statement Ingestion & Deduplication:**
  * Native importers for OFX, QIF, MT940, CAMT.053, and configurable bank CSVs.
  * Deterministic transaction fingerprinting (hash of account, date, amount, narration, balance/sequence) so re-importing overlapping date ranges never creates duplicate lines.
* **Reconciliation State Machine:**
  * Track bank lines across `UNRECONCILED` $\rightarrow$ `CLEARED` $\rightarrow$ `RECONCILED` (locked).
  * Enforce the reconciliation invariant:
    $$\text{Opening Statement Balance} + \sum \text{Cleared Transactions} = \text{Closing Statement Balance}$$
  * Freeze a signed, immutable reconciliation snapshot per statement period.
* **Categorization Rules & Transfer Matching:**
  * Rule engine mapping bank narration patterns to default Account, Merchant, Tax Code, and Dimension.
  * Automatic pairing of inter-account transfers (e.g., credit card repayments, offset-account sweeps) so cash movements are not double-counted as income and expense.

---

## 3. Tax, Statutory Compliance & Financial Reporting

* **Cash vs. Accrual Tax Basis Split:**
  * Many Australian small businesses maintain accrual books while reporting GST on a **cash basis**. `Entry.Books` needs to track GST tax-point timing against actual cash settlement rather than relying solely on invoice or journal dates.
* **Locked BAS / IAS Lodgement Snapshots:**
  * Full Australian BAS/IAS worksheet mapping (G1–G20, 1A/1B, PAYG withholding/instalments, capital vs. non-capital acquisitions, GST-free, input-taxed, BAS excluded, private-use/FBT adjustments).
  * Immutable **lodged BAS snapshots**: if a backdated entry is later posted into a lodged BAS period, `Entry.Books` should surface the delta as a **prior-period BAS adjustment** rather than silently altering historical lodgement figures.
* **Missing Core Financial Statements:**
  * **Statement of Cash Flows** (Operating, Investing, and Financing activities—direct or indirect method).
  * **Statement of Changes in Equity**.
  * **Comparative & Variance Reports** (Month-over-Month, Year-over-Year, and **Budget vs. Actual**) with full drill-down from report totals back to the journal and originating Tier 3 module event.
* **Budgeting Tables:**
  * Period-level budget storage per account (and optional dimension), supporting Original Budget vs. Reforecast comparisons.

---

## 4. Financial-Authority Integration Layer

Because `Entry.Books` is the central financial authority for all isolated Tier 3 modules, strengthening its integration contract prevents tight coupling as `Entry.Loan`, `Entry.Stock`, and `Entry.Pay` come online.

* **Configurable Posting Rules Engine (Event Intent $\rightarrow$ Journal):**
  * Satellite modules should emit domain events (`lease.payment_due`, `loan.interest_accrued`, `stock.dispatched`) without hardcoding Chart of Accounts codes.
  * `Entry.Books` needs a per-ERP **Posting Rules & Account-Mapping Registry** mapping each `(module_key, event_type, tax_treatment)` tuple to the book's specific GL accounts.
* **Deterministic Rejection & Period-Lock Recovery:**
  * When an outbox event arrives for a locked period, inactive account, or unmapped event type, `Entry.Books` must return structured, non-retryable error codes (`PERIOD_LOCKED`, `ACCOUNT_INACTIVE`, `UNMAPPED_EVENT_TYPE`, `CONTROL_ACCOUNT_OWNER_MISMATCH`).
  * Provide a **Dead-Letter Queue (DLQ) & Posting-Date Override** workflow so admins/accountants can resolve rejected events cleanly without stalling background dispatchers.
* **Versioned Reference-Data Read APIs:**
  * Expose read-only endpoints for active Chart of Accounts, Tax Codes, Open Periods, and FX Rates so Tier 3 modules can validate configurations upfront without reading `books.db` directly.
* **Multi-Entity Consolidation (Future):**
  * Intercompany due-to/due-from account linking and consolidated P&L / Balance Sheet rollups across multiple ERP systems managed by Catalog Admin (e.g., trading company + trust + personal books).

---

## 5. Internal Controls, Operational Hygiene & Scale

* **Retiring Legacy Operational Stubs:**
  * Remove or sever any leftover operational features inside `Entry.Books` (such as legacy `stock` stubs or pre-migration novated-lease artifacts) so `Entry.Books` stays strictly focused on its financial-authority role.
* **Maker-Checker GL Approvals:**
  * Mirror the Separation of Duties rigor from `Entry.Lease` onto high-risk GL actions: high-value manual journals, control-account overrides, tax-code changes, and reopening locked periods.
* **Content-Addressed Document Vault:**
  * Upgrade receipt reference strings to immutable binary attachments (PDF invoices, bank statements, DGR donation receipts) stored with SHA-256 hashes and linked directly to journal headers/lines.
* **Onboarding & Accountant Export Ergonomics:**
  * Guided opening-balance / trial-balance importers, reusable Chart of Accounts templates (Australian Pty Ltd, Sole Trader, Personal/Household), and one-click accountant export bundles (full GL CSV/JSON + supporting schedules).
* **SQLite Batch-Write Contention:**
  * Tune busy timeouts, batch-posting endpoints, and serialized write queues for `books.db` so concurrent heavy operations (e.g., payroll run + monthly lease accruals + bank CSV import) do not trigger `SQLITE_BUSY` errors.

---

## 6. Recommended Priority Roadmap

| Priority | Focus Area | Why It Matters |
| :---: | :--- | :--- |
| **1** | **Control Account Enforcement & Posting Rules Engine** | Protects subledger integrity today and unblocks `Entry.Loan`, `Entry.Stock`, and `Entry.Pay` from hardcoding GL accounts. |
| **2** | **Bank Statement Import, Rules & Reconciliation** | Highest everyday time-saver across both personal finances and business books. |
| **3** | **Period-Lock Rejection / DLQ Recovery & Year-End Close** | Hardens outbox reliability and prepares business books for clean financial year rollovers. |
| **4** | **Cash vs. Accrual GST/BAS Engine, Locked BAS Snapshots & Cash Flow Statement** | Required before relying on `Entry.Books` for full Australian business statutory reporting. |
| **5** | **Budgeting, Dimensions, Maker-Checker GL Approvals & Attachment Vault** | Elevates `Entry.Books` to full mid-market financial management. |
| **6** | **Multi-Currency FX & Multi-Entity Consolidation** | Defer until foreign-currency operations or multi-entity group rollups are actively needed. |