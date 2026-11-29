# Phase 1 Implementation: Account Taxonomy, Contra Accounts, Soft-Archiving, and Cost Centers

- **Date:** 2026-11-30
- **Commit:** `328396b` (`Implement Phase 1: account taxonomy, contra accounts, archiving, and cost centers`)
- **Scope:** Foundation layer from the prioritized accountancy roadmap (AccountingCoach Sections 5–9), preparing the Chart of Accounts and General Ledger for classified financial statements, indirect cash flows, depreciation, and departmental reporting.

---

## 1. Overview

Prior to Phase 1, accounts in **Entry** only stored `type` (`asset`, `liability`, `equity`, `income`, `expense`) and `parent_account_id`. That was sufficient for a basic Trial Balance and hierarchical roll-ups, but lacked the structural metadata required for:

1. **Classified Balance Sheets & Multi-Step Income Statements** (Current vs. Noncurrent Assets/Liabilities, PP&E, COGS, Operating vs. Non-Operating items).
2. **Contra Accounts** whose normal balance is the opposite of their parent category (e.g., `Accumulated Depreciation`, `Allowance for Doubtful Accounts`, `Sales Returns & Discounts`, `Treasury Stock`, `Owner Draws / Dividends`).
3. **Indirect Cash Flow Statements** (knowing which accounts are Cash & Equivalents, Operating/Investing/Financing working-capital buckets, and Non-Cash expenses such as Depreciation or Amortization).
4. **Soft-Archiving** accounts that already have historical journal lines so they can be retired from active pickers without destroying audit/ledger history.
5. **Cost Centers / Tags (`departments`)** for slicing expenses and revenues across accounts (e.g., `Household`, `Work`, `Store #45`, `Project A`).

---

## 2. Database Schema & Migrations (`src/db.js`)

All migrations are idempotent and run automatically during `createDatabase()`, upgrading existing SQLite databases (`data/ledger.db`) with zero data loss.

### 2.1 New Columns on `accounts`

Added via `ensureAccountTaxonomyColumns(db)`:

| Column | Type & Constraints | Purpose |
| --- | --- | --- |
| `subtype` | `TEXT NOT NULL DEFAULT ''` | Fine-grained financial statement classification within `type` |
| `is_contra` | `INTEGER NOT NULL DEFAULT 0 CHECK (is_contra IN (0, 1))` | Flags contra accounts whose normal balance is inverted |
| `normal_balance` | `TEXT NOT NULL DEFAULT '' CHECK (normal_balance IN ('', 'debit', 'credit'))` | Explicit normal balance (`debit` or `credit`) derived from `type` + `is_contra` |
| `cash_flow_bucket` | `TEXT NOT NULL DEFAULT '' CHECK (cash_flow_bucket IN ('', 'cash', 'operating', 'investing', 'financing', 'none'))` | Drives Indirect Cash Flow classification |
| `is_non_cash` | `INTEGER NOT NULL DEFAULT 0 CHECK (is_non_cash IN (0, 1))` | Flags non-cash expenses (Depreciation, Amortization, Depletion) for operating cash-flow add-back |
| `is_active` | `INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1))` | Soft-archive toggle (`1` = active, `0` = archived) |

### 2.2 Supported Subtypes (`ACCOUNT_SUBTYPES_BY_TYPE`)

- **`asset`**: `cash_bank`, `short_term_investment`, `current_asset`, `long_term_investment`, `ppe`, `intangible`, `other_asset`
- **`liability`**: `current_liability`, `short_term_debt`, `long_term_liability`
- **`equity`**: `paid_in_capital`, `retained_earnings`, `aoci`, `treasury_stock`, `dividends_draws`
- **`income`**: `operating_revenue`, `non_operating_revenue`
- **`expense`**: `cogs`, `operating_expense`, `non_operating_expense`

### 2.3 Automatic Backfill & Defaults (`inferDefaultAccountTaxonomy`)

Existing accounts with blank taxonomy columns are automatically classified using `type`, `code`, and `name`:

- `1000 Cash`, `1100 Checking Account`, `1200 Savings Account` → `subtype = 'cash_bank'`, `cash_flow_bucket = 'cash'`.
- `2000 Credit Card`, `2100 Accounts Payable` → `subtype = 'current_liability'`, `cash_flow_bucket = 'operating'`.
- `3000 Owner's Equity` → `subtype = 'paid_in_capital'`, `cash_flow_bucket = 'financing'`.
- `3200 Retained Earnings` → `subtype = 'retained_earnings'`, `cash_flow_bucket = 'none'`.
- `treasury_stock` and `dividends_draws` subtypes (and names such as *Accumulated Depreciation*, *Allowance for Doubtful Accounts*, *Sales Discounts*) automatically default to `is_contra = 1` with inverted `normal_balance`.
- Expense accounts named *Depreciation*, *Amortization*, or *Depletion* automatically default to `is_non_cash = 1`.

### 2.4 Cost Centers / Tags (`departments` & `journal_lines.department_id`)

Added via `ensureDepartmentsSchema(db)`:

- **`departments` table**: `id`, `ledger_id` (`ON DELETE CASCADE`), `code`, `name` (`UNIQUE (ledger_id, name)` case-insensitive), `description`, `is_active`, `created_at`.
- **`journal_lines.department_id`**: nullable foreign key referencing `departments(id) ON DELETE SET NULL`, indexed via `idx_journal_lines_department`.

---

## 3. Ledger Logic & Accounting Math (`src/ledger.js`, `src/receipt-parser.js`)

### 3.1 Contra-Account Balance & Equation Invariant

Each mapped account now exposes both:

- **`balanceCents`** — signed on the account's **own** `normalSide` (`debit` or `credit`), so a contra-asset like `Accumulated Depreciation` with a `$1,000` credit displays a positive `$1,000` credit-normal balance on its own ledger.
- **`categorySignedBalanceCents`** — signed on the **category's** natural side (`debit - credit` for `asset`/`expense`; `credit - debit` for `liability`/`equity`/`income`), which equals `-balanceCents` for contra accounts.

Because of this separation:

- **Parent Roll-ups (`buildAccountTreeList`)**: A debit-normal parent `1500 Property, Plant & Equipment` with child `1510 Equipment` (`Dr $10,000`) and contra child `1590 Accumulated Depreciation` (`Cr $1,000`) automatically rolls up to **Net PP&E = `$9,000`**.
- **Summary Totals (`getSummary`)**: Category totals (`assetsCents`, `liabilitiesCents`, `equityCents`, `incomeCents`, `expensesCents`) sum `categorySignedBalanceCents`, guaranteeing that `Assets === Liabilities + Equity + Net Income` holds identically across all 5 contra types.
- **Opening Balances (`getOpeningBalances`, `saveOpeningBalances`)**: Uses `accountRowIsDebitNormal(account)` so entering a positive opening balance on a contra account posts to its true normal side (e.g., Credit for `Accumulated Depreciation`, Debit for `Owner Draws`).

### 3.2 Soft-Archiving Guardrails

- **Posting Protection**: `createJournalEntry`, `createItemizedExpense`, and `saveOpeningBalances` reject new postings to any account where `is_active = 0` (`400 Bad Request`).
- **Hierarchy Integrity**:
  - Cannot archive a parent account while it has active sub-accounts (`409 Conflict`).
  - Cannot create a sub-account under an archived parent, or restore a child account while its parent is still archived (`409 Conflict`).
- **OCR Categorizer (`src/receipt-parser.js` & `getCategorizationHistory`)**: Filters out archived accounts (`is_active = 1`) so receipt OCR never suggests retired categories.
- **Voiding History Preserved**: Voiding a previously posted entry that referenced an account archived later remains permitted so historical corrections stay possible.

### 3.3 Cost Centers / Tags Lifecycle

- Full CRUD + archive methods on `createLedger`: `listDepartments`, `createDepartment`, `updateDepartment`, `deleteDepartment`.
- `listDepartments` returns `usageCount` (number of `journal_lines` referencing each tag).
- Deleting a referenced tag returns `409 Conflict` with guidance to archive it instead; archived tags remain visible on historical entries but cannot be attached to new postings.
- `createJournalEntry` supports per-line `departmentId`; `createItemizedExpense` supports entry-level `departmentId` applied to the expense lines; `voidJournalEntry` preserves `department_id` on every reversing line so departmental totals net cleanly to zero when an entry is voided.

---

## 4. API Changes (`src/app.js`)

- **`GET /api/state`** (via `buildStatePayload`): Now includes:
  - `departments`: array of cost centers/tags for the active ledger (with `usageCount`).
  - `accountMeta`: `{ subtypesByType, subtypeLabels, cashFlowBuckets }` so the frontend stays synchronized with server taxonomy rules.
- **`POST /api/accounts` & `PATCH /api/accounts/:id`**: Accept `subtype`, `isContra`, `cashFlowBucket`, `isNonCash`, and (`PATCH`) `isActive`.
- **New Cost Center / Tag Endpoints**:
  - `GET /api/departments` (`ledger.view`)
  - `POST /api/departments` (`accounts.manage`)
  - `PATCH /api/departments/:id` (`accounts.manage`)
  - `DELETE /api/departments/:id` (`accounts.manage`)

---

## 5. Frontend UI Changes (`public/index.html`, `public/app.js`, `public/styles.css`)

- **Add Account Form**: Added dynamic **Classification / Subtype** dropdown (filtered live by selected Type), **Cash Flow Bucket** selector, **Contra account** checkbox (auto-checks for `Treasury Stock` / `Dividends & Draws`), and **Non-cash expense** checkbox (visible for Expense accounts).
- **Edit Account Modal (`#edit-account-dialog`)**: Exposes Subtype, Cash Flow Bucket, Contra, Non-cash expense, and **Active (allow postings)** toggle.
- **Chart of Accounts & Trial Balance Table**:
  - Displays Classification/Subtype subtitles under each type badge.
  - Shows **Contra (DR/CR)**, **Non-cash**, and **Archived** badges.
  - Added **Show archived** toggle (`#accounts-show-archived`) and one-click **Archive / Restore** row action buttons.
  - Archived accounts are excluded from new transaction dropdowns and Opening Balances (unless an opening draft already exists), while staying selectable in the Journal Ledger filter (`(Archived)` suffix).
- **Cost Centers & Tags Card (`#departments-card`)**: Added below the Chart of Accounts table to add, archive/restore, or delete unused tags.
- **Transactions & Journal Ledger**:
  - Optional **Cost Center / Tag** dropdown appears on `#quick-tx-form` and in the Journal Ledger filter bar only when tags exist in the active ledger (keeping tag-free personal books uncluttered).
  - Tagged journal lines and Account Ledger rows display an inline tag pill (`.badge-dept`) and are searchable in Journal Ledger search.

---

## 6. Verification

- **Unit Tests (`test/ledger.test.js`)**: Added `Phase 1 account taxonomy, contra-account math, archiving, and cost center tags work end-to-end` — all **25 unit tests** pass (`0` failures), verifying:
  - Default taxonomy inference & backfill.
  - Contra-asset Net PP&E roll-ups (`Equipment $10,000 − Accumulated Depreciation $1,000 = $9,000`).
  - Contra-income (`Sales Discounts`) and contra-equity (`Owner Draws`) accounting equation invariance (`Assets == Liabilities + Equity + Net Income`).
  - Soft-archive/restore guardrails across parent/child hierarchies and posting endpoints.
  - Cost center tagging on itemized & standard entries, reversal preservation on void, and archive/delete constraints.
- **Live Server & Browser Verification**:
  - Confirmed `data/ledger.db` migrated cleanly on server restart.
  - Verified live on `http://localhost:3000/` (Chart of Accounts tab): dynamic subtype switching, table badges/subtitles, Edit Account modal fields, Cost Centers card, and zero console/network errors.
