# Cross-Module Business Interaction Catalogue

- **Status:** Proposed — canonical catalogue and source-reconciliation baseline; implementation conformance remains incomplete
- **Version:** 0.1.0
- **Date:** 2026-12-30
- **Owner:** Entry cross-module integration architecture
- **Tracks:** [#1109 — Establish the canonical cross-module business interaction catalogue](https://github.com/chrissherlock/entry/issues/1109)
- **Related:** [#1041](https://github.com/chrissherlock/entry/issues/1041), [#1045](https://github.com/chrissherlock/entry/issues/1045), [#1104](https://github.com/chrissherlock/entry/issues/1104), [#1102](https://github.com/chrissherlock/entry/issues/1102), [#1103](https://github.com/chrissherlock/entry/issues/1103), #129

> This document establishes the canonical interaction model and source-backed inventory. AC-01.1 completed the 12-module, 66-pair, shared-platform and external-boundary inventory; AC-02.1 specifies canonical contract fields and responsibility boundaries; AC-03.1 reconciles those entries against existing registries, specifications, APIs, producers, receivers and tests. These documentation gates do not claim every interaction is implemented or conformant and do not authorise unrelated implementation or migration. Security semantics remain owned by #1104; initiating-principal provenance by #1102; shared audit/provenance by #1103.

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
11. **No direct cross-module state mutation.** A module MUST NOT write another module's private data or bypass its business rules. Cross-module changes use an explicit business command/capability and are independently validated and executed by the owning receiver. Query/read access is also controlled by the receiver. Direct data-level access is limited to separately authorised and audited migration, provisioning, backup/restore or disaster-recovery operations—not routine integration.

## 2.1 Module ownership and interaction boundary

A module's membership in Entry establishes neither blanket mutual trust nor shared ownership of business data. Modules cooperate through explicitly published business capabilities. The producer states business intent; the receiver retains authority over validation, processing and persistence.

- A producer MUST NOT update another module's tables, database files, private APIs or internal state directly in normal runtime operation.
- A producer MUST request a defined business operation. It MUST NOT send arbitrary low-level field/table mutations or prescribe the receiver's internal persistence steps.
- The receiver independently authenticates the caller, checks the delegated operation and scope, validates business preconditions and invariants, and commits its own state transition.
- Read/query interactions are also controlled: the receiving owner decides what information may be disclosed, to which tenant/principal and at what access tier.
- Direct data-level access is reserved for explicitly authorised operational tasks (migration, provisioning, backup/restore or disaster recovery), separated from ordinary module identities and covered by audit, documentation and tests.
- Shared platform services enforce their own capabilities and do not become generic bypasses around module ownership. External systems are separate, lower-trust principals whose data is validated at the receiving boundary.

The contract catalogue must identify the owning receiver, the permitted business operation, scope and security requirements for every interaction that can disclose or change state.

### 2.2 Mandatory module-to-module API boundary

Every business-module interaction MUST cross the receiving module's published API boundary, including when both modules are mounted in the same Node.js process. This is a logical ownership boundary, not a requirement to deploy modules in separate processes.

- A module MUST NOT receive another module's router or service object through application composition and invoke it directly.
- A module MUST NOT import another module's private service, model, repository, database helper or internal business implementation to perform a cross-module operation or read module-owned business data.
- A module MUST NOT open or query another module's database as a substitute for its API.
- Synchronous queries and commands MUST call the receiver's published endpoint. Asynchronous events MUST enter through the receiver's published ingestion endpoint. Shared transport clients may wrap these API calls but MUST NOT bypass the receiver boundary.
- The receiver MUST authenticate the calling principal/service, validate the exact operation and delegated resource scope, apply its own business rules and record its decision.
- In-process calls remain valid within a module's own implementation and to genuinely neutral shared platform primitives. They MUST NOT exercise another module's business authority.
- Same-process deployment is permitted; same-process service invocation across module ownership boundaries is not.

Every catalogue entry for a synchronous module interaction must record the receiver endpoint, caller identity/capability, tenant/book/ledger/entity scope, request/response contract, timeout, idempotency and failure semantics.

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

<badge>COMPLETE — AC-01.1 VERIFIED</badge>

The business-interaction inventory and classification required by #1109 AC-01.1 is complete. It covers all 12 business modules, all 66 unordered module pairs (132 directed relationship slots), shared platform services, external boundaries, and the identified source, registry, API/event, scheduled/background, delivery, retry, replay and recovery paths. The detailed evidence is recorded in §§11–13 and the pairwise matrix.

**Completeness is not conformance.** Each relationship and interaction retains its evidence/status classification. A complete inventory can—and does—record paths that are test-only, declared-only, partial, duplicated/fragmented, deferred, retired, or confirmed absent. Production enforcement, security, provenance, audit, and producer/receiver implementation gaps remain open under their separately assigned issues.

The older discovery table and its “inventory pending” labels have been superseded by the source-backed inventory and reconciliation below. They are not current status statements.

## 8. Relationship to technical registries and security

- `src/models/shared/cross-module-contracts.js` is the existing technical module-role/contract registry. It must map to canonical catalogue entries; a role such as `trusted_events` or `hybrid` is not a substitute for listing the individual business interactions.
- `docs/specs/cross-module-contract-conformance.md` defines technical envelope, producer trust and delivery conformance. It must link each tested contract to the catalogue.
- #1104 defines authentication, identity, delegation and receiver-side authorisation. Each catalogue entry must reference the applicable security requirements without duplicating or redefining them.
- #1102 defines durable initiating-principal provenance.
- #1103 defines shared audit/provenance. Domain-specific operational records remain owned by their modules and are not indiscriminately removed.

## 9. Contract lifecycle, ownership and change control

### 9.1 Accountable ownership

Each interaction MUST have one accountable **business contract owner**. The owner is the module that owns its business meaning and source facts. Two independently owned facts require two linked contracts.

| Role | Accountability |
|---|---|
| Business contract owner | Owns meaning, name, required facts, lifecycle and compatibility. Names one responsible maintainer. |
| Producer owner | Emits valid facts or requests. Owns producer validation, durable capture, identity and delivery. |
| Receiver owner | Authenticates and authorises callers. Checks scope, schema and business rules before mutation. Records the outcome. |
| Contract registry steward | Owns contract IDs, schema links, version metadata and registry completeness. Does not own business meaning. |
| Architecture approver | Reviews cross-module changes, breaking changes, exceptions and ownership disputes. |
| Security and audit owners | Retain their authority under #1104, #1102 and #1103. |

Record the contract owner and maintainer in the catalogue and registry. Name producer and receiver owners for every active direction. A platform team does not become the business owner because it transports or validates an interaction. Keep disputed interactions PROPOSED until the architecture approver records a decision.

### 9.2 Registration and lifecycle states

Before implementation, register the proposed interaction in the catalogue. Add its registry disposition. Record these fields:

- Stable contract ID, business name and interaction type.
- Business owner, producer and receiver.
- Payload or request/response schema and version.
- Transport or API version, where applicable.
- Scope and authority references.
- Idempotency, ordering, errors and recovery rules.
- Supported producer and receiver versions.
- Lifecycle state and implementation/conformance status.
- Evidence, related issues and replacement details.

Lifecycle state is separate from implementation and conformance status.

#### Books ledger-event schema registration

For each Books ledger-event contract, the machine-readable registry MUST record:

| Field | Requirement |
|---|---|
| `contractId` | Stable, deterministic identifier for the exact event contract version; never derived from array position or display order. |
| `eventType` | Exact canonical wire event-type string. Matching is case-sensitive; do not silently trim, case-fold or alias it during registry lookup. |
| `eventVersion` | Positive safe JSON integer. The registry key is the exact pair `(eventType, eventVersion)`. |
| `schemaId` | Stable, globally unique immutable identifier for the payload schema. It MUST resolve to one artifact and MUST NOT be reassigned. |
| `schemaArtifact` | Source-controlled artifact path and exported schema symbol. A registry row MUST NOT synthesize a schema from a generic template or accept a schema supplied by a Posting Rule/database row. |
| `schemaSha256` | SHA-256 digest of the canonical serialized schema artifact, used to detect in-place schema mutation. Canonical serialization rules are defined with the artifact implementation. |
| `businessOwner` | Canonical module/domain owner accountable for the event's business meaning; not the registry steward or transport sender by default. |
| `producers` | Zero or more source-verified producer identities and source/outbox references. Empty means no verified producer, not that a producer may be inferred. |
| `receiver` | Receiver owner and exact Books ingestion boundary. |
| `lifecycleStatus` | One of the lifecycle states below; independent of producer implementation/conformance status. |
| `implementationStatus` | Evidence-backed producer/receiver disposition (for example IMPLEMENTED, PARTIAL or DECLARED_ONLY); never inferred from lifecycle or schema existence. |
| `evidence` | Source, tests and owning issue references supporting the registration. |
| `replacement` | Required replacement pair and migration reference when deprecated/retired; otherwise null. |

**Identity and uniqueness rules**

1. Exactly one registration MUST exist for each accepted `(eventType, eventVersion)` pair. The pair is unique across the Books receiver, not per ledger, producer, module or Posting Rule.
2. `contractId` and `schemaId` are each independently unique. Slug collisions MUST be detected; a collision requires an explicit stable identifier, never silent aliasing.
3. Registry identity uses the exact canonical `eventType` string and integer `eventVersion`. Case variants are distinct names and MUST NOT be treated as aliases. Invalid whitespace/non-canonical names are rejected at the boundary rather than normalised into another contract.
4. A published schema artifact and its `schemaId` are immutable. Any change to field meaning, type, requiredness, constraints, enum domain, units, authority, idempotency identity or receiver effect requires a new event version and schema ID, consistent with ADR-0037.
5. The Books registry is source-controlled and reviewable. Runtime database configuration may select a Posting Rule for an already registered event; it cannot create, amend, approve or activate a payload schema.

**Custom Posting Rule event policy**

- A Posting Rule is an accounting mapping, not an event-contract registration. Creating or activating a Posting Rule MUST NOT make an otherwise unknown event type valid.
- A custom event MUST use the canonical namespace `custom.<canonical-module-id>.<event-name>`, with a registered business owner from that module. The suffix is a stable lower-case identifier; the complete event name must satisfy the Books event-name length/character constraints.
- Before a custom event can be emitted or accepted, a source-controlled registration MUST provide its exact event/version pair, immutable schema artifact and digest, owner, producer/receiver references, lifecycle state and contract evidence. Registration is delivered through the normal reviewed code/documentation/test change process, not a tenant-editable JSON schema or Posting Rule form.
- Posting Rules remain ledger-scoped accounting configuration. Multiple ledger/module/role/tax-treatment rules may map the same registered event contract; they do not create separate payload schemas or alter its identity.
- A custom event with a Posting Rule but no active schema registration is rejected before inbox or journal mutation. A schema registration without a required active Posting Rule may pass schema validation but remains subject to the existing independent Books posting-rule rejection. Neither control substitutes for the other.
- Existing database rows cannot be assumed present or absent from repository source. Before enforcement, inspect any available deployed/configuration database and explicitly reconcile each custom name. Unregistered rows are not grandfathered into schema acceptance.


| State | Meaning |
|---|---|
| PROPOSED | Design under review. Not a production contract. |
| APPROVED | Meaning, owners, schema and compatibility plan are approved. Production support is not implied. |
| ACTIVE | Approved and supported in production. Producer and receiver obligations are defined. |
| DEPRECATED | Supported only during a documented transition. No new producer is added. |
| RETIRED | No supported producer or receiver depends on this version. Runtime acceptance is removed or blocked. |
| DEFERRED | Not implemented now. Record an owner, reason and review trigger. |
| UNSUPPORTED | Not a supported Entry interaction. Retain the rationale and evidence. |

The normal path is PROPOSED → APPROVED → ACTIVE → DEPRECATED → RETIRED. APPROVED may move to DEFERRED. Do not silently reactivate a retired contract. Require a new version or replacement decision. Do not infer lifecycle from a handler, registry row, test or specification.

### 9.3 Versioning and compatibility

1. Keep contract identity, payload schema, transport/API, module/database and release versions distinct. Link each relevant version.
2. A patch MUST preserve the accepted message set and business meaning.
3. A minor change may add optional information. All supported consumers MUST remain compatible.
4. A major change is required for incompatible fields, types, meaning, authority, scope or lifecycle behaviour.
5. Treat additions as potentially breaking. Test strict receivers, enums, unknown fields and consumer assumptions.
6. Do not emit a new required field until every supported receiver accepts it.
7. Check compatibility across declared producer and receiver version ranges. A successful schema parse is not enough.

For a breaking change, use this rollout order:

1. Publish the new contract version.
2. Deploy receiver support.
3. Deploy producers that use the new version.
4. Prove that old-version traffic has stopped.
5. Remove old-version acceptance.

Do not change a live wire format in place. Do not silently reinterpret an existing version. #1131 established the canonical schema-validation baseline; [#1265 / ADR-0037](../adr/0037-independent-business-event-and-security-envelope-versioning.md) owns the independent business-event and security-envelope version model and exact `(eventType, eventVersion)` identity. PR #1268 implements strict raw event-version validation and independent event/envelope conformance tests without enabling new versions. The explicit immutable v1 schema registry is now published under [#1269 AC-02](https://github.com/chrissherlock/entry/issues/1269) as 68 source-controlled exact-pair registrations. The production generic schema fallback has been replaced by exact registry lookup under #1269 AC-03.1; #1269 AC-03.2 verifies that unregistered pairs are rejected before inbox/journal side effects.

### 9.4 Deprecation and retirement

A deprecation decision MUST record:

- Accountable owner and reason.
- Replacement contract, if one exists.
- Affected producers and receivers.
- Migration steps and effective date.
- Sunset date or release gate.
- Observable completion criteria.

During the transition:

- Receivers MAY accept both versions only for the approved period.
- New producers MUST use the replacement after its activation gate.
- Measure old-version use by producer, receiver and version.
- The owner MUST review progress and resolve migration blockers.
- Do not allow indefinite dual acceptance or silent fallback.

Retirement requires proof that producers and receivers have migrated. Resolve replay and recovery obligations. Remove old runtime acceptance and current documentation. Retain the historical contract identity and migration evidence.

### 9.5 Conformance obligations and release gates

Do not merge or release a new interaction as ACTIVE until its required evidence exists.

- **Catalogue and registry:** Record one canonical ID, one business owner, producer and receiver, lifecycle state and schema version. Map every supported interaction or record an explicit disposition.
- **Producer:** Validate business facts and schema before publication. Commit business state and durable delivery intent atomically where applicable. Preserve stable identity and idempotency.
- **Receiver:** Authenticate the caller and check delegated authority and scope. Validate schema and business rules before mutation. Record the result.
- **Behaviour:** Test valid and invalid messages, duplicates, idempotency, ordering and acknowledgements. Test retries, replay, dead-letter and recovery where applicable.
- **Security and lineage:** Link #1104, #1102 and #1103. Do not copy or weaken their authority.
- **Publication:** Keep OpenAPI, module specifications, compatibility manifests and conformance documents aligned.
- **Evidence:** Record exact test commands, results, CI run, source and commit. Record known limits. An isolated validator test is not runtime conformance.

Conformance is an evidence result, not a lifecycle state. Keep implementation classifications separate. Use IMPLEMENTED, PARTIAL, TEST-ONLY, DECLARED ONLY, DUPLICATED/FRAGMENTED, DEFERRED, RETIRED and CONFIRMED NO INTERACTION as defined in this catalogue.

VERIFIED requires source-backed producer and receiver evidence. It also requires lifecycle, security and test evidence. Every exception MUST have an owner, bounded scope, reason, compensating control, expiry and issue link. An exception is never VERIFIED.

### 9.6 Automated drift detection

The target CI contract gate MUST fail when:

1. A supported catalogue entry has no registry entry.
2. A registry entry has no catalogue disposition.
3. An ACTIVE contract lacks an owner, producer, receiver, schema or version.
4. A production producer or receiver changes without a registry update.
5. Producer, receiver, compatibility or OpenAPI definitions disagree.
6. A breaking change reuses an existing version.
7. A deprecated or retired version is still emitted.
8. Required runtime validation or boundary tests are absent.
9. A conformance exception expires or loses its owner.

The current `npm run check:compatibility` runs the contract suite and compatibility drift tests. Those tests check module-role parity and selected contract mechanisms. They do not prove complete interaction coverage or production use of `validateEventEnvelope()`. They do not prove schema parity for every producer and receiver.

#129 owns the existing CI test foundation. #1131 established the canonical schema-validation baseline. #1269 AC-02 has published the explicit Books event-schema registry for all 68 supported v1 pairs; #1269 AC-03 owns production exact-pair lookup and fail-closed enforcement. The aggregate registry does not imply that runtime enforcement is already active.

### 9.7 Change workflow

Every pull request that adds or changes an interaction MUST:

1. Identify its canonical entry and business owner.
2. State its business reason, type, producer, receiver and scope.
3. Record its compatibility and lifecycle impact.
4. Update the catalogue, registry, schemas and affected specifications.
5. Add producer, receiver and compatibility tests.
6. Link #1104, #1102 and #1103 where relevant.
7. Record release order, migration and recovery steps.
8. Get owner and architecture approval where required.
9. Update status only to the level supported by evidence.

The contract owner is accountable for the decision. The registry steward maintains technical consistency. An implementation issue does not replace a missing contract decision.

### 9.8 Consolidation and architecture decisions

Create separate issues for distinct and independently actionable consolidation work. Search for duplicates first. Apply the canonical issue standard. Record material architecture decisions as ADRs.

## 10. Remaining decisions and conformance work

AC-01.1 inventory completion is verified; it is not a remaining decision. The remaining work is to:

- Close identified contract/implementation mismatches and producer/receiver gaps under their existing owning issues.
- Enforce canonical event, command and query schemas at production boundaries. Test-only validators do not establish production conformance.
- Complete security, initiating-principal provenance and shared audit requirements under #1104, #1102 and #1103.
- Identify and remediate genuine duplicate or fragmented capabilities through their separately assigned issues.
- Implement the catalogue/registry drift checks and lifecycle gates defined in §9.6. #1131 owns this work.

This document is the canonical, source-backed business interaction inventory and reconciliation baseline. It must not be read as a claim that every inventoried interaction is implemented, secure, tested or conformant.


## 11. Source-backed inventory evidence — initial pass 2026-12-29

This section preserves the dated evidence from the initial source-reconciliation pass for #1109 AC-01.1. Its original “partial inventory” wording was a historical status at that point and is superseded by the completed inventory and reconciliation recorded in §§7, 12 and 13. “Current source path” means a producer/receiver or in-process boundary was located in the named source. Referenced tests are existing suites identified during review; they were not necessarily executed as part of the documentation pass.

### 11.1 Module-to-Books interactions

| Producer | Consumer | Interaction type and current business contract | Current source evidence | Existing test evidence / limitation |
|---|---|---|---|---|
| Receivables | Books | Business events: `AR_INVOICE_POSTED`, `AR_CREDIT_MEMO_POSTED`, `AR_DEBIT_MEMO_POSTED`, `AR_LATE_FEE_POSTED`, `AR_CASH_RECEIVED`, `AR_CASH_APPLIED`, `AR_BAD_DEBT_PROVISION`, `AR_WRITE_OFF`. Each is a distinct Receivables fact; Books owns journal derivation. | `apps/receivables/service.js` writes `ar_events_outbox`; `dispatchReceivablesOutbox` uses `packages/shared-outbox`. See also `docs/specs/accounting-posting-rules-register.md` §3. | `test/integration/cross-module/receivables-books-reconciliation-tenant.test.js`; `test/integration/modules/receivables/receivables-http.test.js`. The initial pass did not yet contain the later full crosswalk; see §13 for the subsequent contract/implementation reconciliation. (This does not imply production conformance.) |
| Payables | Books | Business event: `PAYABLES_INVOICE_POSTED` for matched supplier invoices. Books acknowledgement returns its event and journal identities. | `apps/payables/service.js` writes `payables_events_outbox`; `dispatchPayablesOutbox` uses the shared Books adapter. | `test/contracts/events/cross-module-conformance.test.js` exercises the Payables adapter lifecycle and Books acknowledgement. Legacy Books payment-dispatch handler is not evidence of a current Payables producer. |
| Assets | Books | Business events: `ASSET_CAPITALIZED`, `ASSET_DEPRECIATION_POSTED`, `ASSET_IMPAIRED`, `ASSET_DISPOSED`. | `apps/assets/service.js` emits each lifecycle fact through `asset_events_outbox`; Books validates exact schemas and derives capitalization/depreciation/impairment/full disposal journals, preferring the Assets-owned FIXED_ASSETS_NBV control account. | VERIFIED for mounted lifecycle boundary and control-balance tie-out by `test/integration/cross-module/assets-books-lifecycle-boundary.test.js` (#1180). |
| Investments | Books | Business events: `investment.trade_buy` and `investment.trade_sell`. Do not infer active dividend/corporate-action producers from Books handlers alone. | `apps/investments/service.js` writes `investment_events_outbox`; `dispatchInvestmentsOutbox` uses the shared outbox. | `test/integration/cross-module/investments-posting.test.js`; `test/integration/cross-module/tieout-and-investments-accounting.test.js`. |
| Projects | Books | Business events: `PROJECT_COST_ALLOCATED` v2 (source-linked), `PROJECT_BILLABLE_WIP_ACCUMULATED`, `PROJECT_BILLABLE_WIP_RELEASED`, `PROJECT_POC_REVALUED`, `PROJECT_ASSET_CAPITALIZED`. `PROJECT_WIP_RECOGNIZED` is retired. | `apps/projects/service.js` + `apps/projects/app.js` write `project_events_outbox` via `/costs`, `/wip/accumulate`, `/wip/release`, `/poc/revalue` and `/cip-commissionings/dispatch`; `dispatchProjectsOutbox` uses shared outbox with eventVersion. Books validates source/scope/schema/period and derives source-linked/CIP/expense/WIP/PoC/CIP-transfer journals. | VERIFIED in #1181 AC-03 (PR #1308, `4a37d79d`) and #1114 CIP commissioning: `projects-books-ac03-production-boundary.test.js`, `projects-books-control-balance-reconciliation.test.js` and `projects-assets-cip-commissioning.test.js`. |
| Loans | Books | Current producer events: `LOAN_OPENING_RECORDED`, `LOAN_REPAYMENT_POSTED`, `LOAN_INTEREST_ACCRUED`, `LOAN_LIABILITY_RECLASSIFIED`, `LOAN_MODIFIED_OR_EXTINGUISHED`. `LOAN_INTEREST_ADJUSTED` is Books handler-only. | Loan outbox dispatcher allows all five producer events. Books line builder has explicit paths for opening, repayment and interest accrual; no event-specific line builder/default posting preset was located for reclassification or modification/extinguishment. | Existing outbox tests dispatch interest accrual/repayment only; remediation tests exercise calculations but do not dispatch reclassification/modification to Books. [#1112](https://github.com/chrissherlock/entry/issues/1112) owns the two gaps. |
| Leasing | Books | Business events: legacy `lease.accepted`, `lease.commenced`, `lease.schedule_posted`, `lease.modified`, `lease.rate_adjusted`, `lease.casualty_settled`, `lease.terminated_early`, `lease.expired`, `lease.asset_disposed`; fixed enterprise events `LEASE_MODIFIED_OR_REMEASURED`, `LEASE_LIABILITY_RECLASSIFIED`, `LEASE_CASUALTY_OR_TERMINATED`; Novated `LEASE_NOVATED_OPENING_RECORDED` / `LEASE_NOVATED_OPENING_REVERSED`. Six receiver-only names remain `DECLARED_ONLY`. | `apps/leasing/app.js` + `apps/leasing/service.js` validate through `event-contract.js` and write `outbox_events`; `apps/leasing/enterprise-service.js` and `apps/leasing/novated-opening.js` use the same gate; `dispatchLeasingOutbox` delivers to Books. | VERIFIED in #1178: producer-side allowlist/schema (#1118), fixed Books-owned handlers for enterprise remeasurement/reclassification/termination, mounted producer→Books→tie-out E2E evidence and linked legacy reversal. See `test/integration/cross-module/leasing-books-posting-contract-e2e.test.js`. |
| Treasury | Books | Business events include `TREASURY_OPENING_RECORDED`, `TREASURY_BANK_FEE_POSTED`, `TREASURY_INTEREST_EARNED`, `TREASURY_TRANSFER_SETTLED`, `TREASURY_AR_RECEIPT_SETTLED`, `TREASURY_AP_PAYMENT_SETTLED` and `TREASURY_AP_PAYMENT_RETURNED`. Deposit event handlers without a verified current producer are excluded from the active-emitter list. | `apps/treasury/service.js` writes `treasury_events_outbox`; `apps/treasury/outbox-dispatcher.js::dispatchTreasuryOutbox` sends Books events. | `test/integration/modules/treasury/statement-import-reconciliation.test.js`; `test/integration/cross-module/payables-treasury-books-settlement-return.test.js`. |
| Stock | Books | Two distinct event paths: core perpetual inventory emits `STOCK_INVENTORY_PURCHASED`, `STOCK_INVENTORY_SOLD`, `STOCK_INVENTORY_COUNT_ADJUSTED`, and linked `STOCK_INVENTORY_MOVEMENT_REVERSED` compensation events from the ledger-scoped `stock_inventory_outbox`; consumables continue to emit `STOCK_CONSUMABLE_*` from `stock_outbox`. Both use the signed Books ledger-event API and shared delivery lifecycle. | `apps/stock/inventory-service.js` atomically writes Stock movement/projection and `stock_inventory_outbox`; `apps/stock/app.js` dispatches it through `dispatchSharedOutbox` and persists Books acknowledgement IDs. Consumables remain in `apps/stock/consumables.js` and the separate `stock_outbox`. | #1110 integration tests cover durable operation idempotency, Books event handling and retry after uncertain acknowledgement; existing consumables dispatcher tests remain separate. |
| Payroll | Books | Canonical path: durable `payroll_posting_operations` intent invokes Books `journal.post_external` with source `entry.payroll`; `PAYROLL_RUN_POSTED` event declaration is retired. | `apps/payroll/run-lifecycle-service.js` persists the intent before Books posting; Books `journal.post_external` propagates the trusted module producer context so Payroll-owned control accounts accept posting; `/calculations/:id/post` is the mounted production route. | VERIFIED by `payroll-calculation-posting.test.js`, `payroll-posting-recovery.test.js`, and mounted reconciliation test in `payroll-control-balance-reconciliation-api.test.js` (#1179). |

### 11.2 Current non-Books interactions and cross-module queries

| Producer | Consumer | Interaction type | Current source evidence | Status / boundary |
|---|---|---|---|---|
| Payables | Treasury | Command / hand-off request: `PAYABLES_PAYMENT_BATCH_HANDED_OFF`, carrying approved payment item, supplier, amount, currency, payment date/rail and Books invoice provenance. Treasury returns `treasuryPaymentId`. | Payables `POST /payables/api/v1/payment-batches/:id/treasury-handoffs` and `POST /payables/api/v1/treasury-handoffs/dispatch` → signed HTTP receiver `POST /treasury/api/v1/payables-handoffs` → `apps/treasury/service.js::acceptPayablesHandoff`. | **IMPLEMENTED (#1111).** Mounted production routes, signed producer identity, authority checks, receiver validation, retry/recovery and identity reconciliation are verified by `test/integration/cross-module/payables-treasury-production-handoff.test.js`. Acceptance remains distinct from bank execution and Books settlement. |
| Treasury | Loan | Query / internal service read: daily cleared bank balances for a linked offset account, consumed by Loan's daily interest audit. | `apps/treasury/service.js::getDailyClearedBalanceFeed`; `apps/treasury/app.js::getTreasuryContextForSlug`; `apps/loans/app.js` calls the Treasury service for the active system/period. | Current in-process module composition; not a separate HTTP API call. Tenant/system selection and read authority must be included in the catalogue contract. |
| Loan | Tax | Command / submission: `POST /api/v1/loan-interest-summaries/ingest` supplies purpose-apportioned interest summaries to Tax. | Receiver: `apps/tax/app.js` and `apps/tax/service.js::ingestLoanInterestSummary`. | Tax receiver exists, but no current Loan-side producer/call site was located in the source search. Classify as receiver/contract present; producer delivery not verified. |
| Payroll | Leasing | Business event / operational acknowledgement: signed `PAYROLL_DEDUCTION_ACKNOWLEDGED` confirms an actually withheld employee-vehicle deduction and references the Payroll journal. | `apps/payroll/run-lifecycle-service.js` persists `payroll_acknowledgement_outbox`; `apps/payroll/acknowledgement-dispatcher.js` delivers to `/leasing/api/v1/employee-vehicle/payroll-deduction-events`; receiver in `apps/leasing/app.js` / `apps/leasing/enterprise-service.js`. | Implemented signed, idempotent inbox/outbox path. It does not move the Leasing packaging pool or create a second Books journal. |
| Treasury | Leasing | Business event / operational acknowledgement and reversal: `PROVIDER_REMITTANCE_ACKNOWLEDGED` and `PROVIDER_REMITTANCE_REVERSED` carry bank-evidenced provider remittance facts. | `apps/treasury/service.js` writes `treasury_remittance_outbox`; `apps/treasury/remittance-outbox-dispatcher.js` delivers to `/leasing/api/v1/employee-vehicle/provider-remittance-events`; receiver in `apps/leasing/app.js` / `apps/leasing/enterprise-service.js`. | Current producer, dispatcher and receiver were located. This contradicts stale statements in parts of the Leasing domain/ownership documentation that say there is no current producer/receiver; reconcile those documents under AC-03. |
| Leasing | Tax | Proposed/declared workpaper input: employee-vehicle agreement and FBT/RFBA/ECM facts. | Module specifications describe these as Tax inputs, but this pass did not locate a current Leasing-to-Tax producer/receiver implementation. | Not a verified current interaction. Keep separate from current Payroll/Treasury operational acknowledgements. |

### 11.3 Registry and contract reconciliation findings

1. `CROSS_MODULE_CONTRACT_REGISTRY` is a module-role/technical metadata registry, not a catalogue of business interactions. A module-level row cannot enumerate all interaction types, multiple consumers, direct commands, queries and operational acknowledgements.
2. The registry's Leasing row declares `lease_events_outbox` and `dispatchLeaseOutbox`; inspected source uses `outbox_events` and `dispatchLeasingOutbox`.
3. The coarse registry's Stock metadata remains stale: it does not describe either current source outbox. Core perpetual inventory uses `stock_inventory_outbox`; consumables use `stock_outbox`; both dispatch through `dispatchSharedOutbox` from `apps/stock/app.js`.
4. The Payroll registry row represents the Leasing acknowledgement outbox but does not describe the separate durable Books posting-command path. The `hybrid` role is too coarse to serve as the business interaction inventory.
5. Tax's `none` registry role describes absence of trusted Books event production; it does not mean Tax has no cross-module interactions. Its Loan-interest ingest receiver is a separate contract whose producer is not yet verified.
6. Books acknowledgements are outcomes of the corresponding Books posting interactions. The source outbox identity, Books inbox event identity and Books journal identity remain distinct; do not create a false standalone business event for the acknowledgement.
7. Core perpetual inventory and consumables remain distinct business event contracts and outbox tables, but neither uses a direct in-process Books service/database dependency. Each crosses the published signed Books API boundary and retains its own source lifecycle and accounting semantics.

### 11.4 Source and test references reviewed

- Technical registry and envelope: `src/models/shared/cross-module-contracts.js`; `test/contracts/events/cross-module-conformance.test.js`.
- Shared delivery: `packages/shared-outbox/index.js`.
- Books consumer and event namespace/handlers: `src/models/accounting/ledger-events.js`; `src/models/accounting/commands.js`.
- Producer implementations: `apps/receivables/service.js`; `apps/payables/service.js`; `apps/assets/service.js`; `apps/investments/service.js`; `apps/projects/service.js`; `apps/loans/outbox-dispatcher.js`; `apps/leasing/service.js`; `apps/leasing/outbox-dispatcher.js`; `apps/treasury/service.js`; `apps/treasury/outbox-dispatcher.js`; `apps/treasury/remittance-outbox-dispatcher.js`; `apps/stock/inventory-service.js`; `apps/stock/consumables.js`; `apps/stock/app.js`; `apps/payroll/run-lifecycle-service.js`; `apps/payroll/acknowledgement-dispatcher.js`; `apps/tax/app.js`; `apps/tax/service.js`.
- Cross-module tests: `test/integration/cross-module/payables-treasury-books-settlement-return.test.js`; `test/integration/cross-module/layer2-treasury-loan-lease-integration.test.js`; `test/integration/cross-module/layer3-commercial-payroll-stock-tax-integration.test.js`; `test/integration/cross-module/receivables-books-reconciliation-tenant.test.js`; `test/integration/modules/leasing/employee-vehicle-payroll-events.test.js`; `test/integration/modules/treasury/statement-import-reconciliation.test.js`; `test/integration/modules/leasing/outbox-recovery.test.js`.
- Canonical comparison docs: `docs/specs/cross-module-contract-conformance.md`; `docs/specs/trusted-module-posting-authority.md`; `docs/specs/accounting-posting-rules-register.md`; module specifications for Pay, Treasury and Lease.

### 11.5 Initial-pass follow-ups (historical; superseded)

The following bullets recorded work still outstanding at the end of the initial 2026-12-29 pass. They are retained as historical review notes, not as the current AC-01.1 checklist. Subsequent source tracing and reconciliation are recorded in §§12–13 and the pairwise matrix. Any remaining implementation, conformance or documentation defect is tracked under its owning issue; it does not make the inventory incomplete.

- Enumerate current event types and map them to Books handlers/posting rules or other receivers; the later reconciliation in §13 records the verified producer/receiver evidence and explicit gaps.
- Trace direct service calls, module API reads, commands, callbacks, acknowledgements and production-reachable scheduled/background paths; the completed inventory and pairwise matrix record the resulting classifications.
- Record Stock and Leasing registry mismatches against their owning work without prematurely changing implementation; discrepancies remain visible in the reconciliation.
- Reconcile Treasury-to-Leasing implementation with domain/ownership documentation; retain any remaining doc defect with its owning issue.
- Establish Payables-to-Treasury hand-off and Loan-to-Tax summary delivery status; classify unverified or absent paths explicitly rather than infer implementation.
- Identify and issue-link independently actionable business-contract or module-boundary remediation after duplicate search and canonical issue-standard review.

**Historical status at the end of the initial pass:** IN PROGRESS. Superseded by AC-01.1 completion recorded in #1109 and §7. This initial pass did not execute tests.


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

- **Payables → Treasury:** Resolved by [#1111](https://github.com/chrissherlock/entry/issues/1111). #588 provided the service-level hand-off and acceptance contract. #1111 added the mounted Payables hand-off creation and signed dispatch/recovery routes, the mounted Treasury signed receiver route, trusted URL resolution, retry/dead-letter handling and mounted end-to-end tests.
- **Stock → Books core inventory:** purchase/sale/count now write a ledger-scoped Stock movement and `stock_inventory_outbox` row in one Stock transaction, then deliver a signed event to Books over `POST /api/v1/ledger-events`. #1110 owns the API boundary, retry/recovery and reconciliation evidence. This is recoverable eventual consistency, not a distributed ACID transaction.
- **Leasing → Assets ROU register (#1113):** Leasing persists `lease_asset_sync_events` and exposes `POST /leasing/api/v1/assets-sync/dispatch` through the mounted app. The router resolves the tenant Assets service in-process, dispatches activation/modification/termination facts with stable source identity `lease_contract:<contractId>` and schedule version, and records attempts/last error/synced asset ID. Equal-version retries are idempotent; stale/missing/scope-mismatch failures remain pending for retry; sync emits no Books journal. Production wiring, failure/recovery and cross-module reconciliation evidence are verified in `test/integration/cross-module/leasing-rou-assets-production-sync.test.js`: the single Assets asset carries lease source identity, ROU carrying amount, in-service date, useful life, source version and termination state; dispatch leaves Leasing Books outbox rows unchanged and emits no Assets outbox rows.
- **Leasing producer event validation:** the generic contract event route accepts request-supplied eventType/payload without a producer-side allowlist/schema check. [#1118](https://github.com/chrissherlock/entry/issues/1118) owns this producer conformance boundary.
- **Books subledger query coverage:** Assets, Payables, Payroll, Projects and Stock expose control-balance endpoints but are absent from the Books fetchSubledgerBalances bridge. [#1119](https://github.com/chrissherlock/entry/issues/1119) owns the five missing query branches.
- **Projects → Assets CIP commissioning:** implemented in-process contract uses request/approve/dispatch under `/projects/api/v1/cip-commissionings`. Approved CIP cost snapshots create or replay one sourced Assets asset through `capitalizeProjectCipAsset`, persist `linked_asset_id`, and enqueue one `PROJECT_ASSET_CAPITALIZED` Books transfer event. Mounted lifecycle, recovery, failure and Books WIP-to-fixed-asset reconciliation tests pass under #1114 AC-03.1/AC-04.1 with no duplicate asset, outbox or journal.
- **Payables → Projects:** IMPLEMENTED and VERIFIED under [#1115](https://github.com/chrissherlock/entry/issues/1115). Payables captures invoice lines with split project/WBS allocations, dispatches approved/matched/Books-posted allocations to the mounted tenant Projects service, persists acknowledgements and delivers reversal corrections. Projects validates book/ledger/WBS/gate eligibility, emits idempotent source-linked `PROJECT_COST_ALLOCATED` v2 and Books reclassifies recognised supplier cost without duplicate AP.
- **Projects ↔ Stock:** IMPLEMENTED and VERIFIED under [#1116](https://github.com/chrissherlock/entry/issues/1116). Projects persists material requests and dispatches signed HTTP commands to Stock; Stock links actual issues/returns to the request, posts physical/Books COGS movements through its existing Books boundary and dispatches signed HTTP actual-cost events to Projects; Projects records source-linked WBS cost/reversal and Books reclassifies COGS without double-counting inventory. See `projects-stock-material-attribution.test.js`.
- **Projects → Receivables:** IMPLEMENTED and VERIFIED under [#1117](https://github.com/chrissherlock/entry/issues/1117). Projects persists billing/credit requests and dispatches signed HTTP for invoice/credit-note creation; Receivables validates authority, entity/ledger, customer, tax and idempotency, creates the authoritative AR document and returns its identity; Projects marks WIP BILLED or restores it for reissue only after acknowledgement. Books revenue recognition remains separate.
- **Registry metadata:** the Stock and Leasing table/dispatcher names do not match inspected source. #1045 owns registry/posting-rules reconciliation; #1109 records the business-interaction mapping and must not independently rewrite the technical registry.
- **Books reconciliation queries:** the control-balance query coverage and transport differences above are recorded for #1041's reconciliation assurance. No new query-consolidation issue is created at this stage because the current transport variation may be deployment-driven rather than duplicated business functionality.

**Historical status at the time of this note:** IN PROGRESS. Superseded by the completed AC-01.1 inventory and verification recorded in #1109 and §7 of this document.


## 11.8 Specification-declared interactions not verified as current runtime paths

The module specifications and ownership matrix describe additional module-to-module interactions. They are recorded here as declared contracts or intended workflows, not as current implementation. A module's own API accepting a user-supplied reference is not proof that another module is connected to it.

| Declared producer → consumer | Specification claim | Current source review | Existing owner / disposition |
|---|---|---|---|
| Leasing → Assets | Leasing supplies ROU activation, modification/remeasurement and termination facts to the fixed-asset register. | Implemented in-process production contract. Mounted `POST /leasing/api/v1/assets-sync/dispatch` resolves the tenant Assets service. It uses stable `lease_contract:<id>` source identity and schedule version. It supports idempotent retry and emits no duplicate Books journal. Mounted activation, modification, termination, duplicate, lost-response, restart and failure-state tests pass. | #1113 owns production adapter/recovery. #1034 AC-03 and #1038 own closed module lifecycle acceptance. |
| Leasing → Payroll | Leasing supplies novated deduction instructions/schedules for Payroll to apply. | Payroll posting reads agreement-linked rows from its own `payroll_calculation_deductions` table and emits the signed `PAYROLL_DEDUCTION_ACKNOWLEDGED` event to Leasing. No Leasing schedule read client, Payroll instruction receiver or runtime adapter was located. The ownership matrix's “reads schedules read-only” statement is not supported by the inspected Payroll app wiring. | #1034 AC-06 owns the Leasing/Payroll deduction integration lifecycle. #524 defines the versioned contract; #541/#548–#549 implement the acknowledgement direction. Do not conflate the inbound instruction with the outbound actual-withholding acknowledgement. |
| Projects → Assets | Projects commissions approved CIP/WBS costs into the fixed-asset register. | Implemented in-process production contract: request/approve/dispatch under `/projects/api/v1/cip-commissionings` snapshots approved CIP costs, calls Assets `capitalizeProjectCipAsset` with stable `project_cip:<projectId>` identity, updates `linked_asset_id` and emits one `PROJECT_ASSET_CAPITALIZED` Books transfer. Mounted lifecycle, duplicate/lost-response, restart, failure and Books WIP-to-fixed-asset reconciliation tests pass with no double capitalization. | #1114 production commissioning; #1045 and #1038 supply closed module evidence. |
| Projects → Books revenue recognition | Approved project WIP/revenue recognition is posted to Books as a business fact. | The Projects specification describes project.revenue_recognized and the Books event namespace includes PROJECT_WIP_RECOGNIZED, but the inspected Projects producer currently emits PROJECT_COST_ALLOCATED only; no revenue-recognition producer was located. | #1039 AC-05 and #1045 AC-03 own the source/handler reconciliation; do not infer a current revenue-recognition event from the preset/allowlist alone. |
| Payables → Projects | Approved supplier invoice lines are attributed to project/WBS cost. | Implemented in-process production contract under #1115: invoice lines/allocations persist in Payables; `POST /payables/api/v1/project-cost-allocations/dispatch` resolves the tenant Projects service; Projects creates source-linked cost entries and emits `PROJECT_COST_ALLOCATED` v2; Books reclassifies and reversal swaps journal directions. Mounted split, replay, failure and reconciliation tests pass. | VERIFIED under #1115 AC-03.1/AC-04.1 by `payables-projects-cost-attribution.test.js`; #1030/#1039 supply module lifecycle evidence. |
| Projects → Stock | Projects requests material issue/consumption against a project and WBS. | IMPLEMENTED under #1116: Projects persists `project_material_requests` and dispatches signed HTTP commands to Stock `POST /api/v1/internal/project-material-requests`; Stock persists request/lines, validates SKU/warehouse/idempotency and acknowledges `stockRequestId`; retries and lost acknowledgements replay the same request. | VERIFIED under #1116 AC-03.1 by `projects-stock-material-attribution.test.js`. |
| Stock → Projects | Stock reports actual consumed quantity and inventory cost against project/WBS. | IMPLEMENTED under #1116: Stock actual issue/return movements create durable `stock_project_material_attributions` with project/request/line linkage and FIFO/WAC cost; signed HTTP events deliver to Projects `POST /api/v1/internal/stock-material-costs`; Projects creates source-linked WBS cost/reversal events and Books reclassifies Stock COGS without duplicate inventory. | VERIFIED under #1116 AC-03.2/AC-03.3/AC-04.1 by `projects-stock-material-attribution.test.js`; #1036/#1039 own module lifecycle reconciliation. |
| Projects → Receivables | Approved billable WIP/time/expenses and milestones are handed to Receivables for customer invoicing. | IMPLEMENTED under #1117: Projects persists request/outbox and signed HTTP delivery; Receivables validates/creates AR invoice or credit memo and returns authoritative identity; Projects marks BILLED or restores sources only after acknowledgement; retries replay same AR document. | VERIFIED under #1117 AC-03.1/AC-03.2/AC-04.1 by `projects-receivables-billing-handoff.test.js`; Books revenue recognition remains separate. |
| Payables → Assets | Payables requests fixed-asset acquisition for capital supplier invoices and reversals. | Implemented #1183: Payables captures asset id/class/capital-purchase mode, enqueues signed `PAYABLES_CAPITAL_PURCHASE_REQUESTED`/`REVERSED` events through `payables_capital_purchase_outbox`, and Assets receives SINGLE/SPLIT/APPEND capitalisation with replay/reversal linkage. | VERIFIED by `payables-assets-capital-purchase.test.js`; #1045/#1030 record source/spec reconciliation. |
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

[Issue #159 — Retire extracted operational domains from Entry.Books](https://github.com/chrissherlock/entry/issues/159) was reopened on 2026-12-29 after source review confirmed that `apps/leases`, its separate database/provisioning, writable API routes and `/leases` mount remain present despite the 2026-12-28 closure. #402 has completed canonical Novated profile/service parity, satisfying the feature prerequisite for removal. #159 now has one explicit outstanding acceptance criterion for removing the duplicate legacy app and compatibility path after checking the actual local database state. No duplicate retirement issue was created.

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
| Payroll | GET /payroll/api/v1/reconciliation/control-balances. | Queried by Books via #1119 HTTP bridge for `entry.pay`; returns mapped liability-role balances (`NET_PAY_LIABILITY`, `PAYG_WITHHOLDING_LIABILITY`, `SUPERANNUATION_LIABILITY`, `PAYROLL_TAX_LIABILITY`) with exact Books control-account tie-out and pending settlement separation. | apps/payroll/app.js; apps/payroll/obligation-subledger.js; src/models/ledger/control-accounts.js; `payroll-control-balance-reconciliation-api.test.js` (#1179). |
| Projects | GET /projects/api/v1/reconciliation/control-balances. | Queried by Books via #1119 HTTP bridge for `entry.projects`; returns ledger/entity-scoped PROJECT_WIP and PROJECT_CONTRACT_LIABILITY subledger balances and pending outbox net for exact tie-out. | apps/projects/app.js; apps/projects/service.js::getControlBalanceReconciliation; src/models/ledger/subledger-balance-client.js. |
| Stock | GET /stock/api/v1/reconciliation/control-balances. | No Stock branch; not queried by Books bridge. #1119 owns the missing branch. | apps/stock/app.js; src/app.js::fetchSubledgerBalances. |
| Tax | No module control-balance endpoint located. | No Tax branch or endpoint to query. | apps/tax/app.js; src/app.js::fetchSubledgerBalances. |

The difference between a module exposing a reconciliation endpoint and Books actually invoking it must remain explicit. #1041 AC-05 owns the contract, coverage and reconciliation decision; #1045 owns registry and posting-rule status reconciliation. The focused implementation follow-up is [#1119](https://github.com/chrissherlock/entry/issues/1119); #1041 AC-05 retains the parent-level reconciliation gate.

**Historical status at the time of this note:** IN PROGRESS. Superseded by AC-01.1 completion. The source-backed inventory now distinguishes current runtime paths, service/test-only paths, declared-but-unimplemented interactions, legacy compatibility surfaces and Books reconciliation queries. Follow-up issues track implementation and conformance gaps; their existence does not mean the inventory itself is incomplete. No tests were executed in this historical review.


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
| 1.2 | Books ↔ Leases | PARTIAL |
| 1.3 | Books ↔ Loans | PARTIAL |
| 1.4 | Books ↔ Stock | PARTIAL |
| 1.5 | Books ↔ Payroll | PARTIAL |
| 1.6 | Books ↔ Treasury | PARTIAL |
| 1.7 | Books ↔ Receivables | PARTIAL |
| 1.8 | Books ↔ Payables | PARTIAL |
| 1.9 | Books ↔ Tax | DECLARED ONLY / PARTIAL |
| 1.10 | Books ↔ Assets | PARTIAL |
| 1.11 | Books ↔ Projects | PARTIAL |
| 1.12 | Books ↔ Investments | PARTIAL |
| 2.3 | Leases ↔ Loans | CONFIRMED NO INTERACTION |
| 2.4 | Leases ↔ Stock | CONFIRMED NO INTERACTION |
| 2.5 | Leases ↔ Payroll | PARTIAL |
| 2.6 | Leases ↔ Treasury | PARTIAL |
| 2.7 | Leases ↔ Receivables | CONFIRMED NO INTERACTION |
| 2.8 | Leases ↔ Payables | REFERENCE ONLY |
| 2.9 | Leases ↔ Tax | DECLARED ONLY / PARTIAL |
| 2.10 | Leases ↔ Assets | PARTIAL / TEST-ONLY |
| 2.11 | Leases ↔ Projects | CONFIRMED NO INTERACTION |
| 2.12 | Leases ↔ Investments | CONFIRMED NO INTERACTION |
| 3.4 | Loans ↔ Stock | CONFIRMED NO INTERACTION |
| 3.5 | Loans ↔ Payroll | CONFIRMED NO INTERACTION |
| 3.6 | Loans ↔ Treasury | PARTIAL |
| 3.7 | Loans ↔ Receivables | CONFIRMED NO INTERACTION |
| 3.8 | Loans ↔ Payables | CONFIRMED NO INTERACTION |
| 3.9 | Loans ↔ Tax | DECLARED ONLY / PARTIAL |
| 3.10 | Loans ↔ Assets | REFERENCE ONLY / NOT VERIFIED |
| 3.11 | Loans ↔ Projects | CONFIRMED NO INTERACTION |
| 3.12 | Loans ↔ Investments | IMPLEMENTED / VERIFIED — signed instrument read and lifecycle snapshot (#1124) |
| 4.5 | Stock ↔ Payroll | CONFIRMED NO INTERACTION |
| 4.6 | Stock ↔ Treasury | CONFIRMED NO INTERACTION |
| 4.7 | Stock ↔ Receivables | DECLARED ONLY / TARGET |
| 4.8 | Stock ↔ Payables | PARTIAL / DECLARED ONLY |
| 4.9 | Stock ↔ Tax | CONFIRMED NO INTERACTION |
| 4.10 | Stock ↔ Assets | CONFIRMED NO INTERACTION |
| 4.11 | Stock ↔ Projects | VERIFIED (#1116) |
| 4.12 | Stock ↔ Investments | CONFIRMED NO INTERACTION |
| 5.6 | Payroll ↔ Treasury | DECLARED FUTURE / NOT IMPLEMENTED |
| 5.7 | Payroll ↔ Receivables | CONFIRMED NO INTERACTION |
| 5.8 | Payroll ↔ Payables | CONFIRMED NO INTERACTION |
| 5.9 | Payroll ↔ Tax | REFERENCE ONLY / INDIRECT VIA BOOKS |
| 5.10 | Payroll ↔ Assets | CONFIRMED NO INTERACTION |
| 5.11 | Payroll ↔ Projects | REFERENCE ONLY / INDIRECT VIA BOOKS |
| 5.12 | Payroll ↔ Investments | CONFIRMED NO INTERACTION |
| 6.7 | Treasury ↔ Receivables | PARTIAL |
| 6.8 | Treasury ↔ Payables | PARTIAL |
| 6.9 | Treasury ↔ Tax | DECLARED ONLY / NOT IMPLEMENTED |
| 6.10 | Treasury ↔ Assets | REFERENCE ONLY |
| 6.11 | Treasury ↔ Projects | CONFIRMED NO INTERACTION |
| 6.12 | Treasury ↔ Investments | DECLARED ONLY / REFERENCE ONLY |
| 7.8 | Receivables ↔ Payables | CONFIRMED NO INTERACTION |
| 7.9 | Receivables ↔ Tax | CONFIRMED NO INTERACTION |
| 7.10 | Receivables ↔ Assets | CONFIRMED NO INTERACTION |
| 7.11 | Receivables ↔ Projects | PARTIAL |
| 7.12 | Receivables ↔ Investments | CONFIRMED NO INTERACTION |
| 8.9 | Payables ↔ Tax | CONFIRMED NO INTERACTION |
| 8.10 | Payables ↔ Assets | IMPLEMENTED / VERIFIED (#1183) |
| 8.11 | Payables ↔ Projects | IMPLEMENTED / VERIFIED (#1115) |
| 8.12 | Payables ↔ Investments | CONFIRMED NO INTERACTION |
| 9.10 | Tax ↔ Assets | DECLARED ONLY / PARTIAL |
| 9.11 | Tax ↔ Projects | CONFIRMED NO INTERACTION |
| 9.12 | Tax ↔ Investments | DECLARED ONLY / PARTIAL |
| 10.11 | Assets ↔ Projects | PARTIAL — #1114 |
| 10.12 | Assets ↔ Investments | CONFIRMED NO INTERACTION |
| 11.12 | Projects ↔ Investments | CONFIRMED NO INTERACTION |

The register is intentionally unverified at this stage. Existing Books-centred source inventory is useful evidence but does not by itself complete a pair review or establish the absence of a reverse interaction.

## 11.12 Pass 1 — Books against all other business modules

**Pass status: 0 / 11 pairs VERIFIED.** All 11 pairs now have first-pass source/specification evidence, but none is marked VERIFIED because each requires complete route/call-site, receiver, lifecycle and reverse-direction review. Existing test files were identified but not executed in this documentation pass.

| Pair | Books-facing direction | Reverse direction / response | Current classification and outstanding work |
|---|---|---|---|
| Books ↔ Leases | Leasing emits lease lifecycle/opening/reversal events through `outbox_events` and `dispatchLeasingOutbox` to the Books ledger-event receiver. | Books returns event and journal acknowledgement. Books queries Leasing control balances through the reconciliation bridge. | **IMPLEMENTED (#1178).** Producer allowlist/schema validation (#1118), exact immutable schemas, fixed Books enterprise handlers, mounted producer→Books→tie-out evidence and linked legacy reversal are verified. Six receiver-only names remain `DECLARED_ONLY` vocabulary. |
| Books ↔ Loans | Loans emits opening, repayment, interest, liability-reclassification and modification/extinguishment events. | Books acknowledges accepted events and queries Loan control balances. | PARTIAL. Books lacks event-specific posting derivation/default presets for liability reclassification and modification/extinguishment; #1112 owns those two gaps. Verify every event, retry/replay and receiver rule. |
| Books ↔ Stock | Stock core inventory purchase/sale/count emits three `STOCK_INVENTORY_*` events through `stock_inventory_outbox`; consumables separately emit three `STOCK_CONSUMABLE_*` events through `stock_outbox`. Both use the signed Books ledger-event API. | Books validates and posts each event, then returns event and journal IDs for durable Stock acknowledgement. Books still has no Stock control-balance query branch despite Stock exposing its own endpoint. | PARTIAL pending #1110 end-to-end failure/recovery acceptance; #1119 owns the missing Books control-balance query branch. Keep the two Stock outboxes and their event semantics distinct. |
| Books ↔ Payroll | Payroll's composed application persists a durable posting intent and invokes Books journal.post_external; this is not a ledger-event outbox. | Books command result/journal identity is persisted by Payroll. A service/test fallback can call createJournalEntry() directly when the command adapter is absent; main composition does not take that branch. | PARTIAL. Confirm command API/receiver policy, durable retry/recovery and standalone fallback disposition. Do not classify Payroll's Leasing acknowledgement outbox as its Books transport. |
| Books ↔ Treasury | Treasury emits opening, bank-fee, interest, transfer, AR receipt-settlement and AP payment-settlement/return events to Books. | Books acknowledges events and queries Treasury control balances. Payables payment settlement spans Payables, Treasury and Books; it is not a simple Books↔Payables-only contract. | PARTIAL. Trace all event producers/handlers and statement-evidence preconditions, including reversals/returns and settlement idempotency. |
| Books ↔ Receivables | Receivables emits invoice, credit/debit memo, late-fee, cash-received/applied, bad-debt and write-off business events. Books derives journals under its own posting rules. | Books acknowledges events and queries AR trade-receivable control balances. AR cash-clearing/unapplied-cash balances are not conflated with trade receivables. | PARTIAL. Finish event-by-event schema/handler map and verify the distinct receipt capture, invoice allocation and Treasury bank-settlement facts. |
| Books ↔ Payables | Payables emits PAYABLES_INVOICE_POSTED for matched supplier invoices. | Books returns event/journal acknowledgement. Books queries the scoped Payables control-balance endpoint and rejects mismatched, stale or unavailable responses. | **IMPLEMENTED (#1125) for matched-invoice posting and scoped control-balance reconciliation.** Payables requires authorized book/entity and ledger scope and subtracts settled payments. The separate Payables→Treasury hand-off is production-wired under #1111. Treasury settlement and return propagation remains #1042. |
| Books ↔ Tax | No current Tax-originated Books event/command or Books-originated Tax client/bridge was located in the inspected source inventory. | No current Books→Tax operational query was located; this is not a confirmed absence until Books reporting, Tax reads, API routes and external lodgement paths are fully traced. | NOT CONFIRMED. Existing Tax registry role none only describes absence of trusted Books event production; it does not prove no Books/Tax relationship. Reconcile under #1037/#1045 and distinguish direct interaction from a user-mediated reporting workflow. |
| Books ↔ Assets | Assets emits ASSET_CAPITALIZED, ASSET_DEPRECIATION_POSTED and ASSET_DISPOSED; Books derives the journals, including multi-line disposal when cost data is supplied. | Books acknowledges events. Assets exposes control balances, but Books has no Assets branch in fetchSubledgerBalances. | PARTIAL. #1119 owns the missing Books query branch. Finish all event schemas, handler/posting-rule mapping and asset register tie-out. |
| Books ↔ Projects | Projects emits source-linked `PROJECT_COST_ALLOCATED` v2 and distinct billable-WIP/PoC events; umbrella `PROJECT_WIP_RECOGNIZED` is retired. | Books acknowledges event/journal identities and queries Projects control balances over the #1119 HTTP bridge for exact PROJECT_WIP/PROJECT_CONTRACT_LIABILITY tie-out. | VERIFIED for cost/WIP/PoC production and reconciliation under #1181 AC-03/AC-04.3 (PRs #1308/#1309); #1114 CIP commissioning and #1117 Projects→Receivables billing are separately verified hand-offs. |
| Books ↔ Investments | Investments emits investment.trade_buy and investment.trade_sell; no current dividend/corporate-action producer is assumed from Books handlers alone. | Books acknowledges events and queries Investments control balances. | PARTIAL. Complete event/handler and brokerage settlement-source trace; do not confuse use of Treasury-owned Books account roles with a direct Investments↔Treasury service interaction. |

### Pass 1 shared findings and boundaries

- Books is the authoritative journal system of record. Producer modules submit business intent/facts; they do not prescribe arbitrary debit/credit lines. Books independently validates namespace, event payload, posting rules, control-account ownership, period and ledger scope.
- A Books acknowledgement is the result of the originating command/event delivery. It is not automatically a separate business event or an independent reverse-direction business workflow.
- Books-originated control-balance queries are separate read contracts. Current bridge coverage is Leasing, Receivables, Loans, Treasury and Investments. Assets, Payables, Payroll, Projects and Stock have local endpoints but no Books bridge branch; #1119 tracks the five missing branches. Tax has no corresponding endpoint located in the inspected app.
- Stock core perpetual inventory and consumables are separate event contracts and outbox tables (`stock_inventory_outbox` and `stock_outbox` respectively); neither uses a direct in-process Books call on the #1110 implementation branch.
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

**Pass status: 0 / 10 implemented relationships fully VERIFIED; 5 / 10 pairs CONFIRMED NO INTERACTION.** Payroll→Leasing and Treasury→Leasing are implemented one-way operational event paths; Leasing→Assets has a service-level adapter/persisted sync queue but lacks production delivery/recovery wiring; Leasing↔Tax is specification-declared only; Leasing↔Payables is source-attribution metadata only. The five remaining pairs (Loans, Stock, Receivables, Projects and Investments) are now CONFIRMED NO INTERACTION in current supported module source.

| Pair | Direction and current evidence | Classification / outstanding verification |
|---|---|---|
| Leases ↔ Loans | Leasing and Loans app/service source contain no direct client, route, event, query, shared identity or service injection; neither canonical module specification declares a direct workflow. A lease liability appearing in Books reports is not a Loans-module interaction. | CONFIRMED NO INTERACTION in current supported module source. |
| Leases ↔ Stock | Leasing and Stock app/service source contain no direct client, route, event, query or service injection; neither module specification declares a current workflow. | CONFIRMED NO INTERACTION in current supported module source. |
| Leases ↔ Payroll | Payroll persists actual-withholding acknowledgement intent in `payroll_acknowledgement_outbox`; `dispatchPayrollAcknowledgementOutbox` signs and delivers `PAYROLL_DEDUCTION_ACKNOWLEDGED` to Leasing's `POST /api/v1/employee-vehicle/payroll-deduction-events`. Leasing validates Entry.Pay HMAC, entity/ledger scope, idempotency and agreement/profile/deed/employee/effective-date linkage, then stores an immutable operational fact. Payroll remains the owner of the payroll journal; the acknowledgement does not move the profile pool or create a second Books journal. The reverse Leasing→Payroll deduction-instruction/schedule-read path is declared but not wired; Payroll uses its own agreement-linked calculation deduction rows. | PARTIAL — Payroll→Leasing is implemented; reverse instruction/read direction is not. #1034 AC-06 owns the wider deduction lifecycle. Keep schedule intent, actual withholding, provider payment and Books posting as distinct facts. |
| Leases ↔ Treasury | Treasury persists provider-remittance acknowledgement/reversal facts in `treasury_remittance_outbox`; `dispatchTreasuryRemittanceOutbox` signs and sends them to Leasing's `POST /api/v1/employee-vehicle/provider-remittance-events`. Leasing validates Entry.Treasury HMAC, entity/ledger scope, allocation, agreement/profile/deed/provider identity, bank evidence and reversal linkage/limits. Payload includes Treasury payment/allocation IDs, bank statement/transaction evidence and the distinct Books event/journal IDs. Leasing stores an operational acknowledgement and does not create another journal or mutate the packaging pool. No Leasing→Treasury payment instruction/settlement request path was found. | IMPLEMENTED for Treasury→Leasing and provider PAYMENT→Books (#1133). Treasury provider PAYMENT statement paths emit `TREASURY_PROVIDER_PAYMENT_POSTED` and persist real Books identifiers before settlement. Reverse command direction remains not established. |
| Leases ↔ Receivables | Leasing and Receivables app/service source contain no direct client, route, event, query or adapter. Leasing's `SECURITISATION_DISCOUNTING` profile is a deferred Leasing-owned accounting profile, not an Entry.Receivables integration. Lease-provider remittances are not customer AR receipts. | CONFIRMED NO INTERACTION in current supported module source. |
| Leases ↔ Payables | Leasing's initial-condition/profile-pool records accept source labels such as `PAYABLES` and `TREASURY`. These identify the origin of an entered record; no Payables API client, producer outbox, dispatcher or Leasing receiver was found. | REFERENCE ONLY — source attribution is not a module integration. Confirm whether lessor invoices and payment obligations are manually entered/imported or have an intended future adapter. |
| Leases ↔ Tax | Leasing specifications declare FBT/RFBA/ECM facts as Tax workpaper inputs. Tax exposes employee-vehicle GST-component and FBT assessment endpoints, but no Leasing Tax client, producer outbox or Tax receiver for Leasing-originated facts was located. Leasing's own GL/tax workpaper and ATO residual estimator are local Leasing functions, not a Tax-module integration. | DECLARED ONLY / PARTIAL — no runtime module integration verified. #1037 owns Tax-side statutory workflow reconciliation; #1034/#512 own Leasing tax/employee-vehicle domain facts. Establish manual officer submission versus intended automated feed. |
| Leases ↔ Assets | Implemented #1113 production contract persists `lease_asset_sync_events` and exposes mounted `POST /leasing/api/v1/assets-sync/dispatch`. It resolves the tenant Assets service in-process and calls `syncRouAsset` with stable `lease_contract:<id>` identity and schedule version. Equal-version retries replay. Stale, missing or scope-mismatch cases keep events pending. The sync emits no Books event. | IMPLEMENTED AND VERIFIED for production wiring, recovery and Leasing↔Assets register reconciliation via `leasing-rou-assets-production-sync.test.js`. No duplicate Books recognition and no Assets outbox emission occur. |
| Leases ↔ Projects | Leasing and Projects app/service source contain no direct client, route, event, query, shared identity or service injection; neither module specification declares a direct workflow. Leasing's `netInvestmentSchedule` is a Leasing-owned lease measurement calculation, not a Projects data interface. | CONFIRMED NO INTERACTION in current supported module source. |
| Leases ↔ Investments | Leasing and Investments app/service source contain no direct client, route, event, query or service injection. Leasing's `netInvestmentSchedule` and implicit-rate calculations are Leasing-owned lease measurement, not securities/portfolio integration. | CONFIRMED NO INTERACTION in current supported module source. |

### Pass 2 source and contract observations

- Final source-wide checks searched both directions across `apps/leasing` and each counterpart app/service, plus the canonical module specifications. No direct Loans, Stock, Receivables, Projects or Investments interface was found.
- The Leasing `SECURITISATION_DISCOUNTING` profile is explicitly DEFERRED and owned within Leasing; it is not a Receivables module connection. `netInvestmentSchedule` is a Leasing-owned lease measurement calculation, not Entry.Investments data.
- Payroll→Leasing source: `apps/payroll/run-lifecycle-service.js`, `apps/payroll/acknowledgement-dispatcher.js`, `apps/leasing/app.js` and `apps/leasing/enterprise-service.js`. Existing integration test: `test/integration/modules/leasing/employee-vehicle-payroll-events.test.js`.
- Treasury→Leasing source: `apps/treasury/service.js`, `apps/treasury/remittance-outbox-dispatcher.js`, `apps/leasing/app.js` and `apps/leasing/enterprise-service.js`. The Payroll/Leasing event integration test also exercises Treasury remittance delivery, timeout-after-commit replay, bank evidence and reversals.
- Leasing→Assets source: `apps/leasing/enterprise-service.js::syncPendingRouAssetsToAssetsService`, `lease_asset_sync_events` and `GET /api/v1/assets-sync/events`. Existing test: `test/integration/modules/leasing/leasing-remediation-tier2.test.js`; direct service invocation does not prove production wiring.
- The canonical module key is `entry.lease` (display name Leases); its implementation directory is `apps/leasing`. The additional `apps/leases` directory is a legacy path, not a thirteenth module.
- The stale Leasing domain/ownership statements that described Treasury remittance as contract-only have been reconciled in `docs/specs/leasing-domain-model.md`, `docs/specs/erp-module-ownership-matrix.md`, `docs/specs/modules/entry-pay.md` and `docs/specs/modules/entry-lease.md`.
- A source-module label, shared GL account, financial-report aggregation or manual user workflow is not sufficient evidence of a direct module integration.
- Existing test files are evidence references only; this catalogue pass did not execute the Leasing integration suites.

### Pass 2 follow-up

Keep #1113 as the single owner of Leasing→Assets production wiring/recovery. Preserve #1034 AC-06 for the missing reverse Leasing→Payroll instruction/schedule path and #1037 for Tax workflow reconciliation. The five remaining pairings are now CONFIRMED NO INTERACTION in current supported source. No additional integration issues are justified for these pairs without an approved future business requirement.
 
## 11.14 Pass 3 — Loans against the remaining nine business modules

**Pass status: 0 / 9 implemented relationships fully VERIFIED; 5 / 9 pairs CONFIRMED NO INTERACTION.** The remaining four pairs are classified as PARTIAL (Treasury→Loans), DECLARED ONLY / PARTIAL (Tax receiver without Loan producer), REFERENCE ONLY (Assets collateral refs) and DECLARED / REFERENCE ONLY (Investments hedge refs). No test execution is claimed in this source-review pass.

| Pair | Direction and current evidence | Classification / outstanding verification |
|---|---|---|
| Loans ↔ Stock | Loan and Stock app/service source contain no direct client, route, event, query or adapter for the other module. The module specifications do not declare a Stock/Loan workflow. Main composition injects Treasury into Loan, not Stock. | CONFIRMED NO INTERACTION in current supported module source. Reopen only if a future inventory-secured lending or collateral valuation contract is approved. |
| Loans ↔ Payroll | Loan and Payroll app/service source contain no direct client, route, event, query or adapter for the other module. Payroll's HELP/HECS statutory withholding is not an Entry.Loan interface; its signed deduction acknowledgement is specifically for Leasing agreements. Neither module specification declares an Entry.Loan↔Entry.Pay workflow. | CONFIRMED NO INTERACTION in current supported module source. Do not infer a relationship from statutory study-loan withholding or Leasing deductions. |
| Loans ↔ Treasury | Main composition in src/app.js creates Treasury first and injects treasuryApp into createLoanApp. The Loan interest-cycle route calls treasuryApp.getTreasuryContextForSlug(slug), then Treasury service getDailyClearedBalanceFeed(accountId, fromDate, toDate). Treasury's service supplies end-of-day cleared balances carried forward across calendar days. Treasury also exposes an authenticated daily-balances HTTP route. The inspected Loan consumer uses the in-process service accessor in the composed app, not an HTTP request. | PARTIAL — Treasury→Loans read/query dependency is implemented; no Loan→Treasury command or event was located. Verify offset-account ownership/scope, route authorization, stale/missing feed behavior and whether standalone Loan composition can operate without Treasury. |
| Loans ↔ Receivables | Loan and Receivables app/service source contain no direct client, route, event, query or adapter for the other module; neither module specification declares a direct workflow. Customer debt/invoice records and Loan facility balances remain separately owned. | CONFIRMED NO INTERACTION in current supported module source. |
| Loans ↔ Payables | Loan and Payables app/service source contain no direct client, route, event, query or adapter for the other module; neither module specification declares a direct Loan/AP workflow. General supplier invoices and payment batches do not establish Loan integration. | CONFIRMED NO INTERACTION in current supported module source. |
| Loans ↔ Tax | Loan specification §1.2 states that Loans supplies deductible/non-deductible interest summaries to Tax. Tax exposes POST /api/v1/loan-interest-summaries/ingest and service ingestLoanInterestSummary(), which validates tax-period state, idempotency and persists a purpose-lot deductibility calculation. No Loan-side HTTP client, service call, outbox event or producer was located in the Loan app, dispatcher or service search. | DECLARED ONLY / PARTIAL. Tax receiver exists; current producer/delivery is unverified and likely an owned gap under #1037. Confirm manual import/user submission versus intended automated feed and define source snapshot/actor provenance before implementation. |
| Loans ↔ Assets | Loan collateral register stores asset references in Loan-owned loan_collateral_links and exposes collateral-link operations; no Assets service/API client, Assets-originated event or Assets receiver was located. A reference string/ID is not a synchronised asset contract. | REFERENCE ONLY / NOT VERIFIED. Establish whether Assets record identity, ownership, valuation, lien/PPSR status and lifecycle are manually entered or intended to be queried/synchronised. |
| Loans ↔ Projects | Loan and Projects app/service source contain no direct client, route, event, query or adapter for the other module; neither module specification declares a direct Loan/Projects workflow. Construction-loan funding references in roadmap material are not a current production contract. | CONFIRMED NO INTERACTION in current supported module source. |
| Loans ↔ Investments | Investments exposes lifecycle-aware `GET /investments/api/v1/securities/:id` and `PUT /api/v1/securities/:id`. Loan reads instruments through a signed v2 `loans:hedge_instrument:read` request (#1124). Loan persists instrument ID, version, lifecycle status, effective dates, retrieved timestamp and snapshot. Unknown, wrong-scope, inactive or ineligible instruments fail closed. | IMPLEMENTED / VERIFIED by #1124. Loan owns tranche allocation and exposure. Investments owns instrument identity and lifecycle. General trade/tax-lot sync, IFRS 9 hedge accounting and Loan→Tax ingestion remain separate and excluded. |

### Pass 3 source and contract observations

- Loan's current Treasury integration is an in-process module-service dependency in the main composed application. The Treasury HTTP daily-balance route also exists, but it is not the transport used by the inspected Loan interest-cycle handler.
- The Treasury feed's business meaning is specifically daily cleared offset balance, not general cash balance, ledger balance or pending/uncleared funds.
- The Loan→Tax relationship has a receiver and specification claim but no located current Loan producer. A receiving endpoint alone does not make the integration complete.
- Loan-owned collateral and hedge reference tables are not sufficient evidence of cross-module data synchronisation. The referenced module must expose a defined identity, read/write contract, authority and lifecycle if this is to become a live integration.
- The Loan remediation plan distinguishes a formal Loan-to-Hedge integration with Investments as a gap. The local Loan calculation currently treats recorded hedge references as inputs; it does not demonstrate Investment instrument existence, validation, lifecycle or accounting designation.
- Source-wide pair checks inspected the Loan app and the Stock, Payroll, Receivables, Payables and Projects app routers/services, plus their canonical module specifications. No cross-module import, route, event, query or service injection was found for those five pairs. The main composition creates Loan with Treasury injected; no Stock, Payroll, Receivables, Payables or Projects service is injected into Loan.
- Existing tests identified include test/integration/cross-module/layer2-treasury-loan-lease-integration.test.js, test/integration/modules/loans/loan-remediation-tier2-kestrel.test.js, and test/unit/modules/loans/loan-treasury-tools-seams.test.js. Their existence is not execution evidence; none was run during this documentation pass.

### Pass 3 follow-up

Trace Treasury feed scope/authorization, stale/missing-feed behaviour and standalone Loan composition; confirm whether the Loan→Tax receiver is operator-submitted or requires an automated producer (#1037 AC-06); determine whether Loan collateral references should remain local or identify Assets-owned records; and define the bounded Investments instrument identity/lifecycle contract under #1124 after #1109/#1104 approvals. The five other pairs are confirmed absent in current supported source and should not receive speculative integration work.

## 11.15 Pass 4 — Stock against the remaining eight business modules

**Pass status: 1 / 8 implemented relationships fully VERIFIED; 5 / 8 pairs CONFIRMED NO INTERACTION.** Projects materials is VERIFIED under #1116. The other two are DECLARED ONLY (Receivables sales dispatch) and PARTIAL / DECLARED ONLY (Payables goods receipt, #1120). The original source review found no production Projects↔Stock adapter; that gap is now implemented and tested by `projects-stock-material-attribution.test.js`.

| Pair | Direction and current evidence | Classification / outstanding verification |
|---|---|---|
| Stock ↔ Payroll | Stock and Payroll app/service source contain no direct client, route, event, query or adapter for the other module; neither canonical module specification declares a Stock/Payroll workflow. Main composition mounts both independently. | CONFIRMED NO INTERACTION in current supported module source. |
| Stock ↔ Treasury | Stock and Treasury app/service source contain no direct client, route, event, query or adapter for the other module. Stock purchase's Cash/Bank or AP offset is a Books ledger-account reference, not a Treasury account/service integration. Main composition mounts both independently. | CONFIRMED NO INTERACTION in current supported module source. |
| Stock ↔ Receivables | Stock specification depicts Receivables as a sales-dispatch trigger. Receivables invoice lines accept a SKU string, but no service calls Stock, reserves stock, dispatches inventory or carries a Stock movement identity; Stock's sale route is independently user-initiated and calculates COGS locally. | DECLARED ONLY / TARGET. No current module contract. Keep future/manual order-to-cash scope explicit; do not infer an integration from a free-text SKU. No separate implementation issue until the product requirement is approved. |
| Stock ↔ Payables | Stock specification declares purchase-order/goods-received-note and landed-cost interaction. Payables persists PO/receipt records in its own DB; receipt rows contain supplier/PO, receipt number/type, monetary received amount, receiver and inspection status, but no Stock SKU/item, quantity/UoM, warehouse or movement identity. Stock `recordInventoryPurchase` independently records item, quantity, unit cost and Books AP/cash offset, updates quantity/cost layers and posts through Books. Main composition mounts both independently; neither app receives the other's service. | PARTIAL / DECLARED ONLY — no production adapter or shared receipt identity. [#1120](https://github.com/chrissherlock/entry/issues/1120) owns the bounded PO/expected-receipt and actual physical-receipt contract. Distinct from #1115 Payables→Projects WBS attribution and #1116 Projects↔Stock materials. |
| Stock ↔ Tax | Stock and Tax app/service source contain no direct client, route, event, query or adapter for the other module. Stock's `taxDeductible` consumable flag is local classification metadata; GST treatment through Books account roles/posting rules is not a Tax-module contract. | CONFIRMED NO INTERACTION in current supported module source. |
| Stock ↔ Assets | Stock specification excludes fixed assets held for long-term use; Stock owns resale inventory/consumables and Assets owns fixed assets. No direct Stock/Assets client, route, event, query or service injection was located. | CONFIRMED NO INTERACTION in current supported module source. A future maintenance/spares workflow would require a separately approved contract. |
| Stock ↔ Projects | Implemented #1116 contract: Projects persists material requests and dispatches signed HTTP commands to Stock; Stock links actual issue/return movements to request lines with FIFO/WAC cost attribution and dispatches signed HTTP cost events to Projects; Projects records source-linked WBS cost/reversal and Books reclassifies Stock COGS without duplicate inventory. | VERIFIED under #1116 AC-02.1/AC-03.1–AC-04.1 by `projects-stock-material-attribution.test.js`; agreement covers request delivery, partial issues, warehouses, insufficient stock, over-issue, lost-ack replay, restart, reversal and exact reconciliation. |
| Stock ↔ Investments | Stock and Investments app/service source contain no direct client, route, event, query or adapter for the other module; neither canonical module specification declares a Stock/Investments workflow. | CONFIRMED NO INTERACTION in current supported module source. |

### Pass 4 source and ownership observations

- Source-wide pair checks inspected Stock, Payroll, Treasury, Receivables, Payables, Tax, Assets, Projects and Investments app/service files, the main module composition and the corresponding canonical module specifications. Five pairs have no direct current module interface (Payroll, Treasury, Tax, Assets, Investments).
- Stock's `POST /api/v1/items/:id/sale` is a Stock-user initiated operation. Receivables invoice-line SKU text is not an order, reservation, dispatch or Stock movement reference.
- Stock's core inventory purchase path is a Stock-owned transaction that commits its movement and Books delivery intent to `stock_inventory_outbox`; it is not a Payables service call, even though the selected Books offset account may be AP control.
- Payables goods receipts and Stock inventory receipts currently represent separate local records. Payables receipt values are monetary and lack item/quantity/location identity; Stock purchase records have item/quantity/cost layers but no Payables PO/GRN identity. This is the concrete reason #1120 is independently actionable.
- Stock's declared Receivables sales-order/dispatch relationship is not evidenced by the current invoice-line SKU field. SKU text does not establish reservation, dispatch, stock availability, COGS, return or AR invoice linkage.
- Stock's Projects material request/actual cost workflow was delivered under #1116 as a separate verified signed HTTP contract; do not duplicate it in #1120 or #1036.
- Stock and Assets have distinct domain ownership: Stock handles inventory/consumables; Assets handles fixed assets held for use. A future maintenance/spares workflow would need its own evidence and contract rather than assuming it exists.
- No tests were executed in this source/documentation pass. Existing Stock and Payables tests should be mapped to the new contract during #1120 AC-01 and extended for mounted production delivery once AC-02/AC-03 are accepted.

### Pass 4 follow-up

Continue with Pass 5 — Payroll against the remaining seven modules. #1120 remains the actionable Stock-Payables integration workstream after #1116 delivered Projects materials; the Receivables dispatch arrow remains a declared target only until product scope is approved. The five confirmed-absent pairs do not justify speculative integration work.

## 11.16 Pass 5 — Payroll against the remaining seven business modules

**Pass status: 0 / 7 pairs fully VERIFIED.** The source review confirms one declared future interface (Payroll↔Treasury), two indirect/reference-only relationships mediated by Books account/balance semantics (Payroll↔Tax and Payroll↔Projects), and four current-source confirmed absences. These classifications are not full verification: deployment configuration, all job paths and negative integration tests still need final review. No tests were executed.

| Pair | Direction and current evidence | Classification / outstanding verification |
|---|---|---|
| Payroll ↔ Treasury | Payroll's canonical specification explicitly says there is no current payment-batch hand-off; payment initiation, bank evidence and settlement are separate Treasury workflows. `src/app.js` creates `treasuryApp` and `payrollApp` independently; `createPayrollApp(erpAppOpts)` receives no Treasury service. Payroll emits no net-pay/super payment-instruction outbox or Treasury delivery adapter. Treasury's `PAYROLL_DEDICATED` account category is an account classification, not a Payroll service contract or payment instruction. | DECLARED FUTURE / NOT IMPLEMENTED. No live integration. Do not treat pay-run posting, payroll obligation records, Treasury payment approval or bank settlement as one event. No issue created absent an approved payment-batch requirement. |
| Payroll ↔ Receivables | Payroll and Receivables app/service source contain no direct client, route, event, query, outbox or service injection. Payroll's employee withholding/obligation records are not customer AR invoices or receipts; no employee receivable workflow is wired between these modules. | CONFIRMED NO INTERACTION in current supported module source. Reopen only if a separately approved employee-recovery/AR workflow is introduced; do not infer one from shared employee/customer party data. |
| Payroll ↔ Payables | Payroll app/service source contains no Payables client, route, event, query or producer/receiver. Payroll specification explicitly places contractor supplier invoices outside Payroll ownership. Payroll's own wages, withholding and super liabilities are not supplier invoices/payment batches managed by Payables. | CONFIRMED NO INTERACTION in current supported module source. Keep employee pay and contractor supplier invoice lifecycles separate unless a bounded future contract is approved. |
| Payroll ↔ Tax | Payroll calculates PAYG/HELP and employer payroll tax locally. Tax's current workpaper inputs are Books trial-balance/tax-code summaries, Loan interest splits, CGT parcels and assessor-submitted employee-vehicle evidence; no Payroll client, producer outbox, Tax receiver or Payroll-specific ingestion is present. The `payroll.payg_withholding_payable` account role appears in Tax BAS settlement accounting, but this is a Books-mediated account/balance reference, not a direct Payroll→Tax feed. ATO/STP submission is external. | REFERENCE ONLY / INDIRECT VIA BOOKS. No direct module integration. Corrected the Payroll specification's inaccurate statement that Tax declares Payroll summaries as inputs; Tax spec §4.1 and §4.3 do not establish such a feed. |
| Payroll ↔ Assets | Payroll and Assets app/service source contain no direct client, route, event, query, outbox or service injection. Assets owns the fixed-asset register; employee payroll deductions or benefit calculations do not create or update an Assets record. | CONFIRMED NO INTERACTION in current supported module source. Employee asset allocation/benefit workflows would require a separately defined source-backed contract. |
| Payroll ↔ Projects | Projects records labour/time/material cost entries locally by WBS; `recordCostEntry()` persists the project cost and emits `PROJECT_COST_ALLOCATED` to Books. It does not consume Payroll run/pay-line/employee identities. The `payroll.wages_expense` role in the Projects CIP posting matrix is a Books account-role reference, not a Payroll→Projects cost feed. Payroll has no Projects client or outbox. | REFERENCE ONLY / INDIRECT VIA BOOKS. No direct module integration. Decide whether future project actual-labour costing should remain manually entered or be sourced from posted Payroll actuals; do not infer that interface from the shared wages account role. |
| Payroll ↔ Investments | Payroll owns superannuation payable calculation and settlement-evidence records. Investments owns securities, brokerage trades and investment tax lots; no Payroll/Investments route, service injection, event, query or shared contribution identity was located. A super payable is not an investment holding or fund-trade instruction. | CONFIRMED NO INTERACTION in current supported module source. Any super clearing-house or fund connection belongs in the external-system inventory, not a direct Investments integration. |

### Pass 5 source and contract observations

- Payroll app composition: `src/app.js` creates Treasury and Payroll separately; only Loans receives `treasuryApp`. Payroll's production dispatcher is `apps/payroll/acknowledgement-dispatcher.js`, whose fixed destination is Leasing's signed deduction inbox.
- Payroll posting and obligation ownership: `apps/payroll/run-lifecycle-service.js` posts through the Books accounting command path; `apps/payroll/obligation-subledger.js` records Payroll-owned liabilities and authoritative settlement evidence. Neither creates a Treasury payment instruction.
- Treasury source: `apps/treasury/app.js` and `apps/treasury/service.js` expose generic bank/payment workflows but no Payroll receiver or Payroll-specific delivery adapter. The `PAYROLL_DEDICATED` account category alone is not an interaction.
- Tax source: `apps/tax/app.js` exposes Loan-interest ingestion and employee-vehicle GST/FBT assessment routes; `apps/tax/service.js` has no Payroll ingestion method. Tax spec §4.1 lists Books, Loan, CGT and assessor evidence inputs; the PAYG liability account is included in Books-mediated BAS settlement mapping.
- Projects source: `apps/projects/service.js::recordCostEntry` stores a local WBS cost and emits a Books event; it has no Payroll line/run reference. The payroll wages account role in a CIP posting rule is not a Payroll producer contract.
- Assets, Receivables, Payables and Investments app/service searches found no Payroll adapter or receiver. Existing Payroll-to-Leasing acknowledgement is already captured in Pass 2 and is intentionally not duplicated here.
- Corrected `docs/specs/modules/entry-pay.md`: outputs now describe Payroll-owned obligations/settlement evidence rather than nonexistent Treasury disbursement batches; the process diagram marks the Treasury payment interface as future/not implemented; Tax is described as Books-mediated rather than as a direct module feed.
- No tests were executed in this source/documentation pass. Absence classifications remain provisional until final route/configuration and negative conformance-test mapping is complete.

### Pass 5 follow-up

Keep the Payroll→Treasury payment interface as NOT IMPLEMENTED unless an approved requirement is confirmed. Do not create issues for the Payroll↔Tax or Payroll↔Projects account/balance references; those are Books-mediated dependencies, not missing direct module integrations. Continue the remaining pairwise passes in order.
## 11.17 Pass 6 — Treasury against the remaining six business modules

**Pass status: 0 / 6 implemented relationships fully VERIFIED; 1 / 6 pair CONFIRMED NO INTERACTION.** Receivables and Payables are PARTIAL; Tax is DECLARED ONLY / NOT IMPLEMENTED; Assets is REFERENCE ONLY through a Books cash-account role; Projects is CONFIRMED NO INTERACTION; Investments is DECLARED ONLY / REFERENCE ONLY with no Treasury adapter (#1040 AC-07). No tests were executed in this source/documentation pass.

| Pair | Direction and current evidence | Classification / outstanding verification |
|---|---|---|
| Treasury ↔ Receivables | Treasury's POST /api/v1/statements/lines/:id/settle-ar-receipt accepts sourceArReceiptEventId as an operator-supplied reference. Treasury validates a positive cleared receipt transaction against immutable imported statement evidence, links the source AR event ID to the statement line, and emits TREASURY_AR_RECEIPT_SETTLED to Books with bank/statement/source-event identity. It does not call a Receivables service/API or deliver a settlement acknowledgement back to Receivables. Books validates the source AR event/journal and posts the fixed Bank / AR Cash Clearing contract. | PARTIAL — a mediated business relationship exists, but no direct AR↔Treasury adapter or acknowledgement is established. Confirm whether source AR event discovery/selection is manual, and whether Receivables needs a settlement status projection or remains intentionally independent. Preserve ADR-0016 semantics: receipt capture, invoice allocation and bank settlement are separate facts. |
| Treasury ↔ Payables | Payables exposes durable hand-off creation and signed dispatch/recovery routes; Treasury exposes the signed receiver route over acceptPayablesHandoff() with producer identity, payload digest, entity/ledger scope, supplier/invoice/Books provenance and idempotency checks. After bank evidence, Treasury settlePayablesPaymentWithBankEvidence() posts TREASURY_AP_PAYMENT_SETTLED to Books; Payables exposes recordPaymentSettled() and recordSupplierPaymentReturn() service methods, but no Treasury→Payables production callback or mounted route was located. #1042 owns end-to-end settlement state assurance. | **IMPLEMENTED hand-off (#1111), PARTIAL settlement callback (#1042).** The Payables→Treasury hand-off is production-wired and tested with mounted HTTP routes, receiver validation, timeout-after-commit retry and dead-letter handling. Treasury→Payables settlement/return state acknowledgement remains unwired. Do not treat approval, hand-off, execution or Books posting as interchangeable settlement states. |
| Treasury ↔ Tax | Treasury supports virtual sinking-fund buckets that can be labelled for tax cash allocation, but this is a Treasury-owned manual allocation and not a Tax-module API/event. Tax's specification declares BAS/FBT settlement obligations to Books/Treasury, but the current Tax app has no settlement outbox/dispatcher or Treasury receiver; Treasury has no Tax client or Tax-specific settlement route. | DECLARED ONLY / NOT IMPLEMENTED — #1037 AC-07 owns the statutory settlement workflow reconciliation. Keep ATO payment as a separate external-system relationship. |
| Treasury ↔ Assets | Assets uses the Books account role `treasury.cash_at_bank` in disposal/proceeds journal derivation, but no Assets/Treasury client, service injection, event, query or bank-settlement callback exists. The cash-account role is a Books ledger reference, not a Treasury transaction. | REFERENCE ONLY — no direct Treasury module integration. Bank evidence remains a separate Treasury reconciliation fact. |
| Treasury ↔ Projects | Treasury and Projects app/service source contain no direct client, route, event, query or adapter. Project supplier payments are routed through Payables where supported; this does not establish a direct Projects↔Treasury contract. | CONFIRMED NO INTERACTION in current supported module source. |
| Treasury ↔ Investments | Investments records trade date, settlement date and net settlement amount and posts trade facts to Books using the Books account role `treasury.cash_at_bank`. No Investments→Treasury payment instruction, Treasury→Investments settlement acknowledgement, Treasury account ID, bank-statement match or direct app/service injection exists. The Investments spec's former statement that it links cash movements to Treasury accounts was inaccurate and is corrected. | DECLARED ONLY / REFERENCE ONLY — no current Treasury adapter; [#1040 AC-07](https://github.com/chrissherlock/entry/issues/1040) owns the Investments settlement integration reconciliation. |

### Pass 6 source and contract observations

- **Assets:** disposal proceeds and acquisition cash roles are derived into Books journals; no Treasury transaction is created and no bank evidence is attached by the Assets service. The Treasury account role is a Books ledger reference.
- **Investments:** `investment_trades` persists trade/settlement dates and net settlement cents; `investment_events_outbox` sends the trade business fact to Books. There is no Treasury account ID, transaction creation, statement matching or settlement callback. The previous Investments spec claim of a Treasury account link has been corrected; #1040 AC-07 owns the missing target integration.
- **Tax:** BAS/FBT settlement obligations are target-state declarations only; no Tax outbox/dispatcher or Treasury receiver exists. #1037 AC-07 owns the decision and workflow gap.
- **Projects:** supplier cash execution is through Payables/Treasury, not a direct Projects↔Treasury module edge.
- Treasury's Receivables settlement is bank-evidence-driven. The source AR receipt event is referenced by ID, but Treasury does not directly consume an AR API or mutate AR allocation state. Books is the receiving accounting authority for the settlement event.
- Payables→Treasury service-level payload and Treasury acceptance were production-wired by #1111 through mounted signed routes and tested retry/recovery.
- Treasury→Payables settlement/return acknowledgement is a separate lifecycle direction. Payables service methods exist to record the callback, but the inspected Treasury app/service composition does not invoke them. #1042 owns end-to-end bank settlement lifecycle verification and should determine the required status propagation contract before any new issue is considered.
- Treasury's TREASURY_AP_PAYMENT_SETTLED and TREASURY_AP_PAYMENT_RETURNED are Books-facing events. Their presence does not by itself update Payables' operational payment batch/item state.
- Treasury tax sinking-fund buckets are not a Tax-module interaction. Likewise, an Investment trade's settlement date/amount is not a Treasury service contract.
- Reconciled module specifications: `entry-payables.md` and `entry-treasury.md` now document the mounted Payables→Treasury hand-off routes and signed receiver (#1111), and distinguish Books-facing Treasury settlement events from the unwired Treasury→Payables operational status callback (#1042). `entry-tax.md` now describes BAS/FBT settlement as a target obligation workflow, not an implemented Tax→Treasury dispatcher (#1037 AC-07).
- Existing tests identified include test/integration/cross-module/payables-treasury-books-settlement-return.test.js, test/integration/modules/treasury/statement-import-reconciliation.test.js, and Treasury remittance/recovery suites. Their existence is not execution evidence; no tests were run in this documentation pass.

### Pass 6 follow-up

Continue with Pass 7 — Receivables against the remaining five modules. Payables→Treasury production hand-off is verified under #1111. Keep #1042's Treasury→Payables settlement/return state propagation separate. Keep Tax settlement under #1037 AC-07 and Investments brokerage settlement under #1040 AC-07. Do not create duplicate issues.

## 11.18 Pass 7 — Receivables against the remaining five business modules

**Pass status: 1 / 5 implemented relationships fully VERIFIED; 4 / 5 pairs CONFIRMED NO INTERACTION.** The four confirmed-absent pairs are Payables, Tax, Assets and Investments. Projects is VERIFIED under #1117 by mounted signed invoice/credit-note handoff and reconciliation tests. The original source review found only local WIP billing with an invoice reference; that gap is closed.

| Pair | Direction and current evidence | Classification / outstanding verification |
|---|---|---|
| Receivables ↔ Payables | Receivables and Payables app/service source contain no direct client, route, event, query or adapter; the modules retain separate customer AR and supplier AP databases/ownership. Common party concepts and a party being both customer and supplier do not establish a data contract. | CONFIRMED NO INTERACTION in current supported module source. |
| Receivables ↔ Tax | Receivables resolves effective-dated tax-code versions through the published Books metadata API (`POST /api/v1/module-metadata/resolve`), which validates Books-owned tax-code IDs/versions for invoice lines. The separate Entry.Tax app exposes employee-vehicle assessments, loan-interest ingestion and tax-period workpapers, but no Receivables client, AR invoice tax feed or Tax receiver was found. | CONFIRMED NO INTERACTION as a direct business-module pair. The tax-code lookup is a Receivables→Books capability dependency, not an Entry.Tax interface. |
| Receivables ↔ Assets | Receivables invoice lines contain descriptive SKU/line data but no fixed-asset identifier, disposal reference or asset valuation; no Receivables/Assets client, route, event, query or service injection exists in current source. Asset sale invoices remain manual unless a dedicated contract is approved. | CONFIRMED NO INTERACTION in current supported module source. |
| Receivables ↔ Projects | Implemented #1117 signed contract: Projects persists invoice/credit-note billing requests and dispatches signed HTTP; Receivables validates authority/scope/customer/tax/idempotency and creates authoritative AR invoice or full credit memo with receipt mapping; Projects marks WIP BILLED or restores for reissue only after acknowledgement. | VERIFIED under #1117 AC-02.1/AC-03.1/AC-03.2/AC-04.1 by `projects-receivables-billing-handoff.test.js`; Books revenue recognition remains separate. |
| Receivables ↔ Investments | Receivables and Investments app/service source contain no direct client, route, event, query or adapter. Investments trade/dividend events are Books-facing; no customer invoice, investment fee billing or AR receipt hand-off is present in inspected source. | CONFIRMED NO INTERACTION in current supported module source. |

### Pass 7 source and contract observations

- Source checks inspected Receivables, Payables, Tax, Assets, Projects and Investments app/service source plus the corresponding canonical module specifications. Four pairs have no direct current module interface.
- The Receivables invoice tax lookup uses the published authenticated Books metadata API (`/api/v1/module-metadata/resolve`) and the Books-owned effective-dated tax-code catalogue. It is a Books capability dependency, not a Tax-module call.
- Projects' local-only `billUnbilledWip()` is disabled; durable signed invoice/credit-note requests require Receivables acknowledgement. #1117 delivered the hand-off and reconciliation.
- `test/integration/cross-module/projects-receivables-billing-handoff.test.js` verifies acknowledgement-gated WIP billing, lost-ack replay, partial billing, credit-note/reissue, failures and exact source-to-AR reconciliation; `projects-profitability-service.test.js` verifies pending-vs-acked margin transitions and fail-closed legacy billing.
- Invoice-line SKU text is not Stock dispatch; similarly generic invoice data does not establish Assets or Investments integration.
- Receivables' canonical module specification describes its peer accounting boundaries as Books and Treasury: AR emits business events to Books; Treasury separately settles the bank deposit. The spec does not establish direct AP, Tax, Assets, Projects or Investments adapters.
- The Receivables invoice tax lookup is wired to the published Books metadata API, resolved under #1031 AC-08.1. Do not misclassify this as an Entry.Tax service integration. Books owns the tax-code catalogue and effective-dated versions used to validate invoice line classification.
- The separate Entry.Tax module currently exposes loan-interest summary ingestion and employee-vehicle GST/FBT assessment workflows; no current AR invoice tax feed/consumer was located.
- Projects' billing hand-off now creates authoritative AR invoices/credit memos and acknowledges source WIP only after response under #1117. Books revenue recognition remains a separate accounting fact.
- Receivables invoice line SKU is descriptive invoice data; it does not prove Stock dispatch, asset disposal or any other module integration.
- Verified by mounted Projects+Receivables HTTP composition and reconciliation tests; no separate gap remains.

### Pass 7 follow-up

Continue with Pass 8 — Payables against the remaining four modules. Projects→Receivables billing integration is verified under #1117. Keep the Books tax-code lookup in the shared platform/Books dependency inventory, not as a Tax module pair.

## 11.19 Pass 8 — Payables against the remaining four business modules

**Pass status: 2 / 4 implemented relationships fully VERIFIED; 2 / 4 pairs CONFIRMED NO INTERACTION.** Tax and Investments have no direct current module interface. Assets is VERIFIED under #1183 and Projects is VERIFIED under #1115. The original source review found no production Payables→Projects path; the accepted contract is now implemented and tested by `payables-projects-cost-attribution.test.js`.

| Pair | Direction and current evidence | Classification / outstanding verification |
|---|---|---|
| Payables ↔ Tax | Payables supplier/invoice data includes supplier tax identifiers and tax treatment; matched invoice events carry subtotal/tax/total/treatment to Books. Expense/asset debit accounts and GST Paid accounts are resolved via Books posting rules. Tax exposes no AP supplier/invoice ingestion route, and Payables has no Tax client/outbox. Supplier tax identifiers, GST classification and TPAR/withholding flags do not establish a direct Tax-module interface. | CONFIRMED NO INTERACTION as a direct business-module pair. ATO/TPAR reporting remains an external-system relationship. |
| Payables ↔ Assets | Payables capital-purchase requests and reversals are delivered through the signed `payables_capital_purchase_outbox`; Assets accepts SINGLE_ASSET, SPLIT_ASSETS and APPEND_TO_ASSET capitalisation with idempotency and reversal linkage. | VERIFIED under #1183 by `payables-assets-capital-purchase.test.js`; the prior manual-only observation is historical. |
| Payables ↔ Projects | Implemented #1115 contract: Payables invoice lines split gross amounts across project/WBS allocations. Durable `payables_project_cost_allocations` rows dispatch through the mounted tenant Projects service (`receiveSupplierInvoiceCost` / `reverseSupplierInvoiceCost`). Projects validates project/book/ledger/WBS/gate, creates idempotent source-linked cost entries in `project_supplier_cost_links` and emits `PROJECT_COST_ALLOCATED` v2; Books validates cumulative signed allocations against the source Payables posting and reclassifies gross supplier cost, with reversal corrections swapping journal directions and no duplicate AP. | VERIFIED under #1115 AC-03.1/AC-04.1 by `payables-projects-cost-attribution.test.js`; distinct from Stock goods receipt (#1120) and Projects material issue (#1116). |
| Payables ↔ Investments | Payables and Investments app/service source contain no direct client, route, event, query or adapter. Investment trades/tax lots are Investments-owned and Books-facing; brokerage/custody invoices are ordinary supplier bills unless a dedicated contract is approved. | CONFIRMED NO INTERACTION in current supported module source. |

### Pass 8 source and contract observations

- Source checks inspected Payables, Tax, Assets, Projects and Investments app/service source and canonical module specifications. Tax and Investments have no direct current Payables module interface.
- Payables supplier tax identifiers, tax treatment, GST amounts and TPAR/withholding flags are carried through the Books invoice posting contract; they do not create a Tax-module feed. ATO/TPAR submissions remain external-system workflows.
- Assets' capital-purchase relationship is a specification declaration only; no Payables invoice asset identity or Assets receiver exists. #1030/#1045 retain ownership.
- Projects' AP invoice-line→WBS attribution is distinct from the Stock goods receipt and project materials workstreams; #1115 delivered this boundary as a separate verified contract.
- Payables' canonical specification describes its direct peers as Books (invoice posting), Treasury (payment execution), Projects (invoice-line cost attribution) and Stock (optional goods receipt alignment). The active Projects adapter is the #1115 contract; Tax remains a non-interface.
- AP tax treatment is part of the Payables→Books invoice posting contract; Books validates account ownership, tax treatment and AP control semantics. Do not create an AP→Tax edge from GST fields or supplier ABN data.
- Assets capital-purchase delivery is implemented and verified under #1183; the earlier manual-only observation is historical.
- Payables→Projects invoice-line/WBS attribution was delivered under #1115; #1120 Payables↔Stock goods receipt must not absorb it.
- `src/models/auth/permission-graph.js` references `projects:project` as a resource dependency for `payables:bill`; that reference is authorisation metadata only and is not itself operational evidence. The actual Payables→Projects producer/receiver contract is the separately implemented and tested #1115 invoice-line allocation path (`payables_project_cost_allocations` → `project_supplier_cost_links` → `PROJECT_COST_ALLOCATED` v2 → Books).
- Updated `docs/specs/modules/entry-payables.md`: the Treasury payment-batch hand-off is now shown as the production signed HTTP relationship implemented by #1111. An approved Payables batch remains distinct from a Treasury payment instruction or bank settlement.
- Payables→Treasury hand-off is a separate payment workflow verified by #1111; Treasury bank settlement and Books journal acknowledgement remain separate states under #1042.
- No tests were executed in this source/documentation pass. Existing Payables and Assets tests should be mapped to the source/spec reconciliation owners before any implementation is proposed.

### Pass 8 follow-up

Continue with Pass 9 — Tax against Assets, Projects and Investments. Preserve #1030/#1045 for the Payables↔Assets capital-purchase declaration and #1115 for AP invoice-line→Projects WBS attribution; do not create duplicates.

## 11.20 Pass 9 — Tax against Assets, Projects and Investments

**Pass status: 0 / 3 implemented relationships fully VERIFIED; 2 / 3 pairs DECLARED ONLY / PARTIAL and 1 / 3 pair CONFIRMED NO INTERACTION.** Assets and Investments have Tax specification/schema declarations but no producer/receiver or Tax workpaper consumption; #1037 AC-05/AC-06 own these gaps. Projects has no direct Tax relationship in current supported source. No tests were executed in this source/documentation pass.

| Pair | Direction and current evidence | Classification / outstanding verification |
|---|---|---|
| Tax ↔ Assets | Assets specification §1.2 declares depreciation/disposal schedules flowing to Tax for tax depreciation and balancing adjustments. Assets service currently emits ASSET_CAPITALIZED, ASSET_DEPRECIATION_POSTED and ASSET_DISPOSED to Books only; no Tax client, Tax route or Tax outbox delivery exists. Tax DB defines cgt_parcels.asset_ref_type FIXED_ASSET, but Tax service has no CGT parcel ingestion/read function and getPeriodWorkpaper does not query cgt_parcels. | DECLARED ONLY / PARTIAL. #1037 AC-06 owns the Assets/other tax integration source/spec reconciliation. Determine whether tax depreciation schedule ingestion is manual, deferred or required; don't assume accounting depreciation equals tax depreciation. |
| Tax ↔ Projects | Projects specification/service describes WBS costs, CIP treatment and `PROJECT_COST_ALLOCATED` to Books, but no direct Tax service, route, event or query relationship is declared or located. Project costs may affect tax through Books balances, but that is not a direct Projects↔Tax interface. | CONFIRMED NO INTERACTION in current supported module source. Keep indirect Books reporting separate; no project-specific Tax feed is declared or implemented. |
| Tax ↔ Investments | Tax specification §1.2 declares realised CGT parcels, holding periods and franking-credit summaries from Investments. Investments currently calculates FIFO tax lots and realised gains locally and emits only `investment.trade_buy` / `investment.trade_sell` to Books; dividend/distribution/franking producers are Stage 2 target work and are not currently mounted. Its app exposes a Books outbox dispatcher but no Tax route/client/adapter. Tax DB has a cgt_parcels table with asset_ref_type INVESTMENT_HOLDING, but Tax service has no ingestion method and getPeriodWorkpaper does not query cgt_parcels. | DECLARED ONLY / PARTIAL. #1037 AC-05 owns CGT/investment tax data reconciliation. Establish whether current supported process is a manual CSV export/import or whether a versioned Investments→Tax parcel feed is required; include holding period, cost-base adjustments, franking and disposal lineage. |

### Pass 9 related Tax specification/source discrepancies

- **Books ↔ Tax:** Tax spec states that it reads authoritative Books trial-balance/GST balances. The mounted Tax app is constructed without a Books service/client; Tax service getPeriodWorkpaper() reads Tax-local loan_interest_tax_summaries and employee-vehicle GST/FBT assessment tables only. No Books query or balance snapshot is assembled in that method. The Receivables metadata dependency points to the published Books tax-code API, not Entry.Tax, and must not be mistaken for Tax consuming Books balances. Classify Books↔Tax as DECLARED ONLY / PARTIAL pending reconciliation under #1037 AC-03/AC-07.
- **Payroll ↔ Tax:** Tax spec lists PAYG W1/W2 and Entry.Pay as statutory workpaper inputs. Payroll computes PAYG/HELP and employer statutory amounts, but no Payroll producer/Tax receiver was located. The Tax workpaper currently has no Payroll summary table/query. Classify as DECLARED ONLY / PARTIAL, not a verified direct integration.
- **Treasury ↔ Tax:** Tax spec says BAS/FBT settlement obligations flow to Books/Treasury, but the Tax app/service exposes no settlement outbox/dispatcher or Treasury tax-schedule receiver. Treasury's manual virtual sinking-fund buckets are not a Tax integration. Classify as DECLARED ONLY / PARTIAL.
- **Loan ↔ Tax:** Tax has an implemented loan-interest summary receiver and Tax-local persistence; no Loan producer was located. This remains the distinct receiver-without-producer gap recorded in Pass 3.
- **Leases ↔ Tax:** Leasing spec declares FBT/RFBA/ECM facts for Tax workpapers; no Leasing producer/Tax receiver adapter was located. Tax assessment endpoints are assessor-submitted and do not prove direct Leasing delivery.
- **CGT database scaffolding:** Tax DB creates cgt_parcels with INVESTMENT_HOLDING and FIXED_ASSET reference types, but the service has no functions to ingest/query CGT parcels and the current period workpaper does not read the table. Table existence is not an implemented integration or tax workflow.

### Pass 9 source and contract observations

- Source checks confirmed Assets emits capitalisation/depreciation/disposal events to Books only; Investments currently emits trade buy/sell events to Books only (dividend/distribution producers are Stage 2 target work). Neither app has a Tax client or Tax event delivery adapter; Tax has no corresponding inbound routes.
- Tax `cgt_parcels` schema includes INVESTMENT_HOLDING and FIXED_ASSET reference types, but Tax service has no CGT parcel ingestion/read method and `getPeriodWorkpaper()` does not query this table. Schema scaffolding is not an operational tax workflow.
- Corrected `docs/specs/modules/entry-tax.md` to mark CGT parcel ingestion/workpaper consumption as target-only; corrected `entry-investments.md` so Stage 2 dividend/corporate-action routes and franking-to-Tax forwarding are not represented as current implementation.
- Projects has no Tax client, route, event, query or declared tax-purpose project feed. Indirect Books balances remain separate.
- Tax spec's component diagram declares Books, Loan, Lease, Investments, Payroll and settlement relationships. Current Tax app/service code implements the Loan interest-summary receiver and user-submitted employee-vehicle evidence assessments; it does not implement all the depicted inbound/outbound paths.
- The Tax module currently has a CGT persistence table but no corresponding service API or workpaper consumption. This is a stronger finding than simple absence of an external adapter: the schema is present, but the operational ingestion and calculation lifecycle is not.
- Assets tax depreciation and Investments CGT are distinct source facts; accounting depreciation or investment Books posting cannot substitute for tax-specific schedules/parcels.
- No Tax/Projects direct interface was declared or located. Books aggregation, if implemented, is an indirect data dependency rather than a module-to-module business contract.
- No tests were executed in this source/documentation pass. Existing Tax tests should be mapped to #1037 AC-03/AC-05/AC-06/AC-07 before any remediation scope is set.

### Pass 9 follow-up

Preserve #1037 AC-05 for Investments CGT parcel ingestion and AC-06 for Assets/Loan/Leasing/Payroll source facts. The Tax `cgt_parcels` schema is not a usable integration until the Tax service exposes validated ingestion/query operations and the workpaper consumes them. Continue with Pass 10 — Assets against Projects and Investments.

## 11.21 Pass 10 — Assets against Projects and Investments

**Pass status: 0 / 2 implemented relationships fully VERIFIED; 1 / 2 pair CONFIRMED NO INTERACTION.** Projects↔Assets is PARTIAL: source-reference fields exist but no production commissioning adapter/acknowledgement path; #1114 owns it. Assets↔Investments is CONFIRMED NO INTERACTION in current supported module source. No tests were executed in this source/documentation pass.

| Pair | Direction and current evidence | Classification / outstanding verification |
|---|---|---|
| Assets ↔ Projects | Projects commissions approved CIP through request/approve/dispatch; Assets creates one sourced fixed asset with `source_project_id` and returns identity; Projects persists `linked_asset_id` and emits one `PROJECT_ASSET_CAPITALIZED` Books transfer. | VERIFIED under #1114 AC-03.1/AC-04.1 — mounted commissioning, duplicate/lost-response/restart recovery, failure-state retention and Books CIP-to-fixed-asset reconciliation pass with no double capitalization. |
| Assets ↔ Investments | Assets and Investments app/service source contain no direct client, route, event, query or shared asset identity. Their specifications explicitly separate fixed tangible/intangible PPE and depreciation from marketable securities, trades and investment tax lots. Both publish their accounting events to Books, which is a shared receiver rather than an Assets↔Investments interface. | CONFIRMED NO INTERACTION in current supported module source. |

### Pass 10 source and ownership observations

**Historical pre-implementation note:** The following Projects↔Assets observations record the earlier review. #1114 now implements and verifies the production commission request/approve/dispatch, durable acknowledgement, idempotency/recovery and Books transfer contract shown in the current row above.

- Source checks confirmed `apps/assets/service.js` accepts/persists `sourceProjectId` and Projects schema has `linked_asset_id`, but no Projects service call to Assets or reverse acknowledgement/commissioning path exists. The existing direct-API test does not establish production wiring. #1114 remains the owner.
- Assets and Investments apps/services are independently composed; no shared asset ID, route, query or event is present. Fixed asset/PPE and marketable security/tax-lot ownership remain distinct.
- The Projects→Assets commissioning relationship is more than a prose-only declaration: Assets accepts and persists a source project reference, and Projects has a linked-asset field. However, the source does not provide the production workflow to create the asset from approved CIP, atomically/consistently transfer the project CIP balance, or persist the resulting asset identity back to Projects.
- Source search found no `project.cip_commissioned` producer in the Projects service or shared event registry; the name appears in the module specification/posting matrix only. Corrected `apps/assets/service.js`'s misleading comment and `docs/specs/modules/entry-projects.md` outputs/flow to describe CIP commissioning as target-only rather than an implemented packet/hand-off.
- A test that directly POSTs an Asset with sourceProjectId is not evidence of a mounted cross-module producer or durable recovery. #1114 remains the single owner; do not create a duplicate.
- Assets and Investments are intentionally distinct subledger domains: fixed tangible/intangible assets versus marketable securities and investment tax lots. Their accounting events both reach Books but that common receiver is not an Assets↔Investments integration.
- No tests were executed in this source/documentation pass.

### Pass 10 follow-up

Continue with Pass 11 — Projects against Investments. Preserve #1114 as the single owner for Projects→Assets CIP commissioning; keep Assets↔Investments as confirmed separate domains with no direct current interface.

## 11.22 Pass 11 — Projects ↔ Investments

**Pass status: 0 / 1 implemented relationships fully VERIFIED; 1 / 1 pair CONFIRMED NO INTERACTION.** No direct Projects↔Investments relationship is declared in the inspected module specifications or established by current app/service composition. Projects owns project/WBS/CIP and billable-WIP lifecycles; Investments owns securities, trades, tax lots and realised gains. Both publish their own accounting facts to Books, but this shared Books receiver does not create a Projects↔Investments interaction. No tests were executed in this source/documentation pass.

| Pair | Direction and current evidence | Classification / outstanding verification |
|---|---|---|
| Projects ↔ Investments | Projects and Investments app/service source contain no direct client, route, event, query, shared identifier or service injection. Their canonical specifications define separate WBS/CIP/billable-WIP versus securities/trades/tax-lot ownership. Main `src/app.js` constructs and mounts them independently. Both publish accounting facts to Books, but no direct Projects↔Investments contract exists. | CONFIRMED NO INTERACTION in current supported module source. |

### Pass 11 source and ownership observations

- Source-wide search across both `apps/projects` and `apps/investments` found no cross-module client, route, event, query, shared identity or service adapter. Their module specifications contain no direct relationship. Main application composition mounts both independently.
- Both modules publish separate accounting events to Books; the common Books receiver is not a Projects↔Investments interface.
- Projects and Investments both publish their own domain facts to Books, but they do not exchange operational data directly.
- Project CIP commissioning is owned by Projects↔Assets (#1114); it is not an investment acquisition or Investments interaction.
- Investments' trade settlement date and net settlement amounts are not evidence of project funding or a Treasury/Projects service contract.
- No tests were executed in this source/documentation pass.

### Pairwise first-pass completion

The prescribed pairwise order has now covered all 66 unique unordered module pairs in source review (132 directed relationship questions considered). All 66 pairs have a first-pass source/specification classification: 29 CONFIRMED NO INTERACTION, 21 PARTIAL/TEST-ONLY/mixed, and 16 DECLARED/REFERENCE/FUTURE/INDIRECT. No pair remains NOT INVESTIGATED and none is fully VERIFIED. This is classification coverage, not completion of contract, deployment, lifecycle, failure/recovery or test verification. The 29 no-interaction outcomes are supported by app/service, composition and specification checks, not by an absent search result alone.

### Platform-service inventory — discovery register

| Candidate shared service | Required source review | Status |
|---|---|---|
| Identity and authentication | Issuers, verifiers, middleware, principal types, sessions, service credentials and consumers | PARTIAL / CONVERGENCE DECIDED — current runtime still uses `entry_session` and Catalog/tenant-local `sessions` tables; `packages/shared-identity` separately creates unused `shared_users`/`shared_sessions` and exposes `erp_shared_session` APIs. Project decision under #1104/ADR-0032: converge ERP human identities, tenant memberships and interactive sessions into one central tenant-aware identity store and canonical service; preserve Catalog Admin as a separate security realm in `catalog.db`; retain per-ERP roles/grants/duty/SoD in `erp.db`. Migration not implemented; do not enable both login paths. |
| Authorisation and policy | Permission registries, role/capability checks, delegation, policy evaluation and receiver enforcement | PARTIAL — `G_dep`/`G_sod`, `CAPABILITY_REGISTRY`, module grants and server capability guards exist; complete route-by-route receiver adoption and delegation enforcement remain to be inventoried under #1104. |
| Outbox/inbox and delivery | Shared packages, module adapters, persistence, dispatch, retries, replay, dead letters and recovery | PARTIAL — shared `dispatchSharedOutbox` lifecycle serves eight Books-facing event producers plus Stock and Payroll hybrid paths; module-owned outbox tables/payload contracts remain; Treasury and Payroll use destination-specific Leasing adapters; Books has its ledger-event receiver and Leasing has signed module-specific inbox routes; no universal shared inbox is present. Books governance audit outbox also uses the shared dispatcher. |
| Audit and provenance | Core audit adapter, module-local authoritative audit records, common event/provenance contract, correlation/causation links and cross-store traversal | PARTIAL — the tenant-context `audit` adapter is injected into all satellite app options and used on selected Leasing, Loans, Stock and Payroll paths; core controllers also use it. Module-specific records remain separate, and adoption/lineage is not universal. No end-to-end common lineage traversal is yet demonstrated. #1102/#1103 own convergence; a single physical store is NOT required |
| Configuration and secrets | Shared config, environment resolution, secret storage, key domains, rotation and consumers | VERIFIED under #1132 — [Configuration and Secret Management Architecture](configuration-and-secret-management-architecture.md) and [ADR-0042](../adr/0042-configuration-and-secret-management-architecture.md); local module config rejects/redacts secrets, production startup requires distinct high-entropy identity/dispatch keys, installer generates/preserves secrets; no central config service/vault/broker introduced for alpha |
| Tenant/entity/ledger context | Context resolution, scope propagation, ownership checks and isolation enforcement | PARTIAL — Catalog and single-database tenant identities are resolved through separate authoritative sources and bound to typed request context; token propagation and per-receiver scope enforcement remain to be traced under #1104/#1102. |
| Shared contracts/schema validation | Contract registries, schema validators, event envelopes, versioning and consumers | PARTIAL — 12-module role registry and Books event receiver validator exist; producer-side validation and registry/source mismatches remain (#1045, #1118) |
| Reconciliation infrastructure | Books-owned query/orchestration and tie-out; module-owned control-balance endpoints and domain evidence | PARTIAL — no generic shared reconciliation package/service was identified. Books owns fetchSubledgerBalances and computeControlAccountTieOut; it currently queries five modules, with five additional endpoints not wired (#1119). The result-status and response-scope defects are recorded in §11.26.11; module calculations remain domain-owned. Tax has no control-balance endpoint or established role. |
| Tracing and observability | Core request-tracing middleware and shared-runtime tracing bridge, trace context propagation and outbox instrumentation | PARTIAL — shared bridge exists; Leasing dispatcher and Receivables app retain direct src/middleware imports tracked by #1121 |
| Notifications | Shared notification services, delivery adapters and subscribers | PARTIAL — Books owns an external webhook subscription/delivery service for ledger events; no shared in-app, email, SMS or push notification service/provider was found. Keep external event webhooks distinct from human notifications. #1122 owns destination/egress security; #1103 owns subscription audit attribution. |
| Scheduling/background execution | Job runners, workers, system principals, locking, retries and recovery | PARTIAL — Payroll lazily starts a per-tenant, unref'd 30-second acknowledgement retry timer on the first authenticated API request; other dispatchers are route/immediate-trigger driven. No common scheduler or packaged launchd/systemd timer found. Payroll timer cleanup on tenant deletion is incomplete; #1034 AC-06 owns the module lifecycle fix. External operator scheduling remains outside repository evidence. |

### External-system inventory — discovery register

| Candidate external system/party | Required source review | Status |
|---|---|---|
| Independently operated external applications | Managed integration identities, bearer authentication, canonical accounting commands, ledger/permission scope, external actor attribution, command idempotency, committed-event delivery and reconciliation | IMPLEMENTED GENERIC HTTP/API CAPABILITY — the sample POS client and integration test exercise a real HTTP command workflow. This proves the generic boundary, not a named provider connection or a currently configured external deployment. See §11.25.4. |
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



## 11.23 Pass 12 — Investments final anchor audit (0 new pairs)

**Pass status: 0 new pairs.** All eleven Investments pairings were already registered and reviewed in Passes 1–11. This final anchor pass rechecked the Investments app/service/database/outbox and main application composition from the Investments side to ensure no reverse-direction adapter or module-owned API was missed.

| Investments pairing | Final source-backed classification | Evidence / owner |
|---|---|---|
| Books ↔ Investments | IMPLEMENTED for current Stage 1 trade and scoped reconciliation scope | Investments→Books emits `investment.trade_buy` and `investment.trade_sell` via `investment_events_outbox`; Books independently validates journals. Books→Investments control-balance query now requires and validates book/entity and ledger scope (#1126). Books supports `investment.dividend_received`, but Investments has no dividend/distribution producer yet; #1040 AC-03 owns Stage 2 dividends/corporate actions. |
| Leases ↔ Investments | CONFIRMED NO INTERACTION | No direct client, route, event, query, shared identity or service injection in either module; separate lease and securities domains. |
| Loans ↔ Investments | IMPLEMENTED / VERIFIED | Signed instrument read, lifecycle/effective-date validation, persisted snapshot lineage, idempotent link, controlled refresh/unlink/replacement and reconciliation are implemented and tested under #1124. |
| Stock ↔ Investments | CONFIRMED NO INTERACTION | No direct interface; Stock inventory/consumables and Investments securities/tax lots are separate. |
| Payroll ↔ Investments | CONFIRMED NO INTERACTION | No direct interface; super fund/clearing-house relationships are external, not Entry.Investments. |
| Treasury ↔ Investments | DECLARED ONLY / REFERENCE ONLY | Trade settlement dates/amounts post to Books using `treasury.cash_at_bank`; no Treasury transaction, bank statement match, account ID or acknowledgement. #1040 AC-07 owns the target settlement reconciliation. |
| Receivables ↔ Investments | CONFIRMED NO INTERACTION | No direct interface; trade/dividend events are Books-facing, not AR customer billing/receipt contracts. |
| Payables ↔ Investments | CONFIRMED NO INTERACTION | No direct interface; brokerage/custody invoices remain supplier bills unless separately contracted. |
| Tax ↔ Investments | DECLARED ONLY / PARTIAL | Tax `cgt_parcels` has INVESTMENT_HOLDING schema scaffolding but no ingestion/read method or workpaper query; #1037 AC-05 owns CGT feed reconciliation. |
| Assets ↔ Investments | CONFIRMED NO INTERACTION | Fixed PPE/depreciation and marketable securities/tax lots are separate domains; no direct interface. |
| Projects ↔ Investments | CONFIRMED NO INTERACTION | WBS/CIP/billable-WIP and securities/trades are separate; no direct interface. |

### Pass 12 source observations

- `apps/investments/app.js` exposes the Books outbox dispatch route and no client/receiver for another Entry module.
- `apps/investments/service.js` implements trade-buy/trade-sell outbox production and FIFO tax-lot handling. No dividend, distribution or corporate-action producer was found; the Books-side event handler/preset alone does not establish a producer.
- `apps/investments/db.js` owns investment trades, tax lots and its Books-facing outbox. It has no Treasury transaction ID or bank statement reference.
- `src/app.js` mounts Investments independently. Its Investments app factory consumes shared app options but does not receive another module's service; the module's own outbox dispatch is Books-facing.
- External brokerage/custodian, market-data and bank/payment relationships remain separate external-system/manual workflows; no direct broker/custodian connector was located in the Investments app.

### Pass 12 conclusion

The final anchor audit adds no new module pairs and finds no missed Investments-side module adapter. The three non-Books relationships that are declared or reference-only remain owned by #1124 (Loans), #1040 AC-07 (Treasury settlement) and #1037 AC-05 (Tax CGT). Dividend/distribution production remains #1040 AC-03. The remaining seven pairs are confirmed no direct current module interaction. No tests were executed in this source/documentation pass.

## 11.24 Shared platform services — first source-backed dependency inventory

**Status: PARTIAL.** The initial source inventory confirms the principal shared services and several adoption/convergence gaps. It is not yet a complete dependency graph: each module's full call sites, failure semantics, deployment wiring and test coverage still require review. Platform services are not counted as business modules.

| Platform service | Current implementation / owner | Module consumers and relationship | Status / follow-up |
|---|---|---|---|
| Identity and authentication | `packages/shared-identity` plus central identity composition and middleware in `src/app.js`. The main app opens `identity.db`, creates `createSharedIdentity()`, issues/verifies `erp2` typed context tokens and injects auth/identity adapters into satellite apps. | All satellite apps receive central `requireAuth`, `requireAppAccess`, tenant and token-verification adapters. Leasing has additional trusted-identity-context validation. `ent_` scoped API credentials and first-party module HMAC proofs are distinct existing mechanisms, not interchangeable identity tokens. | PARTIAL — shared identity infrastructure exists, but token audiences, revocation/current-principal checks, service identity, delegated grants and key-domain separation are being resolved under #1104. |
| Catalog and system lifecycle control plane | `src/models/catalog/catalog.js` and `catalog.db`; Catalog system/module registry, canonical `systems.erp_guid`, module GUID/status records, Catalog Admin identity, system creation/archive/clone/delete, on-demand module provisioning, tenant backup/restore and lifecycle audit. | Main app resolves the registered system context through Catalog and supplies tenant context to mounted module apps. Catalog coordinates `erp.db`, Books DBs, satellite DB provisioning, Core system-currency binding and the local DATA_DIR filesystem; module/store owners retain their own schema and business-data authority. | IMPLEMENTED central control-plane and lifecycle orchestrator. Cross-database/filesystem work uses explicit path-generation claims, restore journals and recovery/fencing rather than one distributed transaction. Catalog Admin is a separate security realm from ERP human identity and operational module roles. |
| ERP tenant governance control plane | `src/models/erp/erp-db.js`, `src/models/erp/sod-conflict-matrix.js`, `src/models/auth/permission-graph.js` and the per-ERP `erp.db`. | Owns per-ERP settings, ERP Admin grants, per-module operational grants/domain roles, duty separation, SoD rules/waivers and platform/IAM governance. Central composition resolves the relevant adapters and supplies access/policy middleware to module apps. | IMPLEMENTED central governance authority. Keep operational module grants in `erp.db` distinct from human authentication in shared identity and Catalog Admin authority in `catalog.db`. |
| Authorisation and policy | `src/models/auth/permissions.js`, permission graph, `requirePermission`, `requireAppAccess` and receiver-specific checks. | Core app composition injects central middleware into the module apps. Some modules add local duty/role/operation checks; Payroll and Receivables retain direct imports from core auth/middleware as approved transitional exceptions in #159/#808. | PARTIAL — map exact capability/operation enforcement per receiver under #1104; do not assume producer authentication grants business authority. |
| Shared runtime | `packages/shared-runtime` is a Node-built-in-only leaf package exporting SQLite transaction/time helpers, password hashing, tracing-context bridge functions, minor-unit money helpers and fixed-point finance calculations. | Shared identity, shared config and shared outbox consume it directly; the central request-tracing middleware registers the tracing bridge. Direct business-module imports are present in Payroll, Loans, Projects, Stock and Leasing for transaction/time, tracing or fixed-point finance primitives. No direct import was found in the reviewed call-site set for Assets, Payables, Receivables, Treasury or Tax; indirect consumption through other shared packages is separate. The 18 residual generic transaction/time/tracing import sites were migrated by [PR #1123](https://github.com/chrissherlock/entry/pull/1123), merged as `f40ecd31214384dad26e957a5aa3885c62cdb12a`; the #1121 boundary test covers 23 runtime consumers. Two domain-specific `normalizeUtcTimestamp` imports remain local; five migration/legacy scripts are separately dispositioned and unchanged. | PARTIAL overall — #1121's bounded import/facade migration is complete and direct consumer classes are now mapped; broader primitive-level semantic and conformance review remains. The package supplies generic mechanics, not module business rules or database ownership. |
| Entry.Core platform foundation | `src/models/core/*`, `src/controllers/core.js`, and the `core.db` service composed by `src/controllers/index.js`. | Main authenticated `/api/v1/core/*` API; Catalog consumes the Core system-currency provisioner. The facade contains book tenancy/SoD governance, scoped idempotency, Universal Party Master, Evidence Vault metadata, dated FX/reference data, onboarding/baseline calibration, core audit and system-currency services. | IMPLEMENTED as a platform API/service; direct business-module service consumption is NOT ESTABLISHED by the inspected source. Keep book-scoped Core records and APIs distinct from module-owned subledger state. Verify each proposed module consumer and its exact book/tenant scope before treating it as an integration. |
| Outbox/inbox delivery | `packages/shared-outbox` owns shared dispatch lifecycle primitives and Books adapter. | Trusted Books event producers: Receivables, Payables, Leasing, Loans, Treasury, Assets, Projects, Investments and Stock core perpetual inventory. Stock consumables remain a separate Stock event family on `stock_outbox`. Payroll uses shared delivery for Leasing deduction acknowledgements while Books posting uses a separate durable command. Books governance audit intents also use shared dispatch. Tax is not a trusted Books event producer. | PARTIAL — common delivery engine is reused, but persistence tables, producer adapters, route reachability and lifecycle semantics remain module-owned. Stock core inventory and consumables remain separate contracts; Payroll's Books command and Leasing acknowledgement remain distinct. Leasing uses a custom persistence adapter over shared lifecycle. |
| Configuration and trusted URL/dispatch proofs | `packages/shared-config` provides trusted service URL validation, module HMAC signing/verification, local config persistence and optional standard health/config routes. | Trusted Books URL/HMAC helpers are used by module dispatchers. `mountStandardModuleEndpoints` is currently adopted by Leasing, Loans, Stock and Payroll; other modules expose their own health routes and do not currently mount the standard local config API. | PARTIAL — standard config endpoints are opt-in and not a universal requirement. The package header comment was corrected to describe optional adoption. HMAC key sources, separation, rotation and deployment configuration remain #1104 work. |
| Tenant/entity/ledger context | Central `src/app.js` context composition and module app adapters. | `resolveSystemSlug`, `resolveSourceEntryDb`, `resolveEntryLedger`, `getLedgerId`, `resolveTenantErpGuid`, `verifyContextToken` and accounting-command adapters are injected into satellite apps. Each module also owns a per-system SQLite database and validates ledger/entity context at its own receiver boundary. | PARTIAL — central context is implemented; exact cross-module tenant/ledger binding and token audience semantics remain #1104. |
| Shared contracts and receiver validation | `src/models/shared/cross-module-contracts.js` technical role registry; `src/models/accounting/ledger-events.js` Books event namespace/receiver validation; conformance tests. | Registry covers the 12 operational modules and identifies trusted-event, hybrid, read-only and no-producer roles. It is module-role metadata, not a full business interaction catalogue. | PARTIAL — source/registry mismatches for Leasing and Stock (#1045), producer validation gap for Leasing (#1118), and full business contract catalogue (#1109) remain. |
| Audit and provenance | Core audit services in `src/models/auth/audit.js`, hash-chained Books audit in `src/models/ledger/audit-chain.js`, separate core audit in `src/models/core/audit.js`, Catalog audit events/archiver and Books governance audit outbox. | Module-specific records include Receivables `ar_operational_audit`; Loans `loan_statement_audits` and Loan audit service; Tax period-status audit and immutable assessment decisions; Treasury statement/remittance decision evidence; Leasing approval/decision records; Payables actor/provenance columns. Assets, Projects, Investments and Stock did not show a dedicated module-wide audit table in the inspected DB schema, though event/actor records still require wider review. | PARTIAL — no single shared module audit API/lineage contract yet. #1103 owns common audit persistence/query/lineage and bridging; #1102 owns initiating-principal provenance. Domain-specific operational/approval records remain module-owned. |
| Tracing and observability | `src/middleware/request-tracing.js`, `packages/shared-runtime/tracing-bridge.js`, core structured logger and shared outbox trace hooks. | Main request tracing is central; shared packages and migrated Leasing/Receivables paths consume the neutral tracing bridge. The former direct generic trace imports in `apps/leasing/outbox-dispatcher.js` and `apps/receivables/app.js` were migrated under #1121. | PARTIAL — the generic import boundary is migrated; map end-to-end trace correlation across outbox, receiver, Books journal and audit under #1102/#1103/#1104. |
| Reconciliation and control-balance bridge | Books `src/app.js::fetchSubledgerBalances` and `src/models/ledger/control-accounts.js::computeControlAccountTieOut`; module-owned `GET /api/v1/reconciliation/control-balances` endpoints. No generic shared reconciliation package/service was identified. | Books currently queries Leasing, Receivables, Loans, Treasury and Investments. Assets, Payables, Payroll, Projects and Stock have module endpoints but no Books bridge branch. Tax has no equivalent endpoint or established control-account role. Scope and result-state defects are documented in §11.26.11. | PARTIAL — #1119 owns five missing Books query branches and canonical status/scope semantics; #1125/#1126 own Payables/Investments calculation defects. Do not assume endpoint presence proves correct scope or calculation. |
| Scheduling and background execution | No common scheduler/job-runner package was identified in the source search. Payroll's app owns a 30-second timer for its Leasing acknowledgement outbox; other recovery/dispatch paths are module-specific. | Payroll acknowledgement dispatch is the only explicit recurring module timer found in this pass. Other outbox dispatchers and period-end/depreciation workflows are route/manual/worker-specific and need full invocation tracing. | PARTIAL — no central scheduling service established. Trace worker start/stop, system principal, tenant isolation, locking and shutdown semantics before proposing consolidation. |
| Notifications | Books external webhook subscriptions and delivery in `src/models/integrations/outbox.js` / `src/controllers/integrations.js`; no general human-notification package or sender. | Ledger event subscriptions deliver to external URLs with HMAC signatures, secret rotation, bounded retries, dead-lettering and audited replay. This is not an in-app/email/SMS/push reminder service. | PARTIAL — external webhook delivery exists; human notification service remains NOT FOUND. Destination SSRF/egress controls are open under #1122 and create/rotate audit attribution under #1103. |
| HTTP request boundary and API protections | `src/app.js` composes request IDs/tracing, security headers, CSRF/origin checks, read/write rate limits, authentication lockout and central API idempotency middleware. | Applied centrally to `/api/v1` and the canonical satellite API prefixes before requests reach module routers. The central `/api/v1` router receives the idempotency middleware; satellite prefixes receive the shared CSRF and rate-limit controls. | IMPLEMENTED at the application boundary. This is a shared ingress control, not a substitute for module receiver authentication, operation permission, tenant/resource checks or business validation. Proxy trust is configurable and defaults to false; deployment-specific proxy configuration remains a separate deployment concern. |
| Central logging and operational diagnostics | `src/middleware/logger.js`, `src/middleware/request-tracing.js` and the central diagnostics routes in `src/app.js`. | Central request/error logging and diagnostic views cover requests entering the main application, with tenant-aware trace/error filtering and export. Module/domain audit records remain separate authoritative business evidence. | IMPLEMENTED as central operational diagnostics. Logs/traces are not the durable business audit trail; trace persistence remains optional/best-effort as detailed in §11.26. |

### 11.24.1 Platform-service dependency edges

The platform services also depend on one another. The following direct package/core dependencies were confirmed from imports and composition; this is distinct from module-to-platform consumption.

| Platform service / core component | Direct dependency | Evidence and boundary |
|---|---|---|
| `packages/shared-runtime` | Node.js built-ins only | Foundational leaf package. Its public index re-exports SQLite transaction/time, password, tracing-bridge, money and fixed-point primitives; it does not import from `src/**` or `apps/**`. |
| `packages/shared-csv` | No package imports; pure tokenizer implementation | Neutral CSV grammar and structural validation (`parseCsvRecords`). Consumed by Books reconciliation and Treasury statement CSV adapter; callers retain ownership of headers, normalization, domain validation, evidence and financial meaning. Governed by ADR-0017. |
| `packages/shared-ui` | Browser modules/CSS/assets; server-side shell imports `dual-ui-profile.js` | Shared presentation and navigation components served by `apps/shell/index.js` at `/erp-shared/*`. Used by the ERP shell, satellite navigation, public auth/onboarding surfaces and v2 workbenches. It is not an authentication, authorisation or server-side access-control boundary. |
| `packages/shared-identity` | `packages/shared-runtime` | Uses shared password hashing/verification, transaction and UTC timestamp primitives; owns its identity SQLite schema, sessions and typed-context token functions. |
| `packages/shared-config` | `packages/shared-runtime`; local `trusted-url.js` | Uses shared transaction/time primitives and re-exports trusted URL validation plus module HMAC signing/verification. It does not depend on shared identity. |
| `packages/shared-outbox` | `packages/shared-runtime` and `packages/shared-config` | Uses shared transaction/time/tracing primitives and `signModuleDispatchHeader`; common delivery engine is composed with module-owned persistence and destination adapters. |
| `src/middleware/request-tracing.js` | `packages/shared-runtime/tracing-bridge.js` | Registers the AsyncLocalStorage tracing implementation with the neutral bridge consumed by shared packages and migrated modules. |
| `src/models/shared/cross-module-contracts.js` | `src/models/erp/sod-conflict-matrix.js` | Technical cross-module role registry imports the canonical `MODULE_ROLE_CATALOG`; this is a core source dependency, not an independently packaged service. |
| Books ledger-event receiver | Books DB/ledger core, module registry and request-tracing | `src/models/accounting/ledger-events.js` uses the Books DB compatibility facade, Books ledger validation, canonical module registry and request-tracing. It remains a Books-owned receiver, not a neutral shared service. |
| Core audit and module audit stores | Books/core DB helpers and module-owned persistence | `src/models/auth/audit.js` uses the Books DB facade; other module audit tables/services remain separate. No common audit package is established; #1103 owns convergence. |
| Books reconciliation bridge | Books app plus module-owned control-balance endpoints | `fetchSubledgerBalances` is a Books-owned orchestration layer querying selected module APIs; it is not a universal shared reconciliation service. #1119 owns missing branches. |

The dependency direction is intentionally layered: `shared-runtime` is a leaf; shared identity/config/outbox consume it; outbox additionally consumes shared-config signing; module apps consume shared packages; core Books/auth/tracing composition remains in `src/**`. Do not reverse this direction by moving module/domain logic into the shared packages.

### 11.24.2 Shared configuration contract correction

The header comment in `packages/shared-config/index.js` previously stated that every satellite module owns an `app_config` table and exposes standard `/health` and `/api/v1/config` routes. Source shows that `mountStandardModuleEndpoints()` is an opt-in helper currently used by Leasing, Loans, Stock and Payroll. Other modules expose their own health routes and do not necessarily require a mutable module-config API. The comment is corrected to say modules that need local settings may opt into the helper; no new module config endpoint is required by this inventory alone.

### 11.24.3 Shared platform remediation ownership

- Shared identity, credential/delegation and receiver enforcement convergence: #1104.
- Initiating-principal propagation: #1102.
- Common audit/provenance persistence, query and lineage: #1103.
- Shared runtime import/facade consolidation: #1121 completed by [PR #1123](https://github.com/chrissherlock/entry/pull/1123); broader primitive usage and domain-specific helper ownership remain subject to the catalogue.
- Business interaction and service dependency catalogue: #1109.
- Books control-balance bridge coverage: #1119.
- Leasing producer-side event schema validation: #1118.
- Complete module-wide audit and actor attribution adoption: #1128 (child of #1103; common contract/traversal remains #1103).
- End-to-end trace-context propagation across modules, workers and external boundaries: #1129 (child of #1104).
- Complete canonical versioned contract registry and runtime producer/receiver schema enforcement: #1131 (child of #1041; coordinate #1104 and #1109).
- Governed configuration and secret-management architecture: implemented and verified under #1132; see [Configuration and Secret Management Architecture](configuration-and-secret-management-architecture.md) and [ADR-0042](../adr/0042-configuration-and-secret-management-architecture.md).
- Treasury provider PAYMENT→Books posting prerequisite: resolved by #1133 (child of #1041; separate from the implemented Treasury→Leasing operational adapter).
- Stock/Leasing technical registry metadata reconciliation: #1045.



### 11.24.5 Shared configuration trust mechanisms — actual consumers and proof limits

The shared configuration package exposes several distinct mechanisms. They must not be described as one generic trust service:

| Mechanism | Source-backed behaviour and consumers | Security meaning / boundary |
|---|---|---|
| Trusted service URL validation | `assertTrustedServiceUrl()` accepts HTTP(S) origins in the server-configured `ENTRY_TRUSTED_SERVICE_ORIGINS` allowlist, or loopback when the caller explicitly permits it; it rejects embedded credentials and unsupported schemes. Used by Books remote reconciliation and the Payroll/Treasury Leasing adapters, among other server-side URL resolutions. | Constrains which configured service origin a caller may contact. It does not authenticate the remote service, establish the human actor's authority, or replace receiver authentication. Do not treat it as a complete network-egress/SSRF control for externally configurable webhook destinations; #1122 owns that separate boundary. |
| Books module-dispatch HMAC | `signModuleDispatchHeader()` is used by the shared Books outbox adapter; Books verifies it in `src/controllers/ledger-events.js`. | Proof of possession of the internal dispatch secret for a canonical module key, module GUID and idempotency key. It is not a user/delegation token or a business permission. |
| Leasing operational-event HMAC | Payroll and Treasury custom adapters sign their immutable employee-vehicle event identity; the Leasing receiver verifies the proof against the expected producer and event identity. | A separate operational receiver contract. It does not make the Payroll/Treasury event interchangeable with a Books ledger event. |
| Standard module endpoints | `mountStandardModuleEndpoints()` is explicitly adopted by canonical Leasing, Loans, Stock and Payroll apps. Other modules expose their own health/configuration routes or do not mount the optional standard config API. | Opt-in convenience, not a mandatory universal service or proof that every module uses identical configuration semantics. |

**HMAC proof limits that matter to the trust model**

- The current Books dispatch HMAC input is `v1|<canonical module key>|<module GUID>|<idempotency key>`. It does not cryptographically bind the event payload, initiating actor, entity, ledger, event type or request ID. The receiver must continue to validate those independently, including canonical event namespace, tenant/ledger scope, module ownership, payload schema/hash and idempotency.
- The current implementation uses one shared internal dispatch secret across first-party dispatchers rather than a unique secret per module. A process that can read that secret can calculate a proof for another module key; the module key in the HMAC is therefore not cryptographic isolation between mutually untrusted module processes. Treat the secret-bearing processes as part of the trusted computing base until #1104 establishes and implements the required key-domain separation and service identity model.
- Production resolves only distinct high-entropy `ENTRY_INTERNAL_DISPATCH_SECRET`; unsafe identity sharing, weak/missing material and fallbacks fail closed at startup/use. Non-production/test may use an explicit isolated process-local fallback. A multi-process deployment uses the provisioned dispatch secret across processes; rotation remains coordinated restart under #1104.
- The HMAC is a producer-authentication layer only. It does not establish that the initiating human had permission to perform the business action, that a module may act under delegated authority, or that the receiver may skip its own tenant/resource/business-rule checks.
- Where a route accepts a module GUID from request input and the server-side dispatcher signs it, that GUID is not thereby trusted configuration. Books must independently enforce canonical producer and module-GUID ownership; the GUID cannot substitute for the HMAC or receiver validation.

**Disposition:** shared-config is a real shared platform dependency, but its URL policy, producer proof and optional endpoint helper have distinct contracts and consumer sets. The security limitations and key separation are assigned to #1104; this catalogue records the source-backed dependency and must not claim that a valid HMAC alone creates cross-module authority. No tests were executed in this source/documentation pass.

### 11.24.6 Entry.Core as a shared platform foundation — consumer boundary

A source review identified `entry.core` as an additional platform foundation that was not separately represented in the initial §11.24 service table.

**Implemented platform surface**

- `src/models/core/index.js::createEntryCoreService()` composes Core governance, scoped idempotency, Universal Party Master, Evidence Vault/reference data, append-only Core audit, onboarding/baseline calibration and system-currency services over the Core database.
- `src/controllers/index.js::createApiV1Router()` obtains the Core service from the Catalog when available or creates it over the configured `core.db`, then injects it into the main API router and `/api/v1/core/*` controller. The Core router applies the main authentication middleware, rejects generic service tokens without a durable Core principal, and enforces book/tenant and write-authority checks on its routes.
- The Catalog consumes the Core system-currency provisioner. This is a platform-to-platform dependency, not a business-module pair.
- The Core database is a shared platform store with book-scoped records and access checks; it is not a module's subledger database and does not own the 12 modules' business state or Books journal.

**Actual business-module consumers**

- The source search did not establish a direct business-module runtime consumer of the Core service facade or a module-to-Core API client for Party Master, Evidence Vault, FX, onboarding or Core audit. Existing specifications and plans that describe modules as reusing Core are not proof of a current call path.
- One Leasing helper, `bulkImportLeaseContracts(leasingService, rows)`, is invoked by the Leasing app with `ctx.service` (the Leasing service), not the Entry.Core service. Its parameter was renamed from `coreService` to `leasingService` so it cannot be counted as a Core consumer.
- Main-shell onboarding and the authenticated Core API are real consumers of the platform surface; Catalog's system-currency provisioner is a real platform-to-platform edge. These do not establish adoption by every business module.

**Contract boundary**

- Core's book-scoped data must be accessed through the Core API/service contract with server-resolved book and tenant authority. A module's ability to authenticate to Entry or to use a shared database path does not grant it direct database access or permission to read/write every Core domain.
- Before recording a module as a consumer, trace the actual API/service call, required capability, exact book/tenant binding, data returned, audit behaviour and failure semantics. Planned or specification-only references remain DECLARED ONLY.
- If a module needs a Core capability, its contract must state whether Core owns the shared record (for example, a Party identity) or the module owns a domain projection/reference. Do not copy or mutate Core-owned records through a module-local table or direct SQL without an explicit contract.

**Disposition:** Add Entry.Core to the platform-service inventory, but classify business-module adoption as NOT ESTABLISHED on the reviewed source. This is a source-backed inventory clarification, not a proposal to force all modules to consume every Core capability. No tests were executed.

### 11.24.7 Catalog and ERP governance control planes — distinct authorities

The source inventory now treats Catalog and per-ERP governance as first-class platform control-plane dependencies rather than subsuming them under identity.

**Catalog — system registry and lifecycle authority**

- `catalog.db` owns registered ERP systems and their canonical `systems.erp_guid`, attached module records/identities, enablement state, Catalog Admin identities and Catalog lifecycle/security audit.
- In Catalog mode, `src/app.js` resolves the registered system through `catalog.getSystemContext()`; the Catalog GUID is the canonical tenant identity and the per-tenant ERP metadata GUID is a verified mirror, not a competing authority.
- The central composition binds the resolved tenant context and module-specific database handles before the satellite routers process tenant requests. A module receiving a resolved tenant context is not thereby authorised to query or mutate the Catalog database.
- Catalog Admin is a distinct administrative security realm. Its authority over system creation, attachment, clone, archive, restore and deletion is not the same as an ERP user's operational role or module permission.

**ERP tenant governance — per-ERP access and policy authority**

- Each ERP's `erp.db` owns `user_erp_grants`, `user_module_grants`, ERP settings, module-role/domain-role assignments and ERP governance audit. The canonical module-role and platform-governance catalogues are defined in `src/models/erp/sod-conflict-matrix.js`.
- The permission/capability model in `src/models/auth/permission-graph.js` and `src/models/auth/capability-guard.js` evaluates capability, prerequisite, SoD, duty and object-scope rules. The platform/IAM governance catalogue remains distinct from the 12 operational module grant catalogue.
- Main app composition supplies the authentication, app-access and permission adapters to satellite apps. This is central policy enforcement using ERP-owned grants; it does not transfer grant ownership to each module or mean that every route's operation-level enforcement is already verified.
- Module receivers must still enforce the capability and object scope required for the operation. A module's presence in the registry, authenticated caller identity or module-level access does not imply blanket permission to read or mutate its data.

**Identity remains a separate responsibility**

- The shared identity package is actively used by `src/app.js` for the typed `erp2` context-token contract: the app constructs `createSharedIdentity()`, issues assertions through `sharedIdentity.issueContextToken()` on `/api/v1/identity/context`, and injects `sharedIdentity.verifyContextToken()` for receiver verification. This is distinct from interactive login/session authentication, Catalog Admin identity and per-ERP operational grants/SoD.
- **Signing-key provisioning:** production startup now calls `assertProductionSecretProvisioning()` and requires distinct high-entropy identity/dispatch secrets; weak/source-known/shared fallback fails closed. Non-production/test deterministic fallback remains explicit and isolated. The installer generates missing secrets once without printing them. See #1104/#1132 and ADR-0042.
- The package also defines `shared_users`/`shared_sessions` and `authenticate()`, `resolveSession()` and `switchContext()` APIs, but the inspected main-app login/middleware does not use those APIs; its active browser session remains `entry_session` backed by Catalog or tenant auth stores. The separate `erp_shared_session` path is not an active universal login path and must not be enabled in parallel without the #1104 identity-convergence decision.
- Generic service tokens remain credentials, not durable principals: authentication may identify the credential as `service_token`, but it supplies no typed `principalId` and is rejected at the Core boundary before actor or membership resolution. The closed design contract in #639 defines a future tenant-local `service_account` principal distinct from its credentials; current shared identity receivers still support only `human` and `integration`, so service-account runtime support is not enabled. Any future enablement requires the durable principal record, credential binding, receiver-side type support and explicit authorisation—not token ID/name/owner metadata.
- The current interactive login/session path still uses the Catalog or tenant auth stores and the `entry_session` cookie; the shared identity package's separate `erp_shared_session` APIs are not the active universal login path in the inspected composition. The previously recorded target to consolidate ERP human identities/sessions is a design decision, not an implemented migration.
- Therefore the platform trust chain has distinct authorities: Catalog resolves which ERP/system exists; shared identity establishes the authenticated principal/context; `erp.db` establishes that principal's ERP and module grants/duties; the receiving module applies its operation and resource-scope checks.

**Dependency classification:** Catalog → tenant-context composition → module apps is a central platform dependency; ERP governance → central authorisation adapters → module routes is a platform-to-module dependency; shared identity → typed-principal context is a separate platform dependency. These are not business-module pair interactions and must not be counted as such.

No tests were executed in this source/documentation pass. The inventory records implementation and composition boundaries, not full security conformance; #1104 retains the normative identity, delegation and receiver-enforcement work.

### 11.24.8 Central API boundary and operational diagnostics — source-backed consumer map

The platform inventory now includes the HTTP request boundary and central operational diagnostics as first-class shared services. These are not business modules and are not additional business-domain owners.

**HTTP request boundary**

- `src/app.js` composes the request ID and tracing middleware, security headers, CSRF/origin checks, rate limits, authentication lockout and idempotency handling.
- The central `/api/v1` router is mounted behind the shared read/write rate limits and idempotency middleware. The canonical satellite API prefixes are separately mounted behind the shared CSRF and read/write rate-limit controls.
- The main app resolves tenant, authenticated principal, ledger context and module access before dispatching to satellite routers. It supplies the common `requireAuth`, `requirePermission`, `requireAppAccess`, typed-context verification and tenant/ledger resolver adapters through `erpAppOpts`.
- This creates a platform-to-all-module ingress dependency. It does not mean every business operation is centrally authorised: each receiver still needs the correct operation, delegated authority, tenant/resource scope and business-invariant checks. The central middleware cannot be used as evidence that every route has complete receiver-side enforcement.
- `trust proxy` is set from the application option and defaults to `false`. The current alpha deployment is local; any future reverse-proxy deployment must explicitly review proxy trust and forwarded-header handling.

**Module entitlement versus action permission**

- `requireAppAccess(appKey, appLabel)` is a coarse module gate. It checks authentication, whether the module is enabled, the user's module grant, and the operational role (for example, viewer cannot mutate; approval routes require approver/owner; selected Treasury/AP domain-role restrictions are hard-coded).
- It does **not** evaluate an arbitrary action permission for each mutation. The separate `requirePermission(permission)` middleware calls `actorHasPermission(req.user, permission)` and must be attached to the relevant route when the action requires a specific permission.
- Consequently, `requireAuth` plus `requireAppAccess` proves only that the user may access and generally write within the module; it does not prove that the user has the action-specific permission for every endpoint. Route-level enforcement is selective and must be audited explicitly.
- Concrete example: Loans `POST /api/v1/audits/interest-cycle` uses `requireAuth` and the app-wide module-access gate but does not declare `requirePermission('loan_audit.manage')`; the adjacent facility-statement route does. #1033 AC-08.2 owns the Loan route correction. #1104 owns the cross-module/action-authorisation rule.

**Central logging and diagnostics**

- `createSystemLogger()` records HTTP request timing and central application errors. `requestTracing` records request/security-context events and exposes tenant-scoped diagnostic search, trace view and export routes.
- The diagnostics API aggregates recent central errors and request traces. It is an operational support/observability facility, not a module-owned audit record or proof that a business action was authorised.
- Trace persistence is optional and best-effort; queue/worker loss and retention limits remain as described in §11.26. Durable audit traversal must continue to use business/audit/outbox/inbox/journal identifiers, not diagnostic trace retention.

**Entry.Core consumer call-site reconciliation**

A repository-wide search of the current PR branch for `/api/v1/core`, `coreService` and `createEntryCoreService`, followed by inspection of the runtime call sites, resolves the apparent module-consumer ambiguity:

- The actual browser clients are the Entry onboarding page (`public/onboarding.js`) and the shared ERP shell (`packages/shared-ui/erp-shell.js`). They call Core's onboarding/status/session endpoints as user-facing Entry UI clients; they are not business-module service consumers.
- `src/controllers/index.js` creates or receives the Core service, mounts `createCoreRouter()`, and supplies Catalog's system-currency provisioner. This confirms the Catalog → Core platform-to-platform dependency.
- `src/app.js` does not include `coreService` in the shared `erpAppOpts` passed to the 12 satellite app factories. The inspected module composition therefore does not inject the Core service into business modules.
- One Leasing hit, `bulkImportLeaseContracts(leasingService, rows)` in `apps/leasing/operational-tools.js`, previously used the misleading `coreService` parameter name. `apps/leasing/app.js` invokes it with `ctx.service`, the Leasing-owned service, and the helper calls `createContract()`. It is not an Entry.Core dependency.
- Other search hits are Core's own router/model, documentation, tests, reset/provisioning scripts or platform composition; they do not establish a business-module runtime consumer.

**Disposition:** Entry.Core is an implemented platform API used by Entry's onboarding/shell UI and Catalog's system-currency provisioning. Direct runtime consumption by the 12 business modules is **NOT ESTABLISHED** in the inspected application composition. Do not describe Universal Party Master, Evidence Vault, FX or Core audit as shared module capabilities already adopted by every module. Any future module adoption requires an explicit API/service contract, exact book/tenant scope, authority, audit and failure semantics. No application code or tests were changed or executed in this source/documentation pass.

### 11.24.9 Tenant lifecycle, persistence and recovery orchestration

Catalog is not only a registry/control plane. It is the platform-owned lifecycle orchestrator for tenant database and filesystem resources. The source review distinguishes that orchestration role from ownership of the data inside each store.

**Lifecycle operations and participants**

- Catalog Admin routes in `src/controllers/catalog.js` expose system creation, on-demand module provisioning, archive, clone, deletion, tenant backup, restore-as-new and same-tenant restore.
- `src/models/catalog/catalog.js` owns the Catalog registry and coordinates system path-generation reservations, ERP and Books database creation, Core system-currency binding, satellite module database provisioning, attachment paths, clone/restore publication and deletion cleanup.
- The main app's `getSystemContext()` resolves the registered tenant and opens/binds the tenant's operational context before module routes are served. The satellite modules receive their own database handles and service contexts; Catalog's orchestration does not make Catalog the owner of their operational records.
- The `provisionErpModules()` path maps registered module types to their module-specific database openers. Module schema initialization/migration remains with each module's own DB owner. Books, ERP governance, Core, Catalog and each satellite DB retain distinct schema/data ownership.
- Catalog's Core dependency is explicit: the Core system-currency provisioner establishes/activates the book binding during system creation and restore-as-new. This is a platform-to-platform edge, not a business-module-to-Core integration.

**Backup, restore and recovery boundary**

- Tenant backup snapshots Books, ERP governance and provisioned satellite databases and includes the tenant attachment tree. It does not make the Catalog registry, shared identity store, platform Core store or diagnostic trace store part of the tenant ZIP. Those platform stores have separate host-level backup/recovery treatment; trace storage is diagnostic and excluded from financial restore.
- Restore-as-new and same-tenant overwrite are separate operations with different credential/security dispositions. Restore-as-new creates a new tenant identity and requires fresh bootstrap credentials; same-tenant overwrite follows its own target credential invalidation and recovery policy.
- Restore is not a single atomic transaction across SQLite databases and filesystem paths. Catalog stages and validates the archive, builds an immutable restore plan, reserves/fences destination paths, records a durable restore-operation journal, and for overwrite creates a verified recovery snapshot before publication. It advances explicit publication/verification phases and either verifies rollback or retains a fail-closed manual-repair fence when state is partial or ambiguous.
- Path-generation reservations and mutation claims prevent stale/concurrent lifecycle owners from publishing or deleting resources they no longer own. Startup reconciles incomplete restore operations before tenant contexts are opened. Cleanup is restricted to the operation's recorded resource manifest; unrelated tenant paths must remain untouched.
- The separate legacy `openOrMigrateCatalog()` path performs the one-time transition from the pre-Catalog layout. It is a migration boundary, not a recurring cross-module integration. Normal schema evolution remains forward-only and owned by the corresponding store.

**Host filesystem as a platform boundary**

- The Catalog's DATA_DIR, SQLite files/sidecars, tenant attachment directories, staging/recovery directories and backup archives are local host resources. The storage trust auditor and path-generation claims are security controls at this boundary; they do not constitute a cloud/object-storage integration.
- The current alpha deployment is local to the project owner's MacBook Air. No remote storage provider or independently operated backup destination is configured. Any later off-host backup, cloud object storage, shared filesystem or multi-node deployment requires a separately specified trust, encryption, retention, recovery and egress contract; do not infer one from the existing ZIP backup feature.
- The database topology document identifies the distinct host/platform and tenant backup sets: Catalog, identity and Core stores are platform-level; tenant ZIPs contain ERP, Books, provisioned module stores and attachments; trace storage is excluded from financial restore. Keep this distinction consistent in future deployment and recovery documentation.

**Dependency classification:** Catalog lifecycle orchestration depends on its own registry/journal/path-claim stores, the Core currency provisioner, store-specific database openers/migrations, and the host filesystem. It coordinates but does not absorb the data authority of Books, ERP governance or business modules. No application code or tests were changed/executed in this source/documentation pass.

### 11.24.10 Shared runtime — exported primitives and actual consumer edges

The source review now distinguishes the package's public primitive families, its direct package consumers and its direct business-module consumers.

**Package boundary and exports**

`packages/shared-runtime/index.js` depends only on Node.js built-ins and does not import from `src/**` or `apps/**`. Its public exports are:

- **SQLite transaction/time:** `utcNowIso`, `runInTransaction`, `withTransaction`.
- **Password primitives:** `hashPassword`, `verifyPassword`.
- **Tracing bridge:** register/read/record/run helpers for the active trace context and spans.
- **Currency/minor-unit money:** currency normalization, exact integer minor-unit parsing/formatting, arithmetic, allocation, tax and FX conversion.
- **Fixed-point finance:** scaled integer rounding, rates, multiplication/division, discounting, present-value, amortisation and quantity calculations.

**Direct package-to-platform dependencies**

- `packages/shared-identity` consumes password hashing, transaction and UTC timestamp primitives.
- `packages/shared-config` consumes transaction and UTC timestamp primitives.
- `packages/shared-outbox` consumes transaction/time and tracing primitives, and separately depends on shared-config for module-dispatch signing.
- `src/middleware/request-tracing.js` registers the concrete AsyncLocalStorage tracing implementation with the neutral bridge.
- The package dependency direction remains one-way: shared-runtime is the leaf; it does not depend on application, module, Books or auth implementation code.

**Direct business-module consumers found on the current PR branch**

| Business module | Source call sites | Shared-runtime responsibility used |
|---|---|---|
| Payroll | `apps/payroll/payroll-service.js` | `runInTransaction` |
| Loans | `apps/loans/outbox-dispatcher.js`; `valuation-and-tax-tools.js`; `corporate-debt-service.js` | UTC time and trace context; fixed-point loan valuation; transaction and fixed-point debt calculations |
| Projects | `apps/projects/service.js` | `withTransaction`, `utcNowIso` |
| Stock | `apps/stock/inventory-service.js` | `utcNowIso`, `runInTransaction`, command idempotency and `stock_inventory_outbox` |
| Leasing | `apps/leasing/accounting-engine.js`; `enterprise-service.js` | Fixed-point lease calculations; transaction and fixed-point helpers |

The direct-import search hits for Assets, Payables, Receivables, Treasury and Tax did not resolve to an actual `shared-runtime` import in the current branch files inspected. This is a statement about direct imports in the reviewed source set, not a claim that those modules can never consume the runtime indirectly through shared packages.

**Ownership and security meaning**

- A module passes its own SQLite handle into generic transaction helpers; shared-runtime does not acquire authority over the database, schema or business records.
- Fixed-point/money functions provide numerical mechanics. The module still owns the meaning, inputs, accounting policy, validation, persistence and resulting business decision.
- Tracing helpers carry diagnostic context only; they do not establish identity, delegated authority or durable audit evidence.
- Password helpers are low-level primitives, not a second identity/session service. The shared-identity package's separate session implementation remains subject to the previously recorded identity/session reconciliation and #1104 decision.

**Disposition:** Shared runtime is an implemented foundational platform dependency with a bounded, one-way package graph and direct module adoption in five satellite modules. The direct consumer map does not establish that every exported primitive is used consistently or that all callers have adequate transaction/failure tests. #1121/#1123's import-boundary work remains complete; this catalogue records the remaining semantic review rather than reopening that completed consolidation. No application code or tests were changed/executed in this source/documentation pass.

### 11.24.11 Contract registries, payload schemas and actual validation boundaries

The source review found a useful contract foundation, but several different concerns are represented by separate structures. They must be linked, not treated as interchangeable.

**What each existing registry owns**

| Component | Actual responsibility | What it does not establish |
|---|---|---|
| `src/models/shared/module-registry.js` — `CANONICAL_MODULE_REGISTRY` | Canonical first-party module identity, aliases, API/event namespaces, ownership keys and capability metadata. | Exact business payload schemas or proof that a module implements every declared capability. |
| `src/models/shared/compatibility.js` — `MODULE_MANIFESTS` | Provider/consumer compatibility metadata for module/API/database versions, plus the supported Books ledger-event version list. | Per-command or per-event field validation. |
| `src/models/shared/cross-module-contracts.js` — `CROSS_MODULE_CONTRACT_REGISTRY` | Broad module contract role, entry point, outbox/dispatcher, idempotency scope, reconciliation description and open follow-ups. `validateCrossModuleContractRegistry()` checks registry parity/required metadata against `MODULE_ROLE_CATALOG`. | Full interaction-by-interaction payload definitions or runtime enforcement of each producer/receiver contract. |

The parity check's source of module-role metadata is `MODULE_ROLE_CATALOG` in `src/models/erp/sod-conflict-matrix.js`, while `src/models/shared/module-registry.js` owns canonical module identity and `src/models/shared/domain-ownership.js` resolves identities through that registry. The role/SoD catalog and identity registry are distinct authorities. The target canonical contract registry must link them explicitly without treating role metadata as a substitute for module identity or the full interaction inventory; #1131 owns this reconciliation.

A further read-only role-definition dependency exists in `src/models/erp/governance-audit-receiver.js`: the receiver imports `getCanonicalRoleDefinition()` from `src/models/ledger/control-account-role-registry.js` to validate `CONTROL_ACCOUNT_ROLE_ASSIGNMENT` snapshots against the canonical Books control-account role ID, owner and module-instance requirements. `getCanonicalRoleDefinition()` is a pure lookup over `CANONICAL_CONTROL_ACCOUNT_ROLES`; the receiver does not query Books tables through this import. This is an intentional dependency on Books-owned accounting-role semantics, not a database access path. #1045 owns reconciliation of the canonical control-account role registry and its posting-rule evidence; #1131 must reference the canonical role definition contract rather than copy or silently redefine it.
| `ACCOUNTING_COMMAND_CONTRACTS` in `src/models/accounting/commands.js` | Books command names, descriptions, required permission, arbitrary-line policy and descriptive `requiredFields`. | A complete machine-readable JSON schema for each command; `executeCommand()` does not iterate/enforce the `requiredFields` array itself. Command-specific domain services still validate their own inputs. |
| `SUPPORTED_LEDGER_EVENT_TYPES` and Books event handlers | Event-type discovery list and event-specific accounting/business validation inside Books. | The discovery list is not itself the schema registry. The separate `src/models/shared/books-ledger-event-schema-registry.js` now contains one immutable schema artifact registration for every supported v1 pair; production selection by exact pair is enforced under #1269 AC-03.1; unregistered-pair rejection before inbox/journal side effects is verified under AC-03.2. |
| Books posting rules | Ledger-scoped accounting mapping from module/event/role/tax tuple to journal derivation. | Producer identity, payload schema or permission to publish an event. Posting rules are accounting policy, not an event schema registry. |
| `docs/openapi/v1.json` | Published HTTP API surface and request/response documentation. | Full command-specific payload validation: `AccountingCommandRequest.payload` is currently a generic object with `additionalProperties: true`; the ledger-event payload is also a generic object with some Receivables-specific rules described in prose. |

**The existing envelope validator is not a production enforcement point**

`validateEventEnvelope()` in `src/models/shared/cross-module-contracts.js` checks a generic envelope's `schemaVersion`, uppercase event type, `entry.*` source, idempotency key, positive ledger ID, effective date, object payload and forbidden caller-supplied trust fields. The current repository call-site search found the function only at its definition and in `test/contracts/events/cross-module-conformance.test.js`. No production controller, producer, dispatcher or receiver invokes it.

This is material because [`docs/specs/cross-module-contract-conformance.md`](cross-module-contract-conformance.md) says every cross-module event envelope must pass the validator. The specification currently describes a stronger runtime state than the source demonstrates. The conformance test proves the helper's isolated behaviour and the registry metadata check; it does not prove that production requests pass through this helper.

**The helper's current format is not the live Books event wire format**

- The helper accepts `schemaVersion` values `1`, `1.0` and `2`, and requires an uppercase event type.
- The Books controller accepts `eventVersion`, with the currently supported set `[1]`.
- The actual event set contains both uppercase names (for example `LEASE_NOVATED_OPENING_RECORDED`) and lower-case names (for example `lease.commenced`).
- Therefore the generic helper cannot be inserted into the Books endpoint unchanged. Its schema version, event-name grammar, source identity rules and relationship to module-specific payload schemas need an explicit contract decision.

**Validation is present, but distributed**

Books does perform meaningful domain validation: the event pipeline enforces authentication and ledger scope, trusted producer namespace/HMAC checks, idempotency, arbitrary-journal-line rejection, posting-rule/account ownership and period controls. Specific event branches additionally validate their required identifiers, integer-cent amounts, tax snapshots, settlement evidence and source-journal facts. These checks are authoritative and must remain receiver-side even when producer validation is added.

However, validation is not uniformly expressed as a reusable schema per command/event. The command contract's `requiredFields` is descriptive metadata rather than an enforced schema; the event-type list is a discovery list rather than a complete strict allowlist; and the generic OpenAPI payload definitions do not describe every command/event payload in machine-readable form. The current `package.json` declares Express as its only production dependency; no dedicated JSON-schema validator is declared as a direct dependency. This does not preclude hand-written validation, but it reinforces that no common schema engine is currently established by the package manifest.

**Conformance test boundary**

`test/contracts/events/cross-module-conformance.test.js` is wired into `npm run check:compatibility`. It checks 12-module role-registry parity, isolated generic-envelope acceptance/rejection, HMAC signing, atomic outbox persistence and a substantial Payables dispatcher lifecycle including malformed acknowledgements. That is useful evidence for those bounded properties. It does not establish that every module's actual event payload schema is registered, that the generic envelope validator runs in production, or that every production producer and receiver shares a schema.

**Ownership and remediation**

- [#129](https://github.com/chrissherlock/entry/issues/129) remains the completed foundation for broad module-role metadata and CI conformance tests; this finding does not invalidate those verified deliverables.
- [#1118](https://github.com/chrissherlock/entry/issues/1118) owns Leasing's specific event inventory, payload definitions and producer-side validation before outbox persistence.
- [#1131](https://github.com/chrissherlock/entry/issues/1131) owns the cross-cutting schema architecture, live Books wire-format reconciliation and runtime producer/receiver enforcement.
- #1109 owns the business interaction inventory and source-backed contract mapping. It does not absorb the implementation work in #1118 or #1131.

**Status:** PARTIAL — broad module-role metadata and selected domain validation/conformance tests exist; complete per-command/per-event machine-readable schemas and production use of the shared envelope validator are not established. This is a source/documentation finding, not a claim that Books currently accepts arbitrary unvalidated journals. No application code or tests were changed/executed in this catalogue pass.

### 11.24.12 Configuration, service destinations and secret-material boundaries

The configuration review distinguishes tenant/module preferences, deployment configuration, service destination policy and authentication secrets. They are not one shared configuration service.

**Per-module local configuration**

- `packages/shared-config/index.js` provides optional per-module `app_config` SQLite key/value storage for non-secret allow-listed settings, defaults, transaction-backed updates and standard `/health` plus `/api/v1/config` routes. #1132 added secret-like key/value rejection with `400 CONFIG_SECRET_FORBIDDEN` and legacy redaction on reads; per-module databases enforce module/tenant isolation.
- Current mounted callers found are Leasing, Loans, Stock and Payroll. Each supplies its own database/context, defaults and allowed-key set. This is a reusable local-settings helper, not a central configuration database or secrets vault.
- The other satellite modules retain their own configuration patterns; no uniform module-wide adoption is established.
- Leasing's `DEFAULT_LEASING_CONFIG` contains an empty `apiToken` compatibility/default field, but `apiToken` is not in its `ALLOWED_CONFIG_KEYS`; the standard config write route therefore does not persist that field. A Leasing dispatch route can accept a request-body token for that request, which is a separate transient path and must not be confused with durable credential management.

**Deployment-owned environment configuration**

- `scripts/start-entry.sh` and `scripts/load-entry-environment.sh` load the runtime environment. Inherited/service-manager values take precedence over the local environment file; non-system-wide `.env` files must be regular non-symlink files owned by the service user with private permissions, and their parent directory must not be group/other writable.
- System-wide mode requires an explicitly configured environment file and deployment-generated `ENTRY_CONFIG_*` values. The launcher reapplies deployment-owned DATA_DIR/HOST/PORT/NODE_ENV after loading the file and forces `ENTRY_ALLOW_DESTRUCTIVE_RESET=0`.
- `src/index.js` validates runtime configuration before starting the app. Trace resource limits are separately parsed and bounded by `src/models/diagnostics/trace-config.js`.
- This is host/service-manager configuration, not an ERP-tenant-editable global settings API. The project-owner-confirmed current deployment is local to one MacBook Air; no external SSO or reverse-proxy configuration is currently present.

**Trusted service destinations**

- `packages/shared-config/trusted-url.js` centralises trusted HTTP(S) destination validation for internal service calls. It rejects malformed/non-HTTP(S) URLs and embedded credentials, and requires configured origins or explicitly allowed loopback origins.
- The Books base URL comes from an injected server-side setting or `ENTRY_BOOKS_BASE_URL`. A request-body `erpBooksBaseUrl` can only be accepted if it matches an already trusted origin; the client cannot introduce an arbitrary destination.
- Treasury's Leasing destination is derived from `ENTRY_LEASING_BASE_URL` or the local request socket and is passed through trusted URL validation. These are internal Entry service destinations, not configured bank/payroll/ATO provider endpoints.
- Books outbound webhook destinations are a distinct user-configured egress boundary and remain subject to #1122 SSRF/egress controls. Do not treat internal service URL validation as a substitute for webhook destination policy.

**Secret and credential ownership**

- Production module dispatch HMAC uses distinct high-entropy `ENTRY_INTERNAL_DISPATCH_SECRET`; `ENTRY_IDENTITY_SECRET` is a separate key domain and is not a production dispatch fallback. Production startup rejects missing/weak/known/shared keys via `assertProductionSecretProvisioning()`; non-production/test process-local fallback is isolated. The alpha installer generates missing secrets once and preserves existing values without printing them. Rotation remains coordinated restart until #1104 adds key-id overlap.
- The separate `erp2` context-token signer resolves explicit secret or `ENTRY_IDENTITY_SECRET`; production rejects missing/weak/source-known deterministic fallback. Test/development fallback remains explicit and isolated. Production has no deterministic source-known trust root.
- Catalog's signed change-package/path-claim HMAC keys are persisted in protected Catalog settings; tenant service tokens and managed integration credentials have their own tenant identity/token lifecycle and hashed storage. These are separate credential domains protected by OS/DB permissions and protected backups.
- No central secrets-vault service or provider-credential broker was introduced for single-Mac alpha. The architecture decision (ADR-0042) retains governed existing mechanisms, prohibits secrets in `app_config`/deployment JSON/change packages/logs/audit, and requires a separately approved broker or #1104 credential lifecycle before real external providers store credentials.

**Status and deployment qualification:** VERIFIED under #1132 — classification/authority matrix, ADR-0042/spec, secret lifecycle/runtime rules, config API guards/redaction/isolation, production startup key-domain gate and installer generation are implemented and covered by tests.


**Repository deployment/configuration sweep**

The final repository-level provider configuration search found:
- Root `package.json` has Express as the only production dependency; no bank, payment gateway, payroll-provider, cloud-storage, OAuth/OIDC/SAML or FX-provider SDK is declared.
- A tracked `deploy/entry.env.example` is present and contains only `HOST`, `PORT` and `NODE_ENV`; it has no provider credentials or third-party endpoint settings. `deploy/entry-deployment.schema.json` and `deploy/entry-deployment.example.json` define installation/service/storage/runtime settings only and no connector/provider configuration.
- Repository search found no provider-specific environment variable families for Xero/MYOB/QuickBooks, ATO/STP/SuperStream, bank feeds, payment gateways, cloud storage or external identity providers.
- The discovered `*_BASE_URL` settings point to Entry-owned module services (Books, Leasing, etc.) and are internal module transport, not third-party provider endpoints.
- The generic webhook subscription target is the only inspected configurable arbitrary external HTTP destination; its destination/egress policy is tracked by #1122.

This closes the first repository-source/configuration pass, but does not inspect production host environment variables, reverse proxies, operator-managed secrets or third-party infrastructure outside the repository. Those deployment surfaces remain NOT INVESTIGATED.

### 11.24.13 Shared schema migration dependency boundary

The shared SQLite migration runner is consumed by both Books database setup and the diagnostic trace store, but its current source dependency points back into Books:

- `src/models/shared/migrations.js` imports `utcNowIso` directly from `packages/shared-runtime/index.js`; the shared runner no longer imports Books database internals.
- `src/models/ledger/db.js` imports `runMigrations` from `src/models/shared/migrations.js` and imports `utcNowIso` from shared-runtime for Books-owned database operations.
- `src/models/core/db.js` and `src/models/diagnostics/trace-store.js` also import `runMigrations` directly. These consumers no longer load the Books database module through the migration runner.

The previous source-level circular dependency (`src/models/ledger/db.js → src/models/shared/migrations.js → src/models/ledger/db.js`) is removed by the neutral shared-runtime import.

The intended dependency direction is that the migration runner consumes neutral platform/runtime primitives and is then consumed by database-owning components such as Books, Core and diagnostics. It must not depend on one of those consumers. `src/models/shared/migrations.js` now imports the existing `packages/shared-runtime` `utcNowIso` export directly; no new timestamp utility or migration framework is required.

**Ownership and remediation:** [#1134](https://github.com/chrissherlock/entry/issues/1134) owns replacing the Books import with the existing shared-runtime primitive, preserving migration behaviour, and adding focused dependency/regression verification. The code change and static dependency regression are implemented on `work/1134-neutral-migration-runner`; final acceptance follows CI. #1109 records the dependency and its consumers; it does not absorb the code change.

**Status:** IMPLEMENTED — awaiting focused/full CI verification. The source dependency now points only to shared-runtime; no migration policy, schema version or database ownership change is made.

### 11.24.14 Shared CSV and UI package consumer boundaries

The package inventory includes two additional shared packages that have different responsibilities and should not be mistaken for backend security services.

**Shared CSV parser**

- `packages/shared-csv/index.js` is a dependency-free strict CSV tokenizer. It handles CSV grammar, escaped/quoted fields, embedded line breaks, BOM, NUL and input-size checks, consistent-column diagnostics and physical line ranges.
- Current production consumers located are Books `src/models/ledger/reconciliation.js` and Treasury `apps/treasury/statement-csv.js`.
- The shared package returns neutral records/raw field values. Books and Treasury retain ownership of their respective headers, field normalization, amount/date semantics, evidence persistence, hashing and financial interpretation.
- ADR-0017 requires Treasury and Books to use the shared tokenizer and directs other importers to reuse it unless a documented reason justifies an exception.
- The unit suite `test/unit/shared/shared-csv.test.js` tests tokenizer mechanics; Books parser tests and Treasury schema/integration tests cover their separate domain adapters. Tests were inspected, not executed in this review.
- **Disposition:** An intentional shared library and a platform-to-module dependency. No consolidation or new remediation issue is indicated by this inventory.

**Shared UI package**

- `packages/shared-ui/` contains presentation assets and browser modules: design tokens/components, shell navigation, auth-shell presentation, module manifest, drawers, palettes, permission/SoD visualisations, diagnostics and user-management views.
- `apps/shell/index.js` imports `dual-ui-profile.js` for server-side navigation-model composition and serves the package at `/erp-shared/*`. Browser consumers include the ERP portal, Books/Catalog/onboarding/settings surfaces, the v2 shell/workbenches and satellite app navigation scripts. The `erp-shell.js` browser module also imports the separately served `/theme.js`; the shared-ui package otherwise has no cross-package imports in the inspected JavaScript files. The source search found canonical satellite navigation use in Assets, Investments, Loans, Payables, Payroll, Projects, Stock, Tax, Treasury and Leasing, plus the legacy Leases surface; no equivalent Receivables navigation import was found in this pass.
- The permission DAG explorer, SoD fixer and user-management components present governance state and invoke protected APIs. They are user-interface affordances only: hiding a control, filtering a navigation item or rendering a permission state does not authorise an operation. Backend route/service permission checks and receiver-side business authority remain authoritative.
- The package is served as static assets through the shell route. Regardless of whether a request also carries an authenticated session, downloading a UI asset does not authorise an operation; protected APIs still require their own route/service checks. The browser code is not trusted to enforce tenant, module, ledger or role boundaries.
- **Disposition:** An intentional shared presentation layer, not a shared identity/authorisation service. Existing UX ownership and accessibility work remains under the UI architecture issues; no new cross-module security remediation issue is created solely for this package inventory.

**Boundary summary:** shared-csv shares parsing mechanics while domain modules own data meaning; shared-ui shares presentation while backend services own security decisions. Neither package centralises the business or security authority of its consumers.

### 11.24.15 Background workers, timers and shutdown lifecycle

The repository contains background execution primitives, but no common scheduler or job-runner service. The observed mechanisms have different purposes and lifecycle owners.

**Payroll acknowledgement retry timer**

- `apps/payroll/app.js::ensureAcknowledgementWorker` attaches a 30-second interval per tenant slug when an authenticated Payroll request resolves a Leasing delivery base URL. The timer invokes `dispatchPayrollAcknowledgementOutbox()` against the tenant's Payroll database and is `unref()`'d so it does not keep the process alive.
- The worker is lazily reattached on the first authenticated Payroll request after process restart. It is not a central scheduler and only retries the Payroll→Leasing acknowledgement outbox.
- `router.closeAll()` closes cached Payroll databases and clears the database cache, but the inspected implementation does not clear the interval or remove the corresponding timer-map entry. This creates a tenant deletion/recreation and shutdown lifecycle defect; [#1034 AC-06](https://github.com/chrissherlock/entry/issues/1034) explicitly owns stop, cleanup, same-slug recreation and no-dispatch-after-close verification.
- No tests were executed in this catalogue review. Do not claim the worker lifecycle is verified.

**HTTP middleware maintenance timers**

- `src/middleware/rate-limit.js::createSlidingWindowRateLimiter` starts an unref'd interval to prune expired in-memory rate-limit buckets.
- `src/middleware/auth-lockout.js::createAuthLockoutMiddleware` starts an unref'd interval to prune expired in-memory authentication-failure records.
- These are process-local cache maintenance timers, not scheduled business jobs. Their state is in memory and does not survive process restart. The returned middleware functions do not expose an explicit timer-close method; the intervals are unref'd and end with process termination.

**Diagnostic trace-store worker**

- `src/models/diagnostics/trace-store.js` optionally starts a Node worker thread to batch-write trace events to the SQLite trace store. It uses a bounded queue, worker lifecycle/error handling and explicit close/terminate behaviour; the worker is unref'd while idle and ref'd while work/close is in flight.
- This is diagnostic persistence, not a business scheduler or durable audit writer. Queue/worker failure may drop diagnostic events; the authoritative audit/business records remain separately owned. Deterministic worker-failure and Catalog/single-DB deployment tests are now being added under #1139 / PR #1140; execution and CI evidence remain pending.

**Other timers and delivery timeouts**

- `packages/shared-outbox/index.js` uses per-delivery abort timeouts to bound HTTP requests; these are request lifecycle controls, not periodic dispatch scheduling.
- `src/runtime.js` uses a one-shot timeout as a graceful-shutdown deadline; browser UI timers and test-only timers are not server background services.
- The systemd migration helper performs a bounded local readiness probe; it does not schedule recurring work.

**Disposition:** No common scheduler is present or required by this source inventory alone. Keep module-owned business workers and their lifecycle contracts explicit; track the confirmed Payroll timer teardown defect in #1034 AC-06. The rate-limit/auth-lockout cleanup intervals and trace-store worker remain separate infrastructure maintenance/diagnostic mechanisms.


### 11.24.16 Platform-service-to-Books generic helper dependency boundary

The original fifteen Core/Catalog/ERP/shared-middleware consumers and the additional 34 `src/models` consumers plus five satellite migration/legacy scripts now obtain generic transaction/time primitives directly from `packages/shared-runtime/index.js`. The Books DB module imports these primitives internally for its own implementation but no longer re-exports them. The separate shared migration-runner import was corrected under #1134.

**Migrated consumers**

| Platform area | Consumers | Neutral primitives |
|---|---|---|
| Core models | `src/models/core/audit.js`, `governance.js`, `idempotency.js`, `membership-provisioning.js`, `onboarding.js`, `parties.js`, `reference-data.js`, `system-currency.js` | `utcNowIso`, `withTransaction` |
| Core controller | `src/controllers/core.js` | `withTransaction`, `formatMinorUnits(cents, 2)` |
| Catalog | `src/models/catalog/deidentify.js` | `utcNowIso` |
| ERP identity/database | `src/models/erp/identity-verification-schema.js`, `erp-db.js`, `identity-verification.js` | `withTransaction`, `utcNowIso` |
| Shared middleware | `src/middleware/logger.js`, `idempotency.js` | `utcNowIso` |

**Additional direct consumers migrated under #1193**

| Platform/domain area | Consumers | Shared-runtime primitives |
|---|---|---|
| Accounting | `src/models/accounting/commands.js`, `dimensions.js`, `ledger-events.js`, `posting-rules.js`, `posting-rule-presets.js` | `runInTransaction`, `withTransaction`, `utcNowIso` |
| Auth | `src/models/auth/auth.js`, `audit.js`, `totp-mfa.js` | `runInTransaction`, `withTransaction`, `utcNowIso` |
| Catalog / Commercial / ERP | `src/models/catalog/catalog.js`, `change-packages.js`, `src/models/commercial/lifecycle.js`, `src/models/erp/legal-entity-admin.js` | `withTransaction`, `utcNowIso` |
| Finance | `src/models/finance/budgets.js`, `fx.js`, `novated-lease.js`, `tax.js` | `runInTransaction`, `withTransaction`, `utcNowIso` |
| Integrations | `src/models/integrations/modules.js`, `identities.js`, `outbox.js` | `runInTransaction`, `utcNowIso` |
| Ledger | `src/models/ledger/reconciliation.js`, `periods.js`, `recurring.js`, `control-account-role-mutations.js`, `ledger.js`, `control-account-role-migration.js`, `governance-audit-outbox.js`, `bank-rules.js`, `reporting-extensions.js` | `runInTransaction`, `utcNowIso` |
| Operations | `src/models/operations/approvals.js`, `assets.js`, `payables.js`, `receivables.js` | `runInTransaction`, `utcNowIso` |
| Tutorials / shared infrastructure | `src/models/tutorials/tutorial.js`, `src/models/shared/migrations.js` | `utcNowIso` (migration runner corrected under #1134) |
| Satellite migration/legacy scripts | `apps/loans/migrate.js`, `apps/stock/migrate.js`, `apps/leases/migrate.js`, `apps/payroll/migrate.js`, `apps/receivables/migrate-legacy.js` | `runInTransaction`, `withTransaction`, `utcNowIso` |
| Integration tests | `test/integration/books/transaction-savepoints.test.js`, `test/integration/catalog/migrate-to-catalog-admin-eligibility.test.js`, `test/integration/core/books-admin-no-silent-promotion.test.js`, `test/integration/cross-module/master-plan-unification.test.js` | `runInTransaction`, `withTransaction`, `utcNowIso` |

The Core controller now formats integer-cent values with the neutral `formatMinorUnits(value, 2)` function. This uses exact minor-unit formatting and does not route through Books accounting helpers. The neutral transaction helper remains the same `runInTransaction` implementation, including nested SAVEPOINT handling and rollback. UTC timestamps retain `Date.prototype.toISOString()` output.

Core-specific `CoreError`, schema ownership, governance, membership, audit policy, party/reference-data rules and system-currency business behaviour remain Core-owned. The tracing bridge remains registered centrally by `src/middleware/request-tracing.js`. `src/models/ledger/db.js` retains its Books database/schema/domain exports and tracing hooks, but no longer re-exports generic transaction/time primitives.

**Separate dependency:** `src/models/erp/erp-db.js` retains its neutral `HttpError` import. Any remaining Books `LedgerError` consumer migration belongs to #1136, not #1135. The shared migration-runner cycle remains owned by #1134.

**Ownership and evidence:** [#1135](https://github.com/chrissherlock/entry/issues/1135) owns this fifteen-consumer migration and its regression invariant. `test/unit/shared/satellite-module-boundaries.test.js` now asserts that the fifteen consumers use shared-runtime and that the Core controller does not import Books accounting formatting helpers. Implementation merged in [PR #1191](https://github.com/chrissherlock/entry/pull/1191), merge commit `222bdc52673c74e993b3737b104a4f777f505df5`. Exact-head PR CI [#52723885525](https://github.com/chrissherlock/entry/actions/runs/52723885525) and post-merge main CI [#52724066163](https://github.com/chrissherlock/entry/actions/runs/52724066163) both passed 20/20 jobs.

**Status:** The original fifteen-consumer phase is IMPLEMENTED, MERGED AND CI-VERIFIED. The Books-side direct-consumer migration and generic facade-export retirement are tracked by #1193; the shared migration-runner dependency is separately completed under #1134.

### 11.24.17 Catalog Admin change-package promotion into Books

Catalog Admin has a privileged platform-to-Books operation for promoting signed configuration change packages. This is not a routine business-module integration and is not an ordinary tenant user posting path.

**Observed execution path**

1. `POST /api/v1/catalog/packages/:id/promote` is guarded by `requireCatalogAuth`; the initiating human is `req.catalogUser`, a Catalog Admin principal, not a tenant `req.user`.
2. The controller passes `req.catalogUser.username` to `catalog.applyChangePackageToStage()`. The Catalog router's audit-context middleware separately captures `actorId`, `requestId`, `authMethod`, source IP and user agent for Catalog audit events.
3. Catalog verifies the package HMAC/integrity, source/target stage rules, the DEV→TEST→PROD sign-off gate and creates a protected pre-promotion backup before applying the package to the target system.
4. `applyChangePackageToStage()` resolves the target tenant context and calls `applyConfigPackage()` against the target Books DB. The Books-side function uses a single `BEGIN IMMEDIATE` transaction to apply the allowed configuration sections and append a consolidated Books migration audit row. This is a controlled platform migration operation, not an ordinary module runtime identity writing into Books.
5. When opening balances are explicitly included and the target diff permits them, the package path removes the prior opening entry and creates the replacement through Books `postValidatedJournalEntry()`, with `allowClosedPeriod: true` and an explicit `systemOriginReason`. It does not insert journal rows through an unvalidated generic path.
6. Catalog separately records `promotion_history` and a hash-chained Catalog audit event containing the package ID, target, stage transition, backup and summary.

**Authority and provenance distinction**

- The Catalog Admin session is the human initiating principal. It is not converted into a tenant Books user or ERP principal.
- Catalog is the trusted platform component executing the privileged promotion. The Books posting function is the internal accounting mechanism; it is not the initiating principal.
- The Books migration audit row records `actor_user_id = NULL`, `actor_username`, `actor_duty = 'admin'` and `actor_role = 'catalog_admin'`, plus package/version/target/stage metadata. The Catalog audit context separately records the stable Catalog `actorId`, `requestId` and `authMethod`.
- The current Books-side migration audit details include `packageId`, target system/environment and stage transition, but do not persist the Catalog audit-event ID or Catalog request ID. The Catalog audit record has the stable Catalog actor ID and request ID. A join by package ID, target and stage may be possible, but the source does not prove that this is a unique, immutable, retry-safe cross-store join for repeated promotions.
- Package HMAC integrity and the DEV→TEST→PROD gate prove package integrity and workflow state; they do not replace Catalog Admin authentication, actor provenance or Books-side accounting validation.

**Disposition and ownership**

This is an authorised exceptional platform migration path, with Catalog Admin authentication, signed-package verification, stage governance, pre-promotion backup, transactional Books mutation and separate Catalog/Books audit records. It should remain explicitly documented as a privileged platform operation, not be treated as a general-purpose bypass for other modules.

- [#1104](https://github.com/chrissherlock/entry/issues/1104) owns the trust/authority distinction between Catalog Admin principal, Catalog execution identity and Books posting authority.
- [#1102](https://github.com/chrissherlock/entry/issues/1102) owns preservation of the initiating Catalog Admin principal through the Books migration/journal evidence, including a durable unique cross-store correlation reference.
- [#1103](https://github.com/chrissherlock/entry/issues/1103) owns the queryable audit lineage between Catalog audit, promotion history, Books migration audit and any opening-balance journal.
- #1109 records the source path and current evidence; it does not absorb those remediation responsibilities.

**Status:** IMPLEMENTED PRIVILEGED WORKFLOW; stage/signature/backup/transaction/audit behaviour has existing integration coverage, but this source review did not execute tests. Stable Catalog-principal provenance and a guaranteed unique Catalog↔Books audit join remain unverified.


### 11.24.18 Loans→Treasury daily cleared-balance query — API boundary restored

**Resolution:** [#1033 AC-08.2](https://github.com/chrissherlock/entry/issues/1033) removes the in-process Treasury service dependency. Loan now calls Treasury's published daily-balances API with a signed v2 security envelope. The request uses `loans:offset_balance:read` and includes ledger, entity and facility context. The Loan route requires `loan_audit.manage`, validates the facility offset link, rejects body-supplied balances and fails closed. Treasury validates the envelope and account ownership. The prior findings remain below as historical evidence.

**Required architecture:** This is a legitimate business dependency — Loans needs Treasury-owned cleared offset-account balances — but the communication MUST cross Treasury's published API endpoint. It is not a legitimate in-process service dependency. The fact that both routers are composed into one Node.js process does not relax the module boundary.

**Observed execution path**

1. `src/app.js` constructs Treasury and injects the `treasuryApp` router object into `createLoanApp()`.
2. `POST /api/v1/audits/interest-cycle` in `apps/loans/app.js` calls `treasuryApp.getTreasuryContextForSlug(slug)`, then invokes `tCtx.service.getDailyClearedBalanceFeed(accountId, { fromDate, toDate })` directly.
3. Treasury separately exposes `GET /api/v1/accounts/:id/daily-balances`, but Loans does not call it. No receiver API middleware, service authentication, audience validation or delegated capability is exercised by the in-process call.
4. The Treasury service method selects the account and daily balances by account ID/date only. It receives no caller book/ledger/entity scope or capability. Treasury accounts persist `book_id`; Loan facilities persist `ledger_id`; the Loan handler does not prove that the requested facility and offset account belong to the same authorised book/entity/ledger.
5. If the Treasury service path is not used, the Loan route accepts `treasuryDailyBalances` from the request body and passes those values into the calculation without proving Treasury provenance.
6. The interest-cycle route is guarded by authentication and module access, but unlike the adjacent statement route it does not explicitly require `loan_audit.manage`. It inserts the supplied facility ID into `loan_statement_audits` without resolving it against the active ledger.
7. Existing positive integration coverage is in `test/integration/cross-module/layer2-treasury-loan-lease-integration.test.js`. It proves a composed happy path only; it does not assert that Loans calls the Treasury API or test cross-scope, capability, permission, forged-input or audit-lineage failures.

**Required correction and ownership**

- [#1033](https://github.com/chrissherlock/entry/issues/1033) AC-08.2 owns the Loans route correction: remove `treasuryApp` from `createLoanApp()` and composition; call Treasury's published daily-balances endpoint; explicitly enforce `loan_audit.manage`; validate facility/account pairing; reject caller-supplied balance arrays; fail closed on unavailable or invalid Treasury responses; and persist scope/provenance evidence.
- [#1032](https://github.com/chrissherlock/entry/issues/1032) AC-05.2 owns the Treasury receiver contract: authenticate the Loans service, validate the delegated read capability and target book/entity/ledger scope, verify account ownership and date range, and disclose only the authorised balance feed.
- [#1104](https://github.com/chrissherlock/entry/issues/1104) AC-08 owns the cross-cutting rule: all module-to-module queries, commands and event ingestion cross the receiver's published API endpoint. Direct in-process service/router injection or invocation, private business implementation imports and routine cross-module database access are prohibited, including in same-process deployments.
- [#1102](https://github.com/chrissherlock/entry/issues/1102), [#1103](https://github.com/chrissherlock/entry/issues/1103) and [#1128](https://github.com/chrissherlock/entry/issues/1128) own initiating-principal continuity, cross-store audit linkage and module audit attribution respectively.

**Classification:** RESOLVED by [#1033 AC-08.2](https://github.com/chrissherlock/entry/issues/1033). The historical source findings above describe the prior transport violation. Current code uses only the published HTTP endpoint.

### 11.24.19 Neutral error contract and non-Books LedgerError consumers

Books defines `LedgerError` in `src/models/ledger/ledger.js`. A repository-wide source search found 18 non-Books consumers across Leasing, Loans, Payroll, Stock and ERP. These imports are a separate dependency from #1135's transaction/time/money helpers.

| Consumer domain | Files | Existing module-owned alternative / handler note |
|---|---|---|
| Leasing | `apps/leasing/app.js`, `service.js`, `enterprise-service.js`, `novated-opening.js`, `operational-tools.js` | Standalone app error handler currently selects HTTP status only for `instanceof LedgerError`; other error types become 500. A module-owned Leasing error contract/handler is required. |
| Loans | `apps/loans/covenant-engine.js`, `hedge-and-collateral.js`, `valuation-and-tax-tools.js`, `facility-document-vault.js`, `benchmark-and-period-batch.js`, `loan-audit-service.js` | `CorporateLoanError` already exists in another Loan service; reuse/extend module-owned errors where suitable. |
| Payroll | `apps/payroll/payroll-service.js`, `accounting-configuration.js`, `calculation-batch-service.js`, `obligation-subledger.js`, `run-lifecycle-service.js` | `PayrollEngineError` already exists; other payroll paths still import Books `LedgerError`. |
| Stock | `apps/stock/inventory-service.js` | `WarehouseError` already exists for warehouse operations; reconcile the inventory service error contract. |
| ERP platform | `src/models/erp/erp-db.js` | Uses `LedgerError` to express status/code for ERP identity/database failures; its identity-open classifier reads `error.code`, not class identity. |

**Error-handler semantics**

- `src/app.js` special-cases `LedgerError` to preserve `details` and `validationErrors`, then has a generic `status`/`code` fallback for other structured errors. The shared response contract must preserve those optional fields for all module-owned errors, not only Books errors.
- `apps/leasing/app.js` standalone error handling uses `err instanceof LedgerError` to choose status; a non-LedgerError with a valid 4xx/5xx status currently falls back to 500. This must be corrected when the Leasing consumer is migrated.
- Existing module-owned errors already expose `status`, `code` and optional `details` in several domains (Core, Projects, Investments, Payroll, Tax, Payables, Loans, Treasury, Receivables and Stock). The goal is a neutral transport/error shape, not one universal business exception or shared business validation logic.

**Ownership**

- [#1136](https://github.com/chrissherlock/entry/issues/1136) owns the 18-file inventory, neutral status/code/message/details/validationErrors contract, migration of non-Books consumers and handler/architecture regression tests.
- #1135 remains limited to generic transaction/time/money helper imports. The error-class dependency is deliberately separate.
- Books may retain `LedgerError` and its Books-specific validation semantics; non-Books modules must not import it merely to communicate HTTP status or error code.

**Status:** SOURCE DEPENDENCIES CONFIRMED; no code changed and no tests executed.



### 11.24.20 Books→subledger control-balance queries bypass module APIs

**Required architecture:** Books is not exempt from the module boundary. A Books reconciliation query that needs a module-owned balance must call that module's published reconciliation API endpoint. Calling an accessor on another module's router/service object is still an in-process cross-module interaction and is prohibited.

**Observed source path**

`src/app.js::fetchSubledgerBalances` currently has five module branches:

| Receiving module | Current caller behaviour | Published endpoint |
|---|---|---|
| Leasing | If `ENTRY_LEASING_BASE_URL` is configured, sends HTTP to the remote API. If it is absent, calls `leasingApp.getLeasingContextForSlug(slug).enterprise.getControlBalances()` in-process. | `GET /api/v1/reconciliation/control-balances` |
| Receivables | Calls `receivablesApp.getControlBalancesForSlug()` in-process. | `GET /api/v1/reconciliation/control-balances` |
| Loans | Calls `loanApp.getControlBalancesForSlug()` in-process. | `GET /api/v1/reconciliation/control-balances` |
| Treasury | Calls `treasuryApp.getControlBalancesForSlug()` in-process. | `GET /api/v1/reconciliation/control-balances` |
| Investments | Calls `investmentsApp.getControlBalancesForSlug()` in-process. | `GET /api/v1/reconciliation/control-balances` |

The five module routers are constructed in `src/app.js` and retained under `app.erpApps`; the Books-side bridge invokes the exported helper methods rather than making requests to the published endpoints. Only Leasing has an HTTP branch, and it is conditional on a separately configured base URL; the in-process fallback remains active when that variable is absent. The existence of a route on the receiving module does not make a direct service call compliant.

**Consequences**

- The receiver's API authentication, service identity/audience checks, delegated capability, request validation, scope enforcement and response contract are bypassed by the direct calls.
- Behaviour changes depending on whether `ENTRY_LEASING_BASE_URL` happens to be configured; a deployment setting must not determine whether the module boundary is honoured.
- Books' tie-out orchestration depends on private router methods (`getControlBalancesForSlug`, `getLeasingContextForSlug`) rather than stable published contracts.
- The current query contract and scope defects are already tracked in #1119; this is an additional transport violation within that same workstream, not a reason to create a duplicate issue.

**Required correction and ownership**

- [#1119](https://github.com/chrissherlock/entry/issues/1119) owns the Books-side bridge: remove all direct `app.erpApps.<module>App` calls from `fetchSubledgerBalances`; call the published endpoint for every supported module in every deployment mode; no in-process fallback; define the common endpoint/response, authentication, scope, timeout and failure contract before implementation.
- [#1104](https://github.com/chrissherlock/entry/issues/1104) AC-08 owns the cross-cutting API-only rule and security contract for the calling Books service and receiving module.
- The owning module issues retain responsibility for their own balance calculation and receiver-side scope correction; #1119 owns only the Books query orchestration and common contract.

**Classification:** CONFIRMED IMPLEMENTATION VIOLATION. This is not an acceptable local optimisation. All five branches must cross their receiver's API boundary, including on a single-process MacBook deployment. Source review only; no code changes or tests executed.


### 11.24.21 Satellite modules receive Books service and database objects in-process

**Required architecture:** Books is a business module and financial system of record. A satellite module must obtain Books-owned information and request Books-owned operations through published Books API endpoints. It must not receive the Books ledger facade, Books accounting-command service, Books tax model or Books database handle through application composition. Same-process deployment does not create an exception.

**Composition evidence**

In `src/app.js`, the shared `erpAppOpts` object supplies the following Books-owned references to satellite factories:

- `resolveEntryLedger: () => ledger` — Books ledger facade.
- `resolveSourceEntryDb: (req) => req.ctx?.db || ...` — Books database connection.
- `resolveAccountingCommands: () => accountingCommands` — Books accounting-command service.
- `resolveEntryTax: () => tax` — Books tax-code model/service proxy.

The same options also include `resolveAudit`, which resolves shared audit infrastructure. That is a platform-service dependency and is not classified here as a Books business-module call; its authority and traceability remain governed by the shared audit contract. The Books business services/database references below are different: they expose Books-owned business operations or records directly to satellites.

**Confirmed consumers**

| Satellite / compatibility path | Direct in-process Books dependency | Business use | Existing owner |
|---|---|---|---|
| Loans | `resolveSourceEntryDb` only for the one-time legacy migration | Runtime reads use published Books APIs for ledger metadata, accounts and journal entries. No runtime Books ledger facade or database handle remains. | Resolved by [#1033 AC-08.3](https://github.com/chrissherlock/entry/issues/1033) |
| Stock | Books ledger facade and Books DB handle | Calls `ledger.createJournalEntry()` for purchase/sale/count workflows; reads Books account metadata and validates accounts through `entryDb` | [#1110](https://github.com/chrissherlock/entry/issues/1110) |
| Payroll | Books ledger facade, Books DB handle and `accountingCommands` | Resolves Books ledgers; reads account metadata and journal totals; invokes `accountingCommands.executeCommand()` directly; retains a direct `ledger.createJournalEntry()` fallback | [#1035 AC-07.1](https://github.com/chrissherlock/entry/issues/1035) |
| Receivables | Resolved under #1031 | No Books ledger/tax model injection remains in runtime composition; `apps/receivables/books-metadata-client.js` calls published authenticated `POST /api/v1/module-metadata/resolve` with signed scope. | Resolved by [#1031 AC-08.1](https://github.com/chrissherlock/entry/issues/1031) |
| Legacy `apps/leases` compatibility app | Books ledger facade and Books DB handle | Resolves Books ledgers/accounts and directly queries Books journal lines for live account balances | [#159](https://github.com/chrissherlock/entry/issues/159) owns removal of this duplicate legacy app and its adapters |

**Accounting-helper import detail**

- Payroll's `apps/payroll/csv-parser.js` imports `parsePositiveCents` and `parseNonNegativeCents` from `src/models/ledger/accounting-helpers.js`. These are pure monetary parsing wrappers; they do not read Books records. The helper facade is nevertheless Books-owned, and this remains a documented accounting-helper dependency under the explicit exception recorded by #1121. Do not classify it as a module-to-module data query.
- Payroll's `apps/payroll/accounting-configuration.js` and `apps/payroll/run-lifecycle-service.js`, and Stock's `apps/stock/inventory-service.js`, also import `findActiveAccount` from that facade. `findActiveAccount(db, ledgerId, accountId, label)` directly queries the Books `accounts` table, scoped by account ID and ledger ID. This is part of the prohibited Books database access already assigned to Payroll [#1035 AC-07.1](https://github.com/chrissherlock/entry/issues/1035) and Stock [#1110](https://github.com/chrissherlock/entry/issues/1110); the published Books account-query contract must replace it. The adjacent pure parse/format helper imports must remain distinguished from this DB lookup.
- `formatCentsToDecimal` is a thin wrapper over the neutral `formatMinorUnits` money primitive. Its use does not itself require a Books database/API call; keep any future extraction or error-contract change within the approved shared-runtime/accounting-helper boundary rather than duplicating the module remediation.

**Migration distinction**

`resolveSourceEntryDb` is also used by some satellite startup migration functions to import legacy Books-owned rows into isolated module databases. That is not permission for a general Books DB handle to remain available to normal module runtime services. Any required one-time migration must be a separately authorised, bounded migration operation with explicit source/target scope, backup, idempotency, audit and exit condition. Runtime account lookups, currency/tax metadata, journal history, balances and posting must use published Books APIs.

**Required correction and ownership**

- Each module owner listed above must remove the injected Books business service/database references from normal runtime and call the published Books API endpoints for its required queries or commands.
- Where a required Books endpoint does not yet exist, define and implement the published endpoint contract; do not preserve direct service invocation as a shortcut.
- Books endpoints must authenticate the calling module/service, validate audience and delegated operation capability, enforce tenant/book/ledger/entity scope, return a versioned response and record the decision.
- [#1104](https://github.com/chrissherlock/entry/issues/1104) AC-08 owns the cross-cutting API-only trust and transport rule. [#1109](https://github.com/chrissherlock/entry/issues/1109) owns the catalogue and full interaction inventory.

**Classification:** CONFIRMED MULTIPLE IN-PROCESS BOOKS→SATELLITE DEPENDENCIES. The individual call sites are assigned to existing module/retirement issues; this section does not create duplicate implementation issues. Source review only; no code changes or tests executed.

## 11.25 External systems and third-party boundary — first source-backed inventory

**Status: PARTIAL.** The inspected backend source and canonical operational guides show that named external-system interactions are predominantly operator-mediated or file-based. No provider-specific bank, ATO, payroll-provider, payment-provider, external identity or cloud document-storage API connector was located. A generic configurable outbound webhook capability does exist, but no named provider deployment is established; its destination/egress security is separately tracked by #1122. A future specification, tax rule reference or external source field is not evidence of a deployed named connection.

| External party/system | Current Entry-facing workflow | Classification and evidence | Outstanding boundary review |
|---|---|---|---|
| Banks and financial institutions | Treasury imports one bank statement CSV per account through POST /treasury/api/v1/statements/import-csv. The import retains original file content/hash, filename, parser version, actor/time, row values and line provenance. Operators obtain the file from the institution and select the Treasury account. | FILE-BASED / OPERATOR-MEDIATED. docs/operations/treasury-bank-statement-import.md explicitly says the importer does not connect to a bank, retrieve credentials or prove the CSV was downloaded directly from a bank. It explicitly lists bank API feeds and automated credential management as not implemented. | Trace how operators obtain files, supported bank CSV variants, credential handling outside Entry (if any), and whether any bank-feed provider is an approved future integration. |
| Australian Taxation Office (ATO) | Entry.Tax creates BAS/IAS/FY workpapers, evidence assessments and accountant review packs. Payroll computes PAYG/HELP obligations. Leasing computes an ATO minimum residual estimate from a local static percentage table. | MANUAL / SPECIFICATION-ONLY. No ATO API, lodgement client, webhook or credential adapter was found in the Tax/Payroll/Leasing app source. ATO residual calculation is local arithmetic using fixed statutory percentages, not an ATO connection. | Confirm external lodgement/payment remains out of scope; identify manual accountant submission and receipt capture requirements. Do not mark a return LODGED based solely on local workflow status. |
| Payroll providers (Xero, MYOB, Employment Hero and spreadsheets) | Payroll CSV parser accepts a generic RFC-4180 employee/gross/employer-tax/withholding/super data file. The user manual describes pasting a CSV exported from Xero, MYOB, Employment Hero or a spreadsheet. | FILE-BASED / OPERATOR-MEDIATED. No provider-specific API client, OAuth connection or webhook was located. The Payroll spec describes STP Phase 2 export payloads, but no current STP generator/transport was located in source. | Confirm whether provider CSV import is a supported ongoing interface or tutorial/manual convenience; separately scope STP Phase 2 output and ATO submission if approved. |
| Superannuation funds / clearing houses | Payroll records super liabilities and settlement evidence requirements. | DEFERRED / NO CONNECTOR. The Payroll settlement contract says super clearing-house confirmation is unavailable until a separately approved connector exists; no SuperStream/clearing-house API adapter was located. | Preserve liability as unpaid until authoritative fund/clearing-house evidence is acquired and verified. |
| Payment providers / bank payment rails | Payables creates payment batches and Treasury stores payment rail/reference fields and records bank-evidenced settlement. | NOT FOUND AS LIVE EXTERNAL CONNECTOR. No Stripe, PayPal, Square, payment gateway, bank payment API, webhook or provider credential adapter was located. Internal Payables→Treasury service hand-off is not an external payment execution connector. | Trace any future ABA file generation/upload and provider return channels separately; do not infer payment execution from batch approval or hand-off. |
| Accounting/financial platforms (Xero, QuickBooks, MYOB) | Existing manual CSV import/export and historical migration documentation; TODO lists future guided CSV/JSON import wizards. | FILE-BASED / FUTURE. No live API synchronisation, OAuth app or provider-specific webhook connector located. | Keep manual import/export separate from future integration capability; define source authority, idempotency and reconciliation if an API connector is approved. |
| Brokerage, custodians and market-data providers | Investment trades are operator-entered; no broker order, custodian position, corporate-action or market-data API client was located. | MANUAL / NOT CONNECTED. No provider-specific brokerage/custodian/market-data connector or credential configuration identified. | If a broker/custodian integration is approved, define instrument identity, order/settlement authority, corporate actions, data freshness and reconciliation separately. |
| External identity providers | No federated login, user provisioning or external identity token exchange path located. | NOT FOUND IN CURRENT SOURCE SEARCH. Current identity is Entry-owned through shared identity store and internal typed-context/service credentials. | Verify deployment-level reverse proxy/SSO configuration separately; do not infer an application connector from an upstream deployment possibility. |
| Email/SMS/push notification providers | No shared notification sender or provider client located. Receivables dunning contact methods and module-local status records do not send external notifications. | NOT FOUND IN CURRENT SOURCE SEARCH. No SMTP/API, SMS gateway or push provider connector identified. | Keep module-local notification concepts distinct from a shared notification service; create one only for an approved use case and owner. |
| Document/object storage providers | Books attachments, Loan facility documents and other module evidence are stored through local SQLite/filesystem paths in inspected code. | LOCAL STORAGE ONLY IN INSPECTED PATHS. No S3, Azure Blob, Google Drive or OneDrive SDK/client was located. | Map retention, backup, access control and any operator-managed external archival separately. Catalog audit archiver is provider-neutral adapter architecture, not proof that a provider is configured. |
| FX/rate data providers | Books FX rates support manual CRUD and CSV import with a source label; Treasury supports FX settlement transaction types. | FILE-BASED / MANUAL. No RBA or commercial rate-provider API client was located. | Confirm rate source authority, effective date, verification and update cadence; keep source labels distinct from authenticated provider integration. |
| Other third parties / regulators | Entry provides a generic admin-managed external integration identity and signed outbound webhook subscription/delivery facility. No named third-party deployment/provider was identified. | GENERIC WEBHOOK CAPABILITY IMPLEMENTED; NO NAMED PROVIDER DEPLOYMENT ESTABLISHED. The generic dispatcher calls configured HTTP(S) target URLs; #1122 owns destination allowlisting, DNS/redirect and egress hardening. | Inventory configured production subscriptions and deployment targets; distinguish generic webhook transport from provider-specific integrations. Check all other scripts/configuration before closing discovery. |

### 11.24.22 Module entitlement versus action-level authorisation — source adoption map

The source review distinguishes three separate controls:

1. **Authentication:** establish the authenticated human/service principal and trusted initiating-principal context.
2. **Module entitlement:** determine whether the module is enabled and the principal has a grant to access it.
3. **Action authority:** determine whether that principal may perform this specific operation, with the required capability, domain role, delegation, resource scope and business-state constraints.

A successful module-entitlement check is not proof of permission to perform every operation in that module. A service-level maker/checker or state-transition rule is not proof that the actor holds the role required to initiate that operation.

**Accepted architecture decision — module-owned authorization enforcement (2026-12-29)**

- Each business module MUST own its final server-side authorization decision and enforcement boundary for every operation exposed by its API. The receiving module decides whether the authenticated caller/initiating principal may perform the requested operation against the target resource.
- Each module-owned boundary independently evaluates the canonical action capability and effective `G_dep` prerequisites, identity-aware `G_sod` constraints, caller/producer/delegation context, tenant/book/entity/ledger/resource scope, module-specific roles, workflow state and business invariants. It fails closed before side effects.
- There is no shared cross-module `authorizeCapability()` / `requireCapability()` or `requirePermission()` decision point that grants or denies domain actions on behalf of all modules. The historical #133 capability guard and shared permission middleware are migration paths, not the target architecture.
- Shared authentication and trusted identity-context validation, canonical Permission DAG vocabulary/graph semantics, policy governance/version metadata and distribution, audit/provenance/correlation primitives, denial schemas, fixtures and cross-module conformance tests MAY be reused. They cannot issue a final allow/deny decision that a module treats as a substitute for its own decision.
- `requireAppAccess()` remains a coarse shared module-entitlement/mutation gate. It is not an action-level authorization decision and must never be cited as proof that a sensitive operation is authorized.
- Common contracts prevent twelve divergent permission languages; module-owned implementations and tests prevent one central guard becoming a universal authorization authority. A decision or grant for one module must never authorize another module's operation.

**Shared middleware behaviour**

- `src/app.js::requireAppAccess()` is applied to the canonical satellite API routers through app composition.
- It checks authenticated principal presence, module enablement and the user's module grant.
- On mutations, it blocks viewer/auditor write access; it requires approver/owner operational roles for paths matching the generic approval-route pattern; it blocks the Payables `ap_clerk` domain role from payment-batch approval; and it blocks the Treasury `bank_reconciler` domain role from initiating a Treasury payment.
- `src/app.js::requirePermission(permission)` is a separate shared action-level middleware backed by `actorHasPermission()`. It is evidence of current implementation, not the target module-owned decision boundary.

**Observed route-level adoption**

| Module | Source-backed route controls | Inventory disposition |
|---|---|---|
| Books | Core controller routes use shared `requirePermission()` for named Books permissions. | Explicit action checks exist, but the final decision path is shared; migrate to a Books-owned boundary and complete route coverage. |
| Leasing | `apps/leasing/app.js` mounts the API behind authentication and `requireAppAccess()`. The manual `POST /api/v1/outbox/dispatch` route additionally uses Leasing-specific `LEASE_ACCOUNTANT` / `LEASING_ADMIN` role checks for `OUTBOX_DISPATCH`; no general per-route `requirePermission()`, `requireDomainRole()` or `requireCapability()` adoption was found in the inspected app. | The dispatch role check is explicit, but the route set still needs a complete module-owned action map and migration from shared/coarse gates. |
| Loans | `apps/loans/app.js` uses shared `requirePermission()` for facility and statement operations and a dedicated outbox privilege check. The interest-cycle route remains a known exception. | PARTIAL; #1033 AC-08.2 owns the specific interest-cycle correction; migrate final decisions to a Loans-owned boundary. |
| Stock | `apps/stock/app.js` uses shared `requirePermission()` for item and movement operations. The shared `POST /api/v1/outbox/dispatch` route now dispatches both consumables and core perpetual-inventory outboxes; it still has generic module access without operation-specific dispatch authority and accepts module GUID from request header/body. | PARTIAL; #1106 owns Stock dispatch authority and trusted producer identity; #1110 owns the core inventory API/outbox posting boundary and recovery. |
| Payroll | `apps/payroll/app.js` uses shared `requirePermission('payroll.manage')` for run, calculation and dispatch operations, with a separate accounting-configuration guard. Payroll's detached Leasing acknowledgement worker is system-initiated, not a human route action. | Explicit shared permission checks exist for selected routes, but they are not module-owned final decisions; map system-worker authority separately. |
| Payables | `apps/payables/app.js` applies authentication and `requireAppAccess()` to the API; no per-route named permission/domain-role/capability guard was found in the inspected app. | Generic module/mutation guard only at the inspected route boundary; payment and approval authority needs explicit module-owned decisions. |
| Receivables | `apps/receivables/app.js` combines `requireAppAccess()` with `requireDomainRole()` and `requireCapability()` on selected credit, approval, collections and cash operations. Some read and outbox routes do not carry a route-specific domain guard. | PARTIAL; migrate the final decision to a Receivables-owned boundary and reconcile every route. |
| Tax | `apps/tax/app.js` applies authentication and `requireAppAccess()`; no per-route named permission/domain-role/capability guard was found. | Generic module/mutation guard only at the inspected route boundary; assessment and period-decision authority needs explicit module-owned decisions. |
| Treasury | `apps/treasury/app.js` applies authentication and `requireAppAccess()`; no per-route named permission/domain-role/capability guard was found. | Generic module/mutation guard only at the inspected route boundary; payment approval, release, reconciliation and recovery authority need explicit module-owned decisions. |
| Assets | `apps/assets/app.js` applies authentication and `requireAppAccess()`; no per-route named permission/domain-role/capability guard was found. | Generic module/mutation guard only at the inspected route boundary; acquisition, depreciation and disposal authority needs explicit module-owned decisions. |
| Projects | `apps/projects/app.js` applies authentication and `requireAppAccess()`; no per-route named permission/domain-role/capability guard was found. | Generic module/mutation guard only at the inspected route boundary; CapEx approval and WIP/billing authority needs explicit module-owned decisions. |
| Investments | `apps/investments/app.js` applies authentication and `requireAppAccess()`; no per-route named permission/domain-role/capability guard was found. | Generic module/mutation guard only at the inspected route boundary; trade and future corporate-action authority needs explicit module-owned decisions. |

The absence of a route-level middleware call is not by itself proof that every operation is unauthorised: the generic module gate still applies, and services may enforce business-state or segregation-of-duties rules. Those controls must not be confused with a module-owned decision that proves the actor has authority for the specific action and scope.

**Service-level control distinctions observed**

- Payables service enforces ledger scope, valid batch state and maker/checker separation for payment-batch approval. It receives an approver identity string; the inspected approval service does not itself resolve that identity to an authorised Payables role.
- Treasury service enforces payment state, bank-evidence requirements and maker/checker separation for approval/release. The inspected service methods receive actor identity values; they do not themselves resolve those actors to Treasury permissions/roles.
- Tax service enforces assessor/approver separation for employee-vehicle assessments. The inspected service path does not establish that the approver holds an authorised Tax role.
- Projects service requires an attestation identity for the CapEx gate, but the inspected service method does not validate that identity's Projects role.
- The inspected Assets and Investments service files contain no actor-role authorisation checks. This is a source finding to be verified against their complete route and service contracts, not a claim that their accounting/business validations are absent.

**Existing test evidence — inspected, not executed**

- `test/integration/cross-module/satellite-roles-and-core-rbac.test.js` exercises the shared middleware's viewer write denial, AP Clerk payment-batch approval denial and Bank Reconciler payment-initiation denial.
- `test/integration/catalog/wave1-auth-hardening.test.js` exercises a viewer's denied Stock/Leasing configuration write.
- These tests prove the specific generic module-role rules above. They do not prove that every sensitive module action has a module-owned authorization decision or that one module's allow decision cannot authorize another module's operation.

**Ownership**

- #1104 AC-05 owns the common security contract and module-owned enforcement architecture.
- #1137 owns complete API-route inventory, explicit authority mapping, drift detection and cross-module allow/deny assurance.
- #1138 owns transitional containment of the historical shared capability-guard SoD defect and its retirement coordination; it is not a prerequisite for new module-owned boundaries.
- Existing module lifecycle issues own module-specific implementation and negative tests: #1030 Payables, #1031 Receivables, #1032 Treasury, #1033 Loans, #1034 Leasing, #1035 Payroll, #1036 Stock, #1037 Tax, #1038 Assets, #1039 Projects and #1040 Investments.
- Outbox dispatch remains separately owned by #1106–#1108. #1109 records the route/service adoption map and dependency ownership; it does not implement module authorization changes.

**Disposition:** PARTIAL. The shared module gate and selected shared action/domain-role controls are source-backed, but module-owned action-authorisation adoption is not complete or uniformly evidenced across the 12 modules. Each owning module issue must reconcile its complete route set, implement its own final decision boundary, document explicit business-authority decisions where a named permission is not appropriate, and add positive/negative tests for sensitive actions. No tests were executed in this source/documentation pass.
### 11.25.1 External transport distinction and outbound HTTP consumer map

The targeted source scan distinguishes same-origin browser traffic, first-party Entry service calls, generic third-party webhook egress and sample/test clients. They are not interchangeable.

**Same-origin browser traffic**

- Browser `fetch()` calls from Books, Catalog, onboarding/settings, the ERP shell, workbenches and satellite app pages call Entry-owned same-origin routes. They are not third-party connectors.
- Shared UI components such as `erp-shell.js`, `permission-dag-explorer.js`, `sod-fixer-wizard.js`, `v2-users-manager.js` and diagnostics views call protected Entry APIs. UI visibility is not authority; each API route/service remains responsible for authentication, permission, tenant and resource scope.

**First-party module and platform delivery**

- The shared Books outbox dispatcher in `packages/shared-outbox/index.js` is used by module-owned dispatchers (including Leasing, Loans, Assets, Projects, Investments, Payables and Receivables) to POST events to the Entry Books ledger-event receiver. It uses injected `fetchImpl`, configured/trusted Books destination, module authentication headers, idempotency and request/trace context. The outbox engine is shared; persistence and business payload ownership remain with the producer module.
- Payroll and Treasury have separate signed operational acknowledgement dispatchers to Leasing: `apps/payroll/acknowledgement-dispatcher.js` and `apps/treasury/remittance-outbox-dispatcher.js`. These are Entry-internal module calls, not external payroll-provider or bank APIs.
- Books' remote Leasing reconciliation branch in `src/app.js::fetchSubledgerBalances` uses `ENTRY_LEASING_BASE_URL` only after `assertTrustedServiceUrl()`. It sends `X-Request-Id` and forwards the incoming `Authorization` and `Cookie` headers to the configured Leasing service. If no remote base URL is configured, the code uses the in-process Leasing service instead. This is an internal service-to-service query, not an external provider connection. The forwarded caller context, receiver-side authority and scope checks remain part of #1104; the Books reconciliation response-scope and request-field defects remain in #1119.
- `scripts/systemd-migration.mjs` uses `fetch()` for a local loopback readiness check during migration/operations. It is not a third-party connection.

**Generic external egress**

- `src/models/integrations/outbox.js` dispatches administrator-configured signed webhook subscriptions to persisted HTTP(S) target URLs. This is the only generic arbitrary external HTTP destination located in the production server path. It is not a named provider connector; destination allowlisting, DNS/IP, redirect and egress enforcement are owned by [#1122](https://github.com/chrissherlock/entry/issues/1122).
- `examples/sample-pos-module.mjs` is an example external application client calling Entry's inbound accounting-command API. It demonstrates how an outside application can call Entry; it is not an Entry-initiated provider connector.

**Search disposition**

The targeted repository search covered `fetch()`, injected `fetchImpl`, `http.request`, `https.request`, WebSocket, Axios, Got and Undici patterns. No other provider-specific server client or transport library was located. Browser same-origin calls, tests and sample clients were excluded from the list of Entry-initiated external integrations.

**Status:** First-party Entry transport paths and generic webhook egress are identified. No named bank, ATO, payroll, payment, accounting SaaS, brokerage, storage, FX or external identity provider API connector was located. No current live provider/webhook destination is configured in the local alpha deployment. Host-level deployment configuration remains a pre-deployment verification boundary.

### 11.25.2 External-system status rules

- **LIVE API/CONNECTOR** requires a current backend client/transport, endpoint/configuration, authentication and receiver/response handling.
- **FILE-BASED / OPERATOR-MEDIATED** means Entry accepts or emits a file, but an operator obtains/sends it outside Entry.
- **MANUAL / SPECIFICATION-ONLY** means the workflow is described or locally calculated, but no external transport is implemented.
- **DEFERRED / NO CONNECTOR** means the product explicitly keeps settlement/action unavailable until an approved connector is built.
- **NOT FOUND IN CURRENT SOURCE SEARCH** is not a proof of global absence; deployment configuration and all scripts/connectors still need final scan.



### 11.25.3 Generic external integration platform — implemented capability, no named provider deployment established

Entry exposes a generic external integration boundary:
- Admin-managed integration identities at GET/POST /api/v1/integrations with distinct int:<slug> principals, capability tiers, explicit permissions, ledger restrictions, credential rotation/revocation/reactivation and audit reason requirements.
- External applications can call the public API, including canonical accounting commands, with bearer credentials, idempotency keys, request correlation and X-External-Actor attribution metadata.
- The sample external POS module and test/integration/cross-module/module-architecture.test.js exercise a real HTTP integration workflow, scoped identity creation, journal posting and external-reference trace.
- The transactional outbox can create HMAC-signed webhook subscriptions, rotate subscription secrets, retry failed deliveries, dead-letter exhausted deliveries and support operator replay.
- Integration observability provides trace, external-reference reconciliation and queue metrics.

This establishes an implemented generic integration platform. It does **not** establish that a bank, ATO, payroll provider, payment gateway or accounting SaaS is configured or connected in the current deployment. No provider-specific client/SDK or configured named provider was located.

**Security finding:** webhook subscription target validation currently checks only an HTTP(S) prefix; the dispatcher calls fetch on the persisted URL without an explicit destination allowlist/DNS/redirect policy in the inspected path. The signed payload includes ledger and business-event data. [#1122](https://github.com/chrissherlock/entry/issues/1122) owns the bounded outbound destination/egress hardening, blocked on #1104 architecture approval. Subscription create/rotate audit attribution is tracked under #1103.

**Existing test boundary:** `test/integration/books/outbox-webhooks.test.js` verifies transactional outbox coupling, HMAC signing, transient retry/dead-letter, secret rotation and operator replay using an injected fake fetch. It does not exercise prohibited IPv4/IPv6 ranges, DNS rebinding, redirect-to-private-address, protocol downgrade or actual network-egress policy. The current production dispatcher calls `fetchImpl(row.targetUrl, ...)` without setting a restrictive redirect mode or revalidating the destination at dispatch time. Do not treat the existing webhook test as egress-security verification.


### 11.25.4 Inbound external-application contract — managed identity to Books command

The generic external-application boundary is a real inbound API workflow, distinct from both first-party module events and Books' outbound webhooks.

**Identity lifecycle and authentication**

- An authorised human administrator manages integration identities through `/api/v1/integrations` using the `tokens.manage` permission. Create, rotate, revoke and reactivate operations require an explicit reason; integration principals and service tokens cannot create or escalate integration credentials.
- Each integration has a stable `int:<slug>` principal identity, a capability tier, explicit permissions, optional allowed-ledger IDs and expiring bearer credentials (90 days by default). Rotation can revoke the prior credential; revocation disables the integration and revokes its active credentials; reactivation requires explicit operator confirmation and issues a new credential.
- Authentication resolves the bearer token to its tenant-local integration record and rejects missing, disabled, revoked or expired credentials. A credential linked to an integration cannot silently degrade to a generic service-token principal if its integration record is missing.
- The receiving app verifies the integration principal binding in the tenant identity context. Ledger selection is then checked against the principal's accessible ledger set; possession of a valid token does not grant access to every ledger.

**Business-operation boundary**

- External applications submit supported business intent through `POST /api/v1/accounting/commands`, not by writing Entry databases or publishing first-party trusted module events.
- The command receiver requires an authenticated actor. The command service checks the specific permission required by the selected command, resolves the authorised ledger, validates command type and payload, rejects arbitrary debit/credit lines for business commands, and delegates the operation to the owning Books/Receivables/Payables service.
- The central API's `Idempotency-Key` middleware stores/replays request outcomes in an actor/method/path scope. Separately, the accounting-command service protects business-level duplicate submissions by ledger + caller-supplied `sourceSystem` + `externalReference`, rejecting a repeated reference with a different or unverifiable request. These are distinct idempotency layers.
- On successful command execution, the Books transaction records the command result, committed outbox event (where the command has a mapped event), and audit attribution. The response exposes command, resource, journal and event identifiers where available.
- `sourceSystem` and `externalReference` are correlation values supplied in the business request; they do not authenticate the caller. The bearer credential establishes the integration principal. `X-External-Actor` is explicitly treated as caller-supplied attribution metadata only, not a verified human identity or delegated-authority proof.
- External integrations cannot impersonate a first-party module by setting `sourceSystem`, `X-Module-Guid` or a module-looking name. The trusted Books ledger-event route remains a separate first-party producer boundary; external integrations submit authorised business commands and the owning module/Books workflow creates the committed event.

**Outbound and reconciliation counterpart**

- Books' webhook subscriptions are the separate outbound path. They deliver committed events to administrator-configured external URLs with HMAC signatures, retries, dead-lettering and replay; they do not turn the external application into a trusted first-party module.
- Integration observability can trace commands/events by ledger, correlation ID, source system, external reference or journal entry, and reconcile a supplied set of external references against recorded commands.
- The generic HTTP capability is demonstrated by `examples/sample-pos-module.mjs` and `test/integration/cross-module/module-architecture.test.js`; the managed identity lifecycle and scope are exercised by `test/integration/books/integration-identities-http.test.js`. These tests were inspected, not executed in this catalogue pass.

**Unwired extension primitives**

`src/models/integrations/extensibility.js` contains namespaced external metadata, service-principal and extension-capability helpers, with unit tests. Repository call-site search found no production composition using these helpers; they must remain classified as utility/test primitives, not as an active external identity federation or extension-capability runtime.

**Deployment qualification:** the project owner confirms that the current alpha runs only on their MacBook Air and has no live external provider or webhook destination configured. This section records a supported generic product capability and tested sample flow, not a claim that a third-party application is currently connected. Provider-specific bank, ATO, payroll, payment, accounting-platform, brokerage, storage, FX and external identity connectors remain absent or operator-mediated as classified in the external-system register.

No application code or tests were changed/executed in this source/documentation pass.



## Residual pair reconciliation — 2026-12-29

This review closes the remaining uninvestigated pair classifications. It does **not** promote any pair to fully VERIFIED; the separate verification standard still requires contract, deployment, lifecycle, failure/recovery and test evidence.

### Books ↔ Tax — DECLARED ONLY / PARTIAL

- The Tax module specification describes a target model in which Tax reads authoritative Books trial-balance/GST balances. This is a declared business dependency, not evidence of a live Books↔Tax adapter.
- The mounted Tax app (`apps/tax/app.js`) constructs `createTaxService(taxDb)` without a Books client/service. Its current `getPeriodWorkpaper()` in `apps/tax/service.js` reads Tax-local `loan_interest_tax_summaries` and employee-vehicle GST/FBT assessment/decision records; it does not assemble a Books trial-balance or GST snapshot.
- Books owns tax-code configuration, tax provenance and its own GST/BAS reporting capabilities. A Books tax-code lookup used by Receivables (`POST /api/v1/module-metadata/resolve`) is a Books capability and must not be misclassified as an Entry.Tax module interaction.
- No Tax-originated Books event/command or Books-originated Tax query adapter was established in this source review. Keep the pair DECLARED ONLY / PARTIAL and reconcile the target workpaper and settlement boundaries under #1037 AC-03/AC-07 and #1045. Do not describe the target Books feed as implemented.

### Leases ↔ Loans — CONFIRMED NO INTERACTION

- `src/app.js` constructs the Loan app with a Treasury service dependency (`createLoanApp({ ...erpAppOpts, treasuryApp })`); it does not inject Leasing into Loans. The canonical Leasing router is constructed separately from the shared app options.
- `apps/leasing/app.js` and `apps/leasing/service.js` import Leasing-owned and shared infrastructure/Books primitives, not a Loan client, service, route or event contract. The Loan module's direct offset-balance dependency is Treasury, not Leasing.
- `test/integration/cross-module/layer2-treasury-loan-lease-integration.test.js` exercises Treasury→Loan daily cleared offset balances, Loan→Books interest posting and independent control-balance queries for Treasury, Loan and Lease. The Lease endpoint's presence in the same test does not create a Lease↔Loan interaction.
- Lease liabilities and loan balances may both appear in Books reporting, but shared Books accounting/reporting is not a direct module contract.

### Leases ↔ Stock — CONFIRMED NO INTERACTION

- The canonical Leasing app/service exposes no Stock client, route, event, query or dispatcher. Main app composition constructs Stock and Leasing independently.
- Stock's current module specification identifies its live Books integration and target Payables, Projects and Receivables workflows; it does not define a Leasing adapter. Leasing's equipment/vehicle assets and Stock's inventory/warehouse movements have distinct domain ownership.
- No shared SKU, warehouse, inventory-movement or lease-asset identity contract is established. A leased vehicle/equipment asset is not thereby a Stock inventory item.

### Leases ↔ Receivables — CONFIRMED NO INTERACTION

- No Leasing→Receivables invoice creation, AR customer/debtor query, receipt application, event producer/receiver or service injection is present in the inspected supported module composition.
- Treasury's signed provider-remittance acknowledgement/reversal into Leasing records evidence of an external provider payment. It is not a customer receipt, AR invoice settlement or Receivables event.
- The absence of an automated customer billing contract is not a claim that no commercial lessor invoice or customer payment can exist outside Entry; such manual/external processes are not a direct module interface.

### Leases ↔ Projects — CONFIRMED NO INTERACTION

- Main app composition constructs Projects and Leasing independently; neither app receives the other's service. The canonical Projects specification defines project/WBS/CIP and billable-WIP workflows and identifies Assets, Stock, Payables and Receivables as target boundaries, not Leasing.
- No project/WBS identifier is exchanged with Leasing, and no lease acquisition, lease-cost allocation or project-funded lease contract adapter is established in current supported source.
- Project CIP commissioning to Assets (#1114) is a separate relationship and must not be broadened into a Leasing interaction.

### Leases ↔ Investments — CONFIRMED NO INTERACTION

- Leasing and Investments are separately constructed and own different operational records. No instrument/holding identifier, lease-backed security contract, event, query, route or service injection links them in current supported source.
- Investment trades/tax lots and lease contracts/ROU schedules each publish their own financial consequences to Books. Their common accounting receiver is not a direct module interface.

### Projects ↔ Investments — CONFIRMED NO INTERACTION

- The canonical module specifications define separate project/WBS/CIP/billable-WIP and securities/trades/tax-lot domains. Main app composition constructs the modules independently; neither service is injected into the other.
- `test/integration/cross-module/layer4-projects-investments-assets-integration.test.js` runs separate Projects→Books, Assets→Books and Investments→Books workflows. The fact that these modules are exercised in one scenario does not prove a Projects↔Investments contract.
- Project CIP commissioning is owned by Projects↔Assets (#1114), not Investments. Shared Books posting remains a separate relationship.

### Pairwise classification result

All 66 unique business-module pairs (132 directed relationship questions) now have a first-pass source/specification classification. The six previously uninvestigated direct-pair checks are classified CONFIRMED NO INTERACTION in current supported source; Books↔Tax remains DECLARED ONLY / PARTIAL. Current pairwise totals: **66/66 classified; 0/66 NOT INVESTIGATED; 29/66 CONFIRMED NO INTERACTION; 21/66 PARTIAL/TEST-ONLY/mixed; 16/66 DECLARED/REFERENCE/FUTURE/INDIRECT; 0/66 fully VERIFIED.** These are classification counts only. Shared platform-service and external-system inventories remain first-pass/incomplete, and the deeper evidence standard remains outstanding. No tests were executed for this source/documentation review.


## Shared identity, authorisation and tenant-context reconciliation — 2026-12-29

This source pass maps the current Entry-owned identity and access-control platform. It is an interaction/dependency inventory, not a security acceptance or approval of a future consolidated design; #1104 owns normative security semantics, #1102 owns initiating-principal provenance, and #1103 owns the shared audit/provenance mechanism.

### Shared identity and typed-principal context

- `packages/shared-identity/index.js` defines the shared identity database schema (`shared_users`, `shared_sessions`), a shared identity service, typed-principal context creation, and signed `erp2` context tokens. The shared database is opened by `src/app.js` at `<dataDir>/identity.db` and the service is constructed once for the application.
- The live main-app path binds a trusted tenant identity from the authenticated request. In Catalog mode, `bindCatalogTenantIdentity` treats `systems.erp_guid` as canonical and checks the per-tenant ERP metadata mirror. In single-database mode, `bindLocalDatabaseTenantIdentity` resolves the local `erp_metadata` identity. Both attach a process-trusted typed context for a human or integration principal.
- Main app composition uses `sharedIdentity.issueContextToken` for `GET/POST /api/v1/identity/context` and passes `verifyContextToken` to the mounted module applications. The module options also carry `resolveTenantErpGuid` and the common authentication/permission middleware. This establishes a shared context-token dependency across the module layer.
- **Important implementation distinction:** the existing interactive login/session path still reads and writes the `entry_session` cookie and resolves sessions through the tenant/Catalog auth stores. The shared identity package separately defines `erp_shared_session`, `authenticate`, `resolveSession` and `switchContext`, but the inspected `src/app.js` composition does not call those session APIs or use that cookie. Do not describe the shared identity DB as the active universal login/session authority without further evidence. This overlap/convergence question belongs to #1104.
- The `erp2` token has a signed typed identity, `jti`, `iat` and `exp`; its default lifetime is one hour. Audience is optional at issuance, and the inspected `verifyContextToken` validates signature, typed identity and expiry but does not consult a token-revocation store. The separate `verifyAccountingScopeToken` applies expected-tenant, optional expected-audience, and server-verified accounting-scope checks when a receiver explicitly uses that verifier. These are source findings for #1104 review, not a claim that every module currently enforces every check.

### Authorisation and policy services

- `src/models/auth/permission-graph.js` is a pure shared policy model. It defines the `CAPABILITY_REGISTRY`, prerequisite graph `G_dep`, SoD graph `G_sod`, action implications, data-scope metadata and cross-resource lookup declarations.
- `src/models/auth/capability-guard.js` provides server-side capability authorization, trusted producer identity derivation and fail-closed object-level tenant/book/ledger scope checks. Main app composition also injects common `requireAuth`, `requirePermission` and `requireAppAccess` adapters into module applications.
- The permission graph's `RESOURCES` declarations include cross-resource lookup requirements (for example, Payables bill→Projects project and Payables batch→Treasury account; Receivables receipt→Treasury account; Payroll run→Treasury account; Projects entry→Stock item; Investments trade→Treasury account). These are authorization/reference-lookup dependencies. They do **not**, by themselves, prove that one module reads another module's business records, invokes its service, or exchanges an event. Keep them separate from the 66-pair business-interaction matrix.
- The inventory does not yet establish that every module route uses the same capability guard or that delegation grants are uniformly enforced at each receiver. #1104 owns the receiver-side policy and delegation design/adoption; do not mark this service fully verified from registry presence alone.

### Tenant, entity and ledger context

- Catalog-mode identity is sourced from the Catalog system record and checked against the tenant ERP metadata mirror. Single-database mode resolves a local immutable ERP identity from the Books database. The two are distinct authority paths, not interchangeable lookups.
- Main app composition supplies tenant resolution and ledger resolution to modules and issues context tokens containing descriptive active entity/ledger values, with authoritative accounting scope included only when the server can resolve the Books ledger owner. The receiver must independently bind token tenant and accounting scope to its own canonical tenant/ledger context.
- Exact propagation, audience requirements, scope enforcement, and failure/recovery behaviour still require per-module receiver mapping and tests. This catalogue therefore records the shared dependency as PARTIAL, not VERIFIED.

### Source evidence and follow-up

Primary source paths reviewed: `src/app.js`; `packages/shared-identity/index.js`; `src/models/auth/auth.js`; `src/models/auth/local-erp-identity.js`; `src/models/auth/permission-graph.js`; `src/models/auth/capability-guard.js`; `src/models/erp/sod-conflict-matrix.js`; `src/middleware/request-tracing.js`; and `packages/shared-config/index.js`. Existing integration test evidence includes `test/integration/core/core-route-authorization.test.js`, which exercises typed principal/tenant-bound authorization for the Core API; it is not proof of uniform enforcement across all 12 business modules. No tests were executed in this source/documentation pass.


### Actual module-entrypoint consumption of centrally injected platform adapters

The main app constructs the canonical satellite apps with a common erpAppOpts object. That establishes adapter availability, not uniform use. A separate source pass inspected each mounted satellite app's API guard and direct references to the injected adapters.

**Uniform API entry guard**

All 11 canonical non-Books module routers (Leasing, Loans, Stock, Payroll, Treasury, Receivables, Payables, Tax, Assets, Projects and Investments) install an API-wide /api/v1 guard combining central authentication and module access. The legacy /leases compatibility router does the same. The canonical Leasing app names these authGuard/checkAppAccess; the other app entrypoints use requireAuth/authMw and requireAppAccess/appAccessMw. The central requireAppAccess middleware also checks that the module is enabled and the user has module access, and applies generic viewer/write and selected approval/domain-role restrictions.

This common API gate does not prove that every business action is protected by the correct operation-specific capability, delegation grant or data access tier. The module's local route/service checks and receiver-side enforcement remain distinct evidence requirements under #1104.

**Adapter consumption matrix**

| App entrypoint | Directly observed injected/shared adapter use | Boundary / evidence status |
|---|---|---|
| Canonical Leasing | verifyContextToken and resolveTenantErpGuid; shared-identity trusted-context helpers; shared-config URL/dispatch helpers. | Explicit receiver-side typed-context and tenant binding path. No direct resolveAudit call was found in this app entrypoint; Leasing's approval/inbox evidence remains domain-owned. |
| Loans | requirePermission, resolveAudit, resolveEntryLedger; shared-config helpers. Main app also injects Treasury app as a service dependency. | Uses selected operation guards and audit calls; Treasury dependency is a direct in-process module relationship. |
| Stock | requirePermission, resolveAudit, resolveEntryLedger; shared-outbox and shared-config. | Uses selected operation guards/audit calls; shared outbox handles consumables, while core inventory has a distinct Books path. |
| Payroll | requirePermission, resolveAudit, resolveEntryLedger, resolveAccountingCommands; shared-config. | Uses selected operation guards/audit calls and a Books accounting-command path; Leasing acknowledgement delivery is a separate dispatcher contract. |
| Treasury | Central auth/module-access guard; shared-outbox and shared-config. | No direct resolveAudit or requirePermission reference was found in this app entrypoint; statement/reconciliation/payment evidence is module-owned and requires separate call-site review. |
| Receivables | Central auth/module-access guard; published Books metadata client; request tracing. | Books tax/ledger metadata lookup uses signed Books API under #1031 AC-08.1, not model injection or Entry.Tax. No direct resolveAudit call was found in this app entrypoint. |
| Payables | Central auth/module-access guard; shared-outbox and shared-config. | No direct resolveAudit or requirePermission reference was found in this app entrypoint; payment-batch actor/event records are module-owned. |
| Tax | Central auth/module-access guard. | No direct shared outbox, shared config, resolveAudit, resolveEntryTax or requirePermission reference was found in this app entrypoint; Tax-local decisions/workpapers remain its own evidence. |
| Assets | Central auth/module-access guard; shared-outbox and shared-config. | No direct resolveAudit or requirePermission reference was found in this app entrypoint; asset lifecycle and outbox evidence are module-owned. |
| Projects | Central auth/module-access guard; shared-outbox and shared-config. | No direct resolveAudit or requirePermission reference was found in this app entrypoint; project/WIP evidence is module-owned. |
| Investments | Central auth/module-access guard; shared-config. | No direct resolveAudit or requirePermission reference was found in this app entrypoint; the Investments service owns its event/outbox and tax-lot evidence. |
| Legacy Leases compatibility app | requirePermission, resolveAudit, resolveEntryLedger; shared-config. | This remains an additional mounted legacy API surface, not a thirteenth canonical business module. Its security/audit adoption must not be mistaken for canonical Leasing adoption. |

The direct-reference matrix is intentionally limited to app entrypoints. Absence of a direct adapter name in an app file is not proof that no module service, middleware or domain-specific guard supplies equivalent behaviour. Conversely, an injected adapter or global module-access guard is not evidence that every route uses the required capability, audit record or scope check.

**Cross-cutting implications**

- Central authentication and module access middleware are consistently mounted across the API routers, but action-level authorisation remains mixed in the inspected entrypoints. #1104 must define and verify the receiver's operation-specific permission/delegation checks rather than infer them from module access.
- The shared audit adapter is only directly consumed in selected app entrypoints (Loans, Stock, Payroll and legacy Leases); canonical Leasing and the other module entrypoints do not show equivalent direct calls. This confirms #1128 is necessary; it does not require every domain to write to one central audit store.
- Canonical Leasing is the only inspected app entrypoint with explicit verifyContextToken and resolveTenantErpGuid references. Other modules receive the central auth/context adapters, but their exact token-verification and scope-binding paths require receiver-by-receiver verification under #1104.
- Receivables consumes the published Books metadata API for tax-code resolution. That is not a Tax module connection.
- resolveAccountingCommands is consumed by Payroll in the inspected app entrypoint; the other modules' Books-facing paths use their own outbox/adapter or other explicit posting boundaries.

Source reviewed on security/1104-cross-module-trust-inventory: src/app.js app composition and erpAppOpts; apps/leases/app.js; apps/leasing/app.js; apps/loans/app.js; apps/stock/app.js; apps/payroll/app.js; apps/treasury/app.js; apps/receivables/app.js; apps/payables/app.js; apps/tax/app.js; apps/assets/app.js; apps/projects/app.js; apps/investments/app.js. This was a static source scan of app entrypoints and API guard registration; it did not prove all route/service call paths or execute tests.

## Shared outbox, inbox and delivery lifecycle reconciliation — 2026-12-29

### Shared delivery infrastructure

- `packages/shared-outbox/index.js` provides the reusable `dispatchSharedOutbox` lifecycle, a default Books ledger-event delivery adapter (`createBooksOutboxAdapter`), a SQLite persistence adapter (`createSqliteOutboxPersistenceAdapter`), and pluggable destination/persistence adapter contracts.
- The common lifecycle handles candidate selection, per-event claims, lease-token fencing, aggregate ordering, stable idempotency keys, request/trace context, timeout cancellation, response validation, retry scheduling, permanent rejection/dead-letter handling, exhausted-attempt recovery, and trace events. The Books adapter signs module-dispatch headers and validates the Books acknowledgement's distinct positive event and journal identifiers.
- The persistence boundary is deliberately adapter-based: module-owned tables and module-specific persistence rules remain authoritative. The shared package is delivery infrastructure; it does not own each module's business event meaning, payload schema, state transition, or correction policy.
- `packages/shared-outbox/recovery.js` provides a common projection of source outbox ID, Books inbox event ID, journal ID and status for recovery views. It is a projection helper, not a universal inbox or a replacement for module-owned recovery semantics.

### Current module and destination usage

- Eight trusted-event producer modules use the shared lifecycle for Books-facing delivery: Leasing, Loans, Treasury, Receivables, Payables, Assets, Projects and Investments. Their outbox tables, payload construction, business event types and posting ownership remain module-specific.
- Stock core inventory and consumables now use separate source outboxes and distinct event contracts, both delivered through the signed Books API. The core inventory outbox is `stock_inventory_outbox`; consumables remain on `stock_outbox`. Do not collapse these two Stock paths into one integration.
- Payroll uses the shared lifecycle for its signed actual-withholding acknowledgement outbox to Leasing. Payroll's Books journal posting path is a separate accounting-command/post-external workflow, not this acknowledgement outbox.
- Treasury has two distinct delivery destinations: its ordinary Books-facing financial-event outbox uses the Books adapter; its provider-remittance acknowledgement/reversal outbox uses a Treasury-specific adapter to Leasing and a custom persistence adapter that records the Leasing inbox acknowledgement alongside the fenced Treasury allocation/reversal state update.
- Payroll's Leasing acknowledgement likewise uses a destination-specific delivery adapter and custom persistence adapter. It validates the persisted signed envelope and the Leasing acknowledgement identity. Both Leasing-facing adapters use the shared lifecycle for claims/retries, but they do not use the default Books acknowledgement contract.
- Leasing uses the shared lifecycle with a Leasing-specific persistence adapter. Its correction/replay rules remain Leasing-owned; replay must preserve the original immutable payload/idempotency identity, and posted/superseded events have distinct restrictions.
- The Books receiver is `POST /api/v1/ledger-events` in `src/controllers/ledger-events.js`. Leasing owns the specific Payroll and Treasury employee-vehicle inbox routes and validates schema version, idempotency key, producer signature, tenant/entity/ledger scope and domain linkage. This is a receiver-specific inbox design, not a shared inbox framework for all modules.

### Boundaries and non-equivalences

- The shared outbox package is not a general event bus and does not establish that every module has a producer/consumer relationship with every other module. Its common destination is usually Books; the Treasury→Leasing and Payroll→Leasing paths are explicitly separate business contracts.
- A shared transport envelope, HMAC module proof, `erp2` identity context, and business event schema are different layers. The delivery package's signed Books dispatch header does not itself establish the initiating human principal or delegated business authority; #1102/#1103/#1104 retain those concerns.
- There is no single generic shared inbox implementation in the inspected source. Books and Leasing have different receiver responsibilities; other modules' inbound APIs remain module-specific.
- Payables→Treasury payment-batch hand-off is production-wired through a signed HTTP adapter and mounted receiver route (#1111). Do not infer other cross-module paths from the shared outbox package's ability to deliver to a custom adapter.
- No common scheduler/always-on worker was established by this pass. The dispatch functions are exposed through module-specific API/service entry points; whether operators, deployment processes or an external scheduler invoke them in production is a separate deployment/operations question.

### Source evidence and conformance

Reviewed shared infrastructure: `packages/shared-outbox/index.js` and `packages/shared-outbox/recovery.js`. Reviewed module adapters: `apps/leasing/outbox-dispatcher.js`, `apps/loans/outbox-dispatcher.js`, `apps/treasury/outbox-dispatcher.js`, `apps/treasury/remittance-outbox-dispatcher.js`, `apps/payroll/acknowledgement-dispatcher.js`, and shared-dispatch call sites in Receivables, Payables, Stock, Assets, Projects and Investments. Reviewed receivers: `src/controllers/ledger-events.js`, `apps/leasing/app.js` and `apps/leasing/employee-vehicle-event-contracts.js`.

Existing tests include `test/integration/shared/shared-outbox-and-stock-dispatch.test.js` and `test/contracts/events/cross-module-conformance.test.js`. They cover shared claims, retry/dead-letter, malformed payloads/acknowledgements, reserved-header protection, aggregate ordering, timeout-after-commit replay, destination-neutral adapters and contract/HMAC conformance. These test files were inspected but not executed in this documentation pass. The shared delivery service remains PARTIAL until production trigger/scheduler ownership, all module route/receiver adoption, recovery/operations and the complete conformance suite are verified.


## Scheduling and background execution source reconciliation — 2026-12-29

### Current in-process worker

- The only recurring module worker located in the reviewed business-module applications is Payroll's Leasing acknowledgement poller in `apps/payroll/app.js`. `ensureAcknowledgementWorker(ctx, leasingBaseUrl)` creates one `setInterval` per tenant slug, dispatching `dispatchPayrollAcknowledgementOutbox` every 30 seconds. The timer is `unref()`'d and is created lazily when the first authenticated Payroll API request resolves that tenant context; it is also invoked immediately after a payroll calculation batch is posted. A protected manual dispatch endpoint is available at `POST /api/v1/acknowledgement-outbox/dispatch`.
- The Leasing destination is taken from `ENTRY_LEASING_BASE_URL` when configured, otherwise from the local listener port. Host and forwarded-host request headers are not used to choose the destination.
- This worker is a module-owned retry poller for one Payroll→Leasing business contract. It is not a general scheduler, job queue, or shared worker service. Other module outbox dispatchers are exposed through module-specific API routes or immediate dispatch paths; no common recurring dispatch scheduler was located in the reviewed module apps.

### Verified worker lifecycle gap

- `apps/payroll/app.js` stores interval handles in `acknowledgementWorkerTimers` keyed by tenant slug. `router.closeAll` closes cached Payroll databases and clears `dbCache` but does not clear the corresponding intervals or remove their timer-map entries.
- In Catalog mode, `src/app.js` invokes satellite `closeAll` handlers when a system is deleted. The Payroll timer therefore retains a reference to the closed tenant database. Its callback catches and suppresses dispatch failures. If a system is later recreated with the same slug in the same running process, `ensureAcknowledgementWorker` sees the stale timer-map entry and refuses to create a poller for the newly opened database. This can leave the recreated tenant without automatic Payroll acknowledgement retry delivery.
- This is a bounded Payroll acknowledgement worker lifecycle defect, not a generic scheduler redesign. It is included in #1034 AC-06, which owns the Payroll/Leasing deduction acknowledgement lifecycle. Required correction: clear the tenant's interval and remove its map entry whenever the tenant/module context closes; ensure a recreated slug gets a fresh worker; ensure no callback can dispatch against a closed database. Add deterministic tests for close, delete/recreate, and process shutdown.

### Deployment service boundary

- The packaged macOS LaunchAgent (`deploy/launchd/com.entry.bookkeeping.plist`) runs Entry at load and keeps the application process alive after unsuccessful exit. The packaged Linux user/system systemd units run `scripts/start-entry.sh` and restart the application process on failure. These units launch the web application; they do not define a separate outbox/queue worker or timer unit.
- The reviewed `deploy/launchd` directory contains the application plist only; `deploy/systemd` contains the user and system application service units only. No packaged systemd timer or launchd `StartInterval` job was found. `package.json` has no scheduler/queue production dependency; Express is the only production dependency.
- `src/runtime.js` timers observed in this pass are graceful-shutdown timeouts, not scheduled business jobs. Production cron, operator scripts, host-level timers or external orchestrators remain outside repository evidence and must not be described as confirmed absent from deployments.

### Source evidence and status

Reviewed `apps/payroll/app.js`, `apps/payroll/acknowledgement-dispatcher.js`, `src/app.js`, `src/runtime.js`, `scripts/install-service.sh`, `scripts/start-entry.sh`, `deploy/launchd/com.entry.bookkeeping.plist`, `deploy/systemd/entry.service`, `deploy/systemd/entry-system.service` and `package.json`. No tests were executed for this source/documentation review. Scheduling/background execution remains PARTIAL; the Payroll worker lifecycle gap is tracked in #1034 AC-06.


## Current alpha deployment boundary and future external integrations — 2026-12-29

The project owner confirms that Entry is currently in alpha and runs only on their MacBook Air. There are no current production deployments or independently operated Entry environments to inventory for live external provider connections, webhook destinations or external SSO/reverse-proxy arrangements.

Accordingly:

- **Current deployment:** one local alpha instance on the project owner's MacBook Air.
- **External provider integrations:** none confirmed as currently configured for this deployment. Existing operator-mediated/file workflows and generic webhook capability in the source are product capabilities, not evidence of a live third-party connection.
- **External webhook destinations:** no live destination is confirmed for the current local alpha instance. The Books webhook feature and its SSRF/egress issue #1122 remain relevant future security obligations before external destinations are enabled.
- **External SSO/reverse proxy:** no external SSO or reverse-proxy deployment is currently in use.
- **Future deployment posture:** provider integrations, webhook destinations, external identity, reverse proxies and production host-level worker/scheduler configuration are deferred until a later deployment stage. They must be revisited before any non-local deployment or external connection is enabled; they are not current alpha acceptance blockers.

This owner-confirmed deployment fact supersedes the repository-only uncertainty for the current environment. It does not establish that future external integrations are unnecessary, nor does it close the related architecture/security work. Catalogue statuses should distinguish "not configured in current alpha deployment" from "capability not implemented" and "future deployment decision required".

## External webhook delivery versus human notifications — 2026-12-29

### Implemented Books external-event webhook service

- `src/models/integrations/outbox.js` implements a Books-owned transactional event outbox and external webhook delivery service. The event catalogue covers `invoice.posted`, `payment.received`, `bill.posted`, `bill.paid`, `journal.posted`, `journal.reversed` and `period.closed`.
- Ledger-scoped webhook subscriptions persist a target URL, selected event types, current signing secret and previous signing secret. The service creates delivery rows for matching committed events, signs each request with timestamped HMAC-SHA256, supports secret rotation, retries transient failures with bounded exponential backoff, dead-letters exhausted deliveries and supports audited operator replay.
- Delivery is at-least-once, not exactly-once. External consumers must deduplicate by the stable event ID. The API is exposed through `src/controllers/integrations.js` for subscription management, delivery inspection, replay and dispatch.
- This is an external system/event-notification capability owned by Books. It is not a general cross-module event bus, not a module-wide subscriber registry, and not a human notification service.

### Human notification service remains absent

- The repository source search found no shared in-app/email/SMS/push notification service, delivery provider, notification-preference store or general subscriber/recipient model. The root production dependencies contain only Express; no email/SMS/push provider SDK was located.
- The 28 December financial check-in plan describes future in-app/email reminders, frequency, escalation, quiet periods and privacy-safe content. That is planned product behaviour, not implemented infrastructure.
- Payroll's `NOTIFICATION` obligation-source value is an explicitly non-authoritative workflow/notification category rejected as settlement evidence. It is not evidence of a notification delivery subsystem. Likewise, ordinary API/UI status messages are not durable notifications.

### Security and audit dependencies

- The webhook subscription implementation performs only basic HTTP(S) URL validation before persisting the destination and dispatches to that URL using the runtime fetch implementation. The repository does not establish a normative host/IP allowlist, DNS rebinding protection, redirect-hop validation, TLS policy or network-level egress boundary. Treat this as an open SSRF/egress security gap owned by #1122; do not describe the prefix check as a security control.
- Subscription creation and secret rotation need authoritative actor attribution in the shared audit trail; #1103 owns that audit/provenance adoption. Webhook delivery replay is already recorded as an operator audit action.

### Source evidence

Reviewed `src/models/integrations/outbox.js`, `src/controllers/integrations.js`, `docs/specs/event-outbox-webhooks.md`, `test/integration/books/outbox-webhooks.test.js`, `apps/payroll/obligation-subledger.js` and `devdocs/plans/2026-12-28-entry-financial-check-in-opening-balances-overhaul-plan.md`. The webhook integration test covers atomic event creation, HMAC signing, secret rotation, retry/dead-letter and replay, but was inspected and not executed in this documentation pass. Human notification infrastructure remains NOT FOUND; external webhook delivery is PARTIAL.


## Interactive identity/session overlap — 2026-12-29

The source inventory now records a specific duplicate implementation rather than implying that two session systems are both live:

- Active main-app login: `src/controllers/auth.js` calls the Catalog or tenant-local auth service; `src/models/auth/auth.js` stores hashed opaque sessions in each relevant database's `sessions` table; cookie `entry_session` is resolved by main-app middleware. Session expiry and disabled-user checks occur through that store.
- Shared identity package: `src/app.js` opens `identity.db` and creates `createSharedIdentity` for `erp2` context-token operations. Opening the DB also creates `shared_users` and `shared_sessions`. The package exposes a second password/user/session API and `erp_shared_session` cookie, but no production invocation of its `authenticate` or `resolveSession` APIs was located in the main app; repository search found test usage.
- Classification: `erp2` context assertion and interactive browser session are different security functions and may both be needed. The second shared user/session store is not thereby justified: it duplicates interactive identity/session responsibilities and is currently unused in the mounted login flow.
- Project-owner decision recorded in ADR-0032 and #1104: use one central tenant-aware identity database for ERP human identities, tenant memberships and interactive sessions within each Entry deployment. Do not retain per-ERP interactive user/session stores. Preserve Catalog Admin as a separate security realm in `catalog.db`; per-ERP `erp.db` remains authoritative for roles, grants, duty/SoD, app access and ERP governance. The existing `entry_session` path remains the migration baseline; do not activate `erp_shared_session` as a parallel login path. The existing `shared_users` schema must be redesigned or retired, not adopted unchanged. Backup/restore, tenant export/clone, deletion and revocation requirements are now explicit. This is a design decision only; migration is not implemented.

Reviewed `packages/shared-identity/index.js`, `src/app.js`, `src/controllers/auth.js` and `src/models/auth/auth.js`. Repository code search for `sharedIdentity.authenticate` and `sharedIdentity.resolveSession` found no main-app runtime call sites; the former appeared in tests only. No tests were executed. This is a source-backed architectural finding, not an implementation change.



### 11.25.5 Outbound webhook egress and redirect boundary

Entry has a generic Books outbound webhook capability. It is not a provider-specific connector and no live third-party webhook destination is evidenced in the current alpha deployment.

**Observed implementation**

- `src/models/integrations/outbox.js::createSubscription()` accepts a target after checking only the regular expression `^https?://.+`. It does not parse/canonicalise the URL with `URL`, apply a host/IP policy, resolve DNS or reject private/reserved destinations at subscription creation.
- `dispatchPendingDeliveries()` reads the stored `target_url` and invokes `fetchImpl(row.targetUrl, ...)`. Production default is `globalThis.fetch`; no explicit `redirect` option or per-hop destination validation is passed. With the default Fetch implementation, redirects are followed unless explicitly disabled or handled by a stricter wrapper.
- The POST contains an HMAC-signed event envelope with event ID/type/schema version, ledger ID, correlation ID, occurrence time and business payload. A destination or redirect mistake can therefore disclose signed financial/business event data outside the intended recipient boundary.
- The outbox retains transactional publication, HMAC signing/secret rotation, retries, dead-letter and replay behaviour. Destination/egress safety is a separate control and must not be inferred from HMAC integrity.
- Subscription creation/secret rotation/revocation actor attribution and durable audit lineage remain separate #1103 work; this section does not claim they are covered by the webhook delivery outbox.

**Ownership and deployment boundary**

- [#1122](https://github.com/chrissherlock/entry/issues/1122) owns URL parsing/canonicalisation, DNS/address and redirect policy, HTTPS/TLS, proxy/network egress constraints, delivery-time revalidation and failure semantics. Its AC-01 threat model is IN PROGRESS; policy approval remains gated by #1104 and user review.
- [#1103](https://github.com/chrissherlock/entry/issues/1103) owns subscription lifecycle audit attribution and cross-store lineage.
- #1109 records the implemented generic capability and its unresolved external egress boundary. The user has confirmed that no live third-party provider connections or webhook destinations are configured in the current alpha deployment; this is a future deployment gate, not evidence that the source path is safe.

**Status:** SOURCE PATH CONFIRMED; destination enforcement is not implemented or runtime-tested in this review.

## 11.26 Shared audit, provenance, tracing and reconciliation — ownership and traceability review

**Owner clarification (2026-12-29):** Entry does not require one physical audit database, table or central write path. The requirement is one coherent, queryable audit trail across the system. Domain/module-owned audit records may remain authoritative for their own decisions and state changes, provided they implement a common event/provenance contract and can be traversed as one business-action history. Do not centralise storage merely to create superficial uniformity.

### 11.26.1 Audit records: local authority, common lineage

Source inspection confirms distinct audit domains and integrity mechanisms:

| Record family | Current role | Required relationship to common trail |
|---|---|---|
| Books `audit_logs` via `src/models/auth/audit.js::createAuditLog` | User, role, period and ledger actions; hash-chain extension and auditor export in `src/models/ledger/audit-chain.js` | Preserve Books authority; add/retain common correlation and causation references where the action participates in a cross-module workflow. |
| Books `audit_log_entries` via `src/models/core/audit.js::createCoreAuditService` | Separate hash-chained core-domain audit entries with actor, request, correlation, batch and idempotency fields | Determine scope overlap with `audit_logs`; retain distinct domain meaning unless a documented consolidation decision proves otherwise. |
| Catalog `catalog_audit_events` via `src/models/catalog/audit-events.js` | Append-only, hash-chained Catalog security/administrative audit, with request ID and actor/auth context | Remains a separate Catalog security realm; expose safe cross-reference where an administrative action provisions or affects an ERP tenant. |
| Receivables `ar_operational_audit` | Append-only operational audit, including actor, ledger, subject and outbox linkage | Remains authoritative for AR operational decisions; link its record and emitted command/event to downstream Books effects. |
| Loans, Tax, Treasury and Leasing records | Domain-specific statement, assessment, reconciliation, approval and decision evidence | Preserve authoritative domain evidence; map each decision to the common lineage envelope. |
| Payables and Payroll actor/provenance fields | Selected actor, creator, hand-off, obligation and lifecycle evidence | Determine which records are audit events and ensure actor identity, initiating principal and cross-module references are not lost. |
| Assets, Projects, Investments and Stock | First schema pass did not establish a common module audit table; service/outbox/actor evidence remains to be fully traced | Do not infer absence. Complete service, route, migration, event and test inventory. |

The main application exposes `resolveAudit: () => audit` through the shared `erpAppOpts`; the `audit` value is a tenant-context proxy for the core `createAuditLog` service. Source search found direct use of this adapter in `apps/leases/app.js`, `apps/loans/app.js`, `apps/stock/app.js` and `apps/payroll/app.js` (selected route workflows), as well as broad core controller use. This is meaningful shared infrastructure, so it would be inaccurate to say no shared audit adapter exists. It is equally inaccurate to infer complete module adoption: no matching use was found in the inspected Assets, Projects, Investments, Treasury, Receivables, Payables or Tax app entrypoints, and the full call-site inventory remains open. In particular, an adapter being injected is not proof that every business action records an audit event or that the resulting row links to the source outbox and receiver-side Books effects.\n\nA common audit event/lineage envelope must define at least: stable record/event identifier; event type/version; occurred and recorded timestamps; tenant/system and ledger/entity scope where applicable; initiating principal; immediate actor/executing service; producer module; action and outcome; target/resource; request and trace identifiers; correlation and causation/source-event references; idempotency/batch references where applicable; and integrity/verification metadata. Fields may be represented by references to authoritative local records rather than duplicated payloads.

**Cross-module example:** an AR clerk initiates receipt allocation. Receivables records its own decision and outbox event; the delivery/receiver records the request and authorisation outcome; Books records its own journal and audit evidence. The common correlation/causation chain must allow an auditor to start at any one of those records and follow the complete action, including retries or failure/recovery, without treating any one module's record as a substitute for another's.

### 11.26.2 Tracing is not the audit record

Current tracing implementation includes `src/middleware/request-tracing.js`, the neutral `packages/shared-runtime/tracing-bridge.js`, and a configurable trace store injected by `src/app.js`. The tracer carries trace/request/span/parent-span context, supports background context with an upstream trace, and offers search and related-trace lookup. Trace events are bounded in local memory and may be written to the configured store; write failures are caught so diagnostic tracing does not disrupt business work.

This is useful operational observability, but it is not by itself a durable financial audit trail. A trace may be sampled, bounded, unavailable, or diagnostic-only. Audit decisions and financial state changes must persist independently under their domain's durability and integrity rules. Trace identifiers should cross HTTP/outbox/worker/receiver boundaries and link to durable audit records; trace logs must not become the only evidence that an action occurred.

The shared tracing bridge removes package-level dependency on core middleware; it does not itself prove every producer, dispatcher, receiver and Books journal preserves the same trace/correlation lineage. End-to-end adoption and durable trace-store configuration remain to be verified.

### 11.26.3 Trace-store deployment and asynchronous boundary findings

The trace-store source review establishes a more specific deployment distinction:

- `src/models/diagnostics/trace-store.js::createTraceStore` provides a SQLite-backed durable trace store, with a worker-thread writer for file-backed databases, a bounded queue, pruning/retention and trace/related-trace queries.
- Catalog composition in `src/models/catalog/catalog.js` creates `traces.db` by default for Catalog-managed deployments. Durable trace storage is explicitly optional: it can be disabled, and startup continues with in-memory tracing if trace-store creation fails.
- The default store policy is 10,000 traces, 30-day retention, 250 events per trace and a 5,000-event write queue. The queue can reject/drop events when full or when the worker fails; the tracer records that diagnostics storage is unavailable but deliberately does not disrupt business operations.
- In `src/app.js`, the trace store is taken from the Catalog in multi-database mode or an explicit `options.traceStore`. The inspected single-database default has no Catalog trace store, so it uses bounded in-memory traces unless a store is explicitly supplied.
- The request middleware generates a new local trace ID for each receiving HTTP request. A valid inbound `X-Trace-Id` is retained as `upstreamTraceId`, rather than reusing the remote ID; this avoids merging separate local traces and enables related-trace lookup when durable storage is available.
- `packages/shared-outbox/index.js` captures the active trace context, creates a new delivery request ID per attempt, and the explicit Books adapter sends `X-Trace-Id` to the Books ledger-event endpoint. The receiving app creates its own trace and records the upstream link. This is a useful hop-link, not proof of a complete persisted business-action lineage.
- Scheduled/detached dispatches must receive the application's `requestTracing` instance to write into its configured store. The generic bridge's fallback tracer is local-only. The inspected Books adapter propagates trace ID; equivalent propagation must be verified separately for every other adapter/receiver.

**Implication:** durable tracing is available but not guaranteed uniformly across deployment modes or failures. It must be treated as best-effort observability. The audit contract must persist its own durable correlation/causation references in domain records and outbox/receiver records, so the business-action chain remains reconstructable even if trace events are dropped, pruned, disabled or unavailable.

### 11.26.4 Reconciliation remains domain-owned, with a common orchestration contract

Books' `fetchSubledgerBalances` is a Books-owned orchestration bridge, not a universal shared reconciliation service. It currently queries Leasing, Receivables, Loans, Treasury and Investments; Assets, Payables, Payroll, Projects and Stock have endpoints without corresponding Books bridge branches; no Tax control-balance endpoint was located. #1119 owns missing Books bridge branches; #1041 AC-05 retains parent-level reconciliation coverage.

The architecture should standardise reconciliation request/result semantics, scope, as-of time, currency, control-account mapping, evidence freshness, completeness/status, exception references and traceability. Each module remains authoritative for its own subledger balances and domain-specific reconciliation decisions. Books independently evaluates returned balances against its own ledger/control accounts. Do not move module calculation or evidence ownership into a central reconciliation database.

### 11.26.5 Required next verification

1. Trace actual audit writer call sites and adapters for all 12 modules; distinguish durable audit decisions from operational state, actor columns, logs and outbox payloads.
2. Trace one representative cross-module business action end-to-end, from initiating request through producer persistence, outbox, receiver validation, Books journal and audit records; include retry/replay and failure paths.
3. Prove correlation/causation and initiating-principal continuity across synchronous and asynchronous boundaries, including background workers and operator recovery.
4. **Completed by #1139:** verify durable trace-store configuration/ownership in Catalog-managed and single-database deployments, worker failure, queue accounting, flush/close behaviour, pruning coverage and tenant-safe partial/store-unavailable reads. **Still outstanding:** prove cross-process related-trace traversal and operational availability across workers; do not confuse this with durable audit traversal owned by #1103.
5. Define a cross-store audit query/traversal interface or equivalent operator workflow, with tenant isolation, access controls, pagination, integrity status and explicit partial/unavailable results.
6. Inventory reconciliation callers and responses across all modules; verify as-of semantics, completeness, stale/unavailable results, control-account mapping and exception traceability.
7. Verify trace-header propagation for every outbox adapter and receiving middleware, not only the explicit Books adapter.\n8. Add contract/conformance and failure/replay tests. No tests were executed in this documentation/source-review step.

**Current conclusion:** multiple authoritative audit stores are acceptable. The missing capability is demonstrated end-to-end lineage and an auditor/operator's ability to traverse it reliably. Do not create a central store as a substitute for solving identity, correlation, causation, retention, integrity and query semantics.


### 11.26.6 Reconciliation endpoint correctness findings

The Books bridge inventory and endpoint inventory must be kept separate from endpoint correctness. Source search confirms module control-balance routes in Assets, Payables, Payroll, Projects, Stock, Leasing, Loans, Treasury, Receivables and Investments. Books currently invokes five (Leasing, Receivables, Loans, Treasury, Investments); #1119 owns the five missing bridge branches (Assets, Payables, Payroll, Projects, Stock). Tax has no equivalent endpoint identified and is not assumed to be a control-account subledger.

Two current endpoint defects mean that endpoint presence is not sufficient evidence of a valid reconciliation source:

- **Payables (resolved by [#1125](https://github.com/chrissherlock/entry/issues/1125)):** `apps/payables/app.js` previously summed non-REVERSED invoice `total_cents` without scope or payment deductions. It now requires authorized `bookId`/`entityId` and `ledgerId` scope and includes approved non-reversed invoices. It subtracts settled payments and restores returned settlements from the return posting date. It reports scoped pending delivery net and completeness status. Books sends `bookId`/`X-Entity-Id` and validates returned scope. Evidence: `test/integration/modules/payables/payables-control-balance-scope.test.js`.
- **Investments (resolved by [#1126](https://github.com/chrissherlock/entry/issues/1126)):** `apps/investments/service.js::getControlBalances` previously aggregated tax lots, disposals and pending outbox rows across the database. It now requires authorized `bookId`/`entityId` and `ledgerId` scope, filters records and pending outbox rows to that scope and as-of date, emits scope fields in the response and fails closed on missing, forbidden or mismatched scope. Books sends `bookId`/`X-Entity-Id` and validates returned scope. Evidence: `test/integration/modules/investments/investments-control-balance-scope.test.js`.

These findings were previously visible in the closed #935 financial-integrity audit and the Payables finding was also noted in #229. The follow-up issues do not reopen completed lifecycle work; they isolate the still-present reconciliation endpoint defects. Both endpoint defects are now resolved by #1126 and #1125.


### 11.26.7 Representative workflow trace — Receivables to Books

A source-level walk-through of the Receivables operational-audit and Books ledger-event path establishes a useful partial chain, but not yet a fully proven end-to-end audit traversal.

**Producer-side evidence**

- `apps/receivables/service.js::appendOperationalAudit` writes a durable `ar_operational_audit` row in the Receivables database. The row records actor type/ID/label/role/duty, action, subject, ledger/entity, optional `outbox_id`, `request_id`, `trace_id`, reason and before/after state.
- The Receivables event producer writes `ar_events_outbox` rows with a stable idempotency key and `request_id`; the inspected table definition does not provide a dedicated `trace_id` column. Some operational audit calls link directly to the source outbox row ID.
- This gives an auditor a local path from a Receivables decision record to its outbox row, and a request identifier for downstream correlation. It does not establish that every AR business mutation writes an audit row or that every audit row references its emitted outbox event.

**Delivery and Books-side evidence**

- The shared outbox dispatcher validates the Books acknowledgement and persists the Books `eventId` as `ledger_event_id` and `journalEntryId` as `journal_entry_id` in the producer's outbox acknowledgement. The source outbox ID, Books inbox event ID and Books journal ID are distinct identifiers and must remain distinct.
- Books `ledger_events_inbox` persists the idempotency key, event type, source system, entity, ledger, external reference, `request_id`, payload hash and resulting `journal_entry_id`. This provides a durable Books-side link from its accepted event to the journal.
- Books `ledger_events_rejections` persists rejected-event identity, source, scope, request ID, error classification/message and status. A rejection has no journal and must remain distinguishable from a committed posting.
- The Books ledger-event path records a `ledger.journal.created` diagnostic event. The explicit Books outbox adapter propagates `X-Trace-Id`; Books creates a new local trace and retains the received trace as `upstreamTraceId`. This joins diagnostic traces across the HTTP boundary, not durable audit records by itself.

**What can be followed today**

For a successfully acknowledged event, the source outbox acknowledgement can connect the source outbox row to both the Books inbox event and the journal. The Receivables operational audit can connect to the source outbox row when its `outbox_id` is populated. Request/trace identifiers provide additional diagnostic navigation. The durable Books inbox record and journal remain authoritative for the Books posting.

**Gaps that remain to be verified or remediated**

1. Confirm, per Receivables mutation, that the business audit record and outbox row are committed atomically and that the audit record consistently captures the correct outbox ID. The helper's optional `outboxId` parameter alone does not prove all call sites populate it.
2. Verify that request IDs are unique enough within the tenant/ledger scope to serve as a lookup aid, or use the stable Books `ledger_event_id` returned by the acknowledgement as the authoritative cross-store link. Do not rely on request ID alone where one request can emit multiple events or be retried.
3. Confirm failure/rejection/replay history is retained in the source outbox and Books rejection/inbox records, including timeout-after-commit where Books has committed but the producer has not yet persisted the acknowledgement.
4. Verify the actor/initiating-principal provenance is preserved from the original Receivables action into the Books event and Books audit evidence; the source event's authenticated producer identity is not a substitute for the human initiator.
5. Establish a supported, tenant-scoped traversal workflow/API that follows these durable identifiers across stores and clearly reports missing, pruned or unavailable evidence. Diagnostic trace export is supplemental and may be incomplete.

**Classification:** partial source-backed lineage for Receivables → Books. The source outbox/Books inbox/journal identity chain is implemented in the shared acknowledgement contract; the complete audit-record linkage, initiating-principal continuity and operational traversal are not yet verified. No tests were executed in this source-review step.

Source reviewed: `apps/receivables/service.js`, `apps/receivables/db.js`, `src/models/accounting/ledger-events.js`, `packages/shared-outbox/index.js`, `docs/adr/0018-shared-outbox-delivery-infrastructure.md`, `docs/request-tracing.md` and `docs/specs/accounting-posting-rules-register.md`.


**Durable-versus-diagnostic correlation clarification:** the inspected Receivables `ar_events_outbox` schema and Books `ledger_events_inbox` schema persist request/idempotency and posting identifiers but do not define a dedicated trace-ID column. Receivables `ar_operational_audit` can persist a trace ID; Books' upstream trace relationship is held by the separate diagnostic trace store. Since trace persistence is optional, bounded and best-effort, that relationship may be unavailable after loss, pruning or in-memory-only operation. Therefore trace IDs are supplementary navigation only. The durable audit traversal MUST use persisted business identifiers (source outbox ID, Books event ID, journal ID, plus the relevant local audit-record IDs) and MUST remain possible when diagnostic traces are unavailable.



### 11.26.8 Representative workflow trace — Payroll to Leasing

**Classification: PARTIAL — implemented operational hand-off with a durable event/inbox identity chain; complete actor/audit linkage, detached-worker trace continuity and worker lifecycle verification remain outstanding.**

This workflow is deliberately distinct from provider remittance. Payroll confirms an actual deduction withheld from an employee's pay. It does not confirm that cash was paid to a financier or packaging provider, does not move the Leasing packaging pool, and does not create a second Books journal.

**Producer and Books posting**

- `apps/payroll/run-lifecycle-service.js` obtains the committed Books journal result before creating the completed Payroll run projection. In a Payroll SQLite transaction it persists the run, per-worker Payroll lines and calculation-batch links, then creates one immutable `PAYROLL_DEDUCTION_ACKNOWLEDGED` envelope for each qualifying applied novated deduction.
- Each envelope carries `payrollRunId`, `payrollLineId`, `payrollJournalEntryId`, agreement/profile/deed/employee references, deduction component, applied amount, currency, effective/pay dates, source reference and supporting evidence. Zero-applied components are not represented as actual acknowledgements.
- The Payroll acknowledgement outbox row is inserted in the same Payroll transaction as the completed run projection and posting-operation completion. `apps/payroll/db.js` gives the row a unique event ID and idempotency key, tenant/entity and ledger scope, immutable payload, delivery status, attempt count, retry time, lease token/expiry, last error, per-attempt request ID and response JSON. Update/delete triggers preserve the payload and outbox history.
- The Payroll module remains authoritative for the payroll journal and the actual withheld deduction. The event references the Payroll journal ID; it does not ask Leasing or Books to create another posting.

**Delivery and recovery**

- `apps/payroll/acknowledgement-dispatcher.js` uses the shared destination-neutral outbox lifecycle with a Payroll-specific persistence adapter and signed Leasing delivery adapter. It validates that the persisted envelope's event ID and idempotency key match the outbox row before transmission.
- The dispatcher sends the immutable envelope to Leasing with `Idempotency-Key`, `X-Entity-Id`, `X-Ledger-Id`, `X-Request-Id` and a first-party `X-Entry-Module-Auth` signature bound to the canonical envelope and entity/ledger scope. The adapter validates that the Leasing acknowledgement returns the expected event ID before marking the source row posted.
- The shared lifecycle supplies lease-token-fenced claims, bounded request timeouts, retry scheduling, exhausted-attempt dead-lettering and safe replay. Payroll configures up to eight attempts with exponential backoff (capped at one hour), a 60-second lease and a 15-second request timeout. Permanent 4xx responses are not retried except 408 and 429.
- The Payroll app attempts immediate dispatch after a calculation-batch post, lazily attaches an unref'd per-tenant 30-second retry poller on the first authenticated Payroll API request, and exposes a permission-protected manual dispatch route. This is a module-owned worker, not a shared scheduler or process-start scheduler.
- **Existing lifecycle gap:** `router.closeAll` closes cached Payroll databases and clears the DB cache but does not clear `acknowledgementWorkerTimers`. A stale timer can continue to target a closed DB and leave the tenant slug in the timer map, preventing a recreated tenant with the same slug from attaching a new poller. #1034 AC-06 explicitly owns the worker stop/recreation and deterministic lifecycle tests. This is not a new #1109 remediation issue.

**Receiver and authoritative evidence**

- `apps/leasing/app.js` exposes the machine-to-machine Payroll inbox route. It checks the idempotency header against the signed envelope, requires entity and positive ledger scope, verifies the first-party Payroll signature and delegates to the Leasing-owned service.
- `apps/leasing/employee-vehicle-event-contracts.js` defines the schema-v1 contract with `entry.pay` as producer, `entry.lease` as consumer and Payroll as posting owner. The contract expressly states that the acknowledgement creates no Books journal.
- `apps/leasing/enterprise-service.js::recordEmployeeVehiclePayrollDeductionEvent` validates the event type/schema and authenticated scope, then checks agreement/profile/deed linkage, employee identity, agreement effective dates, payload hash and idempotency. It persists an immutable row in `employee_vehicle_payroll_deduction_events`, including source event ID, idempotency key, entity/ledger, agreement/profile/deed, component and amount, Payroll run/line/journal IDs, source reference, evidence and payload. Replayed identical events return the existing row; conflicting reuse is rejected.
- Leasing's agreement history query reads those persisted inbox records. The receiver does not change packaging-pool transactions or emit a Books event. Treasury provider remittance remains a separate, bank-evidence-backed interaction and must not be inferred from this Payroll acknowledgement.

**Durable cross-store links and gaps**

The durable chain can be reconstructed using the Payroll run and calculation-batch/line links, the Payroll journal ID, the Payroll outbox event ID/idempotency key, the source outbox's persisted response, and the same event ID in Leasing's immutable inbox row. The Payroll envelope and Leasing inbox both retain the Payroll run, line and journal identities. These are distinct from the source outbox row ID and per-attempt request ID.

However, the mounted Payroll calculation-batch audit call (`apps/payroll/app.js`, action `payroll.calculation_batch_post`) records the initiating request user and the calculation-batch target, with run ID and journal ID in its details; it does not record the individual acknowledgement outbox event IDs. It therefore provides a route from the audit record to the Payroll run/journal, but not a direct audit-row-to-each-Leasing-inbox-event link. The inbox route does not append a corresponding shared audit record; its immutable domain inbox row is the receiver-side operational evidence. The broader audit call-site inventory and initiating-principal continuity remain within #1102/#1103.

**Tracing distinction**

- The Payroll delivery adapter sends `X-Request-Id` but does not send `X-Trace-Id`. The shared outbox creates and persists a distinct `req_pay_*` delivery request ID per attempt.
- The shared dispatcher captures an active trace context when one exists and emits outbox spans through the tracing bridge. An immediate dispatch invoked inside the authenticated calculation-batch request can inherit that request's asynchronous context. The detached 30-second timer does not establish a parent/background trace context or pass the application's configured tracer into the dispatcher; its diagnostic spans therefore cannot be assumed to reach the durable trace store.
- Because the Payroll adapter does not propagate `X-Trace-Id`, the Leasing receiver creates its own local request trace without a durable upstream trace link to the Payroll dispatch. The Leasing inbox schema does not persist the inbound request ID as a separate field.
- This is an observed trace-continuity gap, not a failure of the durable event/inbox identity chain. Trace IDs remain best-effort diagnostics; durable lineage must use the event, run, line and journal identifiers.

**Existing test evidence (inspected, not executed in this documentation pass)**

- `test/integration/modules/leasing/employee-vehicle-payroll-events.test.js` covers signed acceptance, duplicate replay, tampered payload/signature, entity-scope tampering, idempotency conflict, wrong employee attribution, persisted agreement history, no packaging-pool movement, timeout-after-Leasing-commit followed by replay with exactly one inbox row, and the shared outbox lifecycle against a real Leasing inbox.
- `test/integration/payroll/payroll-acknowledgement-dispatch.test.js` covers the Payroll dispatcher lifecycle. The module-level test does not establish the tenant timer's deletion/recreation lifecycle; #1034 AC-06 explicitly requires deterministic worker lifecycle tests and remains IN PROGRESS.
- No tests were run for this source/documentation review.

**Conclusion:** Payroll→Leasing is a real, signed, idempotent asynchronous business interaction with a durable producer outbox and immutable receiver inbox. Its operational meaning and accounting boundary are clear. It is not yet a fully verified end-to-end audit/trace chain: audit records do not directly enumerate each acknowledgement event, detached worker tracing is not explicitly parented/persisted, the receiver does not persist a request/trace link, and the timer lifecycle gap remains owned by #1034 AC-06. Do not describe the Payroll acknowledgement as provider settlement or as a second Books posting.

Source reviewed: `apps/payroll/run-lifecycle-service.js`, `apps/payroll/db.js`, `apps/payroll/acknowledgement-dispatcher.js`, `apps/payroll/app.js`, `apps/leasing/app.js`, `apps/leasing/employee-vehicle-event-contracts.js`, `apps/leasing/enterprise-service.js`, `docs/api/leasing-v1.md`, `docs/specs/modules/entry-pay.md`, `docs/specs/modules/entry-lease.md`, `docs/request-tracing.md`, `src/middleware/request-tracing.js`, `packages/shared-outbox/index.js`, `test/integration/modules/leasing/employee-vehicle-payroll-events.test.js` and `test/integration/payroll/payroll-acknowledgement-dispatch.test.js`.



### 11.26.9 Source-backed audit-store and module-evidence inventory

The source review confirms that Entry has several distinct audit/evidence mechanisms. They have different owners, schemas, integrity guarantees and scopes. The shared `resolveAudit` adapter is a tenant-context API facade, not a universal physical store and not proof of module-wide adoption.

| Owner / boundary | Current source-backed record | What it records | Current limitation for cross-module lineage |
|---|---|---|---|
| Books tenant audit | `src/models/auth/audit.js::createAuditLog` writes tenant-local `audit_logs`; `src/models/ledger/audit-chain.js` adds SHA-256 hash chaining and auditor export. | Actor user ID/username/duty/role/timezone, action, target, details and timestamps. | The `audit_logs` row schema has no dedicated request ID, trace ID, correlation ID, causation ID or source-event ID columns. Details JSON is not a substitute for a typed, queryable lineage contract. |
| Core platform/domain audit | `src/models/core/audit.js::createCoreAuditService` writes `audit_log_entries` in the separate Core database. | Append-only hash-chained entries with book, actor, profile mode, module, action, entity, request ID, correlation ID, batch ID, idempotency key and before/after state. SQLite triggers reject update/delete. | This is a separate Core domain audit stream, not the tenant Books `audit_logs` store or a universal module audit API. |
| Catalog security/administration | `src/models/catalog/audit-events.js` writes `catalog_audit_events` in `catalog.db`; `src/models/catalog/audit-archiver.js` supports checkpointed archival. | Actor/authentication method, action/target, outcome/reason, request ID, source IP/user agent, details and hash-chain fields. | Catalog is a separate security realm. It is not the business-module audit store; cross-reference only when a Catalog action provisions or affects an ERP tenant. |
| Shared tenant audit adapter | `src/app.js::makeCtxProxy('audit')` resolves the active tenant context's `audit` service; `resolveAudit` is injected through `erpAppOpts`. | Reuses the Books tenant audit logger without each mounted controller having to resolve the tenant DB itself. | The adapter is available more broadly than it is used. Source search found selected direct calls in `apps/loans/app.js`, `apps/stock/app.js`, `apps/payroll/app.js` and the legacy `apps/leases/app.js` surface. It did not find matching app-entrypoint calls in canonical `apps/leasing/app.js`, Assets, Projects, Investments, Treasury, Receivables, Payables or Tax. This is route-level adoption evidence, not proof that every workflow in the four calling apps is audited. |
| Receivables | `apps/receivables/db.js::ar_operational_audit`, written by `apps/receivables/service.js::appendOperationalAudit`. | Actor type/ID/label/role/duty, ledger/entity, action/subject, optional source outbox ID, customer, request ID, trace ID, reason and before/after JSON. Credit-exception decisions have a separate actor/decision/reason record. | Strong local provenance fields, but the optional outbox ID and helper call sites must be verified per mutation; audit/outbox atomicity and downstream initiating-principal continuity are not established globally. |
| Payables | `payables_payment_batch_events` in `apps/payables/db.js`. | Payment-batch lifecycle event, actor ID, payload and timestamp (for example preparation, item addition and approval hand-off stages). | This is a payment-batch event history, not a complete Payables audit trail. The table has no common request/trace/correlation/causation or downstream Books/Treasury identity fields. |
| Tax | `tax_period_status_audit` and `employee_vehicle_fbt_assessment_decisions` in `apps/tax/db.js`. | Tax-period status transitions with actor and reason; FBT assessment decisions with approver, decision, rationale and timestamp. | These are domain decision histories, not a module-wide audit stream. The inspected records do not expose common request/trace/causation or cross-module event links. |
| Treasury | `treasury_statement_matches` and `treasury_reconciliations` in `apps/treasury/db.js`, plus payment/remittance lifecycle records and outboxes. | Statement match/unmatch/exclude decisions with actor, method and reason; reconciliation creator/completer; bank-evidence and payment allocation state. | Evidence is distributed across statement, transaction, reconciliation, allocation and outbox records. The inspected decision rows do not carry the common request/trace/causation envelope; the operational Leasing adapter also has a separate trace-propagation gap (§11.26.10). |
| Loans | `loan_statement_audits` in `apps/loans/db.js`, plus loan facility, statement, approval and outbox records. | Statement interest comparison, bank-charged amount, calculated amount, variance and audit status; selected records carry creator/approver identity. | The statement comparison row itself has no actor, request, trace or cross-event identity. It is domain reconciliation evidence, not a general actor audit record. |
| Leasing | `lease_approval_logs`, committee/review/assessment records and immutable employee-vehicle inbox tables in `apps/leasing/db.js`. | Actor user ID/role, aggregate/action, approval amount, decision/reason; separate Payroll and Treasury operational inbox facts retain source event identity and financial references. | Multiple record families are authoritative for different decisions. The inbox event identity is durable, but it is not automatically linked to a common human-initiated audit root. |
| Payroll | `payroll_runs`, calculation/run links, `payroll_acknowledgement_outbox` and obligation/settlement records in `apps/payroll/db.js`. | Run creator user ID/username, immutable calculation and run identities, journal reference, applied deduction events, per-attempt delivery status/request ID and receiver response. | No general Payroll audit table was identified in the inspected module schema. Shared `resolveAudit` calls exist on selected routes; the calculation-batch audit row does not enumerate each acknowledgement event ID (§11.26.8). |
| Assets, Projects, Investments and Stock | Their inspected module DB schemas expose business records and transactional outboxes, but no dedicated module-wide `*_audit` table was identified in those schema files. | Domain state and emitted business facts; Stock also has selected route-level use of the shared tenant audit adapter. | Absence of a dedicated audit table in these DB schema files is not proof of no actor/provenance evidence elsewhere. Continue route/service/migration/test review before classifying any workflow as unaudited. |

**Important distinction:** an outbox row proves that a producer durably intended to deliver a business fact; an inbox row proves that a receiver durably accepted/persisted that fact; an approval/decision row proves a domain decision; a creator column identifies a record creator. These are different evidence types. None should be relabelled as a universal audit event merely because it contains an actor or timestamp.

**Current architectural conclusion:** separate authoritative stores are already the reality and are acceptable. The remaining work is to define common typed references and a traversal/read contract across them, preserve each owner's integrity guarantees, identify gaps honestly, and avoid turning the Books tenant audit logger into an indiscriminate central write path. #1103 owns the common audit/provenance contract and cross-store traversal; this catalogue owns the source-backed producer/consumer map.

Source reviewed: `src/app.js`, `src/models/auth/audit.js`, `src/models/ledger/audit-chain.js`, `src/models/core/audit.js`, `src/models/core/db.js`, `src/models/catalog/audit-events.js`, `src/models/catalog/audit-archiver.js`, `apps/receivables/db.js`, `apps/receivables/service.js`, `apps/payables/db.js`, `apps/payables/service.js`, `apps/tax/db.js`, `apps/tax/service.js`, `apps/treasury/db.js`, `apps/treasury/service.js`, `apps/loans/db.js`, `apps/loans/app.js`, `apps/leasing/db.js`, `apps/leasing/rbac.js`, `apps/payroll/db.js`, `apps/payroll/app.js`, and the inspected Assets/Projects/Investments/Stock module schemas. No tests were executed for this source/documentation review.


### 11.26.10 Trace propagation across Books and operational module adapters

The shared outbox has a common trace-context wrapper, but trace propagation is still adapter-specific:

- `packages/shared-outbox/index.js::dispatchSharedOutbox` captures an active request trace when one exists. A detached worker can create a trace in the application's configured store only when its caller passes `requestTracing` and, when no active parent exists, server-resolved `traceContext`.
- The built-in Books delivery adapter sends the captured trace ID as `X-Trace-Id`; the receiving Books request creates its own local trace and retains the incoming ID as `upstreamTraceId`.
- The custom Payroll→Leasing adapter in `apps/payroll/acknowledgement-dispatcher.js` sends `X-Request-Id` but not `X-Trace-Id`. Its detached 30-second tenant poller does not pass `requestTracing` or an explicit parent `traceContext`; its trace spans cannot be assumed to reach the configured durable trace store.
- The custom Treasury→Leasing provider-remittance adapter in `apps/treasury/remittance-outbox-dispatcher.js` likewise sends `X-Request-Id` but not `X-Trace-Id`. It does not configure an explicit detached tracing context in its dispatcher options.
- Therefore a receiving Leasing request on either operational adapter creates a local trace without a persisted upstream trace link to the producer's delivery trace. The durable event/inbox identities remain available and must be the audit join; trace IDs are supplementary.
- The current code search found the explicit `X-Trace-Id` transport header in the generic Books adapter, not in these custom operational adapters. This does not imply that every other producer path is fully verified; each adapter and detached worker still needs an explicit disposition.

**Required conformance rule:** every cross-process adapter must either propagate a validated upstream trace ID and link its receiver trace, or document why that hop is intentionally not trace-linked. Detached workers must use the configured application tracer and server-resolved tenant/actor/module context; a fallback in-memory tracer is not sufficient evidence of durable cross-process observability. Neither rule replaces durable business audit identifiers.

No tests were executed for this source/documentation review.


### 11.26.11 Books control-account reconciliation: caller coverage, result semantics and scope

The Books reconciliation path is a query/verification relationship, not a shared reconciliation database. The owning module calculates its own subledger evidence; Books obtains that evidence, compares it with Books-owned GL control-account balances and owns the tie-out result.

**Books orchestration path**

- GET /api/v1/reports/control-account-tie-out delegates to computeControlAccountTieOut() in src/models/ledger/control-accounts.js.
- The engine selects active control accounts for the requested Books ledgerId, groups them by canonical owner module, calls the injected fetchSubledgerBalances adapter once per owner, and matches returned rows by controlAccountRole.
- src/app.js::fetchSubledgerBalances currently has explicit branches for Leasing (entry.lease), Receivables (entry.books.ar), Loans (entry.loan), Treasury (entry.treasury) and Investments (entry.investments). It returns null for other owner keys.
- Ten satellite app paths expose GET /api/v1/reconciliation/control-balances: Leasing, Loans, Stock, Payroll, Treasury, Receivables, Payables, Assets, Projects and Investments. Tax has no such endpoint and no established control-account role in the inspected source; it is not automatically a missing subledger.
- The five existing module endpoints without a Books bridge branch are Assets, Payables, Payroll, Projects and Stock. This is the bounded gap already assigned to [#1119](https://github.com/chrissherlock/entry/issues/1119). Endpoint availability must not be represented as Books integration or completed reconciliation.

**Result-state defect and contract mismatch**

The tie-out engine currently emits item statuses including UNLINKED, SUBLEDGER_UNAVAILABLE, IN_BALANCE, TIMING_DIFFERENCE and OUT_OF_BALANCE. However, summary.overallStatus is derived only from whether any item is OUT_OF_BALANCE. An item that is UNLINKED or SUBLEDGER_UNAVAILABLE does not prevent the overall summary from reporting IN_BALANCE. That is not evidence of a successful tie-out and must be corrected within the #1119 reconciliation status/contract work before the report is relied upon.

There is also a vocabulary mismatch: docs/api/books-v1.md describes PENDING_OUTBOX and MODULE_UNREACHABLE, while the current engine emits TIMING_DIFFERENCE and SUBLEDGER_UNAVAILABLE (plus UNLINKED). The documentation and implementation do not yet describe one canonical status model.

The engine matches a returned balance by role but does not validate the response's asOfDate, ledger/entity scope or module identity against the request before accepting the amount. The query contract therefore needs explicit request/response scope and freshness validation; a correct role label alone is insufficient.

**Source-level endpoint and scope observations**

| Owner | Current source behaviour | Catalogue disposition |
|---|---|---|
| Leasing | enterprise-service.js::getControlBalances filters active contracts by optional entityId and ledgerId, then uses the latest schedule as of the requested date. The Books in-process branch supplies ledger ID and module GUID but not entity ID. The remote branch sends ledger ID and request ID, but omits entity ID and module GUID. | PARTIAL: scope capability exists, but Books adapter paths do not pass the complete scope consistently. |
| Receivables | service.js::getControlBalances reconstructs dated posted invoices, debit/credit memos, receipt applications and write-offs, filters by ledger ID and requires Books to supply the configured AR control-account code. | IMPLEMENTED query path, but still requires end-to-end verification of returned scope and failure/recovery behaviour. |
| Loans | getLoanControlBalances reads all loan facilities and their schedules; its current signature accepts as-of date and module GUID, not ledger ID. The Books branch likewise does not pass ledger ID. | PARTIAL / SCOPE NOT VERIFIED; do not treat the returned amount as a ledger-scoped tie-out. |
| Treasury | service.js::getControlBalances totals daily cleared/ledger balances across listAccounts() and pending outbox rows; it accepts as-of date and module GUID but no ledger/entity scope. The Books branch does not pass ledger ID. | PARTIAL / SCOPE NOT VERIFIED. |
| Investments | service.js::getControlBalances requires authorized book/entity and ledger scope, scopes tax lots, disposals and pending events to the same scope/as-of date, and returns scope identifiers. | **VERIFIED (#1126).** Mounted route and Books bridge positive/negative tests pass. |
| Payroll | The route resolves the active Books ledger, filters payroll runs by ledger_id, validates functional currency and delegates to reconcilePayrollObligations. The response includes ledger and entity context. | Endpoint has stronger explicit ledger/currency semantics, but Books currently has no bridge branch; #1119. |
| Payables | service.js::getControlBalances requires authorized book/entity and ledger scope, scopes approved non-reversed invoices and settled or returned payment state to the same scope and as-of date, reports scoped pending outbox net and completeness status, and returns scope identifiers. | **VERIFIED (#1125).** Mounted route and Books bridge positive/negative tests pass. |
| Assets | The route sums active fixed-asset net book value by acquisition date and reports pending outbox count; the query shown does not filter by ledger or entity. | PARTIAL / SCOPE NOT VERIFIED; Books branch absent under #1119. |
| Projects | getControlBalanceReconciliation sums project cost entries by effective date; the query does not filter by ledger and the parsed request does not carry ledger/entity scope. | PARTIAL / SCOPE NOT VERIFIED; Books branch absent under #1119. |
| Stock | The route calls getTotalValuationSummary(), which sums stock-location balances and in-transit transfers without ledger or as-of-date scope. The engine returns totalInventoryCents, but the route reads summary.totalValueCents; the current expression therefore falls back to zero. | PARTIAL / RESPONSE DEFECT AND SCOPE NOT VERIFIED; Books branch absent under #1119. |
| Tax | No /api/v1/reconciliation/control-balances route or canonical control-account role was found in the inspected Tax app. | NOT A SUBLEDGER QUERY GAP on current evidence; do not add Tax by assumption. |

The Loans, Treasury, Assets, Projects and Stock scope observations are source-review findings, not verified runtime outcomes. Their persistence schemas, tenant/book/ledger invariants and existing issue ownership must be reconciled before any new remediation issue is proposed. The Stock response-field mismatch is a direct source-level defect; no tests were executed to quantify its runtime effect.

**Ownership and verification boundary**

- #1119 owns the Books bridge coverage, canonical query contract and fail-closed status/scope semantics for its five missing module branches. It now records the UNLINKED/overall-status defect and the status-vocabulary mismatch.
- #1125 owns Payables' incorrect outstanding-liability calculation and scope.
- #1126 owns Investments' book/ledger scoping and related calculation correctness.
- This catalogue records the remaining endpoint evidence and does not silently claim that the other endpoint calculations are correct.
- No tests were executed during this source review. Endpoint presence, successful HTTP response and role-name matching are not substitutes for ledger/entity/date/currency validation or end-to-end tie-out evidence.

Source reviewed on security/1104-cross-module-trust-inventory: src/app.js::fetchSubledgerBalances; src/models/ledger/control-accounts.js::computeControlAccountTieOut; src/controllers/reports.js; apps/leasing/enterprise-service.js::getControlBalances; apps/receivables/service.js::getControlBalances; apps/loans/outbox-dispatcher.js::getLoanControlBalances; apps/treasury/service.js::getControlBalances; apps/payroll/app.js; apps/payables/app.js; apps/assets/app.js; apps/projects/service.js::getControlBalanceReconciliation; apps/stock/app.js; apps/stock/warehouse-engine.js::getTotalValuationSummary; apps/investments/service.js::getControlBalances; apps/tax/app.js. No tests executed.

### 11.26.12 Audit writer and operational-adapter refinement — 2026-12-29

A focused follow-up source pass refined the distinction between shared audit availability, domain-owned evidence and actual end-to-end propagation.

**Audit writers and durable cross-store references**

- The Books governance-audit bridge is a concrete example of multiple authoritative stores with a durable link: Books persists an immutable governance event and delivery intent in its own governance outbox; the shared dispatcher delivers the envelope to the ERP governance receiver; the receiver persists its ERP audit record and receipt; Books records the returned `receiptRef` and `auditLogId` only after acknowledgement. The stable `sourceEventId`, payload hash and receipt identifiers allow the two stores to be related without sharing a database or treating the delivery trace as the audit record. This is a specific governance workflow, not proof that all module audit events use the same bridge.
- **Contract implementation coupling:** The Books producer side has three direct imports from the ERP receiver implementation: `src/models/ledger/governance-audit-outbox.js` imports `GOVERNANCE_AUDIT_TARGET_KINDS`, `GovernanceAuditError`, `computeGovernanceEnvelopeHash()` and `validateGovernanceAuditEnvelope()`; `src/models/ledger/control-account-role-mutations.js` and `src/models/ledger/ledger.js` also import `GOVERNANCE_AUDIT_TARGET_KINDS`. The ERP receiver imports the pure Books `getCanonicalRoleDefinition()` lookup. The stores and delivery path are durable and traceable, but the shared envelope contract is physically owned by one consumer and imported by the other. #1131 owns moving the authoritative schema/hash/validation contract into the canonical registry/shared contract layer so Books and ERP consume it without a producer→receiver implementation dependency; #1045 continues to own canonical Books role-definition semantics.
- The shared `resolveAudit` adapter is injected into satellite app composition, but direct app-entrypoint use remains selective: the inspected direct consumers are legacy Leases, Loans, Stock and Payroll, and those uses are selected route workflows rather than evidence of complete module coverage. The other module entrypoints did not show a direct call to this adapter in the inspected source. Their domain-specific records and other actor evidence must therefore be assessed on their own terms; injection alone is not audit coverage.
- Receivables has a separate durable `ar_operational_audit` writer. Its records can carry actor type/ID/label/role/duty, action, subject, ledger/entity, optional source outbox row ID, request ID, trace ID, reason and before/after values. The source contains multiple audit call sites, including some that explicitly link the emitted AR outbox row. The audit schema and outbox schema are separate records; this pass does not establish that every AR mutation has an audit row, that every row has an outbox link, or that all writes are transactionally coupled. Those remain #1103 verification requirements.
- Leasing approval logs, Loans statement-interest audit rows, Tax assessment/period decisions, Treasury statement/remittance decisions, Payables actor fields and Payroll run/obligation evidence remain distinct domain records. Their names or actor columns do not automatically make them equivalent to a general-purpose audit event. Assets, Projects, Investments and Stock still require complete service/route/migration call-site coverage before any claim of absent or complete audit coverage.

**Operational trace propagation — confirmed adapter-specific gap**

- The generic shared outbox delivery path supplies `X-Trace-Id` through its built-in Books adapter. Shared lifecycle reuse alone does not add that header to a custom `deliveryAdapter`.
- The Payroll→Leasing acknowledgement adapter explicitly sends content type, idempotency key, entity ID, ledger ID, request ID and its signed module proof, but not `X-Trace-Id`. Its production wrapper also does not pass `requestTracing` or a detached `traceContext` into `dispatchSharedOutbox`. The Payroll 30-second tenant poller invokes that wrapper without tracing options.
- The Treasury→Leasing provider-remittance adapter likewise sends request/idempotency/scope headers and a signed module proof, but not `X-Trace-Id`; its dispatcher does not accept or pass `requestTracing` or `traceContext`.
- Treasury's separate Books-facing dispatcher does accept `requestTracing`, and other module service dispatchers expose tracing options. For detached dispatches, the caller still has to supply the configured application tracer and a server-resolved context; merely exposing an option is not proof that every route/worker supplies it.
- These findings refine, rather than change, §11.26.10: durable event/inbox identifiers remain the audit join; the two Leasing-facing operational adapters lack the trace hop link and should be corrected under #1129. Do not solve this by making trace storage authoritative or mandatory for business persistence.

**Disposition:** Audit storage remains distributed by domain, with common lineage and queryability as the requirement. The source inventory is still PARTIAL. No tests were executed in this source/documentation pass.

### 11.26.13 Trace-store deployment and resilience test-coverage reconciliation — 2026-12-29

The source and existing test inventory were reconciled against the outstanding trace-store verification questions in §11.26.5. This section distinguishes confirmed source behaviour from tests that have merely been inspected.

**Deployment and ownership**

- Catalog construction attempts to create a durable `traces.db` by default using the resolved trace-store limits. If construction throws, Catalog logs a warning and continues without a durable trace store; `createApp()` then creates a request tracer with its bounded in-memory cache.
- `createApp()` prefers an explicitly injected `options.traceStore`; otherwise, in Catalog-managed mode, it uses `catalog.traceStore`.
- Single-database mode has no default durable trace store in the inspected composition. It uses bounded in-memory tracing unless a store is explicitly injected.
- `disableTraceStore: true` is an explicit Catalog option for fixtures that do not exercise persistence. It is not evidence that unexpected store-construction failure has been tested.

**Shutdown ownership**

- In Catalog-managed mode, Catalog owns the durable trace store. `app.closeAll()` does not close it; `catalog.closeAll()` closes it after app shutdown.
- In single-database mode, if a durable trace store is explicitly injected, `app.closeAll()` closes that store.
- The previous wording that both app and Catalog close the same Catalog-owned store was incorrect for the inspected source and is superseded by this ownership statement.

**Worker lifecycle observed in source**

- A worker `error` or unexpected exit marks the worker unavailable, accounts for queued/in-flight events as failed, clears pending work and settles flush waiters.
- Later `recordEvent()` calls are rejected/dropped while that worker remains unavailable. No automatic worker restart was identified.
- A worker-reported batch `write-error` increments failed-event accounting and allows dispatch to continue; it is not the same state transition as a worker crash. No automatic replay of a failed batch was identified.
- `close()` waits for queued work where possible and terminates a worker already marked failed. A forced process termination can still lose queued diagnostic events.
- This is an intentional diagnostics fail-open boundary for business operations, not a durability guarantee for audit evidence. Missing traces must never be interpreted as proof that no business action occurred.

**Initial test inventory — inspected on 2026-12-29 before #1139 implementation**

| Test | Existing coverage | Remaining limitation |
|---|---|---|
| `test/integration/core/request-trace-store.test.js` | Initial coverage: durable persistence, tenant filtering, pruning, retention, bounded queue, correlation, migration and trace-ID normalization. | Initial gap: no deterministic worker `error`/unexpected-exit injection. Addressed by #1139 tests below. |
| `test/integration/core/request-tracing-store.test.js` | Worker-backed traces are immediately visible in the in-process cache before durable flush; detached background work creates and persists a trace when no HTTP context exists. | Does not prove every production module worker passes the configured tracer/context. |
| `test/unit/shared/request-tracing.test.js` | In-memory retention, upstream/W3C correlation, tenant/request search, redaction, asynchronous span restoration, concurrency isolation and fallback when the store's record operation fails. | Exercises request-tracer fallback, not an actual trace-store worker crash or process termination. |
| `test/integration/catalog/catalog-trace-store-option.test.js` | `disableTraceStore: true` leaves `catalog.traceStore` null and does not create `traces.db`. | Initial gap: default construction, fallback and app ownership. Addressed by #1139 tests below. |
| `test/integration/catalog/request-tracing-auth.test.js` | Initial coverage: Catalog-wide versus tenant-scoped search/detail/export access and sanitised bundles. | Initial gap: partial/throwing related reads and explicit diagnostic-versus-audit limitation. Addressed by #1139 tests below; audit-history traversal remains owned by #1103. |

**Tenant-scoped related-trace path observed in source**

- The export route passes the authenticated tenant's server-resolved `activeSlug` to `requestTracing.findRelatedTraces()`.
- It then filters the retrieved related trace details again against that same tenant slug. The selected trace is also rejected as not found if its tenant does not match.
- When the durable store becomes unavailable, the request tracer falls back to its local in-process trace cache. Related-trace lookup and the export route retain the tenant filter on that local path.
- This establishes the source-level tenant filter on both durable and local-cache paths. #1139 now proves that partial related rows, throwing detail reads and throwing related-query reads preserve the authenticated tenant filter. It does **not** prove that traces held only by other workers remain available during partial store failure; cross-process availability/traversal remains a separate open question.

**Verification outcomes — #1139**

1. **Worker lifecycle — VERIFIED.** The injected Worker-compatible test double exercises worker `error`, unexpected `exit` (including an exit following `error`), in-flight plus queued event accounting, flush settlement, later-record rejection, close/termination and batch `write-error` continuation.
2. **Catalog and single-database deployment — VERIFIED.** Tests prove default durable-store construction at the Catalog's resolved `traces.db` path, propagation of resolved limits, fail-open fallback when construction throws, Catalog ownership across app shutdown, single-database in-memory default, and app closure of an explicitly injected store without closing the caller-owned Books DB.
3. **Tenant-safe related trace reads — VERIFIED.** Partial related-row results, a throwing detail read and a throwing related-query read all preserve authenticated tenant filtering. The export explicitly states that missing diagnostic traces are not evidence that a business action did not occur or that durable audit history is absent.
4. **Audit independence — VERIFIED at the diagnostics boundary.** The API and documentation distinguish best-effort trace storage from authoritative business/audit records. Traversal and durability of those distributed audit records remain owned by #1103; trace propagation remains owned by #1129.

**Executed evidence:** On PR head `89be9e547967b7891be755b825d23922fa392284`, CI's per-file diagnostic command passed both affected files:
- `node --test --test-skip-pattern="PDF text-layer extraction|Tesseract OCR" --test-reporter=spec test/integration/core/request-trace-store.test.js` — PASS.
- `node --test --test-skip-pattern="PDF text-layer extraction|Tesseract OCR" --test-reporter=spec test/integration/catalog/request-tracing-auth.test.js` — PASS.
The exact CI command is executed with a 90-second timeout by `scripts/ci-diagnose-test-files.sh`. ESLint, browser smoke, PDF/OCR and dependency-audit checks also passed.

**Full-suite CI limitation:** [CI run #52530248008](https://github.com/chrissherlock/entry/actions/runs/52530248008) remains red because the four full-suite shards reproduce the same 18 failing test cases found on base `main` at [CI run #52524376153](https://github.com/chrissherlock/entry/actions/runs/52524376153), with no additional failing test names on this branch. Fifteen test files fail in the isolated diagnostic summary on both base and PR. These existing failures are outside #1139 and are not represented as passing CI.

**Disposition:** All eight #1139 acceptance gates are VERIFIED by focused exact-head test evidence. The repository-wide baseline test failures remain visible and are not silently waived or attributed to this PR. #1103 retains audit traversal/durability; #1129 retains cross-module propagation.

### 11.26.13 implementation and verification result — 2026-12-30

The deterministic trace-store verification package was reconciled onto current `main` and merged through [PR #1176](https://github.com/chrissherlock/entry/pull/1176), commit `5646476c46dd8eb6704e214c9409d324b9cfcfd5`. The stale original [PR #1140](https://github.com/chrissherlock/entry/pull/1140) was closed as superseded and was not merged. All eight #1139 acceptance gates are VERIFIED.

- `createTraceStore()` accepts an optional `workerFactory` seam. Production continues to construct the standard Node `Worker`; tests use a controlled Worker-compatible event emitter without global monkey-patching or timing-based failure simulation.
- `test/integration/core/request-trace-store.test.js` injects worker `error`, unexpected `exit`, and batch `write-error` while work is pending. It asserts exact-once failed-event accounting, queue clearing, flush settlement, worker availability, later-record rejection, close/termination and continued processing after an ordinary batch write error.
- Catalog construction accepts an optional test-only `traceStoreFactory`, defaulting to the production `createTraceStore`. Integration cases cover default durable-store creation, construction-failure fallback to in-memory diagnostics, Catalog ownership across app shutdown, single-database injected-store closure and single-database in-memory default.
- Tenant-scoped export cases inject partial related-trace results, throwing detail reads and throwing related-trace reads; the tests assert that only the authenticated tenant's traces appear and that the bundle retains its best-effort storage limitation.
- `docs/request-tracing.md` records worker crash versus batch-write-error semantics, the absence of automatic restart/replay, deployment-specific ownership and the rule that missing diagnostic traces are not evidence of missing business/audit history. `src/app.js` includes that distinction in trace-export storage-loss limitations.

**Verification status:** Reconciled PR #1176 exact-head CI [run #52698501580](https://github.com/chrissherlock/entry/actions/runs/52698501580) passed all 20 jobs. Companion stress run [#52698501603](https://github.com/chrissherlock/entry/actions/runs/52698501603) passed both 20-repetition jobs. The Catalog integration shard reported 47 passed, 0 failed; Playwright reported 6 passed. Post-merge `main` CI [run #52698616668](https://github.com/chrissherlock/entry/actions/runs/52698616668) passed all 20 jobs. The earlier baseline-failure comparison above is historical evidence from the superseded PR #1140, not the final merge gate.

### 11.26.14 Treasury → Leasing bank-evidenced provider-remittance walkthrough

The provider-remittance path is implemented in the reviewed branch. It is a distinct Treasury-to-Leasing operational event, not a Books ledger-event delivery and not a Payroll deduction acknowledgement. The previously open implementation work is tracked by closed #556 and #585.

**1. Treasury settlement evidence and source records**

- `settleProviderRemittance()` runs inside a Treasury database transaction. It requires a released payment, exact entity/ledger match, matched bank statement line and Treasury transaction, correct source bank account, payment type/sign/amount/currency, matching release reference and beneficiary, and a cleared/posted Treasury transaction with persisted positive Books ledger-event and journal-entry IDs.
- It verifies that allocation rows sum exactly to the payment amount and match entity, ledger, currency and provider. It hashes a settlement evidence bundle containing payment/release identity, bank import/line, parsed-record and file hashes, transaction, external reference, amount/currency/value date, Books event/journal IDs and allocation evidence.
- It writes `treasury_payment_settlements` with `settled_by`, timestamp, evidence digest and evidence JSON; updates the payment and statement-line state; then inserts one `treasury_remittance_outbox` row per allocation and links each allocation to its local outbox row. These writes are in the same Treasury transaction.
- The immutable event envelope carries schema version, producer `entry.treasury`, entity/ledger scope, stable `eventId` and idempotency key, plus payment/allocation, agreement/profile/deed/component, amount/currency, provider/invoice references, bank evidence IDs/digest and the separate Books ledger-event/journal IDs. It does not carry a typed initiating-principal assertion or a trace ID.

**2. Signed delivery and Leasing receiver**

- Treasury uses the shared outbox lifecycle with a custom operational adapter, not the Books `/api/v1/ledger-events` adapter. Before delivery, it validates the persisted event type, producer, scope, source event ID and idempotency key.
- `employeeVehicleEventSignatureKey()` hashes the canonical full event envelope together with entity and ledger scope. The adapter sends the idempotency, entity, ledger and request-ID headers plus the first-party module HMAC. The HMAC is payload-and-scope-bound for this event contract, but its outer dispatch proof still uses the shared first-party dispatch secret; it does not create per-module cryptographic isolation.
- The Leasing machine-to-machine route verifies the Treasury producer proof, requires the idempotency header to match the envelope, and passes the authenticated entity/ledger context to the domain service. The receiver independently checks schema version, producer/event ownership, scope, agreement/profile/deed relationship, agreement dates, financier/provider identity and reference, payload hash, idempotency and allocation uniqueness before inserting the immutable inbox record.
- The Leasing inbox stores the producer event ID, idempotency key, payload hash, producer, tenant/ledger, payment and Books IDs, agreement/profile/deed/component, amount/currency, provider references, bank evidence references/digest and payload/evidence. It does not store the Treasury local outbox row ID, initiating actor, request ID or trace ID.
- The producer's `source_event_id` is the stable event ID echoed by Leasing as its inbox `event_id`; Treasury also stores the acknowledged Leasing event ID in `leasing_event_id`. The local Treasury outbox row ID remains a separate identity. Books ledger-event and journal-entry IDs are separate again and refer to Treasury's bank-cash posting, not a second Leasing journal.

**3. Acknowledgement, retry, reversal and recovery**

- The adapter accepts success only when Leasing returns the expected event ID. The token-fenced persistence callback records that acknowledgement and changes the allocation from `SETTLED` to `ACKNOWLEDGED` in the same local completion transaction.
- A lost HTTP response after Leasing commits is covered by the integration test: retry with the same idempotency key returns the existing Leasing inbox event, leaves exactly one inbox row and allows Treasury to persist the acknowledgement.
- Reversal is a new bank-evidenced event. Treasury requires an acknowledged original allocation, matched/cleared bank return and separate Books event/journal acknowledgement; it prevents reversal beyond the unreversed amount. The reversal envelope links the original Leasing event and allocation and carries reason and its own bank/Books evidence. Leasing stores an immutable reversal inbox row referencing the original event. Partial reversals are supported; Treasury marks the allocation `REVERSED` only after every partial reversal is acknowledged by Leasing.
- Manual dead-letter replay is entity/ledger scoped, requires actor and reason, retains the original source event ID/idempotency key/payload, and writes an immutable replay record with prior attempts, actor and reason.

**4. Audit and traceability gaps**

- Treasury's settlement, allocation, reversal and replay records provide durable domain evidence and join keys. The settlement/reversal/replay actor fields are populated by the HTTP routes from `req.user.username` (or the fallback `operator`); they are not a typed immutable principal/actor assertion. The event envelope and Leasing inbox do not preserve that actor. #1102 must establish initiating-principal continuity and #1103 must define how this domain evidence joins the common audit history.
- Treasury outbox has a request-ID field, and the adapter sends `X-Request-Id`, but it does not send `X-Trace-Id`; the Leasing inbox does not persist request or trace IDs. Cross-store lineage therefore relies on durable payment/allocation/source-event/acknowledgement/Books IDs, not tracing. #1129 owns propagation; diagnostics are supplementary.
- The current Treasury/Leasing integration test exercises the real Leasing HTTP receiver and Treasury dispatcher, including timeout-after-commit replay and partial reversal. In the scenario, Books acknowledgement IDs are seeded onto the Treasury transaction rather than created by a live Books delivery within the same test. The Treasury service tests separately prove that remittance settlement is blocked until those Books IDs exist. This is strong boundary coverage, but not one single end-to-end test from Books posting through bank evidence and Leasing acknowledgement.

**5. Current source/documentation reconciliation**

- #556 and #585 are closed and the current Treasury/Leasing module specifications describe the implemented producer/receiver.
- The ADR-0008 current-state addendum, ADR-0018 implementation-status paragraph and `src/models/shared/domain-ownership.js` still contained stale text saying no Treasury producer/receiver existed or omitting the Treasury events. Those records are corrected in this update; historical pre-migration descriptions remain identified as history.

**Disposition:** The operational event and bank-evidence checks are implemented; the durable chain is traversable through stable business identifiers, without a single shared audit database. Typed actor provenance and explicit trace propagation remain gaps owned by #1102/#1103/#1129. No tests were executed in this source/documentation pass.

### 11.26.15 Treasury provider-remittance Books-posting prerequisite — resolved by #1133

**Resolution (2027-01-02):** The provider PAYMENT Books-posting gap described below was implemented under #1133. Supported statement-backed paths now emit `TREASURY_PROVIDER_PAYMENT_POSTED`, Books posts the fixed provider-payment journal using a required per-ledger debit posting rule and the mapped Treasury bank control account, Treasury persists real Books event/journal identifiers and `settleProviderRemittance()` consumes them. The historical findings remain below for traceability. Provider return bank `RECEIPT` cash posting remains a separate Treasury receipt contract.

The previous section confirms that the signed Treasury→Leasing operational adapter and Leasing inbox are implemented. A further source-to-route check found that this does **not** yet prove the full payment→Books cash posting→Leasing remittance workflow is reachable through the current app API.

**Required by the provider-remittance service**

- `settleProviderRemittance()` refuses to emit the Leasing operational event unless the matched Treasury transaction is already `CLEARED` and `POSTED`, with positive `books_ledger_event_id` and `journal_entry_id` values.
- The function itself does not call Books or create those identifiers; it only reads them from the Treasury transaction and then writes the settlement evidence and operational remittance outbox.

**Current transaction creation/posting paths inspected**

- The public `POST /api/v1/transactions` route calls `recordTransaction()` without exposing its internal `allowCleared` or `emitOutboxEvent` options. It cannot be used by a caller to self-assert a cleared/Books-posted payment.
- The public statement-line create route calls `createTransactionFromStatementLine()`. That method marks the transaction/line matched and calls `enqueueStatementBackedEvent()`; the latter emits Books events only for `FEE` and `INTEREST_CREDIT`. It returns no event for `PAYMENT`.
- The generic `recordTransaction()` event map supports opening, fee, interest and internal transfer event types; it has no dedicated provider-payment event. Its fallback is `TREASURY_TRANSFER_SETTLED`, which ADR-0016 and ADR-0027 reserve for internal Treasury asset transfers and explicitly prohibit as a shortcut for a liability/customer settlement.
- `settlePayablesPaymentWithBankEvidence()` is a separate supplier-AP workflow requiring a canonical Payables handoff and independent match approval. It posts `TREASURY_AP_PAYMENT_SETTLED` through an injected Books callback and stores the Books settlement identifiers on `treasury_payables_handoffs`; its local transaction projection updates `journal_entry_id` but not `books_ledger_event_id`. No production Treasury app route invoking this method was found in the inspected route/call graph, and it is not the provider-remittance service path.

**Test evidence and limitation**

- `test/integration/modules/treasury/statement-import-reconciliation.test.js` directly updates `treasury_transactions` with `reconciliation_status = 'POSTED'`, `books_ledger_event_id` and `journal_entry_id` before calling `settleProviderRemittance()`.
- `test/integration/modules/leasing/employee-vehicle-payroll-events.test.js` does the same in its Treasury→Leasing timeout/replay/reversal scenario. Those tests verify the post-Books-evidence remittance boundary, but they seed the prerequisite identifiers with SQL; they do not demonstrate a supported production API path that generates them for a provider PAYMENT transaction.
- The Treasury module specification requires the Books-posted Treasury transaction as a prerequisite, but the inspected production route graph does not show how a PAYMENT transaction obtains that state.

**Classification:** PARTIAL — the operational producer/receiver, scope validation, immutable evidence, retry/replay and reversal mechanics exist; the upstream Books-posting prerequisite for the provider-payment transaction is not source-verified as reachable. Do not mark Treasury→Leasing fully VERIFIED or describe #556 closure as proof of the entire settlement chain.

**Follow-up disposition:** Tracked in [#1133 — Connect Treasury provider payments to authoritative Books posting](https://github.com/chrissherlock/entry/issues/1133), a bounded child of #1041. The issue owns the provider PAYMENT→Books accounting/acknowledgement prerequisite and the real production-boundary test; it does not replace the existing Treasury→Leasing operational adapter. Do not reuse `TREASURY_TRANSFER_SETTLED`; do not treat the operational Leasing event as a Books journal; and do not relax the requirement for bank evidence or authoritative Books acknowledgement. No tests were executed in this source/documentation pass.

### 11.26.16 Treasury → Books cash-posting and acknowledgement lineage

The standard Treasury→Books outbox path provides a durable posting chain for supported event types. It is separate from the Treasury→Leasing operational remittance adapter in §§11.26.14–15.

**Standard shared-outbox path**

- Treasury creates `treasury_events_outbox` rows in the same local transaction as the relevant bank/cash state change. The outbox row carries stable idempotency, aggregate/transaction ID, entity/ledger, effective date, event type and payload; delivery records request ID and response evidence.
- `dispatchTreasuryOutbox()` uses the shared lifecycle and the Books adapter. The Books adapter sends the signed `entry.treasury` producer proof, entity/ledger, idempotency and request IDs, and forwards `X-Trace-Id` when an active trace context exists. The authenticated Treasury dispatch route executes within the request trace context; detached callers would need to supply a tracing context explicitly.
- Books validates the producer, event contract and accounting scope, then returns distinct positive `eventId` and `journalEntryId`. The shared Books adapter rejects a 2xx response without both.
- The fenced acknowledgement transaction stores the Books event and journal identifiers on the Treasury outbox row (the shared lifecycle adds the ledger-event ID column where needed) and runs Treasury's `onPosted` projection. For transaction-backed events, `treasury_transactions` is updated with `reconciliation_status = 'POSTED'`, `books_ledger_event_id` and `journal_entry_id`. For `TREASURY_AR_RECEIPT_SETTLED`, the same acknowledgement callback also marks the exact statement line settled, guarded by the source AR receipt event ID.
- The Treasury outbox schema has a durable request ID but no dedicated trace-ID column. The Books-side diagnostic trace can carry the inbound trace ID, but durable audit traversal must use the Treasury outbox row, transaction/statement-line IDs, Books event ID and journal ID.

**Representative end-to-end evidence**

- `test/integration/cross-module/posting-rules-engine.test.js` exercises a real Treasury→signed shared outbox→Books API path for `TREASURY_AR_RECEIPT_SETTLED`, using a real imported CSV statement line rather than a fabricated Treasury event payload.
- The test creates the source AR receipt in Books, imports and matches the bank statement line in Treasury, emits the fixed AR settlement event, dispatches it to the actual Books server, then verifies the Treasury statement line is `SETTLED`, the Treasury transaction is `POSTED`, and the Books journal ID is persisted. This is stronger than the isolated fake-fetch Treasury dispatcher test.
- The generic Treasury dispatcher tests separately cover valid two-ID acknowledgements, permanent rejection/dead-lettering, concurrent claim exclusion and stale-worker fencing. They use a fake destination response and are not substitutes for the real Books integration test.

**Other Treasury→Books contract shapes**

- `TREASURY_TRANSFER_SETTLED` is reserved for internal Treasury asset-to-asset transfers. ADR-0016 and ADR-0027 explicitly prohibit reusing it for AR receipt or supplier liability settlement.
- `TREASURY_AP_PAYMENT_SETTLED` / `TREASURY_AP_PAYMENT_RETURNED` use a separate Treasury service method with an injected `booksEventPoster` callback and a three-ID Books acknowledgement (event, journal and settlement-register IDs). The method requires a canonical Payables handoff and independent statement-match approval. In the inspected call graph, the method is present in the service and integration tests but no production Treasury app route/caller was found; #1042 retains the Treasury–Payables settlement/return callback gap.
- The provider-remittance precondition gap in §11.26.15 is resolved by `TREASURY_PROVIDER_PAYMENT_POSTED` (#1133). Statement-backed provider PAYMENT paths now emit a Books event; non-provider PAYMENT transactions still do not represent a provider payment.

**Disposition:** Treasury→Books is VERIFIED for supported generic event paths, AR settlement and provider PAYMENT posting. Keep event-specific producer reachability separate from adapter correctness. See `docs/adr/0039-provider-payment-posting-across-treasury-and-books.md`.

### 11.26.17 Payroll → Leasing actual-withholding acknowledgement walkthrough

This is a separate operational path from Treasury provider remittance and from Payroll's Books journal posting.

**Producer and local durable lineage**

- The canonical Novated deduction acknowledgement is created by `createPayrollRunFromCalculationBatch()` after Books returns a committed payroll journal. It iterates only the applied deduction facts for the posted calculation batch; the event records the actual withheld amount, not the requested deduction or a calculation-only amount.
- The event envelope contains schema version, producer `entry.pay`, stable `eventId`, idempotency key and payload fields for payroll run, payroll line, committed Payroll journal entry, agreement/profile/deed/employee, deduction component, amount/currency, effective/pay dates, source reference and evidence.
- The envelope and immutable `payroll_acknowledgement_outbox` row are inserted in the same Payroll database transaction as the completed payroll-run projection and calculation-line links. The outbox has a durable request ID, response JSON, attempt/lease/retry/dead-letter state and immutable payload/no-delete triggers; it has no trace-ID or actor column.
- The Payroll run row stores `created_by_user_id` and `created_by_username`; the Payroll API also writes a `payroll.calculation_batch_post` audit record with the authenticated actor and run/journal references. The event's `payrollRunId` and `payrollLineId` allow the Leasing inbox event to be traversed back to the Payroll run, posting operation, calculation batch and local actor/audit evidence. The outbox/audit rows do not currently store a direct acknowledgement-event/outbox ID link.
- The legacy `POST /api/v1/runs` path is a separate posting path and does not create Novated acknowledgement envelopes in the inspected implementation. The current calculation-batch post route is the path that produces actual applied deduction acknowledgements.

**Signed delivery and receiver**

- Payroll's custom dispatcher uses the shared outbox lifecycle for leases, retry/backoff, dead-lettering and acknowledgement fencing, but its destination adapter sends request ID, entity/ledger scope, idempotency key and signed `entry.pay` producer proof without `X-Trace-Id`. The worker wrapper does not accept or pass a detached tracer/context.
- The Leasing `POST /api/v1/employee-vehicle/payroll-deduction-events` route authenticates the machine caller using the first-party module HMAC rather than an interactive user session. The HMAC input is derived from the canonical full event envelope plus entity/ledger scope; the receiver also requires the idempotency header to match the signed envelope.
- The Leasing service independently validates agreement/profile/deed/employee identity, entity/ledger ownership, agreement dates, event schema, payload hash and idempotency. It writes an immutable `employee_vehicle_payroll_deduction_events` inbox row with event ID, payload hash, source module, scope, agreement/profile/deed/employee, component/amount/currency/dates, Payroll run/line/journal IDs, source reference and evidence.
- The Leasing inbox does not store the Payroll outbox row ID, actor, request ID or trace ID. Its `event_id` is the stable producer event ID; Payroll stores the acknowledgement response JSON against the outbox row. The durable join is therefore event ID ↔ acknowledgement response, then payroll run/line/journal IDs ↔ Payroll's source records.

**Failure and test evidence**

- The integration test exercises the real Payroll dispatcher against the real Leasing HTTP inbox, including payload tampering, scope tampering, employee mismatch, idempotency conflict, duplicate replay and proof that the acknowledgement does not create a pool movement or Books journal.
- It deliberately discards the first HTTP response after Leasing commits. The retry with the same idempotency key returns the existing inbox row, the Payroll outbox becomes posted, and exactly one Leasing event remains.
- The separate Payroll calculation-posting tests verify that only applied pre-tax/ECM deductions create acknowledgement outbox rows and that the rows are created with the completed run projection. The two test groups do not form one single test that runs a real Payroll calculation, commits the Books journal, delivers to Leasing and then traverses the actor/audit chain end to end.

**Audit and trace gaps**

- The initiating actor is durably retrievable from the Payroll run and Payroll audit via the event's run ID, but it is not included in the signed event envelope or Leasing inbox. The common provenance contract should preserve a verifiable principal reference and distinguish initiating person from immediate Payroll service/dispatcher; #1102 owns that contract.
- The Payroll outbox request ID is sent to Leasing, but no trace ID is propagated and neither outbox nor inbox persists a trace ID. The Leasing request creates its own local trace; there is no durable upstream trace link. #1129 owns propagation.
- The Payroll audit entry identifies the calculation-batch post and run/journal, but does not directly reference each generated acknowledgement outbox/event ID. #1128/#1103 retain complete actor/audit attribution and traversable history.

**Disposition:** PARTIAL — producer, immutable outbox, signed receiver, immutable inbox and timeout-after-commit idempotency are implemented and tested in separate focused suites. The durable chain can be traversed by stable run/line/journal/event identifiers, but direct actor propagation, audit-to-outbox references, trace propagation and a single end-to-end provenance test remain incomplete. No tests were executed in this source/documentation pass.

### 11.26.18 Stock control-balance endpoint response and scope defect

A focused source review of the Stock control-balance route found a response defect that makes the current endpoint unsuitable as a reconciliation source, independently of the missing Books bridge branch tracked by #1119.

**Observed implementation**

- `apps/stock/app.js` exposes `GET /api/v1/reconciliation/control-balances`. It calls `createWarehouseEngine(stockDb).getTotalValuationSummary()`, then reads `summary.totalValueCents` and `summary.itemCount`.
- `apps/stock/warehouse-engine.js::getTotalValuationSummary()` returns `onHandCents`, `inTransitCents` and `totalInventoryCents`; it does not return `totalValueCents` or `itemCount`.
- The route therefore applies `Number(undefined || 0)` to both values and reports a zero `INVENTORY_ASSET` balance and zero active-contract count even when the warehouse engine has valued inventory. This is a direct source-level response-field mismatch, not a runtime test result.
- The same valuation helper sums all `stock_location_balances` and all `IN_TRANSIT` transfer values. Those tables have no `book_id`, `ledger_id` or `entity_id` columns. The endpoint accepts/echoes a module GUID but does not filter the valuation by a requested book, ledger or entity. Its `asOfDate` is used only for the pending-outbox count; the valuation itself is current-state, not as-of-date.
- The Stock module also has a separate `inventory_items` model with `ledger_id`, but this route does not query it. Do not assume the warehouse valuation and ledger-scoped perpetual inventory records are interchangeable; their relationship and authoritative control-account basis need explicit reconciliation.

**Disposition**

- [#1036](https://github.com/chrissherlock/entry/issues/1036) owns the Stock module correction and verification under AC-07. The focused requirement is to make the endpoint return the correct valued balance/count from its authoritative model, or explicitly report that the warehouse model cannot provide a ledger-scoped control balance; it must not silently report zero for missing response fields.
- [#1119](https://github.com/chrissherlock/entry/issues/1119) owns the canonical Books query contract and missing bridge. Its AC-01/AC-02 work must treat the current Stock response as invalid/incomplete, require book/ledger/entity/as-of semantics and reject a fabricated zero or unscoped amount.
- #1109 records the dependency and does not take over Stock implementation or Books bridge ownership.

**Status:** SOURCE DEFECT CONFIRMED; no code changed and no tests executed. The correct authoritative valuation model and scope semantics remain to be established by #1036/#1119.

### 11.26.19 Additional module control-balance scope defects

The source review of the remaining control-balance endpoints confirms four additional scope defects. These are module-owned response corrections, not new Books bridge branches. They matter because a response can be numerically plausible while combining records from a different book or ledger than the Books control account being reconciled.

| Module / owner | Source evidence | Scope defect | Existing owner |
|---|---|---|---|
| Loans | `apps/loans/outbox-dispatcher.js::getLoanControlBalances()` selects every `loan_facilities.id` and sums each facility's latest schedule as of the requested date. `loan_facilities` has a `ledger_id` column. Pending rows are also selected from `loan_events_outbox` by status/date only, despite that table carrying entity/ledger scope. | Neither principal nor pending-outbox totals are filtered to the requested ledger/entity. The function and route accept only as-of date/module GUID. | [#1033](https://github.com/chrissherlock/entry/issues/1033), AC-08.1. |
| Treasury | `apps/treasury/service.js::getControlBalances()` calls `listAccounts()` with no `bookId`; `listAccounts` supports book filtering and `treasury_accounts.book_id` is persisted. The pending `treasury_events_outbox` query is also status/date-only despite entity/ledger columns. The mounted route passes only as-of date/module GUID. | Balances and active-account counts can aggregate accounts from multiple books, and pending amounts/counts can aggregate other entity/ledger scopes. | [#1032](https://github.com/chrissherlock/entry/issues/1032), AC-05.1. |
| Assets | `apps/assets/app.js` sums active `fixed_assets` by acquisition date only. `fixed_assets.book_id` is persisted and unique with asset code, but the endpoint does not accept or apply book scope. | Net book value and active count can aggregate assets from multiple books. | [#1038](https://github.com/chrissherlock/entry/issues/1038), AC-07.1. |
| Projects | `apps/projects/service.js::getControlBalanceReconciliation()` sums all `project_cost_entries` by effective date. Cost entries link to `projects`, and `projects.book_id` is persisted; the query does not join/filter through the owning project book. The route parser supplies as-of date/module GUID only. | WIP and project count can aggregate cost entries from multiple books. | [#1039](https://github.com/chrissherlock/entry/issues/1039), AC-08.1. |

**Shared contract consequence:** #1119 owns the Books query contract and bridge. Its AC-02.1/AC-03.1 must require the caller's actual target scope (book and/or ledger, entity where the module model supports it), verify returned module identity and exact scope, and reject ambiguous or unscoped responses. A module must not silently report a cross-book/ledger aggregate as if it belonged to the requested Books control account. The canonical contract must not invent scope columns that the owning module does not yet model; such a module must report the limitation as unavailable until its model and ownership rules are resolved.

**Status:** Four source-level scope defects confirmed. Module-specific corrections are assigned to existing lifecycle issues; #1119 retains shared query/bridge responsibility. No code changed and no tests executed.

### 11.26.20 Control-account ownership and role-assignment enforcement boundary

The source review found that Books has a canonical role registry and governed role-assignment service, but account control flags and canonical role assignments are not yet one atomic/enforced lifecycle invariant.

**Existing enforcement**

- `src/models/ledger/control-accounts.js::applyControlAccountMigrationV2` installs SQLite triggers that require an `is_control_account = 1` account to have a non-empty `owner_module_key`. The trigger does not require that the owner be assigned a canonical role, that the role's owner match, or that the role mapping be unambiguous.
- `src/models/ledger/ledger.js::createAccount()` and `updateAccount()` allow an Admin-Duty-authorised control account to be created/configured with a canonical module key and optional module GUID. Those operations do not create or require a `control_account_role_assignments` row before the account becomes active.
- The separate `createControlAccountRoleRegistry().validateRoleAssignmentCandidate()` checks canonical role existence, canonical module owner, required/valid module GUID, scope dimensions, same-ledger account, active account, asset/liability type, contra semantics, control-account flag and single-cardinality overlap. The governed mutation service (#611) persists assignments and audit intent. This is strong validation when the assignment API is used, but it is not currently coupled to the account activation/update transaction.
- `computeControlAccountTieOut()` first calls `resolveCanonicalTieOutRole()`, but falls back to `inferControlAccountRole()` when no assignment is returned. `resolveCanonicalTieOutRole()` catches lookup errors and returns null, so the same fallback path can also mask a registry lookup failure. The consumer migration register says heuristic fallback is for unmigrated ledgers, but this source path contains no explicit per-ledger migration-state check before fallback.
- `src/models/ledger/ledger.js::updateAccount()` can change `is_control_account`, `owner_module_key` and `owner_module_guid` without checking for or replacing/deactivating an existing role assignment. `resolvePostingControlAccount()` then reads the persisted assignment and checks account ledger/activity/control/type/contra, but its account lookup does not read or compare the account's current owner key/GUID with the assignment owner. This permits the account metadata and assignment provenance to diverge.
- `src/models/ledger/control-account-role-mutations.js::deactivateRoleAssignment()` requires independent reconciliation attestation when the account has a non-zero posted balance, but does not require a replacement assignment, account deactivation or explicit non-subledger retirement before deactivating the role. A zero-balance account can therefore remain active and marked as a control account with no active role assignment.
- The canonical role catalogue currently defines 13 roles for AP, AR, Treasury, Payroll and Leasing. It does not yet define canonical role IDs for Assets, Projects, Loans, Stock or Investments. The inference template map covers some of those modules but is not a substitute for an approved canonical role definition.
- The canonical catalogue's explicit exclusion register already marks Loan, Inventory, Investment and Project control-role candidates as unverified and defers their admission until module-specific reconciliation/cardinality contracts are accepted. These are deliberate exclusions, not permission to invent roles from chart codes. However, the Assets module specification explicitly identifies `1500` PPE and `1550` Accumulated Depreciation as `entry.assets` control accounts, while the canonical role catalogue does not list Assets in its exclusion register or admit an Assets role. #1045 AC-05 must resolve this specific documentation/registry inconsistency and establish whether the PPE and contra-asset balances require separate canonical roles with explicit cardinality/scope. No role IDs are proposed by this catalogue review.

**Why this matters**

A control account can be active and have an owner module key while lacking a governed role assignment. Tie-out may then infer a role from account code/name and appear linked, rather than exposing a missing/ambiguous role assignment. The account flag, module owner and canonical role assignment therefore represent distinct facts and must be reconciled before a control account is considered reconciliation-ready.

**Ownership and next actions**

- [#1119](https://github.com/chrissherlock/entry/issues/1119) AC-05.1 owns the enforceable Books invariant: every active module-controlled account must have a valid, unambiguous, ledger/scope-correct canonical role assignment, or be explicitly classified as a permitted non-subledger/manual account. Activation, owner changes, role reassignment/retirement and tie-out must fail closed. Any legacy fallback must be explicitly limited to a positively identified unmigrated state; registry errors must not be converted into inference.
- [#1045](https://github.com/chrissherlock/entry/issues/1045) AC-05/AC-06 owns reconciling the canonical role catalogue and module registry against the complete set of module-owned control-account semantics, including determining which of Assets, Projects, Loans, Stock and Investments actually require canonical roles. Do not invent role IDs from account codes.
- Closed design/implementation issues #608/#610/#611 remain the canonical role metadata, read-only registry and governed assignment mechanisms; this finding does not reopen their completed bounded scopes.

**Status:** SOURCE-LEVEL ENFORCEMENT GAP CONFIRMED; the governed assignment mechanism exists, but the account lifecycle and tie-out fallback are not proven to enforce it universally. No code changed and no tests executed.



## AC-01.1 completion — 2026-12-30

**Inventory boundary and method**

This section consolidates the source-backed interaction inventory for the 12 canonical business modules, shared platform services and external-system boundaries. It distinguishes (a) a supported production path, (b) source-level functionality that is not reachable through current application composition, (c) a receiver or declaration without a verified producer, and (d) a future/manual external workflow. It does not promote a partial path to implemented merely because a service function, registry entry, receiver route or test exists.

The 12 canonical business modules are **Books, Leasing, Loans, Stock, Payroll, Treasury, Receivables, Payables, Tax, Assets, Projects and Investments**. This list matches both `MODULE_ROLE_CATALOG` in `src/models/erp/sod-conflict-matrix.js` and `CROSS_MODULE_CONTRACT_REGISTRY` in `src/models/shared/cross-module-contracts.js`. Catalog Admin, ERP/IAM governance, Entry.Core, shared packages and the legacy `apps/leases` compatibility surface are not additional canonical business modules. The legacy app is recorded as a compatibility surface, not a thirteenth module.

### A. Canonical module interaction inventory

| Producer | Receiver | Contract type | Supported business meaning / interaction | Source path and receiver | Lifecycle and reachability classification |
|---|---|---|---|---|---|
| Receivables | Books | **Business event + metadata query** | `AR_INVOICE_POSTED`, `AR_CREDIT_MEMO_POSTED`, `AR_DEBIT_MEMO_POSTED`, `AR_LATE_FEE_POSTED`, `AR_CASH_RECEIVED`, `AR_CASH_APPLIED`, `AR_CASH_APPLICATION_REVERSED`, `AR_CASH_RECEIPT_REVERSED`, `AR_BAD_DEBT_PROVISION`, `AR_WRITE_OFF`; plus authenticated `POST /api/v1/module-metadata/resolve` for ledger currency and effective-dated tax versions. | `apps/receivables/service.js` → `ar_events_outbox` → `dispatchReceivablesOutbox` → `POST /api/v1/ledger-events`; metadata via `books-metadata-client.js` with Receivables HMAC and v2 envelope (`books:metadata:read`). | **IMPLEMENTED / VERIFIED under #1031** for event and metadata boundaries; Projects→Receivables billing is verified under #1117; FX remains #126 and external email/PDF transport remains an extension. |
| Payables | Books | **Business event** | `PAYABLES_INVOICE_POSTED` for matched supplier invoices. | `apps/payables/service.js` → `payables_events_outbox` → `dispatchPayablesOutbox` → Books ledger-event receiver. | **Implemented** for the current invoice event path. Do not infer an active Payables payment event from legacy Books handlers. |
| Assets | Books | **Business event** | `ASSET_CAPITALIZED`, `ASSET_DEPRECIATION_POSTED`, `ASSET_DISPOSED`. | `apps/assets/service.js` → `asset_events_outbox` → `dispatchAssetsOutbox` → Books ledger-event receiver. | **Implemented producer/delivery path; lifecycle and event coverage require the module-specific tests.** Disposal payload carries cost, accumulated depreciation, proceeds and disposal costs. |
| Investments | Books | **Business event** | `investment.trade_buy`, `investment.trade_sell`. Handler-only dividend/corporate-action names are not current producer evidence. | `apps/investments/service.js` → `investment_events_outbox` → `dispatchInvestmentsOutbox` → Books ledger-event receiver. | **Implemented** for the two identified trade events; do not infer other emitters from Books handlers. |
| Projects | Books | **Business event** | `PROJECT_COST_ALLOCATED` v2 (source-linked) plus CIP commissioning `PROJECT_ASSET_CAPITALIZED` are current emitters; `PROJECT_WIP_RECOGNIZED` is retired and not a current emitter. | Mounted paths: cost/WIP/PoC via `/costs`, `/wip/accumulate`, `/wip/release`, `/poc/revalue`; CIP commissioning via `/cip-commissionings/dispatch` enqueues `PROJECT_ASSET_CAPITALIZED` → authenticated `/outbox/dispatch` → shared outbox → Books receiver. | Production-reachable producer/delivery paths verified by `layer4-projects-investments-assets-integration.test.js`, `projects-books-ac03-production-boundary.test.js` and `projects-assets-cip-commissioning.test.js`. `PROJECT_ASSET_CAPITALIZED` posts the validated WIP-to-fixed-asset transfer; retries do not duplicate the asset or journal. |
| Loans | Books | **Business event** | `LOAN_OPENING_RECORDED`, `LOAN_REPAYMENT_POSTED`, `LOAN_INTEREST_ACCRUED`, `LOAN_LIABILITY_RECLASSIFIED`, `LOAN_MODIFIED_OR_EXTINGUISHED`. `LOAN_INTEREST_ADJUSTED` is handler-only. | `POST /loans/api/v1/reclassifications/run` → `reclassifyLoanLiabilities()` → `loan_events_outbox`; `POST /loans/api/v1/tranches/:id/modifications` → `applyLoanModification()` → `loan_events_outbox`; both flow through `dispatchLoanOutbox()` and the Books ledger-event receiver. | **PARTIAL — producer and receiver path verified; posting semantics not yet implemented.** PR #1292 / CI #53078144900 exercised both real producers through the outbox and Books HTTP receiver in the seeded test database. With no matching per-ledger custom Posting Rule, both are rejected and dead-lettered as non-retryable `422 UNMAPPED_EVENT_TYPE`; no journal is created. No deployed ledger database was available to enumerate arbitrary persisted custom rules. The two events have immutable v1 schemas and receiver allowlist entries, but no built-in Books line-builder branch or seeded default Loan preset. #1112 AC-01.1 verifies this default runtime outcome; AC-02.1 owns the accepted accounting semantics before implementation. |
| Leasing | Books | **Business event** | Generic route names include `lease.accepted`, `lease.commenced`, `lease.schedule_posted`, `lease.modified`, `lease.rate_adjusted`, `lease.casualty_settled`, `lease.terminated_early`, `lease.expired`, `lease.asset_disposed`; enterprise names include `LEASE_MODIFIED_OR_REMEASURED`, `LEASE_LIABILITY_RECLASSIFIED`, `LEASE_CASUALTY_OR_TERMINATED`, `LEASE_NOVATED_OPENING_RECORDED`, `LEASE_NOVATED_OPENING_REVERSED`. | `apps/leasing/app.js` → `transitionAndEmitEvent` → `outbox_events` → `apps/leasing/outbox-dispatcher.js::dispatchLeasingOutbox` → Books ledger-event receiver. Enterprise and Novated producers use the same validated outbox gate. | **IMPLEMENTED (#1178).** Producer allowlist/schema validation (#1118), fixed Books-owned handlers for enterprise lease facts, independent receiver validation and fail-closed outcomes, per-role control-balance reconciliation and linked legacy reversal are verified by mounted producer→Books tests. The six receiver-only uppercase names remain `DECLARED_ONLY` vocabulary. |
| Treasury | Books | **Business event** | `TREASURY_OPENING_RECORDED`, `TREASURY_BANK_FEE_POSTED`, `TREASURY_INTEREST_EARNED`, `TREASURY_TRANSFER_SETTLED`, `TREASURY_AR_RECEIPT_SETTLED`, `TREASURY_AP_PAYMENT_SETTLED`, `TREASURY_AP_PAYMENT_RETURNED`. Deposit handlers without a verified producer are excluded. | `apps/treasury/service.js` → `treasury_events_outbox` → `dispatchTreasuryOutbox` → Books ledger-event receiver. | **Implemented** for the listed current producer events. Settlement contracts retain source-journal and control-account checks; Treasury-to-Leasing remittance is a separate contract below. |
| Stock | Books | **Business event** (core perpetual inventory) | Purchase, sale and count operations persist Stock-owned movement/value facts and request Books posting through `STOCK_INVENTORY_PURCHASED`, `STOCK_INVENTORY_SOLD` and `STOCK_INVENTORY_COUNT_ADJUSTED`; a latest-movement-only compensation emits `STOCK_INVENTORY_MOVEMENT_REVERSED`. | `apps/stock/inventory-service.js` → ledger-scoped `stock_inventory_outbox` → `apps/stock/app.js` shared dispatcher → signed `POST /api/v1/ledger-events`. | **API boundary merged by #1199; posted-event compensation implemented on the #1202 branch, pending CI/review.** Reversal is latest-movement-only and fails closed without exact costing snapshots; #1110 AC-04.1 remains open for final correction/reversal verification and full control-balance reconciliation. The former injected Books ledger command and Books account DB lookup were removed from the normal runtime path. #1110 retains fault/recovery, actor-provenance and reconciliation acceptance. |
| Stock | Books | **Business event** (consumables) | `STOCK_CONSUMABLE_PURCHASED`, `STOCK_CONSUMABLE_CONSUMED`, `STOCK_CONSUMABLE_ADJUSTED`. | `apps/stock/consumables.js` → `stock_outbox`; `apps/stock/app.js` calls `dispatchSharedOutbox` → Books ledger-event receiver. | **Implemented separate path.** Do not merge this with the core perpetual-inventory event contract. The coarse module-role registry's `stock_outbox` field describes the consumables path only; the interaction-level registry separately records core perpetual inventory's `stock_inventory_outbox`. Both use the shared dispatcher. |
| Payroll | Books | **Command** | A durable Payroll posting intent invokes Books `journal.post_external` with source `entry.payroll`; it is not a Books ledger-event outbox producer. | `apps/payroll/run-lifecycle-service.js` persists `payroll_posting_operations` before invoking the Books accounting-command path (`src/models/accounting/commands.js`). | **Implemented durable command path; exact command boundary, failure/retry and recovery evidence remain a module-specific verification item.** The Payroll registry's `hybrid` role alone does not describe it. |
| Payroll | Leasing | **Business event**, followed by **acknowledgement/result** | Signed `PAYROLL_DEDUCTION_ACKNOWLEDGED` reports an actually withheld employee-vehicle deduction and references the Payroll journal. Leasing's response acknowledges the persisted inbox event. | `apps/payroll/run-lifecycle-service.js` → `payroll_acknowledgement_outbox` → `apps/payroll/acknowledgement-dispatcher.js` → `POST /leasing/api/v1/employee-vehicle/payroll-deduction-events`; receiver in `apps/leasing/app.js` / `apps/leasing/enterprise-service.js`. | **Implemented signed, idempotent inbox/outbox path.** Shared claim/retry lifecycle plus Leasing-specific signature, tenant/entity/ledger and domain-linkage validation. Does not move the Leasing packaging pool or create a second Books journal. |
| Treasury | Leasing | **Business event**, followed by **acknowledgement/result** | `PROVIDER_REMITTANCE_ACKNOWLEDGED` and `PROVIDER_REMITTANCE_REVERSED` report bank-evidenced provider remittance facts. Leasing returns the persisted inbox event identity. | `apps/treasury/service.js` → `treasury_remittance_outbox` → `apps/treasury/remittance-outbox-dispatcher.js` → `POST /leasing/api/v1/employee-vehicle/provider-remittance-events`; receiver in `apps/leasing/app.js` / `apps/leasing/enterprise-service.js`. | **Implemented signed, idempotent path.** Treasury-specific destination/persistence adapter; shared claim/retry lifecycle. Stale Leasing domain/ownership statements denying this current path must be reconciled under AC-03. |
| Treasury | Loans | **Query** | Loan daily-interest audit reads daily cleared bank balances for a linked offset account. | `apps/loans/app.js` → Treasury context from `apps/treasury/app.js::getTreasuryContextForSlug` → `apps/treasury/service.js::getDailyClearedBalanceFeed`. | **Implemented in-process query, not a published module API.** Tenant/system selection and read authority are required contract fields; this is a confirmed API-boundary violation under #1104. |
| Payables | Treasury | **Command / hand-off request** | `PAYABLES_PAYMENT_BATCH_HANDED_OFF` carries approved payment item, supplier, amount, currency, payment date/rail and Books invoice provenance; Treasury service returns `treasuryPaymentId`. | Payables `POST /payables/api/v1/treasury-handoffs/dispatch` → signed `POST /treasury/api/v1/payables-handoffs` → `apps/treasury/service.js::acceptPayablesHandoff`. | **IMPLEMENTED (#1111).** Mounted producer routes, signed receiver validation, timeout-after-commit retry, dead-letter handling and identity reconciliation are verified by `test/integration/cross-module/payables-treasury-production-handoff.test.js`. |
| Loans | Tax | **Command / submission** | `POST /api/v1/loan-interest-summaries/ingest` accepts purpose-apportioned interest summaries. | Receiver in `apps/tax/app.js` and `apps/tax/service.js::ingestLoanInterestSummary`. | **DECLARED/RECEIVER-ONLY.** Tax receiver exists; no current Loans producer/call site was located. It is not a supported end-to-end interaction until a producer is evidenced. |
| Leasing | Tax | **Proposed business input** | Employee-vehicle agreement and FBT/RFBA/ECM facts are described as Tax workpaper inputs. | Module specifications only; no current producer/receiver runtime path located. | **DECLARED ONLY.** Do not include in supported runtime interactions. |
| Books | Leasing, Loans, Payroll, Receivables and legacy Leases | **Query and command dependencies** | These modules consume Books-owned ledger/account/tax metadata, journal history, or posting operations; Receivables now uses a published API while other owners remain open. | `apps/receivables/books-metadata-client.js` calls `POST /api/v1/module-metadata/resolve`; remaining injected references are tracked under §11.24.21. | **PARTIAL — Receivables resolved under #1031 AC-08.1.** Remaining in-process boundary work stays with Loans #1033, Payroll #1035 and legacy Leases #159. |
| Books | Stock | **Migration-only database access** | Stock imports legacy inventory data into its isolated database during one-time migration; normal Stock runtime does not receive the Books ledger service or Books DB handle. | `src/app.js` passes `resolveSourceEntryDb` only to the Stock factory; `apps/stock/app.js::getStockContext` calls it only when creating the isolated Stock DB and passes the result only to `migrateStockFromEntryDb`. The Stock factory receives no `resolveEntryLedger` option. | **AUTHORIZED MIGRATION-ONLY PATH.** Runtime posting/query operations use the signed Books API outbox contract under #1110. |
| Books | Leasing, Receivables, Loans, Treasury, Investments | **Query** | Books control-account tie-out requests module-owned subledger balances; module computes its own evidence and Books owns the comparison/result. | `GET /api/v1/reports/control-account-tie-out` → `computeControlAccountTieOut` → `src/app.js::fetchSubledgerBalances`; currently wired for the five listed modules. | **PARTIAL / API-BOUNDARY AND SCOPE DEFECTS.** Current composition calls private in-process module methods rather than published endpoints. Leasing/Loans/Treasury/Investments response scope defects are recorded in §11.26.11; Receivables has stronger ledger-scoped semantics but still needs end-to-end scope/failure proof. #1119 owns Books bridge/API contract; #1126 owns Investments scope. |
| Books | Assets, Payables, Payroll, Projects, Stock | **Query contract declared by module endpoint** | Each exposes `GET /api/v1/reconciliation/control-balances`, but Books has no corresponding bridge branch. | Routes in each module app; no matching `fetchSubledgerBalances` branch in `src/app.js`. | **ENDPOINT EXISTS; NO BOOKS CONSUMER PATH.** Five endpoints are not evidence of completed reconciliation. #1119 owns bridge coverage; #1125 owns Payables correctness; #1110 owns Stock path. |
| Tax | — | **No current module event producer role** | Tax's registry role `none` means no trusted Books ledger-event producer; it does not mean Tax has no receiver, query or workpaper relationships. | `CROSS_MODULE_CONTRACT_REGISTRY.tax`; Tax routes/services above. | **Correctly non-producing to Books on reviewed evidence.** Tax is not automatically a control-account subledger; no Tax control-balance endpoint or canonical control-account role was identified. |

**Books event receiver and acknowledgement semantics**

The first-party event receiver is `POST /api/v1/ledger-events` in `src/controllers/ledger-events.js`, backed by `src/models/accounting/ledger-events.js`. It validates the supported event version, source/namespace, trust proof, idempotency and posting contract. A successful Books response returns distinct ledger-event and journal-entry identities. Those identifiers are the result of the producer's event submission, not a separate business event. The producer's outbox ID, Books inbox/ledger-event ID and journal-entry ID must remain distinct in the catalogue and audit lineage.

For the eight trusted-event Books producers, the common delivery lifecycle is: producer business transaction and module-owned outbox write; dispatcher candidate selection; fenced claim/lease and aggregate ordering; stable idempotency key and trace/request context; authenticated HTTP delivery to Books; receiver validation and posting; validated acknowledgement; transient retry with backoff; permanent rejection/dead-letter; and module-specific recovery/replay. This is the shared `packages/shared-outbox/index.js` lifecycle, not a universal event bus or universal inbox. Module persistence, event meaning, correction policy and receiver inbox remain module/contract-specific. Stock consumables share the delivery engine but use a distinct business path. Payroll and Treasury Leasing adapters use destination-specific acknowledgements rather than the Books ledger/journal acknowledgement schema.

### B. Shared platform-service interaction inventory

Shared services are platform dependencies, not additional business modules and not business events. Their interaction contract type is classified separately:

| Shared service | Contract type | Owner / implementation | Consumer and lifecycle inventory | Status / gap |
|---|---|---|---|---|
| Identity and authentication | Authentication/context-establishment security contract | `packages/shared-identity`; central identity composition and middleware in `src/app.js`; `identity.db`; typed `erp2` context tokens | Central composition injects authentication, module-access, tenant and token-verification adapters into satellite apps; Catalog Admin remains a separate security realm. | **PARTIAL / CONVERGENCE DECIDED.** Current runtime still uses `entry_session` and Catalog/tenant-local `sessions`; separately exposed shared identity tables/APIs are not yet the single active login path. #1104 / ADR-0032 owns convergence and security semantics. |
| Authorisation and policy | Policy decision / authorisation result | `src/models/auth/permissions.js`, permission graph, `CAPABILITY_REGISTRY`, module grants, `requirePermission`, `requireAppAccess` | Central API entry guards are mounted across all 11 canonical non-Books module routers; operation-level enforcement, delegation and receiver checks are separate from module access. | **PARTIAL.** Route-by-route receiver authority and delegation adoption remain under #1104. |
| Tenant/entity/ledger context | Scope/context propagation | Catalog and single-database tenant resolvers; typed request context | Main composition resolves system/tenant identity and binds request context; downstream receiver must revalidate tenant/entity/ledger scope. | **PARTIAL.** Catalog and single-DB authority sources differ; token propagation and receiver scope enforcement remain #1104/#1102 work. |
| Shared configuration and secrets | Configuration/secret lookup and service-destination trust | `packages/shared-config` | Leasing, Loans, Stock and Payroll mount non-secret config endpoints with secret rejection/redaction; shared URL/HMAC helpers and production secret provisioning guards are consumed by dispatchers/startup. | **VERIFIED under #1132 and #1104.** HMAC transport proof remains separate from initiating-human identity; future vault/broker adoption requires a new ADR. |
| Shared contract registry and schemas | Contract declaration / schema validation | `src/models/shared/cross-module-contracts.js`, Books event envelope validation and compatibility checks | Registry declares module roles; Books validates incoming ledger-event envelopes. It does not enumerate business interactions. | **PARTIAL / REGISTRY DRIFT.** Payroll's Books command omission from its coarse hybrid row remains; Stock core perpetual inventory is separately traced in the interaction-level registry, while the coarse Stock row describes consumables only. Leasing producer validation and metadata are reconciled under #1178. |
| Outbox and delivery | Transport/delivery protocol; business fact remains a separate event contract | `packages/shared-outbox/index.js`, recovery projection and module-specific adapters | Eight Books-facing event producers plus Stock consumables; Payroll and Treasury destination-specific Leasing delivery; Books ledger-event receiver; Leasing module-specific inbox routes. | **PARTIAL AS A SHARED PLATFORM.** No universal shared inbox; dispatch is route/immediate-trigger driven except Payroll's recurring acknowledgement poller; no common scheduler. |
| Audit and provenance | Append-only evidence write / correlation and causation lineage | Core audit adapter plus module-local authoritative audit records | Audit adapter is injected into satellite options and consumed on selected Leasing, Loans, Stock and Payroll paths; module records remain authoritative in their domains. | **PARTIAL.** No demonstrated universal initiating-principal lineage or end-to-end cross-store traversal. #1102/#1103 own convergence; one physical store is not required. |
| Tracing and observability | Diagnostic context propagation / trace events | `src/middleware/request-tracing.js`, `packages/shared-runtime` tracing bridge and trace store | Request context crosses selected module/outbox paths; diagnostics trace-store failure and ownership are covered by #1139. | **PARTIAL.** Diagnostic trace is not durable business audit; residual direct imports are tracked under #1121. |
| Reconciliation | Query/orchestration contract | Books `fetchSubledgerBalances` and `computeControlAccountTieOut`; module-owned `getControlBalances` services | Books queries five module owners; five more module endpoints exist without a Books bridge. Each module remains owner of its calculation and evidence. | **PARTIAL.** No generic shared reconciliation package/service. Query scope, status semantics, response defects and API-only boundary remain #1119/#1125/#1126 and module owners. |
| Scheduling/background execution | Trigger/scheduling contract | Module-owned route/immediate dispatch; Payroll per-tenant 30-second acknowledgement retry timer | Payroll lazily starts a timer on first authenticated request and dispatches immediately after calculation batch posting; other dispatchers are API/immediate-trigger driven. | **PARTIAL.** No common scheduler or packaged business-job timer unit found. Payroll timer cleanup defect belongs to #1034 AC-06. External host schedulers are outside repository evidence. |
| Notifications and webhooks | External notification delivery (not a business event and not a human notification service) | Books `src/models/integrations/outbox.js` and `src/controllers/integrations.js` | Books creates webhook delivery rows for committed ledger events; signed HTTP delivery, secret rotation, retry/backoff, dead-letter and audited replay. | **PARTIAL.** Generic external webhook capability exists; destination/egress SSRF hardening #1122 and subscription audit attribution #1103 remain. No shared in-app/email/SMS/push human notification service was found. |
| Shared runtime primitives | In-process library/function dependency, not a business interaction | `packages/shared-runtime` | SQLite transaction/time helpers, money/fixed-point primitives and tracing bridge consumed by shared packages and selected modules. | **IMPLEMENTED AS A LIBRARY.** Consumer edges are recorded in §11.24.10; pure helper use is not to be misclassified as a cross-module business query. |

### C. External-system boundary inventory

| External party/system | Contract type | Current supported boundary | Status and limitation |
|---|---|---|---|
| Independently operated external applications | Authenticated **command** inbound; **notification** webhook outbound; query/reconciliation by external reference | Managed integration identities and `POST /api/v1/accounting/commands`; Books outbound signed event webhooks and external-reference reconciliation. Sample POS client exercises the generic HTTP command workflow. | **GENERIC CAPABILITY IMPLEMENTED; no named provider is configured in current alpha.** External integrations cannot impersonate trusted first-party module events. `X-External-Actor` is caller-supplied attribution metadata, not verified human identity. |
| Banks / financial institutions | File import / operator-evidenced settlement; no API interaction | Treasury accepts operator-supplied CSV statements and records bank-evidenced settlement facts. | **FILE-BASED / OPERATOR-MEDIATED.** No bank API, credential retrieval or automated bank feed. |
| ATO | Manual workpaper / export; no API command | Tax workpapers and review packs; Leasing's local ATO residual estimator is a static calculation. | **MANUAL / SPECIFICATION-ONLY.** No ATO API or lodgement client. |
| Payroll providers (Xero, MYOB, Employment Hero, spreadsheets) | File import; proposed file export | Operator-supplied CSV input is documented; STP Phase 2 export is described in specification only. | **FILE-BASED / PARTIAL.** No provider API/OAuth/webhook connector or current STP transport implementation found. |
| Super funds / clearing houses | Deferred acknowledgement/result integration | Payroll records liabilities; settlement contract withholds paid status until authoritative fund/clearing-house evidence. | **DEFERRED / NO CONNECTOR.** No SuperStream/clearing-house API adapter. |
| Payment providers / bank payment rails | None found; internal hand-off command is not payment execution | Payables/Treasury internal payment hand-off source exists but is not production-wired; Treasury settlement is operator/bank-evidence driven. | **NO LIVE EXTERNAL CONNECTOR FOUND.** No payment gateway, bank payment API, provider webhook or credential adapter. |
| Accounting platforms (Xero, QuickBooks, MYOB) | Manual file import/export; future API synchronisation | CSV workflows and future import-wizard TODOs. | **FILE-BASED / FUTURE.** No live API synchronisation or provider-specific connector. |
| Brokerage, custodians, market-data providers | Manual data entry; no external query/order command | Investment trades are operator-entered. | **NOT CONNECTED.** No broker/custodian/market-data client or credential configuration found. |
| External identity providers | None found | Entry-owned identity only. | **NOT FOUND.** No OAuth/OIDC/SAML federation connector identified. |
| Document/object-storage providers | Local file/SQLite storage | Books attachments and Loan documents use local storage paths in inspected code. | **LOCAL ONLY IN INSPECTED PATHS.** No S3/Azure/GDrive/OneDrive adapter found. |
| FX/rate providers | Manual CSV/import | Books supports manual FX-rate CRUD/CSV import; Treasury supports FX settlement transaction types. | **FILE-BASED / MANUAL.** No rate-provider API located. |
| Email/SMS/push providers | Human notification delivery | No shared notification sender/provider or preference store found. | **NOT IMPLEMENTED.** Do not confuse UI status messages or webhook delivery with human notifications. |

The project owner confirms the current alpha is a single local MacBook deployment with no live third-party provider connection, webhook destination, external SSO or reverse proxy. That deployment fact is distinct from source capability: generic external command/webhook capabilities exist, but no provider-specific connection is currently configured. Future external deployments and provider integrations remain deferred until approved.

### D. Pairwise coverage and uncovered-path dispositions

The canonical 12-module pair matrix covers all **66 unordered pairs / 132 directed relationship slots**. Its current first-pass classifications are 29 **CONFIRMED NO INTERACTION**, 21 **PARTIAL / TEST-ONLY / mixed partial**, and 16 **DECLARED / REFERENCE / FUTURE / INDIRECT / NOT CONFIRMED**. These are relationship-presence classifications, not contract types and not proof that a path is fully verified. All 66 have first-pass source classifications; none is promoted to fully VERIFIED solely by this inventory.

The following discovered gaps are retained as explicit dispositions rather than hidden by a positive pair count:

- **Production reachable with bounded external boundary:** Payables→Treasury payment hand-off (#1111 verified). Bank execution and Treasury→Payables settlement/return state propagation remain separate under #1042.
- **Receiver exists but producer is unverified:** Loans→Tax interest-summary ingestion.
- **Specification only:** Leasing→Tax employee-vehicle workpaper inputs; ATO, STP Phase 2, future accounting-platform synchronisation.
- **Implemented path but prohibited transport boundary:** Treasury→Loans direct in-process query; Books→satellite direct service/database dependencies; Books→subledger private in-process query branches. Stock→Books core inventory now uses the signed Books API/outbox path in main; AC-04.1 correction/reversal and full control-balance reconciliation remain open under #1110.
- **Endpoint exists without a Books consumer:** Assets, Payables, Payroll, Projects and Stock reconciliation endpoints.
- **Implemented path with material contract/receiver gaps:** Loans→Books two unmapped events; Books tie-out response scope/status defects; stale Stock technical registry metadata. Leasing→Books is verified under #1178.
- **No current connector:** bank APIs/feeds, ATO API, payroll-provider API, super clearing-house API, payment-provider rails, accounting-platform API sync, brokerage/custodian/market data, external identity federation, external object storage, FX provider API and human notification providers.

Each gap above is either already owned by the linked module/security/reconciliation issue in the surrounding catalogue or is explicitly classified as declared/future/not connected. This acceptance gate records and classifies the paths; it does not implement those independent remediations. No new issue is created by this inventory section.

### E. Source and lifecycle evidence index

Primary implementation and contract sources reviewed:

- Module inventory: `src/models/erp/sod-conflict-matrix.js::MODULE_ROLE_CATALOG`; `src/models/shared/cross-module-contracts.js::CROSS_MODULE_CONTRACT_REGISTRY`.
- Application composition and reachability: `src/app.js`; canonical module app entrypoints under `apps/{leasing,loans,stock,payroll,treasury,receivables,payables,tax,assets,projects,investments}/app.js`.
- Books event receiver and command boundary: `src/controllers/ledger-events.js`; `src/models/accounting/ledger-events.js`; `src/models/accounting/commands.js`.
- Shared delivery lifecycle: `packages/shared-outbox/index.js`; `packages/shared-outbox/recovery.js`; module dispatchers listed in §11.4.
- Payroll and Treasury Leasing contracts: `apps/payroll/acknowledgement-dispatcher.js`; `apps/treasury/remittance-outbox-dispatcher.js`; Leasing inbox routes and `apps/leasing/enterprise-service.js`.
- Reconciliation: `src/models/ledger/control-accounts.js`; `src/app.js::fetchSubledgerBalances`; module `getControlBalances` endpoints and §11.26.11.
- External commands/webhooks: `src/models/integrations/outbox.js`; `src/controllers/integrations.js`; `src/models/integrations/extensibility.js`; `examples/sample-pos-module.mjs`.
- Shared services: `packages/shared-identity`; `packages/shared-config`; `packages/shared-runtime`; `src/models/auth/permissions.js`; audit and trace adapters; module background-worker and deployment definitions.
- Test references are listed in §§11.4, 11.25.4, 11.26.13 and the interaction-specific rows above. Tests were inspected as evidence references; no test suite was executed for this documentation-only acceptance gate.

**AC-01.1 conclusion:** The supported interaction inventory now distinguishes business events, commands, queries, acknowledgements/results, transport/security envelopes, notifications, platform-library dependencies, manual/file interfaces and declarations with no verified runtime path. The 12-module registry, 66-pair matrix, shared-platform dependencies and external-system boundaries are reconciled in one catalogue. Known gaps and non-reachable paths are explicit and retain their existing owners. **AC-01.1 is ready for verification.** This does not mark any individual PARTIAL/DECLARED interaction as implemented or close its remediation issue.

## AC-02.1 contract specification — 2026-12-30

**Purpose and authority**

This section defines the canonical information recorded for each supported interaction and the responsibility split between producer, receiver and shared transport/platform. It is a business-contract specification, not a claim that every field is already represented in a machine-enforced registry or enforced by every current route. Machine-enforced registry and CI drift/conformance work remain assigned to #1131; cross-module authentication, authorisation and delegation remain assigned to #1104; actor/provenance and audit continuity remain assigned to #1102/#1103 and their bounded child work.

The producer owns the meaning and truth of the business fact or request it originates. The receiver owns the authority to accept, reject, interpret, process and persist that interaction within its domain. Neither transport authentication nor a registry declaration transfers business ownership.

### A. Canonical interaction contract record

Every catalogue interaction must have one record with the following fields. Mark a field NOT APPLICABLE only where the interaction type genuinely does not use it; do not silently omit required fields.

| Field | Requirement | Meaning and recording rule |
|---|---|---|
| contractId | REQUIRED | Stable unique identifier for the interaction contract; not a display label or event ID. |
| interactionId | REQUIRED | Stable identifier for this producer-to-receiver relationship/operation. Distinguishes multiple contracts between the same modules. |
| contractType | REQUIRED | Exactly one primary semantic type: BUSINESS_EVENT, COMMAND, QUERY, ACKNOWLEDGEMENT_RESULT or NOTIFICATION. Transport/security envelopes and platform-library dependencies are supporting mechanisms, not substitutes for business semantics. |
| contractName | REQUIRED | Human-readable business name, e.g. customer cash received or request current cleared balance. |
| contractVersion | REQUIRED | Explicit business payload/operation version, independent of API path, transport envelope, module release and registry package versions. |
| lifecycleStatus | REQUIRED | PROPOSED, ACTIVE, DEPRECATED or RETIRED. ACTIVE means supported production contract, not merely declared or test-only. |
| producer | REQUIRED | Canonical module/system/principal class originating the fact or request. Identify the business owner, not merely the process sending HTTP. |
| receiver | REQUIRED | Canonical module/service owning the receiving capability and authoritative state transition or response. |
| businessOwner | REQUIRED | Accountable domain owner. For a fact, normally the producer; for a command/query capability, receiver owns the operation while producer owns intent/context. |
| purpose | REQUIRED | Business outcome and reason the interaction exists, stated in domain language rather than implementation steps. |
| triggerAndPreconditions | REQUIRED | Business trigger, commit boundary, preconditions, and whether synchronous, event-driven, scheduled or operator initiated. |
| requestSchema | REQUIRED | Typed request/payload shape, field definitions, required/optional/nullability, formats, units, identifier scope, enums and validation constraints. Reference a versioned machine-readable schema where available; otherwise link authoritative field definitions and mark enforcement status. |
| responseSchema | CONDITIONAL | Required for commands/queries and request-response interactions. Defines successful result and stable identifiers. Fire-and-forget event publication uses the acknowledgement contract. |
| scope | REQUIRED | System/tenant, entity, ledger, account/resource and module-instance scope. State which scope is authoritative and how it is derived; never trust caller-supplied scope without receiver validation. |
| authentication | REQUIRED | Accepted caller credential/principal class and receiver verification. Distinguish human session, delegated service principal, first-party module identity and external integration identity. |
| authorisation | REQUIRED | Exact operation/capability permission, resource scope, delegation limits and receiver-side decision point. Module entitlement alone is not action permission. |
| provenance | REQUIRED | Separate initiating human/system actor, delegated authority, technical producer/service identity and request/correlation context. Identify independently verified values, propagated assertions and values currently absent. Producer HMAC is not proof of initiating human identity. |
| idempotency | REQUIRED for state-changing commands/events; otherwise explicit N/A | Key source, uniqueness scope, payload binding, retention/deduplication boundary, concurrent duplicate behaviour and mismatch response. Same key with different semantic payload must not silently be treated as the same operation. |
| orderingAndConcurrency | REQUIRED | Whether order matters; aggregate/stream key; sequence/version/fencing rules; concurrent request behaviour; and handling of gaps/out-of-order arrivals. |
| deliveryAndTransaction | REQUIRED | Synchronous/asynchronous transport, producer commit/outbox atomicity, receiver transaction boundary, delivery guarantees and whether acknowledgement follows durable acceptance. |
| acknowledgement | REQUIRED for asynchronous delivery; otherwise explicit N/A | Receiver-owned acceptance/rejection result, durable inbox/event identity, resulting resource IDs, replay semantics and what producer may conclude. HTTP 2xx alone is not proof of downstream accounting result unless specified. |
| failureAndRecovery | REQUIRED | Stable error categories/codes, retryable vs permanent outcomes, timeout-after-commit handling, dead-letter/replay/reversal/correction policy and operational ownership. |
| reconciliation | REQUIRED for financial/state-changing interactions; otherwise explicit N/A | Authoritative source/receiver identifiers, control totals or balance evidence, timing, mismatch detection and resolution owner. |
| auditAndObservability | REQUIRED | Durable business audit/provenance references, correlation/causation identifiers, trace context, security decision evidence and retention/lookup path. Diagnostic traces do not replace durable business audit. |
| compatibilityAndChange | REQUIRED | Additive/breaking-change rules, compatibility window, migration/deprecation plan, consumer inventory and approval owners. Alpha-only exceptions must be explicit. |
| evidenceAndOwnership | REQUIRED | Source paths, tests and deployment/configuration evidence; producer and receiver owners; architecture/security reviewers; owning remediation issues; and known gaps. |

Each distinct business meaning and receiver-owned capability gets its own contract record, even where several records share a transport implementation. Similar payload shapes do not make different domain facts interchangeable.

### B. Contract-type semantics and type-specific fields

| Contract type | Meaning and required content | Producer responsibility | Receiver responsibility |
|---|---|---|---|
| BUSINESS_EVENT | Immutable statement that a business fact occurred or a domain transition committed. Required: event name/type, event ID, contract version, occurred/effective dates as distinct concepts, aggregate/resource identity, business payload, producer identity, stable idempotency key, relevant entity/ledger scope, causation/correlation and correction/reversal reference where applicable. | Validate own domain invariants; commit fact and outbox record atomically; publish after commit; use stable identity/retry key; never prescribe receiver internals. | Authenticate producer; validate namespace, schema, scope and business preconditions; deduplicate; apply receiver-owned rules; persist inbox/result atomically with its state change; return durable acknowledgement; define correction/reversal handling. |
| COMMAND | Request that receiver perform an operation; expresses intent, not proof that outcome occurred. Required: command name/ID/version, requester/initiator, target resource/scope, typed intent/payload, preconditions/expected version where needed, mutation idempotency key and result schema. | Establish authority to request; supply intent/source facts; avoid arbitrary internal mutation instructions; preserve initiating actor/delegation context. | Authenticate and authorise exact operation/resource; validate current state/invariants; decide whether/how to execute; own transaction/persistence; return stable result IDs or defined rejection. |
| QUERY | Request for receiver-owned information; does not change receiver state. Required: query name/version, resource/filter, tenant/entity/ledger scope, pagination/consistency, caller purpose/permission, response schema and data classification/disclosure limit. | Request only needed information; supply filters/scope without asserting authority; handle pagination, staleness and not-found outcomes. | Authenticate and authorise every read; resolve scope independently; minimise fields; enforce resource isolation; define snapshot/freshness semantics and stable errors. |
| ACKNOWLEDGEMENT_RESULT | Receiver statement about outcome of a command/delivery, not a new business fact unless separately defined. Required: referenced command/event/key, receiver identity, outcome, durable receiver ID, resulting resource IDs, result version/time, stable error code and retryability when rejected. | Validate acknowledgement against original request and expected receiver; persist outcome; never infer success from malformed, incomplete or mismatched acknowledgement. | Acknowledge only after stated durable boundary; distinguish accepted-for-processing from completed; return stable IDs; make duplicate/replay outcomes deterministic. |
| NOTIFICATION | Delivery informing a person/system of an already established fact/state; does not own or create that fact. Required: type/template version, recipient/channel, source fact/resource, preference/policy, sensitivity, delivery ID, retry/suppression and delivery-result semantics. | Supply authorised notification intent and source reference; avoid unsupported claims or excessive sensitive data. | Enforce recipient/channel policy, consent/preferences and destination controls; protect content; deduplicate and record delivery outcome. |

**Supporting mechanisms are not business contract types.** HTTP routes, HMAC/signatures, bearer tokens, service URLs, outbox/inbox rows, trace spans, registry roles and shared packages are transport/security/implementation mechanisms. Link them to the business contract; do not treat them as the contract or proof of business ownership. A producer outbox proves a delivery intent/fact was recorded, not receiver acceptance. A receiver inbox proves receipt/processing according to its state, not a resulting journal/payment/settlement unless explicitly linked. Producer event ID, receiver inbox/ledger-event ID, journal-entry ID and request/correlation ID are distinct. An acknowledgement is not a second business event merely because it has a durable identifier.

### C. Producer/receiver responsibility boundary

| Concern | Producer owns | Receiver owns | Shared transport/platform may provide |
|---|---|---|---|
| Business meaning | Truth, terminology, source facts and event/command intent. | Interpretation within receiver domain and authoritative result. | No domain interpretation or authority transfer. |
| Input quality | Validate producer-owned state/source facts before publishing/requesting. | Independently validate received data and current business invariants. | Schema tooling, never a replacement for receiver validation. |
| Authentication | Present its verified principal/service identity using the approved mechanism. | Verify credential, issuer/audience/identity, integrity, expiry/revocation and trust relationship. | Token/signature transport and key handling under #1104 policy. |
| Authorisation/delegation | Carry approved delegation/context without broadening it. | Decide exact action/resource scope; enforce least privilege and delegation limits. | Common policy primitives; no blanket module-to-module trust. |
| Tenant/entity/ledger scope | Supply intended scope and retain source-side ownership. | Resolve/verify scope against authenticated context and owned resource. | Context propagation, not an authority source. |
| Persistence | Atomically commit own business mutation plus outbox record for asynchronous events. | Atomically commit inbox/deduplication plus receiver-side state transition/result. | Delivery, retry, lease/fencing and queue mechanics. |
| Idempotency/order | Stable operation/event identity and retry key; preserve aggregate ordering where required. | Enforce deduplication, payload consistency, ordering and concurrency semantics. | Shared algorithms/storage helpers where adopted. |
| Failure/recovery | Retry per contract; reconcile local projection; request correction/reversal through a new authorised interaction. | Return stable outcomes; make timeout-after-commit safe; own recovery/correction semantics. | Backoff, dead-letter and replay primitives. |
| Audit/provenance | Record source fact, initiating actor and delegation evidence available at origin. | Record authenticated producer, verified actor/delegation, decision and durable result. | Correlation/trace propagation and common audit interfaces. |
| Financial posting | Supply business facts and source evidence only. | Books owns account selection, posting rules, tax treatment, period controls and journal construction. | No ability to override Books accounting policy. |
| Reconciliation | Provide source identifiers and control totals/evidence. | Provide receiver result identifiers and authoritative balances/status. | Correlation/query orchestration without taking domain ownership. |

**Mandatory module boundary:** modules MUST call another module's published API for commands and queries; events MUST enter through the receiver's published ingestion API. Same-process deployment does not permit direct service/router invocation, private imports or cross-module database access. Shared neutral libraries may supply mechanics but cannot exercise another module's business authority.

**Financial authority boundary:** a producer may report customer cash received, supplier invoice approved, asset capitalised or employee deduction withheld. It MUST NOT prescribe Books debit/credit lines, select Books control accounts or mutate Books tables. Books independently validates the fact and derives any journal under Books-owned posting rules. A separately authorised Books command remains a command contract, not a disguised business event.

### D. Required treatment of current Entry interaction families

1. **Books ledger events:** live endpoint fields include eventVersion, eventType, sourceSystem, entityId, ledgerId, effectiveDate, externalRef, description, payload, idempotency key and request context. sourceModuleGuid and signed module-dispatch proof are transport/trust inputs, not caller-authoritative business facts. Contract records additionally specify event/inbox/journal identifier relationships, initiating actor/delegation provenance, event-specific payload schema, scope, correction/reversal and acknowledgement. Do not substitute the generic helper's schemaVersion/uppercase-only grammar for the live Books wire format.
2. **Books accounting commands:** identify command name, typed payload, required permission, arbitrary-posting-line policy, idempotency, source/initiator, scope, result and errors. ACCOUNTING_COMMAND_CONTRACTS.requiredFields is descriptive metadata, not proof of a complete enforced schema. Domain services remain authoritative validators.
3. **Module queries:** identify published receiver endpoint, query parameters, caller capability, authenticated principal, tenant/entity/ledger/resource scope, pagination/freshness, response schema, data minimisation and stable errors. An injected service object/direct database query is not a supported API contract.
4. **Payroll→Leasing and Treasury→Leasing acknowledgements:** record referenced originating event/operation, producer/receiver identities, signature/scope verification, immutable receiver inbox identity, exact outcome and replay/timeout-after-commit semantics. These are not Books ledger-event acknowledgements.
5. **External commands/webhooks:** distinguish external integration identity from first-party module identity; record managed integration scopes/ledger access, destination trust/egress policy, actor-attribution limitations, signature/key lifecycle and delivery evidence. Caller-supplied actor labels are not verified human identity.
6. **File/manual interfaces:** record file format/version, operator authority, source/receipt identity, validation, duplicate detection, import result, rejected-row evidence and reconciliation. CSV is not an API integration.

### E. Source reconciliation and known gaps

| Concern | Source-backed current position | Required treatment / owner |
|---|---|---|
| Module identity vs role | CANONICAL_MODULE_REGISTRY, MODULE_ROLE_CATALOG and CROSS_MODULE_CONTRACT_REGISTRY are distinct registries. | Reference canonical identity and role separately; #1131 owns machine-enforced reconciliation. |
| Generic event validator | validateEventEnvelope() is called by its contract test; no production route/dispatcher/receiver call site was found. | Do not claim production enforcement; #1131 owns schema/runtime conformance. |
| Live Books event format | POST /api/v1/ledger-events uses eventVersion and accepts uppercase/lower-case event names; generic helper schemaVersion/uppercase-only shape differs. | Specify live format separately and reconcile/replace helper deliberately under #1131. |
| Books receiver authority | Live controller authenticates request, verifies module dispatch proof and canonical source identity for trusted namespace events; model repeats producer checks and applies Books domain/posting validation. | Receiver remains authoritative. Signed producer identity does not establish initiating human identity/delegation; #1104/#1102/#1103 own gap. |
| Event payload schemas | Validation is distributed across receiver branches; SUPPORTED_LEDGER_EVENT_TYPES is not a complete strict allowlist and not every type has an explicit per-event schema. | Each active event needs typed payload contract and positive/negative conformance evidence; #1131 plus module issues (#1112, #1118 and others) own implementation. |
| Accounting command schema | ACCOUNTING_COMMAND_CONTRACTS declares descriptions, permissions and required-field lists; the list is descriptive, not a complete centrally enforced schema. | Treat required fields as documentation until command-specific enforcement is evidenced; Books owns command semantics. |
| Idempotency/acknowledgements | Books requires non-empty idempotency key, binds duplicate detection to stable payload hash and serialises transaction before lookup; successful result includes receiver event and journal IDs. | Specify key scope/payload binding/concurrency; keep event, inbox, journal and request IDs distinct. Adapters validate full acknowledgement before marking outbox delivered. |
| Actor/delegation | Request actor, technical producer proof and module/source identity are separate inputs; universal cross-module initiating-human/delegation lineage is not established. | Keep actor, delegated authority and technical producer separate; #1102/#1103/#1104 own convergence/enforcement. |
| API-only interaction | Source review identifies direct in-process service/router and database access. | Require published receiver API; #1104 and module-specific issues own correction. |
| Reconciliation | Each module owns operational/subledger facts; Books owns GL posting and cross-ledger comparison semantics. | Shared query shape may be common; calculation/evidence remain domain-owned; #1119 and module issues own current gaps. |

### F. Review and acceptance rules

- A contract is not ACTIVE/IMPLEMENTED merely because it appears in a registry, OpenAPI document, specification, test fixture or event-handler list. Evidence must establish producer, production reachability, receiver, runtime validation, scope and durable outcome.
- A contract is PARTIAL where a production path exists but a required field, schema, security decision, acknowledgement, lifecycle or reconciliation guarantee is absent.
- DECLARED ONLY means a specification/registry/receiver declaration exists but no production producer-to-receiver path is verified.
- TEST-ONLY means exercised only through test injection/fixtures, not a production contract.
- An interaction violating the API-only boundary remains a confirmed source path but is not conformant or an approved supported contract.
- For each active interaction, producer and receiver owners review and accept business meaning, schema, responsibility split, security/scope, idempotency/order, failure/recovery and reconciliation requirements before it is canonical.
- This section establishes fields and responsibility boundaries. It does not complete #1131's machine-enforced registry, #1104's security architecture, actor/audit implementation or each module's remediation.

**AC-02.1 conclusion:** The canonical contract record, contract-type semantics, required type-specific fields, producer/receiver responsibilities and current-source reconciliation rules are specified. The mismatch between generic envelope specification and live Books event path is explicit rather than silently normalised. This gate is ready for architecture review; this does not claim the target schema or all responsibility rules are already enforced in production.

### G. Representative completed contract entries

These profiles apply the canonical fields above to the representative paths named by AC-02.1. They document business intent and the current implementation separately. A source-backed gap is not converted into a target guarantee. The profile is complete as a contract definition even where the implementation is PARTIAL or violates the API-only boundary.

#### G.1 Receivables → Books: customer cash receipt recorded

| Contract field | Contract definition |
|---|---|
| Contract identity/type/version | AR-CASH-RECEIVED; BUSINESS_EVENT; current Books ledger-event API version 1, with event-specific business schema version to be registered by #1131. |
| Producer / receiver / owner | Producer and fact owner: Receivables. Receiver and accounting owner: Books. |
| Business meaning | A customer receipt has been recorded in the Receivables domain. It does not assert that the funds have cleared the bank and does not prescribe a journal. |
| Trigger / preconditions | Receivables commits the receipt and its outbox event as one producer-side transaction. Receipt identity, customer/party, amount, currency, receipt date and allocation/unapplied state must be valid in Receivables. |
| Request facts / scope | AR_CASH_RECEIVED; producer event identity and stable idempotency key; sourceSystem entry.books.ar; entityId and ledgerId; effectiveDate; externalRef; request/correlation context; payload contains the Receivables-owned receipt facts needed by Books. Amount/currency and receipt identity must be bound to the same entity/ledger. Exact event payload schema remains to be made machine-readable by #1131. |
| Producer obligations | Validate and persist the authoritative receipt/allocation state; atomically persist outbox row; publish the fact and stable key; retain the source receipt/event identity for reconciliation. Do not send debit/credit instructions. |
| Receiver obligations | Books verifies producer trust and ledger/entity scope; validates receipt facts and Books posting policy; derives the AR-owned cash-clearing/unapplied-cash journal; enforces idempotency and commits inbox plus journal atomically. |
| Acknowledgement / result | Books returns receiver ledger-event ID and journal-entry ID. Receivables marks its outbox item delivered only after validating the acknowledgement against the attempted event/key and required result identifiers. |
| Failure / recovery / reconciliation | Retry transient/timeout outcomes with the same key; reject mismatched duplicate payload; dead-letter permanent failures; reconcile Receivables receipt/event identity to Books event and journal. Bank clearance is a separate Treasury fact and must not be inferred from receipt capture. |
| Security / provenance | Receiver authenticates the technical Receivables producer. Initiating actor and any delegated authority must be separate provenance fields; technical producer signature alone does not establish the human initiator (#1102/#1103/#1104). |
| Current status / evidence | Production outbox-to-Books path exists. Current event is documented and source-backed; per-event machine schema and universal initiating-actor lineage remain gaps (#1131, #1102/#1103/#1104). |

#### G.2 Treasury → Books: bank-evidenced AR receipt settlement

| Contract field | Contract definition |
|---|---|
| Contract identity/type/version | TREASURY-AR-RECEIPT-SETTLED; BUSINESS_EVENT; current Books ledger-event API version 1; event-specific schema registration remains #1131 work. |
| Producer / receiver / owner | Producer and settlement-fact owner: Treasury. Receiver and accounting owner: Books. Receivables remains owner of the original customer receipt and its allocations. |
| Business meaning | A positive receipt transaction has been matched to imported bank-statement evidence and the already-posted AR receipt. This is bank settlement evidence, not a second customer receipt and not invoice allocation. |
| Trigger / preconditions | Treasury imports/reconciles a bank statement line, identifies the linked AR receipt event/journal, verifies amount/currency and source references, then commits the settlement fact and outbox row atomically. |
| Request facts / scope | TREASURY_AR_RECEIPT_SETTLED; stable Treasury event/idempotency identity; sourceSystem entry.treasury; entityId/ledgerId; effectiveDate; source AR event/journal references; bank statement line/reference; amount and currency; Treasury settlement evidence. All references must resolve in the same entity and ledger. |
| Producer obligations | Own bank-statement evidence and matching decision; never mutate Receivables receipt allocations; atomically persist settlement and outbox; preserve source AR and statement identifiers. |
| Receiver obligations | Books verifies Treasury producer trust and scope; confirms the referenced AR_CASH_RECEIVED event and journal exist in the same entity/ledger and have the expected AR-owned clearing/unapplied-cash lines; validates amount/currency/control-account ownership; derives the fixed settlement posting under Books rules. |
| Acknowledgement / result | Books returns ledger-event and journal-entry IDs. Treasury marks the statement line SETTLED only after validating the Books acknowledgement. |
| Failure / recovery / reconciliation | Same-key retry handles timeout-after-commit without duplicate posting. Reconciliation joins bank statement line → Treasury event → source AR event/journal → Books settlement event/journal. Reversal is a separate evidenced reversal fact, not mutation of the original settlement. |
| Security / provenance | Treasury technical producer proof and initiating operator/actor are separate. The settlement must preserve bank evidence and operator/approval provenance; human actor/delegation lineage remains #1102/#1103/#1104 work. |
| Current status / evidence | Production path and Books-side source validation are present; catalogue §11.26.16 records the Books cash-posting lineage. Do not conflate this with AR receipt capture. |

#### G.3 Payroll → Books: payroll journal posting command

| Contract field | Contract definition |
|---|---|
| Contract identity/type/version | PAYROLL-JOURNAL-POST; COMMAND; Books accounting command contract version to be explicitly registered; current command is journal.post_external. |
| Producer / receiver / owner | Requester and payroll-fact owner: Payroll. Receiver and journal/accounting owner: Books. |
| Business meaning | Payroll requests Books to post the authorised payroll run result. Payroll supplies payroll-derived totals and source references; Books remains responsible for accepting the command and enforcing its accounting controls. |
| Trigger / preconditions | Payroll calculation batch/run is finalised and its durable posting operation is recorded before the Books command is invoked. The command must be bound to the exact payroll run/calculation batch and must not be reused for a changed payload. |
| Request facts / scope | Command name journal.post_external; typed payroll journal intent; payroll run and calculation-batch identity/hash; effective date; ledger/entity scope; sourceSystem entry.payroll; idempotency/correlation identity; balanced payroll-derived totals and source references. Raw arbitrary journal lines are not an acceptable general module contract; any explicitly authorised journal-posting capability must be narrowly permissioned and validated. |
| Producer obligations | Finalise and persist the payroll posting operation; calculate and attest payroll-owned totals; preserve run/batch identity and initiating actor; retry only with stable idempotency identity. |
| Receiver obligations | Books authenticates and authorises the command; validates ledger/entity, period, accounts, tax and balance rules; applies command-specific validation; owns journal construction/persistence and returns journal identity. |
| Acknowledgement / result | Durable Books command result and journal-entry ID, linked to payroll run/batch. Payroll updates its posting projection only after validating the result. |
| Failure / recovery / reconciliation | A timeout must be resolved by querying/retrying the same command identity, not by issuing a new posting. Reconcile payroll run/batch totals to Books journal and payroll liability/control balances. Reversal is an explicit Books operation with source linkage. |
| Security / provenance | Distinguish initiating payroll officer/system actor, delegated payroll-run authority and technical Payroll service identity. A service credential does not prove the initiating actor. |
| Current status / evidence | Source contains durable payroll_posting_operations and a Books command path in run-lifecycle-service.js. The generic module-role registry's hybrid label does not describe this command. Exact command schema/enforcement and complete failure/recovery conformance remain verification/remediation work (#1131 and Payroll-specific issues). |

#### G.4 Stock → Books: consumables purchase/consumption event

| Contract field | Contract definition |
|---|---|
| Contract identity/type/version | STOCK-CONSUMABLE-FACT; BUSINESS_EVENT; current Books ledger-event API version 1; individual event payload schemas to be registered by #1131. |
| Producer / receiver / owner | Producer and stock movement fact owner: Stock. Receiver and accounting owner: Books. |
| Business meaning | A Stock-owned consumables purchase, consumption or adjustment has occurred. It reports the inventory/business fact; it does not prescribe a journal. |
| Trigger / preconditions | Stock commits the consumables movement and outbox row atomically. The event must identify the underlying movement and distinguish purchase, consumption and adjustment. |
| Request facts / scope | STOCK_CONSUMABLE_PURCHASED, STOCK_CONSUMABLE_CONSUMED or STOCK_CONSUMABLE_ADJUSTED; movement identity; stable idempotency key; entity/ledger scope; effective date; quantity/unit and monetary valuation facts required for the relevant event; source references and correlation context. |
| Producer obligations | Validate quantity, unit, movement state and valuation inputs in Stock; atomically persist movement/outbox; preserve source movement identity; never supply GL lines or Books control-account instructions. |
| Receiver obligations | Books authenticates Stock producer; validates event type/schema/scope and valuation facts; applies Books posting rules, account ownership and period controls; deduplicates and commits its event/journal result. |
| Acknowledgement / result | Books returns ledger-event and journal-entry identities; Stock records delivery only after matching the acknowledgement to its event/key. |
| Failure / recovery / reconciliation | Retry safely using the stable key; dead-letter permanent rejection; reconcile Stock movement/valuation totals to Books inventory/consumables accounts. Adjustments and reversals are distinct business facts. |
| Security / provenance | Stock technical identity is distinct from initiating operator/worker and any delegated authority. Preserve actor and movement approval evidence. |
| Current status / evidence | Core perpetual inventory uses the ledger-scoped `stock_inventory_outbox` and signed Books API event handlers; consumables remain on `stock_outbox`. Both are distinct outbox contracts. #1110 retains end-to-end retry/recovery, actor-provenance and reconciliation acceptance. |

#### G.5 Assets → Books: asset capitalisation event

| Contract field | Contract definition |
|---|---|
| Contract identity/type/version | ASSET-CAPITALISED; BUSINESS_EVENT; current Books ledger-event API version 1; per-event payload schema registration remains #1131 work. |
| Producer / receiver / owner | Producer and fixed-asset fact owner: Assets. Receiver and accounting owner: Books. |
| Business meaning | An asset record has met Assets' capitalisation criteria and the asset was capitalised in the Assets domain. The event does not instruct Books which accounts or journal lines to use. |
| Trigger / preconditions | Assets commits the capitalisation transition and outbox event atomically after validating asset identity, acquisition/capitalisation date, cost basis, entity/ledger and supporting evidence. |
| Request facts / scope | ASSET_CAPITALIZED; asset ID and stable event/idempotency identity; entity/ledger; effective date; cost/currency; source acquisition reference; relevant asset class/useful-life and tax/accounting facts defined by the approved payload schema. |
| Producer obligations | Own asset register, capitalisation decision, cost basis and supporting evidence; atomically persist event/outbox; preserve asset/source references and actor approval. |
| Receiver obligations | Books validates producer trust, scope, event schema, currency/period and relevant Books control-account ownership; derives posting using Books-owned accounting policy; deduplicates and persists event/journal result. |
| Acknowledgement / result | Books returns event and journal IDs; Assets stores the receiver result against the asset/capitalisation event. |
| Failure / recovery / reconciliation | Retry with same key; dead-letter permanent validation failures; reconcile asset cost/register additions to Books fixed-asset control accounts. Depreciation and disposal are separate event contracts with their own payloads and rules. |
| Security / provenance | Separate initiating asset officer/approver from Assets technical producer. Preserve evidence and delegation chain; do not infer actor from HMAC. |
| Current status / evidence | Assets outbox producer and Books receiver path exist for capitalisation/depreciation/disposal events. Per-event schema completeness and universal provenance remain #1131/#1102/#1103/#1104 concerns. |

#### G.6 Leasing → Books: lease lifecycle event

| Contract field | Contract definition |
|---|---|
| Contract identity/type/version | LEASE-LIFECYCLE-FACT; BUSINESS_EVENT; live event names include lease.accepted, lease.commenced, lease.modified, lease.rate_adjusted, lease.casualty_settled, lease.terminated_early, lease.expired and lease.asset_disposed; enterprise names include LEASE_MODIFIED_OR_REMEASURED and related uppercase facts. A single versioned schema per event family is required. |
| Producer / receiver / owner | Producer and lease lifecycle fact owner: Leasing. Receiver and accounting owner: Books. |
| Business meaning | A lease agreement has undergone a specified lifecycle transition or remeasurement. Leasing reports the contractual fact and supporting lease calculations; Books independently applies accounting policy and posting rules. |
| Trigger / preconditions | A validated Leasing domain transition commits before its outbox event is dispatched. Contract identity, transition, effective date, calculation inputs and entity/ledger must be internally consistent. |
| Request facts / scope | Event type; lease/contract identity; stable event/idempotency key; entity/ledger; effective date; source references; versioned lease calculation facts needed for that transition (e.g. liability/ROU remeasurement inputs, rate, term or settlement values as applicable). Exact required fields vary by event and must be defined in event-specific schemas. |
| Producer obligations | Validate the lease transition and calculations; commit state/outbox atomically; use an explicit event allowlist and event-specific payload schema before persistence; preserve contract/version and actor evidence; never send GL instructions. |
| Receiver obligations | Books verifies Leasing producer identity and scope; validates event type/schema, source facts, posting rules and control-account ownership; derives the journal and returns durable result. |
| Acknowledgement / result | Books event and journal IDs are returned and linked to the originating Leasing outbox event. |
| Failure / recovery / reconciliation | Stable-key retry, permanent rejection/dead-letter and explicit correction/reversal/remeasurement events. Reconcile lease liability and ROU schedules to Books control accounts by entity/ledger and effective date. |
| Security / provenance | Separate lease officer/approver, delegated authority and Leasing technical producer. Verify receiver-side producer proof; preserve initiating actor separately. |
| Current status / evidence | IMPLEMENTED (#1178, #1208). Producer-side allowlist/schema validation (#1118) guards every route and fixed emitter before `outbox_events` persistence; active Leasing routes emit canonical `UPPER_SNAKE_CASE` event names (`LEASE_ACCEPTED`, `LEASE_COMMENCED`, `LEASE_SCHEDULE_POSTED`, `LEASE_MODIFIED`, etc.) per ADR-0043 (#1208) while Books retains bounded dual-acceptance for deprecated `lease.*` replays. Books validates the signed producer and immutable schema, derives journals through fixed handlers for remeasurement, reclassification and termination, and fails closed on inconsistent facts or missing/ambiguous control accounts. Mounted evidence: `test/integration/cross-module/leasing-books-posting-contract-e2e.test.js`, `test/integration/books/leasing-enterprise-ledger-events.test.js`, and `test/contracts/events/ledger-event-naming-standardisation.test.js`. Reconciliation: `GET /leasing/api/v1/reconciliation/control-balances` supplies role balances and pending outbox net to Books tie-out. Residual: fixed enterprise events have no source-linked reversal API, and five declared-only names (`LEASE_RENT_BILLED`, `LEASE_PERIOD_ACCRUAL`, `LEASE_PAYMENT_SETTLED`, `LEASE_RESIDUAL_DISPOSED`, `LEASE_CREDIT_ADJUSTMENT`) remain receiver vocabulary. |

### H. Contract ownership and review RACI

RACI is assigned by role, not by individual name. A is accountable for the decision/result; R performs the work; C is consulted; I is informed. Each contract has one accountable business owner and one accountable receiver owner for its own domain responsibilities; the shared architecture/security reviewers do not take over either module's business ownership.

| Activity | Producer module owner | Receiver module owner | Cross-module architecture (#1109) | Security/provenance architecture (#1104/#1102/#1103) | Registry/conformance (#1131) |
|---|---|---|---|---|---|
| Define business fact/intent and source schema | A/R | C | C | C | I |
| Define receiver operation, validation and result | C | A/R | C | C | I |
| Approve interaction type and ownership boundary | R | R | A | C | C |
| Define authentication, authorisation, delegation and scope requirements | R | R | C | A | C |
| Define initiating actor and audit/causation lineage | R | R | C | A | C |
| Define idempotency, delivery, acknowledgement and recovery mechanics | R | A/R for receiver outcome | C | C | C |
| Define financial posting/accounting policy | C | A/R (Books) | I | C | I |
| Maintain canonical machine-readable schema/registry and CI conformance | R for producer schema | R for receiver schema | C | C | A |
| Approve breaking change/deprecation affecting both ends | R | R | A for catalogue coordination | C | C |
| Verify source implementation and update catalogue evidence | R | R | A | C | C |

**Ownership rule:** the producer cannot approve a receiver's internal processing or claim receiver acceptance; the receiver cannot redefine the producer's business fact. Both owners must accept a cross-module contract change. #1109 coordinates the catalogue and boundary; it does not become the implementation owner of every module contract.

**AC-02.1 evidence mapping:** G.1–G.6 provide the completed representative producer/receiver contract profiles for Receivables, Treasury, Payroll, Stock, Assets and Leasing. Section H provides the ownership/RACI matrix. Sections A–F provide the canonical template, type semantics, responsibility boundary, required fields, source reconciliation and review rules.


## 13. AC-03.1 — Existing contract and implementation reconciliation (2026-12-30)

**Purpose and method**

This reconciliation compares the catalogue's business interactions and 12-module/66-pair inventory against the current module identity registry, module-role registry, cross-module contract registry, compatibility manifests, Books command/event surfaces, OpenAPI, module specifications, posting-rule register, producer/receiver source paths and contract tests. It records what each artefact actually proves. Registry presence, an accepted event type, a handler, a test fixture or a specification alone is not treated as proof of a production interaction.

The event-by-event producer/Books-handler audit is maintained in `docs/specs/accounting-posting-rules-register.md` §§2–3. The pairwise relationship dispositions and existing remediation crosswalk are recorded earlier in this catalogue (§§11.23–11.26 and §D of the inventory pass). The matrix below is the reconciliation index, not a replacement for those detailed source-backed rows.

### 13.1 Registry and contract artefact crosswalk

| Existing artefact | What it authoritatively represents | Catalogue mapping | Reconciliation result / limitation |
|---|---|---|---|
| `src/models/shared/module-registry.js::CANONICAL_MODULE_REGISTRY` | Canonical immutable module identity, aliases, namespaces and governance metadata. | Producer/receiver identity fields on each interaction; all 12 operational modules. | **IDENTITY SOURCE — NOT AN INTERACTION REGISTRY.** Keep identity resolution separate from module role and business contract. Alias resolution does not prove a producer or receiver path. |
| `src/models/erp/sod-conflict-matrix.js::MODULE_ROLE_CATALOG` | The 12-module RBAC/SoD role catalogue. | Module inventory and ownership participants. | **MODULE SET SOURCE.** It identifies the operational module set, not the set of supported interactions. |
| `src/models/shared/cross-module-contracts.js::CROSS_MODULE_CONTRACT_REGISTRY` | One coarse producer/consumer role, entrypoint, outbox/dispatcher metadata, idempotency-scope description and reconciliation description per module. | Module-level interaction index and delivery metadata. | **PARTIAL / COARSE.** Its parity validator checks one row per module, not one row per interaction, schema, producer/receiver pair or execution path. It cannot be treated as the canonical business contract catalogue. |
| `validateCrossModuleContractRegistry()` and `test/contracts/events/cross-module-conformance.test.js` | Module-key/role/required-metadata parity and a 12-row count assertion. | Registry-to-module-set coverage. | **IMPLEMENTED TEST GATE — NARROW.** It proves module registry parity only. It does not prove every event, command, query, acknowledgement, receiver or runtime path is represented. |
| `validateEventEnvelope()` | Generic helper shape: `schemaVersion`, uppercase `eventType`, `sourceSystem`, `idempotencyKey`, positive `ledgerId`, `effectiveDate`, object `payload`; rejects caller-supplied trust flags. | Intended transport-envelope validation reference. | **TEST-ONLY.** Current source search finds the helper definition and isolated test call, not a production route/producer/dispatcher/receiver call. The conformance document must not imply live enforcement. |
| `src/models/shared/compatibility.js::MODULE_MANIFESTS` and `SUPPORTED_LEDGER_EVENT_VERSIONS` | Provider/consumer API and DB-schema compatibility metadata; current Books ledger-event version set. | Contract version/lifecycle and compatibility references. | **SEPARATE VERSION DOMAIN.** Manifest semver, DB schema version, live `eventVersion`, generic `schemaVersion` and business contract version are not interchangeable. The live Books event version set is `[1]`. |
| `src/models/accounting/commands.js::ACCOUNTING_COMMAND_CONTRACTS` | Six Books accounting command descriptors, permission metadata, arbitrary-posting-line policy and descriptive required-field arrays. | Books command interactions and receiver-owned command semantics. | **PARTIAL.** `requiredFields` is descriptive metadata, not a central runtime schema. `executeCommand()` dispatches to domain services for command-specific validation. `journal.post_external` is a distinct explicitly authorised Books command and must not be conflated with ordinary subledger event contracts. |
| `src/models/accounting/ledger-events.js::SUPPORTED_LEDGER_EVENT_TYPES` | Event-type discovery list and event names used by Books processing/handlers. | Books receiver-side event mapping. | **PARTIAL.** This is not a complete producer inventory or a complete machine-readable per-event payload schema. A listed handler/event name does not prove a current producer exists or that its payload is fully specified. |
| `POST /api/v1/ledger-events` in `src/controllers/ledger-events.js` and Books ledger-event service | Live Books event ingestion boundary, version check, authenticated producer proof/source namespace checks, ledger scope and Books domain/posting processing. | Receiver endpoint and receiver responsibilities for trusted Books event interactions. | **IMPLEMENTED RECEIVER WITH DISTRIBUTED VALIDATION.** Live wire uses `eventVersion` (currently `1`), and current event names include uppercase and lower-case forms. It is not the generic helper's `schemaVersion`/uppercase-only envelope. |
| `POST /api/v1/accounting/commands`, `ACCOUNTING_COMMAND_CONTRACTS`, `docs/specs/canonical-accounting-commands.md` | Published Books command boundary and six command types. | Command-type catalogue entries where a module/external client actually invokes this endpoint. | **PARTIAL MACHINE CONTRACT.** OpenAPI exposes generic object payload shape; required-field metadata is not a per-command schema. Keep command producer, caller and command result mapped separately from ledger events. |
| `docs/openapi/v1.json` / `docs/api/books-v1.md` | Published HTTP API paths, headers, security schemes, request/response documentation. | Synchronous command/query and receiver endpoint references. | **API REFERENCE, NOT FULL CROSS-MODULE CATALOGUE.** It does not enumerate all asynchronous producer events, their source-side outboxes, receiver-specific payload rules or reconciliation lifecycle. |
| `docs/specs/accounting-posting-rules-register.md` §§2–3 | Source-audited distinction between emitted producer events, Books-supported handlers, direct Books journals and operational-only workflows. | Event-by-event Books producer/receiver mapping. | **BEST EXISTING EVENT CROSS-CHECK.** Its statuses are retained below; accepted handler-only events are not promoted to IMPLEMENTED producer/receiver contracts. |
| Module specifications under `docs/specs/modules/` and domain posting specifications | Intended domain scope, business workflows, and module-specific contract descriptions. | Business meaning, producer-owned facts and domain responsibilities. | **MIXED FIDELITY.** Some specifications describe target paths or event names not found in current producer/receiver code. Source-audited implementation status in the posting register and catalogue takes precedence until the affected module specification is corrected. |
| `docs/specs/cross-module-contract-conformance.md` | Existing technical registry, event-envelope, trust and shared delivery conformance statements. | Technical evidence linked to each business contract. | **CORRECTED TO MATCH SOURCE.** It now explicitly distinguishes the test-only generic validator from the live Books endpoint and makes technical conformance subordinate to the business catalogue. |
| `test/contracts/events/cross-module-conformance.test.js` and `npm run check:compatibility` | Registry parity, generic helper examples, HMAC helper behaviour, atomic outbox and Payables adapter lifecycle/fault cases. | Test evidence for the specific mechanisms exercised. | **PARTIAL TEST COVERAGE.** This suite is not evidence that all module producers, all event payloads, all Books handlers or all non-Books interactions have end-to-end conformance tests. Existing module-specific tests remain separately referenced in the inventory. |

### 13.2 Module-role registry reconciliation

The following is the source-backed mapping of all 12 `MODULE_ROLE_CATALOG` entries to the coarse `CROSS_MODULE_CONTRACT_REGISTRY` role and the actual interaction families. Role parity is verified by the existing contract test; the interaction status is deliberately more granular.

| Canonical module | Registry role | Catalogue interaction families / current source mapping | Reconciliation disposition |
|---|---|---|---|
| Books | `consumer` | Receives trusted ledger events at `POST /api/v1/ledger-events`; separately exposes Books accounting commands and queries. | **IMPLEMENTED RECEIVER / PARTIAL CONTRACT SCHEMAS.** Receiver exists; per-event schema and central command-schema enforcement are incomplete. |
| Receivables | `trusted_events` + metadata query | Ten AR event families (invoice, adjustments, cash received/applied/reversed, receipt reversed, bad-debt provision and write-off) to Books; published authenticated Books metadata query for currency/tax versions; separate Treasury bank-settlement fact. | **IMPLEMENTED / VERIFIED under #1031.** Producer authority/provenance, reversal compensation, metadata scope and lifecycle verification are covered by Receivables and metadata API tests; #1042 retains Treasury settlement boundary. |
| Payables | `trusted_events` | `PAYABLES_INVOICE_POSTED` to Books; approved payment-batch hand-off to Treasury; returned payment outcome linked to Books' Treasury settlement/return events. | **IMPLEMENTED HANDSHAKE / PARTIAL END-TO-END CONTRACT.** Invoice posting is distinct from payment dispatch and bank settlement. Production Payables→Treasury hand-off is verified under #1111. Legacy `PAYABLES_PAYMENT_DISPATCHED` is Books-handler-only; #1030/#1108/#1042 retain bounded gaps. |
| Leases | `trusted_events` | Lease lifecycle/accounting events and Novated opening/reversal events to Books; separate Payroll/Treasury acknowledgement interactions. | **IMPLEMENTED (#1178).** Producer validation (#1118), immutable schemas, fixed Books handlers and reconciliation are verified. Legacy and uppercase event families remain distinct; six receiver-only uppercase names are declared-only vocabulary. |
| Loans | `trusted_events` | Opening, interest accrual/adjustment and repayment events to Books; liability reclassification/modification producers also exist and have immutable v1 receiver schemas; separate Loans↔Treasury/Tax paths. | **PARTIAL — exact default rejection is integration-tested.** The two lifecycle producers reach Books but are dead-lettered as `422 UNMAPPED_EVENT_TYPE` in the standard seeded ledger because no built-in/default journal mapping exists. Arbitrary deployed custom Posting Rules were not enumerable in this source-only review. #1112 AC-01.1 records the verified producer/receiver outcome; AC-02.1 defines the missing Books-owned accounting contract. `LOAN_INTEREST_ADJUSTED` remains handler-only where no current emitter is evidenced. |
| Stock | `trusted_events` | Core perpetual inventory emits `STOCK_INVENTORY_PURCHASED`, `STOCK_INVENTORY_SOLD` and `STOCK_INVENTORY_COUNT_ADJUSTED` through `stock_inventory_outbox`; consumables emits its separate `STOCK_CONSUMABLE_*` events through `stock_outbox`. | **API-BOUNDARY IMPLEMENTED IN MAIN.** Books owns event validation and journal creation. Stock command idempotency, delivery idempotency, ledger-scoped recovery, dead-letter visibility and initiating-principal provenance are implemented and covered by the merged real-HTTP integration. AC-04.1 correction/reversal disposition and full control-balance reconciliation remain open under #1110. |
| Payroll | `hybrid` | Durable Books `journal.post_external` command path; separate `PAYROLL_DEDUCTION_ACKNOWLEDGED` outbox to Leasing. | **IMPLEMENTED DISTINCT CONTRACTS / PARTIAL COARSE REGISTRY.** `PAYROLL_RUN_POSTED` is retired under #1179, not a Books handler or evidence of a Payroll event producer. The Books command and Leasing acknowledgement must remain separate contracts; #1179/#1182 and #131 retain their respective lifecycle scopes. |
| Treasury | `trusted_events` | Opening, bank fee, interest, transfer, AR receipt settlement, provider PAYMENT, AP payment settlement/return, signed Payables hand-off receiving and separate Leasing remittance delivery. | **IMPLEMENTED CORE / PARTIAL EVENT COVERAGE.** Provider PAYMENT posting is verified under #1133. `TREASURY_DEPOSIT_PLACED` and `TREASURY_DEPOSIT_MATURED` have Books handlers but no current producer was verified in the source audit. Settlement events remain distinct from payment instruction and receipt capture; #1042 owns remaining AP return/callback gaps. Payables hand-off receiving is verified under #1111. |
| Assets | `trusted_events` | Capitalisation, depreciation and disposal events to Books. | **PARTIAL.** Acquisition/depreciation paths exist; current generic `ASSET_DISPOSED` handler does not construct complete cost/accumulated-depreciation/proceeds/gain-loss derecognition. #1180 owns the module interaction remediation. |
| Projects | `trusted_events` | Source-linked cost allocation, billable-WIP accumulation/release, PoC revaluation and CIP commissioning transfer to Books; `PROJECT_WIP_RECOGNIZED` retired. | **IMPLEMENTED/VERIFIED under #1181 AC-03/AC-04 and #1114**: mounted producer→outbox→Books paths and exact control-balance reconciliation; v1 cost remains legacy compatibility only. |
| Investments | `trusted_events` | Trade buy/sell producer paths; Books also lists dividend, realised gain and generic settlement handlers. | **PARTIAL.** Current service emitter evidence for dividends/corporate actions was not verified. #1040 AC-07 owns the related interaction decision and remediation. |
| Tax | `none` | Read-only statutory workpaper and reporting interactions; no Tax-owned Books event producer found. | **CONFIRMED NO TAX→BOOKS EVENT PRODUCER** on reviewed source. Tax's reporting/query dependencies remain separate catalogue interactions; a proposed `tax.bas_settlement` name is not a live event. |

**Role parity conclusion:** the technical registry contains the same 12 operational module keys as `MODULE_ROLE_CATALOG` and the existing test asserts a 12-entry registry. This establishes module-role parity only. It does not establish per-interaction completeness or runtime conformance.

### 13.3 Cross-cutting wire-format and command/event discrepancies

1. **Generic event envelope is test-only.** `validateEventEnvelope()` accepts `schemaVersion` values `1`, `1.0`, `2`, uppercase-only event names and an `entry.*` `sourceSystem`; source search found only its definition and the isolated contract test. Do not describe it as production validation or connect it unchanged to Books.
2. **Live Books event version differs.** `POST /api/v1/ledger-events` validates `eventVersion` against `SUPPORTED_LEDGER_EVENT_VERSIONS = [1]`; its event vocabulary contains uppercase and lower-case names. The generic helper and live API are separate wire contracts until #1131 deliberately reconciles them.
3. **Event discovery is not a schema registry.** `SUPPORTED_LEDGER_EVENT_TYPES` is exposed by `GET /api/v1/ledger-events/types` and is used by Books event processing, but it does not itself define producer evidence or payload shape. The separate AC-02 aggregate registry maps all 68 supported v1 names to immutable schema artifacts. A handler-only name must remain so classified; `DECLARED_ONLY` registration does not invent a producer.
4. **Command metadata is not a complete executable schema.** `ACCOUNTING_COMMAND_CONTRACTS` lists six Books command types and descriptive `requiredFields`, but that array is not centrally enforced as a schema. Domain services perform command-specific validation; OpenAPI's command payload remains generic. #1131 owns machine-readable schema/runtime reconciliation.
5. **Version domains must remain distinct.** Canonical module identity, API/DB compatibility manifests, business contract version, live Books event version, generic envelope schema version and release version are separate. The current compatibility manifest reports Books event version `1`; it does not prove that every business event has a versioned payload schema.

### 13.4 Event-family implementation reconciliation and existing ownership

The source-audited producer/handler distinctions in `docs/specs/accounting-posting-rules-register.md` §§2–3 are retained as the detailed event matrix. The material reconciliation outcomes are:

| Family | Verified current state | Explicit gap/disposition | Existing owner |
|---|---|---|---|
| Receivables → Books | Ten AR event families have producer/outbox and Books posting paths including compensating reversal events; Books metadata API is published and signed; cash receipt and application are separate; Treasury settlement is separate. | VERIFIED under #1031 for event, reversal, metadata API and reconciliation paths; no consolidation of receipt capture with bank settlement. | #1031, #1108, #1042 AC-03/AC-05 |
| Payables → Books/Treasury | Invoice posting is a Books event; approved payment batches hand off through the signed production route verified under #1111; bank settlement/return are separate Treasury events. | Legacy Books payment-dispatched handler has no current producer; do not treat payment-batch handoff as bank settlement. | #1030, #1111 verified, #1042 AC-02/#1042 |
| Leasing → Books | Producer validation, outbox, canonical `UPPER_SNAKE_CASE` event emission (ADR-0043 / #1208), immutable v1 schemas, Books handler paths and control-balance reconciliation are implemented and tested. | Five receiver-only uppercase names remain declared-only vocabulary; deprecated `lease.*` aliases remain in bounded dual-acceptance until sunset. | #1178 and #1208 verified |
| Loans → Books | Opening, interest accrual and repayment current paths; event list includes additional event types. | Reclassification/modification producer/receiver gaps; handler-only interest adjustment status must remain explicit. | #1112 |
| Stock → Books | Perpetual inventory uses `stock_inventory_outbox` and signed Books API events; consumables uses its separate `stock_outbox` and event names. | API-boundary implementation is merged in main; actor-provenance, retry/replay and restart evidence passed CI. AC-04.1 correction/reversal and full reconciliation acceptance remain under #1110. Stock's eight immutable v1 schema registrations are published in the #1269 AC-02 aggregate; the live receiver now selects them by exact pair under AC-03.1. |
| Payroll → Books/Leasing | Books posting uses durable command path; Leasing receives a separate deduction acknowledgement. | Do not model `PAYROLL_RUN_POSTED` as current Payroll producer event; coarse hybrid registry must map both distinct contracts. | #1179, #1182, #131 |
| Treasury → Books/Leasing | Current bank fee/interest/transfer, AR/AP settlement and provider PAYMENT paths; separate Leasing remittance outbox. | Deposit placed/matured Books handlers lack verified current producer; provider return receipt posting and AP return/callback gaps remain. | #1133 verified; #1042 AC-02/AC-03/AC-05 |
| Assets → Books | Acquisition and depreciation producer paths exist. | Generic disposal handler does not implement complete multi-line derecognition. | #1180 |
| Projects → Books | Cost-allocation producer path exists. | WIP recognition and asset capitalisation Books handlers have no verified current producer. | #1181 |
| Investments → Books | Trade buy/sell paths exist. | Dividend/corporate-action producers not verified; handler-only types remain declarations, not active producer contracts. | #1040 AC-07 |
| Tax ↔ other modules | Read-only workpaper/reporting/query paths; no Tax Books event producer. | `tax.bas_settlement` in module documentation is recommendation/target only. | #1037 and existing Tax interaction owners |

No new remediation issue is created by this reconciliation. Every material gap above has an existing owner or an explicit no-producer/target-only disposition. If a later source review finds an independently actionable gap not covered by those issues, it must be duplicate-searched and logged under the canonical issue standard before implementation.

### 13.5 Test and evidence boundary

Source and documentation reviewed for this reconciliation include:

- Module identity: `src/models/shared/module-registry.js`.
- Module role set: `src/models/erp/sod-conflict-matrix.js`.
- Coarse contract registry and generic validator: `src/models/shared/cross-module-contracts.js`.
- Compatibility/version metadata: `src/models/shared/compatibility.js`.
- Books event API and processor: `src/controllers/ledger-events.js`, `src/models/accounting/ledger-events.js`.
- Books commands: `src/models/accounting/commands.js`, `docs/specs/canonical-accounting-commands.md`, `docs/openapi/v1.json`, `docs/api/books-v1.md`.
- Producer/receiver status: `docs/specs/accounting-posting-rules-register.md`, `docs/specs/receivables-books-posting-rules.md`, and affected module specifications.
- Stock source: `apps/stock/db.js`, `apps/stock/consumables.js`, `apps/stock/inventory-service.js`.
- Contract tests: `test/contracts/events/cross-module-conformance.test.js` and the module-specific tests indexed in §§11.4, 11.25 and 11.26.

The contract test was inspected, not executed in this documentation pass. Its assertions cover module registry parity, generic helper examples, HMAC helper behaviour, atomic outbox rollback and the Payables adapter lifecycle/fault cases; they do not establish exhaustive end-to-end conformance for every catalogue interaction. No test execution or CI result is claimed here.

**AC-03.1 conclusion:** The existing module identity, role, compatibility, command, event, API, module-specification, posting-rule and test artefacts are now mapped to the canonical catalogue. The 12 module roles reconcile to the module set, while per-interaction coverage and source truth remain separately classified. Test-only validators, handler-only events, target-only specification rows, direct in-process Books calls, stale registry metadata and incomplete payload schemas are explicitly recorded with their existing remediation owners. **AC-03.1 is complete as a source/documentation reconciliation; it does not claim the identified implementation gaps are fixed.**

---

## 14. Module-Scoped Route Authorisation & Trusted Reference Pickers (ADR-0036)

Per [ADR-0036](../adr/0036-module-scoped-permission-isolation-and-inter-module-trust.md) (`#1213`):

- **Module-owned route guards:** Local module API routes must authorise exclusively via their own module's subrole/capability rather than foreign Books permissions (`apps/loans/app.js` uses `loans:facility:viewer`; `apps/leases/app.js` uses `leases:contract:viewer`; Stock reversal/recovery is tracked separately in `#1211`).
- **Trusted reference pickers:** Foreign reference lookups (`books:tax_code`, `treasury:account`, `projects:project`, `stock:item`) are exposed through `GET /api/v1/modules/:module/pickers/:pickerKey` (`src/models/auth/reference-pickers.js`), backed by inter-module trust and minimal non-sensitive field projection.
- **Payables → Assets capital purchases (`#1183`):** Upgraded from `DECLARED ONLY / MANUAL-OR-PLANNED` to **IMPLEMENTED & VERIFIED** (`PAYABLES_CAPITAL_PURCHASE_REQUESTED` / `PAYABLES_CAPITAL_PURCHASE_REVERSED` v1.0, signed `X-Entry-Module-Auth` receiver at `POST /assets/api/v1/capital-purchase-requests`, `asset_acquisition_requests` & `asset_source_links`, downstream `ASSET_CAPITALIZED` Books outbox linkage; verified by `test/integration/cross-module/payables-assets-capital-purchase.test.js`).


### Projects ↔ Books WIP-recognition source audit — 2027-01-01

**AC-03 disposition: IMPLEMENTED/VERIFIED in PR #1308 (`4a37d79d`).** The earlier AC-01.2 source finding that no WIP-recognition producer existed is superseded: mounted `POST /api/v1/projects/:id/wip/accumulate`, `/wip/release` and `/poc/revalue` persist workpapers/outbox facts for `PROJECT_BILLABLE_WIP_ACCUMULATED`, `PROJECT_BILLABLE_WIP_RELEASED` and `PROJECT_POC_REVALUED`; `computeProjectEvmAndPoc()` remains a metrics endpoint. `PROJECT_WIP_RECOGNIZED` is retired and rejected. The mounted production boundary is proven by `test/integration/cross-module/projects-books-ac03-production-boundary.test.js`; keep CIP commissioning (#1114) and billable-WIP invoicing (#1117) separate.

### Projects ownership boundary confirmed for AC-01.3

| Fact / hand-off | Source authority | Receiver authority | Current production disposition | Owner |
|---|---|---|---|---|
| Project/WBS cost allocation to Books | Projects owns project/WBS attribution and cost entry. | Books validates source/scope/amount and derives source-linked reclassification. | `PROJECT_COST_ALLOCATED` v2 mounted producer/receiver path verified under #1181 AC-03; control-balance tie-out verified AC-04.3. | #1181 |
| WIP / PoC revenue recognition to Books | Projects owns recognition decision, persisted workpaper and source facts. | Books owns billable-WIP/PoC journal derivation. | `PROJECT_BILLABLE_WIP_ACCUMULATED`, `PROJECT_BILLABLE_WIP_RELEASED`, `PROJECT_POC_REVALUED` implemented/verified; umbrella event retired. | #1181 |
| CIP commissioning to Assets | Projects owns approved CIP source costs and commissioning decision. | Assets owns fixed-asset record; Books owns accounting effect. | No automatic Projects→Assets producer; manual Assets API call in Layer 4 test only. | #1114 |
| Supplier invoice cost attribution to Projects | Payables owns invoice/line and approval; Projects owns accepted WBS attribution. | Projects receives source cost through the mounted in-process receiver; Books retains AP journal authority and reclassifies without duplicate AP. | IMPLEMENTED and VERIFIED under #1115 AC-03.1/AC-04.1 by `payables-projects-cost-attribution.test.js`. | #1115 |
| Project material request and actual Stock consumption | Projects owns WBS demand; Stock owns physical issue and actual FIFO/WAC cost. | Projects dispatches signed HTTP requests; Stock validates/records issue and dispatches signed HTTP actual FIFO/WAC cost; Projects records source-linked WBS cost/reversal and Books reclassifies Stock COGS. | IMPLEMENTED and VERIFIED under #1116 AC-02.1/AC-03.1–AC-04.1 by `projects-stock-material-attribution.test.js`. | #1116 |
| Billable WIP to Receivables | Projects owns billable time/expense/milestone facts. | Receivables owns customer invoice, tax and AR lifecycle. | IMPLEMENTED and VERIFIED under #1117 AC-02.1/AC-03.1/AC-03.2/AC-04.1: durable signed invoice/credit-note request, Receivables receiver/ack, acknowledgement-gated BILLED state and reconciliation. | #1117 |

These are separate facts, not alternate descriptions of one “project cost” event. A source cost must not be double-counted when attributed, consumed, capitalised, recognised or invoiced across module boundaries. Books remains the sole journal authority.


## 12. Books event-schema registry publication (#1269 AC-02)

The canonical Books event-schema registry is source-controlled at `src/models/shared/books-ledger-event-schema-registry.js`. It composes the domain-owned artifact sets including Payables and Receivables 12 (including `AR_CASH_APPLICATION_REVERSED` and `AR_CASH_RECEIPT_REVERSED`) into 77 exact registrations including supported v2 project-cost events. Each registration has a stable contract ID, unique schema ID, artifact locator, canonical SHA-256 digest, accountable business owner, producer evidence (or an explicitly empty producer list for `DECLARED_ONLY`), Books receiver boundary, lifecycle and implementation status. The aggregate validator checks completeness against `SUPPORTED_LEDGER_EVENT_TYPES`, global uniqueness and artifact integrity.

This registry is the authoritative published contract inventory and governs production event acceptance through exact `(eventType,eventVersion)` lookup under #1269 AC-03.1. AC-03.2 verifies that unknown/unregistered pairs are rejected before inbox/journal side effects. Posting Rules remain independent accounting mappings and cannot create schema registrations. Posting Rules remain independent accounting mappings and cannot create schema registrations.

## Projects ↔ Books cost/WIP contract decision — #1181 AC-02

The canonical business contract is [Projects-to-Books Project Cost and WIP Business Contract](projects-books-cost-wip-business-contract.md).

The interaction is not one generic "project WIP" posting:
- Project cost allocation is source-linked attribution of a cost already recognised by its authoritative source; it must not duplicate the source cash/AP/inventory/payroll credit.
- CIP, billable cost-WIP accumulation/release, and PoC contract-asset/liability revaluation are distinct business facts.
- `PROJECT_WIP_RECOGNIZED` is retired; Books rejects it with `PROJECT_EVENT_TYPE_RETIRED`.
- `PROJECT_COST_ALLOCATED` v2 source-linked producer/receiver enforcement and the distinct billable-WIP/PoC event families are implemented and verified under #1181 AC-03 (PR #1308); v1 remains legacy compatibility only.

This decision does not absorb Payables→Projects (#1115), Stock→Projects (#1116), Projects→Assets (#1114), or Projects→Receivables (#1117).

## #1045 registry and posting-rules reconciliation — 2027-01-02

- **Assets:** disposal and depreciation producer-to-Books paths verified. Projects CIP commissioning remains #1114.
- **Projects:** source-linked cost, billable WIP and PoC production paths verified under #1181, Stock material cost attribution under #1116, and billable-WIP invoicing to Receivables under #1117. Retired `PROJECT_WIP_RECOGNIZED` must not be reintroduced. Residual hand-offs remain #1349 and #1039.
- **Investments:** trade-buy, FIFO trade-sell and realised-gain paths verified. Dividends and corporate actions remain receiver vocabulary. Tax and Treasury adapters remain owned by #1040 and #1037.
- **Loan:** scoped control balances, API-only Treasury and Books boundaries, and reclassification/modification posting contracts verified under closed #1033 and #1112.
- **Registry:** Stock and Loan are evidence-backed implemented and verified entries. Remaining partial modules retain their owning lifecycle issues. Canonical control-account exclusions are explicit for Stock, Investments, Projects, Assets and Tax candidates.

## Webhook egress hardening resolution (#1122) — 2027-01-02

Outbound webhook destinations now enforce the approved policy at subscription creation and every dispatch attempt. HTTPS is required except for an explicit local-development loopback exception. URLs are parsed and canonicalised. Every resolved IPv4 and IPv6 address must be public. Production transport pins the validated address with strict TLS verification and no forwarding proxy. Redirects are never followed and become permanent dead-letter failures. Optional `ENTRY_WEBHOOK_ALLOWED_HOSTS` restricts approved destinations. Evidence is in `test/integration/books/webhook-destination-policy.test.js` and `test/integration/books/outbox-webhooks.test.js`. Subscription audit attribution remains #1103.

## Messaging architecture authority

Asynchronous delivery guarantees and deployment-profile decisions are governed by [Cross-Module Messaging Architecture](cross-module-messaging-architecture.md) and [ADR-0040](../adr/0040-broker-independent-messaging-architecture.md). Interaction semantics and ownership in this catalogue remain authoritative.

## Business action lineage and report contract (#1127)

Business Action IDs, module evidence publication, audit-record resolution and the read-only end-to-end report contract are defined in [Business Action Lineage and Reporting](business-action-lineage-and-reporting.md) and [ADR-0041](../adr/0041-business-action-lineage-registry-and-report.md). This supplements interaction records without changing module ownership.
