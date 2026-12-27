# Entry.Books — Parallel Ledgers (Multiple Accounting Bases) Implementation Plan

> **Status:** `Proposed`
> **Owner:** entry.books
> **Updated:** `2026-12-21`
> **Roadmap Stage:** [Wave 1 — Financial Spine (`erp.books`)](2026-12-10-entry_erp_unified_roadmap.md); the later valuation-area work (Phase 7) belongs to Wave 3–4 and is only sketched here
> **Linked Issues:** None yet. Create one tracking issue per phase in §6 and add them to the dependency tracker [#240](https://github.com/chrissherlock/entry/issues/240). Hard prerequisites for Phase 7 only: #126 (monetary model), #129 (command/event conformance)
> **Related ADRs:** [ADR-0002](../../docs/adr/0002-accounting-entity-and-ledger-boundaries.md), [ADR-0006](../../docs/adr/0006-control-account-enforcement-and-subledger-tie-out.md), [ADR-0010](../../docs/adr/0010-transactional-outbox-and-event-delivery-lifecycle.md), [ADR-0012](../../docs/adr/0012-per-module-rbac-and-cross-module-sod-conflict-matrix.md). This plan requires a new **ADR-0023 (Parallel Ledgers)** — see Phase 0.

## 1. Executive Summary

A **parallel ledger** is a second complete set of books for the same business, kept on a different accounting basis (for example IFRS/statutory versus tax, or accrual versus cash), and updated from the same business events. Most postings are identical in every ledger. A few differ (depreciation, lease and loan measurement, provisions), and those differences are recorded explicitly in the ledger they apply to.

**Finding.** Entry.Books today has *multiple independent books* but no *parallel accounting*:

- Each ledger is a self-contained book with its own chart of accounts, fiscal year and period lock, plus a persisted `ledgers.currency` snapshot. That currency is inherited from the owning Bookkeeping System's one authoritative functional currency and is immutable; parallel ledgers do not choose different currencies. A journal entry belongs to exactly one ledger, and nothing relates a posting in one ledger to a posting in another.
- ADR-0002 allows "secondary books (e.g., statutory vs. management/tax adjustment book)" but defines no relationship between them and no posting semantics.
- `ledgers.accounting_method` (`accrual` | `cash`) is validated, stored, copied and displayed, but no posting or reporting code reads it. A user who sets a second ledger to `cash` gets a label, not a cash-basis book.

**Recommendation.** Add a **Ledger Group** layer on top of the existing ledger-per-book model: one *leading* ledger plus up to a few *parallel* ledgers. Books mirrors each leading-ledger posting into every parallel ledger **inside the same SQLite transaction**, and a parallel ledger can additionally receive **ledger-specific adjustments**. Do **not** add a `ledger` column to `journal_lines` (the SAP universal-journal approach): `src/` contains about 574 `ledger_id` references, and that approach would change the unit of nearly every query, report and subledger tie-out.

The existing per-ledger reports, period locks, tax settings and control-account tie-out are reused as they stand, which is what makes this tractable.

## 2. Current State (verified in the repository at the time of writing)

| Area | What the code does today | Source |
| :--- | :--- | :--- |
| Ledger model | `ledgers.currency` stores the immutable snapshot of the owning Bookkeeping System functional currency; `fiscal_year_*`, `accounting_method` and `lock_through_date` remain ledger-scoped. `accounts` is `UNIQUE (ledger_id, code)`. `journal_entries.ledger_id` is immutable (trigger `trg_journal_entries_immutable_core`). | `src/models/ledger/db.js`, ADR-0002, #1014 |
| Ledger creation | `POST /api/v1/ledgers` (`systems.create`) creates an independent book with its own accounts and opening balances. | `src/controllers/ledger.js`, `ledger.createLedgerSystem` |
| Posting choke point | `createJournalEntry` validates, applies the period lock and control-account guards, inserts the entry and lines, and verifies balance in one transaction. There are about 30 call sites across Books models, controllers and the satellite apps. | `src/models/ledger/ledger.js:2547` |
| Other journal writers | Nine `INSERT INTO journal_entries` statements bypass `createJournalEntry`: `createLedgerSystem`, `saveOpeningBalances` (two), `createItemizedExpense`, `voidJournalEntry`, `closeFiscalYear`, `recurring.js`, and `change-packages.js`. | `ledger.js`, `recurring.js`, `catalog/change-packages.js` |
| Reversal | `voidJournalEntry` writes a swapped-sides `reversal` entry and links it through `voided_by_entry_id`. | `ledger.js:3135` |
| Period control | `assertDateNotLocked` checks `ledgers.lock_through_date` and `fiscal_periods` for that ledger only. | `ledger.js:522` |
| Per-ledger data | `fiscal_periods`, `tax_settings`, `tax_codes`, `departments`, `budgets`, `recurring_templates`, `bank_reconciliations`, `posting_rules` and `fixed_assets` all carry `ledger_id`. | `db.js` |
| Reports | Controllers already take a `ledgerId`; per-ledger statements need no new work. | `src/controllers/reports.js` |
| Access | `user_ledger_access` and token ledger scopes restrict which ledgers a principal can read or post to. | `db.js`, `src/app.js` (`resolveAuthorizedLedgerId`) |
| Subledgers | Satellite apps post to Books with a `ledgerId` through `POST /api/v1/ledger-events`; control-account tie-out is requested per ledger. | `apps/*`, `src/app.js` |
| Promotion | Release packages call `getPrimaryLedgerId()`, so only the first ledger's configuration is promoted DEV → TEST → PROD. | `src/models/catalog/change-packages.js` |
| Existing intent | `TODO.md` already lists "Dual Book vs. Tax Depreciation" with "parallel Accounting (Book) and Tax depreciation schedules" for deferred-tax timing differences. | `TODO.md` |
| Test coverage | 46 test files create additional ledgers (by `INSERT INTO ledgers`, `createLedgerSystem` or `createLedger`). I sampled only a few, which were about isolation and access, and did not review whether any assert cross-ledger behaviour. | `test/` |

## 3. Design Decisions

**D1. Model — Ledger Group over existing ledgers.** A group has exactly one leading ledger and one or more parallel ledgers, each an existing `ledgers` row. A ledger belongs to at most one group. Ledgers outside any group behave exactly as today.

**D2. Posting scope.** Every journal entry has one scope:

| Scope | Meaning |
| :--- | :--- |
| `STANDALONE` | Ledger is not in a group (all existing data). |
| `LEADING` | Posted to the leading ledger of an active group and mirrored. |
| `MIRROR` | System-generated copy of a `LEADING` entry in a parallel ledger. |
| `LEDGER_SPECIFIC` | Posted only to one parallel ledger (e.g. an IFRS adjustment). |
| `LEDGER_LOCAL_SYSTEM` | Generated by each ledger for itself: opening balances, year-end closing. |

Scope is derived from the target ledger's role in its group, not supplied by the caller. Posting to the leading ledger mirrors. Posting to a parallel ledger is a ledger-specific adjustment, which needs its own permission (D9).

**D3. Mirror synchronously, in the same transaction.** Mirroring runs inside the leading post's `runInTransaction` and is all-or-nothing: if any parallel ledger cannot accept the entry (locked period, unmapped or inactive account), nothing is written anywhere. Asynchronous mirroring through the outbox is rejected because the books would be briefly unequal, which violates the Ledger Integrity Gate in the master roadmap. Database triggers are rejected because mapping, provenance and audit need domain logic.

**D4. Mapping by code, with explicit overrides.** An account in the leading ledger maps to the account with the same `code` in each parallel ledger. A `ledger_account_mappings` table overrides this when charts differ. Tax codes and departments map the same way. Activation fails with a precise list if any active leading account, tax code or department has no target. At post time a missing target raises `PARALLEL_MAPPING_MISSING`. A "sync chart" action creates missing mirror accounts, tax codes and departments on request.

**D5. v1 constraints.** Parallel ledgers within one ledger group must share the owning Bookkeeping System's immutable functional currency and fiscal-year start, validated at activation. This is consistent with ADR-0002: a ledger group contains parallel accounting books for the same Bookkeeping System/legal entity, whose ledgers share one functional currency. Different functional currencies belong to separate Bookkeeping Systems; they are not enabled by putting different currencies into one parallel-ledger group. The dedicated Core currency-change service is permitted only before Catalog acquires the durable first-ledger provisioning reservation. Acquiring that reservation immediately blocks further service and direct-SQL currency changes while Books create/clone/restore proceeds; Core sets the first-ledger-created marker only after the Books write and identity/currency checks are confirmed. Cross-entity consolidation/translation remains a separate capability. Calendar differences within a parallel-ledger group depend on the monetary-model work (#126) and a future explicit design. Cap parallel ledgers per group (proposed: 3) so mirror cost is bounded.

**D5a. Currency authority in Catalog mode.** The Catalog system/tenant Books database is the Bookkeeping System boundary under ADR-0002; Core `book_id` is a governance scope, not a separate legal entity or ledger owner. The canonical system-level Core `books` row is keyed by the Catalog system slug and bound to its immutable ERP GUID. Its `base_currency` is the sole currency authority for every ledger in that Books database. Additional Core book scopes within the same Catalog system must not diverge from that currency. Catalog `systems.currency` is a mirror only. The tenant Books database must hold a local immutable identity/currency snapshot derived from the canonical system-level Core book so ledger insert/update constraints can enforce the same-currency rule within SQLite. Catalog and Books mirrors must match Core and fail closed when absent or inconsistent. Trusted system provisioning establishes the canonical system-level Core book row (keyed by the Catalog system slug) before the primary ledger; all primary, secondary and parallel ledgers inherit from that persisted currency. Additional Core book IDs within the same Catalog system are governance scopes only and must share the canonical system currency. A conflicting caller-supplied currency is rejected. A durable Core currency-operation reservation serializes pre-first-ledger currency changes against first-ledger creation; Core locks the base currency only after the Books write is confirmed, and pending operations block competitors and recover the same ledger identity after a crash. Provisioning spans Core, Catalog and Books SQLite files, so it is coordinated through Catalog's existing path-generation ID and request-fingerprint-bound idempotency lifecycle, not represented as a cross-database ACID transaction. The generation stays unpublished until Core, Books-local identity, primary ledger and Catalog currency values agree; failures use existing ownership-aware rollback, cleanup-pending and manual-repair states. Mismatches fail closed.

**D5b. Cross-database provisioning and recovery.** Catalog, Core and tenant Books are separate SQLite databases, so there is no distributed ACID transaction. The Catalog path-generation ID is the durable outer operation identity and must be bound idempotently to the canonical Core system book (system slug + immutable ERP GUID). Keep the generation unpublished until the Core `books.base_currency`, a Books-local immutable system identity/currency snapshot, the primary ledger currency and Catalog `systems.currency` mirror agree. The local Books snapshot is required for same-database SQLite constraints to enforce ledger currency equality. Persist each cross-store stage and resume against the same generation/request fingerprint. If Core state has been written, do not retire the Catalog generation while orphaning the Core binding; resume or fence to `manual_repair`, and require cleanup evidence for both Core and Catalog resources before retirement. A durable per-system currency-operation reservation serializes first-ledger creation against permitted pre-first-ledger currency changes; pending operations block competing writes, and the first-ledger lock is committed only after the Books ledger write is confirmed. Ambiguous or mismatched state fails closed.

**D6. Provenance and idempotency.** Mirrors carry `ledger_group_id`, `posting_scope` and `mirror_of_entry_id`, with a unique index on `(mirror_of_entry_id, ledger_id)`. The immutability trigger is extended to cover the new columns. Command and event idempotency (`sourceSystem` + `externalReference`, `Idempotency-Key`) stays keyed on the leading entry only, so a replay can never create a second mirror.

**D7. Reversal.** Voiding a leading entry voids every mirror in the same transaction. Voiding a mirror directly is rejected (`MIRROR_ENTRY_VOID_FORBIDDEN`); a `LEDGER_SPECIFIC` entry can be voided in its own ledger. Auto-reversal and recurring entries are generated on the leading ledger and mirror normally; recurring templates are not allowed on parallel ledgers.

**D8. Control accounts (ADR-0006).** A mirror keeps the original channel and owning-module provenance, so `validateControlAccountLines` evaluates it identically in each ledger. Activation verifies that control-account ownership flags match across the group. Ledger-specific adjustments to control accounts are **forbidden** in v1, because owner modules supply those balances. Tie-out runs per ledger and should show zero variance in every ledger of the group.

**D9. Access and separation of duties.** Group configuration is **Admin Duty** (proposed permission `ledger_groups.manage`), is audited, and follows `AGENTS.md` §2. Ledger-specific posting needs a distinct Operational Duty permission (proposed `journal.post_ledger_specific`) plus `user_ledger_access` to that ledger. Mirroring is a system action: the actor needs access to the leading ledger only. Mirror entries are attributed to the same named human, so the audit trail stays attributable. Maker-checker approvals apply to the leading posting, and mirrors follow it. This needs an entry in the ADR-0012 permission matrix.

**D10. Subledger boundary.** Satellites keep posting to the leading ledger only. A `SUBLEDGER_API` or `CROSS_MODULE_SETTLEMENT` post addressed to a parallel ledger is rejected (`PARALLEL_LEDGER_DIRECT_POST_FORBIDDEN`). This preserves the rule that satellites never maintain an authoritative balance or write around Books.

**D11. Activation and cut-over.** A group is activated with a cut-over date. Parallel ledgers are seeded with opening balances equal to the leading ledger's trial balance at that date, and mirroring applies from then on. Activation sets the leading ledger's period lock through the day before cut-over, using the existing lock mechanism, so no backdated entry can desynchronise the group. History before cut-over is not back-filled.

**D12. Periods and close.** Locks stay per ledger. Close is **group-wide by default**. A mirrored post needs the date open in every ledger of the group, otherwise the whole post fails with `423 PERIOD_LOCKED` naming the ledger. Year-end closing entries are `LEDGER_LOCAL_SYSTEM`: each ledger closes itself, and group close verifies the consistency invariant (§7) first.

**D13. Reporting and tax.** All existing reports work per ledger unchanged. New: a ledger comparison report (account balances side by side, with the contributing ledger-specific entries). The group has a `tax_reporting_ledger_id` so GST/BAS is lodged from one ledger. Parallel ledgers default to not tax-reporting to prevent double lodgement.

**D14. API and events.** Additive: books-api 1.2 → 1.3 and ledger-events 1.1 → 1.2. Posting responses gain `mirrors: [{ ledgerId, entryId }]`. The outbox emits **one** event for the leading entry containing its mirrors, not one per mirror, so consumers cannot double-count. `LEDGER_SPECIFIC` entries emit their own event with `postingScope`.

**D15. Promotion and operations.** Release packages carry group and mapping *configuration* (never entries), replacing the `getPrimaryLedgerId()` assumption. Rules in `AGENTS.md` §3 are unchanged: DEV ↔ TEST ↔ PROD, TEST sign-off before PROD.

## 4. Schema (`books.db` v7 → v8, additive)

- `ledger_groups(id, name, leading_ledger_id, status ('draft'|'active'|'suspended'), cutover_date, tax_reporting_ledger_id, created_at, activated_at, activated_by)`
- `ledger_group_members(group_id, ledger_id UNIQUE, role ('leading'|'parallel'), purpose ('IFRS'|'LOCAL_GAAP'|'TAX'|'MANAGEMENT'|'OTHER'))`
- `ledger_account_mappings(group_id, leading_account_id, parallel_ledger_id, parallel_account_id)` plus equivalent mapping rows for tax codes and departments
- `journal_entries`: add `ledger_group_id`, `posting_scope` (default `STANDALONE`), `mirror_of_entry_id`; partial unique index on `(mirror_of_entry_id, ledger_id)` where not null
- Extend `trg_journal_entries_immutable_core` to the new columns
- No change to `journal_lines`; mirrors copy lines with mapped account, tax code and department. Migration is a single forward step and rewrites no rows. Fresh databases are created at v8 directly.

## 5. API Surface (books-api 1.3, additive)

| Endpoint | Purpose | Duty |
| :--- | :--- | :--- |
| `POST/GET /api/v1/ledger-groups`, `GET /ledger-groups/:id` | Define and read groups | Admin |
| `PUT /ledger-groups/:id/members`, `/mappings` | Membership and account/tax/department mappings | Admin |
| `POST /ledger-groups/:id/mappings:sync` | Create missing mirror accounts/codes | Admin |
| `POST /ledger-groups/:id/activate`, `/suspend` | Cut-over seeding; stop mirroring | Admin |
| `GET /ledger-groups/:id/consistency-check` | Invariant check (§7) | Operational |
| `GET /reports/ledger-comparison` | Side-by-side balances and differences | Operational |
| existing journal-entry create | Targeting a parallel `ledgerId` creates a ledger-specific adjustment | Operational, new permission |

Stable error codes: `PARALLEL_MAPPING_MISSING`, `MIRROR_ENTRY_VOID_FORBIDDEN`, `PARALLEL_LEDGER_DIRECT_POST_FORBIDDEN`, `LEDGER_GROUP_NOT_ACTIVE`, plus `PERIOD_LOCKED` with the offending `ledgerId` in its details. The published OpenAPI file currently documents only a subset of Books routes, so this work should add the group endpoints to it and note the gap rather than imply full coverage.

## 6. Phased Delivery

Each phase is one tracking issue, split into small commits with unit tests and then integration tests, per `AGENTS.md` §6. Size is relative (S/M/L), not a time estimate.

### Phase 0 — Decisions and guardrails (S)
- Write **ADR-0023** (extends, does not contradict, ADR-0002) and add it to the ADR index; update the [ownership matrix](../../docs/specs/erp-module-ownership-matrix.md) and the ADR-0012 permission matrix.
- Settle the open questions in §9.
- Add **characterisation tests** for the current multi-ledger behaviour and for every journal write path, before any refactor (triage rule 6 in the [issue triage roadmap](2026-12-20-entry-issue-triage-and-remediation-roadmap.md)).
- **Exit:** ADR accepted; characterisation tests green on `main`.

### Phase 1 — Consolidate the posting primitive (M, no behaviour change)
- Extract one internal journal-insert helper and route the nine write sites through it. Keep `createJournalEntry` as the public validating entry point.
- **Exit:** `npm run test:accounting` and `npm test` unchanged; a test enumerates write paths so a new bypass fails CI.

### Phase 2 — Ledger groups: schema, configuration, mapping (M)
- v8 schema and migration, group/member/mapping services, `mappings:sync`, completeness validation, Admin Duty permission, audit events, minimal Settings UI.
- No mirroring yet; groups can be defined but not activated.
- **Exit:** migration tests (v7 → v8, fresh v8, backup/restore round-trip); API contract tests; RBAC tests.

### Phase 3 — Mirroring engine (L, highest risk)
- Mirror inside `createJournalEntry`, `createItemizedExpense` and `voidJournalEntry`; atomic failure; period-lock and control-account behaviour per D8/D12; direct-post guard (D10); recurring and auto-reversal flow; approvals; command and ledger-event responses with `mirrors`; one outbox event per leading entry.
- **Exit:** invariants I1–I6 in §7 pass, including idempotent replay of commands and ledger events.

### Phase 4 — Activation, cut-over and ledger-specific adjustments (M)
- Activation with opening-balance seeding and lock; ledger-specific adjustment permission and posting; year-end close per ledger and group close; consistency-check endpoint.
- **Exit:** I7–I8 pass; activation on a populated ledger preserves leading balances.

### Phase 5 — Reporting, tax and UI (M)
- Ledger comparison report, `tax_reporting_ledger_id`, ledger-group indicators and switcher in `public/app.js`, copy that explains accounting method versus parallel books, manual and tutorial updates.
- **Exit:** report reconciles to the consistency check; Playwright smoke test for group setup and a mirrored posting; accessibility targets preserved.

### Phase 6 — Promotion, compatibility and release gates (M)
- Group-aware change packages and de-identified clones; catalog representation; compatibility matrix and manifest (`books-api` 1.3, `ledger-events` 1.2, `books.db` v8) with `npm run check:compatibility`; OpenAPI and `docs/api/books-v1.md`.
- **Exit:** DEV → TEST → PROD promotion test with a group; contract tests green.

### Phase 7 — Valuation differences (separate plan, deferred)
- Owner modules (Assets depreciation areas, Lease and Loan measurement, Stock costing) emit ledger-specific events routed to the mapped parallel ledger; deferred-tax timing differences (`TODO.md`); parallel ledgers in a different fiscal calendar. Different functional currencies belong to separate Bookkeeping Systems and future consolidation, not to parallel ledgers within one system.
- Depends on #126, #129, and the Assets and Stock issues in the triage roadmap. Out of scope for this plan.

## 7. Verification and Acceptance

Invariant-first, following [test-methodology.md](../testing/test-methodology.md) and [test-architecture.md](../testing/test-architecture.md) for placement.

| # | Invariant | Where |
| :-: | :--- | :--- |
| I1 | **Atomicity:** if any mirror fails, no entry exists in any ledger of the group. | integration/books |
| I2 | **Consistency:** for every account and period, leading balance minus parallel balance equals the sum of `LEDGER_SPECIFIC` entries; with none, trial balances are identical. | unit + integration |
| I3 | Every `LEADING` entry in an active group has exactly one `MIRROR` per parallel ledger (unique index plus consistency check). | migrations + integration |
| I4 | **Reversal symmetry:** voiding a leading entry voids all mirrors; mirrors cannot be voided directly. | integration |
| I5 | **Idempotency:** replaying a command or ledger event creates no extra entries or mirrors. Extend the existing `ledger-event-idempotency-*` tests. | integration/books |
| I6 | **Control-account tie-out:** zero variance in every ledger of the group. | cross-module |
| I7 | **Access:** a user without access to a parallel ledger cannot read or post to it, yet their leading posts still mirror. | integration/core |
| I8 | **Immutability:** new provenance columns cannot be changed after insert. | unit |
| I9 | **Migration and promotion:** v7 → v8 preserves rows; backup/restore and change-package round trips include groups. | migrations |

Release gates: `npm run test:accounting`, `npm run check:compatibility`, `npm test`, and `npm run test:e2e` for the UI slice. Record actual command output in the completion record when this plan moves to `devdocs/plans/completed/`.

## 8. Documentation Deliverables

Per [devdocs/README.md](../README.md) §3: ADR-0023; [entry-books module spec](../../docs/specs/modules/entry-books.md); [posting rules register](../../docs/specs/accounting-posting-rules-register.md); [commands vs. trusted events boundary](../../docs/specs/commands-vs-trusted-events-boundary.md); [compatibility matrix](../../docs/specs/books-api-and-db-compatibility-matrix.md); [Books API guide](../../docs/api/books-v1.md); `docs/openapi/v1.json`; user manual and tutorials; the roadmap and triage documents where they cite multi-ledger behaviour.

## 9. Open Questions (need an owner decision in Phase 0)

1. **Cut-over versus back-fill.** This plan recommends cut-over seeding (D11). Is a back-filled history ever required?
2. **Currency boundary (accepted):** v1 parallel ledgers in one group share one functional currency. Every ledger in one Bookkeeping System uses that system's base currency, which is locked after the first ledger. Different functional currencies require separate Bookkeeping Systems. Only calendar variation remains a future design question.
3. **Tax ledger.** Which ledger drives BAS by default, the leading or a designated one (D13)?
4. **Group close by default** (D12). Or should parallel ledgers be closeable independently from day one?
5. **Cap on parallel ledgers** per group (proposed 3).
6. **Naming.** The UI already calls a ledger a "bookkeeping system", and the catalog also calls each database a "system". "Ledger group" and "parallel books" must not collide with either.
7. **Bank reconciliation flags** (`is_reconciled`, `reconciliation_id`) on mirrored lines: copy, ignore, or derive from the leading ledger?

## 10. Risks and Unverified Areas

- **Write-path breadth.** Nine journal inserts and about 30 `createJournalEntry` callers mean Phase 1 must land and be proven first, or a bypass will silently desynchronise ledgers.
- **Tax provenance.** Journal lines carry `tax_code_version_id` (effective-dated tax history). Mapping versions across ledgers needs care and is the likeliest source of subtle defects.
- **Misleading metadata.** Until Phase 5, `accounting_method = 'cash'` does nothing. UI copy should say so.
- **Single-ledger assumptions.** `getPrimaryLedgerId()` and `resolveLedger(undefined)` (which selects the first ledger) assume one ledger per database. Phase 0 should grep for further assumptions.
- **Not verified for this plan:** how catalog mode represents secondary ledgers (the catalog also stores `accounting_method` per system); whether project and location dimensions are ledger-scoped; whether any existing test asserts cross-ledger behaviour; real-world performance of mirroring at volume.

## 11. Out of Scope

Cross-entity consolidation and intercompany (Wave 5), document splitting, special-purpose ledgers, a `ledger` column on journal lines, and any change to satellite posting contracts beyond the rejection rule in D10.
