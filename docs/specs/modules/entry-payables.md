# Module Specification: `Entry.Payables` (`entry.books.ap`)

| Metadata | Details |
| :--- | :--- |
| **Document Level** | Level 4 (Canonical Module Specification) |
| **Spec Standard** | [Module Specification Standard](../module-specification-standard.md) |
| **Canonical Module Key** | `entry.books.ap` (aliases: `entry.payables`, `payables`) |
| **Layer / Category** | Layer 3 — Commercial Procure-to-Pay (P2P) Subledger |
| **Codebase Paths** | Backend `apps/payables/` (`app.js`, `db.js`, `service.js`) · v2 UI `apps/shell/public/v2/workbenches/payables-workbench.js`, `apps/shell/public/v2/workbenches/payables-views.js` · Legacy UI `apps/payables/public/` |
| **Database File** | `data/apps/payables/<slug>.db` |
| **Governing ADRs** | [ADR-0006](../../adr/0006-control-account-enforcement-and-subledger-tie-out.md), [ADR-0008](../../adr/0008-cross-module-domain-ownership-matrix.md), [ADR-0010](../../adr/0010-transactional-outbox-and-event-delivery-lifecycle.md), [ADR-0012](../../adr/0012-per-module-rbac-and-cross-module-sod-conflict-matrix.md), [ADR-0018](../../adr/0018-shared-outbox-delivery-infrastructure.md) |
| **Provenance Sources** | GitHub Issues/PRs `#71`, `#496`, `#562`, `#563`, `#565`, `#567` · Commits `b5e1607e`, `6b9394f2`, `d158bed5`, `1d4b71af`, `34aae121` · Related Docs: [`docs/specs/accounting-posting-rules-register.md`](../accounting-posting-rules-register.md), [`docs/specs/erp-module-ownership-matrix.md`](../erp-module-ownership-matrix.md) |
| **Last Source Audit** | `2026-12-22` against `main` |

---

## 1. Domain Primer, Module Overview, Scope & Where It Fits in Entry.ERP

### 1.1 Module Overview & Role in Entry.ERP
**`Entry.Payables`** is the **Accounts Payable (AP) / Procure-to-Pay (P2P)** module in Layer 3 of Entry.ERP. It owns supplier obligations, invoice approval and posting provenance, and the preparation and lifecycle of invoice-backed payment items. An approved payment item is handed to `Entry.Treasury` for manual external execution and bank-evidence reconciliation. Payables does not execute bank transfers or infer settlement from approval, a typed reference, or a Treasury operator declaration.
- **Who uses it:** AP Clerks (Makers), AP Bill Approvers (Checkers), AP Payment Releasers (Releasers), and Treasury operators who handle downstream manual bank execution and statement reconciliation. These are distinct duties; a Payables Releaser does not become a Treasury cash handler. Personal household users typically do not need POs or payment batches and use `Entry.Books` directly for everyday bills.

### 1.2 Plain-English Domain Glossary
- **Supplier / Vendor:** A company or contractor you buy goods or services from on credit (e.g., Net 30 days).
- **Purchase Order (PO):** An internal written commitment authorising a purchase from a supplier up to an agreed amount *before* the bill arrives.
- **Goods Received Note (GRN) / Service Sign-Off:** Proof that physical goods were delivered (or a service was actually performed) and passed inspection.
- **3-Way Match:** An automated fraud/error control that compares three independent documents — **PO amount ↔ Receipt amount ↔ Supplier Bill amount** — within a small tolerance (e.g., `$1.00`). If the supplier bills more than was ordered or received, the bill is placed on **Exception Hold**.
- **Duplicate Invoice Blocking:** Normalising invoice numbers (stripping spaces, punctuation, and case) per supplier so `"INV-001"` and `"inv 001"` cannot be paid twice.
- **Payment Batch:** A Payables-owned container of immutable invoice-backed payment items. In the initial workflow, one batch contains one full-balance item for one posted invoice; it is not a bank payment file and does not itself execute or settle a payment.
- **Payment Item:** An immutable allocation of one posted, approved supplier invoice to a payment batch. Its identity and amount are derived from the invoice and cannot be caller-supplied or silently changed.
- **Settlement Receipt:** An authenticated, idempotent operational confirmation from Treasury, accepted only after the statement match has independent approval and Books has acknowledged the fixed AP settlement journal.

### 1.3 Module Scope, Ownership & Boundaries (`ADR-0008`)
- **In Scope:** Supplier master records (tax ID, bank details with verification controls, payment terms), Purchase Orders (`STANDARD`, `BLANKET`, `SERVICE_SOW`), Goods/Service Receipts, Supplier Bills with duplicate-invoice blocking & 3-Way Match, AP Aging, immutable invoice-backed payment items, payment-batch maker/checker approval, signed operational hand-off to `Entry.Treasury`, and authenticated settlement receipts from Treasury.
- **Out of Scope:** Actual bank account balances, ABA/bank file execution, and bank statement reconciliation (`Entry.Treasury`); authoritative General Ledger journals (`Entry.Books`); perpetual inventory warehouse quantities (`Entry.Stock`).

### 1.4 Component / System Context Diagram (UML Component)

```mermaid
flowchart LR
    APUI["v2 Entry.Payables Workbench\n(Bills, POs, Receipts, Suppliers, Batches)"] --> AP["Entry.Payables Service\n(apps/payables/)"]
    AP --> APDB[("payables/<slug>.db\n(Suppliers, POs, GRNs,\nBills, Batches, Outbox)")]
    AP -->|"Signed HMAC Outbox\nPAYABLES_INVOICE_POSTED"| Books["Entry.Books\n(GL Control: Accounts Payable)"]
    AP -->|"Signed payment-item hand-off\n(operational; not settlement)"| Treasury["Entry.Treasury\n(Manual Execution & Bank Evidence)"]
    Treasury -->|"Signed settlement receipt\n(after Books acknowledgement)"| AP
    Stock["Entry.Stock\n(Warehouse Receipts)"] -. "Optional Goods Receipt\nAlignment" .-> AP
```

---

## 2. Historical Decisions, Account Decisions & Module Domain Decisions

- **Historical Decisions:**
  - **Table Prefix Standardisation (`b5e1607e`):** All tables are explicitly prefixed (`payables_suppliers`, `payables_invoices`, `payables_payment_batches`) to prevent namespace collisions and enforce strict separation from retired monolithic `books.db` tables.
  - **Server-Derived Actor Attribution (`#71`):** Payment batch creation and approval strip any client-supplied `preparedBy`/`approvedBy` fields and derive actor identity strictly from authenticated `req.user`.
  - **Books Posting-Rule & AP Control Validation (`#562`, `1d4b71af`, `d158bed5`):** Every `PAYABLES_INVOICE_POSTED` event carries explicit `subtotalCents`, `taxCents`, `totalCents`, and tax treatment; Books validates the AP control account ownership (`entry.books.ap`) and retains full 3-ID provenance (`sourceOutboxId`, `ledgerEventId`, `journalEntryId`).
  - **Invoice-Backed Payment Items (`34aae121`):** Payment batches track itemised `payables_payment_items` linked to approved invoices and append-only `payables_payment_batch_events`.
- **Account Decisions:** Owns the `ACCOUNTS_PAYABLE` liability control account (`owner_module_key = 'entry.books.ap'`, `is_control_account = 1`) in `Entry.Books`. Expense/asset debit accounts and Input Tax Credit (`GST Paid`) accounts are resolved via Books Posting Rules.
- **Domain Decisions:** Normalized supplier names prevent duplicate vendor master records (`409 DUPLICATE_SUPPLIER`); normalized invoice numbers prevent double-billing (`409 DUPLICATE_INVOICE`); off-cycle rush payment batches require an explicit `rushReason` (`>= 5` chars).

---

## 3. Jurisdictional & Legal Compliance Rules

| Jurisdiction | Tax / Input Credit Handling | Payment Rails & Statutory Rules |
| :--- | :--- | :--- |
| **Australia (`AU`)** | 10% GST Input Tax Credit (`GST Paid`, BAS box G11/1B); `GST_FREE` and `NONE` supported; supplier ABN (`tax_id_ref`) and TPAR/withholding status (`tax_form_status`). | ABA Direct Entry (`ACH_EFT`), NPP/Osko (`NPP_OSKO`), BPAY (`BPAY`), International Wire (`WIRE`). |
| **New Zealand (`NZ`)** | 15% GST Input Tax Credit; NZBN / IRD tax ID. | Domestic EFT / Direct Credit. |
| **United Kingdom (`UK`)** | 20% / 5% VAT Input Tax; VAT Registration Number. | BACS / Faster Payments. |
| **United States (`US`)** | Non-recoverable sales tax capitalised to expense/asset; W-9 / 1099 vendor tracking (`tax_form_status`). | ACH / Wire / Check. |

---

## 4. Inputs, Outputs, Business Logic & State Machines

### 4.1 End-to-End 3-Way Match & Payment Approval Workflow (UML Activity)

```mermaid
flowchart TD
    Start(["Enter Supplier Bill"]) --> Dup{"Normalized Invoice #\nDuplicate for Supplier?"}
    Dup -- "Yes" --> Err409["409 DUPLICATE_INVOICE"]
    Dup -- "No" --> HasPO{"Require 3-Way Match\n(Linked to PO)?"}
    HasPO -- "No" --> Unmatched["Status: UNMATCHED\n(Direct Bill)"]
    HasPO -- "Yes" --> CheckMatch{"PO Total & Passed GRN\nWithin Tolerance?"}
    CheckMatch -- "No" --> Hold["Status: EXCEPTION_HOLD\n(Blocked from Payment)"]
    CheckMatch -- "Yes" --> Matched["Status: MATCHED\nEmit PAYABLES_INVOICE_POSTED"]
    Matched --> BooksAck["Entry.Books Posts Journal\n(Dr Expense + GST / Cr AP Control)"]
    BooksAck --> Batch["Add to Payment Batch\n(Status: PENDING_APPROVAL)"]
    Batch --> SoD{"Approver !=\nPrepared By?"}
    SoD -- "Same User" --> ErrSoD["403 SOD_VIOLATION\n(Self-Approval Blocked)"]
    SoD -- "Independent Checker" --> Approved["Status: APPROVED\nHand-Off to Entry.Treasury"]
```

### 4.2 Lifecycle State Machines (UML State Machine)

```mermaid
stateDiagram-v2
    [*] --> PendingApproval : Bill captured
    PendingApproval --> ExceptionHold : 3-Way Match failed
    ExceptionHold --> Matched : Receipt added or variance waived
    PendingApproval --> Matched : 3-Way Match passed
    Matched --> Posted : Books acknowledges event
    Posted --> PaymentReady : Invoice eligible for payment item
    PaymentReady --> HandedOff : Treasury accepts signed item hand-off
    HandedOff --> SettlementPending : Treasury approves bank-evidence match (Books event pending)
    SettlementPending --> Settled : Books journal acknowledged and Treasury receipt accepted
    PendingApproval --> Rejected : Approver rejects
    Settled --> [*]
    Rejected --> [*]
```

### 4.3 Precision, Tolerance & Period Rules
- All amounts stored in integer cents (`subtotal_cents`, `tax_cents`, `total_cents`, `received_cents`).
- 3-Way Match variance tolerance defaults to `100` cents (`$1.00`), configurable per bill capture.
- Posting to a closed Books period fails with `423 PERIOD_LOCKED` (`nonRetryable: true`), dead-lettering the outbox item for operator correction to an open date.

---

## 5. Accounting Processes & Posting Rules

> **Cross-Reference:** Live producer status is audited in [accounting-posting-rules-register.md](../accounting-posting-rules-register.md).

| Event Type | Debit Account Role(s) | Credit Account Role(s) | GST Variant (`gstRegistered = true`) |
| :--- | :--- | :--- | :--- |
| `PAYABLES_INVOICE_POSTED` | Operating Expense / Asset (net) + `GST Paid` Input Tax Asset (tax) | `ACCOUNTS_PAYABLE` Control Liability (gross) | `TAX_EXCLUSIVE` / `TAX_INCLUSIVE` validated (`net + tax === gross`); zero-tax uses explicit `NONE` or `GST_FREE` |
| `TREASURY_AP_PAYMENT_SETTLED` (fixed Books handler; produced by Treasury after independently approved statement match) | `ACCOUNTS_PAYABLE` Control Liability (gross) | Treasury Bank Asset control account | `NONE` (cash settlement; invoice tax treatment is not recalculated by settlement) |

- **Worked Example (`AUD 1,100.00` Matched Bill, 10% GST):** `Dr Operating Expense $1,000.00` + `Dr GST Paid $100.00` / `Cr Accounts Payable Control $1,100.00`.
- **Control Tie-Out Formula:** The Books AP control balance must reconcile to Payables' open posted invoice obligations, adjusted for credit notes and the immutable settlement receipts accepted for those invoice items. A payment item approval or Treasury hand-off does not reduce the AP control balance; only the acknowledged Books settlement journal does.

---

## 6. Database Schema & Persistence Architecture

### 6.1 Entity-Relationship Diagram (UML ER)

```mermaid
erDiagram
    payables_suppliers ||--o{ payables_purchase_orders : "receives"
    payables_suppliers ||--o{ payables_invoices : "issues"
    payables_purchase_orders ||--o{ payables_receipts : "fulfilled_by"
    payables_purchase_orders ||--o{ payables_invoices : "matched_to"
    payables_payment_batches ||--o{ payables_payment_items : "contains"
    payables_invoices ||--o{ payables_payment_items : "paid_by"
    payables_payment_batches ||--o{ payables_payment_batch_events : "audited_by"
```

### 6.2 Core Column-Level Schema (`apps/payables/db.js` — `data/apps/payables/<slug>.db`)
- **`payables_suppliers`:** `id PK`, `book_id`, `supplier_code UNIQUE(book_id, supplier_code)`, `legal_name`, `normalized_name`, `tax_id_ref`, `tax_form_status ('PENDING','VERIFIED','EXEMPT')`, `default_currency`, `discount_bps`, `discount_days`, `net_days`, `status ('ACTIVE','ON_HOLD','INACTIVE','BLOCKED')`, `created_at`.
- **`payables_purchase_orders`:** `id PK`, `book_id`, `supplier_id FK RESTRICT`, `po_number UNIQUE(book_id, po_number)`, `order_type ('STANDARD','BLANKET','SERVICE_SOW')`, `order_date`, `currency`, `subtotal_cents`, `tax_cents`, `total_cents`, `status ('DRAFT','APPROVED','ISSUED','PARTIALLY_RECEIVED','CLOSED','CANCELLED')`, `created_at`.
- **`payables_receipts`:** `id PK`, `book_id`, `purchase_order_id FK CASCADE`, `supplier_id FK RESTRICT`, `receipt_number`, `receipt_type ('GOODS_RECEIPT','SERVICE_SIGN_OFF')`, `received_cents`, `received_by`, `inspection_status ('PASSED','PARTIAL_REJECT','HOLD')`, `received_at`.
- **`payables_invoices`:** `id PK`, `book_id`, `supplier_id FK RESTRICT`, `purchase_order_id FK SET NULL`, `invoice_number_raw`, `invoice_number_normalized UNIQUE(book_id, supplier_id, invoice_number_normalized)`, `invoice_date`, `due_date`, `currency`, `subtotal_cents`, `tax_cents`, `total_cents`, `match_status ('UNMATCHED','MATCHED','EXCEPTION_HOLD','WAIVED')`, `approval_status ('DRAFT','PENDING_APPROVAL','APPROVED','REJECTED')`, `posting_status ('UNPOSTED','POSTED','REVERSED')`, `journal_entry_id`, `ledger_event_id`, `created_at`.
- **`payables_payment_batches` / `payables_payment_items` / `payables_payment_batch_events`:** Batch header and immutable invoice-backed items; batch totals are derived from active items, not accepted from callers. Initial scope is one full-balance invoice item per batch. Item and batch lifecycle events retain maker/checker and void provenance.
- **`payables_payment_settlement_receipts`:** Append-only Treasury settlement receipts, retaining the source Treasury event, Books event and journal identifiers, payment-item identity, amount/currency, entity/ledger scope, and idempotency provenance.
- **`payables_events_outbox`:** Shared transactional outbox (`idempotency_key UNIQUE`, `event_type`, `payload_json`, `status`, `attempts`, `ledger_event_id`, `journal_entry_id`, `last_error`).

---

## 7. Outbox, Inter-Module Flows & Event Contracts

```mermaid
sequenceDiagram
    participant AP as Entry.Payables
    participant Out as payables_events_outbox
    participant Books as Entry.Books Inbox
    participant Tr as Entry.Treasury
    participant TrOut as Treasury operational outbox

    AP->>Out: Commit matched bill + PAYABLES_INVOICE_POSTED atomically
    Out->>Books: Signed accounting event + Idempotency-Key
    Books-->>Out: { eventId, journalEntryId }
    Out->>AP: Persist invoice posting acknowledgement
    AP->>Out: Approve immutable invoice-backed payment item (no journal)
    Out->>Tr: Signed operational hand-off via Treasury-specific adapter
    Tr-->>AP: Accepted hand-off (not bank execution or settlement)
    Note over Tr: Operator records external transfer declaration; no settlement is inferred
    Tr->>TrOut: Independently approved statement match enqueues TREASURY_AP_PAYMENT_SETTLED
    TrOut->>Books: Signed fixed AP settlement event
    Books-->>TrOut: Books event and journal IDs
    TrOut->>Tr: Persist Books acknowledgement; mark statement line settled
    Tr->>AP: Signed operational settlement receipt
    AP->>AP: Validate provenance and idempotently record receipt; mark item settled
```

---

## 8. Permissions, Permission Sets & Capability Graph

### 8.1 Capability Registry (`payables:*`)
| Capability Key | Kind | Control Role | Prerequisites (`G_dep`) | UI Slots |
| :--- | :---: | :---: | :--- | :--- |
| `payables:supplier:read` / `manage` | `read` / `write` | `observer` / `custodian` | `payables:supplier:lookup`; manage conflicts with batch release | `payables.tab.suppliers`, `payables.action.manage_supplier` |
| `payables:purchase_order:read` / `create` | `read` / `write` | `observer` / `maker` | `payables:supplier:lookup` | `payables.tab.orders`, `payables.action.new_purchase_order` |
| `payables:receipt:read` / `create` | `read` / `write` | `observer` / `maker` | `payables:purchase_order:lookup`, `payables:supplier:lookup` | `payables.tab.orders`, `payables.action.record_receipt` |
| `payables:bill:read` / `create` / `edit` | `read` / `write` | `observer` / `maker` | `payables:supplier:lookup`, `books:tax_code:lookup`, `projects:project:lookup` | `payables.tab.bills`, `payables.action.new_bill` |
| `payables:bill:approve` | `approve` | `checker` | `payables:bill:read` | `payables.action.approve_bill` |
| `payables:batch:read` / `draft` | `read` / `write` | `observer` / `maker` | Batch read includes linked bill/supplier lookup; draft requires bill and Treasury account lookup | `payables.tab.batches`, `payables.action.draft_batch` |
| `payables:batch:release` | `approve` | `releaser` | `payables:batch:read`, `treasury:account:lookup` | `payables.action.release_batch` |
| `payables:outbox:read` / `dispatch` | `read` / `write` | `observer` / `maker` | Dispatch implies outbox read; dispatch is backend-only | Backend-only operational recovery |
 
### 8.2 Specialist role mapping
- `ap_clerk` (Maker): supplier management, purchase-order creation, receipt recording, bill creation/editing, batch drafting, and Payables outbox dispatch. It does not receive bill-approval or payment-release authority.
- `ap_approver` (Checker): supplier/bill read, bill approval and batch read. It does not receive batch-release authority.
- `ap_payment_releaser` (Releaser): batch read and release, including linked invoice/supplier lookup needed to inspect batch items. It does not receive standalone supplier-list, invoice-list, PO, receipt, bill-creation, or outbox-dispatch authority.

### 8.3 Actor & Use-Case Interaction Diagram (UML Use-Case)

```mermaid
flowchart LR
    subgraph Actors["Actors"]
        Clerk["AP Clerk\n(ap_clerk / Maker)"]
        Appr["AP Bill Approver\n(ap_approver / Checker)"]
        Rel["AP Payment Releaser\n(ap_payment_releaser / Releaser)"]
        Aud["Auditor\n(Viewer)"]
        Adm["Admin Duty"]
    end
    subgraph Actions["Entry.Payables Workflows"]
        A1["Manage Suppliers & Issue POs"]
        A2["Record Receipts & Enter Bills"]
        A3["Approve Supplier Bills"]
        A4["Release Payment Run to Treasury"]
        A5["Inspect AP Aging & Audit Trail"]
    end
    Clerk --> A1
    Clerk --> A2
    Appr --> A3
    Rel --> A4
    Aud --> A5
    Clerk -. "BLOCKED (SoD)" .-> A3
    Clerk -. "BLOCKED (SoD)" .-> A4
    Adm -. "BLOCKED (Three-Tier SoD)" .-> A2
```

---

## 9. Segregation of Controls, Roles & Duties (SoD) — And How It Drives UI/UX

- **3-Way P2P Separation (3+ Users):** `payables:supplier:manage` conflicts with `payables:batch:release` (prevents phantom-vendor fraud); `payables:bill:create` conflicts with `payables:bill:approve` (`SOD-HIGH-05`); maker capabilities for supplier, PO, receipt, bill and batch preparation conflict with payment release; Payables Creator conflicts with Treasury Cash/Reconciliation (`SOD-HIGH-01`); Payables Operator conflicts with Books Control Override (`SOD-HIGH-03`).
- **Distinct duties:** `ap_approver` is a bill Checker; `ap_payment_releaser` is a payment-batch Releaser. The roles are not interchangeable and are not combined into one broad AP Approver grant.
- **Governance Modes:** `SINGLE_OWNER` surfaces static overlaps as informational; `TWO_PARTY_FOUR_EYES` relies on transaction-level maker/checker enforcement while warning that full Supplier → Bill → Release separation requires 3+ users; `DUAL_DUTY_MAKER_CHECKER` blocks static maker/checker/releaser overlaps.
- **UI Impact:** The AP Payment Releaser lands on Payment Batches. Batch read grants only linked bill/supplier lookup required to inspect a batch item; it does not expose the standalone Bills or Suppliers tabs.

---

## 10. REST API Surface & Functional Mapping (`/payables/api/v1/*`)

| Method & Path | Purpose | Auth / Role | Request / Response | Key Errors |
| :--- | :--- | :--- | :--- | :--- |
| `GET /suppliers` / `POST /suppliers` | List / create suppliers | `supplier:read` (AP Clerk / AP Bill Approver) · `supplier:manage` (AP Clerk) | `200 { suppliers }` / `201 { supplier }` | `401`, `403`, `409 DUPLICATE_SUPPLIER` |
| `GET /purchase-orders` / `POST /purchase-orders` | List / issue POs | `purchase_order:read/create` (AP Clerk) | `200 { purchaseOrders }` / `201 { purchaseOrder }` | `400`, `403`, `409` |
| `GET /receipts` / `POST /receipts` | List / record GRN | `receipt:read/create` (AP Clerk) | `200 { receipts }` / `201 { receipt }` | `400`, `403`, `404` |
| `GET /invoices` / `POST /invoices` | List / capture & 3-way match bill | `bill:read` (AP Clerk / AP Bill Approver) · `bill:create` (AP Clerk) | `200 { invoices }` / `201` | `400`, `403`, `409 DUPLICATE_INVOICE` |
| `GET /payment-batches` / `POST /payment-batches` | List / draft payment batch | `batch:read/draft` (AP Clerk, AP Bill Approver, AP Payment Releaser read; AP Clerk drafts) | `200 { batches }` / `201 { batch }` | `400`, `403 RUSH_REASON_REQUIRED` |
| `GET /payment-batches/:id/items` | Inspect batch items and linked invoice/supplier details | `batch:read` (all AP specialists) | `200 { items }` | `403`, `404` |
| `POST /payment-batches/:id/items`, `/submit`, `/void` | Add item, submit or void draft batch | `batch:draft` (AP Clerk) | `201` / `200` | `403`, `409`, `422` |
| `POST /payment-batches/:id/approve` | Approve internal batch for Treasury hand-off | `batch:release` (AP Payment Releaser) | `200 { batch }` | `403 SOD_VIOLATION`, `404` |
| `GET /outbox` / `POST /outbox/dispatch` | Inspect / dispatch invoice-posting outbox | `outbox:read/dispatch` (AP Clerk / Operator) | `200 { events }` / `200 { posted, failed }` | `403`, `400 UNTRUSTED_SERVICE_URL` |
| `GET /reconciliation/control-balances` | Subledger AP balance for tie-out | `bill:read` (AP Clerk / AP Bill Approver) | `200 { balances }` | `401`, `403` |

---

## 11. Common Platform Functionality & Shared Infrastructure
Reuses shared outbox dispatcher (`ADR-0018`), `X-Requested-With: fetch` CSRF guard, correlated `X-Request-Id` tracing (`ADR-0014`), integer-cent money helpers, and shared v2.0 Daintree design tokens & colour palettes.

---

## 12. UI/UX Architecture, Wireframes & Role-to-UI Mapping

### 12.1 Canonical Route & Primary Workbench Wireframe (`/v2/#payables`)

```text
┌────────────────────────────────────────────────────────────────────────────────────────┐
│ Entry.Payables  [v2.0 Daintree]  [+ Enter Bill] [+ New PO] [+ Receipt] [+ Supplier]    │
│ Supplier bills, Purchase Orders, Goods/Service Receipts, 3-Way Match & Payment Batches │
├────────────────────────────────────────────────────────────────────────────────────────┤
│ ┌──────────────────────┐ ┌──────────────────────┐ ┌──────────────────────┐             │
│ │ TOTAL BILLED         │ │ 3-WAY MATCHED / HOLD │ │ PENDING BATCHES      │             │
│ │ $18,450.00           │ │ 12 / 1               │ │ 2                    │             │
│ └──────────────────────┘ └──────────────────────┘ └──────────────────────┘             │
├────────────────────────────────────────────────────────────────────────────────────────┤
│ Supplier Bills & 3-Way Match   Purchase Orders & Receipts   Suppliers   Payment Batches│
│ ────────────────────────────                                                           │
│ [ Filter records...                                                                  ] │
│ BILL & SUPPLIER           DATES         3-WAY MATCH       STATUS          TOTAL        │
│ BILL-9042 · Sydney Office 2026-12-20    [3-Way Matched]   [Approved]      $1,100.00    │
└────────────────────────────────────────────────────────────────────────────────────────┘
```

### 12.2 Full-Page Inline Forms & Field Contracts
All multi-field creation workflows render as **full-page inline views** with `← Back to Bills & Suppliers` (never cramped modals):
- **New Supplier:** `legalName` (required), `supplierCode` (optional), `taxIdRef` (ABN/Tax ID), `netDays` (default `30`), plus target bank-account BSB/Account fields with dual-control verification on change.
- **New Purchase Order:** `supplierId`, `poNumber`, `orderType` (`STANDARD`/`BLANKET`/`SERVICE_SOW`), `orderDate`, `subtotalDollars` + `10% GST` toggle.
- **Record Receipt:** `purchaseOrderId`, `receiptType` (`GOODS_RECEIPT`/`SERVICE_SIGN_OFF`), `receivedDollars` (auto-filled from PO total), `inspectionStatus` (`PASSED`/`PARTIAL_REJECT`/`HOLD`).
- **Enter Supplier Bill:** `supplierId`, optional `purchaseOrderId` (auto-filtered to supplier), `invoiceNumber`, `invoiceDate`, `dueDate`, `subtotalDollars`, `10% GST` toggle, `requireThreeWayMatch` checkbox, `toleranceDollars` (default `$1.00`).
- **New Payment Batch:** `batchNumber`, `paymentDate`, `paymentRail` (`ACH_EFT`/`NPP_OSKO`/`BPAY`/`WIRE`), selectable approved bills / `totalDollars`, optional off-cycle rush reason.

---

## 13. Failure Modes, Error Catalogue & Operational Diagnostics
- `409 DUPLICATE_SUPPLIER`: Matching normalized supplier name already exists.
- `409 DUPLICATE_INVOICE`: Matching normalized invoice number already exists for this supplier.
- `400 RUSH_REASON_REQUIRED`: Off-cycle rush batch missing justification (`>= 5` chars).
- `403 SOD_VIOLATION`: Batch preparer attempted to self-approve their own payment batch.
- `423 PERIOD_LOCKED`: Books rejected outbox event because `invoiceDate` is in a locked fiscal period.

---

## 14. Test & Verification Matrix
- `test/integration/modules/payables/payables-p2p.test.js` (3-way PO+Receipt matching, duplicate invoice blocking, SoD payment batch approvals)
- `test/integration/cross-module/control-account-enforcement.test.js`
- `test/unit/ui/ux-stage4-*.test.js`
- Run: `node --test test/integration/modules/payables/*.test.js`

---

## 15. Non-Goals, Boundaries & Future Extension Points
- **Non-Goals:** Bank statement reconciliation (`Entry.Treasury`), customer billing (`Entry.Receivables`), perpetual inventory valuation (`Entry.Stock`).
- **Extension Points:** OCR automated bill capture feeding `POST /payables/api/v1/invoices`, ABA/ISO-20022 bank file export generator, vendor portal self-service onboarding via scoped Service Principals.

---

## 16. Document History

| Version | Date | Summary of Changes | Reference |
| :--- | :--- | :--- | :--- |
| `0.1` | `2026-12-14` | Initial canonical Level 4 module specification for Entry.Payables. | `812b190c` |
| `0.2` | `2026-12-20` | Audited cross-module posting rules and defined Books-native vs. satellite ownership boundary. | `#227`, `#127`, `#241` |
| `0.3` | `2026-12-22` | Added invoice-backed payment item preparation contract. | `34aae121` |
| `1.0` | `2026-12-22` | Upgraded to the Entry.ERP Module Specification Standard (16-section target contract, 6-diagram UML suite, metadata table, and Document History). | `2186e19c`, `318babf7` |
| `1.1` | `2026-12-22` | Replaced the premature Paid/dispatch accounting model with invoice-backed payment items, Treasury bank-evidence settlement, Books acknowledgement gating, and the separate operational settlement receipt to Payables. | `#563`, `#565`, `#567` |
| `1.2` | `2026-12-22` | Aligned the capability graph and API surface with explicit AP Clerk, AP Bill Approver and AP Payment Releaser duties; documented route-level read/write enforcement for supplier, PO, receipt, bill, batch and outbox operations. | `#572`–`#580` |
