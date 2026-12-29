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
| Treasury | Books | Bank, cash, transfer and settlement event paths | Registry/source reconciliation pending |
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
| Assets | Books | Business events: `ASSET_CAPITALIZED`, `ASSET_DEPRECIATION_POSTED`, `ASSET_DISPOSED`. | `apps/assets/service.js` writes `asset_events_outbox`; `dispatchAssetsOutbox` uses `packages/shared-outbox`. | `test/integration/cross-module/wave3-assets-stock-lifecycle.test.js` and Assets module integration tests. |
| Investments | Books | Business events: `investment.trade_buy` and `investment.trade_sell`. Do not infer active dividend/corporate-action producers from Books handlers alone. | `apps/investments/service.js` writes `investment_events_outbox`; `dispatchInvestmentsOutbox` uses the shared outbox. | `test/integration/cross-module/investments-posting.test.js`; `test/integration/cross-module/tieout-and-investments-accounting.test.js`. |
| Projects | Books | Business event: `PROJECT_COST_ALLOCATED`. `PROJECT_WIP_RECOGNIZED` and `PROJECT_ASSET_CAPITALIZED` are not to be listed as active producers without a current emitter. | `apps/projects/service.js` writes `project_events_outbox`; `dispatchProjectsOutbox` uses the shared outbox. | Projects job-costing and cross-module tests; current accounting posting-rules register explicitly distinguishes handler-only event names from active emitters. |
| Loans | Books | Business events currently supported by the producer/Books contract include `LOAN_INTEREST_ACCRUED`, `LOAN_REPAYMENT_POSTED`, `LOAN_OPENING_RECORDED` and `LOAN_INTEREST_ADJUSTED`. Other Books handlers are not assumed to have active emitters. | `apps/loans/outbox-dispatcher.js` writes/dispatches `loan_events_outbox` through the shared Books adapter. | `test/integration/modules/loans/loan-outbox-reconciliation.test.js`; `test/integration/modules/loans/loan-outbox-security.test.js`. Event-specific emitter mapping remains to be enumerated. |
| Leasing | Books | Business events in the current source contract include the `lease.*` lifecycle family and supported `LEASE_*` events. | `apps/leasing/service.js` persists `outbox_events`; `apps/leasing/outbox-dispatcher.js::dispatchLeasingOutbox` sends them to Books. | `test/integration/modules/leasing/outbox-recovery.test.js`. The technical registry currently says `lease_events_outbox` / `dispatchLeaseOutbox`; this does not match the inspected current source and requires registry reconciliation. |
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

## 11.7 Production reachability follow-ups

- **Payables → Treasury:** #588 implemented the service-level hand-off producer and Treasury acceptance logic, but current source review found no concrete production `deliverFn` adapter, Payables dispatch route/worker, Treasury HTTP receiver route or production caller. The existing cross-module test injects a delivery function that directly calls the Treasury service. [#1111](https://github.com/chrissherlock/entry/issues/1111) now owns the separate production adapter/invocation wiring gap; #588's business payload and state contract are not being reimplemented.
- **Stock → Books core inventory:** core inventory purchase/sale/count calls the Books ledger facade directly across separate persistence transactions, distinct from the consumables outbox. [#1110](https://github.com/chrissherlock/entry/issues/1110) owns the separate failure-atomicity and recovery contract.
- **Leasing → Assets ROU register:** Leasing persists lease_asset_sync_events and has a service-level syncPendingRouAssetsToAssetsService(assetsService) method, but the mounted app/main composition does not inject or call the Assets service. [#1113](https://github.com/chrissherlock/entry/issues/1113) owns production adapter and recovery wiring.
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

#1041 AC-05 owns the full subledger/control-account coverage assessment. Do not claim end-to-end tie-out merely because a module exposes a route or because its posting events are accepted. A null adapter result must remain unavailable/unlinked rather than being represented as an in-balance zero.

### 11.10.1 Module-owned reconciliation endpoints and Books bridge status

| Module | Module-owned endpoint/query | Books bridge status | Source evidence |
|---|---|---|---|
| Leasing | GET /leasing/api/v1/reconciliation/control-balances | Queried: remote HTTP when ENTRY_LEASING_BASE_URL is configured; otherwise in-process enterprise context. | apps/leasing/app.js; src/app.js::fetchSubledgerBalances. |
| Receivables | GET /receivables/api/v1/reconciliation/control-balances; getControlBalancesForSlug(). | Queried in-process; Books supplies ledger ID, module GUID and AR control-account code. | apps/receivables/app.js; src/app.js::fetchSubledgerBalances. |
| Loans | GET /loans/api/v1/reconciliation/control-balances; getControlBalancesForSlug(). | Queried in-process. | apps/loans/app.js; src/app.js::fetchSubledgerBalances. |
| Treasury | GET /treasury/api/v1/reconciliation/control-balances; getControlBalancesForSlug(). | Queried in-process. | apps/treasury/app.js; src/app.js::fetchSubledgerBalances. |
| Investments | GET /investments/api/v1/reconciliation/control-balances; getControlBalancesForSlug(). | Queried in-process. | apps/investments/app.js; src/app.js::fetchSubledgerBalances. |
| Assets | GET /assets/api/v1/reconciliation/control-balances. | No Assets branch; not queried by Books bridge. | apps/assets/app.js; src/app.js::fetchSubledgerBalances. |
| Payables | GET /payables/api/v1/reconciliation/control-balances. | No Payables branch; not queried by Books bridge. | apps/payables/app.js; src/app.js::fetchSubledgerBalances. |
| Payroll | GET /payroll/api/v1/reconciliation/control-balances. | No Payroll branch; not queried by Books bridge. | apps/payroll/app.js; src/app.js::fetchSubledgerBalances. |
| Projects | GET /projects/api/v1/reconciliation/control-balances. | No Projects branch; not queried by Books bridge. | apps/projects/app.js; src/app.js::fetchSubledgerBalances. |
| Stock | GET /stock/api/v1/reconciliation/control-balances. | No Stock branch; not queried by Books bridge. | apps/stock/app.js; src/app.js::fetchSubledgerBalances. |
| Tax | No module control-balance endpoint located. | No Tax branch or endpoint to query. | apps/tax/app.js; src/app.js::fetchSubledgerBalances. |

The difference between a module exposing a reconciliation endpoint and Books actually invoking it must remain explicit. #1041 AC-05 owns the contract, coverage and reconciliation decision; #1045 owns registry and posting-rule status reconciliation. No separate query-adapter issue is created because this is already within #1041 AC-05.

### 11.1.1 Payroll posting fallback distinction

The Payroll main application composition supplies `resolveAccountingCommands` from `src/app.js`, so its normal `/payroll/api/v1/runs` and calculation-batch posting path use the durable `payroll_posting_operations` intent and Books `journal.post_external` command. `apps/payroll/run-lifecycle-service.js` also retains a fallback branch that calls the injected Books ledger's `createJournalEntry()` directly when `accountingCommands` is absent. The inspected main composition does not take that branch; the fallback remains reachable to standalone service/test constructions without the command adapter. Catalogue this as a non-main/test fallback, not as a second verified production posting path. The canonical production contract is the durable command path.


### 11.1.2 Loan producer/Books consumer mismatch

The current Loan source exposes live producers for LOAN_LIABILITY_RECLASSIFIED and LOAN_MODIFIED_OR_EXTINGUISHED. The Loan outbox dispatcher allows both event types, and Books' namespace allowlist accepts them. The inspected Books line builder does not contain event-specific derivation for either type, and the default posting-rule presets contain no matching uppercase event mapping. The existing Loan outbox integration test dispatches LOAN_INTEREST_ACCRUED and LOAN_REPAYMENT_POSTED; the Loan remediation tier-one test checks reclassification/modification calculations but does not dispatch these events to Books.

The source review therefore finds a producer/consumer contract gap, not merely an unverified future capability. #1112 owns the focused remediation. LOAN_INTEREST_ADJUSTED is separately classified as a Books handler-only type because no current Loan producer was located.

## 11.7 Production reachability follow-ups

- **Payables → Treasury:** #588 implemented the service-level hand-off producer and Treasury acceptance logic, but current source review found no concrete production `deliverFn` adapter, Payables dispatch route/worker, Treasury HTTP receiver route or production caller. The existing cross-module test injects a delivery function that directly calls the Treasury service. [#1111](https://github.com/chrissherlock/entry/issues/1111) now owns the separate production adapter/invocation wiring gap; #588's business payload and state contract are not being reimplemented.
- **Stock → Books core inventory:** core inventory purchase/sale/count calls the Books ledger facade directly across separate persistence transactions, distinct from the consumables outbox. [#1110](https://github.com/chrissherlock/entry/issues/1110) owns the separate failure-atomicity and recovery contract.
- **Leasing → Assets ROU register:** Leasing persists lease_asset_sync_events and has a service-level syncPendingRouAssetsToAssetsService(assetsService) method, but the mounted app/main composition does not inject or call the Assets service. [#1113](https://github.com/chrissherlock/entry/issues/1113) owns production adapter and recovery wiring.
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

The Books reconciliation bridge in `src/app.js::fetchSubledgerBalances` currently has explicit query branches for Leasing, Receivables, Loans, Treasury and Investments. Assets and Projects expose their own `/api/v1/reconciliation/control-balances` routes, but the inspected Books bridge does not call them; Stock's core inventory reconciliation is not wired through that bridge either. Payables also has no branch in that bridge.

This is a coverage statement about this one Books reconciliation adapter, not a conclusion that no other module-owned report or reconciliation exists. #1041 AC-05 owns the full subledger/control-account coverage assessment; #1036 owns Stock module completeness and #1045 owns module registry/posting-rule evidence reconciliation. Keep these query gaps distinct from event delivery and do not mark a subledger reconciled merely because its Books posting events are accepted.

**AC-01.1 status:** IN PROGRESS — source-backed inventory now distinguishes current runtime paths, service-level/test-only paths, specification-declared but unverified paths, legacy compatibility paths and Books reconciliation queries. Focused follow-ups #1110–#1117 now track eight independently actionable production/consumer gaps. A final completeness pass across every module route, worker, direct call and scheduled/recovery path is still required.


### 11.10.1 Module-owned reconciliation endpoints outside the Books bridge

A further source pass found that some modules expose a reconciliation/control-balance endpoint even though `src/app.js::fetchSubledgerBalances` does not call it:

| Module | Module-owned endpoint / query | Books bridge status | Source evidence |
|---|---|---|---|
| Assets | `GET /assets/api/v1/reconciliation/control-balances` | No Assets branch in `fetchSubledgerBalances`. | `apps/assets/app.js`; response identifies `entry.assets` and fixed-asset NBV role. |
| Payables | `GET /payables/api/v1/reconciliation/control-balances` | No Payables branch in `fetchSubledgerBalances`. | `apps/payables/app.js`; response identifies `entry.books.ap` and AP control role. |
| Payroll | `GET /payroll/api/v1/reconciliation/control-balances` | No Payroll branch in `fetchSubledgerBalances`. | `apps/payroll/app.js`; delegates to Payroll obligation reconciliation. |
| Projects | `GET /projects/api/v1/reconciliation/control-balances` | No Projects branch in `fetchSubledgerBalances`. | `apps/projects/app.js`; delegates to `getControlBalanceReconciliation()`. |
| Receivables | `GET /receivables/api/v1/reconciliation/control-balances` and in-process `getControlBalancesForSlug`. | Receivables is queried through the in-process method, not its module HTTP route. | `apps/receivables/app.js`; `src/app.js::fetchSubledgerBalances`. |

The difference between a module exposing a reconciliation endpoint and Books actually invoking it must remain explicit. Do not claim end-to-end tie-out merely because a route exists. #1041 AC-05 owns the full contract, coverage and reconciliation assessment; #1045 owns registry and posting-rule status reconciliation. No separate query-adapter issue is created until the owner determines whether the transport differences are intentional deployment adapters or an independently actionable gap.
