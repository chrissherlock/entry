# ADR-0040: Broker-Independent Cross-Module Messaging Architecture

- **Status:** Accepted — architecture only (not implemented)
- **Date:** 2027-01-02
- **Extends:** [ADR-0001](0001-financial-system-of-record-architecture.md), [ADR-0018](0018-shared-outbox-delivery-infrastructure.md), [ADR-0026](0026-sqlite-persistence-profile-and-boundary.md), [ADR-0037](0037-independent-business-event-and-security-envelope-versioning.md)
- **Tracks:** Issue `#1257`

## Context

Entry uses transactional `outbox` rows, shared lease-based dispatch, receiver idempotency and signed module envelopes. Deployment profiles differ. Small installations run one process or one SQLite-backed instance set. Hosted installations may run multiple application instances or independently deployed modules. No current requirement makes a broker mandatory.

A broker must not replace transactional atomicity, business idempotency, producer authority, receiver authorisation, Books posting rules or audit provenance. It must also not impose operational cost on deployments that do not need it.

## Decision

1. **The transactional `outbox` remains the system of record for durable event publication.** The business transaction that changes module state also commits its immutable event row.
2. **No broker is required now.** Database-backed `outbox` tables plus the shared dispatcher are the supported baseline for current profiles.
3. **The architecture is broker-independent.** Delivery, idempotency, security, provenance and audit contracts are defined independently from the transport.
4. **A broker is conditional.** A broker becomes eligible only when a documented trigger requires independent consumer scaling, high fan-out, cross-instance throughput beyond the accepted SQLite profile or an independently deployed service topology.
5. **Future broker use requires a relay and durable inbox.** Entry must not dual-write business state and broker messages. A relay publishes committed `outbox` rows. Receivers keep durable deduplication and domain validation before acknowledgement.
6. **NATS JetStream is the first candidate** when a lightweight durable broker is justified. RabbitMQ and Kafka remain approved evaluation candidates for different operational needs. No broker product is selected for baseline deployments today.
7. **Transport never grants authority.** Producer identity, delegated authority, tenant scope, trace context and audit lineage follow [ADR-0031](0031-cross-module-security-envelope-and-transport-convergence.md), [ADR-0032](0032-consolidate-cross-module-security-mechanisms.md), [ADR-0037](0037-independent-business-event-and-security-envelope-versioning.md) and [ADR-0038](0038-books-ledger-event-schema-registration-and-custom-event-policy.md).

## Consequences

- Small deployments remain simple and need no extra infrastructure.
- Every module keeps one durable event lifecycle and one audit source.
- Shared `outbox` dispatch semantics remain unchanged.
- A future broker adapter needs explicit interface, relay, inbox, observability and migration work. That work requires separate issues and approval.
- Operators must monitor lag, retry, dead-letter and replay metrics before any broker expansion.

## Alternatives

- **Mandatory broker now:** rejected. It adds deployment and operational burden without a current measured need.
- **Direct dual-write to broker inside business transaction:** rejected. It cannot guarantee atomicity across SQLite and an external broker.
- **Broker replaces `outbox`:** rejected. It loses transactional publication and couples correctness to transport availability.
- **Database-backed `outbox` only forever:** accepted for current profiles. A future trigger may justify a broker adapter.
