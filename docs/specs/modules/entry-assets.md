# Module Specification: `Entry.Assets` (`entry.assets`)

| Metadata | Details |
| :--- | :--- |
| **Document Level** | Level 4 — Canonical Module Specification |
| **Spec Standard** | [Module Specification Standard](../module-specification-standard.md) |
| **Canonical Module Key** | `entry.assets` (`assets`) |
| **Codebase Path** | `apps/assets/` |
| **Canonical UI / API Mount** | `/assets` (v2 workbench `/v2/#assets`) and `/assets/api/v1/*` |
| **Governing ADRs** | [ADR-0006](../../adr/0006-control-account-enforcement-and-subledger-tie-out.md), [ADR-0008](../../adr/0008-cross-module-domain-ownership-matrix.md), [ADR-0010](../../adr/0010-transactional-outbox-and-event-delivery-lifecycle.md), [ADR-0012](../../adr/0012-per-module-rbac-and-cross-module-sod-conflict-matrix.md) |
| **Last Source Audit** | 2027-01-01 |

---

## 1. Domain Primer, Module Overview, Scope & Where It Fits

### 1.1 Plain-English Domain Primer (Zero Prior Knowledge Assumed)

A **Fixed Asset** (also called **Property, Plant & Equipment (PPE)** or a capitalised **Intangible Asset**) is a long-term item owned by a business or household that is expected to provide value for more than one year — such as a delivery van, CNC machine, laptop fleet, office fit-out, or purchased software licence.

Unlike everyday expenses (such as electricity or stationery), you do not expense the full cost of a \$30,000 delivery van on the day you buy it. Instead:
1. **Capitalisation (Acquisition):** You record the \$30,000 on the balance sheet as an Asset (`1500` Property, Plant & Equipment).
2. **Depreciation:** Each month or year over the asset's **useful life** (say, 5 years), you move a slice of that cost into **Depreciation Expense** (`5400`) on the Profit & Loss statement and accumulate the total worn-down amount in a contra-asset account called **Accumulated Depreciation** (`1550`). The difference (`Original Cost − Accumulated Depreciation`) is the asset's **Written-Down Value (WDV)** or **Net Book Value**.
3. **Disposal (Sale or Scrap):** When the asset is sold, traded in, or scrapped, you remove both its original cost and its accumulated depreciation from the balance sheet and compare the **actual sale proceeds** against the Written-Down Value. If you sell a van with a WDV of \$10,000 for \$12,000, you recognise a \$2,000 **Gain on Disposal**; if you sell it for \$7,000, you recognise a \$3,000 **Loss on Disposal**.

**Key Terms Glossary**
- **Straight-Line Depreciation:** Spreads `(Cost − Salvage Value)` evenly over each period of the asset's useful life.
- **Diminishing-Value (Declining-Balance) Depreciation:** Applies a fixed percentage rate to the remaining Written-Down Value each year, front-loading higher depreciation in earlier years (commonly used for Australian tax depreciation under ATO effective-life rules).
- **Salvage / Residual Value:** The estimated value the asset will still be worth at the end of its useful life; depreciation stops once WDV reaches this floor.
- **Capital Work in Progress (CIP / WIP):** Costs accumulated in `Entry.Projects` while building or installing an asset, which are **commissioned** into a live Fixed Asset once ready for use.
- **Derecognition:** Permanently removing an asset's cost and accumulated depreciation from the balance sheet upon disposal or write-off.

### 1.2 Where `Entry.Assets` Fits in Entry.ERP

`Entry.Assets` is the **authoritative fixed-asset register and depreciation subledger**. It accepts approved Projects CIP commissioning through the accepted `capitalizeProjectCipAsset` contract, coordinates with `Entry.Payables` on capital purchases, remains cleanly separated from leased Right-of-Use assets owned by `Entry.Lease`, and emits capitalisation, periodic depreciation, and full disposal derecognition events via `asset_events_outbox` to `Entry.Books`. Sourced project assets emit the Projects-owned `PROJECT_ASSET_CAPITALIZED` transfer and no duplicate `ASSET_CAPITALIZED` event.

```mermaid
flowchart LR
    PROJ["Entry.Projects<br/>(CIP Commissioning)"]
    PAY["Entry.Payables<br/>(Capital Asset<br/>Supplier Bills)"]
    ASSETS["Entry.Assets<br/>(Fixed Asset Register,<br/>SL / DV Depreciation &<br/>Disposal Gain/Loss)"]
    BOOKS["Entry.Books<br/>(1500 PPE, 1550 Accum Dep,<br/>5400 Dep Expense &<br/>Disposal Gain/Loss)"]
    TAX["Entry.Tax<br/>(Tax Depreciation &<br/>Balancing Adjustments)"]

    PROJ -->|"Accepted CIP commissioning contract<br/>(#1114)"| ASSETS
    PAY -.->|"Capital purchase reference"| ASSETS
    ASSETS -->|"Transactional Outbox<br/>(ASSET_CAPITALIZED, DEPRECIATION,<br/>DISPOSAL)"| BOOKS
    BOOKS -->|"Books Event ID &<br/>Journal Entry ID Ack"| ASSETS
    ASSETS -.->|"Depreciation & disposal<br/>schedules"| TAX
```

### Current implementation status — Treasury and Tax boundaries

- **Projects↔Assets:** Implemented in-process commissioning contract. Projects snapshots approved CIP costs and calls `capitalizeProjectCipAsset` with stable source identity `entry.projects / project_cip:<projectId>`, source version and `source_project_id`. Assets creates or replays one sourced fixed asset and emits no `asset_events_outbox` event. Projects persists `linked_asset_id` and emits one `PROJECT_ASSET_CAPITALIZED` Books transfer. Mounted commissioning and reconciliation tests pass under #1114 AC-03.1/AC-04.1.
- **Assets↔Investments:** No direct interface exists; fixed PPE/intangibles and marketable securities/tax lots remain distinct asset domains.
- **Assets→Books:** Implemented through the durable `asset_events_outbox` and Books-owned journal derivation.
- **Payables↔Assets:** The diagram's capital-purchase reference is a declared/manual-or-planned relationship. Payables invoice records do not currently carry an asset ID, asset class or capitalisation request; Assets exposes no Payables receiver or adapter. Reconcile under #1030/#1045 before describing this as a live integration.
- **Assets↔Treasury:** No Assets/Treasury client, service injection, event, query or settlement callback is implemented. Asset disposal/acquisition accounting may use the Books account role `treasury.cash_at_bank`; this is a ledger-account reference, not a Treasury transaction or bank-evidence link. Treasury bank-statement reconciliation remains separate.
- **Assets→Tax:** Tax depreciation/balancing-adjustment schedules are a declared target relationship. No Assets producer or Tax receiver/feed was located in current source; reconcile under #1037.
- **External cash evidence:** A sale proceeds amount on an Assets disposal is an operational fact used to derive the Books journal. It is not, by itself, proof that the bank received funds or that Treasury matched a bank statement line.

### 1.3 Module Scope (In-Scope vs. Out-of-Scope)

| In-Scope (`Entry.Assets` Owns) | Out-of-Scope (Owned Elsewhere) |
| :--- | :--- |
| Fixed Asset register (PPE and finite-life intangibles), asset classes, serial/tag numbers, and locations | Chart of Accounts, journal posting, and balance-sheet reporting (`Entry.Books`) |
| Capitalisation from direct purchase or `Entry.Projects` CIP commissioning | Leased Right-of-Use (ROU) assets and AASB 16 lease liabilities (`Entry.Lease`) |
| Straight-Line and Diminishing-Value periodic depreciation runs (exact integer-cent schedules) | Goods held for resale or short-term consumables (`Entry.Stock`) |
| Full asset disposals (sale, trade-in, scrap) with mandatory explicit proceeds and gain/loss calculation | Supplier invoice entry and cash disbursement (`Entry.Payables` / `Entry.Treasury`) |
| Subledger-to-Books control tie-out for `1500` PPE and `1550` Accumulated Depreciation | Marketable shares, ETFs, and 8-dp CGT tax lots (`Entry.Investments`) |

---

## 2. Historical Decisions, Account Decisions & Module Domain Decisions

### 2.1 Historical & Architectural Decisions

| Reference | Decision | Rationale & Impact |
| :--- | :--- | :--- |
| `ADR-0006` | Protect `1500` Property, Plant & Equipment and `1550` Accumulated Depreciation as `entry.assets` control accounts | Guarantees the balance-sheet Net Book Value always reconciles to the sum of active assets in the Fixed Asset Register. |
| `ADR-0010`, `#205`, `#496` | Route all asset accounting events through `asset_events_outbox` with ordered delivery, Books acknowledgements, and recovery APIs | Prevents double-depreciation runs and enables clean recovery if a period is locked. |
| Explicit Disposal Proceeds | Require the operator to explicitly enter disposal proceeds (including an explicit `0` for scrap/write-off) — **never silently default proceeds to `$0`** | Prevents accidental 100% loss write-offs when a user clicks Dispose without entering the sale price. |
| `#227` Posting Audit | Standardise `ASSET_CAPITALIZED`, `ASSET_DEPRECIATION_POSTED`, and full `ASSET_DISPOSED` derecognition contracts | Ensures disposal removes both original cost (`1500`) and accumulated depreciation (`1550`) and recognises exact gain/loss. |

### 2.2 Account & Ledger Decisions

`Entry.Assets` emits semantic account roles resolved by `Entry.Books`:
- `assets.ppe_cost` (`1500` Property, Plant & Equipment — control account)
- `assets.accumulated_depreciation` (`1550` Accumulated Depreciation — contra-asset control account)
- `assets.depreciation_expense` (`5400` Depreciation & Amortisation Expense)
- `assets.disposal_gain_loss` (`5930` Gain/Loss on Asset Disposal)
- `projects.cip_clearing` (`1590` Capital Work in Progress — when commissioned from `Entry.Projects`)

### 2.3 Module Domain Decisions

1. **Salvage Value Floor:** Monthly depreciation is automatically capped so `Accumulated Depreciation` never exceeds `(Original Cost − Salvage Value)` and Written-Down Value never drops below the salvage floor.
2. **Idempotent Period Depreciation:** Each `(asset_id, period_key)` depreciation run is uniquely keyed; re-running depreciation for the same month is a safe no-op.
3. **Final-Period Rounding Absorption:** Any fractional-cent rounding residual over an asset's useful life is absorbed in its final depreciation period so ending WDV equals the exact salvage value.

### 2.4 Design Decisions Grounded in Completed & Active Devdocs Plans
- **Control-Account & CIP Commissioning Alignment** ([2026-11-08-control_account_enforcement_implementation_plan.md](../../../devdocs/plans/completed/2026-11-08-control_account_enforcement_implementation_plan.md), [2026-12-13-entry-projects-architecture-spec.md](../../../devdocs/plans/completed/2026-12-13-entry-projects-architecture-spec.md)): Locks `1500` PPE and `1550` Accumulated Depreciation as `entry.assets` control accounts and defines the handoff boundary for commissioning approved CapEx CIP balances from `Entry.Projects`.

---

## 3. Jurisdictional & Legal Compliance Rules

| Jurisdiction | Governing Standard / Statute | Key Rules Implemented in `Entry.Assets` |
| :--- | :--- | :--- |
| **Australia (Baseline)** | **AASB 116** (*PPE*), **AASB 138** (*Intangibles*), **ITAA 1997 Div 40** | Supports Straight-Line (Prime Cost) and Diminishing-Value (200% / effective life) methods; instant asset write-off threshold tagging for eligible small businesses; GST input credits excluded from capitalised cost when GST-registered. |
| **New Zealand** | **NZ IAS 16**, IRD Depreciation Rates | Supports Straight-Line and Diminishing-Value schedules with NZ IRD asset-class rate metadata. |
| **United Kingdom** | **UK-adopted IAS 16 / FRS 102** | Supports accounting depreciation distinct from HMRC Capital Allowances / Annual Investment Allowance (AIA) tags. |
| **United States** | **ASC 360** (*PPE*) | Supports GAAP Straight-Line / Declining-Balance book depreciation alongside MACRS tax-class metadata. |
| **European Union** | **IAS 16** (EU-endorsed) | Component-level depreciation support and EUR integer-cent schedules. |

---

## 4. Inputs, Outputs, Business Logic, Process Workflows & Lifecycle State Machines

### 4.1 Core Inputs & Outputs

- **Inputs:** Asset master record (name, class, serial/tag, acquisition date, ready-for-use date, cost in cents, salvage value in cents, useful life in months, depreciation method, CIP/Payables source reference), monthly depreciation run triggers, and disposal packets (disposal date, disposal type, explicit proceeds in cents, buyer/scrap evidence).
- **Outputs:** Exact integer-cent depreciation schedules, Written-Down Value registers, disposal gain/loss statements, and idempotent `asset.*` outbox events.

### 4.2 Precision, Rounding & Period Lock

- All costs, accumulated depreciation, salvage values, and disposal proceeds are stored in **integer minor units (cents)**.
- Depreciation runs and disposals cannot post into a locked `Entry.Books` period; the service fails closed with `ASSET_PERIOD_LOCKED`.

### 4.3 Asset Lifecycle Workflow (UML Activity)

```mermaid
flowchart TD
    START([Acquire Asset or<br/>Commission CIP]) --> CAP[Record Asset Cost, Useful Life,<br/>Salvage Value & Method]
    CAP --> OUT1[Enqueue ASSET_CAPITALIZED<br/>to asset_events_outbox]
    OUT1 --> ACTIVE[Asset Active in Register]
    ACTIVE --> MONTH[Monthly Depreciation Run<br/>Compute SL / DV Cents]
    MONTH --> FLOOR{WDV Reached<br/>Salvage Floor?}
    FLOOR -->|Yes| FULL[Mark FULLY_DEPRECIATED]
    FLOOR -->|No| OUT2[Enqueue ASSET_DEPRECIATION_POSTED]
    OUT2 --> ACTIVE

    ACTIVE --> DISP{Disposal / Scrap<br/>Requested?}
    FULL --> DISP
    DISP -->|Yes| PROCEEDS[Require Explicit Proceeds<br/>& Checker Approval]
    PROCEEDS --> CALC[Compute Gain/Loss =<br/>Proceeds - Net Book Value]
    CALC --> OUT3[Enqueue ASSET_DISPOSED<br/>Full Derecognition]
    OUT3 --> DONE([Asset DISPOSED])
```

### 4.4 Fixed Asset Lifecycle State Machine (UML State Machine)

```mermaid
stateDiagram-v2
    [*] --> DRAFT
    DRAFT --> ACTIVE : capitalise_or_commission
    ACTIVE --> FULLY_DEPRECIATED : reach_salvage_floor
    ACTIVE --> PENDING_DISPOSAL : submit_disposal_with_proceeds
    FULLY_DEPRECIATED --> PENDING_DISPOSAL : submit_disposal_with_proceeds
    PENDING_DISPOSAL --> ACTIVE : reject_disposal
    PENDING_DISPOSAL --> DISPOSED : approve_and_derecognise
    DISPOSED --> [*]
```

---

## 5. Accounting Processes & Posting Rules

> **Source-Verified Live Audit:** See [Cross-Module Accounting Posting Rules Register](../accounting-posting-rules-register.md).

| Event Type | Trigger | Debit Account Role | Credit Account Role | Tax Treatment |
| :--- | :--- | :--- | :--- | :--- |
| `asset.acquired` / `ASSET_CAPITALIZED` | Fixed asset capitalised (cash, AP, or CIP) | `assets.ppe_cost` (`1500`) | `treasury.cash_at_bank` (`1000`) / `payables.ap_control` (`2000`) / `projects.cip_clearing` (`1590`) | `GST_INPUT` (`2110`) on taxable purchase |
| `asset.depreciation_run` / `ASSET_DEPRECIATION_POSTED` | Approved periodic depreciation run | `assets.depreciation_expense` (`5400`) | `assets.accumulated_depreciation` (`1550`) | `NONE` |
| `asset.disposed` / `ASSET_DISPOSED` | Approved asset sale or scrap | `treasury.cash_at_bank` (proceeds) + `assets.accumulated_depreciation` (`1550`) + Loss (if DR) | `assets.ppe_cost` (`1500`) + Gain (if CR) | `GST_OUTPUT` on taxable sale proceeds |

---

## 6. Database Schema & Persistence Architecture

- **Database Path:** `data/apps/assets/<slug>.db` (isolated SQLite WAL database per tenant).

```mermaid
erDiagram
    FIXED_ASSETS ||--o{ ASSET_DEPRECIATION_RUNS : depreciates_by
    FIXED_ASSETS ||--o{ ASSET_EVENTS_OUTBOX : emits

    FIXED_ASSETS {
        string id PK
        string entity_id
        string asset_code
        string name
        string asset_class
        string depreciation_method
        int cost_cents
        int salvage_value_cents
        int useful_life_months
        int accumulated_depreciation_cents
        string acquisition_date
        string status
    }
    ASSET_DEPRECIATION_RUNS {
        string id PK
        string asset_id FK
        string period_key
        int depreciation_cents
        int closing_wdv_cents
        string idempotency_key
    }
    ASSET_EVENTS_OUTBOX {
        string id PK
        string asset_id FK
        string event_type
        string idempotency_key
        string delivery_state
        string books_event_id
        string books_journal_entry_id
    }
```

---

## 7. Outbox, Inter-Module Flows & Event Contracts

- **Outbound (`asset_events_outbox` → `Entry.Books`):** Uses the shared resilient outbox dispatcher with ordered delivery (`#205`), idempotency keys, dead-letter recovery (`#496`), and Books journal acknowledgement storage.
- **Delivery recovery and producer authority (#1108):** `POST /assets/api/v1/outbox/dispatch` requires authentication, the explicit `assets:outbox:releaser` subrole, a positive-integer authorised ledger context, and the server-resolved producer module GUID; caller-supplied `X-Module-Guid`/`body.moduleGuid` substitution is rejected fail-closed with `403 PRODUCER_MODULE_GUID_SPOOFING_REJECTED` (`#1303`). Dispatch reuses the immutable payload and idempotency key, forwards the initiating principal, and attaches the signed `X-Entry-Module-Auth` and `v2` `X-Entry-Security-Envelope` headers. `assets:asset:approve` does not authorise outbox dispatch.

```mermaid
sequenceDiagram
    participant Checker as Asset Approver
    participant Assets as Entry.Assets
    participant Outbox as asset_events_outbox
    participant Books as Entry.Books

    Checker->>Assets: POST /assets/api/v1/assets/:id/dispose { proceeds_cents: 1200000 }
    Assets->>Assets: Validate explicit proceeds & compute exact Gain/Loss
    Assets->>Outbox: Update status DISPOSED + enqueue ASSET_DISPOSED in single TX
    Outbox->>Books: POST /api/v1/ledger-events (Idempotency-Key)
    Books-->>Outbox: 200 OK { books_event_id, books_journal_entry_id }
    Assets-->>Checker: 200 OK (Asset Derecognised + Journal ID)
```

---

### Books v1 event payload schema registrations (#1278)

The Books receiver's immutable v1 schema registrations for Assets are published in `src/models/shared/books-ledger-event-schemas/payroll-projects-investments-assets-operational.js`. `ASSET_CAPITALIZED` retains both current producers: direct asset capitalisation and capitalisation of a Payables-originated acquisition request. The latter preserves acquisition-request, source-system, invoice and invoice-line references. `ASSET_DEPRECIATION_POSTED` preserves asset, period and integer-cent amount facts. `ASSET_DISPOSED` preserves cost, accumulated depreciation, proceeds, disposal costs, net book value and gain/loss facts required by the full Books disposal handler. The focused artifact test is `test/contracts/events/payroll-projects-investments-assets-operational-ledger-event-schema-artifacts.test.js`. The aggregate registry is now wired to the production receiver, which selects only the ACTIVE exact event/version registration. Both verified `ASSET_CAPITALIZED` producer variants remain represented.

## 8. Permissions, Permission Sets, Capability Graph & Actor/Use-Case Diagram

### 8.1 Capability Catalogue (from `src/models/auth/permission-graph.js`)

| Capability Key | Kind | Control Role | UI Slot / Action |
| :--- | :--- | :--- | :--- |
| `assets:asset:lookup` | `lookup` | Observer | Backend reference lookup |
| `assets:asset:read` | `read` | Observer | `assets.tab.register` |
| `assets:asset:create` | `write` | Maker | `assets.action.capitalize` |
| `assets:asset:approve` | `approve` | Checker | `assets.action.dispose_or_run_dep` |
| `assets:outbox:lookup` | `lookup` | Observer | Backend outbox reference lookup |
| `assets:outbox:read` | `read` | Observer | Backend outbox inspection |
| `assets:outbox:release` | `approve` | Releaser | Backend-only Books outbox dispatch/recovery |

### 8.2 Actor & Use-Case Diagram (UML Use-Case)

```mermaid
flowchart LR
    MAKER(["Asset Officer<br/>(Maker)"])
    CHECKER(["Finance Controller<br/>(Checker)"])
    AUDITOR(["Auditor /<br/>Observer"])

    subgraph AssetsBoundary["Entry.Assets System Boundary"]
        UC1(("Register / Capitalise<br/>Fixed Asset"))
        UC2(("Prepare Monthly<br/>Depreciation Run"))
        UC3(("Submit Asset Disposal<br/>with Explicit Proceeds"))
        UC4(("Approve Depreciation Run<br/>& Asset Disposal"))
        UC5(("Reconcile Register to<br/>Control Accounts 1500 / 1550"))
    end

    MAKER --> UC1
    MAKER --> UC2
    MAKER --> UC3
    CHECKER --> UC4
    AUDITOR --> UC5
```

---

## 9. Segregation of Controls, Roles & Duties (SoD) — And How It Drives UI/UX

- **`SOD-HIGH-03`:** Assets Operator conflicts with Books Control Override (prevents masking missing physical assets by manually adjusting `1500` or `1550`).
- **`SOD-CRIT-02`:** Module Admin cannot also hold Approver/Owner on `entry.assets`.
- **UI/UX Enforcement:** Disposing an asset or executing a batch depreciation run requires `assets:asset:approve`; Makers can submit disposal requests with explicit proceeds, while Checkers approve and derecognise them.

---

## 10. REST API Surface & Functional Mapping

Base path: `/assets/api/v1`.

| Method & Path | Purpose | Required Capability |
| :--- | :--- | :--- |
| `GET /health` | Module health & schema version | Authenticated |
| `GET /assets` · `POST /assets` | List or capitalise fixed assets | `assets:asset:read` / `:create` |
| `POST /assets/:id/depreciate` | Run monthly Straight-Line or Diminishing-Value depreciation | `assets:asset:approve` |
| `POST /assets/:id/impair` | Record an impairment adjustment or reversal | `assets:asset:approve` |
| `POST /assets/:id/dispose` | Dispose/derecognise asset (requires explicit `proceeds_cents`) | `assets:asset:approve` |
| `POST /assets/events/:outboxEventId/reverse` | Reverse a posted asset event with linked correction evidence | `assets:asset:approve` |
| `GET /outbox` | Inspect outbox events (`#496`) | Authenticated |
| `POST /outbox/dispatch` | Dispatch and recover eligible immutable Books outbox events (`#496`, `#1108`) | `assets:outbox:releaser` |
| `GET /reconciliation/control-balances?asOf=YYYY-MM-DD` | Tie out Cost & Accum Dep to `1500` / `1550` in Books | `assets:asset:read` |

---

## 11. Common Platform Functionality & Shared Infrastructure

- Enforces tenant/entity/ledger scoping, resilient outbox recovery (`#496`), request tracing (`#172`/`#177`), immutable audit logs, and post-cutover calibration at `/onboarding?module=assets`.

---

## 12. UI/UX Architecture, ASCII Wireframes, Role-to-UI Mapping & Form Contracts

![Entry.Assets v2.0 Daintree Workbench Wireframe](wireframes/entry-assets/workbench.svg)

> **Wireframe Callouts:** **①** Role-gated primary CTAs (open full-page inline forms, never cramped modals) · **②** Concise 3-KPI headline strip · **③** Governance & Segregation of Duties control banner.

### 12.1 Workbench Layout (`/v2/#assets`)

```text
+---------------------------------------------------------------------------------+
| Entry.Assets   [v2.0 Daintree]                               [+ Register Asset] |
| Fixed asset register, Straight-Line / Diminishing-Value depreciation & disposal.|
+---------------------------------------------------------------------------------+
|  [ ORIGINAL COST ]       [ ACCUM DEPRECIATION ]    [ NET BOOK VALUE ]           |
|  $148,500.00             $32,410.00                $116,090.00                  |
+---------------------------------------------------------------------------------+
|  Asset Register   |  Depreciation Runs  |  Disposals  |  Reconciliation         |
|  ==============                                                                 |
|  CODE      ASSET NAME          METHOD    COST         NET BOOK VALUE   STATUS   |
|  FA-001    Delivery Van        DV 25%    $48,000.00   $34,200.00       Active   |
|  FA-002    CNC Router          SL 10yr   $100,500.00  $81,890.00       Active   |
+---------------------------------------------------------------------------------+
```

### 12.2 Role-to-UI Mapping

| Role | Visible Tabs | Primary Actions |
| :--- | :--- | :--- |
| **Maker (Asset Officer)** | All tabs | `+ Register Asset`, `Commission from CIP`, `Draft Disposal` |
| **Checker (Controller)** | All tabs | `Run Monthly Depreciation`, `Approve & Derecognise Disposal` |
| **Auditor / Observer** | All tabs (read-only) | `Export Asset Register CSV`, `Inspect 1500/1550 Tie-Out` |

### 12.3 Inline Form Contract: Dispose Fixed Asset

| Field | Type & Constraints | Validation & Behaviour |
| :--- | :--- | :--- |
| `disposal_date` | ISO Date (required, `>= acquisition_date`) | Validated against open `Entry.Books` periods. |
| `disposal_type` | Enum (`SALE`, `TRADE_IN`, `SCRAP_WRITEOFF`) | Scrap/write-off still requires explicit confirmation of `0` proceeds. |
| `proceeds_cents` | Currency input (required, explicit integer `>= 0`) | Never pre-filled with `$0`; form shows live Gain/Loss preview (`Proceeds − NBV`). |
| `evidence_note` | Text (required) | Sale invoice number or scrap authorisation reference. |

---

## 13. Failure Modes, Error Catalogue & Operational Diagnostics

| Error Code | HTTP | Cause | Operator / Recovery Action |
| :--- | :---: | :--- | :--- |
| `ASSET_PROCEEDS_REQUIRED` | `422` | Disposal submitted without an explicit `proceeds_cents` value | Enter the exact sale proceeds (or explicitly enter `0` for scrap). |
| `ASSET_ALREADY_DISPOSED` | `409` | Attempted to depreciate or dispose an asset already in `DISPOSED` status | Inspect the disposal journal in `Entry.Books`; disposed assets are immutable. |
| `ASSET_PERIOD_LOCKED` | `409` | Depreciation or disposal date falls in a closed `Entry.Books` period | Post in the next open period or request a period unlock in Books. |
| `ASSET_OUTBOX_DEAD_LETTERED` | `502` | `Entry.Books` rejected an asset event after max retries | Resolve mapping/period issue in Outbox Recovery and replay. |

---

## 14. Test & Verification Matrix

| Test Layer | Suite / File Focus | Key Assertions |
| :--- | :--- | :--- |
| **Unit — Depreciation & Disposal** | `apps/assets/service.js` | Exact SL/DV integer-cent math, salvage floor clamping, explicit proceeds validation, gain/loss calculation. |
| **Integration — Outbox & Books** | `apps/assets/app.js` | Atomic capitalisation/depreciation/disposal + outbox enqueue, idempotent period runs, `1500`/`1550` tie-out. |
| **Architecture & SoD** | `test/architecture/module-registry/*`, `permission-graph.js` | `entry.assets` control account ownership and `SOD-HIGH-03` / `SOD-CRIT-02` enforcement. |

---

## 14A. Assets-to-Books Production Contract and Reconciliation (#1180)

- **Source inventory:** Mounted Assets routes are `POST /api/v1/assets` (capitalisation), `/assets/:id/depreciate`, `/assets/:id/impair` and `/assets/:id/dispose`; all persist durable `asset_events_outbox` rows (`ASSET_CAPITALIZED`, `ASSET_DEPRECIATION_POSTED`, `ASSET_IMPAIRED`, `ASSET_DISPOSED`), dispatch through shared outbox with producer authority/evidence, and are independently validated by Books. Existing repo tests cover asset register/depreciation, disposal outbox, Payables acquisition capitalisation and Books receiver postings; no direct Assets ledger bypass was found for these lifecycle routes.
- **Posting/identity semantics:** Assets owns fixed-asset identity, cost/residual/useful-life/method, accumulated depreciation/impairment and disposal facts; Books owns independent schema/scope validation and journal derivation. Depreciation is idempotent per `(asset, periodDate)`; impairment is idempotent per `(asset, periodDate)`; disposal uses cost/accumulated depreciation/net book value/proceeds/disposal costs. Books resolves the Assets-owned `FIXED_ASSETS_NBV` control account where present so capitalization, depreciation, impairment and disposal net to one reconciled NBV control; disposal can no longer omit accumulated impairment.
- **Control-balance reconciliation:** `GET /assets/api/v1/reconciliation/control-balances` requires an explicit authorized `ledgerId` and one unambiguous `bookId` or `entityId` scope, filters both `fixed_assets` NBV/count and pending-outbox effects by `book_id` and `ledger_id`, and returns `FIXED_ASSETS_NBV` subledger NBV plus `pendingOutboxNetCents`. Missing, conflicting or unauthorized ledger scope fails closed. `test/integration/modules/assets/assets-reconciliation-book-scope.test.js` proves two-book isolation with different costs/depreciation and as-of filtering. `test/integration/cross-module/assets-books-lifecycle-boundary.test.js` proves mounted Assets HTTP lifecycle → shared outbox → Books receiver journals/acknowledgements, idempotent replay, pending timing difference with zero unexplained variance, exact Books tie-out and wrong-producer rejection. As-of reconciliation uses the asset's current accumulated depreciation for assets acquired by that date; it does not reconstruct historical accumulated depreciation before later runs, so Books tie-out must use the current period or a date after the latest posted run.
- **Event schemas/status:** `ASSET_CAPITALIZED`, `ASSET_DEPRECIATION_POSTED`, `ASSET_DISPOSED`, `ASSET_IMPAIRED` and `PROJECT_ASSET_CAPITALIZED` are IMPLEMENTED immutable Books registrations. `PROJECT_ASSET_CAPITALIZED` is produced by Projects CIP commissioning; sourced project assets emit no duplicate `ASSET_CAPITALIZED` event. `docs/specs/cross-module-interaction-catalogue.md`, `entry-books.md`, posting-rules register and contract conformance carry the same statuses.
- **Action-level route authority (#1038 AC-08.2):** `apps/assets/route-authority.js` requires `assets:asset:read` for read/reconciliation routes, `assets:asset:create` for asset registration/acquisition/config mutations, and `assets:asset:approve` for depreciation, impairment, disposal, capital-purchase capitalise/reject and event reversal. `apps/assets/app.js` applies this policy when `requireCapabilityNode` is provided. `test/integration/modules/assets/assets-route-authority-http.test.js` proves allowed and denied HTTP outcomes; outbox dispatch retains the separate `assets:outbox:release` authority from #1108.

## 14B. Requirement-to-implementation traceability matrix (#1038 AC-01.1)

| Requirement area | Implementation source | Primary tests / evidence | Disposition (2027-01-02) |
| :--- | :--- | :--- | :--- |
| Direct acquisition, validation, asset class/method and ASSET_CAPITALIZED posting | `apps/assets/service.js`, `apps/assets/app.js`, `apps/assets/db.js` | `test/integration/modules/assets/assets-register-depreciation.test.js`; `test/integration/cross-module/assets-books-lifecycle-boundary.test.js` | VERIFIED |
| Payables-to-Assets capital-purchase receiver, source links and capitalisation modes | `apps/assets/service.js`, `apps/assets/app.js`, Books `ASSET_CAPITALIZED` handlers | `test/integration/cross-module/payables-assets-capital-purchase.test.js` | VERIFIED |
| CIP commissioning | `apps/assets/service.js::capitalizeProjectCipAsset`; `apps/projects/service.js` commissioning and Projects outbox transfer | `test/integration/cross-module/projects-assets-cip-commissioning.test.js`; `layer4-projects-investments-assets-integration.test.js` | VERIFIED — approved CIP commissioning, sourced asset idempotency, failure/recovery and Books WIP-to-fixed-asset reconciliation (#1114) |
| Depreciation configuration, SL/DV math, salvage floor, rounding and idempotent period runs | `apps/assets/service.js`, `asset_depreciation_runs` | `assets-register-depreciation.test.js`; `test/integration/cross-module/wave3-assets-stock-lifecycle.test.js` | VERIFIED |
| Disposal/derecognition, explicit proceeds, disposal costs, gain/loss and reversal atomicity | `apps/assets/service.js`, `apps/assets/app.js`, Books `ASSET_DISPOSED` handler | `test/integration/modules/assets/asset-disposal-outbox.test.js`; `wave3-assets-stock-lifecycle.test.js`; `assets-books-lifecycle-boundary.test.js` | VERIFIED |
| Impairment and revaluation boundaries | `apps/assets/service.js`, `apps/assets/app.js`, Books `ASSET_IMPAIRED` handler | `assets-books-lifecycle-boundary.test.js`; Section 15 non-goals | Impairment VERIFIED; revaluation DEFERRED as future extension |
| Books event schemas, authenticated Books posting and outbox dispatch authority | `apps/assets/route-authority.js`, Books event schemas, `#1108` authority tests | `test/contracts/events/payroll-projects-investments-assets-operational-ledger-event-schema-artifacts.test.js`; `test/integration/modules/assets/assets-outbox-dispatch-authority.test.js` | VERIFIED |
| Books control-account reconciliation and book/ledger scope | `GET /assets/api/v1/reconciliation/control-balances`, `src/models/ledger/subledger-balance-client.js` | `assets-books-lifecycle-boundary.test.js`; `assets-reconciliation-book-scope.test.js` | VERIFIED — explicit ledger and book scope, two-book isolation, missing/ambiguous rejection and posted/pending/reversal tie-out |
| Workbench and action-level route authority | `apps/assets/public/*`, `apps/assets/route-authority.js` | `test/contracts/security/module-route-authority-coverage.test.js`; `assets-outbox-dispatch-authority.test.js`; `assets-route-authority-http.test.js` | VERIFIED — create/read/approve capability separation, depreciation/impairment/disposal/reversal require approve and positive/negative HTTP paths pass |

## 14C. Leasing ROU sourced-asset contract (#1113 AC-02.1)

- **Command:** `syncRouAsset` accepts `eventType` (`lease.activated`, `lease.modified`, `lease.terminated`), `sourceSystem: 'entry.lease'`, `sourceRecordId: 'lease_contract:<contractId>'`, `sourceEventId`, `sourceVersion`, `bookId`, `ledgerId`, stable `assetCode: 'ROU-<contractId>'`, name/class, effective date, ROU carrying amount and useful life.
- **Asset fields:** sourced assets persist `source_system`, `source_record_id`, `source_version`, `source_event_id` and `depreciation_basis_cents`; `(source_system, source_record_id)` is unique. Activation creates one ACTIVE `ROU_ASSET`; modification updates carrying value (`cost_cents = newRou + accumulated depreciation + accumulated impairment`), `depreciation_basis_cents`, remaining useful life and source version; termination marks the same asset DISPOSED on the effective date.
- **Idempotency/conflicts:** equal version replays the existing asset; lower version returns `409 ASSET_SOURCE_VERSION_STALE`; book/ledger mismatch returns `409 ASSET_SOURCE_SCOPE_MISMATCH`; modification/termination without an existing sourced asset returns `404 ASSET_SOURCE_ASSET_MISSING`.
- **Books separation:** `syncRouAsset` never inserts `asset_events_outbox` rows. Leasing's Books outbox remains the accounting publisher; Assets register sync must not create duplicate recognition or depreciation.
- **Authority/ownership:** Leasing owns the lease schedule and initiates approved lifecycle facts; Assets owns the fixed-asset record and source identity; Books owns journals and GL control.
- **Implementation evidence (#1113 AC-03.1):** `apps/assets/db.js` stores `source_system`, `source_record_id`, `source_version`, `source_event_id`, `depreciation_basis_cents` with a unique source identity index; `apps/assets/service.js::syncRouAsset` implements activation, modification, termination, version replay/staleness, scope mismatch and missing-asset failures without `asset_events_outbox` emission; `apps/assets/app.js` exposes a per-request tenant service resolver used by the mounted Leasing dispatch route. Reconciliation tests verify one sourced asset retains lease source identity, ROU carrying amount, in-service date, useful life, source version and termination state with no Assets outbox rows.

## 14D. Projects CIP sourced-asset contract (#1114 AC-02.1)

- **Command:** `capitalizeProjectCipAsset({ sourceRecordId: 'project_cip:<projectId>', sourceVersion, sourceEventId, bookId, ledgerId, assetCode, name, assetClass, acquisitionDate, costCents, residualValueCents, usefulLifeMonths, sourceProjectId })`.
- **Asset provenance:** Assets persists `source_system='entry.projects'`, `source_record_id`, `source_version`, `source_event_id`, `source_project_id`, `depreciation_basis_cents=costCents`, and unique `(source_system, source_record_id)` identity.
- **Idempotency/conflicts:** equal source version replays the same asset. A lower version returns `409 ASSET_SOURCE_VERSION_STALE`. A higher version for the same project source returns a conflict. Book/ledger mismatch returns `409 ASSET_SOURCE_SCOPE_MISMATCH`. A conflicting asset code returns `409 ASSET_CODE_CONFLICT`.
- **No duplicate accounting:** this operation never inserts `asset_events_outbox`. Projects owns the single `PROJECT_ASSET_CAPITALIZED` transfer to Books (`Dr PPE / Cr Projects CIP/WIP`). Assets owns only the fixed-asset register record.
- **Ownership:** Projects owns CIP eligibility, source-cost snapshot, commissioning approval and the transfer event. Assets owns fixed-asset identity and register. Books owns journal derivation and GL control.

## 15. Non-Goals, Boundaries & Future Extension Points

- **Non-Goals:** `Entry.Assets` does not track leased Right-of-Use assets (owned by `Entry.Lease`), does not manage preventative maintenance work orders, and does not track marketable securities (owned by `Entry.Investments`).
- **Extension Points:** Revaluation surplus/impairment testing under AASB 116/136, multi-book parallel tax vs. accounting depreciation schedules, and QR/RFID physical asset audit scanning.

---


## 16. Document History

| Version | Date | Summary of Changes | Reference |
| :--- | :--- | :--- | :--- |
| `0.1` | `2026-12-14` | Initial canonical Level 4 module specification for Entry.Assets. | `59643c78` |
| `0.2` | `2026-12-20` | Audited fixed-asset capitalisation, depreciation, and disposal posting rules. | `#227`, `6917cc96` |
| `1.0` | `2026-12-22` | Upgraded to the Entry.ERP Module Specification Standard (16-section target contract, 6-diagram UML suite, metadata table, and Document History). | `2186e19c`, `318babf7` |
| `1.1` | `2026-12-22` | Embedded Daintree v2 SVG wireframe in Section 12 and enriched Section 2.4 with design decisions from completed/active `devdocs/plans/` blueprints. | `main` |
| `1.2` | `2026-12-31` | Added authenticated Payables capital-purchase receiver (`POST /assets/api/v1/capital-purchase-requests` with `X-Entry-Module-Auth` HMAC verification), Assets-owned `asset_acquisition_requests` & `asset_source_links`, `SINGLE_ASSET`/`SPLIT_ASSETS`/`APPEND_TO_ASSET` capitalisation, rejection/reversal handling, and durable source linkage into downstream `ASSET_CAPITALIZED` Books outbox events. | `#1183` |
| `1.3` | `2027-01-01` | Published immutable Books v1 event schema registrations for direct and Payables-originated asset capitalisation, depreciation and disposal. | `#1278` |
| `1.4` | `2027-01-01` | Reconciled Assets↔Books contract: added ASSET_IMPAIRED producer/receiver schema/handler, ledger/entity-scoped FIXED_ASSETS_NBV control-balance calculation with pending outbox net, Assets-owned control-account journal treatment, and mounted lifecycle/reconciliation evidence. | `#1180` |
