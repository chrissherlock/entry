# ADR-0037: Independent Business-Event and Security-Envelope Versioning

- **Status:** Accepted — partially implemented (strict event-version validation and independent-version tests merged; explicit per-event schema registry/no-generic-fallback remains open under [#1269](https://github.com/chrissherlock/entry/issues/1269)).
- **Date:** 2027-01-01
- **Extends:** [ADR-0010](0010-transactional-outbox-and-event-delivery-lifecycle.md), [ADR-0018](0018-shared-outbox-delivery-infrastructure.md), [ADR-0031](0031-cross-module-security-envelope-and-transport-convergence.md), [ADR-0032](0032-consolidate-cross-module-security-mechanisms.md)
- **Tracks:** [#1265](https://github.com/chrissherlock/entry/issues/1265)
- **Coordinates with:** [#1104](https://github.com/chrissherlock/entry/issues/1104), [#1206](https://github.com/chrissherlock/entry/issues/1206), [#1207](https://github.com/chrissherlock/entry/issues/1207)
- **Companion specifications:** [Cross-Module Contract Conformance](../specs/cross-module-contract-conformance.md), [Cross-Module Security Architecture](../specs/cross-module-security-architecture.md)
- **Companion decision:** [ADR-0038 — Books Ledger-Event Schema Registration and Custom-Event Policy](0038-books-ledger-event-schema-registration-and-custom-event-policy.md)

## Context

Entry has multiple version domains whose fields and values can look similar but govern different compatibility surfaces:

- Books ledger events carry an integer `eventVersion`; the only live supported value is `1`.
- The accepted cross-module security architecture defines a logical `contractVersion` for the protected security envelope. The current signed wire representation is `v2.<payload>.<signature>`, with `v: 2` inside the signed payload.
- Other protocols use their own fields, including governance-audit `schemaVersion`, provenance `contractVersion`, command schema identifiers, per-interaction `contractVersion`, registry metadata versions, API versions and database schema versions.

A receiver must not infer business-payload compatibility from a valid security envelope, or infer security-envelope compatibility from a supported business-event version. The current Books receiver strictly validates the raw eventVersion value and supplies the exact `(eventType, eventVersion)` pair to its schema builder. However, that builder still synthesises a generic v1 payload schema for event types without a dedicated schema, rather than requiring an explicit immutable per-pair registration. This remaining deviation from the approved no-generic-fallback rule is tracked by #1269. The source audit and runtime evidence are recorded in #1265 and the companion conformance specification.

## Decision

### 1. Independent version domains

1. **Business-event version (`eventVersion`).** This is a positive integer scoped to one canonical `eventType`. It identifies the immutable business meaning and structural contract of that event type's payload. The identity of a business-event contract is the pair `(eventType, eventVersion)`; the same integer used by another event type is a separate contract.
2. **Security-envelope version (logical `contractVersion`).** This identifies the version of the logical cross-module security envelope and its validation rules, as governed by #1104. It is independent of every business-event version.
3. **Current wire mapping.** The current security-envelope wire prefix `v2.` and signed payload member `v: 2` are the compact wire representation of logical `contractVersion: 2`. Both markers identify the same envelope version and MUST agree. The logical contract does not require a literal `contractVersion` JSON member when the selected wire representation encodes it; the accepted security specification expressly permits equivalent grouping/encoding. This mapping documents the current representation; it does not change its bytes or signature input.
4. **No false equivalence.** The current signed security envelope does not use a `schemaVersion` member. Governance-audit `schemaVersion`, the legacy generic event helper's `schemaVersion`, the module-dispatch HMAC `v1.` marker, provenance `contractVersion`, command schema IDs, per-interaction contract versions, Books API versions, registry versions and database schema versions remain separate contracts. No shared global version number is introduced.

### 2. Independent evolution invariants

- A business-event payload may move from `eventVersion: 1` to `eventVersion: 2` while the security envelope remains `contractVersion: 2`.
- The security envelope may move from `contractVersion: 2` to `contractVersion: 3` while a business event remains at `eventVersion: 1`.
- Both may change in one interaction only when both independent contracts require a breaking change.
- Changing an envelope version MUST NOT select, upgrade, downgrade or reinterpret the business-event schema. Changing an event version MUST NOT alter the meaning or validation rules of the security envelope.
- Cryptographic validity and receiver authorisation do not establish business-event schema validity; business-event schema validity does not establish envelope authenticity or authority.

### 3. Version identity, ownership and immutability

- The producer/domain that owns an event type owns its business fact, meaning, payload semantics and proposed event-version change. The canonical interaction registry records the accountable producer and receiver.
- Books owns the receiving boundary, supported-version policy, event schema selection and validation before posting. Books retains sole authority over accounting interpretation, journal derivation and posting.
- The shared contract registry/schema steward maintains the machine-readable mapping from `(eventType, eventVersion)` to an immutable schema identifier and validation artifact. Registry metadata does not take ownership of the business meaning.
- #1104 owns the logical security-envelope contract, including the meaning and lifecycle of `contractVersion`; shared signing/verifying code implements that contract. #1265 owns the cross-protocol rule that envelope and event versions are independently validated and compatible.
- A published `(eventType, eventVersion)` contract is immutable. A new version is required for changes that alter business meaning or break the existing structural/validation contract, including changing units, currency basis, sign conventions, field meaning, requiredness, type, enum domain, ownership, idempotency identity, correction/reversal meaning or receiver effect.
- A genuinely new business fact is a new `eventType`, not merely a new version of an unrelated event. A new version of an existing type represents an evolution of the same fact.
- An additive optional property may remain within an existing version only where that version's published contract explicitly defines an extension point, old receivers are required to ignore the extension safely, and the addition cannot change the meaning or effect of the existing event. Otherwise publish a new event version. A permissive implementation validator alone does not create an approved extension point.

### 4. Version selection and validation

- The receiver selects the business payload schema using the exact pair `(eventType, eventVersion)`. It MUST NOT select by event type alone and MUST NOT fall back to the latest, nearest, default or generic schema when the pair is unknown.
- The selected schema identifier uses the stable form `entry://schemas/books/ledger-event/<event-type-slug>/v<eventVersion>`. A schema identifier is immutable and resolves to exactly one contract definition.
- The receiver validates the common Books request envelope, exact event type/version pair, payload schema, producer authority, scope, idempotency and Books business/accounting rules as separate checks before mutation/posting.
- Unknown event types, unknown event/version pairs, unsupported versions, malformed version values and payloads that fail the selected schema are rejected before side effects. No schema fallback or silent reinterpretation is permitted.
- Event versions are positive safe JSON integers. Numeric strings, booleans, fractional values, nulls and other coercible values are not versions.
- **Legacy Books default:** the existing `POST /api/v1/ledger-events` compatibility behaviour that defaults an omitted `eventVersion` to `1` is preserved for the existing v1 contract. Omission means exactly v1; it never means “latest”. Every producer introducing a later event version MUST send it explicitly. A future API migration may retire the omission default only through an explicit compatibility/deprecation decision.
- The security envelope MUST carry an explicit supported logical `contractVersion` (currently represented by both the `v2.` prefix and payload `v: 2`). There is no implicit envelope-version default, negotiation fallback or downgrade. Prefix/payload disagreement and unknown envelope versions fail closed.

### 5. Compatibility, rollout and retirement

- The compatibility authority is a receiver-owned support matrix: supported envelope `contractVersion` values are independent of supported `(eventType, eventVersion)` pairs. A producer may emit a pair only when the target receiver has declared and deployed support for it.
- **Receiver-first rollout:** deploy and verify receiver schema/validation support before enabling a producer to emit a new event version or envelope version. Keep the prior supported version during a bounded mixed-version rollout when rollback requires it.
- A receiver accepts only explicitly supported versions. It MUST reject unsupported versions before mutation, posting, acknowledgement of success or other irreversible business effect. A producer MUST NOT infer support from a successful authentication, a shared registry entry or a different version domain.
- No automatic downgrade, coercion, schema guessing, semantic translation or silent payload rewriting is permitted. If a compatibility adapter is genuinely required, it is a separately versioned, explicit transformation with an accountable owner, source/target versions, audit lineage, tests and a bounded retirement condition.
- Rollback may restore an older producer only when the old receiver contract can faithfully represent the same business fact. A semantic change that cannot be represented by the old version is not rollback-compatible; use a correction/compensation workflow rather than rewriting or relabelling an emitted event.
- Deprecation is version-specific. Stop new production of the retiring version first; observe that no active producer emits it; then retain receiver validation while queued, retryable, replayable or correction-dependent events may still require it. Remove support only after the accountable owners establish that no eligible durable work requires it and record the evidence. Historical audit/accounting records remain immutable and do not get rewritten to a newer version.
- There is no arbitrary fixed grace period. The retirement decision is based on producer inventory, deployed receiver inventory, durable outbox/inbox state, replay/correction policy and the relevant retention obligations.

### 6. Relationship to other version domains

- Books REST API path `/api/v1`, Books API capability semver, OpenAPI document version and database schema versions describe different compatibility surfaces; none replaces ledger-event `eventVersion`.
- Accounting command payload schema identifiers such as `entry://schemas/books/command/<command-type>/v1` are selected by `commandType` today. They do not create a request-level `commandVersion`; #1207 owns any future command-version field and lifecycle.
- Governance-audit `schemaVersion: 2`, Catalog audit-chain `eventVersion: 2`, initiating-principal provenance `contractVersion: 1`, shared audit-contract versions and individual interaction `contractVersion` fields retain their own owners and compatibility policies.
- This ADR does not implement or redefine those separate protocols and does not duplicate #1206's legacy-validator retirement work.

### 7. Approval boundary and implementation gates

This ADR remains the normative target architecture. PR #1268 implements strict raw event-version validation, preserves the omitted-field v1 default, and adds independent event/envelope version contract tests without enabling additional versions or changing wire formats. The remaining explicit per-event schema registry and no-generic-fallback requirement is tracked by #1269. #1104 remains authoritative for security identity, grant, signature and receiver-authorisation semantics.

## Consequences

- The controller and receiver now reject malformed/unsupported event versions and the schema builder receives the exact pair; the explicit immutable registry and removal of generic v1 schema synthesis remain outstanding under #1269.
- The current Books v1 request default and signed envelope v2 representation remain intact; no new event or envelope versions are enabled.
- API and schema documentation must distinguish logical version identity from wire encoding and avoid presenting historical planning text as live support.
- Producer and receiver teams gain a deterministic receiver-first rollout and evidence-based retirement process.
- Future event and envelope changes can be reviewed independently, reducing accidental coupling and preventing an envelope upgrade from changing financial business meaning.
- Strict JSON integer validation and independent event/envelope conformance tests are implemented by PR #1268. Explicit immutable per-event schema registration and no-generic-fallback enforcement remain outstanding under #1269; no new event/envelope versions are enabled.
