# Specification: Accounting Commands vs. Trusted Subledger Events Boundary

- **Status:** Active & Enforced
- **Date:** 2026-12-14
- **GitHub Issue:** `#67`
- **Cross-Links:**
  - [Canonical Accounting Commands (`#18`)](canonical-accounting-commands.md)
  - [Event Outbox & Webhooks (`#21`)](event-outbox-webhooks.md)
  - [ADR-0006: Control Account Enforcement & Subledger Tie-Out](../adr/0006-control-account-enforcement-and-subledger-tie-out.md)
  - [ADR-0010: Transactional Outbox & Financial Event Delivery Lifecycle](../adr/0010-transactional-outbox-and-event-delivery-lifecycle.md)
  - [Trusted First-Party Module-Posting Authority](trusted-module-posting-authority.md) — canonical HMAC, enforcement and producer inventory.

---

## 1. Purpose

Entry.Books exposes two distinct ingress pathways into its General Ledger, plus one egress notification mechanism. This specification makes the boundary unambiguous so that neither external clients nor first-party modules can bypass Entry.Books' accounting controls.

| Pathway | Endpoint / Mechanism | Intended Callers | Payload Semantics | Trust Model |
| :--- | :--- | :--- | :--- | :--- |
| **Canonical Accounting Commands** | `POST /api/v1/accounting/commands` | External integrations (`int:*` / `ext:*`) & ordinary module integrations | High-level business intent (`invoice.issue`, `receipt.record`, `bill.record`, `bill.pay`, `inventory.event`, `journal.reverse`). Rejects arbitrary debit/credit lines on business commands. | Scoped Bearer token or authenticated session (`journal.create` / `journal.void`). |
| **Trusted Subledger Events** | `POST /api/v1/ledger-events` | Registered first-party ERP modules via their server-side transactional outbox dispatchers | Structured module-owned events mapped through Entry.Books' Configurable Posting Rules. Rejects raw debit/credit lines (`400 ARBITRARY_POSTING_LINES_FORBIDDEN`). | HMAC `X-Entry-Module-Auth` verifies the canonical producer key, optional module GUID supplied by trusted module configuration, and idempotency key. The initiating human or integration principal is authenticated separately for actor attribution and tenant/ledger scope; it does not need `journal.create`. A direct caller cannot publish a privileged event by claiming `sourceSystem`, even if it has `journal.create`. External integrations may initiate an authorised module workflow, but cannot directly publish first-party events. |
| **Outbox & Webhooks (Egress Only)** | `GET /api/v1/events/outbox` & signed webhook delivery | Downstream subscribers (BI, reporting, notifications) | Read-only notifications of **already-committed** financial facts. Never a posting interface. | Read-only subscription (`events.view` / HMAC-SHA256 webhook signature). |

---

## 2. Shared Entry.Books Posting Pipeline

Both `POST /api/v1/accounting/commands` and `POST /api/v1/ledger-events` converge on the exact same `Entry.Books` domain authority (`src/models/ledger/ledger.js`):

1. **Authentication & Entity/Ledger Scope:** Validated session or scoped Bearer token, explicit `X-Entity-Id` and `X-Ledger-Id` resolution.
   - For a module event, the initiating principal must still be authenticated and authorised for the target ledger; this identity is retained as the human/service actor. It is not promoted to a general Books journal preparer.
2. **Idempotency & Correlation:** Mandatory `Idempotency-Key` (deduplicated with payload-hash mismatch returning `409`) and `X-Request-Id` / `correlationId` propagation.
3. **Producer Trust & Payload Hygiene:**
   - Ordinary accounting commands forbid raw `journalLines` / `postingLines` / `glLines` / `debits` / `credits`.
   - Trusted subledger events enforce `assertTrustedEventProducer` (`403 UNTRUSTED_EVENT_PRODUCER`, `nonRetryable: true`) and `assertNoArbitraryEventLines` (`400 ARBITRARY_POSTING_LINES_FORBIDDEN`, `nonRetryable: true`).
   - The Books HTTP boundary verifies the signed module identity before granting the narrow internal posting capability. The ledger model defaults producer verification to false; only the verified module path can invoke `createJournalEntry` without the initiating actor holding `journal.create`.
4. **Accounting Policy & Controls:**
   - Balanced double-entry in integer cents (`BigInt` / exact minor units).
   - Fiscal period lock enforcement (`423 PERIOD_LOCKED`, `nonRetryable: true`).
   - Control-account ownership enforcement (`403 CONTROL_ACCOUNT_OWNER_MISMATCH`, `nonRetryable: true`).
5. **Durable, Queryable Outcomes:**
   - Successful commands are recorded in `accounting_command_log`; successful events are recorded in `ledger_events_inbox`.
   - Rejected ledger events are durably recorded in `ledger_events_rejections` and queryable via `GET /api/v1/ledger-events?includeRejections=1`.
6. **Reversals & Corrections:**
   - Posted journals are immutable; corrections occur via `journal.reverse` (for ordinary entries) or compensating subledger events emitted by the owning module (for control-account entries, per `ADR-0006`).
