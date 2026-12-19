# Entry.ERP — Unified Module Architecture & Implementation Roadmap

<!-- lifecycle-metadata -->
> **Status:** `Approved`
> **Owner:** entry.erp (Master Roadmap)
> **Updated:** 2026-12-20
> **Roadmap Stage:** Authoritative Master ERP Roadmap (Level 3)
> **Linked Issues:** #69

> **Document Status:** Master Roadmap (`devdocs/plans/entry-erp-roadmap.md`)  
> **Architectural Scope:** Defines the end-to-end module topology, financial authority boundaries, cross-module integration contracts, and phased Wave 1–5 delivery roadmap for **Entry.ERP**, supporting both **`BUSINESS`** (multi-user SoD & sole trader) and **`PERSONAL`** book profiles on a shared currency-aware fixed-point monetary model (being standardized under #126).
>
> **Core Architectural Rule:** **`Entry.Books` (`erp.books`)** is the sole authoritative General Ledger. Every operational and financial subledger owns its domain workflows, schedules, and operational state, and dispatches idempotent journal events (`POST /api/v1/ledger-events`) via a transactional outbox. No subledger mutates GL balances directly.

---

## Issue triage and delivery sequencing

The master roadmap defines Entry's target architecture and module delivery intent. The current open GitHub backlog is triaged separately in the [Entry GitHub Issue Triage and Dependency-Ordered Remediation Roadmap](2026-12-20-entry-issue-triage-and-remediation-roadmap.md).

That companion document records the 20 December 2026 issue inventory, duplicate/stale issue dispositions, implementation dependencies, parallel workstreams and evidence required for completion. It is the authoritative ordering guide for the currently open remediation backlog.

> **Precision-policy reconciliation required:** This master roadmap's historical integer-cent wording is not the final normative monetary model. Issue #126 and its approved specification must define currency minor units, intermediate precision, FX representation and deterministic rounding. Update this document's remaining numeric-policy statements when #126 is implemented; do not treat the legacy cents-only description below as a constraint on that work.

---

## 1. Architectural Principles

* **Event-Driven Subledger Design:** All financial subledgers (`Entry.Treasury`, `Entry.Loan`, `Entry.Lease`, `Entry.Payables`, `Entry.Receivables`, `Entry.Assets`, `Entry.Payroll`, `Entry.Inventory`, `Entry.Investments`) communicate with `Entry.Books` via structured ledger events with mandatory `Idempotency-Key` and `X-Request-Id` headers.
* **Control-Account Enforcement:** GL control accounts (e.g., Bank Clearing, Accounts Payable, Accounts Receivable, Loan Principal, ROU Assets, Inventory) are locked to their respective `owner_module_key` in `Entry.Books` to prevent manual out-of-band drift.
* **Deterministic Monetary Arithmetic:** Currency minor units, calculation precision, intermediate rates, FX representation and rounding boundaries are governed by the normative currency-aware fixed-point model in #126. Existing integer-cent and micro-cent fields are implementation details to be migrated or explicitly adapted; they are not a universal currency-scale rule.
* **Dual-Profile UX (`BUSINESS` vs. `PERSONAL`):** Every applicable module runs on a unified relational schema while adapting terminology, workflows, and governance controls across three book modes:
  * `MULTI_USER_SOD` (Front/Middle/Back Segregation of Duties, dual approvals)
  * `SOLE_TRADER` (single-operator workflows with `self_attested = 1` logging and period-end tie-out checklists)
  * `PERSONAL_BOOK` (plain-English household cash, mortgage offset, sinking funds, debt payoff, and net worth workflows)
* **Baseline Calibration Onboarding:** The **Discovery & Baseline Calibration Wizard** in `Entry.Core` captures opening balances across all modules with explicit confidence states (`VERIFIED`, `ESTIMATED`, `NEEDS_RESEARCH`) and posts balanced opening entries into `Entry.Books`.

---

## 2. Complete Module Directory

| Module | Package Key | Profile | Core Responsibilities & Key Capabilities |
| :--- | :--- | :--- | :--- |
| **Platform & Governance** | `entry.core` | Both | Multi-book tenancy (`MULTI_USER_SOD`, `SOLE_TRADER`, `PERSONAL_BOOK`), RBAC/SoD enforcement, entity/party master, currency & FX rate tables, audit logs, document storage, and the Discovery & Baseline Calibration Wizard. |
| **General Ledger** | `erp.books` | Both | Authoritative General Ledger: Chart of Accounts, Configurable Posting Rules Engine (`books-api 1.2`), immutable double-entry journals, linked reversals, fiscal period locks, control-account enforcement, Trial Balance, P&L, Balance Sheet, and Cash Flow statements. |
| **Treasury & Cash** | `entry.treasury` | Both | Bank/cash account masters, CSV/OFX/MT940/`camt.053` feed ingestion, value-dated balances (Ledger vs. Cleared vs. Float), bank-to-book reconciliation, payment queues, ZBA sweeps/pooling/netting, multi-horizon cash forecasting (Receipts & Payments + Sources & Uses), short-term deposits, counterparty limits, and personal sinking funds / cash runway. |
| **Loans & Debt** | `entry.loan` | Both | Term loans, residential/commercial mortgages, revolving credit, credit cards, and intercompany debt; micro-cent daily interest accruals, 100% offset & redraw buffers, bank interest statement audits, EIR fee amortization (IFRS 9 / ASC 310), covenants, collateral/PPSR/UCC-1 registers, maturity walls, workouts, and Avalanche/Snowball payoff planners. |
| **Leases & ROU** | `entry.lease` | Both | Operating and finance leases, AASB 16 / IFRS 16 / ASC 842 Right-of-Use (ROU) assets and lease liabilities, modification/remeasurement engines, residual guarantees, PPSR/UCC-1 compliance, and Australian salary-packaged novated leases (`NOVATED_PACKAGING`). |
| **Payables & Procurement** | `entry.payables` | Both | Supplier/vendor master, purchase orders, bills/invoices, OCR receipt capture, 3-way matching (PO $\\rightarrow$ Receipt $\\rightarrow$ Bill), approval workflows, credit notes, recurring household/business bills, and ABA/batch payment file generation handed off to `entry.treasury`. |
| **Receivables & Billing** | `entry.receivables` | Business | Customer master, quotes/estimates, sales orders, recurring & milestone invoicing, credit limits, aging schedules (30/60/90+ days), automated dunning/collections reminders, customer statements, and payment allocation. |
| **Fixed Assets** | `entry.assets` | Both | Tangible and intangible asset register, depreciation/amortization schedules (straight-line, diminishing value, instant asset write-off), disposals/revaluations, maintenance logs, insurance tracking, and collateral links to `entry.loan` and `entry.lease`. |
| **Tax & Compliance** | `entry.tax` | Both | Tax code engine (GST, VAT, Sales Tax), BAS/IAS preparation and lodgment workpapers (Australia), deductible vs. non-deductible expense/interest splits, FBT tracking (linking novated leases), capital gains tax (CGT) lot tracking, and period-end accountant review packs. |
| **Payroll & People** | `entry.payroll` | Business | Employee master, pay runs, timesheets, leave accruals, superannuation/pension, PAYG/withholding tax, Single Touch Payroll (STP) reporting, salary-packaging deductions (linking `entry.lease`), and summary-debit payroll files for `entry.treasury`. |
| **Inventory & Supply Chain** | `entry.inventory` | Business | SKU/item master, multi-warehouse stock tracking, FIFO/weighted-average COGS valuation, purchase receiving, stocktakes/adjustments, reorder points, and landed-cost allocation. |
| **Projects & Job Costing** | `entry.projects` | Business | Project/job budgets, time and expense capture, WIP tracking, milestone billing (feeding `entry.receivables`), and project profitability/margin reporting. |
| **Investments & Net Worth** | `entry.investments` | Both | Shares, ETFs, managed funds, superannuation/retirement accounts, and property valuations; cost-base/CGT parcel tracking, dividend/distribution income, and consolidated household or holding-company net worth. |
| **Planning, Budgets & BI** | `entry.planning` | Both | Multi-year P&L and balance-sheet budgeting, budget-vs-actual variance dashboards, household envelope/category budgeting, executive KPI packs (DSCR, runway, cash conversion cycle), and custom report builder. |

---

## 3. Cross-Module Integration Matrix

| Source Module | Target Module | Integration Mechanism & Data Flow |
| :--- | :--- | :--- |
| **All Financial Subledgers** | `erp.books` | Outbox $\\rightarrow$ `POST /api/v1/ledger-events` (idempotent journal postings & linked reversals). |
| `entry.treasury` | `entry.loan` | Publishes daily EOD cleared balances (`treasury_daily_balances`) for 100% mortgage offset calculations and bank-charged interest transactions for statement audits. |
| `entry.loan` & `entry.lease` | `entry.treasury` | Supplies scheduled repayment outflows and undrawn credit/overdraft headroom for cash forecasting and liquidity dashboards. |
| `entry.payables` & `entry.payroll` | `entry.treasury` | Submits approved supplier payment batches and summary-debit payroll files into the `entry.treasury` payment execution queue. |
| `entry.assets` | `entry.loan` & `entry.lease` | Links physical assets to debt collateral/PPSR/UCC-1 registers and leased ROU equipment. |
| `entry.lease` | `entry.payroll` & `entry.tax` | Feeds pre-tax/post-tax novated lease deductions to `entry.payroll` and FBT/ECM data to `entry.tax`. |
| `entry.inventory` & `entry.projects` | `entry.payables` & `entry.receivables` | 3-way PO/receipt matching (`entry.payables`), WIP/milestone billing (`entry.receivables`), and COGS/working-capital deltas for `entry.treasury` Sources & Uses forecasts. |

---

## 4. Phased Implementation Roadmap

### Wave 1: Financial Spine (Foundation)
* **Modules:** `entry.core`, `erp.books`
* **Objectives:**
  * Ship multi-book tenancy, RBAC/SoD middleware, and the Discovery & Baseline Calibration Wizard.
  * Deliver the immutable double-entry General Ledger, Configurable Posting Rules Engine (`books-api 1.2`), period locks, linked reversals, and core financial statements.
* **Exit Criteria:** Any subledger can register a `moduleKey`, lock its GL control accounts, post balanced idempotent journals, and execute period-aware reversals.

### Wave 2: Cash, Debt & Lease Subledgers (Core Capital & Liquidity)
* **Modules:** `entry.treasury`, `entry.loan`, `entry.lease`
* **Objectives:**
  * Ship bank feed ingestion (CSV/OFX/MT940/`camt.053`), value-dated cleared balances, bank-to-book reconciliation, and Receipts & Payments cash forecasting.
  * Deliver micro-cent daily loan interest accruals, 100% offset account integration, bank interest statement audits, amortization/ROU schedules, and personal debt/runway tools.
* **Status:** Architecture & implementation plans drafted for `entry.treasury`, `entry.loan`, and `entry.lease`.
* **Exit Criteria:** End-to-end daily offset balance feed from `entry.treasury` to `entry.loan`, automated bank interest audit checks, and full GL reconciliation against `erp.books`.

### Wave 3: Commercial Operations & Tax Compliance
* **Modules:** `entry.payables`, `entry.receivables`, `entry.assets`, `entry.tax`
* **Objectives:**
  * Close the Procure-to-Pay (P2P) and Order-to-Cash (O2C) loops with supplier bills, customer invoicing, aging/dunning, and payment batch handoffs to `entry.treasury`.
  * Automate fixed-asset depreciation, disposals, and collateral linking.
  * Deliver GST/BAS/IAS workpapers, tax-deductibility splits, and period-end accountant review packs.
* **Exit Criteria:** Automated AR/AP aging reconciles 1:1 with `erp.books` control accounts, and BAS/GST reports reconcile to underlying tax-coded transactions.

### Wave 4: People, Stock & Project Execution
* **Modules:** `entry.payroll`, `entry.inventory`, `entry.projects`
* **Objectives:**
  * Support full operational businesses with pay runs, leave/superannuation accruals, STP reporting, and novated lease salary-packaging deductions.
  * Deliver multi-warehouse stock valuation (FIFO/weighted average), COGS posting, and job/project profitability tracking.
* **Exit Criteria:** Working-capital movements (inventory, WIP, payroll liabilities) feed automatically into `entry.treasury` Sources & Uses medium-term forecasts.

### Wave 5: Wealth, Consolidation & Strategic Intelligence
* **Modules:** `entry.investments`, `entry.planning`
* **Objectives:**
  * Unify multi-entity consolidation, investment portfolio & CGT parcel tracking, and household/holding-company net worth dashboards.
  * Deliver multi-year P&L and balance-sheet budgeting, scenario/stress modeling, and executive KPI packs (DSCR, runway, cash conversion cycle).
* **Exit Criteria:** Consolidated multi-book reporting and budget-vs-actual variance dashboards operate in real time across all underlying subledgers.

---

## 5. Cross-Cutting Verification & Quality Gates

Every module shipped under this roadmap must satisfy four mandatory acceptance gates before promotion:
1. **Ledger Integrity Gate:** 100% of financial state transitions emit balanced, idempotent outbox events to `erp.books`, respect fiscal period locks, and support one-click linked reversals.
2. **Numeric Precision Gate:** No floating-point currency arithmetic; all calculations use the approved currency-aware fixed-point model, with explicitly defined intermediate precision and deterministic rounding tests.
3. **Governance & SoD Gate:** Automated RBAC tests verify `MULTI_USER_SOD` separation, `SOLE_TRADER` self-attestation logging, and `PERSONAL_BOOK` plain-English UX isolation.
4. **Reconciliation Gate:** Subledger control totals (open AP, open AR, loan principal, cleared bank balances, fixed asset NBV) reconcile to zero variance against their corresponding `erp.books` control accounts.
