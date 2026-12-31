# ADR-0038: Books Ledger-Event Schema Registration and Custom-Event Policy

- **Status:** Accepted — registry contract and registration policy; runtime implementation remains under [#1269](https://github.com/chrissherlock/entry/issues/1269).
- **Date:** 2027-01-01
- **Tracks:** [#1269](https://github.com/chrissherlock/entry/issues/1269)
- **Depends on:** [ADR-0037](0037-independent-business-event-and-security-envelope-versioning.md), [#1131](https://github.com/chrissherlock/entry/issues/1131)
- **Companion specifications:** [Cross-Module Contract Conformance](../specs/cross-module-contract-conformance.md), [Cross-Module Business Interaction Catalogue](../specs/cross-module-interaction-catalogue.md)

## Context

ADR-0037 requires Books to select an immutable payload schema using the exact `(eventType, eventVersion)` pair and forbids generic, latest, nearest or default schema fallback. The source inventory in #1269 AC-01.1 identified all 68 built-in Books event names and reconciled their producer payload semantics. The current implementation still synthesises a generic v1 payload schema for most event names, and the interaction registry currently overstates schema status.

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

- The 68-name inventory from #1269 AC-01.1 is the source-backed discovery baseline, not proof that every name is currently safe to accept. AC-02.2 must map each intended supported v1 pair to an explicit artifact and lifecycle decision.
- The current array-index-derived event contract IDs and generated schema slugs are not sufficient identity guarantees. AC-02.2 must replace them with stable, collision-checked IDs.
- The current `schemaStatus: 'schema-defined'` metadata is not reliable evidence of event-specific registration while generic fallback remains. The implementation must expose truthful registration state.
- The existing eventVersion omitted-field default of v1 remains governed by ADR-0037. This ADR does not change the Books API wire format, event names, payload meanings, posting rules, security envelope or authentication/authorisation semantics.
- Runtime rejection of unregistered pairs, removal of generic schema synthesis, producer migration and no-side-effect tests remain implementation work under #1269 AC-02.2 and AC-03.

## Approval boundary

This ADR defines the registry contract and custom-event registration policy. It does not authorise enabling new event versions or changing current payloads. Schema artifact publication and runtime enforcement must follow the dependency order in #1269 and pass exact-head CI before their acceptance gates are marked complete.
