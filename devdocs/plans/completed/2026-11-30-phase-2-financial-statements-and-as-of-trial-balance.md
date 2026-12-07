# Phase 2 Implementation: Financial Statements & As-Of Trial Balance

- **Date:** 2026-11-30
- **Commit:** `284c2dc` (`Implement Phase 2: financial statements (Balance Sheet, Income Statement, Cash Flow, Equity) and As-Of Trial Balance`)
- **Scope:** Full GAAP reporting suite from the prioritized accountancy roadmap (AccountingCoach Sections 14–18), built directly on Phase 1's account taxonomy, contra-account math, cash-flow buckets, and cost-center tags.

---

## 1. Overview

Prior to Phase 2, **Entry** showed live summary KPI cards, a live Chart of Accounts Trial Balance, and per-account registers, but had no date-ranged or formal financial statements. Phase 2 adds a dedicated financial reporting engine (`src/reports.js`), five authenticated API endpoints (`src/app.js`), and a full **Reports** tab (`public/reports.js`, `public/index.html`, `public/styles.css`) supporting:

1. **Classified Balance Sheet** *(Point-in-Time + Comparative)*
2. **Income Statement / P&L** *(Multiple-Step & Single-Step + Comparative + Cost Center / Tag Filter)*
3. **Statement of Cash Flows — Indirect Method** *(Operating, Investing, Financing + ΔCash Reconciliation + Supplemental Disclosures)*
4. **Statement of Owner's / Stockholders' Equity** *(Roll-Forward Matrix)*
5. **As-Of Trial Balance** *(Unadjusted, Adjusted, and Post-Closing modes)*

All statements compute directly from integer-cent posted `journal_lines`, respect hierarchical sub-accounts without double-counting, and support account drill-down (clicking any account opens its full Account Ledger modal), CSV export, and clean print/PDF formatting.

---

## 2. Financial Reporting Engine (`src/reports.js`)

Exported via `createReports(db, ledger)`.

### 2.1 As-Of Trial Balance (`getTrialBalance`)

- Aggregates all posted `journal_lines` with `je.entry_date <= asOf` per account and computes net **Debit** (`max(0, debit - credit)`) and **Credit** (`max(0, credit - debit)`) balances.
- Supports three reporting modes:
  - `post_closing` (default): includes all entries through `asOf`, including year-end closing entries.
  - `adjusted`: excludes `closing` entries dated within the active fiscal year up to `asOf`, showing pre-close revenue and expense balances even after a year-end close.
  - `unadjusted`: additionally excludes `adjusting` entries (preparing for Phase 5).
- Verifies `totalDebitCents === totalCreditCents && totalNetDebitCents === totalNetCreditCents`.

### 2.2 Classified Balance Sheet (`getBalanceSheet`)

- Groups permanent Balance Sheet accounts (`asset`, `liability`, `equity`) using Phase 1 `subtype` and `categorySignedBalanceCents` (so contra accounts automatically subtract from their section):
  - **Assets:** `Current Assets` (`cash_bank`, `short_term_investment`, `current_asset`), `Long-Term Investments`, `Property, Plant & Equipment (Net)` (gross PP&E minus `Accumulated Depreciation`), `Intangible Assets`, `Other Noncurrent Assets`.
  - **Liabilities:** `Current Liabilities` (`current_liability`, `short_term_debt`), `Noncurrent / Long-Term Liabilities`.
  - **Equity:** `paid_in_capital`, `retained_earnings`, `aoci`, `treasury_stock` (contra), `dividends_draws` (contra).
- **Dynamic Interim Net Income:** Sums all unclosed temporary `income` and `expense` accounts through `asOf` and injects a virtual **`Current Period Net Income (Unclosed)`** row into Equity whenever non-zero. After a year-end close transfers P&L to `3200 Retained Earnings`, unclosed net income drops to `$0` automatically, guaranteeing `Total Assets === Total Liabilities + Total Equity` on every interim and post-close date.
- **Metrics & Comparative Mode:** Computes **Working Capital** (`Current Assets − Current Liabilities`), **Current Ratio**, and optional side-by-side `compareAsOf` columns with dollar change and percent change.

### 2.3 Income Statement / P&L (`getIncomeStatement`)

- Filters posted entries within `[startDate, endDate]`, **excluding `entry_type = 'closing'`** so closed fiscal years still report accurate historical revenue and expenses.
- Supports optional `departmentId` filtering (Phase 1 Cost Centers / Tags) to generate a departmental P&L.
- **Multiple-Step Format (`format = 'multi'`):**
  1. `Operating Revenues` (net of contra-revenues such as `Sales Discounts`)
  2. `− Cost of Goods Sold (COGS)` = **Gross Profit** (with **Gross Margin %**)
  3. `− Operating Expenses` = **Operating Income**
  4. `+ Non-Operating Revenues & Gains − Non-Operating Expenses & Losses` = **Net Income**
- **Single-Step Format (`format = 'single'`):** Combines all revenues/gains minus all expenses/losses, matching Multi-Step Net Income identically.
- Supports optional `compareStartDate` / `compareEndDate` prior-period comparison columns with `$` and `%` variance.

### 2.4 Statement of Cash Flows — Indirect Method (`getCashFlowStatement`)

Reconciles beginning cash (`< startDate`) to ending cash (`<= endDate`) across all accounts with `cash_flow_bucket = 'cash'`:

- **Operating Activities (CFO):**
  - Starts with period **Net Income (Loss)** (excluding `closing` entries).
  - **Adds back non-cash expenses** (`is_non_cash = 1`, e.g., `Depreciation Expense`). To prevent double-counting, the offsetting credit to contra-PP&E / contra-intangible accounts (e.g., `Accumulated Depreciation`) on the same non-cash entry is excluded from Investing Activities.
  - **Adjusts for Operating Working Capital changes** (`cash_flow_bucket = 'operating'`): asset increases reduce cash (`credit - debit < 0`); liability increases add cash (`credit - debit > 0`).
- **Investing Activities (CFI):** Cash flows from `cash_flow_bucket = 'investing'` accounts (e.g., PP&E purchases/sales, long-term investments).
- **Financing Activities (CFF):** Cash flows from `cash_flow_bucket = 'financing'` accounts — explicitly including `short_term_debt` (Short-Term Loans Payable), long-term debt, owner capital contributions, treasury stock, and dividends/owner draws per AccountingCoach Section 17.
- **Non-Cash Investing & Financing Exchanges:** Pure Balance Sheet entries touching zero cash accounts and zero P&L accounts between `investing` and `financing` (e.g., acquiring equipment by issuing stock or signing a note) are automatically excluded from CFI/CFF and surfaced under **Supplemental Disclosures**.
- **Supplemental Disclosures:** Tracks `Cash Paid for Interest`, `Cash Paid for Income Taxes`, and `Non-Cash Investing & Financing Activities`.
- **Reconciliation Invariant:** Asserts `CFO + CFI + CFF === Ending Cash − Beginning Cash` (`reconciliation.isReconciled`).

### 2.5 Statement of Owner's / Stockholders' Equity (`getEquityStatement`)

- Builds a columnar roll-forward matrix across active equity buckets (`Paid-In / Owner Capital`, `Retained Earnings`, `AOCI`, `Treasury Stock`, `Dividends / Draws`, and `Total Equity`):
  1. `Beginning Balance` (including any prior-period unclosed net income rolled into Beginning Retained Earnings)
  2. `Net Income (Loss)` (period P&L rolled into Retained Earnings)
  3. `Owner Contributions / Stock Issued`
  4. `Dividends / Owner Draws`
  5. `Treasury Stock, AOCI & Other Adjustments`
  6. `Ending Balance` (matches Balance Sheet Total Equity as of `endDate`)

---

## 3. API Endpoints (`src/app.js`)

All endpoints require authentication (`requireAuth`) and `ledger.view` permission, and honor `?ledgerId=`:

| Endpoint | Query Parameters |
| --- | --- |
| `GET /api/reports/balance-sheet` | `asOf`, `compareAsOf` |
| `GET /api/reports/income-statement` | `startDate`, `endDate`, `format` (`multi`\|`single`), `compareStartDate`, `compareEndDate`, `departmentId` |
| `GET /api/reports/cash-flow` | `startDate`, `endDate` |
| `GET /api/reports/equity` | `startDate`, `endDate` |
| `GET /api/reports/trial-balance` | `asOf`, `mode` (`post_closing`\|`adjusted`\|`unadjusted`) |

---

## 4. Frontend UI (`public/index.html`, `public/reports.js`, `public/app.js`, `public/styles.css`)

- **Reports Tab (`button[data-tab="reports"]`, `#panel-reports`)**: Added alongside Transactions, Chart of Accounts, and Journal Ledger.
- **Segmented Statement Switcher**: Instant switching across `Balance Sheet`, `Income Statement`, `Cash Flow`, `Equity`, and `Trial Balance`.
- **Interactive Controls**:
  - Period presets (`This Month`, `Last Month`, `This Quarter`, `Calendar YTD`, `Current Fiscal Year`, `Last Calendar Year`, `Custom`) plus `From` / `To` / `As Of Date` pickers.
  - Contextual controls: `Multiple-Step` / `Single-Step` format and `Cost Center / Tag` filter on Income Statement; `Compare prior` toggle on Balance Sheet & Income Statement; `Post-Closing` / `Adjusted` / `Unadjusted` mode on Trial Balance.
- **Account Drill-Down**: Clicking any account line inside a financial statement opens Entry's **Account Ledger** register modal for that account.
- **Export & Print**:
  - **Export CSV (`#report-export-csv`)**: Downloads the rendered statement table as an RFC-4180 escaped `.csv` file.
  - **Print / PDF (`#report-print`)**: Uses dedicated `@media print` CSS rules hiding topbar, tabs, controls, and toasts so browser print / Save as PDF produces a clean standalone financial statement.

---

## 5. Verification

- **Unit Tests (`test/ledger.test.js`)**: Added `Phase 2 financial statements (Balance Sheet, Income Statement, Indirect Cash Flow, Equity, As-Of Trial Balance) satisfy all GAAP invariants` — all **26 unit tests** pass (`0` failures), verifying:
  - Classified Balance Sheet interim & post-close equation balance (`Assets === Liabilities + Equity`), Net PP&E (`$13,000 − $1,000 = $12,000`), Working Capital, and comparative columns.
  - Multiple-Step (`Net Operating Revenue`, `COGS`, `Gross Profit`, `Operating Income`, `Net Income`) agreement with Single-Step, Cost Center tag filtering, and stability after Year-End Close.
  - Indirect Cash Flow Statement reconciliation (`CFO + CFI + CFF === Ending Cash − Beginning Cash`), Depreciation non-cash add-back without double-counting `Accumulated Depreciation`, Short-Term Loan in Financing, non-cash Equipment-for-Equity exchange in Supplemental Disclosures, and Cash Paid for Interest.
  - Statement of Equity roll-forward matching Balance Sheet Total Equity.
  - As-Of Trial Balance (`adjusted` vs `post_closing`) before and after Year-End Close.
- **Live Browser Verification (`http://localhost:3000/`)**: Verified all 5 statements, comparative mode, Single/Multi-Step format toggle, Trial Balance modes, Export CSV and Print buttons, with zero console errors and zero failed network requests.
