# Phase 3 Implementation: Bank & Credit Card Reconciliation + Statement Import

- **Date:** 2026-11-30
- **Commit:** `3333e87` (`Implement Phase 3: bank & credit card reconciliation with CSV/OFX statement import`)
- **Scope:** Full Bank & Credit Card Reconciliation workflow from the prioritized accountancy roadmap (AccountingCoach Section 11), including CSV and OFX/QFX statement import with automatic matching, inline bank-fee/interest adjustments, reconciled-line void protection, and audit logging.

---

## 1. Overview

Double-entry enforcement guarantees `Debits == Credits`, but cannot automatically detect omitted entries, duplicates, wrong amounts entered on both sides, or unrecorded bank fees. Phase 3 adds a complete **Bank & Credit Card Reconciliation** engine (`src/reconciliation.js`), SQLite schema (`src/db.js`), API endpoints (`src/app.js`), and interactive Reconcile modal (`public/reconcile.js`, `public/index.html`, `public/styles.css`) that reconciles General Ledger cash/bank and credit card accounts against external bank statements until `Adjusted Bank Balance == Adjusted GL Book Balance` (`$0.00` difference).

---

## 2. Database Schema & Migrations (`src/db.js`)

Added via idempotent migration `ensureReconciliationSchema(db)`:

### 2.1 `bank_reconciliations` Table

| Column | Type & Constraints | Purpose |
| --- | --- | --- |
| `id` | `INTEGER PRIMARY KEY AUTOINCREMENT` | Reconciliation session ID |
| `ledger_id` | `INTEGER NOT NULL REFERENCES ledgers(id) ON DELETE CASCADE` | Active bookkeeping system |
| `account_id` | `INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE` | Reconciled Cash/Bank or Liability account |
| `statement_date` | `TEXT NOT NULL` | Statement cutoff date (UTC ISO) |
| `beginning_balance_cents` | `INTEGER NOT NULL DEFAULT 0` | Sum of previously completed reconciled lines on the account |
| `statement_ending_balance_cents` | `INTEGER NOT NULL` | Target ending balance from the bank/card statement |
| `cleared_balance_cents` | `INTEGER NOT NULL DEFAULT 0` | `beginning_balance_cents + SUM(cleared lines in this session)` |
| `difference_cents` | `INTEGER NOT NULL DEFAULT 0` | `statement_ending_balance_cents - cleared_balance_cents` |
| `status` | `TEXT NOT NULL DEFAULT 'in_progress' CHECK (status IN ('in_progress', 'completed'))` | Draft vs. finalized state |
| `notes` | `TEXT NOT NULL DEFAULT ''` | Optional user notes |
| `reconciled_by_user_id` / `reconciled_by_username` | `INTEGER` / `TEXT` | Acting user audit metadata |
| `created_at` / `completed_at` | `TEXT` | UTC timestamps |

### 2.2 New Columns on `journal_lines`

- `is_reconciled INTEGER NOT NULL DEFAULT 0 CHECK (is_reconciled IN (0, 1))`
- `reconciliation_id INTEGER REFERENCES bank_reconciliations(id) ON DELETE SET NULL`
- Indexed via `idx_journal_lines_reconciliation` and `idx_bank_reconciliations_ledger_acc`.

---

## 3. Reconciliation Engine & Statement Importer (`src/reconciliation.js`)

### 3.1 Signed Balance Math for Both Bank & Credit Card Accounts

- Uses the account's `normalSide` (`debit` for Cash/Checking/Savings; `credit` for Credit Cards/Loans):
  - `signedAmountCents = debitNormal ? (debitCents - creditCents) : (creditCents - debitCents)`
- **Beginning Balance:** Computed directly from all previously `completed` reconciled lines on that account (equals `$0` on the first reconciliation, then matches the prior statement's ending balance automatically).
- **Finish Gate (`completeReconciliation`):** Recomputes live `clearedBalanceCents` and `differenceCents` inside an atomic SQLite transaction and strictly rejects completion with `400 Bad Request` unless `differenceCents === 0`.
- **Section 11 Bank-vs-Book Summary:** Computes `bookBalanceAsOfStatementCents`, `depositsInTransitCents` (uncleared inflows `<= statementDate`), `outstandingPaymentsCents` (uncleared outflows `<= statementDate`), and `adjustedBankBalanceCents = statementEndingBalanceCents + depositsInTransitCents - outstandingPaymentsCents` (which equals `bookBalanceAsOfStatementCents` when `differenceCents === 0`).

### 3.2 Inline Adjustments (`postReconciliationAdjustment`)

Allows posting missing **Bank Service Charges / Fees** (`decrease`) or **Interest Earned / Deposits** (`increase`) directly inside the active reconciliation. Posts a balanced standard journal entry via `ledger.createJournalEntry()` and automatically marks the bank/card line as cleared in the active reconciliation.

### 3.3 CSV & OFX / QFX Bank Statement Import (`parseBankStatement`, `importAndMatchStatement`)

- **Zero-dependency parser** auto-detecting:
  - **OFX / QFX** (`<OFX>` / `<STMTTRN>` blocks: `<DTPOSTED>`, `<TRNAMT>`, `<NAME>`, `<MEMO>`, `<FITID>`).
  - **CSV** (RFC-4180 quoted fields, auto-detects `Date`, `Description`/`Narrative`/`Payee`/`Memo`, and either single `Amount` or split `Debit`/`Credit` / `Withdrawal`/`Deposit` columns, respecting user's regional `DMY` / `MDY` date format and currency formatting).
  - Automatically inverts standard bank sign conventions for credit-normal Credit Card accounts (with optional explicit `invertSign` override).
- **Auto-Matching:** Matches imported rows against uncleared GL lines within a **±5 day window** and **exact `signedAmountCents`** (greedy closest-date match, never double-matching a line), auto-checking matched lines and returning any unmatched statement rows for one-click **Post & Clear** in the UI.

### 3.4 Void Protection & Reopening (`src/ledger.js`, `src/reconciliation.js`)

- **Void Guardrail (`src/ledger.js`):** `voidJournalEntry()` rejects voiding any entry that has a line locked in a `completed` bank reconciliation (`409 Conflict`), instructing the user to reopen that reconciliation first or post a correcting adjustment entry.
- **Reopen Guardrail (`reopenReconciliation`):** Requires `journal.void` permission, respects Period Locking (`423 Locked`), allows reopening only the **most recent** completed reconciliation for that account, and ensures no other `in_progress` reconciliation is active.
- **Account Ledger Indicator:** `getAccountLedger()` now returns `isReconciled` and `reconciliationId` on every line.

---

## 4. API Endpoints & Audit Trail (`src/app.js`, `public/settings.js`)

| Endpoint | Permission | Purpose |
| --- | --- | --- |
| `GET /api/reconciliations?accountId=...` | `ledger.view` | Active workspace (if any), completed history, and last ending balance |
| `POST /api/reconciliations` | `journal.create` | Start a new reconciliation or update statement date/ending balance/notes |
| `GET /api/reconciliations/:id` | `ledger.view` | Fetch live workspace totals and eligible lines |
| `PATCH /api/reconciliations/:id/lines` | `journal.create` | Toggle cleared state on one or more journal lines |
| `POST /api/reconciliations/:id/adjustments` | `journal.create` | Post a missing bank fee / interest / unmatched statement item and auto-clear it |
| `POST /api/reconciliations/:id/import` | `journal.create` | Parse CSV/OFX/QFX statement (up to 5 MB), auto-clear matches, return unmatched rows |
| `POST /api/reconciliations/:id/complete` | `journal.create` | Finalize reconciliation (enforces `$0.00` difference; audited as `reconciliation.complete`) |
| `POST /api/reconciliations/:id/reopen` | `journal.void` | Reopen latest completed reconciliation (respects period lock; audited as `reconciliation.reopen`) |
| `DELETE /api/reconciliations/:id` | `journal.create` | Cancel an `in_progress` reconciliation and uncheck its draft lines |

Added Audit Trail labels in `public/settings.js`: `reconciliation.complete` (`Bank Reconciled`) and `reconciliation.reopen` (`Reconciliation Reopened`).

---

## 5. Frontend UI (`public/index.html`, `public/reconcile.js`, `public/app.js`, `public/styles.css`)

- **Chart of Accounts:** Added a **`Reconcile`** button on active `cash_bank` and `liability` accounts (hidden on income/expense/equity/system/archived accounts).
- **Reconciliation Modal (`#reconcile-dialog`):**
  - **Start & History View:** Shows auto-calculated Beginning Balance, Statement Date, Statement Ending Balance, Notes, and Completed Reconciliations table (with **Reopen** on the latest completed reconciliation when permitted).
  - **Active Workspace View:** Live 4-card summary (`Beginning Balance`, `Cleared Balance`, `Statement Ending`, and green/red `Difference`), Section 11 Bank-vs-Book bar (`GL Book Balance`, `Deposits in Transit`, `Outstanding Payments`, `Adjusted Statement Balance`), **Import Statement (CSV / OFX)** uploader with inline **Post & Clear** for unmatched rows, collapsible **`+ Bank Fee / Interest`** quick adjustment form, **`Clear All ≤ Stmt Date`** shortcut, and **`Finish Reconciliation`** button gated on `$0.00` difference.
- **Account Ledger Register:** Displays a green **`R`** badge next to reconciled entries.

---

## 6. Verification

- **Unit Tests (`test/ledger.test.js`)**: Added `Phase 3 bank & credit card reconciliation, CSV/OFX import, bank-fee adjustments, void protection, and reopen work end-to-end` — all **27 unit tests** pass (`0` failures), verifying:
  - Full Section 11 Checking reconciliation with Deposits in Transit (`$300`), Outstanding Checks (`$120`), CSV auto-matching, missing `$34` Bank Fee quick adjustment, and `Adjusted Bank Balance ($896) === GL Book Balance ($896)`.
  - `$0.00` finish gate (`400` when out of balance), reconciled-entry void protection (`409`), `isReconciled` flags in Account Ledger, carry-forward `beginningBalanceCents` (`$716`), Period Lock reopen block (`423`), and reopen workflow.
  - OFX statement parsing and Credit Card (credit-normal) reconciliation end-to-end.
- **Live Browser Verification (`http://localhost:3000/`)**: Verified `Reconcile` buttons appear strictly on Cash/Bank and Liability accounts, `#reconcile-dialog` opens cleanly for `1100 Checking Account` (`GET /api/reconciliations` -> `200`), and zero console or network errors occurred.
