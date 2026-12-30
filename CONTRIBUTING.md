# Contributing to Entry

Welcome! This guide is written for human developers—especially if you are new to Node.js, SQLite, or double-entry accounting—so you can understand *why* this application is built the way it is and make changes safely with confidence.

---

## 1. Project Philosophy & Guiding Principles

Every design choice in this codebase flows from four core principles. When you face a tradeoff while building a feature or fixing a bug, use these as your tie-breaker:

* **Correctness and Auditability Over Shortcuts:** Financial records must be trustworthy and traceable. We prefer strict validation, balanced transactions, explicit audit trails, and immutable history over quick fixes that silently mutate past numbers.
* **Explicit Data Flow Over Hidden "Magic":** Functions receive their dependencies (`db`, `ledger`, `auth`, `actor`) explicitly via factory functions (such as `createLedger(db)` or `createBudgets(db, ledger)`) instead of relying on hidden global state or heavy ORM abstractions. You should be able to trace any request from HTTP route to SQL query by reading straight through the files.
* **Clean Modular Separation Across Layers:** HTTP routing, middleware/security protections, and accounting business logic each live in their own layer. Keeping domain rules inside `src/models/` means every feature is testable directly against an in-memory SQLite database without booting a web server.
* **Human-Readable, Self-Contained Code:** Minimal external dependencies, clear module overview headers, explicit naming (avoid vague verbs like `handle`, `process`, or `prepare` in new function names—name what the function actually *does*, such as `postMonthlyDepreciation` or `verifyLedgerIntegrity`), and straightforward native tests make the codebase easy for another person to pick up and maintain.
* **Aggregation of Marginal Gains:** Improve the test feedback system through small, measured changes. Optimise the cost of trustworthy evidence, not the appearance of a green build. Preserve meaningful assertions, test boundaries, isolation, required checks and failure diagnostics; measure the effect before claiming an improvement. See [Aggregation of marginal gains for Entry testing](devdocs/testing/aggregation-of-marginal-gains.md).
* **Flaky tests are stop-work defects:** Stop the current task when a test is flaky or credibly suspected flaky. Investigate and repair the root cause before proceeding. If it blocks momentum, temporarily quarantine the smallest affected scope with a linked, owned repair issue and explicit restoration condition; restore it to required CI after repeatable verification. A passing rerun is not a fix. Follow the mandatory protocol in [the testing methodology](devdocs/testing/test-methodology.md#mandatory-response-to-flaky-or-suspected-flaky-tests).

---

## 2. Prerequisites & Local Setup

### Required Runtime & Built-In Node.js APIs

* **Node.js 22.5+ (Node 22 LTS or Node 24+ recommended):** This project leans heavily on modern built-in Node.js modules rather than third-party wrappers:
  * **`node:sqlite` (`DatabaseSync`)** — Synchronous, zero-dependency SQLite access built directly into Node.
  * **`node:test`** — Node's native test runner (executed via `npm test`).
  * **`node:crypto`, `node:fs`, `node:path`, `node:url`** — Standard library modules for hashing, file storage, and ES module paths.

### Optional System Tools (For Receipt OCR Only)

Core accounting features require no external binaries. If you work on receipt scanning (`src/models/ocr/`), local OCR checks engines in this order (configurable via the `OCR_ENGINE` environment variable: `auto`, `pdftotext`, `vision`, or `tesseract`):

* **Digital PDFs:** `pdftotext` (from Poppler) extracts exact text layers before falling back to image OCR.
* **macOS:** `swiftc` compiles `src/models/ocr/ocr-vision.swift` on demand into a cached Apple Vision binary.
* **Cross-Platform Fallback:** `tesseract` (and `pdftoppm` for scanned PDFs) provides local OCR on Linux, Windows, or macOS.

### Getting Started Locally

1. **Install dependencies:**
   ```bash
   npm install
   ```
2. **Verify everything works out of the box:**
   ```bash
   npm test
   ```
   Running the test suite first confirms your Node version supports `node:sqlite` and that your local environment is clean.
3. **Start the application locally:**
   ```bash
   npm start
   ```
   On first boot, if no database exists yet, the app automatically creates `data/ledger.db`, initializes all tables, seeds a default bookkeeping system (`Default`) with a starter Chart of Accounts, and creates a default administrator account (`admin` / `admin`, flagged so the user is prompted to change it).
4. **Run a single test file while iterating:**
   ```bash
   node --test path/to/specific.test.js
   ```

---

## 3. Accounting Fundamentals & Underlying App Assumptions

You do not need an accounting degree to contribute, but breaking an accounting invariant can corrupt financial statements. Here is how double-entry bookkeeping works and how this app enforces it.

### Double-Entry Bookkeeping in Plain English

Every financial event has **two sides**—where value came from and where it went. The entire general ledger is governed by the **Fundamental Accounting Equation**:

> **`Assets = Liabilities + Equity + (Income - Expenses)`**

Every account belongs to one of five **account types**, and each type has a **normal balance** (the side—Debit or Credit—that *increases* it):

| Account Type | What It Represents | Normal Balance | Debit (`DR`) Effect | Credit (`CR`) Effect | Examples |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **Asset** | What the business owns | Debit | Increases | Decreases | Cash, Checking, Accounts Receivable, Inventory, Equipment |
| **Liability** | What the business owes | Credit | Decreases | Increases | Credit Card, Accounts Payable, GST Collected, Loans |
| **Equity** | Owner's residual claim | Credit | Decreases | Increases | Owner's Equity, Retained Earnings |
| **Income** | Revenue earned | Credit | Decreases | Increases | Sales / Income, Interest Income |
| **Expense** | Costs incurred | Debit | Increases | Decreases | Rent, General Expenses, Wages, COGS, Depreciation |

* **Contra-Accounts (`isContra = true`):** Some accounts intentionally work in the opposite direction of their parent category—for example, *Accumulated Depreciation* (a credit-normal Asset that offsets Equipment) or *Dividends / Owner Draws* (a debit-normal Equity account).
* **Every Journal Entry Must Balance:** Every journal entry must have **at least two lines**, each line must have *either* a positive debit *or* a positive credit (never both, never zero), and **Total Debits must strictly equal Total Credits**.

### Core App Assumptions & Invariants

* **Explicit monetary representation — never binary floating-point dollar arithmetic (`#126`):** Follow the normative [Currency-Aware Fixed-Point Monetary Precision Model](docs/specs/monetary-precision-model.md) and use `packages/shared-runtime/money.js` (or Books adapter `src/models/ledger/money.js`) for all monetary parsing, formatting, rounding (`HALF_EVEN`/`HALF_UP`/`TRUNCATE`), FX (`10^9` nanounits), tax (`rateBps`), and remainder-preserving allocations across 0-, 2-, and 3-decimal ISO-4217 currencies. Do not assume every currency uses two decimal places or use float `(cents / 100).toFixed(2)`.
* **Multi-Currency Foundation (Phase 1):** ISO-4217 currencies (0-, 2-, and 3-decimal minor units via `src/models/ledger/money.js`) and exchange rates (scaled integer nanounits `10^9` with `BigInt` half-to-even rounding in `src/models/finance/fx.js`) provide deterministic cross-architecture FX conversions without floating-point drift.
* **Immutability of Posted Journal Entries:** You never `UPDATE` or `DELETE` a posted journal entry's financial lines. Mistakes are corrected by posting a **reversing (`reversal`) entry** via `voidJournalEntry()` that swaps every debit and credit so the net balance returns to zero while preserving the full audit trail. Reconciled entries locked inside a completed bank reconciliation cannot even be voided until that reconciliation is reopened.
* **Entry Types & Adjusting Rules:** Journal entries carry an explicit `entry_type`: `opening`, `standard`, `adjusting`, `reversal`, or `closing`. Adjusting entries enforce textbook GAAP rules: they cannot touch Cash/Bank accounts and must include at least one Balance Sheet account and one Income Statement account.
* **Accrual vs. Cash Basis, Fiscal Periods & Year-End Close:**
  * Ledgers default to `accrual` accounting (recording revenue when earned and expenses when incurred) with currency-aware fiscal year presets (e.g., July 1 – June 30 for `AUD`, January 1 – December 31 for `USD`).
  * Monthly `fiscal_periods` move through `open` → `soft_closed` (blocks routine postings; only authorized `adjusting`/`closing` entries allowed) → `closed` (permanently locked), alongside a ledger-wide `lock_through_date`.
  * Running **Year-End Close** (`closeFiscalYear`) zeros out temporary accounts (Income, Expense, and Dividends/Draws) into **Retained Earnings (`3200`)**, locks the closed fiscal year, and advances the active fiscal year.
* **Sub-Ledgers Reconcile Back to the General Ledger:** Operational modules—Accounts Payable (`payables.js`), Accounts Receivable (`receivables.js`), Fixed Assets & Amortization (`assets.js`), Perpetual Inventory (`inventory.js`, supporting Weighted-Average and FIFO costing), Payroll (`payroll.js`), and Indirect Tax/BAS/VAT (`tax.js`)—never keep "shadow books." Every bill, invoice, payment, depreciation run, inventory movement, payroll run, or tax settlement posts a balanced entry through `ledger.createJournalEntry()` so sub-ledger aging and registers reconcile to the General Ledger.
* **Multi-System Catalog, RBAC, Separation of Duties & Idempotency:**
  * **Catalog Mode:** Supports running multiple isolated bookkeeping databases (each in its own SQLite file under `systems/`), cloning/de-identifying sandboxes, and promoting signed configuration change packages across DEV/TEST/PROD pipelines.
  * **RBAC & Dual Duty:** Permissions are checked explicitly via `actorHasPermission(actor, 'permission.key')`. High-risk approvals enforce strict **4-Eyes Segregation of Duties** (the user who submits a request cannot approve or reject it) and surface SoD warnings when incompatible permissions like `cash.receive` and `bank.reconcile` are combined.
  * **Idempotency:** Mutating `POST` endpoints support an `Idempotency-Key` header. The middleware hashes the canonical request payload, caches the response in `idempotency_keys` for 24 hours, replays identical retries with `Idempotent-Replayed: true`, and rejects mismatched payloads with `422`.

---

## 4. Project & MVC Layout Map

### Directory Structure

```text
.
├── src/
│   ├── controllers/           # Express routers (HTTP parsing, auth/perm guards, response formatting)
│   ├── middleware/            # Cross-cutting HTTP middleware
│   │   ├── auth-lockout.js    # No-store auth headers & brute-force login lockout
│   │   ├── idempotency.js     # Idempotency-Key replay & transactional boundaries
│   │   ├── rate-limit.js      # Sliding-window per-actor/IP rate limiter
│   │   └── security-headers.js# CSP, HSTS, X-Frame-Options, Permissions-Policy
│   ├── security/              # Input & file safety helpers
│   │   └── file-hardening.js  # Safe path resolution, ZIP bomb checks, CSV neutralization
│   └── models/                # All SQLite queries & business rules, organized by domain
│       ├── auth/              # Users, sessions, RBAC, password hashing/policy, audit logs
│       ├── catalog/           # Multi-DB catalog, change packages, PII de-identification, migration
│       ├── finance/           # Budgets & variance, financial reports, GST/VAT/Sales Tax, FX rate engine (`fx.js`)
│       ├── ledger/            # SQLite schema/migrations, `money.js`, core GL, integrity, periods, reconciliation, recurring
│       ├── ocr/               # PDF/Vision/Tesseract extraction & ledger-aware receipt parser
│       ├── operations/        # Approvals (4-eyes), fixed assets, inventory, AP, AR, payroll
│       └── tutorials/         # `.tutorial` DSL parser/serializer, Mazo Resells loader, progress runner
├── tutorials/                 # Declarative `.tutorial` curriculum scripts (plain text)
├── public/                    # Frontend static assets & browser UI modules
├── data/                      # Local SQLite database(s) and SHA-256 attachment store (git-ignored)
└── test/                      # Automated tests using Node's native `node:test` runner
```

### Layer Boundaries (Who Owns What?)

| Layer | Owns | Must NOT Do |
| :--- | :--- | :--- |
| **`src/controllers/`** (Routers) | Reading `req.params`, `req.query`, `req.body`; calling model functions; passing `req.user` (actor) and active `ledgerId`; recording audit entries; translating `LedgerError` into HTTP status codes. | Writing raw SQL, duplicating balance math, or bypassing model validation rules. |
| **`src/models/`** (Domain Logic) | SQL queries, transactions (`runInTransaction`), input validation, permission checks (`actorHasPermission`), accounting invariants, and returning clean JS objects. | Importing Express or reading `req`/`res` objects. Models must stay runnable from tests and scripts without HTTP. |
| **`src/middleware/`** | Cross-cutting HTTP behavior applied across routes (security headers, rate limits, login lockouts, idempotency). | Implementing domain-specific accounting rules. |
| **`src/security/`** | Reusable pure security validators (path traversal protection, ZIP limits, CSV formula escaping, bounded text parsing). | Accessing the database or HTTP response streams directly. |

### "Where to Make Changes" Quick Map

| If you want to change... | Start in... | Also check... |
| :--- | :--- | :--- |
| Database tables, columns, or indexes | `src/models/ledger/db.js` | Corresponding domain model & `accounting-integrity.js` |
| Chart of Accounts, journal posting, voids, or year-end close | `src/models/ledger/ledger.js` | `accounting-integrity.js`, `periods.js` |
| Trial Balance, Balance Sheet, P&L, Cash Flow, or Equity report | `src/models/finance/reports.js` | Account taxonomy in `db.js` |
| Budgets & budget-vs-actual variance | `src/models/finance/budgets.js` | Corresponding finance controller |
| GST / VAT / Sales Tax codes, presets, or BAS/VAT returns | `src/models/finance/tax.js` | `src/models/ledger/db.js` (`tax_settings`, `tax_codes`) |
| Multi-currency registry, `Money` helpers & FX rates | `src/models/finance/fx.js` or `src/models/ledger/money.js` | `src/models/finance/fx-schema.js`, `src/controllers/fx.js` |
| Bank / credit card statement import & reconciliation | `src/models/ledger/reconciliation.js` | `src/security/file-hardening.js` |
| Recurring templates & auto-reversing accruals | `src/models/ledger/recurring.js` | `src/models/ledger/periods.js` |
| Monthly period open/soft-close/close & checklists | `src/models/ledger/periods.js` | `assertDateNotLocked()` in `ledger.js` |
| AP (vendors, POs, bills, payments) or AR (invoices, credit memos) | `src/models/operations/payables.js` or `receivables.js` | `src/models/ledger/accounting-helpers.js` |
| Fixed assets, depreciation, or prepaid/deferred schedules | `src/models/operations/assets.js` | `src/models/ledger/accounting-helpers.js` |
| Inventory costing (Weighted-Avg / FIFO) or Payroll runs | `apps/stock/inventory-service.js` or `apps/payroll/payroll-service.js` | `approvals.js` (module toggles) |
| 4-eyes approval workflows & SoD conflict warnings | `src/models/operations/approvals.js` | `src/models/auth/permissions.js` |
| Users, roles, sessions, API tokens, or audit logs | `src/models/auth/` | `src/middleware/auth-lockout.js` |
| Receipt OCR engines or item categorization heuristics | `src/models/ocr/ocr.js` or `receipt-parser.js` | `getCategorizationHistory()` in `ledger.js` |
| Multi-DB catalog, cloning, de-identification, or change packages | `src/models/catalog/` | `src/security/file-hardening.js` |
| Interactive tutorials or curriculum steps | `tutorials/*.tutorial` or `src/models/tutorials/` | `tutorial-dsl.js` validation rules |
| HTTP headers, rate limiting, or `Idempotency-Key` behavior | `src/middleware/` | App bootstrap / router wiring |

---

## 5. End-to-End "Where Do I Change X?" Recipes

### Recipe A: Adding a New API Endpoint

Suppose you want to add a new endpoint (for example, listing or creating a domain record):

1. **Add the model method first** in the matching `src/models/<domain>/` file:
   * Validate permissions with `actorHasPermission(actor, '...')` if the operation is restricted.
   * Resolve the active ledger (`ledger.resolveLedger(ledgerId)`) so multi-ledger scoping is never bypassed.
   * Validate inputs and throw `new LedgerError('Clear message', 400)` (or `403`, `404`, `409`, `423`) on invalid states.
   * Wrap multi-statement writes in `runInTransaction(db, () => { ... })` from `src/models/ledger/db.js`.
   * Export the new function from the model's factory return object.
2. **Wire the thin Express route** in the matching `src/controllers/` file:
   * Extract inputs from `req.body` / `req.query` / `req.params`.
   * Call your model method, passing `ledgerId` and `req.user`.
   * Record an audit entry via the audit logger for state-changing actions.
   * Return the JSON response with the appropriate HTTP status (`200` or `201`) and forward errors to Express's error handler.
3. **Add an automated test:**
   * Test the model directly against an in-memory SQLite DB (`createDatabase(':memory:')`) for both happy paths and edge cases (missing permission, invalid amounts, locked period, duplicate keys).
   * If the route has custom query parsing, headers, or HTTP status codes, add an HTTP-level test as well.

### Recipe B: Adding a New Database Column or Table

This app uses **idempotent, additive schema migrations** that run automatically inside `createDatabase()` in `src/models/ledger/db.js` whenever a database is opened. Existing user databases must upgrade cleanly without losing data.

1. **Add the schema migration in `src/models/ledger/db.js`:**
   * For a new table, use `CREATE TABLE IF NOT EXISTS ...` with proper `FOREIGN KEY` references (`ON DELETE CASCADE` or `ON DELETE RESTRICT`), `CHECK` constraints, and indexes.
   * For a new column on an existing table, inspect `PRAGMA table_info(table_name)` first and run `ALTER TABLE` only if the column does not exist yet:
     ```js
     function ensureExampleColumn(db) {
       const cols = new Set(db.prepare('PRAGMA table_info(budgets)').all().map((c) => c.name));
       if (!cols.has('external_ref')) {
         db.exec("ALTER TABLE budgets ADD COLUMN external_ref TEXT NOT NULL DEFAULT '';");
       }
     }
     ```
   * Call your `ensure*` helper from `createDatabase()` so both brand-new databases and legacy files get the column.
   * If a column stores money, name it `*_cents` as `INTEGER`. If it stores timestamps, store canonical UTC ISO-8601 `TEXT` (`utcNowIso()`).
2. **Update model mapping & writes:**
   * Include the column in `SELECT` aliases (`external_ref AS externalRef`), row mappers, and `INSERT`/`UPDATE` statements.
   * Keep defaults backward-compatible so existing callers that omit the new field continue working.
3. **Verify integrity & tests:**
   * Run `verifyLedgerIntegrity(db, ledgerId)` in your test to verify `PRAGMA foreign_key_check` and `PRAGMA integrity_check(1)` remain completely clean.

### Recipe C: Modifying a Business Rule, Report, or Workflow

1. **Check accounting invariants before changing logic:**
   * **Does it post to the General Ledger?** Route it through `ledger.createJournalEntry()` rather than inserting directly into `journal_entries`/`journal_lines`. That automatically enforces balanced lines, active accounts, period locks, soft-close rules, and local/UTC timestamps.
   * **Does it aggregate hierarchical accounts?** Be careful never to double-count parent and child accounts. In `reports.js` and `budgets.js`, grand totals sum each account's *direct* balance while parent rows display *subtree rollups* (`descendantIds`).
   * **Does it read user-uploaded files or export CSVs?** Use `src/security/file-hardening.js` (`assertBoundedTextInput`, `neutralizeCsvCell`, `resolveSafePath`, `assertSafeZipEntry`, `buildSafeContentDisposition`) to prevent CSV formula injection, path traversal, and ZIP bombs.
2. **Write a regression test first (or alongside the fix):**
   * Capture the exact scenario (e.g., a partial payment, a FIFO layer depletion, or a soft-closed period boundary), verify the before/after behavior, and run `verifyLedgerIntegrity()` at the end of the test.

---

## 6. Node.js & Codebase Gotchas

If you are coming from another language—or from older CommonJS Node tutorials—watch out for these specifics:

* **ES Modules (`import` / `export`) with Explicit `.js` Extensions:**
  * This project uses native ECMAScript Modules (`import` / `export`), **not** `require()` / `module.exports`.
  * Relative imports **must include the `.js` file extension** (for example, `import { LedgerError } from '../ledger/ledger.js';`). Omitting `.js` will throw `ERR_MODULE_NOT_FOUND` in Node.
  * `__dirname` does not exist globally in ESM. When you need the current file's directory, derive it with:
    ```js
    import path from 'node:path';
    import { fileURLToPath } from 'node:url';

    const __dirname = path.dirname(fileURLToPath(import.meta.url));
    ```
* **Always Use `runInTransaction(db, fn)` Instead of Raw `BEGIN` / `COMMIT`:**
  * SQLite does not support nested `BEGIN IMMEDIATE` statements—calling `BEGIN` inside an already-open transaction throws an error.
  * `runInTransaction(db, fn)` in `src/models/ledger/db.js` tracks nesting depth via `db._txDepth`: it starts a real `BEGIN IMMEDIATE` at depth 0 and uses SQLite `SAVEPOINT` / `RELEASE SAVEPOINT` / `ROLLBACK TO SAVEPOINT` for nested calls.
  * This is especially important because the `idempotency.js` middleware opens a managed transaction around `POST` requests—any model called underneath it must cooperate with `db._txDepth` instead of calling raw `BEGIN`.
* **Database & Attachment Isolation in Tests:**
  * Passing `':memory:'` to `createDatabase(':memory:')` creates an isolated in-memory SQLite database **and** a temporary attachments directory in `os.tmpdir()` that is automatically removed when `db.close()` runs. Always call `db.close()` in a `finally` block or test teardown hook so temp directories and file handles don't leak.
  * For file-backed databases, `createDatabase()` enables `PRAGMA journal_mode = WAL`, `PRAGMA foreign_keys = ON`, and `PRAGMA busy_timeout = 5000`. Never disable `foreign_keys` outside of a carefully verified table-rebuild migration.
* **UTC Storage vs. Calendar Dates:**
  * Date-only inputs (`YYYY-MM-DD`) normalize to UTC midnight (`T00:00:00.000Z`) via `validateDate()`.
  * When querying inclusive end-of-day ranges (such as Trial Balance or Balance Sheet "as of" a date), extend bare `YYYY-MM-DD` dates to `T23:59:59.999Z` so intra-day timestamps on that date are not accidentally excluded.
* **Don't Confuse `amount` (Decimal Input) and `amountCents` (Integer Storage):**
  * Many model methods accept either a human-entered decimal string (`amount: '49.95'`) or an exact integer (`amountCents: 4995`). Validate with `parseAmountToCents`, `parsePositiveCents`, or `parseNonNegativeCents` and never mix dollars and cents in the same calculation.

---

## 7. Safe Workflow & Pre-Commit Checklist

For test design and evidence, follow the normative [Entry testing methodology](devdocs/testing/test-methodology.md) and [test-suite architecture](devdocs/testing/test-architecture.md). Record changes to suite classification and invariant evidence in the [test-suite inventory](devdocs/testing/test-suite-inventory.md) and [invariant matrix](devdocs/testing/test-invariant-matrix.md).

### Iterating Safely

1. **Make small, focused changes:** Keep schema changes, domain refactors, and documentation updates in clean, reviewable commits rather than bundling unrelated edits.
2. **Run targeted tests while developing:**
   ```bash
   node --test test/your-feature.test.js
   ```
3. **Run the full test suite before committing:**
   ```bash
   npm test
   ```
4. **Inspect your diff before staging:**
   ```bash
   git status
   git diff
   ```

### Pre-Commit Checklist

- [ ] **All tests pass:** `npm test` completes with zero failures.
- [ ] **Accounting invariants hold:** Any code touching balances, journal entries, sub-ledgers, or migrations follows [docs/specs/monetary-precision-model.md](docs/specs/monetary-precision-model.md) (`packages/shared-runtime/money.js`), keeps `DR === CR`, preserves immutability, and respects period locks.
- [ ] **Layer boundaries respected:** No raw SQL leaked into `src/controllers/`, and no Express `req`/`res` references leaked into `src/models/`.
- [ ] **Permissions & security covered:** Mutating operations check `actorHasPermission(...)`, file/CSV/ZIP inputs use `src/security/file-hardening.js`, and errors use `LedgerError` with appropriate HTTP status codes.
- [ ] **Clean working tree:** No leftover temporary helper scripts, scratch databases (`data/*.db`), or debug logs left behind in `git status`.
- [ ] **Clear module documentation & commit message:** Any new module includes a concise leading JSDoc overview comment, and your commit message clearly summarizes *what* changed and *why*.

### Branch Protection and Release Tagging (`#925`)

- **Merge rule on `main`:** Merge changes through a pull request after all required jobs in `.github/workflows/ci.yml` pass (governance, test shards, release gates, dependency audit, and browser checks; the advisory STE baseline report is excluded).
- **Force-push and deletion:** Force-pushes and deletion of `main` are prohibited. Any solo-maintainer administrator bypass setting is recorded explicitly in `#925`.
- **Release tagging rule:** Tag every tested release on `main` with an annotated semantic version tag (`v<major>.<minor>.<patch>`, for example `git tag -a v0.1.0 -m "Release v0.1.0"`). Promote only tagged, green-CI commits across `DEV`, `TEST`, and `PROD` (see [devdocs/environment-lifecycle-and-promotion.md](devdocs/environment-lifecycle-and-promotion.md)).
