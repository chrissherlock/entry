# ADR-0018: Shared Outbox Delivery Infrastructure

- **Status:** Accepted & Implementing
- **Date:** 2026-12-19
- **Tracks:** Treasury/Receivables settlement implementation in [PR #196](https://github.com/chrissherlock/entry/pull/196)
- **Related:** [ADR-0010](0010-transactional-outbox-and-event-delivery-lifecycle.md), [ADR-0014](0014-correlated-request-tracing-and-execution-diagnostics.md), [ADR-0016](0016-receivables-cash-settlement-across-treasury-and-books.md)

## Context

Entry already has a shared outbox delivery package, but Treasury introduced a separate dispatcher with its own claim, lease, delivery and acknowledgement logic. Parallel delivery engines create avoidable divergence in concurrency safety, retry and dead-letter policy, idempotency, producer authentication, tracing and operational diagnostics.

ADR-0010 defines the transactional outbox and financial event delivery lifecycle. This ADR does not replace that lifecycle or change accounting authority boundaries. It decides how that lifecycle is implemented consistently across operational modules.

## Decision

`packages/shared-outbox/` is the common outbox delivery engine for operational modules that deliver financial events to Books.

The shared package owns:
- atomic claiming of eligible events and expiring worker leases;
- claim-token-fenced acknowledgement and failure updates, preventing stale workers from overwriting newer attempts;
- delivery, retry/backoff and dead-letter transitions;
- stable idempotency keys and producer authentication;
- request tracing, delivery diagnostics and consistent result semantics.

A module may supply validated table/column mappings for an existing schema, producer identity, transport configuration, retry-policy inputs and domain callbacks. Identifier mappings must be validated before interpolation into SQL. New outbox schemas should use the shared lease vocabulary (`lease_token`, `lease_expires_at`). Existing schemas may be adapted explicitly; schema changes must not silently invalidate active claims.

Domain callbacks may update module-owned projections after Books acknowledges an event. Such callbacks must participate in the same local transaction as the shared acknowledgement so the module cannot record successful delivery without recording corresponding domain state. Callbacks do not own or replace the shared claim/lease/delivery lifecycle.

No satellite module should introduce a separate delivery loop or independent claim/acknowledgement algorithm. Any exception requires an ADR explaining why the shared engine is unsuitable.

## Boundaries and consequences

- ADR-0010 remains authoritative for transactional outbox/inbox semantics, event lifecycle, correction/replay and accounting delivery guarantees.
- Books remains the financial system of record; shared delivery infrastructure does not grant producers additional posting authority.
- Module-specific event construction, payload validation and post-acknowledgement domain effects remain with the owning module.
- A single implementation improves consistency of concurrency fencing, retry handling, observability and security controls across satellites.
- The shared package becomes critical infrastructure and must retain contract tests for concurrent claims, expired leases, stale-worker fencing, retries, permanent rejection, idempotent replay and callback transaction behaviour.
