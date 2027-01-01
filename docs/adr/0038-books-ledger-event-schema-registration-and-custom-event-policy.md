# ADR-0038: Books Ledger-Event Schema Registration and Custom-Event Policy

- **Status:** Accepted and implemented — canonical 68-pair v1 registry is enforced by exact-pair Books receiver lookup; AC-03.2 tests prove fail-closed rejection before inbox/journal mutation.
- **Date:** 2027-01-01
- **Tracks:** [#1269](https://github.com/chrissherlock/entry/issues/1269)
- **Depends on:** [ADR-0037](0037-independent-business-event-and-security-envelope-versioning.md), [#1131](https://github.com/chrissherlock/entry/issues/1131)
- **Companion specifications:** [Cross-Module Contract Conformance](../specs/cross-module-contract-conformance.md), [Cross-Module Business Interaction Catalogue](../specs/cross-module-interaction-catalogue.md)

## Context

ADR-0037 requires Books to select an immutable payload schema using the exact `(eventType, eventVersion)` pair and forbids generic, latest, nearest or default schema fallback. The source inventory in #1269 AC-01.1 identified all 68 built-in Books event names and reconciled their producer payload semantics. At the time of the original decision, the implementation still synthesised a generic v1 payload schema for most event names. #1269 AC-03 now removes that fallback and uses the canonical registry at the live receiver.

Books Posting Rules are separately configurable, ledger-scoped accounting mappings. Their event names are normalised and may be open-ended; a Posting Rule does not define the business meaning or payload shape of the event it maps. Treating a Posting Rule as event registration would allow a database configuration row to implicitly expand the receiver's accepted protocol.

## Decision

### 1. Canonical registration record

Every event/version pair that Books accepts MUST have one source-controlled registry record with these fields:

| Field | Requirement |
|---|---|
| `contractId` | Stable deterministic ID for this exact event contract version; independent of declaration order or array index. |
| `eventType` | Exact canonical wire name. Registry lookup is case-sensitive and does not trim, case-fold or alias names. |
| `eventVersion` | Positive safe JSON integer. Combined with the exact event type, this is the unique registration key. |
| `schemaId` | Stable globally unique immutable identifier for the payload schema. It resolves to exactly one schema artifact and is never reassigned. |
| `schemaArtifact` | Repository path and exported schema symbol for a source-controlled artifact. It is not generated from a generic schema template or loaded from Posting Rule/database configuration. |
| `schemaSha256` | SHA-256 digest of the canonical serialized schema artifact, detecting any in-place change to a published schema. Canonical serialization is defined and tested with the artifact implementation. |
| `businessOwner` | Canonical module/domain owner accountable for the event's meaning and payload semantics. |
| `producers` | Source-verified producer identities and source/outbox references; an empty list explicitly means no verified producer. |
| `receiver` | Books receiver owner and exact ingestion boundary. |
| `lifecycleStatus` | PROPOSED, APPROVED, ACTIVE, DEPRECATED, RETIRED, DEFERRED or UNSUPPORTED. |
| `implementationStatus` | Evidence-backed implementation/conformance disposition, such as IMPLEMENTED, PARTIAL or DECLARED_ONLY. It is not inferred from lifecycle or schema existence. |
| `evidence` | Source paths, test references and owning issue(s) supporting the registration. |
| `replacement` | Replacement pair and migration reference when deprecated/retired; otherwise null. |

Lifecycle, implementation status and schema registration status are separate dimensions. A schema existing does not mean a producer is implemented; a producer being implemented does not mean the schema is registered; and a handler/vocabulary declaration alone does not mean the event is active.

### 2. Identity and uniqueness

1. There is exactly one registry record for each accepted exact `(eventType, eventVersion)` pair across the Books receiver. Uniqueness is global to Books, not scoped by tenant, ledger, producer, module or Posting Rule.
2. `contractId` and `schemaId` are independently unique. A collision in a derived slug is a registration error; it must be resolved with an explicit stable identifier, never by aliasing two event names.
3. Registry lookup uses the exact canonical wire event name and integer version. Case variants are distinct names. Non-canonical whitespace or malformed names are rejected at the boundary rather than normalised to another registered contract.
4. A published `schemaId` and its schema artifact are immutable. Any change to business meaning or validation shape—including field meaning, units, type, requiredness, constraints, enum domain, authority, idempotency identity or receiver effect—requires a new event version and schema ID under ADR-0037.
5. A schema artifact's digest is computed from deterministic canonical serialization and pinned in the registry. Changing the artifact without changing its version/identity must fail registry integrity tests.

### 3. Custom Posting Rule event policy

1. A Posting Rule maps a business event to Books accounting treatment. It is not an event definition, schema registration, producer authorisation or receiver allow-list entry.
2. A custom event name MUST use `custom.<canonical-module-id>.<event-name>`. The suffix is a stable lower-case identifier and the full name must meet Books event-name length/character constraints.
3. Before a custom event can be emitted or accepted, a source-controlled registry entry MUST define its exact event/version pair, schema artifact and digest, business owner, producer/receiver references, lifecycle and evidence. This is a reviewed code/schema/documentation change, not tenant-editable schema configuration.
4. Posting Rules remain independently ledger-scoped. Multiple rules may map the same registered event for different ledgers, module scopes, role scopes or tax treatments; they do not create separate event schemas or alter event identity.
5. A Posting Rule without a corresponding ACTIVE schema registration MUST NOT make an event acceptable. Such an event is rejected before inbox/journal mutation. Conversely, a valid schema registration does not bypass the existing independent Posting Rule resolution or other Books controls.
6. Before runtime enforcement, inspect available deployed/configuration databases and reconcile every existing custom Posting Rule event name. Do not assume repository source proves that database rows exist or do not exist. No unregistered custom name is grandfathered into schema acceptance.

### 4. Lifecycle and activation

- PROPOSED and APPROVED schemas are not accepted by the production receiver.
- ACTIVE registrations are eligible for exact runtime schema lookup.
- DEPRECATED registrations remain eligible only for the documented, bounded transition and existing durable/replay obligations; they do not permit new producers. Their continued acceptance must be explicit in the receiver support policy and end at the recorded retirement gate.
- RETIRED, DEFERRED and UNSUPPORTED registrations are not accepted.
- Moving a registration to ACTIVE requires an approved schema, owner, producer/receiver responsibilities, compatibility evidence and deployed receiver support. Producer implementation status remains independently recorded.
- A handler-only or declared-only event may have a registered schema for a deliberately supported receiver contract, but it must not be labelled as having a verified producer. The registry must distinguish these facts.

### 5. Consequences and implementation boundary

- The 68-name inventory from #1269 AC-01.1 is now represented by 68 explicit source-controlled v1 registrations in src/models/shared/books-ledger-event-schema-registry.js. The five domain artifact files preserve each schema, stable contract/schema IDs, digest, business owner, producer evidence, receiver, lifecycle and implementation status. AC-02.2 verifies exact parity with SUPPORTED_LEDGER_EVENT_TYPES; this publication does not itself change production acceptance.
- The current array-index-derived interaction-catalogue IDs are no longer used for Books event contracts: the interaction registry now references each domain artifact's stable contract ID, schema ID, artifact locator and digest. The aggregate AC-02 registry checks global uniqueness and exact pair coverage.
- The interaction registry's `schema-defined` metadata references the corresponding immutable artifact registration and digest. Its `currentValidation` field now records exact ACTIVE pair lookup and pre-mutation enforcement.
- The existing eventVersion omitted-field default of v1 remains governed by ADR-0037. This ADR does not change the Books API wire format, event names, payload meanings, posting rules, security envelope or authentication/authorisation semantics.
- Runtime rejection of unregistered pairs, removal of generic schema synthesis and no-side-effect tests are implemented and verified under #1269 AC-03. Producer migration remains governed by the owning module issues; no producer payload or accounting treatment was changed here.

## Approval boundary

This ADR defines the registry contract and custom-event registration policy. It does not authorise enabling new event versions or changing current payloads. Schema artifact publication and runtime enforcement followed the dependency order in #1269 and passed exact-head CI before their acceptance gates were marked complete.


## 6. Published AC-02 registry baseline

The canonical registry is composed in `src/models/shared/books-ledger-event-schema-registry.js` from five domain-owned artifact modules:

- Leasing: 20 registrations.
- Treasury and Loans: 15 registrations.
- Payables and Receivables: 10 registrations.
- Stock: 8 registrations.
- Payroll, Projects, Investments, Assets and operational: 15 registrations.

The aggregate registry is keyed by the exact event name and positive integer event version, with no case folding, whitespace trimming, version fallback or Posting Rule-derived registration. Its integrity validator checks the 68-pair count and parity against `SUPPORTED_LEDGER_EVENT_TYPES`, global uniqueness of contract and schema IDs, schema `$id` equality, canonical SHA-256 digest, source artifact existence, immutable object graphs, accountable owner, receiver, lifecycle, implementation status and producer evidence. Producerless `DECLARED_ONLY` records must have an empty producer list.

This registry is both the publication and production selection boundary. The canonical validator resolves only an ACTIVE exact `(eventType, eventVersion)` pair and returns the immutable schema artifact; generic synthesis, case/whitespace aliases and version fallback are forbidden. The Books service validates this pair before entering the inbox/journal transaction. An unregistered pair returns non-retryable `400 EVENT_SCHEMA_VALIDATION_FAILED` and is recorded in `ledger_events_rejections`; no inbox or journal row is created. The HTTP controller continues to reject malformed/unsupported supplied versions as `400 UNSUPPORTED_EVENT_VERSION`, preserving the omitted-field v1 default.


## 7. Runtime enforcement evidence — #1269 AC-03

`src/models/shared/contract-schema-validator.js::buildLedgerEventPayloadSchema()` performs an exact lookup in `BOOKS_LEDGER_EVENT_SCHEMA_REGISTRY` using the unmodified event name and positive safe-integer version. It returns `null` unless the matching record is ACTIVE; it never synthesises a generic schema or selects a different version. `validateLiveLedgerEventContract()` applies the selected immutable artifact and retains the existing event-specific Stock cost-revaluation cross-field/idempotency checks.

`src/models/accounting/ledger-events.js::processLedgerEvent()` preserves the original wire event name rather than trimming or case-folding it before validation. For registered custom names, `resolveEventNamespaceOwner()` derives the producer module from the exact ACTIVE registration's `businessOwner` and producer evidence; the registry enforces the `custom.<businessOwner>.<lower-case-name>` form and producer/business-owner agreement. Registry validation occurs before the Books inbox/journal transaction. Rejections are recorded by the existing durable `ledger_events_rejections` policy; this audit row is intentionally distinct from accepted inbox/journal side effects.

Verification is provided by `test/contracts/events/runtime-schema-enforcement.test.js` (all 68 registered names resolve; unregistered custom/case/whitespace/version variants fail; a synthetic ACTIVE custom registration resolves its producer owner only for the exact pair and matching module; service rejection creates no inbox/journal rows) and `test/integration/books/ledger-event-idempotency-tracing.test.js` (real HTTP receiver rejects unregistered custom and non-canonical names with the same no-side-effect invariant). `test/contracts/events/interaction-contract-registry.test.js` verifies the published interaction metadata reflects the enforced runtime behaviour.

The exact-pair implementation does not alter event payload semantics, producer implementations, Posting Rule matching, supported versions, security-envelope validation or accounting treatment. AC-04 retains the wider API/OpenAPI and catalogue reconciliation.