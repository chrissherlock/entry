# Entry — Prioritized Full Accountancy Implementation Plan

This roadmap implements **every remaining capability** from the AccountingCoach Bookkeeping & Accounting Guide (Sections 1–20), ordered strictly from **most important (highest impact + architectural foundation)** to **least important (specialized/business extensions)** so each phase builds cleanly on the last without rework.

---

## Priority Overview

```mermaid
flowchart TD
    P1["Phase 1: Account Taxonomy, Contra Accounts, Archiving & Tags"] --> P2["Phase 2: Financial Statements (BS, IS, Cash Flow, Equity, As-Of TB)"]
    P2 --> P3["Phase 3: Bank & Credit Card Reconciliation + Statement Import"]
    P2 --> P4["Phase 4: Budgeting & Variance Analysis"]
    P1 --> P5["Phase 5: Recurring Templates, Adjusting & Auto-Reversing Entries"]
    P5 --> P6["Phase 6: Monthly Fiscal Periods (Soft/Hard Close) & Close Checklist"]
    P5 --> P7["Phase 7: Fixed Asset Depreciation & Prepaid/Deferred Schedules"]
    P1 --> P8["Phase 8: Contacts & Accounts Payable (Bills, Payments, AP Aging)"]
    P8 --> P9["Phase 9: Accounts Receivable (Invoices, Credit Memos, AR Aging)"]
    P8 --> P10["Phase 10: 4-Eyes Approvals, SoD Controls, Inventory/COGS & Payroll"]
```

| Priority | Phase | Guide Sections | Why It Ranks Here |
| :---: | --- | --- | --- |
| **1** | Account Taxonomy, Contra Accounts, Archiving & Tags | 5–9 | Required foundation so every statement, contra balance, and cash-flow bucket calculates accurately |
| **2** | Full Financial Statements & As-Of Trial Balance | 14–18 | Delivers the core output of accounting: Balance Sheet, Income Statement, Cash Flows, Equity |
| **3** | Bank & Credit Card Reconciliation | 11 | #1 real-world control to catch omitted/duplicated entries and missing bank fees |
| **4** | Budgeting & Variance / Trend Analysis | 16 | Unlocks actual-vs-budget and period-over-period comparisons (great for personal & diet goals too) |
| **5** | Recurring Templates, Adjusting & Auto-Reversing Entries | 12, 13, 19 | Automates regular bills/salaries and proper accrual accounting without double-counting |
| **6** | Monthly Fiscal Periods & Closing Checklist | 19 | Upgrades single lock date to `OPEN → SOFT_CLOSED → CLOSED` periods with guided close tasks |
| **7** | Fixed Assets, Depreciation & Prepaid/Deferred Schedules | 7, 12 | Automates long-term asset depreciation (never Land), disposals, and prepaid/unearned amortization |
| **8** | Contacts & Accounts Payable (AP) Sub-Ledger | 2, 10 | Vendor bills, purchase orders, payment/check register, and AP Aging |
| **9** | Accounts Receivable (AR) Sub-Ledger | 2, 10 | Customer invoices, credit memos, statements, AR Aging, and bad-debt allowance |
| **10** | 4-Eyes Approvals, SoD Controls, Inventory/COGS & Payroll | 10, 20 | Multi-user corporate controls (`created_by != approved_by`), stock/COGS ledger, and payroll register |

---

## Phase 1 — Account Taxonomy, Contra Accounts, Archiving & Cost Centers *(Most Important Foundation)*

**Goal:** Upgrade the Chart of Accounts schema so Entry understands financial statement classifications, contra balances, cash-flow buckets, and soft-archiving.

### Database & Backend (`src/db.js`, `src/ledger.js`, `src/app.js`)
- Extend `accounts` with non-breaking migrations and sensible defaults for existing rows:
  - `subtype`: `current_asset`, `short_term_investment`, `long_term_investment`, `ppe`, `intangible`, `other_asset`, `current_liability`, `long_term_liability`, `paid_in_capital`, `retained_earnings`, `aoci`, `treasury_stock`, `dividends_draws`, `operating_revenue`, `cogs`, `operating_expense`, `non_operating_revenue`, `non_operating_expense`.
  - `is_contra` (`0 | 1`) and explicit `normal_balance` (`debit | credit`) so contra accounts (`Accumulated Depreciation`, `Allowance for Doubtful Accounts`, `Sales Returns & Discounts`, `Treasury Stock`, `Owner Draws / Dividends`) calculate and display with the correct sign.
  - `cash_flow_bucket`: `cash`, `operating`, `investing`, `financing`, `none`.
  - `is_non_cash` (`0 | 1`) to flag `Depreciation`, `Amortization`, and `Depletion` for the Indirect Cash Flow Statement.
  - `is_active` (`1 | 0`) to retire accounts with history from pickers without deleting them.
- Add `departments` table (Cost Centers / Tags, e.g., `Store #1`, `Kitchen`, `Work`, `Personal`) and nullable `department_id` on `journal_lines`.
- Update `signed_balance()` and parent roll-ups to respect `normal_balance` / `is_contra` (so Net PP&E = PP&E minus Accumulated Depreciation automatically).

### UI & Tests
- Add Subtype, Contra toggle, Cash-Flow Bucket, and Archive/Restore controls to Add/Edit Account modals and Accounts table.
- Optional Tag / Cost Center selector on journal lines and filters.
- Unit tests verifying contra account math, parent roll-ups with contra children, and archiving restrictions.

---

## Phase 2 — Full Financial Statements & As-Of Trial Balance

**Goal:** Generate all 4 GAAP financial statements plus historical point-in-time Trial Balance from posted ledger data.

### Backend (`src/reports.js`, `src/app.js`)
- **As-Of Trial Balance** (`GET /api/reports/trial-balance?asOf=...&mode=unadjusted|adjusted|post_closing`): Historical debit/credit balances asserting `Total Dr == Total Cr`.
- **Classified Balance Sheet** (`GET /api/reports/balance-sheet?asOf=...&compareAsOf=...`):
  - Sections: Current Assets, Long-Term Investments, PP&E (gross & net of Accumulated Depreciation), Intangibles, Other Assets; Current Liabilities, Noncurrent Liabilities; Equity (Paid-in Capital, Retained Earnings, AOCI, Treasury Stock, and **dynamic `Current Year Net Income`** for interim dates before year-end close).
  - Key metrics: **Working Capital** (`Current Assets − Current Liabilities`), **Current Ratio**, and invariant check `Assets == Liabilities + Equity`.
  - Side-by-side comparative columns + dollar/percent change.
- **Income Statement / P&L** (`GET /api/reports/income-statement?start=...&end=...&format=multi|single&compareStart=...&compareEnd=...&departmentId=...`):
  - **Multiple-Step**: Revenue − Contra-Revenue = Net Revenue; − COGS = **Gross Profit**; − Operating Expenses = **Operating Income**; ± Non-Operating Items = **Net Income**.
  - **Single-Step**: Total Revenues − Total Expenses = **Net Income**.
  - Expandable sub-account tree (e.g., drill into `Groceries` → `Fruit & Veg`, `Dairy`, `Sweets`).
- **Cash Flow Statement — Indirect Method** (`GET /api/reports/cash-flow?start=...&end=...`):
  - Operating Activities: Net Income + non-cash expenses (`is_non_cash`) + working capital changes (explicitly excluding Short-Term Loans Payable).
  - Investing Activities & Financing Activities (including short-term/long-term debt & equity/dividends).
  - Automatic reconciliation check: `CFO + CFI + CFF == Ending Cash − Beginning Cash`.
  - Supplemental disclosures section (Cash paid for interest, Cash paid for income taxes, Non-cash exchanges).
- **Statement of Owner's / Stockholders' Equity** (`GET /api/reports/equity?start=...&end=...`): Columnar roll-forward matrix from Beginning Balance → `+ Net Income` → `+ OCI` → `± Capital / Treasury` → `- Dividends / Draws` → Ending Balance.

### UI & Tests
- Add a dedicated **Reports** tab with date presets (This Month, Last Month, Quarter, YTD, Fiscal Year, Custom), comparative toggle, Single/Multi-Step toggle, Print/PDF styling, and CSV export.
- Unit tests proving Balance Sheet identity on interim & post-close dates, Multi-Step vs. Single-Step agreement, and Indirect Cash Flow reconciliation to $\Delta\text{Cash}$.

---

## Phase 3 — Bank & Credit Card Reconciliation

**Goal:** Match GL cash and credit-card accounts against external statements to catch omissions, duplicates, wrong amounts, and bank fees.

### Database & Backend (`src/db.js`, `src/reconciliation.js`, `src/app.js`)
- Add `bank_reconciliations` (`id`, `ledger_id`, `account_id`, `statement_date`, `beginning_balance_cents`, `statement_ending_balance_cents`, `status: in_progress | completed`, `reconciled_by_user_id`, `completed_at`).
- Add `is_reconciled` and `reconciliation_id` columns on `journal_lines`.
- Endpoints to start/resume a reconciliation, toggle cleared lines, quick-post missing **Bank Fees** or **Interest Earned**, finalize (requires `Adjusted Bank == Adjusted Book`, difference `$0.00`), and view reconciliation history/reports (showing Outstanding Checks/Payments and Deposits in Transit).
- **Bank Statement Import (CSV / OFX / QFX)**: Parse bank export files and auto-suggest matches by date window + exact amount, flagging unmatched statement rows for one-click entry creation.
- Guardrail: Prevent voiding or modifying reconciled lines without explicitly reopening or posting an adjustment.

### UI & Tests
- **Reconcile** action on every Cash / Bank / Credit Card account with split cleared/uncleared checklist, live Adjusted Bank vs. Adjusted Book summary bar, and statement import uploader.
- Unit tests covering uncleared timing items, bank fee adjustments, `$0.00` finish gate, and CSV matching.

---

## Phase 4 — Budgeting & Variance Analysis

**Goal:** Set monthly/annual targets per account (including leaf sub-accounts like `Groceries > Fruit & Veg` or `Sweets`) and measure actual performance.

### Database & Backend
- Add `budgets` (`id`, `ledger_id`, `name`, `fiscal_year`, `is_active`) and `budget_lines` (`budget_id`, `account_id`, `period_month` 1–12, `amount_cents`).
- Report endpoint `GET /api/reports/budget-variance?budgetId=...&start=...&end=...`: rolls up child budgets to parents without double-counting, computes `Actual`, `Budget`, `Variance ($)`, `Variance (%)`, and favorable/unfavorable indicators.

### UI & Tests
- Budget editor grid (12-month matrix with "Fill across" and "Copy from prior year actuals" shortcuts).
- Budget vs. Actual report in the Reports tab with visual utilization bars.

---

## Phase 5 — Recurring Templates, Adjusting Entries & Auto-Reversing Accruals

**Goal:** Support proper accrual accounting adjustments, automated Day-1 accrual reversals, and repeating transactions.

### Database & Backend
- Add `adjusting` to `journal_entries.entry_type` plus `auto_reverse` (`0 | 1`) and `reverse_date` columns.
- **Adjusting Entry Guardrail**: When `entry_type === 'adjusting'`, enforce that lines include ≥1 permanent Balance Sheet account, ≥1 temporary Income Statement account, and **zero** Cash (`cash_flow_bucket = 'cash'`) accounts.
- **Auto-Reversing Accruals**: Automatically generate (or queue for one-click posting) a paired `reversal` entry dated `reverse_date` (e.g., Jan 1 for a Dec 31 accrual) so the subsequent routine bill nets cleanly to `$0`.
- **`recurring_templates` table**:
  - **Fixed templates**: Same accounts & amounts on a schedule (`weekly`, `fortnightly`, `monthly`, `quarterly`, `annual`), e.g., Rent, Subscriptions, Salary, Monthly Depreciation.
  - **Formula templates**: Dynamic calculation referencing another account's period activity (e.g., `Bad Debts Expense = 0.002 × Monthly Credit Sales`).
  - Endpoint to preview & post all due templates (idempotent by `(template_id, scheduled_date)` so double-clicks never duplicate).

### UI & Tests
- Guided **Adjusting Entry** modal covering the 5 categories (Accrued Revenue, Accrued Expense, Deferred Revenue, Deferred Expense, Depreciation) with an **"Auto-reverse on first day of next period"** checkbox.
- **Recurring Transactions** manager showing upcoming due items and one-click posting.

---

## Phase 6 — Monthly Fiscal Periods (`OPEN` / `SOFT_CLOSED` / `CLOSED`) & Closing Checklist

**Goal:** Upgrade the single `lock_through_date` into full monthly/quarterly period lifecycle management and standardized closing workflows.

### Database & Backend
- Add `fiscal_periods` (`id`, `ledger_id`, `fiscal_year`, `period_number` 1..12, `start_date`, `end_date`, `status: open | soft_closed | closed`, `closed_by_user_id`, `closed_at`).
  - `open`: All permitted entries allowed.
  - `soft_closed`: Routine entries blocked; only `adjusting` and `closing` entries permitted by roles with `period.close_year` / `period.lock`.
  - `closed`: Fully immutable (returns `423 Locked`).
- Add `closing_tasks` checklist per period (`title`, `owner_user_id`, `relative_due_day` e.g. `Close + 6`, `depends_on_task_id`, `status`, `completed_at`, default standard checklist seeded per period).
- Upgrade Year-End Close to also close `dividends_draws` accounts into `Retained Earnings`, close all 12 periods of the fiscal year, and trigger Day-1 `auto_reverse` entries for the new fiscal year.

### UI & Tests
- Period Manager showing a 12-month grid with status badges, closing checklist progress, and direct links to Bank Rec, Adjusting Entries, Trial Balance, and Year-End Close.

---

## Phase 7 — Fixed Asset Register, Depreciation & Prepaid/Deferred Schedules

**Goal:** Automate multi-period asset depreciation and prepaid/unearned revenue recognition schedules.

### Database & Backend
- **`fixed_assets` table**: `name`, `asset_account_id`, `accum_depr_account_id`, `depr_expense_account_id`, `purchase_date`, `cost_cents`, `salvage_value_cents`, `useful_life_months`, `method` (`straight_line`), `is_land` (`1` = **never depreciated**), `status` (`active | fully_depreciated | disposed`), `disposal_date`, `disposal_proceeds_cents`.
- Monthly depreciation runner: computes `Math.round((cost - salvage) / useful_life_months)` capped strictly so cumulative depreciation never exceeds `cost - salvage`, posts `Dr Depreciation Expense / Cr Accumulated Depreciation` (`adjusting` entry).
- **Asset Disposal**: Automatically calculates `Book Value = Cost − Accumulated Depreciation`, posts cash received, clears asset + accumulated depreciation, and books `Gain on Disposal` or `Loss on Disposal`.
- **`amortization_schedules` table** (Prepaid Expenses & Deferred Revenues): Splits an upfront amount across `N` months and posts monthly `Dr Insurance Expense / Cr Prepaid Insurance` or `Dr Deferred Revenue / Cr Service Revenue`.

### UI & Tests
- Fixed Asset Register & Schedule viewer with one-click **"Post Monthly Depreciation"** and **"Record Disposal"** modals.
- Prepaid/Deferred schedule creator & monthly amortization runner.

---

## Phase 8 — Contacts & Accounts Payable (AP) Sub-Ledger

**Goal:** Manage vendors, unpaid bills, purchase orders, payment runs, and AP Aging automatically synchronized with the General Ledger.

### Database & Backend
- **`contacts` table**: `type` (`vendor | customer | both`), name, email, phone, payment terms (`Net 15`, `Net 30`), tax ID/ABN, notes; plus nullable `contact_id` on `journal_lines`.
- **Purchase Orders (`purchase_orders`)** *(optional pre-bill approval step)*.
- **Vendor Bills (`bills` + `bill_lines`)**: Entering an approved bill auto-posts `Dr Expense/Asset / Cr Accounts Payable` (supports receipt OCR & attachments!).
- **Bill Payments / Check Register (`bill_payments`)**: Supports partial or full payment across one or more bills, auto-posting `Dr Accounts Payable / Cr Cash/Bank`.
- **AP Aging Report**: Buckets unpaid vendor balances into `Current`, `1–30`, `31–60`, `61–90`, `90+` days, asserting `Total AP Aging == GL Accounts Payable Balance`.

### UI & Tests
- **Payables (AP)** section with Vendor list, Bill entry/upload, Pay Bills checklist, Check/Payment register, and AP Aging table.

---

## Phase 9 — Accounts Receivable (AR) Sub-Ledger & Customer Statements

**Goal:** Issue customer invoices, track unpaid receivables, apply customer payments/credit memos, and generate aging & statements.

### Database & Backend
- **Customer Invoices (`invoices` + `invoice_lines`)**: Issuing an invoice auto-posts `Dr Accounts Receivable / Cr Revenue` (and optional `Dr COGS / Cr Inventory` once Phase 10 inventory is enabled).
- **Customer Payments (`invoice_payments`)**: Auto-posts `Dr Cash / Cr Accounts Receivable` (partial & multi-invoice allocation).
- **Credit Memos (`credit_memos`)**: Auto-posts `Dr Sales Returns & Allowances / Cr Accounts Receivable`.
- **AR Aging Report & Bad Debt Estimation**: Buckets unpaid invoices (`Current`, `1–30`, `31–60`, `61–90`, `90+`) reconciling to GL `Accounts Receivable`, plus Allowance for Doubtful Accounts adjustment helper.
- **Printable Customer Statements**: Date-ranged activity & open balance statement per customer.

### UI & Tests
- **Receivables (AR)** section with Customer list, Invoice builder, Receive Payment modal, Credit Memo form, Customer Statement print view, and AR Aging table.

---

## Phase 10 — Enterprise Internal Controls, 4-Eyes Approvals, Inventory/COGS & Payroll *(Lowest Priority / Business Extensions)*

**Goal:** Complete Section 20 segregation-of-duties controls and the remaining specialized sub-ledgers.

### 10A. Entry Lifecycle & 4-Eyes Approval Controls
- Add `status` (`draft | pending_approval | posted | rejected`), `approved_by_user_id`, and `approved_at` to `journal_entries`, `purchase_orders`, `bill_payments`, and `credit_memos`.
- Enforce strict service + DB constraint **`created_by_user_id != approved_by_user_id`** when approval thresholds are enabled (configurable per ledger, e.g., disabled by default for solo/personal books, enabled for multi-user business books).
- Granular Segregation-of-Duties RBAC permissions: split `cash.receive`, `ar.post`, `ap.approve`, `bank.reconcile`, and `journal.approve` — preventing the same user from both recording cash receipts and reconciling bank accounts or approving their own payments.

### 10B. Inventory & COGS Sub-Ledger *(Optional per ledger)*
- `inventory_items` & `inventory_movements` (Perpetual Weighted-Average or FIFO costing): Purchases post `Dr Inventory / Cr AP or Cash`, Sales auto-post `Dr COGS / Cr Inventory`, plus Physical Inventory Count adjustment (`Dr/Cr Inventory Shrinkage`).

### 10C. Payroll Register & Import *(Optional per ledger)*
- `payroll_runs` & `payroll_lines` (manual entry or CSV import from external payroll providers like Xero/ADP/Paychex) auto-posting balanced `Dr Salaries & Payroll Tax Expense / Cr Cash + Tax/Super/Benefit Payables` with pay-run summary history.

---

## Key Implementation Principles Across All Phases
1. **Zero Breaking Changes**: Every schema change uses idempotent SQLite migrations in [db.js](file:///Users/christophersherlock/repos/entry/src/db.js) so your existing `data/ledger.db` and `data/attachments/` upgrade seamlessly.
2. **Integer Cents & Immutable GL**: All money remains integer cents; posted entries stay append-only with full audit logs.
3. **Toggleable Complexity**: Business modules (AP, AR, Fixed Assets, Inventory, Payroll, 4-Eyes Approvals) can be toggled per bookkeeping system in System Settings so a **Personal Finance** ledger stays clean and uncluttered while a **Business** ledger has the full suite.
4. **Incremental Verification**: Each phase ships with comprehensive unit tests in [ledger.test.js](file:///Users/christophersherlock/repos/entry/test/ledger.test.js) and live UI verification before committing.
