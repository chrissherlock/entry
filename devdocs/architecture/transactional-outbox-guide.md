# How the Transactional Outbox Works in Entry.ERP

> **Audience:** Developers working on `Entry.Books`, Tier 3 operational modules (`Entry.Lease`, `Entry.Loan`, `Entry.Stock`, `Entry.Pay`), or external integrations.
> **Authoritative ADR & Spec:** [ADR-0010](../../docs/adr/0010-transactional-outbox-and-event-delivery-lifecycle.md) · [Outbox Rejection, Correction & Replay Spec](../../docs/specs/outbox-rejection-correction-replay.md)

---

## 1. Why Entry Uses a Transactional Outbox

Each module in **Entry.ERP** owns its own isolated SQLite database (for example, `data/leasing.sqlite` for `Entry.Lease` and `data/systems/<slug>.db` for `Entry.Books`). Modules **never** write directly into `Entry.Books`' SQLite tables.

If a module wrote to its own database and then made a direct HTTP call to `Entry.Books`, a crash or network timeout between the two steps would either:
- **Lose the accounting entry** (operational state committed, GL never updated), or
- **Duplicate the accounting entry** (GL committed, HTTP response timed out, caller retried).

The **Transactional Outbox + Idempotent Inbox** pattern eliminates both failure modes:
1. The operational mutation and the outbox event row are committed **in the exact same SQLite transaction**.
2. A decoupled dispatcher delivers outbox rows over versioned HTTP with a stable `Idempotency-Key`.
3. `Entry.Books` deduplicates by `Idempotency-Key` in `ledger_events_inbox`, posts the balanced journal entry atomically, and returns the immutable acknowledgement pair: `eventId` (Books inbox record) and `journalEntryId` (Books journal).

Entry.ERP uses this pattern in **two directions**:
- **Inbound to Books (Module → `Entry.Books`):** `outbox_events` in module DBs (`apps/leasing/outbox-dispatcher.js`) → `POST /api/v1/ledger-events` → `ledger_events_inbox` (`src/models/accounting/ledger-events.js`).
- **Outbound from Books (`Entry.Books` → Webhooks):** `event_outbox` in `books.db` (`src/models/integrations/outbox.js`) → HMAC-SHA256 signed HTTP webhooks to external subscribers.

---

## 2. End-to-End Flow (Module → `Entry.Books`)

```mermaid
sequenceDiagram
    participant Op as Tier 3 Module (e.g. Entry.Lease)
    participant ModDB as Module SQLite (outbox_events)
    participant Disp as Outbox Dispatcher
    participant Books as Entry.Books (/api/v1/ledger-events)
    participant BooksDB as books.db (ledger_events_inbox + journal_entries)

    Op->>ModDB: BEGIN TRANSACTION
    Op->>ModDB: Update contract / schedule
    Op->>ModDB: INSERT outbox_events (status='pending', idempotency_key)
    Op->>ModDB: COMMIT

    Disp->>ModDB: Claim row (claim token + lease expiry; status remains pending/failed)
    Disp->>Books: POST /api/v1/ledger-events (Idempotency-Key, X-Request-Id, X-Module-Guid)
    Books->>BooksDB: Check ledger_events_inbox by Idempotency-Key
    alt Already committed (same payload)
        Books-->>Disp: 200 { eventId, journalEntryId, idempotentReplay: true }
    else New event
        Books->>BooksDB: Validate control accounts + period locks + posting rules
        Books->>BooksDB: INSERT journal_entries + ledger_events_inbox (atomic)
        Books-->>Disp: 201 { eventId, journalEntryId }
    end
    Disp->>ModDB: Fenced transaction: persist ledger_event_id + journal_entry_id; run onPosted
```

---

## 3. Source-Side Delivery Lifecycle

The source-side lifecycle is defined by [ADR-0010](../../docs/adr/0010-transactional-outbox-and-event-delivery-lifecycle.md). The persisted status is not a lease state: an event remains `pending` or `failed` while a worker owns it through claim-token and lease-expiry metadata. The implementation does not require a literal `leased` status.

| Persisted status | Meaning | Automatic retry? |
|---|---|---|
| `pending` | Newly queued, or currently claimed through lease metadata. | Yes |
| `failed` | Retryable delivery or unknown acknowledgement outcome; may also be actively claimed. | Yes, after backoff |
| `posted` | Both Books acknowledgement IDs were validated and persisted with the local post-acknowledgement projection. | No |
| `dead_letter` | Permanent accounting/contract rejection or exhausted attempts; operator remediation required. | No |
| `replayed` | Producer-specific authorized replay workflow; the original immutable payload and idempotency key are retained. | Producer-specific |
| `corrected` | Superseded by a separately linked immutable correction. | No |

A valid active claim is identified by a non-null claim token and future lease expiry. Lease expiry permits a fenced reclaim; it does not create a separate persisted business state. See §9 for the complete current delivery, acknowledgement, recovery and retry contract.

## 4. Required HTTP Headers & Deduplication

Every dispatch to `POST /api/v1/ledger-events` carries:

| Header | Purpose |
| :--- | :--- |
| `Idempotency-Key` | Stable unique key persisted on `outbox_events`. Guarantees zero duplicate journals across retries and replays. Reusing a key with a *different* payload is rejected with `422`. |
| `X-Request-Id` | End-to-end correlation ID logged in both the module DB and `Entry.Books`. |
| `X-Entity-Id` / `X-Ledger-Id` | Target accounting entity and ledger inside `Entry.Books`. |
| `X-Module-Guid` | Optional Version 4 module GUID verified against control-account ownership (`ADR-0006`). |
| `X-Entry-Module-Auth` | Server-generated HMAC proof binding the canonical module key, module GUID and idempotency key. Books rejects unsigned or cross-namespace first-party events; callers cannot set or override this reserved header. |
| `Authorization` / `Cookie` | Authenticated initiating user/service-token identity for actor attribution and tenant/ledger scope. First-party module events do not require this actor to hold `journal.create`; the module's separate HMAC producer proof authorises the controlled posting path. |

---

## 5. Failure-Mode Runbook

| Failure Scenario | Classification | System Behavior | Operator Resolution |
| :--- | :--- | :--- | :--- |
| **Timeout after Books commit** | Transient (`failed`) | Retry sends identical `Idempotency-Key`; `Entry.Books` returns `idempotentReplay: true` and the original acknowledgement pair (`eventId`, `journalEntryId`). | Automatic — zero duplicate journals. |
| **Worker crash mid-dispatch** | Lease expiry | `lease_expires_at` passes; next dispatcher run reclaims the row automatically. | Automatic. |
| **Missing Posting Rule (`UNMAPPED_EVENT_TYPE`)** | Permanent (`dead_letter`, `422`) | Retries halt immediately; `http_status` and `rejection_code` are persisted. | Create the posting rule in **Entry.Books → Settings → Posting Rules**, then call `POST /api/v1/outbox/:id/replay`. |
| **Wrong Control Account (`CONTROL_ACCOUNT_OWNER_MISMATCH`)** | Permanent (`dead_letter`, `403`) | Retries halt immediately. | Fix the account mapping or control-account owner under Admin Duty, then replay or create a linked correction. |
| **Locked Period (`PERIOD_LOCKED` / `FISCAL_PERIOD_CLOSED`)** | Permanent (`dead_letter`, `409`) | Retries halt. Dispatcher **never** silently changes `effective_date`. | Either reopen the period in `Entry.Books` and call `POST /api/v1/outbox/:id/replay` with `{ "confirmPeriodReopened": true }`, **or** call `POST /api/v1/outbox/:id/correct` with `{ "effectiveDate": "<open-date>", "authorizeLockedPeriodAdjustment": true, "reason": "..." }`. |
| **Posted entry needs reversal** | Terminal (`posted`) | Cannot replay or edit a `posted` event. | Emit a new reversing/compensating event (e.g., `POST /leasing/api/v1/contracts/:id/events/:outboxId/reverse`). |

---

## 6. Operational Recovery API (`Entry.Lease`)

- `GET /leasing/api/v1/outbox` — List recent outbox events (filterable by `?status=dead_letter`).
- `GET /leasing/api/v1/outbox/recovery` — Operational recovery view returning `countsByState`, `permanentlyRejected`, `correctedChains`, and `reconciled` with `outboxEventId`, `ledgerEventId` and `journalEntryId` as three distinct identifiers.
- `POST /leasing/api/v1/outbox/dispatch` — Trigger an immediate dispatch pass (requires `LEASE_ACCOUNTANT` or `LEASING_ADMIN`).
- `POST /leasing/api/v1/outbox/:id/replay` — Re-queue a rejected event with its exact immutable original payload and `Idempotency-Key`.
- `POST /leasing/api/v1/outbox/:id/correct` — Create a linked superseding correction event while preserving the rejected original as `status = 'corrected'`.

---

## 7. Outbound Webhook Outbox (`Entry.Books` → External Subscribers)

`src/models/integrations/outbox.js` implements the outbound direction inside `books.db`:
- **Catalogue:** `invoice.posted`, `payment.received`, `bill.posted`, `bill.paid`, `journal.posted`, `journal.reversed`, `period.closed` (`EVENT_SCHEMA_VERSION = '1.0'`).
- **Signing:** Every webhook delivery includes an HMAC-SHA256 signature header (`t=<unix-seconds>,v1=<hex-digest>`) computed over `${timestampSec}.${rawBody}`, with zero-downtime secret-rotation verification (`verifyWebhookSignature`).
- **Reliability:** Events are written inside the same `runInTransaction` block as the ledger mutation and delivered asynchronously with bounded exponential backoff, dead-letter tracking, and audited operator replay.

---

## 8. Key Source Files & Tests

- **Module Outbox Schema:** `apps/leasing/db.js` (`outbox_events`)
- **Module Outbox Dispatcher & Recovery:** `apps/leasing/outbox-dispatcher.js`
- **Module Outbox HTTP Routes:** `apps/leasing/app.js`
- **Stock Perpetual-Inventory Dispatcher:** `apps/stock/outbox-dispatcher.js` (explicit supported-event allow-list); `apps/stock/app.js` wires it to Stock inventory dispatch and recovery routes.
- **Books Ledger-Events Inbox:** `src/models/accounting/ledger-events.js`, `src/controllers/ledger-events.js`
- **Books Outbound Webhook Outbox:** `src/models/integrations/outbox.js`
- **Automated Tests:** `test/outbox-rejection-replay.test.js`, `test/master-plan-unification.test.js`, `test/control-account-enforcement.test.js`
- **Stock Dispatcher Regression:** `test/integration/shared/shared-outbox-and-stock-dispatch.test.js`.

### 8.1 Stock perpetual-inventory dispatch eligibility

Stock's `stock_inventory_outbox` uses a Stock-owned dispatcher wrapper with an explicit allow-list. The currently supported posting events are `STOCK_INVENTORY_PURCHASED`, `STOCK_INVENTORY_SOLD`, `STOCK_INVENTORY_COUNT_ADJUSTED` and `STOCK_INVENTORY_MOVEMENT_REVERSED`. The staged `STOCK_INVENTORY_COST_REVALUED` contract is intentionally not eligible for this dispatcher: its durable revaluation-event workflow and Books compensation handler are separate, later work. Do not broaden the allow-list merely because the shared outbox engine can deliver arbitrary event types. Eligibility filtering applies at three distinct boundaries:
1. **Candidate selection (`listCandidates`):** filters exact allowed event types before ordering and applying the batch limit, so excluded lower-ID rows cannot starve eligible events.
2. **Atomic claim (`claim`):** rechecks event-type eligibility and aggregate predecessors at claim time before writing a lease token or incrementing attempts.
3. **Exhausted-attempt recovery (`recoverExhausted`):** applies the same allow-list so excluded rows at or above `maxAttempts` are never dead-lettered by recovery.

A lower-ID staged revaluation row therefore cannot consume the bounded batch or starve a later supported event. It remains pending and its attempts, lease, retry, error and acknowledgement fields remain unchanged; only eligible rows are claimed for delivery. The separate consumables `stock_outbox` path retains its own `STOCK_CONSUMABLE_*` event set.

---

## 9. Current shared delivery contract (normative)

This section supersedes earlier examples in this guide that describe a persisted `leased` status or imply that any HTTP 2xx is sufficient to mark an event posted. See [ADR-0010](../../docs/adr/0010-transactional-outbox-and-event-delivery-lifecycle.md) for the lifecycle decision and [ADR-0018](../../docs/adr/0018-shared-outbox-delivery-infrastructure.md) for the shared engine contract.

### 9.1 What the guarantee actually means

Entry does not promise exactly-once HTTP delivery. The dispatcher provides at-least-once delivery: a request may be repeated after timeout, process crash or lost response.

Effectively-once accounting effects are achieved end-to-end:
- the source transaction and outbox row commit atomically;
- the same immutable idempotency key and payload are used for every retry;
- Books commits the journal and inbox result atomically;
- Books returns the original acknowledgement pair (`eventId`, `journalEntryId`) on duplicate delivery;
- the source validates the response and atomically records its acknowledgement plus its domain callback.

A transport success without a valid accounting result is not a successful posting.

### 9.2 Current source-side lifecycle

```mermaid
stateDiagram-v2
    [*] --> pending: Producer transaction commits
    pending --> pending: Claim metadata acquired; attempt counted
    failed --> failed: Retry becomes eligible; claim acquired
    pending --> posted: Valid Books acknowledgement pair (eventId + journalEntryId)
    failed --> posted: Valid Books acknowledgement pair (eventId + journalEntryId)
    pending --> failed: Transient or unknown result
    failed --> failed: Retry scheduled
    pending --> dead_letter: Permanent rejection / attempts exhausted
    failed --> dead_letter: Permanent rejection / attempts exhausted
    pending --> replayed: Authorized replay workflow
    failed --> replayed: Authorized replay workflow
    dead_letter --> replayed: Operator remediation
    dead_letter --> corrected: Linked correction created
    replayed --> pending: Replay queued
    posted --> [*]
    corrected --> [*]
```

Persisted status and lease ownership are separate. `pending` or `failed` with a non-null claim token and future expiry means a worker currently owns the event. There is no required `leased` status. Expired leases may be reclaimed, but all result updates are fenced by the claim token.

### 9.3 Ordering and just-in-time leases

The shared engine guarantees ordering per aggregate. It will not send a later event while an earlier event for that aggregate remains unresolved. This includes earlier events waiting for retry or in dead-letter. Independent aggregates can progress separately.

A worker scans candidate IDs without leasing the entire batch. It acquires a single event's lease immediately before dispatch. Consequently, a slow request cannot consume the lease time of later events that are merely waiting in the candidate list.

```mermaid
sequenceDiagram
    participant W1 as Worker A
    participant DB as Module SQLite
    participant W2 as Worker B
    participant B as Entry.Books

    W1->>DB: Claim aggregate X sequence 10
    W1->>B: Send event 10 (request held)
    W2->>DB: Try aggregate X sequence 11
    DB-->>W2: Blocked by unresolved predecessor 10
    W2->>DB: Claim independent aggregate Y event 4
    W2->>B: Send aggregate Y event 4
    B-->>W1: Journal result for event 10
    W1->>DB: Fenced acknowledgement + local projection commit
    Note over DB,W2: Event 11 becomes eligible on the next scan.
```

The ordering identity is the producer's stable `aggregate_id` plus its outbox insertion order. Producers must create causally related events in the same local database and preserve aggregate identity across the lifecycle. If a producer cannot provide this key, serialize its delivery until an explicit ordering key is designed.

### 9.4 Acknowledgement, attempts and retry

For every journal-producing event, Books must return a JSON object containing both `eventId` and `journalEntryId`, each a positive safe integer. `eventId` identifies the authoritative Books inbox record; `journalEntryId` identifies the resulting journal. Neither is the source module's outbox row ID. Malformed JSON, an empty response, a missing/invalid value for either ID, or an unsafe integer is an unknown/retryable acknowledgement failure. The source must not mark the event posted, persist either Books ID, or call `onPosted`.

The source acknowledgement transaction atomically persists `eventId` to `ledger_event_id` and `journalEntryId` to `journal_entry_id`, clears the claim and invokes `onPosted`. If the callback fails, the acknowledgement and both ID writes roll back. An attempt is durably counted when the event is claimed for actual delivery. A crash after that point consumes the attempt because Books may have committed. The retry reuses the exact same idempotency key and immutable payload; Books returns the original `eventId` and `journalEntryId`. A claim that is blocked or never acquired does not consume an attempt.

HTTP requests have bounded timeouts. Retry delays use bounded exponential backoff with jitter. The clock and random source are injectable so tests can verify exact boundaries without sleeping.

### 9.5 Header and accounting-context rules

The authoritative HMAC proof format, secret configuration requirements, Books verification/capability path and complete first-party producer inventory are documented in [Trusted First-Party Module-Posting Authority](../../docs/specs/trusted-module-posting-authority.md). Keep that inventory in sync whenever a module adds or changes a financial event dispatcher.

Supplemental `authHeaders` may not override reserved delivery headers (case-insensitive): `Content-Type`, `Idempotency-Key`, `X-Request-Id`, `X-Trace-Id`, `X-Entity-Id`, `X-Ledger-Id`, `X-Entry-Module-Auth`, and `X-Module-Guid`. The shared engine creates trusted headers after supplemental headers. Entity and positive ledger context must be explicitly supplied by the event or trusted worker context; the shared engine does not invent ledger 1.

### 9.6 Operator diagnostics and recovery

For an event, operators should be able to answer:
- Which producer and aggregate emitted it?
- How many actual delivery attempts began?
- Is there a valid active claim, or has its lease expired?
- What was the last request ID and error classification?
- Did Books commit? If so, what are the authoritative Books inbox event ID (`ledgerEventId`) and journal ID (`journalEntryId`)? Keep both distinct from the source outbox row ID.
- Is the event blocked behind an earlier aggregate event?
- Is the event retryable, dead-lettered, replayed or superseded by a correction?

A timeout after Books commit is not evidence that Books failed. Never change the idempotency key to force a retry. Resolve permanent accounting rejections through the documented replay/correction workflow. A linked reversal or correction must reference the original Books event ID wherever the Books contract requires it; do not substitute a source outbox ID or journal ID.


### 9.7 Canonical acknowledgement identity and adoption

The canonical contract is the pair `(eventId, journalEntryId)` returned by Books. The corresponding source-side columns are `ledger_event_id` and `journal_entry_id`. The shared dispatcher and standalone adapters must validate and persist both IDs atomically, and recovery/audit projections must expose them separately from the source outbox row ID.

The module-by-module implementation inventory and recovery endpoint list are maintained in [Trusted First-Party Module-Posting Authority](../../docs/specs/trusted-module-posting-authority.md). The normative accounting semantics are defined in [ADR-0010](../../docs/adr/0010-transactional-outbox-and-event-delivery-lifecycle.md); the shared engine implementation requirements are defined in [ADR-0018](../../docs/adr/0018-shared-outbox-delivery-infrastructure.md).
