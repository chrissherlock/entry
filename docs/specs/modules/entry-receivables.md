# Module Specification: `Entry.Receivables` (`entry.books.ar`)

| Metadata | Details |
| :--- | :--- |
| **Document Level** | Level 4 (Canonical Module Specification) |
| **Spec Standard** | [Module Specification Standard](../module-specification-standard.md) |
| **Canonical Module Key** | `entry.books.ar` (aliases: `entry.receivables`, `receivables`) |
| **Layer / Category** | Layer 3 — Commercial Order-to-Cash (O2C) Subledger |
| **Codebase Paths** | Backend `apps/receivables/` (`app.js`, `db.js`, `service.js`, `migrate-legacy.js`) · v2 UI `apps/shell/public/v2/workbenches/receivables-drawers.js`, `apps/shell/public/v2/workbenches/satellite-workbench.js` · Legacy UI `apps/receivables/public/` |
| **Database File** | `data/apps/receivables/<slug>.db` |
| **Governing ADRs** | [ADR-0006](../../adr/0006-control-account-enforcement-and-subledger-tie-out.md), [ADR-0008](../../adr/0008-cross-module-domain-ownership-matrix.md), [ADR-0010](../../adr/0010-transactional-outbox-and-event-delivery-lifecycle.md), [ADR-0012](../../adr/0012-per-module-rbac-and-cross-module-sod-conflict-matrix.md), [ADR-0013](../../adr/0013-line-level-tax-classification-for-receivables.md), [ADR-0015](../../adr/0015-effective-dated-tax-code-provenance.md), [ADR-0016](../../adr/0016-receivables-cash-settlement-across-treasury-and-books.md), [ADR-0018](../../adr/0018-shared-outbox-delivery-infrastructure.md), [ADR-0019](../../adr/0019-receivables-source-invoice-adjustments.md) |
| **Provenance Sources** | GitHub Issues/PRs `#126`, `#134`, `#165`, `#166`, `#168`, `#169`, `#174`, `#175`, `#176`, `#179`, `#180`, `#181`, `#182`, `#184`, `#185`, `#187`, `#188`, `#189`, `#190`, `#192`, `#193`, `#194`, `#196`, `#205`, `#206`, `#207`, `#218`, `#220`, `#235`, `#316`, `#496` · Related Docs: [`docs/specs/receivables-books-posting-rules.md`](../receivables-books-posting-rules.md), [`docs/specs/accounting-posting-rules-register.md`](../accounting-posting-rules-register.md), [`docs/api/books-v1.md`](../../api/books-v1.md) |
| **Last Source Audit** | `2027-01-01` against `main` |

---

## 1. Domain Primer, Module Overview, Scope & Where It Fits in Entry.ERP

### 1.1 Module Overview & Role in Entry.ERP
**`Entry.Receivables`** is the **Accounts Receivable (AR) / Order-to-Cash (O2C)** module in Layer 3 of Entry.ERP (displayed in `/v2/` as **Invoices & Income** / **Entry.Receivables** under the **Business** group). It manages every dollar customers owe the business — customer hierarchies and credit limits, multi-line tax-classified customer invoices, credit memos, debit memos, versioned late-fee assessments, customer cash receipts & allocation, disputes, collections, payment plans, and bad-debt provisions/write-offs.
- **Who uses it:** Billing Clerks, Credit Analysts, Cash Appliers, Collections Specialists, AR Approvers, and Business Owners.

### 1.2 Plain-English Domain Glossary
- **Accounts Receivable (AR):** Money customers owe you for invoices you have issued but not yet collected.
- **Credit Limit & Group Exposure:** A hard cap on how much unpaid invoiced balance a customer (and all its child branches/subsidiaries) may accumulate before new invoices are blocked (`409 CREDIT_LIMIT_EXCEEDED`).
- **Credit Memo:** A formal negative adjustment reducing what a customer owes (e.g., returned goods or billing error), reversing the *exact* original line tax rate (`ADR-0013`, `ADR-0015`).
- **Debit Memo & Late Fee (`ADR-0019`):** Formal upward adjustments linked to a single posted source invoice — they adjust the source invoice's balance rather than creating a disconnected standalone receivable.
- **AR Cash Clearing & Unapplied Customer Cash (`ADR-0016`):** When a customer pays, `Entry.Receivables` records the receipt into a clearing asset and unapplied-cash liability *without* touching the Bank GL account (which belongs to `Entry.Treasury`). Applying the receipt to an invoice moves the balance from Unapplied Cash to Accounts Receivable; `Entry.Treasury` separately settles the actual bank deposit.

### 1.3 Module Scope, Ownership & Boundaries (`ADR-0008`, `ADR-0016`)
- **In Scope:** Customer master & parent-child hierarchies (with contacts & billing/postal addresses for letters), credit limits & holds, invoices, credit memos, debit memos, versioned late-fee policies & assessments, receipts & applications, disputes, collections queues, payment plans, bad-debt provisions & write-offs, durable operational audit, and AR outbox posting.
- **Out of Scope:** Bank account balances and bank statement reconciliation (`Entry.Treasury`), authoritative GL journals and tax-code catalogue (`Entry.Books`), CRM lead pipelines / quotes.

**Books metadata boundary (implemented #1031 AC-08.1):** Receivables obtains ledger functional currency and effective-dated tax-code versions through the published authenticated Books endpoint `POST /api/v1/module-metadata/resolve`. The client `apps/receivables/books-metadata-client.js` sends a signed `X-Entry-Module-Auth` HMAC and v2 `X-Entry-Security-Envelope` (producer `entry.books.ar`, recipient `entry.books`, capability `books:metadata:read`) with explicit ledger/entity/effective-date scope. Books validates caller authority, ledger authorization, entity scope, active ledger and tax-code effective-date versions. Receivables runtime composition passes no Books ledger or tax model object and no `resolveEntryLedger`/`resolveEntryTax` resolver; unavailable or malformed Books metadata fails closed.

**Projects billing boundary (implemented #1117):** Entry.Receivables remains the authoritative customer-invoice owner. Receivables exposes the signed internal receiver `POST /api/v1/internal/project-billing-requests` (HMAC + v2 envelope producer `entry.projects`, recipient `entry.receivables`/`entry.books.ar`, capability `receivables:wip_invoice:create`, explicit ledger/entity scope). `ingestProjectBillingRequest` validates contract version 1.0 payloads, persists an idempotent `ar_project_billing_receipts` mapping, calculates effective-dated tax through published Books metadata, creates the authoritative AR invoice, or creates and approves a full credit memo against a posted invoice for credit/reversal requests. Equal retries return the same AR document identity; conflicting payloads fail closed. Projects marks its WIP BILLED or restores it only after this durable acknowledgement.

### 1.4 Component / System Context Diagram (UML Component)

```mermaid
flowchart LR
    ARUI["v2 Entry.Receivables Workbench\n(Full-Page Invoice & Customer Forms,\nAdjustments, Receipts, Collections)"] --> AR["Entry.Receivables Service\n(apps/receivables/)"]
    AR --> ARDB[("receivables/<slug>.db\n(Customers, Invoices, Lines,\nReceipts, Outbox, Audit)")]
    AR -->|"Signed HMAC Outbox\nAR_* Events"| Books["Entry.Books\n(AR Control, Revenue,\nTax, Cash Clearing, Unapplied)"]
    Treasury["Entry.Treasury\n(Bank Statement Settlement)"] -->|"TREASURY_AR_RECEIPT_SETTLED"| Books
```

---

## 2. Historical Decisions, Account Decisions & Module Domain Decisions

- **Line-Level Tax Classification (`ADR-0013`, `#174`, `#175`):** Every invoice line must persist an explicit Books tax code (`GST`, `GST_FREE`, `INPUT_TAXED`, `BAS_EXCL`). Zero-rate classifications are never collapsed together.
- **Effective-Dated Tax Provenance (`ADR-0015`, `#182`, `#190`):** Credit memos reverse the exact tax rate/allocation captured on the original invoice date, even if tax rates changed later. Only one unposted credit memo may reserve a source line at a time (`#181`, `#189`).
- **Single Source-Invoice Balance for Debit Memos & Late Fees (`ADR-0019`, `#206`, `#207`, `#218`):** Debit memos and late fees carry permanent `balance_cents = 0` and project onto the source invoice balance once Books acknowledges the event, inheriting the source invoice's aging bucket.
- **Hard-Stop Subtree Credit Limits (`#184`, `#193`):** Checked inside `BEGIN IMMEDIATE` across the customer and all ancestor group limits; pending-posting invoices count immediately toward exposure.
- **Durable Financial Idempotency (`#134`, `#192`):** All financial mutations require `Idempotency-Key` (printable ASCII, <= 255 chars); response cached 24h, key + request-hash tombstone retained indefinitely (`422` on payload mismatch, `409 IDEMPOTENCY_RESULT_EXPIRED` after 24h).
- **Durable Operational Audit (`#185`, `#194`):** Append-only `ar_operational_audit` table (trigger-protected) records receipt, cash application, and credit-hold changes with server-derived actor attribution.
- **Functional Currency Boundary (`#126`, `#180`, `#188`):** Multi-currency FX support requires full transaction-currency + functional carrying value + realised/unrealised FX handling; unsupported foreign currencies are rejected until FX is enabled.

### 2.4 Design Decisions Grounded in Completed & Active Devdocs Plans
- **Accounts Receivable Target Blueprint** ([2026-12-17-accounts-receivable-module-plan.md](../../../devdocs/plans/2026-12-17-accounts-receivable-module-plan.md)): Defines full Order-to-Cash target capabilities including customer credit-limit controls & holds, auto-cash remittance matching, short-pay deductions & dispute tracking, collections dunning queues, and bad-debt allowance/write-off accounting.

---

## 3. Jurisdictional & Legal Compliance Rules

| Jurisdiction | Tax Invoice & Credit Note Rules | Statutory Disclosures |
| :--- | :--- | :--- |
| **Australia (`AU`)** | Valid Tax Invoice requires seller/buyer ABN, line-level `GST` (10%) / `GST_FREE` / `INPUT_TAXED` / `BAS_EXCL`, and Adjustment Notes for credit/debit memos (`ADR-0013`). | Distinct BAS G1 / 1A reporting; exact cumulative partial-credit tax reversal. |
| **New Zealand (`NZ`)** | 15% GST line-level classification; Taxable Supply Information rules. | IRD GST return buckets. |
| **United Kingdom (`UK`)** | 20% / 5% / 0% VAT line-level breakdown; formal Credit Notes. | MTD VAT box mapping. |
| **United States (`US`)** | Tax-exclusive sales tax per line; customer tax-exemption certificates (`tax_id_ref`). | State/local sales tax liability tracking. |

---

## 4. Inputs, Outputs, Business Logic & State Machines

### 4.1 Invoice & Adjustment Lifecycle Activity Workflow (UML Activity)

```mermaid
flowchart TD
    Start(["Raise Customer Invoice\n(with Idempotency-Key)"]) --> Hold{"Customer Active &\nNot on Credit Hold?"}
    Hold -- "No" --> Err409Hold["409 CUSTOMER_ON_CREDIT_HOLD"]
    Hold -- "Yes" --> Limit{"Subtree Exposure +\nInvoice <= Credit Limit?"}
    Limit -- "Breach" --> Err409Lim["409 CREDIT_LIMIT_EXCEEDED"]
    Limit -- "OK" --> Tax{"Valid Effective-Dated\nBooks Tax Codes per Line?"}
    Tax -- "Invalid" --> Err400["400 INVALID_TAX_CODE"]
    Tax -- "Valid" --> Persist["BEGIN IMMEDIATE:\nInsert ar_invoices + ar_invoice_lines\n+ ar_events_outbox + idempotency_keys"]
    Persist --> Pending["Status: PENDING_POSTING"]
    Pending --> Dispatch["Outbox Dispatches AR_INVOICE_POSTED\nto Entry.Books"]
    Dispatch --> Open["Books Acknowledges:\nStatus = OPEN (balance_cents active)"]
```

### 4.2 Invoice State Machine (UML State Machine)

```mermaid
stateDiagram-v2
    [*] --> PendingPosting : Invoice issued
    PendingPosting --> Open : Books acknowledges AR_INVOICE_POSTED
    Open --> Partial : Partial cash applied or credit memo
    Partial --> Paid : Balance reaches zero
    Open --> Paid : Full cash applied or credit memo
    Open --> WrittenOff : Approved write-off acknowledged
    Partial --> WrittenOff : Approved write-off acknowledged
    Paid --> [*]
    WrittenOff --> [*]
```

### 4.3 Precision & Rounding
- Monetary amounts in integer cents; quantities in thousandths (`quantity_milli`, e.g., `1.5` = `1500`); line total `Math.round((quantityMilli * unitPriceCents) / 1000)` using deterministic half-up rounding.

---

## 5. Accounting Processes & Posting Rules

> **Detailed Reference:** [receivables-books-posting-rules.md](../receivables-books-posting-rules.md) & [accounting-posting-rules-register.md](../accounting-posting-rules-register.md).

| Event Type | Debit Account Role | Credit Account Role |
| :--- | :--- | :--- |
| `AR_INVOICE_POSTED` / `AR_DEBIT_MEMO_POSTED` / `AR_LATE_FEE_POSTED` | `ACCOUNTS_RECEIVABLE` Control Asset (gross) | Sales / Late-Fee Revenue (net) + Output Tax Payable Liability (tax) |
| `AR_CREDIT_MEMO_POSTED` | Sales Returns & Allowances (net) + Output Tax Payable (tax delta) | `ACCOUNTS_RECEIVABLE` Control Asset (gross) |
| `AR_CASH_RECEIVED` | AR Cash Clearing Control Asset (`entry.books.ar`) | Unapplied Customer Cash Control Liability (`entry.books.ar`) |
| `AR_CASH_APPLIED` | Unapplied Customer Cash Control Liability | `ACCOUNTS_RECEIVABLE` Control Asset |
| `AR_BAD_DEBT_PROVISION` | Bad Debt Expense | Allowance for Doubtful Accounts (contra-asset control) |
| `AR_WRITE_OFF` | Allowance for Doubtful Accounts | `ACCOUNTS_RECEIVABLE` Control Asset |
| `AR_CASH_APPLICATION_REVERSED` | `ACCOUNTS_RECEIVABLE` Control Asset | Unapplied Customer Cash Control Liability |
| `AR_CASH_RECEIPT_REVERSED` | Unapplied Customer Cash Control Liability | AR Cash Clearing Control Asset |

### Credit-limit policy and exception lifecycle (`#184`)

**Default and current alpha behaviour:** `HARD_STOP` is the mandatory default. A zero limit means no configured ceiling. Every configured customer and ancestor-group limit is evaluated against the same authoritative projected exposure inside the tenant database `BEGIN IMMEDIATE` invoice/outbox transaction. A manual credit hold, `BLOCKED` customer, or `INACTIVE` customer is a separate control and is never bypassed by a credit-limit exception.

Credit-limit policy is ledger-scoped and must be read from server-side persisted configuration; request payloads and browser exposure values cannot select or weaken the policy. The supported policy modes are:

- **`HARD_STOP`** — reject an invoice that breaches any applicable customer or ancestor limit with `409 CREDIT_LIMIT_EXCEEDED`. This remains the alpha default and fail-closed fallback when policy is missing, invalid, or unavailable.
- **`WARN_AND_ACKNOWLEDGE`** — implemented in #813. Permit an otherwise valid invoice only after an explicit server-validated warning acknowledgement. The actor must hold the dedicated `receivables:credit_limit:acknowledge_warning` capability and provide a meaningful reason of at least 10 characters. The transaction re-computes all breaches and writes an append-only audit record containing trusted actor, reason, effective policy ID/version, invoice intent and the exact per-limit exposure/limit snapshot. Invoice, invoice lines, Books outbox event and acknowledgement audit record commit or roll back together. This is a recorded, invoice-specific policy exception, not an approval.
- **`APPROVAL_REQUIRED`** — a breach creates a durable pending credit-exception request; it must not create or dispatch an invoice Books event. A different actor with `receivables:credit_limit:approve_override` may approve or reject it with a reason. The requester cannot approve their own request. Approval re-evaluates the latest customer/group exposure and current policy inside `BEGIN IMMEDIATE`; if the proposed invoice still breaches, the approval record must explicitly authorise the exact current breach snapshot. Only then may the invoice and Books outbox event be committed atomically. Rejection leaves no posted invoice or Books event.

**Authority and audit rules:**

- `receivables:invoice:create` does not imply either exception capability. The Permission DAG contains distinct `receivables:credit_limit:acknowledge_warning`, `receivables:credit_limit:prepare_exception`, and `receivables:credit_limit:approve_override` nodes. These are never inherited from broad operator, approver or owner tiers.
- Policy administration is a separate `receivables:credit_limit:manage_policy` capability (with `:read_policy` prerequisite), assigned to the explicit `credit_analyst` domain role. Generic owners and `ar_approver` do not gain policy-management or exception authority from their tier or existing invoice/credit-approval role.
- `credit_warning_acknowledger` and `credit_exception_preparer` are explicit maker roles; `credit_exception_approver` is an independent checker role. The Permission DAG enforces Maker/Checker and policy-custodian separation. Server middleware resolves these capabilities from the authenticated tenant's ERP module grant; legacy global roles and service-token scopes do not grant them.
- Approval is a separate checker action; enforce maker/checker separation and existing SoD rules server-side, not only by hiding UI actions.
- Exception authority is limited to the identified invoice amount, customer and breached customer/group limits. It is not a persistent increase to the customer's configured limit and cannot authorise later invoices.
- A policy change is effective-dated/versioned and audited. A pending request is evaluated against the current policy at decision time; a policy change cannot silently convert a hard stop into an approval.
- All policy, capability, actor, and audit lookups fail closed. Policy persistence and append-only actor audit share one database transaction. The implemented warning path also commits invoice, invoice lines, Books outbox and warning audit in one transaction; the approval-required path must preserve the same atomicity when it ships.
- The invoice API must return structured breach details and the required next action; it must not trust a client-supplied exposure, acknowledgement, approval flag, role, or actor identity.

**Current implementation boundary (#1031 reconciliation):** The policy control plane is implemented: `GET /credit-limit-policies`, `POST /credit-limit-policies`, and `POST /credit-limit-policies/:id/close` are ledger-scoped and capability-gated; policy versions are effective-dated, immutable except for one attributable closure, and every mutation is append-only audited. The workbench capability response exposes dedicated policy and exception permissions. **`HARD_STOP`, `WARN_AND_ACKNOWLEDGE` and `APPROVAL_REQUIRED` are implemented.** Under warning mode, only a principal with the explicit warning-acknowledgement capability can acknowledge a current breach, and the reason, exact invoice intent, policy version and all customer/ancestor breaches are recorded atomically with the invoice and Books outbox event. Under approval-required mode, preparation persists an immutable request without invoice or Books event; an independent checker with `receivables:credit_limit:approve_override` approves or rejects, and only approved execution re-evaluates current exposure/policy and atomically creates the invoice and Books event. Missing policy, missing capability, missing reason, unavailable audit storage, manual credit holds, and blocked/inactive customer states fail closed. Evidence: `receivables-http.test.js`, `receivables-credit-policy*.test.js` and `receivables-credit-exception*.test.js`.

### 4.1 Invoice and Credit-Memo Tax Contract (`ADR-0013`) {#41-invoice-and-credit-memo-tax-contract}
Every invoice line carries an explicit Books `taxCode`, `sourceLineId`, `quantityMilli`, `unitPriceCents`, and extended amount. Books validates active sales-applicable effective-dated versions (`ADR-0015`), rejects missing/mismatched breakdowns, and returns authoritative per-line tax allocations. Partial credit memos calculate tax as the delta in rounded cumulative source-line tax against the original invoice allocation — never recalculating with a newer rate.

---

## 6. Database Schema & Persistence Architecture (`apps/receivables/db.js`)

```mermaid
erDiagram
    ar_customers ||--o{ ar_customers : "parent_group"
    ar_customers ||--o{ ar_invoices : "billed"
    ar_invoices ||--|{ ar_invoice_lines : "lines"
    ar_invoices ||--o{ ar_invoices : "adjustments_for"
    ar_customers ||--o{ ar_receipts : "pays"
    ar_receipts ||--o{ ar_receipt_applications : "allocated_to"
    ar_invoices ||--o{ ar_receipt_applications : "settled_by"
    ar_customers ||--o{ ar_disputes : "raises"
    ar_customers ||--o{ ar_payment_plans : "agrees"
    ar_payment_plans ||--|{ ar_payment_plan_installments : "schedule"
```

- **Tables (`data/apps/receivables/<slug>.db`):** `ar_customers` (including `billing_address_json` with street/suburb/state/postcode/country + repeatable `contacts` array, `shipping_address_json`, `parent_customer_id`, `credit_limit_cents`, `credit_hold_flag`), `ar_invoices`, `ar_invoice_lines`, `ar_late_fee_policies`, `ar_receipts`, `ar_receipt_applications`, `ar_receipt_application_reversals`, `ar_receipt_reversals`, `ar_disputes`, `ar_collection_activities`, `ar_customer_communications`, `ar_dunning_schedules`, `ar_customer_statements`, `ar_payment_plans`, `ar_payment_plan_installments`, `ar_payment_plan_adjustments`, `ar_bad_debt_provisions`, `ar_write_offs`, `ar_events_outbox`, `idempotency_keys`, `ar_operational_audit` (append-only triggers), `ar_migration_log`.

---

## 7. Outbox, Inter-Module Flows & Event Contracts

- **Delivery recovery and producer authority (#1108):** `POST /receivables/api/v1/outbox/dispatch` requires authentication, the explicit `receivables:outbox:releaser` subrole, a positive-integer authorised ledger context, and the server-resolved producer module GUID; caller-supplied `X-Module-Guid`/`body.moduleGuid` substitution is rejected fail-closed with `403 PRODUCER_MODULE_GUID_SPOOFING_REJECTED` (`#1303`). Dispatch reuses the immutable payload and idempotency key, forwards the initiating principal, and attaches the signed `X-Entry-Module-Auth` and `v2` `X-Entry-Security-Envelope` headers. `receivables:invoice:approve` and `receivables:receipt:create` do not authorise outbox dispatch.
- **Reversal events (#1031 AC-03.2):** Application reversal emits `AR_CASH_APPLICATION_REVERSED` (Dr AR / Cr Unapplied Cash) and receipt reversal emits `AR_CASH_RECEIPT_REVERSED` (Dr Unapplied Cash / Cr AR Cash Clearing). Reversal requires a reason, preserves original application/receipt identity, creates append-only audit rows and only updates local balances/state after Books acknowledgement. A reversed application restores the invoice balance and receipt unapplied cash for reapplication; receipt reversal requires all applications reversed/posted and the receipt fully unapplied.
- **Project billing receiver (#1117):** `ar_project_billing_receipts` maps source request identity/idempotency hash to authoritative AR invoice or credit-memo IDs. `POST /api/v1/internal/project-billing-requests` validates producer authority, ledger/entity scope, contract version, customer/tax code and idempotency; it creates invoice/credit-memo documents atomically with receipt mapping. Credit-note requests require the original invoice to be Books-posted and reject duplicate pending/delivered credits.
- **Books metadata API (#1031 AC-08.1):** `POST /api/v1/module-metadata/resolve` in Books is authenticated by Receivables HMAC and v2 envelope with capability `books:metadata:read`; it returns functional currency and effective-dated tax snapshots for explicit ledger/entity/date/tax codes. Receivables metadata client is `apps/receivables/books-metadata-client.js`.

```mermaid
sequenceDiagram
    participant AR as Entry.Receivables
    participant Out as ar_events_outbox
    participant Books as Entry.Books Inbox
    participant Tr as Entry.Treasury

    AR->>Out: Atomic invoice/receipt + outbox + idempotency commit
    Out->>Books: Shared dispatcher POST /api/v1/ledger-events (HMAC)
    Books-->>Out: 201 { eventId, journalEntryId, lineTaxAllocations }
    Out->>AR: Atomic projection: OPEN / balance update + store tax allocations
    Tr->>Books: TREASURY_AR_RECEIPT_SETTLED (Dr Bank / Cr AR Cash Clearing)
```

---

## 8. Permissions, Permission Sets & Capability Graph

- **Capabilities (`receivables:*`):** `customer:read/manage`, `invoice:read/create/approve`, `receipt:read/create` (with `treasury:statement:manage` conflict), and dedicated backend-only `outbox:lookup/read/release` for Books outbox inspection and dispatch (`receivables:outbox:releaser`).
- **Named Domain Roles:** `ar_billing_clerk`, `ar_cash_applier`, `credit_analyst`, `collections_specialist`, `ar_approver`.

```mermaid
flowchart LR
    subgraph Actors["Actors"]
        Bill["Billing Clerk\n(ar_billing_clerk)"]
        Cash["Cash Applier\n(ar_cash_applier)"]
        Cred["Credit Analyst\n(credit_analyst)"]
        Coll["Collections\n(collections_specialist)"]
        Appr["AR Approver\n(ar_approver)"]
    end
    subgraph Ops["Entry.Receivables Workflows"]
        U1["Create Customers & Raise Invoices"]
        U2["Prepare Credit/Debit Memos & Late Fees"]
        U3["Approve Adjustments, Plans & Write-Offs"]
        U4["Capture & Apply Customer Receipts"]
        U5["Manage Credit Holds & Disputes"]
    end
    Bill --> U1
    Bill --> U2
    Appr --> U3
    Cash --> U4
    Cred --> U5
    Coll --> U5
    Cash -. "BLOCKED (SOD-HIGH-07)" .-> U3
```

---

## 9. Segregation of Controls, Roles & Duties (SoD) — And How It Drives UI/UX
- `SOD-HIGH-07`: Blocks combining `ar_cash_applier` with `ar_approver` (prevents lapping & fraudulent write-off concealment).
- `receivables:customer:manage` conflicts with `receivables:receipt:create`; `receivables:receipt:create` conflicts with `treasury:statement:manage`.
- Preparers can never approve or reject their own credit memos, debit memos, late fees, payment plans, or write-offs.
- `GET /receivables/api/v1/workbench/capabilities` drives role-filtered tabs and approval buttons; server middleware remains authoritative.

---

## 10. REST API Surface & Functional Mapping (`/receivables/api/v1/*`)
- **Customers & Credit:** `GET/POST /customers`, `GET /customers/:id/credit-exposure`, `POST /customers/:id/credit-hold` *(idempotent)*, `GET/POST /credit-limit-policies`, `POST /credit-limit-policies/:id/close`, `GET/POST /credit-limit-exception-requests`, `GET /credit-limit-exception-requests/:id`, `POST /credit-limit-exception-requests/:id/approve|reject|execute`.
- **Invoices & Adjustments:** `GET/POST /invoices`, `GET /invoices/:id/credit-memo-source`, `POST /invoices/:id/credit-memos`, `GET /invoices/:id/adjustment-source`, `POST /invoices/:id/debit-memos`, `GET/POST /late-fee-policies`, `POST /invoices/:id/late-fees/assess`, `GET /adjustments`, `GET /adjustments/:id`, `POST /adjustments/:id/approve|reject`, `POST /invoices/:id/write-offs`, `POST /write-offs/:id/approve|reject`.
- **Receipts, Aging & Collections:** `GET /aging`, `GET/POST /receipts`, `GET /receipts/unapplied`, `POST /receipts/:id/applications`, `POST /receipt-applications/:id/reverse`, `POST /receipts/:id/reverse`, `GET/POST /dunning-schedules`, `POST /dunning/run`, `GET /communications`, `POST /communications/:id/delivery`, `POST /disputes/:id/communications`, `GET/POST /disputes`, `POST /disputes/:id/resolve`, `GET /collections/queue`, `POST /collections/activities`, `GET/POST /payment-plans`, `POST /payment-plans/:id/approve`, `POST /payment-plans/:id/installments/:installmentId/record`, `POST /payment-plans/:id/adjust`, `POST /bad-debt-provisions`.
- **Statements & Reporting:** `GET/POST /customers/:id/statements`, `GET /statements`, `GET /statements/:id`, `GET /reports/metrics` (ageing, DSO, best-possible DSO, BQI, CEI and collection performance).
- **Audit, Outbox & Tie-Out:** `GET /audit`, `GET /workbench/capabilities`, `GET /reconciliation/control-balances`, `GET /outbox` (authenticated), `POST /outbox/dispatch` (requires `receivables:outbox:releaser`, valid ledger scope and server-resolved producer identity; `#1108`).

---

## 11. Common Platform Functionality & Shared Infrastructure
Shared outbox dispatcher (`ADR-0018`), durable idempotency key store (`#134`), append-only audit triggers (`#185`), published Books ledger/tax metadata API (`POST /api/v1/module-metadata/resolve`, #1031 AC-08.1), correlated tracing (`ADR-0014`), and v2.0 Daintree design system.

---

## 12. UI/UX Architecture, Wireframes & Role-to-UI Mapping

![Entry.Receivables v2.0 Daintree Workbench Wireframe](wireframes/entry-receivables/workbench.svg)

> **Wireframe Callouts:** **①** Role-gated primary CTAs (open full-page inline forms, never cramped modals) · **②** Concise 3-KPI headline strip · **③** Governance & Segregation of Duties control banner.

### 12.1 Primary Workbench Wireframe (`/v2/#receivables`)

```text
┌────────────────────────────────────────────────────────────────────────────────────────┐
│ Invoices & Income  [v2.0 Daintree]                 [+ Raise Invoice] [+ New Customer]  │
│ Customer billing, credit limits, adjustments, receipts & collections                   │
├────────────────────────────────────────────────────────────────────────────────────────┤
│ ┌──────────────────────┐ ┌──────────────────────┐ ┌──────────────────────┐             │
│ │ OPEN INVOICES        │ │ TOTAL INVOICED       │ │ CUSTOMERS            │             │
│ │ 14                   │ │ $42,900.00           │ │ 8                    │             │
│ └──────────────────────┘ └──────────────────────┘ └──────────────────────┘             │
├────────────────────────────────────────────────────────────────────────────────────────┤
│ Invoices & Credit Notes   Customers & Credit   Receipts & Aging   Collections & Disputes│
│ ───────────────────────                                                                │
│ [ Filter invoices or customers...                                                    ] │
│ RECORD                     REF / ID      STATUS         AMOUNT                         │
│ Acme Services Pty Ltd      INV-2026-001  [Open]         $1,650.00                      │
└────────────────────────────────────────────────────────────────────────────────────────┘
```

### 12.2 Full-Page Inline Forms (Zero Cramped Modals)
- **New Customer Page:** Organisation details (`customerCode`, `legalName`, `taxIdRef`, optional `parentCustomerId`, `paymentTermsDays`, `creditLimitDollars`), repeatable **Contacts** (`+ Add Another Contact`: Name, Role, Email, Phone), and **Billing & Postal Address** (for letters & invoices) + optional separate Shipping Address.
- **Raise Customer Invoice Page:** Customer selector with inline preview of billing address & primary contact, invoice number/dates/PO/memo, multi-line items (`description`, `qty`, `unitPrice`, per-line Books tax code), live Subtotal/GST/Total.
- **Credit Memo / Debit Memo / Late-Fee / Receipt Application Views:** Full-page source-invoice linked composers with maker/checker approval actions.

---

## 13. Failure Modes, Error Catalogue & Operational Diagnostics
- `409 CUSTOMER_ON_CREDIT_HOLD` / `CUSTOMER_NOT_BILLABLE`: Customer is held, blocked, or inactive.
- `409 CREDIT_LIMIT_EXCEEDED`: Projected subtree exposure breaches customer or ancestor credit limit (returns breached limit details).
- `409 IDEMPOTENCY_RESULT_EXPIRED` / `422`: Expired (>24h) or mismatched payload for reused `Idempotency-Key`.
- `400 AR_POSTING_ACCOUNT_ROLE_INVALID`: Books rejected invalid AR control/clearing account role mapping.

---

## 14. Test & Verification Matrix

### 14.1 Requirement traceability (#1031 AC-01.1)

| Requirement ID | Capability / contract | Disposition | Evidence |
|---|---|---|---|
| AR-REQ-01 | Customer hierarchy, contacts/addresses, exposure, subtree limits/holds | VERIFIED | `receivables-module.test.js`, `receivables-credit-exposure.test.js`, `receivables-http.test.js` |
| AR-REQ-02 | Multi-line tax-classified invoicing, integer rounding, functional currency | VERIFIED | `receivables-module.test.js`, `receivables-http.test.js`, metadata API tests |
| AR-REQ-03 | Credit/debit memos, late fees, partial tax reversal, source balance | VERIFIED | `receivables-module.test.js`, `receivables-adjustments-workbench.test.js`, `receivables-http.test.js` |
| AR-REQ-04 | Receipts, remittance matching, partial/split applications, unapplied cash, duplicate protection | VERIFIED | `receivables-module.test.js`, `receivables-outbox-dispatch-authority.test.js` |
| AR-REQ-05 | Receipt/application reversal, reapplication and compensating Books events | VERIFIED | `receivables-lifecycle-completion.test.js` (#1031 AC-03.2) |
| AR-REQ-06 | Dunning schedules, reminders, escalation, delivery evidence | VERIFIED | `receivables-lifecycle-completion.test.js` (#1031 AC-04.1) |
| AR-REQ-07 | Disputes/deductions, resolution gates, communication delivery | VERIFIED | `receivables-module.test.js`, `receivables-lifecycle-completion.test.js` |
| AR-REQ-08 | Customer statements, opening/closing/aging and delivery status | VERIFIED | `receivables-lifecycle-completion.test.js` (#1031 AC-05.1) |
| AR-REQ-09 | Payment-plan installments, missed/default handling, adjustments and follow-up | VERIFIED | `receivables-module.test.js`, `receivables-lifecycle-completion.test.js` |
| AR-REQ-10 | Credit HARD_STOP/WARN/APPROVAL_REQUIRED, maker/checker, SoD | VERIFIED | `receivables-http.test.js`, `receivables-credit-policy*.test.js`, `receivables-credit-exception*.test.js` |
| AR-REQ-11 | Write-offs, bad-debt provisions and risk-class reporting | VERIFIED | `receivables-module.test.js`, `receivables-http.test.js` |
| AR-REQ-12 | Route-level action authorization and denial without state change | VERIFIED | `receivables-http.test.js`, `receivables-lifecycle-completion.test.js`, route-authority coverage tests |
| AR-REQ-13 | Ageing, DSO, best-possible DSO, BQI, CEI and collection-performance metrics | VERIFIED | `receivables-lifecycle-completion.test.js` (#1031 AC-07.1) |
| AR-REQ-14 | Role-appropriate workbench/capability exposure | VERIFIED | `receivables-http.test.js`, `receivables-ui.test.js`, v2 satellite workbench config |
| AR-REQ-15 | Published authenticated Books metadata APIs; no direct model injection | VERIFIED | `receivables-books-metadata-api.test.js`, `receivables-http.test.js`, full-app reconciliation test |
| AR-REQ-16 | Durable actor attribution, audit history and invoice-to-cash reconciliation | VERIFIED | `receivables-operational-audit.test.js`, `receivables-lifecycle-completion.test.js`, `receivables-books-reconciliation-tenant.test.js` |
| AR-REQ-17 | Projects→Receivables billable WIP invoice/credit-note hand-off | VERIFIED | `projects-receivables-billing-handoff.test.js` (#1117 AC-02.1/AC-03.1/AC-03.2/AC-04.1) |
| AR-REQ-18 | Foreign-currency AR transaction/FX lifecycle | DEFERRED | [#126](https://github.com/chrissherlock/entry/issues/126) |
| AR-REQ-19 | External email provider/PDF transport | DEFERRED | Delivery evidence is recorded; external provider transport remains extension work |

### 14.2 Test suites

- `test/integration/modules/receivables/*.test.js` (customer/credit/invoice, tax, adjustments, receipts, disputes, payment plans, write-offs, operational audit, HTTP authority, reversals/dunning/statements/metrics)
- `test/integration/cross-module/receivables-books-metadata-api.test.js`
- `test/integration/cross-module/receivables-books-reconciliation-tenant.test.js`
- Playwright E2E acceptance suite for debit memos, late fees, and keyboard focus (`#218`, `#235`)

---

## 15. Non-Goals, Boundaries & Future Extension Points
- **Non-Goals:** Bank statement ingestion & settlement (`Entry.Treasury`), supplier billing (`Entry.Payables`), CRM sales pipelines.
- **Extension Points:** Multi-currency foreign-currency AR invoicing (`#126`), automated PDF invoice/statement emailing to customer contacts, online payment links (Stripe/PayTo) via webhooks.

---

## 15.1 Books immutable v1 event payload schemas

The Books receiver's ten Receivables v1 payload schemas are published in `src/models/shared/books-ledger-event-schemas/payables-and-receivables.js` and tested in `test/contracts/events/payables-and-receivables-ledger-event-schema-artifacts.test.js`. The schemas preserve the producer constructors in `apps/receivables/service.js`:

- Invoice, credit memo, debit memo and late-fee events carry integer-cent totals and non-empty line arrays with source-line ID, line number, amount and tax code. Optional tax snapshots include tax-code ID/version, rate basis points, applicability, recoverability and report category. Invoice lines do not acquire quantity/unit-price fields that their producer does not send.
- `AR_INVOICE_POSTED`, `AR_CREDIT_MEMO_POSTED`, `AR_DEBIT_MEMO_POSTED` and `AR_LATE_FEE_POSTED` have distinct fixed invoice types. Credit memos identify `originalInvoiceId`; debit memos and late fees identify `relatedInvoiceId`.
- `AR_CASH_RECEIVED` permits absent or null customer scope for an unidentified customer receipt and preserves the producer's receipt-method allow-list. `AR_BAD_DEBT_PROVISION` likewise permits absent or null customer scope, an empty default risk class or one of `LOW`, `STANDARD`, `ELEVATED`, `HIGH`, `UNRATED`, and the `YYYY-MM` period.
- `AR_CASH_APPLIED` and `AR_WRITE_OFF` preserve their own application/write-off identity and invoice/receipt references.
- `AR_CASH_APPLICATION_REVERSED` preserves original application/receipt/invoice references and reversal identity; `AR_CASH_RECEIPT_REVERSED` preserves receipt/reversal identity and nullable customer scope. Both are implemented producer-backed events with fixed Books compensating handlers.
- Runtime exact-pair integration is implemented and verified by the live Books validator, schema registry tests and `receivables-lifecycle-completion.test.js`.

## 16. Document History

| Version | Date | Summary of Changes | Reference |
| :--- | :--- | :--- | :--- |
| `0.1` | `2026-12-18` | Initial canonical Level 4 module specification for Entry.Receivables and Order-to-Cash workflows. | `85411baa`, `#166` |
| `0.2` | `2026-12-19` | Added line-level mixed taxable/GST-free contract, credit memo composer, partial-credit tax reversal, and effective-dated tax provenance. | `#174`, `#176`, `#181`, `#182` |
| `1.0` | `2026-12-22` | Upgraded to the Entry.ERP Module Specification Standard (16-section target contract, 6-diagram UML suite, metadata table, and Document History). | `2186e19c`, `318babf7` |
| `1.1` | `2026-12-22` | Defined hard-stop, warning acknowledgement, and independent approval-required credit-limit policy contracts; preserved hard-stop as the only implemented mode pending a separate approval lifecycle. | `#184` |
| `1.1` | `2026-12-22` | Embedded Daintree v2 SVG wireframe in Section 12 and enriched Section 2.4 with design decisions from completed/active `devdocs/plans/` blueprints. | `main` |
| `1.2` | `2026-12-24` | Added dedicated credit-policy Permission DAG roles, audited effective-dated policy API and fail-closed restriction to HARD_STOP until warning/approval runtime workflows are merged. | `#812` |
| `1.3` | `2026-12-24` | Implemented capability-gated warning acknowledgement with exact invoice/breach snapshot and atomic invoice, Books outbox and audit commit; approval-required remains disabled. | `#813` |
| `1.4` | `2027-01-03` | Reconciled module requirements and stale approval-mode text; documented verified APPROVAL_REQUIRED lifecycle and route authority. | `#814`, `#815`, `#836`, `#1031` |
| `1.5` | `2027-01-03` | Implemented published authenticated Books metadata API boundary, receipt/application reversal events, dunning/delivery tracking, statements, payment-plan execution/adjustment, metrics and workbench capability/tab exposure. | `#1031` |
| `1.6` | `2027-01-03` | Documented signed Projects project-billing/credit-note receiver, receipt idempotency mapping, tax calculation and acknowledgement contract. | `#1117` |
