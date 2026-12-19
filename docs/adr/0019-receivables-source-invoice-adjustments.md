# ADR-0019: Receivables Debit Memos and Late Fees Are Source-Invoice Adjustments

- **Status:** Accepted & Implementing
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

### 5. Late-fee workflow

Late fees are assessed only by a deterministic server-side policy against an eligible posted source invoice. The immutable fee record stores the policy version and calculation inputs/results, including basis, rate or fixed amount, cap, effective date and tax treatment. A stable assessment identity prevents duplicate fees for the same invoice and policy period/event. A caller cannot supply an arbitrary amount or override the calculation.

The current policy contract supports `ONCE` and `MONTHLY` recurrence; `FIXED` and `RATE` calculations; an overdue-day threshold; an optional maximum fee; and a tax code resolved through Books' effective-dated tax history. A fee assessment stores the immutable policy ID/version, source balance basis, overdue-day count and assessment period. The stable policy code plus invoice and period form the uniqueness boundary, so publishing a new policy version cannot create a second fee for the same invoice and period. A changed source balance or inactive/replaced policy detected before commit causes assessment to fail and be recalculated. Assessment is always maker/checker approved and follows the same Books acknowledgement and source-invoice balance projection contract as a debit memo.

### 6. Schema and API enforcement

Database constraints and service validation both enforce source-invoice linkage and prevent adjustment chains. Ordinary invoice creation always creates `INVOICE`; document type is selected only through explicit domain operations. Books event allowlists and Posting Rules recognise the new adjustment events. Migration tooling rejects orphaned or invalid adjustment records with actionable diagnostics; it never silently deletes or reinterprets financial data.

## Consequences

- A source invoice has one authoritative operational balance regardless of how many debit memos, late fees, credits, payments or write-offs affect it.
- Adjustment documents remain independently identifiable and auditable without becoming independently collectible balances.
- Aging, exposure and Books control reconciliation share a common source-invoice identity and can be tested for cent-level agreement.
- The API, schema, Books event validation/posting rules, approval workflow, audit trail, exposure/aging/control-balance projection and service/Books regression tests are implemented on the tracked branch. The workbench UI for creating debit memos and administering/assessing late fees remains follow-up work; the manual must continue to identify this as API-only until those screens exist.
- Late-fee policy configuration is an explicit domain dependency; no ad hoc fee calculation is permitted.
