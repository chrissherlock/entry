# Module Specification: `Entry.Lease` (`entry.lease`)

| Metadata | Details |
| :--- | :--- |
| **Document Level** | Level 4 — Canonical Module Specification |
| **Spec Standard** | [Module Specification Standard](../module-specification-standard.md) |
| **Canonical Module Key** | `entry.lease` (registry key `leases`) |
| **Codebase Path** | `apps/leasing/` |
| **Canonical UI / API Mount** | `/leasing` (v2 workbench `/v2/#leasing`) and `/leasing/api/v1/*` (legacy compatibility adapter `/leases` under `ADR-0011`) |
| **Governing ADRs** | [ADR-0006](../../adr/0006-control-account-enforcement-and-subledger-tie-out.md), [ADR-0008](../../adr/0008-cross-module-domain-ownership-matrix.md), [ADR-0010](../../adr/0010-transactional-outbox-and-event-delivery-lifecycle.md), [ADR-0011](../../adr/0011-canonical-lease-module-consolidation.md), [ADR-0012](../../adr/0012-per-module-rbac-and-cross-module-sod-conflict-matrix.md) |
| **Companion Domain Specs** | [Leasing Domain Model](../leasing-domain-model.md) · [Leasing Accounting Profiles](../leasing-accounting-profiles.md) · [Australian Employee-Vehicle Tax, FBT & RFBA](../australian-employee-vehicle-fbt-rfba.md) |
| **Last Source Audit** | 2026-12-22 |

---

## 1. Domain Primer, Module Overview, Scope & Where It Fits

### 1.1 Plain-English Domain Primer (Zero Prior Knowledge Assumed)

A **lease** is a legally binding contract in which one party (the **Lessor**, who owns an asset such as an office building, delivery truck, or excavator) grants another party (the **Lessee**) the right to control and use that asset for an agreed period of time in exchange for periodic payments.

Under modern accounting standards (**AASB 16** in Australia, **IFRS 16** internationally, **ASC 842** in the US), a business that rents an office or vehicle for more than 12 months can no longer hide that commitment off its balance sheet as simple monthly rent. Instead, on day one of the lease, the business must recognise two matching items on its balance sheet:
1. A **Right-of-Use (ROU) Asset** — representing the economic value of being allowed to use the asset over the lease term, which is then amortised (gradually expensed) each month.
2. A **Lease Liability** — representing the **present value** (today's discounted value, using an interest rate) of all future lease payments the business is legally obligated to pay. Each monthly payment is split into **Interest Expense** (the cost of financing) and a **Principal Reduction** of the lease liability.

`Entry.Lease` also supports **Employee-Vehicle & Novated Lease Packaging** — an Australian arrangement where an employee leases a personal vehicle, and the employer, employee, and financier sign a three-way **Deed of Novation** so the employer deducts lease and running costs from the employee's salary (a mix of pre-tax and post-tax dollars) and remits them to a packaging provider. Crucially, calling an agreement a "novated lease" is a *commercial label*, not an accounting conclusion: whether the employer merely acts as a payroll conduit (`CONDUIT_PAYROLL_ONLY`), becomes the accounting lessee (`EMPLOYER_LESSEE`), or sits in a head-lease/sublease (`HEAD_LEASE_AND_SUBLEASE`) must be determined from documented legal facts and approved by a qualified reviewer.

**Key Terms Glossary**
- **Lessor / Lessee:** The legal owner granting use (Lessor) and the party receiving the right to use the asset (Lessee).
- **Right-of-Use (ROU) Asset:** An intangible-like balance-sheet asset equal to the initial lease liability plus initial direct costs and prepayments, less lease incentives.
- **Incremental Borrowing Rate (IBR):** The interest rate the lessee would have to pay to borrow funds of a similar term and security to buy a similar asset, used to discount future lease payments when the rate implicit in the lease is not readily determinable.
- **Remeasurement / CPI Escalation:** Recalculating the lease liability and ROU asset mid-term when rent increases by Consumer Price Index (CPI), a market review occurs, or the lessee decides to exercise an extension option.
- **Novated Packaging Profile:** An employer/employee/provider operational account that holds one or more vehicle deeds, payroll deduction instructions, and a running-cost **packaging pool** balance.
- **Residual Value (Balloon Payment):** The statutory minimum lump sum owed at the end of a novated lease term (regulated in Australia by ATO residual percentage tables based on lease term in years).
- **ECM (Employee Contribution Method):** Making post-tax salary deductions equal to the taxable value of a car fringe benefit so the employer's Fringe Benefits Tax (FBT) liability is reduced to zero.
- **RFBA (Reportable Fringe Benefits Amount):** The grossed-up taxable value of fringe benefits reported on an employee's annual income statement when benefits exceed the statutory threshold.

### 1.2 Where `Entry.Lease` Fits in Entry.ERP

`Entry.Lease` is the **authoritative leasing and employee-vehicle subledger**. It owns contracts, assets, contractual payment schedules, evidence-backed accounting classifications, AASB 16/IFRS 16/ASC 842 measurement schedules, and novated packaging profiles/deeds. It never writes directly to `Entry.Books` tables; instead, it emits signed, idempotent financial events through its transactional outbox (`outbox_events`) and consumes signed deduction acknowledgements from `Entry.Pay` via its durable inbox.

```mermaid
flowchart LR
    subgraph Upstream["Upstream & Peer Modules"]
        PAY["Entry.Pay<br/>(Actual Deduction<br/>Acknowledgements)"]
        TREAS["Entry.Treasury<br/>(Bank Payment &<br/>Statement Evidence)"]
        ASSETS["Entry.Assets<br/>(Owned Fixed Assets<br/>vs ROU Boundary)"]
    end

    LEASE["Entry.Lease<br/>(Contracts, Classifications,<br/>ROU/Liability Schedules &<br/>Novated Packaging Subledger)"]

    subgraph Downstream["Authoritative Ledger & Tax"]
        BOOKS["Entry.Books<br/>(ROU Asset, Lease Liability,<br/>Interest, Amortisation &<br/>Approved Opening Journals)"]
        TAX["Entry.Tax<br/>(FBT, RFBA & GST<br/>Workpaper Inputs)"]
    end

    PAY -->|"Signed PAYROLL_DEDUCTION_ACKNOWLEDGED"| LEASE
    TREAS -->|"Signed PROVIDER_REMITTANCE_ACKNOWLEDGED / REVERSED<br/>(bank evidence + Books acknowledgement)"| LEASE
    LEASE -->|"Transactional Outbox<br/>(lease.* events)"| BOOKS
    BOOKS -->|"Ledger Event ID &<br/>Journal Entry ID Ack"| LEASE
    LEASE -->|"FBT / RFBA / ECM<br/>operational facts"| TAX
    ASSETS -.->|"Asset ownership boundary"| LEASE
```

### 1.3 Module Scope (In-Scope vs. Out-of-Scope)

| In-Scope (`Entry.Lease` Owns) | Out-of-Scope (Owned Elsewhere) |
| :--- | :--- |
| Commercial & equipment lease contracts (lessee and lessor), legal terms, options, and parties | Chart of Accounts, account-role mapping, journal derivation, and period locks (`Entry.Books`) |
| Evidence-backed accounting classification assessments (effective-dated, immutable once approved) | Executing employee pay runs, PAYG withholding, and Superannuation Guarantee (`Entry.Pay`) |
| AASB 16 / IFRS 16 / ASC 842 measurement schedules (present value, interest, ROU amortisation, CPI remeasurement) | Bank statement imports, ABA payment files, and bank reconciliation (`Entry.Treasury`) |
| Commercial lease modifications, early terminations, casualty/write-offs, and compliance/credit reviews | Owned fixed-asset depreciation and capital-gains registers (`Entry.Assets`) |
| Employee-vehicle agreements, novated deeds, multi-deed packaging profiles, deduction instructions, and pool transactions | Final FBT/BAS return lodgement and statutory tax filings (`Entry.Tax`) |
| ATO residual value calculations, payout/settlement facts, and subledger-to-Books control reconciliation | General supplier bills unrelated to lease schedules (`Entry.Payables`) |

---

## 2. Historical Decisions, Account Decisions & Module Domain Decisions

### 2.1 Historical & Architectural Decisions

| Reference | Decision | Rationale & Impact |
| :--- | :--- | :--- |
| `ADR-0011` | Consolidate commercial leasing and novated leasing under canonical `Entry.Lease` (`apps/leasing/`, `/leasing/api/v1/*`) with `/leases` retained as a deprecated compatibility adapter | Eliminates split subledgers while keeping personal novated users on the canonical Leasing workbench (`#555`). |
| `ADR-0010` & `#230` | All financial postings travel via a transactional outbox with separate storage of `outbox_id`, `books_event_id`, and `books_journal_entry_id` | Prevents silent double-posting and enables exact linked reversals referencing the original Books event ID. |
| `#512`, `#523`, `#528` | Separate legal wrapper (full/split/partial novation) from employer accounting classification (`CONDUIT_PAYROLL_ONLY`, `EMPLOYER_LESSEE`, `HEAD_LEASE_AND_SUBLEASE`) using immutable, approved, effective-dated assessments | A "novated lease" label is never an accounting conclusion; material reclassifications require an approved successor assessment rather than in-place mutation. |
| `#402` & `#508` | Profile-level deductions and packaging-pool movements belong to the **Packaging Profile** (with optional deed attribution), never duplicated across deeds; termination accounting is fact-specific with no universal wash-up journal | Prevents double-counting when one employee packages two vehicles; clearing balances must be reconciled rather than forcibly zeroed. |
| `#531` & `#541` | Remove uncontracted pool-to-Books shortcuts and introduce a signed `Payroll → Leasing` deduction acknowledgement inbox | The signed acknowledgement confirms an actual withheld component only. It does not credit the operational profile pool or create a Books journal; any profile-pool movement is a separate evidenced operational event. |

### 2.2 Account & Ledger Decisions

`Entry.Lease` never hardcodes chart-of-account numbers in business logic. All postings reference semantic **account roles** resolved by `Entry.Books`:
- **Commercial Lessee Roles:** `lease.rou_asset` (e.g. `1550` Right-of-Use Asset), `lease.rou_accum_amortisation` (`1555`), `lease.liability_current` (`2410`), `lease.liability_non_current` (`2420`), `lease.interest_expense` (`5610`), `lease.amortisation_expense` (`5710`), `lease.termination_gain_loss` (`5910`).
- **Novated opening-balance roles:** `NOVATED_PACKAGING_POOL` is the fixed profile-wide opening-pool **asset** control role; `NOVATED_RESIDUAL_ASSET` is an asset role selected per deed only where approved. The historical chart code `1260` is context, not role identity or a universal default.
- **Payroll liability boundary:** `PRETAX_PACKAGING_CLEARING` is a Payroll-owned liability mapping key, not a Leasing role. `lease.novated_payroll_clearing` and `lease.novated_pool_clearing` are unsupported legacy labels and must not be aliased to either asset or Payroll liability roles. Operational profile-pool rows do not inherently represent a GL asset or liability.
- **Other role:** `lease.gst_input_credit` (`1150`) remains subject to the approved Books tax-role contract.
- **Control Account Enforcement (`ADR-0006`):** `lease.rou_asset`, `lease.liability_current`, and `lease.liability_non_current` are marked `owner_module_key = 'entry.lease'` in `Entry.Books`, blocking manual journal overrides outside approved break-glass controls.

### 2.3 Module Domain Decisions

1. **Fail Closed on Ambiguity:** If a legal structure, accounting classification, tax treatment, or event contract is unsupported or unapproved, `Entry.Lease` preserves a safe draft and refuses to post or execute irreversible transitions.
2. **Contractual vs. Accounting vs. Cash Schedules:** Three distinct schedules exist and are never conflated — contractual obligations (what the contract says), accounting measurement (present-value interest/amortisation), and actual cash/pool movements (what was actually withheld or paid).
3. **Personal vs. Business Visibility:** Personal tenants surface **Novated Leases** inside `Entry.Lease` (`#555`); Business tenants surface **Commercial & Equipment Leases** alongside **Employer Novated Packaging Administration** when enabled.

### 2.4 Design Decisions Grounded in Completed & Active Devdocs Plans
- **ERP Leasing Remediation Blueprint** ([2026-12-15-erp_leasing_remediation_plan.md](../../../devdocs/plans/completed/2026-12-15-erp_leasing_remediation_plan.md)): Codifies Tier 1 AASB 16 compliance (Current vs. Non-Current liability reclassification, full contract modification engine, complete initial ROU asset valuation formula, and statutory disclosure pack) alongside Tier 2 sublease/lessor accounting and AASB 121 foreign-currency lease remeasurement.
- **Novated Mid-Term Onboarding** ([2026-12-09-novated_lease_ui_mid_term_onboarding_plan.md](../../../devdocs/plans/completed/2026-12-09-novated_lease_ui_mid_term_onboarding_plan.md)): Defines profile-scoped mid-term opening-balance migration workflows without fabricating historical payroll deductions.

---

## 3. Jurisdictional & Legal Compliance Rules

| Jurisdiction | Governing Standard / Statute | Key Rules Implemented in `Entry.Lease` |
| :--- | :--- | :--- |
| **Australia (Baseline)** | **AASB 16** (*Leases*), **FBTAA 1986** (FBT/RFBA/ECM), **ATO TD 93/142** (residual tables), **GST Act 1999** | Single lessee model (ROU asset + lease liability) with short-term (≤ 12 months) and low-value (< AUD \$7,500) practical expedients. ATO statutory residual percentages (e.g. 1 yr = 65.63%, 2 yr = 56.25%, 3 yr = 46.88%, 4 yr = 37.50%, 5 yr = 28.13%). EV FBT exemption (Treasury Laws Amendment — Electric Car Discount) tracks RFBA even when FBT payable is \$0. GST on novated running costs capped at luxury car limit where applicable. |
| **New Zealand** | **NZ IFRS 16**, Inland Revenue FBT | Aligns with IFRS 16 single lessee model; NZ FBT quarters and 15% GST treatment via effective-dated tax rules. |
| **United Kingdom** | **UK-adopted IFRS 16 / FRS 102**, HMRC BiK | Supports IFRS 16 ROU/liability schedules; employee car Benefit-in-Kind (BiK) tracked as jurisdictional tax metadata. |
| **United States** | **ASC 842** (*Leases*) | Dual classification model (**Finance Lease** vs. **Operating Lease**): Operating leases retain straight-line single lease cost while still recognising ROU asset and lease liability on balance sheet. |
| **European Union** | **IFRS 16** (EU-endorsed) | Single lessee model with EUR currency support and VAT input-credit flags per jurisdiction profile. |

---

## 4. Inputs, Outputs, Business Logic, Process Workflows & Lifecycle State Machines

### 4.1 Core Inputs & Outputs

- **Inputs:** Lease contract terms (commencement date, term, payment frequency, fixed/variable/CPI escalation, purchase/extension options, IBR/implicit rate), legal party records, asset descriptors, classification evidence packets, novated deed & ATO residual inputs, signed `PAYROLL_DEDUCTION_ACKNOWLEDGED` messages, and modification/termination instructions.
- **Outputs:** Discounted present-value measurement schedules (exact integer cents), monthly interest & ROU amortisation accruals, CPI remeasurement deltas, declared future novated deduction instructions for `Entry.Pay` (not currently wired), packaging-pool statements, FBT/RFBA/ECM workpaper extracts, and idempotent `lease.*` outbox events.

### 4.2 Precision, Rounding & Period Lock

- All monetary amounts are stored as **signed integer minor units (cents)**.
- Present-value discounting uses high-precision arithmetic during schedule generation and allocates any 1-cent rounding residual to the final period so that the sum of principal reductions equals the exact initial lease liability to the cent.
- Posting effective dates are checked against `Entry.Books` open accounting periods; backdated modifications into a closed period must post their catch-up adjustment on the first day of the next open period.

### 4.3 End-to-End Lease & Novated Process Workflow (UML Activity)

```mermaid
flowchart TD
    START([Draft Contract or<br/>Novated Agreement Created]) --> EVIDENCE[Attach Legal Deed, Asset Facts<br/>& Classification Evidence]
    EVIDENCE --> CLASSIFY[Assessor Proposes<br/>Accounting Classification]
    CLASSIFY --> APPROVE{Independent Checker<br/>Approves Classification?}
    APPROVE -->|Rejected| REVISE[Return to Draft with<br/>Audit Reason]
    REVISE --> EVIDENCE
    APPROVE -->|Approved| MODE{Product &<br/>Accounting Mode?}

    MODE -->|Commercial / Employer Lessee| MEAS[Generate AASB 16 / ASC 842<br/>ROU & Liability Schedule]
    MEAS --> COMMENCE[Emit lease.commenced<br/>Outbox Event to Books]
    COMMENCE --> MONTHLY[Monthly Interest & ROU<br/>Amortisation Cycle]
    MONTHLY --> MOD{Modification, CPI<br/>or Termination?}
    MOD -->|CPI / Extension| REMEAS[Remeasure Liability & ROU<br/>Emit lease.remeasured]
    REMEAS --> MONTHLY
    MOD -->|Termination / Expiry| TERM[Fact-Specific Derecognition<br/>Emit lease.terminated]
    MOD -->|Continue| MONTHLY

    MODE -->|Novated Conduit| INSTR[Publish Deduction Instructions<br/>to Entry.Pay]
    INSTR --> WAITACK[Wait for Signed<br/>PAYROLL_DEDUCTION_ACKNOWLEDGED]
    WAITACK --> POOL[Record Profile Packaging-Pool<br/>Funding & Provider Remittance]
    POOL --> ENDNOV{Deed Payout /<br/>Expiry / Write-Off?}
    ENDNOV -->|Continue| WAITACK
    ENDNOV -->|Settle| SETTLE[Record Residual Payout &<br/>Reconcile Clearing Balance]
```

### 4.4 Contract & Classification Lifecycle State Machine (UML State Machine)

```mermaid
stateDiagram-v2
    [*] --> DRAFT
    DRAFT --> PENDING_APPROVAL : submit_for_approval
    PENDING_APPROVAL --> DRAFT : reject_with_reason
    PENDING_APPROVAL --> ACCEPTED : approve_classification
    ACCEPTED --> ACTIVE : commence_lease
    ACTIVE --> SUSPENDED : suspend_payments
    SUSPENDED --> ACTIVE : resume_lease
    ACTIVE --> MODIFIED : approve_modification_or_cpi
    MODIFIED --> ACTIVE : post_remeasurement
    ACTIVE --> TERMINATION_INITIATED : initiate_early_termination
    TERMINATION_INITIATED --> REVERTED : cancel_termination
    REVERTED --> ACTIVE : restore_schedule
    TERMINATION_INITIATED --> TERMINATED : settle_and_derecognise
    ACTIVE --> EXPIRED : complete_final_period
    ACTIVE --> CASUALTY_WRITEOFF : approve_total_loss_writeoff
    TERMINATED --> [*]
    EXPIRED --> [*]
    CASUALTY_WRITEOFF --> [*]
```

---

## 5. Accounting Processes & Posting Rules

> **Source-Verified Live Audit:** Producer implementation status and live `Entry.Books` handler coverage are tracked in the [Cross-Module Accounting Posting Rules Register](../accounting-posting-rules-register.md).

| Event Type | Trigger | Debit Account Role | Credit Account Role | Tax Treatment |
| :--- | :--- | :--- | :--- | :--- |
| `lease.commenced` | Commercial or `EMPLOYER_LESSEE` lease activation | `lease.rou_asset` (PV + direct costs − incentives) | `lease.liability_current` + `lease.liability_non_current` (PV of payments) | `NONE` |
| `lease.interest_accrued` | Monthly effective-interest accrual | `lease.interest_expense` | `lease.liability_current` | `NONE` |
| `lease.amortisation_posted` | Monthly ROU asset amortisation | `lease.amortisation_expense` | `lease.rou_accum_amortisation` | `NONE` |
| `lease.payment_settled` | Contractual lease payment settled | `lease.liability_current` (+ `lease.gst_input_credit` if taxable) | `treasury.cash_at_bank` (or `payables.ap_control`) | `GST_INPUT` (where applicable) |
| `lease.remeasured` | Approved CPI escalation or term/option change | `lease.rou_asset` (increase) or `lease.liability_*` (decrease) | `lease.liability_*` (increase) or `lease.rou_asset` (decrease) | `NONE` |
| `lease.terminated` | Approved early termination / derecognition | `lease.liability_*` + `lease.rou_accum_amortisation` (+ loss if DR) | `lease.rou_asset` (+ gain if CR) | `NONE` |
| `LEASE_NOVATED_OPENING_RECORDED` | Approved profile-scoped opening balance migration | `NOVATED_PACKAGING_POOL` asset plus each approved deed-specific `NOVATED_RESIDUAL_ASSET` | `Opening Balance Equity` (explicit account ID; credit for total opening assets) | `NONE` |
| `LEASE_NOVATED_OPENING_REVERSED` | Approved reversal linked to the original opening event | `Opening Balance Equity` (exact inverse of original credit) | `NOVATED_PACKAGING_POOL` and original deed-specific `NOVATED_RESIDUAL_ASSET` lines (exact inverse) | `NONE` |

**Novated event boundary:** `PAYROLL_DEDUCTION_ACKNOWLEDGED` is not a Books posting event and does not move the operational profile pool. The signed schema-v1 `PROVIDER_REMITTANCE_ACKNOWLEDGED` / `PROVIDER_REMITTANCE_REVERSED` Treasury→Leasing delivery and receiver are implemented. The receiver requires the purpose-specific `entry.treasury` HMAC signature, a matching server-derived Treasury module GUID, exact entity/ledger headers and a valid event envelope. It rejects missing signatures, wrong module identity, tampered payloads and scope changes. Duplicate valid delivery returns the original inbox event identity for idempotent replay. Treasury emits these events only after the payment has a matched bank-statement line, a cleared Treasury `PAYMENT` transaction and persisted Books event/journal IDs. The supported statement-backed paths now produce `TREASURY_PROVIDER_PAYMENT_POSTED` and persist real Books identifiers before settlement. The provider PAYMENT-to-Books-to-Leasing chain is implemented. Provider return bank `RECEIPT` cash posting remains a separate Treasury receipt contract. The Books IDs refer to Treasury's cash posting; Leasing creates no duplicate journal or packaging-pool movement. `PACKAGING_POOL_MOVEMENT_RECORDED` and `EXTERNAL_SETTLEMENT_FACT_RECORDED` remain operational/non-posting facts, not substitutes for a Books settlement contract.

---

## 6. Database Schema & Persistence Architecture

- **Database Path:** `data/apps/leasing/<slug>.db` (isolated SQLite WAL database per tenant; zero cross-database foreign keys).
- **Schema Governance:** Forward-only migrations recorded in `lease_migrations`; every aggregate table carries `tenant_id`, `entity_id`, and `ledger_id` scoping.

```mermaid
erDiagram
    LEASE_CONTRACTS ||--o{ LEASE_PARTIES : involves
    LEASE_CONTRACTS ||--o{ LEASE_ASSETS : covers
    LEASE_CONTRACTS ||--o{ LEASE_CLASSIFICATIONS : assessed_by
    LEASE_CONTRACTS ||--o{ LEASE_CONTRACTUAL_SCHEDULES : defines
    LEASE_CONTRACTS ||--o{ LEASE_ACCOUNTING_SCHEDULES : measures
    LEASE_CONTRACTS ||--o{ LEASE_EVENTS_OUTBOX : emits

    NOVATED_PACKAGING_PROFILES ||--o{ NOVATED_DEEDS : holds
    NOVATED_PACKAGING_PROFILES ||--o{ NOVATED_DEDUCTION_SCHEDULES : instructs
    NOVATED_PACKAGING_PROFILES ||--o{ NOVATED_POOL_TRANSACTIONS : records
    NOVATED_DEEDS ||--o{ NOVATED_DEDUCTION_INBOX : receives_ack

    LEASE_CONTRACTS {
        string id PK
        string entity_id
        string ledger_id
        string contract_number
        string product_type
        string status
        string currency
        int initial_liability_cents
        string commencement_date
        string end_date
    }
    LEASE_CLASSIFICATIONS {
        string id PK
        string contract_id FK
        string standard_code
        string accounting_mode
        string effective_date
        string status
        string assessed_by
        string approved_by
        string predecessor_id
    }
    LEASE_ACCOUNTING_SCHEDULES {
        string id PK
        string contract_id FK
        int period_no
        string period_date
        int opening_liability_cents
        int interest_cents
        int principal_cents
        int rou_amortisation_cents
        int closing_liability_cents
    }
    NOVATED_PACKAGING_PROFILES {
        string id PK
        string entity_id
        string employee_ref
        string provider_name
        string status
    }
    NOVATED_DEEDS {
        string id PK
        string profile_id FK
        string vehicle_vin
        int financed_amount_cents
        int residual_value_cents
        int term_months
        string fbt_method
        string status
    }
    NOVATED_POOL_TRANSACTIONS {
        string id PK
        string profile_id FK
        string deed_id FK
        string tx_type
        int amount_cents
        string source_ack_id
        string effective_date
    }
    LEASE_EVENTS_OUTBOX {
        string id PK
        string aggregate_id
        string event_type
        string idempotency_key
        string delivery_state
        string books_event_id
        string books_journal_entry_id
    }
```

---

## 7. Outbox, Inter-Module Flows & Event Contracts

- **Outbound (`outbox_events` → `Entry.Books`):** Uses the shared destination-neutral delivery lifecycle (`PENDING → LEASED → ACKNOWLEDGED | RETRY_WAIT | DEAD_LETTER`). Each row stores `outbox_id`, `idempotency_key`, `books_event_id`, and `books_journal_entry_id` separately.
- **Inbound (`Entry.Pay` → `Entry.Lease`):** Signed HTTP inbox (`POST /leasing/api/v1/inbox/payroll-deduction-acknowledgements`) verifies HMAC signature, entity/ledger scope and idempotency key, then persists an immutable operational deduction acknowledgement. It does not credit a novated packaging profile's pool balance or create a Books journal (`#541`).

```mermaid
sequenceDiagram
    participant Pay as Entry.Pay
    participant Lease as Entry.Lease
    participant Outbox as outbox_events
    participant Books as Entry.Books

    Pay->>Lease: POST /inbox/payroll-deduction-acknowledgements<br/>(Signed PAYROLL_DEDUCTION_ACKNOWLEDGED)
    Lease->>Lease: Verify signature, idempotency & profile/deed scope
    Lease->>Lease: Persist immutable operational acknowledgement (no pool movement)
    Lease-->>Pay: 200 OK (ack_id)

    Note over Pay,Books: Deduction acknowledgement creates no pool transaction or Books journal
    opt Separately approved opening-balance workflow (not triggered by the acknowledgement)
        Lease->>Outbox: Enqueue LEASE_NOVATED_OPENING_RECORDED or LEASE_NOVATED_OPENING_REVERSED
        Outbox->>Books: POST /api/v1/ledger/events (Idempotency-Key)
        Books->>Books: Validate period, resolve asset roles, post balanced opening journal
        Books-->>Outbox: 200 OK { books_event_id, books_journal_entry_id }
        Outbox->>Outbox: Mark ACKNOWLEDGED & store both Books IDs
    end
```


### Current cross-module implementation status (source review 2026-12-29)

- **Books outbox:** Current Leasing source persists Books events in the shared `outbox_events` table and dispatches them with `dispatchLeasingOutbox`; the older `lease_events_outbox` name in this specification was stale.
- **Treasury provider remittance:** The signed Treasury outbox/Leasing receiver, acknowledgement and reversal delivery are implemented. Treasury's settlement gate requires a Books cash-posting event and journal acknowledgement, but the supported `PAYMENT` transaction path does not yet produce them. The integration fixture seeds those identifiers; it does not prove end-to-end payment-to-Books posting. Treat the full chain as PARTIAL. See `docs/specs/leasing-domain-model.md`, ADR-0018 and #1109.
- **ROU asset register (#1113 contract):** Leasing persists durable `lease_asset_sync_events` and exposes `POST /leasing/api/v1/assets-sync/dispatch` through the mounted app. The route resolves the tenant Assets service in-process, requires `leases:contract:create`, and passes the persisted activation/modification/termination event, stable source identity `lease_contract:<contractId>`, source version from the accounting schedule version, entity/book and ledger scope to `assetsService.syncRouAsset`. Leasing records attempts, last error, synced asset ID and synced timestamp and marks an event synced only after Assets acknowledges. Failures remain pending for retry. The sync path emits no Assets outbox or Books journal; Leasing's Books outbox remains the sole accounting publisher.
- **Generic event route:** `POST /api/v1/contracts/:id/events` and the fixed enterprise/Novated emitters validate every event through `apps/leasing/event-contract.js::assertValidLeasingProducerEvent()` against the producer allowlist and immutable schema before `outbox_events` persistence (#1118). Books receiver validation remains independent and mandatory. See the #1178 Leasing-to-Books posting contract below.
- **Cross-module business catalogue:** [#1109](https://github.com/chrissherlock/entry/issues/1109) owns the canonical business interaction inventory; this module specification owns Leasing business semantics and lifecycle.

### Leasing → Assets ROU production contract (#1113 AC-02.1)

- **Topology:** In-process monolith adapter from the Leasing router to the tenant Assets service; no new cross-process endpoint or universal HMAC mechanism.
- **Command:** `assetsService.syncRouAsset({ eventType, sourceSystem: 'entry.lease', sourceRecordId: 'lease_contract:<contractId>', sourceEventId, sourceVersion, bookId, ledgerId, assetCode: 'ROU-<contractId>', name, assetClass: 'ROU_ASSET', effectiveDate, carryingAmountCents, usefulLifeMonths, actor })`.
- **Lifecycle:** `lease.activated` creates one sourced ROU fixed asset; `lease.modified` updates carrying amount, useful life and source version without creating another asset or Books event; `lease.terminated` marks the sourced asset DISPOSED with the termination date and source version.
- **Idempotency/versioning:** `(sourceSystem, sourceRecordId)` is unique. Equal source version is an idempotent replay returning the same asset ID. A lower version fails `ASSET_SOURCE_VERSION_STALE` without mutation. A scope mismatch fails `ASSET_SOURCE_SCOPE_MISMATCH`. Modification/termination with no existing asset fails `ASSET_SOURCE_ASSET_MISSING`.
- **Recovery:** Leasing keeps failed events pending with incremented attempts and last error. Retrying the same identity/version is safe after an uncertain Assets commit or process restart. Success persists `synced_asset_id`, `synced_at` and clears last error.
- **Books separation:** All sync calls use Assets `emitOutbox = false`; ROU register synchronisation never creates `asset_events_outbox` rows, duplicate journals or duplicate depreciation. Leasing Books posting remains governed by its own signed outbox contract.
- **Authority/ownership:** Leasing owns lease contract/schedule facts; Assets owns fixed-asset identity and register lifecycle; Books owns journals/GL control. The dispatch route requires `leases:contract:create` and preserves the initiating actor.
- **Implementation evidence (#1113 AC-03.1):** `apps/leasing/db.js` persists book/ledger scope, source version, attempts, last error and synced timestamp; `apps/leasing/enterprise-service.js` calls `assetsService.syncRouAsset` with stable source identity and leaves failures pending; `apps/assets/service.js::syncRouAsset` enforces unique source identity, version replay/staleness, scope match and missing-asset failure; `apps/assets/app.js` exposes the tenant service resolver; `src/app.js` injects it into the Leasing router; `apps/leasing/app.js` mounts `POST /api/v1/assets-sync/dispatch`. `test/integration/cross-module/leasing-rou-assets-production-sync.test.js` proves activation, duplicate/lost-response replay, modification, termination, restart, main `createApp` composition, missing/stale/scope failure states, one-asset source/version/carrying/life/termination reconciliation, unchanged Leasing Books outbox rows during dispatch and zero Assets outbox emission.

---

## 8. Permissions, Permission Sets, Capability Graph & Actor/Use-Case Diagram

### 8.1 Capability Catalogue

| Capability Key | Kind | Control Role | UI Slot / Action |
| :--- | :--- | :--- | :--- |
| `lease:contract:read` | `read` | Observer | View commercial leases, schedules, and novated profiles |
| `lease:contract:create` | `write` | Maker | Draft contracts, novated deeds, and deduction instructions |
| `lease:classification:assess` | `write` | Maker | Prepare evidence-backed accounting classification assessments |
| `lease:classification:approve` | `approve` | Checker | Approve classifications, successor reclassifications, and modifications |
| `lease:schedule:post` | `approve` | Checker | Trigger commencement, monthly accrual, and termination outbox events |
| `lease:outbox:recover` | `admin` | Operator/Admin | Retry, replay, or reconcile dead-lettered outbox entries |

### 8.2 Actor & Use-Case Diagram (UML Use-Case)

```mermaid
flowchart LR
    MAKER(["Lease Operator<br/>(Maker)"])
    CHECKER(["Lease Approver /<br/>Accountant (Checker)"])
    ADMIN(["Tenant Admin<br/>(IAM / Config)"])
    AUDITOR(["Auditor /<br/>Read-Only"])
    PAYSYS(["Entry.Pay<br/>(System Actor)"])

    subgraph LeaseBoundary["Entry.Lease System Boundary"]
        UC1(("Draft Commercial Lease<br/>& Novated Deed"))
        UC2(("Prepare Classification<br/>Evidence Packet"))
        UC3(("Approve Classification,<br/>Modification & Termination"))
        UC4(("Generate ROU / Liability<br/>& Residual Schedules"))
        UC5(("Record Packaging Pool<br/>& Remittance Facts"))
        UC6(("Reconcile Control Balances<br/>& Recover Outbox"))
        UC7(("Ingest Signed Payroll<br/>Deduction Ack"))
        UC8(("Configure Roles &<br/>Inspect Audit Trail"))
    end

    MAKER --> UC1
    MAKER --> UC2
    MAKER --> UC4
    MAKER --> UC5
    CHECKER --> UC3
    CHECKER --> UC6
    AUDITOR --> UC6
    ADMIN --> UC8
    PAYSYS --> UC7
```

---

## 9. Segregation of Controls, Roles & Duties (SoD) — And How It Drives UI/UX

| Governance Mode | Enforcement Rule | UI/UX Behaviour |
| :--- | :--- | :--- |
| **Single-Owner (Personal)** | Maker and Checker may be the same user (e.g. managing own novated lease). | Approval buttons remain enabled with an explicit "Self-Approved (Single-Owner Mode)" audit stamp. |
| **Two-Party (Four-Eyes)** | User who drafted a contract, classification, modification, or termination cannot approve it. | The **Approve** button is disabled with a plain-English tooltip: *"You prepared this assessment. A second co-owner must approve it."* |
| **Business (Maker / Checker)** | Strict `SOD-CRIT-02` (Module Admin vs. Approver), `SOD-HIGH-03` (Lease Operator vs. Books Control Override), and Maker vs. Checker on `lease:classification:approve` and `lease:schedule:post`. | Makers see **Submit for Approval**; Checkers see an **Awaiting Approval** queue; Admin Duty sessions cannot see or click operational posting buttons. |

---

## 10. REST API Surface & Functional Mapping

Base path: `/leasing/api/v1` (legacy `/leases/api/v1` redirects/adapts per `ADR-0011`).

| Method & Path | Purpose | Required Capability |
| :--- | :--- | :--- |
| `GET /status` | Module health, migration version, outbox backlog count | Authenticated |
| `GET /contracts` · `POST /contracts` | List or draft commercial/equipment lease contracts | `lease:contract:read` / `:create` |
| `GET /contracts/:id` · `PATCH /contracts/:id` | Read or edit draft contract terms, assets, and parties | `lease:contract:read` / `:create` |
| `POST /contracts/:id/classifications` | Submit evidence-backed classification assessment | `lease:classification:assess` |
| `POST /contracts/:id/classifications/:cid/approve` | Independently approve classification or successor | `lease:classification:approve` |
| `POST /contracts/:id/commence` | Commence lease and enqueue `lease.commenced` | `lease:schedule:post` |
| `POST /contracts/:id/modifications` · `POST /contracts/:id/terminate` | Process CPI/term remeasurement or fact-specific termination | `lease:classification:approve` |
| `GET /novated-packaging-profiles` · `POST /novated-packaging-profiles` | Manage employee-vehicle packaging profiles | `lease:contract:read` / `:create` |
| `GET /novated-deeds` · `POST /novated-deeds` | Manage vehicle deeds, ATO residuals, and payout facts | `lease:contract:read` / `:create` |
| `POST /novated-packaging-profiles/:id/opening-balance` | Post profile-scoped opening balance event | `lease:schedule:post` |
| `POST /inbox/payroll-deduction-acknowledgements` | Receive signed `Entry.Pay` deduction confirmation | Signed Service Token |
| `GET /outbox` · `POST /outbox/dispatch` · `POST /outbox/:id/retry` | Inspect, dispatch, and recover outbox events (`#496`) | `lease:outbox:recover` |
| `GET /reconciliation/control-balances?asOf=YYYY-MM-DD` | Tie out ROU Asset & Lease Liability to `Entry.Books` | `lease:contract:read` |

---

## 11. Common Platform Functionality & Shared Infrastructure

- **Tenant & Entity Scoping:** All routes extract `tenantSlug`, `entityId`, and `ledgerId` from verified session/request context; cross-entity access returns `403`.
- **Shared Outbox Engine:** Uses `src/infrastructure/outbox/` destination-neutral lease/retry/dead-letter state machine and HMAC event signing.
- **Audit Trail:** Every state transition, classification approval, residual override, and outbox replay writes an immutable audit log entry with actor ID, role, timestamp, before/after snapshot, and reason code.
- **Idempotency:** All mutating endpoints and outbox dispatches honour `Idempotency-Key` headers to prevent duplicate schedules or journals on network retry.

---

## 12. UI/UX Architecture, ASCII Wireframes, Role-to-UI Mapping & Form Contracts

![Entry.Lease v2.0 Daintree Workbench Wireframe](wireframes/entry-lease/workbench.svg)

> **Wireframe Callouts:** **①** Role-gated primary CTAs (open full-page inline forms, never cramped modals) · **②** Concise 3-KPI headline strip · **③** Governance & Segregation of Duties control banner.

### 12.1 Workbench Layout (`/v2/#leasing`)

Follows Entry v2 Daintree standards: 3 concise headline KPIs (no clutter cards), underline tab navigation, and full-page inline creation/editing forms (never cramped modals).

```text
+---------------------------------------------------------------------------------+
| Entry.Lease   [v2.0 Daintree]                          [+ New Lease / Novated]  |
| Commercial AASB 16 leases, ROU schedules & employee-vehicle novated packaging.  |
+---------------------------------------------------------------------------------+
|  [ ACTIVE LEASES ]      [ LEASE LIABILITY ]        [ PENDING APPROVALS ]        |
|  4 contracts            $412,850.00                1 classification             |
+---------------------------------------------------------------------------------+
|  Contracts   |  Novated Packaging  |  Schedules & Accruals  |  Reconciliation   |
|  =========                                                                      |
|  [Filter contracts...]  Status: [All v]   Mode: [All v]                         |
|  -----------------------------------------------------------------------------  |
|  CONTRACT      COUNTERPARTY      MODE               LIABILITY      STATUS       |
|  LSE-2026-01   Harbour Towers    Employer Lessee    $380,400.00    Active       |
|  NOV-2026-02   FleetPlus (EV)    Conduit Payroll    $32,450.00     Active       |
+---------------------------------------------------------------------------------+
```

### 12.2 Role-to-UI Mapping

| Role | Visible Tabs | Primary Actions |
| :--- | :--- | :--- |
| **Maker (Lease Operator)** | Contracts, Novated Packaging, Schedules, Reconciliation | `+ New Lease / Novated`, `Attach Evidence`, `Submit Classification` |
| **Checker (Approver)** | All tabs + **Approvals** badge | `Approve Classification`, `Post Commencement`, `Approve Termination` |
| **Auditor / Observer** | All tabs (read-only) | `Export Schedule CSV`, `Inspect Control Tie-Out` |
| **Admin Duty** | Hidden (Admin Duty cannot access operator workbenches) | Managed via Settings → People & Access |

### 12.3 Inline Form Contract: New Commercial Lease / Novated Deed

| Field | Type & Constraints | Validation & Behaviour |
| :--- | :--- | :--- |
| `product_type` | Segmented toggle (`Commercial Lease` / `Novated Vehicle`) | Switches form sections between AASB 16 commercial fields and ATO novated deed fields. |
| `counterparty_name` | Text (required, 2–120 chars) | Lessor or novated financier/packaging provider. |
| `commencement_date` / `term_months` | ISO Date / Integer (1–600) | Computes end date and minimum ATO statutory residual % for novated leases. |
| `payment_amount_cents` & `frequency` | Currency input / Enum (`WEEKLY`, `FORTNIGHTLY`, `MONTHLY`, `QUARTERLY`) | Converted to integer cents; never accepts floating-point strings in API payload. |
| `discount_rate_bps` | Basis points (e.g. `625` = 6.25% p.a.) | Required for `EMPLOYER_LESSEE` and `HEAD_LEASE_AND_SUBLEASE`; hidden for `CONDUIT_PAYROLL_ONLY`. |
| `classification_evidence` | File / reference URI + rationale text | Mandatory before **Submit for Approval** is enabled. |

---

## 13. Failure Modes, Error Catalogue & Operational Diagnostics

| Error Code | HTTP | Cause | Operator / Recovery Action |
| :--- | :---: | :--- | :--- |
| `LEASE_CLASSIFICATION_UNAPPROVED` | `409` | Attempted to commence a lease without an approved classification assessment | Submit evidence packet and have an independent Checker approve it. |
| `LEASE_SOD_SELF_APPROVAL_BLOCKED` | `403` | Maker attempted to approve their own classification or termination in Two-Party/Business mode | Assign a different user with `lease:classification:approve` to review. |
| `LEASE_PERIOD_LOCKED` | `409` | Effective posting date falls inside a closed `Entry.Books` period | Adjust effective date to the next open period or request a period unlock in Books. |
| `LEASE_ATO_RESIDUAL_BELOW_MINIMUM` | `422` | Novated residual value is below the statutory ATO minimum for the selected term | Increase residual amount to at least the statutory percentage or adjust lease term. |
| `LEASE_INBOX_SIGNATURE_INVALID` | `401` | `Entry.Pay` deduction acknowledgement failed HMAC verification | Inspect shared signing key rotation and replay from `Entry.Pay` acknowledgement outbox. |
| `LEASE_OUTBOX_DEAD_LETTERED` | `502` | `Entry.Books` rejected an outbox event after maximum retries | Open **Reconciliation → Outbox Recovery**, inspect rejection payload, fix mapping, and replay. |

---

## 14. Test & Verification Matrix

| Test Layer | Suite / File Focus | Key Assertions |
| :--- | :--- | :--- |
| **Unit — Accounting Engine** | `accounting-engine.js`, `ato-residual.js`, `novated-lease-engine.js` | Exact integer-cent PV discounting, final-period rounding absorption, ATO residual brackets, EV FBT/RFBA rules. |
| **Contract — Classification & Lifecycle** | `enterprise-service.js` | Fail-closed on unapproved classification; immutable approved assessments; successor reclassification chain (`#528`). |
| **Integration — Outbox & Inbox** | `outbox-dispatcher.js`, `employee-vehicle-event-contracts.js` | Signed Payroll deduction inbox idempotency (`#541`); separate storage of `outbox_id`, `books_event_id`, `books_journal_entry_id`. |
| **Architecture & SoD** | `test/architecture/module-registry/*`, `rbac.js` | Control account ownership (`entry.lease`); Maker/Checker separation under Two-Party and Business modes. |

### 14.1 Requirement-to-implementation traceability matrix (#1034 AC-01.1)

| Requirement area / supported mode | Implementation source | Primary tests / evidence | Disposition (2027-01-02) |
| :--- | :--- | :--- | :--- |
| Contract lifecycle, parties, assets, classifications and bi-temporal schedules | `apps/leasing/service.js`, `apps/leasing/enterprise-service.js`, `apps/leasing/accounting-engine.js` | `test/integration/modules/leasing/leasing-remediation-tier1.test.js`; `test/integration/cross-module/commercial-leasing-workflow.test.js`; `test/integration/modules/leasing/entry-leasing-module-http.test.js` | VERIFIED |
| Commercial AASB 16 / IFRS 16 ROU asset, liability, effective interest, amortisation, rounding and day-one journals | `apps/leasing/accounting-engine.js`, `apps/leasing/enterprise-service.js` | `test/unit/modules/leasing/leasing-accounting.test.js`; `test/integration/modules/leasing/leasing-remediation-phase6-kestrel.test.js`; `test/integration/modules/leasing/leasing-remediation-tier1.test.js` | VERIFIED |
| Commercial modifications, CPI/term/scope remeasurement, termination, disposal and linked reversal | `apps/leasing/enterprise-service.js`, `apps/leasing/outbox-dispatcher.js` | `leasing-remediation-tier1.test.js`; `leasing-remediation-tier2.test.js`; `outbox-recovery.test.js`; `commercial-leasing-workflow.test.js` | VERIFIED |
| Finance/operating sublease and AASB 121 FX remeasurement | `apps/leasing/enterprise-service.js`, `apps/leasing/accounting-engine.js` | `leasing-remediation-tier2.test.js`; `test/integration/books/leasing-enterprise-ledger-events.test.js` | VERIFIED |
| ROU asset register synchronisation | `apps/leasing/enterprise-service.js`, `apps/leasing/db.js`, `apps/assets/service.js` | `leasing-remediation-tier2.test.js` proves service-level sync events; mounted production composition is owned by open #1113 | VERIFIED for service-level evidence; production adapter DEFERRED to #1113 |
| Novated packaging profiles, deeds, account-level deduction schedules and shared pool | `apps/leasing/enterprise-service.js`, `apps/leasing/novated-lease-engine.js` | `test/integration/modules/leasing/novated-packaging-profile.test.js`; `entry-leasing-module-http.test.js` | VERIFIED |
| Employee-vehicle legal wrapper, effective-dated accounting assessment, independent approval, succession, reversion and settlement | `apps/leasing/employee-vehicle-event-contracts.js`, `apps/leasing/enterprise-service.js` | `test/unit/modules/leasing/employee-vehicle-event-contracts.test.js`; `novated-packaging-profile.test.js`; `employee-vehicle-payroll-events.test.js` | VERIFIED |
| ATO residual estimates, GST, ECM, FBT/RFBA and book-to-tax workpapers | `apps/leasing/ato-residual.js`, `apps/leasing/novated-lease-engine.js`, `apps/leasing/accounting-engine.js` | `test/unit/modules/leasing/leasing-accounting.test.js`; `novated-lease-engine.test.js`; `leasing-remediation-phase6-kestrel.test.js` | VERIFIED |
| Signed Payroll→Leasing deduction acknowledgement transport, replay and separation from pool/Books/settlement | `apps/payroll/acknowledgement-dispatcher.js`, `apps/leasing/employee-vehicle-event-contracts.js`, `apps/leasing/app.js` | `test/integration/payroll/payroll-acknowledgement-dispatch.test.js`; `employee-vehicle-payroll-events.test.js` | VERIFIED |
| Per-tenant Payroll acknowledgement retry worker lifecycle | `apps/payroll/app.js` | `test/integration/payroll/payroll-acknowledgement-worker-lifecycle.test.js` | VERIFIED — timer/map cleanup, stale-callback suppression, same-slug recreation and multi-tenant close proven |
| Leasing→Payroll deduction instruction publication | No production producer/consumer contract; declared future capability | Specification Section 4.1 records the declared boundary | DEFERRED — declared future capability |
| Leasing event producer validation, signed outbox delivery, fixed Books handlers, reversal and period handling | `apps/leasing/event-contract.js`, `apps/leasing/outbox-dispatcher.js`, Books Leasing handlers | `leasing-producer-event-validation.test.js`; `outbox-recovery.test.js`; `leasing-enterprise-ledger-events.test.js`; `leasing-books-posting-contract-e2e.test.js`; `leasing-ledger-event-schema-artifacts.test.js` | VERIFIED |
| Lease control-account reconciliation and outbox timing tie-out | `apps/leasing/enterprise-service.js`, `apps/leasing/app.js`, Books control-account service | `leasing-books-posting-contract-e2e.test.js` | VERIFIED |
| Workbench UI, mounted commercial/novated scenarios and action-level route authority | `apps/leasing/public/*`, `apps/leasing/route-authority.js`, `apps/leasing/rbac.js` | `novated-opening-workbench-ui.test.js`; `entry-leasing-module-http.test.js`; `leasing-route-authority-http.test.js`; `commercial-leasing-workflow.test.js`; `novated-packaging-profile.test.js`; `module-route-authority-coverage.test.js` | VERIFIED |

---

## 15. Non-Goals, Boundaries & Future Extension Points

- **Non-Goals:** `Entry.Lease` does not act as a fleet telematics/GPS tracker, does not execute bank EFT/ABA files directly, and does not author ad-hoc general ledger journals outside its versioned event contracts.
- **Extension Points:** Multi-currency foreign-lease FX remeasurement under AASB 121, automated lessor sublease net-investment schedules, and bulk CPI indexation imports from official statistical feeds.

---

## 16. Document History

| Version | Date | Summary of Changes | Reference |
| :--- | :--- | :--- | :--- |
| `0.1` | `2026-12-14` | Initial canonical Level 4 module specification for Entry.Lease. | `7f824254` |
| `0.2` | `2026-12-20` | Audited cross-module posting rules across commercial and novated leases. | `#227`, `6917cc96` |
| `0.3` | `2026-12-22` | Consolidated leasing domain/tax companion specs and assigned employee-vehicle event contracts to #512. | `303a4f5e`, `7bba3f07`, `#512` |
| `1.0` | `2026-12-22` | Upgraded to the Entry.ERP Module Specification Standard (16-section target contract, 6-diagram UML suite, metadata table, and Document History). | `2186e19c`, `318babf7` |
| `1.1` | `2026-12-22` | Embedded Daintree v2 SVG wireframe in Section 12 and enriched Section 2.4 with design decisions from completed/active `devdocs/plans/` blueprints. | `main` |
| `1.2` | `2027-01-02` | Documented the verified Leasing-to-Books posting contract, fixed enterprise receiver handlers, reconciliation roles and residual boundaries. | `#1178` |


## Current cross-module boundary reconciliation — 2026-12-29

The canonical Leasing module has no direct current module interface with **Loans, Stock, Receivables, Projects or Investments**. Main application composition constructs these module apps independently; the Loan app receives Treasury as its offset-balance dependency, while the canonical Leasing router receives the common application options but no peer-module service. The Leasing app/service contain no peer-module client, route, query, event or dispatcher for these five modules.

| Module | Current boundary | Important distinction |
|---|---|---|
| Loans | No direct Leasing↔Loans contract. | Both modules post their own financial facts to Books. Loan offset-balance reads are Treasury-facing. |
| Stock | No direct Leasing↔Stock contract. | Lease-owned vehicles/equipment are not Stock inventory/warehouse movements. |
| Receivables | No direct Leasing↔Receivables contract. | Treasury provider-remittance acknowledgements are not customer AR receipts or invoice settlement. |
| Projects | No direct Leasing↔Projects contract. | Projects CIP commissioning to Assets (#1114) is a separate boundary; no WBS/lease acquisition adapter is wired. |
| Investments | No direct Leasing↔Investments contract. | Lease contracts/ROU schedules and securities/trades/tax lots remain separate domains; Books is their shared accounting receiver. |

These are source-backed **CONFIRMED NO INTERACTION** classifications for the current supported module interfaces, not assertions that no manual, external or future business process could connect the domains. The complete source paths, counter-evidence checks, and classification rationale are maintained in [the cross-module interaction catalogue](../cross-module-interaction-catalogue.md). No tests were executed for this documentation review. The legacy `/leases` compatibility surface remains separately governed by ADR-0011 and must not be confused with the canonical `/leasing` module.


## Books v1 cross-module event payload schemas (#1274)

Entry.Lease owns the business meaning of its Leasing events; Entry.Books owns receiver validation and journal derivation. All twenty current Leasing-owned Books v1 event names now have immutable source-controlled schema registrations in `src/models/shared/books-ledger-event-schemas/leasing.js`. The artifact records exact case-sensitive event/version identity, collision-safe IDs, canonical schema digests, producer evidence, lifecycle/implementation status and the Books receiver boundary. Following #1269 and PR #1287, the live Books validator selects only ACTIVE registrations for the exact `(eventType, eventVersion)` pair; it does not synthesize generic schemas or apply case, whitespace, alias or version fallbacks. Unregistered pairs fail closed before inbox or journal mutation.

**Producer-side validation (#1118):** Every Leasing producer path passes through `apps/leasing/event-contract.js::assertValidLeasingProducerEvent()` before any `outbox_events` insert. Only the fourteen producer-backed Leasing events are allowed (`DEFAULT` legacy `lease.*` plus active uppercase/Novated events); receiver-only/unknown events fail with `LEASING_EVENT_TYPE_UNKNOWN`. Payloads are validated against the immutable schema (`LEASING_EVENT_SCHEMA_INVALID`); legacy payload fields are restricted to their documented schema properties; rejected source/entity/ledger/actor/accounting-instruction overrides fail with `LEASING_EVENT_PROTECTED_FIELD_FORBIDDEN`; invalid calendar dates fail with `LEASING_EVENT_DATE_INVALID`; and duplicate/invalid lifecycle acceptance/commencement transitions fail with `LEASING_EVENT_STATUS_TRANSITION_INVALID`. Server-derived role/leaseType/contract identity is always written from the persisted contract, never caller payload. The mounted generic event route and fixed enterprise/Novated emitters share this gate; Books receiver validation remains mandatory and independent. Evidence: `test/integration/modules/leasing/leasing-producer-event-validation.test.js` and the existing Leasing recovery/receiver suites.

The nine legacy `lease.*` event names share one route and schema required fields, with producer-side allowed keys narrowed to the documented schema properties. The schema requires the route's positive integer `amountCents`, types known contract/account fields, and rejects raw posting instructions and trust-spoof fields, but it does not pretend each event has a separate strict constructor. The uppercase `LEASE_MODIFIED_OR_REMEASURED` contract has three explicitly modelled variants (modification, CPI and FX); `LEASE_LIABILITY_RECLASSIFIED` preserves the two producer-supplied `journalLinesSpec` descriptors as facts, not Books posting authority; and `LEASE_CASUALTY_OR_TERMINATED` is currently the `EARLY_TERMINATION` modification variant. The six vocabulary-only event names have no verified producer and are recorded as `DECLARED_ONLY`. Novated opening and reversal remain dedicated Books-owned posting contracts. Zero pool/residual balances may have null or omitted account IDs; the dedicated Books handler requires valid accounts for positive balances.

The schema-publication work originally recorded two integration gaps that #1178 subsequently closed in the Books receiver: the CPI result has no `amountCents`, so Books now derives its journal from `liabilityAdjustmentCents`; and reclassification `journalLinesSpec` descriptors are producer facts only, not Books posting authority.

See the [Leasing API event-schema inventory](../../api/leasing-v1.md) and [cross-module contract conformance inventory](../cross-module-contract-conformance.md) for the complete registration list and hashes.

## Leasing-to-Books posting contract (#1178)

**Supported producer-backed facts:** fourteen Leasing facts are production-reachable through `outbox_events` and `dispatchLeasingOutbox` — the nine legacy `lease.*` events emitted by `POST /api/v1/contracts/:id/events` → `transitionAndEmitEvent()`, the three fixed enterprise facts `LEASE_MODIFIED_OR_REMEASURED`, `LEASE_LIABILITY_RECLASSIFIED` and `LEASE_CASUALTY_OR_TERMINATED`, and `LEASE_NOVATED_OPENING_RECORDED` / `LEASE_NOVATED_OPENING_REVERSED`. Every path validates through `assertValidLeasingProducerEvent()` before the outbox insert. The six remaining uppercase names are receiver-only vocabulary with no producer.

**Producer and delivery obligations:** the domain mutation and outbox row commit atomically. `dispatchLeasingOutbox` sends the signed producer envelope with a stable idempotency key and persists the Books `ledger_event_id` and `journal_entry_id` acknowledgement. Transient failures retry with backoff; permanent rejections dead-letter. Legacy route events support linked reversal through `POST /api/v1/contracts/:id/events/:outboxId/reverse`; the fixed enterprise events have no source-linked reversal API and are corrected through subsequent lease lifecycle facts.

**Books journal authority:** Books verifies the signed `entry.lease` producer, the exact active `(eventType, eventVersion)` schema and event invariants, then derives the journal from its own Entry.Lease-owned control accounts. Configurable posting rules cannot override the fixed enterprise lease handlers. Books selects P&L gain/loss and termination settlement accounts from its own chart, never from producer account IDs for fixed enterprise facts.

**Reconciliation:** `GET /leasing/api/v1/reconciliation/control-balances` returns `LEASE_LIABILITY`, optional split `LEASE_LIABILITY_CURRENT` / `LEASE_LIABILITY_NON_CURRENT`, `ROU_ASSET` and `NOVATED_PACKAGING_POOL` balances for the entity, ledger and as-of date, plus per-role pending outbox net for committed-but-unposted events. FX lease liability balances translate to the functional carrying amount using the latest applicable remeasurement closing rate; ROU remains at the historical rate. Novated operational profile-pool movements and the six declared-only receiver vocabulary names remain outside this reconciliation contract.

**Evidence:** `test/integration/books/leasing-enterprise-ledger-events.test.js` covers Books validation, journal derivation, fail-closed errors and untrusted/ambiguous account cases. `test/integration/cross-module/leasing-books-posting-contract-e2e.test.js` covers the mounted producer route, signed outbox delivery, committed Books posting, `IN_BALANCE` and `TIMING_DIFFERENCE` tie-out outcomes, dead-letter fail-closed rejection and legacy linked reversal.
