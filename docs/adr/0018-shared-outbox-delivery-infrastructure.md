# ADR-0018: Shared Outbox Delivery Infrastructure

- **Status:** Accepted & Implemented
- **Date:** 2026-12-19
- **Originating implementation:** [PR #196](https://github.com/chrissherlock/entry/pull/196) (merged; introduced Treasury's adoption of the shared dispatcher).
- **Reliability implementation:** [PR #205](https://github.com/chrissherlock/entry/pull/205) (merged 2026-12-19 as [`d8fdd6e`](https://github.com/chrissherlock/entry/commit/d8fdd6e2f50a5e31a8f867c8f817ad900610f6d6); implements the reliability and trust-boundary requirements below).
- **Tracked issues:** [#558](https://github.com/chrissherlock/entry/issues/558) destination-neutral lifecycle and adapters; [#491](https://github.com/chrissherlock/entry/issues/491) canonical Books acknowledgement identity and cross-module recovery; [#198](https://github.com/chrissherlock/entry/issues/198) acknowledgement validation; [#199](https://github.com/chrissherlock/entry/issues/199) per-aggregate ordering; [#200](https://github.com/chrissherlock/entry/issues/200) just-in-time claims and lease safety; [#201](https://github.com/chrissherlock/entry/issues/201) durable attempt accounting; [#202](https://github.com/chrissherlock/entry/issues/202) status/lease lifecycle semantics; [#203](https://github.com/chrissherlock/entry/issues/203) timeout, clock and jitter policy; [#204](https://github.com/chrissherlock/entry/issues/204) trusted headers and accounting context (closed).
- **Related ADRs:** [ADR-0010](0010-transactional-outbox-and-event-delivery-lifecycle.md), [ADR-0014](0014-correlated-request-tracing-and-execution-diagnostics.md), [ADR-0016](0016-receivables-cash-settlement-across-treasury-and-books.md).

## Context

Entry already has a shared outbox delivery package, but Treasury introduced a separate dispatcher with its own claim, lease, delivery and acknowledgement logic. Parallel delivery engines create avoidable divergence in concurrency safety, retry and dead-letter policy, idempotency, producer authentication, tracing and operational diagnostics.

ADR-0010 defines the transactional outbox and financial event delivery lifecycle. This ADR does not replace that lifecycle or change accounting authority boundaries. It decides how that lifecycle is implemented consistently across operational modules.

## Decision

`packages/shared-outbox/` is the common **destination-neutral outbox delivery lifecycle** for first-party operational modules. The original implementation is Books-specific; the package must be separated into a destination-neutral lifecycle engine and explicit destination adapters. The Books journal dispatcher is one adapter, not the definition of the shared engine.

The shared lifecycle owns:
- bounded candidate scans and just-in-time per-event claims;
- expiring worker leases, claim-token fencing and stale-worker protection;
- durable attempt accounting, timeout, retry/backoff and dead-letter transitions;
- stable idempotency and replay mechanics;
- common trace propagation, delivery diagnostics and lifecycle result semantics.

A destination adapter owns:
- destination URL/transport and request envelope;
- destination-specific authentication/signing policy;
- response parsing and acknowledgement validation;
- destination-specific permanent-rejection classification;
- translation of a validated acknowledgement into the common delivery result and module-owned callback input.

The Books adapter remains strict: a successful journal-posting response must contain positive safe-integer `eventId` and `journalEntryId`; both are persisted distinctly and atomically with the source posted transition and domain callback. This contract applies only to Books journal delivery. An operational acknowledgement adapter must validate its own explicit response contract and must not require, fabricate or persist Books journal identifiers.

Event construction, payload validation and transactional event persistence remain module-owned and atomic with the originating business transaction. A module may supply validated table/column mappings for an existing schema, producer identity, adapter configuration, retry-policy inputs and domain callbacks. Identifier mappings must be validated before interpolation into SQL. New outbox schemas should use the shared lease vocabulary (`lease_token`, `lease_expires_at`). Existing schemas may be adapted explicitly; schema changes must not silently invalidate active claims.

Domain callbacks update module-owned projections only after the selected destination validates its acknowledgement. Such callbacks must participate in the same local transaction as the shared acknowledgement so the module cannot record successful delivery without recording corresponding domain state. Callbacks do not own or replace the shared claim/lease/delivery lifecycle.

No satellite module should introduce a separate delivery loop or independent claim/acknowledgement algorithm. Financial events use the Books adapter; operational notifications use an explicitly configured operational adapter. Any exception requires an ADR explaining why the shared lifecycle is unsuitable.

## Boundaries and consequences

- ADR-0010 remains authoritative for transactional outbox/inbox semantics, event lifecycle, correction/replay and accounting delivery guarantees.
- Books remains the financial system of record; shared delivery infrastructure does not grant producers additional posting authority.
- Module-specific event construction, payload validation and post-acknowledgement domain effects remain with the owning module.
- A single implementation improves consistency of concurrency fencing, retry handling, observability and security controls across satellites.
- The shared package becomes critical infrastructure and must retain contract tests for concurrent claims, expired leases, stale-worker fencing, retries, permanent rejection, idempotent replay and callback transaction behaviour.


## Reliability contract and implementation requirements (Issues #198–#204)

The following requirements refine the original decision and are mandatory for every producer using `packages/shared-outbox/`.

### 1. Per-event just-in-time claims

The worker may scan a bounded set of candidate IDs, but it must acquire a lease for **one event immediately before sending that event**. It must not claim a whole sequential batch and then allow later leases to age while earlier HTTP requests are in flight.

#### Event-type candidate eligibility

A dispatcher may provide `eligibleEventTypes`, an explicit array of event-type strings, to limit which rows it can select for delivery. The shared SQLite adapter applies this predicate in the candidate query, before ordering and `LIMIT`, so an older excluded row cannot consume the candidate batch. It applies the same predicate again in the atomic just-in-time claim update, so a row that changes type or otherwise becomes ineligible after the scan cannot acquire a lease or increment its attempt count.

- Omit `eligibleEventTypes` or pass `null` to preserve the existing all-event behaviour.
- Pass an empty array to select no event types.
- Pass one or more exact event-type strings to select only those types.
- Values are parameterized SQL inputs. Invalid non-array values and empty/non-string entries are rejected.
- A custom persistence adapter used with this option must declare `supportsEventTypeEligibility: true` and enforce the same filter in `recoverExhausted()`, `listCandidates()` and `claim()`.
- Exhausted-attempt recovery applies the event-type predicate to the recovery `UPDATE` itself. An excluded exhausted event remains unchanged: recovery must not dead-letter it, clear its lease, reset its retry timestamp, alter its attempt count or replace its last error.
- Eligibility filtering at exhausted recovery is a distinct lifecycle boundary from candidate selection and atomic claim; it is tracked under #1234 AC-02.

A claim transaction must:
1. Re-check eligibility and retry time.
2. Verify that no earlier unresolved event exists for the same aggregate.
3. Set a fresh cryptographically random claim token and expiry.
4. Increment the durable delivery-attempt count exactly once.
5. Commit before network I/O.

All result writes use a compare-and-set predicate containing the event ID and exact claim token. A worker that loses its lease cannot acknowledge, fail, dead-letter or clear a newer worker's claim.

### 2. Aggregate ordering and concurrency

Ordering is per aggregate. The shared engine may dispatch unrelated aggregates concurrently, but a later event for one aggregate must remain blocked while any earlier event is unresolved—including retry-delayed and dead-lettered events. A dead letter is an unresolved business event, not permission to skip ahead. An operator must replay it or create an explicitly linked correction before the aggregate stream advances.

The current implementation processes candidates sequentially within one invocation. Cross-invocation concurrency is permitted only where the database claim and predecessor check preserve the above invariant. A future bounded-concurrency implementation must retain the same per-aggregate exclusion.

### 3. Acknowledgement validation

For every journal-producing `POST /api/v1/ledger-events`, HTTP 2xx is not sufficient. The response must parse as an object and contain both positive safe-integer identifiers:

- `eventId`: the authoritative Books `ledger_events_inbox` record ID;
- `journalEntryId`: the Books journal entry ID.

The source module's outbox row ID is independent and must never be conflated with either Books ID. Invalid JSON, a missing, non-positive, non-integer or unsafe value for either field is an invalid/unknown acknowledgement. The event remains unposted, neither Books ID is persisted, and the original idempotency key and payload are retained for retry.

The fenced local acknowledgement transaction persists `eventId` to `ledger_event_id` and `journalEntryId` to `journal_entry_id`, clears the claim and runs the domain `onPosted` callback atomically. A callback failure rolls back the acknowledgement and both identifiers. A timeout-after-commit retry must receive the same pair from Books and persist that pair exactly once.

### 4. Attempts, timeout and retry policy

- Attempts count actual delivery starts, durably recorded at claim time. A scan or blocked candidate does not count.
- If a worker crashes after the attempt is recorded, the attempt remains consumed because the request may have reached Books.
- Each HTTP request has a bounded timeout. The lease duration must exceed the request timeout plus acknowledgement/commit margin.
- Retry scheduling uses the injected clock and bounded exponential backoff with jitter; tests inject the random source.
- Retry exhaustion is calculated from the durable attempt count. Permanent contract/accounting rejection dead-letters immediately.

### 5. Header and context trust boundary

The dispatcher accepts only non-reserved supplemental headers. Reserved names are rejected case-insensitively; trusted headers are constructed by the shared engine after permitted headers. Entity and ledger context must be supplied by the event row or trusted dispatcher context and validated before sending. A default ledger must never be invented by the shared engine. Credentials are not logged or copied into trace attributes.

### 6. Persisted state versus active ownership

The database status describes delivery outcome/readiness. Active ownership is the presence of a valid claim token and future lease expiry. The implementation does not require a literal `leased` status. Expired lease metadata is reclaimable; all writes remain claim-token fenced.

| Status | Claim metadata | Interpretation |
|---|---|---|
| `pending` | absent | First delivery ready |
| `pending` / `failed` | valid | Worker currently owns event |
| `failed` | absent | Retry delayed or eligible |
| `posted` | absent | Valid Books journal acknowledgement persisted |
| `dead_letter` | absent | Permanent rejection or attempts exhausted |
| `corrected` | absent | Superseded by linked correction |

### 7. Delivery and recovery sequence

```mermaid
flowchart TD
    A[Scan eligible event IDs] --> B{Earlier unresolved event<br/>for same aggregate?}
    B -- Yes --> C[Leave event untouched]
    B -- No --> D[Atomic just-in-time claim<br/>token + lease + attempt]
    D --> E[Validate immutable payload<br/>and trusted entity/ledger context]
    E --> F[POST to Books with stable key<br/>bounded timeout]
    F --> G{HTTP response}
    G -- 2xx --> H{Valid positive eventId AND journalEntryId?}
    H -- Yes --> I[Fenced local transaction<br/>posted + domain callback]
    H -- No --> J[Retry as unknown outcome]
    G -- transient --> J
    G -- permanent --> K[Dead-letter]
    J --> L[Bounded jittered backoff]
    L --> A
    K --> M[Operator remediation]
    M --> N[Replay original event or<br/>create linked correction]
```

### Operational requirements

Monitoring must distinguish ready events, valid active claims, expired claims, retry-delayed failures, posted events and dead letters. It must expose the source outbox ID, Books event ID and Books journal ID as separate fields, alongside producer, aggregate identity, attempt count, claim age/expiry, last delivery request ID and last error code. It must not expose authentication material.

Contract tests must cover invalid 2xx acknowledgements, lost responses after Books commit, aggregate ordering, independent aggregate progress, just-in-time leases, stale-worker fencing, crash-after-attempt-start, attempt exhaustion, timeout recovery, jitter bounds, clock injection, reserved-header override attempts, invalid accounting context and atomic domain callbacks.


### Books acknowledgement identity and persistence (Issue #491)

A successful ledger-event delivery must return **both** positive safe-integer identifiers:

- `eventId`: the authoritative Entry.Books ledger-event inbox record;
- `journalEntryId`: the journal created by that event.

These identifiers are distinct from the source module's outbox row ID. A 2xx response missing either identifier is an unknown/invalid acknowledgement: the source event remains retryable, no domain `onPosted` callback runs, and neither identifier is persisted. Retries retain the same idempotency key and must receive the original Books event and journal identifiers.

The shared dispatcher and every standalone adapter must implement the same contract. Each producer schema must add `ledger_event_id` additively without discarding existing journal references; the acknowledgement transaction stores it alongside `journal_entry_id`. Dispatcher results, traces, recovery APIs and audit views expose the source outbox ID, `ledgerEventId` and `journalEntryId` separately. Reversals and corrections that refer to an original Books posting must use the Books event ID where required by the Books contract, never the source outbox ID or journal ID as a substitute. See [Trusted First-Party Module-Posting Authority](../specs/trusted-module-posting-authority.md) for the producer/adoption inventory.
### Persistence adapter boundary (Payroll adoption gate)

The delivery adapter boundary above is necessary but not sufficient to migrate every existing producer. A module's persistence adapter must preserve the source schema's durable state contract; the common lifecycle must not assume that every outbox is a Books-style ledger-event table.

Before a producer is migrated, its persistence adapter contract must explicitly cover:

- **Eligibility and claiming:** exhausted-attempt recovery after worker death, candidate selection, retry eligibility, lease expiry, and an atomic claim that records one attempt before network I/O.
- **Fencing:** every completion, failure, dead-letter, and lease release must compare the exact claim token. A stale worker must not overwrite a newer claim.
- **Durable completion evidence:** persist the destination response evidence and request correlation ID where the source contract requires them, in the same transaction as the fenced state transition.
- **Retry semantics:** policy must be injectable per adapter, including attempt ceiling, backoff function, clock source, and classification of permanent versus transient outcomes. A shared default must not silently shorten or lengthen an established module retry window.
- **Immutable request identity:** the adapter must be able to deliver the exact persisted envelope bytes when the module contract requires byte-for-byte preservation; parsing for validation must not cause re-serialization of the transmitted body.
- **Domain transaction boundary:** the source status transition, acknowledgement evidence, and module-owned projection callback must commit atomically where they share a database.

Payroll acknowledgement delivery is the first adoption gate. Its existing contract is not interchangeable with Books journal delivery: it sends the persisted payload_json unchanged to a trusted Leasing endpoint, derives a signature key from the immutable envelope plus entity/ledger context, validates the returned Payroll event identity, persists response_json and request_id, and uses an eight-attempt default with a 30-second exponential retry base capped at one hour. A non-network local identity/signature failure is terminal; HTTP 408 and 429 remain retryable while other 4xx responses are terminal.

Accordingly, the deliveryAdapter seam is the transport/acknowledgement boundary, and the dispatcher accepts an injectable retryPolicy plus a persistenceAdapter contract. The persistence adapter owns schema initialization, exhausted-attempt recovery, candidate selection, just-in-time atomic claim, and token-fenced completion/failure writes. The shared lifecycle passes normalized delivery metadata to persistence adapters so module-specific diagnostics can be committed atomically with the fenced transition.

Adoption results:
- **Payroll:** production acknowledgement delivery uses the shared lifecycle with a custom persistence adapter and signed Leasing operational destination adapter. The exact immutable payload, scoped HMAC, response evidence, null-clearing semantics and eight-attempt retry policy are retained. This path does not call Books and does not fabricate Books identifiers.
- **Loans:** production Books delivery uses the shared Books adapter and SQLite persistence contract. Its five-attempt exponential retry policy and public result counters are retained. Facility IDs are the explicit aggregate ordering key, added additively and backfilled from existing facility IDs. Event payloads and Books acknowledgement identities are unchanged.
- **Treasury provider remittance:** a separate `treasury_remittance_outbox` uses the shared lifecycle with a signed operational Leasing adapter. It does not use `/api/v1/ledger-events`; it validates and persists the Leasing inbox event ID independently of Treasury's outbox row and Books event/journal IDs. The Treasury bank-cash posting remains in its existing Books outbox, and the operational remittance is emitted only after matching bank evidence and the Books cash acknowledgement are present. The same operational adapter delivers reasoned `PROVIDER_REMITTANCE_REVERSED` events backed by a separately reconciled and Books-posted bank return. Reversal events reference the original Leasing inbox event and allocation; partial reversals are bounded by the remaining unreversed amount. Corrections require reversal plus a new allocation rather than mutation of acknowledged evidence.
- **Leasing:** production Books delivery now uses the shared Books adapter with a module-specific persistence adapter. The adapter retains all seven domain states, rejection diagnostics, replay count, correction/supersession metadata and recovery projections while introducing just-in-time claims and token-fenced writes. Contract IDs are the aggregate ordering key; dead-lettered predecessors block later events until replay or correction. Replay and correction clear the active claim token so a stale worker cannot overwrite the resulting state. The adapter also preserves the existing five-attempt retry schedule and worker ID/result contract.

**Current implementation status (2026-12-29):** The downstream Treasury `treasury_remittance_outbox`, signed operational Leasing adapter, immutable Leasing acknowledgement/reversal inboxes and reasoned dead-letter replay are implemented. Issues [#556](https://github.com/chrissherlock/entry/issues/556) and [#585](https://github.com/chrissherlock/entry/issues/585) are closed, but their closure does not establish the missing accounting prerequisite. The workflow remains distinct from Books ledger-event delivery: Treasury's own bank-cash posting must already have a persisted Books event/journal acknowledgement before the operational Leasing event is emitted. **The current supported PAYMENT transaction path does not yet create that Books posting acknowledgement:** `createTransactionFromStatementLine()` only emits Books events for FEE and INTEREST_CREDIT, while `settleProviderRemittance()` rejects the settlement until the distinct Books event and journal IDs are present. The focused integration test seeds those IDs directly, so it proves the downstream guard and delivery/replay, not the end-to-end payment-to-Books producer path. Classify the complete workflow as PARTIAL until the upstream Books posting contract and producer are implemented and tested. Leasing records the payment/remittance fact without creating a duplicate journal or mutating the packaging pool. The previous standalone-dispatcher findings below describe the pre-migration state and the reasons for the adapters. They are retained as design history; all three production producers now use the shared lifecycle. Leasing rollout must drain/restart every process running the old row-ID-only dispatcher before enabling the new shared dispatcher. The new claim token fences workers running the new implementation, but it cannot fence a stale binary that still writes by row ID. Existing legacy `leased` rows with a future expiry are left untouched until expiry; deployment must not run old and new Leasing dispatchers concurrently during that transition. The latest full CI workflow passed on the Leasing migration head, including all four Node.js shards, security audit, browser smoke tests, PDF extraction and OCR integrations. Profiling remains a separate check. No module is migrated merely to make the code paths look uniform.
