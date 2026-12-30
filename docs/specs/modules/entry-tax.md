# Module Specification: `Entry.Tax` (`entry.tax`)

| Metadata | Details |
| :--- | :--- |
| **Document Level** | Level 4 — Canonical Module Specification |
| **Spec Standard** | [Module Specification Standard](../module-specification-standard.md) |
| **Canonical Module Key** | `entry.tax` (`tax`) |
| **Codebase Path** | `apps/tax/` |
| **Canonical UI / API Mount** | `/tax` (v2 workbench `/v2/#tax`) and `/tax/api/v1/*` |
| **Governing ADRs** | [ADR-0008](../../adr/0008-cross-module-domain-ownership-matrix.md), [ADR-0009](../../adr/0009-entity-book-type-vs-ui-profile.md), [ADR-0012](../../adr/0012-per-module-rbac-and-cross-module-sod-conflict-matrix.md) |
| **Companion Domain Specs** | [Cash-Basis GST & BAS Adjustments](../cash-basis-gst-and-bas-adjustments.md) · [Tax Jurisdictions Specification](../tax-jurisdictions-spec.md) |
| **Last Source Audit** | 2026-12-22 |

---

## 1. Domain Primer, Module Overview, Scope & Where It Fits

### 1.1 Plain-English Domain Primer (Zero Prior Knowledge Assumed)

Every business and individual taxpayer must periodically report their income, indirect taxes, and employee fringe benefits to the tax authority (such as the **ATO** in Australia, **IRD** in New Zealand, **HMRC** in the UK, or **IRS** in the US). `Entry.Tax` is the **statutory compliance, workpaper, and evidence-governance module** that turns raw accounting balances from `Entry.Books` and specialist subledgers into auditable tax returns and accountant **Review Packs**.

In Australia (Entry's baseline jurisdiction), `Entry.Tax` covers four core compliance areas:
1. **GST & BAS (Business Activity Statement):** Businesses registered for Goods and Services Tax (10%) collect GST on sales (**1A — GST on sales**) and claim **Input Tax Credits (ITCs)** on business purchases (**1B — GST on purchases**). The net difference is paid to or refunded by the ATO monthly or quarterly.
2. **PAYG Withholding & Instalments (BAS / IAS):** Income tax withheld from employee wages (`W1`/`W2`) and quarterly business income-tax prepayments.
3. **Capital Gains Tax (CGT) Parcels & Loan Interest Deductibility:** The target model tracks realised gains/losses and holding periods from `Entry.Investments` and fixed-asset tax adjustments from `Entry.Assets`, alongside deductible vs. private-redraw interest splits from `Entry.Loan`. Current Loan-interest ingestion is implemented; CGT parcel ingestion/workpaper consumption is not. The `cgt_parcels` / `cgt_disposals` schema alone is not a live integration (#1037 AC-05/06).
4. **Fringe Benefits Tax (FBT) & Employee-Vehicle Evidence (`#535`):** Recording immutable, independently approved evidence snapshots for **per-invoice GST input tax credit entitlement** and **per-agreement FBT / RFBA assessments** on novated vehicles — ensuring an electric vehicle (EV) can have \$0 FBT payable while still accurately tracking its **Reportable Fringe Benefits Amount (RFBA)** contribution.

**Key Terms Glossary**
- **BAS (Business Activity Statement):** Periodic ATO return reporting GST, PAYG withholding, and PAYG instalments.
- **Input Tax Credit (ITC):** GST paid on a creditable business purchase that a GST-registered entity can claim back on its BAS, provided it holds a valid tax invoice.
- **Cash vs. Accrual GST Basis:** Under *Accrual* basis, GST is reported when invoices are issued/received; under *Cash* basis, GST is reported only when money actually enters or leaves the bank.
- **FBT Year:** Runs from **1 April to 31 March** in Australia (distinct from the standard 1 July – 30 June income-tax financial year).
- **Gross-Up Rate:** A statutory multiplier (Type 1 `2.0802` where GST credits were claimed; Type 2 `1.8868` otherwise) applied to fringe benefits to reflect the pre-tax salary an employee would have needed to earn to buy the benefit out of after-tax income.
- **Review Pack:** A frozen, tamper-evident snapshot of all workpapers, GL balances, and evidence decisions prepared for a registered tax agent or auditor before lodgement.

### 1.2 Where `Entry.Tax` Fits in Entry.ERP

`Entry.Tax` is intended to be a **read-and-govern compliance aggregator**. The target model reads authoritative GL balances from `Entry.Books` and tax-relevant summaries from `Entry.Loan`, `Entry.Lease`, `Entry.Pay`, and `Entry.Investments`. It never mutates historical GL journals directly; settlement payments or statutory accrual adjustments flow through approved `Entry.Books` journals / `Entry.Treasury` remittances. These are target ownership boundaries, not proof that every source adapter is currently implemented.

```mermaid
%% Target-state relationships; see current implementation reconciliation below.
flowchart LR
    subgraph Sources["Authoritative Sources (Read-Only Inputs)"]
        BOOKS["Entry.Books<br/>(GST Collected 2100,<br/>GST Paid 2110 & P&L)"]
        LOAN["Entry.Loan<br/>(Deductible vs Private<br/>Interest Splits)"]
        LEASE["Entry.Lease<br/>(Novated Vehicle &<br/>FBT/ECM Facts)"]
        INV["Entry.Investments<br/>(Realised CGT Parcels<br/>& Franking Credits)"]
    end

    TAX["Entry.Tax<br/>(Tax Periods, BAS/IAS Workpapers,<br/>Employee-Vehicle GST/FBT Evidence &<br/>Immutable Review Packs)"]

    subgraph Outputs["Compliance & Settlement"]
        AGENT["Tax Agent / Auditor<br/>(Immutable Review Pack)"]
        SETTLE["Entry.Books / Entry.Treasury<br/>(BAS Settlement Payment)"]
    end

    BOOKS -.->|"Target: authoritative GL balances"| TAX
    LOAN -.->|"Declared target: interest summary<br/>(no current Loan producer)"| TAX
    LEASE -.->|"Agreement & vehicle facts"| TAX
    INV -.->|"CGT parcels & holding periods"| TAX
    TAX -->|"Frozen Review Pack Snapshot"| AGENT
    TAX -.->|"BAS / FBT Settlement Obligation"| SETTLE
```

### Current implementation reconciliation — 2026-12-29

The diagram above is a target-state domain model. The current mounted Tax application and `getPeriodWorkpaper()` implementation do not yet implement all depicted module feeds:

- **Books→Tax:** No Books query client or authoritative trial-balance/GST snapshot assembly was found in the Tax app/service. The current workpaper does not read Books balances.
- **Loans→Tax:** Tax exposes authenticated `POST /api/v1/loan-interest-summaries/ingest` and persists Loan-interest summaries, but no Loan-side producer, client, outbox event or delivery adapter was found. This is a receiver without a verified module producer.
- **Leasing→Tax:** Leasing FBT/RFBA/ECM facts are declared as Tax inputs; no Leasing producer/Tax receiver adapter was found.
- **Investments→Tax:** Investments owns tax lots and calculates realised gains locally; no Tax producer/adapter or Tax workpaper consumption of `cgt_parcels` was found.
- **Payroll→Tax:** Payroll calculates PAYG/HELP amounts, but no Payroll producer/Tax receiver feed or Tax workpaper query was found.
- **Tax→Treasury/Books:** Settlement obligations are declared, but no Tax settlement outbox/dispatcher or Treasury tax-schedule receiver was found.

The Tax app currently assembles workpaper data from Tax-local `loan_interest_tax_summaries` and employee-vehicle GST/FBT assessment records. These source/specification gaps are tracked by [#1037 AC-03/05/06/07](https://github.com/chrissherlock/entry/issues/1037) and the canonical pairwise catalogue [#1109](https://github.com/chrissherlock/entry/issues/1109). Do not report these target relationships as implemented integrations until producer, receiver, transport, scope, provenance and lifecycle evidence is available.

### 1.3 Module Scope (In-Scope vs. Out-of-Scope)

| In-Scope (`Entry.Tax` Owns) | Out-of-Scope (Owned Elsewhere) |
| :--- | :--- |
| Statutory tax periods (FY, BAS, IAS, FBT Year) and lifecycle (`OPEN → REVIEW → LOCKED → LODGED`) | Authoritative GL journal storage, GST posting lines, and accounting period locks (`Entry.Books`) |
| BAS/GST workpaper aggregation (Accrual and Cash basis) and immutable accountant Review Packs | Daily bank reconciliation and EFT payment execution (`Entry.Treasury`) |
| Ingestion of deductible vs. non-deductible loan interest summaries from `Entry.Loan` | Computing daily offset loan interest schedules (`Entry.Loan`) |
| CGT parcel register and holding-period discount tracking (target; current DB schema only, no ingestion or workpaper query) | Recording brokerage trades and 8-dp share lots (`Entry.Investments`) |
| Immutable, independently approved employee-vehicle GST component assessments and FBT/RFBA evidence snapshots (`#535`) | Executing employee pay runs or STP Phase 2 reporting (`Entry.Pay`) |

---

## 2. Historical Decisions, Account Decisions & Module Domain Decisions

### 2.1 Historical & Architectural Decisions

| Reference | Decision | Rationale & Impact |
| :--- | :--- | :--- |
| `#535` | Persist immutable, idempotent, independently approved employee-vehicle GST component assessments and FBT year snapshots (`employee_vehicle_gst_component_assessments`, `employee_vehicle_fbt_assessments`) | Prevents inferring GST credits from payroll deductions alone; enforces per-invoice evidence (supplier GST registration, employer GST registration, taxable supply, recipient, tax invoice, car-limit cap) and separates FBT payable from RFBA contribution so exempt EVs record \$0 FBT with accurate RFBA. |
| `grossUpRateScaled` | Store FBT rates in integer basis points and `grossUpRateScaled` using a fixed denominator of `1,000,000` (e.g. `2.0802` → `2080200`) | Eliminates floating-point drift in statutory FBT/RFBA calculations. |
| `ADR-0008` & `#227` | `Entry.Tax` reads authoritative Books balances and never mutates historical GL entries | Preserves single-source-of-truth ledger integrity; BAS settlement is posted cleanly via Books/Treasury. |
| `ADR-0012` | Enforce `SOD-HIGH-06` (Tax Filer vs. Books Control Override) and `SOD-CRIT-02` (Module Admin vs. Approver) | Prevents a user from altering historical GL control accounts to manipulate a tax return they are about to lodge. |

### 2.2 Account & Ledger Decisions

- **Primary Tax Accounts Read from `Entry.Books`:** `2100` GST Collected, `2110` GST Paid (Input Tax Credits, contra-liability), `2120` BAS / ATO Clearing Account, `2210` PAYG Withholding Payable, `2150` FBT Payable.
- **RFBA Is Not a Journal:** Reportable Fringe Benefits Amounts are statutory disclosure figures aggregated per employee for annual reporting and never generate a double-entry ledger journal.

### 2.3 Module Domain Decisions

1. **Evidence-First ITC Validation:** The service rejects any positive GST Input Tax Credit (`assessed_itc_cents > 0`) unless supplier GST registration, employer claimant GST registration, taxable-supply status, recipient, tax-invoice/waiver evidence, and creditable-purpose facts all support it.
2. **Locked Periods Are Strictly Immutable:** Once a tax period transitions to `LOCKED` or `LODGED`, new assessments, loan-summary ingestions, or workpaper edits are rejected with `409 Conflict`.
3. **Personal vs. Business Context:** Personal books focus on **Annual Income Tax, Deductible Loan Interest & CGT**; Business books surface **BAS / GST, PAYG, FBT & Employee-Vehicle Evidence**.

### 2.4 Design Decisions Grounded in Completed & Active Devdocs Plans
- **Entry.Tax Mini Specification** ([2026-11-20-entry_tax_mini_spec.md](../../../devdocs/plans/completed/2026-11-20-entry_tax_mini_spec.md)): Establishes loan interest deductibility and redraw-tainting classifications (`DEDUCTIBLE`, `PRIVATE`, `MIXED_APPORTIONED`) consumed from `Entry.Loan`, CGT parcel coordination with `Entry.Investments` & `Entry.Assets`, and FBT packaging records coordinated with `Entry.Lease` & `Entry.Pay`.

---

## 3. Jurisdictional & Legal Compliance Rules

| Jurisdiction | Governing Standard / Statute | Key Rules Implemented in `Entry.Tax` |
| :--- | :--- | :--- |
| **Australia (Baseline)** | **A New Tax System (GST) Act 1999**, **FBTAA 1986**, **ITAA 1997** (CGT), **TR 2000/2** | 10% GST (G1/1A/1B BAS labels), Cash vs. Accrual GST basis, Luxury Car Limit ITC cap, FBT year (1 Apr – 31 Mar) with Type 1 (`2.0802`) & Type 2 (`1.8868`) gross-up rates, EV FBT exemption with mandatory RFBA tracking, 50% CGT discount (> 12 months holding for individuals/trusts). |
| **New Zealand** | **Goods and Services Tax Act 1985** | 15% GST return periods (1-, 2-, or 6-monthly), Payments vs. Invoice basis, NZ FBT quarters. |
| **United Kingdom** | **Value Added Tax Act 1994** (MTD) | 20% Standard / 5% Reduced / 0% Zero-rated VAT boxes (Boxes 1–9) for Making Tax Digital (MTD) workpapers. |
| **United States** | **Internal Revenue Code (IRC)** | State/local sales-tax liability summaries, short-term vs. long-term capital gains (> 1 year), Schedule C/E/D workpaper exports. |
| **European Union** | **EU VAT Directive (2006/112/EC)** | Standard/reduced VAT rates, intra-community reverse-charge tagging, and periodic VAT return summaries. |

---

## 4. Inputs, Outputs, Business Logic, Process Workflows & Lifecycle State Machines

### 4.1 Core Inputs & Outputs

- **Inputs:** Current service inputs include Tax period definitions, ingested `Entry.Loan` deductible-interest summaries, and assessor-submitted employee-vehicle GST/FBT evidence packets with authoritative source references. Books trial-balance/tax-code summaries and CGT disposal parcels are target inputs only; the current Tax app does not yet query Books or ingest/read CGT parcels.
- **Outputs:** Period BAS/IAS/FY workpapers, immutable approval decisions on GST/FBT evidence assessments, frozen accountant Review Packs, and BAS settlement obligations.

### 4.2 Precision, Rounding & Period Lock

- Monetary amounts are stored in **integer minor units (cents)**; statutory BAS whole-dollar truncation (ATO drops cents on BAS labels 1A/1B) is applied at the presentation/lodgement layer while preserving exact cent reconciliation to `Entry.Books` (with rounding cents tracked in a rounding workpaper line).
- FBT rates use integer basis points (`bps`); gross-up rates use `1,000,000` fixed-point scaling (`grossUpRateScaled`).
- Locking a tax period in `Entry.Tax` coordinates with `Entry.Books` period close so underlying GL balances cannot drift after review.

### 4.3 Tax Period Preparation, Evidence Approval & Lodgement Workflow (UML Activity)

```mermaid
flowchart TD
    START([Create Tax Period<br/>BAS / IAS / FBT / FY]) --> COLLECT[Read Authoritative GL Balances<br/>from Entry.Books]
    COLLECT --> INGEST[Ingest Loan Interest Splits (current),<br/>Vehicle Evidence (current); CGT Parcels (target only)]
    INGEST --> ASSESS[Assessor Submits GST / FBT<br/>Evidence Snapshots]
    ASSESS --> DECIDE{Independent Approver<br/>Approves Evidence?}
    DECIDE -->|Rejected| REVISE[Record Immutable Rejection &<br/>Submit Revised Assessment]
    REVISE --> ASSESS
    DECIDE -->|Approved| WORKPAPER[Generate Period Workpaper<br/>& Move Period to REVIEW]
    WORKPAPER --> LOCK{Tax Approver Locks<br/>Period & Generates Review Pack?}
    LOCK -->|Revisions Needed| COLLECT
    LOCK -->|Locked| PACK[Freeze Immutable Review Pack<br/>& Mark Period LOCKED]
    PACK --> LODGE[Record Lodgement Reference &<br/>Mark Period LODGED]
```

### 4.4 Tax Period Lifecycle State Machine (UML State Machine)

```mermaid
stateDiagram-v2
    [*] --> OPEN
    OPEN --> REVIEW : submit_workpaper_for_review
    REVIEW --> OPEN : reopen_for_adjustments
    REVIEW --> LOCKED : approve_and_lock_period
    LOCKED --> LODGED : record_statutory_lodgement
    LODGED --> [*]
```

---

## 5. Accounting Processes & Posting Rules

> **Source-Verified Live Audit:** See [Cross-Module Accounting Posting Rules Register](../accounting-posting-rules-register.md). `Entry.Books` owns all GST/FBT ledger postings; `Entry.Tax` prepares workpapers and settlement-obligation records. Tax-to-Treasury settlement dispatch is target-only and is not currently implemented.

| Event / Obligation | Trigger | Debit Account Role | Credit Account Role | Tax Treatment |
| :--- | :--- | :--- | :--- | :--- |
| `tax.bas_settlement` (Net Payable) | Lodged BAS settled via `Entry.Treasury` / `Entry.Books` | `tax.gst_collected` (`2100`) + `payroll.payg_withholding_payable` (`2210`) | `tax.gst_paid` (`2110`) + `treasury.cash_at_bank` (`1000`) | `NONE` |
| `tax.bas_refund` (Net Refund) | ATO BAS refund received in bank | `tax.gst_collected` (`2100`) + `treasury.cash_at_bank` (`1000`) | `tax.gst_paid` (`2110`) | `NONE` |
| `tax.fbt_accrued` | Approved annual FBT liability recorded in `Entry.Books` | `tax.fbt_expense` (`5810`) | `tax.fbt_payable` (`2150`) | `NONE` |

---

## 6. Database Schema & Persistence Architecture

- **Database Path:** `data/apps/tax/<slug>.db` (isolated SQLite WAL database per tenant).

```mermaid
erDiagram
    TAX_PERIODS ||--o{ LOAN_INTEREST_TAX_SUMMARIES : ingests
    TAX_PERIODS ||--o{ CGT_PARCELS : includes
    TAX_PERIODS ||--o{ TAX_REVIEW_PACKS : freezes
    TAX_PERIODS ||--o{ EMPLOYEE_VEHICLE_GST_COMPONENT_ASSESSMENTS : governs
    TAX_PERIODS ||--o{ EMPLOYEE_VEHICLE_FBT_ASSESSMENTS : governs
    EMPLOYEE_VEHICLE_GST_COMPONENT_ASSESSMENTS ||--o{ GST_ASSESSMENT_DECISIONS : decided_by
    EMPLOYEE_VEHICLE_FBT_ASSESSMENTS ||--o{ FBT_ASSESSMENT_DECISIONS : decided_by

    TAX_PERIODS {
        string id PK
        string entity_id
        string period_type
        string period_start
        string period_end
        string accounting_basis
        string status
        string lodgement_ref
    }
    LOAN_INTEREST_TAX_SUMMARIES {
        string id PK
        string period_id FK
        string facility_id
        int deductible_interest_cents
        int non_deductible_interest_cents
    }
    EMPLOYEE_VEHICLE_GST_COMPONENT_ASSESSMENTS {
        string id PK
        string period_id FK
        string arrangement_form
        int invoice_gross_cents
        int assessed_itc_cents
        string assessor_id
        string source_references_json
    }
    EMPLOYEE_VEHICLE_FBT_ASSESSMENTS {
        string id PK
        string period_id FK
        string agreement_id
        int gross_taxable_value_cents
        int fbt_payable_cents
        int rfba_contribution_cents
        int gross_up_rate_scaled
        string assessor_id
    }
    TAX_REVIEW_PACKS {
        string id PK
        string period_id FK
        string snapshot_hash
        string payload_json
        string created_by
        string created_at
    }
```

---

## 7. Outbox, Inter-Module Flows & Event Contracts

- **Inbound Data Flows:** Reads `Entry.Books` trial-balance and GST ledger endpoints; ingests `Entry.Loan` deductible/non-deductible interest summaries via `POST /tax/api/v1/loan-interest-summaries/ingest`.
- **Outbound Flow:** Generates immutable Review Packs and records BAS/FBT settlement obligations as workpaper outputs. The target settlement workflow uses approved `Entry.Books` journals and `Entry.Treasury` bank-evidence/payment processes, but no Tax settlement outbox/dispatcher or Treasury tax-schedule receiver is currently implemented ([#1037 AC-07](https://github.com/chrissherlock/entry/issues/1037)). `Entry.Tax` does not directly mutate GL journals or initiate bank payments.

```mermaid
sequenceDiagram
    participant Filer as Tax Officer (Maker)
    participant Approver as Tax Approver (Checker)
    participant Tax as Entry.Tax
    participant Books as Entry.Books

    Filer->>Tax: GET /tax/api/v1/periods/:id/workpaper
    Tax->>Books: Read authoritative GST (2100/2110) & P&L balances
    Books-->>Tax: 200 OK (Exact integer-cent balances)
    Tax-->>Filer: 200 OK (BAS / FY Workpaper)

    Filer->>Tax: POST /employee-vehicle/fbt-assessments (Evidence + Rationale)
    Tax-->>Filer: 201 Created (PENDING_DECISION)

    Approver->>Tax: POST /employee-vehicle/fbt-assessments/:id/decision (APPROVE)
    Tax->>Tax: Verify approver differs from assessor & period is OPEN
    Tax-->>Approver: 200 OK (Immutable Decision Recorded)

    Approver->>Tax: POST /periods/:id/review-pack
    Tax-->>Approver: 201 Created (Frozen Review Pack + SHA-256 Hash)
```

---

## 8. Permissions, Permission Sets, Capability Graph & Actor/Use-Case Diagram

### 8.1 Capability Catalogue (from `src/models/auth/permission-graph.js`)

| Capability Key | Kind | Control Role | UI Slot / Action |
| :--- | :--- | :--- | :--- |
| `tax:return:lookup` | `lookup` | Observer | Backend reference lookup |
| `tax:return:read` | `read` | Observer | `tax.tab.returns` |
| `tax:return:create` | `write` | Maker | `tax.action.prepare_bas` |
| `tax:return:approve` | `approve` | Checker | `tax.action.lock_bas` |

### 8.2 Actor & Use-Case Diagram (UML Use-Case)

```mermaid
flowchart LR
    MAKER(["Tax Officer /<br/>Assessor (Maker)"])
    CHECKER(["Tax Approver /<br/>Registered Agent (Checker)"])
    AUDITOR(["External Auditor"])

    subgraph TaxBoundary["Entry.Tax System Boundary"]
        UC1(("Create Tax Period &<br/>Prepare BAS Workpaper"))
        UC2(("Ingest Loan Interest Splits<br/>(current); CGT Parcels (target only)"))
        UC3(("Submit Employee-Vehicle<br/>GST / FBT Evidence"))
        UC4(("Approve Evidence Decisions<br/>& Lock Tax Period"))
        UC5(("Generate & Verify Frozen<br/>Accountant Review Pack"))
    end

    MAKER --> UC1
    MAKER --> UC2
    MAKER --> UC3
    CHECKER --> UC4
    CHECKER --> UC5
    AUDITOR --> UC5
```

---

## 9. Segregation of Controls, Roles & Duties (SoD) — And How It Drives UI/UX

- **`SOD-HIGH-06`:** Tax Filer (`operator`/`approver`/`owner`) conflicts with Books Control Override (`owner`/`control_overrider`).
- **`SOD-CRIT-02`:** Module Admin cannot hold Approver/Owner on `entry.tax`.
- **Independent Evidence Decision Rule (`#535`):** Every GST component assessment and FBT assessment requires an immutable decision from an approver who is *not* the assessor (under Two-Party and Business governance). The UI hides/disables **Approve Decision** for the submitting assessor with plain-English guidance.

---

## 10. REST API Surface & Functional Mapping

Base path: `/tax/api/v1`.

| Method & Path | Purpose | Required Capability |
| :--- | :--- | :--- |
| `GET /health` | Module health & schema status | Authenticated |
| `POST /periods` · `PATCH /periods/:id/status` | Create tax periods and transition `OPEN → REVIEW → LOCKED → LODGED` | `tax:return:create` / `:approve` |
| `POST /loan-interest-summaries/ingest` | Ingest deductible vs. non-deductible interest splits from `Entry.Loan` | `tax:return:create` |
| `GET /periods/:id/workpaper` | Assemble BAS/IAS/FY workpaper from authoritative Books balances | `tax:return:read` |
| `POST /periods/:id/review-pack` | Freeze immutable accountant Review Pack with cryptographic hash | `tax:return:approve` |
| `POST /employee-vehicle/gst-component-assessments` · `GET ...` | Create/list per-invoice employee-vehicle GST ITC evidence snapshots | `tax:return:create` / `:read` |
| `POST /employee-vehicle/gst-component-assessments/:id/decision` | Record independent approval/rejection decision | `tax:return:approve` |
| `POST /employee-vehicle/fbt-assessments` · `GET ...` | Create/list per-agreement FBT/RFBA year evidence snapshots | `tax:return:create` / `:read` |
| `POST /employee-vehicle/fbt-assessments/:id/decision` | Record independent approval/rejection decision | `tax:return:approve` |

---

## 11. Common Platform Functionality & Shared Infrastructure

- Enforces `requireAppAccess` (`#71`), tenant/entity scoping, immutable audit trails, and `ADR-0009` book-type tailoring (Personal Income/CGT vs. Business BAS/FBT).

---

## 12. UI/UX Architecture, ASCII Wireframes, Role-to-UI Mapping & Form Contracts

![Entry.Tax v2.0 Daintree Workbench Wireframe](wireframes/entry-tax/workbench.svg)

> **Wireframe Callouts:** **①** Role-gated primary CTAs (open full-page inline forms, never cramped modals) · **②** Concise 3-KPI headline strip · **③** Governance & Segregation of Duties control banner.

### 12.1 Workbench Layout (`/v2/#tax`)

```text
+---------------------------------------------------------------------------------+
| Entry.Tax   [v2.0 Daintree]                                    [+ New Period]   |
| BAS/GST workpapers, CGT parcels, employee-vehicle FBT evidence & Review Packs.  |
+---------------------------------------------------------------------------------+
|  [ NET GST POSITION ]    [ OPEN PERIODS ]          [ PENDING EVIDENCE ]         |
|  $6,420.00 payable       1 (Q2 FY26-27)            2 assessments                |
+---------------------------------------------------------------------------------+
|  Tax Periods & BAS  |  Vehicle GST & FBT Evidence  |  CGT & Interest  |  Packs  |
|  =================                                                              |
|  PERIOD          TYPE   BASIS     DATES                    STATUS               |
|  Q2 FY26-27      BAS    Accrual   01 Oct – 31 Dec 2026     Review               |
|  FBT 2026-27     FBT    Statutory 01 Apr 2026 – 31 Mar 27  Open                 |
+---------------------------------------------------------------------------------+
```

### 12.2 Role-to-UI Mapping

| Role | Visible Tabs | Primary Actions |
| :--- | :--- | :--- |
| **Tax Officer (Maker)** | All tabs | `+ New Period`, `Ingest Loan Interest`, `Submit GST/FBT Evidence`, `Submit for Review` |
| **Tax Approver (Checker)** | All tabs | `Approve Evidence Decision`, `Lock Period`, `Generate Review Pack`, `Mark Lodged` |
| **Auditor / External Agent** | All tabs (read-only) | `Download Review Pack`, `Verify Snapshot Hash` |

### 12.3 Inline Form Contract: Employee-Vehicle GST Component Assessment

| Field | Type & Constraints | Validation & Behaviour |
| :--- | :--- | :--- |
| `arrangement_form` | Enum (`FULL_NOVATION`, `SPLIT_FULL_NOVATION`, `PARTIAL_NOVATION`, `REIMBURSEMENT`) | Drives mandatory recipient/evidence checks. |
| `supplier_gst_registered` & `employer_gst_registered` | Booleans | Both must be `true` to permit `assessed_itc_cents > 0`. |
| `tax_invoice_evidence` | Reference URI / document ID | Mandatory unless valid ATO waiver flag is evidenced. |
| `invoice_gross_cents` & `assessed_itc_cents` | Integer cents (`assessed_itc_cents <= invoice_gross_cents / 11` for AU) | Enforces car-limit cap where applicable. |
| `source_references` & `rationale` | Structured ATO reference list + plain-English rationale | Persisted immutably alongside assessor identity. |

---

## 13. Failure Modes, Error Catalogue & Operational Diagnostics

| Error Code | HTTP | Cause | Operator / Recovery Action |
| :--- | :---: | :--- | :--- |
| `TAX_PERIOD_LOCKED` | `409` | Attempted to submit an assessment or edit a `LOCKED`/`LODGED` period | Create an amendment period or reopen only if not yet lodged. |
| `TAX_ITC_EVIDENCE_INSUFFICIENT` | `422` | Positive GST ITC claimed without supplier/employer registration, taxable supply, or invoice evidence | Set `assessed_itc_cents = 0` or attach the missing statutory evidence. |
| `TAX_SELF_APPROVAL_BLOCKED` | `403` | Assessor attempted to record the approval decision on their own GST/FBT assessment | Have an independent Tax Approver review and decide. |
| `TAX_BOOKS_BALANCE_UNAVAILABLE` | `503` | `Entry.Books` trial balance could not be read while building workpaper | Retry once `Entry.Books` is reachable; never generate a partial Review Pack. |

---

## 14. Test & Verification Matrix

| Test Layer | Suite / File Focus | Key Assertions |
| :--- | :--- | :--- |
| **Unit — Evidence & Scaling** | `apps/tax/service.js` | Positive ITC rejection when evidence fails; EV \$0 FBT with non-zero RFBA; `grossUpRateScaled` (`1,000,000` denominator). |
| **Integration — Periods & Review Packs** | `apps/tax/app.js` | Period state transitions, locked-period immutability, independent decision enforcement, deterministic Review Pack hashing. |
| **Architecture & SoD** | `test/architecture/module-registry/*`, `permission-graph.js` | `SOD-HIGH-06` and `SOD-CRIT-02` conflict enforcement; `requireAppAccess` on all routes. |

---

## 15. Non-Goals, Boundaries & Future Extension Points

- **Non-Goals:** `Entry.Tax` does not mutate historical `Entry.Books` journals, does not calculate employee payroll PAYG (owned by `Entry.Pay`), and does not replace professional advice from a registered tax agent.
- **Extension Points:** Direct ATO SBR2 / PLS digital lodgement gateway, automated UK HMRC MTD VAT OAuth submission, and employer-level multi-benefit RFBA aggregation service.

---

## 16. Document History

| Version | Date | Summary of Changes | Reference |
| :--- | :--- | :--- | :--- |
| `0.1` | `2026-12-14` | Initial canonical Level 4 module specification for Entry.Tax. | `812b190c` |
| `0.2` | `2026-12-20` | Audited tax accounting boundary and BAS settlement rules. | `#227`, `6917cc96` |
| `0.3` | `2026-12-22` | Added immutable employee-vehicle GST component and FBT/RFBA evidence assessment contracts. | `#535`, `02da2c34` |
| `1.0` | `2026-12-22` | Upgraded to the Entry.ERP Module Specification Standard (16-section target contract, 6-diagram UML suite, metadata table, and Document History). | `2186e19c`, `318babf7` |
| `1.1` | `2026-12-22` | Embedded Daintree v2 SVG wireframe in Section 12 and enriched Section 2.4 with design decisions from completed/active `devdocs/plans/` blueprints. | `main` |
