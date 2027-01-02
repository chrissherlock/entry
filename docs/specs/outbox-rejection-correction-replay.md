# Financial Outbox: Permanent Rejection, Correction & Replay Semantics

> **Status:** Authoritative Specification (Issue `#65`)
> **Implementation:** [`apps/leasing/outbox-dispatcher.js`](../../apps/leasing/outbox-dispatcher.js), [`apps/leasing/db.js`](../../apps/leasing/db.js), [`apps/leasing/app.js`](../../apps/leasing/app.js)

---

## 1. Delivery State Machine

Every financial outbox event has an auditable persisted lifecycle. A worker lease is **ownership metadata**, not a separate persisted business status: the event remains `pending` or `failed` while a worker owns a non-null claim token with a future lease expiry. The dispatcher does not require a `leased` status.

| Persisted status | Meaning | Next eligible transitions |
| :--- | :--- | :--- |
| `pending` | Newly emitted in the same SQLite transaction as the operational mutation, or currently claimed through lease metadata. | `posted`, `failed`, `dead_letter` |
| `failed` | Retryable transient or unknown delivery outcome; may be awaiting backoff or actively claimed. | `posted`, `failed`, `dead_letter`, `replayed`, `corrected` |
| `posted` | Books acknowledged the event and the source atomically persisted both `ledger_event_id` and `journal_entry_id` with its post-acknowledgement projection. Terminal. | *(none — corrections require a new compensating/reversing event)* |
| `dead_letter` | Permanent accounting or contract rejection (`4xx` non-retryable, `UNMAPPED_EVENT_TYPE`, `CONTROL_ACCOUNT_OWNER_MISMATCH`, `PERIOD_LOCKED`, `ACCOUNT_INACTIVE`, `UNKNOWN_MODULE_IDENTIFIER`) or exhausted attempts. Automatic retries halted (`next_retry_at = NULL`). | `replayed`, `corrected` |
| `replayed` | Producer-specific authorized replay workflow after fixing external configuration. Preserves the exact immutable original `payload_json` and `idempotency_key`; the producer may queue it back to `pending`. | `pending` |
| `corrected` | Superseded by a newly created linked correction event (`superseded_by_event_id`). The original rejected row and its payload remain permanently immutable. | *(terminal)* |

A lease is acquired just before delivery, expires if the worker disappears, and is reclaimed using claim-token fencing. A stale worker cannot acknowledge or fail an event after another worker has acquired a newer claim.

---

## 2. Immutability & Idempotency Rules

1. **Immutable Original Payload:** An outbox event's `payload_json` and `idempotency_key` are never mutated in place.
2. **Safe Replay on Timeout-After-Commit:** If `Entry.Books` commits a journal entry but the HTTP response times out, the retry sends the exact same immutable payload and `Idempotency-Key`. Books returns `idempotentReplay: true` with the original acknowledgement pair (`eventId`, `journalEntryId`), preventing duplicate journals. The source persists these as `ledger_event_id` and `journal_entry_id` atomically; neither ID is interchangeable with the source outbox row ID.
3. **Linked Corrections:** When the payload or posting date itself must change, `POST /api/v1/outbox/:id/correct` inserts a new row (`corrects_event_id = originalId`, new `idempotency_key`) and marks the rejected original `status = 'corrected'` with `superseded_by_event_id`.

---

## 3. Locked-Period Control Policy

- A `PERIOD_LOCKED` or `FISCAL_PERIOD_CLOSED` rejection is a **control decision**, never a transient error.
- The dispatcher **never** silently alters `effective_date` or bypasses the lock.
- Replaying a locked-period rejection requires explicit confirmation (`confirmPeriodReopened: true`) after an authorized administrator reopens the period in `Entry.Books`.
- Shifting `effective_date` to an open period requires creating a linked correction event with `authorizeLockedPeriodAdjustment: true` and a mandatory `reason` (minimum 10 characters), permanently preserving the original rejected date and reason.

---

## 4. Operational Recovery View

`GET /api/v1/outbox/recovery` returns:
- `countsByState` across the persisted lifecycle states (lease ownership is reported separately)
- `permanentlyRejected` events with `httpStatus`, `rejectionCode`, and `lastError`
- `correctedChains` linking rejected originals to superseding corrections
- `reconciled` posted events exposing the source outbox row ID, Books `ledgerEventId` (`eventId`), Books `journalEntryId`, and `replayCount` as distinct values

## Architecture authority

Messaging transport, deployment profiles and broker adoption are governed by [ADR-0040](../adr/0040-broker-independent-messaging-architecture.md) and [Cross-Module Messaging Architecture](cross-module-messaging-architecture.md). Rejection, correction and replay lifecycle semantics in this guide remain unchanged.
