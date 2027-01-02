# ADR-0043: Canonical Cross-Module Ledger-Event Naming Standard and Bounded Dual-Acceptance Migration

- **Status:** Accepted & Implemented
- **Date:** 2027-01-03
- **Extends:** [ADR-0010](0010-transactional-outbox-and-event-delivery-lifecycle.md), [ADR-0037](0037-independent-business-event-and-security-envelope-versioning.md), [ADR-0038](0038-books-ledger-event-schema-registration-and-custom-event-policy.md)
- **Tracks:** Issue `#1208` (Parent `#1041`)

## Context

`SUPPORTED_LEDGER_EVENT_TYPES` (`src/models/shared/books-ledger-event-types.js`) evolved across multiple waves and mixed two incompatible naming conventions:

- **`UPPER_SNAKE_CASE` with module prefix** across Receivables (`AR_*`), Payables (`PAYABLES_*`), Treasury (`TREASURY_*`), Loans (`LOAN_*`), Stock (`STOCK_*`), Assets (`ASSET_*`), Projects (`PROJECT_*`), and enterprise Leasing (`LEASE_*`).
- **`dot.lowercase`** across 16 legacy event types in Leasing (`lease.*`, 9 events), Investments (`investment.*`, 4 events), and generic Books operational events (`operational.*`, 3 events).

Leasing even duplicated semantic concepts across both styles (`lease.commenced` alongside `LEASE_COMMENCED`, `lease.modified` alongside `LEASE_MODIFIED_OR_REMEASURED`). Dual conventions complicated Posting Rule configuration, outbox inspection, audit filtering, and developer onboarding.

At the same time, [ADR-0038](0038-books-ledger-event-schema-registration-and-custom-event-policy.md) prohibits silent case-folding or dynamic aliasing at the Books schema validation boundary, and existing databases may contain immutable `ledger_events_inbox` rows, in-flight `outbox_events` / `investment_events_outbox` rows, or tenant-configured Posting Rules referencing the legacy `dot.lowercase` names.

## Decision

### 1. Canonical Ledger-Event Naming Standard

All first-party Books ledger events MUST use **`UPPER_SNAKE_CASE`** with a canonical domain/module prefix (`<MODULE>_<SUBJECT>_<PAST_TENSE_VERB>`), e.g. `LEASE_COMMENCED`, `INVESTMENT_TRADE_BUY`, `BOOKS_OPERATIONAL_EXPENSE`.

Custom tenant Posting Rule events remain governed by [ADR-0038](0038-books-ledger-event-schema-registration-and-custom-event-policy.md) (`custom.<canonical-module-id>.<event-name>`).

### 2. Complete Alias & Deprecation Mapping Table (All 16 Legacy `dot.lowercase` Events)

Every `dot.lowercase` event in `SUPPORTED_LEDGER_EVENT_TYPES` maps 1-to-1 to an explicit canonical `UPPER_SNAKE_CASE` event type:

| Deprecated Alias (`dot.lowercase`) | Canonical Replacement (`UPPER_SNAKE_CASE`) | Owner | Producer Migration |
| :--- | :--- | :--- | :--- |
| `lease.accepted` | `LEASE_ACCEPTED` | `entry.lease` | `apps/leasing/app.js` normalises and emits `LEASE_ACCEPTED` |
| `lease.commenced` | `LEASE_COMMENCED` | `entry.lease` | `apps/leasing/app.js` normalises and emits `LEASE_COMMENCED` |
| `lease.schedule_posted` | `LEASE_SCHEDULE_POSTED` | `entry.lease` | `apps/leasing/public/leasing-app.js` & `apps/leasing/app.js` emit `LEASE_SCHEDULE_POSTED` |
| `lease.modified` | `LEASE_MODIFIED` | `entry.lease` | `apps/leasing/app.js` normalises and emits `LEASE_MODIFIED` |
| `lease.rate_adjusted` | `LEASE_RATE_ADJUSTED` | `entry.lease` | `apps/leasing/app.js` normalises and emits `LEASE_RATE_ADJUSTED` |
| `lease.casualty_settled` | `LEASE_CASUALTY_SETTLED` | `entry.lease` | `apps/leasing/app.js` normalises and emits `LEASE_CASUALTY_SETTLED` |
| `lease.terminated_early` | `LEASE_TERMINATED_EARLY` | `entry.lease` | `apps/leasing/app.js` normalises and emits `LEASE_TERMINATED_EARLY` |
| `lease.expired` | `LEASE_EXPIRED` | `entry.lease` | `apps/leasing/app.js` normalises and emits `LEASE_EXPIRED` |
| `lease.asset_disposed` | `LEASE_ASSET_DISPOSED` | `entry.lease` | `apps/leasing/app.js` normalises and emits `LEASE_ASSET_DISPOSED` |
| `investment.trade_buy` | `INVESTMENT_TRADE_BUY` | `entry.investments` | `apps/investments/service.js` emits `INVESTMENT_TRADE_BUY` |
| `investment.trade_sell` | `INVESTMENT_TRADE_SELL` | `entry.investments` | `apps/investments/service.js` emits `INVESTMENT_TRADE_SELL` |
| `investment.dividend_received` | `INVESTMENT_DIVIDEND_RECEIVED` | `entry.investments` | Handler-only (`DECLARED_ONLY`, `#1040`) |
| `investment.realized_gain` | `INVESTMENT_REALIZED_GAIN` | `entry.investments` | Handler-only (`DECLARED_ONLY`, `#1040`) |
| `operational.expense` | `BOOKS_OPERATIONAL_EXPENSE` | `entry.books` | Handler-only (`DECLARED_ONLY`, `#1131`) |
| `operational.revenue` | `BOOKS_OPERATIONAL_REVENUE` | `entry.books` | Handler-only (`DECLARED_ONLY`, `#1131`) |
| `operational.transfer` | `BOOKS_OPERATIONAL_TRANSFER` | `entry.books` | Handler-only (`DECLARED_ONLY`, `#1131`) |

*(Note: `lease.activated`, `lease.modified`, and `lease.terminated` inside the internal Leasing-to-Assets RoU sync table `lease_assets_sync_outbox` are an intra-asset-sync contract rather than Books `POST /api/v1/ledger-events` events and are excluded from this ADR.)*

### 3. Bounded Dual-Acceptance Rules (ADR-0038 Preserved)

1. **Exact Immutable Schema Registrations:** Both the canonical `UPPER_SNAKE_CASE` event and its deprecated `dot.lowercase` alias retain explicit, immutable `(eventType, eventVersion: 1)` registrations in `BOOKS_LEDGER_EVENT_SCHEMA_REGISTRY`. Books NEVER performs silent case-folding or dynamic schema fallback.
2. **Producer Canonicalisation:** Active Leasing (`apps/leasing/`) and Investments (`apps/investments/`) producers emit canonical `UPPER_SNAKE_CASE` event names on all newly persisted outbox rows. Leasing HTTP endpoints continue accepting deprecated `lease.*` request inputs during the transition window and canonicalise them before enqueuing.
3. **Books Dual-Acceptance & Posting Rule Compatibility:**
   - `src/models/accounting/ledger-events.js` maps deprecated aliases to the identical accounting journal-line builder as their canonical replacement so canonical and legacy-alias replays produce identical balanced journals.
   - `src/models/accounting/posting-rules.js::resolvePostingRule()` checks the exact requested `eventType` first and, if no rule matches, checks its paired canonical/deprecated alias so existing tenant Posting Rules continue matching seamlessly without forced DB migration.
   - `src/models/accounting/posting-rule-presets.js` seeds canonical `UPPER_SNAKE_CASE` event names for new ledgers.
4. **Immutable Historical Rows:** Existing `ledger_events_inbox`, `outbox_events`, and `investment_events_outbox` rows are NEVER rewritten in place.
5. **Registry Deprecation Metadata:** `src/models/shared/interaction-contract-registry.js` marks all 16 `dot.lowercase` aliases with `lifecycle.status = 'deprecated'`, explicit `replacedByEventType`, `replacedByContractId`, and `sunsetCriteria`.

### 4. Sunset & Retirement Gate

A deprecated `dot.lowercase` alias may be transitioned from `deprecated` to `RETIRED` and removed from `SUPPORTED_LEDGER_EVENT_TYPES` only when ALL of the following hold:

1. Zero active first-party producers emit the legacy name.
2. Production outbox tables (`outbox_events`, `investment_events_outbox`) have zero `pending`, `failed`, or `dead_letter` rows carrying the legacy name across a full release cycle.
3. Tenant Posting Rules referencing the legacy name have been migrated or explicitly drained.
4. A dedicated retirement PR updates the schema registry, interaction registry, and conformance specs with green CI.

## Consequences

- **Positive:** Single consistent `UPPER_SNAKE_CASE` vocabulary for all newly emitted cross-module ledger events, Posting Rule presets, and future module integrations, with zero downtime or breakage for in-flight outbox rows or existing tenant Posting Rules.
- **Trade-off:** During the bounded dual-acceptance window, `BOOKS_LEDGER_EVENT_SCHEMA_REGISTRY` holds both canonical v1 registrations and deprecated alias v1 registrations (`92` total registrations across `89` event names) until the sunset gate is met.
