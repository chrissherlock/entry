# Phase 10 Implementation: Enterprise Internal Controls, 4-Eyes Approvals, Inventory/COGS & Payroll

- **Date:** 2026-11-30
- **Commit:** `6d98d3d` (`Implement Phase 10: 4-eyes approvals, SoD permissions, perpetual inventory/COGS, and payroll register with CSV import`)
- **Scope:** Final phase of the 10-phase prioritized accountancy roadmap (AccountingCoach Sections 10 & 20): per-ledger 4-Eyes Approval Controls (`created_by_user_id != approved_by_user_id`), granular Segregation-of-Duties (SoD) RBAC permissions, Perpetual Inventory & COGS (Weighted-Average & FIFO), and Payroll Register with CSV import.

---

## 1. Overview

Phase 10 completes Entry's full-suite accountancy architecture with three optional, per-ledger enterprise modules (`src/enterprise.js`) that stay disabled by default for personal finance ledgers while unlocking full corporate internal controls and specialized sub-ledgers for business books:

- **10A. 4-Eyes Approval Controls & Granular SoD RBAC**
- **10B. Perpetual Inventory & COGS Sub-Ledger (Weighted-Average & FIFO)**
- **10C. Payroll Register & External CSV Import**

---

## 2. Database Schema & Migrations (`src/db.js`)

Added via idempotent migration `ensurePhase10EnterpriseModulesSchema(db)`:

| Table / Extension | Columns & Constraints |
| --- | --- |
| `ledgers` extensions | `approval_enabled` (`0`), `approval_threshold_cents` (`0`), `enable_inventory` (`0`), `enable_payroll` (`0`) |
| Approval metadata on `journal_entries`, `purchase_orders`, `bill_payments`, `credit_memos` | `approval_status` (`'posted'`), `approved_by_user_id`, `approved_by_username`, `approved_at` |
| `approval_requests` | `entity_type` (`'journal_entry' \| 'purchase_order' \| 'bill_payment' \| 'credit_memo'`), `entity_id`, `amount_cents`, `summary`, `payload_json`, `status` (`'draft' \| 'pending_approval' \| 'posted' \| 'rejected'`), `created_by_user_id`, `approved_by_user_id`, `rejection_reason`, plus DB-level **`CHECK (created_by_user_id IS NULL OR approved_by_user_id IS NULL OR created_by_user_id != approved_by_user_id)`** |
| `inventory_items` & `inventory_movements` | `sku` (`UNIQUE (ledger_id, sku)`), `name`, `costing_method` (`'weighted_average' \| 'fifo'`), `inventory_account_id`, `cogs_account_id`, `shrinkage_account_id`, `quantity_on_hand`, `total_value_cents`, `unit_cost_cents`, `fifo_layers_json`; movement log (`purchase \| sale \| count_adjustment`) linked to `journal_entry_id` |
| `payroll_runs` & `payroll_lines` | `pay_period_start`, `pay_period_end`, `pay_date`, `total_gross_cents`, `total_employer_tax_cents`, `total_tax_withheld_cents`, `total_super_benefit_cents`, `total_net_pay_cents`, GL account mappings, `journal_entry_id`; per-employee lines |

---

## 3. Granular Segregation-of-Duties RBAC (`src/permissions.js`)

Added 5 granular SoD permissions:

- `journal.approve` — Approve/reject pending journal entries (4-Eyes)
- `cash.receive` — Receive customer cash/bank payments
- `ar.post` — Issue customer invoices & credit memos
- `ap.approve` — Approve vendor POs & bill payment runs
- `bank.reconcile` — Reconcile bank/credit card accounts

Predefined roles now enforce real Section 20 Segregation of Duties: `bookkeeper` and `clerk` hold `cash.receive` (and `ar.post` for bookkeeper) without `bank.reconcile` or `journal.approve`, while `controller` and `accountant` hold `bank.reconcile` and `journal.approve` without `cash.receive`. `detectSodWarnings(permissions)` flags custom roles combining `cash.receive` + `bank.reconcile`.

---

## 4. Enterprise Engine (`src/enterprise.js`)

Exported via `createEnterprise(db, ledger, payables, receivables)`:

- **4-Eyes Approval Workflow (`submitApprovalRequest`, `approveRequest`, `rejectRequest`)**: Enforces approver RBAC (`journal.approve` / `ap.approve`) and strictly blocks self-approval (`403 Forbidden`) at both service and SQLite `CHECK` level. On approval, posts the underlying transaction cleanly to the GL and stamps `approved_by_user_id` / `approved_at`.
- **Perpetual Inventory & COGS (`recordInventoryPurchase`, `recordInventorySale`, `recordPhysicalCount`)**:
  - Purchases post `Dr Inventory / Cr Cash or AP` and update weighted-average cost + FIFO layers.
  - Sales compute exact COGS under either **FIFO** (consuming oldest layers first) or **Weighted-Average** and auto-post `Dr COGS / Cr Inventory`.
  - Physical Inventory Counts post adjusting entries (`Dr Inventory Shrinkage / Cr Inventory` for shrinkage, or `Dr Inventory / Cr Inventory Shrinkage` for overage).
- **Payroll Register & CSV Import (`parsePayrollCsv`, `createPayrollRun`)**:
  - Accepts manual lines or CSV (`Employee, Gross, Employer Tax, Tax Withheld, Super/Benefits`).
  - Auto-posts balanced `Dr Wages Expense + Dr Payroll Tax/Benefits Expense / Cr Cash (Net Pay) + Cr Tax Payable + Cr Super/Benefits Payable`.

---

## 5. API Endpoints & Frontend UI (`src/app.js`, `public/index.html`, `public/enterprise.js`, `public/app.js`, `public/settings.js`)

- Added 13 RBAC-protected REST endpoints:
  - `GET / PUT /api/enterprise/controls`
  - `GET / POST /api/approvals`, `POST /api/approvals/:id/approve`, `POST /api/approvals/:id/reject`
  - `GET / POST /api/inventory/items`, `POST /api/inventory/items/:id/purchase`, `POST /api/inventory/items/:id/sale`, `POST /api/inventory/items/:id/count`
  - `GET / POST /api/payroll/runs`
- Added **`Controls & Ops`** (`#open-enterprise-btn` → `#enterprise-dialog`) in the Chart of Accounts header with 3 tabs (**4-Eyes Approvals & Controls**, **Inventory & COGS**, **Payroll Register**) and Audit Trail badges (`enterprise.controls_update`, `approval.approve`, `approval.reject`, `payroll.run_post`).

---

## 6. Verification

- **Unit Tests (`test/ledger.test.js`)**: Added `Phase 10 enterprise 4-eyes approvals, SoD permissions, FIFO/weighted-avg inventory & COGS, and payroll CSV import work end-to-end` — all **34/34** unit tests pass (`0` failures), verifying:
  - Granular SoD role separation and conflict detection.
  - Self-approval blocked at both service (`403`) and SQLite `CHECK` level, and second-user approval posting cleanly to the GL.
  - Exact FIFO COGS (`10 @ $10 + 2 @ $20 = $140`), Weighted-Average COGS (`4 @ $15 = $60`), and Physical Count Shrinkage (`-2 @ $15 = $30`).
  - 2-employee CSV Payroll import posting exact balanced debits (`$8,120`) and credits (`$5,600` net cash + `$1,750` tax payable + `$770` super payable).
- **Live Browser Verification (`http://localhost:3000/`)**: Verified `#enterprise-dialog` across all 3 tabs (**4-Eyes Approvals & Controls**, **Inventory & COGS**, **Payroll Register**) with zero console errors and zero failed network requests.
