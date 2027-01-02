# Projects-to-Books Project Cost and WIP Business Contract

| Attribute | Decision |
|---|---|
| Contract owner | Entry.Projects (business facts) and Entry.Books (accounting interpretation and posting) |
| Scope | Projects-originated project-cost attribution, billable cost-WIP lifecycle, and percentage-of-completion (PoC) period valuation |
| Governing issue | [#1181](https://github.com/chrissherlock/entry/issues/1181), AC-02 |
| Shared protocol | [ADR-0037](../adr/0037-independent-business-event-and-security-envelope-versioning.md) |
| Status | Normative contract decision for AC-02; runtime adoption and conformance evidence belong to AC-03 |
| Last updated | 2027-01-01 |

## 1. Authority and non-negotiable rules

1. Projects owns project/WBS identity, cost attribution, project cost treatment, billable-WIP state, and the source facts supporting a PoC valuation.
2. Books owns account mapping, recognition policy enforcement, period controls, journal construction, posting, and control-account balances.
3. Projects publishes business facts. It never supplies journal lines, debit/credit account IDs, arbitrary account roles, or instructions to mutate Books-private state.
4. A cost may enter Books' project-cost/CIP accounting exactly once. A Projects attribution must not recognise a supplier invoice, inventory issue, payroll cost, equipment charge, or other source cost a second time.
5. CIP, billable cost WIP, and PoC contract assets/liabilities are distinct accounting balances. They must not share a generic "WIP recognised" event or control balance.
6. A metric, forecast, EVM calculation, percentage-complete estimate, or unapproved workpaper is not a recognition decision and must not cause a Books journal.
7. Every event is attributable to its initiating human or explicit system principal through the approved cross-module provenance/security contracts. The initiating principal is not redefined by this contract.

## 2. AC-02.1 — Project-cost allocation business fact

### 2.1 Meaning

The canonical meaning of `PROJECT_COST_ALLOCATED` is **the attribution of an already-recognised source cost to one Projects project/WBS cost object and its approved accounting treatment**. It is not the initial recognition of cash, a supplier liability, payroll, inventory consumption, or a generic new expense.

The source cost must already have an authoritative source record and a Books-recognised source posting (or an explicitly approved Books source-recognition command). The allocation references that source; it does not recreate its credit leg.

The Projects-owned `project_cost_entries` row is the operational attribution record. It is not, by itself, evidence that a supplier, employee, inventory item, or cash transaction has been recognised in Books.

### 2.2 Books treatment

- Books validates the source record/posting reference, amount, currency, project/WBS scope, and permitted cost treatment.
- Where reclassification is required, Books derives the reclassification from its own account mapping and source journal. The balancing credit is the original source-cost account (or a Books-controlled clearing/reclassification account), **not cash, bank, AP, inventory, or payroll liability a second time**.
- If the source cost is already in the correct natural account and only project/WBS dimensions are missing, Books applies the supported dimensional attribution without creating a duplicate economic cost.
- For an approved capitalisable WBS cost, Books may reclassify the eligible source cost to the Projects-owned CIP control account. For immediate-expense treatment, it remains an expense and is assigned the Projects/WBS dimension. The CapEx gate is effective-dated and non-retroactive; abnormal rework/spoilage remains expensed.
- Books rejects an allocation whose source posting cannot be found, whose source amount/currency does not match, whose source was already fully allocated, or whose project/WBS/treatment is invalid.

### 2.3 Required business data

The v2 business payload must identify: `projectId`, `wbsElementId`, `costEntryId`, `costType`, `effectiveTreatment`, positive integer `amountCents`, `currency`, `effectiveDate`, `sourceModuleKey`, `sourceRecordRef`, `sourceBooksEventId` or other immutable Books source-posting reference, and a stable allocation identity/revision. These are business references, not authority claims. Tenant and authenticated producer/principal identity come from the trusted security context, never caller-supplied payload fields.

The v1 payload currently emitted by `recordCostEntry()` lacks source-posting identity and currency. It therefore does **not** satisfy this approved business contract and must not be treated as a conformant financial posting merely because its current receiver handler can build a journal. AC-03 must adopt the v2 contract and remove the duplicate-credit behaviour before the path is declared conformant.

### 2.4 Explicit exclusions

- Payables supplier-invoice line attribution is delivered by #1115 through the accepted Payables→Projects cost contract; it supplies source evidence to `PROJECT_COST_ALLOCATED` v2 without changing Books ownership of AP posting and reclassification.
- Stock material request and actual issue/return cost attribution is delivered by #1116 through the signed Projects↔Stock contract; it supplies source-linked Stock COGS evidence to `PROJECT_COST_ALLOCATED` v2 without changing Books ownership of inventory/COGS posting and reclassification.
- Assets/CIP commissioning remains owned by #1114.
- Payroll source-cost attribution remains with its owning Payroll integration.
- These hand-offs may supply source evidence to a Projects cost attribution, but this contract does not take ownership of their producer workflows or duplicate their source postings.
- Caller-selected GL account IDs, debit/credit legs, journal lines, or arbitrary source-account overrides are forbidden.

## 3. AC-02.2 — WIP business facts and recognition triggers

The name `PROJECT_WIP_RECOGNIZED` is **not approved as a canonical business event**. It conflates three different accounting facts. Its existing Books handler/schema is receiver-only vocabulary and must not be activated as a producer contract.

### 3.1 Capital work in progress (CIP)

CIP is an asset classification of eligible project costs, not a second recognition of those costs. A qualifying cost is classified to CIP when its source cost is attributed to a WBS element whose CapEx gate was approved before the cost's effective date and the cost meets the applicable recognition criteria. Costs incurred before approval, research/pre-feasibility costs, abnormal rework and other ineligible costs remain expensed. CIP commissioning/transfer to a fixed asset is a separate Projects-to-Assets interaction under #1114.

There is no separate `PROJECT_WIP_RECOGNIZED` event for CIP.

### 3.2 Client billable cost WIP — accumulation and release (cost-based WIP)

For contracts using a cost-accumulation model, the source fact is the eligible, unreleased direct cost incurred for the customer contract. The contract must define the approved cost categories, recoverability/billability and any abnormal-cost exclusions.

- `PROJECT_BILLABLE_WIP_ACCUMULATED` records the eligible cost entering the billable WIP asset, linked to its original source cost and project/WBS.
- `PROJECT_BILLABLE_WIP_RELEASED` releases the previously accumulated cost when the corresponding work is billed/accepted or otherwise meets the approved release trigger. It must reference the accumulated source facts and cannot release more than the remaining unreleased balance.
- A bill/invoice event is not a second cost accumulation. The Receivables invoice creation/acknowledgement hand-off is implemented and verified under #1117 as a separate signed HTTP contract.
- Unbillable, abnormal, impaired or unrecoverable amounts are written down through an explicit Books-approved expense treatment, not silently left in WIP.

### 3.3 Over-time revenue recognition — PoC valuation

For a contract that qualifies for over-time recognition and uses an approved cost-to-cost input method, Projects prepares a period-end valuation from an approved measurement date, transaction price, eligible costs incurred to date, and current estimated total cost. The measure excludes costs that do not depict progress (including abnormal waste/rework and, where applicable, significant uninstalled materials). EVM metrics alone are not sufficient evidence.

- `PROJECT_POC_REVALUED` is the period valuation fact. It carries project/contract identity, valuation period and as-of date, approved measurement method, cumulative eligible cost, estimated total cost, transaction price, cumulative earned revenue, cumulative billings, and the derived per-project closing contract-asset or contract-liability position.
- Books independently validates the calculation inputs and derives the journal for the **period movement** from the prior accepted closing position; it does not repost cumulative revenue each period.
- Underbilling/contract asset and overbilling/contract liability are maintained separately per contract/project. They are never netted across projects or contracts.
- The event is not a Receivables invoice and does not itself create a customer invoice. Tax invoicing and collections remain in Receivables.

A project may use the cost-WIP accumulation model or the PoC revenue-recognition model for a given contractual performance obligation as defined by its approved accounting policy. The two models cannot recognise the same underlying cost/revenue twice. Any mixed arrangement must identify disjoint obligations/cost populations and an explicit policy.

### 3.4 Recognition approval and persistence

A WIP/PoC valuation is publishable only after Projects persists an immutable period workpaper/snapshot, validates the approved method and source population, records the authorised reviewer/initiating principal, and creates a durable outbox fact in the same transaction. Re-running the calculation without a changed approved valuation must not create a new accounting effect. The existing EVM/PoC endpoint is metrics-only and does not meet this trigger.

## 4. AC-02.3 — Scope, identity, currency and precision

Every business fact is scoped to exactly one tenant, entity, book, ledger, project and (where applicable) WBS element.

- Tenant identity and producer/principal are derived from authenticated security context and provenance; they are not trusted from payload fields.
- `projectId` and `wbsElementId` must resolve within the same tenant and project. The project's owning entity/book and the receiver ledger mapping must agree; no implicit default ledger or cross-entity/book fallback is permitted.
- `effectiveDate` is an ISO calendar date and determines accounting-period eligibility. A valuation also carries an explicit `asOfDate` / valuation period.
- `currency` is an ISO 4217 code and must match the book's configured transaction/functional-currency treatment. Amounts are positive safe integers in the currency's supported minor unit. The current `amountCents` representation is valid only for currencies supported at two decimal places; zero-/three-decimal or unsupported currency exponent cases must be rejected until the contract/schema explicitly supports them. No floating-point amounts or silent rounding.
- All percentage/rate calculations use integer-scaled basis points or rational integer arithmetic with an explicitly approved rounding rule (half-up at the final minor-unit boundary). Books independently verifies that journal debits and credits balance in the book's functional currency.
- Missing, inconsistent or mismatched scope is a permanent rejection, not a defaulting opportunity.

## 5. AC-02.4 — Durable acknowledgement and correlation

The source event identity, Projects outbox identity, Books inbox/event identity and resulting journal identity are distinct and durably correlated.

- `PENDING` means the source fact is durably recorded but no final Books outcome is known.
- `ACCEPTED` means Books has committed the inbox/idempotency record and all required journal/control-balance effects in one transaction. An HTTP success before that commit is not an acceptance.
- `REJECTED` means Books has durably recorded a non-retryable business/schema/scope rejection with a stable machine-readable code and reason. It has no journal effect.
- Transient delivery/availability failures remain retryable and do not become permanent business rejection.
- Acknowledgement records include the source event ID, stable idempotency key, event type/version, Books event/inbox ID, journal entry ID when a journal was created, outcome, rejection code when applicable, and commit/processed timestamp.
- Receiver-commit/lost-ack recovery returns the original committed outcome for the same event identity. Acknowledgements must never be correlated by project ID or amount alone.

## 6. AC-02.5 — Idempotency and retry

Idempotency is based on immutable business-operation identity, not a random delivery attempt.

- Cost allocation key: tenant + entity + book + ledger + source posting identity + project/WBS allocation identity + allocation revision.
- Billable WIP accumulation/release key: tenant + book/ledger + source cost identity + WIP operation type + operation revision.
- PoC valuation key: tenant + book/ledger + project/contract + valuation period + approved valuation revision.
- The receiver uniqueness boundary includes the authenticated producer, exact event type/version and ledger scope.
- Same key and same canonical payload hash returns the original outcome and causes no additional journal effect.
- Same key with a different payload hash is a permanent conflict (HTTP 409 or the canonical equivalent); it must never be treated as a successful replay.
- Concurrent same-key requests serialize on the uniqueness boundary. One request commits; the others return the same committed outcome. No second journal entry or duplicate state transition is permitted.
- Retry uses the original immutable event and idempotency key. A changed business fact requires a new correction/revision identity; it must not be smuggled through a retry.
- Only transport/transient receiver failures are retried automatically. Schema, authority, source mismatch, period-lock and business-eligibility failures are permanent until a new corrected fact is authorised.

## 7. AC-02.6 — Correction and reversal

Accepted source facts and Books journals are immutable. Corrections are compensating facts linked to the original; neither Projects nor Books edits or deletes the original record.

- A correction identifies the original source event, Books event and journal (when present), correction reason, correction sequence/revision, effective date, and the replacement fact or reversal amount.
- A full reversal cannot exceed the remaining unreversed amount. A partial reversal records the exact amount and leaves the residual balance explicit.
- A replacement allocation is a new fact linked to the reversed/superseded fact. Repeated delivery of the same correction is idempotent; a second distinct correction must reference the latest accepted revision.
- If the original has not been accepted by Books, Projects may cancel/supersede it only through the durable outbox cancellation protocol; it must not mutate an event already in flight.
- If the original is posted, Books creates the compensating journal under its own reversal rules. A locked period is not bypassed: the correction is posted in the next permitted period with the original effective date and adjustment date both retained.
- Reversing a cost allocation restores the source cost to its prior classification; it does not reverse the original supplier payment, payroll liability or stock movement.
- PoC corrections recalculate the cumulative closing position and post only the delta from the last accepted closing position. Prior period valuations remain auditable.

## 8. AC-02.7 — Projects-to-Books reconciliation

Reconciliation is performed per tenant/entity/book/ledger/currency and as-of date, with project/WBS detail and distinct accounting populations.

1. **Allocated source costs:** the Projects eligible allocated-cost balance equals the Books project/WBS-attributed source-cost balance for the same source population, after accepted corrections/reversals. A source cost can be allocated only once across all Projects allocations.
2. **CIP:** Books' Projects-owned CIP control balance equals approved, eligible capitalised project costs less commissioning transfers, write-downs and reversals. Ordinary OPEX and billable cost WIP are excluded.
3. **Billable cost WIP:** Books' billable WIP asset equals accumulated eligible costs less accepted releases and write-downs. Billed/released costs are not left in the WIP balance.
4. **PoC:** for each contract/project, Books' contract-asset balance and contract-liability balance agree to the accepted cumulative earned-revenue-versus-billings position. Assets and liabilities are not netted across contracts.
5. **Delivery status:** pending, retryable, rejected and accepted-but-unreconciled events are separately reported. A pending event is not silently included in the posted Books balance. Stale/unavailable Books snapshots and scope mismatches are explicit indeterminate/mismatch outcomes, never treated as zero.
6. **Control:** Projects obtains Books-owned control balances through the approved #1119 query/bridge. Projects does not query Books-private tables or infer GL balances from its own outbox.

The reconciliation response includes scope, as-of date, source and Books balances, currency, accepted/pending/rejected counts and amounts, variance, last successful Books snapshot/commit time, and an explicit status (`RECONCILED`, `PENDING`, `MISMATCH`, or `UNAVAILABLE`).

## 9. Canonical event disposition

| Event | Contract decision | Producer/receiver treatment |
|---|---|---|
| `PROJECT_COST_ALLOCATED` v1 | Superseded; its payload does not identify the source posting and its current receiver's cash/AP credit semantics are not acceptable. | Do not declare conformant. Replace with the v2 source-linked attribution contract before production posting. |
| `PROJECT_COST_ALLOCATED` v2 | Approved project/WBS attribution of a previously recognised source cost. | Projects producer; Books validates source and derives any required reclassification. |
| `PROJECT_WIP_RECOGNIZED` v1 | Rejected as an ambiguous umbrella event. | Keep receiver-only/deprecated; no Projects producer. |
| `PROJECT_BILLABLE_WIP_ACCUMULATED` v1 | Approved cost-WIP accumulation fact. | Projects producer after durable eligible source-cost/WIP snapshot; Books derives asset recognition. |
| `PROJECT_BILLABLE_WIP_RELEASED` v1 | Approved release of previously accumulated cost WIP. | Projects producer linked to accumulated source facts; Books derives release/COGS treatment. |
| `PROJECT_POC_REVALUED` v1 | Approved period-end PoC valuation fact. | Projects producer after approved persisted workpaper; Books posts period delta. |
| CIP commissioning | Not a WIP-recognition event. | Separate Projects-to-Assets hand-off #1114. |
| Customer invoicing | Not a WIP-recognition event. | Verified separate Projects-to-Receivables hand-off #1117; does not emit project revenue-recognition events. |

Event `eventVersion` and security-envelope version remain independent, as required by ADR-0037. The v2 cost payload and new event families require exact immutable Books schema registrations and positive/negative contract tests before activation. No generic schema fallback is permitted.

## 10. AC-03 implementation boundary

AC-02 approves business meaning only. AC-03 must implement and prove the following without broadening this issue into the separately owned hand-offs:

- replace the non-conformant cost v1 payload/receiver treatment with the source-linked v2 contract;
- ensure Books never duplicates the source cash/AP/inventory/payroll recognition;
- keep `PROJECT_WIP_RECOGNIZED` inactive and register only the distinct approved WIP event families;
- persist approved WIP/PoC workpapers and outbox facts atomically;
- enforce scope, currency, source-reference, idempotency, correction and receiver commit semantics;
- prove the mounted producer → shared outbox → Books HTTP receiver path and exact reconciliation.

No producer or receiver is to be marked conformant from a schema registration, direct service call, handler existence, or documentation alone.
