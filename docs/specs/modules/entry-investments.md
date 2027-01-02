# Module Specification: `Entry.Investments` (`entry.investments`)

| Metadata | Details |
| :--- | :--- |
| **Document Level** | Level 4 — Canonical Module Specification |
| **Spec Standard** | [Module Specification Standard](../module-specification-standard.md) |
| **Canonical Module Key** | `entry.investments` (`investments`) |
| **Codebase Path** | `apps/investments/`, `src/models/investments/precision-boundary.js` |
| **Canonical UI / API Mount** | `/investments` (v2 workbench `/v2/#investments`) and `/investments/api/v1/*` |
| **Governing ADRs & Companion Specs** | [ADR-0006](../../adr/0006-control-account-enforcement-and-subledger-tie-out.md), [ADR-0008](../../adr/0008-cross-module-domain-ownership-matrix.md), [ADR-0010](../../adr/0010-transactional-outbox-and-event-delivery-lifecycle.md), [ADR-0012](../../adr/0012-per-module-rbac-and-cross-module-sod-conflict-matrix.md), [Investment Staged Delivery & Precision Boundary](../investment-management-staged-delivery.md) |
| **Last Source Audit** | 2027-01-01 |

---

## 1. Domain Primer, Module Overview, Scope & Where It Fits

### 1.1 Plain-English Domain Primer (Zero Prior Knowledge Assumed)

An **investment portfolio** holds marketable financial securities — such as listed company shares (e.g. `ASX:BHP`, `NASDAQ:AAPL`), Exchange-Traded Funds (ETFs like `ASX:VAS`), or managed funds. Unlike a simple bank account where every dollar is identical, every purchase of shares creates a distinct **Tax Lot** (parcel) with its own **purchase date**, **quantity** (which can be fractional, such as `12.34567890` units from a Dividend Reinvestment Plan), and **cost base** (purchase price plus brokerage fees).

When you later sell some of your holdings, two critical things happen:
1. **Tax-Lot Matching (e.g. FIFO):** You must match the sold units against specific earlier purchase lots to determine the exact **Cost Base** being disposed of and how long each lot was held.
2. **Realised Capital Gain or Loss:** `Net Sale Proceeds − Matched Cost Base = Realised Capital Gain (or Loss)`. In Australia, if a personal or trust investor held a tax lot for **more than 12 months**, they are typically eligible for the **50% Capital Gains Tax (CGT) discount** on that parcel.

Because share units require up to **8 decimal places** and foreign-exchange (FX) prices require up to **6 decimal places**, ordinary JavaScript floating-point numbers (`Number`) would introduce penny-level rounding bugs. `Entry.Investments` solves this with a strict **BigInt Fixed-Point Precision Boundary** (`src/models/investments/precision-boundary.js`) that keeps all lot math exact and converts cleanly to integer cents at the `Entry.Books` ledger boundary.

**Key Terms Glossary**
- **Tax Lot (Parcel):** An immutable record of a single acquisition of a security, tracking original units, remaining units, cost base in cents, and acquisition date.
- **Cost Base:** The total economic cost of acquiring a parcel (`Units × Unit Price × FX Rate + Brokerage`), used to compute capital gains upon sale.
- **DRP (Dividend Reinvestment Plan):** Using a cash dividend to automatically acquire additional (often fractional) units of the same security, creating a new tax lot.
- **Franking Credit (Australia):** A tax credit attached to Australian company dividends representing corporate tax already paid by the company.
- **Negative Net Settlement:** A rare edge case where brokerage fees on a tiny disposal exceed gross sale proceeds, resulting in a net cash outflow (`Credit Cash at Bank`) alongside a realised capital loss (`a77c1489`).
- **Corporate Action:** An event initiated by an issuer that changes holdings or cost base — such as a share split (e.g. 2-for-1), consolidation, return of capital, or demerger.

### 1.2 Where `Entry.Investments` Fits in Entry.ERP

`Entry.Investments` is the **authoritative securities, tax-lot, and realised-CGT subledger**. It records trade/settlement dates and net cash amounts, and currently emits trade buy/sell events via `investment_events_outbox` to `Entry.Books`. Dividend/distribution and corporate-action event producers are planned Stage 2 work, not current implementation (#1040 AC-03). Treasury cash-account settlement and Tax CGT-parcel feeds are declared target relationships, not current producer/receiver integrations.

```mermaid
flowchart LR
    TREAS["Entry.Treasury<br/>(Brokerage Cash<br/>Settlement Accounts)"]
    INV["Entry.Investments<br/>(Securities Master, 8-dp BigInt<br/>Tax Lots, FIFO Matching;<br/>Stage 2: Dividends / Corporate Actions)"]
    BOOKS["Entry.Books<br/>(1450 Investment Holdings,<br/>4200 Dividends &<br/>4250 Realised Capital Gains)"]
    TAX["Entry.Tax<br/>(CGT Parcels, 12-Month<br/>Discount & Franking Credits)"]

    TREAS -.->|"Target: brokerage cash settlement link<br/>(no current adapter)"| INV
    INV -->|"Transactional Outbox<br/>(investment.trade_buy / sell;<br/>Stage 2 dividend events planned)"| BOOKS
    BOOKS -->|"Books Event ID &<br/>Journal Entry ID Ack"| INV
    INV -.->|"Target: realised CGT parcels<br/>(no current producer)"| TAX
```

### Current implementation status — module edges

- **Leases, Stock, Payroll, Receivables, Payables, Assets and Projects:** No direct Investments module client, route, event, query or service injection was found in current supported source. Books is the shared accounting receiver; that does not create cross-module integrations among these operational modules.
- **Books↔Investments:** Implemented in both directions for the current Stage 1 scope. Investments emits `investment.trade_buy` and `investment.trade_sell` through `investment_events_outbox`; Books independently validates and derives the journal. Books queries Investments control balances with explicit authorized book/entity and ledger scope (#1126). The route rejects missing, malformed, unauthorized or mismatched scope. Investments `book_id` maps to the response `bookId` and `entityId`; `ledgerId` scopes trades, tax lots, disposals and pending outbox rows. Control balance is reconstructed in ledger functional currency as of the requested date. Pending outbox projection uses the same scope and as-of date. The Books handler/preset for `investment.dividend_received` does not establish an Investments producer; dividend/distribution and corporate-action producers remain planned under [#1040 AC-03](https://github.com/chrissherlock/entry/issues/1040).
- **Loans↔Investments:** Investments exposes lifecycle-aware instrument detail to Loan through `GET /api/v1/securities/:id` with `loans:hedge_instrument:read` receiver authority. Instruments carry type, lifecycle status, version and effective dates. See #1124.
- **Investments→Books:** Implemented through `investment_events_outbox`; Books derives the journal from the business event and returns Books event/journal identifiers to the Investments outbox.
- **Investments↔Treasury:** No Investments client or Treasury receiver/acknowledgement is currently wired. `investment_trades` stores `trade_date`, `settlement_date` and `net_settlement_cents`; the Books event posts against the Books account role `treasury.cash_at_bank`. This does not create a Treasury transaction, bind a Treasury account ID, match an imported bank statement line or prove brokerage settlement. The Treasury relationship remains a target-only settlement integration, owned by [#1040 AC-07](https://github.com/chrissherlock/entry/issues/1040).
- **Investments→Tax:** The current Investments app has no Tax client, producer outbox event or receiver acknowledgement for CGT parcels/franking summaries. Local disposal and tax-lot records do not establish a Tax feed. The target relationship is tracked by [#1040 AC-07](https://github.com/chrissherlock/entry/issues/1040) and [#1037 AC-05](https://github.com/chrissherlock/entry/issues/1037).
- **External brokerage systems:** No brokerage order execution, custodian API, bank payment API or market-data provider connector is established by the current trade-entry and Books posting workflow. Operator-entered trades and later bank statement imports remain separate external-system/manual steps.

### 1.3 Module Scope (In-Scope vs. Out-of-Scope)

| In-Scope (`Entry.Investments` Owns) | Out-of-Scope (Owned Elsewhere) |
| :--- | :--- |
| Equities, ETFs, and managed-fund security master (ticker, exchange, currency, ISIN) | Chart of Accounts, general ledger storage, and consolidated balance sheets (`Entry.Books`) |
| BigInt fixed-point precision math (8-dp share units, 6-dp prices & FX rates, exact cent GL conversion) | Bank statement imports and cash-account reconciliation (`Entry.Treasury`) |
| Buy/sell trade recording (including negative net sell settlements), FIFO tax-lot matching, and disposal schedules | Income-tax return assembly, BAS lodgement, and Review Packs (`Entry.Tax`) |
| Dividends, ETF distributions, franking credits, DRP lot creation, and corporate actions (splits/returns of capital) | Physical fixed assets and depreciation schedules (`Entry.Assets`) |
| Subledger-to-Books control tie-out for `1450` Investment Holdings | Live brokerage order execution or market-data trading terminals |

---

## 2. Historical Decisions, Account Decisions & Module Domain Decisions

### 2.1 Historical & Architectural Decisions

| Reference | Decision | Rationale & Impact |
| :--- | :--- | :--- |
| `precision-boundary.js` | Enforce BigInt fixed-point arithmetic (`10^8` units, `10^6` prices & FX rates) across all tax-lot math | Eliminates IEEE-754 floating-point drift on fractional DRP units and cross-currency trades. |
| `a77c1489` | Explicitly support **negative net sell settlements** (when brokerage exceeds gross proceeds) | Prevents crashes or inverted signs when liquidating small odd-lot holdings; correctly credits Cash at Bank and records the full capital loss. |
| `ADR-0006` | Protect `1450` Investment Holdings as an `entry.investments` control account | Ensures the balance-sheet carrying value of investments always equals the sum of remaining open tax-lot cost bases. |
| `ADR-0010`, `#205`, `#496` | Route all trade and dividend events through `investment_events_outbox` with ordered delivery, idempotency, and Books acknowledgements | Guarantees exact reconciliation between disposal lots and `4250` Realised Capital Gains. |

### 2.2 Account & Ledger Decisions

`Entry.Investments` emits semantic account roles resolved by `Entry.Books`:
- `investments.holdings_asset` (`1450` Investment Holdings — control account)
- `investments.dividend_income` (`4200` Dividend & Distribution Income)
- `investments.realized_gain_loss` (`4250` Realised Capital Gains / Losses)
- `investments.brokerage_expense` (capitalised into cost base on buy; deducted from net proceeds on sell)
- `treasury.cash_at_bank` (`1000` Cash at Bank / Brokerage Cash Account)

### 2.3 Module Domain Decisions

1. **No Short-Selling Without Holdings:** Attempting to sell more units than currently remain across open tax lots fails closed with `INVESTMENTS_INSUFFICIENT_UNITS`.
2. **Brokerage Capitalisation:** Buy brokerage increases the tax-lot cost base (`1450` Investment Holdings); sell brokerage reduces net disposal proceeds (directly reducing realised gain or increasing realised loss), matching ATO CGT cost-base rules.
3. **Immutable Tax Lots:** Once created, a lot's `original_units_e8` and `original_cost_base_cents` are never overwritten (except via auditable corporate-action adjustment records); disposals decrement `remaining_units_e8` via linked `investment_disposals` rows.

### 2.4 Design Decisions Grounded in Completed & Active Devdocs Plans
- **Active Stage 2–3 Implementation Plan** ([2026-12-27-entry-investments-stage-2-3-implementation-plan.md](../../../devdocs/plans/2026-12-27-entry-investments-stage-2-3-implementation-plan.md)) & **Deferred Enterprise Vision** ([2026-12-13-enterprise_investment_management_erp_implementation_plan.md](../../../devdocs/plans/2026-12-13-enterprise_investment_management_erp_implementation_plan.md)): Scopes active Wave 5 delivery strictly to Stages 2–3 (corporate actions, distributions, franking, CGT, fixed income, FX) on `node:sqlite`, while deferring OTC derivatives, AASB 9 hedge accounting, OLAP warehouses, and GIPS composites until a future ADR (`#70`, `#156`).

---

## 3. Jurisdictional & Legal Compliance Rules

| Jurisdiction | Governing Standard / Statute | Key Rules Implemented in `Entry.Investments` |
| :--- | :--- | :--- |
| **Australia (Baseline)** | **ITAA 1997 Part 3-1 (CGT)**, **AASB 9** | Tax-lot tracking by acquisition date; automatic > 12-month CGT discount eligibility flag (`holding_days > 365`); brokerage capitalised into cost base; franking credit metadata on Australian dividends. |
| **New Zealand** | **Income Tax Act 2007** (FIF / Dividend rules) | Tracks foreign-exchange cost bases and dividend imputation credits; flags offshore holdings for FIF review. |
| **United Kingdom** | **TCGA 1992** | Tracks disposal dates and cost bases (Section 104 pooling / bed-and-breakfast flags exported for UK tax review). |
| **United States** | **IRC §1001 / §1222** | Distinguishes short-term (≤ 1 year) vs. long-term (> 1 year) capital gains and tracks 30-day wash-sale indicators. |
| **European Union** | **IFRS 9** | EUR integer-cent ledger settlement with 6-dp FX conversion snapshots. |

---

## 4. Inputs, Outputs, Business Logic, Process Workflows & Lifecycle State Machines

### 4.1 Core Inputs & Outputs

- **Inputs:** Current Stage 1 inputs are security master definitions (ticker, exchange, currency) and buy/sell trade confirmations (trade date, settlement date, units to 8 dp, unit price to 6 dp, FX rate to 6 dp, brokerage in cents). Dividend/distribution notices (cash, franking credits, DRP units) and corporate-action instructions are Stage 2 target inputs; their producer routes are not currently mounted.
- **Outputs:** Open tax-lot holdings register, FIFO disposal schedules with exact realised gain/loss and holding-period flags, `1450` control balance tie-outs, and idempotent `investment.*` outbox events.

### 4.2 Precision, Rounding & Period Lock

- Units are stored as BigInt-compatible integer strings scaled by `10^8` (`1.5` units → `150000000`).
- Unit prices and FX rates are scaled by `10^6`.
- Proportional cost-base allocation on partial lot sales uses exact BigInt division with half-up rounding to integer cents, absorbing any 1-cent remainder on the final unit disposed from that lot so a fully sold lot has exactly `0` cents remaining cost base.
- Trade settlement dates are validated against `Entry.Books` open periods.

### 4.3 Trade Execution, Lot Matching & Disposal Workflow (UML Activity)

```mermaid
flowchart TD
    START([Record Trade or<br/>Corporate Action]) --> TYPE{Event Type?}
    TYPE -->|Buy Trade / DRP| PREC1[Convert 8-dp Units & 6-dp Price/FX<br/>via BigInt Precision Boundary]
    PREC1 --> LOT[Create Immutable Tax Lot<br/>Cost Base = Gross + Brokerage]
    LOT --> OUT1[Enqueue investment.trade_buy<br/>to investment_events_outbox]

    TYPE -->|Sell Trade| CHECK{Total Open Lot Units<br/>Sufficient?}
    CHECK -->|No| FAIL[Fail Closed:<br/>INVESTMENTS_INSUFFICIENT_UNITS]
    CHECK -->|Yes| MATCH[Match Units Against Oldest<br/>Open Lots via FIFO]
    MATCH --> GAIN[Compute Net Proceeds = Gross - Brokerage<br/>Realised Gain/Loss = Net Proceeds - Matched Cost]
    GAIN --> NEG{Net Proceeds < 0?<br/>Negative Settlement}
    NEG -->|Yes| OUT2N[Enqueue trade_sell with<br/>Credit Cash & Full Loss]
    NEG -->|No| OUT2P[Enqueue trade_sell +<br/>realized_gain / loss]

    TYPE -->|Corporate Action| APPROVE{Checker Approves<br/>Split / Return of Capital?}
    APPROVE -->|Yes| ADJ[Adjust Lot Units / Cost Base<br/>with Immutable Audit Record]

    OUT1 --> BOOKS[Dispatch to Entry.Books &<br/>Record Journal Ack]
    OUT2N --> BOOKS
    OUT2P --> BOOKS
```

### 4.4 Tax-Lot Lifecycle State Machine (UML State Machine)

```mermaid
stateDiagram-v2
    [*] --> OPEN
    OPEN --> PARTIALLY_DISPOSED : sell_partial_units
    PARTIALLY_DISPOSED --> PARTIALLY_DISPOSED : sell_additional_units
    OPEN --> CLOSED : sell_all_units
    PARTIALLY_DISPOSED --> CLOSED : sell_remaining_units
    OPEN --> ADJUSTED : apply_approved_corporate_action
    ADJUSTED --> OPEN : resume_lot
    CLOSED --> [*]
```

---

## 5. Accounting Processes & Posting Rules

> **Source-Verified Live Audit:** See [Cross-Module Accounting Posting Rules Register](../accounting-posting-rules-register.md).

| Event Type | Trigger | Debit Account Role | Credit Account Role | Tax Treatment |
| :--- | :--- | :--- | :--- | :--- |
| `investment.trade_buy` | Security purchase settled | `investments.holdings_asset` (`1450`, gross + brokerage) | `treasury.cash_at_bank` (`1000`) | `NONE` (input-taxed financial supply) |
| `investment.trade_sell` (Gain) | Security sold above matched cost base | `treasury.cash_at_bank` (`1000`, net proceeds) | `investments.holdings_asset` (`1450`, matched cost) + `investments.realized_gain_loss` (`4250`, gain) | `NONE` |
| `investment.trade_sell` (Loss / Negative Settlement) | Security sold below matched cost base (or brokerage > gross) | `treasury.cash_at_bank` (if net > 0) + `investments.realized_gain_loss` (`4250`, loss) | `investments.holdings_asset` (`1450`, matched cost) + `treasury.cash_at_bank` (if net < 0) | `NONE` |
| `investment.dividend_received` (Stage 2 target; not currently emitted) | Cash dividend or distribution credited | `treasury.cash_at_bank` (`1000`) | `investments.dividend_income` (`4200`) | `NONE` (franking metadata is not currently forwarded to `Entry.Tax`; Tax feed remains target-only under #1037 AC-05) |

---

## 6. Database Schema & Persistence Architecture

- **Database Path:** `data/apps/investments/<slug>.db` (isolated SQLite WAL database per tenant).

```mermaid
erDiagram
    INVESTMENT_SECURITIES ||--o{ INVESTMENT_TRADES : traded_as
    INVESTMENT_SECURITIES ||--o{ INVESTMENT_TAX_LOTS : held_in
    INVESTMENT_TRADES ||--o{ INVESTMENT_TAX_LOTS : opens
    INVESTMENT_TRADES ||--o{ INVESTMENT_DISPOSALS : disposes
    INVESTMENT_TAX_LOTS ||--o{ INVESTMENT_DISPOSALS : matched_against
    INVESTMENT_TRADES ||--o| INVESTMENT_EVENTS_OUTBOX : emits

    INVESTMENT_SECURITIES {
        string id PK
        string entity_id
        string ticker
        string exchange
        string name
        string currency
        string asset_class
    }
    INVESTMENT_TRADES {
        string id PK
        string security_id FK
        string trade_type
        string trade_date
        string settlement_date
        string units_e8
        string unit_price_e6
        string fx_rate_e6
        int brokerage_cents
        int net_settlement_cents
    }
    INVESTMENT_TAX_LOTS {
        string id PK
        string security_id FK
        string buy_trade_id FK
        string acquired_date
        string original_units_e8
        string remaining_units_e8
        int original_cost_base_cents
        int remaining_cost_base_cents
        string status
    }
    INVESTMENT_DISPOSALS {
        string id PK
        string sell_trade_id FK
        string tax_lot_id FK
        string units_disposed_e8
        int matched_cost_base_cents
        int allocated_proceeds_cents
        int realized_gain_loss_cents
        int holding_days
    }
    INVESTMENT_EVENTS_OUTBOX {
        string id PK
        string trade_id FK
        string event_type
        string idempotency_key
        string delivery_state
        string books_event_id
        string books_journal_entry_id
    }
```

---

## 7. Outbox, Inter-Module Flows & Event Contracts

- **Outbound (`investment_events_outbox` → `Entry.Books`):** Uses the shared resilient outbox dispatcher with ordered delivery (`#205`), idempotency keys, dead-letter recovery (`#496`), and Books journal acknowledgement storage.
- **Delivery recovery and producer authority (#1108):** `POST /investments/api/v1/outbox/dispatch` requires authentication, the explicit `investments:outbox:releaser` subrole, a positive-integer authorised ledger context, and the server-resolved producer module GUID; caller-supplied `X-Module-Guid`/`body.moduleGuid` substitution is rejected fail-closed with `403 PRODUCER_MODULE_GUID_SPOOFING_REJECTED` (`#1303`). Dispatch reuses the immutable payload and idempotency key, forwards the initiating principal, and attaches the signed `X-Entry-Module-Auth` and `v2` `X-Entry-Security-Envelope` headers. `investments:trade:approve` does not authorise outbox dispatch.

```mermaid
sequenceDiagram
    participant Maker as Portfolio Operator
    participant Inv as Entry.Investments
    participant Outbox as investment_events_outbox
    participant Books as Entry.Books

    Maker->>Inv: POST /investments/api/v1/trades/sell (8-dp units, 6-dp price)
    Inv->>Inv: BigInt FIFO lot match & realised gain/loss calculation
    Inv->>Outbox: Persist disposals + enqueue investment.trade_sell in single TX
    Outbox->>Books: POST /api/v1/ledger-events (Idempotency-Key)
    Books-->>Outbox: 200 OK { books_event_id, books_journal_entry_id }
    Inv-->>Maker: 200 OK (Disposal Schedule + Books Journal ID)
```

---

### Books v1 event payload schema registrations (#1278)

The Books receiver's immutable v1 schema registrations for Investments are published in `src/models/shared/books-ledger-event-schemas/payroll-projects-investments-assets-operational.js`. The active `investment.trade_buy` and `investment.trade_sell` producers retain their distinct payloads. The sell schema preserves net settlement (including a negative value), gross proceeds, fees, cost basis and realised gain; it does not reduce the contract to a simple two-account posting. `INVESTMENT_TRADE_SETTLED`, `investment.dividend_received` and `investment.realized_gain` remain `DECLARED_ONLY` because no current producer workflow was verified. The aggregate registry is now wired to the production receiver, which selects only the ACTIVE exact event/version registration. Producerless declarations remain `DECLARED_ONLY`.

## 8. Permissions, Permission Sets, Capability Graph & Actor/Use-Case Diagram

### 8.1 Capability Catalogue (from `src/models/auth/permission-graph.js`)

| Capability Key | Kind | Control Role | UI Slot / Action |
| :--- | :--- | :--- | :--- |
| `investments:security:lookup` / `:read` | `lookup` / `read` | Observer | `investments.tab.holdings` |
| `investments:trade:lookup` / `:read` | `lookup` / `read` | Observer | `investments.tab.trades` |
| `investments:trade:create` | `write` | Maker | `investments.action.record_trade` |
| `investments:trade:approve` | `approve` | Checker | `investments.action.approve_corporate_action` |
| `investments:outbox:lookup` | `lookup` | Observer | Backend outbox reference lookup |
| `investments:outbox:read` | `read` | Observer | Backend outbox inspection |
| `investments:outbox:release` | `approve` | Releaser | Backend-only Books outbox dispatch/recovery |

### 8.2 Actor & Use-Case Diagram (UML Use-Case)

```mermaid
flowchart LR
    MAKER(["Portfolio Operator<br/>(Maker)"])
    CHECKER(["Investment Approver<br/>(Checker)"])
    AUDITOR(["Auditor /<br/>Tax Adviser"])

    subgraph InvBoundary["Entry.Investments System Boundary"]
        UC1(("Add Securities &<br/>Record Buy / Sell Trades"))
        UC2(("Record Dividends, Franking<br/>& DRP Reinvestments"))
        UC3(("Approve Corporate Actions<br/>& Cost-Base Adjustments"))
        UC4(("Inspect FIFO Tax Lots &<br/>Realised CGT Schedules"))
        UC5(("Reconcile Holdings to<br/>Control Account 1450"))
    end

    MAKER --> UC1
    MAKER --> UC2
    CHECKER --> UC3
    AUDITOR --> UC4
    AUDITOR --> UC5
```

---

## 9. Segregation of Controls, Roles & Duties (SoD) — And How It Drives UI/UX

- **`SOD-HIGH-03`:** Investments Operator conflicts with Books Control Override (prevents altering `1450` Investment Holdings directly in `Entry.Books`).
- **`SOD-CRIT-02`:** Module Admin cannot also hold Approver/Owner on `entry.investments`.
- **UI/UX Enforcement:** Corporate actions (share splits, returns of capital, cost-base overrides) require `investments:trade:approve` from a Checker under Two-Party and Business governance; Single-Owner (Personal) mode allows self-approval with an explicit audit stamp.

---

## 10. REST API Surface & Functional Mapping

Base path: `/investments/api/v1`.

| Method & Path | Purpose | Required Capability |
| :--- | :--- | :--- |
| `GET /health` | Module health & schema version | Authenticated |
| `GET /securities` · `POST /securities` | List or register equities/ETFs in security master | `investments:security:read` / `investments:trade:create` |
| `POST /trades/buy` | Record buy trade (8-dp units, 6-dp price/FX) and open tax lot | `investments:trade:create` |
| `POST /trades/sell` | Execute FIFO lot disposal, compute realised CGT, handle negative net settlement | `investments:trade:create` |
| `POST /dividends` · `POST /corporate-actions` (Stage 2 target; not currently mounted) | Record cash/DRP dividends or approve corporate actions | `investments:trade:create` / `:approve` |
| `GET /reconciliation/control-balances?asOf=YYYY-MM-DD&ledgerId=<id>&bookId=<book>` | Tie out scoped open tax-lot cost base and pending outbox projection to `1450` in Books. Requires an explicit book/entity scope and authorized ledger; response echoes `bookId`, `entityId`, `ledgerId`, `moduleGuid` and `asOfDate`. | `investments:security:read` |
| `POST /outbox/dispatch` | Dispatch and recover eligible immutable Books outbox events (`#496`, `#1108`) | `investments:outbox:releaser` |

---

## 11. Common Platform Functionality & Shared Infrastructure

- Enforces tenant/entity/ledger scoping, resilient outbox recovery (`#496`), request tracing (`#172`/`#177`), immutable audit logs, and post-cutover opening calibration at `/onboarding?module=investments`.

---

## 12. UI/UX Architecture, ASCII Wireframes, Role-to-UI Mapping & Form Contracts

![Entry.Investments v2.0 Daintree Workbench Wireframe](wireframes/entry-investments/workbench.svg)

> **Wireframe Callouts:** **①** Role-gated primary CTAs (open full-page inline forms, never cramped modals) · **②** Concise 3-KPI headline strip · **③** Governance & Segregation of Duties control banner.

### 12.1 Workbench Layout (`/v2/#investments`)

```text
+---------------------------------------------------------------------------------+
| Entry.Investments   [v2.0 Daintree]                             [+ Record Trade]|
| Equities, ETFs, 8-decimal FIFO tax lots, dividends & realised CGT schedules.    |
+---------------------------------------------------------------------------------+
|  [ PORTFOLIO COST BASE ]   [ OPEN HOLDINGS ]        [ YTD REALISED CGT ]        |
|  $214,850.00               8 securities             +$12,410.50                 |
+---------------------------------------------------------------------------------+
|  Holdings & Tax Lots  |  Trades  |  Dividends & DRP  |  Realised CGT            |
|  ===================                                                            |
|  TICKER    SECURITY            UNITS          AVG COST    COST BASE             |
|  ASX:VAS   Vanguard AU Shares  1,250.00000000 $94.20      $117,750.00           |
|  ASX:VGS   Vanguard Intl       820.50000000   $118.34     $97,100.00            |
+---------------------------------------------------------------------------------+
```

### 12.2 Role-to-UI Mapping

| Role | Visible Tabs | Primary Actions |
| :--- | :--- | :--- |
| **Maker (Portfolio Operator)** | All tabs | `+ Add Security`, `+ Record Trade`, `Record Dividend / DRP` |
| **Checker (Approver)** | All tabs | `Approve Corporate Action`, `Retry Outbox` |
| **Auditor / Tax Adviser** | All tabs (read-only) | `Export CGT Schedule CSV`, `Inspect 1450 Tie-Out` |

### 12.3 Inline Form Contract: Record Buy / Sell Trade

| Field | Type & Constraints | Validation & Behaviour |
| :--- | :--- | :--- |
| `trade_type` | Segmented toggle (`Buy`, `Sell`) | Switches live preview between new Tax Lot creation and FIFO Disposal Gain/Loss preview. |
| `security_id` | Searchable select (required) | Shows live remaining units across open lots when `Sell` is selected. |
| `units` | Decimal string (up to 8 decimal places, > 0) | Parsed strictly into `units_e8` BigInt; never rounded through IEEE-754 floats. |
| `unit_price` & `fx_rate` | Decimal strings (up to 6 decimal places, > 0) | `fx_rate` defaults to `1.000000` for functional currency. |
| `brokerage_cents` | Currency input (`>= 0`) | Added to cost base on Buy; subtracted from gross proceeds on Sell (warns if negative net settlement). |

---

## 13. Failure Modes, Error Catalogue & Operational Diagnostics

| Error Code | HTTP | Cause | Operator / Recovery Action |
| :--- | :---: | :--- | :--- |
| `INVESTMENTS_INSUFFICIENT_UNITS` | `409` | Sell quantity exceeds total remaining `units_e8` across open tax lots | Record missing buy trade, DRP, or share-split corporate action first. |
| `INVESTMENTS_PRECISION_OVERFLOW` | `422` | Input exceeds 8 decimal places for units or 6 decimal places for price/FX | Trim input to the supported precision boundary (`precision-boundary.js`). |
| `INVESTMENTS_PERIOD_LOCKED` | `409` | Trade settlement date falls inside a closed `Entry.Books` period | Unlock the period in Books or record an opening-balance calibration adjustment. |
| `INVESTMENTS_OUTBOX_DEAD_LETTERED` | `502` | `Entry.Books` rejected an investment event after max retries | Inspect and replay in Outbox Recovery once account mapping or period lock is resolved. |
| `INVESTMENTS_SCOPE_REQUIRED` | `400` | Reconciliation request omits book/entity or ledger scope | Supply `bookId` or `entityId` and authorized `ledgerId`. |
| `INVESTMENTS_SCOPE_MISMATCH` | `422` | Supplied book/entity values differ or service entityId differs from bookId | Use one consistent book/entity scope. |
| `INVESTMENTS_BOOK_SCOPE_FORBIDDEN` | `403` | Requested book does not match the authenticated trusted book scope | Request a book authorized by the current tenant/system scope. |
| `INVESTMENTS_LEDGER_SCOPE_FORBIDDEN` | `403` | Requested ledger is not authorized or differs from the resolved ledger | Select an authorized ledger. |
| `INVESTMENTS_INVALID_AS_OF_DATE` | `400` | `asOf` is not a valid calendar `YYYY-MM-DD` date | Correct the date parameter. |
| `INVESTMENTS_INVALID_MODULE_GUID` | `400` | `moduleGuid` is not a valid UUID | Supply the registered UUID or omit the optional value. |

---

## 14. Test & Verification Matrix

| Test Layer | Suite / File Focus | Key Assertions |
| :--- | :--- | :--- |
| **Unit — Precision Boundary** | `src/models/investments/precision-boundary.js` | Exact BigInt 8-dp unit & 6-dp price/FX math; zero drift on partial disposals; final-unit remainder absorption. |
| **Integration — Trades & Negative Settlement** | `apps/investments/service.js`, `app.js` | FIFO lot matching, > 12-month CGT flag, negative net sell settlement (`a77c1489`), `1450` tie-out. |
| **Architecture & SoD** | `test/architecture/module-registry/*`, `permission-graph.js` | `entry.investments` control account ownership and `SOD-HIGH-03` / `SOD-CRIT-02` enforcement. |
| **Integration — Scoped Reconciliation** | `test/integration/modules/investments/investments-control-balance-scope.test.js` | Required book/ledger scope, multi-book isolation, as-of cost basis, scoped pending outbox, mounted route fail-closed errors and Books bridge `IN_BALANCE`/`TIMING_DIFFERENCE`/failure statuses. |

---

## 15. Non-Goals, Boundaries & Future Extension Points

- **Non-Goals:** `Entry.Investments` does not execute live stock-exchange orders, provide financial advice, or run real-time streaming market-price feeds.
- **Extension Points:** Configurable parcel-selection strategies beyond FIFO (LIFO, Minimum-Gain, Specific-ID lot picking), automated ASX/NYSE corporate-action feeds, and unrealised mark-to-market revaluation snapshots.

---


## 16. Document History

| Version | Date | Summary of Changes | Reference |
| :--- | :--- | :--- | :--- |
| `0.1` | `2026-12-14` | Initial canonical Level 4 module specification for Entry.Investments. | `59643c78` |
| `0.2` | `2026-12-20` | Audited investment trade, dividend, and realised CGT posting rules. | `#227`, `6917cc96` |
| `1.0` | `2026-12-22` | Upgraded to the Entry.ERP Module Specification Standard (16-section target contract, 6-diagram UML suite, metadata table, and Document History). | `2186e19c`, `318babf7` |
| `1.1` | `2026-12-22` | Embedded Daintree v2 SVG wireframe in Section 12 and enriched Section 2.4 with design decisions from completed/active `devdocs/plans/` blueprints. | `main` |
| `1.2` | `2027-01-01` | Published immutable Books v1 schema registrations for buy/sell trades and declared-only trade-settled/dividend/realised-gain vocabulary. | `#1278` |
| `1.3` | `2027-01-02` | Documented required book/ledger scope, scoped calculation and pending outbox semantics and Books bridge failure behaviour. | `#1126` |

## Instrument lifecycle contract for Loan hedges (#1124)

- `investment_securities` records `instrument_type`, `lifecycle_status`, `effective_from`, `effective_to`, `version` and `updated_at`.
- `GET /api/v1/securities/:id` returns authoritative instrument facts. It validates signed `loans:hedge_instrument:read` requests and trusted book/entity scope.
- `PUT /api/v1/securities/:id` amends an instrument and increments `version`. Lifecycle status supports `ACTIVE`, `MATURED`, `CANCELLED` and `RETIRED`.
- Supported instrument types include ordinary holdings plus `INTEREST_RATE_SWAP`, `CROSS_CURRENCY_SWAP`, `INTEREST_RATE_CAP`, `INTEREST_RATE_FLOOR` and `OTHER_HEDGE`.
- Loan must not write investment securities or trade records. Investments owns identity, lifecycle and version. Loan owns hedge allocation and snapshot evidence.
