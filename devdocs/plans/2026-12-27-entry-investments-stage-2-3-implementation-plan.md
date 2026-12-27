# Entry.Investments Stage 2 and Stage 3 Implementation Plan

<!-- lifecycle-metadata -->
> **Status:** `Approved`
> **Owner:** entry.investments
> **Updated:** 2026-12-27
> **Roadmap Stage:** Wave 5 (Stage 1 MVP is live in `apps/investments/*`. Stages 2–3 follow [Investment Management Staged Delivery Spec](../../docs/specs/investment-management-staged-delivery.md))
> **Linked Issues:** #70, #124, #125, #156, #233

## 1. Purpose and Scope

This plan governs the active delivery of **Stage 2** and **Stage 3** for `entry.investments` (`apps/investments/`). It aligns directly with [docs/specs/investment-management-staged-delivery.md](../../docs/specs/investment-management-staged-delivery.md) (`#70`), [docs/specs/modules/entry-investments.md](../../docs/specs/modules/entry-investments.md), and Wave 5 of [2026-12-10-entry_erp_unified_roadmap.md](2026-12-10-entry_erp_unified_roadmap.md).

- **Already delivered (Stage 1 MVP):** Securities master, buy/sell trade tickets, brokerage fees, cash settlement, `BigInt` FIFO tax lots, and realized gain/loss. Stage 1 also delivers the transactional `outbox` to `Entry.Books` and control-account tie-out in `apps/investments/`.
- **Active scope (Stage 2):** Cash dividends, dividend reinvestment plans (DRP), Australian franking credits, splits and consolidations, return of capital, and 12-month CGT discount parcel tracking.
- **Active scope (Stage 3):** Fixed-income instruments, accrued interest, effective-interest amortization, FX settlement gain/loss, and period-end unrealized MTM/FX revaluation.
- **Explicitly deferred (requires a new ADR):** Complex OTC derivatives (options, swaps, futures margining) and AASB 9 / ASC 815 hedge accounting are deferred. OAS lattices, Monte Carlo MBS valuation, GIPS composite attribution, and Kimball OLAP warehouses are also deferred. See [2026-12-13-enterprise_investment_management_erp_implementation_plan.md](2026-12-13-enterprise_investment_management_erp_implementation_plan.md) for the superseded reference vision.

## 2. Architecture and Precision Boundaries

1. **Persistence (`node:sqlite`):** `Entry.Investments` uses an isolated per-system SQLite database (`data/apps/investments/<slug>.db`) with WAL mode, `foreign_keys = ON`, and forward-only migrations per [ADR-0026](../../docs/adr/0026-sqlite-persistence-profile-and-boundary.md).
2. **Financial authority (`ADR-0001`, `ADR-0006`):** `Entry.Investments` owns operational instruments, holdings, tax lots, corporate actions, and valuation snapshots. `Entry.Books` owns all double-entry journals and control accounts via `POST /api/v1/ledger-events`.
3. **Numeric precision:** All quantities (`10^8`), prices (`10^6`), FX rates (`10^6`), and yields (`10^8`) use exact `BigInt` scaled integers stored as canonical decimal `TEXT` or `INTEGER` cents. Rounding occurs once at the `Entry.Books` posting boundary using half-away-from-zero (`src/models/investments/precision-boundary.js`).

## 3. Executable SQLite DDL for Stage 2 and Stage 3 (`inv_*`)

The following tables extend `apps/investments/db.js` directly in SQLite (`node:sqlite`):

```sql
-- Stage 2: Corporate actions and distributions
CREATE TABLE IF NOT EXISTS inv_corporate_actions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  instrument_id INTEGER NOT NULL,
  action_type TEXT NOT NULL CHECK (action_type IN ('DIVIDEND', 'DRP', 'SPLIT', 'CONSOLIDATION', 'RETURN_OF_CAPITAL')),
  ex_date TEXT NOT NULL,
  record_date TEXT NOT NULL,
  payment_date TEXT NOT NULL,
  ratio_numerator TEXT,
  ratio_denominator TEXT,
  cash_per_unit_micros TEXT,
  franking_percent_bps INTEGER NOT NULL DEFAULT 0 CHECK (franking_percent_bps BETWEEN 0 AND 10000),
  status TEXT NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT', 'APPROVED', 'POSTED', 'REVERSED')),
  idempotency_key TEXT UNIQUE,
  created_by TEXT NOT NULL,
  approved_by TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS inv_distributions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  corporate_action_id INTEGER NOT NULL REFERENCES inv_corporate_actions(id),
  portfolio_id INTEGER NOT NULL,
  entitled_units_e8 TEXT NOT NULL,
  gross_amount_cents INTEGER NOT NULL,
  franking_credit_cents INTEGER NOT NULL DEFAULT 0,
  withholding_tax_cents INTEGER NOT NULL DEFAULT 0,
  net_cash_cents INTEGER NOT NULL,
  drp_units_issued_e8 TEXT,
  drp_lot_id INTEGER,
  outbox_event_id INTEGER,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Stage 3: Fixed income accruals and MTM/FX valuation snapshots
CREATE TABLE IF NOT EXISTS inv_fixed_income_accruals (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  instrument_id INTEGER NOT NULL,
  portfolio_id INTEGER NOT NULL,
  period_start TEXT NOT NULL,
  period_end TEXT NOT NULL,
  coupon_accrued_cents INTEGER NOT NULL,
  eir_amortization_cents INTEGER NOT NULL DEFAULT 0,
  currency TEXT NOT NULL,
  fx_rate_micros TEXT NOT NULL DEFAULT '1000000',
  functional_amount_cents INTEGER NOT NULL,
  outbox_event_id INTEGER,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS inv_valuation_snapshots (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  as_of_date TEXT NOT NULL,
  portfolio_id INTEGER NOT NULL,
  instrument_id INTEGER NOT NULL,
  units_e8 TEXT NOT NULL,
  market_price_micros TEXT NOT NULL,
  fx_rate_micros TEXT NOT NULL DEFAULT '1000000',
  cost_basis_cents INTEGER NOT NULL,
  market_value_cents INTEGER NOT NULL,
  unrealized_gain_loss_cents INTEGER NOT NULL,
  outbox_event_id INTEGER,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (as_of_date, portfolio_id, instrument_id)
);
```

## 4. Stage 2 and Stage 3 Delivery Increments

### Stage 2: Corporate Actions, Distributions and CGT
1. Add `inv_corporate_actions` and `inv_distributions` migrations in `apps/investments/db.js`.
2. Implement dividend, DRP lot creation, franking credit, split/consolidation, and return-of-capital cost-base adjustment calculations in `apps/investments/corporate-actions.js`.
3. Emit balanced ledger events (`investment.dividend_received`, `investment.corporate_action_applied`) to `Entry.Books` via `outbox_events`.
4. Add unit and integration tests verifying zero orphaned tax lots and `$0.00` GL control-account tie-out.

### Stage 3: Fixed Income and Multi-Currency Valuations
1. Add `inv_fixed_income_accruals` and `inv_valuation_snapshots` migrations in `apps/investments/db.js`.
2. Implement fixed-income coupon accrual, effective-interest amortization, FX settlement gain/loss, and period-end MTM/FX revaluation using `src/models/core/reference-data.js` BigInt FX rates.
3. Emit balanced ledger events (`investment.interest_accrued`, `investment.revaluation_posted`) respecting `Entry.Books` period locks.
4. Add integration tests proving integer-cent conservation across multi-currency disposals and revaluations.
