# Module Specification: `Entry.Investments` (`entry.investments`)

> **Document Level:** Level 4 (Canonical Module Specification)
> **Canonical Module Key:** `entry.investments` (`investments`)
> **Codebase Path:** `apps/investments/`, `src/models/investments/precision-boundary.js`
> **Governing ADRs & Specs:** [ADR-0006](../../adr/0006-control-account-enforcement-and-subledger-tie-out.md), [ADR-0008](../../adr/0008-cross-module-domain-ownership-matrix.md), [ADR-0010](../../adr/0010-transactional-outbox-and-event-delivery-lifecycle.md), [ADR-0012](../../adr/0012-per-module-rbac-and-cross-module-sod-conflict-matrix.md), [Investment Staged Delivery & Precision Boundary](../investment-management-staged-delivery.md)

---

## 1. Domain Ownership & Boundaries
- **Owns:** Core equities & ETFs security master, buy/sell trade execution recording, **BigInt fixed-point precision boundary** (8-decimal share units, 6-decimal unit prices & FX rates, exact integer-cent GL conversion), **FIFO tax-lot tracking**, and realized capital gains / disposal schedules (feeding `Entry.Tax` CGT parcels).
- **Financial Authority Boundary:** Emits trade settlement, dividend/distribution, and realized capital gain events via `investment_events_outbox` → `POST /api/v1/ledger-events` in `Entry.Books`.

---

## 2. Storage & Database Schema
- **Database:** `data/apps/investments/<slug>.db`
- **Tables:** `investment_securities`, `investment_trades`, `investment_tax_lots`, `investment_disposals`, `investment_events_outbox`.

---

## 3. REST API Surface (`/investments/api/v1/*`)
- **Health & Securities:** `GET /health`, `GET/POST /api/v1/securities`.
- **Trades & Tax Lots:** `POST /api/v1/trades/buy`, `POST /api/v1/trades/sell`.
- **Reconciliation & Outbox:** `GET /api/v1/reconciliation/control-balances?asOf=YYYY-MM-DD`, `POST /api/v1/outbox/dispatch`.

---

## 4. Trusted Outbox Events & Recommended Posting Rules

**Implementation status:** The table below is a legacy recommendation, not an authoritative list of active producer events. For current source-verified event names, journal derivation, producer status and gaps, see the [Cross-Module Accounting Posting Rules Register](../accounting-posting-rules-register.md). Do not treat a Books handler or a recommended row as proof that this module currently emits the event.

| Event Type | Role Scope | Default Debit | Default Credit | Tax Treatment |
| :--- | :---: | :--- | :--- | :--- |
| `investment.trade_buy` | `*` | `1450` Investment Holdings | `1000` Cash at Bank | `NONE` |
| `investment.trade_sell` | `*` | `1000` Cash at Bank | `1450` Investment Holdings | `NONE` |
| `investment.dividend_received` | `*` | `1000` Cash at Bank | `4200` Dividend & Distribution Income | `NONE` |
| `investment.realized_gain` | `*` | `1450` Investment Holdings | `4250` Realized Capital Gains | `NONE` |

---

## 5. Control Accounts, RBAC & SoD (`ADR-0012`)
- **Portfolio Accounts:** `1450` Investment Holdings, `4200` Dividend & Distribution Income, `4250` Realized Capital Gains.
- **SoD Rules:**
  - `SOD-HIGH-03`: Investments Operator + Books Control Override
  - `SOD-CRIT-02`: Module Admin + Approver/Owner on `investments`
- **UI & Onboarding:** Mounted at `/investments`; supports post-cutover opening calibration at `/onboarding?module=investments`.
