# Phase 6 Implementation: Monthly Fiscal Periods (`OPEN` / `SOFT_CLOSED` / `CLOSED`) & Closing Checklist

- **Date:** 2026-11-30
- **Commit:** `7b24b01` (`Implement Phase 6: monthly fiscal periods (open/soft-closed/closed), closing checklist, and upgraded year-end close`)
- **Scope:** Monthly fiscal period lifecycle management (`open` → `soft_closed` → `closed`), standardized per-period closing checklists with task dependencies and relative due dates, and upgraded Year-End Close from the prioritized accountancy roadmap (AccountingCoach Section 19).

---

## 1. Overview

Phase 6 upgrades Entry's single global `lock_through_date` control into full monthly fiscal period lifecycle management (`src/periods.js`) paired with guided closing checklists (`closing_tasks`) and an upgraded Year-End Close workflow:

- **`open`**: All permitted entries are allowed.
- **`soft_closed`**: Routine entries (`standard`, `opening`, `reversal`) are blocked with `423 Locked`; only `adjusting` and `closing` entries posted by users holding `period.lock` or `period.close_year` are allowed.
- **`closed`**: Permanently immutable (`423 Locked` for all entry types, including adjusting entries). Reopening requires `period.close_year` and is blocked (`409 Conflict`) once the enclosing fiscal year has been formally closed.

---

## 2. Database Schema & Migrations (`src/db.js`)

Added via idempotent migration `ensurePhase6FiscalPeriodsSchema(db)`:

### 2.1 `fiscal_periods` Table

| Column | Type & Constraints | Purpose |
| --- | --- | --- |
| `id` | `INTEGER PRIMARY KEY AUTOINCREMENT` | Period ID |
| `ledger_id` | `INTEGER NOT NULL REFERENCES ledgers(id) ON DELETE CASCADE` | Active bookkeeping system |
| `fiscal_year` | `INTEGER NOT NULL CHECK (fiscal_year BETWEEN 1990 AND 2099)` | Fiscal year label (calendar year of fiscal year end) |
| `period_number` | `INTEGER NOT NULL CHECK (period_number BETWEEN 1 AND 12)` | Period `1..12` |
| `label` | `TEXT NOT NULL` | Display label (e.g. `Jan 2026`, `Jul 2025`) |
| `start_date` / `end_date` | `TEXT NOT NULL` | Inclusive calendar bounds (`YYYY-MM-DD`, leap-year safe) |
| `status` | `TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'soft_closed', 'closed'))` | Period lifecycle state |
| `closed_by_user_id` / `closed_by_username` / `closed_at` | `INTEGER` / `TEXT` / `TEXT` | Audit metadata for soft/hard close |
| `notes` | `TEXT NOT NULL DEFAULT ''` | Optional period notes |
| `UNIQUE (ledger_id, fiscal_year, period_number)` | — | One row per period per fiscal year |

### 2.2 `closing_tasks` Table

| Column | Type & Constraints | Purpose |
| --- | --- | --- |
| `id` | `INTEGER PRIMARY KEY AUTOINCREMENT` | Task ID |
| `period_id` | `INTEGER NOT NULL REFERENCES fiscal_periods(id) ON DELETE CASCADE` | Owning fiscal period |
| `ledger_id` | `INTEGER NOT NULL REFERENCES ledgers(id) ON DELETE CASCADE` | Active bookkeeping system |
| `sort_order` | `INTEGER NOT NULL DEFAULT 0` | Display order |
| `title` | `TEXT NOT NULL` | Checklist task title |
| `category` | `TEXT NOT NULL DEFAULT 'general'` | `reconciliation`, `recurring`, `adjusting`, `review`, `close`, `general` |
| `action_link` | `TEXT NOT NULL DEFAULT ''` | Deep link key (`reconcile`, `recurring`, `adjusting`, `trial_balance`, `soft_close`, `hard_close`, `year_end_close`) |
| `owner_user_id` | `INTEGER REFERENCES users(id) ON DELETE SET NULL` | Optional task owner |
| `relative_due_day` | `INTEGER NOT NULL DEFAULT 1` | Target completion offset (e.g. `Close + 2` .. `Close + 6`) |
| `depends_on_task_id` | `INTEGER REFERENCES closing_tasks(id) ON DELETE SET NULL` | Prerequisite task within the same period |
| `status` | `TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'in_progress', 'completed', 'skipped'))` | Task state |
| `completed_by_user_id` / `completed_by_username` / `completed_at` | `INTEGER` / `TEXT` / `TEXT` | Completion audit stamp |

---

## 3. Fiscal Period Engine & Upgraded Year-End Close (`src/periods.js`, `src/ledger.js`, `src/recurring.js`)

### 3.1 Period Enforcement (`src/ledger.js`, `src/recurring.js`)

- Upgraded `assertDateNotLocked(ledger, dateIso, { entryType, actor })` to enforce both the global `lock_through_date` and the monthly `fiscal_periods` status across `createJournalEntry`, `createSimpleTransaction`, `saveOpeningBalances`, `voidJournalEntry`, and `recurring.postDueAutoReversals`.
- `soft_closed` blocks routine entries (`423 Locked`) while permitting `adjusting` and `closing` entries for actors with `period.lock` or `period.close_year`.
- `closed` blocks all mutations (`423 Locked`).

### 3.2 Period & Checklist Engine (`src/periods.js`)

Exported via `createPeriods(db, ledger)`:

- **`ensureFiscalYearPeriods(ledgerId, fiscalYear)`**: Lazily seeds all 12 monthly periods respecting `ledger.fiscalYearStartMonth` (Jan–Dec, Jul–Jun, Apr–Mar, etc.) plus a 7-step standard GAAP closing checklist per period:
  1. Reconcile Bank & Credit Card Accounts (`Close + 2`)
  2. Post Due Recurring & Formula Templates (`Close + 3`)
  3. Post Day-1 Auto-Reversing Accruals (`Close + 3`)
  4. Record Period-End Adjusting Entries (`Close + 4`, depends on #1)
  5. Review Adjusted Trial Balance & Financial Statements (`Close + 5`, depends on #4)
  6. Soft-Close Period for Final Management Review (`Close + 5`, depends on #5)
  7. Hard-Close & Lock Accounting Period — or `Run Year-End Close & Lock Fiscal Year` on Period 12 (`Close + 6`, depends on #6)
- **`setPeriodStatus(periodId, { status, notes }, ledgerId, actor)`**: Enforces RBAC (`period.lock` / `period.close_year`) and blocks reopening periods covered by a completed fiscal year close (`409 Conflict`).
- **`createClosingTask` / `updateClosingTask` / `deleteClosingTask`**: Enforces prerequisite completion (`409 Conflict` if a dependent task is checked off before its prerequisite is `completed` or `skipped`).

### 3.3 Upgraded Year-End Close (`src/ledger.js`, `src/app.js`)

- **`computeClosingLinesForPeriod` / `previewYearEndClose` / `closeFiscalYear`**:
  - Now closes `dividends_draws` equity accounts (`a.type = 'equity' AND a.subtype = 'dividends_draws'`) into `3200 Retained Earnings` alongside `income` and `expense` accounts (transferring `Net Income − Dividends/Draws` to Retained Earnings while still recording pure `net_income_cents` on `fiscal_year_closes`).
  - Automatically marks all 12 monthly `fiscal_periods` of the closed fiscal year as `closed`.
- **`POST /api/period/close-year`**: When `postAutoReversals !== false` (checked by default in the UI), automatically invokes `recurring.postDueAutoReversals` for Day 1 of the new fiscal year and logs the count in the audit trail.

---

## 4. API Endpoints (`src/app.js`)

- Added `periodsSummary: { fiscalYear, openCount, softClosedCount, closedCount }` to `GET /api/state`.
- Added 6 endpoints honoring `?ledgerId=`:
  - `GET /api/fiscal-periods?fiscalYear=...` (`ledger.view`)
  - `GET /api/fiscal-periods/:id` (`ledger.view`)
  - `PATCH /api/fiscal-periods/:id/status` (`period.lock` / `period.close_year`, audited as `period.status_change`)
  - `POST /api/fiscal-periods/:id/tasks` (`period.lock` / `period.close_year`)
  - `PATCH /api/closing-tasks/:id` (`journal.create` / `period.lock` / `period.close_year`)
  - `DELETE /api/closing-tasks/:id` (`period.lock` / `period.close_year`)

---

## 5. Frontend UI (`public/index.html`, `public/periods.js`, `public/app.js`, `public/styles.css`, `public/settings.js`)

- **Period Controls Modal (`#period-dialog`) → Section 1: Monthly Fiscal Periods & Closing Checklist**:
  - Fiscal year switcher (`#period-fy-select`) and live status summary (`Open · Soft Closed · Closed`).
  - Responsive 12-month grid (`#fiscal-periods-grid`) with color-coded status badges and task completion progress bars.
  - Selected Period Detail panel (`#fiscal-period-detail`) with `Reopen` / `Soft Close` / `Hard Close` buttons, interactive checklist checkboxes, `Close + N` due dates, prerequisite warnings, direct quick-action links (`Bank Rec →`, `Recurring →`, `Adjusting →`, `Trial Balance →`, `Soft Close`, `Hard Close`, `Year-End Close ↓`), and an inline `+ Add Custom Closing Task` form.
- **Section 3: Year-End Close**: Added checked-by-default checkbox `Automatically post Day-1 auto-reversing accruals for the new fiscal year` (`#period-close-post-reversals`).
- **Audit Trail (`public/settings.js`)**: Added `period.status_change` (`Period Status Changed`) badge formatting.

---

## 6. Verification

- **Unit Tests (`test/ledger.test.js`)**: Added `Phase 6 monthly fiscal periods (OPEN/SOFT_CLOSED/CLOSED), closing checklist dependencies, and upgraded year-end close work end-to-end` — all **30/30** unit tests pass (`0` failures), verifying:
  - 12-period auto-seeding and 7-task checklist generation with `Close + N` due dates.
  - Prerequisite task dependency enforcement (`409 Conflict` until prerequisite completes) and custom task CRUD.
  - `SOFT_CLOSED` blocking routine entries (`423`) and clerk adjusting entries (`423`) while permitting controller/admin adjusting entries.
  - `CLOSED` blocking all entries (`423`).
  - Upgraded Year-End Close zeroing `dividends_draws` (`$1,500`) alongside Income (`$10,000`) and Expense (`$4,000`) into Retained Earnings (`+$4,500`), closing all 12 periods, and preventing reopening (`409 Conflict`).
- **Live Browser Verification (`http://localhost:3000/`)**: Verified `#period-dialog` Section 1 (`#period-fy-select`, 12-month grid `P1..P12`, detail panel switching to `P12 · Dec 2026`, 7 default tasks with due targets & quick actions) and Section 3 (`#period-close-post-reversals` checked by default) with zero console errors and zero failed network requests.
