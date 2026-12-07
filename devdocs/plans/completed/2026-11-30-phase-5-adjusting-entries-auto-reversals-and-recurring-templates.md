# Phase 5 Implementation: Adjusting Entries, Auto-Reversing Accruals & Recurring Templates

- **Date:** 2026-11-30
- **Commit:** `59e5f09` (`Implement Phase 5: adjusting entries, auto-reversing accruals, and fixed/formula recurring templates`)
- **Scope:** Adjusting Entries with GAAP guardrails, Auto-Reversing Accruals (Day 1 of next period), and Fixed & Formula-Based Recurring Journal Templates from the prioritized accountancy roadmap (AccountingCoach Sections 12, 13 & 19).

---

## 1. Overview

Phase 5 introduces formal period-end adjusting entries (`entry_type = 'adjusting'`), automatic Day-1 accrual reversals (`entry_type = 'reversal'`), and a scheduled recurring-entry engine (`src/recurring.js`) supporting both **fixed-amount** templates (e.g., monthly rent or subscriptions) and **formula-based** templates (e.g., `Bad Debts = 0.2% × Monthly Sales`).

Because Phase 2's Trial Balance (`reports.getTrialBalance(..., { mode: 'unadjusted' })`) already excludes `entry_type = 'adjusting'`, Phase 5 immediately brings **Unadjusted vs. Adjusted Trial Balance** comparisons to life without any breaking changes to existing reports.

---

## 2. Database Schema & Migrations (`src/db.js`)

Added to fresh database initialization and applied to existing databases via idempotent migration `ensurePhase5JournalAndRecurringSchema(db)`:

### 2.1 `journal_entries` Table Extensions

Upgrades existing `journal_entries` tables (rebuilding safely with foreign-key checks toggled when needed to widen the `entry_type` `CHECK` constraint):

| Column | Type & Constraints | Purpose |
| --- | --- | --- |
| `entry_type` | `TEXT NOT NULL CHECK (entry_type IN ('opening', 'standard', 'adjusting', 'reversal', 'closing'))` | Adds first-class `'adjusting'` entry type |
| `adjusting_category` | `TEXT` | Optional GAAP classification (`accrued_expense`, `accrued_revenue`, `deferred_expense`, `deferred_revenue`, `depreciation`, `other`) |
| `auto_reverse` | `INTEGER NOT NULL DEFAULT 0 CHECK (auto_reverse IN (0, 1))` | Flags an accrual for automatic Day-1 reversal |
| `reverse_date` | `TEXT` | Target reversal date (`YYYY-MM-DD`, defaults to 1st of next calendar month) |
| `auto_reversed_by_entry_id` | `INTEGER REFERENCES journal_entries(id)` | Links an accrual to its posted reversal entry without marking it voided |

> **Design Note:** Auto-reversing an accrual sets `auto_reversed_by_entry_id` rather than `voided_by_entry_id`, because a Day-1 accrual reversal is normal period-opening accounting rather than an error correction.

### 2.2 `recurring_templates` Table

| Column | Type & Constraints | Purpose |
| --- | --- | --- |
| `id` | `INTEGER PRIMARY KEY AUTOINCREMENT` | Template ID |
| `ledger_id` | `INTEGER NOT NULL REFERENCES ledgers(id) ON DELETE CASCADE` | Active bookkeeping system |
| `code` | `TEXT NOT NULL COLLATE NOCASE` | Short template identifier (e.g., `RENT-MONTHLY`, `BAD-DEBTS`) |
| `name` | `TEXT NOT NULL` | Human-readable template name |
| `template_kind` | `TEXT NOT NULL CHECK (template_kind IN ('fixed', 'formula'))` | Fixed-line vs. formula-calculated template |
| `entry_type` | `TEXT NOT NULL CHECK (entry_type IN ('standard', 'adjusting'))` | Resulting journal entry type |
| `adjusting_category` | `TEXT` | Optional adjusting category when `entry_type = 'adjusting'` |
| `frequency` | `TEXT NOT NULL CHECK (frequency IN ('weekly', 'fortnightly', 'monthly', 'quarterly', 'annual'))` | Recurrence cadence |
| `next_run_date` | `TEXT NOT NULL` | Next scheduled execution date (`YYYY-MM-DD`) |
| `end_date` | `TEXT` | Optional stop date |
| `auto_reverse` | `INTEGER NOT NULL DEFAULT 0` | Whether posted entries should auto-reverse on Day 1 of the next month |
| `description` | `TEXT NOT NULL DEFAULT ''` | Journal entry description template |
| `lines_json` | `TEXT NOT NULL DEFAULT '[]'` | JSON array of fixed debit/credit lines |
| `formula_json` | `TEXT` | JSON definition for formula templates (`baseAccountId`, `ratePercent`, `debitAccountId`, `creditAccountId`, `period`) |
| `is_active` | `INTEGER NOT NULL DEFAULT 1` | Enables/disables scheduling |

### 2.3 `recurring_runs` Table

| Column | Type & Constraints | Purpose |
| --- | --- | --- |
| `id` | `INTEGER PRIMARY KEY AUTOINCREMENT` | Run log ID |
| `template_id` | `INTEGER NOT NULL REFERENCES recurring_templates(id) ON DELETE CASCADE` | Executed template |
| `ledger_id` | `INTEGER NOT NULL REFERENCES ledgers(id) ON DELETE CASCADE` | Ledger scope |
| `scheduled_date` | `TEXT NOT NULL` | The due date fulfilled by this run |
| `journal_entry_id` | `INTEGER REFERENCES journal_entries(id)` | Posted journal entry ID |
| `created_at` | `TEXT NOT NULL` | UTC execution timestamp |
| `UNIQUE (template_id, scheduled_date)` | — | Guarantees 100% idempotency on repeated runs |

---

## 3. Accounting Engine & Guardrails (`src/ledger.js`, `src/recurring.js`)

### 3.1 Section 12 Adjusting Entry Guardrail (`src/ledger.js`)

Extended `createJournalEntry` to accept `entryType` (`standard` | `adjusting`), `adjustingCategory`, `autoReverse`, and `reverseDate`:

- **Universal Adjusting Entry Rule:** When `entryType === 'adjusting'`, the engine strictly validates that the entry:
  1. Touches **at least one Balance Sheet account** (`asset`, `liability`, or `equity`).
  2. Touches **at least one Income Statement account** (`income` or `expense`).
  3. Touches **zero Cash / Bank accounts** (`cashFlowBucket === 'cash' || subtype === 'cash_bank'`), throwing a `400` validation error otherwise.
- When `autoReverse` is enabled without an explicit `reverseDate`, the engine automatically computes the 1st day of the following calendar month.
- `getJournalEntryById` and `listJournalEntries` expose `adjustingCategory`, `autoReverse`, `reverseDate`, and `autoReversedByEntryId`.

### 3.2 Auto-Reversing Accruals & Recurring Engine (`src/recurring.js`)

Exported via `createRecurring(db, ledger)`:

- **`listPendingAutoReversals(ledgerId, asOfDate)`**: Lists all posted entries with `auto_reverse = 1` and `auto_reversed_by_entry_id IS NULL` (excluding voided entries), along with whether each is due on or before `asOfDate`.
- **`postDueAutoReversals(ledgerId, asOfDate, actor)`**:
  - Posts flipped debit/credit `reversal` entries dated on each accrual's `reverse_date`.
  - Records `auto_reversed_by_entry_id` on the original accrual.
  - Respects Period Lock dates (`closed_through_date`) and is completely idempotent across repeated invocations.
- **`listTemplates` / `createTemplate` / `updateTemplate` / `deleteTemplate`**: Full CRUD for fixed and formula recurring templates with RBAC enforcement.
- **`postDueTemplates(ledgerId, asOfDate, actor)`**:
  - Iterates active templates whose `next_run_date <= asOfDate`.
  - For **`fixed`** templates, posts the configured balanced debit/credit lines.
  - For **`formula`** templates, computes the base account's period net activity (e.g., monthly sales credits minus debits), multiplies by `ratePercent / 100` rounded to nearest cent, and posts the resulting balanced entry (skipping zero-cent periods cleanly).
  - Logs each execution in `recurring_runs` (`UNIQUE (template_id, scheduled_date)`) and advances `next_run_date` by the template's frequency (`weekly`, `fortnightly`, `monthly`, `quarterly`, `annual`).

---

## 4. API Endpoints (`src/app.js`)

- Added `recurringSummary: { dueTemplatesCount, dueReversalsCount }` to `GET /api/state`.
- Added 8 endpoints honoring `?ledgerId=` and RBAC:
  - `POST /api/adjusting-entries` (`entries.create`, audited as `journal.adjusting`)
  - `GET /api/reversals/pending` (`ledger.view`)
  - `POST /api/reversals/post-due` (`entries.create`)
  - `GET /api/recurring-templates` (`ledger.view`)
  - `POST /api/recurring-templates` (`entries.create`)
  - `PATCH /api/recurring-templates/:id` (`entries.create`)
  - `DELETE /api/recurring-templates/:id` (`entries.create`)
  - `POST /api/recurring-templates/post-due` (`entries.create`)

---

## 5. Frontend UI (`public/index.html`, `public/recurring.js`, `public/app.js`, `public/settings.js`)

- **Record Transaction Header (`Transactions` Tab)**:
  - Added **`+ Adjusting Entry`** (`#open-adjusting-btn`) and **`Recurring & Accruals`** (`#open-recurring-btn`) with a live due-item count badge.
- **Adjusting Entry Modal (`#adjusting-dialog`)**:
  - Dropdown for the 5 GAAP adjusting categories (`Accrued Expense`, `Accrued Revenue`, `Deferred / Prepaid Expense`, `Deferred / Unearned Revenue`, `Depreciation / Amortization`) plus `Other Adjusting Entry`.
  - Automatically filters Debit and Credit account pickers to **non-cash accounts only** so users cannot accidentally select Cash/Bank accounts.
  - Auto-checks **Auto-reverse on 1st of next month** and pre-populates the reversal date when an accrual category is chosen.
- **Recurring & Accruals Modal (`#recurring-dialog`)**:
  - **Pending Auto-Reversing Accruals** panel with one-click **Post Due Reversals** action.
  - **Scheduled Recurring & Formula Templates** table with run counts, next run dates, one-click **Post Due Templates**, and delete controls.
  - **+ New Recurring Template** form supporting both `Fixed Amount` and `Formula (% of Account)` modes (dynamically toggling Base Account and Rate % fields).
- **Journal Ledger & Audit Trail**:
  - Added `Adjusting` to `#journal-filter-type`, rendered adjusting/auto-reverse status badges on journal rows, enabled voiding adjusting entries, and added `journal.adjusting` (`Adjusting Entry`) formatting in `public/settings.js`.

---

## 6. Verification

- **Unit Tests (`test/ledger.test.js`)**: Added `Phase 5 adjusting entry guardrails, auto-reversing accruals, and fixed/formula recurring templates work end-to-end` — all **29 unit tests** pass (`0` failures), verifying:
  - Section 12 guardrail blocking Cash/Bank accounts and Balance-Sheet-only entries on `entryType: 'adjusting'`.
  - Section 13 end-to-end accrual lifecycle: Dec 31 `$6,000` Repairs accrual -> Year-End Close -> Jan 1 auto-reverse -> Jan 5 `$6,000` vendor bill netting January Repairs Expense to `$0.00`.
  - **Unadjusted vs. Adjusted Trial Balance** separation.
  - Fixed monthly rent template posting and `recurring_runs` idempotency.
  - Formula-based `Bad Debts = 0.2% × Monthly Sales` (`$100,000` sales -> `$200.00` adjusting entry).
- **Live Browser Verification (`http://localhost:3000/`)**: Verified **+ Adjusting Entry** (`#adjusting-dialog`: 5 GAAP categories, Cash/Bank exclusion, auto-reverse prefill) and **Recurring & Accruals** (`#recurring-dialog`: Pending Auto-Reversals, Scheduled Templates table, and Fixed/Formula form toggle) with zero console errors and zero failed network requests.
