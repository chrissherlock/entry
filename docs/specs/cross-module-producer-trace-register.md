# Cross-Module Producer-to-Receiver Traceability Register

**Status:** Verified source-backed baseline for [#1197](https://github.com/chrissherlock/entry/issues/1197), unblocking canonical schema authoring in [#1131](https://github.com/chrissherlock/entry/issues/1131).  
**Executable source of truth:** `src/models/shared/interaction-contract-registry.js` (version `2.4.0`), enforced in CI via `npm run check:compatibility` (`test/contracts/events/interaction-contract-registry.test.js`).

## 1. Summary Counts (Verified Against `main`)

| Interaction Class | Total | Source-backed Producer/Caller Path | Handler-Only / No First-Party Caller |
|---|---:|---:|---:|
| Books commands (`POST /api/v1/accounting/commands`) | 6 | 1 (`journal.post_external` via Payroll) | 5 (external API commands) |
| Books supported ledger events (`POST /api/v1/ledger-events`) | 89 | 56 (45 IMPLEMENTED, 11 PARTIAL) | 33 (17 handler-only + 16 deprecated `dot.lowercase` aliases per ADR-0043) |
| Distinct non-posting interactions (queries, acknowledgements, handoffs, Tax read-only, Stock direct, Catalog promotion, governance audit v2) | 14 | 13 | 1 (`ingestLoanInterestSummary`) |
| **Total tracked interactions** | **109** | **70** | **39** |

Counts are derived from `src/models/shared/interaction-contract-registry.js` version `2.4.0` (backed by 92 exact immutable registrations in `src/models/shared/books-ledger-event-schema-registry.js`). Under [ADR-0043](../adr/0043-canonical-ledger-event-naming-and-deprecation-migration.md) (`#1208`), all active Leasing and Investments producers emit canonical `UPPER_SNAKE_CASE` names (`LEASE_ACCEPTED`..`LEASE_ASSET_DISPOSED`, `INVESTMENT_TRADE_BUY`, `INVESTMENT_TRADE_SELL`), while all 16 legacy `dot.lowercase` aliases remain registered as receiver-side `deprecated` dual-acceptance entries (`sourcePath: null`, explicit `replacedByEventType`, `replacedByContractId`, and `sunsetCriteria`). A non-null `sourcePath` alone does not prove a mounted production route or durable delivery; the event `disposition` is authoritative.

## 2. Reconciled Registry Discrepancies

- **Canonical event naming & deprecation metadata (ADR-0043 / `#1208`):** Migrated active Leasing (`apps/leasing/`) and Investments (`apps/investments/`) producers to canonical `UPPER_SNAKE_CASE` event names and recorded `lifecycle.status = 'deprecated'` with `replacedByEventType`, `replacedByContractId`, and `sunsetCriteria` on all 16 `dot.lowercase` legacy aliases.
- **Leasing outbox table:** Reconciled `CROSS_MODULE_CONTRACT_REGISTRY.leases.outboxTable` from stale `lease_events_outbox` to live `outbox_events`.
- **Stock outbox tables:** Reconciled `CROSS_MODULE_CONTRACT_REGISTRY.stock.outboxTable` to `stock_outbox` (consumables only). Core perpetual inventory uses the separate ledger-scoped `stock_inventory_outbox` and signed Books event path (`STOCK_INVENTORY_PURCHASED`, `STOCK_INVENTORY_SOLD`, `STOCK_INVENTORY_COUNT_ADJUSTED`, and `STOCK_INVENTORY_MOVEMENT_REVERSED` on #1202). The former direct `ledger.createJournalEntry` interaction remains recorded as `stock.direct.perpetual_inventory` with disposition `RETIRED`; it is not an active producer.
- **Tax boundary:** Separated Tax posting (0 verified Tax-to-Books posting producers) from read-only statutory workpaper queries (`tax.query.books_workpapers`, `#1037`) and the declared-only Loan→Tax interest summary receiver (`loan.ingest.tax_interest_summary`, `#1037`).
- **Operational acknowledgements & queries:** Assigned distinct contract IDs (`payroll.ack.deduction_acknowledged`, `treasury.ack.provider_remittance`, `books.query.control_balances`, `loans.query.treasury_cleared_balance`, `payables.handoff.treasury_batch`) rather than folding them into Books posting events.

## 3. CI Drift Gate

`validateInteractionContractInventory()` in `src/models/shared/interaction-contract-registry.js` runs on every `npm run check:compatibility` execution and fails CI if:
- Any `ACCOUNTING_COMMAND_CONTRACTS` or `SUPPORTED_LEDGER_EVENT_TYPES` entry is omitted from `INTERACTION_CONTRACT_REGISTRY`.
- Any declared producer `sourcePath` is missing from disk or no longer references the declared event/acknowledgement name.
- Any entry lacks a valid disposition (`IMPLEMENTED`, `PARTIAL`, `DECLARED_ONLY`, `TEST_ONLY`, `DUPLICATED_FRAGMENTED`, `DEFERRED`, `RETIRED`), an `accountableOwner`, or a `followUpIssue` when not `IMPLEMENTED`.
