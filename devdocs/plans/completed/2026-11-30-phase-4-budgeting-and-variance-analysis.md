# Phase 4 Implementation: Budgeting & Variance Analysis

- **Date:** 2026-11-30
- **Commit:** `64186ff` (`Implement Phase 4: budgeting, 12-month targets, and Budget vs. Actual variance analysis`)
- **Scope:** Annual/monthly budgeting and **Budget vs. Actual** variance reporting from the prioritized accountancy roadmap (AccountingCoach Section 16), fully integrated with hierarchical sub-accounts, cost-center tag filtering, and prior-year actual seeding.

---

## 1. Overview

Phase 4 adds a complete budgeting workflow (`src/budgets.js`), SQLite schema (`src/db.js`), REST endpoints (`src/app.js`), a 12-month Budget Editor modal (`public/budgets.js`), and a **Budget vs. Actual** variance report inside the **Reports** tab (`public/reports.js`). Users can define monthly targets for any Income or Expense account — including leaf sub-accounts such as `Groceries › Fruit & Veg` or `Groceries › Sweets` — and track actual spending/revenue against targets with favorable/unfavorable variance calculations and visual utilization progress bars.

---

## 2. Database Schema & Migrations (`src/db.js`)

Added via idempotent migration `ensureBudgetsSchema(db)`:

### 2.1 `budgets` Table

| Column | Type & Constraints | Purpose |
| --- | --- | --- |
| `id` | `INTEGER PRIMARY KEY AUTOINCREMENT` | Budget ID |
| `ledger_id` | `INTEGER NOT NULL REFERENCES ledgers(id) ON DELETE CASCADE` | Active bookkeeping system |
| `name` | `TEXT NOT NULL COLLATE NOCASE` | Budget name (e.g., `2026 Household Budget`) |
| `fiscal_year` | `INTEGER NOT NULL CHECK (fiscal_year BETWEEN 1990 AND 2099)` | Target calendar/budget year |
| `notes` | `TEXT NOT NULL DEFAULT ''` | Optional notes |
| `is_active` | `INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1))` | Active flag |
| `created_by_user_id` / `created_by_username` | `INTEGER` / `TEXT` | Author audit metadata |
| `created_at` | `TEXT` | UTC creation timestamp |
| `UNIQUE (ledger_id, name, fiscal_year)` | — | Prevents duplicate names within the same year |

### 2.2 `budget_lines` Table

| Column | Type & Constraints | Purpose |
| --- | --- | --- |
| `id` | `INTEGER PRIMARY KEY AUTOINCREMENT` | Line ID |
| `budget_id` | `INTEGER NOT NULL REFERENCES budgets(id) ON DELETE CASCADE` | Parent budget |
| `account_id` | `INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE` | Target Income/Expense account |
| `period_month` | `INTEGER NOT NULL CHECK (period_month BETWEEN 1 AND 12)` | Month (`1` = Jan … `12` = Dec) |
| `amount_cents` | `INTEGER NOT NULL DEFAULT 0` | Monthly target in integer cents |
| `UNIQUE (budget_id, account_id, period_month)` | — | One target per account per month |

---

## 3. Budgeting & Variance Engine (`src/budgets.js`)

Exported via `createBudgets(db, ledger)`.

### 3.1 CRUD & Prior-Year Actual Seeding

- **`listBudgets(ledgerId)`**: Lists budgets for the active ledger with rolled-up annual budgeted revenue, annual budgeted expenses, net budgeted income, and line count.
- **`getBudget(budgetId, ledgerId)`**: Returns the budget metadata plus a full 12-month matrix (`months: { 1..12 }`, `annualTotalCents`) across all active Income and Expense accounts in hierarchical tree order.
- **`createBudget({ name, fiscalYear, notes, copyFromYear }, ledgerId, actor)`**:
  - Requires `accounts.manage` permission (`403` for read-only roles).
  - When `copyFromYear` is provided (e.g., `2025`), queries actual posted monthly P&L totals (excluding `closing` entries) from that year and automatically populates `budget_lines` as a starting point.
- **`updateBudget(budgetId, { name, notes, isActive, lines }, ledgerId, actor)`**: Atomically upserts non-zero monthly lines and deletes zeroed lines so storage remains compact.
- **`deleteBudget(budgetId, ledgerId, actor)`**: Deletes the budget and cascades its `budget_lines`.

### 3.2 Budget vs. Actual Variance Report (`getBudgetVariance`)

- Determines which calendar months (`1..12`) of the budget's `fiscal_year` overlap `[startDate, endDate]`.
- Queries posted P&L actuals (`income` and `expense`, excluding `closing` entries, with optional `departmentId` tag filter).
- **Hierarchical Sub-Account Roll-ups without Double-Counting:**
  - Parent accounts (e.g., `5100 Groceries`) display the sum of their own direct amounts plus all descendant sub-accounts (`5101 Fruit & Veg`, `5102 Sweets`).
  - Grand totals (`budgetRevenueCents`, `actualRevenueCents`, `budgetExpenseCents`, `actualExpenseCents`) sum only direct amounts per account so parent + child rows are never double-counted.
- **Standard Accounting Variance Semantics:**
  - **Income:** `varianceCents = actualCents - budgetCents` (`>= 0` is **Favorable** — earned at or above target).
  - **Expense:** `varianceCents = budgetCents - actualCents` (`>= 0` is **Favorable** — spent at or under budget; `< 0` is **Unfavorable** — over budget).
  - Computes `variancePercent` and `utilizationPercent` (`actual / budget * 100`) to drive progress bars.

---

## 4. API Endpoints (`src/app.js`)

- Included `budgets: budgets.listBudgets(activeId)` in `GET /api/state`.
- Added 6 endpoints honoring `?ledgerId=`:
  - `GET /api/budgets` (`ledger.view`)
  - `POST /api/budgets` (`accounts.manage`)
  - `GET /api/budgets/:id` (`ledger.view`)
  - `PUT /api/budgets/:id` (`accounts.manage`)
  - `DELETE /api/budgets/:id` (`accounts.manage`)
  - `GET /api/reports/budget-variance?budgetId=...&startDate=...&endDate=...&departmentId=...` (`ledger.view`)

---

## 5. Frontend UI (`public/index.html`, `public/budgets.js`, `public/reports.js`, `public/app.js`, `public/styles.css`)

- **Reports Tab → `Budget vs. Actual`**:
  - Added `Budget vs. Actual` to the segmented report switcher alongside Balance Sheet, Income Statement, Cash Flow, Equity, and Trial Balance.
  - Shows a **Budget** dropdown selector, optional **Cost Center / Tag** filter, and a **`Manage Budgets`** button (for users with `accounts.manage`).
  - Renders a 5-card KPI strip (`Budgeted Revenue`, `Actual Revenue`, `Budgeted Expenses`, `Actual Expenses`, `Net Income Variance`) and a variance table with clickable account drill-down, green/red favorable/unfavorable variance indicators, and color-coded **Utilization** progress bars (green `<= 85%`, amber `85–100%`, red `> 100%` on expenses).
  - Supports **Export CSV** and **Print / PDF** directly via the Reports tab toolbar.
- **Budget Manager & 12-Month Editor Modal (`#budget-dialog`)**:
  - Create new budgets with optional **Seed from Actuals** year, switch between existing budgets, edit monthly targets across all 12 months (`Jan`–`Dec` + live `Annual` total), use the **`Fill →`** shortcut button to copy January across all 12 months, save targets, or delete a budget.

---

## 6. Verification

- **Unit Tests (`test/ledger.test.js`)**: Added `Phase 4 budgeting, hierarchical sub-account roll-ups, variance analysis, and copy-from-prior-year work end-to-end` — all **28 unit tests** pass (`0` failures), verifying:
  - RBAC enforcement (`viewer` blocked with `403`).
  - Monthly targets on leaf sub-accounts (`Fruit & Veg` `$200`, `Sweets` `$50`) rolling up into parent `Groceries` (`$250` budget vs. `$255` actual = `-$5` unfavorable) with zero double-counting in grand totals.
  - Favorable vs. unfavorable variance math and utilization percentages (`90%` under budget vs. `150%` over budget).
  - Seeding a new 2027 budget from 2026 actuals (`copyFromYear: 2026`) and budget deletion.
- **Live Browser Verification (`http://localhost:3000/`)**: Verified **Budget vs. Actual** tab (`GET /api/reports/budget-variance` -> `200`), empty state with `+ Create Your First Budget`, and `#budget-dialog` modal with zero console or network errors.
