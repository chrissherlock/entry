# Technical Specification: `entry.loan` Bank Interest Statement Audit & Retroactive Adjustment Engine

<!-- lifecycle-metadata -->
> **Status:** `Implemented`
> **Owner:** entry.loan
> **Updated:** 2026-12-14
> **Roadmap Stage:** Wave 2 / Layer 2 (Loan Interest Audit Engine — Implemented in `apps/loans/interest-engine.js`)
> **Linked Issues:** #68, #69

**Module:** `entry.loan` (Wave 2 — Core Capital & Liquidity)  
**Integrations:** `entry.core` (Party Master, Evidence Vault, Audit Log, Notification Dispatch), `entry.treasury` (Value-Dated Feeds & Daily Cleared Balances), `erp.books` (Authoritative General Ledger via Outbox)  
**Document Type:** Engineering & Domain Technical Specification  

---

## 1. Purpose & Problem Statement

Lenders calculate mortgage and commercial facility interest daily on closing net balances, accumulate fractional cents across a billing period, and debit rounded interest at cycle end. In real-world operations, banks frequently introduce discrepancies through:

1. **Erroneous transfers on date $T_1$ that are later reversed or corrected on date $T_2$** (e.g., an erroneous debit or transfer on `2027-02-05` reversed on `2027-02-14`), where restoring the principal or offset cash balance alone does not automatically compensate for lost offset relief or excess interest across $[T_1, T_2)$ unless properly back-valued or credited.
2. **Offset account linkage, eligibility, split-loan & aggregation errors**, including:
   * Unlinked or delayed offset linkage (or wrong offset percentage/cap),
   * Misclassified offset accounts or omitted/duplicate offset balances when multiple offset accounts feed a facility or split loan, and
   * Misallocated repayments or balances across split loans (e.g., Fixed vs. Variable splits).
3. **Timing, value-date, cut-off, rate, margin & day-count errors**, including:
   * Value-date vs. posting-date mismatches, ledger vs. cleared balance confusion, or end-of-day cut-off shifts,
   * Delayed or incorrect central-bank/reference rate changes, dropped negotiated margin/package discounts, wrong day-count divisors (`365`, `366`, `360`), or misaligned billing cycle windows.
4. **Retroactive mid-cycle adjustments** (e.g., posting a refund on `2027-02-15` for a disputed `2027-01-01`–`2027-02-01` cycle) that omit the covered period, lack back-valuation, or leave knock-on errors in subsequent cycles (`2027-03-01`+).
5. **Erroneous or consequential bank fees, fines & penalties** and their knock-on impacts on loan principal, cleared offset cash, and downstream interest.

This specification defines the database schema, exact integer arithmetic, automated anomaly detectors (transfers, offsets, splits, value dates/cut-offs, rates, and fees/fines), counterfactual without-error calculation, covered-period adjustment reconciliation, bank notification dispatch, API surface, and formal dispute-pack generator required to detect, isolate, and prove bank errors.

---

## 2. Core Invariants & Arithmetic Rules

1. **Exact Integer Representation:**
   * All monetary balances, transfers, fees, fines, penalties, and posted statement cash flows are stored in **integer cents** (`*_cents`, `BIGINT`, where $1\text{ unit} = 100\text{ cents}$).
   * Daily interest accruals are computed and summed in **integer micro-cents** (`*_microcents`, `BIGINT`, where $1\text{ cent} = 10{,}000\text{ micro-cents} = 10^{-6}\text{ currency units}$).
   * All interest rates and offset weights are stored in **integer basis points** (`*_bps`, `INT`, where $100\text{ bps} = 1.00\% = 10^{-2}$).
   * Floating-point types (`FLOAT`, `DOUBLE`, `REAL`) are strictly prohibited in all storage and calculation paths.

2. **Separation of *Event/Posted Date*, *Effective/Value Date* & *Covered Period*:**
   * Every transfer correction, bank adjustment, disputed fee/fine, and bank dispute notification must retain both the date the line appeared/was posted and its effective/value date plus `[covered_from, covered_to)` (the accrual or billing window being audited or rectified).

3. **General Ledger & Outbox Isolation:**
   * `entry.loan` never writes directly to `erp.books` tables. All principal, interest expense, transfer/offset reconciliation, fee/fine recovery, and adjustment postings emit deterministic, idempotent events (`Idempotency-Key`) via the transactional outbox to `POST /api/v1/ledger-events`.
   * Outbound notifications to a bank/lender are likewise queued durably via the outbox with an `Idempotency-Key` and delivery status audit log so bank notifications are never silently dropped or duplicated.

---

## 3. Relational Data Model (`entry.loan`)

### 3.1 `loan_facilities`
Contractual terms, split-loan grouping, fee/fine schedules, and day-count conventions for each debt facility.
```sql
CREATE TABLE loan_facilities (
    facility_id             VARCHAR(36) PRIMARY KEY,
    book_id                 VARCHAR(36) NOT NULL,
    parent_loan_group_id    VARCHAR(36) NULL,     -- Groups split loans (e.g., Variable + Fixed splits)
    split_role              VARCHAR(20) NOT NULL DEFAULT 'STANDALONE', -- STANDALONE, VARIABLE_SPLIT, FIXED_SPLIT
    lender_party_id         VARCHAR(36) NOT NULL, -- FK -> entry.core.parties
    gl_principal_account_id VARCHAR(36) NOT NULL, -- Locked control account in erp.books
    account_number_masked   VARCHAR(32) NOT NULL,
    facility_type           VARCHAR(32) NOT NULL, -- MORTGAGE_VARIABLE, MORTGAGE_FIXED, TERM_LOAN, LOC
    currency_code           CHAR(3)     NOT NULL,
    day_count_convention    VARCHAR(24) NOT NULL, -- ACT_365_FIXED, ACT_365_LEAP, ACT_360, 30_360
    accrual_cutoff_time     TIME        NOT NULL DEFAULT '23:59:59',
    rounding_mode           VARCHAR(24) NOT NULL DEFAULT 'HALF_UP_CYCLE_END',
    billing_day_of_month    SMALLINT    NOT NULL,
    status                  VARCHAR(20) NOT NULL DEFAULT 'ACTIVE',
    created_at              TIMESTAMP   NOT NULL,
    updated_at              TIMESTAMP   NOT NULL
);
```

### 3.2 `loan_fee_rules`
Contractual fee schedules, waiver/package entitlements, and grace-period rules used by the automated fee/fine detector.
```sql
CREATE TABLE loan_fee_rules (
    fee_rule_id             VARCHAR(36) PRIMARY KEY,
    facility_id             VARCHAR(36) NOT NULL REFERENCES loan_facilities(facility_id),
    fee_category            VARCHAR(32) NOT NULL, -- ACCOUNT_KEEPING_FEE, PACKAGE_FEE, LATE_PAYMENT_FEE, DISHONOUR_FEE, OVERDRAFT_FEE, ARREARS_FINE, PENALTY_INTEREST
    allowed_frequency       VARCHAR(20) NOT NULL, -- MONTHLY, QUARTERLY, ANNUAL, PER_EVENT, PROHIBITED
    max_fee_cents           BIGINT      NOT NULL DEFAULT 0,
    grace_days_after_due    SMALLINT    NOT NULL DEFAULT 0,
    waived_by_package       BOOLEAN     NOT NULL DEFAULT FALSE,
    effective_from          DATE        NOT NULL,
    effective_to            DATE        NULL,
    evidence_doc_id         VARCHAR(36) NULL
);
```

### 3.3 `loan_rate_schedule`
Effective-dated interest rates and negotiated margin discounts.
```sql
CREATE TABLE loan_rate_schedule (
    rate_id               VARCHAR(36) PRIMARY KEY,
    facility_id           VARCHAR(36) NOT NULL REFERENCES loan_facilities(facility_id),
    effective_from        DATE        NOT NULL,
    effective_to          DATE        NULL, -- Exclusive upper bound; NULL = open-ended
    reference_rate_bps    INT         NOT NULL,
    margin_discount_bps   INT         NOT NULL DEFAULT 0,
    net_annual_rate_bps   INT         NOT NULL,
    evidence_doc_id       VARCHAR(36) NULL, -- FK -> entry.core.evidence_vault
    created_at            TIMESTAMP   NOT NULL,
    CHECK (effective_to IS NULL OR effective_to > effective_from)
);
```

### 3.4 `loan_offset_links`
Links one or more value-dated treasury cash accounts to a loan facility or split, including contractual eligibility and offset weight.
```sql
CREATE TABLE loan_offset_links (
    link_id               VARCHAR(36) PRIMARY KEY,
    facility_id           VARCHAR(36) NOT NULL REFERENCES loan_facilities(facility_id),
    treasury_account_id   VARCHAR(36) NOT NULL, -- FK -> entry.treasury.cash_accounts
    offset_weight_bps     INT         NOT NULL DEFAULT 10000, -- 10000 = 100.00% offset
    offset_cap_cents      BIGINT      NULL,     -- Optional cap on offsettable balance; NULL = uncapped
    contractually_linked  BOOLEAN     NOT NULL DEFAULT TRUE,
    effective_from        DATE        NOT NULL,
    effective_to          DATE        NULL,
    evidence_doc_id       VARCHAR(36) NULL
);
```

### 3.5 `loan_ledger_events`
Canonical record of every statement line ingested via `entry.treasury`.
```sql
CREATE TABLE loan_ledger_events (
    event_id                      VARCHAR(36) PRIMARY KEY,
    facility_id                   VARCHAR(36) NOT NULL REFERENCES loan_facilities(facility_id),
    posted_date                   DATE        NOT NULL,
    value_date                    DATE        NOT NULL,
    occurred_at                   TIMESTAMP   NULL,     -- Used for cut-off time audits when available
    event_type                    VARCHAR(24) NOT NULL, -- OPENING_BALANCE, REPAYMENT, DRAWDOWN, TRANSFER_DEBIT, TRANSFER_CREDIT, FEE_DEBIT, FINE_DEBIT, PENALTY_DEBIT, INTEREST_DEBIT, BANK_ADJUSTMENT
    amount_cents                  BIGINT      NOT NULL, -- + increases debt owed, - decreases debt owed
    statement_balance_after_cents BIGINT      NULL,     -- Running balance printed on lender statement
    bank_reference                VARCHAR(128) NULL,
    statement_description         TEXT        NULL,
    treasury_txn_id               VARCHAR(36) NULL,
    evidence_doc_id               VARCHAR(36) NULL,
    created_at                    TIMESTAMP   NOT NULL
);
```

### 3.6 `loan_transfer_corrections`
Pairs an erroneous transfer on `occurred_date` ($T_1$) with its reversing/correcting entry on `corrected_date` ($T_2$), recording value dates and interest/offset impact across $[T_1, T_2)$.
```sql
CREATE TABLE loan_transfer_corrections (
    transfer_correction_id        VARCHAR(36) PRIMARY KEY,
    facility_id                   VARCHAR(36) NOT NULL REFERENCES loan_facilities(facility_id),
    account_scope                 VARCHAR(20) NOT NULL, -- LOAN_FACILITY, OFFSET_ACCOUNT
    affected_treasury_account_id  VARCHAR(36) NULL,     -- Populated when account_scope = OFFSET_ACCOUNT
    erroneous_event_id            VARCHAR(36) NOT NULL REFERENCES loan_ledger_events(event_id),
    reversal_event_id             VARCHAR(36) NULL REFERENCES loan_ledger_events(event_id),
    erroneous_amount_cents        BIGINT      NOT NULL, -- Signed impact of erroneous transfer on balance
    occurred_date                 DATE        NOT NULL, -- T1: when erroneous transfer hit/value-dated
    corrected_date                DATE        NULL,     -- T2: when reversal/correction posted (NULL if still uncorrected)
    correction_value_date         DATE        NULL,     -- Effective value date of correction (may lag corrected_date)
    affected_days_count           INT         NOT NULL DEFAULT 0,
    lost_offset_or_excess_int_mc  BIGINT      NOT NULL DEFAULT 0, -- Micro-cents of extra interest caused during error window
    interest_compensated_cents    BIGINT      NOT NULL DEFAULT 0, -- Interest refund/credit received for this transfer error
    status                        VARCHAR(24) NOT NULL DEFAULT 'OPEN', -- OPEN, REVERSED_UNCOMPENSATED, COMPENSATED
    evidence_doc_id               VARCHAR(36) NULL,
    notes                         TEXT        NULL,
    created_at                    TIMESTAMP   NOT NULL
);
```

### 3.7 `loan_audit_anomalies`
Unified anomaly register covering erroneous/consequential fees & fines, offset linkage/aggregation gaps, rate/margin/day-count/cut-off errors, and split-loan misallocations.
```sql
CREATE TABLE loan_audit_anomalies (
    anomaly_id                     VARCHAR(36) PRIMARY KEY,
    facility_id                    VARCHAR(36) NOT NULL REFERENCES loan_facilities(facility_id),
    event_id                       VARCHAR(36) NULL REFERENCES loan_ledger_events(event_id),
    anomaly_type                   VARCHAR(36) NOT NULL, -- FEE_OR_FINE_ERROR, TRANSFER_REVERSAL_LAG, OFFSET_UNLINKED_OR_OMITTED, OFFSET_WRONG_WEIGHT_OR_CAP, SPLIT_ALLOCATION_MISMATCH, RATE_OR_MARGIN_MISMATCH, VALUE_DATE_OR_CUTOFF_SHIFT, DAY_COUNT_OR_ROUNDING_DRIFT
    affected_account_scope         VARCHAR(20) NOT NULL, -- LOAN_FACILITY, OFFSET_ACCOUNT
    affected_treasury_account_id   VARCHAR(36) NULL,
    fee_category                   VARCHAR(32) NULL,
    detection_reason               VARCHAR(48) NOT NULL,
    charged_or_excess_cents        BIGINT      NOT NULL, -- Direct overcharged fee/fine or excess balance delta in cents
    expected_cents                 BIGINT      NOT NULL DEFAULT 0,
    refunded_or_adjusted_cents     BIGINT      NOT NULL DEFAULT 0,
    loan_principal_impact_cents    BIGINT      NOT NULL DEFAULT 0,
    offset_cash_impact_cents       BIGINT      NOT NULL DEFAULT 0,
    knock_on_interest_microcents   BIGINT      NOT NULL DEFAULT 0,
    root_cause_cycle_id            VARCHAR(36) NULL REFERENCES loan_billing_cycles(cycle_id),
    status                         VARCHAR(24) NOT NULL DEFAULT 'DETECTED', -- DETECTED, NOTIFICATION_QUEUED, NOTIFIED, PARTIALLY_REFUNDED, RESOLVED
    evidence_doc_id                VARCHAR(36) NULL,
    detected_at                    TIMESTAMP   NOT NULL
);
```

### 3.8 `loan_bank_adjustments`
Tracks retroactive bank corrections, linking their posting date to the exact billing period covered.
```sql
CREATE TABLE loan_bank_adjustments (
    adjustment_id                    VARCHAR(36) PRIMARY KEY,
    facility_id                      VARCHAR(36) NOT NULL REFERENCES loan_facilities(facility_id),
    event_id                         VARCHAR(36) NOT NULL REFERENCES loan_ledger_events(event_id),
    posted_date                      DATE        NOT NULL, -- e.g., 2027-02-15
    covered_from                     DATE        NOT NULL, -- e.g., 2027-01-01 (inclusive)
    covered_to                       DATE        NOT NULL, -- e.g., 2027-02-01 (exclusive)
    adjustment_category              VARCHAR(32) NOT NULL, -- INTEREST_REFUND, FEE_WAIVER, FINE_WAIVER, PENALTY_WAIVER, TRANSFER_INTEREST_CREDIT, RATE_BACKDATE, PRINCIPAL_CORRECTION
    claimed_adjustment_cents         BIGINT      NOT NULL,
    implied_adjustment_cents         BIGINT      NOT NULL, -- Derived from statement running balances
    affects_interest_bearing_principal BOOLEAN   NOT NULL DEFAULT TRUE,
    dispute_case_id                  VARCHAR(36) NULL,
    notes                            TEXT        NULL,
    created_at                       TIMESTAMP   NOT NULL,
    CHECK (covered_to > covered_from)
);
```

### 3.9 `loan_daily_shadow_accruals`
Day-by-day audit cache storing actual cleared balances, counterfactual error-free balances, and bank-implied daily accruals.
```sql
CREATE TABLE loan_daily_shadow_accruals (
    facility_id                          VARCHAR(36) NOT NULL REFERENCES loan_facilities(facility_id),
    accrual_date                         DATE        NOT NULL,
    opening_principal_cents              BIGINT      NOT NULL,
    same_day_principal_delta_cents       BIGINT      NOT NULL,
    closing_principal_cents              BIGINT      NOT NULL,
    cleared_offset_cents                 BIGINT      NOT NULL, -- Actual cleared offset from entry.treasury
    counterfactual_principal_cents       BIGINT      NOT NULL, -- Loan principal with erroneous transfers/fees removed
    counterfactual_offset_cents          BIGINT      NOT NULL, -- Cleared offset with erroneous offset debits/transfers removed
    net_interest_bearing_cents           BIGINT      NOT NULL, -- max(0, closing_principal_cents - cleared_offset_cents)
    counterfactual_net_principal_cents   BIGINT      NOT NULL, -- max(0, counterfactual_principal_cents - counterfactual_offset_cents)
    applied_rate_bps                     INT         NOT NULL,
    day_count_denominator                INT         NOT NULL,
    daily_accrual_microcents             BIGINT      NOT NULL, -- Shadow accrual using actual recorded inputs
    counterfactual_accrual_microcents    BIGINT      NOT NULL, -- Shadow accrual with bank errors stripped out
    statement_implied_principal_cents    BIGINT      NULL,
    bank_track_accrual_microcents        BIGINT      NULL,
    PRIMARY KEY (facility_id, accrual_date)
);
```

### 3.10 `loan_billing_cycles`
Cycle-level reconciliation state, transfer/offset/rate/fee variances, and total net unresolved claim.
```sql
CREATE TABLE loan_billing_cycles (
    cycle_id                         VARCHAR(36) PRIMARY KEY,
    facility_id                      VARCHAR(36) NOT NULL REFERENCES loan_facilities(facility_id),
    period_start                     DATE        NOT NULL, -- Inclusive
    period_end                       DATE        NOT NULL, -- Exclusive
    counterfactual_interest_mc       BIGINT      NOT NULL, -- Error-free contractual baseline in micro-cents
    counterfactual_interest_cents    BIGINT      NOT NULL,
    expected_interest_microcents     BIGINT      NOT NULL,
    expected_interest_cents          BIGINT      NOT NULL,
    bank_charged_interest_cents      BIGINT      NULL,
    covered_period_adjustments_cents BIGINT      NOT NULL DEFAULT 0,
    disputed_fees_fines_cents        BIGINT      NOT NULL DEFAULT 0,
    uncompensated_transfer_int_cents BIGINT      NOT NULL DEFAULT 0,
    net_cycle_variance_cents         BIGINT      NULL,
    audit_status                     VARCHAR(24) NOT NULL DEFAULT 'OPEN', -- OPEN, MATCHED, VARIANCE_DETECTED, DISPUTED, PARTIALLY_CORRECTED, RESOLVED
    UNIQUE (facility_id, period_start, period_end)
);
```

### 3.11 `loan_bank_notifications`
Tracks formal error notifications dispatched to the lender/bank, linked anomalies/cycles/transfers, and delivery receipts.
```sql
CREATE TABLE loan_bank_notifications (
    notification_id                  VARCHAR(36) PRIMARY KEY,
    facility_id                      VARCHAR(36) NOT NULL REFERENCES loan_facilities(facility_id),
    lender_party_id                  VARCHAR(36) NOT NULL,
    audit_from                       DATE        NOT NULL,
    audit_to                         DATE        NOT NULL,
    delivery_channel                 VARCHAR(24) NOT NULL, -- EMAIL, SECURE_PORTAL, WEBHOOK_DISPUTE_API, PRINT_PACKET
    recipient_address                VARCHAR(255) NOT NULL,
    total_claimed_cents              BIGINT      NOT NULL,
    report_artifact_ref              VARCHAR(255) NOT NULL,
    idempotency_key                  VARCHAR(128) NOT NULL UNIQUE,
    delivery_status                  VARCHAR(20) NOT NULL DEFAULT 'PENDING', -- PENDING, SENT, ACKNOWLEDGED, FAILED
    sent_at                          TIMESTAMP   NULL,
    created_at                       TIMESTAMP   NOT NULL
);
```

---

## 4. Detection, Counterfactual & Notification Algorithms

### 4.1 Erroneous Transfer & Reversal Window $[T_1, T_2)$
When an erroneous transfer (`TRANSFER_DEBIT` or `TRANSFER_CREDIT`) occurs on `occurred_date` ($T_1$) and is reversed/corrected on `corrected_date` ($T_2$, or remains open):
1. Pair the error leg with its matching reversal leg (if present) in `loan_transfer_corrections` and set `affected_days_count = (corrected_date - occurred_date)` (or through `audit_to` if still open).
2. For every day $d \in [T_1, T_2)$:
   * Exclude the erroneous transfer from `counterfactual_principal_cents` (if on the loan) or add back the erroneous debit / subtract the erroneous credit from `counterfactual_offset_cents` (if on an offset account).
   * Compute `counterfactual_accrual_microcents(d)` and `daily_accrual_microcents(d)`.
3. Sum the daily difference across the affected days to quantify the exact interest/offset cost of the transfer error:
   $$\Delta \text{TransferInterest}_{\text{mc}} = \sum_{d = T_1}^{T_2 - 1} \left(\text{daily\_accrual\_microcents}(d) - \text{counterfactual\_accrual\_microcents}(d)\right)$$
   Convert to `uncompensated_transfer_int_cents` (net of any explicit `interest_compensated_cents` credited by the bank).

### 4.2 Offset, Split-Loan, Value-Date/Cut-Off & Rate Anomaly Checks
During `POST /api/v1/loans/{facility_id}/audits/run`, the audit engine runs five targeted checks:
1. **Offset Linkage & Weight Check:** Compares active `loan_offset_links` and daily `treasury_daily_balances` against the bank's implied net interest-bearing balance. Flags `OFFSET_UNLINKED_OR_OMITTED` when an eligible offset account has cleared funds that were not offset, or `OFFSET_WRONG_WEIGHT_OR_CAP` when offset weight/cap differs from contract terms.
2. **Split-Loan Allocation Check:** For facilities sharing `parent_loan_group_id`, verifies repayments and offset allocations against expected split rules and flags `SPLIT_ALLOCATION_MISMATCH` if misapplied.
3. **Value-Date, Cut-Off & Float Check:** Flags `VALUE_DATE_OR_CUTOFF_SHIFT` when a transfer or repayment value date/cut-off diverges from bank statement value dates or uses uncleared float instead of cleared balances.
4. **Rate, Margin & Day-Count Check:** Flags `RATE_OR_MARGIN_MISMATCH` or `DAY_COUNT_OR_ROUNDING_DRIFT` when implied daily interest steps up or down without a scheduled rate change or balance movement, or diverges from `loan_rate_schedule` and `day_count_convention`.
5. **Fee & Fine Anomaly Check:** Evaluates `FEE_DEBIT`, `FINE_DEBIT`, and `PENALTY_DEBIT` lines against `loan_fee_rules`, payment due/grace dates, and prior audit errors, recording `FEE_OR_FINE_ERROR` in `loan_audit_anomalies` along with `loan_principal_impact_cents`, `offset_cash_impact_cents`, and `knock_on_interest_microcents`.

### 4.3 Covered-Period Adjustment & Knock-On Isolation (`15/02/2027` & `01/03/2027`)
1. Compute `implied_adjustment_cents` from running balances around `posted_date` (`Bal_after - Bal_before - SameDayOtherFlows`).
2. Group adjustments by `[covered_from, covered_to)` so a refund posted on `2027-02-15` for `2027-01-01..2027-02-01` reconciles Cycle 1 (`2027-01-01..2027-02-01`) rather than masquerading as February activity.
3. In Cycle 2 (`2027-02-01..2027-03-01`), compare:
   * `counterfactual_interest_cents` (error-free baseline),
   * `expected_interest_cents` (shadow ledger with actual recorded events), and
   * `bank_charged_interest_cents` (actual bank interest debit),
   alongside `disputed_fees_fines_cents` and `uncompensated_transfer_int_cents` to surface every dollar owed.

### 4.4 Idempotent Bank Notification Dispatch
1. Generates the formal dispute notice and structured schedule artifact.
2. Inserts a `loan_bank_notifications` row using `idempotency_key = "loan:{facility_id}:notif:{audit_from}:{audit_to}:v{seq}"`.
3. Dispatches via `entry.core` / notification outbox to `delivery_channel` (`EMAIL`, `SECURE_PORTAL`, `WEBHOOK_DISPUTE_API`, or `PRINT_PACKET`) and records `delivery_status` and `sent_at`.

---

## 5. REST API & Outbox Contracts

### 5.1 Run Comprehensive Loan, Offset, Transfer & Fee Audit
`POST /api/v1/loans/{facility_id}/audits/run`
```json
{
  "audit_from": "2027-01-01",
  "audit_to": "2027-03-01",
  "detect_transfer_errors": true,
  "detect_offset_and_rate_anomalies": true,
  "auto_flag_fees_and_fines": true
}
```

### 5.2 Link an Erroneous Transfer to Its Reversal / Correction
`POST /api/v1/loans/{facility_id}/transfer-corrections`
```json
{
  "account_scope": "OFFSET_ACCOUNT",
  "affected_treasury_account_id": "acct_offset_01",
  "erroneous_event_id": "evt_20270205_xfer_err",
  "reversal_event_id": "evt_20270214_xfer_rev",
  "erroneous_amount_cents": -500000,
  "occurred_date": "2027-02-05",
  "corrected_date": "2027-02-14",
  "correction_value_date": "2027-02-14",
  "interest_compensated_cents": 0,
  "evidence_doc_id": "doc_stmt_202702",
  "notes": "Erroneous $5,000 transfer out of offset account on 05/02/2027 reversed on 14/02/2027 without back-valued interest credit"
}
```

### 5.3 Record & Link a Retroactive Bank Adjustment
`POST /api/v1/loans/{facility_id}/adjustments`
```json
{
  "event_id": "evt_20270215_adj01",
  "posted_date": "2027-02-15",
  "covered_from": "2027-01-01",
  "covered_to": "2027-02-01",
  "adjustment_category": "INTEREST_REFUND",
  "claimed_adjustment_cents": -200,
  "affects_interest_bearing_principal": true,
  "evidence_doc_id": "doc_stmt_202702",
  "notes": "Bank adjustment for 01/01/2027-01/02/2027 interest overcharge ($100 charged vs $98 expected)"
}
```

### 5.4 Dispatch Formal Error Notification to the Bank
`POST /api/v1/loans/{facility_id}/notifications/send`
```json
{
  "audit_from": "2027-01-01",
  "audit_to": "2027-03-01",
  "delivery_channel": "EMAIL",
  "recipient_address": "disputes@example-bank.example",
  "include_daily_schedule": true,
  "include_transfer_and_offset_impact": true,
  "include_fee_and_fine_impact": true,
  "include_evidence_manifest": true
}
```

**Response (`202 Accepted`):**
```json
{
  "notification_id": "notif_20270305_01",
  "facility_id": "fac_loan_001",
  "delivery_channel": "EMAIL",
  "recipient_address": "disputes@example-bank.example",
  "total_claimed_cents": 2408,
  "delivery_status": "SENT",
  "idempotency_key": "loan:fac_loan_001:notif:2027-01-01:2027-03-01:v1"
}
```

### 5.5 Outbox Event Emission to `erp.books`
* **Endpoint:** `POST /api/v1/ledger-events`
* **Header:** `Idempotency-Key: loan:{facility_id}:adj:{adjustment_id}:v1`
* **Event Types:** `LOAN_INTEREST_ADJUSTMENT_POSTED`, `LOAN_TRANSFER_ERROR_CLAIMED`, `LOAN_FEE_ANOMALY_CLAIMED`, `LOAN_FEE_ANOMALY_REFUNDED`.

---

## 6. Formal Bank Interest, Transfer, Offset, Fee & Fine Error Notification Report Template

### FORMAL NOTICE OF INTEREST, TRANSFER, OFFSET, FEE & FINE ERROR

* **To:** Dispute Resolution & Loan Operations, `[Lender Legal Name]` (`[recipient_address]`)  
* **From:** `[Borrower Legal Name(s)]`  
* **Loan Account Number:** `[XXXX-XXXX-1234]` *(Split Group: `[group_id]`)*  
* **Linked Offset Account(s):** `[XXXX-XXXX-5678]`  
* **Notice Date & ID:** `[05/03/2027]` (`[notif_20270305_01]`)  
* **Audit Window:** `01/01/2027` to `01/03/2027` (59 Accrual Days)  
* **Total Net Claimed:** **`$[24.08]`** *(illustrative: `$4.00` Cycle 2 interest variance + `$7.58` transfer error interest impact + `$12.50` erroneous/consequential fee or fine)*

#### Section 1: Executive Summary of Detected Errors
An automated daily shadow-ledger, offset, transfer, and fee-rule audit of Loan Account `[XXXX-XXXX-1234]` and linked Offset Account `[XXXX-XXXX-5678]` across `01/01/2027`–`01/03/2027` identified:

1. **Cycle 1 Interest Overcharge (`01/01/2027` – `01/02/2027`):** `[Lender Name]` debited **`$100.00`** in interest against a contractual accrual of **`$98.00`** (`+$2.00` initial overcharge).
2. **Retroactive Adjustment (`15/02/2027`) & Cycle 2 Knock-On Error (`01/02/2027` – `01/03/2027`):** On `15/02/2027`, `[Lender Name]` credited **`-$2.00`** for `01/01/2027–01/02/2027`. However, on `01/03/2027`, `[Lender Name]` debited **`$102.00`** against a contractual accrual of **`$98.00`** (`+$4.00` variance), reflecting unadjusted balance lag and/or an unfixed rate/offset configuration.
3. **Erroneous Transfer & Reversal Window (`[T1]` to `[T2]`):** A transfer of `$[5,000.00]` on `[05/02/2027]` (`T1`) was reversed on `[14/02/2027]` (`T2`). Restoring the balance on `[14/02/2027]` did not compensate for **`$[7.58]`** of lost offset / excess interest accrued across the `[9]`-day window.
4. **Erroneous / Consequential Fee or Fine & Balance/Offset Impact:** `[Lender Name]` charged **`$[12.50]`** in `[LATE_PAYMENT_FEE / PACKAGE_FEE / OVERDRAFT_FEE / FINE_DEBIT]` on `[DD/MM/YYYY]` (`[detection_reason]`), affecting `[loan principal / cleared offset balance]` and downstream interest.

#### Section 2: Period-by-Period Reconciliation Schedule

| Billing Cycle | Days | Counterfactual Interest Due | Bank Interest Debited | Bank Adjustments (with Covered Period) | Unrefunded Disputed Fees / Fines | Uncompensated Transfer Interest | Net Unresolved Variance |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| **Cycle 1:** `01/01/2027` – `01/02/2027` | 31 | `$98.00` | `$100.00` | `-$2.00` *(Posted `15/02/2027`, covered `01/01–01/02`)* | `$0.00` | `$0.00` | **`$0.00`** |
| **Cycle 2:** `01/02/2027` – `01/03/2027` | 28 | `$98.00` | `$102.00` | `$0.00` | `$[12.50]` | `$[7.58]` | **`+$[24.08]`** |
| **CUMULATIVE TOTAL** | **59** | **`$196.00`** | **`$202.00`** | **`-$2.00`** | **`$[12.50]`** | **`$[7.58]`** | **`+$[24.08]` Owed to Borrower** |

#### Section 3: Erroneous Transfer, Offset, Rate & Adjustment Proof

| Date | Event / Adjustment Narrative | Amount / Balance Impact | Covered Period / Window | Audit Finding |
| :--- | :--- | :---: | :---: | :--- |
| `01/02/2027` | Cycle 1 Interest Charged | `+$100.00` (vs. `$98.00` due) | `01/01/2027–01/02/2027` | `+$2.00` initial overcharge |
| `05/02/2027` | Erroneous Offset Debit (`Ref #T1`) | `-$5,000.00` cleared offset | `05/02/2027–14/02/2027` | Raised net interest-bearing debt for 9 days |
| `14/02/2027` | Transfer Reversal (`Ref #T2`) | `+$5,000.00` cleared offset | `05/02/2027–14/02/2027` | Principal/offset restored; **`$7.58`** interest uncredited |
| `15/02/2027` | Retroactive Interest Adjustment (`Ref #A1`) | `-$2.00` loan balance | `01/01/2027–01/02/2027` | Covers Cycle 1 overcharge only |
| `01/03/2027` | Cycle 2 Interest Charged | `+$102.00` (vs. `$98.00` due) | `01/02/2027–01/03/2027` | **`+$4.00`** Cycle 2 interest variance |

#### Section 4: Detected Fee, Fine & Operational Anomalies

| Anomaly ID | Date | Type & Scope | Fee / Fine Category | Detection Reason | Direct Amount | Loan / Offset Impact |
| :--- | :---: | :--- | :--- | :--- | :---: | :--- |
| `anom_001` | `[DD/MM/2027]` | `FEE_OR_FINE_ERROR` (`OFFSET_ACCOUNT`) | `[LATE_PAYMENT_FEE / FINE_DEBIT]` | `[PROHIBITED_OR_WAIVED / CAUSED_BY_PRIOR_BANK_ERROR]` | `$[12.50]` | Reduces cleared offset by `$[12.50]` |

#### Section 5: Day-by-Day Micro-Cent Accrual Schedule (Excerpt — Cycle 2: `01/02/2027` – `01/03/2027`)

| Date | Actual Loan Principal | Actual Cleared Offset | Counterfactual Net Debt | Rate | Daily Contractual Accrual | Bank Implied Daily Charge | Daily Variance |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| `01/02/2027` | `$485,098.00` | `$85,000.00` | `$400,098.00` | `6.15%` | `$67.413773` | `$70.165479` | `+$2.751706` |
| `05/02/2027` | `$485,098.00` | `$80,000.00` *(erroneous `-$5k`)* | `$400,098.00` | `6.15%` | `$67.413773` | `$71.007877` | `+$3.594104` |
| `14/02/2027` | `$485,098.00` | `$85,000.00` *(reversed)* | `$400,098.00` | `6.15%` | `$67.413773` | `$70.165479` | `+$2.751706` |
| `28/02/2027` | `$485,098.00` | `$84,987.50` *(after `-$12.50` fee)* | `$400,098.00` | `6.15%` | `$67.413773` | `$70.167592` | `+$2.753819` |
| **Cycle 2 Sum** | — | — | — | — | **`$98.00`** *(illustrative)* | **`$102.00`** | **`+$4.00`** |

*(Full daily schedule and SHA-256 Evidence Vault manifest attached in Appendix A & B.)*

#### Section 6: Formal Remediation Request
Please confirm in writing within **10 business days** that `[Lender Name]` has:
1. Refunded and reversed **`$[12.50]`** in erroneous/consequential fees or fines and restored any impacted loan principal or cleared offset balance, back-valued to the date charged.
2. Credited **`$[7.58]`** in interest/offset compensation for the `[05/02/2027–14/02/2027]` transfer error and **`$[4.00]`** in Cycle 2 interest overcharges, back-valued to `01/03/2027`, and confirmed rate, split, and offset rules are permanently fixed.
3. Removed any adverse arrears, late-payment, or dishonour flags triggered by these disputed items.

---

## 7. Verification & Acceptance Test Matrix

1. **Test 1 — Covered-Period Isolation:** Post `$100.00` bank interest on `2027-02-01` against `$98.00` expected for `2027-01-01..2027-02-01`; post `-$2.00` adjustment on `2027-02-15` covering `2027-01-01..2027-02-01`. Assert Cycle 1 `net_cycle_variance_cents == 0` and `audit_status == 'RESOLVED'`.
2. **Test 2 — Partial Bank Adjustment Detection:** Repeat Test 1 with a `-$1.50` bank credit on `2027-02-15`. Assert `implied_adjustment_cents == -150`, Cycle 1 `net_cycle_variance_cents == 50`, and `audit_status == 'PARTIALLY_CORRECTED'`.
3. **Test 3 — Erroneous Transfer & Reversal Window ($T_1$ to $T_2$):** Model a `-$5,000.00` offset transfer error on `2027-02-05` reversed on `2027-02-14` without back-valued interest credit; verify `affected_days_count == 9`, counterfactual without-error accrual matches unperturbed offset balance, and `uncompensated_transfer_int_cents` reflects the 9-day interest impact.
4. **Test 4 — Offset Linkage, Split-Loan & Rate/Cut-Off Anomaly Detection:** Simulate an unlinked offset account or misapplied rate change; verify `loan_audit_anomalies` flags the specific anomaly type and surfaces it in the dispute report.
5. **Test 5 — Automated Erroneous Fee/Fine Detection & Offset/Loan Balance Impact:** Ingest an erroneous `$12.50` fine/fee on a linked offset or loan account; verify `loan_audit_anomalies` records the loan/offset balance impact, rolls into `net_cycle_variance_cents`, and includes it in the dispute report.
6. **Test 6 — Idempotent Bank Notification & GL Posting:** Trigger `POST /api/v1/loans/{facility_id}/notifications/send` and outbox ledger posting twice with the same `Idempotency-Key`; assert a single notification record and a single GL journal are created.