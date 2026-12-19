# Entry.ERP — Unified Module Architecture & Implementation Roadmap

<!-- lifecycle-metadata -->
> **Status:** `Approved`
> **Owner:** entry.erp (Master Roadmap)
> **Updated:** 2026-12-20
> **Roadmap Stage:** Authoritative Master ERP Roadmap (Level 3)
> **Linked Issues:** #69

> **Document Status:** Master Roadmap (`devdocs/plans/2026-12-10-entry_erp_unified_roadmap.md`)  
> **Architectural Scope:** Defines the end-to-end module topology, financial authority boundaries, cross-module integration contracts, and phased Wave 1–5 delivery roadmap for **Entry.ERP**, supporting both **`BUSINESS`** (multi-user SoD & sole trader) and **`PERSONAL`** book profiles on a currency-aware fixed-point monetary model governed by [issue #126](https://github.com/chrissherlock/entry/issues/126).
>
> **Core Architectural Rule:** **`Entry.Books` (`erp.books`)** is the sole authoritative General Ledger. Every operational and financial subledger owns its domain workflows, schedules, and operational state, and dispatches idempotent journal events (`POST /api/v1/ledger-events`) via a transactional outbox. No subledger mutates GL balances directly.


## Issue triage and delivery sequencing

The master roadmap defines Entry's target architecture, domain ownership and module delivery intent. The current GitHub backlog is triaged separately in the [Entry GitHub Issue Triage and Dependency-Ordered Remediation Roadmap](2026-12-20-entry-issue-triage-and-remediation-roadmap.md).

That companion records the issue inventory captured at its stated baseline, subsequent disposition updates, implementation dependencies, parallel workstreams and evidence required for completion. Use it to sequence the active remediation backlog; use this master roadmap and the linked ADRs/specifications for normative architecture and ownership.

---


---

## 1. Architectural Principles

* **Event-Driven Subledger Design:** All financial subledgers (`Entry.Treasury`, `Entry.Loan`, `Entry.Lease`, `Entry.Payables`, `Entry.Receivables`, `Entry.Assets`, `Entry.Payroll`, `Entry.Inventory`, `Entry.Investments`) communicate with `Entry.Books` via structured ledger events with mandatory `Idempotency-Key` and `X-Request-Id` headers.
* **Control-Account Enforcement:** GL control accounts (e.g., Bank Clearing, Accounts Payable, Accounts Receivable, Loan Principal, ROU Assets, Inventory) are locked to their respective `owner_module_key` in `Entry.Books` to prevent manual out-of-band drift.
* **Currency-Aware Fixed-Point Monetary Model:** Monetary scale follows each currency's minor-unit exponent; calculations use explicitly defined fixed-point precision and rounding boundaries. Do not assume two decimal places or impose a universal cents/micro-cents scale. See [issue #126](https://github.com/chrissherlock/entry/issues/126) for the normative model and staged migration.
* **Dual-Profile UX (`BUSINESS` vs. `PERSONAL`):** Every applicable module runs on a unified relational schema while adapting terminology, workflows, and governance controls across three book modes:
  * `MULTI_USER_SOD` (Front/Middle/Back Segregation of Duties, dual approvals)
  * `SOLE_TRADER` (single-operator workflows with `self_attested = 1` logging and period-end tie-out checklists)
  * `PERSONAL_BOOK` (plain-English household cash, mortgage offset, sinking funds, debt payoff, and net worth workflows)
* **Baseline Calibration Onboarding:** The **Discovery & Baseline Calibration Wizard** in `Entry.Core` captures opening balances across all modules with explicit confidence states (`VERIFIED`, `ESTIMATED`, `NEEDS_RESEARCH`) and posts balanced opening entries into `Entry.Books`.

---

## 2. Module Directory & Domain Ownership

Entry has **11 operational domains** in the accepted [ADR-0008 ownership matrix](../../docs/adr/0008-cross-module-domain-ownership-matrix.md). The platform and General Ledger are foundational authorities, not additional operational domains. Application directories are listed only where a real app exists; Books-native capabilities are not presented as separate apps.

| Domain | Canonical ownership / package key | Current application or authority | Notes |
| :--- | :--- | :--- | :--- |
| Payables & Procurement | `entry.books.ap` | Books-native workflows; `apps/payables/` operational app | Books remains accounting authority; supplier bills and payment lifecycle are split across current workflows. |
| Receivables & Collections | `entry.books.ar` | `apps/receivables/` | `entry.receivables` is a compatibility alias, not a separate ownership key. |
| Inventory / Stock | `entry.stock` | `apps/stock/` | Stock is the canonical domain name; there is no `entry.inventory` package key. |
| Fixed Assets | `entry.assets` | `apps/assets/` | Asset register and lifecycle; Books owns authoritative journals. |
| Payroll | `entry.pay` | `apps/payroll/` | Canonical module identity is `entry.pay`. |
| Tax (GST / BAS / FBT) | `entry.tax` | `apps/tax/` | Books retains core GST/BAS accounting authority. |
| Treasury & Bank Feeds | `entry.treasury` | `apps/treasury/` | Bank-feed identity and operational reconciliation belong to Treasury; Books owns GL reconciliation. |
| Loans & Offset Audit | `entry.loan` | `apps/loans/` | Loan schedules and interest audit post to Books. |
| Leasing (Commercial & Novated) | `entry.lease` | `apps/leasing/` | Canonical implementation is `apps/leasing/` under ADR-0011; `apps/leases/` is not a second domain. |
| Projects & Job Costing | `entry.projects` | `apps/projects/` | Project operations use shared Books dimensions and controlled posting boundaries. |
| Investments & Tax Lots | `entry.investments` | `apps/investments/` | Investment operational records post to Books. |

**Foundational authorities:** `entry.core` provides tenancy, identity, permissions and governance; `erp.books` is the authoritative General Ledger, posting-rules engine and accounting/reporting authority. Budgeting and financial reporting remain Books capabilities; there is no separate `entry.planning` app or package in the current ownership model.

See [ADR-0008](../../docs/adr/0008-cross-module-domain-ownership-matrix.md), the [operational ownership matrix](../../docs/specs/erp-module-ownership-matrix.md), and [the module posting-rules register](../../docs/specs/accounting-posting-rules-register.md) for authoritative boundaries and implementation status.

---

## 3. Cross-Module Integration Matrix

| Source Module | Target Module | Integration Mechanism & Data Flow |
| :--- | :--- | :--- |
| **All Financial Subledgers** | `erp.books` | Outbox $\rightarrow$ `POST /api/v1/ledger-events` (idempotent journal postings & linked reversals). |
| `entry.treasury` | `entry.loan` | Publishes daily EOD cleared balances (`treasury_daily_balances`) for 100% mortgage offset calculations and bank-charged interest transactions for statement audits. |
| `entry.loan` & `entry.lease` | `entry.treasury` | Supplies scheduled repayment outflows and undrawn credit/overdraft headroom for cash forecasting and liquidity dashboards. |
| `entry.books.ap` & `entry.pay` | `entry.treasury` | Submits approved supplier payment batches and summary-debit payroll files into the `entry.treasury` payment execution queue. |
| `entry.assets` | `entry.loan` & `entry.lease` | Links physical assets to debt collateral/PPSR/UCC-1 registers and leased ROU equipment. |
| `entry.lease` | `entry.pay` & `entry.tax` | Feeds pre-tax/post-tax novated lease deductions to `entry.pay` and FBT/ECM data to `entry.tax`. |
| `entry.stock` & `entry.projects` | `entry.books.ap` & `entry.books.ar` | 3-way PO/receipt matching (`entry.books.ap`), WIP/milestone billing (`entry.books.ar`), and COGS/working-capital deltas for `entry.treasury` Sources & Uses forecasts. |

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
* **Status:** The Treasury, Loan and Lease implementation plans are archived under `devdocs/plans/completed/`, and corresponding application directories exist. This does not mean every lifecycle or accounting acceptance criterion is complete; remaining work is tracked by the relevant GitHub issues and module posting-rules register.
* **Exit Criteria:** End-to-end daily offset balance feed from `entry.treasury` to `entry.loan`, automated bank interest audit checks, and full GL reconciliation against `erp.books`.

### Wave 3: Commercial Operations & Tax Compliance
* **Modules:** `entry.books.ap`, `entry.books.ar`, `entry.assets`, `entry.tax`
* **Objectives:**
  * Close the Procure-to-Pay (P2P) and Order-to-Cash (O2C) loops with supplier bills, customer invoicing, aging/dunning, and payment batch handoffs to `entry.treasury`.
  * Automate fixed-asset depreciation, disposals, and collateral linking.
  * Deliver GST/BAS/IAS workpapers, tax-deductibility splits, and period-end accountant review packs.
* **Exit Criteria:** Automated AR/AP aging reconciles 1:1 with `erp.books` control accounts, and BAS/GST reports reconcile to underlying tax-coded transactions.

### Wave 4: People, Stock & Project Execution
* **Modules:** `entry.pay`, `entry.stock`, `entry.projects`
* **Objectives:**
  * Support full operational businesses with pay runs, leave/superannuation accruals, STP reporting, and novated lease salary-packaging deductions.
  * Deliver multi-warehouse stock valuation (FIFO/weighted average), COGS posting, and job/project profitability tracking.
* **Exit Criteria:** Working-capital movements (inventory, WIP, payroll liabilities) feed automatically into `entry.treasury` Sources & Uses medium-term forecasts.

### Wave 5: Wealth, Consolidation & Strategic Intelligence
* **Modules:** `entry.investments`; budgeting and financial reporting remain Books capabilities (`erp.books`), not a separate planning module.
* **Objectives:**
  * Unify multi-entity consolidation, investment portfolio & CGT parcel tracking, and household/holding-company net worth dashboards.
  * Deliver multi-year P&L and balance-sheet budgeting, scenario/stress modeling, and executive KPI packs (DSCR, runway, cash conversion cycle).
* **Exit Criteria:** Consolidated multi-book reporting and budget-vs-actual variance dashboards operate in real time across all underlying subledgers.

---

## 5. Cross-Cutting Verification & Quality Gates

Every module shipped under this roadmap must satisfy four mandatory acceptance gates before promotion:
1. **Ledger Integrity Gate:** 100% of financial state transitions emit balanced, idempotent outbox events to `erp.books`, respect fiscal period locks, and support one-click linked reversals.
2. **Numeric Precision Gate:** No ad hoc monetary scales or lossy conversions; calculations follow the currency-aware fixed-point model, explicit rounding boundaries and regression tests defined by #126.
3. **Governance & SoD Gate:** Automated RBAC tests verify `MULTI_USER_SOD` separation, `SOLE_TRADER` self-attestation logging, and `PERSONAL_BOOK` plain-English UX isolation.
4. **Reconciliation Gate:** Subledger control totals (open AP, open AR, loan principal, cleared bank balances, fixed asset NBV) reconcile to zero variance against their corresponding `erp.books` control accounts.