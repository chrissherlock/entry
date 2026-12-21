# ADR-0010: Transactional Outbox & Financial Event Delivery Lifecycle

- **Status:** Accepted & Implemented
- **Date:** 2026-12-14
- **Extends:** [ADR-0001](0001-financial-system-of-record-architecture.md), [ADR-0006](0006-control-account-enforcement-and-subledger-tie-out.md), [ADR-0007](0007-canonical-module-registry-and-identity.md)
- **Related Specification & Guide:** [Outbox Rejection, Correction & Replay Spec](../specs/outbox-rejection-correction-replay.md), [Trusted First-Party Module-Posting Authority](../specs/trusted-module-posting-authority.md), [Developer Outbox Guide](../../devdocs/architecture/transactional-outbox-guide.md)
- **Tracks:** Issues `#21`, `#65`

## Context

In **Entry.ERP**, each operational module (`Entry.Lease`, `Entry.Loan`, `Entry.Stock`, `Entry.Pay`) owns an isolated SQLite database while **Entry.Books** (`books.db`) is the single financial authority. Distributed two-phase commits across separate SQLite databases are neither practical nor desirable, yet naive synchronous HTTP calls during operational writes risk:
1. **Lost financial postings** when a module commits its operational change and then crashes or encounters a network failure before calling `Entry.Books`.
2. **Duplicate journal entries** when a timeout occurs *after* `Entry.Books` commits and the caller retries.
3. **Infinite retry loops or silent accounting drift** when a permanent accounting rejection (missing posting rule, control-account owner mismatch, or locked fiscal period) is retried blindly or silently altered.

Similarly, when **Entry.Books** commits authoritative financial facts (posted invoices, payments, journals, closed periods), external subscribers must receive reliable notifications without coupling external webhook latency or downtime to ledger transactions.

## Decision

Adopt the **Transactional Outbox + Idempotent Inbox** pattern in both integration directions:

1. **Direction A — Tier 3 Operational Modules → `Entry.Books` (`outbox_events` → `POST /api/v1/ledger-events` → `ledger_events_inbox`):**
   - Operational mutations and their corresponding `outbox_events` row are written atomically inside a single SQLite `withTransaction(...)` block in the module's database (e.g., `apps/leasing/db.js`).
   - A decoupled dispatcher (`apps/leasing/outbox-dispatcher.js`) claims eligible rows with a bounded worker lease (`leased_by`, `leased_at`, `lease_expires_at`) and posts them over HTTP to `Entry.Books` (`POST /api/v1/ledger-events`) with mandatory `Idempotency-Key`, `X-Request-Id`, `X-Entity-Id`, `X-Ledger-Id`, and optional `X-Module-Guid`.
   - `Entry.Books` (`src/models/accounting/ledger-events.js`) deduplicates by `Idempotency-Key` in `ledger_events_inbox` (replaying matching payloads with `idempotentReplay: true`, rejecting payload mismatches with `422`), validates control-account ownership (`ADR-0006`), resolves configurable posting rules, and posts balanced double-entry journals atomically.

2. **Source-side delivery lifecycle and immutability (`#65`):**
   - Persisted statuses are `pending`, `failed`, `posted`, `dead_letter`, `replayed` (where the producer replay workflow uses it), and `corrected`. Lease ownership is represented by claim-token and expiry metadata; a persisted `leased` status is not required.
   - A source event transitions to `posted` only after Books returns a valid acknowledgement pair (`eventId`, `journalEntryId`) and the source atomically persists both corresponding IDs with its domain callback.
   - Original `payload_json` and `idempotency_key` are **immutable**.
   - **Controlled Replay (`replayed`):** After fixing external configuration (e.g., adding a missing posting rule in `Entry.Books`), an authorized operator triggers `POST /api/v1/outbox/:id/replay`, preserving the exact original payload and `Idempotency-Key`.
   - **Linked Correction (`corrected`):** When the payload or posting date must change, `POST /api/v1/outbox/:id/correct` inserts a new linked row (`corrects_event_id`) and marks the rejected original `corrected` (`superseded_by_event_id`) without erasing history.
   - **Locked-Period Control Policy:** `PERIOD_LOCKED` / `FISCAL_PERIOD_CLOSED` rejections never silently alter `effective_date`; replaying requires explicit `confirmPeriodReopened: true`, and moving a posting date to an open period requires an explicitly authorized linked correction (`authorizeLockedPeriodAdjustment: true` + reason ≥ 10 chars).

3. **Direction B — `Entry.Books` → Downstream Subscribers (`src/models/integrations/outbox.js`):**
   - Authoritative financial events (`journal.posted`, `journal.reversed`, `invoice.posted`, `period.closed`, etc.) are written to Entry.Books' `event_outbox` inside the same transaction as the ledger write and delivered asynchronously to registered webhooks with HMAC-SHA256 signatures (`t=<ts>,v1=<hex>`), secret rotation, exponential backoff, dead-lettering, and audited replay.

## Consequences

- **Zero dual-write drift:** Every committed operational mutation is guaranteed to have a durable outbox record; every timeout-after-commit retries safely with zero duplicate journals.
- **Full operational observability:** Recovery and audit views reconcile three distinct identities: the source module's outbox row ID, Books' `ledger_event_id` (inbox record), and Books' `journal_entry_id` (journal). They also surface permanently rejected items and correction chains.
- **Strict accounting controls preserved:** Transient transport errors heal automatically, while accounting/control rejections halt cleanly for authorized human resolution.


## Delivery correctness clarifications (Issues #198–#204)

This section is normative and supersedes any earlier wording in this ADR that implies that HTTP 2xx alone proves successful accounting delivery or that a persisted `leased` status is required.

### Delivery guarantee

The module-to-Books path provides **at-least-once request delivery**. It does not promise exactly-once network delivery. A request may reach Books and commit while the response is lost, and a retry is therefore expected.

The business-effect guarantee is **effectively once**: Books atomically commits the journal and its inbox/idempotency result; retries with the same immutable idempotency key and identical payload return the original result. The source module only records `posted` after validating the Books acknowledgement and committing its own projection callback in the same local transaction.

### Canonical source-side state model

The persisted status remains `pending`, `failed`, `posted`, `dead_letter`, `replayed` (where the producer's replay workflow uses it), and `corrected`. Active ownership is represented by a non-null claim token and lease expiry, not by a mandatory `leased` status.

| Persisted status | Lease metadata | Meaning |
|---|---|---|
| `pending` | absent | Ready for first delivery |
| `pending` or `failed` | valid token + future expiry | Currently owned by one worker |
| `failed` | absent | Retryable failure; eligible after `next_retry_at` |
| `posted` | absent | Valid Books acknowledgement pair (`eventId`, `journalEntryId`) and local projection committed |
| `dead_letter` | absent | Permanent rejection or exhausted attempts; operator action required |
| `corrected` | absent | Superseded by a separately linked immutable correction |

A lease is an ownership overlay, not a business lifecycle state. A worker may reclaim an expired lease, but every acknowledgement/failure update must be fenced by the exact claim token it acquired.

### Aggregate ordering

Delivery order is guaranteed **per aggregate**, not globally. A candidate event may be delivered only when no earlier event for the same aggregate remains unresolved. Earlier `pending`, `failed`, leased, or `dead_letter` events block later events for that aggregate. `posted` and explicitly superseded `corrected` events are terminal for ordering purposes. Independent aggregates may progress concurrently across worker invocations.

The ordering key is the producer's stable aggregate identity and monotonically increasing local outbox identity/sequence. Producers must write related events in the same database transaction and must not reuse aggregate identity for unrelated lifecycles. Where a producer cannot supply a stable aggregate key, its events must be serialized at producer scope until an explicit sequence contract exists.

### Canonical Books acknowledgement contract (Issue #491)

For every successful `POST /api/v1/ledger-events` that produces a journal, Books must return a JSON object containing both:

- `eventId`: a positive safe integer identifying the authoritative row in Books' `ledger_events_inbox`;
- `journalEntryId`: a positive safe integer identifying the journal entry created by that inbox event.

The source module's outbox row ID is a third, independent identity. It must never be substituted for either Books identifier. A 2xx response with malformed JSON, a missing identifier, a non-integer, a non-positive value or an unsafe integer is an invalid/unknown acknowledgement—not a successful posting.

The source acknowledgement transaction must atomically persist `eventId` as `ledger_event_id` and `journalEntryId` as `journal_entry_id`, clear the exact claim, and run the module-owned `onPosted` projection callback. If validation or the callback fails, the transaction must not leave the source event marked posted or persist either identifier. A later attempt reuses the original immutable idempotency key and payload; Books must return the original `eventId` and `journalEntryId` for that idempotent replay.

Recovery, audit and correction workflows must preserve the three identities separately. A linked reversal/correction that refers to the original Books posting must use the Books `eventId` where the Books contract requires the original inbox event reference; it must not pass the source outbox ID or journal ID as a substitute.

### Attempts, leases and retry timing

An attempt is counted durably when a worker acquires an event for actual delivery. A claim that never reaches the delivery phase must not consume an attempt. If the worker disappears after dispatch may have begun, the attempt remains consumed; the outcome is unknown and the retry must use the original idempotency key.

Claims are acquired immediately before each event is sent. A batch may be scanned for candidate IDs, but it must not lease a whole sequential batch in advance. This prevents queue wait time from consuming the lease of an event that has not yet been sent. The HTTP request deadline must be bounded and shorter than the lease lifetime, with enough margin for local acknowledgement.

Retry delay uses bounded exponential backoff with jitter. Clock and random sources are injectable for deterministic tests. Exhaustion is based on durably recorded delivery attempts, not the number of claim scans.

### Trusted delivery context

Caller-provided transport headers may not override reserved delivery headers, including idempotency, request/trace identity, entity, ledger, producer authentication, module GUID or content type. Entity and positive ledger context must be explicit in the event or trusted dispatcher context; the shared dispatcher must not silently substitute ledger 1. Authentication values must never be written to logs or trace attributes.

#### Producer authority is separate from initiating-user authority

A first-party outbox event is authorised by the **module producer**, not by granting the human who initiated the business operation general Books journal-creation authority.

- The module dispatcher creates the reserved HMAC `X-Entry-Module-Auth` proof over the canonical module key, module GUID and immutable idempotency key. The Books endpoint verifies that proof and checks that the event type belongs to the same canonical module namespace.
- The HTTP request still carries an authenticated initiating principal. Books uses that principal for entity/ledger access checks and audit attribution; it does not require `journal.create` merely because the module's authorised event results in a journal.
- The verified producer receives only the internal capability to invoke the controlled event-posting path. It does not receive general journal creation, amendment, approval, reversal or control-override permissions.
- Books continues to derive journal lines from its own posting rules and enforces source/control-account ownership, tax rules, idempotency, fiscal periods and balanced-entry invariants. The event producer cannot submit arbitrary debit/credit lines.
- A caller cannot select a privileged producer by setting `sourceSystem`, `X-Module-Guid` or `X-Entry-Module-Auth`. The shared dispatcher reserves and generates the producer headers, and module GUIDs must come from trusted module configuration/registration.
- An external integration may initiate a business operation through a module when it has that module's business permissions. It cannot directly publish the module's privileged ledger event; the module's own signed dispatcher publishes it and the original integration identity remains the initiating actor.

Unsigned, invalid, or cross-namespace first-party events fail closed with `403 UNTRUSTED_EVENT_PRODUCER`. The ledger-event service defaults producer verification to false so direct/internal call sites must explicitly establish trusted producer context.

### End-to-end sequence

```mermaid
sequenceDiagram
    participant M as Module service
    participant D as Module DB
    participant W as Shared worker
    participant B as Books API
    participant G as Books DB

    M->>D: BEGIN; mutate domain; INSERT immutable outbox event; COMMIT
    W->>D: Scan eligible IDs (no leases yet)
    W->>D: BEGIN IMMEDIATE; check aggregate predecessor; claim one row; increment attempt; COMMIT
    W->>B: POST with stable Idempotency-Key + trusted entity/ledger
    B->>G: BEGIN; validate inbox/payload; post journal + persist inbox result; COMMIT
    B-->>W: 2xx + { eventId, journalEntryId }\n    Note over W: Both IDs must be positive safe integers
    W->>D: BEGIN; validate response; fenced posted update + onPosted projection; COMMIT
    Note over W,B: Lost response means retry; Books returns the original acknowledgement pair.
```

### Failure and recovery model

```mermaid
stateDiagram-v2
    [*] --> pending
    pending --> pending: Claim token + lease acquired; attempt incremented
    failed --> failed: Retry time reached; claim token + lease acquired
    pending --> posted: Valid Books acknowledgement pair + local callback commit
    failed --> posted: Valid Books acknowledgement pair + local callback commit
    pending --> failed: Transient/unknown delivery outcome
    failed --> failed: Transient outcome; bounded jittered retry scheduled
    pending --> dead_letter: Permanent rejection or attempt exhaustion
    failed --> dead_letter: Permanent rejection or attempt exhaustion
    pending --> pending: Lease expires; eligible for fenced reclaim
    failed --> failed: Lease expires; eligible for fenced reclaim
    dead_letter --> replayed: Authorized replay after remediation
    dead_letter --> corrected: Authorized linked correction
    replayed --> pending: Replay queued with original immutable payload/key
    posted --> [*]
    corrected --> [*]
```

A worker crash after request transmission is an **unknown outcome**, not proof of failure at Books. Recovery is automatic through lease expiry and same-key retry. Operators must investigate dead letters and must never edit the original payload or substitute a new idempotency key to bypass an accounting rejection.


## Books acknowledgement identifiers (Issue #491)

For every successful `POST /api/v1/ledger-events`, the producer acknowledgement is the pair `(eventId, journalEntryId)`. `eventId` identifies the authoritative Books inbox record; `journalEntryId` identifies the journal produced by that event. Neither is the source module's outbox row ID. Both values must be positive safe integers before a source event can be marked posted. A 2xx response without either ID is an unknown outcome and must be retried with the same idempotency key, not acknowledged as success. Persist the pair atomically with the source-side acknowledgement and expose both in audit/recovery diagnostics. A linked reversal must retain the original Books event ID where the Books contract requires a reference to the original event.
