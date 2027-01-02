# ADR-0031: Cross-Module Security Envelope and Transport Convergence

- **Status:** Accepted
- **Date:** 2027-01-01 (proposed 2026-12-29)
- **Extends:** [ADR-0010](0010-transactional-outbox-and-event-delivery-lifecycle.md), [ADR-0014](0014-correlated-request-tracing-and-execution-diagnostics.md), [ADR-0018](0018-shared-outbox-delivery-infrastructure.md)
- **Tracks:** [#1104](https://github.com/chrissherlock/entry/issues/1104), [#1102](https://github.com/chrissherlock/entry/issues/1102)
- **Companion specification:** [Cross-Module Security Architecture](../specs/cross-module-security-architecture.md)

## Context

Entry supports direct commands, trusted ledger events, transactional outboxes, module-specific dispatchers, operational acknowledgements, scheduled processing, retries and recovery. Some paths are direct while others are durable and asynchronous. Existing module-dispatch HMAC binds only a subset of producer identity and idempotency metadata; it does not bind the initiating principal, recipient, action, resource scope or payload.

A common security contract must survive transport changes and delayed delivery without identity drift or authority expansion.

## Decision (proposed)

1. Define one versioned logical security envelope for every protected cross-module interaction, independent of transport.
2. The envelope MUST bind tenant, subject/initiating principal, immediate actor, producer, exact recipient, canonical action/operation (including read/query operations) or event type, resource scope, grant/delegation references, immutable original `initiatedAt` time, stable `sourceActionRef` and applicable `sourceRecordRef`, `sourceAuditRef` and `sourceEventRef`, validity, unique proof ID, idempotency identity and canonical payload digest. Request/correlation/causation references support lineage; diagnostic trace IDs are not durable audit join keys.
3. Cryptographic protection MUST cover the complete security-critical envelope and payload, including the original action time and source provenance references. Canonical serialization, algorithm/key identifiers, rotation overlap, expiry, replay and compromise handling must be specified.
4. The durable outbox record MUST persist immutable provenance and security-context references/claims (including the stable source event/action/record references and original action time) atomically with the business event. It MUST NOT persist reusable bearer secrets or private keys. Cross-store audit traversal MUST use durable business/audit identifiers and remain available without diagnostic trace storage.
5. Dispatchers authenticate as themselves; they preserve the original subject and cannot substitute their identity or expand the grant during retry/recovery.
6. Direct, outbox/inbox, scheduled, replay and correction paths MUST use equivalent receiver-side authentication and authorisation semantics. Adapters may differ by transport but not by authority.
7. Retries preserve the original idempotency key, event identity, subject, grant reference, scope and payload digest. A changed payload requires a linked correction event.
8. A receiver re-evaluates current authority for unprocessed events. Grant revocation blocks processing by default; any bounded completion exception requires explicit policy and audit.
9. Existing Books idempotency, inbox, payload hash and accounting checks remain independent controls and MUST NOT be replaced by cryptographic validity.
10. Transport migration may temporarily dual-read an older proof only under an explicitly approved deadline, telemetry, fail-closed fallback and removal criterion. Permanent hybrid security paths are not accepted.

## Alternatives considered

- **Keep transport-specific security semantics:** rejected; direct and outbox paths would continue to drift.
- **Sign only producer key and idempotency key:** rejected as incomplete because it does not bind subject, recipient, operation, scope or payload.
- **Trust the durable outbox row without protected context:** rejected; persistence alone does not establish an unforgeable source or unaltered authority.
- **Use a new signed envelope without receiver grant checks:** rejected; cryptographic authenticity is not authorisation.
- **Make every event a long-lived bearer token:** rejected; durable business events must not contain reusable bearer credentials.

## Consequences

- Shared event schemas and adapters must converge on one logical envelope.
- #1102 owns the durable initiating-principal provenance details; this ADR defines the security envelope's requirements and depends on reconciliation with that work.
- Existing producers and receivers need conformance tests for direct and asynchronous parity.
- Revocation semantics for queued events become explicit and security-sensitive.
- No implementation is authorised by this Proposed ADR.

## Open questions for acceptance

- Which existing token/context mechanism can carry the envelope safely, and where is an additional signature required?
- What canonical serialization and payload digest definition will be used?
- Should event proof be signed by the producer, issuer, or both, and how are keys isolated per module?
- What exact event acceptance/revocation cutoff applies to queued work and recovery?


## Additional open question — outbound recipient trust

### Outbound webhook destination decision — #1122 (2027-01-02)

- **Policy:** Webhook targets require HTTPS. Every resolved IPv4 and IPv6 address must be public. Private, loopback, link-local, metadata, carrier-grade NAT, documentation, benchmark, multicast, reserved and prohibited IPv4-mapped ranges are denied. Optional approved-host allowlists may restrict destinations further.
- **Transport:** Redirects are never followed. The production transport uses a pinned validated address with strict TLS verification and no forwarding proxy. Subscription creation and every dispatch attempt revalidate the URL and DNS result.
- **Exception:** A narrow local development exception requires both explicit insecure-HTTP and local-development approval and permits only localhost or loopback.
- **Failure semantics:** Prohibited destinations and redirects become permanent dead-letter failures. Unresolved hosts and transient transport failures retain retry semantics.
- **Implementation and evidence:** [#1122](https://github.com/chrissherlock/entry/issues/1122) owns the bounded implementation, tests and operational documentation. Subscription audit attribution remains #1103.
