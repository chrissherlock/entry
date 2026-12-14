# Entry.Treasury (`entry.treasury`) — Unified Implementation & Architecture Plan

<!-- lifecycle-metadata -->
> **Status:** `Implemented`
> **Owner:** entry.treasury
> **Updated:** 2026-12-14
> **Roadmap Stage:** Wave 2 / Layer 2 (Treasury & Bank Feeds — Implemented in `apps/treasury/*`)
> **Linked Issues:** #68, #69

> **Architectural Scope & Disclaimer:** This specification defines **`entry.treasury`** (`Entry.Treasury` / `ERP.Treasury`), the unified cash, liquidity, bank-account, payments, and short-term forecasting module for **Entry.ERP**. It synthesizes corporate treasury operations, cash concentration, and control frameworks (Rajendra, *The Handbook of Global Corporate Treasury*; Moir, *Managing Corporate Liquidity*; AFP, *Essentials of Treasury Management*, 4th ed.) with dual-profile **`BUSINESS`** and **`PERSONAL`** workflows, Australian 100% mortgage offset account integration, value-dated cleared-balance tracking, Role-Based Access Control (RBAC) with Front/Middle/Back Segregation of Duties (and compensating sole-trader controls), and seamless onboarding from the **Discovery & Baseline Calibration Wizard**.
>
> **Financial Authority Boundary:** `entry.treasury` owns bank account masters, bank-feed/statement ingestion (CSV, OFX, MT940, ISO 20022 `camt.053`), value-dated balances (Ledger vs. Cleared/Available vs. Float), payment/transfer execution queues, sweeps/pooling/netting rules, multi-horizon cash-flow forecasts, short-term deposit/money-market instruments, bank fee analysis, and counterparty limits. **`Entry.Books` (`erp.books`)** remains the sole authoritative General Ledger—owning accounts, Configurable Posting Rules Engine (`books-api 1.2`), double-entry journal postings, period locks, control-account enforcement (`owner_module_key = 'entry.treasury'`), and financial statements. **`entry.loan`** owns debt contracts, amortization, and interest audits, consuming `entry.treasury` daily cleared offset balances and bank-feed interest charges.

---

## 1. Architectural Principles & Module Boundaries

* **Separation of Concerns:**
  * **`entry.treasury` owns:** Bank & cash account masters, institution/mandate records, statement & bank-feed ingestion, value-date vs. posted-date balance engines, float tracking, bank-to-book reconciliation, payment/collection batches, cash concentration (sweeps, ZBA, notional/physical pooling), multilateral netting cycles, short-term and medium-term cash forecasting with variance analysis, short-term deposit/investment tracking, counterparty exposure limits, and bank fee/account analysis audits.
  * **`entry.loan` owns:** Debt facilities, tranches, daily loan interest accruals, amortization schedules, covenants, collateral, and statement interest audits. `entry.treasury` supplies daily end-of-day cleared balances for linked 100% offset accounts and imported bank-charged interest transactions.
  * **`entry.lease` owns:** Operating/finance leases, ROU assets, residual guarantees, and novated packaging. `entry.treasury` executes and reconciles lease cash outflows and forecasts upcoming lease commitments.
  * **`Entry.Books` (`erp.books`) owns:** General ledger accounts, Posting Rules Engine mappings, immutable double-entry postings, fiscal period locks, and financial statements.
* **Event-Driven Financial Integration:**
  * Every financially significant cash event in `entry.treasury` writes to `treasury_events_outbox` and dispatches structured payloads to `POST /api/v1/ledger-events` with mandatory `Idempotency-Key` and `X-Request-Id` headers (`moduleKey: 'entry.treasury'`).
  * `entry.treasury` never mutates GL balances directly, and the UI only marks a bank transaction or sweep as ledger-synced once `books_ack_status === 'POSTED'` and a valid `journalEntryId` is returned.
* **Dual-Profile UX (`BUSINESS` vs. `PERSONAL`):**
  * Backed by a single relational schema and deterministic integer-cent math engine, adapting terminology and visible tools by book profile (`BUSINESS` exposes multi-bank structures, ZBA/pooling, netting, Receipts & Payments + Sources & Uses forecasting, counterparty limits, bank fee analysis, and Front/Middle/Back SoD; `PERSONAL` highlights everyday transaction/savings accounts, 100% mortgage offset accounts, emergency buffers/sinking funds, household cash runway, upcoming direct debits, and bank fee/interest checks).

---

## 2. Account Structure, Value Dating & Balance Engine

Drawing on Rajendra (Ch. 5, 8) and AFP (Ch. 7):

### 2.1 Bank & Cash Account Taxonomy (`treasury_accounts`)

| Account Type | Profile Focus | Core Mechanics & Domain Rules |
| :--- | :--- | :--- |
| **`OPERATING_TRANSACTION`** | Business & Personal | Everyday working account for receipts, supplier/bill payments, cards, and direct debits. |
| **`OFFSET_MORTGAGE`** | Personal | 100% (or partial) offset transaction account linked to an `entry.loan` mortgage tranche; publishes daily `CLEARED_EOD` balances to `entry.loan` for net interest-bearing principal calculations. |
| **`SAVINGS_CALL`** | Business & Personal | On-call interest-bearing cash reserve or household sinking-fund / emergency-buffer account. |
| **`TERM_DEPOSIT` / `MONEY_MARKET`** | Business & Personal | Fixed-term bank deposit, Certificate of Deposit (CD), commercial paper, or government treasury bill with maturity date, liquidity tier, and counterparty cap tracking. |
| **`PAYROLL_DEDICATED`** | Business | Segregated payroll disbursement account supporting summary-debit confidentiality and local clearing cutoffs. |
| **`ESCROW_TRUST` / `DIVIDEND`** | Business | Restricted or statutory funds requiring strict exception alerts on any unscheduled debit (mitigating dormant-account insider fraud). |
| **`CONCENTRATION_HEADER`** | Business | Master/header account receiving automated end-of-day sweeps (ZBA) or acting as the hub for notional/physical cash pooling. |
| **`PETTY_CASH` / `PHYSICAL_CASH`** | Business & Personal | On-hand currency notes/coins tracked for retail tills or household cash wallets with manual count reconciliations. |

### 2.2 Three-Tier Balance Model & Value Dating

To prevent false liquidity signals and align with bank interest calculations (Moir Ch. 2, 4; AFP Ch. 7):

1. **Ledger Balance (`ledger_balance_cents`):** The accounting/cash-book balance including all posted transactions, pending cheques, and uncleared items.
2. **Cleared / Available Balance (`cleared_balance_cents`):** Funds that have completed clearing and are available for spending, overnight sweeps, or interest calculation as of `value_date`.
3. **Float (`float_cents`):** The timing gap between ledger and cleared balances ($\text{Ledger Balance} - \text{Cleared Balance}$), broken down into **collection float** (deposits awaiting clearance) and **disbursement float** (issued payments not yet presented).
4. **Value-Date Priority:** Every ingested bank transaction stores both `posted_date` and `value_date`. Forward-valued deposits and back-valued debits are evaluated on `value_date` so daily interest, offset reductions, and overnight liquidity reflect true bank value.

---

## 3. End-to-End Functional Modules & Built-In Tools

### 3.1 Shared Tools for Both Business & Personal Users

1. **Multi-Account Cash Position & Liquidity Dashboard:**
   * Displays real-time and end-of-day **Ledger**, **Cleared/Available**, and **Float** balances across all accounts and currencies, showing total liquid cash, restricted cash (escrow/trust), and undrawn short-term credit headroom (pulled read-only from `entry.loan`).
2. **Bank Feed, Statement Importer & Reconciliation Engine:**
   * Ingests statements via CSV, OFX/QFX, SWIFT `MT940`, or ISO 20022 `camt.053` / Open Banking (CDR in Australia).
   * Matches bank statement lines against expected `Entry.Books` / `entry.loan` / `entry.lease` cash movements, flagging unmatched items, duplicate debits, value-date lags, and stale unpresented items.
3. **Short-Term Cash Flow Forecaster (Receipts & Payments Method):**
   * Projects daily (next 3–14 days) and weekly (next 3–13 weeks) cash inflows and outflows on a **cleared-funds** basis—pulling scheduled loan/lease repayments, recurring bills/payroll, and expected AR/AP settlements to highlight upcoming shortfalls or surplus cash.
4. **Forecast Variance & Accuracy Tracker (Moir Ch. 3):**
   * Compares historical forecasts against actual cleared cash outcomes to detect systematic optimism/pessimism bias, timing slippage, and seasonal/intra-month trough patterns.
5. **Bank Fee & Interest Audit Checker:**
   * Verifies monthly account maintenance fees, transaction charges, and savings/deposit interest credits against configured account terms, flagging unexpected charges or unapplied rate changes.
6. **Linked Reversal & Adjustment Tool:**
   * Displays posted `Entry.Books` journal references for every reconciled bank transaction, transfer, or sweep, and executes one-click linked reversals (`TREASURY_TXN_REVERSED` / `journal.reverse`) while respecting fiscal period locks.

### 3.2 Business-Specific Tools (`BUSINESS` Profile)

Drawing on Rajendra (Ch. 4–10, 15, 29), Moir (Ch. 2–7, 10), and AFP (Ch. 7):

1. **Medium/Long-Term Forecaster (Sources & Uses Method):**
   * Bridges budgeted profit, non-cash adjustments (depreciation/provisions), working-capital deltas (stock, debtors, creditors, tax), and capital/financing flows across monthly and annual horizons—ensuring cash forecasts stay mathematically consistent with `Entry.Books` financial statements and flag intra-month peak borrowing requirements.
2. **Cash Concentration, Sweeps & Pooling Manager (`treasury_pools`):**
   * Models **Zero-Balance Accounts (ZBA)** / automated end-of-day sweeps into a concentration header account and **Notional Cash Pooling** across group accounts, including internal interest apportionment across participating entities.
3. **Multilateral / Intercompany Netting Engine (`treasury_netting_cycles`):**
   * Runs periodic netting cycles (Preliminary Input $\rightarrow$ Indicative Run $\rightarrow$ Review & Lock $\rightarrow$ Final Run & FX Execution $\rightarrow$ Settlement & Reconciliation) across group entities to minimize payment counts and FX bid/offer spreads, while enforcing regulatory exclusions (e.g., payroll, statutory taxes, or gross-settlement jurisdictions).
4. **Payment Execution & Dual-Control Queue (`treasury_payments`):**
   * Manages push payments (RTGS/wire, batch ACH/BACS/NPP) and pull collections (direct debits, lockbox/cheque clearing), tracking bank cutoff times, beneficiary whitelists, daylight overdraft limits, and dual-approval workflows before release.
5. **Short-Term Investments, Counterparty Limits & Maturity Gap Monitor:**
   * Enforces the **Liquidity $\rightarrow$ Safety $\rightarrow$ Profitability** hierarchy (Moir Ch. 1, 6) with per-institution exposure caps, maximum tenor limits, credit-rating minimums, and yield-basis normalization (360 vs. 365 days, Money-Market Yield vs. Bond Equivalent Yield).
   * Provides a **Maturity Gap & Rate-Sensitivity Analyzer** comparing repricing assets (deposits) against repricing liabilities (pulled from `entry.loan`) across time buckets to measure net interest exposure.
6. **Bank Account Governance, Mandates & Analysis Statement Auditor:**
   * Tracks account resolutions, authorized signatories, KYC/beneficial ownership documentation, and US/global **Account Analysis Statements** (verifying average collected balance, reserve requirements, Earnings Credit Rate / ECR, and fee vs. balance compensation trade-offs).

### 3.3 Personal-Specific Tools (`PERSONAL` Profile)

1. **100% Mortgage Offset & Cash Buffer Optimizer:**
   * Tracks linked offset account balances alongside `entry.loan` mortgage tranches, showing how much daily cleared cash is actively reducing mortgage interest vs. sitting idle in low-interest transaction accounts.
2. **Sinking Funds & Emergency Buffer Tracker:**
   * Allocates virtual sub-buckets (e.g., *Emergency Fund*, *Rates & Insurance*, *Holiday*, *Car Replacement*) inside one or more real bank/offset accounts without needing to open dozens of physical bank accounts.
3. **Household Cash Runway & Upcoming Bills Calendar:**
   * Combines pay-cycle inflows with upcoming mortgage/loan repayments, lease/novated deductions, credit card due dates, and recurring direct debits to show exact **safe-to-spend** cash before the next payday.

---

## 4. Roles, Permissions & Segregation of Duties (RBAC)

`entry.treasury` implements the **Front / Middle / Back Office** control separation (Rajendra Ch. 4; Moir Ch. 10) adapted to Entry.ERP's three governance modes:

| Role / Mode | Office Alignment | Primary Scope & Controls |
| :--- | :--- | :--- |
| **`TREASURY_ADMIN` / `TREASURER`** | Governance | Configures bank accounts, mandates, counterparty/tenor limits, pooling/netting rules, and `Entry.Books` account mappings. |
| **`TREASURY_DEALER` / `OPERATOR`** | Front Office | Initiates payments, internal transfers, sweeps, short-term deposits, and cash forecasts within approved dealing limits. Cannot confirm own deals or post GL reconciliations. |
| **`TREASURY_CONTROLLER` / `APPROVER`** | Middle Office | Independent oversight: monitors counterparty/overdraft limits, reviews forecast variances, approves high-value payments/transfers (dual control), and audits front-to-back reconciliations. |
| **`TREASURY_SETTLEMENT` / `BACK_OFFICE`** | Back Office | Ingests bank statements, performs bank-to-book reconciliations, verifies third-party deal confirmations, and dispatches `Entry.Books` outbox events and reversals. |
| **`TREASURY_AUDITOR`** | Audit | Strictly read-only across all accounts, statements, payment logs, mandates, counterparty limits, and outbox events. |
| **`SOLE_TRADER_OPERATOR`** | Sole Trader | End-to-end operation in `SOLE_TRADER` books with `self_attested = 1` logging, soft warnings above payment thresholds, monthly bank-reconciliation tie-out checklists, and immutable linked reversals. |
| **`BOOK_OWNER` (`PERSONAL_BOOK`)** | Personal | Full self-service for personal bank/offset accounts, sinking funds, cash runway, and bank-feed reconciliation with plain-English labels. |

---

## 5. Core Data Model (Relational Blueprint, Integer Cents)

All monetary amounts are stored as **integer cents** (`*_cents`), daily deposit interest accruals in **micro-cents** (`*_microcents`, where $1\text{ cent} = 10{,}000\text{ micro-cents}$), and rates/yields in **basis points** (`*_bps`).

| Table | Key Columns & Purpose |
| :--- | :--- |
| `treasury_institutions` | `id`, `book_id`, `name`, `bic_swift`, `bsb_routing`, `country_code`, `credit_rating`, `counterparty_limit_cents`, `max_tenor_days`, `relationship_role`, `status`. |
| `treasury_accounts` | `id`, `book_id`, `institution_id`, `account_number_masked`, `name`, `profile_type` (`BUSINESS` \| `PERSONAL`), `account_type` (`OPERATING_TRANSACTION`, `OFFSET_MORTGAGE`, `SAVINGS_CALL`, `TERM_DEPOSIT`, `PAYROLL_DEDICATED`, `ESCROW_TRUST`, `CONCENTRATION_HEADER`, `PETTY_CASH`), `currency`, `domicile_country`, `control_mode` (`CENTRAL` \| `LOCAL`), `gl_account_id`, `ledger_balance_cents`, `cleared_balance_cents`, `float_cents`, `overdraft_limit_cents`, `cutoff_time_local`, `status`. |
| `treasury_transactions` | `id`, `account_id`, `external_ref`, `txn_type` (`RECEIPT`, `PAYMENT`, `TRANSFER_IN`, `TRANSFER_OUT`, `SWEEP`, `FEE`, `INTEREST_CREDIT`, `INTEREST_DEBIT`, `FX_SETTLEMENT`), `amount_cents`, `posted_date`, `value_date`, `clearing_status` (`PENDING`, `CLEARED`, `RETURNED`), `counterparty_name`, `description`, `reconciliation_status` (`UNMATCHED`, `MATCHED`, `POSTED`, `REVERSED`), `journal_entry_id`, `reversal_journal_entry_id`. |
| `treasury_daily_balances` | `id`, `account_id`, `balance_date`, `opening_cleared_cents`, `closing_ledger_cents`, `closing_cleared_cents`, `closing_float_cents`, `interest_earned_microcents`. *(Authoritative daily feed consumed by `entry.loan` for 100% offset accounts.)* |
| `treasury_virtual_buckets` | `id`, `account_id`, `name` (e.g., *"Emergency Fund"*, *"Rates & Insurance"*), `target_cents`, `allocated_cents`, `target_date`, `status`. *(Supports `PERSONAL` sinking funds and `BUSINESS` ring-fenced reserves.)* |
| `treasury_payments` | `id`, `book_id`, `source_account_id`, `beneficiary_name`, `beneficiary_account_ref`, `rail` (`NPP`, `RTGS`, `ACH_BACS`, `SWIFT`, `DIRECT_DEBIT`, `CHEQUE`), `amount_cents`, `currency`, `requested_value_date`, `status` (`DRAFT`, `PENDING_APPROVAL`, `APPROVED`, `RELEASED`, `SETTLED`, `REJECTED`, `CANCELLED`), `initiated_by`, `approved_by`. |
| `treasury_pools` | `id`, `book_id`, `pool_name`, `pool_type` (`ZBA_SWEEP`, `PHYSICAL_POOL`, `NOTIONAL_POOL`), `header_account_id`, `sweep_threshold_cents`, `interest_apportionment_rule`, `status`. |
| `treasury_netting_cycles` | `id`, `book_id`, `cycle_code`, `settlement_date`, `base_currency`, `status` (`INPUT`, `INDICATIVE`, `LOCKED`, `FX_EXECUTED`, `SETTLED`), `gross_volume_cents`, `net_settlement_cents`. |
| `treasury_forecasts` | `id`, `book_id`, `method` (`RECEIPTS_PAYMENTS` \| `SOURCES_USES`), `horizon_type` (`DAILY`, `WEEKLY`, `MONTHLY`, `ANNUAL`), `period_start`, `period_end`, `currency`, `opening_cleared_cents`, `forecast_inflows_cents`, `forecast_outflows_cents`, `forecast_closing_cents`, `actual_closing_cents`, `variance_cents`. |
| `treasury_instruments` | `id`, `book_id`, `institution_id`, `instrument_type` (`TERM_DEPOSIT`, `CD`, `COMMERCIAL_PAPER`, `T_BILL`), `principal_cents`, `currency`, `yield_bps`, `day_count` (`ACT_365`, `ACT_360`), `trade_date`, `maturity_date`, `liquidity_tier`, `status`. |
| `treasury_events_outbox` | `id`, `idempotency_key`, `request_id`, `event_type`, `aggregate_id`, `effective_date`, `payload_json`, `dispatched_at`, `journal_entry_id`, `books_ack_status`, `error_message`. |

---

## 6. Integration Contract (`Entry.Books` & `entry.loan`)

### 6.1 Outbox Events to `Entry.Books` (`POST /api/v1/ledger-events`)

| Event Type | Trigger in `entry.treasury` | Accounting Responsibility in `Entry.Books` |
| :--- | :--- | :--- |
| **`TREASURY_OPENING_RECORDED`** | Bank/cash account onboarded (`As-Of Date`) | Post opening cash/bank balance against Opening Balance Equity. |
| **`TREASURY_TRANSFER_SETTLED`** | Internal transfer, ZBA sweep, or pooling move | Debit Destination Bank Account, credit Source Bank Account (or Intercompany Clearing if cross-entity). |
| **`TREASURY_BANK_FEE_POSTED`** | Bank service fee or account analysis charge | Debit Bank Fees Expense, credit Bank Account. |
| **`TREASURY_INTEREST_EARNED`** | Savings, call, or term deposit interest credited | Debit Bank Account (or Accrued Interest Receivable), credit Interest Income. |
| **`TREASURY_DEPOSIT_PLACED`** | Term deposit / CD / money-market purchase | Debit Short-Term Investments, credit Bank Account. |
| **`TREASURY_DEPOSIT_MATURED`** | Short-term instrument redeemed at maturity | Debit Bank Account, credit Short-Term Investments & Interest Income. |
| **`TREASURY_TXN_REVERSED`** | User triggers linked **Reverse Posting** | Emit linked `journal.reverse` in `Entry.Books` and restore transaction reconciliation state. |

### 6.2 Read-Only / Event Interface with `entry.loan`

* **Offset Balance Feed:** `entry.treasury` exposes daily `closing_cleared_cents` from `treasury_daily_balances` for any account linked in `loan_offset_links`.
* **Bank Interest Audit Feed:** Reconciled `INTEREST_DEBIT` transactions on loan-linked accounts are surfaced to `entry.loan` (`loan_statement_audits`) so users can verify bank-charged interest against independent daily micro-cent accruals.
* **Liquidity & Headroom Roll-Up:** `entry.treasury` reads undrawn revolving/overdraft limits and scheduled repayment outflows from `entry.loan` (and `entry.lease`) to populate short-term cash forecasts and available liquidity dashboards.

---

## 7. Phased Implementation Roadmap

### Phase 1: Account Master, Value-Dated Balances, Bank Feeds & `Entry.Books` Sync (Waves 1–2)
* Implement core schema (`treasury_institutions`, `treasury_accounts`, `treasury_transactions`, `treasury_daily_balances`, `treasury_events_outbox`) and RBAC/SoD middleware.
* Build CSV/OFX/MT940/`camt.053` statement ingestion, value-date vs. posted-date balance calculation (`ledger_balance_cents`, `cleared_balance_cents`, `float_cents`), bank-to-book reconciliation, and one-click linked reversals (`TREASURY_TXN_REVERSED`).
* Wire `treasury_daily_balances` into `entry.loan` for 100% offset accounts and bank interest statement audits.

### Phase 2: Cash Forecasting, Variance Tracking & Personal Cash Tools (Wave 3)
* Implement `treasury_forecasts` (Receipts & Payments daily/weekly engine) with automated ingestion of scheduled `entry.loan` and `entry.lease` cash flows and historical forecast-vs-actual variance tracking.
* Ship `treasury_virtual_buckets` (**Sinking Funds & Emergency Buffers**), **Household Cash Runway & Upcoming Bills Calendar**, and **100% Offset Optimizer** in `PERSONAL` mode.

### Phase 3: Concentration, Netting, Short-Term Investments & Governance (Wave 4)
* Implement `treasury_pools` (ZBA sweeps, physical/notional pooling, interest apportionment), `treasury_netting_cycles`, `treasury_payments` (dual-control approval queue), and `treasury_instruments` (short-term deposits, counterparty limits, and maturity-gap analysis).
* Add **Sources & Uses** medium/long-term forecasting, **Bank Fee / Account Analysis Statement Auditor**, and **Discovery & Baseline Calibration Wizard** integration (`VERIFIED` / `ESTIMATED` / `NEEDS_RESEARCH` cash anchors).

---

## 8. Verification & Acceptance Criteria

* **Value-Date & Cleared-Balance Precision:** Unit tests verify forward-valued deposits and back-valued debits compute exact `ledger_balance_cents`, `cleared_balance_cents`, and `float_cents`, and publish accurate daily EOD cleared balances to `entry.loan` offset calculations.
* **Immutable Ledger & Reversals:** Integration tests confirm every opening balance, internal transfer, sweep, bank fee, interest credit, deposit maturity, and linked reversal produces balanced `Entry.Books` journals, respects period locks, and enforces idempotency keys.
* **Forecasting, Pooling & Limits:** Automated tests verify Receipts & Payments vs. Sources & Uses forecasts, forecast-variance reporting, ZBA sweep/netting calculations, and counterparty exposure limit blocks.
* **Dual-Profile UX & Governance:** E2E tests confirm `PERSONAL` users see plain-English offset, sinking-fund, and cash-runway workflows while `BUSINESS` users access multi-bank structures, dual-control payment queues, pooling/netting, counterparty limits, and Front/Middle/Back SoD (or `SOLE_TRADER` self-attestation checklists).
