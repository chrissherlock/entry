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
| **Provenance Sources** | GitHub Issues/PRs `#196`, `#496`, `#565`, `#566`, `#567` · Commits `b3d8e13e`, `579a7c50`, `cae0b70f` · Related Docs: [`docs/operations/treasury-bank-statement-import.md`](../../operations/treasury-bank-statement-import.md), [`docs/specs/accounting-posting-rules-register.md`](../accounting-posting-rules-register.md) |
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
- **Bank Statement Reconciliation:** Matching operator-imported statement evidence against recorded cash transactions and supported settlement workflows. An uploaded CSV is operator-supplied evidence, not a bank-authenticated feed; typed references and operator declarations are not proof of settlement.
- **Virtual Sinking-Fund Bucket:** A logical envelope inside a physical bank account (e.g., *"GST Reserve: $12,000"*, *"Car Rego: $900"*). The sum of virtual buckets can never exceed the physical bank balance (`OVER_ALLOCATION` blocked).
- **Offset Daily Balance Feed:** A day-by-day cleared balance table (`treasury_daily_balances`) used by `Entry.Loan` to verify daily mortgage offset interest savings to the exact cent.

### 1.3 Module Scope, Ownership & Boundaries (`ADR-0008`, `ADR-0016`)
- **In Scope:** Bank institutions and accounts, operator-imported bank statement evidence (initially CSV), append-only match/approval/exclusion decisions, bank reconciliation, virtual sinking-fund buckets, manually recorded external payment execution declarations, independently approved bank-evidence matching for AP settlement, AR receipt settlement (`TREASURY_AR_RECEIPT_SETTLED`), daily value-dated balances, and cash-flow forecasting. Initial AP settlement scope is one full-balance invoice item, one execution, one statement line, and functional currency. No bank transmission or bank connectivity is implied.
- **Out of Scope:** Authoritative General Ledger (`Entry.Books`), customer invoice balances (`Entry.Receivables`), supplier 3-way match (`Entry.Payables`), loan amortisation calculations (`Entry.Loan`).

### 1.4 Component / System Context Diagram (UML Component)

```mermaid
flowchart LR
    Bank["Bank Statements\n(CSV / QIF / MT940 / Feeds)"] --> Tr["Entry.Treasury\n(apps/treasury/)"]
    Tr --> TrDB[("treasury/<slug>.db\n(Accounts, Statements, Matches,\nBuckets, Payments, Outbox)")]
    Tr -->|"Signed accounting events\n(Bank Fees, Interest, Transfers,\nAR & AP Settlement)"| Books["Entry.Books\n(GL Posting & Journal Ack)"]
    Tr -->|"Signed operational settlement receipt\n(after Books acknowledgement)"| AP["Entry.Payables\n(Settlement Receipt Inbox)"]
    Tr -->|"Daily Value-Dated\nCleared Balances"| Loan["Entry.Loan\n(Daily Offset Interest Audit)"]
    AP["Entry.Payables\n(Approved Payment Batches)"] --> Tr
```

---

## 2. Historical Decisions, Account Decisions & Module Domain Decisions
- **Immutable Statement Evidence (`#196`, `b3d8e13e`):** Imported bank statement lines (`treasury_statement_lines`) are immutable; matching, unmatching, and excluding append decisions in `treasury_statement_matches` without rewriting bank evidence.
- **AR Receipt Bank Settlement Separation (`ADR-0016`):** `Entry.Treasury` owns `TREASURY_AR_RECEIPT_SETTLED` under a fixed Books contract.
- **AP Bank-Evidenced Settlement:** Treasury owns manual execution evidence, statement-line matching, and independent match approval. Only the approved match emits `TREASURY_AP_PAYMENT_SETTLED` to Books. The fixed Books contract is `Dr Accounts Payable Control / Cr Treasury Bank Asset`; Treasury marks the line settled only after Books acknowledges the journal. Treasury then sends a separate signed operational settlement receipt to Payables. The operational receipt is not a second accounting event.
- **Shared CSV Parser (`ADR-0017`):** Uses the platform RFC-4180 tokenizer with deterministic overlap fingerprinting to prevent duplicate statement imports.
- **Account Confidentiality:** Bank GL accounts may be tagged `access_tier = 'banking'` in `Entry.Books`.

---

## 3. Jurisdictional & Legal Compliance Rules
- **Australia (`AU`):** BSB + Account Number validation, NPP/Osko & ABA Direct Entry settlement rails, 100% offset account daily balance rules, ATO record retention for bank statements.
- **International (`NZ`, `UK`, `US`, `EU`):** IBAN/SWIFT/Sort-Code/Routing-Number institutional metadata, ISO-4217 account currency, and MT940/CAMT.053 bank statement formats.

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
    [*] --> PendingApproval : Treasury payment prepared
    PendingApproval --> Approved : Independent Treasury checker approves
    PendingApproval --> Rejected : Checker rejects
    Approved --> ExecutionDeclared : Operator records external transfer reference/date
    ExecutionDeclared --> MatchProposed : Imported statement line matched to exact payment
    MatchProposed --> MatchApproved : Independent reconciler approves match
    MatchApproved --> SettlementPending : Enqueue TREASURY_AP_PAYMENT_SETTLED
    SettlementPending --> Settled : Books acknowledges journal; statement line marked settled
    Settled --> PayablesNotified : Signed operational receipt delivered to Payables
    Rejected --> [*]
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
| `TREASURY_AP_PAYMENT_SETTLED` | Accounts Payable Control Liability (`entry.books.ap`) | Treasury Bank Asset control account | Fixed Books contract; emitted only after independent approval of exact imported statement evidence |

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
    participant AP as Entry.Payables

    Tr->>Out: Persist approved match + AP settlement outbox event atomically
    Out->>Books: Signed TREASURY_AP_PAYMENT_SETTLED + Idempotency-Key
    Books-->>Out: { eventId, journalEntryId }
    Out->>Tr: Persist Books acknowledgement; mark statement line SETTLED
    Tr->>AP: Separate signed operational settlement receipt
    AP-->>Tr: Idempotent receipt acknowledgement
    Loan->>Tr: GET /treasury/api/v1/accounts/:id/daily-balances
    Tr-->>Loan: Value-dated cleared offset balances
```

---

## 8. Permissions, Permission Sets & Capability Graph

- **Capabilities (`treasury:*`):** `account:lookup/read`, `transfer:lookup/read/create/release`, `statement:lookup/read/manage`.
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
- **Outbox & Tie-Out:** `GET /outbox`, `POST /outbox/dispatch`, `GET /reconciliation/control-balances`.

---

## 11. Common Platform Functionality & Shared Infrastructure
Shared RFC-4180 CSV parser (`ADR-0017`), shared outbox dispatcher (`ADR-0018`), integer-cent money formatting, correlated request tracing (`ADR-0014`), and v2.0 Daintree tokens.

---

## 12. UI/UX Architecture, Wireframes & Role-to-UI Mapping (`/v2/#treasury`)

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
- `test/integration/modules/treasury/*.test.js` (three-tier balances, virtual buckets, dual-control payments, immutable statement evidence, AR receipt settlement, AP statement-match maker/checker, Books acknowledgement gating, operational Payables receipt, and outbox atomic claiming)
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
| `1.1` | `2026-12-22` | Specified manual Payables execution, independent bank-statement match approval, fixed Books AP settlement, and post-Books operational Payables acknowledgement. | `#565`, `#566`, `#567` |
