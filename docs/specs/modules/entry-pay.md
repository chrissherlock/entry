# Module Specification: `Entry.Pay` (`entry.pay`)

| Metadata | Details |
| :--- | :--- |
| **Document Level** | Level 4 — Canonical Module Specification |
| **Spec Standard** | [Module Specification Standard](../module-specification-standard.md) |
| **Canonical Module Key** | `entry.pay` (registry key `payroll`) |
| **Codebase Path** | `apps/payroll/` |
| **Canonical UI / API Mount** | `/payroll` (v2 workbench `/v2/#payroll`) and `/payroll/api/v1/*` |
| **Governing ADRs** | [ADR-0006](../../adr/0006-control-account-enforcement-and-subledger-tie-out.md), [ADR-0008](../../adr/0008-cross-module-domain-ownership-matrix.md), [ADR-0010](../../adr/0010-transactional-outbox-and-event-delivery-lifecycle.md), [ADR-0012](../../adr/0012-per-module-rbac-and-cross-module-sod-conflict-matrix.md) |
| **Last Source Audit** | 2026-12-27 |

---

## 1. Domain Primer, Module Overview, Scope & Where It Fits

### 1.1 Plain-English Domain Primer (Zero Prior Knowledge Assumed)

**Payroll** calculates employee pay, statutory withholdings and employer retirement contributions, and manages the resulting pay-run and liability records. Actual employee bank disbursement and remittance to tax authorities or super funds are separate settlement activities; this module does not itself prove that cash was transferred.

Every pay cycle (weekly, fortnightly, or monthly), a **Gross-to-Net calculation** transforms an employee's **Gross Pay** (what they earned before tax) into **Net Pay** (the amount due to the employee before external payment). In Australia, this follows a strict **7-step sequence**:
1. **Ordinary Time Earnings (OTE) & Gross Earnings:** Base salary, hourly wages, overtime, and allowances.
2. **Pre-Tax Deductions (Salary Sacrifice):** Approved pre-tax amounts such as extra super or a **pre-tax novated lease deduction**, which reduce taxable income.
3. **Taxable Gross:** Gross earnings minus pre-tax deductions.
4. **PAYG Withholding (Pay As You Go):** Income tax withheld by the employer using Australian Taxation Office (ATO) tax tables (including HELP/HECS study-loan repayments where applicable) and recorded as a liability pending separate ATO remittance.
5. **Post-Tax Deductions:** Deductions taken *after* income tax, such as union fees or **Employee Contribution Method (ECM)** post-tax novated lease contributions.
6. **Superannuation Guarantee (SG):** Mandatory employer retirement contribution (e.g. 11.5%–12% of OTE) calculated *on top of* wages and recorded as a liability pending separate fund settlement.
7. **Net Pay:** Taxable Gross minus PAYG Withholding minus Post-Tax Deductions.

Because payroll is one of the highest-fraud areas in any business (for example, creating a "ghost employee" and paying wages to a personal bank account), **Segregation of Duties (SoD)** is critical: the person who maintains employee master records must not approve pay runs, and the person who processes payroll must not reconcile the company bank account.

**Key Terms Glossary**
- **Gross-to-Net:** The deterministic calculation turning gross wages into net take-home pay plus employer on-costs (Superannuation and Payroll Tax).
- **PAYG Withholding:** Income tax collected by the employer from employee wages and held in a clearing liability until remitted to the ATO.
- **OTE (Ordinary Time Earnings):** The statutory earnings base on which employer Superannuation Guarantee is calculated (excludes most overtime).
- **STP Phase 2 (Single Touch Payroll):** Australia's mandatory digital reporting protocol sending pay-run totals and disaggregated income types to the ATO on or before payday.
- **Clearing Account:** A balance-sheet account used to hold an amount pending settlement or allocation. Its allowed account type is defined by the Payroll mapping key; it is not automatically a liability or a cash movement. A posted Payroll journal does not zero the balance. Reduce it only when source-specific authoritative settlement evidence is recorded; no Payroll-to-Treasury payment integration is currently implemented.

### 1.2 Where `Entry.Pay` Fits in Entry.ERP

`Entry.Pay` is the **authoritative payroll execution subledger**. It owns employee pay profiles, immutable gross-to-net calculation snapshots, pay-run lifecycles, and typed deduction components. When a pay run is posted, `Entry.Pay` resolves effective-dated Payroll mapping keys and posts balanced journal lines to `Entry.Books`; it also dispatches signed `PAYROLL_DEDUCTION_ACKNOWLEDGED` messages to `Entry.Lease` via its durable acknowledgement outbox (`#541`). The acknowledgement records actual withholding only. Payroll does not currently hand payment batches to Treasury; payment initiation, bank evidence and settlement remain separate Treasury workflows.

```mermaid
flowchart LR
    LEASE_IN["Entry.Lease<br/>(Novated Deduction<br/>Instructions)"]
    PAY["Entry.Pay<br/>(Employees, 7-Step Gross-to-Net,<br/>Pay Runs & Durable<br/>Acknowledgement Dispatcher)"]
    BOOKS["Entry.Books<br/>(Wages, Super Expense &<br/>Payroll/PAYG Clearing)"]
    TREAS["Entry.Treasury<br/>(Generic Bank Payment &<br/>Statement Evidence)"]
    LEASE_OUT["Entry.Lease<br/>(Signed Deduction<br/>Acknowledgement Inbox)"]

    LEASE_IN -.->|"Declared Leasing→Payroll instructions<br/>(not wired in current app composition)"| PAY
    PAY -->|"Balanced Payroll Journals<br/>(effective-dated account roles)"| BOOKS
    PAY -->|"Signed PAYROLL_DEDUCTION_ACKNOWLEDGED<br/>(durable retry outbox)"| LEASE_OUT
    PAY -.->|"Future Payroll payment interface<br/>(not implemented; no batch link)"| TREAS
```

The dashed Leasing→Payroll instruction edge above is a declared target contract, not a current runtime integration. The mounted Payroll application uses its own agreement-linked deduction records; no Leasing schedule-read client or Payroll instruction receiver was located. The implemented direction is Payroll→Leasing: signed `PAYROLL_DEDUCTION_ACKNOWLEDGED` after actual withholding.

### Current implementation status — cross-module edges

- **Payroll→Books:** Implemented through the durable posting operation and Books accounting command. Books remains the sole journal authority.
- **Payroll→Leasing:** Implemented through the signed `PAYROLL_DEDUCTION_ACKNOWLEDGED` outbox. This confirms actual employee-vehicle withholding only; it is not a payment instruction or provider-remittance confirmation.
- **Payroll↔Treasury:** No Payroll payment-batch or net-pay/super instruction adapter is implemented. Treasury's `PAYROLL_DEDICATED` account type and Payroll-related SoD rules are account/governance metadata, not a Payroll service contract. Bank evidence and settlement must remain authoritative and separately recorded.
- **Payroll→Tax:** No direct Payroll producer, Tax receiver or Payroll-specific workpaper ingestion path is declared or implemented. Tax's workpapers read authoritative Books trial-balance/tax-code summaries; the PAYG-withholding liability role may appear in BAS settlement accounting, but that is a Books-mediated account/balance reference, not a Payroll→Tax module feed. Payroll calculates PAYG/HELP and employer payroll tax locally; ATO/STP submission is an external-system workflow. See #1037 AC-06.
- **Payroll↔Projects:** Projects references the Books account role `payroll.wages_expense` in its posting specification, but no Payroll actual-labour feed, Projects ingestion route or shared pay-line/WBS identity exists. This is a Books account-role reference only.
- **Receivables, Payables, Assets and Investments:** No direct Payroll module client, route, event, query or service injection was found in current supported app/service source. Supplier invoices, employee asset allocation and super fund investments remain separately owned workflows unless a future contract is approved.
- **External systems:** Payroll-provider CSVs are operator-imported; ATO/STP transport and superannuation clearing-house connectors are not implemented in the inspected source. These remain external-system relationships, not internal module pairs.

### 1.3 Module Scope (In-Scope vs. Out-of-Scope)

| In-Scope (`Entry.Pay` Owns) | Out-of-Scope (Owned Elsewhere) |
| :--- | :--- |
| Employee payroll records, tax declarations (TFN/withholding), and super fund details | Chart of Accounts, journal storage, and financial reporting (`Entry.Books`) |
| Immutable 7-step Gross-to-Net calculation batches with effective-dated OTE/SG/PAYG/payroll-tax rule IDs | Executing bank transfers, ABA file uploads, and bank statement reconciliation (`Entry.Treasury`) |
| Pay-run lifecycle (`DRAFT → CALCULATED → APPROVED → POSTED`) and payslip/CSV import parsing | Novated lease deeds, ATO residuals, and packaging-pool balances (`Entry.Lease`) |
| Typed agreement-linked deductions (pre-tax novated, post-tax ECM) and signed deduction acknowledgements | Final BAS/IAS lodgement and FBT annual returns (`Entry.Tax`) |
| Payroll clearing reconciliation inputs and STP Phase 2 export payloads | Contractor supplier invoices (`Entry.Payables`) |

---

## 2. Historical Decisions, Account Decisions & Module Domain Decisions

### 2.1 Historical & Architectural Decisions

| Reference | Decision | Rationale & Impact |
| :--- | :--- | :--- |
| `#541` & Ack Outbox | Introduce a durable, leased, signed `Payroll → Leasing` acknowledgement dispatcher (`acknowledgement-dispatcher.js`) that restarts cleanly after process restart | The signed acknowledgement confirms an actual withheld component and is persisted as an operational fact. It does not credit the Leasing profile pool, create a Books journal or prove provider remittance. |
| Calculation Batches | Persist immutable, idempotent per-worker calculation snapshots (`payroll_calculation_batches`, `payroll_calculation_lines`, `payroll_calculation_deductions`) with explicit effective-dated OTE, SG, PAYG, and payroll-tax rule identifiers | Guarantees every historical payslip and tax calculation is 100% reproducible even after statutory tax tables change in a new financial year. |
| `accounting-configuration.js` | Drive all payroll ledger mappings via effective-dated Payroll mapping keys rather than hardcoded account numbers | The eleven module-owned keys are validated against permitted Books account types. These keys are not canonical Books control-account roles; `PRETAX_PACKAGING_CLEARING` is a Payroll liability mapping, not a Leasing pool role. |
| `ADR-0012` | Enforce `SOD-HIGH-02` (Payroll Processor vs. Treasury Cash/Reconciliation) and `payroll:employee:manage` vs. `payroll:run:approve` | Prevents ghost-employee creation combined with self-approved pay runs or concealed bank reconciliation. |

### 2.2 Account & Ledger Decisions

`Entry.Pay` resolves these module-owned mapping keys through effective-dated configuration. They are mapping identifiers, not canonical Books role IDs or universal chart-account codes:

| Payroll mapping key | Permitted Books account type | Meaning / boundary |
|---|---|---|
| `GROSS_WAGES_EXPENSE` | `expense` | Gross wage expense. |
| `EMPLOYER_SUPER_EXPENSE` | `expense` | Employer superannuation expense. |
| `PAYROLL_TAX_EXPENSE` | `expense` | Employer payroll-tax expense. |
| `LEAVE_ACCRUAL_EXPENSE` | `expense` | Leave accrual expense. |
| `NET_PAY_CLEARING` | `asset` or `liability` | Net-pay clearing balance; account class is explicitly validated, not inferred from the label. |
| `PAYG_WITHHOLDING_PAYABLE` | `liability` | PAYG/withholding payable, including applicable HELP withholding. |
| `PRETAX_PACKAGING_CLEARING` | `liability` | Payroll-owned pre-tax packaging deduction liability; not a Leasing pool/asset role. |
| `POSTTAX_DEDUCTION_CLEARING` | `liability` | Payroll-owned post-tax deduction liability. |
| `SUPER_PAYABLE` | `liability` | Employer superannuation payable. |
| `PAYROLL_TAX_PAYABLE` | `liability` | Payroll-tax payable. |
| `LEAVE_PROVISION_LIABILITY` | `liability` | Leave provision liability. |

The legacy labels `payroll.novated_deduction_clearing` and hard-coded chart code `2260` are not current mapping keys or canonical roles. Do not alias them to `PRETAX_PACKAGING_CLEARING` or `NOVATED_PACKAGING_POOL`. The latter is a separate Books asset role used only by the approved Novated opening-balance contract.

**Settlement boundary:** Posting a pay run establishes Payroll expense/liability journal lines; it does not establish payment. There is no generic clearing zero-out rule. Liability reduction requires authoritative, role-specific settlement evidence (for example bank-cleared payment plus batch/payee allocation, ATO receipt, super clearing-house confirmation, or provider remittance evidence). Treasury approval, Payroll acknowledgement and a journal entry are not settlement proof.

### 2.3 Module Domain Decisions

1. **Per-Worker & Per-Component Fidelity:** Calculation snapshots preserve individual worker lines and typed deduction components (with `agreement_id`) so clearing accounts and novated acknowledgements never lose attribution.
2. **Never Infer Provider Remittance from Payroll Posting:** Posting a pay run proves wages were earned and deductions were withheld — it does *not* prove cash reached the novated provider or super fund. `PAYROLL_DEDUCTION_ACKNOWLEDGED` is an operational deduction fact only; it does not move the Leasing profile pool or settle the Payroll liability.
3. **Personal vs. Business Context:** Personal books use `Entry.Pay` as an **Income & Payslip Tracker** (Discovery anchor `primary_net_income`); Business books run the full **Employer Pay Run, Approval & Clearing Workbench**.

### 2.4 Design Decisions Grounded in Completed & Active Devdocs Plans
- **Entry.Payroll Specification** ([2026-12-12-entry_payroll_module_specification.md](../../../devdocs/plans/completed/2026-12-12-entry_payroll_module_specification.md)): Codifies the deterministic 7-step Australian Gross-to-Net pipeline and strict `DRAFT → CALCULATED → APPROVED → POSTED` state machine. Payroll posting (`Entry.Books`) and Treasury payment/settlement evidence are separate; this reference does not imply a current Payroll-to-Treasury integration.

---

## 3. Jurisdictional & Legal Compliance Rules

| Jurisdiction | Governing Standard / Statute | Key Rules Implemented in `Entry.Pay` |
| :--- | :--- | :--- |
| **Australia (Baseline)** | **ATO PAYG Schedules**, **Superannuation Guarantee (Administration) Act 1992**, **Fair Work Act**, **STP Phase 2** | 7-step AU gross-to-net; effective-dated FY tax brackets, Medicare levy, HELP/STSL tables, SG rate (11.5% → 12% from 1 July 2025) & Maximum Super Contribution Base, pre-tax salary sacrifice vs. post-tax ECM handling, and State Payroll Tax thresholds. |
| **New Zealand** | **Inland Revenue PAYE**, **KiwiSaver Act** | PAYE withholding, ACC earners' levy, and employer/employee KiwiSaver contribution tiers. |
| **United Kingdom** | **HMRC PAYE / RTI**, **Auto-Enrolment Pensions** | UK tax codes, Class 1 Employee/Employer National Insurance, and workplace pension contributions. |
| **United States** | **IRS Publication 15**, **FICA / FUTA / SUTA** | Federal/state income tax withholding, Social Security & Medicare (FICA), and pre-tax 401(k)/Section 125 deductions. |
| **European Union** | Local national social-security & income-tax schedules | Jurisdiction-pluggable rule IDs per effective date with EUR minor-unit precision. |

---

## 4. Inputs, Outputs, Business Logic, Process Workflows & Lifecycle State Machines

### 4.1 Core Inputs & Outputs

- **Inputs:** Employee master profiles, pay period dates, timesheet/salary hours, allowances, pre-tax & post-tax deduction instructions (including `agreement_id` for novated leases), effective-dated statutory rule IDs, or imported CSV payslips.
- **Outputs:** Immutable per-worker gross-to-net calculation snapshots, payslip documents, balanced `Entry.Books` payroll journals, signed `PAYROLL_DEDUCTION_ACKNOWLEDGED` messages to `Entry.Lease`, and Payroll-owned obligation/settlement-evidence records. Entry.Pay does **not** currently generate net-pay/super payment batches or send payment instructions to `Entry.Treasury`.

### 4.2 Precision, Rounding & Period Lock

- All earnings, deductions, taxes, and net pay are computed and stored in **integer minor units (cents)**.
- ATO PAYG withholding rounds to whole dollars per ATO Schedule 1 rules before storing as integer cents (`dollars * 100`).
- Pay runs cannot be posted into a locked `Entry.Books` accounting period; corrections to a closed period must be processed as an explicit **Adjustment / Off-Cycle Pay Run** in the current open period.

### 4.3 Pay Run Execution & Deduction Acknowledgement Workflow (UML Activity)

```mermaid
flowchart TD
    START([Create Pay Run<br/>for Pay Period]) --> LOAD[Load Active Employees &<br/>Effective-Dated Deduction Rules]
    LOAD --> CALC[Run 7-Step Gross-to-Net<br/>Persist Immutable Calculation Batch]
    CALC --> REVIEW[Submit Pay Run<br/>for Checker Approval]
    REVIEW --> APPROVE{Independent Checker<br/>Approves Pay Run?}
    APPROVE -->|Rejected| RECALC[Return to DRAFT<br/>with Audit Reason]
    RECALC --> CALC
    APPROVE -->|Approved| POST[Post Balanced Payroll Journal<br/>to Entry.Books]
    POST --> ACK[Snapshot Agreement-Linked Deductions<br/>into Durable Ack Outbox]
    ACK --> DISPATCH[Background Dispatcher Sends Signed<br/>PAYROLL_DEDUCTION_ACKNOWLEDGED to Entry.Lease]
    POST --> OBLIGATIONS[Retain Payroll Obligations<br/>& Settlement Evidence Requirements]
    OBLIGATIONS -.-> TREAS[Future payment interface<br/>(not implemented; no batch link)]
```

### 4.4 Pay Run Lifecycle State Machine (UML State Machine)

```mermaid
stateDiagram-v2
    [*] --> DRAFT
    DRAFT --> CALCULATED : calculate_gross_to_net
    CALCULATED --> DRAFT : edit_inputs_or_recalculate
    CALCULATED --> APPROVED : approve_pay_run
    APPROVED --> CALCULATED : revoke_approval
    APPROVED --> POSTED : post_to_books
    POSTED --> REVERSED : post_reversal_run
    POSTED --> [*]
    REVERSED --> [*]
```

---

## 5. Accounting Processes & Posting Rules

> **Source-Verified Live Audit:** See [Cross-Module Accounting Posting Rules Register](../accounting-posting-rules-register.md) for current direct-journal vs. outbox producer status.

**Current posting path (source-verified; transport non-conforming):** Payroll resolves the effective-dated mapping keys, synthesizes journal lines from the calculated role/side/amount components, persists a durable posting intent, then calls the injected Books `accountingCommands.executeCommand()` service directly in-process. A legacy direct `ledger.createJournalEntry()` fallback also remains in the ordinary posting path. Payroll receives Books ledger/database/accounting-command objects through application composition and uses the Books DB for account lookups. These are prohibited cross-module in-process dependencies. The target is the published, authenticated Books `POST /api/v1/accounting/commands` endpoint for posting and published Books query endpoints for ledger/account metadata; remove all injected Books service/database references and the direct fallback under #1035 AC-07.1. The persisted run must continue to store the Books journal-entry reference, and the calculation/posting intent must retain its source and mapping context.

The names `payroll.run_posted`, `payroll.super_accrued`, `payroll.payroll_tax_accrued` and `payroll.net_disbursed` are present in the default posting-rule preset catalogue, but repository source has no current Payroll producer for them and `PAYROLL_RUN_POSTED` is retired (#1179). They are not the live Payroll posting path. The `novated.deduction` preset is likewise not a current Payroll/Leasing event. Do not enable or use these preset event names as a substitute for the current Payroll command path or for settlement evidence; their separate code disposition is tracked under the role/ownership work.

`PAYROLL_DEDUCTION_ACKNOWLEDGED` is the current signed Payroll-to-Leasing event. It records an actual withheld component only; it creates no Books journal, does not credit the operational profile pool and does not prove provider remittance. No Payroll net-pay/super payment instruction is currently emitted to Treasury. A liability may be reduced only by the accepted role-specific settlement evidence contract (see #619).

---

## 6. Database Schema & Persistence Architecture

- **Database Path:** `data/apps/payroll/<slug>.db` (isolated SQLite WAL database per tenant).
- **Migrations:** Forward-only via `payroll_migrations`.
- **Functional currency:** Every new calculation batch snapshots the server-resolved Books ledger currency and sets `currency_verified = 1`. Rows migrated from older schemas retain `currency_verified = 0`; a legacy `currency = 'AUD'` migration default is not proof and classifies as `UNKNOWN`. Every newly posted Payroll run stores the exact verified currency in nullable `payroll_runs.currency` and sets `currency_verified = 1`; historical rows remain `NULL` with marker `0` and cannot be promoted or relabelled. Both fields are immutable after insertion.

```mermaid
erDiagram
    PAYROLL_RUNS ||--o{ PAYROLL_LINES : contains
    PAYROLL_CALCULATION_BATCHES ||--o{ PAYROLL_CALCULATION_LINES : snapshots
    PAYROLL_CALCULATION_LINES ||--o{ PAYROLL_CALCULATION_DEDUCTIONS : includes
    PAYROLL_RUNS ||--o{ PAYROLL_DEDUCTION_ACKNOWLEDGEMENTS : dispatches

    PAYROLL_RUNS {
        string id PK
        string entity_id
        string ledger_id
        string currency
        boolean currency_verified
        string period_start
        string period_end
        string pay_date
        string status
        int total_gross_cents
        int total_payg_cents
        int total_super_cents
        int total_net_cents
        string books_journal_entry_id
    }
    PAYROLL_LINES {
        string id PK
        string run_id FK
        string worker_ref
        int gross_cents
        int pre_tax_deductions_cents
        int payg_cents
        int post_tax_deductions_cents
        int super_cents
        int net_cents
    }
    PAYROLL_CALCULATION_BATCHES {
        string id PK
        string idempotency_key
        string rule_set_id
        string currency
        boolean currency_verified
        string created_at
    }
    PAYROLL_CALCULATION_LINES {
        string id PK
        string batch_id FK
        string worker_ref
        int ote_cents
        int gross_cents
        int payg_cents
        int sg_cents
        int net_cents
    }
    PAYROLL_CALCULATION_DEDUCTIONS {
        string id PK
        string calc_line_id FK
        string deduction_type
        string agreement_id
        int amount_cents
    }
    PAYROLL_DEDUCTION_ACKNOWLEDGEMENTS {
        string id PK
        string run_id FK
        string agreement_id
        int amount_cents
        string delivery_state
        string lease_ack_id
    }
```

---

## 7. Outbox, Inter-Module Flows & Event Contracts

- **Payroll → Books:** Posts balanced multi-line payroll journals using effective-dated clearing roles and stores `books_journal_entry_id` on the pay run.
- **Payroll → Leasing (`acknowledgement-dispatcher.js`):** Durable leased outbox with a tenant-specific, lazy-start 30-second retry poller, immediate post-run dispatch, a protected manual dispatch route and dead-lettering after exhausted retries. After process restart the poller is reattached on the first authenticated Payroll API request for that tenant; this is not a process-start scheduler. The tenant timer cleanup, stale-callback guard and same-slug recreation are implemented and verified by #1034 AC-06.2. The dispatcher delivers signed `PAYROLL_DEDUCTION_ACKNOWLEDGED` events carrying exact worker, agreement ID, tax treatment (pre-tax vs. post-tax ECM), currency, and minor-unit amount.

```mermaid
sequenceDiagram
    participant Checker as Payroll Approver
    participant Pay as Entry.Pay
    participant Books as Entry.Books
    participant Lease as Entry.Lease

    Checker->>Pay: POST /payroll/api/v1/runs/:id/post
    Pay->>Books: Post balanced Wages / PAYG / Super / Clearing journal
    Books-->>Pay: 200 OK { journal_entry_id }
    Pay->>Pay: Persist journal_entry_id & snapshot deduction acks in outbox
    Pay-->>Checker: 200 OK (Pay Run POSTED)

    Note over Pay,Lease: Durable Background Retry Worker
    Pay->>Lease: POST /leasing/api/v1/inbox/payroll-deduction-acknowledgements<br/>(HMAC Signed, Idempotency-Key)
    Lease-->>Pay: 200 OK { ack_id, pool_tx_id }
    Pay->>Pay: Mark acknowledgement ACKNOWLEDGED
```

---

### Books v1 event payload schema registrations (#1278)

Payroll has no Books ledger-event producer contract: the canonical production path is the durable `payroll_posting_operations` intent followed by Books accounting command `journal.post_external` (`sourceSystem: entry.payroll`), with independent Books validation, persisted journal identity and mutation/retry recovery. The unused `PAYROLL_RUN_POSTED` declaration has been retired (#1179); a retired receiver request fails closed with `PAYROLL_EVENT_TYPE_RETIRED`. Payroll↔Books reconciliation uses `GET /payroll/api/v1/reconciliation/control-balances` over the Books #1119 API-only HTTP bridge for mapped liability roles (`NET_PAY_LIABILITY`, `PAYG_WITHHOLDING_LIABILITY`, `SUPERANNUATION_LIABILITY`, `PAYROLL_TAX_LIABILITY`), including pending posting/settlement/acknowledgement separation and stale/scope/unavailable fail-closed behaviour.

## 8. Permissions, Permission Sets, Capability Graph & Actor/Use-Case Diagram

### 8.1 Capability Catalogue (from `src/models/auth/permission-graph.js`)

| Capability Key | Kind | Control Role | UI Slot / Action | Explicit SoD Conflicts |
| :--- | :--- | :--- | :--- | :--- |
| `payroll:employee:lookup` | `lookup` | Observer | Backend reference lookup for pay-run preparation | — |
| `payroll:employee:read` | `read` | Observer | `payroll.tab.employees` | — |
| `payroll:employee:manage` | `write` | Custodian | `payroll.action.manage_employee` | `payroll:run:approve` |
| `payroll:run:lookup` | `lookup` | Observer | Backend reference lookup | — |
| `payroll:run:read` | `read` | Observer | `payroll.tab.runs` | — |
| `payroll:run:create` | `write` | Maker | `payroll.action.prepare_run` | `payroll:run:approve` |
| `payroll:run:approve` | `approve` | Checker | `payroll.action.approve_run` | `payroll:employee:manage`, `payroll:run:create` |

### 8.2 Actor & Use-Case Diagram (UML Use-Case)

```mermaid
flowchart LR
    HR(["HR / Employee<br/>Custodian"])
    MAKER(["Payroll Officer<br/>(Maker)"])
    CHECKER(["Payroll Approver<br/>(Checker)"])
    AUDITOR(["Auditor /<br/>Read-Only"])

    subgraph PayBoundary["Entry.Pay System Boundary"]
        UC1(("Maintain Employee Records,<br/>Bank & Tax Declarations"))
        UC2(("Run 7-Step Gross-to-Net<br/>& Prepare Pay Run"))
        UC3(("Import CSV Payslips"))
        UC4(("Approve & Post Pay Run"))
        UC5(("Monitor Deduction Ack<br/>Delivery to Entry.Lease"))
        UC6(("Export STP / Payslips &<br/>Audit Clearing Balances"))
    end

    HR --> UC1
    MAKER --> UC2
    MAKER --> UC3
    CHECKER --> UC4
    CHECKER --> UC5
    AUDITOR --> UC6
```

---

## 9. Segregation of Controls, Roles & Duties (SoD) — And How It Drives UI/UX

- **Explicit Custodian vs. Checker Conflict:** `payroll:employee:manage` conflicts with `payroll:run:approve` (cannot both maintain employee records and approve pay runs).
- **`SOD-HIGH-02`:** Payroll Processor conflicts with Treasury Cash/Reconciliation (prevents concealing ghost-employee disbursements).
- **`SOD-HIGH-03` & `SOD-CRIT-02`:** Payroll Operator cannot override Books control accounts; Module Admin cannot also approve pay runs.
- **UI/UX Enforcement:** If a user holds `payroll:employee:manage`, the **Approve Pay Run** action is hidden/disabled with plain-English guidance (*"Users who manage employee records cannot approve pay runs"*). Under Two-Party governance, the Diagnostic & Fixer Wizard explains that Employee Maintenance + Pay Run Preparation can belong to Co-Owner A while Pay Run Approval + Bank Reconciliation belong to Co-Owner B.

---

## 10. REST API Surface & Functional Mapping

Base path: `/payroll/api/v1`.

| Method & Path | Purpose | Required Capability |
| :--- | :--- | :--- |
| `GET /status` | Module health, schema version, acknowledgement queue depth | Authenticated |
| `GET /runs` · `POST /runs` | List or create/post payroll runs | `payroll:run:read` / `:create` |
| `POST /parse-csv` | Parse uploaded CSV payslip/payroll export into structured lines | `payroll:run:create` |
| `POST /gross-to-net/calculate` | Stateless 7-step AU gross-to-net preview | `payroll:run:create` |
| `POST /calculations` · `GET /calculations/:id` | Persist or inspect immutable, idempotent calculation batch snapshots | `payroll:run:create` / `:read` |
| `POST /pay-runs/validate-transition` | Validate allowed pay-run state transitions | `payroll:run:read` |
| `GET /acknowledgements` · `POST /acknowledgements/dispatch` | Inspect and trigger signed Leasing deduction acknowledgement delivery | `payroll:run:approve` |

---

## 11. Common Platform Functionality & Shared Infrastructure

- Enforces tenant, entity, and ledger scoping on every request and outbox payload.
- Uses the shared destination-neutral outbox retry/lease/dead-letter lifecycle for Leasing acknowledgements. A tenant-specific 30-second poller is reattached lazily on the first authenticated Payroll API request after restart. `router.closeAll` marks tenant contexts closed, clears every timer and timer-map entry, closes databases and allows a recreated tenant slug to attach a fresh worker (#1034 AC-06.2).
- Integrates with Start Discovery (`personal_au_household_v1`) via `primary_net_income`.

---

## 12. UI/UX Architecture, ASCII Wireframes, Role-to-UI Mapping & Form Contracts

![Entry.Pay v2.0 Daintree Workbench Wireframe](wireframes/entry-pay/workbench.svg)

> **Wireframe Callouts:** **①** Role-gated primary CTAs (open full-page inline forms, never cramped modals) · **②** Concise 3-KPI headline strip · **③** Governance & Segregation of Duties control banner.

### 12.1 Workbench Layout (`/v2/#payroll`)

```text
+---------------------------------------------------------------------------------+
| Entry.Pay   [v2.0 Daintree]                                    [+ New Pay Run]  |
| 7-step Gross-to-Net calculations, pay-run approvals & deduction clearing.       |
+---------------------------------------------------------------------------------+
|  [ LAST NET PAY ]        [ PAYG + SUPER DUE ]      [ PENDING APPROVALS ]        |
|  $28,450.00              $11,920.00                1 pay run                    |
+---------------------------------------------------------------------------------+
|  Pay Runs   |  Employees  |  Calculations & CSV  |  Deduction Acknowledgements  |
|  ========                                                                       |
|  PERIOD               PAY DATE     GROSS        NET PAY      STATUS             |
|  01 Dec – 14 Dec      15 Dec 2026  $36,200.00   $28,450.00   Posted             |
|  15 Dec – 28 Dec      29 Dec 2026  $36,200.00   $28,450.00   Calculated         |
+---------------------------------------------------------------------------------+
```

### 12.2 Role-to-UI Mapping

| Role | Visible Tabs | Primary Actions |
| :--- | :--- | :--- |
| **HR Custodian** | Employees | `+ Add Employee`, `Update Tax / Super Details` |
| **Payroll Officer (Maker)** | Pay Runs, Calculations & CSV, Acknowledgements | `+ New Pay Run`, `Calculate Gross-to-Net`, `Import CSV` |
| **Payroll Approver (Checker)** | Pay Runs, Acknowledgements | `Approve & Post Pay Run`, `Retry Failed Ack` |
| **Auditor / Observer** | All tabs (read-only) | `Export Payslips`, `Download Clearing Summary` |

### 12.3 Inline Form Contract: New Pay Run / Calculation Batch

| Field | Type & Constraints | Validation & Behaviour |
| :--- | :--- | :--- |
| `period_start` / `period_end` / `pay_date` | ISO Dates (`start <= end`, `pay_date >= start`) | Determines which effective-dated statutory tax/SG rule set applies. |
| `rule_set_id` | Select (effective-dated FY rule identifier) | Mandatory; rejects unknown or expired rule sets. |
| `worker_lines[]` | Dynamic inline rows (worker, OTE, overtime, pre-tax & post-tax deductions) | Each novated deduction line requires a valid `agreement_id`. |
| `idempotency_key` | Auto-generated UUIDv4 per submission | Prevents duplicate calculation batches or double-posted pay runs. |

---

## 13. Failure Modes, Error Catalogue & Operational Diagnostics

| Error Code | HTTP | Cause | Operator / Recovery Action |
| :--- | :---: | :--- | :--- |
| `PAYROLL_INVALID_TRANSITION` | `409` | Attempted to skip a required pay-run state (e.g. `DRAFT → POSTED`) | Run Gross-to-Net calculation and obtain Checker approval first. |
| `PAYROLL_SOD_VIOLATION` | `403` | Approver also holds `payroll:employee:manage` or prepared the pay run | Have an independent Payroll Approver sign off the run. |
| `PAYROLL_RULE_SET_MISSING` | `422` | Effective-dated OTE/SG/PAYG rule identifier missing for pay date | Select or configure the active financial-year rule set before calculating. |
| `PAYROLL_ACK_DEAD_LETTERED` | `502` | `Entry.Lease` inbox rejected a signed deduction acknowledgement after max retries | Inspect agreement ID and signing key in **Deduction Acknowledgements**, then replay. |

---

## 14. Test & Verification Matrix

| Test Layer | Suite / File Focus | Key Assertions |
| :--- | :--- | :--- |
| **Unit — Gross-to-Net** | `gross-to-net.js` | Exact 7-step AU calculations, pre-tax vs. post-tax ECM ordering, SG on OTE, integer-cent totals. |
| **Integration — Calculation Snapshots** | `payroll-service.js` | Immutable idempotent batch persistence, effective-dated rule IDs, agreement-linked deductions. |
| **Integration — Signed Ack Dispatcher** | `acknowledgement-dispatcher.js` | HMAC signing, durable retry after restart, Leasing inbox acceptance, dead-letter after exhaustion. |
| **Architecture & SoD** | `test/architecture/module-registry/*`, `permission-graph.js` | `payroll:employee:manage` vs. `payroll:run:approve` conflict and `SOD-HIGH-02` enforcement. |

---

## 15. Non-Goals, Boundaries & Future Extension Points

- **Non-Goals:** `Entry.Pay` does not perform HR performance reviews, leave-rostering shift optimisation, or direct bank-file transmission (delegated to `Entry.Treasury`).
- **Extension Points:** Direct ATO STP Phase 2 DSP gateway submission, SuperStream clearing-house API integration, and automated leave-liability accrual journals (`payroll.leave_accrued`).

---

## 16. Document History

| Version | Date | Summary of Changes | Reference |
| :--- | :--- | :--- | :--- |
| `0.1` | `2026-12-14` | Initial canonical Level 4 module specification for Entry.Pay. | `812b190c` |
| `0.2` | `2026-12-20` | Audited cross-module payroll posting rules and clearing accounts. | `#227`, `6917cc96` |
| `0.3` | `2026-12-22` | Clarified Payroll source-of-truth, evidence-backed calculation snapshots, and Novated deduction acknowledgement contract. | `#529`, `#530`, `#541` |
| `1.0` | `2026-12-22` | Upgraded to the Entry.ERP Module Specification Standard (16-section target contract, 6-diagram UML suite, metadata table, and Document History). | `2186e19c`, `318babf7` |
| `1.1` | `2026-12-22` | Embedded Daintree v2 SVG wireframe in Section 12 and enriched Section 2.4 with design decisions from completed/active `devdocs/plans/` blueprints. | `main` |
| `1.2` | `2027-01-01` | Documented the Books `PAYROLL_RUN_POSTED` v1 receiver-only schema declaration and confirmed the current Payroll direct journal-posting path. | `#1278` |
| `1.3` | `2027-01-02` | Documented verified acknowledgement worker timer cleanup, stale-callback suppression, same-slug recreation and multi-tenant close behaviour. | `#1034` |


## Background acknowledgement worker and tenant lifecycle — 2026-12-29

The Payroll→Leasing acknowledgement outbox has a module-owned recurring poller; it is not managed by a shared scheduler.

- `ensureAcknowledgementWorker(ctx, leasingBaseUrl)` in `apps/payroll/app.js` creates one unref'd 30-second interval per tenant slug. The timer calls `dispatchPayrollAcknowledgementOutbox`; `getPayrollContext` attaches it lazily on the first authenticated Payroll API request after process restart. Posting a calculation batch also attempts immediate delivery. The protected `POST /api/v1/acknowledgement-outbox/dispatch` endpoint allows manual dispatch.
- The destination is `ENTRY_LEASING_BASE_URL` when configured, otherwise the local listener port. The worker does not trust Host or forwarded-host headers.
- **Verified lifecycle behaviour (#1034 AC-06.2):** `router.closeAll` marks each cached tenant context closed, clears every `acknowledgementWorkerTimers` entry, closes cached Payroll databases and clears the DB cache. A timer callback returns immediately when its context is closed or its database is absent, so a stale callback cannot dispatch against a closed DB. The first authenticated Payroll API request after close or same-slug tenant recreation opens a fresh context and attaches a new worker. Multiple tenant slugs keep independent timers and closeAll clears all of them.
- **Evidence:** `test/integration/payroll/payroll-acknowledgement-worker-lifecycle.test.js` deterministically starts workers through authenticated HTTP status requests, verifies close cleanup, stale-callback suppression, same-slug recreation and multi-tenant cleanup.
- The packaged launchd/systemd services start and supervise the Entry web application only. No separate packaged timer/worker unit or production scheduler dependency is present in repository configuration. Host-level cron or external orchestration remains unknown.
