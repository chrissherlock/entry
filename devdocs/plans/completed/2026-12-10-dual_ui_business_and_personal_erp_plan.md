# Entry.ERP Dual-UI Architecture Plan (`BUSINESS` vs. `PERSONAL`)

<!-- lifecycle-metadata -->
> **Status:** `Implemented`
> **Owner:** entry.books / apps/shell
> **Updated:** 2026-12-14
> **Roadmap Stage:** Wave 1 / Layer 1 (Dual-UI Shell Foundation — Implemented in `packages/shared-ui/dual-ui-profile.js` & `/api/v1/erp/ui-preferences`)
> **Linked Issues:** #58, #69

> **Objective:** Deliver two tailored user interfaces—a full-featured **Business UI** and a life- and personal-finance-focused **Personal UI**—across every module in `Entry.ERP` on top of **one unified backend and accounting engine** (`Entry.Books`, `Entry.Lease`, and supporting modules), with zero loss of functionality and an explicit **"Show Accounting Details"** power-user escape hatch.
>
> **Core Principle:** Double-entry accounting, multi-currency integer-cent precision, scheduled cashflows, compliance ticklers, audit trails, and linked reversals are shared identically across both editions. Only the **presentation shell, terminology, workflow ergonomics, and default visibility** adapt to the active `book_profile`.

## 1. Architectural Strategy: One Engine, Two Presentation Lenses

Splitting the codebase into two separate backends or stripping backend capabilities for personal users creates duplicate bugs, missing edge cases, and long-term maintenance drag. Instead, `Entry.ERP` uses a **profile-driven frontend over a single `/api/v1/*` backend**:

1. **Entity / Book Profile (`book_profile`):**

   * `BUSINESS`: Full enterprise and small-business experience (supporting `MULTI_USER_SOD` and `SOLE_TRADER` single-operator business governance).

   * `PERSONAL`: Household and personal-finance experience (defaulting to `BOOK_OWNER` single-operator mode with simplified labels and life-management workflows).

2. **UI Detail Mode (`show_accounting_details`):**

   * Boolean/integer preference (`0` | `1`) stored per book/user.

   * In `PERSONAL` books, defaults to `0` so everyday users work in plain language; flipping it to `1` reveals raw GL account codes, double-entry debit/credit lines, formal financial statements, and advanced module tabs without losing any underlying data or capability.

3. **Shared Data & Calculation Layer (`public/shared/`):**

   * All `fetch('/api/v1/...')` clients, state stores, validation rules, and financial calculators live in shared modules so `BUSINESS` and `PERSONAL` views never diverge in business logic.

4. **Module Registry & Terminology Map:**

   * Every module registers both a `businessView` and a `personalView` (or an adaptive view backed by a shared state controller).

   * Database columns and API payloads remain canonical (`debit`, `credit`, `liability`, `counterparty`, `posting_rule`), while a UI label dictionary translates terms when `book_profile === 'PERSONAL'` (e.g., *Equity* $\rightarrow$ *Net Worth*, *Chart of Accounts* $\rightarrow$ *Accounts & Categories*, *General Ledger* $\rightarrow$ *All Transactions*, *Counterparty* $\rightarrow$ *Merchant / Payee*, *Posting Rules* $\rightarrow$ *Auto-Categorize Rules*).

## 2. Module-by-Module Dual-UI Blueprint (Zero Functionality Loss)

Every module preserves 100% of its backend capabilities while tailoring its default interface to the active profile:

### 2.1 `Entry.Books` (Ledger, Accounts, Rules & Reporting)

* **Shared Backend:** Double-entry journal engine, Chart of Accounts, Configurable Posting Rules Engine (`books-api 1.2`), fiscal period locks, idempotent ledger events, and linked reversals.

* **Business UI (`BUSINESS`):**

  * Full General Ledger, Trial Balance, Profit & Loss, Balance Sheet, Cash Flow statement, and GST/BAS reporting.

  * Full Posting Rules Manager (`moduleKey`, `eventType`, `roleScope`, `taxTreatment`, draft preview, and ERP audit trail).

* **Personal UI (`PERSONAL`):**

  * **Net Worth & Cash Flow Overview:** Assets (cash, savings, super/investments, property/vehicles) minus Liabilities (credit cards, loans, lease obligations) = Net Worth, plus monthly income vs. spending trends.

  * **Simplified Transaction & Rule UX:** Guided *Income / Expense / Transfer* entry and *Auto-Categorize Rules* that compile to canonical double-entry journals and posting rules underneath.

  * **Tax-Time Summary:** Filterable view of deductible/reimbursable items and year-end exports, with one-click access to raw GL splits when `show_accounting_details = 1`.

### 2.2 `Entry.Lease` (Commercial Leases, Vehicles & Novated Packaging)

* **Shared Backend:** Unified `entry.lease` contract, schedule, amortization, residual, mid-term opening balance, compliance tickler, and `Entry.Books` outbox/reversal engine.

* **Business UI (`BUSINESS`):**

  * Full Lessee & Lessor workspace: Master Leases, Equipment Schedules, AASB 16 / IFRS 16 & ASC 842 classifications/schedules, Lease-vs.-Buy NPV & Lessor Yield calculators, SLV/TV tables, PPSR/UCC-1 filings, insurance tracking, and leveraged/vendor/securitization structures.

* **Personal UI (`PERSONAL`):**

  * **My Car & Novated Leases:** Focused on salary-packaged novated car leases, personal vehicle/equipment leases, packaging pool balance (`1310`), residual savings progress (`1260`), ATO minimum residual estimator, mid-term onboarding, and upcoming registration/insurance renewals.

  * Commercial lessor/syndication/AASB 16 disclosure tools remain accessible via `show_accounting_details = 1` without removing any backend endpoints or records.

### 2.3 Loans & Debt Management

* **Shared Backend:** Principal/interest amortization schedules, interest rate changes, extra repayments/drawdowns, and `Entry.Books` settlement/reversal events.

* **Business UI (`BUSINESS`):** Commercial loan facilities, equipment/working-capital lines, interest expense & liability splits, and covenant/maturity schedules.

* **Personal UI (`PERSONAL`):** Home mortgage, car loans, personal loans, and credit cards—featuring payoff date projections, **Snowball vs. Avalanche** payoff comparisons, extra-repayment savings calculators, and offset-account impact.

### 2.4 Bills, Payables & Life Administration

* **Shared Backend:** Counterparties/payees, recurring schedules, due-date & expiry ticklers (reusing the compliance reminder engine), payment settlement, and linked reversals.

* **Business UI (`BUSINESS`):** Supplier master records, purchase orders, Accounts Payable aging, bill approvals, and batch payment runs.

* **Personal UI (`PERSONAL`):** **Bills, Subscriptions & Life Admin**—upcoming bill calendar, recurring subscription tracker (spot creeping costs/renewals), and **Life Renewal Reminders** (vehicle registration, comprehensive/CTP insurance, driver's licence, passport, warranties, annual memberships) linked to cash-flow forecasts.

### 2.5 Income, Payroll & Paycheck Allocation

* **Shared Backend:** Recurring inflows, pre-tax/post-tax deduction splits, tax/super/packaging allocations, and `Entry.Books` / `erp.payroll` integration.

* **Business UI (`BUSINESS`):** Employer pay runs, PAYG/tax & superannuation obligations, and novated employer salary-packaging clearing.

* **Personal UI (`PERSONAL`):** **Paycheck & Income Planner**—breaks down take-home pay vs. tax, super, and pre-tax/post-tax novated deductions, and helps allocate paydays across bills, savings goals, debt payoff, and discretionary spending.

### 2.6 Assets, Inventory & Household Register

* **Shared Backend:** Asset/item records, acquisition cost, valuation/depreciation schedules, supporting metadata, and `Entry.Books` asset/disposal postings.

* **Business UI (`BUSINESS`):** Inventory/stock control, fixed asset register, and statutory tax/book depreciation schedules.

* **Personal UI (`PERSONAL`):** **Household & Life Asset Register**—tracks vehicles, property, electronics, and valuables with purchase dates, serial/VIN numbers, estimated values, insurance/warranty links, and sale/trade-in/write-off tracking.

### 2.7 Catalog Administration (`BUSINESS` vs. `PERSONAL`)

Catalog Admin governs reusable templates, items, categories, rates/schedules, and default tax/account mappings across the system. Because commercial enterprises and households organize and tax items very differently, Catalog Admin must handle `book_profile` (`BUSINESS` | `PERSONAL`) distinctly while sharing the underlying catalog storage, validation, and audit infrastructure:

* **Shared Backend:** Unified catalog item/template store, default tax/category/account mappings, active/archived status, `requestId` tracing, and mutation audit log with before/after field diffs.

* **Business UI (`BUSINESS` Catalog Admin):**

  * **Full Commercial Catalog:** SKUs, billable products/services, stock/inventory items, commercial equipment classes, and lease asset/rate-sheet presets.

  * **Tax, GL & Pricing Controls:** Explicit GST/tax codes, tax-inclusive vs. tax-exclusive defaults, revenue/COGS/asset/depreciation GL account bindings, unit/cost pricing tiers, and vendor/customer item associations.

  * **Governance:** Full audit diffs on catalog edits, pricing/tax updates, and item archiving, subject to `MULTI_USER_SOD` or `SOLE_TRADER` self-attestation policies.

* **Personal UI (`PERSONAL` Catalog Admin):**

  * **Household & Life Catalog:** Simplified personal spending/income categories, recurring bill/subscription templates, household/vehicle asset templates (e.g., car or novated lease presets), and renewal/warranty item templates.

  * **Streamlined Fields & Defaults:** Replaces SKU/COGS jargon with plain-language fields (typical amount, billing cycle, merchant/provider, renewal interval, and simple flags like *Tax-Deductible / Work-Related* or *Novated Packaging*).

  * **Power-User Escape Hatch & Audit:** Exposes raw GL account codes and tax-code mappings when `show_accounting_details = 1`, and records lightweight audit diffs in `BOOK_OWNER` mode so edits or accidental deletions can be reviewed or reversed cleanly.

### 2.8 Settings, Governance & Preferences

* **Shared Backend:** Book settings, role assignments, approval thresholds, period locks, and immutable audit logs.

* **Business UI (`BUSINESS`):** Multi-user RBAC & Segregation of Duties (`MULTI_USER_SOD`), `SOLE_TRADER` self-attestation & soft thresholds, external Accountant/BAS review sign-off, and fiscal period locks.

* **Personal UI (`PERSONAL`):** Clean personal preferences (`BOOK_OWNER` mode by default), CSV/statement import mapping, backup/export, and the **"Show Accounting Details"** toggle.

## 3. Phased Implementation Roadmap

### Phase 1: Profile Schema, Module Registry & Shell Switcher

* Add `book_profile` (`BUSINESS` | `PERSONAL`) and `show_accounting_details` (`0` | `1`) to book/entity settings and expose them in `/api/v1/system` and book creation/settings endpoints.

* Build the shared Terminology Dictionary and Module Registry in `public/shared/` plus top-level `BusinessShell` and `PersonalShell` containers.

* Add `BUSINESS` and `PERSONAL` starter catalog and Chart of Accounts seed templates so new books open with appropriate items and accounts while keeping full customization available.

### Phase 2: Dual Views for `Entry.Books` & `Entry.Lease`

* Deliver the `PERSONAL` views for `Entry.Books` (Net Worth & Cash Flow overview, simplified transaction & categorization rules) and `Entry.Lease` (Novated Car Lease, Packaging Pool, Residual Progress, and Life/Renewal reminders).

* Verify that every action in the `PERSONAL` UI creates canonical, balanced, auditable entries in `Entry.Books` and supports linked reversals.

### Phase 3: Expand Dual Views Across Remaining Modules & Catalog Admin

* Implement `PERSONAL` and `BUSINESS` presentation views for **Catalog Admin** (SKUs/COGS/GL/pricing in `BUSINESS` vs. household categories/bills/subscriptions/asset & renewal templates in `PERSONAL`), **Loans & Debt**, **Bills / Subscriptions / Life Admin**, **Income / Paycheck Planner**, **Household / Fixed Assets**, and **Settings**.

* Wire the **"Show Accounting Details"** toggle across modules (including Catalog Admin) to expose raw GL entries, account codes, and advanced tabs on demand.

### Phase 4: Verification, Documentation & Dual Tutorials

* Add automated tests covering `BUSINESS` and `PERSONAL` profile switching, Catalog Admin profile handling, terminology mapping, `show_accounting_details` toggling, and 1:1 `Entry.Books` ledger parity.

* Align the **Mazo** tutorial with `BUSINESS` and the **Personal Finances** tutorial with `PERSONAL`, and document the dual-UI architecture in `docs/architecture/`.

## 4. Acceptance Criteria

* \[ \] Every module in `Entry.ERP`—including **Catalog Admin**—supports both `BUSINESS` and `PERSONAL` UI presentations over the shared `/api/v1/*` backend with zero dropped backend features.

* \[ \] Catalog Admin handles `BUSINESS` (SKUs, stock/equipment templates, tax/GL mappings, pricing tiers) and `PERSONAL` (household categories, bills/subscriptions, vehicle/asset & renewal templates, simplified tax/deductible flags) appropriately, with before/after audit diffs on mutations.

* \[ \] Switching `book_profile` between `BUSINESS` and `PERSONAL` updates navigation, labels, and default workflows cleanly without corrupting or hiding underlying ledger data.

* \[ \] Toggling `show_accounting_details` on a `PERSONAL` book exposes full accounting details (raw GL accounts, journal lines, and advanced module tabs) immediately.

* \[ \] Personal workflows (bills, subscriptions, life renewals, loans, payslips, novated leases, catalog templates, and household assets) post balanced, auditable entries to `Entry.Books` and support linked reversals.

* \[ \] Both the **Mazo** (`BUSINESS`) and **Personal Finances** (`PERSONAL`) tutorials run end-to-end against their respective shells.