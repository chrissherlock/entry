# Financial Outbox: Permanent Rejection, Correction & Replay Semantics

> **Status:** Authoritative Specification (Issue `#65`)
> **Implementation:** [`apps/leasing/outbox-dispatcher.js`](../../apps/leasing/outbox-dispatcher.js), [`apps/leasing/db.js`](../../apps/leasing/db.js), [`apps/leasing/app.js`](../../apps/leasing/app.js)

---

## 1. Delivery State Machine

Every financial outbox event transitions through an explicit, auditable lifecycle:

| State | Meaning | Next Eligible Transitions |
| :--- | :--- | :--- |
| `pending` | Newly emitted in the same SQLite transaction as the operational mutation. | `leased` |
| `leased` | Claimed by a worker (`leased_by`, `leased_at`, `lease_expires_at`). Expired leases are reclaimed automatically. | `posted`, `failed`, `dead_letter` |
| `posted` | Delivered to `Entry.Books` and reconciled to an immutable `journal_entry_id`. Terminal. | *(none — corrections require a new compensating/reversing event)* |
| `failed` | Transient failure (network timeout, `5xx`, `408`, `429`). Retried with exponential backoff (`next_retry_at`, up to 5 attempts). | `leased`, `dead_letter`, `replayed`, `corrected` |
| `dead_letter` | Permanent accounting or contract rejection (`4xx` non-retryable, `UNMAPPED_EVENT_TYPE`, `CONTROL_ACCOUNT_OWNER_MISMATCH`, `PERIOD_LOCKED`, `ACCOUNT_INACTIVE`, `UNKNOWN_MODULE_IDENTIFIER`). Automatic retries halted (`next_retry_at = NULL`). | `replayed`, `corrected` |
| `replayed` | Re-queued by an authorized user (`replayed_by`, `replayed_at`, `replay_count++`) after fixing external configuration (e.g., adding a missing posting rule). Preserves the exact immutable original `payload_json` and `idempotency_key`. | `leased` |
| `corrected` | Superseded by a newly created linked correction event (`superseded_by_event_id`). The original rejected row and its payload remain permanently immutable. | *(terminal)* |

---

## 2. Immutability & Idempotency Rules

1. **Immutable Original Payload:** An outbox event's `payload_json` and `idempotency_key` are never mutated in place.
2. **Safe Replay on Timeout-After-Commit:** If `Entry.Books` commits a journal entry but the HTTP response times out, the retry sends the exact same `Idempotency-Key`. `Entry.Books` returns `idempotentReplay: true` with the original `journalEntryId`, preventing duplicate journals.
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
- `countsByState` across all 7 delivery states
- `permanentlyRejected` events with `httpStatus`, `rejectionCode`, and `lastError`
- `correctedChains` linking rejected originals to superseding corrections
- `reconciled` posted events mapped to their `Entry.Books` `journalEntryId` and `replayCount`
