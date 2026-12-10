# Entry.Loan (`entry.loan`) — Unified Implementation & Architecture Plan

> **Architectural Scope & Disclaimer:** This specification defines **`entry.loan`** (`Entry.Loan` / `ERP.Loans`), the unified debt, credit facility, mortgage, and consumer-credit module for **Entry.ERP**. It synthesizes corporate credit analysis, debt structuring, and workout frameworks (Ganguin & Bilardello, *Fundamentals of Corporate Credit Analysis*; Moyer, *Distressed Debt Analysis*; Brealey, Myers & Allen, *Principles of Corporate Finance*) with **IFRS 9 / AASB 9** and **ASC 310** amortised-cost accounting, Australian residential mortgage mechanics (100% offset accounts, redraw buffers, split tranches), **independent bank-interest verification & statement auditing**, Role-Based Access Control (RBAC) with Segregation of Duties (and compensating sole-trader controls), and seamless onboarding from the **Discovery & Baseline Calibration Wizard**.
>
> **Financial Authority Boundary:** `entry.loan` owns loan contracts, facility limits, tranches, daily interest accruals, amortization & offset schedules, bank-interest statement audits, covenants, collateral links, delinquency/workout state machines, and debt-payoff analytics. **`Entry.Books` (`erp.books`)** remains the sole authoritative General Ledger—owning accounts, Configurable Posting Rules Engine (`books-api 1.2`), double-entry journal postings, period locks, control-account enforcement (`owner_module_key = 'entry.loan'`), and financial statements.

---

## 1. Architectural Principles & Module Boundaries

* **Separation of Concerns:**
  * **`entry.loan` owns:** Loan applications/proposals, facility limits & tranches, counterparty/guarantor roles, Effective Interest Rate (EIR) & daily sub-cent interest accrual engines, 100% offset & redraw buffer tracking, **Bank Interest Verification & Statement Audit reconciliation**, repayment schedules, rate-reset histories, collateral/lien records (PPSR, UCC-1, real-property mortgages), financial covenants & maturity-wall alerts, delinquency/forbearance/restructuring state machines, and debt-payoff / refinance simulators.
  * **`entry.lease` owns:** Operating/finance leases, ROU assets, residual guarantees, and Australian salary-packaged novated leases (`NOVATED_PACKAGING`). When a lease buyout/balloon is refinanced via a loan, `entry.lease` closes via `LEASE_CASUALTY_OR_TERMINATED` and hands off opening principal to `entry.loan` (`LOAN_DRAWN` / `REFINANCE_ROLLOVER`).
  * **`Entry.Treasury` owns:** Linked bank and 100% offset cash accounts, transaction feeds/value-dates, liquidity dashboards, and cash-flow forecasting.
  * **`Entry.Books` (`erp.books`) owns:** General ledger accounts, Posting Rules Engine mappings, immutable double-entry postings, fiscal period locks, tax-deductible vs. non-deductible interest reporting, and financial statements.
* **Event-Driven Financial Integration:**
  * Every financially significant lifecycle event in `entry.loan` writes to `loan_events_outbox` and dispatches structured payloads to `POST /api/v1/ledger-events` with mandatory `Idempotency-Key` and `X-Request-Id` headers (`moduleKey: 'entry.loan'`).
  * `entry.loan` never mutates GL balances directly, and the UI never reports a posting as synced until `books_ack_status === 'POSTED'` and a valid `journalEntryId` is returned.
* **Dual-Profile UX (`BUSINESS` vs. `PERSONAL`):**
  * Backed by a single relational schema and deterministic integer-cent/sub-cent math engine, while adapting terminology and workflows by book profile (`BUSINESS` exposes facility limits, covenants, DSCR/leverage ratios, collateral priority, and workout states; `PERSONAL` highlights home loans, offset/redraw buffers, extra repayments, bank interest verification, credit card payoff strategies, and tax-deductible investment splits).

---

## 2. Supported Facility Types & Counterparty Role Model

### 2.1 Loan & Credit Facility Structures

| Structure Key | Profile Focus | Core Mechanics & Domain Rules |
| :--- | :--- | :--- |
| **`TERM_LOAN`** | Business & Personal | Fixed-term amortising loan (P&I) or interest-only converting to P&I, with optional balloon/bullet maturity payment. |
| **`MORTGAGE_RESIDENTIAL`** | Personal | Owner-occupied or investment property loan supporting **split tranches** (e.g., Tranche A fixed, Tranche B variable), **100% offset accounts**, **redraw buffers**, and Australian `Actual/365` daily interest accrual. |
| **`MORTGAGE_COMMERCIAL` / `CHATTEL_MORTGAGE`** | Business | Real-property or equipment-secured term debt (where borrower holds legal title subject to lender lien/PPSR/UCC-1), supporting balloon payments and LTV/DSCR covenants. |
| **`REVOLVING_CREDIT` / `OVERDRAFT`** | Business | Committed or uncommitted working-capital line of credit with approved facility limit, staged drawdowns, voluntary paydowns, undrawn commitment/line fees, and clean-down or maturity-wall alerts. |
| **`CREDIT_CARD` / `REVOLVING_CONSUMER`** | Personal & Business | Statement-cycle revolving facility tracking statement closing/due dates, minimum payment formulas, promotional/introductory rate expiries, balance transfers, and purchase vs. cash-advance interest tiers. |
| **`INTERCOMPANY_LOAN`** | Business | Related-party funding between group entities with arm's-length interest rate tracking, subordination flags, and mirror elimination tags in `Entry.Books`. |
| **`LENDER_RECEIVABLE` (Optional Lender Lens)** | Business | Tracks loans originated or held by the entity as lender, including credit grading, loss-allowance staging (IFRS 9 Stage 1/2/3), and delinquency recovery. |

### 2.2 Multi-Party & Capital-Structure Role Model (`loan_parties`)

Drawing on corporate debt-structuring principles (Ganguin & Bilardello Ch. 7–8; Moyer Ch. 7):

* **Core Roles:** `BORROWER`, `CO_BORROWER`, `LENDER`, `GUARANTOR` (Corporate/Director/Personal with `UNLIMITED` or `CAPPED` liability), `SECURITY_TRUSTEE` / `FACILITY_AGENT` (for syndicated or multi-lender facilities).
* **Seniority & Structural Ranking:** Every facility records `seniority_rank` (`SENIOR_SECURED`, `SENIOR_UNSECURED`, `SUBORDINATED`, `MEZZANINE`) and `recourse_type` (`FULL_RECOURSE`, `LIMITED_RECOURSE`, `NON_RECOURSE`) to support accurate maturity-wall, liquidation-waterfall, and leverage reporting.

---

## 3. Interest, Amortization, Offset & Accounting Engine

All monetary amounts are stored as **integer cents** (`*_cents`), high-precision daily interest accruals are stored in **micro-cents / millionths of a dollar** (`*_microcents`, where $1\text{ cent} = 10{,}000\text{ micro-cents}$) so bank rounding conventions can be replicated to the exact cent, and interest/spread rates are stored as **basis points** (`*_bps`).

### 3.1 Interest Accrual & Bank Calculation Conventions

1. **Quoted vs. Effective Annual Rate (Brealey, Myers & Allen Ch. 2):**
   * Explicitly distinguishes nominal quoted rate ($r_{\text{nom}}$) with compounding frequency $m$ from Effective Annual Rate:
     $$\text{EAR} = \left(1 + \frac{r_{\text{nom}}}{m}\right)^m - 1$$
2. **Configurable Lender Calculation Rules (`interest_calc_params` on `loan_tranches`):**
   * **Day-Count & Leap-Year Divisor:** Supports `ACT_365_FIXED` (divides by `365` every year—standard for Australian residential mortgages), `ACT_365_LEAP` / `ACT_ACT` (divides by `366` in leap years), `ACT_360` (US/international money-market and syndicated loans), and `30_360` (fixed-rate bonds/notes).
   * **Daily vs. Statement Rounding Mode:**
     * `ROUND_AT_STATEMENT`: Sums unrounded daily micro-cent accruals across the accrual window and rounds once on the statement/billing date (most common in Australian banks).
     * `ROUND_DAILY_SUBCENTS`: Rounds daily interest to 4–6 decimal places before summing.
     * `ROUND_DAILY_CENTS`: Rounds each individual day's interest to the nearest whole cent.
   * **Balance Cutoff & Value-Date Rule:** Distinguishes `CLEARED_EOD` (end-of-day cleared balance after same-day transfers/offset sweeps) vs. `LEDGER_EOD` (includes uncleared items), and respects transaction `value_date` over `posted_date`.
   * **Accrual Cutoff vs. Debit Posting Date:** Explicitly separates the **accrual period end date** (e.g., last calendar day of the month) from the **debit/capitalization posting date** (e.g., 1st of the following month or scheduled repayment date) to prevent false-positive audit mismatches.
3. **Rate Types & Split Tranches:**
   * Supports `FIXED`, `VARIABLE_INDEXED` (base benchmark such as RBA Cash Rate, BBSW, SOFR, or Prime + margin `spread_bps`), `STEPPED_INTRO` (promotional rate reverting to standard variable on `intro_expiry_date`), and `SPLIT_FACILITY` (parent facility linking multiple fixed/variable sub-tranches).
4. **Australian Weekly / Fortnightly Mortgage Repayment Rule:**
   * Explicitly models lender repayment conventions: **True Periodic Amortization** vs. **Accelerated Half-Monthly / Quarter-Monthly** (calculating standard monthly P&I and dividing by `2` for fortnightly or `4` for weekly payments, naturally accelerating principal reduction).

### 3.2 100% Offset Accounts & Redraw / Extra Repayment Mechanics

* **Linked Offset Accounts (`loan_offset_links`):**
  * Links one or more `Entry.Treasury` cash accounts to an eligible loan tranche (with `offset_pct_bps`, default `10000` = 100%).
  * Daily interest calculation uses **Net Interest-Bearing Principal**:
    $$\text{Interest Base}_d = \max\left(0,\; \text{Actual Principal}_d - \sum \text{Offset Balance}_d \times \text{Offset \%}\right)$$
  * Because offset balances reduce interest charged rather than paying interest income, no taxable interest income is generated, while the contractual minimum repayment remains unchanged (accelerating principal paydown).
* **Extra Repayments & Redraw Buffer:**
  * Tracks `contractual_scheduled_balance_cents` alongside `actual_principal_balance_cents`.
  * The positive delta ($\text{Scheduled Balance} - \text{Actual Balance}$) represents the **Available Redraw Buffer**, allowing the UI to display *months/years saved*, *total interest saved*, and *available redraw* without losing track of contractual due dates.

### 3.3 Amortised Cost & Effective Interest Rate (IFRS 9 / AASB 9 & ASC 310)

* **Initial Carrying Amount:**
  $$\text{Carrying Amount}_0 = \text{Principal Drawn}_0 - \text{Origination / Establishment Fees} - \text{Incremental Transaction Costs}$$
* **EIR Amortization:** Upfront establishment fees, lender legal fees, and broker/origination costs are amortised into interest expense over the expected loan life using the **Effective Interest Rate (EIR)** rather than expensed inconsistently on day one.
* **Modifications & Rate Resets:**
  * Floating benchmark resets update future interest cash flows prospectively without mutating historical posted lines.
  * Non-substantial restructures recalculate present value at the original EIR (posting a modification gain/loss), whereas substantial modifications or refinances derecognize the old facility and recognize the new one.
* **Current vs. Non-Current Balance Sheet Split:** Automatically computes principal due within 12 months (`Current Borrowings`) vs. beyond 12 months (`Non-Current Borrowings`) for `Entry.Books` reporting.

---

## 4. End-to-End Functional Modules

### 4.1 Origination, Mid-Term Onboarding & Discovery Integration

* **New Facility Setup:** Captures lender, facility limit, drawdown schedule, interest/day-count/rounding rules, upfront/ongoing fees, collateral links, and `Entry.Books` control/expense account bindings.
* **Mid-Term Existing Loan Onboarding:** Supports onboarding an active loan/mortgage as of a cutover date (`midterm_as_of_date`, `opening_principal_cents`, `opening_accrued_interest_cents`, `opening_redraw_buffer_cents`), emitting an idempotent `LOAN_OPENING_RECORDED` event to `Entry.Books`.
* **Discovery & Baseline Calibration Wizard Integration:** Exposes loan anchors (`VERIFIED`, `ESTIMATED`, or `NEEDS_RESEARCH`) during `DISCOVERY` / `CALIBRATING` so users can start with provisional balances and post linked **Opening Balance True-Ups** once lender statements arrive.

### 4.2 Bank Interest Verification & Statement Audit Engine (`loan_statement_audits`)

Provides an independent check that the interest charged by the bank matches contractual terms, rate changes, extra repayments, and daily offset balances:

* **Statement-Period Reconciliation:**
  * Reconciles **Calculated Interest** ($\sum_{d=\text{period\_start}}^{\text{period\_end}} \text{daily\_interest}_d$, rounded per the tranche's `rounding_mode`) against **Bank Charged Interest** (imported from `Entry.Treasury` bank feeds, CSV/OFX statements, or entered manually).
  * Computes `variance_cents = bank_charged_cents - calculated_cents` and classifies each period:
    * `EXACT_MATCH` (`0` cents variance)
    * `ROUNDING_TOLERANCE` (within configurable threshold, e.g., $\pm 2$ cents)
    * `UNEXPLAINED_OVERCHARGE` (bank charged more than calculated—flags potential unapplied rate cut, missed offset link, value-date lag, or calculation error)
    * `UNEXPLAINED_UNDERCHARGE` (bank charged less than calculated—flags missing rate hike or unrecorded extra repayment)
* **Day-by-Day Accrual Inspector (`loan_daily_accruals`):**
  * Drilling into any statement period opens a daily ledger showing `accrual_date`, `opening_principal_cents`, `same_day_principal_delta_cents`, `offset_balance_cents`, `net_interest_base_cents`, `effective_rate_bps`, `daily_interest_microcents`, and `cumulative_unbilled_microcents`, visually highlighting rate-reset dates, offset sweeps, and repayment value dates.
* **Variance Resolution & Ledger Sync:**
  * If a variance stems from a missing rate change or unrecorded transaction, the user can update the rate/transaction and click **Recalculate Audit**.
  * If a genuine bank overcharge is confirmed and refunded/credited by the lender, `entry.loan` records the bank fee/interest adjustment (`LOAN_INTEREST_ADJUSTED`) and posts the correcting entry to `Entry.Books`.

### 4.3 Servicing, Repayments, Rate Resets & Reversals

* **Daily Accrual & Billing Run:** Generates scheduled and actual repayment lines (`PRINCIPAL`, `INTEREST`, `LINE_FEE`, `ACCOUNT_FEE`, `LATE_FEE`), recording exact principal/interest/fee splits.
* **Extra Repayments, Redraws & Lump-Sum Prepayments:** Records ad-hoc extra repayments or redraw drawdowns, dynamically recalculating remaining term, payoff date, and interest saved.
* **Effective-Dated Rate Changes:** Applies variable rate hikes/cuts or fixed-rate roll-offs from an effective date forward while preserving locked historical periods.
* **Posted Ledger History & One-Click Linked Reversals:** Displays every journal entry posted to `Entry.Books` per facility and provides a **Reverse Posting** action (`LOAN_REPAYMENT_REVERSED` / `journal.reverse`) to preserve ledger immutability.

### 4.4 Credit Risk, Covenants, Collateral & Maturity Walls (`BUSINESS`)

Informed by Ganguin & Bilardello (*Fundamentals of Corporate Credit Analysis*, Ch. 5–8):

* **Cash-Flow-Based Debt Capacity & Coverage Metrics:**
  * Computes live ratios from `Entry.Books` and `Entry.Treasury` data: **DSCR** ($\text{Cash Available for Debt Service} / (\text{Interest} + \text{Scheduled Principal})$), **EBITDA / Interest Cover**, **FFO / Total Debt**, **Net Debt / EBITDA**, and **Total Debt + Lease Liabilities / Capital** (incorporating off-balance-sheet guarantees and factored receivables so hidden leverage isn't missed).
* **Financial Covenant & Trigger Monitor (`loan_covenants`):**
  * Tracks affirmative, negative (negative pledge, restricted payments, asset-sale limits), and financial maintenance covenants (`MAX_LVR`, `MIN_DSCR`, `MIN_INTEREST_COVER`, `MAX_LEVERAGE`, `MIN_NET_WORTH`), plus Material Adverse Change (MAC) and cross-default triggers.
  * Evaluates covenant headroom before period close and raises early-warning alerts (`COMPLIANT`, `WARNING_HEADROOM`, `TECHNICAL_BREACH`, `WAIVED`).
* **Collateral & Security Register (`loan_collateral`):**
  * Links facilities to `Entry.Assets` items, real property, receivables, or inventory; tracks lien priority (`FIRST_LIEN`, `SECOND_LIEN`, `GENERAL_SECURITY_DEED`), valuation/LVR ratios, and **PPSR** (Australia) / **UCC-1** (US) registration & expiry dates.
* **Debt Maturity Wall & Refinancing Horizon:**
  * Charts principal maturities, balloon payments, and revolving facility expiries across 12-, 24-, 36-, and 60-month buckets to flag refinancing concentration peaks well ahead of maturity.

### 4.5 Delinquency, Forbearance, Restructuring & Insolvency State Machine

Informed by Moyer (*Distressed Debt Analysis*, Ch. 3–4, 8–9, 12):

* **Facility Status Lifecycle:**
  `DRAFT` $\rightarrow$ `APPROVED` $\rightarrow$ `ACTIVE` $\rightarrow$ (`GRACE_PERIOD` | `DELINQUENT_30` | `DELINQUENT_60` | `DELINQUENT_90_NON_ACCRUAL` | `TECHNICAL_DEFAULT` | `FORBEARANCE` | `RESTRUCTURED` | `INSOLVENCY_STAY` | `WRITTEN_OFF` | `SETTLED`)
* **Workout & Restructuring Support:**
  * Models **Out-of-Court Amendments / Forbearance** (payment holidays, interest capitalization, maturity extensions, covenant waivers) vs. **Formal Insolvency Proceedings** (Australian Voluntary Administration / Liquidation / Ipso Facto stay tracking; US Chapter 11 / Chapter 7 automatic stay, prepetition vs. postpetition claim freeze, and collateral recovery / deficiency tracking).
  * Tracks **Going-Concern vs. Liquidation Recovery** estimates by lien priority for distressed facilities or lender receivables.

### 4.6 Household Debt & Payoff Planner (`PERSONAL`)

* **Mortgage & Offset Simulator:** Models how adding extra monthly/fortnightly repayments or parking cash in a linked 100% offset account reduces total interest and cuts years off a home loan.
* **Credit Card & Multi-Debt Payoff Planner:** Compares **Debt Avalanche** (highest effective interest rate first), **Debt Snowball** (smallest balance first), and **Consolidation** scenarios across credit cards, personal loans, and car loans, flagging expiring 0% promotional periods.
* **Tax-Deductible Debt Tagging:** Marks facilities or split tranches as `OWNER_OCCUPIED` (non-deductible), `INVESTMENT_PROPERTY` (deductible), or `MIXED_PURPOSE` (percentage split) for clean tax-time summaries.

---

## 5. Roles, Permissions & Segregation of Duties (RBAC)

`entry.loan` inherits the three book governance modes established across Entry.ERP (`MULTI_USER_SOD`, `SOLE_TRADER`, and `PERSONAL_BOOK`):

| Role / Mode | Primary Scope & Controls |
| :--- | :--- |
| **`LOAN_ADMIN` / `TREASURER`** | Configures facility templates, day-count/rounding conventions, governance mode, covenant thresholds, and `Entry.Books` account mappings. |
| **`LOAN_OPERATOR`** | Drafts loan facilities, records drawdowns, scheduled/extra repayments, rate resets, bank statement interest audits, and collateral/covenant updates. |
| **`LOAN_APPROVER` / `CONTROLLER`** | Approves new debt facilities above dollar limits, approves restructures/write-offs, signs off bank-interest variance adjustments, and authorizes `Entry.Books` outbox dispatch and reversals. |
| **`LOAN_AUDITOR`** | Strictly read-only across all facilities, schedules, statement interest audits, covenants, approval logs, and outbox events; can sign off **Accountant / BAS Reviewed** checks. |
| **`SOLE_TRADER_OPERATOR`** | End-to-end operation in `SOLE_TRADER` books with explicit `self_attested = 1` logging, soft review warnings above dollar thresholds, period-end accrued-interest tie-out checklists, and immutable linked reversals. |
| **`BOOK_OWNER` (`PERSONAL_BOOK`)** | Full self-service for personal mortgages, offsets, bank interest audits, car/personal loans, and credit cards with plain-English labels and immutable audit trails. |

---

## 6. Core Data Model (Relational Blueprint, Integer Cents & Micro-Cents)

| Table | Key Columns & Purpose |
| :--- | :--- |
| `loan_facilities` | `id`, `book_id`, `facility_number`, `name`, `profile_type` (`BUSINESS` \| `PERSONAL`), `party_role` (`BORROWER` \| `LENDER`), `facility_type` (`TERM_LOAN`, `MORTGAGE_RESIDENTIAL`, `MORTGAGE_COMMERCIAL`, `CHATTEL_MORTGAGE`, `REVOLVING_CREDIT`, `OVERDRAFT`, `CREDIT_CARD`, `INTERCOMPANY_LOAN`), `seniority_rank`, `recourse_type`, `currency`, `approved_limit_cents`, `drawn_principal_cents`, `carrying_amount_cents`, `eir_bps`, `tax_deductible_bps`, `origination_date`, `maturity_date`, `status`, `created_by`. |
| `loan_tranches` | `id`, `facility_id`, `tranche_code`, `name` (e.g., *"Fixed 2-Yr"* / *"Variable Offset"*), `principal_cents`, `scheduled_principal_cents`, `rate_type` (`FIXED`, `VARIABLE_INDEXED`, `STEPPED_INTRO`), `base_index_name`, `base_rate_bps`, `spread_bps`, `effective_rate_bps`, `intro_expiry_date`, `day_count` (`ACT_365_FIXED`, `ACT_365_LEAP`, `ACT_360`, `30_360`), `rounding_mode` (`ROUND_AT_STATEMENT`, `ROUND_DAILY_SUBCENTS`, `ROUND_DAILY_CENTS`), `balance_cutoff_rule` (`CLEARED_EOD`, `LEDGER_EOD`), `repayment_type` (`P_AND_I`, `INTEREST_ONLY`, `BALLOON`), `repayment_frequency`, `repayment_calc_mode` (`STANDARD`, `ACCELERATED_HALF_MONTHLY`), `balloon_cents`, `io_end_date`. |
| `loan_offset_links` | `id`, `tranche_id`, `treasury_account_id`, `offset_pct_bps`, `effective_from`, `effective_to`, `status`. |
| `loan_rate_history` | `id`, `tranche_id`, `effective_date`, `base_rate_bps`, `spread_bps`, `total_rate_bps`, `reason`, `created_by`. |
| `loan_parties` | `id`, `facility_id`, `party_entity_id`, `role` (`BORROWER`, `CO_BORROWER`, `LENDER`, `GUARANTOR`, `SECURITY_TRUSTEE`, `FACILITY_AGENT`), `guaranty_type`, `guaranty_cap_cents`. |
| `loan_schedule_lines` | `id`, `tranche_id`, `period_no`, `line_type` (`SCHEDULED_REPAYMENT`, `EXTRA_REPAYMENT`, `REDRAW`, `DRAWDOWN`, `FEE`, `INTEREST_CAPITALIZED`, `BALLOON`), `due_date`, `total_due_cents`, `principal_cents`, `interest_cents`, `fee_cents`, `eir_amortization_cents`, `offset_interest_saved_cents`, `closing_principal_cents`, `journal_entry_id`, `reversal_journal_entry_id`, `status` (`PROJECTED`, `DUE`, `PAID`, `PARTIAL`, `OVERDUE`, `REVERSED`, `WAIVED`), `paid_date`. |
| `loan_daily_accruals` | `id`, `tranche_id`, `accrual_date`, `opening_principal_cents`, `same_day_principal_delta_cents`, `offset_balance_cents`, `net_interest_base_cents`, `effective_rate_bps`, `daily_interest_microcents`, `cumulative_unbilled_microcents`, `posted_period_id`. |
| `loan_statement_audits` | `id`, `tranche_id`, `accrual_start_date`, `accrual_end_date`, `bank_posting_date`, `bank_charged_interest_cents`, `calculated_interest_cents`, `variance_cents`, `tolerance_cents`, `audit_status` (`EXACT_MATCH`, `ROUNDING_TOLERANCE`, `UNEXPLAINED_OVERCHARGE`, `UNEXPLAINED_UNDERCHARGE`, `RESOLVED`), `resolution_notes`, `verified_by`, `verified_at`. |
| `loan_covenants` | `id`, `facility_id`, `covenant_type` (`MAX_LVR`, `MIN_DSCR`, `MIN_INTEREST_COVER`, `MAX_LEVERAGE`, `NEGATIVE_PLEDGE`, `MAC_TRIGGER`), `threshold_bps`, `test_frequency`, `next_test_date`, `last_measured_bps`, `status` (`COMPLIANT`, `WARNING_HEADROOM`, `TECHNICAL_BREACH`, `WAIVED`). |
| `loan_collateral` | `id`, `facility_id`, `asset_id`, `collateral_type` (`REAL_PROPERTY`, `EQUIPMENT`, `RECEIVABLES`, `INVENTORY`, `CASH`), `lien_priority`, `appraised_value_cents`, `valuation_date`, `registration_type` (`PPSR`, `UCC1`, `MORTGAGE_TITLE`), `registration_ref`, `expiry_date`. |
| `loan_events_outbox` | `id`, `idempotency_key`, `request_id`, `event_type`, `aggregate_id`, `effective_date`, `payload_json`, `dispatched_at`, `journal_entry_id`, `books_ack_status`, `error_message`. |

---

## 7. Integration Contract with `Entry.Books` (`erp.books`)

All events dispatched from `loan_events_outbox` to `POST /api/v1/ledger-events` include `Idempotency-Key`, `X-Request-Id`, `moduleKey: 'entry.loan'`, `profileType`, `governanceMode`, and `selfAttested` metadata:

| Event Type | Trigger in `entry.loan` | Accounting Responsibility in `Entry.Books` |
| :--- | :--- | :--- |
| **`LOAN_OPENING_RECORDED`** | Mid-term existing loan onboarded (`As-Of Date`) | Post opening loan liability (split Current vs. Non-Current) and opening accrued interest against Opening Balance Equity. |
| **`LOAN_DRAWN`** | Initial disbursement, staged drawdown, or redraw | Debit Bank/Cash (or Asset/Payable on direct settlement), debit Unamortised Origination Fees (if deducted), credit Loan Liability. |
| **`LOAN_INTEREST_ACCRUED`** | Period-end / month-end interest & EIR accrual run | Debit Interest Expense (tagged deductible vs. non-deductible), credit Accrued Interest Payable & Unamortised Origination Fees (EIR). |
| **`LOAN_INTEREST_ADJUSTED`** | Confirmed bank interest overcharge refund or statement adjustment | Post verified interest/principal adjustment between Loan Liability / Bank and Interest Expense. |
| **`LOAN_REPAYMENT_POSTED`** | Scheduled P&I, interest-only, or extra repayment settled | Debit Loan Liability (Principal) and Accrued Interest / Interest Expense, debit Fee Expense (if any), credit Bank/Cash. |
| **`LOAN_REPAYMENT_REVERSED`** | User triggers linked **Reverse Posting** | Emit linked `journal.reverse` in `Entry.Books`, restoring schedule line state and logging audit reason. |
| **`LOAN_FEE_ASSESSED`** | Commitment/line fee, annual package fee, or late charge | Debit Borrowing / Bank Fee Expense, credit Loan Liability or Cash. |
| **`LOAN_MODIFIED_OR_RESTRUCTURED`** | Forbearance, interest capitalization, or restructure | Capitalize unpaid interest to principal or post IFRS 9 / ASC 310 modification gain/loss / derecognition. |
| **`LOAN_SETTLED_OR_WRITTEN_OFF`** | Early payout, refinance rollover, or lender write-off | Derecognize remaining loan carrying value, post break costs / discharge fees, or post impairment write-off. |

---

## 8. Phased Implementation Roadmap

### Phase 1: Core Facility Engine, Amortization & `Entry.Books` Sync (Waves 1–2)
* Implement core schema (`loan_facilities`, `loan_tranches`, `loan_parties`, `loan_schedule_lines`, `loan_rate_history`, `loan_events_outbox`) and RBAC/SoD middleware (`MULTI_USER_SOD`, `SOLE_TRADER`, `PERSONAL_BOOK`).
* Build the deterministic integer-cent & micro-cent amortization & rate-reset engine (`ACT_365_FIXED`, `ACT_365_LEAP`, `ACT_360`, `30_360`, configurable rounding modes, P&I, IO-to-P&I, Balloon, EIR fee amortization, and Current/Non-Current balance splits).
* Wire `POST /api/v1/ledger-events` outbox synchronization, mid-term opening balance onboarding (`LOAN_OPENING_RECORDED`), and one-click linked reversals (`LOAN_REPAYMENT_REVERSED`).

### Phase 2: Offset/Redraw, Bank Interest Verification & Personal Debt Planner (Wave 3)
* Implement `loan_offset_links`, `loan_daily_accruals`, and `loan_statement_audits` for 100% offset daily interest reduction, split fixed/variable mortgage tranches, accelerated fortnightly/weekly repayment calculations, and statement-period bank interest auditing with day-by-day drill-down.
* Ship the **Bank Interest Verification Dashboard**, **Redraw Buffer & Interest-Saved Tracker**, **Credit Card Statement & Promo-Expiry Tracker**, and **Avalanche vs. Snowball Payoff Simulator** in `PERSONAL` mode.

### Phase 3: Commercial Covenants, Collateral, Maturity Walls & Workouts (Wave 4)
* Implement `loan_covenants` and `loan_collateral` (linking `Entry.Assets`, PPSR/UCC-1 registrations, LVR, DSCR, EBITDA/Interest cover, and off-balance-sheet debt adjustments).
* Build the **Debt Maturity Wall & Refinancing Horizon** dashboard, covenant headroom alerts, and the **Delinquency / Forbearance / Insolvency Workout** state machine.
* Connect `entry.loan` anchors into the **Discovery & Baseline Calibration Wizard** (`VERIFIED` / `ESTIMATED` / `NEEDS_RESEARCH` + post-cutover true-ups).

---

## 9. Verification & Acceptance Criteria

* **Amortization, Offset & Bank Interest Audit Precision:** Unit tests verify `ACT_365_FIXED` / `ACT_365_LEAP` daily micro-cent accruals with dynamic offset balance changes, mid-month rate resets, statement-period bank interest variance detection (`EXACT_MATCH` vs. `UNEXPLAINED_OVERCHARGE`), EIR fee amortization to `$0.00` at maturity, and exact integer-cent reconciliation with `Entry.Books`.
* **Immutable Ledger & Reversals:** Integration tests confirm every drawdown, repayment, interest adjustment, opening balance, and linked reversal produces balanced `Entry.Books` journals, respects period locks, and enforces idempotency keys.
* **Covenant & Maturity-Wall Accuracy:** Automated tests verify DSCR/LVR calculations (including off-balance-sheet lease obligations), covenant breach/headroom triggers, and 12–60 month maturity-wall aggregations.
* **Dual-Profile UX & Governance:** E2E tests confirm `PERSONAL` users see plain-English mortgage/offset/bank-interest-audit/credit-card workflows while `BUSINESS` users access facility limits, covenants, collateral, and `SOLE_TRADER` self-attestation / BAS reconciliation checklists.