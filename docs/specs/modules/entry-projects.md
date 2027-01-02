# Module Specification: `Entry.Projects` (`entry.projects`)

| Metadata | Details |
| :--- | :--- |
| **Document Level** | Level 4 — Canonical Module Specification |
| **Spec Standard** | [Module Specification Standard](../module-specification-standard.md) |
| **Canonical Module Key** | `entry.projects` (`projects`) |
| **Codebase Path** | `apps/projects/` |
| **Canonical UI / API Mount** | `/projects` (v2 workbench `/v2/#projects`) and `/projects/api/v1/*` |
| **Governing ADRs** | [ADR-0006](../../adr/0006-control-account-enforcement-and-subledger-tie-out.md), [ADR-0008](../../adr/0008-cross-module-domain-ownership-matrix.md), [ADR-0010](../../adr/0010-transactional-outbox-and-event-delivery-lifecycle.md), [ADR-0012](../../adr/0012-per-module-rbac-and-cross-module-sod-conflict-matrix.md) |
| **Last Source Audit** | 2027-01-01 |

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

`Entry.Projects` is the **authoritative job-costing, WBS, CapEx-gate, and project-profitability subledger**. It emits source-linked `PROJECT_COST_ALLOCATED` v2, `PROJECT_BILLABLE_WIP_ACCUMULATED`, `PROJECT_BILLABLE_WIP_RELEASED` and `PROJECT_POC_REVALUED` to `Entry.Books` through `project_events_outbox` on mounted production routes (`/costs`, `/wip/accumulate`, `/wip/release`, `/poc/revalue`). Workpapers persist operation identity/revision, corrections and durable outbox facts; `PROJECT_WIP_RECOGNIZED` is retired as an umbrella event. The Payables, Stock, Assets and Receivables interactions below remain separate hand-offs with their own owners and implementation status.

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
    PROJ -->|"Transactional Outbox<br/>(PROJECT_COST_ALLOCATED v2,<br/>PROJECT_BILLABLE_WIP_*,<br/>PROJECT_POC_REVALUED)"| BOOKS
    BOOKS -->|"Books Event ID &<br/>Journal Entry ID Ack"| PROJ
    PROJ -->|"Accepted CIP commissioning contract<br/>(approval + dispatch; #1114)"| ASSETS
    PROJ -.->|"Billable WIP / Milestones"| RECV
```

### Current implementation status — Assets commissioning (#1114 contract)

Projects and Assets implement the accepted in-process commissioning contract:

- **Request:** `POST /api/v1/projects/:id/cip-commissionings` selects approved `CAPITALIZE_TO_CIP` WBS elements and eligible cost entries, snapshots source cost ids/hash/version and records an immutable commissioning request with in-service date, asset name/class/code, useful life, residual value, book and ledger. It requires `projects:entry:create`.
- **Approval:** `POST /api/v1/cip-commissionings/:id/approve` requires `projects:entry:approve` and an approver different from the requester. Approval fails if the current eligible cost snapshot differs from the requested snapshot. `POST /api/v1/cip-commissionings/:id/reject` records a rejected request with reason.
- **Dispatch:** `POST /api/v1/cip-commissionings/dispatch` processes approved requests through the mounted tenant Assets service. Assets `capitalizeProjectCipAsset` creates or replays one fixed asset with source identity `entry.projects / project_cip:<projectId>`, source version and `source_project_id`. Projects persists `linked_asset_id`, marks the project CAPITALIZED and WBS COMMISSIONED, and enqueues exactly one `PROJECT_ASSET_CAPITALIZED` outbox event for the Books WIP-to-fixed-asset transfer.
- **Accounting boundary:** Assets does not emit `ASSET_CAPITALIZED` for this sourced project asset. Projects emits the single `PROJECT_ASSET_CAPITALIZED` event (`Dr PPE / Cr Project CIP/WIP`). Retries cannot create a second asset, a second outbox fact or a second journal.
- **Recovery/failures:** Approved requests remain durable with attempts/last_error. Equal source-version retries replay the same asset. Stale source cost hash/version, invalid/approved-WBS failures, book/ledger mismatch and rejection fail closed without asset or Books mutation.
- **Implementation evidence (#1114 AC-03.1):** `apps/projects/db.js` adds durable `project_cip_commissionings`; `apps/projects/service.js` implements request/approve/reject/dispatch, source hash/version checks, Assets acknowledgement and `PROJECT_ASSET_CAPITALIZED` outbox insertion; `apps/projects/app.js` and `route-authority.js` mount the bounded routes; `apps/assets/service.js::capitalizeProjectCipAsset` implements sourced idempotent asset creation with no Assets outbox event; `src/app.js` injects the tenant Assets service. `test/integration/cross-module/projects-assets-cip-commissioning.test.js` proves the mounted lifecycle, duplicate/lost-response replay, restart, invalid WBS/project, rejection, stale source costs, scope mismatch and full Books WIP-to-fixed-asset reconciliation (CIP net 0, fixed-asset control +120000, one balanced journal, one asset, zero Assets outbox rows).

### Current implementation status — Receivables hand-off

IMPLEMENTED and VERIFIED under [#1117](https://github.com/chrissherlock/entry/issues/1117). `POST /api/v1/projects/:id/bill-wip` now persists a durable `project_billing_requests`/`project_billing_request_lines` request and reserves selected UNBILLED time/expense/approved milestone sources without changing billing status. `POST /api/v1/billing-requests/dispatch` sends a signed HTTP request (producer `entry.projects`, recipient `entry.books.ar` alias, capability `receivables:wip_invoice:create`) to Receivables. Only after a valid Receivables invoice acknowledgement does Projects mark the reserved rows `BILLED`, store the authoritative AR invoice number in `invoice_ref` and increment invoiced revenue. Full credit-note acknowledgement restores the sources to UNBILLED and reverses invoiced revenue for reissue. Legacy local-only `billUnbilledWip()` fails with `PROJECT_BILLING_HANDOFF_REQUIRED`.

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
- **Outputs:** Budget-vs-actual WBS rollups, EVM metrics (CPI, SPI, EAC, PoC %), Books-facing idempotent `project.*` outbox events, and the accepted approved-CIP commissioning request/approval/dispatch packet to `Entry.Assets` with one `PROJECT_ASSET_CAPITALIZED` Books transfer event (#1114).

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
    EVAL -.->|Approved CIP complete;<br/>#1114 commissioning| COMM[Assets Commissioning<br/>request → approve → dispatch]
```

### 4.4 Project Lifecycle State Machine (UML State Machine)

```mermaid
stateDiagram-v2
    [*] --> INITIATED
    INITIATED --> PLANNING
    INITIATED --> ACTIVE
    INITIATED --> CANCELLED
    PLANNING --> BASELINED
    PLANNING --> ACTIVE
    PLANNING --> CANCELLED
    BASELINED --> ACTIVE
    BASELINED --> ON_HOLD
    BASELINED --> CANCELLED
    ACTIVE --> ON_HOLD : pause_project
    ON_HOLD --> ACTIVE : resume_project
    ACTIVE --> SUBSTANTIALLY_COMPLETE
    SUBSTANTIALLY_COMPLETE --> ACTIVE : reopen_for_final_costs
    SUBSTANTIALLY_COMPLETE --> CLOSED : approve_project_close
    SUBSTANTIALLY_COMPLETE --> CAPITALIZED : approved_cip_commissioning
    CAPITALIZED --> SUBSTANTIALLY_COMPLETE
    CAPITALIZED --> CLOSED
    ACTIVE --> CANCELLED : cancel_with_reason
    ON_HOLD --> CANCELLED
    CLOSED --> [*]
    CANCELLED --> [*]
```

`POST /projects/:id/status` enforces this transition map and records every transition in `project_status_history` with from/to status, reason and authenticated actor. `CAPITALIZED` is set only by approved CIP commissioning. `CLOSED` and `CANCELLED` projects reject new cost, WBS, amendment, WIP and commissioning mutations. `PATCH /projects/:id` amends name/contract/budget, and `PATCH /wbs/:id` amends WBS name/budget/percent complete before commissioning.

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
- **Delivery recovery and producer authority (#1108):** `POST /projects/api/v1/outbox/dispatch` requires authentication, the explicit `projects:outbox:releaser` subrole, a positive-integer authorised ledger context, and the server-resolved producer module GUID; caller-supplied `X-Module-Guid`/`body.moduleGuid` substitution is rejected fail-closed with `403 PRODUCER_MODULE_GUID_SPOOFING_REJECTED` (`#1303`). Dispatch reuses the immutable payload and idempotency key, forwards the initiating principal, and attaches the signed `X-Entry-Module-Auth` and `v2` `X-Entry-Security-Envelope` headers. `projects:entry:approve` does not authorise outbox dispatch.

```mermaid
sequenceDiagram
    participant Checker as Project Approver
    participant Proj as Entry.Projects
    participant Outbox as project_events_outbox
    participant Books as Entry.Books

    Checker->>Proj: POST /projects/api/v1/projects/:id/evm-poc
    Proj->>Proj: Read project/WBS/cost state and calculate EVM/PoC metrics
    Proj-->>Checker: 200 OK (metrics only; no WIP transition or Books event)
    Note over Proj,Books: PROJECT_WIP_RECOGNIZED is a Books handler only on reviewed source
```


### 7.1 Projects-to-Books WIP recognition and production boundary — implemented (#1181 AC-03/AC-04)

**Disposition: IMPLEMENTED and verified at the mounted production boundary in PR #1308 (`4a37d79d`).** The earlier AC-01.2 "not implemented" source audit is superseded by the delivered source-linked contract; no `PROJECT_WIP_RECOGNIZED` producer exists or may be registered.

- `POST /api/v1/projects/:id/costs` with `Idempotency-Key` and source fields emits source-linked `PROJECT_COST_ALLOCATED` v2; legacy v1 remains compatibility-only. `recordCostEntry()` performs idempotent replay/conflict and correction target checks.
- `POST /api/v1/projects/:id/wip/accumulate`, `/wip/release` and `/poc/revalue` persist `project_wip_workpapers` and source-linked outbox facts for `PROJECT_BILLABLE_WIP_ACCUMULATED`, `PROJECT_BILLABLE_WIP_RELEASED` and `PROJECT_POC_REVALUED` with eligibility, period, amount, revision, idempotency and correction checks.
- `computeProjectEvmAndPoc()` remains a metrics endpoint; production recognition facts are created only by the explicit WIP/PoC routes above.
- `src/models/accounting/ledger-events.js` validates the authoritative source posting/amount and derives source-linked reclassification, billable-WIP and PoC journals; `PROJECT_WIP_RECOGNIZED` is rejected with `PROJECT_EVENT_TYPE_RETIRED`.
- `test/integration/cross-module/projects-books-ac03-production-boundary.test.js` proves mounted producer → shared outbox → Books receiver delivery, acknowledgements, idempotency/conflict, ineligible/excess release, invalid schema/currency/period, wrong producer scope, retired event and correction linkage. `test/integration/cross-module/projects-books-control-balance-reconciliation.test.js` proves exact PROJECT_WIP and PROJECT_CONTRACT_LIABILITY control-balance tie-out including normal, pending, rejected, corrected and reversed cases plus stale/scope/unavailable fail-closed paths.

CIP commissioning to Assets and billable-WIP invoicing to Receivables remain separate interactions (#1114 and #1117).

### 7.2 Projects cross-module ownership boundary (source-audited 2027-01-01)

| Business fact / interaction | Authoritative producer / owner | Receiver / financial effect | Current status and owner |
|---|---|---|---|
| Project/WBS cost entry and allocation to Books | Projects owns project/WBS attribution and local cost fact. | Books independently validates source posting/amount/scope and derives source-linked reclassification. | Mounted `PROJECT_COST_ALLOCATED` v2 producer/receiver path verified under #1181 AC-03.1/AC-03.3 in PR #1308. |
| WIP / PoC revenue recognition | Projects owns the recognition decision/source facts and workpapers; Books owns journal derivation. | Books handles billable-WIP accumulation/release and PoC contract asset/liability journals; umbrella `PROJECT_WIP_RECOGNIZED` retired. | Mounted producer/receiver paths verified under #1181 AC-03.2/AC-03.4 in PR #1308. |
| CIP commissioning / fixed-asset creation | Projects owns approved CIP/WBS source costs and commissioning approval; Assets owns fixed-asset identity/register and acceptance. | Assets creates one sourced asset through `capitalizeProjectCipAsset`; Projects emits one `PROJECT_ASSET_CAPITALIZED` Books transfer. | Implemented in-process contract under #1114 AC-03.1/AC-04.1; mounted lifecycle, recovery and Books reconciliation tests pass with no double capitalization. |
| Supplier invoice cost attribution | Payables owns supplier invoice and invoice-line identity/approval; Projects owns accepted WBS cost attribution and project treatment. | Projects receives the attributable source cost through `receiveSupplierInvoiceCost`; Books remains authoritative for AP journal. | IMPLEMENTED and VERIFIED under #1115 AC-03.1/AC-04.1 by `payables-projects-cost-attribution.test.js`. |
| Material request and actual consumption | Projects owns project/WBS demand; Stock owns inventory availability, physical issue and FIFO/WAC actual cost. | Projects persists requests and dispatches signed HTTP commands to Stock; Stock validates/records actual issues/returns and dispatches signed HTTP actual-cost events; Projects records source-linked WBS attribution and Books reclassifies COGS. | IMPLEMENTED and VERIFIED under #1116 AC-03.1–AC-04.1 by `projects-stock-material-attribution.test.js`. |
| Billable WIP invoicing | Projects owns billable source time/expense/milestone facts; Receivables owns customer invoice, tax and AR lifecycle. | Projects persists billing/credit requests and dispatches signed HTTP; Receivables validates/creates invoice or credit memo and returns authoritative identity; Projects marks sources BILLED or restores them only after acknowledgement. | IMPLEMENTED and VERIFIED under #1117 AC-03.1/AC-03.2/AC-04.1 by `projects-receivables-billing-handoff.test.js`. |

**Non-duplication rule:** a Books posting for a project cost is not supplier invoice attribution, Stock material issue, CIP commissioning, WIP revenue recognition or customer invoicing. Each is a distinct business fact with one authoritative producer and an explicit receiver acknowledgement where applicable. Do not count the same source cost again merely because it crosses another module boundary.

---

### Books v1 event payload schema registrations (#1278)

The Books receiver's immutable schema registrations for Projects are published in `src/models/shared/books-ledger-event-schemas/payroll-projects-investments-assets-operational.js`. The current producer-backed contracts are `PROJECT_COST_ALLOCATED` v2 (source-linked, currency, allocation identity/revision, optional correction link), `PROJECT_BILLABLE_WIP_ACCUMULATED` v1, `PROJECT_BILLABLE_WIP_RELEASED` v1, `PROJECT_POC_REVALUED` v1 and `PROJECT_ASSET_CAPITALIZED` v1 (approved CIP commissioning transfer with project/commissioning/asset/source-cost facts). The v1 `PROJECT_COST_ALLOCATED` registration remains legacy compatibility only. `PROJECT_WIP_RECOGNIZED` is a retired receiver declaration. Registry tests verify exact immutable event/version pair selection and fail-closed rejection for unregistered pairs.

## 8. Permissions, Permission Sets, Capability Graph & Actor/Use-Case Diagram

### 8.1 Capability Catalogue (from `src/models/auth/permission-graph.js`)

| Capability Key | Kind | Control Role | UI Slot / Action |
| :--- | :--- | :--- | :--- |
| `projects:project:lookup` / `:read` | `lookup` / `read` | Observer | `projects.tab.projects` |
| `projects:entry:lookup` / `:read` | `lookup` / `read` | Observer | `projects.tab.entries` |
| `projects:entry:create` | `write` | Maker | `projects.action.log_time_materials` |
| `projects:entry:approve` | `approve` | Checker | `projects.action.approve_milestone` |
| `projects:outbox:lookup` | `lookup` | Observer | Backend outbox reference lookup |
| `projects:outbox:read` | `read` | Observer | Backend outbox inspection |
| `projects:outbox:release` | `approve` | Releaser | Backend-only Books outbox dispatch/recovery |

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
| `PATCH /projects/:id` | Amend project name, contract value or budget | `projects:entry:create` |
| `GET /projects/:id/status-history` | Inspect persisted project status transitions | `projects:project:read` |
| `POST /projects/:id/status` | Execute an approved lifecycle transition (hold/resume/complete/close/cancel) | `projects:entry:approve` |
| `POST /projects/:id/wbs` · `PATCH /wbs/:id` | Add or amend WBS work-package elements/budgets before commissioning | `projects:entry:create` |
| `POST /wbs/:id/approve-capex-gate` | Independently approve OpEx → CapEx CIP gate | `projects:entry:approve` |
| `POST /projects/:id/costs` | Record time, material, or subcontractor cost entry | `projects:entry:create` |
| `POST /projects/:id/evm-poc` | Compute and return EVM/PoC metrics; does not persist a WIP-recognition decision or dispatch a Books event | `projects:entry:approve` |
| `GET /reconciliation/control-balances` | Reconcile book/ledger-scoped PROJECT_WIP and PROJECT_CONTRACT_LIABILITY balances | `projects:project:read` |
| `GET /outbox` | Inspect outbox events (`#496`) | `projects:outbox:read` |
| `POST /outbox/dispatch` | Dispatch and recover eligible immutable Books outbox events (`#496`, `#1108`) | `projects:outbox:releaser` |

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
| **Integration — Outbox & Books** | `test/integration/cross-module/layer4-projects-investments-assets-integration.test.js` | Mounted cost-entry → Projects outbox → Books delivery is exercised; this does not cover WIP recognition. |
| **Architecture & SoD** | `test/architecture/module-registry/*`, `permission-graph.js` | `SOD-MED-03`, `SOD-HIGH-03`, and `SOD-CRIT-02` enforcement. |

---

### 14.1 Requirement-to-implementation traceability matrix (#1039 AC-01.1)

| Requirement area | Implementation source | Primary tests / evidence | Disposition (2027-01-02) |
| :--- | :--- | :--- | :--- |
| Project setup, contract fields, WBS hierarchy and request validation | `apps/projects/service.js`, `apps/projects/request-schemas.js`, `apps/projects/db.js` | `projects-http-boundaries.test.js`; `projects-wbs-job-costing.test.js`; `projects-lifecycle-amendments.test.js` | VERIFIED — setup, WBS, contract/budget and WBS amendments |
| Project lifecycle transitions, closure, cancellation and history | `apps/projects/service.js`, `projects`/`wbs_elements`/`project_status_history` schema | `projects-lifecycle-amendments.test.js` | VERIFIED — allowed/denied transitions, history and closed/cancelled guards |
| Baseline budgets, cost capture, effective treatment and abnormal rework | `apps/projects/service.js::recordCostEntry`, `apps/projects/job-costing.js` | `projects-wbs-job-costing.test.js`; `job-costing-time-entry.test.js`; `projects-profitability-service.test.js` | VERIFIED |
| Source-linked cost v2, idempotency, correction and Books delivery | `apps/projects/service.js`, `apps/projects/app.js`, immutable Books schema | `projects-books-ac03-production-boundary.test.js` | VERIFIED; Payables invoice-line attribution VERIFIED under #1115; Stock material request/consumption attribution VERIFIED under #1116 |
| CapEx/OpEx classification and independent gate approval | `approveCapitalizationGate`, WBS gate checks | `projects-wbs-job-costing.test.js`; `projects-route-authority-http.test.js` | VERIFIED |
| Action-level route authorization | `apps/projects/route-authority.js`, `src/app.js` `requireCapabilityNode` | `module-route-authority-coverage.test.js`; `projects-outbox-dispatch-authority.test.js`; `projects-route-authority-http.test.js` | VERIFIED — read/create/approve/outbox-release nodes and positive/negative HTTP outcomes |
| WIP/PoC movement, revenue recognition, period and corrections | `revaluePercentageOfCompletion`, WIP workpapers, Books PROJECT_* handlers | `projects-wbs-job-costing.test.js`; `projects-books-ac03-production-boundary.test.js` | VERIFIED; Projects→Receivables invoice handoff VERIFIED under #1117 |
| Earned Value and profitability | `apps/projects/job-costing.js`, profitability service/routes | `job-costing-time-entry.test.js`; `projects-wbs-job-costing.test.js`; `projects-profitability-service.test.js`; `projects-profitability-http.test.js` | VERIFIED |
| Cancellation/abandonment, post-close guards and safe correction/reversal | `transitionProjectStatus`, status guards, correction linkage | `projects-lifecycle-amendments.test.js`; `projects-books-ac03-production-boundary.test.js` | VERIFIED — cancel/close guards and correction/reversal linkage |
| Books posting, #232 reconciliation and control-account tie-out | `project_events_outbox`, Books fixed handlers, `getControlBalanceReconciliation` | `projects-books-ac03-production-boundary.test.js`; `projects-books-control-balance-reconciliation.test.js` | VERIFIED |
| Projects→Assets CIP commissioning | Projects commissioning workflow + Assets `capitalizeProjectCipAsset` | `projects-assets-cip-commissioning.test.js` | VERIFIED under #1114 |
| Book/ledger-scoped WIP control reconciliation | `GET /projects/api/v1/reconciliation/control-balances`, `parseReconciliationControlBalancesQuery`, subledger client | `projects-reconciliation-book-scope.test.js`; `projects-books-control-balance-reconciliation.test.js` | VERIFIED — two-book isolation, as-of date and missing/ambiguous/unauthorized scope rejection |

### 14.2 Payables supplier invoice cost receiver contract and implementation (#1115 AC-02.1/AC-03.1/AC-04.1)

- **Receiver:** `receiveSupplierInvoiceCost` accepts `sourceSystem='entry.books.ap'`, stable source allocation/version, source invoice/line IDs, source Books invoice-posting event ID, project/WBS, supplier/invoice references, gross amount, currency, tax treatment, book/ledger, effective date and abnormal-rework flag. `apps/projects/app.js` exposes `getServiceForRequest(req)` for the mounted Payables router resolver; `src/app.js` wires `resolveProjectsService`.
- **Validation:** Project must exist, be mutable (not CLOSED/CANCELLED) and match source book and ledger (`projects.ledger_id`). WBS must belong to the project and not be COMMISSIONED. A CAPITALIZE_TO_CIP WBS requires GATE_APPROVED_CAPEX. Abnormal rework is expensed immediately through Projects classification. Allocations cannot exceed available recognised supplier cost through Books cumulative checking.
- **Idempotency/provenance:** `project_supplier_cost_links` stores unique source allocation identity, payload hash, cost entry ID, outbox event ID and active/reversed state plus reversal cost/outbox IDs. Equal replay returns the prior cost entry/event without duplicate entry/outbox. Corrections require positive sequence and an accepted original outbox event.
- **Cost entry/Books:** Payables allocations call Projects `recordCostEntry` with source module `entry.books.ap`, source allocation reference and the Payables invoice posting `sourceBooksEventId`. Projects applies WBS treatment and emits `PROJECT_COST_ALLOCATED` v2 to its own outbox. Books validates the source Payables posting, cumulative signed allocations and recognized gross cost, then reclassifies to CIP/WIP/expense by crediting the source expense and related input-tax lines; reversal corrections swap journal lines. Projects never writes Books journals directly.
- **Reversal and cost state:** `reverseSupplierInvoiceCost` requires active link and reason, creates one reversal cost entry (`is_reversal=1`) and correction `PROJECT_COST_ALLOCATED` v2 event referencing the original outbox event idempotency key, marks the original entry `reversed_by_cost_entry_id` and link REVERSED; duplicate reversal returns existing correction. EVM, CIP eligibility and control-balance reconciliation exclude reversed entries and subtract reversal events (`payload.originalEventId`).
- **Verification:** `test/integration/cross-module/payables-projects-cost-attribution.test.js` verifies mounted split cost delivery, duplicate/timeout replay, reversal, closed/commissioned WBS, failed gate, book/ledger mismatch, abnormal rework and Books reconciliation.

### 14.3 Projects↔Stock material request and cost attribution contract and implementation (#1116 AC-02.1/AC-03.1/AC-03.2/AC-03.3/AC-04.1)

- **Projects→Stock request command:** `POST /projects/api/v1/projects/:id/material-requests` with stable `Idempotency-Key` persists `project_material_requests` and `project_material_request_lines` (project, WBS, entity, book, ledger, required date, SKU, requested quantity, UoM and warehouse code). `createMaterialRequest` rejects closed/cancelled projects, commissioned WBS, foreign ledger, invalid lines and idempotency conflicts. `POST /projects/api/v1/material-requests/dispatch` sends signed HTTP (`X-Entry-Module-Auth` and v2 security envelope, producer `entry.projects`, recipient `entry.stock`, capability `stock:material_request:consume`) to `POST /stock/api/v1/internal/project-material-requests`. Retry reuses the request identity and acknowledgment returns the same Stock request; permanent 4xx marks the request `REJECTED`, transient failures remain `FAILED` with attempts/last_error.
- **Stock→Projects actual cost event:** Stock persists actual issue/return attribution rows linked to the Stock request, movement, item, actual FIFO/WAC cost, quantity, warehouse, book, ledger and Books journal/event IDs. `POST /stock/api/v1/project-material-costs/dispatch` sends signed HTTP (`producer entry.stock`, `recipient entry.projects`, capability `projects:cost:attribute`) to `POST /projects/api/v1/internal/stock-material-costs`.
- **Projects receiver:** `receiveStockMaterialCost` validates contract version 1.0, source identity, event type, project mutability, book/ledger, WBS ownership, commissioned WBS and CapEx gate; records `project_stock_cost_links`, one source-linked `project_cost_entries` row and one `PROJECT_COST_ALLOCATED` v2 outbox event. Equal replay returns the same cost entry/outbox. `STOCK_PROJECT_MATERIAL_RETURNED` requires the original active issue link, validates quantity/amount/project/WBS, creates one reversal cost entry with `is_reversal=1` and correction referencing the original event, and marks the link/original entry reversed.
- **Books and reconciliation:** Books accepts `STOCK_INVENTORY_SOLD` as a `PROJECT_COST_ALLOCATED` v2 source, enforces cumulative signed allocation against the recognised Stock COGS source, and reclassifies COGS to project CIP/WIP/expense without a second inventory credit. Stock return corrections swap the original project-cost journal lines. Stock quantity/value, Projects WBS actual cost and Books Inventory Asset/COGS/project accounts reconcile cent-exactly.
- **Verification:** `test/integration/cross-module/projects-stock-material-attribution.test.js` verifies contract validation, mounted request delivery, duplicate and lost-ack replay, partial issue, over-issue rejection, multiple warehouses, insufficient stock, closed project, commissioned WBS, book/ledger mismatch, delivery/return reversal, restart persistence and Inventory Asset/COGS/Projects reconciliation.

### 14.4 Projects→Receivables billable WIP invoicing contract and implementation (#1117 AC-02.1/AC-03.1/AC-03.2/AC-04.1)

- **Request schema:** `project_billing_requests`, `project_billing_request_lines`, and `project_billable_milestones` persist source time/expense/approved milestone identities, amounts, tax code, customer, project, entity/book/ledger, invoice number, dates, payload hash and delivery state. Reservation via `billing_request_id` prevents two pending requests selecting the same source.
- **Signed command:** `POST /api/v1/billing-requests/dispatch` sends contract version 1.0 `PROJECT_BILLING_INVOICE_REQUESTED` or `PROJECT_BILLING_CREDIT_NOTE_REQUESTED` with HMAC + v2 envelope (`producer entry.projects`, `recipient entry.books.ar`, capability `receivables:wip_invoice:create`) to `POST /api/v1/internal/project-billing-requests` in Receivables.
- **Acknowledgement-gated billing:** Sources stay `UNBILLED` while PENDING/FAILED. A valid Receivables `{ invoiceId, invoiceNumber }` acknowledgement marks every reserved source `BILLED`, sets `invoice_ref` to the AR invoice number and increments `project_job_quotes.invoiced_revenue_cents` exactly once. Permanent rejection clears reservations without changing billed state; transient/lost acknowledgements remain retryable and receivers replay the same invoice.
- **Credit/reversal/reissue:** `POST /api/v1/billing-requests/:id/credit-notes` persists a linked credit-note request; Receivables creates and approves a full credit memo for the original invoice; acknowledgement marks the original request REVERSED, restores all linked sources to UNBILLED, clears `invoice_ref`/reservation and decrements invoiced revenue, allowing a new invoice request to reissue. Duplicate pending/delivered credit requests are rejected.
- **Separation:** This hand-off creates AR invoices/credit memos only; Books project revenue recognition and `PROJECT_BILLABLE_WIP_*`/`PROJECT_POC_REVALUED` events remain owned by #1039 AC-05.
- **Verification:** `test/integration/cross-module/projects-receivables-billing-handoff.test.js` verifies contract validators, signed receiver rejection, lost-ack replay, partial billing, invalid customer/tax, closed project, credit-before-posting rejection, duplicate credit rejection, credit/reissue and exact source-to-AR reconciliation.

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
| `1.2` | `2027-01-01` | Published immutable Books v1 schema registration for Projects cost allocation and declared-only WIP/asset-capitalisation vocabulary. | `#1278` |
| `1.3` | `2027-01-03` | Documented the verified Projects↔Stock signed material request and actual-cost attribution contract, tables, routes, reversal and reconciliation evidence. | `#1116` |
| `1.4` | `2027-01-03` | Documented the verified Projects→Receivables billing/credit-note signed hand-off, acknowledgement-gated BILLED transition, milestone sources and reconciliation evidence. | `#1117` |

## 8.1 Approved Projects-to-Books cost/WIP contract — #1181 AC-02

The normative business contract is [Projects-to-Books Project Cost and WIP Business Contract](../projects-books-cost-wip-business-contract.md). It supersedes the earlier generic posting descriptions in this module specification wherever they imply that a Projects allocation creates a new cash/AP/payroll/inventory credit or that one `PROJECT_WIP_RECOGNIZED` event covers CIP, billable cost WIP and PoC revenue.

Key decisions:
- `PROJECT_COST_ALLOCATED` v2 is the implemented source-linked attribution of an already-recognised source cost; Books validates the source posting/amount and refuses a second cash/AP/inventory/payroll credit. v1 remains legacy compatibility only.
- `PROJECT_WIP_RECOGNIZED` is retired (`PROJECT_EVENT_TYPE_RETIRED`). CIP cost classification, billable cost-WIP accumulation/release (`PROJECT_BILLABLE_WIP_ACCUMULATED` / `PROJECT_BILLABLE_WIP_RELEASED`) and PoC contract-asset/liability revaluation (`PROJECT_POC_REVALUED`) are separate implemented facts/families.
- EVM/PoC metrics remain non-posting; recognition requires a persisted period workpaper/outbox fact through `/poc/revalue`.
- Tenant/principal identity comes from trusted security context; project/WBS, entity/book/ledger, effective date and currency are explicit and validated.
- Books acknowledgements (`ledger_event_id` + `journal_entry_id`), idempotency/replay/conflict, correction linkage and PROJECT_WIP/PROJECT_CONTRACT_LIABILITY control-balance reconciliation are verified in PR #1308; AC-04 documentation is reconciled here.
