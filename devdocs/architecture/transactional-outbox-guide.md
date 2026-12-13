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
3. `Entry.Books` deduplicates by `Idempotency-Key` in `ledger_events_inbox`, posts the balanced journal entry atomically, and returns the immutable `journalEntryId`.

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

    Disp->>ModDB: Claim row (status='leased', leased_by, lease_expires_at)
    Disp->>Books: POST /api/v1/ledger-events (Idempotency-Key, X-Request-Id, X-Module-Guid)
    Books->>BooksDB: Check ledger_events_inbox by Idempotency-Key
    alt Already committed (same payload)
        Books-->>Disp: 200 { journalEntryId, idempotentReplay: true }
    else New event
        Books->>BooksDB: Validate control accounts + period locks + posting rules
        Books->>BooksDB: INSERT journal_entries + ledger_events_inbox (atomic)
        Books-->>Disp: 201 { journalEntryId }
    end
    Disp->>ModDB: UPDATE outbox_events SET status='posted', journal_entry_id=...
```

---

## 3. Seven-State Delivery Lifecycle

```mermaid
stateDiagram-v2
    [*] --> pending: Operational write commits
    pending --> leased: Worker claims lease
    leased --> posted: 2xx (journal_entry_id recorded)
    leased --> failed: Network error / 5xx / 408 / 429
    leased --> dead_letter: Permanent 4xx accounting rejection
    leased --> leased: Lease expired -> reclaimed by next worker
    failed --> leased: Backoff elapsed (attempts < 5)
    failed --> dead_letter: Non-retryable error
    dead_letter --> replayed: Authorized replay after config fix
    replayed --> leased: Worker dispatches original immutable payload
    dead_letter --> corrected: Authorized linked correction created
    corrected --> [*]
    posted --> [*]
```

### State Definitions

| State | Meaning | Automatic Retry? |
| :--- | :--- | :---: |
| `pending` | Newly queued inside the originating operational transaction. | Yes (immediate) |
| `leased` | Claimed by a worker (`leased_by`, `leased_at`, `lease_expires_at`). Reclaimed automatically if the worker crashes and the lease expires. | On lease expiry |
| `posted` | Delivered and reconciled to an authoritative `Entry.Books` `journal_entry_id`. Terminal. | No |
| `failed` | Transient failure (network timeout, `5xx`, `408`, `429`). Retried with exponential backoff (`min(300s, 2^attempts * 5s)`, up to 5 attempts). | Yes |
| `dead_letter` | Permanent accounting or contract rejection (`4xx` non-retryable). Automatic retries stop immediately (`next_retry_at = NULL`). | **No** |
| `replayed` | Re-queued by an authorized operator after resolving external configuration (e.g., creating a missing posting rule). Preserves the exact immutable original `payload_json` and `idempotency_key`. | Yes (immediate) |
| `corrected` | Permanently rejected original superseded by a new linked correction row (`superseded_by_event_id`). The original payload and rejection history are never mutated or erased. | No (terminal) |

---

## 4. Required HTTP Headers & Deduplication

Every dispatch to `POST /api/v1/ledger-events` carries:

| Header | Purpose |
| :--- | :--- |
| `Idempotency-Key` | Stable unique key persisted on `outbox_events`. Guarantees zero duplicate journals across retries and replays. Reusing a key with a *different* payload is rejected with `422`. |
| `X-Request-Id` | End-to-end correlation ID logged in both the module DB and `Entry.Books`. |
| `X-Entity-Id` / `X-Ledger-Id` | Target accounting entity and ledger inside `Entry.Books`. |
| `X-Module-Guid` | Optional Version 4 module GUID verified against control-account ownership (`ADR-0006`). |
| `Authorization` / `Cookie` | Authenticated operator/service-token credentials (`journal.create` permission). |

---

## 5. Failure-Mode Runbook

| Failure Scenario | Classification | System Behavior | Operator Resolution |
| :--- | :--- | :--- | :--- |
| **Timeout after Books commit** | Transient (`failed`) | Retry sends identical `Idempotency-Key`; `Entry.Books` returns `idempotentReplay: true` and the original `journalEntryId`. | Automatic — zero duplicate journals. |
| **Worker crash mid-dispatch** | Lease expiry | `lease_expires_at` passes; next dispatcher run reclaims the row automatically. | Automatic. |
| **Missing Posting Rule (`UNMAPPED_EVENT_TYPE`)** | Permanent (`dead_letter`, `422`) | Retries halt immediately; `http_status` and `rejection_code` are persisted. | Create the posting rule in **Entry.Books → Settings → Posting Rules**, then call `POST /api/v1/outbox/:id/replay`. |
| **Wrong Control Account (`CONTROL_ACCOUNT_OWNER_MISMATCH`)** | Permanent (`dead_letter`, `403`) | Retries halt immediately. | Fix the account mapping or control-account owner under Admin Duty, then replay or create a linked correction. |
| **Locked Period (`PERIOD_LOCKED` / `FISCAL_PERIOD_CLOSED`)** | Permanent (`dead_letter`, `409`) | Retries halt. Dispatcher **never** silently changes `effective_date`. | Either reopen the period in `Entry.Books` and call `POST /api/v1/outbox/:id/replay` with `{ "confirmPeriodReopened": true }`, **or** call `POST /api/v1/outbox/:id/correct` with `{ "effectiveDate": "<open-date>", "authorizeLockedPeriodAdjustment": true, "reason": "..." }`. |
| **Posted entry needs reversal** | Terminal (`posted`) | Cannot replay or edit a `posted` event. | Emit a new reversing/compensating event (e.g., `POST /leasing/api/v1/contracts/:id/events/:outboxId/reverse`). |

---

## 6. Operational Recovery API (`Entry.Lease`)

- `GET /leasing/api/v1/outbox` — List recent outbox events (filterable by `?status=dead_letter`).
- `GET /leasing/api/v1/outbox/recovery` — Operational recovery view returning `countsByState`, `permanentlyRejected`, `correctedChains`, and `reconciled` (`outboxEventId → journalEntryId`).
- `POST /leasing/api/v1/outbox/dispatch` — Trigger an immediate dispatch pass (requires `LEASE_ACCOUNTANT` or `LEASING_ADMIN`).
- `POST /leasing/api/v1/outbox/:id/replay` — Re-queue a rejected event with its exact immutable original payload and `Idempotency-Key`.
- `POST /leasing/api/v1/outbox/:id/correct` — Create a linked superseding correction event while preserving the rejected original as `status = 'corrected'`.

---

## 7. Outbound Webhook Outbox (`Entry.Books` → External Subscribers)

`src/models/integrations/outbox.js` implements the outbound direction inside `books.db`:
- **Catalogue:** `invoice.posted`, `payment.received`, `bill.posted`, `bill.paid`, `inventory.valuation.changed`, `journal.posted`, `journal.reversed`, `period.closed` (`EVENT_SCHEMA_VERSION = '1.0'`).
- **Signing:** Every webhook delivery includes an HMAC-SHA256 signature header (`t=<unix-seconds>,v1=<hex-digest>`) computed over `${timestampSec}.${rawBody}`, with zero-downtime secret-rotation verification (`verifyWebhookSignature`).
- **Reliability:** Events are written inside the same `runInTransaction` block as the ledger mutation and delivered asynchronously with bounded exponential backoff, dead-letter tracking, and audited operator replay.

---

## 8. Key Source Files & Tests

- **Module Outbox Schema:** `apps/leasing/db.js` (`outbox_events`)
- **Module Outbox Dispatcher & Recovery:** `apps/leasing/outbox-dispatcher.js`
- **Module Outbox HTTP Routes:** `apps/leasing/app.js`
- **Books Ledger-Events Inbox:** `src/models/accounting/ledger-events.js`, `src/controllers/ledger-events.js`
- **Books Outbound Webhook Outbox:** `src/models/integrations/outbox.js`
- **Automated Tests:** `test/outbox-rejection-replay.test.js`, `test/master-plan-unification.test.js`, `test/control-account-enforcement.test.js`
