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

**Provisioning order:** A trusted Catalog system-creation request supplies the initial currency for a new entity. The canonical system-level Core book row (keyed by the Catalog system slug) is established from that trusted provisioning value before the first ledger is created; the primary ledger and any later ledgers derive their currency from that persisted system-level Core value. Additional Core book IDs within the same Catalog system are governance scopes only and must share that currency. A request to create a later ledger may omit currency or repeat the exact authoritative value, but a conflicting value is rejected. A durable Core currency-operation reservation serializes pre-first-ledger currency changes against first-ledger creation. The operation records a stable ID, intended currency, operation kind and eventual Books ledger identity; a pending operation blocks competing currency and ledger operations. Core marks the first-ledger boundary only after the Books ledger write is confirmed. A crash between stores leaves the operation pending and recoverable; retry inspects the same operation/ledger identity and completes the Core lock or safely retries the Books write. After confirmation, ordinary base-currency changes are rejected. Existing Core book rows are never silently overwritten to match Catalog or Books metadata; a mismatch requires a separately governed disposition.

**Provisioning recovery:** Cross-database provisioning is not one ACID transaction. Extend Catalog's existing path-generation operation rather than introducing a parallel saga. Bind canonical Core book initialization to the reserved generation ID, ERP GUID and the existing idempotency-key/request-fingerprint contract. Keep the generation unpublished while Core, the local Books identity snapshot, the primary ledger and Catalog metadata are created and cross-checked. Only then activate the generation. On failure, use the existing ownership-aware rollback, cleanup-pending and manual-repair states; retries must resume the exact request or safely release only generation-owned resources. A pre-existing Core/Catalog/Books mismatch fails closed and is never repaired by overwriting a currency.

**Cross-database provisioning and recovery:** Catalog, Core and each tenant Books database are separate SQLite stores; the currency contract must not claim a distributed ACID transaction. Catalog's path-generation reservation is the durable outer lifecycle, but its current `createSystem()` path does not provision or reconcile the Core system book. The implementation must add an explicit, idempotent Core-book binding to the reserved generation (binding the immutable generation ID, ERP GUID and system slug), create the canonical Core row before the primary ledger, and keep the generation unpublished while the Core row, the Books database's local immutable system-identity/currency snapshot, the primary ledger and Catalog `systems.currency` are established and cross-checked. Catalog `systems.currency` is copied from the persisted Books ledger only after it agrees with Core; it never overrides Core.

The Books database's local identity/currency snapshot is required because SQLite triggers in one database cannot query `core.db` or `catalog.db`. Ledger insert/update constraints must compare every ledger currency to that local snapshot. Core book creation for any additional `book_id` in the same tenant must resolve the canonical system row and reject a different currency.

The generation's idempotency key and request fingerprint must bind retries to the same operation. Persist each cross-store stage so a restart can resume the same generation without creating a second system or choosing a new currency. If a Core binding has been committed, an ordinary create-failure cleanup must not retire the Catalog generation while leaving an orphaned Core row: preserve the generation for deterministic resume or fence it into `manual_repair`. Cleanup/retirement is permitted only after ownership-aware evidence covers both Catalog paths and the Core binding. The current Catalog cleanup path covers filesystem claims; extending its recovery contract to Core state is implementation work, not a capability already provided.

For first-ledger provisioning and any permitted pre-first-ledger currency change, serialize through a durable per-system currency operation in Core. A pending ledger-creation or currency-change operation blocks competing operations. The ledger write snapshots the operation's currency into the Books database; completion is recorded in Core only after the Books write is confirmed. A restart reconciles the operation by its stable ID and persisted ledger identity. Once a ledger is confirmed, Core marks the first-ledger boundary and rejects all ordinary base-currency changes. No missing authority, mismatched mirror or ambiguous pending operation may fall back to AUD or be silently reconciled.

The Books contract is deliberately distinct from transaction currency and presentation currency:
- A ledger may record foreign-currency transactions. Those transactions are measured in the ledger's immutable functional currency using the applicable FX accounting rules and retained transaction-currency provenance.
- Consolidated or group reports may translate separate entity ledgers into a presentation currency. Translation does not change any source ledger's functional currency.
- No implicit FX conversion, netting, rounding substitution or relabelling is permitted by this contract.

Any exceptional correction is a separately governed accounting change requiring explicit impact analysis, approval and audit evidence; it is not an ordinary currency update.

## 3. Payroll enforcement contract

1. Payroll resolves the active Books ledger through the server-authoritative ledger context.
2. The resolved ledger's `ledgers.currency` is authoritative. A request parameter, client default, Payroll-local default or stale cached value is not authority.
3. A Payroll calculation batch may be created only when its currency exactly equals the resolved ledger currency.
4. Posting, retry and idempotent replay must revalidate the batch's currency against the authoritative ledger contract. A stale or mismatched batch is rejected; it is not silently relabelled.
5. Payroll persists the exact currency used as immutable provenance on the calculation batch and Payroll run. Posting intent, acknowledgements, retries, reversals and settlement evidence must retain or reference the same currency.
6. Currency mismatch, missing authoritative currency, unsupported currency or unresolved ledger context fails closed.
7. No implicit FX conversion, netting, rounding-based currency substitution or currency relabelling is permitted by this contract. Any FX workflow requires a separate explicit accounting contract.

## 4. Historical and legacy records

- Existing records with missing, defaulted or independently unverified currency remain unverified and are classified as `UNKNOWN` for decision-making.
- Do not infer historical currency from today's `books.base_currency`, today's ledger currency, a schema migration default, tenant/system defaults or caller input.
- Do not automatically backfill, relabel, rewrite or promote historical records.
- Any future remediation requires independent source evidence, a separately approved plan and an auditable record of the decision.

## 5. Ownership and boundaries

| Concern | Owner | Required responsibility |
|---|---|---|
| Bookkeeping System base currency and ledger creation | Books/Core | Snapshot the system's authoritative `books.base_currency` into every new ledger's `ledgers.currency`; all ledgers in that system share the same functional currency |
| Ledger currency lifecycle | Books/Core | Enforce immutability and govern exceptional corrections |
| Ledger currency resolution | Books/Core | Expose the authoritative currency with the resolved ledger |
| Calculation and posting validation | Payroll | Enforce exact equality at calculation and posting/retry |
| Payroll currency provenance | Payroll | Persist the exact currency used without rewriting history |
| Settlement and reversal currency checks | Payroll with settlement owner | Preserve exact originating currency and reject mismatches |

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

## 7. Implementation conformance and verification gates

The architecture is accepted. Books/Core must demonstrate:

1. The actual `books.base_currency` to `ledgers.currency` provisioning path for every ledger-creation route.
2. That every ledger in one Bookkeeping System inherits the same functional currency and that persisted ledger currency is immutable after creation, including administrative and supported direct-write paths.
3. That the system base currency can change before its first ledger but is locked after the first ledger, including administrative and supported direct-write paths.
4. That separate Bookkeeping Systems can retain different functional currencies without cross-system currency leakage.
5. Source, test and documentation evidence recorded in [#1014](https://github.com/chrissherlock/entry/issues/1014) and linked to [#617](https://github.com/chrissherlock/entry/issues/617)/[#622](https://github.com/chrissherlock/entry/issues/622).

Payroll implementation remains blocked until Books/Core supplies the required invariant and evidence. Payroll-side schema/API work and any migration remain subject to their own acceptance criteria and explicit scope. This contract does not authorise production-data changes.

## 8. Related source and decisions

- [ADR-0002](../../docs/adr/0002-accounting-entity-and-ledger-boundaries.md) defines one legal/accounting entity per Bookkeeping System; this contract makes the inherited, immutable ledger-currency rule explicit and distinguishes separate-entity consolidation.
- [#617](https://github.com/chrissherlock/entry/issues/617) tracks the cross-module identity contract and required implementation evidence.
- [#622](https://github.com/chrissherlock/entry/issues/622) tracks Payroll currency equality, immutable provenance, legacy handling and verification.
