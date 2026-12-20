# Journal Line Transaction-Currency Representation & FX Provenance

> **Status:** Accepted & Implemented (introduced in `books.db` v4; current schema v6, Issue `#61`)
> **Implementation:** [`src/models/ledger/db.js`](../../src/models/ledger/db.js), [`src/models/ledger/ledger.js`](../../src/models/ledger/ledger.js)

---

## 1. Scope Decision

- **In Scope (`books.db` v4):** Preserving original transaction-currency amounts and FX conversion provenance on `journal_lines` while keeping functional-currency `debit_cents` / `credit_cents` authoritative for double-entry balancing and statutory reporting.
- **Explicitly Deferred (Phase 2 FX):** Automated period-end unrealised FX revaluation journals and multi-entity foreign-currency consolidation remain out of scope until separately prioritized.

---

## 2. Schema Columns (`journal_lines`)

The canonical `books.db` schema includes six nullable columns (originally introduced in v4) (100% backward-compatible for functional-currency-only lines):

| Column | Type | Meaning |
| :--- | :--- | :--- |
| `tx_currency` | `TEXT NULL` | ISO-4217 transaction currency code (e.g. `USD`, `JPY`, `EUR`). `NULL` when line is in functional currency. |
| `tx_amount_cents` | `INTEGER NULL` | Minor-unit amount in `tx_currency`. |
| `fx_rate` | `REAL NULL` | Positive finite exchange rate applied to convert `tx_currency` → functional currency. |
| `fx_rate_date` | `TEXT NULL` | Effective date (`YYYY-MM-DD`) of the exchange rate used. |
| `fx_rate_source` | `TEXT NULL` | Rate provenance (e.g., `RBA`, `ECB`, `BANK_SETTLEMENT`, `MANUAL`). |
| `fx_rounding_cents` | `INTEGER NULL` | Explicit rounding residual in functional minor units, if any. |

---

## 3. Defined Treatment for Realised & Unrealised FX Differences

1. **Historical Immutability:** Posted `journal_lines` permanently retain the exact `tx_currency`, `tx_amount_cents`, `fx_rate`, `fx_rate_date`, and `fx_rate_source` used at posting time—never retroactively rewritten when exchange rates change.
2. **Realised FX Gain / Loss on Settlement:** When settling a foreign-currency monetary item (AP/AR/loan) at a settlement rate different from the recognition rate, the functional-currency difference is posted explicitly to a **Realised FX Gain / Loss** P&L account while clearing the original functional carrying amount.
3. **Unrealised FX Revaluation (Deferred):** At period-end (when enabled in Phase 2), open foreign-currency monetary balances are remeasured at the closing spot rate with an auto-reversing journal to **Unrealised FX Gain / Loss**.
