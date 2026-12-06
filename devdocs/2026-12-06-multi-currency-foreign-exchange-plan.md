# Multi-Currency & Foreign Exchange (FX) Implementation Plan (Greenfields)

This document defines the greenfields architecture, SQLite schema DDL, integer FX math mechanics, and phased refactor order for adding IAS 21 / ASC 830 compliant Multi-Currency & FX support to Entry.

Because this is greenfields software with no legacy production databases to migrate, multi-currency is designed as a **first-class invariant**—eliminating dual-schema code paths, nullable currency shims, and hardcoded 2-decimal `*_cents` assumptions.

---

## 1. Core Greenfields Design Decisions

| Area | Greenfields Design | Why It Is Cleaner |
| :--- | :--- | :--- |
| **Monetary Units** | Replace `*_cents` with **`txn_*_minor`** (transaction currency) and **`base_*_minor`** (ledger functional currency) everywhere. | Native support for 0-decimal (`JPY`, `KRW`), 2-decimal (`AUD`, `USD`, `EUR`), and 3-decimal (`KWD`, `BHD`) currencies without pretending every currency uses cents. |
| **Non-Null Currency & Rate** | `currency_code TEXT NOT NULL` and `fx_rate_nanos INTEGER NOT NULL` on every journal entry, journal line, invoice, bill, credit memo, and payment. | Eliminates `if (line.currencyCode)` branching. Single-currency rows simply store `currency_code = ledger.base_currency`, `fx_rate_nanos = 1000000000`, and `txn_* === base_*`. |
| **Account Currency Locks** | `accounts.currency_code` is intentionally nullable: `NULL` = multi-currency (Sales, Expenses, AR/AP control); explicit code (e.g., `'USD'`) = locked to one currency (USD Bank / Credit Card). | Enforces monetary account hygiene directly at the model and integrity layer. |
| **Unified Bank Reconciliation** | Bank reconciliation *always* matches statement rows against `journal_lines.txn_debit_minor` / `txn_credit_minor`. | One code path for both base-currency and foreign-currency bank accounts (for base banks, `txn === base` automatically). |
| **Fresh Schema DDL** | Define `currencies`, `exchange_rates`, `*_minor` columns, foreign keys, and `CHECK` constraints directly in the primary `CREATE TABLE` DDL in `src/models/ledger/db.js`. | No layered `ALTER TABLE` shims; SQLite enforces FX invariants at the database boundary. |
| **Unified API Contract** | Inputs accept `{ currency, amount }` (or `amountMinor`) + optional `fxRate`; responses consistently expose `currency`, `fxRateNanos`, `txn*Minor`, and `base*Minor`. | One predictable JSON contract across all endpoints and UI views. |

---

## 2. Core FX Accounting & Math Mechanics

### Deterministic Integer FX Math (Zero Floating-Point Drift)

Never store exchange rates as SQLite `REAL` floats or multiply with JavaScript `Number`. Store rates as **scaled integers in nanounits** (`rate_nanos` = $10^9$ per `1.0`, so `1 USD = 1.543210 AUD` is stored as `1543210000`) and compute conversions with `BigInt` half-to-even rounding:

$$\text{baseMinor} = \text{roundHalfEven}\!\left(\frac{\text{txnMinor} \times \text{rateNanos} \times 10^{\text{baseDecimals}}}{10^{\text{txnDecimals}} \times 10^9}\right)$$

* **Example:** Converting `10,000 JPY` (`txnDecimals = 0`) at `0.0105 AUD/JPY` (`rateNanos = 10_500_000`) into `AUD` (`baseDecimals = 2`) yields exactly `10500` (`AUD 105.00`) deterministically across architectures.
* **Balancing Invariant:** `SUM(base_debit_minor) === SUM(base_credit_minor)` **must always hold** on every journal entry. If line-by-line conversion of a multi-line foreign document produces a 1–2 minor-unit rounding residual, post it explicitly to an **FX Rounding / Gain-Loss** line rather than relaxing the balance check.

### First-Class `Money` Primitives (`src/models/ledger/money.js`, re-exported via `accounting-helpers.js`)

Supplement and replace 2-decimal `parsePositiveCents` / `formatCentsToDecimal` with currency-aware primitives backed by `currencies.minor_units`:

* `parseAmountToMinorUnits(value, currency, label)` / `parsePositiveMinor(...)` / `parseNonNegativeMinor(...)` for decimal inputs, plus `assertPositiveMinorInt(...)` / `assertNonNegativeMinorInt(...)` for already-scaled integers
* `formatMinorUnits(minor, currency)`
* `createMoney(minor, currency)`, `addMoney(a, b)`, `subtractMoney(a, b)`, `negateMoney(money)`, `sumMoney(items, currency)`, and `assertSameCurrency(a, b)` — prevents accidentally summing an `AUD` integer with a `USD` integer.

### End-to-End Lifecycle Example (AUD Ledger, USD Invoice)

1. **Jan 10 — Issue Invoice (`USD 1,000.00` at `1 USD = 1.50 AUD`):**
   * `DR` Accounts Receivable — `txn: USD 1,000.00` | `base: AUD 1,500.00`
   * `CR` Sales Revenue — `txn: USD 1,000.00` | `base: AUD 1,500.00`
2. **Jan 31 — Month-End Unrealized Revaluation (Closing rate `1 USD = 1.52 AUD`):**
   * Open AR is now worth `AUD 1,520.00` (`+AUD 20.00` unrealized gain).
   * `DR` AR – FX Revaluation Adjustment — `txn: 0` | `base: AUD 20.00`
   * `CR` Unrealized FX Gain — `txn: 0` | `base: AUD 20.00`
   * **Feb 1 Auto-Reversal** (via `recurring.js` auto-reversing accruals): `DR` Unrealized FX Gain `AUD 20.00` / `CR` AR – FX Revaluation Adjustment `AUD 20.00`.
3. **Feb 15 — Customer Pays (`USD 1,000.00` at `1 USD = 1.55 AUD`):**
   * `DR` Bank Account — `txn: USD 1,000.00` (if USD bank) | `base: AUD 1,550.00`
   * `CR` Accounts Receivable — `txn: USD 1,000.00` | `base: AUD 1,500.00` *(cleared at original booking rate)*
   * `CR` Realized FX Gain — `txn: 0` | `base: AUD 50.00`
   * **Result:** AR closes to `USD 0.00` and `AUD 0.00`, Bank holds `AUD 1,550.00`, and P&L shows `AUD 1,500.00` Revenue + `AUD 50.00` Realized FX Gain.

---

## 3. Core Greenfields SQLite Schema DDL

Define these tables and constraints directly in `src/models/ledger/db.js`:

```sql
-- 1. ISO-4217 Currency Registry
CREATE TABLE IF NOT EXISTS currencies (
  code TEXT PRIMARY KEY,              -- e.g. 'AUD', 'USD', 'JPY', 'KWD'
  name TEXT NOT NULL,
  symbol TEXT NOT NULL,
  minor_units INTEGER NOT NULL CHECK (minor_units IN (0, 2, 3)),
  is_active INTEGER NOT NULL DEFAULT 1
);

-- 2. Ledger-Scoped Exchange Rates
CREATE TABLE IF NOT EXISTS exchange_rates (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ledger_id INTEGER NOT NULL REFERENCES ledgers(id) ON DELETE CASCADE,
  base_currency TEXT NOT NULL REFERENCES currencies(code),
  quote_currency TEXT NOT NULL REFERENCES currencies(code),
  rate_date TEXT NOT NULL,            -- YYYY-MM-DD
  rate_type TEXT NOT NULL CHECK (rate_type IN ('spot', 'period_end', 'average')),
  rate_nanos INTEGER NOT NULL CHECK (rate_nanos > 0),
  source TEXT NOT NULL DEFAULT 'manual',
  created_by INTEGER REFERENCES users(id),
  created_at TEXT NOT NULL,
  UNIQUE (ledger_id, base_currency, quote_currency, rate_date, rate_type)
);

-- 3. Accounts (currency_code NULL = multi-currency; explicit = locked)
-- Add to accounts table:
--   currency_code TEXT REFERENCES currencies(code),
--   fx_revaluation_mode TEXT NOT NULL DEFAULT 'none'
--     CHECK (fx_revaluation_mode IN ('none', 'balance', 'subledger'))

-- 4. Journal Entries & Lines (first-class dual-currency)
-- Add to journal_entries:
--   currency_code TEXT NOT NULL REFERENCES currencies(code),
--   fx_rate_nanos INTEGER NOT NULL CHECK (fx_rate_nanos > 0),
--   fx_kind TEXT CHECK (fx_kind IN ('realized', 'unrealized_revaluation', 'fx_transfer'))
--
-- journal_lines monetary columns & CHECK invariants:
--   currency_code TEXT NOT NULL REFERENCES currencies(code),
--   fx_rate_nanos INTEGER NOT NULL CHECK (fx_rate_nanos > 0),
--   txn_debit_minor INTEGER NOT NULL DEFAULT 0 CHECK (txn_debit_minor >= 0),
--   txn_credit_minor INTEGER NOT NULL DEFAULT 0 CHECK (txn_credit_minor >= 0),
--   base_debit_minor INTEGER NOT NULL DEFAULT 0 CHECK (base_debit_minor >= 0),
--   base_credit_minor INTEGER NOT NULL DEFAULT 0 CHECK (base_credit_minor >= 0),
--   CHECK (NOT (txn_debit_minor > 0 AND txn_credit_minor > 0)),
--   CHECK (NOT (base_debit_minor > 0 AND base_credit_minor > 0)),
--   CHECK (base_debit_minor > 0 OR base_credit_minor > 0)
```

> **Why `txn_debit_minor` and `txn_credit_minor` may both be `0`:** Base-currency-only lines—such as **Unrealized FX Revaluation** adjustments and **Realized FX Gain/Loss** lines—adjust the base carrying value without changing the underlying foreign-currency balance.

---

## 4. Phased Greenfields Refactor Order

Execute in five focused phases so the codebase and `npm test` remain coherent at each milestone:

### Phase 1: Currency Registry, `Money` Helpers & FX Rate Engine *(Implemented)*
* **Schema (`src/models/finance/fx-schema.js`, `src/models/ledger/db.js`):** Add `currencies` (seeded with 29 ISO-4217 currencies) and `exchange_rates`, wired via `ensureFxSchema(db)` in `createDatabase()`. Seed default FX Gain/Loss accounts per ledger (**Realized FX Gain**, **Realized FX Loss**, **Unrealized FX Gain**, **Unrealized FX Loss**) via `seedDefaultFxAccounts()`.
* **Helpers (`src/models/ledger/money.js`, `src/models/ledger/accounting-helpers.js`):** Add currency-aware minor-unit helpers (`parseAmountToMinorUnits`, `parsePositiveMinor`, `parseNonNegativeMinor`, `assertPositiveMinorInt`, `assertNonNegativeMinorInt`, `formatMinorUnits`) and `Money` helpers (`createMoney`, `addMoney`, `subtractMoney`, `negateMoney`, `sumMoney`, `assertSameCurrency`), re-exported alongside `*_cents` helpers until Phase 2's rename.
* **FX Model (`src/models/finance/fx.js`):** Implement `convertForeignToBaseMinor()`, `convertBaseToForeignMinor()`, `recordExchangeRate()`, `importExchangeRatesCsv()`, `lookupExchangeRate()` (exact date match, configurable fallback to latest prior spot rate, and inverse-rate derivation), and `convertAmount()`.
* **Permissions & Routes:** Add `fx.rates.manage` and `fx.revalue` to `src/models/auth/permissions.js` (including predefined finance/bookkeeping roles), and expose authenticated CRUD/CSV import/lookup/convert routes in `src/controllers/fx.js`.

### Phase 2: Flag-Day `*_minor` Refactor of Core Ledger & Integrity
* **Schema & Core GL (`db.js`, `ledger.js`):** Rename `ledgers.currency` → `ledgers.base_currency` (FK to `currencies(code)`), switch `journal_entries` and `journal_lines` to `currency_code`, `fx_rate_nanos`, `txn_*_minor`, and `base_*_minor`. Update `createJournalEntry()` to enforce account currency locks and auto-convert foreign lines using `convertForeignToBaseMinor()`, and update `voidJournalEntry()` to mirror both `txn_*_minor` and `base_*_minor`.
* **Integrity (`src/models/ledger/accounting-integrity.js`):** Update balance checks to `SUM(base_debit_minor) === SUM(base_credit_minor)`, verify `fx_rate_nanos === 1_000_000_000` whenever `currency_code === ledger.base_currency`, verify locked-currency accounts only contain matching lines, and verify single-foreign-currency standard entries balance in `txn_*_minor` as well.
* **Downstream `*_minor` Rename:** Update `reports.js`, `budgets.js`, `assets.js`, `inventory.js`, `payroll.js`, `approvals.js`, `recurring.js`, and `tutorials/` to read/write `base_*_minor` (and `txn_*_minor` where applicable) and update existing tests.

### Phase 3: Unified Bank Reconciliation & Currency Transfers
* **Reconciliation (`src/models/ledger/reconciliation.js`):** Match all bank/credit-card statement imports against `txn_debit_minor` / `txn_credit_minor` using the account's currency `minor_units` (defaulting to `ledger.base_currency` when `accounts.currency_code` is `NULL`). Book reconciliation adjustments (bank fees/interest) in the account's native currency and convert to base at the statement date's spot rate.
* **FX Transfers (`src/models/finance/fx.js`):** Add `recordCurrencyTransfer()` for moving funds between accounts of different currencies (e.g., `AUD Bank` → `USD Bank`), explicitly capturing the execution rate and any bank wire fee while balancing in base currency without artificial FX gain/loss.

### Phase 4: Multi-Currency AR, AP, Credit Memos & Tax
* **Schema (`db.js`):** Add `default_currency` to `contacts`, and use `currency_code`, `fx_rate_nanos`, `txn_subtotal_minor`, `txn_tax_minor`, `txn_total_minor`, `txn_paid_minor`, `base_subtotal_minor`, `base_tax_minor`, `base_total_minor`, and `base_paid_minor` natively on `invoices` and `bills`.
* **Sub-Ledgers (`receivables.js`, `payables.js`):**
  * Freeze the booking `fx_rate_nanos` when posting an invoice or bill.
  * On full or partial payment, relieve AR/AP proportionally at the **booking rate**, post cash at the **settlement rate**, and post the delta to **Realized FX Gain/Loss** atomically inside `runInTransaction()`.
  * On the final installment of a partially paid document, relieve `remainingBaseMinor` directly (rather than multiplying the final fraction) so the document closes to exact `0` in both `txn` and `base` with no 1-cent dangling balance.
  * Ensure voiding a payment reverses its realized FX line and restores both `txn_paid_minor` and `base_paid_minor`.
* **Indirect Tax (`src/models/finance/tax.js`):** Compute tax in the transaction currency for document display, then convert tax lines to base currency at the invoice/supply date rate so BAS/VAT/GST returns remain strictly in the statutory base currency.

### Phase 5: Period-End Unrealized Revaluation, Reports & Controls
* **Revaluation Engine (`src/models/finance/fx.js`):**
  * Implement `previewMonetaryRevaluation(ledgerId, periodEndDate)` (dry run) and `revalueMonetaryBalances(ledgerId, periodEndDate, actor)` covering open foreign AR/AP and foreign-currency Bank/Cash accounts (`fx_revaluation_mode IN ('balance', 'subledger')`).
  * Seed AR/AP/Bank FX Revaluation valuation contra-accounts and post one grouped `adjusting` entry (`fx_kind = 'unrealized_revaluation'`) against Unrealized FX Gain/Loss, and schedule its **Day-1 next-period auto-reversal** through `src/models/ledger/recurring.js`.
* **Period Close, Reports & Governance (`periods.js`, `reports.js`, `approvals.js`, `change-packages.js`):**
  * Add a period-end checklist item in `periods.js` verifying `period_end` rates and revaluation status whenever open foreign monetary balances exist.
  * Update `reports.js` to place Realized/Unrealized FX Gain/Loss under Other Income / Other Expense on multi-step P&L, add the FX cash-effect line to Indirect Cash Flow, and add an **FX Exposure & Open Foreign Balances** report.
  * Gate `revalueMonetaryBalances()` behind `fx.revalue` (and optional 4-eyes approval in `approvals.js`), and include enabled `currencies` and FX account mappings in `change-packages.js` snapshots.

---

## 5. Key Invariants & Edge Cases to Enforce in Tests

* **Non-Monetary Accounts Stay Historical:** Fixed assets (`assets.js`), inventory cost layers (`inventory.js`), and equity accounts must **never** be revalued at month-end—once a foreign purchase converts into base-currency cost at acquisition, depreciation and FIFO/Weighted-Average COGS run purely in base currency.
* **Zero-Decimal & Three-Decimal Currencies:** Include automated tests covering `JPY` (`0` decimals) and `KWD` (`3` decimals) alongside `AUD`/`USD` (`2` decimals) to verify parsing, formatting, and `BigInt` scaling.
* **Reversal Symmetry:** Voiding any foreign journal entry, invoice payment, or bill payment must leave both `SUM(txn_debit_minor - txn_credit_minor) === 0` and `SUM(base_debit_minor - base_credit_minor) === 0`.
