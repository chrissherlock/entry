# Module Specification: `Entry.Loan` (`entry.loan`)

| Metadata | Details |
| :--- | :--- |
| **Document Level** | Level 4 — Canonical Module Specification |
| **Spec Standard** | [Module Specification Standard](../module-specification-standard.md) |
| **Canonical Module Key** | `entry.loan` (registry key `loans`) |
| **Codebase Path** | `apps/loans/` |
| **Canonical UI / API Mount** | `/loans` (v2 workbench `/v2/#loans`) and `/loans/api/v1/*` |
| **Governing ADRs** | [ADR-0006](../../adr/0006-control-account-enforcement-and-subledger-tie-out.md), [ADR-0008](../../adr/0008-cross-module-domain-ownership-matrix.md), [ADR-0010](../../adr/0010-transactional-outbox-and-event-delivery-lifecycle.md), [ADR-0012](../../adr/0012-per-module-rbac-and-cross-module-sod-conflict-matrix.md) |
| **Last Source Audit** | 2026-12-22 |

---

## 1. Domain Primer, Module Overview, Scope & Where It Fits

### 1.1 Plain-English Domain Primer (Zero Prior Knowledge Assumed)

A **loan** (or **debt facility**) is money borrowed from a lender (such as a bank) that must be repaid over time with **interest**. Every repayment is split into two parts:
1. **Interest** — the fee charged for borrowing the remaining balance, usually calculated **daily** on the unpaid principal and charged (capitalised or debited) monthly.
2. **Principal Reduction** — the portion of the payment that actually reduces how much you still owe.

In Australia and several Commonwealth jurisdictions, home loans and investment loans frequently include a **100% Offset Account** — a linked everyday bank account whose daily cleared balance is subtracted from the loan principal before calculating that day's interest. For example, if your mortgage balance is \$500,000 and your offset account holds \$80,000 at midnight, the bank only charges interest on \$420,000 for that day. Because banks occasionally miscalculate daily interest across rate changes, weekend transfers, or leap years, `Entry.Loan` includes a **Daily Interest & Statement Audit Engine** that independently recomputes every day's interest to the exact cent and flags any bank discrepancy.

For businesses and corporate borrowers, `Entry.Loan` also models **Debt Modifications & Refinancing** (including the **AASB 9 / IFRS 9 10% Substantial Modification Test** to decide whether a renegotiated loan is a continuation of the old debt or an extinguishment of the old debt and recognition of a new one) and **Statutory Debt Disclosures** (AASB 7 / AASB 107 Net Debt and maturity tables).

**Key Terms Glossary**
- **Principal:** The unpaid amount originally borrowed (plus any capitalised fees or interest).
- **100% Offset Account:** A transaction account linked to a loan whose end-of-day cleared balance reduces the interest-bearing principal dollar-for-dollar without permanently paying down the loan.
- **Redraw Facility:** Extra repayments made directly into a loan that the borrower can later withdraw. Under Australian tax law, redrawing funds for a private purpose permanently taints the tax deductibility of that portion of an investment loan ("mixed-purpose loan").
- **Day-Count Convention (`Actual/365` vs `Actual/365.25` vs `30/360`):** The exact formula dividing the annual interest rate into a daily rate. Australian residential mortgages almost universally use `Actual/365` (or `Actual/366` in leap years).
- **Amortisation Schedule:** A period-by-period table showing opening balance, interest charged, principal repaid, and closing balance until the loan reaches \$0.00.
- **AASB 9 10% Test:** A statutory accounting check comparing the present value of cash flows under a modified loan against the remaining cash flows of the original loan; if the difference is ≥ 10%, the original loan is derecognised.

### 1.2 Where `Entry.Loan` Fits in Entry.ERP

`Entry.Loan` is the **authoritative debt, mortgage, and offset-interest subledger**. It obtains Treasury-owned daily cleared offset balances only through Treasury's published API endpoint. Direct in-process access to a Treasury service object is prohibited. Loans sends a signed cross-module request with facility, account, ledger and entity scope. The route rejects caller-supplied balance arrays. Loans hydrates read-only Books ledger, account and journal data through published Books API endpoints. Loans computes daily interest accruals and statement audits and posts principal and interest events to `Entry.Books` via its transactional `outbox` (`loan_events_outbox`). The Tax-facing deductible and non-deductible interest summary is a declared target relationship. No verified Loan-to-Tax producer path exists yet. `Entry.Tax` has an ingestion endpoint, but no Loan client, `outbox` producer or delivery adapter exists. [#1037 AC-06](https://github.com/chrissherlock/entry/issues/1037) owns this Tax integration reconciliation.

```mermaid
flowchart LR
    TREAS["Entry.Treasury<br/>(Daily Cleared Offset<br/>Account Balances)"]
    LOAN["Entry.Loan<br/>(Facilities, Rate Periods,<br/>Daily Interest Engine &<br/>Statement Auditor)"]
    BOOKS["Entry.Books<br/>(Loan Principal Control,<br/>Interest Expense &<br/>Refinancing Journals)"]
    TAX["Entry.Tax<br/>(Deductible vs Private<br/>Interest & Redraw Taint)"]

    TREAS -->|"Published Treasury API endpoint<br/>(authorised daily-balance query)"| LOAN
    LOAN -->|"Transactional Outbox<br/>(loan.interest_accrued, loan.repayment)"| BOOKS
    BOOKS -->|"Books Event ID &<br/>Journal Entry ID Ack"| LOAN
    LOAN -.->|"Declared target only<br/>(no current producer; #1037 AC-06)"| TAX
```

### Current implementation status — cross-module edges

- **Treasury→Loans:** Loan calls Treasury's published API endpoint over HTTP even in a same-process deployment. The request uses the `loans:offset_balance:read` capability and a signed security envelope. The route rejects caller-supplied balance arrays and checks facility offset-account ownership. The business fact is daily end-of-day cleared offset-account balances, not a general cash or ledger balance.
- **Loans→Tax:** Declared target only. Tax has an ingestion receiver, but no current Loan producer or delivery adapter was located. See #1037 AC-06.
- **Loans↔Investments:** Loan reads authoritative Investments instruments through the signed `loans:hedge_instrument:read` contract. Loan persists instrument ID, version, lifecycle status, effective dates, retrieved timestamp and snapshot lineage. Unknown, wrong-scope, inactive, ineligible or not-effective instruments fail closed. See #1124.
- **Loans↔Assets:** Loan stores collateral references locally. A reference string does not establish an Assets-module interface; do not infer one for collateral that may be external to Entry.

### 1.3 Module Scope (In-Scope vs. Out-of-Scope)

| In-Scope (`Entry.Loan` Owns) | Out-of-Scope (Owned Elsewhere) |
| :--- | :--- |
| Home loans, investment mortgages, commercial term loans, and revolving credit facilities | Chart of Accounts, journal derivation, and financial statements (`Entry.Books`) |
| Variable/fixed interest rate periods, repayment frequencies, and day-count conventions | Bank statement imports, bank feeds, and cash-account reconciliation (`Entry.Treasury`) |
| 100% Offset account links and daily interest accrual recomputation to exact integer cents | Tax return preparation and CGT/income-tax lodgement (`Entry.Tax`) |
| Bank statement interest-cycle auditing, transfer-impact simulations, and payoff comparisons | Equipment/property leases and AASB 16 ROU assets (`Entry.Lease`) |
| AASB 9.3.3.2 10% modification tests, refinancing, early repayment, and AASB 7/107 Net Debt disclosures | Supplier bills and general accounts payable (`Entry.Payables`) |

---

## 2. Historical Decisions, Account Decisions & Module Domain Decisions

### 2.1 Historical & Architectural Decisions

| Reference | Decision | Rationale & Impact |
| :--- | :--- | :--- |
| `#159` | Move the Loan Audit Service into `apps/loans/` (`Entry.Loan`) | Keeps daily interest calculation, offset linking, and statement variance detection inside the authoritative debt subledger. |
| `ADR-0006` | Protect `2400` Loan Principal Payable as a control account (`owner_module_key = 'entry.loan'`) | Ensures the general ledger loan balance always ties to the sum of active facilities in `Entry.Loan`. |
| `ADR-0010` & `#496` | Adopt the destination-neutral transactional outbox with standardised recovery APIs and strict Books event acknowledgements | Guarantees idempotent posting of monthly interest accruals and repayments with replay/dead-letter visibility. |
| AASB 9 & 7/107 | Implement 10% modification testing, refinancing, and statutory Net Debt disclosure packs in `corporate-debt-service.js` | Supports both personal household mortgages and corporate treasury debt portfolios in one unified engine. |

### 2.2 Account & Ledger Decisions

`Entry.Loan` emits semantic account roles resolved by `Entry.Books`:
- `loan.borrowings_current` — canonical control role for the current portion of carrying borrowing liability. Scope is `ledger, entity` and cardinality is `1`.
- `loan.borrowings_non_current` — canonical control role for the non-current portion of carrying borrowing liability. Scope is `ledger, entity` and cardinality is `1`.
- `loan.principal_payable` — legacy module posting-mapping key that resolves to the admitted current and non-current roles according to maturity. It is not a canonical role ID or alias.
- `loan.interest_expense` (default `5600` Interest Expense)
- `loan.establishment_fee_expense` (default `5620` Borrowing Costs)
- `loan.extinguishment_gain_loss` (default `5920` Debt Modification Gain/Loss)
- `treasury.cash_at_bank` (default `1000` Cash at Bank)

### 2.3 Module Domain Decisions

1. **Daily Cleared Balance Rule:** Offset reductions use the *cleared* end-of-day balance from `Entry.Treasury`, never uncleared/pending card authorisations.
2. **Mixed-Purpose Proportion Tracking:** When a loan has both deductible (investment/business) and non-deductible (private) tranches or a private redraw occurs, `Entry.Loan` tracks the exact deductible percentage (`basis_points`) over time. This is Loan-owned calculation data; automated delivery of the resulting summary to `Entry.Tax` remains a separate, unimplemented integration tracked by #1037 AC-06.
3. **Personal vs. Business Context:** Personal books highlight **Home Loan & Offset Auditor** (tied to Discovery anchor `home_loan_mortgage`); Business books highlight **Corporate Debt Facilities, Covenants & AASB 7/107 Net Debt**.

### 2.4 Design Decisions Grounded in Completed & Active Devdocs Plans
- **Entry.Loan Remediation Blueprint** ([2026-12-15-entry_loan_remediation_plan.md](../../../devdocs/plans/completed/2026-12-15-entry_loan_remediation_plan.md)): Establishes AASB 101 Current vs. Non-Current debt reclassification, master facility & multi-tranche drawdowns, AASB 9 10% modification/refinancing engine, AASB 7/107 statutory disclosures, automated covenant monitoring, planned loan-to-hedge linkage with `Entry.Investments`, and the Collateral / PPSR Security & Guarantee register. Loan hedge links now validate authoritative Investments instruments and persist source ID, version and snapshot lineage under #1124. Controlled refresh, unlink, replacement and reconciliation preserve Loan-owned exposure calculations.
- **Bank Interest Audit Engine Spec** ([2026-12-12-technical_specification_entry_loan_bank_interest_audit_engine.md](../../../devdocs/plans/completed/2026-12-12-technical_specification_entry_loan_bank_interest_audit_engine.md)): Specifies exact daily integer-cent offset interest verification and bank statement variance diagnostics.

---

## 3. Jurisdictional & Legal Compliance Rules

| Jurisdiction | Governing Standard / Statute | Key Rules Implemented in `Entry.Loan` |
| :--- | :--- | :--- |
| **Australia (Baseline)** | **AASB 9** (*Financial Instruments*), **AASB 7 / 107** (*Disclosures*), **TR 2000/2** (ATO Redraw & Mixed-Purpose Loans) | `Actual/365` (and leap-year configurable) daily interest on `(principal − offset)`. TR 2000/2 tracks private redraw taint so repayments reduce deductible and private portions proportionally. AASB 9.3.3.2 10% present-value test for debt modifications. |
| **New Zealand** | **NZ IFRS 9**, Inland Revenue interest deductibility | Supports NZ residential/commercial interest deductibility rules and `Actual/365` daily accrual. |
| **United Kingdom** | **UK-adopted IFRS 9 / FRS 102** | Supports UK mortgage/term-loan amortisation and Section 24 finance-cost tagging for residential landlords. |
| **United States** | **ASC 470** (*Debt*) | Supports `30/360` and `Actual/360` commercial day-count conventions alongside US mortgage interest reporting tags. |
| **European Union** | **IFRS 9** | Supports EUR facilities, Euribor-linked variable rate periods, and `Actual/360` money-market conventions. |

---

## 4. Inputs, Outputs, Business Logic, Process Workflows & Lifecycle State Machines

### 4.1 Core Inputs & Outputs

- **Inputs:** Facility terms (lender, original principal, start/maturity dates, day-count convention, purpose/deductibility split), rate-period schedules (fixed/variable rates in basis points), linked `Entry.Treasury` offset account IDs, bank statement interest figures, and repayment/refinancing instructions.
- **Outputs:** Daily interest accrual schedules, bank statement audit reports (expected vs. bank-charged interest variance in cents), transfer-impact "what-if" savings reports, payoff strategy comparisons, AASB 9 10% modification assessments, AASB 7/107 Net Debt packs, and `loan.*` outbox events.

### 4.2 Precision, Rounding & Period Lock

- All principal balances, offset balances, and repayments are stored in **integer minor units (cents)**.
- Daily interest is accumulated at high fractional precision during a billing cycle and rounded to integer cents (half-up, or bank-specific truncation rule configured per facility) on the monthly interest capitalisation date, matching how retail banks charge interest.
- Outbox events respect `Entry.Books` period locks; adjustments for prior locked periods post to the earliest open period with a reference to the audited statement cycle.

### 4.3 Daily Interest Audit & Posting Workflow (UML Activity)

```mermaid
flowchart TD
    START([Monthly Statement Cycle<br/>or Ad-Hoc Recompute]) --> FETCH[Fetch Daily Cleared Offset Balances<br/>from Entry.Treasury]
    FETCH --> DAILY[For Each Calendar Day:<br/>Net Principal = max 0, Principal - Offset]
    DAILY --> RATE[Apply Active Rate Period &<br/>Day-Count Convention]
    RATE --> ACCUM[Accumulate Exact Fractional<br/>Daily Interest]
    ACCUM --> CYCLE{End of Billing Cycle?}
    CYCLE -->|No| DAILY
    CYCLE -->|Yes| ROUND[Round Accrued Interest to<br/>Integer Cents]
    ROUND --> COMPARE{Bank Statement<br/>Provided?}
    COMPARE -->|Yes| AUDIT[Compare Computed vs Bank Interest<br/>Flag Variance > Tolerance]
    COMPARE -->|No| ENQUEUE
    AUDIT --> ENQUEUE[Enqueue loan.interest_accrued<br/>to loan_events_outbox]
    ENQUEUE --> DISPATCH[Dispatch to Entry.Books &<br/>Store Journal Ack ID]
```

### 4.4 Loan Facility Lifecycle State Machine (UML State Machine)

```mermaid
stateDiagram-v2
    [*] --> DRAFT
    DRAFT --> ACTIVE : activate_and_drawdown
    ACTIVE --> RATE_REVIEW : add_rate_period
    RATE_REVIEW --> ACTIVE : apply_schedule
    ACTIVE --> MODIFIED : pass_aasb9_under_10pct
    MODIFIED --> ACTIVE : recompute_effective_rate
    ACTIVE --> REFINANCED : extinguish_over_10pct_or_switch_lender
    ACTIVE --> PAID_OFF : final_repayment_zero_balance
    ACTIVE --> DEFAULTED : mark_in_default
    DEFAULTED --> ACTIVE : cure_default
    DEFAULTED --> WRITTEN_OFF : approve_writeoff
    REFINANCED --> [*]
    PAID_OFF --> [*]
    WRITTEN_OFF --> [*]
```

---

## 5. Accounting Processes & Posting Rules

> **Source-Verified Live Audit:** See [Cross-Module Accounting Posting Rules Register](../accounting-posting-rules-register.md).

| Event Type | Trigger | Debit Account Role | Credit Account Role | Tax Treatment |
| :--- | :--- | :--- | :--- | :--- |
| `loan.drawdown` | Initial facility drawdown or redraw | `treasury.cash_at_bank` | `loan.borrowings_current` or `loan.borrowings_non_current` (Books-derived from maturity facts) | `NONE` |
| `loan.interest_accrued` | Monthly interest capitalisation | `loan.interest_expense` (`5600`) | `loan.borrowings_current` or `loan.borrowings_non_current` (Books-derived from maturity facts) | `NONE` (input-taxed financial supply) |
| `loan.repayment` | Scheduled or extra loan repayment | `loan.borrowings_current` or `loan.borrowings_non_current` (Books-derived from maturity facts) | `treasury.cash_at_bank` (`1000`) | `NONE` |
| `loan.fee_charged` | Establishment or ongoing bank fee | `loan.establishment_fee_expense` (`5620`) | `loan.borrowings_current` or `loan.borrowings_non_current` (Books-derived from maturity facts) or `treasury.cash_at_bank` | `NONE` |
| `loan.modification_extinguished` | AASB 9 ≥ 10% substantial modification | Old `loan.borrowings_current` / `loan.borrowings_non_current` (+ loss if DR) | New `loan.borrowings_current` / `loan.borrowings_non_current` (+ gain if CR) | `NONE` |

### 5.1 Loan borrowing control-role contract (#1298)

- **Admitted roles:** `loan.borrowings_current` carries the current portion due within 12 months or forced current by an unresolved covenant breach. `loan.borrowings_non_current` carries the remainder. Both are liabilities owned by `entry.loan`, non-contra, scoped by `ledger` and `entity`, with cardinality `1` per scope and effective-dated assignments.
- **Excluded candidates:** Canonical admission excludes a single combined principal role and producer `BORROWINGS_CURRENT`/`BORROWINGS_NON_CURRENT` instructions. P&L expense mappings, standalone interest-payable roles and per-facility or per-tranche control roles are also excluded.
- **Authoritative source:** Master-facility tranche schedules (`loan_tranches`, `loan_tranche_schedules`) determine carrying principal less unamortised fees and the 12-month current split. Legacy facility schedules (`loan_facilities`, `loan_daily_schedules`) remain a facility-level source only when disjoint from master facility identity. Duplicate identity fails closed.
- **Reconciliation invariant:** `loan.borrowings_current + loan.borrowings_non_current = totalCarryingCents` for the ledger and entity at the effective date. Pending delivery rows from `loan_events_outbox` adjust timing only. Mixed currency, ambiguous roles, duplicate facility identity or unexplained variance fails closed.
- **Lifecycle:** Drawdown, interest capitalisation, repayment, reclassification, modification, extinguishment, partial or full settlement, correction, reversal and closure preserve sign, currency, effective date and lineage. Reclassification moves value between the two roles without changing total carrying liability.
- **Books authority:** Books resolves both roles from its own role registry and assignments and ignores producer `journalLinesSpec`. Missing, ambiguous or identical current and non-current assignments fail closed.

---

## 6. Database Schema & Persistence Architecture

- **Database Path:** `data/apps/loans/<slug>.db` (isolated SQLite WAL database per tenant).
- **Migrations:** Forward-only via `loan_migrations`.

```mermaid
erDiagram
    LOAN_FACILITIES ||--o{ LOAN_RATE_PERIODS : has_rates
    LOAN_FACILITIES ||--o{ LOAN_OFFSET_LINKS : linked_offsets
    LOAN_FACILITIES ||--o{ LOAN_STATEMENTS : receives
    LOAN_FACILITIES ||--o{ LOAN_DAILY_SCHEDULES : computes
    LOAN_FACILITIES ||--o{ LOAN_STATEMENT_AUDITS : audited_by
    LOAN_FACILITIES ||--o{ LOAN_EVENTS_OUTBOX : emits

    LOAN_FACILITIES {
        string id PK
        string entity_id
        string ledger_id
        string lender_name
        string facility_type
        string day_count_convention
        int principal_cents
        int deductible_bps
        string currency
        string status
    }
    LOAN_RATE_PERIODS {
        string id PK
        string facility_id FK
        string effective_from
        string effective_to
        int annual_rate_bps
        string rate_type
    }
    LOAN_OFFSET_LINKS {
        string id PK
        string facility_id FK
        string treasury_account_id
        int offset_pct_bps
        string effective_from
    }
    LOAN_DAILY_SCHEDULES {
        string id PK
        string facility_id FK
        string schedule_date
        int principal_cents
        int offset_balance_cents
        int net_principal_cents
        int daily_interest_micro_cents
    }
    LOAN_STATEMENT_AUDITS {
        string id PK
        string facility_id FK
        string cycle_start
        string cycle_end
        int computed_interest_cents
        int bank_interest_cents
        int variance_cents
        string audit_status
    }
    LOAN_EVENTS_OUTBOX {
        string id PK
        string facility_id FK
        string event_type
        string idempotency_key
        string delivery_state
        string books_event_id
        string books_journal_entry_id
    }
```

---

## 7. Outbox, Inter-Module Flows & Event Contracts

- **Inbound Query (`Entry.Treasury`):** Loan calls Treasury's published `GET /api/v1/accounts/:id/daily-balances` endpoint over HTTP with a signed `loans:offset_balance:read` request. The route requires `loan_audit.manage` and a valid facility offset-account link. The route rejects `treasuryDailyBalances` in the request body and fails closed when Treasury is unavailable. Direct service-object invocation and direct Treasury database access are prohibited.
- **Inbound Books Reads (`Entry.Books`):** Loan hydrates ledger metadata, accounts and journal entries through published Books API endpoints. Loan runtime code does not receive a Books ledger facade or database handle. The initial one-way legacy migration may use the source database once under bounded provisioning authority.
- **Outbound (`loan_events_outbox` → `Entry.Books`):** Destination-neutral `outbox` delivery with exponential retry, dead-letter recovery (`#496`), and strict acknowledgement storage (`books_event_id`, `books_journal_entry_id`).
- **Declared Tax target (`Entry.Loan` → `Entry.Tax`):** Tax exposes `POST /api/v1/loan-interest-summaries/ingest` and persists purpose-lot deductibility summaries. No current Loan producer, client or `outbox` delivery path exists. Automated integration remains unimplemented and is owned by #1037 AC-06.

```mermaid
sequenceDiagram
    participant User as Operator / Scheduler
    participant Loan as Entry.Loan
    participant Treas as Entry.Treasury
    participant Books as Entry.Books

    User->>Loan: POST /loans/api/v1/audits/interest-cycle
    Loan->>Treas: GET /treasury/api/v1/accounts/:id/daily-balances (signed scope)
    Treas-->>Loan: 200 OK [ { date, cleared_balance_cents }, ... ]
    Loan->>Loan: Compute daily interest & statement variance
    Loan->>Loan: Enqueue loan.interest_accrued in loan_events_outbox
    Loan->>Books: POST /api/v1/ledger/events (Idempotency-Key)
    Books-->>Loan: 200 OK { books_event_id, books_journal_entry_id }
    Loan-->>User: 200 OK (Audit Report + Posted Journal Ref)
```

---

## 8. Permissions, Permission Sets, Capability Graph & Actor/Use-Case Diagram

### 8.1 Capability Catalogue

| Capability Key | Kind | Control Role | UI Slot / Action |
| :--- | :--- | :--- | :--- |
| `loan:facility:read` | `read` | Observer | View facilities, daily schedules, audits, and Net Debt disclosures |
| `loan:facility:create` | `write` | Maker | Create facilities, add rate periods, link offset accounts, record statements |
| `loan:facility:approve` | `approve` | Checker | Approve drawdowns, AASB 9 modifications, refinancing, and write-offs |
| `loan:audit:run` | `write` | Maker | Run interest-cycle audits, transfer-impact simulations, and payoff comparisons |
| `loan:outbox:dispatch` | `approve` | Checker | Dispatch or recover loan outbox events |

### 8.2 Actor & Use-Case Diagram (UML Use-Case)

```mermaid
flowchart LR
    MAKER(["Loan Operator<br/>(Maker)"])
    CHECKER(["Treasury / Debt<br/>Approver (Checker)"])
    AUDITOR(["Auditor /<br/>Tax Adviser"])
    TREAS(["Entry.Treasury<br/>(System Actor)"])

    subgraph LoanBoundary["Entry.Loan System Boundary"]
        UC1(("Create Facility &<br/>Maintain Rate Periods"))
        UC2(("Link 100% Offset<br/>Account"))
        UC3(("Run Daily Interest &<br/>Statement Audit"))
        UC4(("Simulate Transfer Impact<br/>& Payoff Scenarios"))
        UC5(("Approve Refinancing &<br/>AASB 9 Modification"))
        UC6(("Post Accruals & Reconcile<br/>Control Account 2400"))
        UC7(("Export AASB 7/107<br/>& Tax Interest Pack"))
    end

    MAKER --> UC1
    MAKER --> UC2
    MAKER --> UC3
    MAKER --> UC4
    CHECKER --> UC5
    CHECKER --> UC6
    AUDITOR --> UC7
    TREAS -.-> UC2
```

---

## 9. Segregation of Controls, Roles & Duties (SoD) — And How It Drives UI/UX

- **`SOD-CRIT-02`:** Module Admin cannot also hold Approver/Owner on `entry.loan`.
- **`SOD-HIGH-03`:** Loan Operator cannot override `2400` Loan Principal Payable control account directly in `Entry.Books`.
- **Two-Party / Business UI Enforcement:** Creating a refinancing/modification or write-off moves it to **Awaiting Approval**; the Maker's approve button is disabled with a clear explanation naming the required Checker role. Single-Owner (Personal) mode allows self-approval with an explicit audit marker.

---

## 10. REST API Surface & Functional Mapping

Base path: `/loans/api/v1`.

| Method & Path | Purpose | Required Capability |
| :--- | :--- | :--- |
| `GET /status` | Module health, migration version, outbox status | Authenticated |
| `GET /facilities` · `POST /facilities` | List or create loan facilities | `loan:facility:read` / `:create` |
| `POST /facilities/:id/rates` | Add effective-dated fixed or variable interest rate period | `loan:facility:create` |
| `POST /facilities/:id/offsets` | Link a `Entry.Treasury` account as a 100% (or partial) offset | `loan:facility:create` |
| `POST /facilities/:id/recompute` | Recompute daily interest and amortisation schedule | `loan:audit:run` |
| `POST /facilities/:id/statements` | Record bank statement figures for variance auditing | `loan:facility:create` |
| `POST /audits/interest-cycle` | Audit a billing cycle against bank-charged interest | `loan:audit:run` |
| `POST /audits/transfer-impact` | Simulate interest saved by moving cash into an offset account | `loan:audit:run` |
| `POST /payoff-compare` | Compare extra-repayment vs. offset vs. refinancing strategies | `loan:audit:run` |
| `POST /facilities/:id/modifications/aasb9-test` | Execute AASB 9.3.3.2 10% modification test | `loan:facility:approve` |
| `GET /disclosures/net-debt` | Generate AASB 7 / 107 Net Debt and maturity disclosure pack | `loan:facility:read` |
| `POST /outbox/enqueue` · `POST /outbox/dispatch` | Enqueue and dispatch outbox events to `Entry.Books` | `loan:outbox:dispatch` |
| `GET /reconciliation/control-balances?asOf=YYYY-MM-DD` | Tie out Loan carrying borrowing balances to the admitted current and non-current Books roles | `loan:facility:read` |

---

## 11. Common Platform Functionality & Shared Infrastructure

- Uses shared tenant/entity scoping, destination-neutral outbox recovery (`#496`), request tracing (`#172`/`#177`), and immutable audit logging.
- Participates in `personal_au_household_v1` Start Discovery via blocking anchor `home_loan_mortgage`.

---

## 12. UI/UX Architecture, ASCII Wireframes, Role-to-UI Mapping & Form Contracts

![Entry.Loan v2.0 Daintree Workbench Wireframe](wireframes/entry-loan/workbench.svg)

> **Wireframe Callouts:** **①** Role-gated primary CTAs (open full-page inline forms, never cramped modals) · **②** Concise 3-KPI headline strip · **③** Governance & Segregation of Duties control banner.

### 12.1 Workbench Layout (`/v2/#loans`)

```text
+---------------------------------------------------------------------------------+
| Entry.Loan   [v2.0 Daintree]                                  [+ New Facility]  |
| Mortgages, corporate debt, 100% offset accounts & daily interest auditing.      |
+---------------------------------------------------------------------------------+
|  [ TOTAL PRINCIPAL ]     [ LINKED OFFSET ]         [ MONTHLY INTEREST ]         |
|  $640,000.00             $112,450.00               $2,742.18                    |
+---------------------------------------------------------------------------------+
|  Facilities  |  Offset & Interest Audit  |  Payoff Simulator  |  Disclosures    |
|  ==========                                                                     |
|  FACILITY           LENDER     RATE    PRINCIPAL      OFFSET        STATUS      |
|  Home Mortgage      CBA        6.14%   $640,000.00    $112,450.00   Active      |
+---------------------------------------------------------------------------------+
```

### 12.2 Role-to-UI Mapping

| Role | Visible Tabs | Actions |
| :--- | :--- | :--- |
| **Maker (Operator)** | Facilities, Offset & Interest Audit, Payoff Simulator, Disclosures | `+ New Facility`, `Add Rate Period`, `Link Offset`, `Run Statement Audit` |
| **Checker (Approver)** | All tabs | `Approve Modification / Refinance`, `Post Interest Accrual` |
| **Auditor / Observer** | All tabs (read-only) | `Export Audit Report`, `Download AASB 7/107 Pack` |

### 12.3 Inline Form Contract: New Loan Facility

| Field | Type & Constraints | Validation & Behaviour |
| :--- | :--- | :--- |
| `lender_name` | Text (required, 2–120 chars) | Bank or financier name. |
| `facility_type` | Enum (`HOME_LOAN`, `INVESTMENT_MORTGAGE`, `TERM_LOAN`, `REVOLVING_LINE`) | Controls Personal vs. Corporate disclosure grouping. |
| `principal_cents` | Currency input (> 0) | Stored in integer cents. |
| `annual_rate_bps` | Percentage input (converted to bps, e.g. `6.14%` → `614`) | Creates initial `loan_rate_periods` row. |
| `day_count_convention` | Enum (`ACTUAL_365`, `ACTUAL_366_LEAP`, `ACTUAL_360`, `30_360`) | Defaults to `ACTUAL_365` for AU/NZ/UK. |
| `deductible_bps` | Percentage (`0%`–`100%`) | Defaults to `0%` for `HOME_LOAN`, `100%` for `INVESTMENT_MORTGAGE` / `TERM_LOAN`. |

---

## 13. Failure Modes, Error Catalogue & Operational Diagnostics

| Error Code | HTTP | Cause | Operator / Recovery Action |
| :--- | :---: | :--- | :--- |
| `LOAN_OFFSET_TREASURY_UNAVAILABLE` | `503` | `Entry.Treasury` daily-balance endpoint timed out or unreachable | Retry recompute once Treasury is healthy; never assume \$0 offset silently. |
| `LOAN_RATE_GAP_DETECTED` | `422` | Requested audit window contains calendar dates with no active rate period | Add the missing effective-dated rate period before running the audit. |
| `LOAN_STATEMENT_VARIANCE_EXCEEDED` | `200` (flagged) | Computed interest differs from bank statement beyond tolerance (default ±\$0.05) | Inspect day-by-day drilldown for value-date mismatches or bank calculation errors. |
| `LOAN_CONTROL_TIE_OUT_MISMATCH` | `409` | Loan carrying borrowing balances differ from Books current plus non-current role balances | Inspect pending/dead-lettered outbox events and role assignments in Reconciliation before posting adjustments. |

---

## 14. Test & Verification Matrix

| Test Layer | Suite / File Focus | Key Assertions |
| :--- | :--- | :--- |
| **Unit — Daily Interest Engine** | `interest-engine.js`, `loan-audit-engine.js` | Exact daily interest across leap years, mid-cycle rate changes, and 100% offset balances. |
| **Unit — Corporate Debt** | `corporate-debt-service.js` | AASB 9.3.3.2 10% modification threshold, refinancing extinguishment, AASB 7/107 Net Debt schedules. |
| **Integration — Treasury & Books** | `loan-audit-service.js`, `outbox-dispatcher.js` | Consumes Treasury daily balances; posts idempotent `loan.interest_accrued` / `loan.repayment` with Books ack IDs. |
| **Architecture & SoD** | `test/architecture/module-registry/*` | Control account ownership (`entry.loan`) and `ADR-0012` SoD conflict enforcement. |

---

## 15. Non-Goals, Boundaries & Future Extension Points

- **Non-Goals:** `Entry.Loan` does not originate bank loans, initiate direct debit pulls, or perform credit-bureau underwriting.
- **Extension Points:** Automated RBA/central-bank cash-rate feed alerts, syndicated multi-lender participation tranches, and interest-rate swap hedge effectiveness tracking under AASB 9.

---

## 16. Document History

| Version | Date | Summary of Changes | Reference |
| :--- | :--- | :--- | :--- |
| `0.1` | `2026-12-14` | Initial canonical Level 4 module specification for Entry.Loan. | `7f824254` |
| `0.2` | `2026-12-20` | Audited cross-module posting rules for loan interest accrual and repayments. | `#227`, `6917cc96` |
| `1.0` | `2026-12-22` | Upgraded to the Entry.ERP Module Specification Standard (16-section target contract, 6-diagram UML suite, metadata table, and Document History). | `2186e19c`, `318babf7` |
| `1.1` | `2026-12-22` | Embedded Daintree v2 SVG wireframe in Section 12 and enriched Section 2.4 with design decisions from completed/active `devdocs/plans/` blueprints. | `main` |

### Books v1 event payload schema registrations (#1275)

The Books receiver's immutable v1 payload artifacts for Loans are published in `src/models/shared/books-ledger-event-schemas/treasury-and-loans.js`. The producer-backed contracts preserve the current drawdown, undrawn commitment-fee accrual, repayment split, liability reclassification and loan modification facts. `LOAN_INTEREST_ADJUSTED` remains a receiver-vocabulary declaration only, with an empty producer list and no invented required fields. The aggregate registry is now wired to the production receiver, which selects only the ACTIVE exact event/version registration. The receiver-only declaration remains distinct from a verified Loan producer.

| Event | Producer status | Payload boundary |
|---|---|---|
| `LOAN_OPENING_RECORDED` | PARTIAL | Facility/tranche, amount, establishment fee and original EIR |
| `LOAN_INTEREST_ACCRUED` | PARTIAL | Current undrawn commitment-fee facts: facility, fee, days and undrawn limit |
| `LOAN_REPAYMENT_POSTED` | PARTIAL | Total amount with principal/interest split |
| `LOAN_INTEREST_ADJUSTED` | DECLARED_ONLY | No verified producer; receiver-observed open-object boundary only |
| `LOAN_LIABILITY_RECLASSIFIED` | IMPLEMENTED | Reclassification totals and existing `journalLinesSpec[]` descriptors (producer facts, not journal authority) |
| `LOAN_MODIFIED_OR_EXTINGUISHED` | IMPLEMENTED | Tranche modification/extinguishment and maturity-split valuation facts |

## Loan accounting event contract (#1112)

- `LOAN_LIABILITY_RECLASSIFIED` uses immutable schema version 1. Books resolves `loan.borrowings_current` and `loan.borrowings_non_current` for the ledger and entity scope. Books ignores producer `journalLinesSpec`. The journal debits non-current and credits current. Books applies `autoReverseDate` as an auto-reversal entry.
- `LOAN_MODIFIED_OR_EXTINGUISHED` uses immutable schema version 3 with explicit carrying, derecognition, recognition, settlement and gain or loss cents plus current and non-current maturity splits. Books posts to both admitted borrowing roles and validates the accounting equation. Version 2 remains a legacy compatibility contract; version 1 is rejected.
- Material Loan modifications and early repayments require a distinct checker approval. Self-approval is rejected with `LOAN_SELF_APPROVAL_FORBIDDEN` unless an explicitly governed single-owner exception is implemented.
- Producer routes require a stable `Idempotency-Key`. Operation rows and the outbox enforce same-key replay and changed-payload rejection. The outbox persists an event version and canonical payload fingerprint.
- Control-balance output includes `LOAN_PRINCIPAL_CURRENT` and `LOAN_PRINCIPAL_NON_CURRENT` in addition to total `LOAN_PRINCIPAL`.

## Acceptance traceability matrix (#1033)

- `AC-01`: this specification, `src/models/shared/module-registry.js`, `docs/specs/accounting-posting-rules-register.md` and `test/integration/cross-module/loan-books-posting-contract.test.js`.
- `AC-02`: `test/integration/modules/loans/loan-audit-service.test.js` covers facility creation, rate periods, schedule recomputation and what-if; `test/integration/modules/loans/loan-remediation-tier1.test.js` covers drawdown, repayment, refinancing, modification, early payoff, fee write-off and closure.
- `AC-03`: `test/unit/modules/loans/loan-audit-engine.test.js` covers offsets, caps, rate changes, leap years, cutoff and statement classifications; `test/unit/modules/loans/loan-interest-audit-engine.test.js` covers micro-cent accrual, rounding and 30/360 day rules.
- `AC-04`: `test/unit/modules/loans/loan-audit-engine.test.js` covers variance classification; `test/integration/modules/loans/loan-audit-service.test.js` covers statement reconciliation and durable correction history.
- `AC-05`: `test/integration/cross-module/layer2-treasury-loan-lease-integration.test.js` covers opening and accrual dispatch; `test/integration/modules/loans/loan-outbox-reconciliation.test.js` covers outbox lifecycle; `test/integration/cross-module/loan-books-posting-contract.test.js` covers reclassification, modification and extinguishment.
- `AC-06`: `test/integration/modules/loans/loan-remediation-tier1.test.js` covers below-threshold and substantial modification, gain/loss, fee write-off, approval boundaries and persisted evidence; `test/integration/cross-module/loan-books-posting-contract.test.js` covers v3 maturity-split accounting facts and replay conflicts.
- `AC-07`: `test/integration/modules/loans/loan-remediation-tier1.test.js` covers AASB 7 maturity buckets, AASB 107 roll-forward, net debt and payoff; `test/unit/modules/loans/loan-interest-audit-engine.test.js` covers transfer impact and repayment strategy simulation.
- `AC-08`: `test/integration/modules/loans/loan-boundary-scope-and-treasury-api.test.js` and `test/integration/cross-module/layer2-treasury-loan-lease-integration.test.js` cover scoped controls and API-only Treasury and Books boundaries.

## Loan hedge instrument contract (#1124)

- **Direction:** Loan reads Investments instrument detail over signed HTTP. Investments never writes Loan tables.
- **Authority:** Producer `entry.loans` uses capability `loans:hedge_instrument:read` for recipient `entry.investments`. Closed #1104 and #1102/#1103 govern security, provenance and audit.
- **Required instrument facts:** instrument ID, book/entity scope, ticker, instrument type, lifecycle status, version, effective dates, currency and name.
- **Eligibility:** Accepted hedge types are `INTEREST_RATE_SWAP`, `CROSS_CURRENCY_SWAP`, `INTEREST_RATE_CAP`, `INTEREST_RATE_FLOOR` and `OTHER_HEDGE`. Only `ACTIVE` instruments effective on the hedge date are accepted.
- **Persistence:** `loan_hedge_links` persists `investments_instrument_id`, `instrument_version`, lifecycle status, effective dates, retrieved timestamp, snapshot JSON, actor, correlation ID and operation key.
- **Lifecycle:** `POST /api/v1/tranches/:id/hedges` validates the instrument and requires an idempotency key. `POST .../refresh` updates the snapshot. `POST .../unlink` marks the link unlinked. A replacement link marks the old link replaced without deletion. `GET /api/v1/reconciliations/hedge-instruments` classifies missing, inactive, wrong-scope, version-changed and stale links.
- **Failure behaviour:** Missing snapshot, ineligible type, non-active status, wrong book scope, non-effective dates, unavailable Investments service and idempotency conflicts fail closed. No existing link is rewritten or deleted automatically.
