# Canonical Accounting Command & Posting Boundary (`#18`)

> **References:** [ADR-0001 (Financial System of Record)](../adr/0001-financial-system-of-record-architecture.md) · [ADR-0002 (Accounting Entity & Ledger Boundaries)](../adr/0002-accounting-entity-and-ledger-boundaries.md)

## Purpose

External operational applications and first-party modules must submit financial business events through Entry's **Canonical Accounting Command Boundary** (`src/models/accounting/commands.js` and `POST /api/v1/accounting/commands`) rather than crafting raw debit/credit journal lines or duplicating accounting rules.

## Supported Commands

| Command | Business Action | Required Permission | Arbitrary Posting Lines Allowed? |
|---|---|---|---|
| `invoice.issue` | Issue and post a customer invoice (AR + Revenue) | `journal.create` | **No** |
| `receipt.record` | Record and allocate a customer receipt | `journal.create` | **No** |
| `bill.record` | Record and post a supplier bill (AP + Expense/Asset) | `journal.create` | **No** |
| `bill.pay` | Record a supplier payment against open bills | `journal.create` | **No** |
| `journal.post_external` | Submit an explicitly authorised balanced external journal | `journal.create` | **Yes (validated & balanced)** |
| `journal.reverse` | Explicitly reverse a posted journal entry | `journal.void` | **No** |

## Operations outside this boundary

Stock purchases, sales and physical counts are operational commands owned by **Entry.Stock**, not Books accounting commands. New integrations should use the canonical Stock API under `/stock/api/v1`; the Stock service owns its operational records and uses Books as the financial posting authority. The former Books `inventory.event` command and its Books-owned `inventory.valuation.changed` webhook event have been removed. The separate legacy Books Inventory HTTP route is still being retired under [#159](https://github.com/chrissherlock/entry/issues/159) and must not be used for new integrations.

## Invariants Enforced Centrally

1. **No Bypass of Accounting Rules:** Passing `journalLines`, `postingLines`, `glLines`, `debits`, `credits`, or line-level `debit`/`credit` overrides on ordinary business commands is rejected with HTTP `400`.
2. **Entity, Permission, Tax & Period Validation:** Every command validates actor permissions, target ledger ownership, active tax codes, and accounting period locks before posting.
3. **Atomicity & Zero Partial State:** All domain writes, journal postings, and command traceability records execute inside `runInTransaction(db, ...)`. Any failure rolls back the entire transaction.
4. **Traceability & Deduplication:** Callers supply `sourceSystem` and `externalReference` alongside `Idempotency-Key`. Replaying the same `(ledgerId, sourceSystem, externalReference)` is rejected with HTTP `409 Conflict` (while identical `Idempotency-Key` retries replay the original response).
5. **Immutable History:** Corrections use `journal.reverse`; posted history is never silently rewritten.
