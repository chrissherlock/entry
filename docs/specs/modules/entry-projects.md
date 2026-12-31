# Module Specification: `Entry.Projects` (`entry.projects`)

| Metadata | Details |
| :--- | :--- |
| **Document Level** | Level 4 — Canonical Module Specification |
| **Spec Standard** | [Module Specification Standard](../module-specification-standard.md) |
| **Canonical Module Key** | `entry.projects` (`projects`) |
| **Codebase Path** | `apps/projects/` |
| **Canonical UI / API Mount** | `/projects` (v2 workbench `/v2/#projects`) and `/projects/api/v1/*` |
| **Governing ADRs** | [ADR-0006](../../adr/0006-control-account-enforcement-and-subledger-tie-out.md), [ADR-0008](../../adr/0008-cross-module-domain-ownership-matrix.md), [ADR-0010](../../adr/0010-transactional-outbox-and-event-delivery-lifecycle.md), [ADR-0012](../../adr/0012-per-module-rbac-and-cross-module-sod-conflict-matrix.md) |
| **Last Source Audit** | 2026-12-22 |

---

## 1. Domain Primer, Module Overview, Scope & Where It Fits

### 1.1 Plain-English Domain Primer (Zero Prior Knowledge Assumed)

A **project** (or **job**) is a time-bounded piece of work with a defined budget, schedule, and financial goal — such as building a custom software platform for a client, constructing a warehouse extension, or running a fixed-price engineering engagement. Unlike ordinary overhead costs (rent, electricity), project costs must be tracked against specific tasks so management knows whether each job is profitable and accountants know whether to expense or capitalise the spend.

`Entry.Projects` implements three foundational project-accounting disciplines:
1. **Work Breakdown Structure (WBS) & Job Costing:** Breaks a project into hierarchical cost-tracking buckets (e.g. `1.1 Discovery`, `1.2 Engineering`, `1.3 Commissioning`) and collects labour, contractor bills, and consumed stock materials against each WBS node.
2. **CapEx Gate Approval (OpEx vs. CIP):** Before internal project costs can be treated as a long-term asset (**Capital Expenditure / CapEx**) rather than an immediate expense (**Operating Expenditure / OpEx**), accounting standards (AASB 138 / IAS 38 for software; AASB 116 for construction) require formal proof of technical feasibility and future economic benefit. Passing the **CapEx Gate** routes subsequent WBS costs into **Construction-in-Progress (CIP)** until the finished asset is commissioned into `Entry.Assets`.
3. **Earned Value Management & Percentage-of-Completion (EVM / PoC):** On long-term client contracts, you do not wait until the final invoice to recognise revenue. If a \$100,000 fixed-price contract has an estimated total cost of \$60,000 and you have incurred \$30,000 (50% complete), AASB 15 / IFRS 15 lets you recognise \$50,000 of earned revenue progressively.

**Key Terms Glossary**
- **WBS (Work Breakdown Structure):** A tree of budgeted work packages that categorise every dollar of time and material spent on a project.
- **CapEx Gate:** A formal approval checkpoint converting a WBS element from `OPEX` (expensed immediately) to `CAPEX_CIP` (accumulated on the balance sheet as Work-in-Progress).
- **CIP (Construction / Capital Work in Progress):** A temporary balance-sheet asset holding capitalised project costs until the asset is ready for use and transferred to `Entry.Assets`.
- **PoC (Percentage of Completion):** `Actual Cost Incurred ÷ Estimated Total Cost at Completion`, used to measure revenue earned over time.
- **WIP (Work in Progress — Billable):** Unbilled labour and materials accrued on a customer project awaiting milestone or time-and-materials invoicing in `Entry.Receivables`.

### 1.2 Where `Entry.Projects` Fits in Entry.ERP

`Entry.Projects` is the **authoritative job-costing, WBS, CapEx-gate, and project-profitability subledger**. The currently verified Books producer is `PROJECT_COST_ALLOCATED`, written to `project_events_outbox` and dispatched to the mounted Books ledger-event receiver. Although Projects computes EVM/PoC metrics, no current Projects producer for `PROJECT_WIP_RECOGNIZED` or an equivalent revenue-recognition event was located. Payables supplier-cost attribution, Stock material-consumption attribution, Assets CIP commissioning and Receivables invoice hand-off are separate boundaries; none is implied by a local Projects record or a Books handler declaration.

```mermaid
flowchart LR
    PAYABLES["Entry.Payables<br/>(Project-Tagged<br/>Supplier Bills)"]
    STOCK["Entry.Stock<br/>(Job Material<br/>Consumptions)"]
    PROJ["Entry.Projects<br/>(Projects, WBS, CapEx Gate,<br/>Job Costing & EVM / PoC)"]
    BOOKS["Entry.Books<br/>(5700 Direct Costs, 1590 CIP<br/>& 4000 Earned Revenue)"]
    ASSETS["Entry.Assets<br/>(Commission Completed<br/>CIP into Fixed Asset)"]
    RECV["Entry.Receivables<br/>(Client Milestone<br/>Invoicing)"]

    PAYABLES -.->|"Project / WBS bill lines"| PROJ
    STOCK -.->|"Material cost allocations"| PROJ
    PROJ -->|"Transactional Outbox<br/>(PROJECT_COST_ALLOCATED only)"| BOOKS
    BOOKS -->|"Books Event ID &<br/>Journal Entry ID Ack"| PROJ
    PROJ -.->|"Target CIP commissioning<br/>(not production-wired; #1114)"| ASSETS
    PROJ -.->|"Billable WIP / Milestones"| RECV
```

### Current implementation status — Books WIP / PoC recognition

`computeProjectEvmAndPoc()` calculates and returns EVM/PoC metrics; it does not persist a WIP-recognition transition or enqueue `PROJECT_WIP_RECOGNIZED` (or another revenue-recognition event). The Books ledger-event namespace and journal builder accept `PROJECT_WIP_RECOGNIZED`, but those receiver-side declarations are not a Projects producer. The mounted `POST /api/v1/projects/:id/evm-poc` route invokes the calculation and returns metrics only. Therefore Projects → Books project-cost allocation is production-reachable, while Projects → Books WIP/revenue recognition is **not currently production-wired**. The specification's PoC revenue workflow below is a target workflow, not current behaviour. Broader Projects PoC/revenue lifecycle work remains with #1039 AC-05; the Projects-to-Books source/handler reconciliation is also recorded in #1045 AC-03.

### Current implementation status — Assets commissioning

Projects has a `linked_asset_id` field, and Assets can persist a `sourceProjectId` reference, but the current Projects service does not call Assets to create/capitalise an asset, transfer approved CIP balances or persist the resulting asset identity. The existing direct-API test path is not a mounted producer/receiver workflow. [#1114](https://github.com/chrissherlock/entry/issues/1114) owns the commissioning contract, adapter, acknowledgement and recovery.

### Current implementation status — Receivables hand-off

`billUnbilledWip()` in `apps/projects/job-costing.js` updates local project time/expense rows to `BILLED` and stores an `invoiceRef`. The mounted Projects route returns that local result; it does not invoke the Receivables `createInvoice()` service, receive an AR invoice ID or persist an AR acknowledgement. The arrow to Receivables is a target contract, not a current production integration. [#1117](https://github.com/chrissherlock/entry/issues/1117) owns the bounded request/acknowledgement contract and production wiring.

### 1.3 Module Scope (In-Scope vs. Out-of-Scope)

| In-Scope (`Entry.Projects` Owns) | Out-of-Scope (Owned Elsewhere) |
| :--- | :--- |
| Project master records, budgets, WBS hierarchies, and dimensional profitability tracking | Chart of Accounts, journal storage, and company-wide P&L (`Entry.Books`) |
| CapEx Gate approval workflow governing OpEx vs. CIP capitalisation per WBS element | Fixed asset depreciation and disposal after commissioning (`Entry.Assets`) |
| Project time/material cost entries and job-costing rollups (`job-costing.js`) | Supplier bill entry, 3-way match, and AP payment batches (`Entry.Payables`) |
| Earned Value Management (EVM) and Percentage-of-Completion (PoC) revenue calculations | Customer invoice PDFs, GST tax invoices, and AR collections (`Entry.Receivables`) |
| Subledger-to-Books CIP / project cost reconciliation and outbox dispatch | Warehouse stock levels and FIFO/WAC unit costing (`Entry.Stock`) |

---

## 2. Historical Decisions, Account Decisions & Module Domain Decisions

### 2.1 Historical & Architectural Decisions

| Reference | Decision | Rationale & Impact |
| :--- | :--- | :--- |
| `#29` & `job-costing.js` | Track dimensional project & WBS profitability inside `Entry.Projects` without polluting the core Chart of Accounts with hundreds of per-project GL accounts | Keeps the General Ledger clean while delivering granular project margin and budget-vs-actual reporting. |
| CapEx Gate Workflow | Require explicit independent Checker approval (`POST /wbs/:id/approve-capex-gate`) before any WBS element can capitalise costs to CIP | Enforces AASB 138 / AASB 116 audit evidence before moving expenses off the P&L onto the balance sheet. |
| `ADR-0010`, `#205`, `#496` | Route all project accounting events through `project_events_outbox` with ordered delivery, Books acknowledgements, and recovery APIs | Guarantees idempotent cost allocation and revenue recognition with full tie-out. |
| `ADR-0012` | Enforce `SOD-MED-03` (Projects Manager vs. Payables Approver), `SOD-HIGH-03` (Projects Operator vs. Books Control Override), and `SOD-CRIT-02` | Prevents a project manager from approving inflated contractor bills to their own project or manipulating WIP/CIP balances. |

### 2.2 Account & Ledger Decisions

`Entry.Projects` emits semantic account roles resolved by `Entry.Books`:
- `projects.direct_cost_expense` (`5700` Project Direct Costs — OpEx WBS elements)
- `projects.cip_asset` (`1590` Capital Work in Progress — CapEx-gated WBS elements)
- `projects.unbilled_revenue_asset` (`1210` Contract Assets / Unbilled WIP)
- `projects.operating_revenue` (`4000` Operating Revenue)

### 2.3 Module Domain Decisions

1. **Non-Retroactive CapEx Gate:** Costs incurred *before* a WBS element passes the CapEx Gate remain expensed (per AASB 138.71 — research/pre-feasibility costs cannot be retroactively capitalised).
2. **Closed Project Guard:** Projects in `COMPLETED` or `CANCELLED` status reject new cost entries or milestone accruals.

### 2.4 Design Decisions Grounded in Completed & Active Devdocs Plans
- **Entry.Projects Architecture Spec** ([2026-12-13-entry-projects-architecture-spec.md](../../../devdocs/plans/completed/2026-12-13-entry-projects-architecture-spec.md)): Codifies the **Three-Track Project Accounting Taxonomy** (Internal OpEx, Internal CapEx/CIP, Client Billable) and the **Hybrid-Project Rule** requiring an approved WBS Control Account Capitalization Gate before costs capitalise to `1590` CIP.

---

## 3. Jurisdictional & Legal Compliance Rules

| Jurisdiction | Governing Standard / Statute | Key Rules Implemented in `Entry.Projects` |
| :--- | :--- | :--- |
| **Australia (Baseline)** | **AASB 15** (*Revenue from Contracts with Customers*), **AASB 116** (*PPE*), **AASB 138** (*Intangibles*) | Over-time PoC revenue recognition using cost-to-cost input method; strict separation of research (OpEx) vs. development (CapEx Gate); 10% GST applied on taxable revenue milestones. |
| **New Zealand** | **NZ IFRS 15 / NZ IAS 16 / NZ IAS 38** | Mirrors AASB 15/116/138 with 15% GST milestone rules. |
| **United Kingdom** | **UK-adopted IFRS 15 / FRS 102** | Supports over-time contract revenue and UK VAT milestone treatment. |
| **United States** | **ASC 606** (*Revenue*), **ASC 350-40** (*Internal-Use Software*) | Aligns CapEx Gate with ASC 350-40 application-development stage capitalisation. |
| **European Union** | **IFRS 15 / IAS 38** | EUR integer-cent job costing and EU VAT reverse-charge / standard-rate tagging. |

---

## 4. Inputs, Outputs, Business Logic, Process Workflows & Lifecycle State Machines

### 4.1 Core Inputs & Outputs

- **Inputs:** Project headers (client/internal type, contract value, estimated total cost, start/target dates), WBS tree nodes, CapEx Gate evidence & approvals, time/material/subcontractor cost entries, and PoC/EVM period evaluation triggers.
- **Outputs:** Budget-vs-actual WBS rollups, EVM metrics (CPI, SPI, EAC, PoC %), the currently verified Books-facing `PROJECT_COST_ALLOCATED` outbox event, and source-cost/CIP data that can support a future Assets commissioning packet. No PoC/WIP revenue-recognition event is currently emitted to Books. An automated CIP commissioning packet/hand-off to `Entry.Assets` is not currently emitted; see [#1114](https://github.com/chrissherlock/entry/issues/1114).

### 4.2 Precision, Rounding & Period Lock

- All budgets, contract values, cost entries, and recognised revenue are stored in **integer minor units (cents)**.
- PoC percentages are computed using integer-scaled ratios (`actual_cost_cents * 1_000_000 / estimated_total_cost_cents`) and capped at `100%` (`1_000_000`), preventing over-recognition when a project runs over budget.
- Outbox postings validate against `Entry.Books` open periods; closed-period adjustments post into the next open period.

### 4.3 Project Costing, CapEx Gate & Revenue Workflow (UML Activity)

```mermaid
flowchart TD
    START([Create Project &<br/>WBS Budget Tree]) --> GATE{Internal Capital<br/>Work Package?}
    GATE -->|Yes| SUBMIT[Submit CapEx Gate Evidence<br/>for Checker Approval]
    SUBMIT --> APPROVED{Checker Approves<br/>CapEx Gate?}
    APPROVED -->|No| OPEX[WBS Remains OPEX<br/>5700 Direct Cost]
    APPROVED -->|Yes| CAPEX[WBS Upgraded to CAPEX_CIP<br/>1590 Construction in Progress]
    GATE -->|No / Client Job| OPEX

    OPEX --> COSTS[Record Time, Material &<br/>Subcontractor Costs]
    CAPEX --> COSTS
    COSTS --> OUT1[Enqueue project.cost_allocated<br/>to project_events_outbox]
    OUT1 --> EVAL{Client Contract<br/>EVM / PoC Run?}
    EVAL -->|Yes| POC[Calculate Cumulative PoC &<br/>Incremental Earned Revenue]
    POC --> OUT2[Enqueue project.revenue_recognized]
    EVAL -.->|CIP Complete (target only;<br/>production hand-off not wired)| COMM[Future Assets Commissioning<br/>via #1114]
```

### 4.4 Project Lifecycle State Machine (UML State Machine)

```mermaid
stateDiagram-v2
    [*] --> DRAFT
    DRAFT --> ACTIVE : activate_project
    ACTIVE --> ON_HOLD : pause_project
    ON_HOLD --> ACTIVE : resume_project
    ACTIVE --> PENDING_CLOSE : complete_deliverables_or_commission_cip
    PENDING_CLOSE --> ACTIVE : reopen_for_final_costs
    PENDING_CLOSE --> COMPLETED : approve_project_close
    DRAFT --> CANCELLED : cancel_project
    ACTIVE --> CANCELLED : cancel_with_approval
    COMPLETED --> [*]
    CANCELLED --> [*]
```

---

## 5. Accounting Processes & Posting Rules

> **Source-Verified Live Audit:** See [Cross-Module Accounting Posting Rules Register](../accounting-posting-rules-register.md).

| Event Type | Trigger | Debit Account Role | Credit Account Role | Tax Treatment |
| :--- | :--- | :--- | :--- | :--- |
| `project.cost_allocated` (OpEx WBS) | Time/material/bill cost posted to OpEx WBS | `projects.direct_cost_expense` (`5700`) | `payables.ap_control` (`2000`) / `stock.inventory_asset` (`1300`) | `NONE` (GST handled on source AP bill) |
| `project.cost_allocated` (CapEx WBS) | Cost posted to CapEx-gated WBS | `projects.cip_asset` (`1590`) | `payables.ap_control` (`2000`) / `payroll.wages_expense` (`5200`) | `NONE` |
| `project.revenue_recognized` | Approved PoC / milestone revenue recognition | `receivables.ar_control` (`1200`) or `projects.unbilled_revenue_asset` (`1210`) | `projects.operating_revenue` (`4000`) | `TAX_INCLUSIVE` 10% → `2100` when GST-registered |
| `project.cip_commissioned` | Completed CIP handed off to `Entry.Assets` | `assets.ppe_cost` (`1500`) | `projects.cip_asset` (`1590`) | `NONE` |

---

## 6. Database Schema & Persistence Architecture

- **Database Path:** `data/apps/projects/<slug>.db` (isolated SQLite WAL database per tenant).

```mermaid
erDiagram
    PROJECTS ||--o{ WBS_ELEMENTS : structured_by
    PROJECTS ||--o{ PROJECT_COST_ENTRIES : incurs
    WBS_ELEMENTS ||--o{ PROJECT_COST_ENTRIES : categorises
    PROJECTS ||--o{ PROJECT_EVENTS_OUTBOX : emits

    PROJECTS {
        string id PK
        string entity_id
        string project_code
        string name
        string project_type
        int contract_value_cents
        int budget_cost_cents
        string status
    }
    WBS_ELEMENTS {
        string id PK
        string project_id FK
        string wbs_code
        string name
        string accounting_treatment
        string capex_gate_status
        string capex_approved_by
        int budget_cents
    }
    PROJECT_COST_ENTRIES {
        string id PK
        string project_id FK
        string wbs_id FK
        string cost_type
        int amount_cents
        string effective_date
        string source_ref
    }
    PROJECT_EVENTS_OUTBOX {
        string id PK
        string project_id FK
        string event_type
        string idempotency_key
        string delivery_state
        string books_event_id
        string books_journal_entry_id
    }
```

---

## 7. Outbox, Inter-Module Flows & Event Contracts

- **Outbound (`project_events_outbox` → `Entry.Books`):** Uses the shared resilient outbox dispatcher with ordered delivery (`#205`), idempotency keys, dead-letter recovery (`#496`), and Books journal acknowledgement storage.

```mermaid
sequenceDiagram
    participant Checker as Project Approver
    participant Proj as Entry.Projects
    participant Outbox as project_events_outbox
    participant Books as Entry.Books

    Checker->>Proj: POST /projects/api/v1/projects/:id/evm-poc
    Proj->>Proj: Compute and return EVM / PoC metrics
    Note over Proj,Books: No WIP / revenue-recognition outbox event or Books posting is currently emitted
    Proj-->>Checker: 200 OK (EVM metrics only)
```

---

## 8. Permissions, Permission Sets, Capability Graph & Actor/Use-Case Diagram

### 8.1 Capability Catalogue (from `src/models/auth/permission-graph.js`)

| Capability Key | Kind | Control Role | UI Slot / Action |
| :--- | :--- | :--- | :--- |
| `projects:project:lookup` / `:read` | `lookup` / `read` | Observer | `projects.tab.projects` |
| `projects:entry:lookup` / `:read` | `lookup` / `read` | Observer | `projects.tab.entries` |
| `projects:entry:create` | `write` | Maker | `projects.action.log_time_materials` |
| `projects:entry:approve` | `approve` | Checker | `projects.action.approve_milestone` |

### 8.2 Actor & Use-Case Diagram (UML Use-Case)

```mermaid
flowchart LR
    MAKER(["Project Manager /<br/>Operator (Maker)"])
    CHECKER(["Finance Controller /<br/>Approver (Checker)"])
    AUDITOR(["Auditor /<br/>Observer"])

    subgraph ProjectsBoundary["Entry.Projects System Boundary"]
        UC1(("Create Project &<br/>Define WBS Budget"))
        UC2(("Log Time, Materials &<br/>Cost Allocations"))
        UC3(("Submit WBS for<br/>CapEx Gate Review"))
        UC4(("Approve CapEx Gate &<br/>PoC Revenue Milestones"))
        UC5(("Commission CIP to<br/>Entry.Assets & Audit Margins"))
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

- **`SOD-MED-03`:** Projects Manager (`operator`/`owner`) conflicts with Payables Approver (`approver`/`ap_approver`/`owner`).
- **`SOD-HIGH-03`:** Projects Operator conflicts with Books Control Override.
- **`SOD-CRIT-02`:** Module Admin cannot also hold Approver/Owner on `entry.projects`.
- **UI/UX Enforcement:** Approving a CapEx Gate or posting PoC revenue requires `projects:entry:approve` by an actor other than the Maker in Two-Party and Business modes.

---

## 10. REST API Surface & Functional Mapping

Base path: `/projects/api/v1`.

| Method & Path | Purpose | Required Capability |
| :--- | :--- | :--- |
| `GET /health` | Module health & schema status | Authenticated |
| `GET /projects` · `POST /projects` | List or create projects | `projects:project:read` / `projects:entry:create` |
| `POST /projects/:id/wbs` | Add WBS work-package elements | `projects:entry:create` |
| `POST /wbs/:id/approve-capex-gate` | Independently approve OpEx → CapEx CIP gate | `projects:entry:approve` |
| `POST /projects/:id/costs` | Record time, material, or subcontractor cost entry | `projects:entry:create` |
| `POST /projects/:id/evm-poc` | Compute EVM metrics and recognise incremental PoC revenue | `projects:entry:approve` |
| `GET /outbox` · `POST /outbox/dispatch` | Inspect and recover outbox events (`#496`) | `projects:entry:approve` |

---

## 11. Common Platform Functionality & Shared Infrastructure

- Enforces tenant/entity/ledger scoping, resilient outbox recovery (`#496`), request tracing (`#172`/`#177`), immutable audit logs, and post-cutover calibration at `/onboarding?module=projects`.

---

## 12. UI/UX Architecture, ASCII Wireframes, Role-to-UI Mapping & Form Contracts

![Entry.Projects v2.0 Daintree Workbench Wireframe](wireframes/entry-projects/workbench.svg)

> **Wireframe Callouts:** **①** Role-gated primary CTAs (open full-page inline forms, never cramped modals) · **②** Concise 3-KPI headline strip · **③** Governance & Segregation of Duties control banner.

### 12.1 Workbench Layout (`/v2/#projects`)

```text
+---------------------------------------------------------------------------------+
| Entry.Projects   [v2.0 Daintree]                                [+ New Project] |
| WBS job costing, CapEx Gate approvals, CIP capitalisation & EVM/PoC revenue.    |
+---------------------------------------------------------------------------------+
|  [ ACTIVE PROJECTS ]     [ ACTUAL SPEND VS BUDGET ]  [ CIP BALANCE ]            |
|  5 projects              $182,400 / $240,000         $64,200.00                 |
+---------------------------------------------------------------------------------+
|  Projects & WBS   |  Cost Entries  |  CapEx Gates  |  EVM & Profitability       |
|  ==============                                                                 |
|  CODE      PROJECT NAME          TYPE       BUDGET       ACTUAL       STATUS    |
|  PRJ-014   ERP Platform v2       Internal   $120,000.00  $64,200.00   Active    |
|  PRJ-015   Harbour Fit-Out       Client     $120,000.00  $118,200.00  Active    |
+---------------------------------------------------------------------------------+
```

### 12.2 Role-to-UI Mapping

| Role | Visible Tabs | Primary Actions |
| :--- | :--- | :--- |
| **Maker (Project Manager)** | All tabs | `+ New Project`, `Add WBS`, `Log Cost Entry`, `Request CapEx Gate` |
| **Checker (Controller)** | All tabs | `Approve CapEx Gate`, `Run EVM / PoC Recognition`, `Close Project` |
| **Auditor / Observer** | All tabs (read-only) | `Export Profitability Report`, `Inspect CIP Tie-Out` |

### 12.3 Inline Form Contract: Log Project Cost Entry

| Field | Type & Constraints | Validation & Behaviour |
| :--- | :--- | :--- |
| `project_id` & `wbs_id` | Cascading selects (required, project must be `ACTIVE`) | Displays live WBS treatment badge (`OpEx` vs. `CapEx CIP`). |
| `cost_type` | Enum (`LABOUR`, `MATERIALS`, `SUBCONTRACTOR`, `OVERHEAD`) | Determines credit clearing role and source reference format. |
| `amount_cents` | Currency input (> 0) | Stored in integer cents; warns if entry causes WBS budget overrun. |
| `effective_date` | ISO Date (required) | Validated against open `Entry.Books` periods. |

---

## 13. Failure Modes, Error Catalogue & Operational Diagnostics

| Error Code | HTTP | Cause | Operator / Recovery Action |
| :--- | :---: | :--- | :--- |
| `PROJECT_NOT_ACTIVE` | `409` | Cost entry or PoC run submitted against a `COMPLETED` or `CANCELLED` project | Reopen the project (if permitted) or allocate the cost to an active project. |
| `PROJECT_CAPEX_GATE_SELF_APPROVAL` | `403` | Maker attempted to approve their own CapEx Gate in Two-Party/Business mode | Assign an independent Finance Controller with `projects:entry:approve`. |
| `PROJECT_BUDGET_ZERO_POC` | `422` | EVM/PoC run requested when `estimated_total_cost_cents <= 0` | Set a valid positive cost-at-completion estimate before running PoC. |
| `PROJECT_OUTBOX_DEAD_LETTERED` | `502` | `Entry.Books` rejected a project event after max retries | Inspect and replay in Outbox Recovery once period/account configuration is resolved. |

---

## 14. Test & Verification Matrix

| Test Layer | Suite / File Focus | Key Assertions |
| :--- | :--- | :--- |
| **Unit — Job Costing & EVM** | `apps/projects/job-costing.js`, `service.js` | Exact PoC % scaling, 100% cap on overrun, non-retroactive CapEx Gate enforcement. |
| **Integration — Outbox & Books** | `apps/projects/app.js` | Atomic cost/revenue persistence + outbox enqueue, idempotent replay, Books journal acks. |
| **Architecture & SoD** | `test/architecture/module-registry/*`, `permission-graph.js` | `SOD-MED-03`, `SOD-HIGH-03`, and `SOD-CRIT-02` enforcement. |

---

## 15. Non-Goals, Boundaries & Future Extension Points

- **Non-Goals:** `Entry.Projects` does not replace agile issue trackers (Jira/Linear), Gantt resource-levelling tools, or employee payroll timesheet processing.
- **Extension Points:** Direct time-and-materials invoice generation in `Entry.Receivables`, automated onerous-contract loss-provision accruals under AASB 137, and multi-currency foreign client contracts.

---

## 16. Document History

| Version | Date | Summary of Changes | Reference |
| :--- | :--- | :--- | :--- |
| `0.1` | `2026-12-14` | Initial canonical Level 4 module specification for Entry.Projects. | `59643c78` |
| `0.2` | `2026-12-20` | Audited project cost allocation and PoC revenue recognition posting rules. | `#227`, `6917cc96` |
| `1.0` | `2026-12-22` | Upgraded to the Entry.ERP Module Specification Standard (16-section target contract, 6-diagram UML suite, metadata table, and Document History). | `2186e19c`, `318babf7` |
| `1.1` | `2026-12-22` | Embedded Daintree v2 SVG wireframe in Section 12 and enriched Section 2.4 with design decisions from completed/active `devdocs/plans/` blueprints. | `main` |
