# ADR-0043: Canonical Cross-Module Ledger-Event Naming Standard and Bounded Dual-Acceptance Migration

- **Status:** Accepted & Implemented
- **Date:** 2027-01-03
- **Extends:** [ADR-0010](0010-transactional-outbox-and-event-delivery-lifecycle.md), [ADR-0037](0037-independent-business-event-and-security-envelope-versioning.md), [ADR-0038](0038-books-ledger-event-schema-registration-and-custom-event-policy.md)
- **Tracks:** Issue `#1208` (Parent `#1041`)

## Context

`SUPPORTED_LEDGER_EVENT_TYPES` (`src/models/shared/books-ledger-event-types.js`) evolved across multiple waves and mixed two incompatible naming conventions:

- **`UPPER_SNAKE_CASE` with module prefix** across Receivables (`AR_*`), Payables (`PAYABLES_*`), Treasury (`TREASURY_*`), Loans (`LOAN_*`), Stock (`STOCK_*`), Assets (`ASSET_*`), Projects (`PROJECT_*`), and enterprise Leasing (`LEASE_*`).
- **`dot.lowercase`** across 16 legacy event types in Leasing (`lease.*`, 9 events), Investments (`investment.*`, 4 events), and generic Books operational events (`operational.*`, 3 events).

Leasing duplicated semantic concepts across both styles. Examples include `lease.commenced` alongside `LEASE_COMMENCED` and `lease.modified` alongside `LEASE_MODIFIED_OR_REMEASURED`. Dual conventions complicated Posting Rule configuration, event queue inspection, audit filtering, and developer onboarding.

[ADR-0038](0038-books-ledger-event-schema-registration-and-custom-event-policy.md) prohibits silent case-folding or dynamic aliasing at the Books schema validation boundary. Existing databases may contain immutable inbox rows, in-flight queued rows, or tenant Posting Rules that reference legacy names.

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

*(Note: The internal Leasing-to-Assets RoU sync contract uses `lease.activated`, `lease.modified`, and `lease.terminated`. These names are not Books `POST /api/v1/ledger-events` events. This ADR excludes that intra-asset-sync contract.)*

### 3. Bounded Dual-Acceptance Rules (ADR-0038 Preserved)

1. **Exact Immutable Schema Registrations:** Canonical and deprecated event names each keep an immutable v1 registration in `BOOKS_LEDGER_EVENT_SCHEMA_REGISTRY`. Books NEVER performs silent case-folding or dynamic schema fallback.
2. **Producer Canonicalisation:** Active Leasing and Investments producers emit canonical names on new queued rows. Leasing HTTP endpoints accept deprecated `lease.*` inputs during the transition window. They canonicalise these inputs before enqueuing.
3. **Books Dual-Acceptance and Posting Rule Compatibility:**
   - `src/models/accounting/ledger-events.js` maps each deprecated alias to the same journal-line builder as its canonical replacement. Canonical and legacy replays therefore produce identical balanced journals.
   - `src/models/accounting/posting-rules.js::resolvePostingRule()` checks the requested event name first. If no rule matches, it checks the paired name. Existing tenant Posting Rules keep matching without database migration.
   - `src/models/accounting/posting-rule-presets.js` seeds canonical `UPPER_SNAKE_CASE` event names for new ledgers.
4. **Immutable Historical Rows:** Existing historical inbox and queue rows are NEVER rewritten in place.
5. **Registry Deprecation Metadata:** `src/models/shared/interaction-contract-registry.js` marks all 16 `dot.lowercase` aliases with `lifecycle.status = 'deprecated'`, explicit `replacedByEventType`, `replacedByContractId`, and `sunsetCriteria`.

### 4. Sunset & Retirement Gate

A deprecated `dot.lowercase` alias may become `RETIRED` and leave `SUPPORTED_LEDGER_EVENT_TYPES` only when all conditions hold:

1. Zero active first-party producers emit the legacy name.
2. Production queue tables have zero pending, failed, or dead-letter rows with the legacy name across one full release cycle.
3. Tenant Posting Rules referencing the legacy name have been migrated or explicitly drained.
4. A dedicated retirement PR updates the schema registry, interaction registry, and conformance specs with green CI.

## Consequences

- **Positive:** One consistent `UPPER_SNAKE_CASE` vocabulary covers new ledger events, presets, and future integrations. In-flight queued rows and tenant Posting Rules keep working without downtime.
- **Trade-off:** During dual acceptance, `BOOKS_LEDGER_EVENT_SCHEMA_REGISTRY` holds canonical and deprecated alias v1 registrations. That totals `92` registrations across `89` event names until the sunset gate passes.
