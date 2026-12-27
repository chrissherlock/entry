# Enterprise Investment Management & Accounting ERP Module: Deferred Enterprise Vision (Reference Only)

<!-- lifecycle-metadata -->
> **Status:** `Superseded`
> **Superseded By:** [Entry.Investments Stage 2 and Stage 3 Implementation Plan](2026-12-27-entry-investments-stage-2-3-implementation-plan.md)
> **Owner:** entry.investments
> **Updated:** 2026-12-27
> **Roadmap Stage:** Wave 5 (Deferred Enterprise Vision — Phases 4–6 require a new ADR before any work begins)
> **Linked Issues:** #68, #70, #156

> **Deferred Vision & Non-Executable Reference Notice (2026-12-27, `#156`):**
> This document is retained strictly as a **deferred long-term enterprise reference** and is **not** an active implementation schedule. Active Stages 2–3 work is governed exclusively by [2026-12-27-entry-investments-stage-2-3-implementation-plan.md](2026-12-27-entry-investments-stage-2-3-implementation-plan.md) and [docs/specs/investment-management-staged-delivery.md](../../docs/specs/investment-management-staged-delivery.md) (Wave 5). Complex OTC derivatives, AASB 9 / ASC 815 hedge accounting, OAS lattices, Monte Carlo MBS valuation, Kimball OLAP warehouses, and GIPS composites are deferred until promoted via a new ADR. The PostgreSQL DDL in Section 8 and the historical multi-quarter staffing tables below are **non-executable reference material only** and must not be used as `node:sqlite` migrations or project commitments.

> **Entry.ERP Architecture & Current-Practice Alignment (2026-12-15):**
> This blueprint has been aligned to **Entry.ERP's actual production architecture** rather than a greenfield PostgreSQL/microservices stack:
> - **Persistence (`node:sqlite`):** `Entry.Investments` runs on an isolated per-system SQLite database (`data/apps/investments/<slug>.db` via Node's built-in `node:sqlite` `DatabaseSync`), using forward-only `PRAGMA user_version` migrations, automatic `.pre-v<N>.bak` backups, and SHA-256 `schema_migrations` tracking. PostgreSQL is an optional future driver adapter, **not** the current persistence layer.
> - **Precision:** Exact integer cents (`INTEGER`) and `BigInt` micro-units (`1e6` / `1e8`, persisted as `INTEGER` or canonical decimal `TEXT` in SQLite) — never IEEE 754 floating-point math.
> - **Financial Authority (`ADR-0001` / `ADR-0006`):** `Entry.Investments` owns instruments, holdings, tax lots, corporate actions, and valuation snapshots, while **`Entry.Books` remains the sole General Ledger** fed via a 7-state transactional outbox (`POST /api/v1/ledger-events` with `Idempotency-Key`, `X-Module-Guid`, `X-Request-Id`), `books-api 1.2` Posting Rules, and `control-reconciliation 1.1` (`GET /investments/api/v1/reconciliation/control-balances`).
> - **Platform Reuse:** Reuses `Entry.Core` (`core.db` Universal Party Master, SHA-256 Evidence Vault, BigInt FX, Hash-Chained Audit Trail), `identity.db` + `erp.db` (3-Tier SoD, Dual-Duty Admin/Operator, `requireAppAccess('investments')`), `Entry.Loan` (Loan-to-Hedge IRS linkage already live in `apps/loans/treasury-remediation-tools.js`), and the Dual-UI Shell (`PersonalShell` *"Shares, ETFs & Portfolio"* vs. `BusinessShell` *`Entry.Investments`*, CSP-safe vanilla ES modules mounting `#erp-nav-root`).
> - **Already Shipped (Stage 1 MVP):** `apps/investments/{db,service,outbox-dispatcher,app}.js`, `apps/investments/public/{index.html,investments-app.js}`, `BigInt` tax-lot tracking, FIFO disposal & realized capital gain/loss (including negative net settlement when fee > gross), transactional outbox, and control-account tie-out.

This implementation blueprint translates the full 14-text reference corpus—including *Accounting for Investments, Volume 1: Equities* and *Volume 2: Fixed Income* (Subramani, 2011)—into a phased **Entry.Investments** module. Because the two Subramani EPUB uploads arrived as compressed binaries, the accounting workflows below incorporate Subramani's canonical scope across equities, derivatives, and fixed income, with specific chapter-level journal edge cases flagged for verification during Stage 2.

## 1. Governing Reference Map & Architectural Invariants

### Canonical Reference Corpus Allocation

| Domain | Authoritative Texts | Specific Design Responsibilities |
| ----- | ----- | ----- |
| **Enterprise Data Architecture** | Silverston (*Data Model Resource Book* Vols. 1–2) | `PARTY` / `PARTY_ROLE` / `PARTY_RELATIONSHIP`, temporal `from_date`/`thru_date` validity, `AGREEMENT` (ISDA/CSA/Custody), and supertype/subtype instrument modeling |
| **Trade & Settlement Ops** | Simmons (*Securities Operations*) | Trade lifecycle (capture $\rightarrow$ enrichment $\rightarrow$ validation $\rightarrow$ confirmation $\rightarrow$ settlement), Ownership vs. Location double-entry quantity accounting, depot/nostro reconciliation |
| **Corporate Actions** | Simmons & Dalgleish (*Corporate Actions*) | 5 event lifecycles, multi-source golden-copy cleansing, record-date entitlement math, market claims vs. trade transformations, fractions balancing, cross-border FWT/reclaims |
| **Investment Accounting** | Subramani (*Accounting for Investments* Vols. 1–2); Ramirez (*Accounting for Derivatives*) | Sub-ledger journal specifications for equities, futures, options, bonds, repos, swaps, and structured debt; lot relief; EIR amortisation; variation margin; AASB 9/IFRS 9 hedge accounting |
| **Australian Reporting & Tax** | AASB 9, 13, 128, 121, 7, 132; ITAA 1997 (Div 230 TOFA, Div 775 FX, CGT) | Statutory classification/ECL, L1/L2/L3 fair value & portfolio CVA/DVA, equity-method accounting, and parallel tax-basis ledger (statutory cross-checks noted in Section 7) |
| **Fixed Income Quant & Risk** | Fabozzi & Mann (*Handbook of Fixed Income Securities*, 9th Ed.) | Debt/securitized/derivative schemas, bootstrapped spot/forward curves, binomial/trinomial OAS lattices, MBS Monte Carlo, YTW, Discount Margin, effective duration/convexity, KRD, DTS, FI attribution |
| **Performance & Attribution** | Bacon (*Practical Portfolio Performance Measurement and Attribution*) | Trade-date dirty NAV, external/internal cash flows, TWR/MWR/unitized NAV, spliced/hedged benchmarks, ex-post/ex-ante risk, Brinson & geometric multi-currency attribution, GIPS composites |
| **Analytical Warehouse** | Kimball & Ross (*The Data Warehouse Toolkit*) | Conformed dimensions, SCD Type 2 history, Transaction / Periodic Snapshot / Accumulating Snapshot fact tables, enterprise bus matrix |

### Non-Negotiable System Invariants

Every service, database migration, and nightly batch control must enforce six architectural rules:

1. **Isolated Subledger OLTP + Lightweight Reporting Snapshots:** Operational capture, lots, and subledger events execute inside `Entry.Investments`'s isolated `node:sqlite` database (`data/apps/investments/<slug>.db`) with WAL mode and forward-only migrations; GL postings flow asynchronously via the transactional outbox to `Entry.Books` (`POST /api/v1/ledger-events`). Analytical performance/attribution snapshots are stored in dedicated append-only snapshot tables (with optional future export to an external analytical warehouse if scale demands it).
2. **Dual-Axis Quantity & Value Double-Entry:** Every securities movement posts symmetrically across **Ownership** (trading books, investment portfolios, custody clients) and **Location** (CSD/custodian depots, clearing houses, repo/sec-lending counterparties, unsettled market claims). Every monetary movement balances debits and credits per legal entity, book, and currency inside `Entry.Books`.
3. **Bi-Temporal Immutability:** Operational ledger rows, market snapshots, and accounting journals are append-only. Corrections post as explicit reversal-and-rebook pairs carrying both `effective_date` (economic/trade/value date) and `recorded_at` (ISO-8601 UTC system timestamp), preserving full point-in-time auditability.
4. **Parallel Statutory & Australian Tax Books:** A single economic event simultaneously feeds the **AASB Statutory Ledger** (via `Entry.Books` Posting Rules) and the **ITAA 1997 Tax Ledger** (CGT lots, 12-month discount, TOFA, Div 775 FX, franking/FWT offsets) without manual spreadsheet adjustments.
5. **Exact Integer-Cent & `BigInt` Micro-Unit Precision:** All monetary amounts use exact integer cents (`INTEGER`), and quantities, prices, accrued interest, and FX rates use `BigInt` fixed-point scaling (`1e6` / `1e8`, stored as `INTEGER` or canonical decimal `TEXT` in SQLite)—avoiding IEEE 754 binary floating-point rounding drift in ledgers.
6. **Entry.ERP 3-Tier SoD & Dual-Duty Governance:** Permissions are enforced via `erp.db` (`requireAppAccess('investments')`, operational tiers `viewer`/`operator`/`approver`/`owner`, plus Module Admin under Admin Duty) and maker-checker approval gates (`approver !== preparer`) rather than a separate standalone IAM system.

## 2. Target System Architecture & Service Topology

### Logical Component Architecture

```text
+-----------------------------------------------------------------------------------+
|                        EXTERNAL FEEDS & MARKET GATEWAYS                           |
|  Execution/OMS | SWIFT ISO 15022 / ISO 20022 (seev/sese/camt) | Market Data/Curves |
+----------------------------------------+------------------------------------------+
                                         |
                                         v
+-----------------------------------------------------------------------------------+
|                         CROSS-CUTTING INGESTION & CONTROL BUS                     |
|     feed-ingestor  |  idempotent-event-bus  |  reconciliation-hub  |  rbac-audit  |
+----+--------------------+--------------------+-------------------+----------------+
     |                    |                    |                   |
     v                    v                    v                   v
+----------------+ +----------------+ +----------------+ +--------------------------+
| 1. MASTER &    | | 2. TRADE, LOT  | | 3. CORPORATE   | | 4. VALUATION, CURVE &    |
|    AGREEMENTS  | |    & SETTLE    | |    ACTIONS     | |    RISK ENGINE           |
| (OLTP)         | | (OLTP)         | | (OLTP)         | | (Compute + Snapshots)    |
+-------+--------+ +-------+--------+ +-------+--------+ +------------+-------------+
        |                  |                  |                       |
        +------------------+------------------+-----------------------+
                                              |
                     +------------------------+------------------------+
                     v                                                 v
     +-----------------------------------+         +-----------------------------------+
     | 5. DUAL-BASIS ACCOUNTING &        |         | 6. MIDDLE-OFFICE PERFORMANCE,     |
     |    AUSTRALIAN TAX ENGINE (OLTP)   |         |    ATTRIBUTION & BI WAREHOUSE     |
     |  AASB 9/13/128  |  ITAA 1997 Tax  |         |  TWR/MWR | Benchmarks | Kimball   |
     +-----------------------------------+         +-----------------------------------+
```

### Repository & Module Structure (Entry.ERP Layout)

Implement all subsystems directly inside Entry.ERP's existing pure-Node ESM structure (`"type": "module"`, zero build step, `node:sqlite`, `node:test`), reusing `src/models/core/*` and `packages/shared-*`:

```text
apps/investments/
├── db.js                          # Isolated SQLite DB (data/apps/investments/<slug>.db) & forward-only migrations
├── service.js                     # Stage 1 MVP: Portfolios, Instruments, BigInt Tax Lots, FIFO Disposals (LIVE)
├── outbox-dispatcher.js           # 7-state transactional outbox -> Entry.Books POST /api/v1/ledger-events (LIVE)
├── app.js                         # Express router (/investments, /investments/api/v1/*, /health, /config) (LIVE)
├── corporate-actions.js           # Stage 2: Dividends, DRP, Splits, Rights, FWT & Franking Credits
├── fixed-income-engine.js         # Stage 3: Clean/Dirty Pricing, Accrued Interest, EIR, Duration/DV01
├── valuation-performance.js       # Stage 3: Mark-to-Market Snapshots, TWR/MWR, Benchmarks & Attribution
└── public/
    ├── index.html                 # CSP-safe vanilla HTML mounting #erp-nav-root (LIVE)
    └── investments-app.js         # Vanilla ES module workbench (PersonalShell & BusinessShell aware) (LIVE)
src/models/core/                   # Shared Party Master, Evidence Vault, BigInt FX, Hash-Chained Audit (LIVE)
test/
├── layer4-investments-mvp.test.js # Stage 1 MVP & FIFO tests (LIVE)
└── investments-stage2-*.test.js   # Stage 2–3 unit + integration tests (per AGENTS.md small-commit cadence)
```

### Canonical Cross-Subsystem Event Contracts

| Event Name | Producer | Consumers | Key Payload Attributes |
| ----- | ----- | ----- | ----- |
| `trade.validated` | `trade-settlement` | `accounting-tax`, `corporate-actions`, `performance-attribution` | `trade_id`, `instrument_id`, `portfolio_id`, `trade_date`, `value_date`, `trade_condition` (`CUM`/`EX`/`SPECIAL`), `clean_amount`, `accrued_interest`, `fees`, `trade_ccy`, `settle_ccy` |
| `settlement.confirmed` | `trade-settlement` | `corporate-actions`, `accounting-tax`, `reconciliation-controls` | `settlement_id`, `trade_id`, `depot_account_id`, `nostro_account_id`, `settled_qty`, `settled_cash`, `actual_settle_date`, `partial_flag` |
| `ca.golden-published` | `corporate-actions` | `trade-settlement`, `valuation-risk`, `accounting-tax` | `ca_event_id`, `version_no`, `event_impact`, `lifecycle_type`, `ex_date`, `record_date`, `payment_date`, `rework_scope` |
| `ca.entitlement-locked` | `corporate-actions` | `trade-settlement`, `accounting-tax`, `performance-attribution` | `entitlement_id`, `owner_id`, `location_id`, `entitled_qty`, `resultant_cash`, `resultant_sec_qty`, `fwt_amount`, `reclaim_amount`, `fraction_residual` |
| `market.curves-bootstrapped` | `valuation-risk` | `valuation-risk`, `accounting-tax`, `performance-attribution` | `curve_snapshot_id`, `as_of_date`, `currency`, `curve_type`, `par_nodes`, `spot_nodes`, `forward_nodes` |
| `valuation.snapshot-published` | `valuation-risk` | `accounting-tax`, `performance-attribution`, `warehouse-etl` | `snapshot_id`, `as_of_date`, `portfolio_id`, `instrument_id`, `clean_mv`, `accrued_int`, `dirty_mv`, `fair_value_level`, `cva_dva_adj`, `eff_duration`, `eff_convexity`, `convexity_scaling_convention`, `dv01`, `krd_vector`, `dts`, `oas` |
| `ledger.batch-posted` | `accounting-tax` | `reconciliation-controls`, `warehouse-etl` | `batch_id`, `accounting_basis` (`AASB`/`ITAA_TAX`), `source_event_id`, `posting_date`, `effective_date`, `journal_lines[]` |

## 3. Comprehensive OLTP Data Model Blueprint

### Subsystem 1: Enterprise Master & Legal Agreements

Built on Silverston's generalized party/agreement patterns and Fabozzi's instrument taxonomy:

* **Party & Account Model**
  * `party` (`party_id`, `party_type`, `legal_name`, `tax_residency_country`, `entity_tax_class`, `lei_code`)
  * `party_role` (`party_role_id`, `party_id`, `role_type` [`ISSUER`, `BROKER`, `CUSTODIAN`, `CSD`, `CLEARING_HOUSE`, `LEGAL_ENTITY`, `PORTFOLIO_MANAGER`, `TAX_AUTHORITY`], `from_date`, `thru_date`)
  * `party_relationship` (`rel_id`, `from_party_role_id`, `to_party_role_id`, `rel_type` [`SUB_CUSTODY`, `PARENT_SUBSIDIARY`, `ASSOCIATE_AASB128`, `DTA_TREATY_ELIGIBILITY`], `ownership_pct`, `from_date`, `thru_date`)
  * `agreement` (`agreement_id`, `agreement_type` [`ISDA_MASTER`, `CSA_COLLATERAL`, `GMRA_REPO`, `GMSLA_SECLEND`, `CUSTODY_SLA`, `IMA`], `netting_enforceable_flag`, `base_ccy`, `from_date`, `thru_date`)
  * `financial_account` (`account_id`, `owner_party_role_id`, `custodian_party_role_id`, `account_class` [`TRADING_BOOK`, `INVESTMENT_PORTFOLIO`, `DEPOT_TREATY`, `DEPOT_NON_TREATY`, `NOSTRO`, `MARGIN_CASH`, `FRACTIONS_ACCOUNT`, `COLLATERAL_PLEDGED`], `currency`, `tax_treaty_status`)
* **Instrument Supertype & Subtype Model (Core + Custom)**
  * `financial_instrument` (Core supertype: `instrument_id`, `isin`, `sedol`, `cusip`, `ticker`, `asset_class`, `issuer_party_id`, `issuer_country`, `security_tax_status`, `issue_ccy`, `settlement_ccy`, `status`, `effective_from`, `effective_thru`)
  * `equity_instrument_spec` (`instrument_id`, `share_class`, `voting_rights_flag`, `franking_eligible_flag`, `primary_exchange_mic`, `lot_size`)
  * `debt_instrument_core` (`instrument_id`, `issuer_sector`, `seniority_lien`, `par_value`, `quote_basis` [`CLEAN`, `DIRTY`, `TRADED_FLAT`], `quote_format` [`DECIMAL`, `THIRTY_SECONDS`], `day_count_convention` [`ACT_ACT`, `ACT_365_FIXED`, `ACT_360`, `30_360`], `coupon_frequency`, `coupon_rate_type`, `issue_date`, `maturity_date`, `ex_interest_days`)
  * `floating_rate_spec` (`instrument_id`, `ref_rate_code` [`AONIA`, `BBSW`, `SOFR`, `SONIA`, `ESTR`, `TONAR`], `compounding_method`, `observation_shift_days`, `quoted_margin_bps`, `cap_rate`, `floor_rate`, `multiplier`)
  * `inflation_linked_spec` (`instrument_id`, `price_index_code`, `indexation_lag_months`, `base_index_value`, `deflation_floor_flag`)
  * `step_coupon_schedule`, `embedded_option_schedule` (`option_type` [`CALL_NC`, `CALL_NF`, `MAKE_WHOLE`, `HARD_PUT`, `SOFT_PUT`, `POISON_PUT`, `CONVERTIBLE`], `exercise_start`, `exercise_end`, `strike_price`, `make_whole_spread_bps`, `conversion_ratio`), and `sinking_fund_schedule`
  * `securitized_pool_spec` (`instrument_id`, `collateral_type` [`RMBS`, `CMBS`, `ABS`, `CLO`, `COVERED_BOND`], `tranche_priority`, `original_face`, `current_pool_factor`, `prepayment_model_code`)
  * `derivative_instrument_spec` (`instrument_id`, `derivative_type` [`EQUITY_FUTURE`, `IR_FUTURE`, `EQUITY_OPTION`, `IRS`, `BASIS_SWAP`, `CROSS_CCY_SWAP`, `SWAPTION`, `CAP_FLOOR`, `CDS`, `FX_FORWARD`], `underlying_instrument_id`, `contract_multiplier`, `option_style` [`AMERICAN`, `EUROPEAN`, `BERMUDAN`], `put_call`, `strike`, `expiry_date`, `settlement_method` [`CASH`, `PHYSICAL`], `clearing_type` [`EXCHANGE_CLEARED`, `OTC_CLEARED`, `OTC_BILATERAL`])

### Subsystem 2: Trade, Position, Cost-Lot & Settlement Sub-Ledger

* **`trade`:** Captures `trade_id`, `external_ref`, `portfolio_id`, `instrument_id`, `counterparty_id`, `side` (`BUY`, `SELL`, `SHORT_SELL`, `BUY_TO_COVER`, `REPO`, `REVERSE_REPO`, `SEC_LEND`), `trade_date`, `value_date`, `trade_condition` (`NORMAL_CUM`, `SPECIAL_CUM`, `NORMAL_EX`, `SPECIAL_EX`), `quantity`, `price`, `clean_principal`, `purchased_accrued_interest`, `commission`, `brokerage_tax`, `settlement_ccy`, `fx_rate_to_settle`, `status` (`CAPTURED`, `ENRICHED`, `VALIDATED`, `CONFIRMED`, `SETTLED`, `TRANSFORMED`, `CANCELLED`).
* **`position_movement` (Ownership = Location Double-Entry):** Every quantity change writes paired movements: one `OWNERSHIP` leg (e.g., `TRADING_BOOK`) and one `LOCATION` leg (e.g., `PENDING_MARKET_SETTLEMENT` $\rightarrow$ `DEPOT_TREATY` upon settlement, or `REPO_OUT_COLLATERAL` upon repo delivery).
* **`cost_lot` & `lot_allocation` (Subramani Vol. 1 & ITAA 1997):** Tracks open tax/accounting lots (`lot_id`, `book_basis` [`AASB`, `ITAA_TAX`], `portfolio_id`, `instrument_id`, `acquisition_date`, `original_qty`, `remaining_qty`, `cost_base_local`, `cost_base_functional`, `reduced_cost_base_tax`, `cgt_discount_eligible_date`). Configurable lot-relief engine supports `FIFO`, `WEIGHTED_AVERAGE`, and `SPECIFIC_ID` independently per accounting and tax book.
* **`margin_account_activity` (Subramani Vol. 1):** Tracks exchange-traded futures/options initial margin collateral deposits, daily mark-to-market variation margin cash sweeps, option premium receipts/payments, and exercise/assignment cost-base roll-ins.
* **`settlement_instruction` & `reconciliation_break`:** Manages SWIFT ISO 15022 (`MT540`–`MT547`) and ISO 20022 (`sese`/`camt`) settlement matching, partial deliveries, failed-trade ageing, and automated depot/nostro reconciliation breaks.

### Subsystem 3: Corporate Actions & Securities Event Engine

* **Event Capture & Multi-Source Cleansing:**
  * `ca_event_raw`: Persists verbatim vendor and CSD/custodian feeds (`ISO 20022 seev` / `SWIFT MT564`).
  * `ca_event_golden`: Field-level scrubbed golden record with version counter, `event_impact` (`BENEFIT`, `REORGANIZATION`, `ISSUER_NOTICE`), `lifecycle_type` (`MANDATORY`, `MANDATORY_WITH_OPTIONS`, `VOLUNTARY`, `MULTI_STAGE`, `ISSUER_NOTICE`), `parent_ca_event_id` (linking multi-stage events such as Rights Distribution $\rightarrow$ Subscription $\rightarrow$ Expiry, or Takeover Offer $\rightarrow$ Compulsory Acquisition), ratio convention (`ADDITIONAL_UNITS` vs. `NEW_TOTAL_HOLDING`), calculation order (`DIV_MUL_ROUND`, `DIV_ROUND_MUL`, `MUL_DIV_ROUND`), and fraction handling (`ROUND_UP`, `HALF_UP`, `HALF_DOWN`, `ROUND_DOWN`, `CASH_IN_LIEU`).
  * **Automated Rework Classifier:** Compares version $n$ vs. $n-1$ to trigger targeted downstream re-execution (`ENTITLEMENT_RECALC` if `record_date`, `ex_date`, or `ratio` changes; `COMMS_ONLY` if `payment_date` shifts).
* **Entitlement Determination Engine:**
  * Queries **Value-Date Ownership Positions as at Record Date** for equities (adjusting systematically for `NORMAL_CUM` long-value-date trades, `SPECIAL_CUM`, `SPECIAL_EX`, and `NORMAL_EX` short-value-date trades) and Value-Date vs. Record/Coupon Date for fixed income.
  * Generates `ca_claim` records for unsettled trades on **Benefit** events, and executes `transform_open_trade()` on unsettled trades for **Reorganization** events (excluding transformed trades from settled entitlement quantities to prevent double-counting).
  * Posts rounding differences between summed portfolio entitlements and custodian receipts to the designated `FRACTIONS_ACCOUNT`.
* **Elections, Tax & Three-Stage Posting:**
  * `ca_standing_instruction` & `ca_election`: Enforces internal cutoff deadlines prior to custodian cutoffs, validates elected quantities against entitled balances, and applies pro-rata scaling on oversubscribed voluntary offers.
  * `ca_tax_entitlement`: Splits gross income into `FWT`, `domestic_tax`, `franking_credit`, `fwt_offset`, and `tax_reclaim_receivable` using `party` DTA status and `DEPOT_TREATY` / `DEPOT_NON_TREATY` segregation.
  * **3-Stage Lifecycle Posting:** (1) Accrue pending receivable on Ex/Entitlement Date (ensuring dirty NAV reflects the ex-price drop immediately), (2) Lock final entitlement on Record Date, (3) Clear against contractual/actual cash or securities settlement on Payment/Effective Date.

### Subsystem 4: Fixed Income Valuation, Curve & Risk Engine

* **Curve Bootstrapping Service (`bootstrap_term_structure`):**
  * Stores raw benchmark quotes in `market_quote_snapshot` and outputs `yield_curve_snapshot` containing Par, **Theoretical Spot**, and **Implied Forward** curves per currency and credit tier—supporting negative yields cleanly without positive-rate solver constraints.
* **Valuation & Spread Calculators (`valuate_position`):**
  * **Fractional-Period Bond Pricing:** Computes dirty price, clean price, and accrued interest using exact instrument day-count fraction $w = \frac{\text{days to next coupon}}{\text{days in coupon period}}$ (supporting Australian AFMA conventions alongside US/EU conventions).
  * **Yield & Spread Suite:** `Current Yield`, `YTM`, `YTC`, `YTP`, `Yield-to-Worst (YTW)`, `Discount Margin` (FRNs), `Z-Spread`, `OAS` via calibrated binomial/trinomial interest-rate lattices (callable/putable/swaptions) and Monte Carlo simulation (path-dependent RMBS/ABS prepayments), and **Portfolio Cash-Flow IRR** (solving IRR on aggregated portfolio cash flows rather than weighting individual YTMs).
  * **AASB 13 Fair Value & Credit Valuation Adjustments:** Assigns `L1` / `L2` / `L3` hierarchy codes based on observable input metadata and computes portfolio-level `CVA`/`DVA` where legally enforceable netting agreements apply.
* **Sensitivity, Scenario & Credit Engine (`compute_risk_metrics`):**
  * Computes **Effective Duration** and **Effective Convexity** (via full model repricing under rate shifts rather than static Macaulay/Modified measures whenever embedded options exist), **PVBP/DV01**, **Key Rate Durations (KRD)** across curve tenors, **Spread Duration**, **Duration Times Spread (`DTS`)**, and configurable parallel/twist/stress shock scenarios ($\pm 100/\pm 200/\pm 300\text{ bps}$).
  * Persists an explicit `convexity_scaling_convention` enum on every stored convexity metric to eliminate vendor factor-of-2 / factor-of-100 mismatches.
  * Tracks `instrument_credit_rating` as SCD Type 2 (S&P, Moody's, Fitch, Watch, Outlook) to drive risk limits and AASB 9 ECL stage migration triggers.

### Subsystem 5: Dual-Basis Accounting & Australian Tax Engine

Driven by a declarative **Accounting Event Rule Engine** (`event_type` + `asset_class` + `accounting_classification` + `book_basis` $\rightarrow$ balanced journal template), incorporating Subramani Vols. 1–2, Ramirez, and Australian tax rules:

* **AASB Statutory Ledger (`book_basis = 'AASB'`):**
  * **Classification & Measurement (AASB 9):** Tracks each portfolio/instrument designation (`AMORTISED_COST`, `FVOCI_DEBT`, `FVOCI_EQUITY`, `FVTPL`), computes Effective Interest Rate (EIR) schedules for premium/discount amortisation and zero-coupon accretion, posts periodic coupon/dividend accruals, and routes unrealized MTM and FX gains/losses between P&L and OCI.
  * **Equities, Futures & Options (Subramani Vol. 1):** Trade-date recognition, transaction-cost capitalization (Amortised Cost/FVOCI) vs. immediate expensing (FVTPL), short-sale liability & borrow-fee accruals, futures initial margin asset vs. daily variation margin realized/MTM cash journals, option premium accounting, and exercise/assignment/expiry journals.
  * **Fixed Income, Repos & IR Derivatives (Subramani Vol. 2 & Ramirez):** Purchased accrued interest receivable clearing on first coupon, inflation-linked principal uplift journals, repo/reverse-repo collateralized financing journals (retaining economic ownership on balance sheet), swap periodic net accruals & MTM, and AASB 9 Fair Value / Cash Flow / Net Investment hedge effectiveness & basis-adjustment postings.
  * **Associates & Joint Ventures (AASB 128):** Equity-method sub-ledger tracking initial cost, share of associate profit/loss and OCI, dividends reducing carrying value, and impairment testing.
  * **3-Stage ECL Impairment:** Stage 1 (12-month ECL), Stage 2 (Lifetime ECL on Significant Increase in Credit Risk via rating/watch/delinquency triggers), and Stage 3 (Credit-impaired EIR calculated on net carrying amount).
* **Parallel Australian Tax Ledger (`book_basis = 'ITAA_TAX'`):**
  * **Div 230 (TOFA):** Supports configurable tax-timing elections (`Accruals/Realisation`, `Fair Value`, `Foreign Exchange Retranslation`, `Hedging`, `Financial Reports`) per legal entity.
  * **CGT & Lot Tracking:** Maintains tax cost base and reduced cost base separately from accounting carrying value (capturing return-of-capital corporate actions, demerger cost-base splits, scrip-for-scrip rollovers, and 12-month discount eligibility dates).
  * **Div 775 FX & Cross-Border Credits:** Tracks forex realization events (`FRE 1`–`FRE 5`), Australian franking credits (45-day holding-period rule flags), and Foreign Income Tax Offsets (`FITO`) linked directly to `ca_tax_entitlement`.
  * **Deferred Tax Engine:** Automatically computes temporary differences (`AASB Carrying Amount - ITAA Tax Base`) to generate Deferred Tax Asset / Liability (`DTA`/`DTL`) workpapers.

## 4. Middle-Office Performance, Attribution & Kimball BI Warehouse (Subsystem 6)

### Conformed Dimensional Model (Kimball Bus Matrix)

| Fact Table | Grain & Fact Type | Conformed Dimensions | Core Measures & Additivity |
| ----- | ----- | ----- | ----- |
| `fact_trade_settlement` | 1 row per trade (*Accumulating Snapshot*) | `dim_date` (Trade, Value, Settled), `dim_instrument`, `dim_portfolio`, `dim_party` (Counterparty/Broker), `dim_currency`, `dim_trade_condition` | `qty`, `clean_principal`, `accrued_interest`, `commission`, `settlement_lag_days` *(additive)* |
| `fact_ca_entitlement` | 1 row per CA event $\times$ owner $\times$ claim (*Accumulating Snapshot*) | `dim_date` (Ex, Record, Pay), `dim_ca_event`, `dim_instrument`, `dim_portfolio`, `dim_party`, `dim_tax_treaty` | `entitled_qty`, `gross_cash`, `fwt`, `domestic_tax`, `reclaim_receivable`, `fraction_adj` *(additive)* |
| `fact_daily_position_risk` | 1 row per day $\times$ portfolio $\times$ instrument $\times$ book (*Periodic Snapshot*) | `dim_date`, `dim_portfolio`, `dim_instrument`, `dim_rating` (SCD2), `dim_curve_snapshot`, `dim_valuation_level` | `units`, `clean_mv`, `accrued_int`, `dirty_mv`, `amortised_cost` *(semi-additive across time)*; `eff_duration`, `eff_convexity`, `dv01`, `krd_buckets`, `dts`, `oas` *(weighted by dirty MV)* |
| `fact_daily_performance` | 1 row per day $\times$ portfolio $\times$ segment $\times$ currency (*Periodic Snapshot*) | `dim_date`, `dim_portfolio`, `dim_segment`, `dim_currency`, `dim_fee_basis`, `dim_return_policy` | `start_dirty_mv`, `end_dirty_mv` *(semi-additive)*; `ext_cash_flow`, `int_cash_flow`, `gross_twr`, `net_twr`, `mwr`, `unit_nav`, `local_ret`, `fx_ret`, `base_ret`, `log_ret` |
| `fact_benchmark_daily` | 1 row per day $\times$ benchmark $\times$ segment (*Periodic Snapshot*) | `dim_date`, `dim_benchmark` (SCD2 / Spliced), `dim_segment`, `dim_currency`, `dim_hedge_basis` | `bench_weight`, `local_ret`, `hedged_ret`, `base_ret`, `bench_duration`, `bench_spread` |
| `fact_attribution_risk` | 1 row per period $\times$ portfolio $\times$ benchmark $\times$ segment $\times$ model (*Periodic Snapshot*) | `dim_date`, `dim_portfolio`, `dim_benchmark`, `dim_segment`, `dim_attribution_model`, `dim_risk_horizon` | `allocation_effect`, `selection_effect`, `interaction_effect`, `ccy_allocation`, `ccy_timing`, `curve_shift`, `curve_twist`, `rolldown`, `carry`, `spread_effect`, `residual`, `tracking_error`, `info_ratio`, `var`, `cvar` |

### Middle-Office Performance & Attribution Mechanics (Bacon + Fabozzi)

* **Valuation & Cash-Flow Discipline:** Every return series computes from **trade-date dirty economic NAV** (clean MV + accrued bond interest + declared unpaid dividends/CA entitlements from Subsystem 3). Cash flows are tagged `EXTERNAL` vs. `INTERNAL`; sector/segment calculations automatically reclassify inter-sector transfers and income sweeps as external to the segment so component returns reconcile to total portfolio return.
* **Immutable Return Policy (`performance_policy`):** Locks firm-wide calculation rules per mandate—True Daily TWR / Unitized NAV, Linked Modified Dietz (with configurable large cash-flow revaluation threshold, typically $\ge 10\%$), or MWR/Modified IRR—and `START_OF_DAY` vs. `END_OF_DAY` timing to prevent methodology self-selection. Computes parallel Gross-of-Fee and Net-of-Fee series, local/currency/base returns preserving $(1 + r) = (1 + r_L)(1 + r_C)$, and continuously compounded log returns $\ln(1 + r)$ for risk statistics.
* **Benchmark Engine:** Supports commercial indices, custom composite benchmarks (`FIXED_WEIGHT_REBALANCED`, `FLOATING_WEIGHT`, `CAPPED`), forward-hedged benchmarks, and chain-linked spliced benchmarks (preserving immutable historical segments). Defaults to geometric excess return $\frac{1+r}{1+b} - 1$ for multi-currency and multi-period additivity.
* **Pluggable Attribution Suite:**
  * *Equities / Multi-Asset:* Transaction-based Brinson-Fachler (with optional interaction absorption), Geometric Multi-Period Attribution, and arithmetic linking smoothers (`Carino`, `Menchero`, `GRAP`, `Frongello`, `Davies-Laker`).
  * *Multi-Currency:* Bacon Geometric Multi-Currency Attribution separating Local Selection, Hedged-to-Neutral Country Allocation, Forward-Differential Currency Allocation, Currency Timing, Hedging Mismatch, and Compounding.
  * *Fixed Income:* Van Breukelen Weighted-Duration Attribution (top-down global bond mandates) plus Fabozzi/Barclays Total Return, Excess Return, and Fully Analytical models decomposing carry, roll-down, parallel curve shift, twist/butterfly, spread change, and derivatives/leverage effects.
  * *Residual Control:* Any unexplained gap between transaction-based attribution sum and actual active return triggers an automated Middle-Office control alert.
* **Ex-Post / Ex-Ante Risk & GIPS Composites:** Computes Volatility, Sharpe, $M^2$, CAPM Alpha/Beta (plus Bull/Bear Beta and $R^2$), Treynor, Appraisal Ratio, Tracking Error, Information Ratio, Skewness, Kurtosis, Downside Semi-Deviation, Sortino, and VaR/CVaR, monitoring the **Risk Efficiency Ratio** ($\text{Ex-Post} / \text{Ex-Ante}$). Tracks time-bounded `gips_composite` membership (including terminated portfolios to prevent survivorship bias), asset-weighted returns, internal dispersion, and firm AUM.

## 5. Multi-Phase Implementation Roadmap

Delivery is structured into **7 phases (Phase 0 through Phase 6)** so each phase ships a verifiable, reconciled vertical slice rather than deferring integration to the end. Timelines below are indicative ranges for a mid-sized engineering team (4–6 engineers + 1 quant/domain analyst + 1 QA/reconciliation specialist) and will vary based on legacy ERP integration complexity.

### Phase 0 & Stage 1 MVP: Entry.ERP Foundation & Core Equities (`Completed`)
* **Already Shipped in Entry.ERP (`apps/investments/*`):**
  * Isolated per-system `node:sqlite` database (`data/apps/investments/<slug>.db`), standardized `/investments/health` & `/investments/api/v1/config`, `requireAppAccess('investments')` RBAC, and `mountErpNav()` Dual-UI shell (`PersonalShell` *"Shares, ETFs & Portfolio"* / `BusinessShell` *`Entry.Investments`*).
  * Exact `BigInt` micro-unit quantity & integer-cent cost-base tracking, FIFO tax-lot relief, realized capital gain/loss (including negative net settlement when brokerage > gross), transactional outbox to `Entry.Books` (`POST /api/v1/ledger-events`), Posting Rules presets, and `control-reconciliation 1.1` tie-out.
  * Cross-module Loan-to-Hedge IRS linkage already live in `apps/loans/treasury-remediation-tools.js`.
* **Delivery Cadence for Remaining Phases:** Follow `AGENTS.md` §4 & §6 (small testable commits with `node:test` unit tests → vertical-slice integration tests) and `docs/specs/investment-management-staged-delivery.md` (Stage 2: Corporate Actions, Franking/FWT, CGT 12-Month Discount & Dividends; Stage 3: Fixed Income, Derivatives, Hedge Accounting & Performance/Attribution).

### Phase 1: Enterprise Master, Instrument Core & Trade/Settlement Sub-Ledger (Weeks 5–12)
* **Deliverables:**
  * DDL and CRUD/temporal services for `party`, `party_role`, `party_relationship`, `agreement`, `financial_account`, `financial_instrument`, `equity_instrument_spec`, and `debt_instrument_core`.
  * Trade capture, enrichment, validation, and confirmation workflows (`capture_trade`, `enrich_trade`, `validate_trade`, `confirm_trade`).
  * Ownership = Location double-entry `position_movement` ledger, `cost_lot` tracking, and `margin_account_activity`.
  * Automated depot and nostro reconciliation engine (`reconcile_depot_positions`, `reconcile_nostro_cash`) with break-ageing queues.
* **Exit Gate:** 100% synthetic test-suite pass on Ownership = Location invariants across spot equities, bonds, short sales, repos, and dual-currency settlements.

### Phase 2: Dual-Basis Investment Accounting & Australian Tax Engine (Weeks 13–22)
* **Deliverables:**
  * Declarative Accounting Event Rule Engine supporting parallel `AASB` and `ITAA_TAX` books.
  * Full Subramani Vol. 1 & Vol. 2 journal sets: equity purchases/sales/lot relief/dividends/short-selling, exchange-traded futures daily variation margin, option premiums/exercise/assignment/expiry, bond clean/dirty & purchased accrued interest, EIR amortisation, repos, and swaps.
  * AASB 9 classification/ECL staging, AASB 9 hedge accounting (Ramirez), and AASB 128 equity-method sub-ledger.
  * ITAA 1997 parallel tax rules (Div 230 TOFA elections, CGT cost-base & 12-month discount tracking, Div 775 FX realization events, franking/FWT offset tracking, and automated DTA/DTL workpapers).
  * General Ledger summary/detail export connector and automated Trial Balance verification.
* **Exit Gate:** Deterministic reconciliation against worked Subramani Vol. 1–2 and Ramirez accounting fixtures; balanced multi-currency Trial Balance and Book-to-Tax Deferred Tax proof.

### Phase 3: Corporate Actions & Securities Event Engine (Weeks 23–30)
* **Deliverables:**
  * Multi-source ingestion (`ISO 20022 seev` + `SWIFT MT564`) and field-level golden-copy cleansing (`cleanse_ca_announcement`) with automated rework triggers.
  * State machines for all 5 lifecycles (`MANDATORY`, `MANDATORY_WITH_OPTIONS`, `VOLUNTARY`, `MULTI_STAGE`, `ISSUER_NOTICE`), including linked multi-stage workflows (rights issues, takeovers).
  * Record-date entitlement calculator incorporating cum/ex/special trading conditions, market-aware ratio/rounding rules, `FRACTIONS_ACCOUNT`, market claims (benefits), and open-trade transformations (reorganizations).
  * Election portal with standing instructions, internal cutoffs, and pro-rata scaling.
  * Cross-border FWT calculation, treaty/non-treaty depot linkage, `tax_reclaim_receivable` tracking, and 3-stage accounting accrual/posting integration (Ex $\rightarrow$ Record $\rightarrow$ Payment).
* **Exit Gate:** Collectible = Disbursable balancing invariant holds across all 5 lifecycles, including mid-lifecycle term amendments and unsettled cum/ex trades.

### Phase 4: Fixed Income Quantitative Valuation, Curve & Risk Engine (Weeks 31–40)
* **Deliverables:**
  * Extended debt subtype schemas (`floating_rate_spec`, `inflation_linked_spec`, `embedded_option_schedule`, `step_coupon_schedule`, `sinking_fund_schedule`, `securitized_pool_spec`, `derivative_instrument_spec`).
  * Curve bootstrapping engine (`bootstrap_term_structure`) producing Par, Spot, and Forward curves (including AONIA/BBSW and negative-yield support).
  * Quantitative pricing library: fractional-period dirty/clean pricing, YTM/YTC/YTP/YTW, Discount Margin, Portfolio Cash-Flow IRR, calibrated binomial/trinomial OAS lattices, and Monte Carlo MBS prepayment valuation.
  * Full-valuation stress testing, Effective Duration/Convexity (with explicit `convexity_scaling_convention`), DV01, KRD, Spread Duration, DTS, AASB 13 L1/L2/L3 tagging, portfolio CVA/DVA, and SCD2 credit rating history feeding AASB 9 ECL triggers.
* **Exit Gate:** Quantitative outputs match Fabozzi benchmark calculations and external pricing vendor tolerances within agreed basis-point thresholds; valuation snapshots flow cleanly into AASB MTM journals.

### Phase 5: Middle-Office Performance, Attribution & Kimball BI Warehouse (Weeks 41–50)
* **Deliverables:**
  * Kimball star-schema warehouse DDL, CDC/ELT ingestion pipelines, and SCD Type 2 loaders for all conformed dimensions and the 6 core fact tables.
  * Trade-date dirty NAV engine, external/internal cash-flow classifier, immutable `performance_policy` store, and TWR / Unitized NAV / MWR / Linked Modified Dietz return calculators (Gross & Net; Local, Currency, Base, Log).
  * Composite, hedged, and chain-linked spliced benchmark engine.
  * Pluggable attribution engines: Brinson-Fachler, Geometric Multi-Period, Bacon Multi-Currency, Van Breukelen Weighted-Duration, and Fabozzi/Barclays Fixed Income Analytical models.
  * Ex-post/ex-ante risk analytics suite, Risk Efficiency Ratio monitor, and GIPS 2020 composite & dispersion reporting.
* **Exit Gate:** Daily performance NAV reconciles to valuation snapshots and accounting equity; transaction-based attribution sums reconcile to active return within residual threshold; GIPS composite rules validated against GIPS 2020 checklist.

### Phase 6: Shadow Parallel Run, Controls Certification & Cutover (Weeks 51–56)
* **Deliverables:**
  * 4-to-6-week live parallel run against existing spreadsheets/legacy ledgers across representative portfolios (equities, domestic/global fixed income, derivatives, cross-border corporate actions).
  * Automated daily break triage across Positions, Cash, Corporate Actions, Valuation, AASB GL, ITAA Tax Base, and Performance NAV.
  * External auditor / tax advisor walkthrough of immutable audit trails, RBAC segregation, and month-end close sign-off.
  * Phased production cutover by asset class/legal entity with rollback runbooks.
* **Exit Gate:** Consecutive clean month-end closes with zero unexplained material breaks; formal sign-off from Finance, Tax, Middle Office, and Operations.

## 6. Automated Controls, Mathematical Invariants & Verification Harness

Embed six automated reconciliation assertions into both CI regression suites and nightly production batch gates (blocking downstream publication on hard breaks):

| Control ID | Invariant / Assertion | Formula / Rule | Trigger Point |
| ----- | ----- | ----- | ----- |
| **INV-01** | **Quantity Conservation** | $\sum \text{Ownership Qty}_{i,d} = \sum \text{Location Qty}_{i,d}$ per instrument $i$, date $d$ | Real-time on every `position_movement` commit |
| **INV-02** | **Corporate Action Balance** | $\sum \text{Books} + \sum \text{Clients} = \sum \text{Custodian Settled} + \sum \text{Claims For} - \sum \text{Claims Against} \pm \text{Fractions}$ | Before locking Record Date entitlements & posting |
| **INV-03** | **Dual-Ledger Monetary Balance** | $\sum \text{Debits}_{e,b,c} = \sum \text{Credits}_{e,b,c}$ per entity $e$, basis $b \in \{\text{AASB}, \text{ITAA}\}$, currency $c$ | Atomic constraint on every `ledger.batch-posted` |
| **INV-04** | **Valuation-to-GL-to-NAV Tie-Out** | $\text{Dirty MV}_{\text{Val}} + \text{Pending CA}_{\text{Ex}} + \text{Cash}_{\text{TradeDate}} = \text{Economic NAV}_{\text{Perf}} = \text{GL Equity}_{\text{Adjusted}}$ | Nightly End-of-Day batch gate |
| **INV-05** | **Attribution Completeness** | $\prod (1 + e_k) - 1 = \frac{1 + r}{1 + b} - 1$ (geometric) or $\sum e_k + \text{residual} = r - b$ (arithmetic), with $\|\text{residual}\| < \epsilon$ | Monthly / daily attribution run |
| **INV-06** | **Deferred Tax Proof** | $\Delta \text{DTA/DTL} = \tau \cdot \Delta(\text{AASB Carrying Value} - \text{ITAA Tax Base})$ excluding permanent differences | Month-end / Year-end tax close |

### Golden-Dataset Test Suite

Construct a deterministic, version-controlled regression library encoding textbook worked examples before writing engine logic:

* **Subramani Vols. 1–2:** Equity lot sales, futures daily MTM margin calls, option exercise/assignment, bond purchased accrued interest, EIR amortisation, repos, and swaps.
* **Simmons & Dalgleish:** Mandatory cash dividend with cum/ex unsettled trades, multi-stage rights issue with partial election/lapse, stock split trade transformation, and DTA withholding tax + reclaim.
* **Fabozzi & Mann:** Spot/forward curve bootstrapping, callable bond binomial OAS lattice, effective duration/convexity under parallel and non-parallel shifts, and Barclays fixed income attribution.
* **Bacon:** Large cash-flow linked Modified Dietz vs. True TWR, spliced benchmark return, geometric multi-currency attribution, and composite asset-weighted dispersion.

## 7. Standards Verification Register & Operational Risk Mitigations

### External Standards Verification Register (Must Close Prior to Phase 2–5 Builds)

| Standard / Specification | Target Subsystem | Items Requiring Authoritative Verification |
| ----- | ----- | ----- |
| **AASB 9 & AASB 121** | Accounting (Phase 2) | Definitive 3-stage ECL mechanics, credit-impaired EIR basis, and monetary vs. non-monetary FX routing (P&L vs. OCI). *Note:* Because Subramani's Wiley series stopped at Volume 2 (no Volume 3 was published for FX, commodities, or credit derivatives), supplement with **AASB 9 / IFRS 9** (or Subramani's *Financial Instruments as per Ind AS*, 2nd Ed.) and **AASB 121 / IAS 21** (or Subramani's *Ind AS 21*) alongside Ramirez (*Accounting for Derivatives*) for FX forwards, cross-currency swaps, credit default swaps, and commodity hedges. |
| **AASB 7 & AASB 132** | Accounting & Risk (Phase 2/4) | Legally enforceable offsetting/netting criteria vs. AASB 13 portfolio measurement and statutory liquidity/sensitivity disclosure tables |
| **ITAA 1997 (ATO Rulings)** | Australian Tax (Phase 2) | Specific Div 230 TOFA election thresholds, 45-day franking holding rule mechanics, and CGT demerger/rollover cost-base formulas |
| **AFMA / RBA Conventions** | Valuation & Fixed Income (Phase 4) | Australian Government Bond (ACGB) and semi-government day-count, ex-interest windows, and compounded AONIA / BBSW reset formulas |
| **ISO 20022 (`seev`, `sese`, `camt`)** | Settlement & CA (Phase 1/3) | Modern XML schema mappings replacing 2006 SWIFT MT564/MT54x examples in Simmons & Dalgleish |
| **GIPS 2020** | Performance (Phase 5) | Updated composite definitions, pooled-fund reporting, carve-out cash allocation rules, and risk-measure disclosures replacing Bacon's 2004 text |
| **Subramani Vols. 1–2 Text** | Accounting (Phase 2) | Text extraction of the two EPUBs to verify exact journal-entry edge cases and chapter templates |

### Key Implementation Risks & Mitigations

* **Back-Dated Trades & Retroactive Corporate Action Amendments:** Mitigate via bi-temporal event versioning (`effective_date` vs. `recorded_at`), automated rework scopes, and deterministic replay of affected valuation, journal, and performance slices rather than in-place row overwrites.
* **Convexity & Day-Count Misalignment Across Vendors:** Enforce explicit metadata codes (`day_count_convention`, `convexity_scaling_convention`, `quote_basis`) on every instrument and risk snapshot; reject unlabelled vendor feeds at the ingestion boundary.
* **Attribution Residual Creep:** Drive attribution from trade-date holdings *and* intraday transaction flows rather than buy-and-hold snapshots, routing residuals exceeding tolerance to a mandatory Middle-Office investigation queue.
* **Performance Methodology Drift:** Lock return methodologies, fee bases, and benchmark splice histories inside versioned, compliance-approved `performance_policy` records—never allowing ad-hoc overrides in reporting queries.

## 8. Reference Logical DDL & Entry.ERP SQLite Adaptation Guide

> **SQLite Implementation Note (`node:sqlite` Current Practice):**
> Entry.ERP uses `node:sqlite` (`DatabaseSync`) — **not PostgreSQL**. The logical DDL below is retained as a domain reference model; when implementing Stage 2–3 tables inside `apps/investments/db.js`, apply these mandatory Entry SQLite conventions:
>
> | Reference DDL Type / Construct | Entry.ERP `node:sqlite` Equivalent |
> | :--- | :--- |
> | `CREATE SCHEMA master;` / `master.party` | Flat prefixed tables (`inv_*`) inside `data/apps/investments/<slug>.db` (or reuse `Entry.Core` `core.db` `parties` table via party ID) |
> | `UUID PRIMARY KEY DEFAULT gen_random_uuid()` | `INTEGER PRIMARY KEY AUTOINCREMENT` or `TEXT PRIMARY KEY` populated via Node `crypto.randomUUID()` |
> | `NUMERIC(28,10)` (monetary amounts) | `INTEGER` exact integer cents (`*_cents`) |
> | `NUMERIC(28,10)` (quantities / prices / FX rates) | `INTEGER` / `TEXT` scaled `BigInt` micro-units (`*_micros`, `1e6` / `1e8`) |
> | `TIMESTAMPTZ NOT NULL DEFAULT NOW()` | `TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))` (UTC ISO-8601) |
> | `BOOLEAN` / `JSONB` | `INTEGER NOT NULL DEFAULT 0 CHECK (... IN (0, 1))` / `TEXT` (`*_json`) |
> | `CREATE EXTENSION "pgcrypto"` | Not used — use Node's built-in `node:crypto` |

The reference DDL below documents the logical entities, relationships, and constraints for future Stage 2–3 migrations (portable to PostgreSQL if Entry adds a PostgreSQL driver adapter in the future).

### Migration `001_core_master_and_agreements.sql`

```sql
-- ============================================================================
-- Migration 001: Enterprise Core Master, Party Roles, Agreements & Accounts
-- Reference: Silverston (Data Model Resource Book Vols. 1-2)
-- ============================================================================

CREATE EXTENSION IF NOT EXISTS "pgcrypto";

CREATE SCHEMA IF NOT EXISTS master;

-- 1. Party Supertype
CREATE TABLE master.party (
    party_id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    party_type              VARCHAR(32) NOT NULL CHECK (party_type IN ('ORGANIZATION', 'PERSON', 'TRUST', 'SUPER_FUND', 'GOVERNMENT')),
    legal_name              VARCHAR(255) NOT NULL,
    short_name              VARCHAR(100),
    tax_residency_country   CHAR(2) NOT NULL, -- ISO 3166-1 alpha-2
    entity_tax_class        VARCHAR(64) NOT NULL, -- e.g. 'AU_COMPANY', 'AU_COMPLYING_SUPER', 'AU_MIT', 'FOREIGN_CORP'
    lei_code                CHAR(20) UNIQUE,
    abn_or_tin              VARCHAR(64),
    is_active               BOOLEAN NOT NULL DEFAULT TRUE,
    created_at              TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at              TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 2. Temporal Party Roles
CREATE TABLE master.party_role (
    party_role_id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    party_id                UUID NOT NULL REFERENCES master.party(party_id),
    role_type               VARCHAR(64) NOT NULL CHECK (role_type IN (
                                'ISSUER', 'BROKER', 'CUSTODIAN', 'CSD', 'CLEARING_HOUSE',
                                'LEGAL_ENTITY', 'PORTFOLIO_MANAGER', 'TAX_AUTHORITY', 'COUNTERPARTY'
                            )),
    from_date               DATE NOT NULL,
    thru_date               DATE,
    created_at              TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CHECK (thru_date IS NULL OR thru_date >= from_date),
    UNIQUE (party_id, role_type, from_date)
);

-- 3. Temporal Party Relationships (Sub-Custody, Associates AASB 128, DTA)
CREATE TABLE master.party_relationship (
    rel_id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    from_party_role_id      UUID NOT NULL REFERENCES master.party_role(party_role_id),
    to_party_role_id        UUID NOT NULL REFERENCES master.party_role(party_role_id),
    rel_type                VARCHAR(64) NOT NULL CHECK (rel_type IN (
                                'SUB_CUSTODY', 'PARENT_SUBSIDIARY', 'ASSOCIATE_AASB128',
                                'JOINT_VENTURE_AASB128', 'DTA_TREATY_ELIGIBILITY', 'PRIME_BROKERAGE'
                            )),
    ownership_pct           NUMERIC(10,6) CHECK (ownership_pct >= 0 AND ownership_pct <= 100),
    from_date               DATE NOT NULL,
    thru_date               DATE,
    created_at              TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CHECK (from_party_role_id <> to_party_role_id),
    CHECK (thru_date IS NULL OR thru_date >= from_date)
);

-- 4. Master Legal Agreements (ISDA, CSA, GMRA, GMSLA, Custody SLA, IMA)
CREATE TABLE master.agreement (
    agreement_id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    agreement_code          VARCHAR(64) NOT NULL UNIQUE,
    agreement_type          VARCHAR(64) NOT NULL CHECK (agreement_type IN (
                                'ISDA_MASTER', 'CSA_COLLATERAL', 'GMRA_REPO',
                                'GMSLA_SECLEND', 'CUSTODY_SLA', 'IMA'
                            )),
    primary_party_role_id   UUID NOT NULL REFERENCES master.party_role(party_role_id),
    counterparty_role_id    UUID NOT NULL REFERENCES master.party_role(party_role_id),
    netting_enforceable     BOOLEAN NOT NULL DEFAULT FALSE,
    base_ccy                CHAR(3) NOT NULL, -- ISO 4217
    from_date               DATE NOT NULL,
    thru_date               DATE,
    created_at              TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CHECK (thru_date IS NULL OR thru_date >= from_date)
);

-- 5. Financial Accounts (Ownership Books & Physical/Logical Locations)
CREATE TABLE master.financial_account (
    account_id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    account_code            VARCHAR(64) NOT NULL UNIQUE,
    account_name            VARCHAR(255) NOT NULL,
    owner_party_role_id     UUID NOT NULL REFERENCES master.party_role(party_role_id),
    custodian_party_role_id UUID REFERENCES master.party_role(party_role_id),
    account_axis            VARCHAR(16) NOT NULL CHECK (account_axis IN ('OWNERSHIP', 'LOCATION')),
    account_class           VARCHAR(64) NOT NULL CHECK (account_class IN (
                                'TRADING_BOOK', 'INVESTMENT_PORTFOLIO', 'CLIENT_PORTFOLIO',
                                'DEPOT_TREATY', 'DEPOT_NON_TREATY', 'NOSTRO', 'MARGIN_CASH',
                                'FRACTIONS_ACCOUNT', 'COLLATERAL_PLEDGED', 'PENDING_MARKET_SETTLEMENT',
                                'REPO_OUT_COLLATERAL', 'REPO_IN_COLLATERAL'
                            )),
    functional_ccy          CHAR(3) NOT NULL,
    tax_treaty_status       VARCHAR(32) CHECK (tax_treaty_status IN ('TREATY_ELIGIBLE', 'NON_TREATY', 'EXEMPT', 'N/A')),
    is_active               BOOLEAN NOT NULL DEFAULT TRUE,
    created_at              TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_party_role_party ON master.party_role(party_id, role_type);
CREATE INDEX idx_financial_account_axis ON master.financial_account(account_axis, account_class);
```

### Migration `002_instrument_master_and_subtypes.sql`

```sql
-- ============================================================================
-- Migration 002: Financial Instrument Supertype & Asset-Class Subtypes
-- Reference: Silverston (Core + Custom) & Fabozzi (Fixed Income Taxonomy)
-- ============================================================================

CREATE SCHEMA IF NOT EXISTS instrument;

-- 1. Core Financial Instrument Supertype
CREATE TABLE instrument.financial_instrument (
    instrument_id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    isin                    CHAR(12) UNIQUE,
    sedol                   CHAR(7),
    cusip                   CHAR(9),
    ticker                  VARCHAR(32),
    instrument_name         VARCHAR(255) NOT NULL,
    asset_class             VARCHAR(32) NOT NULL CHECK (asset_class IN (
                                'EQUITY', 'FIXED_INCOME', 'SECURITIZED', 'DERIVATIVE', 'CASH_FX', 'FUND_UNIT'
                            )),
    issuer_party_id         UUID REFERENCES master.party(party_id),
    issuer_country          CHAR(2),
    security_tax_status     VARCHAR(64),
    issue_ccy               CHAR(3) NOT NULL,
    settlement_ccy          CHAR(3) NOT NULL,
    status                  VARCHAR(32) NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'MATURED', 'CALLED', 'DELISTED', 'DEFAULTED')),
    effective_from          DATE NOT NULL,
    effective_thru          DATE,
    created_at              TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CHECK (effective_thru IS NULL OR effective_thru >= effective_from)
);

-- 2. Equity Subtype
CREATE TABLE instrument.equity_instrument_spec (
    instrument_id           UUID PRIMARY KEY REFERENCES instrument.financial_instrument(instrument_id),
    share_class             VARCHAR(32) NOT NULL, -- e.g. 'ORDINARY', 'PREFERENCE', 'ADR', 'ETF'
    voting_rights_flag      BOOLEAN NOT NULL DEFAULT TRUE,
    franking_eligible_flag  BOOLEAN NOT NULL DEFAULT FALSE,
    primary_exchange_mic    CHAR(4) NOT NULL,     -- ISO 10383 MIC (e.g. 'XASX')
    lot_size                NUMERIC(28,10) NOT NULL DEFAULT 1 CHECK (lot_size > 0)
);

-- 3. Fixed Income Core Subtype
CREATE TABLE instrument.debt_instrument_core (
    instrument_id           UUID PRIMARY KEY REFERENCES instrument.financial_instrument(instrument_id),
    issuer_sector           VARCHAR(64) NOT NULL, -- e.g. 'SOVEREIGN', 'SEMI_GOV', 'CORPORATE_IG', 'CORPORATE_HY'
    seniority_lien          VARCHAR(64) NOT NULL, -- e.g. 'SENIOR_SECURED', 'SENIOR_UNSECURED', 'SUBORDINATED_T2'
    par_value               NUMERIC(28,10) NOT NULL CHECK (par_value > 0),
    quote_basis             VARCHAR(16) NOT NULL CHECK (quote_basis IN ('CLEAN', 'DIRTY', 'TRADED_FLAT')),
    quote_format            VARCHAR(16) NOT NULL DEFAULT 'DECIMAL' CHECK (quote_format IN ('DECIMAL', 'THIRTY_SECONDS', 'YIELD')),
    day_count_convention    VARCHAR(32) NOT NULL CHECK (day_count_convention IN (
                                'ACT_ACT_ICMA', 'ACT_ACT_ISDA', 'ACT_365_FIXED', 'ACT_360', '30_360_US', '30E_360'
                            )),
    coupon_frequency        SMALLINT NOT NULL CHECK (coupon_frequency IN (0, 1, 2, 4, 12)), -- 0 = Zero Coupon
    coupon_rate_type        VARCHAR(32) NOT NULL CHECK (coupon_rate_type IN ('FIXED', 'FLOATING', 'INFLATION_LINKED', 'STEP_UP', 'ZERO')),
    fixed_coupon_rate       NUMERIC(18,10),
    issue_date              DATE NOT NULL,
    first_coupon_date       DATE,
    maturity_date           DATE NOT NULL,
    ex_interest_days        SMALLINT NOT NULL DEFAULT 0, -- e.g. 7 calendar days for ACGBs
    CHECK (maturity_date > issue_date)
);

-- 4. Floating-Rate Note (FRN) Subtype Extension
CREATE TABLE instrument.floating_rate_spec (
    instrument_id           UUID PRIMARY KEY REFERENCES instrument.debt_instrument_core(instrument_id),
    ref_rate_code           VARCHAR(32) NOT NULL CHECK (ref_rate_code IN ('AONIA', 'BBSW', 'SOFR', 'SONIA', 'ESTR', 'TONAR', 'EURIBOR')),
    compounding_method      VARCHAR(32) NOT NULL CHECK (compounding_method IN ('SIMPLE', 'COMPOUND_IN_ARREARS', 'TERM_FORWARD')),
    observation_shift_days  SMALLINT NOT NULL DEFAULT 0,
    quoted_margin_bps       NUMERIC(18,6) NOT NULL DEFAULT 0,
    cap_rate                NUMERIC(18,10),
    floor_rate              NUMERIC(18,10),
    multiplier              NUMERIC(18,10) NOT NULL DEFAULT 1
);

-- 5. Inflation-Linked Debt Extension
CREATE TABLE instrument.inflation_linked_spec (
    instrument_id           UUID PRIMARY KEY REFERENCES instrument.debt_instrument_core(instrument_id),
    price_index_code        VARCHAR(32) NOT NULL, -- e.g. 'AU_CPI', 'US_CPI_U', 'UK_RPI'
    indexation_lag_months   SMALLINT NOT NULL,
    base_index_value        NUMERIC(28,10) NOT NULL CHECK (base_index_value > 0),
    deflation_floor_flag    BOOLEAN NOT NULL DEFAULT TRUE
);

-- 6. Embedded Options Schedule (Callable / Putable / Convertible)
CREATE TABLE instrument.embedded_option_schedule (
    option_schedule_id      UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    instrument_id           UUID NOT NULL REFERENCES instrument.debt_instrument_core(instrument_id),
    option_type             VARCHAR(32) NOT NULL CHECK (option_type IN (
                                'CALL_NC', 'CALL_NF', 'MAKE_WHOLE', 'HARD_PUT', 'SOFT_PUT', 'POISON_PUT', 'CONVERTIBLE'
                            )),
    exercise_start          DATE NOT NULL,
    exercise_end            DATE NOT NULL,
    strike_price            NUMERIC(28,10),
    make_whole_spread_bps   NUMERIC(18,6),
    conversion_ratio        NUMERIC(28,10),
    CHECK (exercise_end >= exercise_start)
);

-- 7. Securitized Pool / Tranche Extension
CREATE TABLE instrument.securitized_pool_spec (
    instrument_id           UUID PRIMARY KEY REFERENCES instrument.debt_instrument_core(instrument_id),
    collateral_type         VARCHAR(32) NOT NULL CHECK (collateral_type IN ('RMBS', 'CMBS', 'ABS', 'CLO', 'COVERED_BOND')),
    tranche_priority        VARCHAR(32) NOT NULL,
    original_face           NUMERIC(28,10) NOT NULL CHECK (original_face > 0),
    current_pool_factor     NUMERIC(18,10) NOT NULL DEFAULT 1 CHECK (current_pool_factor >= 0 AND current_pool_factor <= 1),
    prepayment_model_code   VARCHAR(64)
);

-- 8. Derivative Subtype
CREATE TABLE instrument.derivative_instrument_spec (
    instrument_id               UUID PRIMARY KEY REFERENCES instrument.financial_instrument(instrument_id),
    derivative_type             VARCHAR(32) NOT NULL CHECK (derivative_type IN (
                                    'EQUITY_FUTURE', 'IR_FUTURE', 'EQUITY_OPTION', 'IRS', 'BASIS_SWAP',
                                    'CROSS_CCY_SWAP', 'SWAPTION', 'CAP_FLOOR', 'CDS', 'FX_FORWARD'
                                )),
    underlying_instrument_id    UUID REFERENCES instrument.financial_instrument(instrument_id),
    contract_multiplier         NUMERIC(28,10) NOT NULL DEFAULT 1 CHECK (contract_multiplier > 0),
    option_style                VARCHAR(16) CHECK (option_style IN ('AMERICAN', 'EUROPEAN', 'BERMUDAN')),
    put_call                    VARCHAR(8) CHECK (put_call IN ('PUT', 'CALL')),
    strike_price                NUMERIC(28,10),
    expiry_date                 DATE NOT NULL,
    settlement_method           VARCHAR(16) NOT NULL CHECK (settlement_method IN ('CASH', 'PHYSICAL')),
    clearing_type               VARCHAR(32) NOT NULL CHECK (clearing_type IN ('EXCHANGE_CLEARED', 'OTC_CLEARED', 'OTC_BILATERAL'))
);

CREATE INDEX idx_instrument_asset_class ON instrument.financial_instrument(asset_class, status);
CREATE INDEX idx_embedded_opt_inst ON instrument.embedded_option_schedule(instrument_id, exercise_start);
```

### Migration `003_trade_position_lot_and_settlement.sql`

```sql
-- ============================================================================
-- Migration 003: Trade Capture, Ownership=Location Positions, Cost Lots,
--                Margin Activity, Settlement & Reconciliation Breaks
-- Reference: Simmons (Securities Operations) & Subramani (Vols. 1-2)
-- ============================================================================

CREATE SCHEMA IF NOT EXISTS trading;

-- 1. Canonical Trade Table (Bi-Temporal via Reversal/Rebook)
CREATE TABLE trading.trade (
    trade_id                    UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    external_ref                VARCHAR(128) NOT NULL,
    version_no                  INTEGER NOT NULL DEFAULT 1,
    reverses_trade_id           UUID REFERENCES trading.trade(trade_id),
    portfolio_account_id        UUID NOT NULL REFERENCES master.financial_account(account_id),
    instrument_id               UUID NOT NULL REFERENCES instrument.financial_instrument(instrument_id),
    counterparty_role_id        UUID NOT NULL REFERENCES master.party_role(party_role_id),
    side                        VARCHAR(24) NOT NULL CHECK (side IN (
                                    'BUY', 'SELL', 'SHORT_SELL', 'BUY_TO_COVER', 'REPO', 'REVERSE_REPO', 'SEC_LEND'
                                )),
    trade_date                  DATE NOT NULL,
    value_date                  DATE NOT NULL,
    trade_condition             VARCHAR(24) NOT NULL DEFAULT 'NORMAL_CUM' CHECK (trade_condition IN (
                                    'NORMAL_CUM', 'SPECIAL_CUM', 'NORMAL_EX', 'SPECIAL_EX'
                                )),
    quantity                    NUMERIC(28,10) NOT NULL CHECK (quantity > 0),
    price                       NUMERIC(28,10) NOT NULL,
    clean_principal             NUMERIC(28,10) NOT NULL,
    purchased_accrued_interest  NUMERIC(28,10) NOT NULL DEFAULT 0,
    commission                  NUMERIC(28,10) NOT NULL DEFAULT 0,
    brokerage_tax               NUMERIC(28,10) NOT NULL DEFAULT 0,
    trade_ccy                   CHAR(3) NOT NULL,
    settlement_ccy              CHAR(3) NOT NULL,
    fx_rate_to_settle           NUMERIC(28,10) NOT NULL DEFAULT 1 CHECK (fx_rate_to_settle > 0),
    status                      VARCHAR(24) NOT NULL DEFAULT 'CAPTURED' CHECK (status IN (
                                    'CAPTURED', 'ENRICHED', 'VALIDATED', 'CONFIRMED',
                                    'PARTIALLY_SETTLED', 'SETTLED', 'TRANSFORMED', 'CANCELLED'
                                )),
    recorded_at                 TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    created_by                  VARCHAR(128) NOT NULL,
    UNIQUE (external_ref, version_no),
    CHECK (value_date >= trade_date)
);

-- 2. Append-Only Ownership = Location Double-Entry Position Movement Ledger
-- Every economic event writes a batch_id where SUM(OWNERSHIP) = SUM(LOCATION)
CREATE TABLE trading.position_movement (
    movement_id                 UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    movement_batch_id           UUID NOT NULL,
    source_event_type           VARCHAR(32) NOT NULL CHECK (source_event_type IN (
                                    'TRADE_EXECUTION', 'SETTLEMENT_DELIVERY', 'CA_ENTITLEMENT',
                                    'CA_TRANSFORMATION', 'COLLATERAL_TRANSFER', 'REVERSAL'
                                )),
    source_event_id             UUID NOT NULL,
    account_id                  UUID NOT NULL REFERENCES master.financial_account(account_id),
    account_axis                VARCHAR(16) NOT NULL CHECK (account_axis IN ('OWNERSHIP', 'LOCATION')),
    instrument_id               UUID NOT NULL REFERENCES instrument.financial_instrument(instrument_id),
    quantity_delta              NUMERIC(28,10) NOT NULL CHECK (quantity_delta <> 0),
    effective_date              DATE NOT NULL, -- Trade date for ownership; Value/Actual settle date for location
    recorded_at                 TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 3. Dual-Basis Cost Lots (Parallel AASB Statutory & ITAA 1997 Tax Lots)
CREATE TABLE trading.cost_lot (
    lot_id                      UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    book_basis                  VARCHAR(16) NOT NULL CHECK (book_basis IN ('AASB', 'ITAA_TAX')),
    portfolio_account_id        UUID NOT NULL REFERENCES master.financial_account(account_id),
    instrument_id               UUID NOT NULL REFERENCES instrument.financial_instrument(instrument_id),
    opening_trade_id            UUID REFERENCES trading.trade(trade_id),
    acquisition_date            DATE NOT NULL,
    original_qty                NUMERIC(28,10) NOT NULL CHECK (original_qty > 0),
    remaining_qty               NUMERIC(28,10) NOT NULL CHECK (remaining_qty >= 0),
    cost_base_local             NUMERIC(28,10) NOT NULL,
    cost_base_functional        NUMERIC(28,10) NOT NULL,
    reduced_cost_base_tax       NUMERIC(28,10), -- ITAA 1997 CGT reduced cost base
    cgt_discount_eligible_date  DATE,           -- Acquisition date + 12 months
    lot_status                  VARCHAR(16) NOT NULL DEFAULT 'OPEN' CHECK (lot_status IN ('OPEN', 'CLOSED')),
    recorded_at                 TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 4. Lot Relief / Disposal Allocations (FIFO, Weighted Average, Specific ID)
CREATE TABLE trading.lot_allocation (
    allocation_id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    lot_id                      UUID NOT NULL REFERENCES trading.cost_lot(lot_id),
    closing_trade_id            UUID NOT NULL REFERENCES trading.trade(trade_id),
    relief_method               VARCHAR(24) NOT NULL CHECK (relief_method IN ('FIFO', 'WEIGHTED_AVERAGE', 'SPECIFIC_ID')),
    allocated_qty               NUMERIC(28,10) NOT NULL CHECK (allocated_qty > 0),
    allocated_cost_local        NUMERIC(28,10) NOT NULL,
    allocated_cost_functional   NUMERIC(28,10) NOT NULL,
    realized_gain_loss_func     NUMERIC(28,10) NOT NULL,
    effective_date              DATE NOT NULL,
    recorded_at                 TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 5. Exchange-Traded Derivatives Margin & Variation Margin Activity
CREATE TABLE trading.margin_account_activity (
    margin_activity_id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    margin_account_id           UUID NOT NULL REFERENCES master.financial_account(account_id),
    instrument_id               UUID REFERENCES instrument.financial_instrument(instrument_id),
    trade_id                    UUID REFERENCES trading.trade(trade_id),
    activity_type               VARCHAR(32) NOT NULL CHECK (activity_type IN (
                                    'INITIAL_MARGIN_DEPOSIT', 'INITIAL_MARGIN_RELEASE',
                                    'VARIATION_MARGIN_CALL', 'VARIATION_MARGIN_RECEIPT',
                                    'OPTION_PREMIUM_PAID', 'OPTION_PREMIUM_RECEIVED'
                                )),
    currency                    CHAR(3) NOT NULL,
    amount                      NUMERIC(28,10) NOT NULL,
    effective_date              DATE NOT NULL,
    recorded_at                 TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 6. Settlement Instructions (ISO 15022 MT54x / ISO 20022 sese & camt)
CREATE TABLE trading.settlement_instruction (
    settlement_id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    trade_id                    UUID NOT NULL REFERENCES trading.trade(trade_id),
    depot_account_id            UUID NOT NULL REFERENCES master.financial_account(account_id),
    nostro_account_id           UUID REFERENCES master.financial_account(account_id),
    message_standard            VARCHAR(16) NOT NULL CHECK (message_standard IN ('ISO_20022', 'ISO_15022')),
    message_ref                 VARCHAR(128) NOT NULL UNIQUE,
    instructed_qty              NUMERIC(28,10) NOT NULL CHECK (instructed_qty > 0),
    settled_qty                 NUMERIC(28,10) NOT NULL DEFAULT 0 CHECK (settled_qty >= 0),
    instructed_cash             NUMERIC(28,10) NOT NULL,
    settled_cash                NUMERIC(28,10) NOT NULL DEFAULT 0,
    settlement_ccy              CHAR(3) NOT NULL,
    expected_settle_date        DATE NOT NULL,
    actual_settle_date          DATE,
    settlement_status           VARCHAR(24) NOT NULL DEFAULT 'INSTRUCTED' CHECK (settlement_status IN (
                                    'INSTRUCTED', 'MATCHED', 'PARTIAL', 'SETTLED', 'FAILED', 'CANCELLED'
                                )),
    updated_at                  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 7. Automated Depot / Nostro Reconciliation Breaks
CREATE TABLE trading.reconciliation_break (
    break_id                    UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    recon_type                  VARCHAR(24) NOT NULL CHECK (recon_type IN ('DEPOT_POSITION', 'NOSTRO_CASH', 'MARGIN_CASH', 'GL_TRIAL_BALANCE')),
    as_of_date                  DATE NOT NULL,
    account_id                  UUID NOT NULL REFERENCES master.financial_account(account_id),
    instrument_id               UUID REFERENCES instrument.financial_instrument(instrument_id),
    currency                    CHAR(3),
    internal_balance            NUMERIC(28,10) NOT NULL,
    external_balance            NUMERIC(28,10) NOT NULL,
    variance                    NUMERIC(28,10) GENERATED ALWAYS AS (internal_balance - external_balance) STORED,
    break_status                VARCHAR(24) NOT NULL DEFAULT 'OPEN' CHECK (break_status IN ('OPEN', 'INVESTIGATING', 'RESOLVED', 'WAIVED')),
    assigned_to                 VARCHAR(128),
    created_at                  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    resolved_at                 TIMESTAMPTZ
);

-- High-value operational indexes
CREATE INDEX idx_trade_portfolio_dates ON trading.trade(portfolio_account_id, trade_date, value_date);
CREATE INDEX idx_pos_mov_batch ON trading.position_movement(movement_batch_id);
CREATE INDEX idx_pos_mov_lookup ON trading.position_movement(account_id, instrument_id, effective_date);
CREATE INDEX idx_cost_lot_open ON trading.cost_lot(book_basis, portfolio_account_id, instrument_id, lot_status);
CREATE INDEX idx_recon_break_open ON trading.reconciliation_break(recon_type, break_status, as_of_date);

-- Invariant INV-01 Helper View: Real-Time Quantity Conservation Check
CREATE OR REPLACE VIEW trading.vw_invariant_inv01_quantity_conservation AS
SELECT
    instrument_id,
    effective_date,
    SUM(CASE WHEN account_axis = 'OWNERSHIP' THEN quantity_delta ELSE 0 END) AS total_ownership_delta,
    SUM(CASE WHEN account_axis = 'LOCATION'  THEN quantity_delta ELSE 0 END) AS total_location_delta,
    SUM(CASE WHEN account_axis = 'OWNERSHIP' THEN quantity_delta ELSE -quantity_delta END) AS conservation_variance
FROM trading.position_movement
GROUP BY instrument_id, effective_date
HAVING SUM(CASE WHEN account_axis = 'OWNERSHIP' THEN quantity_delta ELSE -quantity_delta END) <> 0;
```

## 9. Phase 2 Accounting Event Rule Engine & Subramani Dual-Basis Journal Specification

The Phase 2 accounting engine decouples operational events from General Ledger postings via a **Declarative Accounting Event Rule Engine**. When any upstream subsystem publishes an immutable domain event (`trade.validated`, `settlement.confirmed`, `ca.entitlement-locked`, `valuation.snapshot-published`, `margin.variation-settled`), the rule engine evaluates active rules for **both** `AASB` (statutory) and `ITAA_TAX` (Australian tax) books simultaneously, generating balanced, append-only journal batches.

### 9.1 PostgreSQL OLTP DDL (`004_dual_basis_accounting_and_tax.sql`)

```sql
-- ============================================================================
-- Migration 004: Dual-Basis Chart of Accounts, Declarative Rule Engine,
--                Immutable Sub-Ledger Journals, EIR Schedules & Deferred Tax
-- Reference: Subramani (Vols. 1-2), Ramirez, AASB 9/13/121/128, ITAA 1997
-- ============================================================================

CREATE SCHEMA IF NOT EXISTS accounting;

-- 1. Dual-Basis Chart of Accounts
CREATE TABLE accounting.chart_of_accounts (
    gl_account_id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    gl_code                 VARCHAR(32) NOT NULL UNIQUE,
    gl_name                 VARCHAR(255) NOT NULL,
    account_category        VARCHAR(24) NOT NULL CHECK (account_category IN (
                                'ASSET', 'LIABILITY', 'EQUITY', 'OCI', 'INCOME', 'EXPENSE', 'MEMO_TAX'
                            )),
    normal_balance          VARCHAR(8) NOT NULL CHECK (normal_balance IN ('DEBIT', 'CREDIT')),
    aasb_statement_line     VARCHAR(128),
    itaa_tax_return_label   VARCHAR(128),
    is_control_account      BOOLEAN NOT NULL DEFAULT FALSE,
    is_active               BOOLEAN NOT NULL DEFAULT TRUE,
    created_at              TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 2. Portfolio-Level Statutory & Tax Elections (AASB 9 & ITAA 1997 Div 230 TOFA)
CREATE TABLE accounting.entity_book_policy (
    policy_id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    legal_entity_role_id    UUID NOT NULL REFERENCES master.party_role(party_role_id),
    portfolio_account_id    UUID NOT NULL REFERENCES master.financial_account(account_id),
    asset_class             VARCHAR(32) NOT NULL,
    aasb9_classification    VARCHAR(24) NOT NULL CHECK (aasb9_classification IN (
                                'AMORTISED_COST', 'FVOCI_DEBT', 'FVOCI_EQUITY', 'FVTPL', 'EQUITY_METHOD_AASB128'
                            )),
    tofa_election           VARCHAR(32) NOT NULL DEFAULT 'ACCRUALS_REALISATION' CHECK (tofa_election IN (
                                'NOT_APPLICABLE_CGT', 'ACCRUALS_REALISATION', 'FAIR_VALUE',
                                'FX_RETRANSLATION', 'HEDGING', 'FINANCIAL_REPORTS'
                            )),
    lot_relief_aasb         VARCHAR(24) NOT NULL DEFAULT 'WEIGHTED_AVERAGE' CHECK (lot_relief_aasb IN ('FIFO', 'WEIGHTED_AVERAGE', 'SPECIFIC_ID')),
    lot_relief_tax          VARCHAR(24) NOT NULL DEFAULT 'SPECIFIC_ID' CHECK (lot_relief_tax IN ('FIFO', 'WEIGHTED_AVERAGE', 'SPECIFIC_ID')),
    effective_from          DATE NOT NULL,
    effective_thru          DATE,
    CHECK (effective_thru IS NULL OR effective_thru >= effective_from)
);

-- 3. Declarative Accounting Rule Header
CREATE TABLE accounting.accounting_rule_set (
    rule_set_id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    rule_code               VARCHAR(64) NOT NULL UNIQUE,
    book_basis              VARCHAR(16) NOT NULL CHECK (book_basis IN ('AASB', 'ITAA_TAX')),
    event_type              VARCHAR(48) NOT NULL, -- e.g. 'TRADE_BUY', 'TRADE_SELL', 'COUPON_ACCRUAL', 'MTM_REVAL', 'VAR_MARGIN'
    asset_class             VARCHAR(32) NOT NULL,
    aasb9_classification    VARCHAR(24),          -- NULL = wildcard
    tofa_election           VARCHAR(32),          -- NULL = wildcard
    priority                INTEGER NOT NULL DEFAULT 100,
    effective_from          DATE NOT NULL,
    effective_thru          DATE,
    is_active               BOOLEAN NOT NULL DEFAULT TRUE
);

-- 4. Declarative Accounting Rule Posting Lines
CREATE TABLE accounting.accounting_rule_line (
    rule_line_id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    rule_set_id             UUID NOT NULL REFERENCES accounting.accounting_rule_set(rule_set_id),
    line_seq                SMALLINT NOT NULL,
    dr_cr                   VARCHAR(6) NOT NULL CHECK (dr_cr IN ('DEBIT', 'CREDIT')),
    gl_account_id           UUID NOT NULL REFERENCES accounting.chart_of_accounts(gl_account_id),
    amount_expression       VARCHAR(128) NOT NULL, -- e.g. 'clean_principal', 'purchased_accrued_interest', 'commission', 'realized_gain'
    condition_expression    VARCHAR(128),          -- e.g. 'realized_gain > 0', 'commission > 0'
    fx_rate_source          VARCHAR(32) NOT NULL DEFAULT 'SPOT_EOD' CHECK (fx_rate_source IN ('TRADE_RATE', 'SPOT_EOD', 'HISTORICAL_LOT', 'AVG_PERIOD')),
    UNIQUE (rule_set_id, line_seq)
);

-- 5. Append-Only Journal Batch Header
CREATE TABLE accounting.journal_batch (
    batch_id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    reverses_batch_id       UUID REFERENCES accounting.journal_batch(batch_id),
    legal_entity_role_id    UUID NOT NULL REFERENCES master.party_role(party_role_id),
    book_basis              VARCHAR(16) NOT NULL CHECK (book_basis IN ('AASB', 'ITAA_TAX')),
    source_event_type       VARCHAR(48) NOT NULL,
    source_event_id         UUID NOT NULL,
    rule_set_id             UUID REFERENCES accounting.accounting_rule_set(rule_set_id),
    effective_date          DATE NOT NULL,
    posting_date            DATE NOT NULL,
    functional_ccy          CHAR(3) NOT NULL,
    batch_status            VARCHAR(16) NOT NULL DEFAULT 'POSTED' CHECK (batch_status IN ('POSTED', 'REVERSED')),
    recorded_at             TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    created_by              VARCHAR(128) NOT NULL
);

-- 6. Append-Only Journal Lines
CREATE TABLE accounting.journal_line (
    journal_line_id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    batch_id                UUID NOT NULL REFERENCES accounting.journal_batch(batch_id),
    line_seq                SMALLINT NOT NULL,
    gl_account_id           UUID NOT NULL REFERENCES accounting.chart_of_accounts(gl_account_id),
    portfolio_account_id    UUID NOT NULL REFERENCES master.financial_account(account_id),
    instrument_id           UUID REFERENCES instrument.financial_instrument(instrument_id),
    trade_ccy               CHAR(3) NOT NULL,
    debit_local             NUMERIC(28,10) NOT NULL DEFAULT 0 CHECK (debit_local >= 0),
    credit_local            NUMERIC(28,10) NOT NULL DEFAULT 0 CHECK (credit_local >= 0),
    fx_rate                 NUMERIC(28,10) NOT NULL DEFAULT 1 CHECK (fx_rate > 0),
    debit_functional        NUMERIC(28,10) NOT NULL DEFAULT 0 CHECK (debit_functional >= 0),
    credit_functional       NUMERIC(28,10) NOT NULL DEFAULT 0 CHECK (credit_functional >= 0),
    narrative               VARCHAR(255),
    CHECK ((debit_local > 0 AND credit_local = 0) OR (credit_local > 0 AND debit_local = 0)),
    UNIQUE (batch_id, line_seq)
);

-- 7. Effective Interest Rate (EIR) Amortisation Schedule (Subramani Vol. 2 / AASB 9)
CREATE TABLE accounting.eir_amortisation_schedule (
    schedule_id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    lot_id                  UUID NOT NULL REFERENCES trading.cost_lot(lot_id),
    period_start_date       DATE NOT NULL,
    period_end_date         DATE NOT NULL,
    opening_carrying_amt    NUMERIC(28,10) NOT NULL,
    effective_interest_rate NUMERIC(18,10) NOT NULL,
    eir_interest_income     NUMERIC(28,10) NOT NULL,
    cash_coupon_amount      NUMERIC(28,10) NOT NULL,
    amortisation_amount     NUMERIC(28,10) NOT NULL, -- eir_interest_income - cash_coupon_amount
    closing_carrying_amt    NUMERIC(28,10) NOT NULL,
    ecl_stage               SMALLINT NOT NULL DEFAULT 1 CHECK (ecl_stage IN (1, 2, 3)),
    is_posted               BOOLEAN NOT NULL DEFAULT FALSE,
    UNIQUE (lot_id, period_end_date)
);

-- 8. Deferred Tax Workpaper (AASB Carrying Value vs. ITAA 1997 Tax Base)
CREATE TABLE accounting.deferred_tax_workpaper (
    workpaper_id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    as_of_date              DATE NOT NULL,
    legal_entity_role_id    UUID NOT NULL REFERENCES master.party_role(party_role_id),
    portfolio_account_id    UUID NOT NULL REFERENCES master.financial_account(account_id),
    instrument_id           UUID NOT NULL REFERENCES instrument.financial_instrument(instrument_id),
    aasb_carrying_value     NUMERIC(28,10) NOT NULL,
    itaa_tax_base           NUMERIC(28,10) NOT NULL,
    temporary_difference    NUMERIC(28,10) GENERATED ALWAYS AS (aasb_carrying_value - itaa_tax_base) STORED,
    corporate_tax_rate      NUMERIC(10,6) NOT NULL, -- e.g. 0.300000 for AU company, 0.150000 for complying super
    dta_amount              NUMERIC(28,10) NOT NULL DEFAULT 0,
    dtl_amount              NUMERIC(28,10) NOT NULL DEFAULT 0,
    recognition_channel     VARCHAR(8) NOT NULL CHECK (recognition_channel IN ('PNL', 'OCI')),
    created_at              TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (as_of_date, legal_entity_role_id, portfolio_account_id, instrument_id)
);

CREATE INDEX idx_journal_batch_lookup ON accounting.journal_batch(legal_entity_role_id, book_basis, effective_date);
CREATE INDEX idx_journal_line_gl ON accounting.journal_line(gl_account_id, portfolio_account_id, instrument_id);

-- Invariant INV-03 Helper View: Dual-Ledger Monetary Balance Check
CREATE OR REPLACE VIEW accounting.vw_invariant_inv03_ledger_balance AS
SELECT
    b.batch_id,
    b.legal_entity_role_id,
    b.book_basis,
    b.functional_ccy,
    SUM(l.debit_functional)  AS total_debit_func,
    SUM(l.credit_functional) AS total_credit_func,
    SUM(l.debit_functional - l.credit_functional) AS imbalance_func
FROM accounting.journal_batch b
JOIN accounting.journal_line l ON l.batch_id = b.batch_id
GROUP BY b.batch_id, b.legal_entity_role_id, b.book_basis, b.functional_ccy
HAVING SUM(l.debit_functional - l.credit_functional) <> 0;
```

### 9.2 Canonical Subramani Dual-Basis Journal Specification Matrix

The table below defines the core declarative rule templates for **Subramani Vol. 1 (Equities & Exchange-Traded Derivatives)**, **Subramani Vol. 2 (Fixed Income, Repos & Swaps)**, and **Ramirez (Hedge Accounting)**, alongside the parallel **ITAA 1997 Tax Book** divergences.

#### A. Equities & Exchange-Traded Derivatives (Subramani Vol. 1)

| Event Type | AASB Statutory Book (`book_basis = 'AASB'`) | ITAA 1997 Tax Book (`book_basis = 'ITAA_TAX'`) |
| ----- | ----- | ----- |
| **Equity Purchase (`FVTPL`)** | **Dr** Investment Asset – Equity (Clean Principal)<br>**Dr** Brokerage Expense (Commission)<br>**Cr** Unsettled Trade Payable (Gross Cash) | **Dr** Tax Cost Base – Equity (Principal + Commission)<br>**Cr** Unsettled Trade Payable (Gross Cash)<br>*(Commission capitalized into CGT cost base)* |
| **Equity Purchase (`FVOCI_EQUITY`)** | **Dr** Investment Asset – Equity (Principal + Commission)<br>**Cr** Unsettled Trade Payable (Gross Cash) | Same as above (Commission capitalized into CGT cost base) |
| **Trade Settlement** | **Dr** Unsettled Trade Payable<br>**Cr** Nostro / Custodian Cash | **Dr** Unsettled Trade Payable<br>**Cr** Nostro / Custodian Cash<br>*(If foreign ccy: recognize Div 775 `FRE 4` FX gain/loss between Trade Date & Settle Date)* |
| **Dividend Ex-Date Accrual** | **Dr** Dividend Receivable (Net Cash)<br>**Dr** Foreign Withholding Tax Expense (FWT)<br>**Cr** Dividend Income (Gross) | **Dr** Dividend Receivable (Net Cash)<br>**Dr** FITO / Franking Credit Memo Asset<br>**Cr** Assessable Dividend Income (Gross + Franking) *(subject to 45-day rule)* |
| **Equity Disposal (Gain)** | **Dr** Unsettled Trade Receivable (Net Proceeds)<br>**Cr** Investment Asset – Equity (Relieved Lot Cost)<br>**Cr** Realized Gain on Disposal (`PNL` or `OCI` if `FVOCI_EQUITY`) | **Dr** Unsettled Trade Receivable (Net Proceeds)<br>**Cr** Tax Cost Base – Equity (Relieved Tax Lot)<br>**Cr** Capital Gain – CGT *(flag 12-month discount eligibility)* |
| **Short Sale & Borrow Fee** | **Dr** Unsettled Short Proceeds Receivable<br>**Cr** Financial Liability – Short Equity (`FVTPL`)<br>*Accrual:* **Dr** Stock Borrow Fee Expense / **Cr** Borrow Fee Payable | **Dr** Cash / Receivable<br>**Cr** Short Sale Tax Liability<br>*Accrual:* **Dr** Deductible Borrow Fee / **Cr** Payable |
| **Futures Initial Margin** | **Dr** Margin Collateral Asset (Clearing Broker)<br>**Cr** Nostro Cash | **Dr** Margin Collateral Asset<br>**Cr** Nostro Cash *(non-taxable collateral transfer)* |
| **Futures Daily Variation Margin (Gain)** | **Dr** Margin Cash Account<br>**Cr** Realized / MTM Gain on Futures (`PNL`) | **TOFA Fair Value:** Matches AASB `PNL`<br>**Non-TOFA / Realisation:** **Dr** Margin Cash / **Cr** Deferred Tax Variation Margin Suspense *(recognized on close-out)* |
| **Option Premium Paid (Long Call/Put)** | **Dr** Derivative Asset – Option (`FVTPL`)<br>**Cr** Margin / Nostro Cash | **Dr** Tax Cost Base – Option<br>**Cr** Cash *(rolled into underlying CGT cost base upon physical exercise)* |

#### B. Fixed Income, Repos & IR Derivatives (Subramani Vol. 2 & Ramirez)

| Event Type | AASB Statutory Book (`book_basis = 'AASB'`) | ITAA 1997 Tax Book (`book_basis = 'ITAA_TAX'`) |
| ----- | ----- | ----- |
| **Bond Purchase (Between Coupons)** | **Dr** Bond Asset (Clean Principal + Cap. Fees if AC/FVOCI)<br>**Dr** Purchased Accrued Interest Receivable<br>**Cr** Unsettled Trade Payable (Dirty Cash) | **Dr** Tax Cost Base – Bond (Clean Principal + Fees)<br>**Dr** Purchased Accrued Interest (Tax)<br>**Cr** Unsettled Trade Payable |
| **Periodic Coupon Accrual & EIR Amortisation (Discount Bond)** | **Dr** Accrued Coupon Receivable (Cash Coupon)<br>**Dr** Bond Asset – Discount Accretion (EIR $-$ Coupon)<br>**Cr** Interest Income – EIR (`PNL`) | **TOFA Accruals:** Matches EIR compounding<br>**Non-TOFA:** Accrue cash coupon only; discount/premium recognized on maturity/disposal |
| **Coupon Receipt (First Coupon)** | **Dr** Nostro Cash (Full Coupon)<br>**Cr** Purchased Accrued Interest Receivable<br>**Cr** Accrued Coupon Receivable | **Dr** Nostro Cash<br>**Cr** Purchased Accrued Interest (Tax)<br>**Cr** Accrued Coupon Receivable |
| **Inflation-Linked Principal Uplift** | **Dr** Bond Asset – CPI Principal Indexation<br>**Cr** Interest Income – Inflation Uplift (`PNL`) | **TOFA Accruals:** Assessable uplift per period<br>**Traditional Security (s26BB):** Defer until realization if outside Div 230 |
| **Bond EOD MTM (`FVOCI_DEBT`)** | **Dr/Cr** Bond Asset – Fair Value Adjustment<br>**Cr/Dr** OCI – Debt Fair Value Reserve<br>*(FX on amortised cost routes to `PNL` per AASB 121; residual FV routes to `OCI`)* | **TOFA Accruals / CGT:** No MTM journal (creates temporary difference in `deferred_tax_workpaper`)<br>**TOFA Fair Value:** Matches `PNL` MTM |
| **AASB 9 ECL Provision (Stage 1/2/3)** | **Dr** Credit Impairment Expense (`PNL`)<br>**Cr** Allowance for ECL (Asset Contra or `OCI` for `FVOCI_DEBT`) | **Non-deductible** until actual bad debt write-off (creates DTA temporary difference) |
| **Repo (Cash Borrower / Secs Out)** | **Dr** Nostro Cash<br>**Cr** Repo Financing Liability<br>*(Securities remain on Balance Sheet; `position_movement` shifts Location to `REPO_OUT_COLLATERAL`)* | Treated as collateralized loan (no CGT disposal); repo interest deductible under Div 230 / s8-1 |
| **Interest Rate Swap (Net Accrual & MTM)** | *Accrual:* **Dr/Cr** Swap Interest Receivable/Payable / **Cr/Dr** Swap Interest Income/Expense<br>*MTM:* **Dr/Cr** Derivative Asset/Liability / **Cr/Dr** `PNL` *(or `OCI` Cash Flow Hedge Reserve for effective portion per Ramirez)* | **TOFA Hedging Election:** Aligns tax timing with hedged item<br>**TOFA Fair Value:** Matches `PNL` MTM |

### 9.3 Deterministic Rule Resolution & Posting Pipeline

1. **Event Ingestion & Policy Lookup:** Upon receiving an upstream event, the `accounting-tax` service loads the portfolio's active `entity_book_policy` as of `effective_date` to resolve `aasb9_classification`, `tofa_election`, and lot-relief methods.
2. **Dual-Book Rule Matching:** The engine queries `accounting_rule_set` independently for `book_basis = 'AASB'` and `book_basis = 'ITAA_TAX'`, selecting the highest-priority active rule matching `(event_type, asset_class, aasb9_classification, tofa_election)`.
3. **Expression Evaluation & FX Translation:** Each `accounting_rule_line` evaluates its `condition_expression` and `amount_expression` using fixed-point decimal arithmetic, translating local amounts to functional currency using the specified `fx_rate_source`.
4. **Atomic Commit & Invariant Gate:** Both `journal_batch` records (one `AASB`, one `ITAA_TAX`) commit in a single PostgreSQL transaction. A pre-commit assertion verifies `SUM(debit_functional) = SUM(credit_functional)` (`INV-03`); any imbalance aborts the transaction and routes the event to the accounting exception queue.
5. **Month-End Deferred Tax Proof (`INV-06`):** At period close, the Deferred Tax Engine compares `AASB` carrying balances against `ITAA_TAX` cost bases per `(legal_entity, portfolio, instrument)`, populates `accounting.deferred_tax_workpaper`, and posts the net DTA/DTL movement split between `PNL` and `OCI`.

## 10. Phase 3 Corporate Actions & Securities Event Engine DDL & State Machine Specification

Built on Simmons & Dalgleish (*Corporate Actions*), Phase 3 manages multi-source announcement cleansing, all five corporate action lifecycles, record-date entitlement determination (including cum/ex/special trading conditions), market claims vs. open-trade transformations, election cutoffs, cross-border withholding tax/reclaims, and the `INV-02` Collectible = Disbursable balancing control.

### 10.1 PostgreSQL OLTP DDL (`005_corporate_actions_engine.sql`)

```sql
-- ============================================================================
-- Migration 005: Corporate Actions Raw Ingestion, Golden Copy, Entitlements,
--                Market Claims, Trade Transformations, Elections & Tax
-- Reference: Simmons & Dalgleish (Corporate Actions) & ISO 20022 (seev)
-- ============================================================================

CREATE SCHEMA IF NOT EXISTS corporate_actions;

-- 1. Raw Multi-Source Announcements (ISO 20022 seev / SWIFT MT564 / Vendor Feeds)
CREATE TABLE corporate_actions.ca_event_raw (
    raw_event_id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    source_provider         VARCHAR(64) NOT NULL, -- e.g. 'CUSTODIAN_SEEV', 'BLOOMBERG', 'REFINITIV', 'ASX_CHESS'
    message_standard        VARCHAR(24) NOT NULL CHECK (message_standard IN ('ISO_20022_SEEV', 'SWIFT_MT564', 'VENDOR_JSON')),
    external_ca_ref         VARCHAR(128) NOT NULL,
    instrument_id           UUID REFERENCES instrument.financial_instrument(instrument_id),
    raw_payload             JSONB NOT NULL,
    received_at             TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    processing_status       VARCHAR(24) NOT NULL DEFAULT 'PENDING' CHECK (processing_status IN ('PENDING', 'SCRUBBED', 'REJECTED', 'DUPLICATE'))
);

-- 2. Golden-Copy Corporate Action Record (Versioned for Rework Detection)
CREATE TABLE corporate_actions.ca_event_golden (
    ca_event_id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    ca_reference_code       VARCHAR(64) NOT NULL,
    version_no              INTEGER NOT NULL DEFAULT 1,
    parent_ca_event_id      UUID REFERENCES corporate_actions.ca_event_golden(ca_event_id), -- Links multi-stage events
    instrument_id           UUID NOT NULL REFERENCES instrument.financial_instrument(instrument_id),
    event_code              VARCHAR(32) NOT NULL, -- ISO 20022 code: 'DVCA', 'DVOP', 'SPLF', 'RHTS', 'TEND', 'MRGR', 'REDM'
    event_impact            VARCHAR(24) NOT NULL CHECK (event_impact IN ('BENEFIT', 'REORGANIZATION', 'ISSUER_NOTICE')),
    lifecycle_type          VARCHAR(32) NOT NULL CHECK (lifecycle_type IN (
                                'MANDATORY', 'MANDATORY_WITH_OPTIONS', 'VOLUNTARY', 'MULTI_STAGE', 'ISSUER_NOTICE'
                            )),
    lifecycle_state         VARCHAR(32) NOT NULL DEFAULT 'ANNOUNCED' CHECK (lifecycle_state IN (
                                'ANNOUNCED', 'CLEANSED', 'EX_ACCRUED', 'ELECTION_OPEN',
                                'RECORD_LOCKED', 'POSTED', 'SETTLED', 'CANCELLED'
                            )),
    announcement_date       DATE NOT NULL,
    ex_date                 DATE,
    record_date             DATE,
    internal_cutoff_at      TIMESTAMPTZ,
    market_cutoff_at        TIMESTAMPTZ,
    payment_date            DATE,
    -- Entitlement math & rounding rules
    ratio_numerator         NUMERIC(28,10),
    ratio_denominator       NUMERIC(28,10),
    ratio_convention        VARCHAR(24) CHECK (ratio_convention IN ('ADDITIONAL_UNITS', 'NEW_TOTAL_HOLDING')),
    calc_order              VARCHAR(24) CHECK (calc_order IN ('DIV_MUL_ROUND', 'DIV_ROUND_MUL', 'MUL_DIV_ROUND')),
    fraction_disposition    VARCHAR(24) CHECK (fraction_disposition IN ('ROUND_UP', 'HALF_UP', 'HALF_DOWN', 'ROUND_DOWN', 'CASH_IN_LIEU')),
    gross_rate_per_unit     NUMERIC(28,10),
    payout_ccy              CHAR(3),
    resultant_instrument_id UUID REFERENCES instrument.financial_instrument(instrument_id),
    rework_scope            VARCHAR(32) CHECK (rework_scope IN ('NONE', 'COMMS_ONLY', 'ENTITLEMENT_RECALC', 'FULL_REVERSAL')),
    is_current_version      BOOLEAN NOT NULL DEFAULT TRUE,
    recorded_at             TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (ca_reference_code, version_no)
);

-- 3. Corporate Action Options (For Mandatory-with-Options & Voluntary Events)
CREATE TABLE corporate_actions.ca_event_option (
    option_id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    ca_event_id             UUID NOT NULL REFERENCES corporate_actions.ca_event_golden(ca_event_id),
    option_number           SMALLINT NOT NULL,
    option_type             VARCHAR(32) NOT NULL CHECK (option_type IN ('CASH', 'SECU', 'CASH_AND_SECU', 'LAPSE', 'NO_ACTION', 'EXERCISE')),
    is_default_option       BOOLEAN NOT NULL DEFAULT FALSE,
    cash_rate_per_unit      NUMERIC(28,10),
    sec_ratio_numerator     NUMERIC(28,10),
    sec_ratio_denominator   NUMERIC(28,10),
    subscription_price      NUMERIC(28,10),
    resultant_instrument_id UUID REFERENCES instrument.financial_instrument(instrument_id),
    UNIQUE (ca_event_id, option_number)
);

-- 4. Portfolio Standing Instructions & Client/PM Elections
CREATE TABLE corporate_actions.ca_election (
    election_id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    ca_event_id             UUID NOT NULL REFERENCES corporate_actions.ca_event_golden(ca_event_id),
    option_id               UUID NOT NULL REFERENCES corporate_actions.ca_event_option(option_id),
    portfolio_account_id    UUID NOT NULL REFERENCES master.financial_account(account_id),
    elected_qty             NUMERIC(28,10) NOT NULL CHECK (elected_qty >= 0),
    accepted_qty            NUMERIC(28,10), -- Populated after pro-rata scaling on oversubscribed offers
    is_standing_instruction BOOLEAN NOT NULL DEFAULT FALSE,
    election_status         VARCHAR(24) NOT NULL DEFAULT 'SUBMITTED' CHECK (election_status IN (
                                'SUBMITTED', 'APPROVED', 'SENT_TO_CUSTODIAN', 'ACCEPTED', 'PRO_RATED', 'REJECTED'
                            )),
    submitted_by            VARCHAR(128) NOT NULL,
    submitted_at            TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 5. Record-Date Entitlements (Ownership vs. Location & Fractions Balancing)
CREATE TABLE corporate_actions.ca_entitlement (
    entitlement_id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    ca_event_id             UUID NOT NULL REFERENCES corporate_actions.ca_event_golden(ca_event_id),
    account_id              UUID NOT NULL REFERENCES master.financial_account(account_id),
    account_axis            VARCHAR(16) NOT NULL CHECK (account_axis IN ('OWNERSHIP', 'LOCATION')),
    option_id               UUID REFERENCES corporate_actions.ca_event_option(option_id),
    entitled_qty            NUMERIC(28,10) NOT NULL,
    gross_cash_amount       NUMERIC(28,10) NOT NULL DEFAULT 0,
    resultant_sec_qty       NUMERIC(28,10) NOT NULL DEFAULT 0,
    fraction_residual_qty   NUMERIC(28,10) NOT NULL DEFAULT 0,
    cash_in_lieu_amount     NUMERIC(28,10) NOT NULL DEFAULT 0,
    posting_stage           VARCHAR(24) NOT NULL DEFAULT 'EX_ACCRUED' CHECK (posting_stage IN ('EX_ACCRUED', 'RECORD_LOCKED', 'SETTLED')),
    recorded_at             TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (ca_event_id, account_id, option_id)
);

-- 6. Market Claims (Unsettled Trades on BENEFIT Events)
CREATE TABLE corporate_actions.ca_claim (
    claim_id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    ca_event_id             UUID NOT NULL REFERENCES corporate_actions.ca_event_golden(ca_event_id),
    trade_id                UUID NOT NULL REFERENCES trading.trade(trade_id),
    counterparty_role_id    UUID NOT NULL REFERENCES master.party_role(party_role_id),
    claim_direction         VARCHAR(16) NOT NULL CHECK (claim_direction IN ('CLAIM_FOR', 'CLAIM_AGAINST')),
    claimed_qty             NUMERIC(28,10) NOT NULL CHECK (claimed_qty > 0),
    claim_cash_amount       NUMERIC(28,10) NOT NULL DEFAULT 0,
    claim_sec_qty           NUMERIC(28,10) NOT NULL DEFAULT 0,
    claim_status            VARCHAR(24) NOT NULL DEFAULT 'OPEN' CHECK (claim_status IN ('OPEN', 'ISSUED', 'AGREED', 'SETTLED', 'CANCELLED')),
    created_at              TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 7. Open-Trade Transformations (Unsettled Trades on REORGANIZATION Events)
CREATE TABLE corporate_actions.ca_trade_transformation (
    transformation_id       UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    ca_event_id             UUID NOT NULL REFERENCES corporate_actions.ca_event_golden(ca_event_id),
    original_trade_id       UUID NOT NULL REFERENCES trading.trade(trade_id),
    transformed_trade_id    UUID NOT NULL REFERENCES trading.trade(trade_id),
    transformation_date     DATE NOT NULL,
    notes                   VARCHAR(255),
    recorded_at             TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (ca_event_id, original_trade_id)
);

-- 8. Cross-Border Withholding Tax, Franking Credits & Tax Reclaims
CREATE TABLE corporate_actions.ca_tax_entitlement (
    tax_entitlement_id      UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    entitlement_id          UUID NOT NULL REFERENCES corporate_actions.ca_entitlement(entitlement_id),
    source_country          CHAR(2) NOT NULL,
    statutory_fwt_rate      NUMERIC(10,6) NOT NULL,
    treaty_fwt_rate         NUMERIC(10,6) NOT NULL,
    gross_income_amount     NUMERIC(28,10) NOT NULL,
    fwt_withheld_amount     NUMERIC(28,10) NOT NULL DEFAULT 0,
    domestic_tax_amount     NUMERIC(28,10) NOT NULL DEFAULT 0,
    franking_credit_amount  NUMERIC(28,10) NOT NULL DEFAULT 0,
    fito_eligible_amount    NUMERIC(28,10) NOT NULL DEFAULT 0,
    tax_reclaim_receivable  NUMERIC(28,10) NOT NULL DEFAULT 0, -- (statutory - treaty) if held in non-treaty depot
    net_cash_amount         NUMERIC(28,10) NOT NULL,
    reclaim_status          VARCHAR(24) NOT NULL DEFAULT 'NOT_APPLICABLE' CHECK (reclaim_status IN (
                                'NOT_APPLICABLE', 'ELIGIBLE', 'FILED', 'RECEIVED', 'WRITTEN_OFF'
                            ))
);

CREATE INDEX idx_ca_golden_dates ON corporate_actions.ca_event_golden(instrument_id, ex_date, record_date, is_current_version);
CREATE INDEX idx_ca_entitlement_event ON corporate_actions.ca_entitlement(ca_event_id, account_axis);
CREATE INDEX idx_ca_claim_event ON corporate_actions.ca_claim(ca_event_id, claim_status);

-- Invariant INV-02 Helper View: Collectible = Disbursable Corporate Action Balance
CREATE OR REPLACE VIEW corporate_actions.vw_invariant_inv02_ca_balance AS
WITH owner_totals AS (
    SELECT ca_event_id, SUM(entitled_qty) AS total_owner_qty
    FROM corporate_actions.ca_entitlement
    WHERE account_axis = 'OWNERSHIP'
    GROUP BY ca_event_id
),
location_totals AS (
    SELECT ca_event_id, SUM(entitled_qty) AS total_location_qty
    FROM corporate_actions.ca_entitlement
    WHERE account_axis = 'LOCATION'
    GROUP BY ca_event_id
),
claim_totals AS (
    SELECT
        ca_event_id,
        SUM(CASE WHEN claim_direction = 'CLAIM_FOR' THEN claimed_qty ELSE -claimed_qty END) AS net_claim_qty
    FROM corporate_actions.ca_claim
    WHERE claim_status <> 'CANCELLED'
    GROUP BY ca_event_id
)
SELECT
    g.ca_event_id,
    g.ca_reference_code,
    COALESCE(o.total_owner_qty, 0) AS disbursable_owner_qty,
    COALESCE(l.total_location_qty, 0) + COALESCE(c.net_claim_qty, 0) AS collectible_location_plus_claims_qty,
    COALESCE(o.total_owner_qty, 0) - (COALESCE(l.total_location_qty, 0) + COALESCE(c.net_claim_qty, 0)) AS balance_variance
FROM corporate_actions.ca_event_golden g
LEFT JOIN owner_totals o ON o.ca_event_id = g.ca_event_id
LEFT JOIN location_totals l ON l.ca_event_id = g.ca_event_id
LEFT JOIN claim_totals c ON c.ca_event_id = g.ca_event_id
WHERE g.is_current_version = TRUE
  AND COALESCE(o.total_owner_qty, 0) <> (COALESCE(l.total_location_qty, 0) + COALESCE(c.net_claim_qty, 0));
```

### 10.2 Five-Lifecycle State Machine & 3-Stage Accounting Integration

```text
  [ANNOUNCED] --(Multi-source scrub)--> [CLEANSED]
       |                                     |
       |                  (If Ex-Date hit)   v
       |                                [EX_ACCRUED]  --(Stage 1: Pending CA Receivable -> Dirty NAV)
       |                                     |
       |             (If Voluntary/Options)  v
       |                              [ELECTION_OPEN] --(Internal cutoff < Market cutoff; Standing Inst.)
       |                                     |
       |               (Record Date + INV-02)v
       |                              [RECORD_LOCKED] --(Stage 2: Lock Entitlements, Claims/Transforms, Tax)
       |                                     |
       |              (Pay/Effective Date)   v
       |                                 [POSTED]     --(Stage 3: Clear Receivable, Post Cash/Secs/Lots)
       |                                     |
       +---(Cancellation/Rework)--->    [SETTLED]     --(Reconciled against Custodian camt/sese)
```

* **Rework Automation:** Whenever a new `ca_event_golden` version ($n > 1$) is published, the engine compares `(ex_date, record_date, ratio_numerator, ratio_denominator, gross_rate_per_unit)` against version $n-1$. Changes to economic terms automatically set `rework_scope = 'ENTITLEMENT_RECALC'`, reverse prior `EX_ACCRUED` or `RECORD_LOCKED` journal batches via `reverses_batch_id`, and re-run entitlement calculation and `INV-02` verification.