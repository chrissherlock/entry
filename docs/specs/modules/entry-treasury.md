# Module Specification: `Entry.Treasury` (`entry.treasury`)

| Metadata | Details |
| :--- | :--- |
| **Document Level** | Level 4 (Canonical Module Specification) |
| **Spec Standard** | [Module Specification Standard](../module-specification-standard.md) |
| **Canonical Module Key** | `entry.treasury` (aliases: `treasury`) |
| **Layer / Category** | Layer 2 — Banking, Cash Management & Reconciliation Subledger |
| **Codebase Paths** | Backend `apps/treasury/` (`app.js`, `db.js`, `service.js`) · v2 UI `apps/shell/public/v2/workbenches/treasury-workbench.js` · Legacy UI `apps/treasury/public/` |
| **Database File** | `data/apps/treasury/<slug>.db` |
| **Governing ADRs** | [ADR-0006](../../adr/0006-control-account-enforcement-and-subledger-tie-out.md), [ADR-0008](../../adr/0008-cross-module-domain-ownership-matrix.md), [ADR-0010](../../adr/0010-transactional-outbox-and-event-delivery-lifecycle.md), [ADR-0012](../../adr/0012-per-module-rbac-and-cross-module-sod-conflict-matrix.md), [ADR-0016](../../adr/0016-receivables-cash-settlement-across-treasury-and-books.md), [ADR-0017](../../adr/0017-shared-csv-parsing.md), [ADR-0018](../../adr/0018-shared-outbox-delivery-infrastructure.md) |
| **Provenance Sources** | GitHub Issues/PRs `#196`, `#496` · Commits `b3d8e13e`, `579a7c50`, `cae0b70f` · Related Docs: [`docs/operations/treasury-bank-statement-import.md`](../../operations/treasury-bank-statement-import.md), [`docs/specs/accounting-posting-rules-register.md`](../accounting-posting-rules-register.md) |
| **Last Source Audit** | `2026-12-22` against `main` |

---

## 1. Domain Primer, Module Overview, Scope & Where It Fits in Entry.ERP

### 1.1 Module Overview & Role in Entry.ERP
**`Entry.Treasury`** is the **Bank & Cash Management** module in Layer 2 of Entry.ERP (labelled **Bank & Cash** in Personal mode, **Entry.Treasury** in Business mode). It is the single source of truth for physical bank accounts, immutable bank statement imports, bank reconciliation, three-tier cash balances (**Ledger**, **Cleared**, **Float**), daily value-dated offset balances (feeding `Entry.Loan`), **Virtual Sinking-Fund Buckets** (ring-fencing cash for tax, holidays, or emergencies without opening extra bank accounts), dual-controlled outbound payments, and cash flow forecasting.

### 1.2 Plain-English Domain Glossary
- **Three-Tier Cash Balance:**
  - *Ledger Balance:* What your accounting books say you have (including unpresented cheques/transfers).
  - *Cleared Balance:* What the bank confirms has actually settled.
  - *Float:* The difference between Ledger and Cleared (money in transit).
- **Bank Statement Reconciliation:** Matching every imported bank statement line (immutable evidence) against a recorded cash transaction or AR receipt settlement so no bank fee, interest credit, or fraud goes unnoticed.
- **Virtual Sinking-Fund Bucket:** A logical envelope inside a physical bank account (e.g., *"GST Reserve: $12,000"*, *"Car Rego: $900"*). The sum of virtual buckets can never exceed the physical bank balance (`OVER_ALLOCATION` blocked).
- **Offset Daily Balance Feed:** A day-by-day cleared balance table (`treasury_daily_balances`) used by `Entry.Loan` to verify daily mortgage offset interest savings to the exact cent.

### 1.3 Module Scope, Ownership & Boundaries (`ADR-0008`, `ADR-0016`)
- **In Scope:** Bank institutions, physical bank/offset/credit-card accounts, CSV/QIF/MT940 bank statement imports (immutable statement evidence + append-only match/unmatch/exclude decisions), bank reconciliation sessions, virtual sinking-fund buckets, outbound payment initiation & 4-eyes approval, bank-side AR receipt settlement (`TREASURY_AR_RECEIPT_SETTLED`), bank-evidenced supplier-payment settlement & return (`TREASURY_AP_PAYMENT_SETTLED`, `TREASURY_AP_PAYMENT_RETURNED`, `ADR-0027`), daily value-dated balances, and 13-week cash flow forecasting.
- **Out of Scope:** Authoritative General Ledger (`Entry.Books`), customer invoice balances (`Entry.Receivables`), supplier 3-way match (`Entry.Payables`), loan amortisation calculations (`Entry.Loan`).

### 1.4 Component / System Context Diagram (UML Component)

```mermaid
flowchart LR
    Bank["Bank Statements\n(CSV / QIF / MT940 / Feeds)"] --> Tr["Entry.Treasury\n(apps/treasury/)"]
    Tr --> TrDB[("treasury/<slug>.db\n(Accounts, Statements, Matches,\nBuckets, Payments, Outbox)")]
    Tr -->|"Signed HMAC Outbox\n(Bank Fees, Interest, Transfers,\nAR Receipt Settlement)"| Books["Entry.Books\n(Cash at Bank Control)"]
    Tr -->|"Daily Value-Dated\nCleared Balances"| Loan["Entry.Loan\n(Daily Offset Interest Audit)"]
    AP["Entry.Payables\n(Approved Payment Batches)"] -->|"Signed HMAC hand-off\nPOST /payables-handoffs (#1111)"| Tr
```

---

## 2. Historical Decisions, Account Decisions & Module Domain Decisions
- **Immutable Statement Evidence (`#196`, `b3d8e13e`):** Imported bank statement lines (`treasury_statement_lines`) are immutable; matching, unmatching, and excluding append decisions in `treasury_statement_matches` without rewriting bank evidence.
- **AR Receipt Bank Settlement Separation (`ADR-0016`):** `Entry.Treasury` owns `TREASURY_AR_RECEIPT_SETTLED` (fixed Books-owned contract: `Dr Bank / Cr AR Cash Clearing`) — never overridable by a generic posting rule, preventing double-counting of customer revenue.
- **Supplier Payment Settlement and Return Contract (`ADR-0027`, `#589`–`#594`, `#1111`):** Treasury owns `TREASURY_AP_PAYMENT_SETTLED` only after an authenticated Payables handoff (`#588`), canonical payment/statement linkage (`#590`), exact outgoing bank-statement match, and independent match approval. The mounted signed receiver route `POST /treasury/api/v1/payables-handoffs` validates Payables producer identity, idempotency binding, payload digest, entity and ledger scope, currency and one active `OPERATING_TRANSACTION` source account for the entity and currency. It reuses `acceptPayablesHandoff()`. The route requires a valid forwarded principal session but does not require foreign Treasury app permission for the initiating Payables operator. The Treasury service-level settlement/return methods call an injected `booksEventPoster` directly; they do not enqueue those events into `treasury_events_outbox`, and they are not mounted production routes. Books posts the fixed `Dr AP / Cr Treasury Bank` journal. A later full return is a separate `TREASURY_AP_PAYMENT_RETURNED` event, emitted only after a positive return credit is matched and independently approved; Books posts the linked compensation `Dr Treasury Bank / Cr AP` using the original governed accounts. The Treasury→Payables operational status callback is separately tracked by [#1042](https://github.com/chrissherlock/entry/issues/1042). Partial, net-of-fee, FX or ambiguous returns are held. Payment approval or an operator execution declaration alone is not settlement.
- **Shared CSV Parser (`ADR-0017`):** Uses the platform RFC-4180 tokenizer with deterministic overlap fingerprinting to prevent duplicate statement imports.
- **Account Confidentiality:** Bank GL accounts may be tagged `access_tier = 'banking'` in `Entry.Books`.

### 2.4 Design Decisions Grounded in Completed & Active Devdocs Plans
- **Unified Treasury Architecture** ([2026-12-10-treasury_unified_implementation_architecture_plan.md](../../../devdocs/plans/completed/2026-12-10-treasury_unified_implementation_architecture_plan.md)): Establishes the **Three-Tier Balance Model & Value Dating** (Ledger Balance vs. Cleared Statement Balance vs. Available/Virtual-Bucket Balance) so `Entry.Loan` offset calculations consume exact end-of-day cleared balances while Personal and Business users share core reconciliation tools.

---

## 3. Jurisdictional & Legal Compliance Rules
- **Australia (`AU`):** BSB + Account Number validation, NPP/Osko & ABA Direct Entry settlement rails, 100% offset account daily balance rules, ATO record retention for bank statements.
- **International (`NZ`, `UK`, `US`, `EU`):** IBAN/SWIFT/Sort-Code/Routing-Number institutional metadata, ISO-4217 account currency, and MT940/CAMT.053 bank statement formats.

### 3.1 Bank-evidenced provider remittance boundary (#556, #585)
Payment approval is a segregation-of-duties decision, not proof of payment. The mounted lifecycle is `POST /api/v1/payments` → `initiatePayment()`, `POST /api/v1/payments/:id/approve` → `approvePayment()`, and `POST /api/v1/payments/:id/release` → `releasePayment()`. Bank evidence is imported and matched through the statement APIs; `POST /api/v1/payments/:id/settle-bank-evidence` calls `settleProviderRemittance()`, which requires a cleared `PAYMENT` transaction with persisted Books event and journal IDs before creating `treasury_remittance_outbox` rows (`PROVIDER_REMITTANCE_ACKNOWLEDGED` / `PROVIDER_REMITTANCE_REVERSED`) for the Leasing operational inbox. **Current-state gap:** neither supported transaction-creation path produces a Books event for `PAYMENT`. Statement import auto-matches an existing transaction without calling `enqueueStatementBackedEvent()`; manual match and `POST /api/v1/statements/lines/:id/create-transaction` both call that helper, whose event map contains only FEE → `TREASURY_BANK_FEE_POSTED` and INTEREST_CREDIT → `TREASURY_INTEREST_EARNED`, returning `null` for PAYMENT. The mounted `POST /api/v1/outbox/dispatch` can deliver existing Treasury Books events, and its `onPosted` callback persists Books IDs, but no PAYMENT event enters that outbox through these paths. Consequently settlement correctly fails with `PAYMENT_BOOKS_EVIDENCE_PENDING` unless those IDs already exist. Both `test/integration/modules/treasury/statement-import-reconciliation.test.js` and `test/integration/modules/leasing/employee-vehicle-payroll-events.test.js` directly update `treasury_transactions` with synthetic Books IDs after proving/assuming the guard; they verify the downstream remittance/Leasing hand-off only, not a Treasury PAYMENT-to-Books posting. The complete payment-to-Books-to-Leasing path therefore remains PARTIAL; do not treat these tests as end-to-end accounting proof.

Current-state route sequence:

```mermaid
sequenceDiagram
    actor Operator
    participant API as Treasury API
    participant DB as Treasury DB
    participant Out as treasury_events_outbox
    participant Books as Books ledger-event receiver
    participant Remit as treasury_remittance_outbox
    participant Lease as Leasing inbox

    Operator->>API: POST /payments
    API->>DB: initiatePayment()
    Operator->>API: POST /payments/:id/approve
    API->>DB: approvePayment()
    Operator->>API: POST /payments/:id/release
    API->>DB: releasePayment()
    Operator->>API: Import/match bank statement PAYMENT evidence
    API->>DB: Persist statement line and matched PAYMENT transaction
    Note over API,Out: import auto-match emits no event; manual match/create calls helper, but PAYMENT maps to null
    Note over Out,Books: No PAYMENT event exists to dispatch; FEE and INTEREST_CREDIT are the only statement-backed event types
    Operator->>API: POST /payments/:id/settle-bank-evidence
    API->>DB: settleProviderRemittance() checks Books event and journal IDs
    DB-->>API: IDs absent
    API-->>Operator: 409 PAYMENT_BOOKS_EVIDENCE_PENDING
    Note over Remit,Lease: Downstream hand-off is reachable only after a Books acknowledgement exists; fixtures bypass the missing producer by seeding IDs
```

---

## 4. Inputs, Outputs, Business Logic & State Machines

### 4.1 Statement Import & Reconciliation Workflow (UML Activity)

```mermaid
flowchart TD
    Start(["Import Bank Statement\n(CSV / QIF / MT940)"]) --> Parse["Shared Tokenizer &\nLine Fingerprinting"]
    Parse --> Dedup{"Line Fingerprint\nAlready Imported?"}
    Dedup -- "Yes" --> Skip["Skip Duplicate Line\n(Idempotent Import)"]
    Dedup -- "No" --> Store["Persist Immutable\ntreasury_statement_lines"]
    Store --> Action{"Reconciler Action"}
    Action -- "Match Existing Tx" --> Match["Append treasury_statement_matches"]
    Action -- "Settle AR Receipt" --> ARSettle["Emit TREASURY_AR_RECEIPT_SETTLED"]
    Action -- "Create Bank Fee / Interest" --> CreateTx["Create Tx + Emit Outbox Event"]
    Action -- "Exclude" --> Excl["Mark Excluded with Reason"]
    Match --> Complete["Complete Reconciliation\n(Cleared Balance Verified)"]
```

### 4.2 Outbound Payment State Machine (UML State Machine)

```mermaid
stateDiagram-v2
    [*] --> PendingApproval : Payment initiated
    PendingApproval --> Approved : Independent approver signs off
    PendingApproval --> Rejected : Approver rejects
    Approved --> Settled : Outgoing payment matched to imported statement line, independently approved, and acknowledged by Books
    Settled --> Reconciled : Included in completed Treasury reconciliation
    Settled --> Returned : Full bank return matched, independently approved, and compensated by Books
    Reconciled --> Returned : Later full bank return matched, independently approved, and compensated by Books
    Rejected --> [*]
    Returned --> [*]
    Reconciled --> [*]
```

### 4.3 Virtual Bucket & Precision Rules
- All balances and allocations stored in integer cents.
- `SUM(virtual_buckets.allocated_cents) <= physical_account.cleared_balance_cents` enforced atomically; over-allocation fails with `400`.

---

## 5. Accounting Processes & Posting Rules

| Event Type | Debit Account Role | Credit Account Role | Notes |
| :--- | :--- | :--- | :--- |
| `TREASURY_OPENING_RECORDED` | Cash / Bank Asset | Opening Balance Equity | Cutover bank balance calibration |
| `TREASURY_BANK_FEE_POSTED` | Bank & Finance Fees Expense | Cash / Bank Asset | Statement-backed bank fee |
| `TREASURY_INTEREST_EARNED` | Cash / Bank Asset | Interest Income | Statement-backed interest credit |
| `TREASURY_TRANSFER_SETTLED` | Destination Bank / Deposit Asset | Source Bank Asset | Inter-account transfer |
| `TREASURY_AR_RECEIPT_SETTLED` | Cash / Bank Asset | AR Cash Clearing Asset (`entry.books.ar`) | Fixed Books contract (`ADR-0016`) |

---

## 6. Database Schema & Persistence Architecture (`apps/treasury/db.js`)

```mermaid
erDiagram
    treasury_institutions ||--o{ treasury_accounts : "hosts"
    treasury_accounts ||--o{ treasury_transactions : "records"
    treasury_accounts ||--o{ treasury_daily_balances : "snapshots"
    treasury_accounts ||--o{ treasury_virtual_buckets : "allocates"
    treasury_accounts ||--o{ treasury_payments : "disburses"
    treasury_accounts ||--o{ treasury_statement_imports : "imports"
    treasury_statement_imports ||--|{ treasury_statement_lines : "contains"
    treasury_statement_lines ||--o{ treasury_statement_matches : "reconciled_by"
    treasury_accounts ||--o{ treasury_reconciliations : "reconciled_in"
```

- **Tables (`data/apps/treasury/<slug>.db`):** `treasury_institutions`, `treasury_accounts`, `treasury_transactions`, `treasury_daily_balances`, `treasury_virtual_buckets`, `treasury_payments`, `treasury_statement_imports`, `treasury_statement_lines`, `treasury_statement_matches`, `treasury_reconciliations`, `treasury_reconciliation_items`, `treasury_events_outbox`.

---

## 7. Outbox, Inter-Module Flows & Event Contracts

```mermaid
sequenceDiagram
    participant Tr as Entry.Treasury
    participant Out as treasury_events_outbox
    participant Books as Entry.Books Inbox
    participant Loan as Entry.Loan

    Tr->>Out: Statement-backed FEE / INTEREST_CREDIT transaction + outbox row
    Out->>Books: Shared dispatcher POST /api/v1/ledger-events (HMAC)
    Books-->>Out: 201 { eventId, journalEntryId }
    Loan->>Tr: GET /treasury/api/v1/accounts/:id/daily-balances
    Tr-->>Loan: Value-dated cleared offset balances
```

---

## 8. Permissions, Permission Sets & Capability Graph

- **Capabilities (`treasury:*`):** `account:lookup/read`, `transfer:lookup/read/create/release`, `statement:lookup/read/manage`, `outbox:lookup/read/release`, `remittance:lookup/read/release`.
- **Dispatch authority (#1107):** `treasury:outbox:releaser` releases Treasury Books events. `treasury:remittance:releaser` releases Treasury provider-remittance delivery and replay. These backend-only subroles are separate from `treasury:transfer:release` and from each other.
- **Named Domain Roles:** `cash_handler` (Receipts & Disbursements), `bank_reconciler` (Statement Reconciliation Only).

```mermaid
flowchart LR
    subgraph Actors["Actors"]
        Cash["Cash Handler\n(cash_handler)"]
        Rec["Bank Reconciler\n(bank_reconciler)"]
        Rel["Treasury Releaser\n(Approver)"]
        Aud["Auditor\n(Viewer)"]
    end
    subgraph Ops["Entry.Treasury Workflows"]
        T1["Initiate Transfers & Payments"]
        T2["Approve & Release Payments"]
        T3["Import & Reconcile Bank Statements"]
        T4["Manage Virtual Buckets & Forecast"]
    end
    Cash --> T1
    Cash --> T4
    Rel --> T2
    Rec --> T3
    Aud --> T4
    Cash -. "BLOCKED (SOD-HIGH-04)" .-> T3
```

---

## 9. Segregation of Controls, Roles & Duties (SoD) — And How It Drives UI/UX
- `SOD-HIGH-04`: `treasury:statement:manage` conflicts with `treasury:transfer:create`, `payables:bill:create`, and `receivables:receipt:create` (prevents cash lapping / hiding unauthorised transfers during reconciliation).
- `SOD-HIGH-01` / `SOD-HIGH-02`: Payables Creator and Payroll Processor cannot hold Treasury Cash/Reconciliation authority.
- **UI Impact:** Bank Reconciler sees the Statement Reconciliation tab and match/exclude controls, while transfer/payment initiation CTAs are hidden.

---

## 10. REST API Surface & Functional Mapping (`/treasury/api/v1/*`)
- **Accounts & Balances:** `GET/POST /accounts`, `POST /transactions`, `GET /accounts/:id/daily-balances`.
- **Statements & Reconciliation:** `POST /statements/import-csv`, `GET /statements/imports`, `GET /statements/imports/:id/lines`, `POST /statements/lines/:id/match|unmatch|exclude|create-transaction|settle-ar-receipt`, `GET /reconciliations`, `GET /reconciliations/:id`, `POST /reconciliations/:id/complete`.
- **Buckets, Payments & Forecast:** `POST /buckets`, `POST /payments`, `POST /payments/:id/approve`, `POST /forecast`.
- **Outbox & Tie-Out:** `GET /outbox`, `POST /outbox/dispatch`, `GET /remittance-outbox`, `POST /remittance-outbox/dispatch`, `POST /remittance-outbox/:id/replay`, `GET /reconciliation/control-balances`.
  - `POST /outbox/dispatch` requires `treasury:outbox:releaser`, an authorized entity/ledger context and a server-derived Treasury module GUID. Caller-supplied `X-Module-Guid` or body `moduleGuid` values fail closed with `403 PRODUCER_MODULE_GUID_SPOOFING_REJECTED`. The route rejects untrusted Books URLs with `400 UNTRUSTED_SERVICE_URL`.
  - `POST /remittance-outbox/dispatch` and `POST /remittance-outbox/:id/replay` require `treasury:remittance:releaser` and the authorized event context. The dispatch route resolves the trusted Leasing origin from `ENTRY_LEASING_BASE_URL`, server configuration or self-origin. Caller-supplied untrusted `leasingBaseUrl` values fail with `400 UNTRUSTED_SERVICE_URL`.
  - Remittance delivery signs `entry.treasury` with the server-derived module GUID, the purpose-specific employee-vehicle signature key and the stable idempotency key. The `X-Module-Guid` header binds the same GUID. The Leasing receiver verifies the signature, module GUID registration, entity/ledger headers and envelope.
- **Payables Hand-off Receiver (#1111):** `POST /payables-handoffs` accepts only signed `entry.books.ap` delivery envelopes. The receiver validates `X-Entry-Module-Key`, `X-Module-Guid`, `X-Idempotency-Key` and `X-Entry-Module-Auth`. It validates payload digest, entity/ledger scope, currency and unique active operating source account. Duplicate delivery returns the original `treasuryPaymentId`. Conflicting payload returns `409 PAYABLES_HANDOFF_CONFLICT`. Missing or ambiguous source accounts return `422 PAYABLES_SOURCE_ACCOUNT_NOT_FOUND` or `409 PAYABLES_SOURCE_ACCOUNT_AMBIGUOUS`.

---

## 11. Common Platform Functionality & Shared Infrastructure
Shared RFC-4180 CSV parser (`ADR-0017`), shared outbox dispatcher (`ADR-0018`), integer-cent money formatting, correlated request tracing (`ADR-0014`), and v2.0 Daintree tokens.

---

## 12. UI/UX Architecture, Wireframes & Role-to-UI Mapping (`/v2/#treasury`)

![Entry.Treasury v2.0 Daintree Workbench Wireframe](wireframes/entry-treasury/workbench.svg)

> **Wireframe Callouts:** **①** Role-gated primary CTAs (open full-page inline forms, never cramped modals) · **②** Concise 3-KPI headline strip · **③** Governance & Segregation of Duties control banner.

```text
┌────────────────────────────────────────────────────────────────────────────────────────┐
│ Entry.Treasury  [v2.0 Daintree]         [+ Transfer] [+ Import Statement] [+ New Bucket]│
│ Bank accounts, virtual sinking-fund buckets, statement reconciliation & cash forecast  │
├────────────────────────────────────────────────────────────────────────────────────────┤
│ ┌──────────────────────┐ ┌──────────────────────┐ ┌──────────────────────┐             │
│ │ PHYSICAL BANK CASH   │ │ VIRTUAL ALLOCATIONS  │ │ UNALLOCATED CASH     │             │
│ │ $48,200.00           │ │ $14,500.00           │ │ $33,700.00           │             │
│ └──────────────────────┘ └──────────────────────┘ └──────────────────────┘             │
├────────────────────────────────────────────────────────────────────────────────────────┤
│ Bank Accounts & Buckets   Statement Reconciliation   Payments & Approvals   Forecast   │
│ ───────────────────────                                                                │
│ ACCOUNT              LEDGER        CLEARED       FLOAT         BUCKETS                 │
│ Business Operating   $48,200.00    $47,950.00    $250.00       2 Buckets ($14,500.00)  │
└────────────────────────────────────────────────────────────────────────────────────────┘
```

- **Personal vs. Business:** Labelled **Bank & Cash** in Personal mode (highlighting Savings Buckets & Offset Balances), **Entry.Treasury** in Business mode (highlighting Dual-Control Payments, AR Receipt Settlement, and Cash Forecast).

---

## 13. Failure Modes, Error Catalogue & Operational Diagnostics
- `400 OVER_ALLOCATION`: Virtual bucket allocation exceeds physical account balance.
- `403 SOD_VIOLATION`: Initiator attempted to self-approve an outbound payment.
- `409 DUPLICATE_STATEMENT_LINE`: Statement fingerprint already imported.
- `423 PERIOD_LOCKED`: Books rejected statement event in a closed period.

---

## 14. Test & Verification Matrix
- `test/integration/modules/treasury/*.test.js` (three-tier balances, virtual buckets, dual-control payments, immutable statement evidence, AR receipt settlement, outbox atomic claiming)
- `test/integration/cross-module/payables-treasury-production-handoff.test.js` (`#1111`: signed receiver validation, source-account resolution, retry idempotency and lifecycle boundary)
- `test/integration/cross-module/payables-treasury-books-settlement-return.test.js` (`#588`, `#597`: service-level hand-off, execution, settlement and return lifecycle)
- `test/unit/ui/ux-stage3-4-books-treasury-v2.test.js`

---

## 15. Non-Goals, Boundaries & Future Extension Points
- **Non-Goals:** General Ledger (`Entry.Books`), customer AR aging (`Entry.Receivables`), supplier 3-way matching (`Entry.Payables`).
- **Extension Points:** Open Banking / CDR live bank feed connectors via scoped Service Principals, automated bank categorization rules, multi-currency FX hedging accounts.

---

## 16. Document History

| Version | Date | Summary of Changes | Reference |
| :--- | :--- | :--- | :--- |
| `0.1` | `2026-12-14` | Initial canonical Level 4 module specification for Entry.Treasury. | `7f824254` |
| `0.2` | `2026-12-20` | Audited cross-module posting rules and bank reconciliation boundaries. | `#227`, `6917cc96` |
| `1.0` | `2026-12-22` | Upgraded to the Entry.ERP Module Specification Standard (16-section target contract, 6-diagram UML suite, metadata table, and Document History). | `2186e19c`, `318babf7` |
| `1.1` | `2026-12-22` | Embedded Daintree v2 SVG wireframe in Section 12 and enriched Section 2.4 with design decisions from completed/active `devdocs/plans/` blueprints. | `main` |
| `1.2` | `2026-12-28` | Integrated bank-evidenced provider remittance tables, outbox (`treasury_remittance_outbox`), and Leasing acknowledgement/reversal routes. | `#556`, `#585` |
| `1.3` | `2027-01-02` | Documented separate Books and remittance release subroles, server-derived module GUID and sender/receiver scope binding. | `#1107` |

### Books v1 event payload schema registrations (#1275)

The Books receiver's immutable v1 payload artifacts for Treasury are published in `src/models/shared/books-ledger-event-schemas/treasury-and-loans.js`. The five Treasury outbox producer contracts preserve the shared transaction shape and AR receipt statement linkage. The two AP settlement/return contracts are separate PARTIAL service-level direct Books callbacks; they are not Treasury outbox producers or mounted production routes. `TREASURY_DEPOSIT_PLACED` and `TREASURY_DEPOSIT_MATURED` are receiver-vocabulary declarations only: they have empty producer lists and no invented required fields. The aggregate registry is now wired to the production receiver, which selects only the ACTIVE exact event/version registration. The receiver-only deposit declarations remain distinct from verified Treasury producers.

| Event | Producer status | Payload boundary |
|---|---|---|
| `TREASURY_OPENING_RECORDED` | PARTIAL | `accountId`, `transactionId`, `amountCents`; optional debit/credit account IDs |
| `TREASURY_TRANSFER_SETTLED` | IMPLEMENTED | Same shared transaction payload; transfer direction is not an invented root field |
| `TREASURY_AR_RECEIPT_SETTLED` | PARTIAL | Existing AR event + matched statement and bank-account facts |
| `TREASURY_AP_PAYMENT_SETTLED` | PARTIAL | Nested Payables, Books invoice, Treasury execution/transaction and statement evidence |
| `TREASURY_AP_PAYMENT_RETURNED` | PARTIAL | Original settlement lineage plus independently matched return evidence |
| `TREASURY_BANK_FEE_POSTED` | IMPLEMENTED | Shared transaction payload |
| `TREASURY_INTEREST_EARNED` | IMPLEMENTED | Shared transaction payload |
| `TREASURY_DEPOSIT_PLACED`, `TREASURY_DEPOSIT_MATURED` | DECLARED_ONLY | No verified producer; receiver-observed open-object boundary only |
