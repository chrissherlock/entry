# Cross-Module Contract Conformance Specification

This specification defines Entry's cross-module contract registry, versioned event envelope rules, producer trust boundaries, and CI conformance suite (`#129`).

## 1. Canonical Module Contract Registry

`src/models/shared/cross-module-contracts.js` declares one authoritative contract record for every module registered in `MODULE_ROLE_CATALOG`:

- **`consumer`:** `books` (`POST /api/v1/ledger-events` and `src/models/accounting/commands.js`).
- **`trusted_events`:** `receivables`, `payables`, `leases`, `loans`, `treasury`, `assets`, `projects`, `investments` — each writes business state and its event-queue row atomically inside one SQLite transaction and dispatches through `packages/shared-outbox/index.js`.
- **`hybrid`:** `stock` (direct Books inventory command + consumables queue) and `payroll` (durable Books posting command + Leasing acknowledgement queue).
- **`none`:** `tax` (read-only statutory workpaper analytics).

`validateCrossModuleContractRegistry()` enforces 100% parity with `MODULE_ROLE_CATALOG` in CI so no module can be added without declaring its contract.

## 2. Versioned Event Envelope and Producer Trust

- **Target contract requirement:** every active cross-module event must have a versioned, typed business payload contract and be validated at both producer and receiver boundaries. The generic `validateEventEnvelope()` helper currently validates a separate envelope shape (`schemaVersion`, uppercase event type, `sourceSystem`, idempotency key, positive `ledgerId`, `effectiveDate` and object payload), but source review found it called only by `test/contracts/events/cross-module-conformance.test.js`; no production route, dispatcher or receiver call site was found. It is not evidence of production enforcement.
- Caller-supplied trust attributes (`trustedProducer`, `verifiedSignature`, `bypassAuth`) are rejected fail-closed.
- **Live Books wire-format distinction:** `POST /api/v1/ledger-events` currently accepts `eventVersion` (supported set `[1]`), `eventType`, `sourceSystem`, `entityId`, `ledgerId`, `effectiveDate`, `externalRef`, `description`, `payload` and idempotency/request context. Event names include uppercase and lower-case forms. This is not the generic helper's `schemaVersion`/uppercase-only shape; do not claim or implement the helper as a production validator without an explicit schema/version/namespace migration decision.
- **Receiver authority:** Books independently authenticates the request, verifies first-party module dispatch proof and canonical source identity for trusted event namespaces, and applies its own domain/posting validation. Producer-side schema validation supplements but never replaces receiver validation.
- **Provenance distinction:** technical producer authentication is not proof of the initiating human actor or delegated authority. Those identities and their audit continuity are separate contract fields, governed by #1104, #1102 and #1103.
- Server-signed HMAC dispatch headers (`signModuleDispatchHeader` / `verifyModuleDispatchHeader` in `packages/shared-config/trusted-url.js`) authenticate producer identity. Callers cannot override reserved signature headers.

## 3. Delivery, Recovery, and Conformance Gate

- **Atomic persistence:** Business mutations and queued event rows commit or roll back inside one `withTransaction` block.
- **Two-identifier acknowledgement:** Books acknowledgements must return both `ledgerEventId` and `journalEntryId`. Malformed acknowledgements never mark an event posted.
- **Permanent vs. transient errors:** Permanent `4xx` rejections move immediately to `dead_letter`. Transient `5xx` and timeout-after-commit failures retry safely using the stable idempotency key without duplicate postings.
- **CI release gate:** `npm run check:compatibility` runs `test/contracts/events/cross-module-conformance.test.js` (including the full Payables adapter lifecycle and deliberate fault-injection tests) alongside `compatibility-matrix-drift.test.js` on every push and pull request.

## 4. Open Module-Specific Follow-Ups

Module-specific gaps remain owned by their dedicated issues and are tracked in `openFollowUps` inside `CROSS_MODULE_CONTRACT_REGISTRY`:

- `#131` (Payroll full accounting lifecycle), `#141` (Stock), `#183` (Receivables negative posting roles), `#232`/`#233` (Projects/Investments deterministic keys), and `#248` (Loan HTTP endpoint permission).


## 6. AC-03.1 reconciliation status

The business catalogue's AC-03.1 reconciliation (§13) is authoritative for the mapping between module identity, module roles, coarse contract registry, compatibility manifests, Books commands/events, OpenAPI, module specifications, producer/receiver source paths and tests.

The following are explicit conformance limitations, not implied successes:

- Registry parity covers 12 module declarations, not all individual interaction contracts.
- `validateEventEnvelope()` remains test-only and is not the live Books event validator.
- Live Books ingestion uses `eventVersion` and its existing mixed-case event vocabulary; do not substitute the helper's `schemaVersion`/uppercase-only shape without an approved #1131 migration.
- `SUPPORTED_LEDGER_EVENT_TYPES` is not a per-event payload-schema registry.
- `ACCOUNTING_COMMAND_CONTRACTS.requiredFields` is descriptive metadata; it is not a centrally enforced schema.
- A Books handler without a verified producer remains handler-only; a module-specification target without a runtime path remains declared/target-only.
- Stock's in-process Books journal path and consumables outbox are separate interactions; the former violates the API-only boundary and the registry's declared outbox table differs from the actual source table.

#1131 owns cross-cutting machine-readable schema/registry/runtime reconciliation; #1118 owns Leasing producer validation; #1110 owns Stock boundary/path remediation. Module-specific event gaps remain with the existing issues named in catalogue §13.4. Technical conformance must not be promoted beyond the evidence for each individual interaction.

## 7. Contract lifecycle, ownership and change governance

The normative business lifecycle and change-control policy is defined in [the canonical interaction catalogue, §9](cross-module-interaction-catalogue.md#9-contract-lifecycle-ownership-and-change-control). This specification defines the technical conformance obligations that implement that policy.

### 7.1 Authority separation

The following authorities are linked, not interchangeable:

| Authority | Owns | Does not establish |
|---|---|---|
| Canonical interaction catalogue | Business meaning, contract owner, producer/receiver responsibilities, lifecycle decision and interaction disposition. | Runtime enforcement or successful production delivery. |
| Canonical module identity registry | Stable module identity and namespace. | SoD role, business interaction coverage or payload validity. |
| Module-role / SoD catalogue | Roles and separation-of-duties metadata. | Canonical module identity or per-interaction schema coverage. |
| Canonical contract registry and schemas | Contract ID/version, producer/receiver mapping, payload/request/response schema and compatibility declarations. | Business authority, authentication or accounting policy. |
| Compatibility manifests | Supported provider/consumer API, database and event-version ranges. | Per-interaction payload validity unless explicitly linked to schemas. |
| Producer and receiver runtime | Independent boundary validation and execution within each module's authority. | Approval to change the business meaning or lifecycle of a contract. |
| Books posting rules | Books-owned accounting derivation and posting controls. | Producer-owned business facts or permission to send arbitrary GL instructions. |

The business contract owner is accountable for meaning and lifecycle. Producer and receiver module owners are responsible for their respective boundary obligations. The registry steward owns technical completeness and drift tooling, not domain meaning. Cross-module and breaking changes require architecture approval. Security, initiating-principal and audit decisions remain with #1104, #1102 and #1103.

### 7.2 Lifecycle and versioning

Use the lifecycle states PROPOSED, APPROVED, ACTIVE, DEPRECATED, RETIRED, DEFERRED and UNSUPPORTED as defined in catalogue §9.2. Lifecycle state MUST remain separate from implementation/conformance classification and VERIFIED evidence.

Contract identity, business payload schema version, transport/API version, module/database compatibility version and application release version MUST remain distinct and explicitly linked. A patch MUST preserve the accepted message set and business meaning. A minor change may add optional capability only when supported consumers remain compatible. A major change is required when required fields, types, semantics, authority/scope, idempotency, ordering, acknowledgements or failure/recovery behaviour change incompatibly. The exact machine-readable representation is owned by #1131. Existing live wire formats MUST NOT be silently changed.

A deprecation requires a named owner, replacement or rationale, affected producers/consumers, migration plan, effective date, sunset/release gate and measurable usage. Dual acceptance is bounded. Retirement requires evidence that old producers and consumers have migrated and that replay/recovery obligations are resolved.

### 7.3 Required change evidence

A change that introduces or modifies an interaction must update, as applicable:

- The canonical catalogue entry and its owner, producer, receiver, lifecycle and status.
- The canonical machine-readable contract registry and payload/request/response schemas.
- Compatibility declarations and supported version ranges.
- Producer and receiver validation at their actual runtime boundaries.
- OpenAPI and affected module/API specifications.
- Positive and negative contract tests, including authorization/scope, idempotency, acknowledgement, retry, replay and recovery behaviour where applicable.
- Release ordering, migration, deprecation and rollback/recovery instructions.
- Links to the relevant security, principal-provenance and audit contracts.

A supported interaction must map to exactly one canonical contract identity/version, or to an explicit unsupported, deferred or retired disposition with an owner and rationale. Producer and receiver validation are independent. A producer-side check, HMAC signature, test-only helper or successful schema parse does not replace receiver authorisation and business validation.

### 7.4 CI drift and release requirements

The target compatibility gate must fail for missing catalogue-to-registry mappings, orphan registry entries, missing owners or lifecycle metadata, unregistered production producers/receivers, schema or OpenAPI drift, incompatible producer/consumer version ranges, breaking changes without a version change, invalid deprecated/retired usage, missing runtime validation, missing required boundary tests, and expired/unowned exceptions.

The existing `npm run check:compatibility` invokes `test/contracts/events/cross-module-conformance.test.js` and compatibility-matrix drift tests. The current suite verifies module-role registry parity and selected envelope-helper, trust, outbox and Payables lifecycle behaviour. It does not yet provide exhaustive per-interaction catalogue coverage, prove production invocation of `validateEventEnvelope()`, or establish schema parity for every producer and receiver. Those are target requirements, not current capabilities.

[#1131](https://github.com/chrissherlock/entry/issues/1131) owns the canonical machine-readable contract registry/schema mapping, producer/receiver runtime enforcement and automated catalogue/registry/OpenAPI/compatibility drift checks. [#129](https://github.com/chrissherlock/entry/issues/129) remains the existing CI test foundation. This governance policy does not mark either implementation complete.

### 7.5 Exception control

Any temporary conformance exception must record its owner, exact interaction/version, reason, risk, compensating control, approving authority, expiry/review trigger and tracking issue. CI exceptions must be explicit and time-bounded. An exception cannot convert PARTIAL, TEST-ONLY or DECLARED ONLY into IMPLEMENTED or VERIFIED.

