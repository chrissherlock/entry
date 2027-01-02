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
| **Provenance Sources** | GitHub Issues/PRs `#71`, `#496`, `#562` · Commits `b5e1607e`, `6b9394f2`, `d158bed5`, `1d4b71af`, `34aae121` · Related Docs: [`docs/specs/accounting-posting-rules-register.md`](../accounting-posting-rules-register.md), [`docs/specs/erp-module-ownership-matrix.md`](../erp-module-ownership-matrix.md) |
| **Last Source Audit** | `2027-01-01` against `main` |

---

## 1. Domain Primer, Module Overview, Scope & Where It Fits in Entry.ERP

### 1.1 Module Overview & Role in Entry.ERP
**`Entry.Payables`** is the **Accounts Payable (AP) / Procure-to-Pay (P2P)** module in Layer 3 of Entry.ERP. It manages everything a business owes to external vendors — from onboarding suppliers and issuing Purchase Orders (POs), to confirming goods arrived (Goods Received Notes / Service Sign-Offs), matching supplier bills against POs and receipts (**3-Way Match**), and preparing dual-controlled **Payment Batches** intended for Treasury release. The production hand-off to Treasury is implemented through signed HTTP delivery (#1111).
- **Who uses it:** Business bookkeepers, AP clerks (Makers), Finance Managers / Approvers (Checkers), and Treasurers (Releasers). Personal household users typically do not need POs or payment batches and use `Entry.Books` directly for everyday bills.

### 1.2 Plain-English Domain Glossary
- **Supplier / Vendor:** A company or contractor you buy goods or services from on credit (e.g., Net 30 days).
- **Purchase Order (PO):** An internal written commitment authorising a purchase from a supplier up to an agreed amount *before* the bill arrives.
- **Goods Received Note (GRN) / Service Sign-Off:** Proof that physical goods were delivered (or a service was actually performed) and passed inspection.
- **3-Way Match:** An automated fraud/error control that compares three independent documents — **PO amount ↔ Receipt amount ↔ Supplier Bill amount** — within a small tolerance (e.g., `$1.00`). If the supplier bills more than was ordered or received, the bill is placed on **Exception Hold**.
- **Duplicate Invoice Blocking:** Normalising invoice numbers (stripping spaces, punctuation, and case) per supplier so `"INV-001"` and `"inv 001"` cannot be paid twice.
- **Payment Batch / Run:** Grouping approved bills into a payment batch for intended Treasury execution. Independent approval is required. The production Payables→Treasury hand-off is wired (#1111). An accepted hand-off is not proof that a bank payment was initiated or settled.

### 1.3 Module Scope, Ownership & Boundaries (`ADR-0008`)
- **In Scope:** Supplier master records (tax ID, bank details with verification controls, payment terms), Purchase Orders (`STANDARD`, `BLANKET`, `SERVICE_SOW`), Goods/Service Receipts, Supplier Bills with duplicate-invoice blocking & 3-Way Match, AP Aging, Payment Batch preparation & 4-eyes approval, and transactional outbox posting to `Entry.Books`.
- **Out of Scope:** Actual bank account balances, ABA/bank file execution, and bank statement reconciliation (`Entry.Treasury`); authoritative General Ledger journals (`Entry.Books`); perpetual inventory warehouse quantities (`Entry.Stock`).

### 1.4 Component / System Context Diagram (UML Component)

```mermaid
flowchart LR
    APUI["v2 Entry.Payables Workbench\n(Bills, POs, Receipts, Suppliers, Batches)"] --> AP["Entry.Payables Service\n(apps/payables/)"]
    AP --> APDB[("payables/<slug>.db\n(Suppliers, POs, GRNs,\nBills, Batches, Outbox)")]
    AP -->|"Signed HMAC Outbox\nPAYABLES_INVOICE_POSTED"| Books["Entry.Books\n(GL Control: Accounts Payable)"]
    AP -->|"Signed HMAC hand-off\nPOST /treasury/api/v1/payables-handoffs (#1111)"| Treasury["Entry.Treasury\n(Cash Execution & Bank Rec)"]
    Stock["Entry.Stock\n(Warehouse Receipts)"] -. "Optional Goods Receipt\nAlignment" .-> AP
```

### Current implementation status — module edges

- **Payables→Books:** Implemented through the matched supplier-invoice outbox; Books validates tax treatment, account ownership and AP control semantics and returns event/journal provenance. Books queries the Payables control-balance endpoint with authorized book, entity and ledger scope (#1125).
- **Payables↔Treasury:** IMPLEMENTED (#1111). Payables exposes authenticated hand-off creation and signed dispatch/recovery routes. Treasury exposes the signed receiver route with entity, ledger, digest, idempotency, currency and source-account validation. Hand-off acceptance remains distinct from bank execution and settlement. [#1042](https://github.com/chrissherlock/entry/issues/1042) owns settlement/return acknowledgement state propagation.
- **Payables↔Stock:** Payables' own receipt records do not carry Stock SKU, item, quantity, UoM, warehouse or movement identity; no Stock adapter exists. [#1120](https://github.com/chrissherlock/entry/issues/1120) owns the PO/expected-receipt and actual physical-receipt contract.
- **Payables↔Projects:** IMPLEMENTED (#1115). Payables persists supplier invoice lines and split project/WBS allocations, dispatches approved/matched/Books-posted allocations to the mounted tenant Projects service, persists acknowledgement and delivers reversal corrections. Projects validates eligibility and emits source-linked `PROJECT_COST_ALLOCATED` v2; Books reclassifies the recognised supplier cost without duplicating AP.
- **Payables↔Assets:** Assets' specification declares a capital-purchase reference, but Payables invoices currently contain no asset ID, asset class or capitalisation request and Assets has no Payables receiver. This is a declared/manual-or-planned boundary under [#1030](https://github.com/chrissherlock/entry/issues/1030) and [#1045](https://github.com/chrissherlock/entry/issues/1045), not a live integration.
- **Payables↔Tax:** Supplier tax identifiers, tax treatment and GST amounts are validated/posted through Books posting rules. No Tax-module client, receiver or AP tax workpaper feed exists. ATO/TPAR and withholding submissions are external-system workflows.
- **Payables↔Investments:** No direct client, route, event, query or adapter exists; brokerage/custody invoices remain supplier bills unless a dedicated contract is approved.

---

## 2. Historical Decisions, Account Decisions & Module Domain Decisions

- **Historical Decisions:**
  - **Table Prefix Standardisation (`b5e1607e`):** All tables are explicitly prefixed (`payables_suppliers`, `payables_invoices`, `payables_payment_batches`) to prevent namespace collisions and enforce strict separation from retired monolithic `books.db` tables.
  - **Server-Derived Actor Attribution (`#71`):** Payment batch creation and approval strip any client-supplied `preparedBy`/`approvedBy` fields and derive actor identity strictly from authenticated `req.user`.
  - **Books Posting-Rule & AP Control Validation (`#562`, `1d4b71af`, `d158bed5`):** Every `PAYABLES_INVOICE_POSTED` event carries explicit `subtotalCents`, `taxCents`, gross `amountCents`, and tax treatment (the operational invoice record separately stores `totalCents`); Books validates the AP control account ownership (`entry.books.ap`) and retains full 3-ID provenance (`sourceOutboxId`, `ledgerEventId`, `journalEntryId`).
  - **Invoice-Backed Payment Items (`34aae121`):** Payment batches track itemised `payables_payment_items` linked to approved invoices and append-only `payables_payment_batch_events`.
  - **Treasury Handoff Contract & Bank-Evidenced Return Lifecycle (`ADR-0027`, `#588`, `#597`, `#1111`):** Payables contains durable payment-handoff creation and dispatch methods. Treasury contains the acceptance contract and mounted signed receiver route. The production adapter signs `X-Entry-Module-Key: entry.books.ap`, `X-Module-Guid`, `X-Idempotency-Key` and `X-Entry-Module-Auth`. It forwards the initiating `Cookie` or `Authorization` principal to Treasury. The lifecycle retains immutable Payables batch/item IDs. AP is cleared only by bank-evidenced `TREASURY_AP_PAYMENT_SETTLED` in Books. Treasury's bank-return event and Payables' return-state method exist, but the production Treasury→Payables status callback remains unverified/unwired under [#1042](https://github.com/chrissherlock/entry/issues/1042).
- **Account Decisions:** Owns the `ACCOUNTS_PAYABLE` liability control account (`owner_module_key = 'entry.books.ap'`, `is_control_account = 1`) in `Entry.Books`. Expense/asset debit accounts and Input Tax Credit (`GST Paid`) accounts are resolved via Books Posting Rules.
- **Domain Decisions:** Normalized supplier names prevent duplicate vendor master records (`409 DUPLICATE_SUPPLIER`); normalized invoice numbers prevent double-billing (`409 DUPLICATE_INVOICE`); off-cycle rush payment batches require an explicit `rushReason` (`>= 5` chars).

### 2.4 Design Decisions Grounded in Completed & Active Devdocs Plans
- **Completed Payables Specification** ([2026-12-10-entry_payables_module_specification.md](../../../devdocs/plans/completed/2026-12-10-entry_payables_module_specification.md)): Codifies dual-profile (Business/Personal) scope, duplicate-invoice detection, supplier statement reconciliation, short-pay handling, early-payment settlement discounts, and P-Card / T&E expense-claim settlement workflows.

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
    ExceptionHold --> WAIVED : Independent waiver approved
    WAIVED --> Posted : Books acknowledges event
    Matched --> Posted : Books acknowledges event
    Posted --> Paid : Treasury settles payment batch
    PendingApproval --> Rejected : Approver rejects
    Paid --> [*]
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
| `PAYABLES_PAYMENT_DISPATCHED` | `ACCOUNTS_PAYABLE` Control Liability (gross) | Bank / Cash Clearing (`Entry.Treasury` settlement) | None (cash settlement; Cash-Basis GST recognised on settlement date) |

- **Worked Example (`AUD 1,100.00` Matched Bill, 10% GST):** `Dr Operating Expense $1,000.00` + `Dr GST Paid $100.00` / `Cr Accounts Payable Control $1,100.00`.
- **Control Tie-Out Formula:** `SUM(payables_invoices.total_cents WHERE posting_status = 'POSTED' AND unpaid) === Books GL ACCOUNTS_PAYABLE balance`.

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
- **`payables_payment_batches` / `payables_payment_items` / `payables_payment_batch_events`:** Batch header (`batch_number`, `payment_date`, `payment_rail`, `is_off_cycle_rush`, `rush_reason`, `total_cents`, `status`, `prepared_by`, `approved_by`), invoice line allocations, and immutable batch lifecycle audit trail.
- **`payables_events_outbox`:** Shared transactional outbox (`idempotency_key UNIQUE`, `event_type`, `payload_json`, `status`, `attempts`, `ledger_event_id`, `journal_entry_id`, `last_error`).

---

## 7. Outbox, Inter-Module Flows & Event Contracts

- **Stock goods-receipt confirmation receiver (#1120):** `POST /payables/api/v1/internal/stock-receipt-confirmations` verifies the Stock `X-Entry-Module-Auth` proof and the `v2` `X-Entry-Security-Envelope` for recipient `entry.books.ap` and capability `payables:stock_receipt:confirm`. It then enforces the exact `entry.stock` producer grant before ingestion. Missing, wrong-producer, mismatched-recipient or insufficient-grant requests fail closed with `403 UNTRUSTED_STOCK_PRODUCER`. The receiver persists idempotent `payables_stock_receipt_links` and `payables_receipts`, updates PO receipt state, stores held inspections, applies returns append-only and feeds net passed receipt value into three-way matching.
- **Delivery recovery and producer authority (#1108):** `POST /payables/api/v1/outbox/dispatch` requires authentication, the explicit `payables:outbox:releaser` subrole, a positive-integer authorised ledger context, and the server-resolved producer module GUID; caller-supplied `X-Module-Guid`/`body.moduleGuid` substitution is rejected fail-closed with `403 PRODUCER_MODULE_GUID_SPOOFING_REJECTED` (`#1303`). Dispatch reuses the immutable payload and idempotency key, forwards the initiating principal, and attaches the signed `X-Entry-Module-Auth` and `v2` `X-Entry-Security-Envelope` headers. `payables:batch:release` and bill approval do not authorise outbox dispatch.
- **Treasury hand-off production routes (#1111):** `POST /payables/api/v1/payment-batches/:id/treasury-handoffs` requires `payables:batch:releaser`, an authenticated releaser distinct from the batch preparer, and the authorized ledger context. Entity scope defaults to the batch `book_id` unless `X-Entity-Id` is present. `POST /payables/api/v1/treasury-handoffs/dispatch` requires `payables:outbox:releaser` and the authorized ledger context. It resolves the trusted Treasury origin from `ENTRY_TREASURY_BASE_URL`, server configuration or the local self-origin. Caller-supplied untrusted URLs fail with `400 UNTRUSTED_SERVICE_URL`. The adapter reuses each hand-off idempotency key and records one durable acknowledgement or failed/dead-letter outcome per hand-off. `GET /payables/api/v1/treasury-handoffs` lists ledger-scoped hand-off state.

```mermaid
sequenceDiagram
    participant AP as Entry.Payables
    participant Out as payables_events_outbox
    participant Books as Entry.Books Inbox
    participant Tr as Entry.Treasury

    AP->>Out: Commit matched bill + PAYABLES_INVOICE_POSTED atomically
    Out->>Books: Shared dispatcher POST /api/v1/ledger-events (HMAC + Idempotency-Key)
    Books-->>Out: 201 { eventId, journalEntryId }
    Out->>AP: Atomic update posting_status='POSTED', ledger_event_id, journal_entry_id
    AP->>Tr: Signed HMAC dispatch of PAYABLES_PAYMENT_BATCH_HANDED_OFF envelope
    Tr-->>AP: Treasury acknowledgement with treasuryPaymentId
    AP->>AP: Persist handed_off state and batch HANDED_TO_TREASURY
```

---

## 8. Permissions, Permission Sets & Capability Graph

### 8.1 Capability Registry (`payables:*`)
| Capability Key | Kind | Control Role | Prerequisites (`G_dep`) | UI Slots |
| :--- | :---: | :---: | :--- | :--- |
| `payables:supplier:read` / `manage` | `read` / `write` | `observer` / `custodian` | `payables:supplier:lookup` | `payables.tab.suppliers`, `payables.action.manage_supplier` |
| `payables:bill:read` / `create` / `edit` | `read` / `write` | `observer` / `maker` | `payables:supplier:lookup`, `books:account:lookup`, `books:tax_code:lookup` | `payables.tab.bills`, `payables.action.new_bill` |
| `payables:bill:approve` | `approve` | `checker` | `payables:bill:read` | `payables.action.approve_bill` |
| `payables:batch:read` / `draft` | `read` / `write` | `observer` / `maker` | `payables:bill:lookup` | `payables.tab.batches`, `payables.action.draft_batch` |
| `payables:batch:release` | `approve` | `releaser` | `payables:batch:read`, `treasury:account:lookup` | `payables.action.release_batch` |
| `payables:outbox:lookup` / `read` / `release` | `lookup` / `read` / `approve` | `observer` / `releaser` | `payables:outbox:lookup` → `read` → `release` | Backend-only Books outbox inspection and dispatch (no UI slot) |

### 8.2 Actor & Use-Case Interaction Diagram (UML Use-Case)

```mermaid
flowchart LR
    subgraph Actors["Actors"]
        Clerk["AP Clerk\n(ap_clerk / Maker)"]
        Appr["AP Approver\n(ap_approver / Checker)"]
        Rel["Payment Releaser\n(Releaser)"]
        Aud["Auditor\n(Viewer)"]
        Adm["Admin Duty"]
    end
    subgraph Actions["Entry.Payables Workflows"]
        A1["Manage Suppliers & Issue POs"]
        A2["Record Receipts & Enter Bills"]
        A3["Approve Bills & Payment Batches"]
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

- **3-Way P2P Separation (3+ Users):** `payables:supplier:manage` conflicts with `payables:batch:release` (prevents phantom-vendor fraud); `payables:bill:create` conflicts with `payables:bill:approve` (`SOD-HIGH-05`); `payables` Creator conflicts with `treasury` Cash/Reconciliation (`SOD-HIGH-01`); `payables` Operator conflicts with `books` Control Override (`SOD-HIGH-03`).
- **Governance Modes:** `SINGLE_OWNER` allows solo billing/approval; `TWO_PARTY_FOUR_EYES` enforces `prepared_by !== approved_by` on batches while explicitly warning in the Diagnostic Wizard that full 3-way Supplier → Bill → Release separation requires 3+ users; `DUAL_DUTY_MAKER_CHECKER` enforces strict static separation.
- **UI Impact:** A Sparse Releaser (`payables:batch:release` only) hides the Suppliers tab and lands directly on Payment Batches; preparers see a disabled/blocked approval warning if attempting to self-approve their own batch.

---

## 10. REST API Surface & Functional Mapping (`/payables/api/v1/*`)

| Method & Path | Purpose | Auth / Role | Request / Response | Key Errors |
| :--- | :--- | :--- | :--- | :--- |
| `GET /suppliers` | List suppliers with masked bank status | `payables:supplier:read` | `200 { suppliers }` | `401`, `403` |
| `POST /suppliers` | Create supplier | `payables:supplier:manage` | `{ legalName, supplierCode?, taxIdRef?, netDays, bankBsb?, bankAccountNumber?, bankAccountName? }` → `201 { supplier }` | `400`, `409 DUPLICATE_SUPPLIER` |
| `GET/POST /suppliers/:id/bank-details` | Inspect masked bank history or update authoritative bank details | `payables:supplier:read` / `payables:supplier:manage` | Update requires `{ bankBsb, bankAccountNumber, bankAccountName, reason }`; resets status to `UNVERIFIED` | `400 BANK_CHANGE_REASON_REQUIRED`, `409` |
| `POST /suppliers/:id/bank-details/verify` | Independent bank-detail verification/rejection | `payables:supplier:manage` | `{ decision: 'VERIFIED'\|'REJECTED', reason? }` | `409 SUPPLIER_BANK_SELF_VERIFICATION_FORBIDDEN` |
| `GET /purchase-orders` / `POST /purchase-orders` | List / issue POs | `payables:bill:read` / `payables:bill:create` | `{ supplierId, poNumber?, orderType, orderDate, subtotalCents, taxCents }` → `201` | `400`, `409` |
| `POST /purchase-orders/:id/amend` · `/cancel` · `/close` | Amend, cancel or close PO with history | `payables:bill:create` | `{ subtotalCents?, taxCents?, orderDate?, reason? }`; calls are state guarded | `409 PO_AMEND_BELOW_RECEIPTS`, `409 PO_HAS_ACTIVITY`, `409 PO_NOT_CANCELLABLE` |
| `GET /purchase-orders/:id/amendments` | Inspect PO amendment history | `payables:bill:read` | `200 { amendments }` | `404` |
| `GET /receipts` / `POST /receipts` | List / record goods or service receipt | `payables:bill:read` / `payables:bill:create` | `{ purchaseOrderId, supplierId, receiptType, receivedCents, inspectionStatus }`; updates PO status and rejects over-receipt | `400`, `409 RECEIPT_EXCEEDS_PO`, `409 PO_NOT_RECEIVABLE` |
| `GET /invoices` / `POST /invoices` | List / capture & 3-way match bill | `payables:bill:read` / `payables:bill:create` | `{ supplierId, purchaseOrderId?, invoiceNumber, invoiceDate, dueDate, subtotalCents, taxCents, requireThreeWayMatch, toleranceCents }` → `201` | `400`, `409 DUPLICATE_INVOICE` |
| `POST /invoices/:id/waive-match` | Independently waive an `EXCEPTION_HOLD` match and enqueue one Books posting | `payables:bill:approve` | `{ reason }` | `403 INVOICE_WAIVER_SELF_APPROVAL_FORBIDDEN`, `409 INVOICE_NOT_WAIVABLE` |
| `GET /reports/ap-ageing` | Book/ledger-scoped AP ageing buckets | `payables:bill:read` | `?asOf=&ledgerId=&bookId=` returns supplier and bucket totals | `400 PAYABLES_SCOPE_REQUIRED`, `403 PAYABLES_BOOK_SCOPE_FORBIDDEN` |
| `GET /suppliers/:id/statement` | Supplier invoice/payment/return statement | `payables:bill:read` | `?fromDate=&toDate=&ledgerId=&bookId=` returns opening, lines, closing and control closing balance | `400 PAYABLES_INVALID_STATEMENT_DATES`, `403` |
| `GET /payment-batches` / `POST /payment-batches` | List / draft payment batch | Operator | `{ batchNumber?, paymentDate, paymentRail, totalCents, invoiceIds?, isOffCycleRush?, rushReason? }` → `201` | `400 RUSH_REASON_REQUIRED` |
| `POST /payment-batches/:id/approve` | 4-eyes approve batch | `ap_approver` / Checker | `{}` → `200 { batch }` | `403 SOD_VIOLATION`, `404` |
| `POST /payment-batches/:id/treasury-handoffs` | Create durable Treasury hand-off (`#1111`) | `payables:batch:releaser` | `{}` → `201 { handoffId, status: 'pending', payloadSha256 }` or `200` replay | `403 SOD_SELF_RELEASE_FORBIDDEN`, `409 BATCH_NOT_APPROVED` |
| `GET /treasury-handoffs` | List ledger-scoped hand-offs (`#1111`) | Authenticated | `200 { handoffs }` | `401`, `403` |
| `POST /treasury-handoffs/dispatch` | Deliver pending or failed hand-offs through signed Treasury HTTP adapter (`#1111`) | `payables:outbox:releaser` | `200 { dispatched, results }` | `400 UNTRUSTED_SERVICE_URL`, `403 MISSING_SUBROLE`, `403 PAYABLES_LEDGER_CONTEXT_REQUIRED` |
| `GET /outbox` | Inspect outbox | Authenticated | `200 { events }` | `401`, `403` |
| `POST /outbox/dispatch` | Dispatch eligible immutable Books outbox events (`#1108`) | `payables:outbox:releaser` | `200 { posted, failed }` | `401`, `403 MISSING_SUBROLE`, `403 PAYABLES_LEDGER_CONTEXT_REQUIRED` |
| `GET /reconciliation/control-balances` | Scoped AP control balance for Books tie-out (`#1125`) | Authenticated | `GET /reconciliation/control-balances?asOf=YYYY-MM-DD&ledgerId=<id>&bookId=<book>` requires an explicit book/entity scope and authorized ledger. Returns `200 { asOfDate, ledgerId, bookId, entityId, moduleKey, moduleGuid, status, completeness, balances: [{ controlAccountRole: 'ACCOUNTS_PAYABLE', subledgerBalanceCents, activeContractCount, pendingOutboxCount, pendingOutboxNetCents }] }`. | `400 PAYABLES_SCOPE_REQUIRED`, `400 PAYABLES_INVALID_AS_OF_DATE`, `400 PAYABLES_INVALID_MODULE_GUID`, `401`, `403 PAYABLES_BOOK_SCOPE_FORBIDDEN`, `403 PAYABLES_LEDGER_SCOPE_FORBIDDEN`, `409 PAYABLES_CONTROL_BALANCE_CURRENCY_UNSUPPORTED`, `409 PAYABLES_CONTROL_BALANCE_SCOPE_INTEGRITY`, `422 PAYABLES_SCOPE_MISMATCH`, `503 PAYABLES_CONTROL_BALANCE_UNAVAILABLE` |

---

## 11. Common Platform Functionality & Shared Infrastructure
Reuses shared outbox dispatcher (`ADR-0018`), `X-Requested-With: fetch` CSRF guard, correlated `X-Request-Id` tracing (`ADR-0014`), integer-cent money helpers, and shared v2.0 Daintree design tokens & colour palettes.

---

## 12. UI/UX Architecture, Wireframes & Role-to-UI Mapping

![Entry.Payables v2.0 Daintree Workbench Wireframe](wireframes/entry-payables/workbench.svg)

> **Wireframe Callouts:** **①** Role-gated primary CTAs (open full-page inline forms, never cramped modals) · **②** Concise 3-KPI headline strip · **③** Governance & Segregation of Duties control banner.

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
- `400 PAYABLES_SCOPE_REQUIRED`: The reconciliation request omits book or entity scope, or the authorized ledger. Supply `bookId` or `entityId`, and an authorized `ledgerId`.
- `422 PAYABLES_SCOPE_MISMATCH`: Supplied book and entity values differ, or the service entity does not match `bookId`. Use one consistent book and entity scope.
- `403 PAYABLES_BOOK_SCOPE_FORBIDDEN`: The requested book differs from the trusted book scope. Request a book authorized by the current tenant context.
- `403 PAYABLES_LEDGER_SCOPE_FORBIDDEN`: The requested ledger is not authorized or differs from the resolved ledger. Select an authorized ledger.
- `400 PAYABLES_INVALID_AS_OF_DATE`: `asOf` is not a valid calendar `YYYY-MM-DD` date. Correct the date parameter.
- `400 PAYABLES_INVALID_MODULE_GUID`: `moduleGuid` is not a valid UUID. Supply the registered UUID or omit the optional value.
- `409 PAYABLES_CONTROL_BALANCE_SCOPE_INTEGRITY`: A payment, batch or return record disagrees with its invoice book, ledger, currency or amount. Inspect the source records before you rely on the balance.
- `409 PAYABLES_CONTROL_BALANCE_CURRENCY_UNSUPPORTED`: The scoped invoices use more than one currency. Split the scope by book and ledger or resolve the mixed currency records.
- `503 PAYABLES_CONTROL_BALANCE_UNAVAILABLE`: A stored amount or `payables_events_outbox` payload is invalid for reconciliation. Repair the source record and retry.

### 13.1 AP control-balance reconciliation semantics and recovery

- **Population and formula:** Approved invoices in the selected book and ledger with `invoice_date <= asOfDate` form the AP liability. `UNPOSTED` and `POSTED` invoices count, and `REVERSED` invoices do not count. Only `SETTLED` payment items reduce the liability. The settlement date comes from the `SETTLED` batch event date. The payment item created date is the fallback. `RESERVED` and `HANDED_TO_TREASURY` items do not reduce the liability. A returned settlement restores the liability from the payment return `posting_date`.
- **Pending delivery projection:** Pending and failed `payables_events_outbox` rows report a scoped count and net cents. The net amount uses the positive invoice `amountCents`. Dead-letter rows are excluded from the pending net. They set `completeness.status` to `INCOMPLETE` with reason `PAYABLES_OUTBOX_DEAD_LETTER`.
- **Explicit status:** A successful response reports `status: 'AVAILABLE'`. `completeness.creditNotes` reports `UNSUPPORTED` because Payables has no supplier credit-note model. A mixed-currency scope fails with `PAYABLES_CONTROL_BALANCE_CURRENCY_UNSUPPORTED`. An unavailable calculation fails closed with an explicit error code.
- **Operator interpretation:** Books computes the tie-out status and the unexplained variance. `IN_BALANCE` and `TIMING_DIFFERENCE` require zero unexplained variance. A non-zero unexplained variance requires investigation before the operator relies on the balance.
- **Investigation and drill-down:** Use `payables_invoices` for the invoice population. Use `payables_payment_items` and `payables_payment_batch_events` for settlement and return dates. Use `payables_payment_returns` for return posting dates. Use `payables_events_outbox` for pending and failed effects.
- **Evidence freshness and scope:** The response echoes `asOfDate`, `bookId`, `entityId`, `ledgerId`, `moduleKey` and `moduleGuid`. Books rejects a stale date or a mismatched scope. Refresh the query after a source correction.
- **Ownership:** Payables owns the AP control balance and its source correction. Books owns the General Ledger control account and the tie-out status. #1119 owns the generic HTTP bridge contract.

---

## 14. Test & Verification Matrix
- `test/integration/modules/payables/p2p-matching.test.js` (3-way PO+Receipt matching, duplicate invoice blocking, SoD payment batch approvals)
- `test/integration/modules/payables/payables-controls-and-reports.test.js` (`#1030`: supplier bank change/dual verification history, PO amend/cancel/close and partial/service receipt lifecycle, exception waiver, ageing and supplier statement reports)
- `test/integration/modules/payables/payables-route-authority-http.test.js` and `test/unit/auth/payables-domain-role-capabilities.test.js` (`#1030`: AP Clerk/AP Approver least-privilege mapping and positive/negative batch action HTTP authority)
- `test/integration/cross-module/payables-stock-receipt-contract.test.js` (`#1120`: signed `Entry.Stock` → `Entry.Payables` `POST /payables/api/v1/internal/stock-receipt-confirmations` HMAC receiver, `payables_stock_receipt_links`, partial/landed-cost/return handling, idempotency, and authoritative 3-way match integration)
- `test/integration/cross-module/payables-treasury-production-handoff.test.js` (`#1111`: mounted hand-off creation, dispatch authority, trusted URL, signed Treasury receiver validation, timeout-after-commit retry, dead-letter and identity reconciliation)
- `test/integration/cross-module/payables-treasury-books-settlement-return.test.js` (`#588`, `#597`: service-level hand-off, execution, bank settlement and return lifecycle)
- `test/integration/modules/payables/payables-control-balance-scope.test.js` (`#1125`: required book/ledger scope, outstanding-liability calculation, settlement and return state, pending delivery projection, mounted route errors and Books bridge failure statuses)
- `test/integration/cross-module/control-account-enforcement.test.js`
- `test/unit/ui/ux-stage4-*.test.js`
- Run: `node --test test/integration/modules/payables/*.test.js`

---

### 14.1 Requirement-to-implementation traceability matrix (#1030 AC-01.1)

| Requirement area | Implementation source | Primary tests / evidence | Disposition (2027-01-02) |
| :--- | :--- | :--- | :--- |
| Supplier onboarding, normalization, duplicate detection and terms | `apps/payables/service.js::createSupplier`, supplier schema | `test/unit/modules/payables/supplier-normalization.test.js`; `p2p-matching.test.js` | VERIFIED |
| Supplier bank-detail verification, controlled changes and history | Supplier bank columns/history/service/routes | `payables-controls-and-reports.test.js` | VERIFIED — masked details, reasoned changes, self-verification denial, independent dual verification and append-only history |
| PO creation, amendment, cancellation and closure | PO schema/service/routes and history | `payables-controls-and-reports.test.js`; `p2p-matching.test.js` | VERIFIED — amendment history, cancel/close guards and lifecycle states |
| Partial goods/service receipts, Stock provenance and receipt status | `recordReceipt`, `ingestStockGoodsReceiptConfirmation`, Stock contract | `payables-stock-receipt-contract.test.js`; `p2p-matching.test.js`; `payables-controls-and-reports.test.js` | VERIFIED — partial/service receipts, over-receipt guard, Stock provenance and PO status updates |
| Invoice validation, duplicate protection, 2/3-way matching, tolerances and holds | `captureAndMatchInvoice`, receipt allocations | `p2p-matching.test.js`; `payables-stock-receipt-contract.test.js` | VERIFIED |
| Invoice exception waiver/correction and credit-note boundary | Invoice waiver service/route | `payables-controls-and-reports.test.js`; credit notes explicitly unsupported in control completeness | VERIFIED for waiver/correction; supplier credit-note ledger model DEFERRED/unsupported |
| Payment batch construction, immutability, SoD approval and void | Payment batch service/schema triggers | `p2p-matching.test.js`; `payables-treasury-production-handoff.test.js` | VERIFIED |
| AP role capability mapping and route-level authority | `permission-graph.js` domain roles, `route-authority.js`, app routes | `payables-domain-role-capabilities.test.js`; `permission-graph.test.js`; `payables-route-authority-http.test.js`; `payables-outbox-dispatch-authority.test.js` | VERIFIED — AP Clerk draft/submit vs AP Approver approve/release/void, self-approval and wrong-ledger denials |
| Production Treasury handoff, signed receiver, retry and authority | `handoffPaymentBatchToTreasury`, `dispatchPayablesTreasuryHandoffs`, Treasury receiver | `payables-treasury-production-handoff.test.js` | VERIFIED under #1111 |
| Settlement/return lifecycle and deferred production callback | `recordPaymentSettled`, `recordSupplierPaymentReturn` | `payables-treasury-books-settlement-return.test.js` | Service VERIFIED; production Treasury→Payables callback DEFERRED to #1042 |
| AP control balance, outstanding liability and Books tie-out | `getControlBalances`, route scope and Books bridge | `payables-control-balance-scope.test.js` | VERIFIED under #1125 |
| AP ageing and supplier statement reports | `getApAgeing`, `getSupplierStatement`, report routes | `payables-controls-and-reports.test.js` | VERIFIED — scoped ageing buckets and supplier running/control balance |
| Stock receipt and Assets capital-purchase cross-module contracts | Stock receiver, capital purchase outbox | `payables-stock-receipt-contract.test.js`; `payables-assets-capital-purchase.test.js` | VERIFIED |
| Payables→Projects supplier invoice line and split WBS cost attribution | Invoice lines/allocations, dispatch/reverse routes, `resolveProjectsService` injection | `payables-projects-cost-attribution.test.js`; `module-route-authority-coverage.test.js` | VERIFIED under #1115 AC-03.1/AC-04.1 |
| Operational UI/workbench and end-to-end scenarios | Existing Payables UI/API/workflows | Stage 1/3/4 UI suites, v2 shell primitives and mounted E2E | VERIFIED for existing surface; full v2 DSL workbench DEFERRED to #1054 |

### 14.2 Payables→Projects supplier invoice cost attribution contract and implementation (#1115 AC-02.1/AC-03.1/AC-04.1)

- **Invoice lines:** `POST /api/v1/invoices` optionally accepts `lines`. Each line has `lineNo`, `description`, net `amountCents`, `taxCents`, optional `isAbnormalRework`, and optional `allocations`. Line net/tax sums must equal invoice header amounts. A line allocation has `projectId`, `wbsElementId` and gross `amountCents`; allocations per line must sum to line gross (`amountCents + taxCents`). Invoices without lines keep legacy header-only behaviour.
- **Durable allocation state:** Each line allocation is stored pending in `payables_project_cost_allocations` with stable source ID `ap_cost_<id>`, invoice/line/project/WBS, book/ledger, gross amount, currency, tax treatment, effective date, abnormal-rework flag, pending/delivered status, attempts, last error and Projects cost/outbox link. Reversal creates a separate `REVERSAL` allocation with source ID `ap_rev_<id>` linked to the original. Read routes expose `GET /api/v1/invoices/:id/lines` and `GET /api/v1/project-cost-allocations`.
- **Dispatch:** `POST /api/v1/project-cost-allocations/dispatch` resolves the tenant Projects service in-process and delivers only when the source invoice is `APPROVED`, `MATCHED` or `WAIVED`, and Books-posted with `books_event_id`. It passes source invoice/line IDs, source Books invoice event ID, source allocation ID, version, project/WBS, book/ledger and cost facts. Failures remain pending with attempts/last_error. A delivered allocation persists Projects cost entry and outbox event IDs and is acknowledged only after Projects success. Rerun replays idempotently after lost acknowledgement/timeout.
- **Reversal/credit:** `POST /api/v1/invoices/:id/project-cost-allocations/reverse` requires a reason and creates pending reversal allocations for delivered cost allocations on the invoice. Dispatch calls Projects `reverseSupplierInvoiceCost`; Projects emits a `PROJECT_COST_ALLOCATED` v2 correction referencing the original outbox event. Duplicate reversal or dispatch returns existing linkage without a second cost entry or journal.
- **Ownership:** Payables owns source invoice, lines, allocation state and acknowledgement. Projects owns WBS/project eligibility, CapEx/OpEx gate treatment, abnormal-rework expensing and cost entries. Books owns AP posting and reclassification; Projects never writes journals directly.
- **Verification:** `test/integration/cross-module/payables-projects-cost-attribution.test.js` verifies mounted split delivery, durable pending/delivered/unposted failure state, equal and lost-acknowledgement replay, reversal, closed/commissioned WBS, failed CapEx gate, book/ledger mismatch, abnormal-rework expensing and cent-exact Books reconciliation with one AP posting.

## 15. Non-Goals, Boundaries & Future Extension Points
- **Non-Goals:** Bank statement reconciliation (`Entry.Treasury`), customer billing (`Entry.Receivables`), perpetual inventory valuation (`Entry.Stock`).
- **Extension Points:** OCR automated bill capture feeding `POST /payables/api/v1/invoices`, ABA/ISO-20022 bank file export generator, vendor portal self-service onboarding via scoped Service Principals.

---

## 15.1 Books immutable v1 event payload schema

The Books receiver's source-controlled v1 schema artifacts for Payables and Receivables are published in `src/models/shared/books-ledger-event-schemas/payables-and-receivables.js` and tested by `test/contracts/events/payables-and-receivables-ledger-event-schema-artifacts.test.js`. Payables owns the `PAYABLES_INVOICE_POSTED` producer from `captureAndMatchInvoice()`; its payload contains `invoiceId`, `supplierId`, `subtotalCents`, `taxCents`, `taxTreatment` and gross `amountCents`. The legacy `PAYABLES_PAYMENT_DISPATCHED` Books handler reads `debitAccountId`, `creditAccountId` and `amountCents`, but has no verified Payables producer; current batch handoff to Treasury is a distinct interaction.

The schema artifacts do not change the producer or Posting Rules. The live Books receiver now selects the ACTIVE immutable schema for the exact event/version pair and rejects unregistered pairs before inbox/journal mutation.

## 16. Document History

| Version | Date | Summary of Changes | Reference |
| :--- | :--- | :--- | :--- |
| `0.1` | `2026-12-14` | Initial canonical Level 4 module specification for Entry.Payables. | `812b190c` |
| `0.2` | `2026-12-20` | Audited cross-module posting rules and defined Books-native vs. satellite ownership boundary. | `#227`, `#127`, `#241` |
| `0.3` | `2026-12-22` | Added invoice-backed payment item preparation contract. | `34aae121` |
| `1.0` | `2026-12-22` | Upgraded to the Entry.ERP Module Specification Standard (16-section target contract, 6-diagram UML suite, metadata table, and Document History). | `2186e19c`, `318babf7` |
| `1.1` | `2026-12-22` | Embedded Daintree v2 SVG wireframe in Section 12 and enriched Section 2.4 with design decisions from completed/active `devdocs/plans/` blueprints. | `main` |
| `1.2` | `2026-12-31` | Implemented versioned Payables-to-Assets capital purchase hand-off (`PAYABLES_CAPITAL_PURCHASE_REQUESTED` / `PAYABLES_CAPITAL_PURCHASE_REVERSED` v1.0) via `payables_capital_purchase_outbox`, signed dispatch (`X-Entry-Module-Auth`), partial/split/append allocation modes, and credit/reversal propagation. | `#1183` |
| `1.3` | `2027-01-02` | Documented required book/ledger scope, outstanding-liability formula, pending outbox and completeness semantics, and Books bridge failure behaviour. | `#1125` |
| `1.4` | `2027-01-02` | Documented Stock goods-receipt receiver v2 security-envelope verification, exact producer grant enforcement and expanded evidence coverage. | `#1120` |
