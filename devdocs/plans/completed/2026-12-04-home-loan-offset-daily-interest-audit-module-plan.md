# Home Loan & Offset Daily Interest Audit Module — Implementation Plan

## 1. Objective & Problem Statement

When a mortgage lender reports only a lump-sum monthly interest charge rather than a day-by-day breakdown, it is difficult to verify whether daily interest accruals accurately reflect:
- Daily home loan principal movements (repayments, redraws, capitalized interest),
- Daily offset account balances and offset contract terms,
- Interest rate changes and day-count rules (`365`, `366`, or `actual_365_366`), and
- Transaction cutoff/posting timing rules.

This plan defines a **shadow calculation and reconciliation layer** built on top of the authoritative double-entry ledger in `entry` (`catalog.db` and per-system SQLite databases) so you can inspect day-by-day interest calculations in a grid, compare expected period totals against actual statement charges, and detect or audit variances.

---

## 2. Core Design Principles

1. **Authoritative General Ledger (`entries`, `entry_lines`, `accounts`):**
   - Remains the single source of truth for actual cash/bank balances, loan principal (`2200`), offset/savings account(s) (`1100` / `1200`), and interest expense (`5210`).
   - Shadow schedules never silently mutate historical posted journal entries.
2. **Deterministic Shadow Timeline:**
   - Reconstructs daily balances for each calendar date $t$ from posted journal lines affecting the configured loan and offset accounts, combined with configured rate periods and offset terms.
3. **Full Formula Transparency:**
   - Every day and period exposes exact intermediate inputs and arithmetic so you can verify why a number equals what it does.
4. **Two-Way Traceability:**
   - **Forward:** Ledger journal lines $\rightarrow$ daily balance timeline $\rightarrow$ expected daily interest $\rightarrow$ statement period roll-up.
   - **Backward:** Statement variance or day row $\rightarrow$ active rate rule, offset terms, and underlying ledger entry IDs.

---

## 3. Calculation Rules & Mathematical Model

For each calendar date $t$ in a schedule range:

1. **Loan & Offset Balances:**
   - Reconstruct daily loan principal $P_t$ from posted movements on the configured loan liability account (`2200` or selected loan account).
   - For each active offset link $k$ on date $t$ with offset ratio $w_k \in [0, 1]$, determine offset balance $O_{k,t}$ from its linked ledger account (`1100` / `1200` / configured offset account(s)).
   - Apply cutoff handling (`same_day` vs. `next_business_day`) consistently according to facility settings.

2. **Qualifying Offset & Net Interest-Bearing Principal:**
   $$\text{Qualifying Offset}_t = \sum_{k} \bigl(w_k \cdot O_{k,t}\bigr)$$
   - When `offset_cap_mode = 'cap_at_loan'` (standard mortgage behavior):
     $$\text{Net Principal}_t = \max\bigl(0,\; P_t - \text{Qualifying Offset}_t\bigr)$$
   - When `offset_cap_mode = 'allow_negative_net'` (diagnostic/alternative mode):
     $$\text{Net Principal}_t = P_t - \text{Qualifying Offset}_t$$

3. **Daily Rate & Expected Daily Interest:**
   - Resolve active annual interest rate $r_t$ (as a decimal, e.g., `0.0614` for `6.14%`) from `loan_rate_periods` for date $t$.
   - Resolve `day_divisor` $D_t$:
     - `365`: fixed `365`
     - `366`: fixed `366`
     - `actual_365_366`: `366` if year($t$) is a leap year, else `365`
   - Compute daily interest:
     $$\text{Daily Rate}_t = \frac{r_t}{D_t}$$
     $$\text{Expected Interest}_t = \text{Net Principal}_t \times \text{Daily Rate}_t$$

4. **Statement Period Reconciliation & Variance:**
   - For a statement window $[t_{\text{start}}, t_{\text{end}}]$, aggregate expected daily interest across all dates in the window:
     $$\text{Expected Period Interest} = \sum_{t = t_{\text{start}}}^{t_{\text{end}}} \text{Expected Interest}_t$$
     *(Support both unrounded daily sum and cent-rounded daily sum comparison so rounding differences are visible rather than hidden.)*
   - Compare against `actual_interest_charged` recorded from the bank statement:
     $$\text{Variance} = \text{Actual Interest Charged} - \text{Expected Period Interest}$$
   - Classify status (`matched`, `variance_flagged`, `unreconciled`) against a configurable tolerance threshold (e.g., `$0.02`).

---

## 4. SQLite Schema & Data Model

Add the following tables to each per-system SQLite database (with idempotent `CREATE TABLE IF NOT EXISTS` and column checks matching existing schema initialization):

### `loan_facilities`
- `id` (INTEGER PRIMARY KEY)
- `name` (TEXT NOT NULL)
- `loan_account_id` (INTEGER NOT NULL REFERENCES `accounts(id)`)
- `interest_expense_account_id` (INTEGER NOT NULL REFERENCES `accounts(id)`)
- `accrual_liability_account_id` (INTEGER REFERENCES `accounts(id)`)
- `interest_method` (TEXT NOT NULL DEFAULT `'daily_reducing'`) — `'daily_reducing' | 'interest_only_daily'`
- `capitalization_mode` (TEXT NOT NULL DEFAULT `'monthly_statement'`) — `'monthly_statement' | 'daily_accrual'`
- `day_count_basis` (TEXT NOT NULL DEFAULT `'365'`) — `'365' | '366' | 'actual_365_366'`
- `offset_cap_mode` (TEXT NOT NULL DEFAULT `'cap_at_loan'`) — `'cap_at_loan' | 'allow_negative_net'`
- `cutoff_mode` (TEXT NOT NULL DEFAULT `'same_day'`) — `'same_day' | 'next_business_day'`
- `rounding_mode` (TEXT NOT NULL DEFAULT `'half_up_cent'`) — `'half_up_cent' | 'unrounded_sum'`
- `variance_tolerance_cents` (INTEGER NOT NULL DEFAULT `2`)
- `created_at` (TEXT NOT NULL)
- `updated_at` (TEXT NOT NULL)

### `loan_rate_periods`
- `id` (INTEGER PRIMARY KEY)
- `facility_id` (INTEGER NOT NULL REFERENCES `loan_facilities(id)` ON DELETE CASCADE)
- `effective_date` (TEXT NOT NULL) — ISO date `YYYY-MM-DD`
- `annual_rate_pct` (REAL NOT NULL) — e.g., `6.14`
- `rate_type` (TEXT NOT NULL DEFAULT `'variable'`) — `'variable' | 'fixed' | 'split'`
- `notes` (TEXT NOT NULL DEFAULT `''`)

### `loan_offset_links`
- `id` (INTEGER PRIMARY KEY)
- `facility_id` (INTEGER NOT NULL REFERENCES `loan_facilities(id)` ON DELETE CASCADE)
- `offset_account_id` (INTEGER NOT NULL REFERENCES `accounts(id)`)
- `offset_ratio` (REAL NOT NULL DEFAULT `1.0`) — `1.0` for 100% offset, `0.5` for 50%, etc.
- `active_from` (TEXT) — optional ISO start date `YYYY-MM-DD`
- `active_to` (TEXT) — optional ISO end date `YYYY-MM-DD`
- `is_primary` (INTEGER NOT NULL DEFAULT `1`)
- `notes` (TEXT NOT NULL DEFAULT `''`)

### `loan_statements`
- `id` (INTEGER PRIMARY KEY)
- `facility_id` (INTEGER NOT NULL REFERENCES `loan_facilities(id)` ON DELETE CASCADE)
- `period_start` (TEXT NOT NULL) — inclusive `YYYY-MM-DD`
- `period_end` (TEXT NOT NULL) — inclusive `YYYY-MM-DD`
- `statement_date` (TEXT NOT NULL) — `YYYY-MM-DD`
- `actual_interest_charged` (REAL NOT NULL)
- `actual_fees_charged` (REAL NOT NULL DEFAULT `0`)
- `actual_repayments_total` (REAL NOT NULL DEFAULT `0`)
- `closing_loan_balance` (REAL)
- `closing_offset_balance` (REAL)
- `expected_interest_total` (REAL)
- `variance_amount` (REAL)
- `status` (TEXT NOT NULL DEFAULT `'unreconciled'`) — `'unreconciled' | 'matched' | 'variance_flagged'`
- `notes` (TEXT NOT NULL DEFAULT `''`)

### `loan_daily_schedules`
- `id` (INTEGER PRIMARY KEY)
- `facility_id` (INTEGER NOT NULL REFERENCES `loan_facilities(id)` ON DELETE CASCADE)
- `schedule_date` (TEXT NOT NULL) — `YYYY-MM-DD`
- `rate_period_id` (INTEGER REFERENCES `loan_rate_periods(id)`)
- `annual_rate_pct` (REAL NOT NULL)
- `opening_loan_balance` (REAL NOT NULL)
- `loan_movements` (REAL NOT NULL)
- `closing_loan_balance` (REAL NOT NULL)
- `opening_offset_balance` (REAL NOT NULL)
- `offset_movements` (REAL NOT NULL)
- `closing_offset_balance` (REAL NOT NULL)
- `qualifying_offset_balance` (REAL NOT NULL)
- `net_principal` (REAL NOT NULL)
- `day_divisor` (INTEGER NOT NULL)
- `daily_factor` (REAL NOT NULL)
- `expected_interest` (REAL NOT NULL)
- `cumulative_period_interest` (REAL NOT NULL)
- `source_entry_ids_json` (TEXT NOT NULL DEFAULT `'[]'`)
- `computed_at` (TEXT NOT NULL)

---

## 5. Audit Grid & Inspection UI Design

Provide a dedicated **Loan & Offset Audit** section/view with:

1. **Facility & Terms Header:**
   - Select loan facility, view linked loan account (`2200`), interest expense account (`5210`), offset account(s), rate history, and calculation assumptions (`365` / `366` / `actual_365_366`, `offset_ratio`, `cutoff_mode`).
2. **Statement Period Summary & Reconciliation Card:**
   - Choose a statement period or custom date range (`period_start` to `period_end`).
   - Display:
     - **Expected Interest Total** (sum of daily expected interest)
     - **Actual Statement Interest Charged**
     - **Variance ($ and %)** with clear status badge (`Matched` vs. `Variance Flagged`)
     - **Average Daily Offset Balance** and **Average Net Principal**
   - Action button to log/update a statement and run reconciliation.
3. **Day-by-Day Audit Grid:**
   - Columns:
     - `Date`
     - `Rate (%)`
     - `Loan Balance`
     - `Offset Balance`
     - `Qualifying Offset`
     - `Net Principal`
     - `Daily Rate / Formula`
     - `Daily Interest`
     - `Running Total`
   - Quick filters:
     - `All Days in Period`
     - `Balance or Rate Change Days Only`
   - Expandable/inspectable row drawer or modal showing exact formula breakdown and linked ledger entry IDs for that date.
4. **Assumption Comparison ("What-If" Check):**
   - Ability to preview how switching `day_count_basis` (`365` vs. `actual_365_366`), `cutoff_mode` (`same_day` vs. `next_business_day`), or `offset_ratio` changes expected period interest when investigating a statement discrepancy.

---

## 6. Phased Implementation Roadmap

### Phase 1: Pure Calculation Engine & Schema
- Create SQLite tables (`loan_facilities`, `loan_rate_periods`, `loan_offset_links`, `loan_statements`, `loan_daily_schedules`).
- Implement pure calculation functions:
  - `buildDailyBalanceTimeline({ entries, startDate, endDate, cutoffMode })`
  - `computeExpectedDailyInterest({ timelineRow, ratePeriod, offsetLinks, dayCountBasis, offsetCapMode })`
  - `generateLoanSchedule({ facilityConfig, ratePeriods, offsetLinks, entries, startDate, endDate })`
  - `reconcileStatementPeriod({ scheduleRows, actualInterestCharged, toleranceCents })`
- Add unit tests covering:
  - Offset reducing interest-bearing principal (`100%` and partial `offset_ratio`)
  - Offset exceeding loan balance (`cap_at_loan` vs. `allow_negative_net`)
  - Mid-period interest rate changes
  - Leap-year (`366` vs. `365` vs. `actual_365_366`) calculations
  - Statement variance detection

### Phase 2: Backend Service & API Endpoints
- Wire schedule generation and statement reconciliation into backend model/controller/route layers.
- Recompute or mark stale `loan_daily_schedules` when ledger entries on linked loan/offset accounts are created, updated, or deleted, or when rate/offset configurations change.
- Add endpoints to:
  - Create/update loan facilities, rate periods, and offset links
  - Compute and fetch daily schedule rows for a date range or statement period
  - Record bank statement figures and compute/persist reconciliation variance

### Phase 3: Frontend Audit Grid & Reconciliation Workbench
- Build UI components for:
  - Facility, rate period, and offset link configuration
  - Statement entry and period variance summary
  - Filterable day-by-day audit grid with formula/calculation inspection and linked journal references
  - Assumption comparison view for diagnosing discrepancies

### Phase 4: Backfill & Ongoing Monthly Audit Workflow
- Backfill historical opening balances, loan/offset transactions, rate changes, and prior monthly statements.
- Reconcile each new monthly bank statement upon arrival and log/investigate any variance against `5210 Home Loan Interest`.