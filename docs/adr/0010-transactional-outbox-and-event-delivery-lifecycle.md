# ADR-0010: Transactional Outbox & Financial Event Delivery Lifecycle

- **Status:** Accepted & Implemented
- **Date:** 2026-12-14
- **Extends:** [ADR-0001](0001-financial-system-of-record-architecture.md), [ADR-0006](0006-control-account-enforcement-and-subledger-tie-out.md), [ADR-0007](0007-canonical-module-registry-and-identity.md)
- **Related Specification & Guide:** [Outbox Rejection, Correction & Replay Spec](../specs/outbox-rejection-correction-replay.md), [Developer Outbox Guide](../../devdocs/architecture/transactional-outbox-guide.md)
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

2. **Explicit 7-State Delivery Lifecycle & Immutability (`#65`):**
   - `pending` → `leased` → `posted` (reconciled to `journal_entry_id`) | `failed` (retryable transient network/`5xx`/`408`/`429` with exponential backoff) | `dead_letter` (permanent `4xx` accounting/contract rejection with `next_retry_at = NULL`).
   - Original `payload_json` and `idempotency_key` are **immutable**.
   - **Controlled Replay (`replayed`):** After fixing external configuration (e.g., adding a missing posting rule in `Entry.Books`), an authorized operator triggers `POST /api/v1/outbox/:id/replay`, preserving the exact original payload and `Idempotency-Key`.
   - **Linked Correction (`corrected`):** When the payload or posting date must change, `POST /api/v1/outbox/:id/correct` inserts a new linked row (`corrects_event_id`) and marks the rejected original `corrected` (`superseded_by_event_id`) without erasing history.
   - **Locked-Period Control Policy:** `PERIOD_LOCKED` / `FISCAL_PERIOD_CLOSED` rejections never silently alter `effective_date`; replaying requires explicit `confirmPeriodReopened: true`, and moving a posting date to an open period requires an explicitly authorized linked correction (`authorizeLockedPeriodAdjustment: true` + reason ≥ 10 chars).

3. **Direction B — `Entry.Books` → Downstream Subscribers (`src/models/integrations/outbox.js`):**
   - Authoritative financial events (`journal.posted`, `journal.reversed`, `invoice.posted`, `period.closed`, etc.) are written to Entry.Books' `event_outbox` inside the same transaction as the ledger write and delivered asynchronously to registered webhooks with HMAC-SHA256 signatures (`t=<ts>,v1=<hex>`), secret rotation, exponential backoff, dead-lettering, and audited replay.

## Consequences

- **Zero dual-write drift:** Every committed operational mutation is guaranteed to have a durable outbox record; every timeout-after-commit retries safely with zero duplicate journals.
- **Full operational observability:** `GET /api/v1/outbox/recovery` reconciles source-module events to `Entry.Books` `journal_entry_id` and surfaces permanently rejected items and correction chains.
- **Strict accounting controls preserved:** Transient transport errors heal automatically, while accounting/control rejections halt cleanly for authorized human resolution.
