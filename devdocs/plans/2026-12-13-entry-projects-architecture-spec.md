# Entry.Projects (`entry.projects`) — First-Pass Architecture & Implementation Specification

<!-- lifecycle-metadata -->
> **Status:** `Implemented`
> **Owner:** entry.projects
> **Updated:** 2026-12-14
> **Roadmap Stage:** Wave 4 / Layer 4 (Projects & Job Costing — Implemented in `apps/projects/*`)
> **Linked Issues:** #29, #68

**Architectural Scope & Source Coverage:** This specification defines **`entry.projects`** (`Entry.Projects`), the project structuring, job-costing, capital-work-in-progress (CIP), and client-billable WIP subledger for **Entry.ERP**. It synthesizes six core reference frameworks—PMI's *Practice Standard for Work Breakdown Structures* (2nd ed.), Horngren's *Cost Accounting* (16th Global ed.), Peterson's *Construction Accounting and Financial Management* (3rd ed.), Callahan, Stetz & Brooks's *Project Management Accounting*, Kimball & Ross's *The Data Warehouse Toolkit* (3rd ed.), and Silverston's *The Data Model Resource Book* (Vols. 1–2)—into a single relational OLTP subledger and analytical star-schema blueprint aligned with the **Entry.ERP** global specification.

**Financial Authority Boundary:** `entry.projects` owns portfolios/programs/projects, Work Breakdown Structure (WBS) trees and dictionaries, control accounts, cost-code budgets, change orders, committed-cost tracking, labor/material/subcontractor/equipment job-cost entries, Earned Value Management (EVM), Percentage-of-Completion (PoC) WIP schedules, and capitalization gates. **`Entry.Books` (`erp.books`)** remains the sole authoritative General Ledger—owning the Chart of Accounts, Configurable Posting Rules Engine (`books-api 1.2`), immutable double-entry postings, fiscal period locks, control-account enforcement (`owner_module_key = 'entry.projects'`), and statutory financial statements.

---

## 1. Architectural Principles, Theoretical Grounding & Module Boundaries

### 1.1 Synthesis of Source Frameworks into `entry.projects`

Each reference text anchors a distinct architectural layer of the module:

* **PMI *Practice Standard for WBS* (Scope & Control Hierarchy):** Supplies the deliverable-oriented WBS hierarchy (`Project -> Control Account -> Work Package`), the **100% Rule** (children equal 100% of parent scope with no out-of-scope work), asymmetric branch decomposition, Effort Types (`DISCRETE`, `APPORTIONED`, `LEVEL_OF_EFFORT`), and the WBS Dictionary linking deliverables to charge numbers and single-point OBS accountability.
* **Silverston Vols. 1–2 (Universal Operational Data Model):** Supplies the separation of *work demand* (`WORK_ORDER` / `SALES_ORDER_LINE_ITEM` / `ENGAGEMENT`) from *work execution* (`WORK_EFFORT`), the recursive `WORK_EFFORT_ASSOCIATION` model separating hierarchical breakdown from scheduling dependencies (`PRECEDENCY`, `CONCURRENCY`) and rework (`redone via`), unified `PARTY`/`PARTY_ROLE` governance, `DELIVERABLE` tracking, and date-effective resource assignments (`PARTY`, `INVENTORY_ITEM`, `FIXED_ASSET`).
* **Horngren's *Cost Accounting* (Cost Classification & Multi-Purpose Costing):** Supplies two-stage cost assignment (**cost tracing** for direct costs, **cost allocation** for indirect costs), the direct/indirect × variable/fixed matrix, labor treatment (burdened direct wages vs. indirect overtime premium and idle time), inventoriable/capitalizable vs. period costs (including R&D expensing vs. IFRS development capitalization), normal costing overhead rates with year-end variance disposition, and "different costs for different purposes" (GAAP/IFRS external reporting vs. cost-plus reimbursement vs. full value-chain pricing).
* **Peterson's *Construction Accounting* (Job Costing, Commitments & PoC WIP):** Supplies the distinction between *cost reporting* and proactive *cost control* (tracking unbilled **committed costs**, ETC, and EAC), the 4-level Job Cost Code (`Job.Phase.CostCode.CostType` for `M/L/S/E/O`), the **Equipment Ledger** internal recovery pool, **retention** splits (`AR—Retention` and `AP—Retention`), accrued leave/vacation burden smoothing, strict GL-to-Job-Cost period reconciliation invariants, and the **Work-on-Hand (PoC)** schedule separating underbillings (Contract Assets) from overbillings (Contract Liabilities).
* **Callahan, Stetz & Brooks (Strategic Finance, EVM & Hybrid CapEx/OpEx):** Supplies STO (Strategic–Tactical–Operational) portfolio alignment via DuPont levers, WACC hurdle rates, EVA, NPV, IRR, and Benefit-Cost Ratio (BCR); Earned Value Management (`PV`, `EV`, `AC`, `CPI`, `SPI`, `EAC`); Cost of Quality (`PREVENTION`, `CORRECTION`, `WARRANTY`); ring-fenced client retainers; and the critical rule that a single capital project often contains *both* capitalizable asset work packages and immediately expensed period-cost work packages (e.g., training, change management, initiation).
* **Kimball & Ross (Analytical Star Schemas):** Supplies strict separation between the OLTP operational subledger and the `Entry.Insights` presentation area using three complementary fact table types (Transaction, Periodic Snapshot, Accumulating Snapshot), conformed dimensions across the enterprise bus matrix, SCD Type 2 history, and **Hierarchy Bridge Tables** (or pathstring attributes) to aggregate variable-depth WBS trees cleanly in SQL.

### 1.2 Separation of Concerns Across Entry.ERP

* **`entry.projects` owns:** Project charters, portfolios/programs, WBS trees & dictionaries, control accounts & capitalization eligibility rules, cost-code budgets, baselines & change orders, committed-cost mirrors, Job Cost Subledger entries (`M/L/S/E/O`), internal equipment-pool usage rates, EVM & PoC WIP valuations, and billing/capitalization release triggers.
* **`Entry.Books` (`erp.books`) owns:** Authoritative GL accounts, Posting Rules Engine mappings, immutable double-entry journal entries, fiscal period locks, statutory P&L/Balance Sheet reporting, and control-account enforcement (`owner_module_key = 'entry.projects'`).
* **`Entry.Procure` & `Entry.Payables` own:** Purchase requisitions, POs, supplier/subcontractor bills, 2/3-way matching, AP aging, and `Accounts Payable—Retention`. PO approvals and vendor bills tagged with a `project_id` and `wbs_element_id` emit events consumed by `entry.projects` to update committed costs and actual job costs.
* **`Entry.Sales` & `Entry.Receivables` own:** Client quotes/SOWs, sales orders, customer invoices, debtor aging, dunning, and `Accounts Receivable—Retention`. `entry.projects` emits approved billing triggers (T&M, milestone, or progress draw) to `Entry.Receivables`, which issues the invoice.
* **`Entry.Pay` owns:** Payroll runs, tax/super withholdings, and leave accruals. Approved project timecards flow between `entry.projects` and `Entry.Pay`, and `Entry.Pay` supplies fully burdened labor rates (wages + employer taxes + super + workers' comp + accrued leave) back to the Job Cost Subledger so leave taken never distorts an active job.
* **`Entry.Stock` owns:** Perpetual inventory, warehouse locations, and FIFO/weighted-average costing. Stock issuances and material returns tagged to a project/WBS node transfer inventory cost into `entry.projects`.
* **`Entry.Assets` owns:** The fixed and intangible asset register, depreciation/amortization schedules, and disposals. When an `INTERNAL_CAPEX` project passes its commissioning gate, `entry.projects` emits `PROJECT_ASSET_CAPITALIZED` to clear CIP in `Entry.Books` and register the ready-for-use asset in `Entry.Assets`.
* **`Entry.Treasury` & `Entry.Loan` own:** Cash disbursements/receipts, construction/development loan draws (`Due from Construction Loans`), and interest accruals (providing eligible borrowing costs if capitalization under AASB 123 / IAS 23 is enabled).
* **`Entry.Budget` & `Entry.Insights` own:** Enterprise-wide budget consolidation (rolling project cash-flow tables into master operating/capital budgets) and Kimball star-schema analytics.

### 1.3 Event-Driven Integration & Dual-Profile UX

* **Outbox Contract:** Every financially significant event writes atomically to `project_events_outbox` and dispatches to `POST /api/v1/ledger-events` with mandatory `Idempotency-Key`, `X-Request-Id`, `moduleKey: 'entry.projects'`, `profileType`, `governanceMode`, and `selfAttested` metadata. `entry.projects` never mutates GL balances directly, and the UI displays `Pending Sync` until `books_ack_status === 'POSTED'` returns a valid `journalEntryId`.
* **Dual-Profile UX (`BUSINESS` vs. `PERSONAL`):**
  * **`BUSINESS` Profile:** Exposes full WBS hierarchies, Control Accounts, Job Cost Codes (`M/L/S/E/O`), Committed Costs / EAC, EVM (`CPI`/`SPI`), PoC Over/Underbillings, Retention, Retainers, Capitalization Gates, and RBAC/SoD approvals.
  * **`PERSONAL` Profile ("Life Projects"):** Simplifies the exact same underlying engine into plain-English **Renovations, Holidays, Events & DIY Builds** with checklist milestones (WBS nodes), target budgets, contractor quotes/bills (commitments), and a simple **Capital Improvement Toggle** (e.g., tagging structural home renovation costs to property CGT cost base in `Entry.Assets` vs. routine household repairs/holidays as expenses). Enabling **Show Accounting Details / Accountant Mode** exposes the full WBS cost codes and underlying `Entry.Books` journals.

---

## 2. Project Accounting Taxonomy: The Three Tracks

To satisfy AASB/IFRS (AASB 116, AASB 138, AASB 15) and US GAAP (ASC 360, ASC 350-40, ASC 606) while keeping operational tracking unified, every project declares a **Primary Accounting Track** (`accounting_track`), while individual **WBS Control Accounts** declare a granular **Cost Treatment Override** (`cost_treatment`).

| Dimension | Track A: `INTERNAL_CAPEX` (Internal Capital Asset / CIP) | Track B: `INTERNAL_OPEX` (Routine Expense / R&D / Ops) | Track C: `CLIENT_BILLABLE_WIP` (Client-Billable Projects) |
| :--- | :--- | :--- | :--- |
| **Business Purpose** | Building or upgrading a long-lived tangible or intangible asset for internal use (facility fit-out, machinery installation, internal software build, personal home renovation). | Routine maintenance, repairs, process improvement, internal research/feasibility, marketing campaigns, events, or holidays. | Delivering custom products, construction, engineering, or professional services to an external client under Fixed-Price, T&M, or Cost-Plus contracts. |
| **Balance Sheet Staging** | **Capital WIP (CIP) Asset** (`15xx`) during build; transfers to **Fixed / Intangible Asset** (`16xx`) on commissioning (`Entry.Assets`). | **None.** Costs hit P&L immediately as period expenses (`6xxx`/`8xxx`). | **Client WIP Asset** (`1410`) and/or **Contract Asset (`1420` Underbillings)** vs. **Contract Liability (`2210` Overbillings / `2220` Retainers)**. |
| **P&L Impact During Execution** | Zero for qualifying capitalizable WBS nodes; immediate expense for non-qualifying nodes (research, training, abnormal rework). | Immediate period expense on incurrence; tracked by `project_id` and `wbs_element_id` for budget variance. | **WIP-Accumulation:** Deferred in `1410` until billed/delivered, then released to `5100 COGS`. **PoC Over-Time:** Revenue & cost recognized proportionally to `% Complete` each period; expected contract losses recognized 100% immediately. |
| **Commercial Billing & Retention** | None (internal funding via working capital or `entry.loan` facility). | None (internal departmental/cost-center budget). | Full billing schedules (T&M, Milestone, Progress Draw), `AR—Retention`, `AP—Retention`, and ring-fenced client retainers. |
| **Key Governance Gate** | **Capitalization Gate** (AASB 116 / AASB 138 feasibility & ready-for-use sign-off) + **Impairment/Abandonment** review. | Budget cap & variance alerts; PO commitment approval. | Change-order approval, PoC EAC sign-off (Controller), unbillable WIP write-down approval. |
| **`PERSONAL` Lens Equivalent** | **Capital Improvement** (e.g., kitchen/structural renovation tracked toward property cost base in `Entry.Assets`). | **Life Project / Event** (e.g., UK holiday, wedding, routine house maintenance). | Hidden by default (optional side-hustle / sole-trader toggle in `BUSINESS` books). |

### 2.1 The Hybrid-Project Rule: WBS Control Account Capitalization Gate

A common failure in project accounting is treating capitalization as a blunt project-level boolean. In reality—as illustrated in the Pontrelli Recycling upgrade case and Horngren's R&D capitalization rules—a single capital project contains both capitalizable deliverables (equipment, construction, installation, qualifying development) and mandatory period expenses (early research/feasibility, staff training, business-process change management, post-go-live support, abnormal spoilage/rework, and general administrative overhead).

To enforce compliance structurally:
1. Every `wbs_elements` node marked `is_control_account = true` carries an explicit `cost_treatment` enum: `CAPITALIZE_TO_CIP`, `EXPENSE_IMMEDIATE`, or `ACCUMULATE_CLIENT_WIP`.
2. Leaf `Work Packages` inherit `cost_treatment` from their owning Control Account (preserving the PMI invariant that each Work Package belongs to exactly one Control Account).
3. For internal software/R&D projects under AASB 138 / IAS 38, a Control Account cannot switch from `EXPENSE_IMMEDIATE` (Research phase) to `CAPITALIZE_TO_CIP` (Development phase) without a logged `CAPITALIZATION_GATE_APPROVED` attestation documenting technical feasibility and commercial viability—preventing premature or improper capitalization.
4. Any `project_cost_entries` row flagged `is_abnormal_rework = true` or `cost_quality_class = 'ABNORMAL_SPOILAGE'` automatically overrides `CAPITALIZE_TO_CIP` to `EXPENSE_IMMEDIATE` in the posting payload so waste is never buried inside fixed-asset book value.

---

## 3. Core Domain Entities & Relational Blueprint (OLTP Subledger)

All monetary amounts use **integer cents** (`*_cents`), rates/percentages use **basis points** (`*_bps`, where `10000 = 100.00%`), and quantities/hours use **milli-units** (`*_milli`, e.g., `1.50 hours = 1500`) to guarantee deterministic, floating-point-free arithmetic consistent with `Entry.ERP`.

### 3.1 Entity Relationship Overview

~~~text
project_portfolios (1) ──< (N) project_programs (1) ──< (N) projects
                                                              │
   ┌──────────────────────────────────────────────────────────┼───────────────────────────────────┐
   ▼                                                          ▼                                   ▼
project_financial_cases                                  wbs_elements (tree + wbs_closure)   project_billing_schedules
(NPV/IRR/WACC/Charter)                                        │                              project_retainers
                                          ┌───────────────────┼───────────────────┐          project_wip_snapshots
                                          ▼                   ▼                   ▼
                                  project_budgets      project_commitments   project_cost_entries
                                  project_change_orders (POs / Subcontracts) (Job Cost Subledger: M/L/S/E/O)
                                                                                  │
                                                                                  ▼
                                                                        project_events_outbox ──> Entry.Books
~~~

### 3.2 Core Relational Tables

#### A. Portfolio, Charter & Project Header

| Table | Key Columns & Domain Purpose |
| :--- | :--- |
| `project_portfolios` | `id`, `book_id`, `code`, `name`, `strategic_objective`, `hurdle_rate_wacc_bps`, `capital_rationing_limit_cents`, `status`. Groups programs/projects aligned to strategic business objectives. |
| `project_programs` | `id`, `portfolio_id`, `code`, `name`, `program_manager_party_id`, `status`. Coordinates related projects sharing resources or benefits. |
| `projects` | `id`, `book_id`, `program_id`, `project_code` (e.g., `26-001` per Peterson year+seq convention), `name`, `profile_type` (`BUSINESS` \| `PERSONAL`), `accounting_track` (`INTERNAL_CAPEX` \| `INTERNAL_OPEX` \| `CLIENT_BILLABLE_WIP`), `revenue_method` (`NONE` \| `TIME_AND_MATERIALS` \| `MILESTONE_COMPLETED` \| `PERCENTAGE_OF_COMPLETION` \| `COST_PLUS`), `origin_type` (`INTERNAL_WORK_ORDER` \| `SALES_ORDER` \| `ENGAGEMENT` \| `PERSONAL_GOAL`), `origin_ref_id`, `customer_party_id`, `sponsor_party_id`, `manager_party_id`, `contract_value_cents`, `approved_change_orders_cents`, `retention_receivable_bps`, `retention_payable_bps`, `target_asset_class` (for `INTERNAL_CAPEX`), `linked_asset_id` (populated on commissioning), `currency`, `status` (`INITIATED`, `PLANNING`, `BASELINED`, `ACTIVE`, `SUBSTANTIALLY_COMPLETE`, `CAPITALIZED`, `CLOSED`, `ON_HOLD`, `CANCELLED`), `planned_start_date`, `planned_end_date`, `actual_start_date`, `actual_end_date`, `created_by`. |
| `project_financial_cases` | `id`, `project_id`, `version_no`, `discount_rate_wacc_bps`, `risk_premium_bps`, `projected_npv_cents`, `projected_irr_bps`, `benefit_cost_ratio_bps`, `payback_months`, `funding_source` (`WORKING_CAPITAL` \| `DEBT_FACILITY` \| `MIXED`), `linked_loan_facility_id`, `approved_by`, `approved_at`. Captures pre-approval capital budgeting metrics and re-evaluates NPV/IRR after major change orders. |

#### B. WBS Hierarchy, Dictionary, Dependencies & Deliverables

| Table | Key Columns & Domain Purpose |
| :--- | :--- |
| `wbs_elements` | `id`, `project_id`, `parent_id`, `wbs_code` (dot-delimited hierarchical code, e.g., `1.3.2`), `pathstring` (materialized path for fast prefix queries), `level_no`, `name` (noun-phrase deliverable name per PMI standard), `element_kind` (`SUMMARY` \| `CONTROL_ACCOUNT` \| `WORK_PACKAGE`), `effort_type` (`DISCRETE` \| `APPORTIONED` \| `LEVEL_OF_EFFORT`), `control_account_id` (self-FK enforcing each Work Package belongs to exactly one Control Account), `cost_treatment` (`CAPITALIZE_TO_CIP` \| `EXPENSE_IMMEDIATE` \| `ACCUMULATE_CLIENT_WIP`), `obs_department_id`, `accountable_party_id`, `scope_definition`, `acceptance_criteria`, `capitalization_gate_status` (`NOT_APPLICABLE` \| `RESEARCH_EXPENSE` \| `GATE_APPROVED_CAPEX` \| `COMMISSIONED`), `baseline_budget_cents`, `current_budget_cents`, `planned_start_date`, `planned_end_date`, `percent_complete_bps`, `redone_from_wbs_id` (Silverston rework recursion), `status`. |
| `wbs_closure` | `ancestor_id`, `descendant_id`, `depth`, `is_leaf`. Relational closure/bridge table enabling O(1)-join rollups across asymmetric, ragged WBS trees without recursive CTE overhead. |
| `wbs_dependencies` | `id`, `project_id`, `from_wbs_id`, `to_wbs_id`, `dependency_type` (`FINISH_TO_START` \| `START_TO_START` \| `FINISH_TO_FINISH` \| `CONCURRENCY`), `lag_days`. Keeps scheduling dependencies cleanly decoupled from the deliverable WBS tree (PMI & Silverston `WORK_EFFORT_DEPENDENCY`). |
| `project_deliverables` | `id`, `wbs_element_id`, `deliverable_type` (`PHYSICAL_ASSET` \| `SOFTWARE_MODULE` \| `DOCUMENT` \| `SERVICE_MILESTONE` \| `REGULATORY_PERMIT`), `name`, `verification_criteria`, `accepted_by_party_id`, `accepted_at`, `status`. |

#### C. Cost Codes, Budgets, Change Control & Commitments

| Table | Key Columns & Domain Purpose |
| :--- | :--- |
| `project_cost_codes` | `id`, `book_id`, `code` (e.g., `03400` Concrete or `SW-DEV` Engineering), `parent_code`, `name`, `default_gl_account_id`, `is_active`. Standardized company-wide taxonomy shared by estimating, scheduling, and accounting so historical actuals feed future bids. |
| `project_budgets` | `id`, `project_id`, `wbs_element_id`, `cost_code_id`, `cost_type` (`MATERIAL` \| `LABOR` \| `SUBCONTRACT` \| `EQUIPMENT` \| `OVERHEAD` \| `OTHER`), `cost_behavior` (`VARIABLE` \| `FIXED` \| `SEMI_VARIABLE`), `original_budget_cents`, `approved_changes_cents`, `current_budget_cents`, `estimated_cost_to_complete_cents` (ETC), `estimated_cost_at_completion_cents` (EAC), `planned_hours_milli`, `budget_version_no`, `is_current_baseline`. Implements Peterson's 4-level Job Cost structure (`Job.Phase/WBS.CostCode.CostType`). |
| `project_change_orders` | `id`, `project_id`, `change_order_no`, `scope_kind` (`CLIENT_CONTRACT_CHANGE` \| `INTERNAL_BUDGET_TRANSFER` \| `CONTINGENCY_DRAW`), `title`, `reason`, `contract_price_delta_cents`, `cost_budget_delta_cents`, `schedule_days_delta`, `status` (`DRAFT`, `SUBMITTED`, `APPROVED`, `REJECTED`), `requested_by`, `approved_by`, `approved_at`. Formal change control updating baseline scope, contract value, and WBS budgets. |
| `project_commitments` | `id`, `project_id`, `wbs_element_id`, `cost_code_id`, `cost_type`, `commitment_kind` (`PURCHASE_ORDER` \| `SUBCONTRACT` \| `INTERNAL_REQUISITION`), `source_module` (`entry.procure` \| `entry.payables`), `source_doc_id`, `vendor_party_id`, `committed_amount_cents`, `approved_co_cents`, `invoiced_to_date_cents`, `remaining_unbilled_cents`, `retention_bps`, `status` (`OPEN`, `PARTIALLY_INVOICED`, `CLOSED`, `CANCELLED`). Tracks unbilled obligations prior to vendor invoicing for proactive cost control and EAC accuracy. |

#### D. Resource Assignments, Equipment Pool & Job Cost Subledger

| Table | Key Columns & Domain Purpose |
| :--- | :--- |
| `project_party_assignments` | `id`, `project_id`, `wbs_element_id`, `party_id`, `role_type` (`PROJECT_MANAGER`, `ENGINEER`, `SUBCONTRACTOR`, `CLIENT_APPROVER`, `COST_CONTROLLER`), `from_date`, `thru_date`, `standard_cost_rate_cents`, `billable_rate_cents`, `burden_rate_bps`. Implements Silverston's `WORK_EFFORT_PARTY_ASSIGNMENT` and RAM accountability. |
| `project_equipment_pool` | `id`, `book_id`, `linked_asset_id` (FK to `Entry.Assets`), `equipment_code`, `name`, `billing_basis` (`HOURLY` \| `DAILY`), `internal_charge_rate_cents`, `ytd_actual_pool_cost_cents`, `ytd_allocated_to_jobs_cents`, `status`. Implements Peterson's **Equipment Ledger** for owned/leased equipment shared across multiple projects. |
| `project_overhead_pools` | `id`, `book_id`, `pool_code`, `name`, `allocation_driver` (`DIRECT_LABOR_HOURS` \| `DIRECT_LABOR_COST` \| `DIRECT_TOTAL_COST` \| `EQUIPMENT_HOURS`), `budgeted_rate_bps_or_cents`, `fiscal_year`, `disposition_policy` (`WRITE_OFF_COGS` \| `PRORATE_WIP_FG_COGS` \| `ADJUSTED_RATE`). Implements Horngren normal costing and year-end under/overallocated overhead disposition. |
| `project_cost_entries` | `id`, `project_id`, `wbs_element_id`, `cost_code_id`, `cost_type` (`M` \| `L` \| `S` \| `E` \| `O` \| `OH`), `cost_assignment_kind` (`DIRECT_TRACED` \| `INDIRECT_ALLOCATED`), `cost_quality_class` (`NORMAL` \| `PREVENTION` \| `CORRECTION_REWORK` \| `ABNORMAL_SPOILAGE` \| `WARRANTY`), `effective_cost_treatment` (`CAPITALIZE_TO_CIP` \| `EXPENSE_IMMEDIATE` \| `ACCUMULATE_CLIENT_WIP`), `is_billable`, `is_committed_drawdown`, `commitment_id`, `source_module` (`entry.payables` \| `entry.pay` \| `entry.stock` \| `entry.projects`), `source_doc_id`, `party_id`, `equipment_id`, `entry_date`, `quantity_milli`, `unit_cost_cents`, `base_amount_cents`, `burden_amount_cents`, `total_cost_cents`, `billable_amount_cents`, `retention_held_cents`, `journal_entry_id`, `reversal_journal_entry_id`, `posting_status`. Atomic Job Cost Subledger row. |

#### E. Client Billing, Retainers, WIP/PoC Valuation & Outbox

| Table | Key Columns & Domain Purpose |
| :--- | :--- |
| `project_billing_schedules` | `id`, `project_id`, `wbs_element_id`, `billing_kind` (`MILESTONE` \| `PROGRESS_DRAW` \| `TIME_AND_MATERIALS` \| `COST_PLUS_FEE` \| `RETENTION_RELEASE`), `schedule_of_values_cents`, `billed_amount_cents`, `retention_withheld_cents`, `receivable_invoice_id` (FK to `Entry.Receivables`), `due_date`, `status`. |
| `project_retainers` | `id`, `project_id`, `customer_party_id`, `deposit_received_cents`, `applied_to_invoices_cents`, `remaining_liability_cents`, `treasury_tx_id`, `status`. Ring-fences upfront customer deposits so funds cannot bleed across projects. |
| `project_wip_snapshots` | `id`, `project_id`, `fiscal_period_id`, `as_of_date`, `current_contract_value_cents`, `actual_cost_to_date_cents`, `unbilled_committed_cents`, `etc_cents`, `eac_cents`, `estimated_profit_cents`, `percent_complete_bps`, `earned_revenue_to_date_cents`, `earned_profit_to_date_cents`, `billed_to_date_cents`, `underbilling_asset_cents` (`Costs & Profits in Excess of Billings`), `overbilling_liability_cents` (`Billings in Excess of Costs & Profits`), `onerous_loss_provision_cents`, `delta_underbilling_cents`, `delta_overbilling_cents`, `journal_entry_id`, `approved_by`. Immutable monthly Work-on-Hand snapshot driving PoC GL deltas. |
| `project_events_outbox` | `id`, `idempotency_key`, `request_id`, `event_type`, `aggregate_id`, `effective_date`, `payload_json`, `dispatched_at`, `journal_entry_id`, `books_ack_status`, `error_message`. Canonical Entry.ERP outbox table. |

### 3.3 Mandatory Subledger-to-GL Reconciliation Invariants

Adapting Peterson's three-ledger tie-out rules to `Entry.Books`, the month-end close checklist automatically validates four invariants per accounting period:
1. **Job Cost Actuals = GL Project Accounts:** $\sum \text{project\_cost\_entries.total\_cost\_cents}$ (excluding unbilled `project_commitments`) for period $P$, grouped by `effective_cost_treatment` and `cost_type`, must exactly equal period postings to `Entry.Books` CIP (`15xx`), Client WIP (`1410`), Project COGS (`51xx`), and Project Operating Expense (`6xxx`/`8xxx`) accounts.
2. **Project Revenue = GL Contract Revenue:** $\sum \text{billed revenue} + \Delta\text{Underbillings} - \Delta\text{Overbillings}$ across all client projects must equal `4100 Project Revenue` in `Entry.Books`.
3. **Equipment Pool Tie-Out:** $\sum \text{project\_cost\_entries}$ where `cost_type = 'EQUIPMENT'` (owned pool) must equal the period credit balance in `7990 Equipment Costs Charged to Projects` (contra account), leaving any unallocated variance visible for year-end rate calibration.
4. **WBS 100% Rollup Integrity:** For every non-leaf WBS element, the sum of direct child budgets must equal the parent's allocated budget (or explicitly display an `Unallocated Contingency` child node).

---

## 4. Ledger Posting Rules & `Entry.Books` Integration Contract

All events are dispatched from `project_events_outbox` to `POST /api/v1/ledger-events` (`moduleKey: 'entry.projects'`). `Entry.Books` enforces `owner_module_key = 'entry.projects'` on all WIP, CIP, and Contract Asset/Liability control accounts so manual journal entries cannot break subledger tie-outs.

### 4.1 Canonical Control & Clearing Accounts (`Entry.Books`)

* **Assets (Balance Sheet):** `1200 Accounts Receivable—Trade`, `1210 Accounts Receivable—Retention`, `1300 Inventory`, `1410 Client Work-in-Progress (WIP)` *(control)*, `1420 Costs & Profits in Excess of Billings (Contract Asset / Underbillings)` *(control)*, `1500 Capital Work-in-Progress (CIP)` *(control)*, `1600 Fixed / Intangible Assets` *(owned by `Entry.Assets`)*.
* **Liabilities (Balance Sheet):** `2100 Accounts Payable—Trade`, `2110 Accounts Payable—Retention`, `2210 Billings in Excess of Costs & Profits / Deferred Project Revenue (Contract Liability)` *(control)*, `2220 Customer Project Retainers` *(control)*, `2400 Accrued Payroll, Taxes & Leave Burden`, `2610 Provision for Onerous Contract Losses` *(control)*.
* **Income Statement:** `4100 Project Revenue`, `5100 Project Cost of Sales (Direct M/L/S/E/O & Applied OH)`, `5190 Unbillable WIP Write-Down / Overhead Variance`, `5195 Onerous Contract Loss Expense`, `6100–6500 Project Operating / Maintenance / R&D Expense`, `7100–7500 Equipment Pool Costs`, `7990 Equipment Costs Charged to Projects (Contra)`, `8910 Capital Project Impairment / Abandonment Expense`.

### 4.2 Master Event-to-Journal Posting Rules Matrix

#### Track A: `INTERNAL_CAPEX` (Internal Capital Asset / CIP)

| Event Type | Trigger in `entry.projects` | Debit Leg(s) in `Entry.Books` | Credit Leg(s) in `Entry.Books` |
| :--- | :--- | :--- | :--- |
| **`PROJECT_CIP_COST_INCURRED`** | Qualifying direct cost on a `CAPITALIZE_TO_CIP` Control Account (vendor bill, stock issue, burdened labor, subcontractor with retention, or internal equipment allocation). | `Dr 1500 Capital WIP (CIP)` (full gross cost) | `Cr 2100 AP—Trade` *(net of retention)* & `Cr 2110 AP—Retention` *(if withheld)*; **or** `Cr 1300 Inventory`; **or** `Cr 2400 Accrued Payroll/Burden`; **or** `Cr 7990 Equipment Costs Charged to Projects`. |
| **`PROJECT_OPEX_COST_INCURRED`** *(Hybrid Split)* | Cost on an `EXPENSE_IMMEDIATE` Control Account (research, training, change management) **or** any cost flagged `ABNORMAL_SPOILAGE` / `CORRECTION_REWORK` (non-capitalizable). | `Dr 6xxx Project Period / R&D / Training Expense` *(tagged `project_id`, `wbs_element_id`)* | Same source credit leg (`2100 AP`, `1300 Inventory`, `2400 Accrued Payroll/Burden`, `7990 Equipment Contra`). |
| **`PROJECT_BORROWING_COST_CAPITALIZED`** | Optional AASB 123 / IAS 23 period-end capitalization of qualifying `entry.loan` interest on a long-duration asset build. | `Dr 1500 Capital WIP (CIP)` | `Cr 8810 Interest Expense` *(or Borrowing Costs Capitalized contra)*. |
| **`PROJECT_ASSET_CAPITALIZED`** | Commissioning / Ready-for-Use Gate approved; triggers asset creation in `Entry.Assets`. | `Dr 1600 Fixed Asset / Capitalised Software` *(per `target_asset_class`)* | `Cr 1500 Capital WIP (CIP)` *(zeros out CIP for commissioned WBS scope)*. |
| **`PROJECT_CIP_WRITTEN_OFF`** | Capital project abandoned, fails feasibility gate, or impaired prior to commissioning. | `Dr 8910 Capital Project Impairment / Write-Off Expense` | `Cr 1500 Capital WIP (CIP)`. |

#### Track B: `INTERNAL_OPEX` (Routine Expense / Maintenance / Internal R&D)

| Event Type | Trigger in `entry.projects` | Debit Leg(s) in `Entry.Books` | Credit Leg(s) in `Entry.Books` |
| :--- | :--- | :--- | :--- |
| **`PROJECT_OPEX_COST_INCURRED`** | Any direct material, burdened labor, subcontractor bill, or other direct cost posted to an `INTERNAL_OPEX` project. | `Dr 6100–6500 Project Expense (M/L/S/O)` *(tagged `project_id`, `wbs_element_id`)* | `Cr 2100 AP—Trade` *(+ `2110 AP—Retention` if applicable)*; **or** `Cr 1300 Inventory`; **or** `Cr 2400 Accrued Payroll/Burden`. |
| **`PROJECT_EQUIPMENT_ALLOCATED`** | Internal owned/leased fleet usage logged to an `INTERNAL_OPEX` project at standard hourly/daily rate. | `Dr 6400 Project Equipment Expense` | `Cr 7990 Equipment Costs Charged to Projects (Contra)` *(zero net P&L impact at company level; transfers pool cost to job)*. |
| **`PROJECT_EXPENSE_RECLASSIFIED`** | Post-review reclassification (e.g., an opex repair escalated into a capital betterment before period lock, or vice versa). | `Dr Target Account (e.g., 1500 CIP)` | `Cr Original Account (e.g., 6xxx Maintenance Expense)` *(linked audit reason required)*. |

#### Track C: `CLIENT_BILLABLE_WIP` (Client-Billable Projects)

| Event Type | Trigger in `entry.projects` | Debit Leg(s) in `Entry.Books` | Credit Leg(s) in `Entry.Books` |
| :--- | :--- | :--- | :--- |
| **`PROJECT_RETAINER_RECEIVED`** | Upfront client deposit/retainer collected via `Entry.Treasury`. | `Dr 1100 Cash / Bank` | `Cr 2220 Customer Project Retainers (Liability)` *(ring-fenced by `project_id`)*. |
| **`PROJECT_WIP_COST_ACCUMULATED`** *(Pattern C1: T&M / Milestone / Completed)* | Direct materials, burdened labor, subcontractors, equipment, or normal-costing overhead incurred on a WIP-accumulated client project. | `Dr 1410 Client WIP Asset` *(normal costs)*; `Dr 5190 Abnormal Spoilage / Idle Variance` *(if abnormal)* | `Cr 2100 AP—Trade` *(+ `2110 AP—Retention`)*; `Cr 1300 Inventory`; `Cr 2400 Accrued Payroll/Burden`; `Cr 7990 Equipment Contra`; `Cr 5290 Overhead Applied`. |
| **`PROJECT_POC_COST_INCURRED`** *(Pattern C2: PoC Over-Time)* | Direct/indirect project cost incurred on a Percentage-of-Completion contract. | `Dr 5100 Project Direct Costs (M/L/S/E/O)` | `Cr 2100 AP—Trade` *(+ `2110 AP—Retention`)*; `Cr 1300 Inventory`; `Cr 2400 Accrued Payroll/Burden`; `Cr 7990 Equipment Contra`. |
| **`PROJECT_CLIENT_BILLED`** | T&M billing, milestone invoice, or progress draw dispatched to `Entry.Receivables` (optional retainer application & retention withholding). | `Dr 1200 AR—Trade` *(net billed)*; `Dr 1210 AR—Retention` *(if withheld)*; `Dr 2220 Customer Retainers` *(if applied)* | `Cr 4100 Project Revenue` *(if earned at billing / PoC)* **or** `Cr 2210 Deferred Project Revenue` *(if billed ahead of delivery)*. |
| **`PROJECT_WIP_RELEASED_TO_COGS`** *(Pattern C1)* | Billed/accepted T&M or completed milestone matches accumulated WIP to recognized revenue. | `Dr 5100 Project Cost of Sales (COGS)` *(+ `Dr 2210 Deferred Revenue` if previously deferred)* | `Cr 1410 Client WIP Asset` *(+ `Cr 4100 Project Revenue` if releasing deferred revenue)*. |
| **`PROJECT_WIP_WRITTEN_DOWN`** | Unbillable overrun, scope write-off, or NRV write-down on T&M / Fixed-Price WIP. | `Dr 5190 Unbillable WIP Write-Down Expense` | `Cr 1410 Client WIP Asset`. |
| **`PROJECT_POC_REVALUED`** *(Pattern C2 — Period End)* | Month-end Work-on-Hand calculation posts the **period delta** ($\Delta$) in Underbillings and Overbillings *separately per project* (never netting across projects). | **If Underbilling increases ($\Delta > 0$):** `Dr 1420 Costs & Profits in Excess of Billings`<br>**If Overbilling increases ($\Delta > 0$):** `Dr 4100 Project Revenue` | **If Underbilling increases:** `Cr 4100 Project Revenue`<br>**If Overbilling increases:** `Cr 2210 Billings in Excess of Costs & Profits`<br>*(Reverses automatically on negative $\Delta$ as billings catch up or project closes.)* |
| **`PROJECT_ONEROUS_LOSS_ACCRUED`** | `EAC > Current Contract Value` detected during period-end review. | `Dr 5195 Onerous Contract Loss Expense` *(100% of remaining expected loss)* | `Cr 2610 Provision for Onerous Contract Losses`. |
| **`PROJECT_RETENTION_RELEASED`** | Practical completion / defects-liability period ends; retention becomes payable/collectible. | **Client:** `Dr 1200 AR—Trade`<br>**Subcontractor:** `Dr 2110 AP—Retention` | **Client:** `Cr 1210 AR—Retention`<br>**Subcontractor:** `Cr 2100 AP—Trade` *(pure balance-sheet reclass; zero P&L impact)*. |
| **`PROJECT_OVERHEAD_VARIANCE_SETTLED`** | Year-end disposition of under/overallocated indirect project overhead per Horngren Ch. 4 policy. | `Dr 5290 Overhead Applied` *(+ `Dr 5190 Variance / Prorated WIP & COGS` if underallocated)* | `Cr 5200 Actual Indirect Project Overhead` *(+ `Cr 5190 Variance / Prorated WIP & COGS` if overallocated)*. |
| **`PROJECT_ENTRY_REVERSED`** | User triggers linked **Reverse Posting** with mandatory reason code. | Emits linked `journal.reverse` command to `Entry.Books` | Restores `project_cost_entries` / `project_wip_snapshots` state while preserving immutable audit trail and respecting period locks. |

---

## 5. Project Control, Costing & Analytical Engine

### 5.1 Proactive Cost Control & EAC / PoC Engine

Rather than waiting for vendor invoices to reveal overruns (*cost reporting*), `entry.projects` implements Peterson's **Committed Cost Worksheet** and **Work-on-Hand** engine continuously:
* **Total Committed + Non-Committed Spend:** $\text{Committed Costs} + \text{Non-Committed Actuals Invoiced}$ (never double-counting invoices already applied against an open PO/subcontract).
* **Estimated Cost at Completion (EAC):** $\text{EAC} = \text{Committed Costs} + \text{Non-Committed Actuals} + \text{ETC}$.
* **Management-by-Exception Flags:** Automatically raises alerts when (a) a vendor bill exceeds its linked PO/subcontract commitment, (b) projected $\text{EAC} > \text{Current Budget}$ beyond tolerance, (c) a client project slips into an onerous loss position ($\text{EAC} > \text{Contract Value}$), or (d) an internal employee's billed hours exceed relevant-range salaried capacity.
* **Percentage of Completion (Cost-to-Cost Input Method):**
  $$\%\text{ Complete} = \min\left(1.0,\; \frac{\text{Actual Cost to Date}}{\text{EAC}}\right), \quad \text{Earned Revenue} = \text{Contract Value} \times \%\text{ Complete}$$
  Underbilling (`1420`) equals $\max(0,\; \text{Earned Revenue} - \text{Billed to Date})$; Overbilling (`2210`) equals $\max(0,\; \text{Billed to Date} - \text{Earned Revenue})$.

### 5.2 Earned Value Management (EVM) & Strategic Portfolio Metrics

At every Control Account and Project summary node, the analytics engine computes:
* **Schedule & Cost Indices:** $\text{SV} = \text{EV} - \text{PV}$, $\text{CV} = \text{EV} - \text{AC}$, $\text{SPI} = \text{EV} / \text{PV}$, $\text{CPI} = \text{EV} / \text{AC}$, and performance-projected $\text{EAC}_{\text{EVM}} = \text{BAC} / \text{CPI}$.
* **Portfolio Value & Capital Budgeting:** Evaluates candidate and active projects against enterprise `WACC`, computing `NPV`, `IRR`, `BCR`, and pro-forma impact on DuPont ratios (`ROE`, `ROC`, `Total Asset Turnover`) and `EVA` ($\text{NOPAT} - \text{WACC} \times \text{Beginning Capital}$).
* **Labor Burden & Indirect Overhead:** Separates direct straight-time wages + statutory/leave burden (traced directly to WBS nodes) from general overtime premiums and idle time (routed to indirect overhead pools unless explicitly caused by a single client rush order, per Horngren Ch. 2).

### 5.3 Kimball Analytical Layer (`Entry.Insights`)

Operational tables remain normalized for transactional integrity, while `Entry.Insights` publishes three complementary dimensional schemas sharing **conformed dimensions** (`dim_date`, `dim_project` [SCD Type 2], `dim_wbs_element`, `dim_party`, `dim_cost_code`, `dim_account`, `dim_equipment`, `dim_audit`):

1. **`fact_project_cost_transactions` (Transaction Fact Table):**
   * *Grain:* One row per atomic `project_cost_entries` event (plus degenerate `source_doc_number`).
   * *Additive Facts:* `quantity_milli`, `base_cost_cents`, `burden_cost_cents`, `total_cost_cents`, `billable_amount_cents`, `retention_held_cents`.
2. **`fact_project_wip_monthly` (Periodic Snapshot Fact Table):**
   * *Grain:* One row per `project_id` × `control_account_id` × `fiscal_month_end_date`.
   * *Semi-Additive Balances:* `wip_balance_cents`, `cip_balance_cents`, `underbilling_asset_cents`, `overbilling_liability_cents`, `unbilled_committed_cents`, `etc_cents`, `eac_cents`, `backlog_cents`, `pv_cents`, `ev_cents`, `ac_cents` *(store numerator/denominator facts; compute non-additive `CPI`, `SPI`, and `Gross Margin %` as ratios of sums in the BI layer)*.
3. **`fact_project_lifecycle_pipeline` (Accumulating Snapshot Fact Table):**
   * *Grain:* One row per `project_id` (updated as milestones complete).
   * *Role-Playing Date FKs:* `initiated_date_key`, `baselined_date_key`, `capex_gate_date_key`, `substantial_completion_date_key`, `capitalized_or_final_billed_date_key`, `closed_date_key`, plus precomputed lag-day facts.
4. **`bridge_wbs_hierarchy` (Ragged Hierarchy Bridge):**
   * Mirrors `wbs_closure` (`ancestor_wbs_key`, `descendant_wbs_key`, `depth`, `is_bottom_leaf`) so BI queries roll up arbitrary variable-depth WBS trees using standard SQL without double-counting.

---

## 6. Governance, RBAC & Internal Controls

`entry.projects` inherits Entry.ERP's three governance modes (`MULTI_USER_SOD`, `SOLE_TRADER`, `PERSONAL_BOOK`) and Peterson's six internal-control pillars (separation of duties, prenumbered audit trail, management review, asset tagging, consistent cadence, and least-privilege access):

| Role / Mode | Primary Scope & Segregation-of-Duties Guardrails |
| :--- | :--- |
| **`PROJECT_ADMIN`** | Configures project templates, standard WBS templates, cost-code taxonomies, equipment recovery rates, overhead pools, and `Entry.Books` posting-rule mappings. |
| **`PROJECT_MANAGER`** | Maintains WBS trees, budgets, ETC updates, resource assignments, and draft change orders; has **read-only** visibility to posted costs and invoices—**cannot** mutate GL balances or self-approve change orders/capitalization gates. |
| **`PROJECT_OPERATOR`** | Logs timesheets, equipment usage cards, stock requisitions, and deliverable completion records. |
| **`PROJECT_CONTROLLER` / `APPROVER`** | Approves baselines, change orders above threshold, **AASB 138 / AASB 116 Capitalization Gates**, monthly PoC/WIP valuation journals, CIP-to-Asset handoffs, onerous loss provisions, and linked reversals. |
| **`PROJECT_AUDITOR`** | Read-only across all projects, WBS dictionaries, commitments, WIP/PoC workpapers, capitalization attestations, and `project_events_outbox` logs; signs off period-end reconciliations. |
| **`SOLE_TRADER_OPERATOR`** | Full end-to-end execution with `self_attested = 1` logging, soft capitalization-gate warnings (prompting evidence of commercial viability), and mandatory period-end WIP/CIP tie-out checklists. |
| **`BOOK_OWNER` (`PERSONAL_BOOK`)** | Self-service "Life Projects" with plain-English budgets, checklists, contractor quotes, and optional Capital Improvement tagging to `Entry.Assets`. |

---

## 7. Code Module Layout & Phased Implementation Roadmap

### 7.1 Backend Service Blueprint (`entry.projects` — Node.js / Kebab-Case)

* `wbs-tree-validator.js` — `validateHundredPercentRule()`, `rebuildWbsClosure()`, `verifySingleControlAccount()`
* `job-cost-ledger.js` — `recordCostEntry()`, `applyLaborBurden()`, `allocateEquipmentUsage()`, `allocateIndirectOverhead()`, `reconcileSubledgerToGl()`
* `committed-cost-tracker.js` — `syncCommitmentFromProcure()`, `drawDownCommitment()`, `computeEacVariance()`, `flagInvoiceOverrun()`
* `poc-wip-calculator.js` — `computeWorkOnHand()`, `deriveOverUnderBillingDeltas()`, `evaluateOnerousContractLoss()`, `releaseRetention()`
* `capitalization-gate.js` — `approveCapitalizationGate()`, `commissionCipToAsset()`, `writeOffAbandonedCip()`
* `evm-metrics-engine.js` — `computeEarnedValueMetrics()`, `evaluateProjectViability()` (NPV/IRR/BCR/WACC)
* `project-outbox-dispatcher.js` — `enqueueLedgerEvent()`, `dispatchOutboxBatch()`, `reversePostedEntry()`

### 7.2 Phased Rollout Plan (Aligned with Entry.ERP Guardrails)

* **Wave 1 — Core WBS, Job Cost Subledger, Routine OpEx & Outbox Sync:**
  * Ship `projects`, `wbs_elements`, `wbs_closure`, `project_cost_codes`, `project_budgets`, `project_cost_entries`, and `project_events_outbox`.
  * Wire `INTERNAL_OPEX` posting rules (`PROJECT_OPEX_COST_INCURRED`, `PROJECT_ENTRY_REVERSED`), `Entry.Payables` / `Entry.Stock` / `Entry.Pay` ingestion, and the `PERSONAL` Life Projects checklist/budget UI.
* **Wave 2 — Internal Capital Assets (`INTERNAL_CAPEX`), Capitalization Gate & `Entry.Assets` Handoff:**
  * Implement Control-Account-level `cost_treatment` overrides, AASB 116 / AASB 138 capitalization gate attestations, abnormal rework/spoilage auto-expensing, `PROJECT_CIP_COST_INCURRED`, `PROJECT_ASSET_CAPITALIZED` (creating ready-for-use assets in `Entry.Assets`), `PROJECT_CIP_WRITTEN_OFF`, and optional `entry.loan` borrowing-cost capitalization.
* **Wave 3 — Client-Billable WIP (`CLIENT_BILLABLE_WIP`), PoC Engine, Retention & Retainers:**
  * Implement `project_commitments`, `project_change_orders`, `project_billing_schedules`, `project_retainers`, and `project_wip_snapshots`.
  * Ship both Pattern C1 (WIP-Accumulation -> COGS) and Pattern C2 (PoC Over/Underbillings, Onerous Contract Loss accrual, `AR`/`AP` Retention withholding & release, ring-fenced retainers) integrated with `Entry.Receivables` and `Entry.Payables`.
* **Wave 4 — Equipment Pool Recovery, EVM, Capital Budgeting & Kimball Analytics:**
  * Implement `project_equipment_pool` (contra recovery + rate calibration), `project_overhead_pools` (normal costing + year-end variance disposition), EVM dashboards (`CPI`/`SPI`/`EAC`), `project_financial_cases` (NPV/IRR/WACC/EVA), and `Entry.Insights` star schemas (`fact_project_cost_transactions`, `fact_project_wip_monthly`, `fact_project_lifecycle_pipeline`, `bridge_wbs_hierarchy`).

---

## 8. Verification & Acceptance Criteria

* **WBS & 100% Rule Integrity:** Unit tests confirm every Work Package maps to exactly one Control Account, asymmetric branch depths roll up accurately via `wbs_closure`, and circular WBS/dependency references are rejected.
* **Three-Track Posting & Hybrid Split Accuracy:** Integration tests verify that a single `INTERNAL_CAPEX` project routes construction/installation nodes to `1500 CIP` while routing training, research, and `ABNORMAL_SPOILAGE` entries on the same project to `6xxx Expense`, and that `PROJECT_ASSET_CAPITALIZED` clears `1500 CIP` to `$0.00` upon `Entry.Assets` handoff.
* **PoC WIP & Non-Netting Precision:** Automated tests verify multi-month Work-on-Hand delta postings keep Project A's Underbilling (`1420`) and Project B's Overbilling (`2210`) strictly un-netted, trigger immediate 100% loss accrual when `EAC > Contract Value`, and reclassify retention (`1210 -> 1200` and `2110 -> 2100`) with zero P&L impact.
* **Reconciliation & Idempotency:** Month-end close tests confirm exact integer-cent equality between `project_cost_entries` (excluding unbilled commitments) and `Entry.Books` balances across all cost types, enforce idempotent outbox replay, and verify linked reversals respect fiscal period locks.
* **Dual-Profile UX & SoD:** E2E tests confirm `PROJECT_MANAGER` users cannot self-approve capitalization gates or mutate GL accounts in `MULTI_USER_SOD` mode, `SOLE_TRADER` books log `self_attested = 1`, and `PERSONAL` books render clean Life Project views unless **Accountant Mode** is toggled on.
