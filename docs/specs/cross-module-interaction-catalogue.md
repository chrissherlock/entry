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
| Loans | Books | Loan servicing and accounting event paths | Registry/source reconciliation pending |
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
