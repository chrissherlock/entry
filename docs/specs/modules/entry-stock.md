# Module Specification: `Entry.Stock` (`entry.stock`)

| Metadata | Details |
| :--- | :--- |
| **Document Level** | Level 4 — Canonical Module Specification |
| **Spec Standard** | [Module Specification Standard](../module-specification-standard.md) |
| **Canonical Module Key** | `entry.stock` (`stock`) |
| **Codebase Path** | `apps/stock/` |
| **Canonical UI / API Mount** | `/stock` (v2 workbench `/v2/#stock`) and `/stock/api/v1/*` |
| **Governing ADRs** | [ADR-0006](../../adr/0006-control-account-enforcement-and-subledger-tie-out.md), [ADR-0008](../../adr/0008-cross-module-domain-ownership-matrix.md), [ADR-0010](../../adr/0010-transactional-outbox-and-event-delivery-lifecycle.md), [ADR-0012](../../adr/0012-per-module-rbac-and-cross-module-sod-conflict-matrix.md), [ADR-0029](../../adr/0029-stock-perpetual-inventory-posting-through-books-api.md), [ADR-0034](../../adr/0034-server-side-workbench-projection-and-access-tier-contract.md), [ADR-0035](../../adr/0035-subrole-first-permission-architecture.md) |
| **Last Source Audit** | 2027-01-01 |

---

## 1. Domain Primer, Module Overview, Scope & Where It Fits

### 1.1 Plain-English Domain Primer (Zero Prior Knowledge Assumed)

**Inventory (Stock)** represents physical goods a business buys to resell (or raw materials/consumables it uses in operations). Until a product is actually sold to a customer, its cost sits on the balance sheet as an **Inventory Asset** (not an immediate expense). The moment the item leaves the warehouse for a customer sale, its cost moves from the Inventory Asset account to **Cost of Goods Sold (COGS)** — an expense on the Profit & Loss statement. This real-time tracking is called **Perpetual Inventory**.

Because the same product may be purchased at different prices over time (for example, 10 units bought at \$50 in January and 10 more bought at \$60 in February), accounting needs a deterministic **Costing Method** to decide how much COGS to record when 5 units are sold:
- **FIFO (First-In, First-Out):** Assumes the oldest units (\$50 each) are sold first.
- **Weighted-Average Cost:** Blends the total cost of all units on hand divided by total quantity (here, \$55 each).

`Entry.Stock` also manages **Consumables & Expiry-Tracked Batches** (such as medical supplies, chemicals, or spare parts) using **FEFO (First-Expired, First-Out)** so batches closest to expiry are drawn down first and low-stock / expiry alerts fire before operational disruption.

**Key Terms Glossary**
- **SKU (Stock Keeping Unit):** A unique identifier for each distinct inventory item.
- **Landed Cost:** Additional direct costs required to bring inventory to the warehouse (such as freight, customs duty, and transit insurance) capitalised into the unit cost of stock.
- **Unit of Measure (UoM) Conversion:** Buying in one unit (e.g. a box of 12) and tracking/selling in a base unit (e.g. each).
- **Shrinkage / Stocktake Variance:** The difference between the quantity recorded in the system and the physical count on warehouse shelves (due to damage, theft, or miscounting).
- **Value-Neutral Warehouse Transfer:** Moving stock from Warehouse A to Warehouse B changes location quantities without changing total inventory value or creating a P&L gain/loss.

### 1.2 Where `Entry.Stock` Fits in Entry.ERP

`Entry.Stock` is the **authoritative perpetual inventory, warehouse, and consumables subledger**. It supplies goods-receipt confirmation for 3-way matching in `Entry.Payables` and receives stock consumption allocations from `Entry.Projects`. Its Books integration uses two distinct outbox contracts: core perpetual-inventory purchase/sale/count operations write a ledger-scoped `stock_inventory_outbox` intent in the same Stock transaction as the movement and quantity/value projection, then deliver signed `STOCK_INVENTORY_PURCHASED`, `STOCK_INVENTORY_SOLD`, or `STOCK_INVENTORY_COUNT_ADJUSTED` events through the published Books `POST /api/v1/ledger-events` endpoint; consumables continue to use the separate `stock_outbox` and `STOCK_CONSUMABLE_*` events. Books owns account validation, control-account checks and journal creation. The core API-boundary/recovery implementation is merged under [#1110](https://github.com/chrissherlock/entry/issues/1110) and accepted ADR-0029; it is not a cross-database ACID transaction, and pending/dead-lettered deliveries remain explicit exceptions until Books acknowledgement is durably stored. See the [source-verified Cross-Module Accounting Posting Rules Register](../accounting-posting-rules-register.md) and #1109.

```mermaid
flowchart LR
    PAYABLES["Entry.Payables<br/>(Supplier POs &<br/>3-Way Match)"]
    STOCK["Entry.Stock<br/>(SKUs, Warehouses, FIFO/WAC,<br/>Consumables FEFO &<br/>Reorder Alerts)"]
    BOOKS["Entry.Books<br/>(1300 Inventory Control &<br/>5000 COGS Journals)"]
    PROJECTS["Entry.Projects<br/>(Job Material<br/>Consumption)"]
    RECV["Entry.Receivables<br/>(Sales Dispatch<br/>Trigger)"]

    PAYABLES -.->|"Goods Received Note<br/>& Landed Costs"| STOCK
    RECV -.->|"Sales Order /<br/>Dispatch Qty"| STOCK
    STOCK -->|"Signed API events<br/>(perpetual inventory outbox)"| BOOKS
    STOCK -->|"Consumables outbox<br/>(STOCK_CONSUMABLE_*)"| BOOKS
    BOOKS -->|"Books Event ID &<br/>Journal Entry ID Ack"| STOCK
    STOCK -->|"Material Cost<br/>Allocation"| PROJECTS
```

### 1.3 Module Scope (In-Scope vs. Out-of-Scope)

| In-Scope (`Entry.Stock` Owns) | Out-of-Scope (Owned Elsewhere) |
| :--- | :--- |
| Perpetual inventory SKU catalogue, FIFO and Weighted-Average costing engines | Chart of Accounts, journal storage, and financial statements (`Entry.Books`) |
| Multi-location warehouses, UoM conversions, value-neutral inter-warehouse transfers, landed costs | Supplier invoices, 3-way match approval, and payment batches (`Entry.Payables`) |
| Physical stocktake counts, symmetric rounding adjustments, and shrinkage write-downs | Customer invoicing, GST collection, and AR ageing (`Entry.Receivables`) |
| Consumables & supplies expiry-tracked batches (FEFO/FIFO), drawdowns, and low-stock/expiry alerts | Fixed assets held for long-term use rather than resale (`Entry.Assets`) |
| Subledger-to-Books control tie-out for `1300` Inventory Asset | Project billing and WIP capitalisation (`Entry.Projects`) |

---

## 2. Historical Decisions, Account Decisions & Module Domain Decisions

### 2.1 Historical & Architectural Decisions

| Reference | Decision | Rationale & Impact |
| :--- | :--- | :--- |
| `#159` | Move Inventory Service cleanly into `apps/stock/` (`Entry.Stock`) | Enforces bounded-context isolation under `ADR-0008`. |
| `#28` | Add multi-location warehouses, UoM conversions, value-neutral transfers, landed costs, and reorder alerts (`warehouse-engine.js`) | Supports multi-site operations without corrupting inventory valuation during internal moves. |
| `#80`, `#94`, `#113`, `#205`, `#496` | Wire consumables `stock_outbox` to the shared resilient dispatcher. | Keeps consumables event delivery idempotent and recoverable. |
| [#1110](https://github.com/chrissherlock/entry/issues/1110) / ADR-0029 | Core perpetual inventory commits movement/value changes and `stock_inventory_outbox` intent together, then uses signed Books API events and Books acknowledgements. | Removes direct Books service/database access and makes the independent database hand-off idempotent and recoverable. |
| Symmetric Rounding Fix | Round stock value adjustments symmetrically | Prevents directional penny drift across repeated stocktakes and partial weighted-average dispatches. |

### 2.2 Account & Ledger Decisions

- **Control Account (`ADR-0006`):** `1300` Inventory Asset (`owner_module_key = 'entry.stock'`). Manual direct GL journals against `1300` are blocked.
- **Semantic Roles:** `stock.inventory_asset` (`1300`), `stock.cogs_expense` (`5000`), `stock.shrinkage_expense` (`5010` or `5000`), `stock.consumables_expense` (`5120`), `payables.ap_control` (`2000`), `tax.gst_paid` (`2110`).

### 2.3 Module Domain Decisions

1. **No Negative Physical Stock:** Dispatches or consumptions exceeding available quantity at the specified warehouse fail closed with `STOCK_INSUFFICIENT_QUANTITY` (preventing phantom COGS).
2. **Immutable Cost Layers:** FIFO cost layers and movement logs are append-only; corrections are recorded as explicit compensating movements.
3. **Consumables vs. Resale Stock:** Resale SKUs post to `1300` Inventory Asset → `5000` COGS; internal consumables draw down from `stock_batches` by earliest expiry (FEFO) and expense on consumption.

The permitted FIFO and weighted-average cost formulas align with **IAS 2 / AASB 102**. Entry implements weighted average as a perpetual moving average, recalculated as each receipt enters the movement sequence. The correction/replay mechanics are Entry's immutable-history implementation of those cost formulas; material prior-period correction treatment remains governed by **IAS 8 / AASB 108** and the entity's authorised accounting policy.

### 2.4 Costing and correction rules (FIFO and moving weighted average)

The costing rules for a posted movement correction are governed by [ADR-0029](../../adr/0029-stock-perpetual-inventory-posting-through-books-api.md), section “Costing-method rules for posted movement correction”. The key rule is that a historical correction replays the affected item's costing sequence; it never subtracts an old amount from today's balance or edits a posted record.

**FIFO**
- Receipts create source-linked immutable cost layers. Issues must persist exact layer allocations (layer ID, quantity and carrying amount).
- **Persisted evidence (AC-01.1):** New FIFO purchase and count-overage movements create a row in `stock_inventory_fifo_layers`, keyed by a stable layer ID and linked to the exact source movement, ledger, item, original quantity, unit cost and original carrying amount. New FIFO sale and count-shrinkage movements create ordered rows in `stock_inventory_fifo_allocations` for every layer consumed, recording exact quantity and carrying amount in cents. The item-level `fifo_layers_json` remains the current-balance projection; it is not the authoritative historical allocation record.
- Every new perpetual-inventory purchase, sale and count-adjustment movement persists versioned immutable `inventory_movements.replay_facts_json`. It records costing method, effective date, movement facts, source action and operation-specific inputs (including account-role references), plus the receipt-layer identity or FIFO allocation facts where applicable. The immutable movement ID is the recorded application sequence; the effective movement date is retained separately. This preserves the exact order in which the live projection was applied rather than silently reordering backdated commands.
- Historical rows created before this evidence contract are not assigned fabricated layer identities or allocations. A FIFO issue that encounters unlinked legacy on-hand layers, or a replay request that encounters a movement without valid versioned facts, fails closed with an explicit evidence-unavailable error. A one-off data reset/rebuild or separately reviewed migration is required before those rows can participate in automatic replay.
- A correction replays layer availability and consumption from the affected movement forward. Only issues that consumed an affected layer need their cost effects recalculated, plus any remaining on-hand quantity in that layer.
- If the corrected layer history cannot fulfil a later issue, fail closed until the affected downstream issue(s) are separately corrected. A reversal of an issue restores its exact original layer allocations, not a newly priced receipt.
- Any changed COGS or inventory value is represented by linked compensating valuation/Books events; historical movements, allocations and journals remain immutable.

**Moving weighted average (perpetual WAC)**
- Recompute the moving average after each receipt from the quantity and carrying value then on hand plus the receipt's capitalised cost. Cost each issue at the moving average immediately before that issue.
- A historical correction replays every subsequent movement for the item and recalculates affected issue costs and ending inventory value. It does not use today's average or simply subtract the original receipt amount from the current balance.
- Keep posted movements and journals immutable. Record each difference in COGS and on-hand inventory valuation as linked compensating adjustments.
- Apply symmetric half-away-from-zero rounding at each movement boundary; absorb the final-unit remainder when quantity reaches zero so value returns exactly to zero cents.

**Common controls**
- Replay order and tie-breaking must be deterministic, scoped to the same item/entity/ledger and reproducible in integer minor units.
- Reject corrections that would create negative stock or make a later issue impossible. Require the affected downstream movement chain to be corrected first.

**Deterministic replay implementation (AC-02.1–AC-02.11; PR #1216 implementation verified; historical correction posting remains disabled pending AC-03)**
- The replay engine consumes validated versioned movement facts in strictly increasing immutable movement-ID order. Effective dates remain reportable facts and do not reorder the applied sequence.
- A correction preview applies an in-memory override to one existing movement and recomputes all later effects. It does not update the original movement, snapshots, replay facts, FIFO allocation rows, outbox events or Books journals.
- FIFO replay rebuilds source-layer balances, consumes oldest available layers for every issue, applies the existing per-layer cent rounding and full-depletion residual rule, and returns recalculated issue allocations plus remaining layer valuation.
- Moving-average replay recomputes carrying value after each receipt and calculates each issue at the moving average immediately before that issue. A full depletion absorbs the remaining cent balance.
- The preview returns each affected issue's immutable recorded amount, recalculated amount and signed cent delta, plus ending quantity/value and any FIFO remaining-layer projection. A mismatch or missing evidence fails closed.
- A replay that makes a downstream issue unfulfillable, produces negative stock/value, violates source-layer evidence, or cannot reconcile FIFO layer quantity to on-hand quantity is rejected. AC-03 owns durable cost-revaluation events and Books compensation; AC-02 is read-only.
- The current item projection can be independently replayed and checked for quantity, value and FIFO-layer equality. Historical correction preview results are proposals and must not be treated as posted or acknowledged financial outcomes.
- Do not complete the reversal or permit replacement until all required Books compensation acknowledgements are durable. Closed-period treatment remains subject to Books period locks and the authorised accounting correction policy.

- **Versioned downstream cost-revaluation event contract (#1205 AC-03.1):** `STOCK_INVENTORY_COST_REVALUED` is separate from `STOCK_INVENTORY_MOVEMENT_REVERSED`. The event is defined in Books' canonical live ledger-event schema as `entry://schemas/books/ledger-event/stock.inventory.cost.revalued/v1` within envelope `eventVersion: 1`. It represents one active, unreversed, already-posted downstream issue movement per event; the corrected source movement itself is handled by its own reverse-and-replace workflow, and a downstream issue whose Books posting has already been reversed is not eligible. Required lineage is the Stock correction ID, replay UUID, item ID and both movement IDs. It carries two separate Books posting pairs: `correctedMovementBooksEventId` / `correctedMovementJournalEntryId` identify the original posting of the movement being corrected; `affectedIssueBooksEventId` / `affectedIssueJournalEntryId` identify the original posting of the issue being revalued. It also carries both `correctedMovementEventType` and `affectedIssueEventType`, `fifo` or `weighted_average`, recorded cost cents, recalculated cost cents and signed cost delta cents. All cost cents are denominated in the Books ledger's functional currency. Stock does not read or assert that currency; Books derives it from the authenticated ledger context. The invariant is `costDeltaCents = recalculatedCostCents - recordedCostCents`; Historical replay applies a reversal only after the reversal movement, correction relationship and outbox are all `posted`, with positive matching Books event/journal acknowledgement IDs; pending, dead-lettered or mismatched reversal evidence fails closed. For each cost-revaluation fact, Stock resolves the corrected source and affected issue posting pairs from exactly one acknowledged outbox row per movement; it requires matching immutable event type and Stock entity context, positive Books event/journal IDs and equality between outbox and movement journal IDs. Missing, duplicate or inconsistent posting evidence fails closed without Books database access. positive values increase the affected issue's cost, negative values decrease it, and zero-delta events are not emitted. The stable envelope idempotency key is `stock:cost-revalue:<correctionId>:<replayId>:<affectedIssueMovementId>`, so retries cannot create a second compensation fact for the same affected issue within a replay. Books derives entity and module-instance identity from authenticated request scope and verified Stock producer proof. The payload cannot nominate entity/module identity, journal lines or account IDs. AC-03.1 defined the immutable event contract. The Books compensation handler is now implemented under #1205 AC-03.4–AC-03.8 and independently validates the original Books event/journal pairs, Stock scope, recorded cost, signed delta, period and control-account rules before constructing the compensating journal. Durable Stock batch/event-intent persistence is implemented under #1235. However, the default mounted Stock dispatcher still excludes `STOCK_INVENTORY_COST_REVALUED` (#1234); the internal `enableCostRevaluationDelivery: true` option is not passed by the mounted API routes. Thus the receiver is ready for the contract, but the staged producer events remain pending and are not delivered through normal production dispatch. Historical replay and Books Inventory Asset tie-out were verified under #1205; enabling production delivery remains a separate explicit decision.


### AC-03.2 Stock-side revaluation fact derivation

- Stock derives one canonical `STOCK_INVENTORY_COST_REVALUED` v1 fact for each changed, active, unreversed, already-posted downstream issue. It uses the AC-01 lineage resolver for the corrected source movement and each affected issue; that resolver enforces exactly one acknowledged outbox row, posted state, event-type match, Stock entity/item/ledger scope, positive Books event/journal IDs and matching outbox/movement journal IDs. Missing, duplicate or inconsistent lineage fails closed.
- **Books cost-revaluation compensation handler (#1205 AC-03.4–AC-03.8, AC-04.1–AC-04.6):** `STOCK_INVENTORY_COST_REVALUED` uses a fixed Books-owned compensation contract (`src/models/accounting/ledger-events.js`, `stock_inventory_cost_revaluations`). Books authenticates the signed `entry.stock` producer and `X-Module-Guid`, rejects configurable posting-rule overrides, independently validates both original Books inbox events and `SUBLEDGER_API` journals (rejecting voided/reversed issues and `recordedCostCents` mismatches), enforces locked-period and control-account rules, and posts balanced `Dr COGS / Cr Inventory` (positive delta) or `Dr Inventory / Cr COGS` (negative delta) journals derived strictly from the trusted original issue accounts. `dispatchStockInventoryOutbox()` keeps `STOCK_INVENTORY_COST_REVALUED` excluded by default (#1234) and supports explicit opt-in delivery via `enableCostRevaluationDelivery: true`.
- **Durable immutable batch and event-intent persistence (#1235):** `persistStockCostRevaluationBatch()` (`apps/stock/inventory-revaluation-persistence.js`) commits the batch manifest (`stock_inventory_cost_revaluation_batches`), one canonical v1 `STOCK_INVENTORY_COST_REVALUED` outbox intent per eligible non-zero affected issue (`stock_inventory_outbox`, key `stock:cost-revalue:<correctionId>:<replayId>:<affectedIssueMovementId>`), and 1:1 batch-to-event links (`stock_inventory_cost_revaluation_batch_events`) inside one serialized `BEGIN IMMEDIATE` Stock SQLite transaction. Zero-delta and ineligible issues are omitted. SQLite triggers block updates or deletes on batch manifests, links, and immutable outbox fact columns while allowing mutable delivery-state updates. Identical retries return the original batch (`idempotentReplay: true`); conflicting reuse of `correctionId` or `replayId` within a ledger fails closed with `409 STOCK_COST_REVALUATION_BATCH_CONFLICT`. Staged intents remain isolated from `dispatchStockInventoryOutbox()` (#1234).
- The source movement, earlier issues, reversed issues and zero-delta issues are excluded from event facts. Unposted issues are not emitted, but their replayed deltas remain in the conservation equation because they affect ending inventory valuation. Each emitted fact uses the exact signed integer-cent difference `recalculatedCostCents - recordedCostCents`, a caller-supplied correction ID and replay UUID, both original Books posting pairs, and idempotency key `stock:cost-revalue:<correctionId>:<replayId>:<affectedIssueMovementId>`. Currency and entity/module claims are not added to the payload.
- Fact derivation is deterministic and read-only. FIFO and perpetual moving weighted average are independently verified using `sum(all downstream active issue cost deltas) + ending inventory value delta = sign(corrected source quantity delta) × corrected source movement cost delta`. A failed lineage check or one-cent conservation difference rejects the entire derivation. AC-03.2 does not persist events, create outbox delivery intent, change posted movements or call Books; those behaviours belong to AC-03.3 and later gates.
- **Revaluation derivation identity and scope validation:** `correctionId` must be a positive safe-integer JavaScript number; numeric strings and other coercible values are rejected. `replayId` must be a canonical lowercase UUID. The service also requires `itemId`, `correctedMovementId` and `ledgerId` to be positive safe-integer numbers without coercion. The item's `costing_method` is immutable after creation; a Stock database trigger rejects changes, and the revaluation boundary requires both baseline and corrected replay results to report that exact supported method (`fifo` or `weighted_average`). The item must be active in the supplied ledger, and the corrected movement must exist with that exact item ID and ledger ID. The corrected movement's single acknowledged Stock outbox record must carry the entity ID configured for the Stock service. Cross-item, cross-ledger, wrong-entity and malformed-identifier requests fail closed. These checks occur during read-only derivation; no source movement, valuation, outbox or command record is changed.
- **Conservation proof precondition:** Before any correction/replay batch manifest or event intent is written, the persistence boundary must require a proof whose correction ID, replay UUID, item ID, corrected movement ID and costing method exactly match the requested batch. The version-1 request fingerprint uses SHA-256 over canonical JSON containing correction ID, replay UUID, ledger ID, configured Stock entity ID, item ID, corrected movement ID, costing method and the effective correction inputs (`quantityDelta`, `unitCostCents`, `totalCostCents`). Object keys are sorted recursively, optional null/omitted correction values are normalized to `null`, and unsupported keys or non-canonical values are rejected. The returned fingerprint is carried into the immutable manifest; AC-03 persists it in the same transaction as the manifest's other fields. The version-1 derived-facts fingerprint uses SHA-256 over canonical JSON containing correction/replay scope, costing method and the complete validated v1 fact set. Facts are sorted by affected issue movement ID, so incidental array order does not change the digest; every payload and idempotency-key field remains covered. Duplicate affected-issue identities or malformed/mismatched facts are rejected. An empty fact set has a deterministic fingerprint and is represented by an event count of zero. AC-03 persists this fingerprint atomically with the manifest. The manifest event count is derived as the length of this validated canonical fact set, after zero-delta and ineligible/unposted issue facts have been excluded. The batch manifest schema enforces two independent unique keys: `(ledger_id, correction_id)` and `(ledger_id, replay_id)`. This prevents either identity from being reused for a different batch in the same ledger while allowing identical identity values in different ledgers. AC-03 performs the complete manifest insertion; AC-04 adds append-only and retry semantics. Zero, one and multiple-event FIFO and moving weighted-average cases are verified independently; AC-03 persists the count in the same manifest transaction. The proof must set `reconciles: true`, contain safe-integer cent values for downstream issue delta, ending inventory value delta, source contribution and reconciled delta, and independently satisfy both `downstreamIssueDeltaCents + endingInventoryValueDeltaCents = reconciledDeltaCents` and `reconciledDeltaCents = sourceContributionDeltaCents`. Missing, failed, malformed, non-integer or scope-mismatched proof fails closed before writes.


### 2.5 Design Decisions Grounded in Completed & Active Devdocs Plans
- **Consumables & Supplies Implementation Plan** ([2026-12-10-consumables_and_supplies_implementation_plan.md](../../../devdocs/plans/completed/2026-12-10-consumables_and_supplies_implementation_plan.md)): Documents why expiry-tracked consumables belong inside `Entry.Stock` (not Fixed Assets or a separate module) with dual Business (retail/workshop/clinic) and Personal (household/pantry/gear) UX profiles and FEFO expiry-alert pipelines.

---

## 3. Jurisdictional & Legal Compliance Rules

| Jurisdiction | Governing Standard / Statute | Key Rules Implemented in `Entry.Stock` |
| :--- | :--- | :--- |
| **Australia (Baseline)** | **AASB 102** (*Inventories*), **GST Act 1999** | Prohibits LIFO; requires FIFO or Weighted-Average at the lower of cost and Net Realisable Value (NRV). Input GST on stock purchases is claimed separately (`2110`) and excluded from capitalised inventory cost for GST-registered entities. |
| **New Zealand** | **NZ IAS 2** | Mirrors AASB 102 (FIFO / WAC, lower of cost and NRV); 15% GST excluded for registered entities. |
| **United Kingdom** | **UK-adopted IAS 2 / FRS 102** | Prohibits LIFO; VAT excluded from inventory cost when recoverable. |
| **United States** | **ASC 330** (*Inventory*) | Supports FIFO and Weighted-Average (LIFO intentionally out-of-scope for cross-jurisdiction consistency). |
| **European Union** | **IAS 2** (EU-endorsed) | FIFO / Weighted-Average with recoverable VAT excluded from unit cost. |

---

## 4. Inputs, Outputs, Business Logic, Process Workflows & Lifecycle State Machines

### 4.1 Core Inputs & Outputs

- **Inputs:** SKU definitions (costing method, base UoM, reorder point), warehouse locations, purchase receipts (quantity, unit cost, landed costs), sales dispatches, inter-warehouse transfers, physical stocktake counts, and consumable batch purchases/drawdowns.
- **Outputs:** Real-time on-hand quantities and valuations per warehouse, FIFO/WAC COGS calculations, low-stock and expiry alerts, subledger valuation reports, and idempotent `stock.*` outbox events.

### 4.2 Precision, Rounding & Period Lock

- Monetary values are stored in **integer minor units (cents)**; unit quantities support deterministic decimal scaling for UoM conversions.
- Weighted-average unit cost uses symmetric half-away-from-zero rounding on each movement, with any final-unit remainder absorbed when quantity reaches zero so valuation returns to exactly `0` cents.
- Movement dates are validated against `Entry.Books` open periods; closed-period stock adjustments must post on the first day of the current open period.

### 4.3 Inventory Receipt, Dispatch & Stocktake Workflow (UML Activity)

```mermaid
flowchart TD
    START([Stock Event Initiated]) --> TYPE{Movement Type?}
    TYPE -->|Purchase Receipt| REC[Convert UoM & Capitalise<br/>Unit Cost + Landed Cost]
    REC --> LAYER[Append FIFO Layer /<br/>Recompute Weighted Average]
    LAYER --> OUT1[Enqueue STOCK_INVENTORY_PURCHASED<br/>to stock_inventory_outbox]

    TYPE -->|Sales Dispatch / Consume| CHECK{Sufficient Qty<br/>in Warehouse?}
    CHECK -->|No| FAIL[Fail Closed:<br/>STOCK_INSUFFICIENT_QUANTITY]
    CHECK -->|Yes| COST[Consume FIFO / FEFO Layers<br/>or WAC Unit Cost]
    COST --> OUT2[Enqueue STOCK_INVENTORY_SOLD<br/>to stock_inventory_outbox]

    TYPE -->|Physical Stocktake| VAR[Compute Physical vs<br/>System Variance]
    VAR --> APPROVE{Independent Checker<br/>Approves Shrinkage?}
    APPROVE -->|No| HOLD[Hold Count in<br/>PENDING_APPROVAL]
    APPROVE -->|Yes| OUT3[Enqueue STOCK_INVENTORY_COUNT_ADJUSTED<br/>to stock_inventory_outbox]

    OUT1 --> BOOKS[Signed API delivery to Entry.Books &<br/>Persist journal acknowledgement]
    OUT2 --> BOOKS
    OUT3 --> BOOKS
```

### 4.4 Stocktake & Batch Lifecycle State Machine (UML State Machine)

```mermaid
stateDiagram-v2
    [*] --> OPEN_COUNT
    OPEN_COUNT --> PENDING_APPROVAL : submit_physical_count
    PENDING_APPROVAL --> OPEN_COUNT : reject_for_recount
    PENDING_APPROVAL --> POSTED : approve_variance_and_enqueue
    POSTED --> [*]
```

---

## 5. Accounting Processes & Posting Rules

> **Source-Verified Live Audit:** See [Cross-Module Accounting Posting Rules Register](../accounting-posting-rules-register.md).

| Event Type | Current trigger / meaning | Debit Account Role | Credit Account Role | Status |
| :--- | :--- | :--- | :--- | :--- |
| `STOCK_CONSUMABLE_PURCHASED` | Consumables purchase recorded | Consumables/inventory asset (or expense) | Cash, bank or payable | **CURRENT PRODUCER EVENT** — source-audited outbox path. |
| `STOCK_CONSUMABLE_CONSUMED` | Consumables batch drawn down | Consumables expense / COGS | Inventory asset | **CURRENT PRODUCER EVENT** — not a perpetual-inventory sale event. |
| `STOCK_CONSUMABLE_ADJUSTED` | Consumables adjustment recorded | Consumables/shrinkage expense or applicable adjustment role | Inventory asset | **CURRENT PRODUCER EVENT** — exact adjustment semantics remain payload-specific. |
| `STOCK_INVENTORY_PURCHASED` | Core perpetual-inventory purchase | Inventory asset | Cash/bank or payable offset | **IMPLEMENTED IN MAIN** — signed Books API event with Stock outbox and Books-owned account validation; AC-04.1 reconciliation remains open under #1110. |
| `STOCK_INVENTORY_SOLD` | Core perpetual-inventory sale/COGS | COGS expense | Inventory asset | **IMPLEMENTED IN MAIN** — signed Books API event with Stock outbox and Books-owned account validation; AC-04.1 reconciliation remains open under #1110. |
| `STOCK_INVENTORY_COUNT_ADJUSTED` | Core perpetual-inventory count variance | Shrinkage/COGS expense or inventory asset | Inventory asset or shrinkage/COGS expense | **IMPLEMENTED IN MAIN** — direction-aware signed Books API event with Stock outbox and Books-owned account validation; AC-04.1 reconciliation remains open under #1110. |
| `STOCK_INVENTORY_MOVEMENT_REVERSED` | Compensating event for an eligible posted Stock movement reversal | Books-derived inverse of the original posting | Books-derived inverse of the original posting | **IMPLEMENTED IN MAIN** — signed typed compensation event; Books validates original posting lineage and derives the inverse journal. |


### 5.1 Stock Inventory-Asset Control-Balance Contract (#1036 AC-07.1)

`GET /api/v1/reconciliation/control-balances` returns the `INVENTORY_ASSET` balance for the authenticated ledger and requested `asOf` date.

- **Authoritative balance source:** Sum the exact integer-cent ending values from the ledger-scoped perpetual inventory items, after each item's immutable movement history has been replayed and proven to reconcile with its current Stock projection. Do not use the warehouse `stock_location_balances` / transfer valuation summary for Books control-account reconciliation; that projection is not ledger-scoped. If that unscoped warehouse projection contains a non-zero on-hand or in-transit value, return `503 STOCK_CONTROL_BALANCE_SCOPE_UNAVAILABLE` rather than omit the value or attribute it to an arbitrary ledger.
- **Scope:** The route requires an authorised positive ledger ID. Item selection, movement replay and pending perpetual-inventory outbox counts are all filtered by that ledger. The returned module GUID is resolved from server-side module identity, never copied from an untrusted query parameter.
- **Entity and book scope:** The route resolves the Stock entity and book slug from trusted server-side tenant context. It does not accept caller-supplied `bookId` or `entityId` overrides. Each entity uses an isolated Stock database. Item, movement replay and `stock_inventory_outbox` selection remain within the authorised entity and ledger.
- **As-of limitation:** The current replay contract verifies the complete applied movement sequence. If any movement is later than the requested date, Stock returns `503 STOCK_CONTROL_BALANCE_AS_OF_UNAVAILABLE` rather than presenting today's projection as a historical balance. Invalid calendar dates return `400 STOCK_CONTROL_BALANCE_AS_OF_INVALID`.
- **Fail-closed valuation:** Missing, malformed, inconsistent or non-reconciling immutable movement evidence, or a mismatch between replay output and the current item projection, prevents a balance response. Stock must not turn an unavailable valuation into zero.
- **Pending deliveries:** `pendingOutboxCount` counts only `stock_inventory_outbox` rows in the requested ledger whose effective date is on or before the as-of date and whose state is pending, failed or dead-lettered. The legacy consumables `stock_outbox` has no ledger ownership field and is deliberately excluded from this ledger-scoped perpetual-inventory control balance. `pendingOutboxNetCents` remains zero under the current Books subledger bridge contract.
- **Books boundary:** Books consumes this response over the published HTTP control-balance bridge (#1119). This endpoint does not create journals or change the Books bridge implementation.
- **Historical correction tie-out (#1205 AC-04.7):** After the corrected source movement contribution and every required posted-issue `STOCK_INVENTORY_COST_REVALUED` compensation have been accepted, prove the final Inventory Asset balance against Books in integer cents. For each FIFO and moving weighted-average replay, `sum(downstream issue cost deltas) + ending inventory value delta = corrected source movement cost contribution`. Books' Inventory Asset change is the source contribution less the signed issue-cost deltas, and therefore must equal the Stock ending-inventory value delta. The final `INVENTORY_ASSET` response and Books control-account GL balance must match exactly; unavailable, stale, scope-mismatched, unlinked or out-of-balance results remain unreconciled. The correction operation must independently be terminal/complete; a matching balance does not waive pending, rejected or dead-lettered correction events.
- **Verification:** `test/integration/modules/stock/control-balance-endpoint.test.js` covers non-zero cent-exact valuation, entity and ledger isolation, pending delivery count, fail-closed unscoped in-transit warehouse value, unsupported historical as-of dates and invalid dates; it also sends the real mounted Stock HTTP response through Books' HTTP client and `computeControlAccountTieOut`, proving a 3,500-cent exact tie-out and an out-of-balance pending-delivery case. `test/integration/books/control-balance-tieout-bridge.test.js` verifies FIFO and moving-average correction compensation against the final exact-cent Stock balance and rejects unavailable, stale and mismatched subledger scope metadata.

---

## 6. Database Schema & Persistence Architecture

- **Database Path:** `data/apps/stock/<slug>.db` (isolated SQLite WAL database per tenant).
- **Migrations:** Forward-only via `stock_migrations`.

```mermaid
erDiagram
    INVENTORY_ITEMS ||--o{ INVENTORY_MOVEMENTS : records
    WAREHOUSES ||--o{ INVENTORY_MOVEMENTS : locates
    STOCK_CONSUMABLE_ITEMS ||--o{ STOCK_BATCHES : tracks_expiry
    STOCK_CONSUMABLE_ITEMS ||--o{ STOCK_CONSUMABLE_MOVEMENTS : consumes
    INVENTORY_MOVEMENTS ||--o| STOCK_OUTBOX : emits

    INVENTORY_ITEMS {
        string id PK
        string sku
        string name
        string costing_method
        string base_uom
        int reorder_point
        int qty_on_hand
        int total_value_cents
    }
    INVENTORY_MOVEMENTS {
        string id PK
        string item_id FK
        string warehouse_id FK
        string movement_type
        int qty_delta
        int unit_cost_cents
        int total_cost_cents
        string effective_date
    }
    STOCK_BATCHES {
        string id PK
        string consumable_id FK
        string batch_lot_no
        string expiry_date
        int qty_remaining
        int unit_cost_cents
    }
    STOCK_OUTBOX {
        string id PK
        string event_type
        string idempotency_key
        string delivery_state
        string books_event_id
        string books_journal_entry_id
    }
```

---

## 7. Outbox, Inter-Module Flows & Event Contracts

- **Core perpetual inventory (`stock_inventory_outbox` → `Entry.Books`):** Purchase, sale/COGS, count-adjustment and posted-movement reversal operations commit the Stock movement, quantity/value projection and immutable Books event intent in one Stock transaction. The production Stock dispatcher explicitly allows only `STOCK_INVENTORY_PURCHASED`, `STOCK_INVENTORY_SOLD`, `STOCK_INVENTORY_COUNT_ADJUSTED` and `STOCK_INVENTORY_MOVEMENT_REVERSED` through signed `POST /api/v1/ledger-events`. `STOCK_INVENTORY_COST_REVALUED` is deliberately excluded from this dispatcher while the staged historical-revaluation delivery and Books compensation workflow remains disabled. Eligibility is applied before the candidate batch limit, so an earlier lower-ID excluded row does not consume a slot or starve later supported events; excluded rows retain their pending delivery state unchanged. Stock requires an `Idempotency-Key` for each operation; command idempotency is separate from the stable outbox delivery key. Books validates account IDs/types and control-account ownership and returns both `eventId` and `journalEntryId`.
- **Consumables (`stock_outbox` → `Entry.Books`):** The separate consumables workflow continues to use the shared resilient dispatcher, idempotency keys, dead-letter recovery (`#496`) and Books journal acknowledgement storage. Its event names remain `STOCK_CONSUMABLE_PURCHASED`, `STOCK_CONSUMABLE_CONSUMED` and `STOCK_CONSUMABLE_ADJUSTED`.
- **Recovery semantics:** A Stock operation returns `201` only when Books posting and the local acknowledgement are durably recorded; it returns `202` while delivery remains pending/failed/dead-lettered. Retry must reuse the same immutable payload and delivery key. This is recoverable eventual consistency, not a distributed ACID transaction. The initiating-principal envelope is persisted with the Stock outbox and verified by Books; the original initiator is stored separately from the dispatcher actor, and replay history records the recovery operator. Posted-movement compensation is a separate operation under #1202; it preserves the original movement/event/journal and creates a linked compensating movement/event.
- **Posted movement reversal:** `POST /stock/api/v1/inventory-movements/:id/reverse` requires the Stock Movement Reverser subrole (`stock:movement:reverser`), an `Idempotency-Key`, a reversal date on or after the original movement date, and a reason (10–200 characters). It does not require or grant `books:journal.create`. It is limited to a posted original with matching Books event/journal acknowledgement, persisted before/after costing snapshots, and no later movement for that item. The live item state must exactly match the original after-snapshot; Stock restores the before-snapshot and writes a new compensating movement/outbox event atomically. Legacy rows without snapshots, changed costing state, later movements and second reversals fail closed. Books validates the original signed Stock event/journal and posts the exact linked reversing journal. See ADR-0029 and #1202.
- **Payables goods-receipt confirmation contract (#1120):** Stock owns physical item, quantity, warehouse, landed-cost, and inspection-outcome confirmation. Physical receipts and returns linked to a Payables PO are persisted durably in `stock_payables_receipt_outbox` via `POST /stock/api/v1/payables-receipts/confirm` (`1.0` contract validated by `validateStockGoodsReceiptConfirmation`) and dispatched over signed HTTP (`X-Entry-Module-Auth` + `v2` `X-Entry-Security-Envelope` using server-owned Stock `moduleGuid`) via `POST /stock/api/v1/payables-receipts/dispatch` (`stock:outbox:releaser`) to `POST /payables/api/v1/internal/stock-receipt-confirmations`. The envelope binds tenant, ledger and idempotency scope, and Payables verifies the exact `entry.stock` producer grant before ingestion.
- **Delivery recovery and producer authority (#1106):** Both `POST /stock/api/v1/inventory-outbox/dispatch` and `POST /stock/api/v1/outbox/dispatch` require authentication, the explicit `stock:outbox:releaser` subrole, and a valid authorised ledger context. Stock resolves its producer `moduleGuid` strictly from server-owned tenant module configuration (`resolveModuleGuid`, `req.ctx.system.modules`, or tenant `erpGuid`) and rejects any caller-supplied `X-Module-Guid` header or `body.moduleGuid` that disagrees with the server-configured Stock GUID fail-closed with `403 STOCK_MODULE_GUID_SPOOFING_REJECTED`. Delivery always reuses the exact immutable payload and idempotency key and attaches the signed `X-Entry-Module-Auth` and `v2` `X-Entry-Security-Envelope` headers.
- **Dead-letter recovery:** A Stock Outbox Releaser can replay a dead-lettered core inventory event through `POST /stock/api/v1/inventory-outbox/:id/replay`. The `stock:outbox:releaser` subrole grants immutable delivery recovery only; it does not grant Stock movement reversal or Books journal creation. Replay is ledger-scoped, requires a 10–1000 character reason and a verified human/integration principal, resets only delivery state/attempt counters, and records the prior rejection and replay actor in `stock_inventory_outbox_replays`. The immutable event payload, source identity and Books idempotency key are preserved. A rejection indicating a locked period additionally requires explicit confirmation that Books' period was reopened; the event date is never silently changed. `GET /stock/api/v1/inventory-outbox/:id/replays` exposes the replay history.

### 7.1 Books v1 payload schema registrations (#1277)

The Books receiver's immutable v1 schema artifacts for all eight Stock ledger-event names are published in `src/models/shared/books-ledger-event-schemas/stock.js`. Each registration is keyed by the exact event name and version 1 and carries a stable contract ID, schema ID, pinned SHA-256 digest, owner, producer/receiver evidence and implementation status.

| Event | Required payload facts |
|---|---|
| `STOCK_CONSUMABLE_PURCHASED` | `itemId`, `batchId`, `units`, `amountCents` |
| `STOCK_CONSUMABLE_CONSUMED` | `itemId`, `units`, `amountCents`, `movementType: CONSUME_OUT` |
| `STOCK_CONSUMABLE_ADJUSTED` | `itemId`, `units`, `amountCents`, `movementType: WASTE_OR_SPOILAGE` |
| `STOCK_INVENTORY_PURCHASED` | `movementId`, `itemId`, `sku`, `quantity`, `unitCostCents`, `amountCents`, `inventoryAccountId`, `offsetAccountId` |
| `STOCK_INVENTORY_SOLD` | `movementId`, `itemId`, `sku`, `quantity`, `amountCents`, `costingMethod`, `cogsAccountId`, `inventoryAccountId` |
| `STOCK_INVENTORY_COUNT_ADJUSTED` | `movementId`, `itemId`, `sku`, `quantityDelta`, `adjustmentDirection`, `amountCents`, `shrinkageAccountId`, `inventoryAccountId` |
| `STOCK_INVENTORY_MOVEMENT_REVERSED` | Original movement/Books event/journal IDs, compensating movement ID, original event type, reason and reversal date |
| `STOCK_INVENTORY_COST_REVALUED` | Correction/replay/item/movement identities, original Books event/journal identities, event types, costing method and recorded/recalculated/signed-delta cents |

The immutable Books schema registry is now connected to the live receiver under #1269: Books selects only the ACTIVE exact `(eventType, eventVersion)` registration and rejects unregistered pairs fail-closed; generic schema synthesis and version fallback are not used. Schema registration alone does not create a Stock producer or enable delivery. `STOCK_INVENTORY_COST_REVALUED` has an active v1 schema, persisted immutable Stock event intents and an implemented Books compensation handler, but remains excluded from the default production dispatcher under #1234. The mounted Stock app calls `dispatchStockInventoryOutbox()` without `enableCostRevaluationDelivery`, so its normal dispatch routes do not deliver this staged event. The helper's explicit opt-in is not enabled by the mounted API.

**Posted-movement correction:** A Stock Movement Reverser uses `POST /stock/api/v1/inventory-movements/:id/reverse` to request a full compensation of the latest fully acknowledged posted movement for the item. The endpoint requires `stock:movement:reverser`, a reversal date no earlier than the original movement, a reason and a fresh `Idempotency-Key`. The operation appends a new compensating movement and immutable correction lineage; it never edits the original. The local costing snapshot is restored immediately, but the correction is not complete until Books acknowledges the compensating event. All further movements for that item are blocked while the correction is pending or dead-lettered; a replacement movement may be entered only after durable Books acknowledgement. The Stock operator cannot provide journal lines or account directions. Books independently validates the original event/journal and creates the reversing journal. A Books rejection keeps the correction unresolved.

**Perpetual inventory — API/outbox posting boundary:**
```mermaid
sequenceDiagram
    participant Op as Stock Operator
    participant Stock as Entry.Stock
    participant Outbox as stock_inventory_outbox
    participant Books as Entry.Books API

    Op->>Stock: Purchase / sale / count + Idempotency-Key
    Stock->>Stock: BEGIN Stock transaction
    Stock->>Stock: Update quantity/value projection and append movement
    Stock->>Outbox: Persist immutable event intent in same transaction
    Stock->>Stock: COMMIT Stock transaction
    Stock->>Books: Signed POST /api/v1/ledger-events
    Books->>Books: Validate accounts, ownership, period and idempotency
    Books->>Books: Commit ledger event inbox + journal
    Books-->>Stock: eventId + journalEntryId
    Stock->>Outbox: Persist acknowledgement under lease
    Stock-->>Op: Posted, pending or dead-letter status
```

**Consumables — current asynchronous contract:**
```mermaid
sequenceDiagram
    participant Op as Stock Operator
    participant Stock as Entry.Stock consumables
    participant Outbox as stock_outbox
    participant Books as Entry.Books API

    Op->>Stock: Consumables purchase / drawdown / adjustment
    Stock->>Stock: Persist consumables state
    Stock->>Outbox: Insert STOCK_CONSUMABLE_* event atomically
    Outbox->>Books: POST /api/v1/ledger-events
    Books-->>Outbox: Event and journal acknowledgement
```

---

### 7.2 Projects material request and actual-cost attribution contract and implementation (#1116 AC-02.1/AC-03.1/AC-03.2/AC-03.3/AC-04.1)

- **Schema:** `stock_project_material_requests` stores the project/WBS, entity, book, ledger, required date, source request identity and idempotency key. `stock_project_material_request_lines` stores requested quantity, issued quantity, returned quantity, UOM and warehouse code. `stock_project_material_attributions` stores the durable actual-cost event identity, source allocation ID (`stock_issue_<movementId>` or `stock_return_<movementId>`), Stock movement identity, project/WBS and request/line linkage, item/SKU, quantity, actual FIFO/WAC unit and total cost, currency, costing method, warehouse, Books source event/journal and Projects acknowledgement IDs.
- **Projects→Stock request receiver:** `POST /stock/api/v1/internal/project-material-requests` verifies the signed `X-Entry-Module-Auth` HMAC and v2 security envelope for producer `entry.projects`, recipient `entry.stock`, capability `stock:material_request:consume`, ledger and tenant scope. `ingestProjectMaterialRequest` validates contract version 1.0, unique idempotency/project request identities, active SKU per ledger and warehouse code; duplicate equal payload returns the original Stock request, conflicts fail closed.
- **Actual physical issue/return:** `POST /stock/api/v1/items/:id/sale` accepts `projectMaterial` context (Stock request ID, optional line/warehouse). Stock validates the active request/line, SKU and warehouse match, and remaining requested quantity; the physical sale counts as a production material issue only when the Stock movement, quantity/value projection, Books outbox intent and `stock_project_material_attributions` row commit atomically. Insufficient quantity fails with `STOCK_INSUFFICIENT_QUANTITY` and leaves request quantities, inventory and attribution unchanged. `reverseInventoryMovement` creates a linked return attribution and restores requested line quantities.
- **Stock→Projects delivery:** `POST /stock/api/v1/project-material-costs/dispatch` sends a signed HTTP event (producer `entry.stock`, recipient `entry.projects`, capability `projects:cost:attribute`, contract 1.0) for `STOCK_PROJECT_MATERIAL_ISSUED` or `STOCK_PROJECT_MATERIAL_RETURNED` to `POST /projects/api/v1/internal/stock-material-costs` only after the corresponding Stock movement Books event and journal are acknowledged. Retries reuse the source allocation/idempotency identity and return the same Projects cost entry; permanent rejection dead-letters the attribution, transient failures remain retryable, and pending attribution survives restart.
- **Accounting boundary:** Stock owns physical quantity, warehouse movement and authoritative FIFO/WAC cost; Stock does not post a second COGS journal for Projects. Stock continues to own `STOCK_INVENTORY_SOLD` and `STOCK_INVENTORY_MOVEMENT_REVERSED` via signed Books outbox. Projects owns WBS cost attribution and emits `PROJECT_COST_ALLOCATED` v2; Books reclassifies the recognised Stock COGS to project CIP/WIP/expense and swaps it on return without a second inventory credit. No direct in-process Stock→Books call is added.
- **Verification:** `test/integration/cross-module/projects-stock-material-attribution.test.js` verifies mounted request delivery, Stock validation, partial and second-warehouse issues, over-issue and insufficient-stock failure, lost-ack replay, return/reversal, restart persistence and exact Stock quantity/value to Projects/Books reconciliation.

## 8. Permissions, Permission Sets, Capability Graph & Actor/Use-Case Diagram

### 8.1 Capability Catalogue (from `src/models/auth/permission-graph.js`)

| Capability Key | Kind | Control Role | UI Slot / Action |
| :--- | :--- | :--- | :--- |
| `stock:item:lookup` / `:read` | `lookup` / `read` | Observer | `stock.tab.items` |
| `stock:item:manage` | `write` | Custodian | `stock.action.new_item` |
| `stock:location:lookup` | `lookup` | Observer | Warehouse reference lookup |
| `stock:movement:lookup` / `:read` | `lookup` / `read` | Observer | `stock.tab.movements` |
| `stock:movement:create` | `write` | Maker | `stock.action.record_movement` |
| `stock:movement:approve` | `approve` | Checker | `stock.action.approve_stocktake` |
| `stock:movement:void` | `write` | Checker | `stock.action.reverse_movement` — Stock-only business correction |
| `stock:outbox:lookup` / `:read` | `lookup` / `read` | Observer | Backend-only outbox scope prerequisites |
| `stock:outbox:release` | `approve` | Releaser | API-only immutable delivery recovery; no Stock workbench action is currently exposed |

### 8.1.1 Stock correction and delivery-recovery authority

The Stock Movement Reverser subrole (`stock:movement:reverser`) authorises a user to request a Stock-owned correction of an eligible posted movement. Its canonical subrole prerequisite is Stock Item Viewer (`stock:item:viewer`), and its own movement-resource capability closure includes movement lookup/read. This prerequisite permits the operator to inspect the item and movement history without Books `ledger.view`. It does **not** grant Books journal creation, approval or void permissions. Stock emits a signed, typed compensation event. Books independently validates the original Books-owned event/journal, entity and ledger scope, module identity, duplicate-reversal state, accounting period and completed-reconciliation controls, then constructs the inverse journal from its own persisted evidence. The Stock user cannot supply journal lines, account IDs or debit/credit directions. A Books rejection leaves the Stock correction unresolved; the UI must not describe it as posted.

The Stock Outbox Viewer subrole (`stock:outbox:viewer`) authorises inspection of outbox events and replay history. The Stock Outbox Releaser subrole (`stock:outbox:releaser`) authorises dispatch/replay of eligible immutable outbox events only; it includes the reader prerequisites. It reuses the original payload and idempotency identity; it cannot edit an event, create a new movement, or reverse an already-posted event. Reversal and delivery recovery are separate capabilities and must not be bundled with `books:journal:create`.

### 8.2 Actor & Use-Case Diagram (UML Use-Case)

```mermaid
flowchart LR
    CUST(["Inventory Custodian"])
    MAKER(["Warehouse Operator<br/>(Maker)"])
    CHECKER(["Stock Controller<br/>(Checker)"])
    AUDITOR(["Auditor /<br/>Observer"])

    subgraph StockBoundary["Entry.Stock System Boundary"]
        UC1(("Maintain SKUs, UoMs<br/>& Warehouse Locations"))
        UC2(("Receive Stock, Record<br/>Sales & Transfers"))
        UC3(("Track Consumable Batches<br/>& Expiry Alerts"))
        UC4(("Approve Physical Stocktake<br/>& Shrinkage Write-Down"))
        UC5(("Reconcile Valuation to<br/>Control Account 1300"))
    end

    CUST --> UC1
    MAKER --> UC2
    MAKER --> UC3
    CHECKER --> UC4
    AUDITOR --> UC5
```

---

## 9. Segregation of Controls, Roles & Duties (SoD) — And How It Drives UI/UX

- **`SOD-MED-01`:** Stock Custodian conflicts with Payables Creator (prevents fictitious supplier purchase collusion).
- **`SOD-HIGH-03`:** Stock Operator cannot override `1300` Inventory Asset directly in `Entry.Books`.
- **`SOD-CRIT-02`:** Module Admin cannot also approve stocktakes (`stock:movement:approve`).
- **UI/UX Enforcement:** Submitting a physical stocktake with non-zero variance places it in **Pending Approval**; the Maker cannot click **Approve Shrinkage** in Two-Party or Business governance modes.

---

## 10. REST API Surface & Functional Mapping

Base path: `/stock/api/v1`.

The table below records the **current route gate**, not the intended future role model. This release adds Stock subrole enforcement only to item/movement reads, posted-movement reversal and outbox inspection/recovery.

| Method & Path | Purpose | Current route gate |
| :--- | :--- | :--- |
| `GET /status` | Module health and schema metadata | Public health metadata |
| `GET /items` | List perpetual inventory SKUs | `stock:item:viewer` |
| `POST /items` | Create perpetual inventory SKUs | `stock:item:administrator` (`stock:item:manage`) |
| `POST /items/:id/purchase` · `POST /items/:id/sale` | Record stock receipt or COGS dispatch; require `Idempotency-Key` | `stock:movement:recorder` (`stock:movement:create`) |
| `POST /items/:id/count` | Submit physical stocktake variance; require `Idempotency-Key` | `stock:movement:recorder` (`stock:movement:create`) |
| `POST /stocktakes` · `GET /stocktakes` · `GET /stocktakes/:id` · `POST /stocktakes/:id/count` · `POST /stocktakes/:id/cancel` | Create and work a stocktake session through `OPEN_COUNT` → `PENDING_APPROVAL` | `stock:movement:recorder` for create, count and cancel; `stock:movement:viewer` for reads |
| `POST /stocktakes/:id/approve` · `POST /stocktakes/:id/reject` | Approve or reject a submitted variance; approval posts the count adjustment | `stock:movement:approver` (`stock:movement:approve`); submitter cannot approve |
| `GET /items/:id/movements` | Inspect immutable movement and cost-layer ledger | `stock:movement:viewer` |
| `POST /inventory-movements/:id/reverse` | Request linked Stock-owned compensation for the latest fully acknowledged posted movement | `stock:movement:reverser`; no Books journal permission |
| `GET /outbox` · `GET /inventory-outbox/:id/replays` | Inspect Stock outbox events and append-only replay history | `stock:outbox:viewer` |
| `POST /outbox/dispatch` · `POST /inventory-outbox/dispatch` · `POST /inventory-outbox/:id/replay` | Dispatch or replay eligible immutable Stock events using their original payload and idempotency identity | `stock:outbox:releaser` |
| `GET /project-material-requests` | Inspect project/WBS material requests received from Projects | `stock:item:viewer` |
| `POST /internal/project-material-requests` | Machine-signed Projects material request receiver | Signed `entry.projects` HMAC + v2 security envelope |
| `GET /project-material-costs` | Inspect durable Project material cost attributions | `stock:item:viewer` |
| `POST /project-material-costs/dispatch` | Dispatch eligible Stock issue/return cost events to Projects | `stock:outbox:releaser` |
| `POST /consumables` | Manage consumable item definitions | `stock:item:administrator` |
| `POST /consumables/:id/purchase` · `POST /consumables/:id/consume` | Record expiry-tracked consumables purchase, consumption and waste (FEFO) | `stock:movement:recorder` |
| `GET /consumables/alerts` · `GET /reorder-alerts` | Low-stock and approaching-expiry alert feeds | `stock:item:viewer` |
| `POST /locations` · `POST /uoms` | Manage locations and units | `stock:item:administrator` |
| `POST /locations/receive` · `POST /transfers` · `POST /transfers/:id/receive` · `POST /adjustments` · `POST /landed-costs` | Record warehouse receipts, value-neutral transfers, reason adjustments and landed-cost allocation | `stock:movement:recorder` |
| `GET /warehouse-movements` | Inspect ordered immutable location receipts, transfers and adjustments | `stock:movement:viewer` |
| `GET /reconciliation/control-balances` | Read Stock valuation control balances | `stock:item:viewer` |

**Action-level authority:**
- Every Stock mutation and privileged read uses one Stock action authority.
- Item definition and catalog setup routes require `stock:item:administrator`.
- Movement, consumable posting, warehouse, stocktake submission and receipt-confirmation routes require `stock:movement:recorder`.
- Stocktake approval and rejection require `stock:movement:approver`. The submitter cannot approve the same variance (`403 STOCK_VARIANCE_APPROVAL_REQUIRED`).
- Reversal requires `stock:movement:reverser`. Delivery reads and dispatch use `stock:outbox:viewer` and `stock:outbox:releaser`.
- The legacy Books `journal.create` permission is not Stock action authority.

**Stocktake lifecycle:** A stocktake session starts in `OPEN_COUNT`. Submitting a count calculates `varianceQuantity` and exact `varianceCents` against current on-hand state without posting and sets the session to `PENDING_APPROVAL`. Rejection returns it to `OPEN_COUNT` and clears the submission. Cancellation is allowed only from `OPEN_COUNT`. Approval creates the count-adjustment movement and `STOCK_INVENTORY_COUNT_ADJUSTED` delivery intent, then marks the session `POSTED`. Invalid state transitions fail with `409 STOCK_STOCKTAKE_STATE_INVALID`.

**Units and history:** UoM conversion accepts fractional package quantities when the converted base quantity is an exact positive integer. The warehouse movement log records location receipts, transfer dispatch, transfer receipt and reason adjustments in immutable insertion order. It records source references, exact quantity and value deltas and counterparty locations. Reason adjustments include shrinkage and write-down reductions with exact value deltas. Ledger-backed count shrinkage posts the accounting event.
---

## 11. Common Platform Functionality & Shared Infrastructure

- Uses tenant/entity/ledger scoping, resilient outbox recovery (`#496`), immutable audit trails, and post-cutover calibration via `/onboarding?module=stock`.

---

## 12. UI/UX Architecture, ASCII Wireframes, Role-to-UI Mapping & Form Contracts

![Entry.Stock v2.0 Daintree Workbench Wireframe](wireframes/entry-stock/workbench.svg)

> **Wireframe Callouts:** **①** Role-gated primary CTAs (open full-page inline forms, never cramped modals) · **②** Concise 3-KPI headline strip · **③** Governance & Segregation of Duties control banner.

### 12.1 Workbench Layout (`/v2/#stock`)

```text
+---------------------------------------------------------------------------------+
| Entry.Stock   [v2.0 Daintree]                               [+ Record Movement] |
| Perpetual FIFO/WAC inventory, warehouses, consumables & expiry alerts.          |
+---------------------------------------------------------------------------------+
|  [ STOCK VALUATION ]     [ ACTIVE SKUS ]           [ REORDER / EXPIRY ALERTS ]  |
|  $84,210.00              42 items                  3 alerts                     |
+---------------------------------------------------------------------------------+
|  Inventory Items  |  Movements  |  Consumables & Batches  |  Warehouses         |
|  ===============                                                                |
|  SKU        ITEM NAME            METHOD   ON HAND   VALUATION     STATUS        |
|  WDG-100    Hydraulic Valve      FIFO     120 ea    $14,400.00    Healthy       |
|  CHM-042    Coolant Concentrate  FEFO     6 L       $312.00       Low Stock     |
+---------------------------------------------------------------------------------+
```

### 12.2 Role-to-UI Mapping

| Role | Visible Tabs | Primary Actions |
| :--- | :--- | :--- |
| **Custodian** | Inventory Items, Warehouses | `+ New SKU`, `Add Warehouse`, `Set Reorder Point` |
| **Maker (Warehouse Operator)** | All tabs | `Record Receipt`, `Record Dispatch`, `Transfer Stock`, `Submit Count` |
| **Stock Movement Reverser** | Inventory Items and Movement History (with Stock read prerequisites) | `Reverse` for the latest fully acknowledged posted movement only; no Books journal authority |
| **Stock Outbox Viewer** | API-only outbox inspection | Inspect events and replay history; cannot dispatch or reverse |
| **Stock Outbox Releaser** | API-only recovery | Dispatch/replay eligible immutable events; cannot create or reverse movements |
| **Checker (Stock Controller)** | All tabs | `Approve Stocktake Variance` |
| **Auditor / Observer** | All tabs (read-only) | `Export Valuation Report`, `Inspect 1300 Tie-Out` |

### 12.3 Inline Form Contract: Record Stock Movement

| Field | Type & Constraints | Validation & Behaviour |
| :--- | :--- | :--- |
| `movement_type` | Segmented toggle (`Purchase Receipt`, `Sales Dispatch`, `Warehouse Transfer`, `Stocktake Count`) | Dynamically reveals landed-cost, destination-warehouse, or physical-count fields. |
| `item_id` & `warehouse_id` | Searchable selects (required) | Shows live on-hand quantity at the chosen warehouse. |
| `quantity` & `uom` | Positive decimal + UoM select | Converts to base UoM automatically; blocks dispatch > available qty. |
| `unit_cost_cents` & `landed_cost_cents` | Currency inputs (required on Receipt) | Stored in integer cents; landed cost distributed across received units. |

---

## 13. Failure Modes, Error Catalogue & Operational Diagnostics

| Error Code | HTTP | Cause | Operator / Recovery Action |
| :--- | :---: | :--- | :--- |
| `STOCK_INSUFFICIENT_QUANTITY` | `409` | Dispatch or transfer exceeds available on-hand quantity in warehouse | Record missing purchase receipt or transfer stock in before dispatching. |
| `STOCK_NEGATIVE_COST_REJECTED` | `422` | Negative unit cost or landed cost submitted | Enter a non-negative integer-cent cost; use credit/return workflows for supplier rebates. |
| `STOCK_VARIANCE_APPROVAL_REQUIRED` | `403` | Maker tried to self-approve a physical stocktake shrinkage adjustment | Have an independent Checker with `stock:movement:approve` sign off the count. |
| `STOCK_OUTBOX_DEAD_LETTERED` | `502` | `Entry.Books` rejected an inventory event after max retries | Inspect error details in Outbox Recovery, resolve period/account mapping, and replay. |
| `STOCK_STOCKTAKE_STATE_INVALID` | `409` | Stocktake action attempted in a status that does not allow it | Inspect the session status and use the permitted count, reject, cancel or approve transition. |
| `STOCK_STOCKTAKE_NOT_FOUND` | `404` | Stocktake session ID is missing for the active ledger | Confirm the session ID and authorized ledger. |
| `STOCK_CONSUMABLE_EXPIRED_EXCLUSION` | `409` | Consumption would require expired batches | Receive or select non-expired batches; expired units stay reported as expired. |
| `INVALID_UOM_QUANTITY` | `400` | Converted quantity is not an exact positive integer base quantity | Supply a quantity and conversion factor that resolve to whole base units. |

---

## 14. Test & Verification Matrix

| Test Layer | Suite / File Focus | Key Assertions |
| :--- | :--- | :--- |
| **Unit — Costing & Warehouse** | `inventory-service.js`, `warehouse-engine.js`, `consumables.js` | Exact FIFO layers, WAC symmetric rounding, value-neutral transfers, FEFO expiry drawdown. |
| **Integration — Outbox & Tie-Out** | `apps/stock/app.js` | Atomic movement + outbox enqueue, idempotent replay, Books `1300` control balance tie-out. |
| **Architecture & SoD** | `test/architecture/module-registry/*`, `permission-graph.js` | `entry.stock` control account ownership and `SOD-MED-01` / `SOD-HIGH-03` enforcement. |
| **Module completion** | `test/integration/modules/stock/stock-1036-completion.test.js` | Sale idempotency, insufficient-stock guard, stocktake state machine and approval posting, fractional UoM conversion, ordered warehouse history, action-level route guards and FEFO expired-batch exclusion. |
| **Valuation and replay** | `test/unit/modules/stock/inventory-replay.test.js`, `inventory-revaluation-facts.test.js`, `stock-valuation-vectors.test.js` | FIFO layers, moving-average precision, historical replay, revaluation facts and conservation proof. |
| **Outbox and tie-out** | `test/integration/modules/stock/perpetual-inventory-outbox.test.js`, `perpetual-inventory-reversal-http.test.js`, `control-balance-endpoint.test.js` | Purchase, sale, count and reversal producer facts, idempotency, dead-letter recovery, ledger-scoped control balance and Books tie-out. |
| **Consumables** | `test/integration/modules/stock/stock-consumables-engine.test.js` | FEFO ordering, expired exclusion, cost conservation, waste adjustment, alerts and outbox events. |

### 14.1 Requirement traceability disposition

| Requirement ID | Requirement | Disposition | Source / test evidence |
| :--- | :--- | :--- | :--- |
| `STK-R01` | Specification requirement disposition and registry consistency | VERIFIED | This specification; `test/architecture/module-registry/module-lifecycle-governance.test.js`; `AC-01.1`, `AC-01.2` |
| `STK-R02` | Purchase receipt, supplier return correction and idempotency | VERIFIED | `apps/stock/inventory-service.js`, `perpetual-inventory-outbox.test.js`; `AC-02.1` |
| `STK-R03` | Sale, customer return correction, COGS and insufficient-stock rejection | VERIFIED | `inventory-service.js`, `stock-1036-completion.test.js`, `perpetual-inventory-outbox.test.js`; `AC-02.2`, `AC-03.3` |
| `STK-R04` | Count adjustment and posted-movement reversal lineage | VERIFIED | `inventory-service.js`, `perpetual-inventory-reversal-http.test.js`, `perpetual-inventory-outbox.test.js`; `AC-02.3` |
| `STK-R05` | FIFO and moving weighted-average costing with exact cents | VERIFIED | `inventory-service.js`, `inventory-replay.test.js`, `stock-valuation-vectors.test.js`; `AC-03.1`, `AC-03.2` |
| `STK-R06` | Historical replay, revaluation facts and correction delivery boundary | VERIFIED | `inventory-replay.js`, `inventory-revaluation-facts.js`, `stock-cost-revaluation-compensation.test.js`; `AC-03.4` |
| `STK-R07` | Multi-location balances, transfers, fractional UoM and movement history | VERIFIED | `warehouse-engine.js`, `multi-location-warehouse-workflow.test.js`, `stock-1036-completion.test.js`; `AC-04.1`–`AC-04.3` |
| `STK-R08` | Landed-cost allocation and exact inventory value | VERIFIED | `warehouse-engine.js`, `warehouse-landed-cost.test.js`, `stock-valuation-vectors.test.js`; `AC-05.1` |
| `STK-R09` | Stocktake session lifecycle, variance approval and accounting posting | VERIFIED | `inventory-service.js`, `stock-1036-completion.test.js`; `AC-05.2`, `AC-05.3` |
| `STK-R10` | Shrinkage, write-down and reason-coded adjustment accounting | VERIFIED | `inventory-service.js`, `warehouse-engine.js`, `stock-1036-completion.test.js`, `multi-location-warehouse-workflow.test.js`; `AC-06.1` |
| `STK-R11` | Expiry tracking, FEFO selection and expired-batch exclusion | VERIFIED | `consumables.js`, `stock-consumables-engine.test.js`, `stock-1036-completion.test.js`; `AC-06.2` |
| `STK-R12` | Consumables purchase, consumption, adjustment, alerts and outbox | VERIFIED | `consumables.js`, `stock-consumables-engine.test.js`; `AC-06.3` |
| `STK-R13` | Core Stock-to-Books purchase, sale, count, reversal and tie-out | VERIFIED | `inventory-service.js`, `app.js`, `perpetual-inventory-outbox.test.js`, `perpetual-inventory-reversal-http.test.js`, `control-balance-endpoint.test.js`; `AC-07.1`–`AC-07.6` |
| `STK-R14` | Workbench, reporting, end-to-end scenarios and action-level authority | VERIFIED | `public/stock-app.js`, `stock-workbench-capability.test.js`, `stock-1036-completion.test.js`; `AC-08.1`–`AC-08.3` |
| `STK-R15` | Cost-revaluation default production delivery | DEFERRED | Explicit opt-in boundary retained under `#1234`; specification does not claim default delivery |
| `STK-R16` | Projects material request and actual issue/return cost attribution | VERIFIED | `inventory-service.js`, `project-material-cost-bridge.js`, `app.js`, `projects-stock-material-attribution.test.js`; `#1116 AC-02.1/AC-03.1–AC-04.1` |

No open gap issue remains against the verified requirements. The only deferred requirement is explicit default cost-revaluation delivery.

---

## 15. Non-Goals, Boundaries & Future Extension Points

- **Non-Goals:** `Entry.Stock` does not run MRP factory floor scheduling, barcode printer hardware drivers, or third-party carrier shipping label generation.
- **Extension Points:** Bill-of-Materials (BOM) light assembly kitting, serial-number warranty tracking, and automated supplier reorder PO suggestions to `Entry.Payables`.

---

## 16. Document History

| Version | Date | Summary of Changes | Reference |
| :--- | :--- | :--- | :--- |
| `0.1` | `2026-12-14` | Initial canonical Level 4 module specification for Entry.Stock. | `812b190c` |
| `0.2` | `2026-12-20` | Audited cross-module inventory and COGS posting rules. | `#227`, `6917cc96` |
| `1.0` | `2026-12-22` | Upgraded to the Entry.ERP Module Specification Standard (16-section target contract, 6-diagram UML suite, metadata table, and Document History). | `2186e19c`, `318babf7` |
| `1.1` | `2026-12-22` | Embedded Daintree v2 SVG wireframe in Section 12 and enriched Section 2.4 with design decisions from completed/active `devdocs/plans/` blueprints. | `main` |
| `1.2` | `2026-12-31` | Added immutable posted-movement compensation, Stock-only reversal and outbox subroles, API-only recovery boundary, explicit Books authority separation, and first-release UI/operational constraints. | `#1202`, `#1211`, ADR-0029, ADR-0035 |
| `1.3` | `2027-01-01` | Documented the correction-specific FIFO/moving-average source-to-issue conservation and final Stock-to-Books Inventory Asset tie-out, including fail-closed reconciliation states. | `#1205 AC-04.7`, `#1036 AC-07.1`, `#1119` |
| `1.4` | `2027-01-02` | Completed action-level route authority, stocktake lifecycle and approval, fractional UoM conversion, immutable warehouse movement history, expired-batch FEFO exclusion, error catalogue and requirement traceability disposition. | `#1036` |
| `1.5` | `2027-01-02` | Documented Payables receiver v2 security-envelope verification and exact `entry.stock` producer-grant enforcement for goods-receipt confirmations. | `#1120` |
| `1.6` | `2027-01-03` | Documented durable Projects material requests, actual issue/return attribution, signed HTTP delivery to Projects, Books COGS reclassification boundary and reconciliation evidence. | `#1116` |


### Stock correction permission boundary

The Stock Movement Reverser may request a Stock business correction only. This authority does not grant `books:journal:create`, `books:journal:approve` or `books:journal:void`. Books independently validates the signed typed event and creates the inverse journal from Books-owned original posting evidence. The Stock user cannot supply journal lines or account directions.

The Stock Outbox Releaser may dispatch/replay eligible immutable outbox events only. Replay preserves the original event payload and idempotency key and cannot alter a posted event or initiate a correction. The two roles are independent and must be separately selectable in the role editor and separately enforced by the Stock API.
