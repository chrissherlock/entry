# Specification: Investment Management Staged Delivery & Accounting-Precision Boundaries

- **Status:** Approved Architecture Specification
- **Date:** 2026-12-14 (Reconciled 2026-12-27 per `#156`)
- **Roadmap Stage:** Wave 5 ([Unified Master ERP Roadmap](../../devdocs/plans/2026-12-10-entry_erp_unified_roadmap.md))
- **Extends:** [ADR-0001](../adr/0001-financial-system-of-record-architecture.md), [ADR-0006](../adr/0006-control-account-enforcement-and-subledger-tie-out.md), [11-Domain ERP Ownership Matrix](erp-module-ownership-matrix.md)
- **Active Implementation Plan:** [Entry.Investments Stage 2 and Stage 3 Implementation Plan](../../devdocs/plans/2026-12-27-entry-investments-stage-2-3-implementation-plan.md)
- **Deferred Reference Vision:** [Enterprise Investment Management Deferred Vision](../../devdocs/plans/2026-12-13-enterprise_investment_management_erp_implementation_plan.md)
- **GitHub Issues:** `#70`, `#156`
- **Reference Implementation:** `src/models/investments/precision-boundary.js`

---

## 1. Purpose

The long-term Investment Management vision covers equities, fixed income, corporate actions, tax lots, derivatives, hedge accounting, and performance analytics. To align with Entry.ERP's Node.js/SQLite and integer-cent `Entry.Books` foundation without creating a parallel financial ledger, delivery is split into **three independently deliverable stages** plus an explicit **deferred list**, governed by strict **BigInt operational-to-accounting precision boundaries**.

---

## 2. Staged Delivery Increments & Dependencies

| Stage | Scope (Independently Deliverable) | Dependencies | Books Control Accounts & Events | Acceptance Gate |
| :--- | :--- | :--- | :--- | :--- |
| **Stage 1 (MVP)** | **Core Equities, ETFs & Cash Settlement:** Securities master, buy/sell trade tickets, brokerage fees, cash settlement, FIFO / Specific-Parcel tax lots, realized gain/loss. | `Entry.Core` (Layer 0), `Entry.Books` (`ADR-0006` control accounts + Posting Rules). | `Investment Portfolio Cost`, `Brokerage Cash Clearing`, `Realized Gain/Loss` via `investment.trade_settled`. | Subledger total cost basis ties to GL control account to `$0.00` across buy, partial sell, and full disposal. |
| **Stage 2** | **Corporate Actions, Distributions & CGT:** Cash dividends, DRP, franking credits, splits/consolidations, return of capital, AU 12-month CGT discount tracking. | Stage 1 + `Entry.Tax` statutory interface. | `Dividend Income`, `Franking Credits Memo`, `Investment Portfolio Cost` via `investment.dividend_received`, `investment.corporate_action_applied`. | Cost-base adjustments and DRP lots reconcile to Books journals with zero orphaned tax lots. |
| **Stage 3** | **Fixed Income & Multi-Currency Valuations:** Bonds, accrued interest, effective-interest amortization, FX settlement & period-end unrealized MTM/FX revaluation. | Stage 2 + `Entry.Core` BigInt FX rates (`src/models/core/reference-data.js`). | `Accrued Interest Receivable`, `Unrealized MTM/FX Reserve` via `investment.interest_accrued`, `investment.revaluation_posted`. | FX settlement gain/loss and accrued interest conserve integer cents under `Entry.Books` period locks. |
| **Deferred (Out of Scope for Stages 1–3)** | Complex OTC derivatives (options, swaps, futures margining), AASB 9 / ASC 815 hedge accounting, institutional GIPS composite performance attribution, and external OLAP warehouses. | Proven Stage 1–3 production stability. | N/A until promoted via new ADR. | Explicitly excluded from initial releases to keep scope testable and auditable. |

---

## 3. Operational Precision vs. Accounting Posting Precision

Operational calculations in `Entry.Investments` **never use IEEE-754 floating-point arithmetic**. All quantities, prices, rates, and FX conversions use exact **BigInt scaled integers** stored as canonical decimal strings (`TEXT`) or integer minor units in SQLite:

| Quantity Class | Operational Scale | Representation | Rounding Rule |
| :--- | :---: | :--- | :--- |
| **Units / Shares** | `10^8` (8 dp) | Exact scaled BigInt / `TEXT` | Exact input; fractional DRP/splits rounded half-away-from-zero at 8 dp |
| **Unit Prices** | `10^6` (6 dp) | Exact scaled BigInt / `TEXT` | Exact execution price; VWAP rounded half-away-from-zero at 6 dp |
| **FX Exchange Rates** | `10^6` (6 dp) | Exact scaled BigInt (from `Entry.Core`) | Exact dated rate at trade/settlement date |
| **Yields / Interest Rates** | `10^8` (8 dp) | Exact scaled BigInt | Day-count accrual rounded only at the posting boundary |
| **Books Posting Amounts** | Currency minor unit (`10^2` for AUD/USD/EUR; `10^0` for JPY) | Integer minor units (`cents`) | **Half-away-from-zero** applied **once** at the posting boundary (`computeTradeSettlementCents`) |

### Zero-Drift Conservation Rule
When a single trade disposes of multiple tax lots, each lot's proportional proceeds are rounded to integer cents and any sub-cent remainder (`totalProceedsCents - sum(lotProceedsCents)`) is allocated deterministically to the largest/final lot (or explicitly surfaced as `roundingResidualCents`) so that:
$$\sum \text{Lot Proceeds (cents)} = \text{Total Settlement Proceeds (cents)} \quad \text{and} \quad \sum \text{Debits} = \sum \text{Credits}$$

---

## 4. Persistence & Non-Authoritative Analytical Store Boundary

1. **Operational Store (`data/apps/investments/<slug>.db`):** Owns securities master, trade tickets, immutable tax-lot ledger, corporate action events, market price quotes, and local transactional outbox (`outbox_events`).
2. **Financial System of Record (`Entry.Books`, `books.db`):** Owns all double-entry journals, control accounts (`Investment Portfolio Cost`, `Brokerage Cash Clearing`), period locks, and statutory financial statements. Every financial consequence flows through `POST /api/v1/ledger-events` (trusted first-party outbox) or `POST /api/v1/accounting/commands` — never direct SQLite writes.
3. **Subledger Reconciliation:** `Entry.Investments` exposes `GET /investments/api/v1/reconciliation/control-balances?asOf=YYYY-MM-DD` (matching `control-reconciliation 1.1` from `ADR-0006`) so `Entry.Books` verifies `GL Balance - Subledger Cost Basis - Pending Outbox = $0.00`.
4. **Non-Authoritative Analytical Store (Optional Future Addition):** If time-series analytics (e.g., daily TWRR/MWRR, benchmark overlays, or multi-year risk metrics) later justify a columnar analytical engine (such as DuckDB/Parquet), it must operate strictly as a **read-only, rebuildable projection** fed asynchronously from committed outbox events. It **never** originates journals, **never** holds authoritative tax-lot balances, and can be dropped and rebuilt deterministically from the operational and Books event logs.
