# Entry.ERP Horizontal Module Expansion Plan (`BUSINESS` & `PERSONAL` Dual-UI)

<!-- lifecycle-metadata -->
> **Status:** `Superseded`
> **Owner:** entry.erp
> **Updated:** 2026-12-14
> **Roadmap Stage:** Superseded Draft
> **Linked Issues:** #69
> **Superseded By:** [2026-12-10-entry_erp_horizontal_module_expansion_plan_v2.md](2026-12-10-entry_erp_horizontal_module_expansion_plan_v2.md)

> **Objective:** Define the horizontal ERP modules required to elevate `Entry.ERP` from its initial core (`Entry.ERP Administration`, `Entry.Books`, `Entry.Lease`, `Entry.Loan`, `Entry.Stock`, `Entry.Pay`) toward full SAP / Oracle-grade functional breadth—excluding industry-specific verticals—while preserving a **single unified accounting engine (`Entry.Books`)** and **dual-UI (`BUSINESS` vs. `PERSONAL`) presentation** across every module.
>
> **Core Architectural Rule:** Every operational subledger owns its domain workflows and records, emits idempotent financial events (`Idempotency-Key`, `X-Request-Id`) to `Entry.Books` (`POST /api/v1/ledger-events`), never mutates GL balances directly, and adapts its UI terminology, defaults, and visibility to `book_profile` (`BUSINESS` | `PERSONAL`) with a `show_accounting_details` escape hatch.

## 1. Current Baseline vs. Target ERP Module Landscape

### 1.1 Existing Launcher Modules
* **`Entry.ERP Administration`:** Users, roles, per-module operational/admin grants, global ERP settings (`book_profile`, `governance_mode`, `show_accounting_details`), and system audit logs.
* **`Entry.Books`:** Double-entry bookkeeping, ledgers, Chart of Accounts, Posting Rules Engine, tax/BAS/GST reporting, and financial statements.
* **`Entry.Lease`:** Commercial & novated leasing, schedules, amortization, residual tracking, packaging pools, and compliance reminders.
* **`Entry.Loan`:** Loan amortization, interest calculations, offset/repayment tracking, and audits.
* **`Entry.Stock`:** Perpetual inventory, FIFO / weighted-average costing, and stock movements.
* **`Entry.Pay`:** Payroll register, earnings/deductions, and pay runs.

### 1.2 Dedicated Financial Subledgers (Immediate Priority)

| Proposed Module | Should It Be Its Own Module? | Business UI (`BUSINESS`) | Personal UI (`PERSONAL`) |
| :--- | :--- | :--- | :--- |
| **Fixed Assets (`Entry.Assets`)** | **Yes.** Distinct from `Entry.Stock` (inventory): covers capitalization, useful life, depreciation schedules, impairment/revaluation, disposals/trade-ins, and repairs vs. capex. | Full fixed-asset register, capitalization rules, book & statutory depreciation runs (ATO effective life / MACRS / diminishing value), disposals, and gain/loss postings. | **Household Assets, Vehicles & Warranties:** Home/car/electronics valuations, purchase receipts, warranty & insurance links, and trade-in/sale tracking. |
| **Accounts Payable (`Entry.Payables`)** | **Yes.** Separates supplier invoice lifecycle, PO matching, approval queues, batch payments, supplier credits, and AP aging from raw GL journals. | Vendor directory, supplier bills/credits, PO/receipt matching, approval workflows, batch payment runs, and AP aging reports. | **Bills, Subscriptions & Life Admin:** Upcoming bill calendar, recurring subscription tracker, and renewal reminders (rego, insurance, licences, passports). |
| **Accounts Receivable / Debtor Management (`Entry.Receivables`)** | **Yes (for `BUSINESS`).** Manages customer invoices, credit limits, payment allocations, debtor aging (`30/60/90+`), statements, dunning, and bad-debt write-offs. | Customer invoices, credit notes, payment allocation, debtor aging, statements, overdue dunning, and bad-debt/write-off workflows. | Hidden by default or adapted as **Reimbursements & Money Owed to Me** (work expense claims, split bills, informal loans) with full GL access via `show_accounting_details = 1`. |

## 2. Other Horizontal ERP Modules Missing vs. SAP / Oracle

Excluding industry-specific verticals, a comprehensive horizontal ERP comparable to SAP S/4HANA or Oracle Cloud ERP also includes:

### 2.1 Financial Planning, Cash & Tax Controls
* **Cash & Treasury Management (`Entry.Cash`):** Multi-account bank reconciliation, bank statement/CSV import, cash-flow forecasting, petty cash, and liquidity/offset/investment positions.
  * *Personal UI:* Cash-flow calendar, bank/card balances, savings targets, and offset/liquidity tracking.
* **Budgeting & Cost Control (`Entry.Budget`):** Budget vs. actual tracking, cost centers/departments/projects, spending caps, and variance alerts.
  * *Personal UI:* Monthly/annual category budgets, spending alerts, and household savings goals.
* **Tax & Statutory Compliance (`Entry.Tax`):** Dedicated GST/VAT/BAS return preparation, tax codes/jurisdictions, withholding/FBT tracking, and statutory filing packs.
  * *Personal UI:* Simplified work-related / tax-deductible expense tagging and year-end tax summary exports (full tax/BAS schedules when `show_accounting_details = 1`).

### 2.2 Commercial, Master Data & Project Operations
* **Purchasing / Procurement (`Entry.Procure`):** Purchase requisitions, purchase orders (POs), vendor catalogs, goods receipts, and supplier performance.
  * *Personal UI:* Big-ticket purchase planning, quote comparisons, and order/delivery tracking.
* **Sales & Order Management (`Entry.Sales`):** Quotes/estimates, sales orders, customer pricing/discounts, fulfillment/dispatch handoffs, and credit notes.
  * *Personal UI:* Optional/hidden by default; available in `BUSINESS` mode or when `show_accounting_details = 1`.
* **Master Data / Catalog & CRM (`Entry.Catalog` / `Entry.Directory`):** Centralized item/SKU catalog (with `BUSINESS` vs. `PERSONAL` handling) plus customer/vendor/household contact directory and interaction history.
  * *Personal UI:* Merchants, service providers, family/household contacts, and reusable bill/asset/renewal templates.
* **Projects & Work Management (`Entry.Projects`):** Project budgets, milestones, time/expense allocation against projects, and WIP/billing.
  * *Personal UI:* **Life Projects & Major Events** (home renovations, moving house, travel/weddings, study milestones) with budgets and checklists.

### 2.3 People, Documents & Platform Intelligence
* **Workforce / HR (`Entry.People`):** Employee/contractor profiles, leave/absences, timesheets, onboarding/offboarding, and org/role structure (complements `Entry.Pay`).
  * *Personal UI:* Household members, dependents, and personal milestones/reminders.
* **Document & Renewal Vault (`Entry.Vault`):** Contracts, receipts, warranties, insurance policies, licences, and compliance certificates with expiry reminders.
  * *Personal UI:* **Life Admin Vault** for passports, licences, rego, insurance policies, warranties, and medical/home records.
* **Reporting, Analytics & Automation (`Entry.Insights`):** Cross-module KPIs, scheduled exports, custom report builder, and rule/event automations.
  * *Personal UI:* Net-worth trends, spending insights, bill/renewal alerts, and automated categorization/savings rules.

## 3. Recommended Rollout Sequence

To prevent scope sprawl and keep implementation high-leverage across both `BUSINESS` and `PERSONAL` shells:

1. **Wave / Phase A — Core Financial Subledgers:** Stand up **`Entry.Assets` (Fixed Assets)**, **`Entry.Payables` (Bills & Payables)**, **`Entry.Receivables` (Debtors)**, and **`Entry.Cash` (Bank Rec & Cash Flow)** wired to `Entry.Books` events and dual-UI views.
2. **Wave / Phase B — Planning, Procurement & Commercial Flow:** Add **`Entry.Budget`**, **`Entry.Tax`**, **`Entry.Procure`**, **`Entry.Sales`**, and **`Entry.Catalog` / `Entry.Directory`**.
3. **Wave / Phase C — Projects, People, Vault & Insights:** Add **`Entry.Projects`**, **`Entry.People`**, **`Entry.Vault`**, and **`Entry.Insights`**, ensuring every module respects `book_profile`, `governance_mode` (`MULTI_USER_SOD`, `SOLE_TRADER`, `PERSONAL_BOOK`), and `show_accounting_details`.

## 4. Acceptance Criteria

* [ ] **Fixed Assets (`Entry.Assets`)**, **Accounts Payable (`Entry.Payables`)**, and **Accounts Receivable (`Entry.Receivables`)** are defined as distinct subledgers/modules rather than ad-hoc journal entries or inventory workarounds.
* [ ] All horizontal ERP modules (financial, commercial, master data, project, workforce, document/renewal vault, and reporting/automation) are accounted for without industry-specific vertical bloat.
* [ ] Every module provides both a `BUSINESS` and a `PERSONAL` UI experience (or clean profile-appropriate visibility) backed by the unified `Entry.Books` event/ledger architecture and `show_accounting_details` escape hatch.