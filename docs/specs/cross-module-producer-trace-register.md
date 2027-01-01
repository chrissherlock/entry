# Cross-Module Producer-to-Receiver Traceability Register

**Status:** Verified source-backed baseline for [#1197](https://github.com/chrissherlock/entry/issues/1197), unblocking canonical schema authoring in [#1131](https://github.com/chrissherlock/entry/issues/1131).  
**Executable source of truth:** `src/models/shared/interaction-contract-registry.js` (version `2.3.0`), enforced in CI via `npm run check:compatibility` (`test/contracts/events/interaction-contract-registry.test.js`).

## 1. Summary Counts (Verified Against `main`)

| Interaction Class | Total | Source-backed Producer/Caller Path | Handler-Only / No First-Party Caller |
|---|---:|---:|---:|
| Books commands (`POST /api/v1/accounting/commands`) | 6 | 1 (`journal.post_external` via Payroll) | 5 (external API commands) |
| Books supported ledger events (`POST /api/v1/ledger-events`) | 68 | 48 | 20 (receiver vocabulary only) |
| Distinct non-posting interactions (queries, acknowledgements, handoffs, Tax read-only, Stock direct, Catalog promotion) | 9 | 8 | 1 (`ingestLoanInterestSummary`) |
| **Total tracked interactions** | **83** | **57** | **26** |

Counts are derived from `src/models/shared/interaction-contract-registry.js` version `2.3.0`. The 68 `SUPPORTED_LEDGER_EVENT_TYPES` entries comprise 48 non-null sourcePath declarations and 20 receiver-only declarations. The 48 source-backed event declarations split into 35 IMPLEMENTED production paths and 13 PARTIAL paths after #1178 promoted the twelve Leasing legacy/enterprise entries. A non-null sourcePath alone does not prove a mounted production route or durable delivery. The event disposition is authoritative. The totals include six command contracts and nine distinct non-posting interactions.

## 2. Reconciled Registry Discrepancies

- **Leasing outbox table:** Reconciled `CROSS_MODULE_CONTRACT_REGISTRY.leases.outboxTable` from stale `lease_events_outbox` to live `outbox_events`.
- **Stock outbox tables:** Reconciled `CROSS_MODULE_CONTRACT_REGISTRY.stock.outboxTable` to `stock_outbox` (consumables only). Core perpetual inventory uses the separate ledger-scoped `stock_inventory_outbox` and signed Books event path (`STOCK_INVENTORY_PURCHASED`, `STOCK_INVENTORY_SOLD`, `STOCK_INVENTORY_COUNT_ADJUSTED`, and `STOCK_INVENTORY_MOVEMENT_REVERSED` on #1202). The former direct `ledger.createJournalEntry` interaction remains recorded as `stock.direct.perpetual_inventory` with disposition `RETIRED`; it is not an active producer.
- **Tax boundary:** Separated Tax posting (0 verified Tax-to-Books posting producers) from read-only statutory workpaper queries (`tax.query.books_workpapers`, `#1037`) and the declared-only Loan→Tax interest summary receiver (`loan.ingest.tax_interest_summary`, `#1037`).
- **Operational acknowledgements & queries:** Assigned distinct contract IDs (`payroll.ack.deduction_acknowledged`, `treasury.ack.provider_remittance`, `books.query.control_balances`, `loans.query.treasury_cleared_balance`, `payables.handoff.treasury_batch`) rather than folding them into Books posting events.

## 3. CI Drift Gate

`validateInteractionContractInventory()` in `src/models/shared/interaction-contract-registry.js` runs on every `npm run check:compatibility` execution and fails CI if:
- Any `ACCOUNTING_COMMAND_CONTRACTS` or `SUPPORTED_LEDGER_EVENT_TYPES` entry is omitted from `INTERACTION_CONTRACT_REGISTRY`.
- Any declared producer `sourcePath` is missing from disk or no longer references the declared event/acknowledgement name.
- Any entry lacks a valid disposition (`IMPLEMENTED`, `PARTIAL`, `DECLARED_ONLY`, `TEST_ONLY`, `DUPLICATED_FRAGMENTED`, `DEFERRED`, `RETIRED`), an `accountableOwner`, or a `followUpIssue` when not `IMPLEMENTED`.
