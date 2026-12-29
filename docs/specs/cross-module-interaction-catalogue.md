# Cross-Module Business Interaction Catalogue

- **Status:** Proposed — initial architecture baseline; inventory incomplete
- **Version:** 0.1.0
- **Date:** 2026-12-29
- **Owner:** Entry cross-module integration architecture
- **Tracks:** [#1109 — Establish the canonical cross-module business interaction catalogue](https://github.com/chrissherlock/entry/issues/1109)
- **Related:** [#1041](https://github.com/chrissherlock/entry/issues/1041), [#1045](https://github.com/chrissherlock/entry/issues/1045), [#1104](https://github.com/chrissherlock/entry/issues/1104), [#1102](https://github.com/chrissherlock/entry/issues/1102), [#1103](https://github.com/chrissherlock/entry/issues/1103), #129

> This document establishes the proposed canonical model and entry format. It is not yet a complete inventory and does not authorise implementation or migration. AC-01 in #1109 owns evidence-backed inventory completion. Security semantics remain owned by #1104; shared initiating-principal provenance by #1102; shared audit/provenance by #1103.

## 1. Purpose

Entry modules must collaborate without depending on each other's private workflows, database schemas, internal services or accounting implementation. They do so through published business interactions: facts, requests, information queries and outcomes.

This catalogue is the business-facing source of truth for those interactions. It describes what an interaction means, who owns its contract, what the producer must supply, what the receiver must validate and what result is observable. Technical registries, API routes, event envelopes and dispatchers implement or transport these contracts; they do not replace the business definition.

## 2. Normative principles

1. **Business intent, not receiver internals.** A producer MUST express a business fact or request. It MUST NOT prescribe the receiver's private implementation or data model.
2. **Receiver autonomy.** A receiver owns its internal validation, policy, processing and persistence, and MUST independently decide whether to accept a request or event.
3. **Explicit interaction type.** Every interaction MUST be classified as an event, command, query, acknowledgement/result or a justified alternative.
4. **One canonical meaning.** The same business fact or capability MUST NOT acquire multiple competing meanings or parallel contracts without a documented reason and an owned convergence plan.
5. **No arbitrary accounting instructions from subledgers.** A producer MUST NOT instruct Books to post arbitrary debit/credit account numbers. Books owns journal construction, chart-of-accounts mapping, period controls and posting authority.
6. **Stable published contracts.** Interactions MUST be versioned, owned, documented and testable independently of internal module implementation.
7. **Security is orthogonal but mandatory.** Authentication, initiating-principal provenance, delegation and receiver authorisation MUST be defined by the applicable security contract; transport authentication alone is not a business contract.
8. **Observable outcomes.** Acceptance, rejection, retryability, idempotency and reconciliation outcomes MUST be explicit.
9. **Distinct responsibilities remain distinct.** Similar transport does not justify collapsing distinct business facts or domain records into one generic operation.
10. **Consolidate genuine duplication.** Duplicated or fragmented implementations MUST be identified, tracked and converged where semantics are genuinely the same. Each independently actionable remediation stream receives its own issue after duplicate search and canonical issue-standard review.

## 3. Interaction taxonomy

| Type | Meaning | Producer/consumer expectation |
|---|---|---|
| Business event | A business fact has occurred or a state transition has been committed. | Producer reports the fact; consumer decides what it means locally. |
| Command | A request for a receiver to perform a defined action. | Receiver validates authority and preconditions before acting; response describes outcome. |
| Query | A request for information without requesting a business-state mutation. | Receiver controls disclosure and returns a defined information contract. |
| Acknowledgement/result | A receiver's outcome for a previously submitted interaction. | Correlates to the originating interaction and distinguishes accepted, rejected, pending and retryable outcomes. |
| Notification | A delivery signal that may prompt follow-up but is not itself proof that a business effect completed. | Must not be mistaken for a committed business fact. |
| Transport/security envelope | Metadata and proofs needed to deliver and protect an interaction. | Carries the interaction; does not redefine its business meaning or grant business authority. |

An interaction can have a request and a resulting event, but those are separate catalogue entries where they have distinct semantics. A command is not renamed as an event merely because it is delivered through an outbox.

## 4. Canonical catalogue entry

Every interaction entry must include:

- **Canonical ID and name:** Stable identifier and human-readable name.
- **Contract type:** Event, command, query, acknowledgement/result or justified alternative.
- **Business meaning:** What happened or what is being requested, stated without implementation detail.
- **Producer / consumer:** Owning module(s), including whether there are multiple legitimate consumers.
- **Contract owner:** Accountable owner for semantics, schema and lifecycle.
- **Trigger and preconditions:** Business conditions that permit emission or invocation.
- **Required business facts:** Required fields, types, units, identifiers, scope and semantic constraints. Do not include receiver-private implementation fields.
- **Producer responsibilities:** Validation and durable capture that must occur before publishing.
- **Receiver responsibilities:** Independent validation, authorisation, business processing and persistence.
- **Authority requirements:** Link to applicable authentication, principal, delegation and authorisation contract; identify initiating principal and service-owned/system cases.
- **Delivery semantics:** Synchronous/asynchronous, ordering, idempotency, retry, replay and recovery rules.
- **Outcome contract:** Acknowledgement, correlation, errors, retryability and reconciliation behaviour.
- **Version / lifecycle:** Current version, compatibility policy, deprecation and replacement.
- **Implementation mapping:** Source paths, registry entry, schema/API, dispatcher/receiver and tests.
- **Status / evidence:** Proposed, implemented, verified, deprecated or retired; evidence and known gaps.
- **Related work:** Owning issue(s), dependencies and approved remediation issues.

## 5. Responsibility boundary

A producer owns the truth of the business fact it publishes and the validity of its own business workflow. A receiver owns the decision and effect within its module. Neither side may silently transfer its responsibility to the other.

For a Books posting interaction:
- The source module supplies the business event and sufficient facts to identify its meaning and scope.
- Books validates the event, resolves its own ledger/accounting policy and creates the journal under Books-owned controls.
- The producer does not choose arbitrary GL accounts or depend on Books' journal tables, internal service methods or UI workflow.
- A Books acknowledgement identifies the processing outcome and stable correlation to the source interaction; it does not imply unrelated downstream settlement.

## 6. Illustrative example — Receivables cash receipt

The following is a business-level illustration, not a complete normative event schema.

### 6.1 Customer funds received

- **Canonical event:** `AR_CASH_RECEIVED`
- **Type:** Business event.
- **Producer:** Receivables.
- **Consumer:** Books (and any other explicitly registered consumers).
- **Meaning:** Receivables has recorded a customer funds receipt.
- **Business facts:** Receipt identity, customer identity where known, amount and currency, receipt date, method/reference, entity and ledger context, correlation and idempotency identifiers.
- **Producer responsibility:** Validate and durably record the receipt under Receivables workflow and permissions.
- **Receiver responsibility:** Books independently validates the event and applies its configured accounting treatment.
- **Explicit non-contract:** The event does not tell Books which GL accounts to debit or credit and does not expose Books' journal implementation.

### 6.2 Receipt allocated to debt

- **Canonical event:** `AR_CASH_APPLIED`
- **Type:** Business event.
- **Producer:** Receivables.
- **Consumer:** Books.
- **Meaning:** Previously recorded customer funds have been applied to identified receivable debt/invoice(s).
- **Business facts:** Receipt identity, application identity, invoice/debt identity, applied amount, date, customer, entity and ledger context.
- **Producer responsibility:** Validate allocation against Receivables' outstanding debt and receipt balance.
- **Receiver responsibility:** Books applies the corresponding accounting treatment under its own rules.

### 6.3 Bank settlement

Bank settlement is a separate business fact and must not be inferred solely from the receipt or its allocation. Treasury's settlement/reconciliation interaction(s) must be separately catalogued with their own source facts, authority and receiver outcomes.

## 7. Inventory status

The inventory is deliberately marked incomplete until AC-01 in #1109 has traced all source, registry, API/event, scheduled and recovery paths.

| Producer | Consumer | Known interaction family / path | Current evidence status |
|---|---|---|---|
| Receivables | Books | AR business events including `AR_CASH_RECEIVED`, `AR_CASH_APPLIED` and invoice/adjustment posting events | Partial source evidence; full event inventory and contract reconciliation pending |
| Payables | Books | AP invoice/payment-related event paths | Registry/source reconciliation pending |
| Assets | Books | Asset acquisition, depreciation and disposal posting paths | Registry/source reconciliation pending |
| Investments | Books | Investment accounting event paths | Registry/source reconciliation pending |
| Projects | Books | Project costing/WIP event paths | Registry/source reconciliation pending |
| Loans | Books | Current producer events: `LOAN_OPENING_RECORDED`, `LOAN_REPAYMENT_POSTED`, `LOAN_INTEREST_ACCRUED`, `LOAN_LIABILITY_RECLASSIFIED`, `LOAN_MODIFIED_OR_EXTINGUISHED`; `LOAN_INTEREST_ADJUSTED` is handler-only. | First three events have current Books paths; the two reclassification/modification events are emitted and allowlisted but lack a Books event-specific line builder/default posting mapping in inspected source. | #1112 owns the two producer/consumer gaps; current tests cover interest/repayment dispatch, not reclassification/modification dispatch. |
| Leasing | Books | Lease commencement/remeasurement/periodic posting paths | Registry/source reconciliation pending |
| Treasury | Books | Current events include `TREASURY_OPENING_RECORDED`, `TREASURY_BANK_FEE_POSTED`, `TREASURY_INTEREST_EARNED`, `TREASURY_TRANSFER_SETTLED`, `TREASURY_AR_RECEIPT_SETTLED`, `TREASURY_AP_PAYMENT_SETTLED` and `TREASURY_AP_PAYMENT_RETURNED`. | Treasury outbox dispatches to Books; AR/AP settlement events have fixed Books-owned posting contracts. `TREASURY_AR_RECEIPT_SETTLED` references an already-posted AR_CASH_RECEIVED event and independently validates its source journal, amount, currency and control-account ownership. | `apps/treasury/service.js`; `apps/treasury/outbox-dispatcher.js`; `src/models/accounting/ledger-events.js`; ADR-0016; ADR-0027. |
| Stock | Books | Direct inventory command and consumables outbox paths | Hybrid path known; detailed interaction mapping pending |
| Payroll | Books / Leasing | Durable Books posting command and Leasing acknowledgement outbox | Hybrid path known; detailed interaction mapping pending |
| All modules | Other modules | Queries, commands, acknowledgements, callbacks, scheduled/recovery paths | Inventory not complete |

This table is an initial discovery aid, not a claim of completeness or conformance. Exact canonical event/command names, schemas, all consumers and all execution paths must be verified from source and tests before the catalogue is treated as complete.

## 8. Relationship to technical registries and security

- `src/models/shared/cross-module-contracts.js` is the existing technical module-role/contract registry. It must map to canonical catalogue entries; a role such as `trusted_events` or `hybrid` is not a substitute for listing the individual business interactions.
- `docs/specs/cross-module-contract-conformance.md` defines technical envelope, producer trust and delivery conformance. It must link each tested contract to the catalogue.
- #1104 defines authentication, identity, delegation and receiver-side authorisation. Each catalogue entry must reference the applicable security requirements without duplicating or redefining them.
- #1102 defines durable initiating-principal provenance.
- #1103 defines shared audit/provenance. Domain-specific operational records remain owned by their modules and are not indiscriminately removed.

## 9. Contract lifecycle and change control

1. A new or changed interaction requires a catalogue entry before implementation.
2. Producer and receiver owners review business meaning, responsibility boundaries, schema and failure semantics.
3. Security and provenance requirements are reviewed against #1104, #1102 and #1103.
4. Contract changes include producer/receiver conformance tests and compatibility impact.
5. Breaking changes require an explicit version/deprecation and coordinated migration plan.
6. Deprecated contracts remain observable during an approved transition and are retired by a defined owner/date or release gate; indefinite dual acceptance is prohibited.
7. Consolidation findings are recorded as separate issues when they represent genuinely distinct, independently actionable workstreams. Search for duplicates and apply the canonical issue standard before creating each issue.
8. Registry/catalogue drift must be detectable in CI or a documented release gate.

## 10. Open decisions and completion criteria

- Complete all interaction inventory, including non-Books module-to-module interactions and background/recovery routes.
- Confirm canonical event/command/query naming and ownership.
- Map every interaction to implementation, schema, tests and security/provenance contract.
- Identify genuine duplicate or fragmented capabilities and link separately owned remediation issues.
- Define automated catalogue/registry drift checks and lifecycle governance.

Until these items are evidenced and accepted under #1109, this document remains a proposed architecture baseline and must not be represented as a complete or verified catalogue.


## 11. Source-backed inventory pass — 2026-12-29

This section records the first source-reconciled inventory pass for #1109 AC-01.1. It is an evidence-backed partial inventory, not a completion claim. “Current source path” means a producer/receiver or in-process boundary was located in the named source. Referenced tests are existing suites identified during review; they were not executed as part of this documentation pass.

### 11.1 Module-to-Books interactions

| Producer | Consumer | Interaction type and current business contract | Current source evidence | Existing test evidence / limitation |
|---|---|---|---|---|
| Receivables | Books | Business events: `AR_INVOICE_POSTED`, `AR_CREDIT_MEMO_POSTED`, `AR_DEBIT_MEMO_POSTED`, `AR_LATE_FEE_POSTED`, `AR_CASH_RECEIVED`, `AR_CASH_APPLIED`, `AR_BAD_DEBT_PROVISION`, `AR_WRITE_OFF`. Each is a distinct Receivables fact; Books owns journal derivation. | `apps/receivables/service.js` writes `ar_events_outbox`; `dispatchReceivablesOutbox` uses `packages/shared-outbox`. See also `docs/specs/accounting-posting-rules-register.md` §3. | `test/integration/cross-module/receivables-books-reconciliation-tenant.test.js`; `test/integration/modules/receivables/receivables-http.test.js`. Full event-by-event producer/receiver mapping remains to be completed. |
| Payables | Books | Business event: `PAYABLES_INVOICE_POSTED` for matched supplier invoices. Books acknowledgement returns its event and journal identities. | `apps/payables/service.js` writes `payables_events_outbox`; `dispatchPayablesOutbox` uses the shared Books adapter. | `test/contracts/events/cross-module-conformance.test.js` exercises the Payables adapter lifecycle and Books acknowledgement. Legacy Books payment-dispatch handler is not evidence of a current Payables producer. |
| Assets | Books | Business events: `ASSET_CAPITALIZED`, `ASSET_DEPRECIATION_POSTED`, `ASSET_DISPOSED`. | `apps/assets/service.js::disposeAsset` emits cost, accumulated depreciation, proceeds and disposal-cost cents; Books' `ASSET_DISPOSED` handler builds the full multi-line derecognition when `costCents` is present. | `test/integration/cross-module/wave3-assets-stock-lifecycle.test.js` covers gain, loss, disposal costs, zero proceeds and idempotent replay. Source/test exists; execution evidence remains outstanding. |
| Investments | Books | Business events: `investment.trade_buy` and `investment.trade_sell`. Do not infer active dividend/corporate-action producers from Books handlers alone. | `apps/investments/service.js` writes `investment_events_outbox`; `dispatchInvestmentsOutbox` uses the shared outbox. | `test/integration/cross-module/investments-posting.test.js`; `test/integration/cross-module/tieout-and-investments-accounting.test.js`. |
| Projects | Books | Business event: `PROJECT_COST_ALLOCATED`. `PROJECT_WIP_RECOGNIZED` and `PROJECT_ASSET_CAPITALIZED` are not to be listed as active producers without a current emitter. | `apps/projects/service.js` writes `project_events_outbox`; `dispatchProjectsOutbox` uses the shared outbox. | Projects job-costing and cross-module tests; current accounting posting-rules register explicitly distinguishes handler-only event names from active emitters. |
| Loans | Books | Current producer events: `LOAN_OPENING_RECORDED`, `LOAN_REPAYMENT_POSTED`, `LOAN_INTEREST_ACCRUED`, `LOAN_LIABILITY_RECLASSIFIED`, `LOAN_MODIFIED_OR_EXTINGUISHED`. `LOAN_INTEREST_ADJUSTED` is Books handler-only. | Loan outbox dispatcher allows all five producer events. Books line builder has explicit paths for opening, repayment and interest accrual; no event-specific line builder/default posting preset was located for reclassification or modification/extinguishment. | Existing outbox tests dispatch interest accrual/repayment only; remediation tests exercise calculations but do not dispatch reclassification/modification to Books. [#1112](https://github.com/chrissherlock/entry/issues/1112) owns the two gaps. |
| Leasing | Books | Generic route event names include `lease.accepted`, `lease.commenced`, `lease.modified`, `lease.rate_adjusted`, `lease.casualty_settled`, `lease.terminated_early`, `lease.expired` and `lease.asset_disposed`; fixed enterprise events include `LEASE_MODIFIED_OR_REMEASURED`, `LEASE_LIABILITY_RECLASSIFIED`, `LEASE_CASUALTY_OR_TERMINATED`, plus `LEASE_NOVATED_OPENING_RECORDED` / `LEASE_NOVATED_OPENING_REVERSED`. | `apps/leasing/app.js` accepts request-supplied eventType/payload and passes them to `transitionAndEmitEvent`; no producer-side allowlist or event-specific schema validation was located. `apps/leasing/outbox-dispatcher.js` dispatches persisted outbox events to Books. | Books independently validates its event namespace. Producer-side validation gap is tracked by [#1118](https://github.com/chrissherlock/entry/issues/1118). The technical registry currently says `lease_events_outbox` / `dispatchLeaseOutbox`, not the inspected `outbox_events` / `dispatchLeasingOutbox`. |
| Treasury | Books | Business events include `TREASURY_OPENING_RECORDED`, `TREASURY_BANK_FEE_POSTED`, `TREASURY_INTEREST_EARNED`, `TREASURY_TRANSFER_SETTLED`, `TREASURY_AR_RECEIPT_SETTLED`, `TREASURY_AP_PAYMENT_SETTLED` and `TREASURY_AP_PAYMENT_RETURNED`. Deposit event handlers without a verified current producer are excluded from the active-emitter list. | `apps/treasury/service.js` writes `treasury_events_outbox`; `apps/treasury/outbox-dispatcher.js::dispatchTreasuryOutbox` sends Books events. | `test/integration/modules/treasury/statement-import-reconciliation.test.js`; `test/integration/cross-module/payables-treasury-books-settlement-return.test.js`. |
| Stock | Books | Two distinct paths: (1) direct in-process Books journal-service calls for core inventory purchase/sale/count operations; (2) business events `STOCK_CONSUMABLE_PURCHASED`, `STOCK_CONSUMABLE_CONSUMED`, `STOCK_CONSUMABLE_ADJUSTED` from the consumables outbox. These are not one interchangeable contract. | `apps/stock/inventory-service.js` calls the injected Books ledger facade's `createJournalEntry`; `apps/stock/consumables.js` writes `stock_outbox`; `apps/stock/app.js` dispatches that table directly through `dispatchSharedOutbox`. | `test/integration/shared/shared-outbox-and-stock-dispatch.test.js`; Stock valuation/consumables integration suites. The technical registry currently names `stock_events_outbox` / `dispatchStockOutbox`, unlike the inspected current route/table; reconcile this against source. |
| Payroll | Books | Main composed application path: durable Payroll posting intent invokes Books `journal.post_external` with source `entry.payroll`. This is not a module ledger-event outbox contract. | `apps/payroll/run-lifecycle-service.js` persists `payroll_posting_operations` before the Books posting call; `docs/specs/accounting-posting-rules-register.md` §3 records the durable command path. | Payroll posting/recovery integration tests. The exact command API/service boundary and its failure/retry lifecycle still need a dedicated catalogue entry. |

### 11.2 Current non-Books interactions and cross-module queries

| Producer | Consumer | Interaction type | Current source evidence | Status / boundary |
|---|---|---|---|---|
| Payables | Treasury | Command / hand-off request: `PAYABLES_PAYMENT_BATCH_HANDED_OFF`, carrying approved payment item, supplier, amount, currency, payment date/rail and Books invoice provenance. Treasury returns `treasuryPaymentId`. | `apps/payables/service.js::dispatchPayablesTreasuryHandoffs`; `apps/treasury/service.js::acceptPayablesHandoff`; `test/integration/cross-module/payables-treasury-books-settlement-return.test.js`. | Service-level interaction is evidenced. No production Payables HTTP dispatch route or Treasury HTTP hand-off receiver was located in the inspected `apps/payables/app.js` / `apps/treasury/app.js`; production wiring and invocation remain unresolved. Do not represent this as a verified deployed HTTP flow. |
| Treasury | Loan | Query / internal service read: daily cleared bank balances for a linked offset account, consumed by Loan's daily interest audit. | `apps/treasury/service.js::getDailyClearedBalanceFeed`; `apps/treasury/app.js::getTreasuryContextForSlug`; `apps/loans/app.js` calls the Treasury service for the active system/period. | Current in-process module composition; not a separate HTTP API call. Tenant/system selection and read authority must be included in the catalogue contract. |
| Loan | Tax | Command / submission: `POST /api/v1/loan-interest-summaries/ingest` supplies purpose-apportioned interest summaries to Tax. | Receiver: `apps/tax/app.js` and `apps/tax/service.js::ingestLoanInterestSummary`. | Tax receiver exists, but no current Loan-side producer/call site was located in the source search. Classify as receiver/contract present; producer delivery not verified. |
| Payroll | Leasing | Business event / operational acknowledgement: signed `PAYROLL_DEDUCTION_ACKNOWLEDGED` confirms an actually withheld employee-vehicle deduction and references the Payroll journal. | `apps/payroll/run-lifecycle-service.js` persists `payroll_acknowledgement_outbox`; `apps/payroll/acknowledgement-dispatcher.js` delivers to `/leasing/api/v1/employee-vehicle/payroll-deduction-events`; receiver in `apps/leasing/app.js` / `apps/leasing/enterprise-service.js`. | Implemented signed, idempotent inbox/outbox path. It does not move the Leasing packaging pool or create a second Books journal. |
| Treasury | Leasing | Business event / operational acknowledgement and reversal: `PROVIDER_REMITTANCE_ACKNOWLEDGED` and `PROVIDER_REMITTANCE_REVERSED` carry bank-evidenced provider remittance facts. | `apps/treasury/service.js` writes `treasury_remittance_outbox`; `apps/treasury/remittance-outbox-dispatcher.js` delivers to `/leasing/api/v1/employee-vehicle/provider-remittance-events`; receiver in `apps/leasing/app.js` / `apps/leasing/enterprise-service.js`. | Current producer, dispatcher and receiver were located. This contradicts stale statements in parts of the Leasing domain/ownership documentation that say there is no current producer/receiver; reconcile those documents under AC-03. |
| Leasing | Tax | Proposed/declared workpaper input: employee-vehicle agreement and FBT/RFBA/ECM facts. | Module specifications describe these as Tax inputs, but this pass did not locate a current Leasing-to-Tax producer/receiver implementation. | Not a verified current interaction. Keep separate from current Payroll/Treasury operational acknowledgements. |

### 11.3 Registry and contract reconciliation findings

1. `CROSS_MODULE_CONTRACT_REGISTRY` is a module-role/technical metadata registry, not a catalogue of business interactions. A module-level row cannot enumerate all interaction types, multiple consumers, direct commands, queries and operational acknowledgements.
2. The registry's Leasing row declares `lease_events_outbox` and `dispatchLeaseOutbox`; inspected source uses `outbox_events` and `dispatchLeasingOutbox`.
3. The registry's Stock row declares `stock_events_outbox` and `dispatchStockOutbox`; inspected source uses `stock_outbox` and invokes `dispatchSharedOutbox` from `apps/stock/app.js`.
4. The Payroll registry row represents the Leasing acknowledgement outbox but does not describe the separate durable Books posting-command path. The `hybrid` role is too coarse to serve as the business interaction inventory.
5. Tax's `none` registry role describes absence of trusted Books event production; it does not mean Tax has no cross-module interactions. Its Loan-interest ingest receiver is a separate contract whose producer is not yet verified.
6. Books acknowledgements are outcomes of the corresponding Books posting interactions. The source outbox identity, Books inbox event identity and Books journal identity remain distinct; do not create a false standalone business event for the acknowledgement.
7. The Stock core inventory service's injected Books ledger facade and the consumables outbox are materially different interaction patterns. Their business semantics and cross-database transaction/recovery boundaries must be assessed separately; do not collapse them merely because both affect Books.

### 11.4 Source and test references reviewed

- Technical registry and envelope: `src/models/shared/cross-module-contracts.js`; `test/contracts/events/cross-module-conformance.test.js`.
- Shared delivery: `packages/shared-outbox/index.js`.
- Books consumer and event namespace/handlers: `src/models/accounting/ledger-events.js`; `src/models/accounting/commands.js`.
- Producer implementations: `apps/receivables/service.js`; `apps/payables/service.js`; `apps/assets/service.js`; `apps/investments/service.js`; `apps/projects/service.js`; `apps/loans/outbox-dispatcher.js`; `apps/leasing/service.js`; `apps/leasing/outbox-dispatcher.js`; `apps/treasury/service.js`; `apps/treasury/outbox-dispatcher.js`; `apps/treasury/remittance-outbox-dispatcher.js`; `apps/stock/inventory-service.js`; `apps/stock/consumables.js`; `apps/stock/app.js`; `apps/payroll/run-lifecycle-service.js`; `apps/payroll/acknowledgement-dispatcher.js`; `apps/tax/app.js`; `apps/tax/service.js`.
- Cross-module tests: `test/integration/cross-module/payables-treasury-books-settlement-return.test.js`; `test/integration/cross-module/layer2-treasury-loan-lease-integration.test.js`; `test/integration/cross-module/layer3-commercial-payroll-stock-tax-integration.test.js`; `test/integration/cross-module/receivables-books-reconciliation-tenant.test.js`; `test/integration/modules/leasing/employee-vehicle-payroll-events.test.js`; `test/integration/modules/treasury/statement-import-reconciliation.test.js`; `test/integration/modules/leasing/outbox-recovery.test.js`.
- Canonical comparison docs: `docs/specs/cross-module-contract-conformance.md`; `docs/specs/trusted-module-posting-authority.md`; `docs/specs/accounting-posting-rules-register.md`; module specifications for Pay, Treasury and Lease.

### 11.5 Remaining AC-01.1 inventory work

- Enumerate every current event type emitted by each module and map it to the exact Books handler/posting rule or non-Books receiver.
- Trace all direct service calls, module API reads, commands, callbacks and acknowledgements beyond the confirmed examples above.
- Inspect module routes, route composition and background/scheduled invocations to establish which source functions are actually reachable in production, not merely test-callable.
- Resolve the Stock and Leasing registry mismatches against the owning #1045/#129 work and record the canonical mapping without changing implementation prematurely.
- Reconcile current Treasury-to-Leasing implementation with stale Leasing domain/ownership documentation.
- Establish the actual production status of Payables-to-Treasury hand-off and Loan-to-Tax summary delivery.
- Identify and issue-link any independently actionable business-contract or module-boundary remediation after duplicate search and canonical issue-standard review.

**AC-01.1 status:** IN PROGRESS — partial source-backed inventory recorded; completeness and full route-to-receiver reachability are not yet demonstrated. No tests were executed in this documentation pass.


## 11.6 Books-to-subledger control-balance queries

Books also queries operational subledgers for control-account reconciliation. These are read-only queries, not posting events or commands. The current composition is implemented in `src/app.js::fetchSubledgerBalances`:

| Query producer | Query receiver | Contract / current adapter | Source evidence | Current status |
|---|---|---|---|---|
| Books | Leasing | Request control balances as of date and ledger. If `ENTRY_LEASING_BASE_URL` is configured, Books makes an authenticated HTTP GET to Leasing's `/api/v1/reconciliation/control-balances`; otherwise it calls the in-process Leasing enterprise service. | `src/app.js::fetchSubledgerBalances`; `apps/leasing/app.js::getLeasingContextForSlug`; `apps/leasing/enterprise-service.js::getControlBalances`. | Current query contract with two deployment-dependent transports. The same query semantics should be preserved across both adapters. |
| Books | Receivables | Request AR subledger control balances with the Books-selected AR-owned control-account code, ledger, entity/system and module GUID context. | `src/app.js::fetchSubledgerBalances`; `apps/receivables/app.js::getControlBalancesForSlug`; Receivables service `getControlBalances`. | Current in-process query. Books explicitly excludes AR cash-clearing/unapplied-cash accounts from the trade-receivables control balance. |
| Books | Loans | Request Loan control balances as of date with the registered Loan module GUID. | `src/app.js::fetchSubledgerBalances`; `apps/loans/app.js::getControlBalancesForSlug`; `apps/loans/outbox-dispatcher.js::getLoanControlBalances`. | Current in-process query. |
| Books | Treasury | Request Treasury control balances as of date with the registered Treasury module GUID. | `src/app.js::fetchSubledgerBalances`; `apps/treasury/app.js::getControlBalancesForSlug`; `apps/treasury/service.js::getControlBalances`. | Current in-process query. |
| Books | Investments | Request Investments control balances as of date with the registered Investments module GUID. | `src/app.js::fetchSubledgerBalances`; `apps/investments/app.js::getControlBalancesForSlug`; Investments service `getControlBalances`. | Current in-process query. |

The inspected Books reconciliation bridge returns `null` for module keys outside these five branches. This means the bridge does not currently provide a control-balance query for Assets, Payables, Projects or Stock; it does not, by itself, prove that those modules have no other reconciliation/reporting mechanism. Record these as explicit coverage questions for #1041 rather than silently treating the bridge as complete.

The Leasing transport variation (remote HTTP when configured, in-process otherwise) is a real implementation difference. It may be justified by independently deployed Leasing topology; do not label it defective or force a single transport until deployment modes, authentication and failure semantics have been reviewed. The catalogue should standardise the logical query contract while allowing a documented transport adapter where justified.

Existing test evidence includes `test/integration/cross-module/control-account-enforcement.test.js` and `test/integration/modules/receivables/receivables-http.test.js`. Test existence is recorded as coverage evidence only; no tests were executed during this inventory pass.

### 11.1.1 Payroll posting fallback distinction

The Payroll main application composition supplies `resolveAccountingCommands` from `src/app.js`, so its normal `/payroll/api/v1/runs` and calculation-batch posting path use the durable `payroll_posting_operations` intent and Books `journal.post_external` command. `apps/payroll/run-lifecycle-service.js` also retains a fallback branch that calls the injected Books ledger's `createJournalEntry()` directly when `accountingCommands` is absent. The inspected main composition does not take that branch; the fallback remains reachable to standalone service/test constructions without the command adapter. Catalogue this as a non-main/test fallback, not as a second verified production posting path. The canonical production contract is the durable command path.


### 11.1.2 Loan producer/Books consumer mismatch

The current Loan source exposes live producers for LOAN_LIABILITY_RECLASSIFIED and LOAN_MODIFIED_OR_EXTINGUISHED. The Loan outbox dispatcher allows both event types, and Books' namespace allowlist accepts them. The inspected Books line builder does not contain event-specific derivation for either type, and the default posting-rule presets contain no matching uppercase event mapping. The existing Loan outbox integration test dispatches LOAN_INTEREST_ACCRUED and LOAN_REPAYMENT_POSTED; the Loan remediation tier-one test checks reclassification/modification calculations but does not dispatch these events to Books.

The source review therefore finds a producer/consumer contract gap, not merely an unverified future capability. #1112 owns the focused remediation. LOAN_INTEREST_ADJUSTED is separately classified as a Books handler-only type because no current Loan producer was located.



### 11.1.3 Leasing producer-side event validation

The generic Leasing POST /api/v1/contracts/:id/events route accepts eventType and payload from the request body. It maps a subset of legacy lease.* names to contract status changes, but passes an unknown eventType through to transitionAndEmitEvent(), which persists it without a canonical producer-side event allowlist or event-specific payload schema. The Books receiver has its own allowlist and validation, but receiver rejection occurs after the event has entered the durable Leasing outbox. This producer-side conformance gap is tracked by [#1118](https://github.com/chrissherlock/entry/issues/1118); it is separate from #1113's Leasing→Assets ROU sync and from #1104's shared security architecture.

### 11.1.4 AR receipt capture and bank settlement are separate Books events

Receivables emits AR_CASH_RECEIVED to Books when the customer receipt is recorded. Treasury separately emits TREASURY_AR_RECEIPT_SETTLED only after a positive receipt transaction is matched to imported bank-statement evidence and linked to the already-posted AR receipt event. Books validates that source AR event and journal, amount, currency and control-account ownership, then posts the fixed Dr Bank / Cr AR Cash Clearing contract. Treasury marks its statement line SETTLED only after Books acknowledges the journal. Treasury does not need to mutate Receivables' receipt allocation state; bank settlement is a separate business fact, not invoice allocation or a second receipt capture.

## 11.7 Production reachability follow-ups

- **Payables → Treasury:** #588 implemented the service-level hand-off producer and Treasury acceptance logic, but current source review found no concrete production `deliverFn` adapter, Payables dispatch route/worker, Treasury HTTP receiver route or production caller. The existing cross-module test injects a delivery function that directly calls the Treasury service. [#1111](https://github.com/chrissherlock/entry/issues/1111) now owns the separate production adapter/invocation wiring gap; #588's business payload and state contract are not being reimplemented.
- **Stock → Books core inventory:** core inventory purchase/sale/count calls the Books ledger facade directly across separate persistence transactions, distinct from the consumables outbox. [#1110](https://github.com/chrissherlock/entry/issues/1110) owns the separate failure-atomicity and recovery contract.
- **Leasing → Assets ROU register:** Leasing persists lease_asset_sync_events and has a service-level syncPendingRouAssetsToAssetsService(assetsService) method, but the mounted app/main composition does not inject or call the Assets service. [#1113](https://github.com/chrissherlock/entry/issues/1113) owns production adapter and recovery wiring.
- **Leasing producer event validation:** the generic contract event route accepts request-supplied eventType/payload without a producer-side allowlist/schema check. [#1118](https://github.com/chrissherlock/entry/issues/1118) owns this producer conformance boundary.
- **Books subledger query coverage:** Assets, Payables, Payroll, Projects and Stock expose control-balance endpoints but are absent from the Books fetchSubledgerBalances bridge. [#1119](https://github.com/chrissherlock/entry/issues/1119) owns the five missing query branches.
- **Projects → Assets CIP commissioning:** the current Layer 4 test manually POSTs an Asset with sourceProjectId after Project cost posting; no automatic Projects→Assets producer/adapter was located. [#1114](https://github.com/chrissherlock/entry/issues/1114) owns the production commissioning hand-off.
- **Payables → Projects:** Payables invoice persistence has no project/WBS invoice-line allocation and Projects has no AP receiver/source identity. [#1115](https://github.com/chrissherlock/entry/issues/1115) owns supplier-cost attribution.
- **Projects ↔ Stock:** module specifications imply a Projects→Stock material request and Stock→Projects actual-consumption/cost event, but current services have no project/WBS movement identity or adapter. [#1116](https://github.com/chrissherlock/entry/issues/1116) owns the bidirectional material workflow.
- **Projects → Receivables:** billUnbilledWip marks local WIP as billed with invoiceRef but does not create or acknowledge an AR invoice. [#1117](https://github.com/chrissherlock/entry/issues/1117) owns the invoice hand-off.
- **Registry metadata:** the Stock and Leasing table/dispatcher names do not match inspected source. #1045 owns registry/posting-rules reconciliation; #1109 records the business-interaction mapping and must not independently rewrite the technical registry.
- **Books reconciliation queries:** the control-balance query coverage and transport differences above are recorded for #1041's reconciliation assurance. No new query-consolidation issue is created at this stage because the current transport variation may be deployment-driven rather than duplicated business functionality.

**AC-01.1 status:** IN PROGRESS — the inventory now includes current Books event/command paths, selected non-Books interactions, and Books-to-subledger read queries. Remaining source and route coverage is still required before the interaction set can be called complete.


## 11.8 Specification-declared interactions not verified as current runtime paths

The module specifications and ownership matrix describe additional module-to-module interactions. They are recorded here as declared contracts or intended workflows, not as current implementation. A module's own API accepting a user-supplied reference is not proof that another module is connected to it.

| Declared producer → consumer | Specification claim | Current source review | Existing owner / disposition |
|---|---|---|---|
| Leasing → Assets | Leasing supplies ROU activation, modification/remeasurement and termination facts to the fixed-asset register. | Leasing persists lease_asset_sync_events and exposes syncPendingRouAssetsToAssetsService(assetsService); the direct service test calls it, but no production caller, Assets-service injection or mounted dispatch route was located. | #1113 owns production adapter/recovery; #1034 AC-03 and #1038 own module lifecycle acceptance. |
| Leasing → Payroll | Leasing supplies novated deduction instructions/schedules for Payroll to apply. | Payroll posting reads agreement-linked rows from its own `payroll_calculation_deductions` table and emits the signed `PAYROLL_DEDUCTION_ACKNOWLEDGED` event to Leasing. No Leasing schedule read client, Payroll instruction receiver or runtime adapter was located. The ownership matrix's “reads schedules read-only” statement is not supported by the inspected Payroll app wiring. | #1034 AC-06 owns the Leasing/Payroll deduction integration lifecycle. #524 defines the versioned contract; #541/#548–#549 implement the acknowledgement direction. Do not conflate the inbound instruction with the outbound actual-withholding acknowledgement. |
| Projects → Assets | Projects commissions approved CIP/WBS costs into the fixed-asset register. | Projects emits PROJECT_COST_ALLOCATED to Books and Assets accepts sourceProjectId, but no production Projects→Assets adapter or commissioning producer was located. The Layer 4 test manually calls the Assets HTTP API; it does not exercise an automatic hand-off. | #1114 owns the production commissioning hand-off; #1045 AC-03 and #1038 AC-03 own the wider module/spec reconciliation. |
| Projects → Books revenue recognition | Approved project WIP/revenue recognition is posted to Books as a business fact. | The Projects specification describes project.revenue_recognized and the Books event namespace includes PROJECT_WIP_RECOGNIZED, but the inspected Projects producer currently emits PROJECT_COST_ALLOCATED only; no revenue-recognition producer was located. | #1039 AC-05 and #1045 AC-03 own the source/handler reconciliation; do not infer a current revenue-recognition event from the preset/allowlist alone. |
| Payables → Projects | Approved supplier invoice lines are attributed to project/WBS cost. | Payables persists invoice header totals and receipt allocations but no project/WBS invoice-line fields or Projects adapter; Projects cost entries have no source invoice/line identity. | #1115 owns the supplier-cost hand-off; #1030/#1039 own module lifecycle reconciliation. |
| Projects → Stock | Projects requests material issue/consumption against a project and WBS. | The Stock specification describes receiving project consumption allocations, but no Projects→Stock request route, service injection or Stock request receiver was located. | #1116 owns the request contract and production workflow. |
| Stock → Projects | Stock reports actual consumed quantity and inventory cost against project/WBS. | The Projects specification describes receiving Stock cost attribution, but Stock movement services have no project/WBS source identity or Projects delivery adapter; Projects cost entries are locally entered. | #1116 owns the actual-consumption/cost event; #1036/#1039 own module lifecycle reconciliation. |
| Projects → Receivables | Approved billable WIP/time/expenses and milestones are handed to Receivables for customer invoicing. | Projects billUnbilledWip() marks local rows BILLED and stores invoiceRef but does not call Receivables or receive an AR invoice ID; the mounted route returns the local result. | #1117 owns the invoice request/acknowledgement; Books revenue recognition remains separate. |
| Payables → Assets | Capital supplier-purchase references are made available to Assets. | Declared in the Assets specification, but no current Payables-to-Assets delivery path was located. Assets accepts source references in its own workflow; that does not prove an AP adapter. | #1045 AC-02 / #1030 own source/spec reconciliation. |
| Investments → Treasury | Investment trade settlement uses Treasury brokerage cash accounts. | The Investments producer posts trade facts to Books using the investment outbox; no current Investments-to-Treasury command/query/settlement adapter was located. Use of a Treasury-owned Books account role is not a Treasury service interaction. | #1045 AC-04 and #1037 AC-05 own evidence reconciliation. |
| Investments → Tax | Investments supplies realised CGT parcels, holding periods and franking-credit summaries to Tax. | The Investments specification describes this feed, but no Investments producer or Tax CGT-parcel ingestion route was located. Tax currently exposes the Loan-interest summary receiver and employee-vehicle assessment routes; it does not expose a CGT parcel ingestion route in `apps/tax/app.js`. | #1037 AC-05 owns CGT and investment-tax integration reconciliation. |
| Assets → Tax | Assets supplies tax depreciation/disposal schedules and balancing adjustments. | Declared in Assets/Tax specifications; no current Assets-to-Tax adapter or Tax ingestion endpoint was located. | #1037 AC-06 and #1045 AC-02 own source/spec reconciliation. |
| Leasing → Tax | Leasing supplies agreement/vehicle facts for FBT/RFBA/ECM workpapers. | Tax accepts evidence-backed employee-vehicle GST/FBT assessment submissions, but no Leasing producer or Leasing-to-Tax adapter was located. A Tax officer submission is not proof of a module-to-module feed. | #1037 AC-04 / AC-06 and #1034 own the relevant Tax/Leasing lifecycle evidence. |
| Loan → Tax | Loan submits purpose-apportioned deductible/non-deductible interest summaries. | Tax exposes `POST /api/v1/loan-interest-summaries/ingest` and `ingestLoanInterestSummary()`; no current Loan-side producer/call site was located. | #1037 AC-06 owns the Loan/Tax integration. |
| Books → Tax | Tax reads authoritative Books trial-balance and GST balances. | The inspected Tax app/service has no Books client or Books-service injection. Books' current `fetchSubledgerBalances` bridge queries Leasing, Receivables, Loans, Treasury and Investments, but not Tax. | #1037 AC-03 / AC-07 owns Tax/Books source integration reconciliation. |
| Tax → Books / Treasury | Tax hands approved BAS/FBT settlement schedules to Books/Treasury. | No Tax outbox, dispatcher or outbound Books/Treasury adapter was located. The current Tax module is an operational/reporting module; no Tax-originated GL event is verified. | #1037 AC-07 owns review-pack and settlement lifecycle reconciliation. |
| Payroll → Treasury | Payroll supplies net-pay/super disbursement batches. | The Payroll specification explicitly says no current Payroll payment-instruction producer is emitted to Treasury. Payroll's active outbound cross-module event is the actual-deduction acknowledgement to Leasing. | #131 and #585 are closed for their stated scopes; #1109 records this as a documented non-current path. Do not infer that a Payroll Books posting command is a Treasury payment instruction. |

These rows are not all confirmed defects. Some are future or staged module capabilities; some are stale or aspirational specification statements; others may have an alternate supported manual workflow. The owning issues above must classify each as current, missing, deferred, superseded or not applicable before any implementation is proposed. Do not create duplicate issues where an existing module completeness issue already owns the source/spec reconciliation.

## 11.9 Legacy Lease compatibility path

The canonical Lease implementation is `apps/leasing` mounted at `/leasing`. The current main application still mounts `apps/leases` at `/leases` with deprecation headers, and includes `/leases/api/v1` in its satellite middleware prefixes. The legacy app opens a separate `apps/leases/<slug>.db` and constructs `createNovatedLease()` from `src/models/finance/novated-lease.js` with a deliberately read-only Books ledger adapter.

The mounted adapter exposes ledger resolution, account listing and live-balance reads; it does **not** expose `createJournalEntry()` or `voidJournalEntry()`. Although the underlying legacy service retains guarded direct-posting branches when passed a full Books ledger, those branches are not reachable through the currently mounted read-only adapter. The current legacy route is therefore a duplicate operational Lease surface with read-only Books lookups, not a verified active Books posting producer. It remains distinct from the canonical Leasing `outbox_events` → Books event path.

[Issue #159 — Retire extracted operational domains from Entry.Books](https://github.com/chrissherlock/entry/issues/159) already owns removal of `apps/leases`, its duplicate database/provisioning and the `/leases` adapter once the required Personal-profile workflow is verified in canonical Leasing. #402 is the canonical Novated packaging-profile parity work. No duplicate retirement issue is created. The route and database remain present on current `main` after #159 was closed, so the closure status needs reconciliation against the explicit removal requirement; the current source does not establish that the legacy surface has been retired.

## 11.10 Control-balance query coverage boundary

The Books reconciliation bridge in src/app.js::fetchSubledgerBalances has explicit branches for five owning subledgers:
- Leasing: configured remote GET /api/v1/reconciliation/control-balances when ENTRY_LEASING_BASE_URL is set; otherwise the mounted Leasing enterprise context is called in-process.
- Receivables: getControlBalancesForSlug() with ledger, module GUID and the configured AR control-account code.
- Loans: getControlBalancesForSlug().
- Treasury: getControlBalancesForSlug().
- Investments: getControlBalancesForSlug().

The bridge returns null for module keys without one of those branches. The following modules expose their own control-balance endpoint but are not queried by this Books bridge: Assets, Payables, Payroll, Projects and Stock. Tax exposes no corresponding control-balance endpoint in the inspected app. This is a verified implementation-coverage gap for the Books tie-out adapter, not proof that every module lacks a local report.

#1119 owns implementation of the five missing Books query branches; #1041 AC-05 owns the overall subledger/control-account coverage assessment. Do not claim end-to-end tie-out merely because a module exposes a route or because its posting events are accepted. A null adapter result must remain unavailable/unlinked rather than being represented as an in-balance zero.

### 11.10.1 Module-owned reconciliation endpoints and Books bridge status

| Module | Module-owned endpoint/query | Books bridge status | Source evidence |
|---|---|---|---|
| Leasing | GET /leasing/api/v1/reconciliation/control-balances | Queried: remote HTTP when ENTRY_LEASING_BASE_URL is configured; otherwise in-process enterprise context. | apps/leasing/app.js; src/app.js::fetchSubledgerBalances. |
| Receivables | GET /receivables/api/v1/reconciliation/control-balances; getControlBalancesForSlug(). | Queried in-process; Books supplies ledger ID, module GUID and AR control-account code. | apps/receivables/app.js; src/app.js::fetchSubledgerBalances. |
| Loans | GET /loans/api/v1/reconciliation/control-balances; getControlBalancesForSlug(). | Queried in-process. | apps/loans/app.js; src/app.js::fetchSubledgerBalances. |
| Treasury | GET /treasury/api/v1/reconciliation/control-balances; getControlBalancesForSlug(). | Queried in-process. | apps/treasury/app.js; src/app.js::fetchSubledgerBalances. |
| Investments | GET /investments/api/v1/reconciliation/control-balances; getControlBalancesForSlug(). | Queried in-process. | apps/investments/app.js; src/app.js::fetchSubledgerBalances. |
| Assets | GET /assets/api/v1/reconciliation/control-balances. | No Assets branch; not queried by Books bridge. #1119 owns the missing branch. | apps/assets/app.js; src/app.js::fetchSubledgerBalances. |
| Payables | GET /payables/api/v1/reconciliation/control-balances. | No Payables branch; not queried by Books bridge. #1119 owns the missing branch. | apps/payables/app.js; src/app.js::fetchSubledgerBalances. |
| Payroll | GET /payroll/api/v1/reconciliation/control-balances. | No Payroll branch; not queried by Books bridge. #1119 owns the missing branch. | apps/payroll/app.js; src/app.js::fetchSubledgerBalances. |
| Projects | GET /projects/api/v1/reconciliation/control-balances. | No Projects branch; not queried by Books bridge. #1119 owns the missing branch. | apps/projects/app.js; src/app.js::fetchSubledgerBalances. |
| Stock | GET /stock/api/v1/reconciliation/control-balances. | No Stock branch; not queried by Books bridge. #1119 owns the missing branch. | apps/stock/app.js; src/app.js::fetchSubledgerBalances. |
| Tax | No module control-balance endpoint located. | No Tax branch or endpoint to query. | apps/tax/app.js; src/app.js::fetchSubledgerBalances. |

The difference between a module exposing a reconciliation endpoint and Books actually invoking it must remain explicit. #1041 AC-05 owns the contract, coverage and reconciliation decision; #1045 owns registry and posting-rule status reconciliation. The focused implementation follow-up is [#1119](https://github.com/chrissherlock/entry/issues/1119); #1041 AC-05 retains the parent-level reconciliation gate.

**AC-01.1 status:** IN PROGRESS — source-backed inventory distinguishes current runtime paths, service/test-only paths, declared-but-unimplemented interactions, legacy compatibility surfaces and Books reconciliation queries. Ten focused follow-ups (#1110–#1119) track independently actionable gaps. The complete all-module emitter/route/worker/recovery inventory remains open; no tests were executed in this review.


## Expanded inventory boundary — three connected architecture layers

This catalogue is not limited to business-module-to-business-module traffic. The complete Entry interaction and dependency architecture must distinguish and connect:

1. **Operational business modules:** the 12 canonical modules in `MODULE_ROLE_CATALOG`: Books, Leases, Loans, Stock, Payroll, Treasury, Receivables, Payables, Tax, Assets, Projects and Investments.
2. **Shared platform services:** reusable infrastructure consumed by modules, including (subject to source verification) identity/authentication, authorisation/policy, outbox and delivery, audit/provenance, configuration/secrets, tenant and ledger context, shared contracts/schema validation, reconciliation infrastructure, notifications, scheduling and background execution.
3. **External systems and parties:** systems outside Entry, including (subject to source verification) banks/financial institutions, the ATO, payroll providers, payment providers, accounting/financial platforms, external identity providers, document/storage services and other third parties discovered in source.

These are separate architectural categories. Platform services are not counted as business modules; external parties are not counted as Entry services. The examples above are investigation targets, not assertions that every integration or shared service currently exists.

### Required relationship coverage

- All 66 unordered pairs among the 12 business modules, examining both directions (132 directed relationships).
- Every module-to-platform-service dependency and interaction, including the service's response/enforcement role.
- Every module-to-external-system interaction, inbound and outbound.
- Platform-service-to-platform-service dependencies and trust relationships.
- Platform-service-to-external-system interactions, including managed integration boundaries.
- Where a relationship is mediated (for example, a module → shared outbox → external bank), record each hop and distinguish the business interaction from its transport/infrastructure path.

For every relationship, record: existence and direction; business/operational purpose; producer and receiver; commands, events, queries and results; sync/async and delivery lifecycle; contract/schema/version; data and resource scope; authentication and delegated authority; initiating principal and audit lineage; idempotency, ordering, retries, replay, failure and reconciliation; implementation state; source/test evidence; and confidence. Use **NOT INVESTIGATED** until source tracing is complete; distinguish that from **CONFIRMED NO INTERACTION**, **DECLARED ONLY**, **TEST-ONLY**, **IMPLEMENTED**, **PARTIAL**, **DUPLICATED/FRAGMENTED**, **DEFERRED** and **RETIRED**.

### Canonical module-pair review order

The 12-module matrix contains 66 unique pairs. Review in this prescribed order, checking both directions for each pair:

| Pass | Anchor module | New pairs |
|---:|---|---:|
| 1 | Books | 11 |
| 2 | Leases | 10 |
| 3 | Loans | 9 |
| 4 | Stock | 8 |
| 5 | Payroll | 7 |
| 6 | Treasury | 6 |
| 7 | Receivables | 5 |
| 8 | Payables | 4 |
| 9 | Tax | 3 |
| 10 | Assets | 2 |
| 11 | Projects | 1 |
| 12 | Investments | 0 |
| **Total** | | **66** |

### Pairwise progress register

| Pair | Relationship | Evidence status |
|---:|---|---|
| 1.2 | Books ↔ Leases | PARTIAL — Leasing→Books event path and Books→Leasing control-balance query identified; exact event/receiver and transport conformance still to reconcile |
| 1.3 | Books ↔ Loans | PARTIAL — Loan→Books outbox events and Books→Loan control-balance query identified; reclassification/modification consumer gap tracked by #1112 |
| 1.4 | Books ↔ Stock | PARTIAL — Stock direct Books journal calls and consumables outbox identified; no Books→Stock bridge query; atomicity/recovery gap tracked by #1110 |
| 1.5 | Books ↔ Payroll | PARTIAL — Payroll durable Books posting command identified; Books response is command acknowledgement, not separate business event; fallback path needs disposition |
| 1.6 | Books ↔ Treasury | PARTIAL — Treasury→Books events and Books→Treasury control-balance query identified; Payables settlement uses Treasury/Books multi-party workflow |
| 1.7 | Books ↔ Receivables | PARTIAL — Receivables→Books business events and Books→Receivables control-balance query identified; receipt capture/application and settlement remain distinct facts |
| 1.8 | Books ↔ Payables | PARTIAL — Payables→Books invoice event and Books acknowledgement identified; no Payables branch in Books control-balance bridge; payment workflow also involves Treasury |
| 1.9 | Books ↔ Tax | DECLARED ONLY / PARTIAL — Tax spec says it reads Books GL/tax balances, but Tax workpaper currently reads only Tax-local loan summaries and vehicle assessments; no Books query client/adapter located |
| 1.10 | Books ↔ Assets | PARTIAL — Assets→Books capitalisation/depreciation/disposal events identified; no Books→Assets bridge query; Books acknowledgements are delivery outcomes |
| 1.11 | Books ↔ Projects | PARTIAL — Projects→Books cost allocation event identified; no Books→Projects bridge query; WIP/revenue and CIP paths have separately tracked gaps |
| 1.12 | Books ↔ Investments | PARTIAL — Investments→Books trade events and Books→Investments control-balance query identified; dividend/corporate-action emitters not assumed |
| 2.3 | Leases ↔ Loans | NOT INVESTIGATED — no direct runtime producer/consumer path established; keep financial disclosure aggregation distinct from a direct module interface |
| 2.4 | Leases ↔ Stock | NOT INVESTIGATED — no direct runtime path established in inspected Leasing service/app and Stock app; confirm by full call-site/config search |
| 2.5 | Leases ↔ Payroll | PARTIAL — Payroll→Leasing signed PAYROLL_DEDUCTION_ACKNOWLEDGED inbox/outbox path is implemented; Leasing→Payroll deduction-instruction delivery not located |
| 2.6 | Leases ↔ Treasury | PARTIAL — Treasury→Leasing signed provider-remittance acknowledgement/reversal inbox and Treasury outbox dispatcher identified; reverse operational request path not established |
| 2.7 | Leases ↔ Receivables | NOT INVESTIGATED — no direct runtime path established; inspect customer/provider invoicing and receipt references before confirming absence |
| 2.8 | Leases ↔ Payables | REFERENCE ONLY — Leasing's initial-condition sourceModule values include PAYABLES/TREASURY, but no Payables client, route, dispatcher or receiver path was located; the label is not proof of a module integration |
| 2.9 | Leases ↔ Tax | DECLARED ONLY — Leasing specifications describe FBT/RFBA/ECM workpaper inputs, but no Leasing→Tax producer/receiver adapter was located; Leasing's local GL/tax workpaper and ATO residual estimate are not Tax-module or ATO integrations |
| 2.10 | Leases ↔ Assets | PARTIAL / TEST-ONLY — Leasing persists lease_asset_sync_events and exposes GET /api/v1/assets-sync/events plus syncPendingRouAssetsToAssetsService(assetsService); the integration test directly invokes the service with Assets, but no production Assets consumer/injection/dispatcher was located; #1113 owns adapter/recovery gap |
| 2.11 | Leases ↔ Projects | NOT INVESTIGATED — no direct runtime producer/consumer path established in inspected app composition |
| 2.12 | Leases ↔ Investments | NOT INVESTIGATED — no direct runtime producer/consumer path established in inspected app composition |
| 3.4 | Loans ↔ Stock | NOT INVESTIGATED — no direct runtime contract found in the inspected Loan and Stock service/app paths |
| 3.5 | Loans ↔ Payroll | NOT INVESTIGATED — no direct Loan/Payroll producer, receiver or service adapter located; payroll deduction acknowledgement path is specifically Leasing-related |
| 3.6 | Loans ↔ Treasury | PARTIAL — Loans reads Treasury daily cleared balances through injected in-process service for offset interest audit; no Loan→Treasury operational request/command path established |
| 3.7 | Loans ↔ Receivables | NOT INVESTIGATED — no direct runtime contract found in inspected module services/apps |
| 3.8 | Loans ↔ Payables | NOT INVESTIGATED — no direct runtime contract found; lender fees/payments must not be inferred from generic supplier/payment capabilities |
| 3.9 | Loans ↔ Tax | DECLARED ONLY / PARTIAL — Tax exposes loan-interest-summary ingestion; no Loan-side producer/call site located despite Loan specification declaring the feed |
| 3.10 | Loans ↔ Assets | REFERENCE ONLY / NOT VERIFIED — Loan collateral register stores an Assets reference locally; no Assets API, event or receiver contract established |
| 3.11 | Loans ↔ Projects | NOT INVESTIGATED — no direct runtime producer/consumer path located in inspected module source |
| 3.12 | Loans ↔ Investments | DECLARED / REFERENCE ONLY — Loan stores a hedgeInstrumentRef and calculates exposure locally; Investments exposes no matching hedge API/receiver in inspected app/service; formal integration remains a plan gap |
| 4.5 | Stock ↔ Payroll | NOT INVESTIGATED — no direct Stock/Payroll producer, receiver or service adapter located in inspected app/service paths |
| 4.6 | Stock ↔ Treasury | NOT INVESTIGATED — no direct Stock/Treasury route, service injection, event or query path located; Stock's Books offset account is not a Treasury service interaction |
| 4.7 | Stock ↔ Receivables | DECLARED ONLY — Stock spec depicts Receivables sales-order/dispatch input; Receivables accepts free-form SKU invoice lines but no Stock reservation/dispatch adapter or shared movement identity was located |
| 4.8 | Stock ↔ Payables | PARTIAL / DECLARED ONLY — Stock spec declares PO/GRN/landed-cost relationship; Payables PO/receipt and Stock purchase records remain independent with no adapter/shared receipt identity; #1120 owns the contract |
| 4.9 | Stock ↔ Tax | NOT INVESTIGATED — no direct Stock/Tax service or route found; GST treatment is currently handled through Books posting/tax configuration, not proof of a Tax-module interface |
| 4.10 | Stock ↔ Assets | NOT INVESTIGATED — Stock spec assigns fixed assets held for long-term use to Assets and excludes them from Stock; no direct runtime interface located |
| 4.11 | Stock ↔ Projects | PARTIAL — Projects↔Stock material request/actual consumption cost attribution not implemented; #1116 owns the two-way workflow |
| 4.12 | Stock ↔ Investments | NOT INVESTIGATED — no direct Stock/Investments route, service injection, event or query path located |
| 5.6 | Payroll ↔ Treasury | DECLARED FUTURE / NOT IMPLEMENTED — Payroll spec explicitly states no current payment-batch hand-off or Treasury integration; settlement evidence remains separate |
| 5.7 | Payroll ↔ Receivables | NOT INVESTIGATED — no direct Payroll/Receivables producer, receiver, service adapter or query located in inspected source |
| 5.8 | Payroll ↔ Payables | NOT INVESTIGATED — no direct Payroll/Payables interface located; contractor supplier invoices are explicitly outside Payroll's ownership |
| 5.9 | Payroll ↔ Tax | DECLARED ONLY / PARTIAL — Tax spec lists PAYG W1/W2 and Entry.Pay as inputs; no Payroll producer or Tax ingestion route found; distinguish Books GL/manual data from a direct feed |
| 5.10 | Payroll ↔ Assets | NOT INVESTIGATED — no direct Payroll/Assets service, route, event or query located in inspected app/service source |
| 5.11 | Payroll ↔ Projects | NOT INVESTIGATED — Projects records its own time/cost entries; no Payroll actual-labour feed or project allocation receiver was located |
| 5.12 | Payroll ↔ Investments | NOT INVESTIGATED — super/benefit liabilities are Payroll-owned and do not by themselves establish an Investments service integration |
| 6.7 | Treasury ↔ Receivables | PARTIAL — Treasury accepts a sourceArReceiptEventId from an operator and emits bank-evidenced settlement to Books; no direct AR adapter/acknowledgement path located |
| 6.8 | Treasury ↔ Payables | PARTIAL — Payables service-level hand-off producer and Treasury acceptance service exist but no production adapter/receiver route (#1111); settlement status callback to Payables is also not wired and belongs to #1042 assurance |
| 6.9 | Treasury ↔ Tax | DECLARED ONLY / PARTIAL — Tax spec declares BAS/FBT settlement schedules to Books/Treasury; no Tax outbox/dispatch or Treasury tax-schedule receiver found |
| 6.10 | Treasury ↔ Assets | NOT INVESTIGATED — no direct Treasury/Assets service, route, event or query located in inspected module source |
| 6.11 | Treasury ↔ Projects | NOT INVESTIGATED — no direct Treasury/Projects payment, query or event contract located in inspected module source |
| 6.12 | Treasury ↔ Investments | NOT INVESTIGATED — Investments calculates trade settlement locally and posts to Books; no Treasury payment/settlement adapter located |
| 7.8 | Receivables ↔ Payables | NOT INVESTIGATED — no direct AR/AP service, route, event or query contract located; customer and supplier lifecycles remain separate |
| 7.9 | Receivables ↔ Tax | NOT INVESTIGATED — Receivables resolves effective-dated tax-code versions from the Books tax model; this is not an Entry.Tax module integration |
| 7.10 | Receivables ↔ Assets | NOT INVESTIGATED — no direct AR/Assets route, service, event or query located; invoice SKU text does not establish asset disposal billing integration |
| 7.11 | Receivables ↔ Projects | PARTIAL — Projects billUnbilledWip marks local WIP as billed with invoiceRef but does not create/acknowledge an AR invoice; #1117 owns the hand-off |
| 7.12 | Receivables ↔ Investments | NOT INVESTIGATED — no direct AR/Investments service, route, event or query located in inspected source |
| 8.9 | Payables ↔ Tax | NOT INVESTIGATED — AP tax treatment and input tax codes resolve through Books posting rules; no separate Entry.Tax service/event path located |
| 8.10 | Payables ↔ Assets | DECLARED ONLY — Assets spec describes capital-purchase reference from Payables, but no AP→Assets adapter/receiver found; source/spec reconciliation sits with #1030/#1045 |
| 8.11 | Payables ↔ Projects | PARTIAL — AP invoice lines have no project/WBS allocation or Projects delivery; #1115 owns supplier invoice cost attribution |
| 8.12 | Payables ↔ Investments | NOT INVESTIGATED — no direct AP/Investments service, route, event or query located in inspected source |
| 9.10 | Tax ↔ Assets | DECLARED ONLY / PARTIAL — Assets spec declares depreciation/disposal schedules to Tax; Tax has a CGT parcel table permitting FIXED_ASSET refs but no ingestion service/route or Assets producer located |
| 9.11 | Tax ↔ Projects | NOT INVESTIGATED — no direct Tax/Projects producer, receiver or declared interaction located in inspected module specifications/source |
| 9.12 | Tax ↔ Investments | DECLARED ONLY / PARTIAL — Tax spec declares CGT parcels/holding periods/franking data; Investments has no Tax producer/adapter and Tax CGT table has no ingestion/query service path |
| 10.11 | Assets ↔ Projects | PARTIAL — Assets accepts sourceProjectId and Projects has linked_asset_id fields, but no production adapter/commissioning hand-off or reverse acknowledgement is wired; #1114 owns the gap |
| 10.12 | Assets ↔ Investments | NOT INVESTIGATED — module specifications explicitly separate fixed assets from marketable shares/ETFs; no direct interface located |
| 11.12 | Projects ↔ Investments | NOT INVESTIGATED — no direct Projects/Investments producer, receiver, route or query contract declared or located; both modules currently post their own events to Books |

The register is intentionally unverified at this stage. Existing Books-centred source inventory is useful evidence but does not by itself complete a pair review or establish the absence of a reverse interaction.

## 11.12 Pass 1 — Books against all other business modules

**Pass status: 0 / 11 pairs VERIFIED.** All 11 pairs now have first-pass source/specification evidence, but none is marked VERIFIED because each requires complete route/call-site, receiver, lifecycle and reverse-direction review. Existing test files were identified but not executed in this documentation pass.

| Pair | Books-facing direction | Reverse direction / response | Current classification and outstanding work |
|---|---|---|---|
| Books ↔ Leases | Leasing emits lease lifecycle/opening/reversal events through its outbox dispatcher to the Books ledger-event receiver. | Books returns event/journal acknowledgement; Books also queries Leasing control balances (remote HTTP when configured, otherwise in-process enterprise service). | PARTIAL. Reconcile the actual Leasing outbox table/dispatcher against the technical registry, route validation, exact event schemas and both query transports. #1118 owns producer validation; #1045 owns registry reconciliation. |
| Books ↔ Loans | Loans emits opening, repayment, interest, liability-reclassification and modification/extinguishment events. | Books acknowledges accepted events and queries Loan control balances. | PARTIAL. Books lacks event-specific posting derivation/default presets for liability reclassification and modification/extinguishment; #1112 owns those two gaps. Verify every event, retry/replay and receiver rule. |
| Books ↔ Stock | Stock core inventory purchase/sale/count calls the Books ledger facade directly; Stock consumables separately emit three business events through stock_outbox. | Direct command result and outbox acknowledgement return to Stock. Books has no Stock control-balance query branch despite Stock exposing its own endpoint. | PARTIAL. These are distinct paths. #1110 owns direct-path failure atomicity/recovery; #1119 owns the missing Books control-balance branch. Reconcile stale registry table/dispatcher names under #1045. |
| Books ↔ Payroll | Payroll's composed application persists a durable posting intent and invokes Books journal.post_external; this is not a ledger-event outbox. | Books command result/journal identity is persisted by Payroll. A service/test fallback can call createJournalEntry() directly when the command adapter is absent; main composition does not take that branch. | PARTIAL. Confirm command API/receiver policy, durable retry/recovery and standalone fallback disposition. Do not classify Payroll's Leasing acknowledgement outbox as its Books transport. |
| Books ↔ Treasury | Treasury emits opening, bank-fee, interest, transfer, AR receipt-settlement and AP payment-settlement/return events to Books. | Books acknowledges events and queries Treasury control balances. Payables payment settlement spans Payables, Treasury and Books; it is not a simple Books↔Payables-only contract. | PARTIAL. Trace all event producers/handlers and statement-evidence preconditions, including reversals/returns and settlement idempotency. |
| Books ↔ Receivables | Receivables emits invoice, credit/debit memo, late-fee, cash-received/applied, bad-debt and write-off business events. Books derives journals under its own posting rules. | Books acknowledges events and queries AR trade-receivable control balances. AR cash-clearing/unapplied-cash balances are not conflated with trade receivables. | PARTIAL. Finish event-by-event schema/handler map and verify the distinct receipt capture, invoice allocation and Treasury bank-settlement facts. |
| Books ↔ Payables | Payables emits PAYABLES_INVOICE_POSTED for matched supplier invoices. | Books returns event/journal acknowledgement. The Books control-balance bridge has no Payables query branch; Payables exposes a local endpoint. | PARTIAL. Confirm whether the local AP reconciliation endpoint is intentionally outside the Books bridge or an uncovered tie-out; #1119 owns the bridge branch. Map payment batch hand-off separately with Treasury and preserve #1111's production-wiring gap. |
| Books ↔ Tax | No current Tax-originated Books event/command or Books-originated Tax client/bridge was located in the inspected source inventory. | No current Books→Tax operational query was located; this is not a confirmed absence until Books reporting, Tax reads, API routes and external lodgement paths are fully traced. | NOT CONFIRMED. Existing Tax registry role none only describes absence of trusted Books event production; it does not prove no Books/Tax relationship. Reconcile under #1037/#1045 and distinguish direct interaction from a user-mediated reporting workflow. |
| Books ↔ Assets | Assets emits ASSET_CAPITALIZED, ASSET_DEPRECIATION_POSTED and ASSET_DISPOSED; Books derives the journals, including multi-line disposal when cost data is supplied. | Books acknowledges events. Assets exposes control balances, but Books has no Assets branch in fetchSubledgerBalances. | PARTIAL. #1119 owns the missing Books query branch. Finish all event schemas, handler/posting-rule mapping and asset register tie-out. |
| Books ↔ Projects | Projects emits PROJECT_COST_ALLOCATED to Books. Do not infer current WIP recognition or asset-capitalisation emitters from receiver allowlists/specifications alone. | Books acknowledges the event; no Books→Projects control-balance query branch was located. | PARTIAL. #1114 owns Projects→Assets CIP production wiring; #1117 owns Projects→Receivables invoice hand-off. Reconcile Projects WIP/CIP and control-balance contract against #1041/#1045. |
| Books ↔ Investments | Investments emits investment.trade_buy and investment.trade_sell; no current dividend/corporate-action producer is assumed from Books handlers alone. | Books acknowledges events and queries Investments control balances. | PARTIAL. Complete event/handler and brokerage settlement-source trace; do not confuse use of Treasury-owned Books account roles with a direct Investments↔Treasury service interaction. |

### Pass 1 shared findings and boundaries

- Books is the authoritative journal system of record. Producer modules submit business intent/facts; they do not prescribe arbitrary debit/credit lines. Books independently validates namespace, event payload, posting rules, control-account ownership, period and ledger scope.
- A Books acknowledgement is the result of the originating command/event delivery. It is not automatically a separate business event or an independent reverse-direction business workflow.
- Books-originated control-balance queries are separate read contracts. Current bridge coverage is Leasing, Receivables, Loans, Treasury and Investments. Assets, Payables, Payroll, Projects and Stock have local endpoints but no Books bridge branch; #1119 tracks the five missing branches. Tax has no corresponding endpoint located in the inspected app.
- Stock direct journal calls and Stock consumables outbox delivery are separate interaction contracts and failure boundaries.
- Payroll's durable Books posting command is distinct from its Leasing deduction acknowledgement outbox; its direct-ledger fallback is not used by the main composed application.
- The Payables→Treasury payment hand-off and Treasury→Books settlement events form a multi-party workflow; avoid flattening it into a single pairwise edge.
- The Tax pair remains unresolved, not a confirmed absence. Search the Books reporting/query APIs, Tax service clients, routes, configuration and tests before assigning a final status.
- No new module-specific remediation issue is created from this pass: identified gaps already have owners (#1110–#1119, #1037, #1041 and #1045). Any further distinct finding must be duplicate-checked and reviewed against the full issue standard before issue creation.

### Pass 1 evidence sources

- src/models/shared/cross-module-contracts.js — module roles and current producer/consumer entry points; registry mismatches remain explicit.
- src/models/accounting/ledger-events.js — Books trusted producer namespaces, event acceptance and rejection boundaries.
- src/app.js::fetchSubledgerBalances — Books-originated subledger control-balance queries.
- apps/receivables/service.js, apps/payables/service.js, apps/assets/service.js, apps/investments/service.js, apps/projects/service.js, apps/loans/outbox-dispatcher.js, apps/leasing/service.js, apps/leasing/outbox-dispatcher.js, apps/treasury/service.js, apps/treasury/outbox-dispatcher.js, apps/stock/inventory-service.js, apps/stock/consumables.js, apps/payroll/run-lifecycle-service.js — module producer/command paths.
- docs/specs/modules/entry-books.md and the 11 corresponding module specifications; docs/specs/cross-module-contract-conformance.md; docs/specs/accounting-posting-rules-register.md; docs/specs/receivables-books-posting-rules.md; docs/adr/0016-receivables-cash-settlement-across-treasury-and-books.md.
- Existing tests identified include test/contracts/events/cross-module-conformance.test.js, test/integration/cross-module/receivables-books-reconciliation-tenant.test.js, test/integration/cross-module/payables-treasury-books-settlement-return.test.js, test/integration/cross-module/investments-posting.test.js, test/integration/cross-module/wave3-assets-stock-lifecycle.test.js, and test/integration/shared/shared-outbox-and-stock-dispatch.test.js. These tests were not run.

## 11.13 Pass 2 — Leases against the remaining 10 business modules

**Pass status: 0 / 10 pairs VERIFIED.** The source review identified two implemented inbound operational integrations (Payroll and Treasury), one Leasing→Assets service-level path without production wiring, and a Tax relationship declared in the Leasing specification but not found as a runtime producer/receiver. The other pairings remain NOT INVESTIGATED rather than being marked as confirmed absence. Existing tests were identified but not executed.

| Pair | Direction and current evidence | Classification / outstanding verification |
|---|---|---|
| Leases ↔ Loans | No direct Loans↔Leasing runtime API, event, query or service adapter established in the inspected module compositions. Loan disclosures may aggregate lease liabilities as financial reporting inputs, but that does not establish a direct module interface. | NOT INVESTIGATED. Inspect report aggregation, cross-module read APIs, scheduled jobs and configuration before confirming no direct interaction. |
| Leases ↔ Stock | No direct Leasing↔Stock route, dispatcher or service injection established in the inspected Leasing and Stock applications. | NOT INVESTIGATED. Complete source-wide call-site/config search and check whether vehicle/equipment asset or maintenance references create any actual contract. |
| Leases ↔ Payroll | Payroll emits signed, idempotent PAYROLL_DEDUCTION_ACKNOWLEDGED events from its durable acknowledgement outbox to Leasing's /api/v1/employee-vehicle/payroll-deduction-events inbox. The receiver validates the Entry.Pay HMAC, entity/ledger scope, idempotency, agreement/deed/profile/employee attribution and effective date. The acknowledgement records an actual withheld deduction; it does not move the packaging pool or create another Books journal. No Leasing-originated instruction delivery client/Payroll receiver was located; Payroll reads its own deduction rows in its run lifecycle. | PARTIAL — implemented Payroll→Leasing acknowledgement only. Do not infer the reverse deduction-instruction direction. Review tests and confirm all payroll calculation sources and route reachability. |
| Leases ↔ Treasury | Treasury has a durable treasury_remittance_outbox dispatcher to Leasing's /api/v1/employee-vehicle/provider-remittance-events. Leasing accepts signed PROVIDER_REMITTANCE_ACKNOWLEDGED and PROVIDER_REMITTANCE_REVERSED events. Receiver checks HMAC, entity/ledger scope, allocation, deed/profile/provider/beneficiary, statement evidence and reversal linkage/limits. This records an operational provider-remittance fact, not a second Books journal or packaging-pool movement. | PARTIAL — Treasury→Leasing acknowledgement/reversal path evidenced. Trace the initiating Treasury workflow, external bank evidence, Books acknowledgement prerequisite and any Leasing→Treasury command/query direction. |
| Leases ↔ Receivables | No direct Leasing/Receivables service client, route or outbox/receiver path established in this pass. Provider payments/remittances should not be conflated with AR customer receipts. | NOT INVESTIGATED. Inspect invoicing, customer receivables and any lease-provider billing/settlement lifecycle. |
| Leases ↔ Payables | Leasing enterprise-service initial-condition records permit source labels PAYABLES and TREASURY; this is source attribution on a Leasing record, not proof of a Payables-to-Leasing API/event. No direct Payables client or receiver was established. | NOT INVESTIGATED. Determine whether lessor invoices, payment obligations or supplier data are manually entered, imported, or connected through a real adapter. |
| Leases ↔ Tax | The Leasing module specification declares FBT/RFBA/ECM operational facts as Tax workpaper inputs. The Tax app exposes employee-vehicle GST-component and FBT assessment endpoints, but the inspected Leasing app did not reveal a Tax client, outbox producer or delivery adapter. Leasing has its own tax savings/workpaper functions, which are not themselves a Tax-module integration. | DECLARED ONLY / PARTIAL. Establish whether current supported workflow is manual officer submission, file/export, or a planned direct interface. Do not label a runtime module integration until a producer/receiver is found. |
| Leases ↔ Assets | Leasing persists lease_asset_sync_events when a qualifying ROU asset is activated and has a service-level syncPendingRouAssetsToAssetsService(assetsService) path. The previous source review found no mounted app/main-composition caller or production adapter; the Layer 4 test invokes the service-level path. | PARTIAL — persisted intent and service adapter exist, production wiring/recovery is missing; #1113 owns the gap. Trace event lifecycle, retries, Assets idempotency and Books posting ownership before closure. |
| Leases ↔ Projects | No direct route, event, service injection or consumer was established in the inspected Leasing application composition. | NOT INVESTIGATED. Check project-funded lease acquisition, project asset attribution and WBS cost reporting for actual runtime contracts. |
| Leases ↔ Investments | No direct route, event, service injection or consumer was established in the inspected Leasing application composition. | NOT INVESTIGATED. Check investment-held/managed lease assets or fund-level reporting only where source demonstrates an interface. |

### Pass 2 source and contract observations

- docs/specs/modules/entry-lease.md §1.2 declares the conceptual peer set: Payroll, Treasury, Assets, Books and Tax. The source review confirms current Payroll/Treasury paths, a partial Assets path and a Books outbox path; Tax remains specification-declared only.
- Leasing's inbound machine-to-machine routes are mounted before the ordinary authenticated module routes and enforce first-party module HMAC signatures, idempotency keys and entity/ledger scope.
- Payroll and Treasury acknowledgements are operational evidence, not financial posting instructions. Books remains the sole journal authority.
- Leasing's lease_asset_sync_events queue is a distinct cross-module hand-off from its Books outbox. It must not be described as an already-wired Assets integration merely because a service-level adapter and test exist.
- A sourceModule label on a Leasing record, a shared GL account, a reporting aggregation or a manual user workflow is not sufficient evidence of direct module-to-module communication.
- Existing relevant test files identified include test/integration/modules/leasing/employee-vehicle-payroll-events.test.js, test/integration/modules/leasing/outbox-recovery.test.js, test/integration/cross-module/layer2-treasury-loan-lease-integration.test.js and test/integration/cross-module/layer3-commercial-payroll-stock-tax-integration.test.js. Their existence is not execution evidence; none was run during this documentation pass.

### Pass 2 follow-up

Continue source-wide trace for the six uninvestigated pairs, determine the current manual-versus-integrated Tax workflow, and trace Treasury remittance prerequisites and Payroll acknowledgement production reachability. Only after route composition, scheduled/background callers, config and receiver evidence are reviewed may a pair be marked VERIFIED or CONFIRMED NO INTERACTION.

## 11.14 Pass 3 — Loans against the remaining nine business modules

**Pass status: 0 / 9 pairs VERIFIED.** One current module-to-module data dependency is confirmed (Treasury daily cleared balances consumed by Loans). Tax has an ingestion receiver but no current Loan producer was located. Assets and Investments have reference-only relationships in Loan-owned tables, not verified live module interfaces. Remaining pairs are not yet confirmed absent. Existing test files were identified but not executed.

| Pair | Direction and current evidence | Classification / outstanding verification |
|---|---|---|
| Loans ↔ Stock | No direct Loan↔Stock route, service injection, event producer/receiver or query adapter was located in the inspected module apps/services. | NOT INVESTIGATED. Complete source-wide search for inventory-secured lending, collateral valuation feeds and scheduled workflows before confirming absence. |
| Loans ↔ Payroll | No Loan↔Payroll producer, receiver, route or service adapter was located. Payroll's signed deduction acknowledgement is specific to employee-vehicle Leasing agreements and must not be generalised into loan repayment integration. | NOT INVESTIGATED. Check whether any loan repayment deduction or salary-sacrifice workflow exists beyond Leasing. |
| Loans ↔ Treasury | Main composition in src/app.js creates Treasury first and injects treasuryApp into createLoanApp. The Loan interest-cycle route calls treasuryApp.getTreasuryContextForSlug(slug), then Treasury service getDailyClearedBalanceFeed(accountId, fromDate, toDate). Treasury's service supplies end-of-day cleared balances carried forward across calendar days. Treasury also exposes an authenticated daily-balances HTTP route. The inspected Loan consumer uses the in-process service accessor in the composed app, not an HTTP request. | PARTIAL — Treasury→Loans read/query dependency is implemented; no Loan→Treasury command or event was located. Verify offset-account ownership/scope, route authorization, stale/missing feed behavior and whether standalone Loan composition can operate without Treasury. |
| Loans ↔ Receivables | No direct Loan↔Receivables service client, route, event, query or adapter was located in the inspected source. | NOT INVESTIGATED. Check mixed-purpose lending/customer debt or loan origination/repayment references only where source shows a concrete contract. |
| Loans ↔ Payables | No direct Loan↔Payables service client, route, event, query or adapter was located. Generic supplier invoice/payment functionality is not proof of a loan relationship. | NOT INVESTIGATED. Inspect lender fees, loan servicing invoices and payable settlement only where actual module-owned source demonstrates a path. |
| Loans ↔ Tax | Loan specification §1.2 states that Loans supplies deductible/non-deductible interest summaries to Tax. Tax exposes POST /api/v1/loan-interest-summaries/ingest and service ingestLoanInterestSummary(), which validates tax-period state, idempotency and persists a purpose-lot deductibility calculation. No Loan-side HTTP client, service call, outbox event or producer was located in the Loan app, dispatcher or service search. | DECLARED ONLY / PARTIAL. Tax receiver exists; current producer/delivery is unverified and likely an owned gap under #1037. Confirm manual import/user submission versus intended automated feed and define source snapshot/actor provenance before implementation. |
| Loans ↔ Assets | Loan collateral register stores asset references in Loan-owned loan_collateral_links and exposes collateral-link operations; no Assets service/API client, Assets-originated event or Assets receiver was located. A reference string/ID is not a synchronised asset contract. | REFERENCE ONLY / NOT VERIFIED. Establish whether Assets record identity, ownership, valuation, lien/PPSR status and lifecycle are manually entered or intended to be queried/synchronised. |
| Loans ↔ Projects | No direct Loan↔Projects route, service injection, event or query was located in inspected module source. | NOT INVESTIGATED. Review project finance/drawdown attribution only if a real producer/consumer is found. |
| Loans ↔ Investments | Loan-owned loan_hedge_links stores hedge_instrument_ref, notional and swap rate; Loan calculates hedged exposure from those local rows. Investments app/service search located no matching hedge instrument API, event producer or receiver. The completed Loan remediation plan explicitly described formal Loan-to-Hedge integration with Investments as a gap, even though local reference storage and exposure calculation now exist. | DECLARED / REFERENCE ONLY. Do not describe this as an implemented Investments integration. Reconcile the remediation plan and current issue ownership (including #1037) before creating any separate issue. |

### Pass 3 source and contract observations

- Loan's current Treasury integration is an in-process module-service dependency in the main composed application. The Treasury HTTP daily-balance route also exists, but it is not the transport used by the inspected Loan interest-cycle handler.
- The Treasury feed's business meaning is specifically daily cleared offset balance, not general cash balance, ledger balance or pending/uncleared funds.
- The Loan→Tax relationship has a receiver and specification claim but no located current Loan producer. A receiving endpoint alone does not make the integration complete.
- Loan-owned collateral and hedge reference tables are not sufficient evidence of cross-module data synchronisation. The referenced module must expose a defined identity, read/write contract, authority and lifecycle if this is to become a live integration.
- The Loan remediation plan distinguishes a formal Loan-to-Hedge integration with Investments as a gap. The local Loan calculation currently treats recorded hedge references as inputs; it does not demonstrate Investment instrument existence, validation, lifecycle or accounting designation.
- Existing tests identified include test/integration/cross-module/layer2-treasury-loan-lease-integration.test.js, test/integration/modules/loans/loan-remediation-tier2-kestrel.test.js, and test/unit/modules/loans/loan-treasury-tools-seams.test.js. Their existence is not execution evidence; none was run during this documentation pass.

### Pass 3 follow-up

Trace Treasury feed scope/authorization and standalone behavior, confirm the Loan→Tax ingestion mode, inspect Assets collateral reference lifecycle and reconcile the Loan-to-Hedge planned gap with existing issue ownership. Continue remaining module pairs only after those source findings are recorded. Do not create a duplicate remediation issue where #1037 or an existing module issue already owns the gap.

## 11.15 Pass 4 — Stock against the remaining eight business modules

**Pass status: 0 / 8 pairs VERIFIED.** The source review confirms two distinct declared-but-unimplemented operational relationships (Payables and Receivables) and the already tracked Projects material workflow. No other direct Stock pairings were established from the inspected application/service sources. Uninvestigated relationships remain explicitly unresolved. No tests were executed.

| Pair | Direction and current evidence | Classification / outstanding verification |
|---|---|---|
| Stock ↔ Payroll | No Stock/Payroll service injection, route, event, query or producer/receiver was located in the inspected app/service paths. Payroll run-lifecycle source has no Stock dependency. | NOT INVESTIGATED. Confirm through remaining scheduled jobs, external payroll connectors and source-wide references before recording confirmed absence. |
| Stock ↔ Treasury | No direct Stock/Treasury route, service injection, event, query or adapter was located. Stock purchase uses a Books ledger offset account (cash/bank or AP liability); that is a journal-account reference, not a Treasury account/service integration. | NOT INVESTIGATED. Confirm no bank settlement, inventory financing or cash forecast dependency in remaining background/connector code. |
| Stock ↔ Receivables | Stock specification depicts Receivables supplying a sales-order/dispatch quantity. Receivables invoice creation accepts a SKU string as invoice-line data, but the inspected service does not call Stock, reserve stock, dispatch inventory or carry a Stock movement identity. Stock's own sale path calculates COGS independently. | DECLARED ONLY. Determine whether order-to-cash inventory reservation/dispatch is intended current scope or a future/manual workflow. Do not infer an integration from free-text SKU fields. |
| Stock ↔ Payables | Stock specification describes purchase-order/goods-received-note and landed-cost interaction with Payables, and describes Stock receipt confirmation as input to AP three-way matching. Payables service persists PO and receipt records in its own DB; receipt rows carry supplier/PO, receipt number/type, monetary received amount, receiver and inspection status, but no Stock SKU/item, quantity/UoM, warehouse or Stock movement identity. Stock recordInventoryPurchase independently records item, quantity, unit cost, AP/cash offset, updates quantity/cost layers and posts through Books. Main src/app.js composition mounts Stock and Payables independently; neither app receives the other's service. | PARTIAL / DECLARED ONLY — no production adapter/shared receipt identity. #1120 now owns the bounded Payables↔Stock PO/expected-receipt and actual physical-receipt contract. This is distinct from #1115 Payables→Projects WBS attribution and #1116 Projects↔Stock materials. |
| Stock ↔ Tax | No direct Stock/Tax route, service injection, event, query or adapter was located. Stock's specification describes GST input tax treatment through semantic Books account roles and Books posting rules; this is not a direct Tax-module contract. | NOT INVESTIGATED. Inspect Tax reporting/import routes and external tax integrations before confirming no interaction. |
| Stock ↔ Assets | Stock specification explicitly excludes fixed assets held for long-term use, which are owned by Assets; Stock owns resale inventory and consumables. No Stock/Assets service interface or event path was located in inspected app/service source. | NOT INVESTIGATED. Distinguish the business ownership boundary from any future asset-tagging, spare-parts or maintenance workflow; do not create a relationship without a source-backed contract. |
| Stock ↔ Projects | Stock specification declares receipt of project consumption allocations and return of material cost allocation. Projects records local WBS cost entries and emits PROJECT_COST_ALLOCATED to Books; Stock movement records have no project/WBS source identity and neither app is injected into the other. | PARTIAL — intended two-way material request/actual-cost workflow is not implemented; #1116 owns the contract, adapters and reconciliation. |
| Stock ↔ Investments | No direct Stock/Investments route, service injection, event, query or adapter was located in the inspected app/service source. | NOT INVESTIGATED. Complete remaining source-wide references before confirming absence. |

### Pass 4 source and ownership observations

- Stock's current core inventory purchase path is a Stock-owned transaction that calls the Books ledger facade; it is not a Payables service call, even though the selected Books offset account may be AP control.
- Payables goods receipts and Stock inventory receipts currently represent separate local records. Payables receipt values are monetary and lack item/quantity/location identity; Stock purchase records have item/quantity/cost layers but no Payables PO/GRN identity. This is the concrete reason #1120 is independently actionable.
- Stock's declared Receivables sales-order/dispatch relationship is not evidenced by the current invoice-line SKU field. SKU text does not establish reservation, dispatch, stock availability, COGS, return or AR invoice linkage.
- Stock's Projects material request/actual cost workflow is separately owned by #1116; do not duplicate it in #1120 or #1036.
- Stock and Assets have distinct domain ownership: Stock handles inventory/consumables; Assets handles fixed assets held for use. A future maintenance/spares workflow would need its own evidence and contract rather than assuming it exists.
- No tests were executed in this source/documentation pass. Existing Stock and Payables tests should be mapped to the new contract during #1120 AC-01 and extended for mounted production delivery once AC-02/AC-03 are accepted.

### Pass 4 follow-up

Continue the remaining module pairwise passes in the prescribed order. Separately, #1120 begins with AC-01 source/schema/route/test reconciliation; implementation is blocked pending #1109 contract definition and #1104 architecture approval.

## 11.16 Pass 5 — Payroll against the remaining seven business modules

**Pass status: 0 / 7 pairs VERIFIED.** The Payroll specification explicitly states that net-pay/super payment integration with Treasury is not implemented. The other six pairs have no direct runtime producer/consumer established from the inspected app/service sources; statutory calculations and local cost records are not treated as module interfaces. No tests were executed.

| Pair | Direction and current evidence | Classification / outstanding verification |
|---|---|---|
| Payroll ↔ Treasury | Payroll specification §1.2 states that payment initiation, bank evidence and settlement remain separate Treasury workflows and that no Payroll-to-Treasury payment integration is currently implemented. The Payroll app emits no net-pay/super payment instruction outbox or Treasury delivery adapter. Payroll has a durable obligation/settlement evidence ledger, but it explicitly rejects workflow/outbox/payment-instruction sources as settlement authority; it requires authoritative external settlement evidence and linked Books settlement lines. | DECLARED FUTURE / NOT IMPLEMENTED. This is not a current integration defect by itself. Confirm whether the intended product roadmap still requires an automated payment batch interface; do not create an issue without an approved requirement and duplicate/roadmap review. |
| Payroll ↔ Receivables | No Payroll/Receivables route, service injection, event, query or receiver was located in inspected source. Payroll's employee payables/withholding are not customer AR balances. | NOT INVESTIGATED. Complete source-wide reference/config and external connector checks before confirming no relationship. |
| Payroll ↔ Payables | No Payroll/Payables service adapter or producer/receiver was located. Payroll specification explicitly places contractor supplier invoices outside Payroll ownership. | NOT INVESTIGATED. Check only whether any employee reimbursement/contractor payment workflow is actually implemented in either module; do not infer one from shared payment concepts. |
| Payroll ↔ Tax | Payroll computes PAYG/HELP withholding and employer payroll tax using its own effective-dated statutory rules, then posts the accounting consequence through Books. The Tax app's inspected routes do not expose a Payroll-specific receiver or payroll report ingestion; no Payroll-to-Tax client/outbox was located. ATO remittance is an external-system relationship, not automatically a Payroll↔Tax module relationship. | NOT INVESTIGATED. Distinguish Payroll-owned statutory calculation/export from Tax-module workflows and external ATO lodgement. |
| Payroll ↔ Assets | No Payroll/Assets service injection, route, event, query or adapter was located in inspected app/service source. | NOT INVESTIGATED. Check only for a concrete employee asset allocation, benefit-in-kind or asset-register hand-off before concluding no relationship. |
| Payroll ↔ Projects | Projects stores its own project/WBS labour and time-entry cost records; Payroll run lifecycle stores employee pay lines and calculation batches. No Payroll actual-labour outbox, Projects payroll ingestion route or shared time/payroll line identity was located. | NOT INVESTIGATED. Establish whether project labour costing is deliberately manual/project-owned or intended to be sourced from posted Payroll actuals. Do not infer an integration from both modules tracking labour costs. |
| Payroll ↔ Investments | Payroll owns super/benefit payable calculations and records. No Payroll/Investments route, service injection, event or query was located. A superannuation payable does not imply that Investments manages or receives fund contributions. | NOT INVESTIGATED. Check external super clearing-house and investment account flows separately; classify direct Investments integration only if an actual receiver/producer exists. |

### Pass 5 source and contract observations

- The canonical module specification is docs/specs/modules/entry-pay.md. It explicitly separates Payroll posting to Books from Treasury payment/settlement and says no Payroll-to-Treasury payment integration is currently implemented.
- Payroll's current cross-module event is PAYROLL_DEDUCTION_ACKNOWLEDGED to Leasing only. It confirms an actual withheld employee-vehicle deduction; it is not a Treasury payment instruction, provider remittance or liability settlement.
- Payroll's durable obligation/settlement model records liability evidence and Books settlement linkage. It rejects operational notifications, outbox delivery, payment approval and payment dispatch as authoritative settlement proof. This is an internal Payroll-owned settlement record, not proof of an integration with a particular module.
- Payroll calculates statutory PAYG/HELP/employer tax and super amounts, but the accounting journal goes to Books. A Tax calculation/reporting relationship or ATO lodgement relationship must be traced separately.
- Projects time/cost records and Payroll employee pay lines are separate source records; no current project/WBS payroll cost attribution adapter was found.
- No tests were executed in this source/documentation pass. Existing Payroll-to-Leasing event tests do not establish any of these other pairings.

### Pass 5 follow-up

Continue the remaining module pairwise passes in the prescribed order. Keep the future Payroll-to-Treasury payment interface as NOT IMPLEMENTED unless a current approved requirement is confirmed; do not create an issue from a roadmap statement alone.

## 11.17 Pass 6 — Treasury against the remaining six business modules

**Pass status: 0 / 6 pairs VERIFIED.** Two multi-module settlement relationships are evidenced but incomplete at the direct module boundary: Treasury's AR settlement workflow is operator-mediated using an AR event reference and posts to Books; Payables has a service-level hand-off contract to Treasury but lacks production wiring. Treasury's settlement result is not currently delivered back into Payables' payment item state through a mounted callback. Other pairings remain NOT INVESTIGATED. No tests were executed.

| Pair | Direction and current evidence | Classification / outstanding verification |
|---|---|---|
| Treasury ↔ Receivables | Treasury's POST /api/v1/statements/lines/:id/settle-ar-receipt accepts sourceArReceiptEventId as an operator-supplied reference. Treasury validates a positive cleared receipt transaction against immutable imported statement evidence, links the source AR event ID to the statement line, and emits TREASURY_AR_RECEIPT_SETTLED to Books with bank/statement/source-event identity. It does not call a Receivables service/API or deliver a settlement acknowledgement back to Receivables. Books validates the source AR event/journal and posts the fixed Bank / AR Cash Clearing contract. | PARTIAL — a mediated business relationship exists, but no direct AR↔Treasury adapter or acknowledgement is established. Confirm whether source AR event discovery/selection is manual, and whether Receivables needs a settlement status projection or remains intentionally independent. Preserve ADR-0016 semantics: receipt capture, invoice allocation and bank settlement are separate facts. |
| Treasury ↔ Payables | Payables has durable payment hand-off creation and dispatch methods; Treasury has acceptPayablesHandoff() with Payables producer GUID, payload digest, entity/ledger scope, supplier/invoice/Books provenance and idempotency checks. However Payables dispatch requires injected deliverFn; no concrete production adapter/caller or mounted Treasury hand-off receiver route was located. #1111 owns production reachability. After bank evidence, Treasury settlePayablesPaymentWithBankEvidence() posts TREASURY_AP_PAYMENT_SETTLED to Books; Payables exposes recordPaymentSettled() and recordSupplierPaymentReturn() service methods, but no Treasury→Payables production callback or mounted route was located. #1042 owns end-to-end settlement state assurance. | PARTIAL — service-level Payables→Treasury hand-off exists but is not production-wired; Treasury→Payables settlement/return state acknowledgement is also not wired in the inspected app composition. Do not treat approval, hand-off, execution or Books posting as interchangeable settlement states. |
| Treasury ↔ Tax | Treasury supports virtual sinking-fund buckets that can be labelled for tax cash allocation, but this is a Treasury-owned manual allocation and not a Tax-module API/event. No Tax client, Tax receiver or Tax outbox was located in the inspected Treasury/Tax apps. | NOT INVESTIGATED. Trace whether Tax estimates, BAS/IAS liabilities or approved settlement schedules are imported or manually entered; keep any ATO payment path as a separate external-system relationship. |
| Treasury ↔ Assets | No direct Treasury/Assets service injection, route, event, query or adapter was located in inspected module source. | NOT INVESTIGATED. Check whether fixed-asset acquisition/disposal proceeds or asset purchase payment links exist in supported source; do not infer from bank transactions alone. |
| Treasury ↔ Projects | No direct Treasury/Projects payment, query, event or service adapter was located. Project supplier payments currently pass through Payables where that workflow exists; this does not establish a Projects↔Treasury direct interface. | NOT INVESTIGATED. Trace any project cash forecasting/payment allocation only if actual module-owned source demonstrates a contract. |
| Treasury ↔ Investments | Investments records trade date, settlement date, net settlement amount and posts investment trade facts to Books. No Investments→Treasury payment instruction, Treasury→Investments settlement acknowledgement, or direct app/service injection was located. | NOT INVESTIGATED. Determine whether the current supported model is manual bank transaction matching or whether automated brokerage settlement is an approved capability; don't infer an interface from trade settlement fields. |

### Pass 6 source and contract observations

- Treasury's Receivables settlement is bank-evidence-driven. The source AR receipt event is referenced by ID, but Treasury does not directly consume an AR API or mutate AR allocation state. Books is the receiving accounting authority for the settlement event.
- Payables→Treasury has a durable service-level payload and Treasury acceptance method, but production route/adapter reachability is absent; #1111 owns that specific seam.
- Treasury→Payables settlement/return acknowledgement is a separate lifecycle direction. Payables service methods exist to record the callback, but the inspected Treasury app/service composition does not invoke them. #1042 owns end-to-end bank settlement lifecycle verification and should determine the required status propagation contract before any new issue is considered.
- Treasury's TREASURY_AP_PAYMENT_SETTLED and TREASURY_AP_PAYMENT_RETURNED are Books-facing events. Their presence does not by itself update Payables' operational payment batch/item state.
- Treasury tax sinking-fund buckets are not a Tax-module interaction. Likewise, an Investment trade's settlement date/amount is not a Treasury service contract.
- Existing tests identified include test/integration/cross-module/payables-treasury-books-settlement-return.test.js, test/integration/modules/treasury/statement-import-reconciliation.test.js, and Treasury remittance/recovery suites. Their existence is not execution evidence; no tests were run in this documentation pass.

### Pass 6 follow-up

Continue remaining module passes in order. For #1111, preserve its production hand-off scope. For #1042, ensure AC-02 covers the Treasury-to-Payables settlement/return state propagation question and does not treat Books posting as a substitute for Payables acknowledgement. Do not create a duplicate issue until #1042's ownership and scope are reconciled.

## 11.18 Pass 7 — Receivables against the remaining five business modules

**Pass status: 0 / 5 pairs VERIFIED.** The only source-backed relationship in this pass is the declared Projects-to-Receivables billing hand-off, which remains local-only and is tracked by #1117. Receivables' tax-code lookup is a dependency on the Books tax model, not the separate Entry.Tax business module. Other pairings remain NOT INVESTIGATED. No tests were executed.

| Pair | Direction and current evidence | Classification / outstanding verification |
|---|---|---|
| Receivables ↔ Payables | No direct Receivables/Payables service injection, API client, event producer/receiver or query adapter was located. Customer invoice/receipt and supplier invoice/payment lifecycles use separate module databases and ownership. | NOT INVESTIGATED. Check shared-party master data or customer-as-supplier workflows only where a concrete cross-module contract exists; common party concepts do not establish an integration. |
| Receivables ↔ Tax | Receivables resolves effective-dated tax-code versions via resolveEntryTax from the main application composition. That resolver returns the Books tax model and is used to validate Books-owned tax-code IDs/versions for invoice lines. The separate Entry.Tax app exposes employee-vehicle assessments, loan-interest ingestion and tax-period workpapers, but no Receivables client or Tax receiver for AR invoice tax data was located. | NOT INVESTIGATED as a business-module pair. Record the Books tax catalogue lookup as a Receivables→shared Books capability dependency, not an Entry.Receivables↔Entry.Tax integration. Trace BAS reporting data extraction separately in the platform/external-system passes. |
| Receivables ↔ Assets | No direct Receivables/Assets route, event, service injection or query adapter was located. Receivables invoice lines accept a SKU field as invoice data, but no asset identifier, disposal reference, fixed-asset valuation or Assets service call is established by that field. | NOT INVESTIGATED. Determine whether fixed-asset sale proceeds are handled through manual invoice entry or a future Assets→Receivables workflow; do not infer from generic invoice capability. |
| Receivables ↔ Projects | Projects job-costing service has billUnbilledWip(), which updates local project WIP/time/expense rows to BILLED and stores invoiceRef. It does not call Receivables createInvoice(), receive an AR invoice ID, or persist an AR acknowledgement. The Projects mounted route simply returns the local billing result. | PARTIAL — declared project billing workflow without production hand-off; #1117 owns the invoice request/acknowledgement contract and production integration. |
| Receivables ↔ Investments | No direct Receivables/Investments route, service injection, event, query or adapter was located. Investments' trade events are Books-facing; no customer invoice or AR receipt hand-off is present in inspected Investment source. | NOT INVESTIGATED. Check any managed investment client-fee billing only if a concrete source-owned integration is found. |

### Pass 7 source and contract observations

- Receivables' canonical module specification describes its peer accounting boundaries as Books and Treasury: AR emits business events to Books; Treasury separately settles the bank deposit. The spec does not establish direct AP, Tax, Assets, Projects or Investments adapters.
- The Receivables invoice tax lookup is wired to the Books tax model through erpAppOpts.resolveEntryTax. Do not misclassify this as an Entry.Tax service integration. Books owns the tax-code catalogue and effective-dated versions used to validate invoice line classification.
- The separate Entry.Tax module currently exposes loan-interest summary ingestion and employee-vehicle GST/FBT assessment workflows; no current AR invoice tax feed/consumer was located.
- Projects' billUnbilledWip currently records a local invoiceRef and changes local WIP state; it does not create an AR invoice. #1117 owns that missing business hand-off. Books revenue recognition remains a separate accounting fact.
- Receivables invoice line SKU is descriptive invoice data; it does not prove Stock dispatch, asset disposal or any other module integration.
- No tests were executed in this source/documentation pass. Existing Receivables and Projects tests should be mapped to #1117's mounted-app acceptance scenarios.

### Pass 7 follow-up

Continue remaining module passes in order. Preserve #1117 as the single owner for Projects→Receivables billing integration. Record Books tax-code lookup in the shared platform/Books dependency inventory, not as a Tax module pair.

## 11.19 Pass 8 — Payables against the remaining four business modules

**Pass status: 0 / 4 pairs VERIFIED.** Projects has a confirmed source-attribution gap tracked by #1115. Assets specifications declare a capital-purchase reference relationship, but no runtime adapter was located. AP tax classification is resolved through Books posting rules rather than the Entry.Tax module. No other direct pairings were established. No tests were executed.

| Pair | Direction and current evidence | Classification / outstanding verification |
|---|---|---|
| Payables ↔ Tax | Payables supplier/invoice data includes supplier tax identifiers and tax treatment, and matched supplier invoice events carry subtotal/tax/total/treatment to Books. Expense/asset debit accounts and GST Paid input-tax accounts are resolved via Books posting rules. The inspected Tax app exposes tax periods, Loan interest ingestion and employee-vehicle assessments, but no AP supplier/invoice ingestion or AP-originated Tax client/event was located. | NOT INVESTIGATED as a module pair. The tax calculation/classification used by AP is Books-owned; supplier tax identifiers and TPAR/withholding flags do not prove a direct Entry.Tax integration. Trace ATO/TPAR reporting as an external-system relationship separately. |
| Payables ↔ Assets | Assets specification §1.2 declares that Payables coordinates capital purchases with Assets and its context diagram shows a Payables capital-purchase reference to Assets. Payables invoice capture stores supplier, PO, invoice totals, tax treatment and match/Books provenance, but no fixed-asset ID, asset class, capitalisation request or Assets receiver identity. Assets capitalise assets in its own service and emits ASSET_CAPITALIZED to Books; no Payables client, route, event or adapter was located. | DECLARED ONLY. Current source/spec discrepancy is part of Payables/Assets completeness reconciliation under #1030 and #1045. Confirm whether the supported process is manual capitalisation with source-document reference or an intended direct integration before creating a new issue. |
| Payables ↔ Projects | Payables supplier invoice capture persists invoice header totals and receipt allocations; no invoice-line project/WBS attribution or Projects adapter was located. Projects recordCostEntry accepts local WBS, amount and description but no AP invoice/line source identity. | PARTIAL — supplier-cost attribution is not linked; #1115 owns the AP invoice-line→Projects WBS contract and production hand-off. Distinguish this from Stock goods receipt (#1120) and Projects material issue (#1116). |
| Payables ↔ Investments | No direct Payables/Investments route, service injection, event producer/receiver or query was located. Investment trades and tax lots are owned by Investments and emit trade events to Books; supplier invoice and payment batch workflows are owned by Payables/Treasury. | NOT INVESTIGATED. Check broker invoices, custody fees or investment asset acquisition only if current source demonstrates a concrete AP/Investments contract. |

### Pass 8 source and contract observations

- Payables' canonical specification describes its direct peers as Books (invoice posting), Treasury (payment execution) and Stock (optional goods receipt alignment). It does not establish an active Tax or Projects adapter.
- AP tax treatment is part of the Payables→Books invoice posting contract; Books validates account ownership, tax treatment and AP control semantics. Do not create an AP→Tax edge from GST fields or supplier ABN data.
- Assets specification declares a capital-purchase reference relationship, but Payables and Assets app/service composition remains independent. The declaration must be reconciled as manual/reference-only, planned or an actual missing integration; it is not current runtime evidence.
- Payables→Projects is independently tracked by #1115; the new #1120 Payables↔Stock issue must not absorb invoice-line/WBS attribution.
- Payables→Treasury hand-off is a separate payment workflow (#1111); Treasury bank settlement and Books journal acknowledgement are separate states (#1042).
- No tests were executed in this source/documentation pass. Existing Payables and Assets tests should be mapped to the source/spec reconciliation owners before any implementation is proposed.

### Pass 8 follow-up

Continue remaining module passes in order. Reconcile the Payables↔Assets specification declaration under #1030/#1045 and preserve #1115 as the single owner of supplier invoice cost attribution to Projects. Do not create another issue until those owners have assessed the existing declaration and intended workflow.

## 11.20 Pass 9 — Tax against Assets, Projects and Investments

**Pass status: 0 / 3 pairs VERIFIED.** Assets and Investments are named as Tax source domains in the canonical specifications, but no current producer/receiver path was found. Tax has a CGT parcel database table with both investment and fixed-asset reference types, but the Tax service exposes no CGT ingestion/query methods and the workpaper does not read the table. Projects has no declared Tax relationship in the inspected specification/source. This pass also identified related spec-only Tax boundaries with Books, Payroll and Treasury that correct earlier pair statuses. No tests were executed.

| Pair | Direction and current evidence | Classification / outstanding verification |
|---|---|---|
| Tax ↔ Assets | Assets specification §1.2 declares depreciation/disposal schedules flowing to Tax for tax depreciation and balancing adjustments. Assets service currently emits ASSET_CAPITALIZED, ASSET_DEPRECIATION_POSTED and ASSET_DISPOSED to Books only; no Tax client, Tax route or Tax outbox delivery exists. Tax DB defines cgt_parcels.asset_ref_type FIXED_ASSET, but Tax service has no CGT parcel ingestion/read function and getPeriodWorkpaper does not query cgt_parcels. | DECLARED ONLY / PARTIAL. #1037 AC-06 owns the Assets/other tax integration source/spec reconciliation. Determine whether tax depreciation schedule ingestion is manual, deferred or required; don't assume accounting depreciation equals tax depreciation. |
| Tax ↔ Projects | Projects module specification/service describes WBS costs, CIP treatment and PROJECT_COST_ALLOCATED to Books, but no direct Tax service, route, event or query relationship is declared or located. Project costs may affect tax through Books balances, but that is not a direct Projects↔Tax interface. | NOT INVESTIGATED. Keep indirect Books reporting separate. Only create a direct relationship if a source-backed tax-purpose/project attribute feed is identified. |
| Tax ↔ Investments | Tax specification §1.2 declares realised CGT parcels, holding periods and franking-credit summaries from Investments. Investments currently calculates FIFO tax lots and realised gains locally and emits investment.trade_buy / investment.trade_sell to Books; its app exposes a Books outbox dispatcher but no Tax route/client/adapter. Tax DB has a cgt_parcels table with asset_ref_type INVESTMENT_HOLDING, but Tax service has no ingestion method and getPeriodWorkpaper does not query cgt_parcels. | DECLARED ONLY / PARTIAL. #1037 AC-05 owns CGT/investment tax data reconciliation. Establish whether current supported process is a manual CSV export/import or whether a versioned Investments→Tax parcel feed is required; include holding period, cost-base adjustments, franking and disposal lineage. |

### Pass 9 related Tax specification/source discrepancies

- **Books ↔ Tax:** Tax spec states that it reads authoritative Books trial-balance/GST balances. The mounted Tax app is constructed without a Books service/client; Tax service getPeriodWorkpaper() reads Tax-local loan_interest_tax_summaries and employee-vehicle GST/FBT assessment tables only. No Books query or balance snapshot is assembled in that method. The Receivables resolveEntryTax dependency points to the Books tax-code model, not Entry.Tax, and must not be mistaken for Tax consuming Books balances. Classify Books↔Tax as DECLARED ONLY / PARTIAL pending reconciliation under #1037 AC-03/AC-07.
- **Payroll ↔ Tax:** Tax spec lists PAYG W1/W2 and Entry.Pay as statutory workpaper inputs. Payroll computes PAYG/HELP and employer statutory amounts, but no Payroll producer/Tax receiver was located. The Tax workpaper currently has no Payroll summary table/query. Classify as DECLARED ONLY / PARTIAL, not a verified direct integration.
- **Treasury ↔ Tax:** Tax spec says BAS/FBT settlement obligations flow to Books/Treasury, but the Tax app/service exposes no settlement outbox/dispatcher or Treasury tax-schedule receiver. Treasury's manual virtual sinking-fund buckets are not a Tax integration. Classify as DECLARED ONLY / PARTIAL.
- **Loan ↔ Tax:** Tax has an implemented loan-interest summary receiver and Tax-local persistence; no Loan producer was located. This remains the distinct receiver-without-producer gap recorded in Pass 3.
- **Leases ↔ Tax:** Leasing spec declares FBT/RFBA/ECM facts for Tax workpapers; no Leasing producer/Tax receiver adapter was located. Tax assessment endpoints are assessor-submitted and do not prove direct Leasing delivery.
- **CGT database scaffolding:** Tax DB creates cgt_parcels with INVESTMENT_HOLDING and FIXED_ASSET reference types, but the service has no functions to ingest/query CGT parcels and the current period workpaper does not read the table. Table existence is not an implemented integration or tax workflow.

### Pass 9 source and contract observations

- Tax spec's component diagram declares Books, Loan, Lease, Investments, Payroll and settlement relationships. Current Tax app/service code implements the Loan interest-summary receiver and user-submitted employee-vehicle evidence assessments; it does not implement all the depicted inbound/outbound paths.
- The Tax module currently has a CGT persistence table but no corresponding service API or workpaper consumption. This is a stronger finding than simple absence of an external adapter: the schema is present, but the operational ingestion and calculation lifecycle is not.
- Assets tax depreciation and Investments CGT are distinct source facts; accounting depreciation or investment Books posting cannot substitute for tax-specific schedules/parcels.
- No Tax/Projects direct interface was declared or located. Books aggregation, if implemented, is an indirect data dependency rather than a module-to-module business contract.
- No tests were executed in this source/documentation pass. Existing Tax tests should be mapped to #1037 AC-03/AC-05/AC-06/AC-07 before any remediation scope is set.

### Pass 9 follow-up

Reconcile #1037 AC-03/AC-05/AC-06/AC-07 against these findings, correct any module specification statements that imply runtime integration without evidence, and preserve the distinction between direct module feeds, manual evidence submission, Books-sourced balances and external ATO lodgement. Continue the remaining module passes in order.

## 11.21 Pass 10 — Assets against Projects and Investments

**Pass status: 0 / 2 pairs VERIFIED.** Projects↔Assets is a declared commissioning workflow with partial source scaffolding but no production adapter/acknowledgement path; #1114 owns it. Assets↔Investments is an explicit domain ownership separation, with no direct interaction located. No tests were executed.

| Pair | Direction and current evidence | Classification / outstanding verification |
|---|---|---|
| Assets ↔ Projects | Assets specification declares that it receives completed capital projects from Projects and records sourceProjectId on asset creation. Assets service stores source_project_id on fixed_assets, but no production caller/adapter from Projects was located. Projects has linked_asset_id on its project record but the inspected Projects service does not update it or call Assets. The previous Layer 4 test manually POSTs an Asset with sourceProjectId; this demonstrates API-level record creation under test, not an automatic producer/receiver workflow. | PARTIAL — source reference fields exist, production commissioning hand-off and reverse asset identity acknowledgement are absent; #1114 owns the integration and recovery contract. Trace approved CIP balance, source project/WBS lineage, asset identity, idempotency and Books transfer before closure. |
| Assets ↔ Investments | Assets specification explicitly places marketable shares, ETFs and 8-decimal CGT tax lots outside Assets ownership and assigns them to Investments. Investments owns securities, trades and tax lots; Assets owns fixed assets/PPE and depreciation. No direct service, route, event, query or shared asset identity was located. | NOT INVESTIGATED — strong domain boundary suggests no direct relationship in current scope. Complete final source/config reference search before recording CONFIRMED NO INTERACTION. |

### Pass 10 source and ownership observations

- The Projects→Assets commissioning relationship is more than a prose-only declaration: Assets accepts and persists a source project reference, and Projects has a linked-asset field. However, the source does not provide the production workflow to create the asset from approved CIP, atomically/consistently transfer the project CIP balance, or persist the resulting asset identity back to Projects.
- A test that directly POSTs an Asset with sourceProjectId is not evidence of a mounted cross-module producer or durable recovery. #1114 remains the single owner; do not create a duplicate.
- Assets and Investments are intentionally distinct subledger domains: fixed tangible/intangible assets versus marketable securities and investment tax lots. Their accounting events both reach Books but that common receiver is not an Assets↔Investments integration.
- No tests were executed in this source/documentation pass.

### Pass 10 follow-up

Continue the final Projects anchor pass against Investments. Keep the Projects→Assets commissioning gap with #1114 and the Investments/Assets ownership boundary as separate module responsibilities.

## 11.22 Pass 11 — Projects ↔ Investments

**Pass status: 0 / 1 pairs VERIFIED.** No direct Projects↔Investments relationship is declared in the inspected module specifications or established by current app/service composition. Projects owns project/WBS/CIP and billable-WIP lifecycles; Investments owns securities, trades, tax lots and realised gains. Both publish their own accounting facts to Books, but this shared Books receiver does not create a Projects↔Investments interaction. No tests were executed.

| Pair | Direction and current evidence | Classification / outstanding verification |
|---|---|---|
| Projects ↔ Investments | Projects module specification and service define WBS, cost entries, CIP and billable WIP; Investments specification and service define securities, trades, tax lots and disposals. No project investment funding/portfolio interface, investment-to-project attribution, route, event, query or service injection was located. Main src/app.js constructs and mounts Projects and Investments independently. | NOT INVESTIGATED. No direct interaction is declared or located. Complete source-wide call-site/config search and verify there is no external portfolio/project funding adapter before marking CONFIRMED NO INTERACTION. |

### Pass 11 source and ownership observations

- Projects and Investments both publish their own domain facts to Books, but they do not exchange operational data directly.
- Project CIP commissioning is owned by Projects↔Assets (#1114); it is not an investment acquisition or Investments interaction.
- Investments' trade settlement date and net settlement amounts are not evidence of project funding or a Treasury/Projects service contract.
- No tests were executed in this source/documentation pass.

### Pairwise first-pass completion

The prescribed pairwise order has now covered all 66 unique unordered module pairs at least once in source review (132 directed relationship questions considered). This is **first-pass coverage**, not completion of verification: every pair remains subject to the deeper source/route/configuration/test evidence requirements in the catalogue. Current classifications deliberately retain NOT INVESTIGATED, DECLARED ONLY, PARTIAL and REFERENCE ONLY where evidence is incomplete; no pair is marked VERIFIED or CONFIRMED NO INTERACTION solely because a search returned no match.

### Platform-service inventory — discovery register

| Candidate shared service | Required source review | Status |
|---|---|---|
| Identity and authentication | Issuers, verifiers, middleware, principal types, sessions, service credentials and consumers | PARTIAL — central shared identity store/context-token issuer/verifier in src/app.js using packages/shared-identity; ent_ API credentials and module HMAC remain distinct; #1104 owns convergence/security semantics |
| Authorisation and policy | Permission registries, role/capability checks, delegation, policy evaluation and receiver enforcement | PARTIAL — central RBAC/permission graph and requireAppAccess injected into module apps; module-specific route checks and legacy direct imports remain |
| Outbox/inbox and delivery | Shared packages, module adapters, persistence, dispatch, retries, replay, dead letters and recovery | PARTIAL — packages/shared-outbox used by eight trusted-event producers plus Stock and Payroll hybrid paths; module-owned outbox tables/adapters remain; Books governance audit outbox also uses shared dispatcher |
| Audit and provenance | Shared audit APIs/stores, module-local audit tables, actor propagation and lineage | PARTIAL — multiple core and module-local audit stores/decision records; no single shared module audit API; #1102/#1103 own common provenance/audit convergence |
| Configuration and secrets | Shared config, environment resolution, secret storage, key domains, rotation and consumers | PARTIAL — packages/shared-config provides trusted URL/HMAC and optional local config endpoints; mountStandardModuleEndpoints is used by Leasing, Loans, Stock and Payroll; key-source/rotation decisions remain #1104 |
| Tenant/entity/ledger context | Context resolution, scope propagation, ownership checks and isolation enforcement | PARTIAL — src/app.js injects system slug, source DB, ledger resolver, tenant ERP GUID and ledger ID context; module-local per-tenant DBs and receiver checks still require pair-by-pair conformance |
| Shared contracts/schema validation | Contract registries, schema validators, event envelopes, versioning and consumers | PARTIAL — 12-module role registry and Books event receiver validator exist; producer-side validation and registry/source mismatches remain (#1045, #1118) |
| Reconciliation infrastructure | Shared query/bridge logic, control-balance endpoints, tie-out and exception workflows | PARTIAL — Books fetchSubledgerBalances currently queries five modules; five other module endpoints lack Books bridge branches (#1119); Tax has no control-balance endpoint located |
| Tracing and observability | Core request-tracing middleware and shared-runtime tracing bridge, trace context propagation and outbox instrumentation | PARTIAL — shared bridge exists; Leasing dispatcher and Receivables app retain direct src/middleware imports tracked by #1121 |
| Notifications | Shared notification services, delivery adapters and subscribers | NOT FOUND IN CURRENT SOURCE SEARCH — no common notification service/provider identified; confirm external integrations separately |
| Scheduling/background execution | Job runners, workers, system principals, locking, retries and recovery | PARTIAL — Payroll owns a 30-second acknowledgement outbox timer; no common scheduler/job-runner package identified; module-specific workers and external scheduling remain to be traced |

### External-system inventory — discovery register

| Candidate external system/party | Required source review | Status |
|---|---|---|
| Generic external applications | Entry's public API, managed integration identities, canonical accounting commands, signed webhook subscriptions, external-reference reconciliation and observability | IMPLEMENTED GENERIC PLATFORM — sample POS external module passes a real HTTP command workflow; this is a capability, not proof of any named provider is connected. Outbound webhook destination/egress hardening is open in #1122. |
| Banks and financial institutions | Statement import, payment initiation, settlement confirmation, bank feeds and reconciliation | FILE-BASED / OPERATOR-MEDIATED — Treasury accepts operator-supplied CSV statements; no bank API, credential retrieval or automated feed. Guide explicitly says CSV provenance does not prove direct bank download. |
| Australian Taxation Office (ATO) | BAS/IAS, lodgement, payment, response/status and credential flows | MANUAL / SPECIFICATION-ONLY — Tax produces workpapers/review packs; no ATO API/lodgement client. Leasing ATO residual estimator is a local static statutory calculation, not an ATO connection. |
| Payroll providers | Payroll processing, employee/super data, payment files and acknowledgements | FILE-BASED / OPERATOR-MEDIATED — manual CSV input is documented for Xero, MYOB, Employment Hero or spreadsheets; no provider API/connector. STP Phase 2 export is described in spec but no current source implementation was located. |
| Superannuation funds and clearing houses | Super contributions, remittance batches, acceptance/return confirmations and member allocations | DEFERRED / NO CONNECTOR — Payroll settlement contract explicitly keeps super clearing-house confirmation unavailable until an approved external connector exists. |
| Payment providers | Payment initiation, processing, settlement, webhooks and failure handling | NOT FOUND IN CURRENT SOURCE SEARCH — no payment-provider API/webhook/credential adapter located; Treasury bank-evidence settlement is manual CSV/operator workflow. |
| Accounting/financial platforms | Imports, exports, synchronisation and reconciliation | FILE-BASED / FUTURE — manual CSV workflows exist; TODO references future Xero/QuickBooks/MYOB import wizards; no live API synchronisation connector located. |
| External identity providers | Federation, authentication, provisioning and revocation | NOT FOUND IN CURRENT SOURCE SEARCH — no OAuth/OIDC/SAML federation/provider connector located; current shared identity is Entry-owned. |
| Document/storage services | Upload, retrieval, retention, archival and access control | LOCAL STORAGE ONLY IN INSPECTED PATHS — Books attachments and Loan document metadata/content are stored locally/in SQLite; no S3/Azure/GDrive/OneDrive provider adapter located. |
| Other third parties | Search all integrations, connectors, webhooks, clients and configuration for additional parties | PARTIAL — no additional live third-party API connector found in source search; manual FX rate CSV/import is supported with no rate-provider API located. Continue full deployment/config scan. |

### Relationship status rules

A missing registry entry or absent search result is not evidence of no interaction. A relationship may be marked **CONFIRMED NO INTERACTION** only after relevant producers, consumers, routes, workers, adapters, configuration, specifications and tests have been checked. A specification-only statement must be marked **DECLARED ONLY** until a runtime path is found. A test-injected callback is **TEST-ONLY**, not production integration. Where a route or service exists but is not reachable from application composition, record the path as partial/unwired rather than fully implemented.



## 11.23 Shared platform services — first source-backed dependency inventory

**Status: PARTIAL.** The initial source inventory confirms the principal shared services and several adoption/convergence gaps. It is not yet a complete dependency graph: each module's full call sites, failure semantics, deployment wiring and test coverage still require review. Platform services are not counted as business modules.

| Platform service | Current implementation / owner | Module consumers and relationship | Status / follow-up |
|---|---|---|---|
| Identity and authentication | `packages/shared-identity` plus central identity composition and middleware in `src/app.js`. The main app opens `identity.db`, creates `createSharedIdentity()`, issues/verifies `erp2` typed context tokens and injects auth/identity adapters into satellite apps. | All satellite apps receive central `requireAuth`, `requireAppAccess`, tenant and token-verification adapters. Leasing has additional trusted-identity-context validation. `ent_` scoped API credentials and first-party module HMAC proofs are distinct existing mechanisms, not interchangeable identity tokens. | PARTIAL — shared identity infrastructure exists, but token audiences, revocation/current-principal checks, service identity, delegated grants and key-domain separation are being resolved under #1104. |
| Authorisation and policy | `src/models/auth/permissions.js`, permission graph, `requirePermission`, `requireAppAccess` and receiver-specific checks. | Core app composition injects central middleware into the module apps. Some modules add local duty/role/operation checks; Payroll and Receivables retain direct imports from core auth/middleware as approved transitional exceptions in #159/#808. | PARTIAL — map exact capability/operation enforcement per receiver under #1104; do not assume producer authentication grants business authority. |
| Shared runtime | `packages/shared-runtime` provides transaction/savepoint, UTC timestamp, password and trace bridge primitives. | Shared packages use it; Projects, Leasing service, Stock inventory service and Payroll service use it. Eighteen runtime/service consumers across Receivables, Payables, Assets, Investments, Treasury, Leasing, Loans, Stock, Projects, Payroll and Tax were identified for migration; #1121 now tracks the migration. Two domain-specific `normalizeUtcTimestamp` imports remain local, and five migration/legacy scripts are separately dispositioned. | PARTIAL — residual migration and duplicate implementation review tracked in [#1121](https://github.com/chrissherlock/entry/issues/1121). Preserve domain-specific ledger/auth/date helpers as explicit exceptions. |
| Outbox/inbox delivery | `packages/shared-outbox` owns shared dispatch lifecycle primitives and Books adapter. | Eight trusted-event producers: Receivables, Payables, Leasing, Loans, Treasury, Assets, Projects and Investments. Stock uses it for consumables while its core inventory path calls Books directly. Payroll uses it for Leasing deduction acknowledgements while Books posting uses a separate durable command. Books governance audit intents also use shared dispatch. Tax is not a trusted Books event producer. | PARTIAL — common delivery engine is reused, but persistence tables, producer adapters, route reachability and lifecycle semantics remain module-owned. Stock/Payroll hybrid paths must remain distinct; Leasing uses a custom persistence adapter over shared lifecycle. |
| Configuration and trusted URL/dispatch proofs | `packages/shared-config` provides trusted service URL validation, module HMAC signing/verification, local config persistence and optional standard health/config routes. | Trusted Books URL/HMAC helpers are used by module dispatchers. `mountStandardModuleEndpoints` is currently adopted by Leasing, Loans, Stock and Payroll; other modules expose their own health routes and do not currently mount the standard local config API. | PARTIAL — standard config endpoints are opt-in and not a universal requirement. The package header comment was corrected to describe optional adoption. HMAC key sources, separation, rotation and deployment configuration remain #1104 work. |
| Tenant/entity/ledger context | Central `src/app.js` context composition and module app adapters. | `resolveSystemSlug`, `resolveSourceEntryDb`, `resolveEntryLedger`, `getLedgerId`, `resolveTenantErpGuid`, `verifyContextToken` and accounting-command adapters are injected into satellite apps. Each module also owns a per-system SQLite database and validates ledger/entity context at its own receiver boundary. | PARTIAL — central context is implemented; exact cross-module tenant/ledger binding and token audience semantics remain #1104. |
| Shared contracts and receiver validation | `src/models/shared/cross-module-contracts.js` technical role registry; `src/models/accounting/ledger-events.js` Books event namespace/receiver validation; conformance tests. | Registry covers the 12 operational modules and identifies trusted-event, hybrid, read-only and no-producer roles. It is module-role metadata, not a full business interaction catalogue. | PARTIAL — source/registry mismatches for Leasing and Stock (#1045), producer validation gap for Leasing (#1118), and full business contract catalogue (#1109) remain. |
| Audit and provenance | Core audit services in `src/models/auth/audit.js`, hash-chained Books audit in `src/models/ledger/audit-chain.js`, separate core audit in `src/models/core/audit.js`, Catalog audit events/archiver and Books governance audit outbox. | Module-specific records include Receivables `ar_operational_audit`; Loans `loan_statement_audits` and Loan audit service; Tax period-status audit and immutable assessment decisions; Treasury statement/remittance decision evidence; Leasing approval/decision records; Payables actor/provenance columns. Assets, Projects, Investments and Stock did not show a dedicated module-wide audit table in the inspected DB schema, though event/actor records still require wider review. | PARTIAL — no single shared module audit API/lineage contract yet. #1103 owns common audit persistence/query/lineage and bridging; #1102 owns initiating-principal provenance. Domain-specific operational/approval records remain module-owned. |
| Tracing and observability | `src/middleware/request-tracing.js`, `packages/shared-runtime/tracing-bridge.js`, core structured logger and shared outbox trace hooks. | Main request tracing is central; shared packages consume the neutral tracing bridge. Leasing dispatcher and Receivables app still import trace helpers directly from `src/middleware`. | PARTIAL — migrate residual generic trace imports under #1121; map trace correlation across outbox, receiver, Books journal and audit under #1102/#1103/#1104. |
| Reconciliation and control-balance bridge | Books `src/app.js::fetchSubledgerBalances`, shared control-account enforcement and module-owned `GET /api/v1/reconciliation/control-balances` endpoints. | Books currently queries Leasing, Receivables, Loans, Treasury and Investments. Assets, Payables, Payroll, Projects and Stock have module endpoints but no Books bridge branch. Tax has no equivalent endpoint located. | PARTIAL — five missing Books query branches are tracked by #1119; do not assume all module endpoints have equivalent ownership or response schemas. |
| Scheduling and background execution | No common scheduler/job-runner package was identified in the source search. Payroll's app owns a 30-second timer for its Leasing acknowledgement outbox; other recovery/dispatch paths are module-specific. | Payroll acknowledgement dispatch is the only explicit recurring module timer found in this pass. Other outbox dispatchers and period-end/depreciation workflows are route/manual/worker-specific and need full invocation tracing. | PARTIAL — no central scheduling service established. Trace worker start/stop, system principal, tenant isolation, locking and shutdown semantics before proposing consolidation. |
| Notifications | No common notification service/provider was identified in the current source search (no common email sender/provider or notification package located). | Module-specific UI/status and operational events are not treated as a notification service. | NOT FOUND IN CURRENT SOURCE SEARCH — do not create a shared service requirement unless a real notification use case and owner are established. |

### 11.23.1 Shared configuration contract correction

The header comment in `packages/shared-config/index.js` previously stated that every satellite module owns an `app_config` table and exposes standard `/health` and `/api/v1/config` routes. Source shows that `mountStandardModuleEndpoints()` is an opt-in helper currently used by Leasing, Loans, Stock and Payroll. Other modules expose their own health routes and do not necessarily require a mutable module-config API. The comment is corrected to say modules that need local settings may opt into the helper; no new module config endpoint is required by this inventory alone.

### 11.23.2 Shared platform remediation ownership

- Shared identity, credential/delegation and receiver enforcement convergence: #1104.
- Initiating-principal propagation: #1102.
- Common audit/provenance persistence, query and lineage: #1103.
- Residual generic runtime/tracing imports: #1121.
- Business interaction and service dependency catalogue: #1109.
- Books control-balance bridge coverage: #1119.
- Leasing producer-side event schema validation: #1118.
- Stock/Leasing technical registry metadata reconciliation: #1045.



## 11.24 External systems and third-party boundary — first source-backed inventory

**Status: PARTIAL.** The inspected backend source and canonical operational guides show that current external interactions are predominantly operator-mediated or file-based. No live bank, ATO, payroll-provider, payment-provider, external identity or cloud document-storage API connector was located in this pass. A future specification, tax rule reference or external source field is not evidence of a deployed connection.

| External party/system | Current Entry-facing workflow | Classification and evidence | Outstanding boundary review |
|---|---|---|---|
| Banks and financial institutions | Treasury imports one bank statement CSV per account through POST /treasury/api/v1/statements/import-csv. The import retains original file content/hash, filename, parser version, actor/time, row values and line provenance. Operators obtain the file from the institution and select the Treasury account. | FILE-BASED / OPERATOR-MEDIATED. docs/operations/treasury-bank-statement-import.md explicitly says the importer does not connect to a bank, retrieve credentials or prove the CSV was downloaded directly from a bank. It explicitly lists bank API feeds and automated credential management as not implemented. | Trace how operators obtain files, supported bank CSV variants, credential handling outside Entry (if any), and whether any bank-feed provider is an approved future integration. |
| Australian Taxation Office (ATO) | Entry.Tax creates BAS/IAS/FY workpapers, evidence assessments and accountant review packs. Payroll computes PAYG/HELP obligations. Leasing computes an ATO minimum residual estimate from a local static percentage table. | MANUAL / SPECIFICATION-ONLY. No ATO API, lodgement client, webhook or credential adapter was found in the Tax/Payroll/Leasing app source. ATO residual calculation is local arithmetic using fixed statutory percentages, not an ATO connection. | Confirm external lodgement/payment remains out of scope; identify manual accountant submission and receipt capture requirements. Do not mark a return LODGED based solely on local workflow status. |
| Payroll providers (Xero, MYOB, Employment Hero and spreadsheets) | Payroll CSV parser accepts a generic RFC-4180 employee/gross/employer-tax/withholding/super data file. The user manual describes pasting a CSV exported from Xero, MYOB, Employment Hero or a spreadsheet. | FILE-BASED / OPERATOR-MEDIATED. No provider-specific API client, OAuth connection or webhook was located. The Payroll spec describes STP Phase 2 export payloads, but no current STP generator/transport was located in source. | Confirm whether provider CSV import is a supported ongoing interface or tutorial/manual convenience; separately scope STP Phase 2 output and ATO submission if approved. |
| Superannuation funds / clearing houses | Payroll records super liabilities and settlement evidence requirements. | DEFERRED / NO CONNECTOR. The Payroll settlement contract says super clearing-house confirmation is unavailable until a separately approved connector exists; no SuperStream/clearing-house API adapter was located. | Preserve liability as unpaid until authoritative fund/clearing-house evidence is acquired and verified. |
| Payment providers / bank payment rails | Payables creates payment batches and Treasury stores payment rail/reference fields and records bank-evidenced settlement. | NOT FOUND AS LIVE EXTERNAL CONNECTOR. No Stripe, PayPal, Square, payment gateway, bank payment API, webhook or provider credential adapter was located. Internal Payables→Treasury service hand-off is not an external payment execution connector. | Trace any future ABA file generation/upload and provider return channels separately; do not infer payment execution from batch approval or hand-off. |
| Accounting/financial platforms (Xero, QuickBooks, MYOB) | Existing manual CSV import/export and historical migration documentation; TODO lists future guided CSV/JSON import wizards. | FILE-BASED / FUTURE. No live API synchronisation, OAuth app or webhook connector located. | Keep manual import/export separate from future integration capability; define source authority, idempotency and reconciliation if an API connector is approved. |
| External identity providers | No federated login, user provisioning or external identity token exchange path located. | NOT FOUND IN CURRENT SOURCE SEARCH. Current identity is Entry-owned through shared identity store and internal typed-context/service credentials. | Verify deployment-level reverse proxy/SSO configuration separately; do not infer an application connector from an upstream deployment possibility. |
| Document/object storage providers | Books attachments, Loan facility documents and other module evidence are stored through local SQLite/filesystem paths in inspected code. | LOCAL STORAGE ONLY IN INSPECTED PATHS. No S3, Azure Blob, Google Drive or OneDrive SDK/client was located. | Map retention, backup, access control and any operator-managed external archival separately. Catalog audit archiver is provider-neutral adapter architecture, not proof that a provider is configured. |
| FX/rate data providers | Books FX rates support manual CRUD and CSV import with a source label; Treasury supports FX settlement transaction types. | FILE-BASED / MANUAL. No RBA or commercial rate-provider API client was located. | Confirm rate source authority, effective date, verification and update cadence; keep source labels distinct from authenticated provider integration. |
| Other third parties / regulators | No other live external API/webhook integration identified in this source pass. | NOT FOUND IN CURRENT SOURCE SEARCH. ATO references, statutory percentages and generic payment-rail fields are local domain rules/data, not external calls. | Complete deployment/environment configuration and connector inventory before marking external-system discovery complete. |

### 11.24.1 External transport distinction

The backend does use HTTP fetch for Entry-owned module delivery and cross-module queries (for example, outbox delivery to Books/Leasing and remote Leasing control-balance query when configured). These are internal Entry trust-boundary relationships, authenticated by Entry's own URL/HMAC/token mechanisms. The current source search did not identify a corresponding third-party API call. Browser `fetch()` calls are same-origin module UI requests and are not external-system connectors.

### 11.24.2 External-system status rules

- **LIVE API/CONNECTOR** requires a current backend client/transport, endpoint/configuration, authentication and receiver/response handling.
- **FILE-BASED / OPERATOR-MEDIATED** means Entry accepts or emits a file, but an operator obtains/sends it outside Entry.
- **MANUAL / SPECIFICATION-ONLY** means the workflow is described or locally calculated, but no external transport is implemented.
- **DEFERRED / NO CONNECTOR** means the product explicitly keeps settlement/action unavailable until an approved connector is built.
- **NOT FOUND IN CURRENT SOURCE SEARCH** is not a proof of global absence; deployment configuration and all scripts/connectors still need final scan.



### 11.24.3 Generic external integration platform — implemented capability, no named provider deployment established

Entry exposes a generic external integration boundary:
- Admin-managed integration identities at GET/POST /api/v1/integrations with distinct int:<slug> principals, capability tiers, explicit permissions, ledger restrictions, credential rotation/revocation/reactivation and audit reason requirements.
- External applications can call the public API, including canonical accounting commands, with bearer credentials, idempotency keys, request correlation and X-External-Actor attribution metadata.
- The sample external POS module and test/integration/cross-module/module-architecture.test.js exercise a real HTTP integration workflow, scoped identity creation, journal posting and external-reference trace.
- The transactional outbox can create HMAC-signed webhook subscriptions, rotate subscription secrets, retry failed deliveries, dead-letter exhausted deliveries and support operator replay.
- Integration observability provides trace, external-reference reconciliation and queue metrics.

This establishes an implemented generic integration platform. It does **not** establish that a bank, ATO, payroll provider, payment gateway or accounting SaaS is configured or connected in the current deployment. No provider-specific client/SDK or configured named provider was located.

**Security finding:** webhook subscription target validation currently checks only an HTTP(S) prefix; the dispatcher calls fetch on the persisted URL without an explicit destination allowlist/DNS/redirect policy in the inspected path. The signed payload includes ledger and business-event data. [#1122](https://github.com/chrissherlock/entry/issues/1122) owns the bounded outbound destination/egress hardening, blocked on #1104 architecture approval. Subscription create/rotate audit attribution is tracked under #1103.


### 11.24.4 Repository deployment/configuration sweep

The final repository-level provider configuration search found:
- Root `package.json` has Express as the only production dependency; no bank, payment gateway, payroll-provider, cloud-storage, OAuth/OIDC/SAML or FX-provider SDK is declared.
- No `.env.example` file was present at the inspected branch path.
- Repository search found no provider-specific environment variable families for Xero/MYOB/QuickBooks, ATO/STP/SuperStream, bank feeds, payment gateways, cloud storage or external identity providers.
- The discovered `*_BASE_URL` settings point to Entry-owned module services (Books, Leasing, etc.) and are internal module transport, not third-party provider endpoints.
- The generic webhook subscription target is the only inspected configurable arbitrary external HTTP destination; its destination/egress policy is tracked by #1122.

This closes the first repository-source/configuration pass, but does not inspect production host environment variables, reverse proxies, operator-managed secrets or third-party infrastructure outside the repository. Those deployment surfaces remain NOT INVESTIGATED.


## 11.25 Pass 2 — Leases against the remaining ten business modules

**Pass status: 0 / 10 pairs VERIFIED.** The first source pass distinguishes two implemented one-way operational event paths, one incomplete ROU asset hand-off, one specification-only Tax relationship and one source-label-only Payables reference. The other six pairs remain NOT INVESTIGATED; a missing search hit is not recorded as confirmed absence.

| Pair | Source-backed relationship | Reverse direction / boundary | Classification and owner |
|---|---|---|---|
| Leases ↔ Loans | No direct Leasing↔Loans producer, receiver, client or outbox path was identified in the focused application search. | No reverse path established. A lease liability is posted to Books; that is not a Loan-module relationship. | NOT INVESTIGATED. Inspect both module specs, routes, call sites, configuration and tests before confirming absence. |
| Leases ↔ Stock | No direct Leasing↔Stock route, service injection, event or dispatcher was identified in the focused application search. | No reverse path established. | NOT INVESTIGATED. Continue source and specification review. |
| Leases ↔ Payroll | Payroll persists actual-withholding acknowledgement intent in `payroll_acknowledgement_outbox`; its dispatcher signs and delivers `PAYROLL_DEDUCTION_ACKNOWLEDGED` to Leasing's `POST /api/v1/employee-vehicle/payroll-deduction-events`. Leasing validates module HMAC, entity/ledger scope and idempotency, then stores an immutable operational acknowledgement. | The declared Leasing→Payroll deduction-instruction/schedule-read direction is not wired in the mounted app composition. Payroll reads agreement-linked deduction rows from its own `payroll_calculation_deductions`; no Leasing schedule client or Payroll instruction receiver was located. | PARTIAL — Payroll→Leasing implemented; reverse direction declared but not implemented. #1034 AC-06 owns the wider deduction lifecycle; the spec/ownership matrix has been corrected to distinguish directions. |
| Leases ↔ Treasury | Treasury writes provider remittance acknowledgement/reversal facts to `treasury_remittance_outbox`; `dispatchTreasuryRemittanceOutbox` signs and sends to Leasing's `POST /api/v1/employee-vehicle/provider-remittance-events`. Leasing validates `entry.treasury` HMAC, entity/ledger scope and idempotency, then persists the operational inbox event. | No Leasing→Treasury payment instruction/settlement request path was located. Treasury owns payment execution/evidence and Books posting; Leasing is an operational receiver and does not create a duplicate journal. | PARTIAL — Treasury→Leasing implemented; reverse direction not established. Stale domain/ownership docs were corrected under #1045 AC-05 and linked to #1109. |
| Leases ↔ Receivables | No direct Leasing↔Receivables service client, producer, receiver or outbox path was identified in the focused application search. | No reverse path established. | NOT INVESTIGATED. Check invoicing/customer/debtor references and module specifications before confirming absence. |
| Leases ↔ Payables | Leasing's novated profile/pool records accept source-module labels such as `PAYABLES` and `TREASURY`. | No Payables API client, producer outbox, dispatcher or Leasing receiver was located. A source-module enum/value is attribution metadata, not evidence of a cross-module contract. | REFERENCE ONLY — no runtime module integration established. Confirm the business intent of the source labels before treating them as integration contracts. |
| Leases ↔ Tax | Leasing specifications declare employee-vehicle FBT/RFBA/ECM facts as Tax workpaper inputs. | No Leasing producer/Tax receiver or Tax client was located. Leasing's own GL/tax workpaper route and ATO residual estimator are local Leasing calculations, not a Tax module or ATO integration. | DECLARED ONLY — no runtime integration verified. |
| Leases ↔ Assets | Leasing persists `lease_asset_sync_events`, exposes `GET /api/v1/assets-sync/events`, and has `syncPendingRouAssetsToAssetsService(assetsService)` that calls Assets `capitalizeAsset` / `disposeAsset`. The existing Tier-2 integration test constructs both services and invokes this function directly. | No production Assets-service injection, mounted dispatcher or consumer of the Leasing event route was located in the app composition. | PARTIAL / TEST-ONLY — service and read route exist, production delivery/recovery does not. #1113 owns the production adapter and recovery contract. |
| Leases ↔ Projects | No direct Leasing↔Projects producer, receiver, service injection or outbox path was identified in the focused application search. | No reverse path established. | NOT INVESTIGATED. Continue source/spec/test review. |
| Leases ↔ Investments | No direct Leasing↔Investments producer, receiver, service injection or outbox path was identified in the focused application search. | No reverse path established. | NOT INVESTIGATED. Continue source/spec/test review. |

### Pass 2 evidence and documentation reconciliation

- Payroll→Leasing source: `apps/payroll/run-lifecycle-service.js`, `apps/payroll/acknowledgement-dispatcher.js`, `apps/leasing/app.js` and `apps/leasing/enterprise-service.js`. Existing test: `test/integration/modules/leasing/employee-vehicle-payroll-events.test.js`.
- Treasury→Leasing source: `apps/treasury/service.js`, `apps/treasury/remittance-outbox-dispatcher.js`, `apps/leasing/app.js` and `apps/leasing/enterprise-service.js`. The Payroll/Leasing event test also exercises the Treasury remittance dispatcher and Leasing receiver.
- Leasing→Assets source: `apps/leasing/enterprise-service.js::syncPendingRouAssetsToAssetsService`, `lease_asset_sync_events` and `GET /api/v1/assets-sync/events`. Existing test: `test/integration/modules/leasing/leasing-remediation-tier2.test.js`; the test directly invokes the service function and does not prove production wiring.
- Tax/Payroll direction reconciliation: `apps/payroll/run-lifecycle-service.js` uses Payroll-owned agreement-linked deduction rows; no Leasing schedule-read adapter was located. #1034 AC-06 remains owner.
- Updated `docs/specs/leasing-domain-model.md`, `docs/specs/erp-module-ownership-matrix.md`, `docs/specs/modules/entry-pay.md` and `docs/specs/modules/entry-lease.md`: Treasury provider-remittance producer/receiver is now described as implemented; Leasing→Payroll instructions are explicitly marked declared/not wired; Payroll→Leasing actual-withholding acknowledgement remains implemented.
- The canonical module remains **Leases** (registry key) with implementation directory `apps/leasing`. The additional `apps/leases` directory is a legacy path, not a thirteenth module.

Existing test files are evidence references only; no tests were executed in this catalogue pass.

