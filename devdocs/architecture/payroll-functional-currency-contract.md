# Payroll Functional-Currency Contract

- **Status:** Accepted architecture — Books/Core implementation conformance tracked by [#1014](https://github.com/chrissherlock/entry/issues/1014)
- **Owner:** Books/Core owns ledger currency provisioning and lifecycle; Payroll owns enforcement and provenance within Payroll.
- **Tracking:** [#622 — Enforce Payroll currency against Books ledger functional currency](https://github.com/chrissherlock/entry/issues/622), under [#617 — Define authoritative Payroll ledger, entity and currency identity](https://github.com/chrissherlock/entry/issues/617)
- **Related architecture:** [ADR-0002 — Accounting Entity, Ledger & Multi-Entity Boundaries](../../docs/adr/0002-accounting-entity-and-ledger-boundaries.md)

> This is the accepted cross-module architecture. Books/Core is required to implement and demonstrate the Books-side invariants; #1014 tracks that conformance work. Acceptance of the architecture does not itself authorise production-data inspection, backfills, relabelling or destructive production operations.

## 1. Purpose

Define one authoritative functional currency for Payroll calculations and postings, prevent caller-selected or stale currency from diverging from the Books ledger, and preserve historical currency provenance without inference.

## 2. Accepted Books functional-currency contract

1. Each Bookkeeping System represents one legal/accounting entity and has one authoritative `books.base_currency`.
2. Every ledger created within that Bookkeeping System snapshots that base currency into its persisted `ledgers.currency` field at creation.
3. `ledgers.currency` is the ledger's functional currency and is immutable after ledger creation. All ledgers within the same Bookkeeping System share that functional currency; parallel ledgers provide alternative accounting bases, not a second functional currency.
4. A legal entity or separately governed accounting environment with a different functional currency is represented by a separate Bookkeeping System with its own base currency and ledgers. A company-wide group may therefore contain multiple Bookkeeping Systems with different functional currencies.
5. `books.base_currency` may be changed before the first ledger exists. Once any ledger exists, ordinary changes to the system base currency are rejected. This freeze prevents later ledger creation from introducing a second functional currency into the same Bookkeeping System. A different functional currency requires a separately governed Bookkeeping System, not an in-place ledger currency edit.
6. Books/Core must enforce the invariant at authoritative creation and update boundaries, including administrative and supported direct-write paths. Payroll must not repair or override Books ledger currency.

**Authority and identity mapping:** The Catalog system/tenant Books database is the Bookkeeping System and legal/accounting-entity boundary under ADR-0002; a Core `book_id` is a governance scope, not a legal entity or ledger owner. The canonical system-level Core `books` row is keyed by the Catalog system `slug` and bound to that system's immutable ERP GUID. Its `base_currency` is the authoritative currency for the whole Bookkeeping System. Any additional Core `book_id` rows within the same Catalog system are narrower governance scopes and must not establish a different functional currency. Catalog `systems.currency` is a provisioning/display mirror, not an independent currency authority. The tenant Books database must carry a locally enforced identity snapshot of the Catalog system identity and canonical Core base currency so its SQLite constraints can validate every ledger write without reaching across database files. That local snapshot and Catalog metadata must match the canonical system-level Core book; missing or mismatched identity fails closed rather than falling back to AUD or caller input.

**Resolver output:** The authoritative Books resolver returns the persisted `ledgers.currency` only after matching it to the Books-local functional-currency anchor. It must not fall back to `DEFAULT_CURRENCY`, Catalog defaults or mutable system settings. Missing/unbound authority, invalid persisted currency or ledger/anchor mismatch fails closed; Payroll must consume the verified persisted value rather than infer currency itself.

**Provisioning and currency-change boundary:** A trusted Catalog system-creation request supplies the initial currency for a new entity. Before first-ledger provisioning is reserved, the dedicated Core `updateSystemCurrency` service may change the canonical currency only while the Core binding remains `PROVISIONING` and `first_ledger_created = 0`; it updates the binding and canonical Core `books.base_currency` in one transaction. Catalog then inserts a durable `FIRST_LEDGER_PROVISIONING` reservation in `core_system_currency_operations` before creating, copying or restoring the tenant Books database. The reservation binds the Catalog system slug, immutable ERP GUID, path-generation ID and currency, and blocks competing service and direct-SQL currency changes. Core marks the first-ledger boundary only after the Books ledger write and currency/identity checks succeed; activation requires the matching reservation. The reservation is retained as evidence. A crash or failure after reservation cannot reopen the currency-change window; the existing generation is resumed or fenced for manual repair. Additional Core book IDs within the same Catalog system are governance scopes only and must share the canonical currency. A later ledger may omit currency or repeat the exact authoritative value, but a conflicting value is rejected. Existing Core book rows are never silently overwritten to match Catalog or Books metadata; a mismatch requires a separately governed disposition.

**Provisioning recovery:** Cross-database provisioning is not one ACID transaction. Extend Catalog's existing path-generation operation rather than introducing a parallel saga. Bind canonical Core book initialization to the reserved generation ID, ERP GUID and the existing idempotency-key/request-fingerprint contract. Keep the generation unpublished while Core, the local Books identity snapshot, the primary ledger and Catalog metadata are created and cross-checked. Only then activate the generation. On failure, use the existing ownership-aware rollback, cleanup-pending and manual-repair states; retries must resume the exact request or safely release only generation-owned resources. A pre-existing Core/Catalog/Books mismatch fails closed and is never repaired by overwriting a currency.

**Cross-database provisioning and recovery:** Catalog, Core and each tenant Books database are separate SQLite stores; no distributed ACID transaction is claimed. Catalog's path-generation reservation is the durable outer lifecycle. The canonical Core system-book binding is established against the reserved Catalog system slug, immutable ERP GUID and path-generation ID before the tenant Books database is created. The Books database receives a local immutable identity/currency snapshot; its primary ledger is seeded from that snapshot; Catalog's `systems.currency` mirror is accepted only after Core, Books and the primary ledger agree. The generation is not published until these checks and activation complete.

The Books-local snapshot is required because SQLite triggers in one database cannot query `core.db` or `catalog.db`. Ledger insert and currency-update constraints compare writes to this local snapshot. A missing, unbound or mismatched snapshot fails closed. Additional Core book scopes within one Catalog system must resolve and match the canonical system-level Core currency.

The Catalog generation and Core binding provide durable identity for retry. A failure before Core commits permits ownership-aware rollback and leaves no orphan Core binding. A failure after Core commits must not pretend that a cross-store rollback succeeded: retain the owned targets, fence the Core binding and Catalog generation/claims for `manual_repair`, and prevent publication or a conflicting retry. Recovery must resume the same generation or require governed repair; it must not create a new currency or silently reconcile an existing mismatch.

A permitted pre-first-ledger currency change must use the Core service while the binding is `PROVISIONING` and before the durable first-ledger reservation exists. The service updates the canonical Core book and currency binding together. Catalog acquires the reservation before any tenant Books database creation/copy/restore; after that reservation, raw SQL and ordinary service/API updates cannot change the currency even though `first_ledger_created` is not set until the Books ledger is confirmed. Core activation then commits the first-ledger marker against the same reservation. This ordering closes the cross-database race window.

The Books contract is deliberately distinct from transaction currency and presentation currency:
- A ledger may record foreign-currency transactions. Those transactions are measured in the ledger's immutable functional currency using the applicable FX accounting rules and retained transaction-currency provenance.
- Consolidated or group reports may translate separate entity ledgers into a presentation currency. Translation does not change any source ledger's functional currency.
- No implicit FX conversion, netting, rounding substitution or relabelling is permitted by this contract.

The current product supports no in-place functional-currency correction, including privileged, administrative, migration or restore paths. If an entity's currency is discovered to be wrong after its first-ledger boundary, the current disposition is a separately governed Bookkeeping System with an auditable opening/transition treatment; existing ledgers are never relabelled. Any future correction facility requires a separate approved design with explicit impact analysis, authorization and audit evidence.

## 3. Payroll enforcement contract

1. Payroll resolves the active Books ledger through the server-authoritative ledger context.
2. The resolved ledger's `ledgers.currency` is authoritative. A request parameter, client default, Payroll-local default or stale cached value is not authority.
3. A Payroll calculation batch may be created only when its currency exactly equals the resolved ledger currency.
4. Posting, retry and idempotent replay must revalidate the batch's currency against the authoritative ledger contract. A stale or mismatched batch is rejected; it is not silently relabelled.
5. Payroll persists the exact currency used as immutable provenance on the calculation batch and Payroll run. Posting intent, acknowledgements, retries, reversals and settlement evidence must retain or reference the same currency.
6. Currency mismatch, missing authoritative currency, unsupported currency or unresolved ledger context fails closed.
7. No implicit FX conversion, netting, rounding-based currency substitution or currency relabelling is permitted by this contract. Any FX workflow requires a separate explicit accounting contract.

### Calculation-time authority and immutable snapshot (AC-02.1)

- **Authority on every request:** Payroll obtains the active ledger by calling the injected Books ledger resolver (`ledger.resolveLedger(ledgerId)`). The returned, validated `ledger.currency` is the sole currency authority. Payroll must not use a request default, `DEFAULT_CURRENCY`, a cached value, a Catalog mirror or a caller-selected currency as a fallback.
- **Calculation snapshot:** Resolve the ledger before accepting a calculation. If the request omits `currency` (or supplies `null`), use the resolved ledger currency. If it supplies a value, trim and normalize the ISO code to uppercase, validate that it is a supported three-letter currency, and require equality with the resolved ledger currency; an empty string, malformed code or mismatch is rejected. Persist both the already-resolved `ledger_id` and the authoritative currency on the immutable calculation batch. Include currency in the idempotency payload fingerprint so a retry cannot change the currency of an existing batch.
- **Posting and retry:** Resolve the requested active ledger again for every posting attempt, including recovery and idempotent replay. The batch must belong to that same ledger, contain a supported currency, and exactly match the newly resolved ledger currency. Reject a missing/invalid authority, a missing/invalid batch currency or any mismatch before creating/replaying a posting operation or sending a Books command. Never rewrite the batch to make it match.
- **Run provenance:** Insert the batch's verified currency into `payroll_runs.currency` in the same Payroll transaction that creates the run and its immutable calculation links. Both the calculation-batch posting path and the supported direct Payroll run path snapshot the server-resolved Books currency. New run currency is non-null and uppercase and sets `currency_verified = 1`. Existing historical rows remain `NULL` with `currency_verified = 0`; `NULL` means `UNKNOWN`, not AUD. A database trigger prevents changing either field after insertion, including attempting to promote a legacy `NULL` or set its verification marker.
- **Effective-time rule:** No currency-effective-time version or fingerprint is required for this boundary. Books/Core locks the Bookkeeping System base currency at the durable first-ledger provisioning reservation and makes each ledger's persisted functional currency immutable for its lifetime. A valid Payroll batch is ledger-bound; therefore the authoritative currency is the ledger currency resolved at calculation and must remain identical whenever posting/retry resolves that same ledger. If Books ever permits an in-place ledger currency change, that is an invariant breach requiring a new approved architecture and migration plan, not a Payroll effective-date fallback.
- **Failure semantics:** Missing ledger context/currency fails closed. A caller-supplied currency that differs from the resolver result is rejected before calculation. A stale/mismatched batch is rejected at posting/retry without changing the original batch, posting intent, run or outbox. No FX conversion, relabelling or substitution is attempted.

## 4. Historical and legacy records

- Existing records with missing, defaulted or independently unverified currency remain unverified and are classified as `UNKNOWN` for decision-making. In particular, legacy `payroll_calculation_batches.currency = 'AUD'` values that predate the verified-currency marker retain `currency_verified = 0` and remain `UNKNOWN`; the old schema default is not evidence. Existing `payroll_runs.currency` values remain `NULL` after the additive migration.
- Do not infer historical currency from today's `books.base_currency`, today's ledger currency, a schema migration default, tenant/system defaults or caller input.
- Do not automatically backfill, relabel, rewrite or promote historical records. Legacy calculation batches with `currency_verified = 0` cannot be posted or replayed under a new currency contract; they require a new calculation with a new idempotency key and independently supplied current inputs, not automatic promotion of the old batch.
- Any future remediation requires independent source evidence, a separately approved plan and an auditable record of the decision.

## 5. Ownership and boundaries

| Concern | Owner | Required responsibility |
|---|---|---|
| Bookkeeping System base currency and ledger creation | Books/Core | Snapshot the system's authoritative `books.base_currency` into every new ledger's `ledgers.currency`; all ledgers in that system share the same functional currency |
| Ledger currency lifecycle | Books/Core | Enforce immutability and govern exceptional corrections |
| Ledger currency resolution | Books/Core | Expose the authoritative currency with the resolved ledger |
| Calculation and posting validation | Payroll | Enforce exact equality at calculation and posting/retry |
| Payroll currency provenance | Payroll | Persist the exact currency used without rewriting history |
| Settlement and reversal currency checks | Payroll with settlement owner | Reuse `assertPayrollSettlementCurrencyMatch(...)` to preserve exact originating currency and reject mismatches; #619 owns actual settlement lifecycle and payment evidence |

## 6. Required failure cases

| Scenario | Required result |
|---|---|
| Caller omits currency | Resolve from the authoritative Books ledger; do not use a Payroll default |
| Caller supplies matching currency | Accept, subject to all other validations |
| Caller supplies a different currency | Reject before calculation/posting |
| Ledger currency cannot be resolved | Reject |
| Calculation batch currency differs at posting/retry | Reject; preserve the original batch unchanged |
| Ledger currency appears to have changed after batch creation | Treat as an invariant violation/stale batch; reject and escalate to Books/Core |
| Legacy record has no independently verified currency | Classify as `UNKNOWN`; do not infer or backfill |
| Settlement, acknowledgement or reversal currency differs | Reject the cross-currency operation |
| Reconciliation contains legacy unknown or mismatched run currency | Exclude those rows from the same-currency gross measure and return `REVIEW_REQUIRED` with separate counts; never infer or backfill |

## 7. Implementation conformance and verification gates

The architecture is accepted. Books/Core must demonstrate:

1. The actual `books.base_currency` to `ledgers.currency` provisioning path for every ledger-creation route.
2. That every ledger in one Bookkeeping System inherits the same functional currency and that persisted ledger currency is immutable after creation, including administrative and supported direct-write paths.
3. That the system base currency can change before its first ledger but is locked after the first ledger, including administrative and supported direct-write paths.
4. That separate Bookkeeping Systems can retain different functional currencies without cross-system currency leakage.
5. Source, test and documentation evidence recorded in [#1014](https://github.com/chrissherlock/entry/issues/1014) and linked to [#617](https://github.com/chrissherlock/entry/issues/617)/[#622](https://github.com/chrissherlock/entry/issues/622).

Books/Core implementation conformance is complete and accepted in #1014 (11/11 VERIFIED; PR #1015 merged), with canonical architecture documentation in merged PR #1013. Payroll implementation is owned by #622 and must demonstrate:

1. Calculation rejects missing/unverified Books currency, uses the resolver currency when omitted, rejects a supplied mismatch, and records a verified currency snapshot in the immutable batch.
2. Posting, retry and idempotent replay re-resolve the same ledger, require exact equality with the immutable batch currency, and include currency in the posting intent.
3. Every new run path persists the verified currency in `payroll_runs.currency`; the field cannot be changed after insertion.
4. Historical batches with `currency_verified = 0` and historical runs with `currency IS NULL` remain `UNKNOWN` and are not auto-promoted.
5. Acknowledgement and downstream settlement/reversal boundaries reuse `assertPayrollSettlementCurrencyMatch(...)`. The current Payroll-to-Leasing acknowledgement remains operational notification only; #619 owns actual settlement evidence and balance-reducing lifecycle semantics.
6. Reconciliation is scoped to the active ledger and includes only exact matching-currency runs in its operational gross measure; unknown/mismatched rows force `REVIEW_REQUIRED` and are reported separately.

Legacy source-to-satellite migration copies currency only when the source schema contains the currency and verification columns; old schemas omit those columns and the destination defaults to `NULL`/`0`, preserving `UNKNOWN` without inference. Payroll-side schema/API work remains subject to #622's acceptance criteria. No production-data inspection, backfill, relabelling or destructive production operation is authorised.

## 8. Related source and decisions

- [ADR-0002](../../docs/adr/0002-accounting-entity-and-ledger-boundaries.md) defines one legal/accounting entity per Bookkeeping System; this contract makes the inherited, immutable ledger-currency rule explicit and distinguishes separate-entity consolidation.
- [#617](https://github.com/chrissherlock/entry/issues/617) tracks the cross-module identity contract and required implementation evidence.
- [#622](https://github.com/chrissherlock/entry/issues/622) tracks Payroll currency equality, immutable provenance, legacy handling and verification.
