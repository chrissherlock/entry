# Currency-Aware Fixed-Point Monetary Precision Model

This specification defines the single normative fixed-point monetary precision model for Entry (`#126`). Entry.Books, all satellite modules, API schemas, and contributor guides reference this contract and use the shared implementation in `packages/shared-runtime/money.js`.

## 1. Core Principles

1. **No binary floating-point money:** Never calculate, store, sum, convert, or format monetary amounts with IEEE-754 floating-point arithmetic (`Number` division, `Math.round`, or `(cents / 100).toFixed(2)`).
2. **Explicit currency and minor units:** Every monetary value carries an ISO-4217 3-letter currency code and an explicit minor-unit exponent (`0`, `2`, or `3`). Never assume every currency uses two decimal places.
3. **Exact `BigInt` intermediate arithmetic:** Perform multiplication, division, FX conversion, tax calculation, and allocation in exact `BigInt` integer ratios. Round only at documented accounting boundaries.
4. **Fail-closed safe-integer boundaries:** Reject any JavaScript `Number` outside `Number.MIN_SAFE_INTEGER..Number.MAX_SAFE_INTEGER` (`±9,007,199,254,740,991`). Serialize out-of-range `BigInt` values as canonical decimal strings.

## 2. Precision Tiers

| Tier | Representation | Scale / Unit | Authoritative Helper |
|---|---|---|---|
| Entered amounts | Decimal string or exact integer minor units | Currency minor units (`0`, `2`, or `3` per ISO-4217) | `parseDecimalToMinorBigInt`, `parseAmountToMinorUnits` |
| Intermediate calculations | Exact rational `BigInt` (`numerator / denominator`) | Arbitrary precision | `roundBigIntRatio` |
| Exchange rates (FX) | Scaled `BigInt` nanounits | `10^9` (`FX_RATE_SCALE = 1_000_000_000n`) | `convertMoneyWithFxRate` |
| Tax rates | Integer basis points (`rateBps`) | `10^4` (`TAX_BPS_SCALE = 10_000n`, `1000` = `10.00%`) | `calculateTaxMinor` |
| Splits and allocations | Exact integer minor units with remainder conservation | Currency minor units (`sum(parts) === total`) | `allocateMoney` |
| Persisted journal postings | SQLite `INTEGER` minor units (`debit_cents`, `credit_cents`, transaction minor columns) | Currency minor units with safe-integer / `BigInt` checks | `createMoney`, `sumMoney`, `toSafeMinorNumber` |

## 3. Rounding Modes and Permitted Boundaries

- **Approved rounding modes (`ROUNDING_MODES`):**
  - `HALF_EVEN` (default — banker's rounding): Used for FX conversions, tax calculations, and interest/accrual boundaries.
  - `HALF_UP`: Used only when an explicit statutory or contractual rule requires half-away-from-zero rounding.
  - `TRUNCATE`: Used only for explicit floor/truncation rules.
- **Permitted rounding boundaries:**
  1. **Line boundary:** Quantity times unit price rounds once per invoice or journal line.
  2. **Tax boundary:** Tax rounds per line or per document according to the tax jurisdiction rule, never twice.
  3. **FX boundary:** Transaction-currency amounts convert to functional currency once per posted line using `10^9` nanounit rates and `HALF_EVEN`.
  4. **Journal posting boundary:** Every posted journal entry balances strictly in minor units (`totalDebits === totalCredits` in `BigInt`, verified by `assertBalancedLines()`).
  5. **Reporting boundary:** Reports aggregate persisted minor units in exact integer arithmetic and format with `formatMinorUnits()`.

## 4. Transaction Currency, Functional Currency, and Exchange Rates

- Each ledger owns one immutable functional currency (`currency` + `minorUnits`).
- Multi-currency journal lines store the transaction currency (`tx_currency`), transaction minor amount, functional minor amount, and the `10^9`-scaled exchange rate (`rateNano`).
- `convertMoneyWithFxRate()` scales across differing minor-unit exponents (`0`, `2`, `3`) in one `BigInt` ratio before applying a single rounding step.

## 5. Safe `BigInt`, SQLite, and JSON Conversion Rules

- SQLite `INTEGER` stores signed 64-bit integers (`±9.22 × 10^18`), which exceeds JavaScript's `Number.MAX_SAFE_INTEGER` (`±9.007 × 10^15`).
- `toSafeMinorNumber()` throws `MonetaryPrecisionError` (`SAFE_INTEGER_OVERFLOW`) if a `BigInt` exceeds safe `Number` bounds.
- `addMoney()`, `subtractMoney()`, and `sumMoney()` accumulate in `BigInt` first so intermediate sums cannot silently lose precision before failing closed.
- JSON APIs transmit either safe integer minor units paired with explicit currency codes or canonical decimal strings formatted by `formatMinorUnits()` (which accepts both `Number` and `BigInt`).

## 6. Repository Representation Inventory and Migration Policy

| Area | Current representation | Target / status |
|---|---|---|
| `packages/shared-runtime/money.js` | Normative `BigInt` fixed-point engine (`0`/`2`/`3` minor units, `HALF_EVEN`/`HALF_UP`/`TRUNCATE`, FX, tax, allocations) | Authoritative (`#126`). |
| `src/models/ledger/money.js` | Books adapter delegating to `packages/shared-runtime/money.js` (wrapping `MonetaryPrecisionError` as `LedgerError`) | Unified (`#126`). |
| `src/models/ledger/accounting-helpers.js` | Delegates `formatCentsToDecimal` to `formatMinorUnits(cents, 2)` and cents parsing to shared minor-unit helpers | Unified (`#126`). |
| `src/models/finance/fx.js` | `10^9` nanounit FX rates with `BigInt` `HALF_EVEN` rounding | Aligned with `FX_RATE_SCALE`. |
| `apps/receivables/` | Functional-currency minor units with fail-closed foreign-currency guard (`#180`) | Ready for staged FX adoption. |
| `apps/leases/`, `apps/loans/` | Existing `Math.pow` PV/EIR formulas | Staged migration owned by `#155`. |
| `apps/investments/`, `apps/stock/` | Domain-specific fractional share quantities and unit-cost micro-units | Retain domain quantity precision; round to currency minor units at Books posting boundary. |

### Migration Compatibility
- Existing SQLite `*_cents` columns store exact minor units for 2-decimal ledgers and remain backward-compatible without destructive rewrites.
- Any future schema migration adding currency minor-unit columns must be deterministic, idempotent, and verified by round-trip checksum tests.

## 7. Fixed-Point PV, Annuity, EIR, and Existing-Schedule Compatibility (`#155`)

- **18-decimal `BigInt` financial engine:** `packages/shared-runtime/fixed-point-finance.js` (`FIXED_POINT_SCALE = 10n ** 18n`) implements exact binary exponentiation (`powFixedPoint`), single-sum discounting (`discountAmountFixed`), annuity PV (`presentValueAnnuityFixed`), cash-flow PV (`presentValueCashFlowsFixed`), amortising payments (`amortizingPaymentFixed`), and pure `BigInt` EIR bisection (`solvePeriodicRateBisectionFixed`).
- **Negative-value rounding symmetry:** `roundHalfUpBigInt` and `roundSymmetricCents` round half-away-from-zero symmetrically (`round(2.5) === 3`, `round(-2.5) === -3`), eliminating `Math.round` negative asymmetry.
- **Static guard:** `test/unit/shared/fixed-point-finance.test.js` runs inside `npm run test:accounting` and rejects `Math.pow` and `parseFloat` in guarded money-path files. Non-money retry backoff in `apps/loans/outbox-dispatcher.js` and `apps/leasing/outbox-dispatcher.js` is explicitly excluded.
- **Existing lease and loan schedules:** Already-persisted historical schedule rows remain immutable in SQLite so posted entries and prior period balances never drift. New schedules, prospective modifications, and re-simulations use the exact fixed-point engine. They can differ by at most 1 cent from legacy float schedules on borderline `.5` cases.
