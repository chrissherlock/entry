# ADR-0019: Receivables Debit Memos and Late Fees Are Source-Invoice Adjustments

- **Status:** Accepted & Implemented (API, service, Books posting, workbench, browser workflow acceptance and live Books reconciliation; keyboard/focus acceptance remains open)
- **Date:** 2026-12-20
- **Tracks:** [Issue #187](https://github.com/chrissherlock/entry/issues/187)
- **Related:** [ADR-0006](0006-control-account-enforcement-and-subledger-tie-out.md), [ADR-0010](0010-transactional-outbox-and-financial-event-delivery-lifecycle.md), [ADR-0013](0013-line-level-tax-classification-for-receivables.md), [ADR-0015](0015-effective-dated-tax-code-provenance.md), [ADR-0018](0018-shared-outbox-delivery-infrastructure.md)

## Context

Receivables' schema already recognises `DEBIT_MEMO` and `LATE_FEE`, but the service does not provide complete creation, approval and posting workflows for them. Existing calculations are inconsistent: the control-balance reconstruction treats these rows as positive receivables in their own right, aging omits them, and credit exposure counts only `INVOICE` rows.

Simply adding workflows around those rows would create a second receivable balance for what is economically an adjustment to an existing customer invoice. That creates a dangerous split-brain subledger: the original invoice can show one amount while a debit memo or fee appears as a separate amount, and reports can double-count or omit one side.

Entry is alpha software. We should establish the correct contract now rather than preserve an incomplete historical representation.

## Decision

### 1. One source invoice is the receivable aggregate

A debit memo or late fee is a separately numbered, immutable business document, but it is an adjustment component of one source invoice—not a second open item.

- Each `DEBIT_MEMO` and `LATE_FEE` must reference exactly one posted `INVOICE` in the same ledger and customer account.
- An adjustment cannot reference another adjustment, a credit memo, or an unposted/closed invoice.
- The source invoice is the sole operational receivable aggregate. Its `balance_cents` is the balance used for collection status, customer credit exposure and invoice-level outstanding amount.
- An adjustment document's `total_cents` records the immutable amount of that document. Its `balance_cents` is not an independently collectible balance and must never be summed into aging, exposure or control reconciliation.
- The adjustment document remains visible in invoice history and audit detail with its own identity, reason, lines, tax provenance, approval state, posting state, effective date and journal reference.

### 2. Books remains the accounting authority

Each approved adjustment is sent through the Receivables transactional outbox and shared dispatcher as a dedicated trusted Books event. The event identifies both the adjustment document and its source invoice. Books validates the payload, tax provenance, posting period, producer identity and semantic account roles, then derives journal lines from configured Posting Rules. Receivables never supplies raw debit/credit lines.

The adjustment changes the source invoice's operational balance only after a valid Books acknowledgement. The acknowledgement callback and outbox acknowledgement are committed in the same tenant-database transaction. The callback is idempotent: a replayed event cannot apply the adjustment twice. Pending, rejected, failed or dead-lettered adjustments do not change the posted source invoice balance.

### 3. Balance projection and reports

The source invoice balance is the operational projection of:

`posted invoice + posted debit memos + posted late fees - posted credit memos - posted cash applications - posted write-offs`

All amounts are integer cents. The projection must be reconstructible from immutable posted movements and agree with Books' AR control balance for the same ledger and as-of date.

- Aging presents the source invoice once. Adjustment documents are drill-down detail, not separate aging rows.
- Credit exposure counts the source invoice once. Pending adjustment commitments may be included only as a separately defined reservation; they must not be confused with posted exposure or added again after acknowledgement.
- Control-balance reconstruction attributes debit-memo and late-fee movements to the source invoice ID, never to the adjustment document ID.
- Cash applications and write-offs reduce the same source invoice aggregate only after Books acknowledgement.
- Disputes do not extinguish the balance.
- As-of reports include a movement only when its effective date and posting state qualify for the requested date. Later acknowledgements must not rewrite earlier as-of results.

Under the initial contract, debit memos and late fees inherit the source invoice due date, so the full aggregate is aged in that invoice's bucket. If a later policy introduces distinct adjustment due dates, the aging algorithm may retain due-date tranches internally, but their combined amount must still equal the one source-invoice balance and must not expose them as separate receivable documents.

### 4. Debit-memo workflow

Debit memos are created only against posted, open or partially paid source invoices. They carry line-level amounts and effective-dated tax-code provenance, use financial idempotency, maker/checker approval, the shared outbox, a dedicated Books event and post-acknowledgement source-balance projection. They cannot be created by setting a caller-controlled `invoice_type` on the ordinary invoice endpoint.

The preparer supplies the source invoice, a unique document number, reason and line descriptions, positive quantities in thousandths, integer-cent unit prices and tax codes. The extended line amount is calculated with deterministic integer half-up rounding and all three values are persisted and carried in the trusted Books event. The service resolves the source invoice in the authenticated ledger and customer context, validates eligibility and tax classification, persists the adjustment with zero document balance, and records the authenticated actor. The adjustment is then independently reviewable. A different authorised approver may approve or reject it; approval queues the trusted Books event, while rejection is terminal and leaves the source invoice balance unchanged.

### 5. Late-fee workflow

Late fees are assessed only by a deterministic server-side policy against an eligible posted source invoice. The immutable fee record stores the policy version and calculation inputs/results, including basis, rate or fixed amount, cap, effective date and tax treatment. A stable assessment identity prevents duplicate fees for the same invoice and policy period/event. A caller cannot supply an arbitrary amount or override the calculation.

The current policy contract supports `ONCE` and `MONTHLY` recurrence; `FIXED` and `RATE` calculations; an overdue-day threshold; an optional maximum fee; and a tax code resolved through Books' effective-dated tax history. A fee assessment stores the immutable policy ID/version, source balance basis, overdue-day count and assessment period. The stable policy code plus invoice and period form the uniqueness boundary, so publishing a new policy version cannot create a second fee for the same invoice and period. A changed source balance or inactive/replaced policy detected before commit causes assessment to fail and be recalculated. Assessment is always maker/checker approved and follows the same Books acknowledgement and source-invoice balance projection contract as a debit memo.

### 6. Schema and API enforcement

Database constraints and service validation both enforce source-invoice linkage and prevent adjustment chains. Ordinary invoice creation always creates `INVOICE`; document type is selected only through explicit domain operations. Books event allowlists and Posting Rules recognise the new adjustment events. Migration tooling rejects orphaned or invalid adjustment records with actionable diagnostics; it never silently deletes or reinterprets financial data.

## Operational workflows

The workflows below describe the implemented API/service and workbench contract. The user interface must preserve the same sequencing and must not offer a path that bypasses validation, idempotency, approval, Books posting or source-invoice aggregation.

### Debit memo: prepare, approve, post

```mermaid
flowchart TD
    A[Select posted source invoice] --> B{Same ledger and customer?}
    B -- No --> X[Reject request]
    B -- Yes --> C{Invoice eligible and outstanding?}
    C -- No --> X
    C -- Yes --> D[Enter reason, number and classified lines]
    D --> E[Validate amounts and effective-dated tax codes]
    E --> F[Persist debit memo with zero balance]
    F --> G[Pending approval]
    G --> H{Different authorised approver?}
    H -- No --> G
    H -- Reject --> R[Record rejection and audit]
    H -- Approve --> I[Write AR_DEBIT_MEMO_POSTED to outbox]
    I --> J[Shared dispatcher delivers to Books]
    J --> K{Valid Books acknowledgement?}
    K -- No / retryable --> J
    K -- Dead-letter --> L[Mark adjustment failed; source balance unchanged]
    K -- Yes --> M[Atomically acknowledge and mark adjustment posted]
    M --> N[Increase source invoice balance once]
    N --> O[Adjustment remains zero-balance detail]
```

The source invoice must be resolved server-side; a caller cannot nominate a different customer or ledger through the payload. The adjustment's own total and tax-classified lines are immutable once submitted for approval. Any correction after rejection is a new business document with a new idempotency key and document number, not an edit to a posted or rejected financial record.

### Late fee: configure, assess, approve, post

```mermaid
flowchart TD
    A[Authorised user creates policy version] --> B[Validate recurrence, threshold, method, cap and tax code]
    B --> C[Persist immutable policy version]
    C --> D[Select eligible posted source invoice and assessment date]
    D --> E[Resolve active policy version]
    E --> F[Read posted source balance and overdue days]
    F --> G{Threshold satisfied?}
    G -- No --> H[No fee assessed]
    G -- Yes --> I[Calculate fixed or rate fee; apply cap and tax]
    I --> J{Invoice, policy and period unique?}
    J -- No --> K[Reject duplicate assessment]
    J -- Yes --> L[Persist fee snapshot with zero balance]
    L --> M[Pending approval]
    M --> N{Different authorised approver?}
    N -- No --> M
    N -- Reject --> R[Record rejection; source balance unchanged]
    N -- Approve --> O[Write AR_LATE_FEE_POSTED to outbox]
    O --> P[Shared dispatcher delivers to Books]
    P --> Q{Valid Books acknowledgement?}
    Q -- Retryable --> P
    Q -- Dead-letter --> S[Mark adjustment failed; source balance unchanged]
    Q -- Yes --> T[Atomically acknowledge and mark fee posted]
    T --> U[Increase source invoice balance once]
```

Policy creation and assessment are distinct operations. Assessment snapshots the policy version and its calculation basis; later policy changes do not rewrite an existing assessment. Duplicate prevention uses the stable policy code, source invoice and assessment period, so changing the policy version does not permit a second charge for the same period. A stale assessment basis must be recalculated rather than approved against changed source data.

### Adjustment posting and balance ownership

```mermaid
sequenceDiagram
    participant AR as Receivables
    participant DB as Receivables tenant DB
    participant O as Shared outbox dispatcher
    participant B as Entry.Books

    AR->>DB: Persist adjustment (balance = 0), approval and outbox atomically
    O->>DB: Claim eligible event with fenced lease
    O->>B: Submit trusted adjustment event
    B->>B: Validate source invoice, tax and Posting Rules
    B-->>O: Valid journal acknowledgement + journalEntryId
    O->>DB: Begin acknowledgement transaction
    O->>DB: Fence and acknowledge outbox event
    O->>DB: Mark adjustment posted and increment source invoice once
    O->>DB: Commit
    Note over DB: Adjustment balance remains zero
```

The source invoice update is conditional on the adjustment still being in its pending-posting state. The adjustment total is read from the persisted tenant database, not trusted from an acknowledgement payload. The acknowledgement and source-balance projection share the transaction with the fenced outbox acknowledgement. If the transaction rolls back, neither the acknowledgement nor the source-balance increment is committed; a later delivery can safely retry. A duplicate acknowledgement cannot pass the state guard and cannot increment the source balance again.

### Source-invoice balance and reporting projection

```mermaid
flowchart LR
    I[Posted invoice] --> S[Single source invoice aggregate]
    D[Posted debit memo] -->|movement attributed to source invoice ID| S
    L[Posted late fee] -->|movement attributed to source invoice ID| S
    C[Posted credit memo] -->|reduces source invoice| S
    P[Posted cash application] -->|reduces source invoice| S
    W[Posted write-off] -->|reduces source invoice| S
    S --> B[One operational balance]
    B --> A[Aging: one source-invoice row]
    B --> E[Credit exposure: count once]
    B --> R[Control-balance reconciliation]
    D -.-> H[Adjustment detail and audit history]
    L -.-> H
```

Approved-but-not-yet-posted adjustments may be included in credit exposure as pending commitments. They are not part of the posted source balance. Once Books acknowledges an adjustment, its pending commitment is removed in the same transition in which the source invoice balance increases. This hand-off prevents both omission and double counting, including where a receipt settles the source invoice while an approved adjustment is awaiting posting.

### Adjustment lifecycle states

```mermaid
stateDiagram-v2
    [*] --> PendingApproval: create and validate
    PendingApproval --> Rejected: authorised rejection
    PendingApproval --> PendingPosting: authorised approval / outbox event
    PendingPosting --> Posted: valid Books acknowledgement
    PendingPosting --> Failed: terminal delivery failure / dead-letter
    Rejected --> [*]
    Posted --> [*]
    Failed --> [*]
```

A retryable delivery failure leaves the adjustment pending posting and eligible for retry; it is not a business rejection. A terminal dead-letter outcome marks the adjustment failed. Neither rejected nor failed adjustments change the source invoice balance. Posted adjustment documents are immutable financial history; subsequent correction must use a separately authorised reversing/crediting workflow rather than mutating the posted document.

## Consequences

- A source invoice has one authoritative operational balance regardless of how many debit memos, late fees, credits, payments or write-offs affect it.
- Adjustment documents remain independently identifiable and auditable without becoming independently collectible balances.
- Aging, exposure and Books control reconciliation share a common source-invoice identity and can be tested for cent-level agreement.
- The API, schema, Books event validation/posting rules, approval workflow, audit trail, exposure/aging/control-balance projection and service/Books regression tests are implemented. PR #207 adds the debit-memo composer, late-fee policy/assessment workspace, adjustment detail and approval/rejection queue. PRs #218 and #224 add real-browser acceptance for debit-memo preparation, maker/checker approval, late-fee policy/assessment, Books acknowledgement, rejection and role-specific visibility. PR #225 extends the real-Books integration scenario through partial/full cash applications and partial/final write-offs, then verifies the per-tenant Books AR control tie-out to the cent. These merged tests establish the core interactive and accounting paths; they do not by themselves establish keyboard-only/focus-order acceptance.
- Late-fee policy configuration is an explicit domain dependency; no ad hoc fee calculation is permitted.
- The source invoice remains the sole balance-bearing aggregate. The adjustment document's zero balance is a database-enforced invariant, not a UI convention.


## Verification and acceptance status

The workbench implementation is tracked in [PR #207](https://github.com/chrissherlock/entry/pull/207). Browser workflow evidence is in [PR #218](https://github.com/chrissherlock/entry/pull/218) and [PR #224](https://github.com/chrissherlock/entry/pull/224); live Books reconciliation evidence, including cash applications and write-offs, is in [PR #225](https://github.com/chrissherlock/entry/pull/225). Issue [#187](https://github.com/chrissherlock/entry/issues/187) remains open only for the remaining acceptance items identified below.

Automated service and API regression coverage includes:

- Multiple debit memos and monthly late fees against one source invoice, with a rejected adjustment that does not change the source balance.
- Mixed taxable and GST-free debit-memo lines, persisted quantity/unit-price detail and integer-cent quantity extension rounding.
- Maker/checker rejection of self-approval and self-rejection for adjustments, credit memos and write-offs.
- Multiple partial credit memos, multiple posted receipts and partial cash applications, and multiple approved write-offs against the same source invoice.
- Pending adjustment commitments versus acknowledged source-invoice balance, and exclusion of unapplied receipt cash from AR exposure.
- As-of aging and reconstructed Books control balance before and after later postings; the source-invoice subledger, aging and control reconstruction are asserted to the cent. PR #225 also exercises the combined multi-adjustment scenario against the actual Books API, inspects persisted journals for invoices, debit memos, late fees, credits, cash receipt/application, bad-debt provision and write-offs, and verifies each tenant's final Books AR control balance equals the Receivables source-invoice projection with zero variance.
- API capability and role-gate checks: billing clerks cannot create policy versions or approve adjustments; approvers cannot prepare debit memos or assess fees.

The browser workflow tests establish source-invoice selection, debit-memo composition/review, late-fee policy creation and assessment, independent approval, rejection reason handling, Books acknowledgement and role-specific visibility. The remaining UI acceptance item is an explicit keyboard-only/focus-order review of the adjustment workspace and its forms (including visible focus, logical tab order, focus handling when opening/closing review and rejection panels, and keyboard operation of the approval queue). Do not close #187 or describe the UI as fully accepted until that final accessibility evidence is recorded.
