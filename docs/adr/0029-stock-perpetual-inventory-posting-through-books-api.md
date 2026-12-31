# ADR-0029: Stock Perpetual Inventory Posting Through the Books API

- **Status:** Accepted design — base posting boundary merged in PR [#1199](https://github.com/chrissherlock/entry/pull/1199); posted-movement compensation implementation tracked by [#1202](https://github.com/chrissherlock/entry/issues/1202); end-to-end integrity/reconciliation acceptance remains open
- **Date:** 2026-12-30
- **Tracking issue:** [#1110 — Make Stock core inventory posting failure-atomic across module and Books databases](https://github.com/chrissherlock/entry/issues/1110)
- **Related ADRs:** ADR-0006 (Control Account Enforcement), ADR-0008 (Cross-Module Domain Ownership), ADR-0010 (Transactional Outbox), ADR-0018 (Shared Outbox Delivery)
- **Related architecture:** [Cross-Module Security Architecture](../specs/cross-module-security-architecture.md); [Trusted Module Posting Authority](../specs/trusted-module-posting-authority.md)

## Context

The core Stock perpetual-inventory purchase, sale/COGS and physical-count paths previously received the Books ledger service and Books SQLite handle in-process. Stock called `ledger.createJournalEntry()` and queried Books' `accounts` table directly while its own operational changes were committed in a separate Stock database transaction. A process or persistence failure could therefore leave a Books journal without the matching Stock movement, or a Stock movement without its journal.

The separate consumables outbox is not the recovery mechanism for these perpetual-inventory operations. It has different domain semantics and remains separately owned.

Two independent SQLite databases cannot participate in one local ACID transaction. The design must make the Stock mutation and its delivery intent atomic in Stock, then make remote Books delivery idempotent and recoverable.

## Decision

1. **No runtime Books service or database injection.** Stock's normal runtime service receives only the Stock database. It must not receive a Books ledger facade, Books database handle, or private Books model. The only retained source-Books database access is the one-time legacy migration path, which is a separately authorised migration operation.
2. **Dedicated ledger-scoped outbox.** Core perpetual-inventory purchase, sale/COGS and count-adjustment operations write their Stock quantity/value projection, immutable movement row and `stock_inventory_outbox` intent in one Stock database transaction. The outbox stores explicit entity and ledger scope, event identity, immutable payload, delivery state, retry/lease data and Books acknowledgement identifiers.
3. **Published Books API only.** A leased dispatcher delivers signed first-party events through `POST /api/v1/ledger-events` using the established Books outbox adapter. It must not call Books model/service functions in-process or write Books tables.
4. **Books owns accounting validation and posting.** Books validates account existence, active state, account types, ledger scope, period locks and control-account ownership, constructs the balanced journal, and commits the ledger event inbox and journal atomically. Stock sends business facts and account references; it never sends arbitrary debit/credit lines.
5. **Separate idempotency identities.** The authenticated Stock command requires an `Idempotency-Key`; Stock stores a payload hash and the original operation response so a repeated request cannot create another movement. The outbox uses a stable delivery key derived from the persisted movement identity. Books independently deduplicates that immutable delivery key and returns the original event and journal identifiers after a lost acknowledgement.
6. **Recoverable eventual consistency, not cross-database ACID.** The Stock operational mutation and outbox intent commit together. Books delivery may be pending while the outbox retries; successful delivery and the Stock acknowledgement projection are persisted under the outbox lease. Permanent rejection is visible as a dead-lettered movement/outbox exception and requires explicit correction/replay or business compensation. The system must never report a pending or dead-lettered movement as financially posted.
7. **Authenticated dispatch and actor context.** Immediate delivery uses the authenticated request context; explicit recovery uses an authenticated Stock dispatch request. Credentials are not stored in the outbox. Initiating-principal provenance and retry-actor semantics must conform to the cross-module provenance/security decisions in #1102/#1103/#1104; a retrying operator must not be silently represented as the original business initiator.
8. **Consumables remain separate.** Existing `stock_outbox` consumables events and their dispatcher are not repurposed, renamed or treated as the core perpetual-inventory contract.

## Event contracts

The Stock producer emits only structured event facts:

| Event | Books-owned journal effect |
|---|---|
| `STOCK_INVENTORY_PURCHASED` | Dr Stock inventory asset; Cr the validated cash/bank or payable offset |
| `STOCK_INVENTORY_SOLD` | Dr the validated COGS expense; Cr Stock inventory asset |
| `STOCK_INVENTORY_COUNT_ADJUSTED` | Decrease: Dr shrinkage/COGS expense, Cr inventory asset. Increase: Dr inventory asset, Cr shrinkage/COGS expense. |

Each event carries the positive integer-cent amount, relevant account IDs, source movement identity and operation facts. Raw journal lines are forbidden. Books' fixed event handlers validate the account types and let the existing journal service enforce control-account ownership.

| Event | Required payload fields |
|---|---|
| `STOCK_INVENTORY_PURCHASED` | `movementId`, `itemId`, `sku`, `quantity`, `unitCostCents`, `amountCents`, `inventoryAccountId`, `offsetAccountId` |
| `STOCK_INVENTORY_SOLD` | `movementId`, `itemId`, `sku`, `quantity`, `amountCents`, `costingMethod`, `cogsAccountId`, `inventoryAccountId` |
| `STOCK_INVENTORY_COUNT_ADJUSTED` | `movementId`, `itemId`, `sku`, `quantityDelta`, `adjustmentDirection` (`increase` or `decrease`), `amountCents`, `shrinkageAccountId`, `inventoryAccountId` |

The Books receiver must reject malformed or non-positive amounts, invalid direction values, missing/inactive/wrong-type accounts, wrong ledger/entity scope, and any account ownership violation. It must not accept caller-supplied journal lines or substitute an unrelated account silently.

## Canonical API request and acknowledgement

The dispatcher sends one immutable request to `POST /api/v1/ledger-events`.

| Element | Required content / responsibility |
|---|---|
| `Idempotency-Key` | Stable Books delivery key derived from the persisted Stock movement; never regenerated on retry or replay. |
| `X-Entry-Module-Auth` | Signed producer identity for `entry.stock`; proves the technical producer, not the initiating human. |
| `X-Entry-Provenance-Auth` | Signed, write-once initiating-principal envelope from the Stock outbox row; Books verifies it independently of producer authentication. |
| `X-Entity-Id`, `X-Ledger-Id` | Explicit delivery scope; Books independently validates the body scope against authenticated context and ledger ownership. |
| `eventType` | One of `STOCK_INVENTORY_PURCHASED`, `STOCK_INVENTORY_SOLD`, or `STOCK_INVENTORY_COUNT_ADJUSTED`. |
| `sourceSystem` | Canonical Stock producer identity. |
| `entityId`, `ledgerId` | Entity and ledger scope persisted with the Stock movement/outbox event. |
| `effectiveDate`, `externalRef`, `description` | Immutable posting metadata persisted in the outbox. |
| `payload` | The event-specific business facts in the event-contract table above; arbitrary journal lines are forbidden. |
| `provenance` | Normalized initiating actor, source action/record/event references and initiation timestamp, covered by the signed provenance header. |

A successful Books response must contain positive integer `eventId` and `journalEntryId` values. `idempotentReplay` indicates whether Books returned an existing result for the same immutable request. The dispatcher persists both identifiers before marking the Stock movement posted. A response without both identifiers is not an acknowledgement.

Books stores the initiating actor fields separately from `dispatcher_actor_id`. A retry or recovery operator is therefore never substituted for the original business initiator. The Stock outbox retains the original provenance envelope unchanged; replay history separately records the operator, reason and timestamp for each recovery action.

## Posting and recovery sequence

```mermaid
sequenceDiagram
    actor Operator
    participant Stock as Stock API
    participant SDB as Stock database
    participant Dispatch as Shared outbox dispatcher
    participant Books as Books API
    participant BDB as Books database

    Operator->>Stock: Purchase / sale / count + Idempotency-Key
    Stock->>SDB: BEGIN; update inventory; insert movement, command result, outbox and provenance
    SDB-->>Stock: COMMIT
    Stock->>Dispatch: Deliver pending Stock event
    Dispatch->>SDB: Claim event lease
    Dispatch->>Books: POST /api/v1/ledger-events + signed producer and provenance headers
    Books->>BDB: Verify identity/provenance; validate scope and accounts; deduplicate; post journal and inbox
    BDB-->>Books: Commit eventId and journalEntryId
    Books-->>Dispatch: 200/201 acknowledgement
    Dispatch->>SDB: Persist Books identifiers; mark outbox and movement posted

    alt Books commits but acknowledgement is lost
        Dispatch->>SDB: Retain retryable event after lease expiry
        Dispatch->>Books: Retry exact immutable payload and delivery key
        Books->>BDB: Resolve existing idempotency record
        BDB-->>Books: Return original eventId and journalEntryId
        Books-->>Dispatch: Idempotent acknowledgement
        Dispatch->>SDB: Persist original identifiers; mark posted
    else Permanent Books rejection
        Books-->>Dispatch: Permanent 4xx rejection
        Dispatch->>SDB: Mark event and movement dead-lettered
        Operator->>Stock: Authorized replay/correction with reason
        Stock->>SDB: Append replay history; preserve original payload, key and provenance
    end
```

## Failure and recovery semantics

| Failure point | Required outcome |
|---|---|
| Before Stock transaction commit | Stock projection, movement and outbox intent all roll back |
| After Stock commit, before delivery | Movement remains visibly pending; immutable outbox row is retryable |
| Books rejects a request permanently | Outbox and movement become dead-lettered; no journal acknowledgement is fabricated |
| Books commits but response is lost | Retry the exact event with the same delivery idempotency key; Books returns the original event/journal IDs |
| Books acknowledges but Stock acknowledgement write fails | Outbox lease is not marked posted; retry obtains the same Books IDs and persists the local acknowledgement |
| Process exits during delivery | Lease expiry and the shared dispatcher recovery path make the row eligible again |
| Duplicate Stock HTTP request | Same key and same payload return the original result; same key with a different payload returns conflict |

## Posted-event correction and reversal contract

Retry, rejected-event correction and posted-event reversal are three different operations and MUST remain distinct:

| Operation | Original Books outcome | Permitted behaviour |
|---|---|---|
| Delivery retry | Unknown/transient, or Books may already have committed | Re-send the exact original immutable payload and delivery idempotency key. Books returns the original event/journal IDs. No new business movement or journal is created. |
| Rejected-event correction | Books has durably rejected the original; no journal exists | Create a new linked correction event with a new delivery key and preserve the rejected original unchanged. The existing outbox correction/replay rules govern this path. |
| Posted-event reversal | Books has acknowledged a journal | Create a new Stock-owned compensating movement and a new typed Books event. Preserve the original movement, outbox payload, Books event and journal; link the compensation to the original. Never replay or mutate the posted event. |

### Canonical posted-event compensation

- Stock exposes an authenticated, permission-checked correction/reversal command with a required `Idempotency-Key` and mandatory reason. The command is scoped to the authenticated entity and ledger.
- The request identifies the original Stock movement and its acknowledged Books event/journal. Stock verifies that the original movement is `posted`, the original outbox row is `posted`, and both persisted Books identifiers are present and consistent.
- Stock creates one append-only correction relationship, one compensating inventory movement and one new `stock_inventory_outbox` row in the same Stock transaction. The original movement/outbox/event/journal are never overwritten or deleted.
- The compensating event is `STOCK_INVENTORY_MOVEMENT_REVERSED`, signed by the same Stock module instance. Its payload contains the original movement ID, original Books ledger-event ID, original Books journal-entry ID, new compensating movement ID, original event type, correction reason and exact source references. It does not contain caller-supplied debit/credit lines.
- Books independently verifies the signed producer and both provenance envelopes. The original inbox event must have verified initiating-principal provenance and the expected Stock purchase/sale/count source action and movement/outbox references. The correcting event must have verified provenance with `sourceActionRef = stock.inventory.movement_reverse`, `sourceRecordRef` identifying the compensating movement and a Stock outbox event reference. Books then verifies exact entity/ledger scope; the same canonical `entry.stock` producer and module-GUID value (including the empty value for valid single-database deployments) as the original; that the original inbox event is a supported Stock perpetual-inventory event; that its external reference identifies the supplied original movement; that the original journal is a `SUBLEDGER_API` journal from that Stock instance; that it is not already reversed; and that the reversal request is unique.
- Books derives the reversal exclusively from the original journal's persisted lines, swapping every debit and credit. It uses the existing Books reversal machinery and control-account ownership validation in the trusted `SUBLEDGER_API` channel. The initiating correcting actor is retained on the reversal journal/inbox provenance; the dispatcher remains separately attributed.
- Books atomically creates the immutable reversal journal and links it to the original journal, records the new ledger-event inbox result, and records a unique original-event/original-journal compensation relationship. A second reversal, a mismatched source, or a conflicting idempotency payload is a permanent conflict.
- Reversal posting date is explicit, cannot precede the original movement/effective date, and must pass Books period-lock checks. The workflow does not silently move a date into an open period. If the original journal contains a line reconciled in a completed bank reconciliation, automatic reversal is rejected; the relevant reconciliation must be reopened or a separately authorised correcting adjustment process must be used.
- A successful Books acknowledgement returns the new event and reversal journal IDs. Stock persists both IDs and marks only the compensating movement/outbox as posted. The original Stock movement remains immutable history and gains a durable `reversed_by_movement_id`/correction relationship rather than being rewritten as though it never occurred.

### Costing evidence and safe eligibility

A reversal must restore the operational quantity and valuation deterministically, not merely negate a journal:

- Each new original movement persists immutable before/after costing snapshots: quantity, integer-cent total valuation, unit cost and exact FIFO layer array. The initial latest-movement-only eligibility rule means the complete after-state can be checked and the exact before-state restored without guessing a historical FIFO allocation.
- New FIFO receipts also persist normalized immutable source-linked rows in `stock_inventory_fifo_layers`; each new FIFO sale or count-shrinkage issue persists ordered exact layer/quantity/carrying-amount rows in `stock_inventory_fifo_allocations`. The current item `fifo_layers_json` is only a live balance projection and must not be used as a substitute for issue allocation history.
- Every new perpetual-inventory purchase, sale and count-adjustment movement stores versioned immutable `replay_facts_json` containing the costing method, effective date, signed quantity and cost facts, source action, operation-specific inputs and FIFO receipt/allocation references. Movement ID is the immutable recorded-application sequence; effective date is retained separately because commands may be entered with backdated dates. The facts are sufficient to reproduce the applied movement sequence without relying on mutable item state or caller-supplied data.
- Legacy movements and unlinked legacy FIFO layers are not assigned guessed source identities. Missing, malformed or inconsistent replay evidence causes historical replay/issue consumption to fail closed until a separately reviewed rebuild or migration provides authoritative evidence.
- The initial automatic reversal implementation is deliberately limited to the latest movement for the item. The current item quantity, integer-cent valuation, unit cost and FIFO layers must exactly equal that movement's persisted after-state; the compensating transaction restores its exact before-state. Any later movement, changed costing state or missing/invalid snapshot causes a fail-closed rejection. It must not guess a layer allocation or silently rewrite subsequent movements. Broader reversal across later activity requires a separately specified cost-allocation/compensation model.
- A legacy movement without the required persisted costing evidence is not automatically reversible. It remains available for an explicitly reviewed, separately recorded manual correction path; the system must fail closed and explain why it cannot safely derive a compensation.
- A movement can be reversed at most once. Corrections are serialized per original movement and item; concurrent requests with the same key/payload return the original correction result, while conflicting payloads or a second distinct correction are rejected.

### Required recovery invariants

1. Failure before the Stock transaction commits leaves no correction, compensating movement or outbox intent.
2. Failure after Stock commit leaves one durable pending compensation event and one compensating movement; the original remains unchanged.
3. Books commit followed by lost HTTP acknowledgement is recovered by retrying the exact immutable compensation event and key; Books returns the same reversal IDs.
4. Stock acknowledgement failure does not create another reversal; the Books uniqueness constraint and idempotency key return the original result.
5. The correcting actor and reason are immutable; original initiating actor, correcting actor and dispatcher/replayer identities remain separate.
6. Retry of the original posted event is rejected; the only supported posted correction is the linked compensating business event.

Implementation is tracked by [#1202](https://github.com/chrissherlock/entry/issues/1202), a child of #1110. Its AC-01 contract gate must be verified before implementation. The end-to-end acceptance under #1110 also remains dependent on Stock-owned valuation scope/correctness in #1036 AC-07.1 and the Books bridge/query work in #1119.

### AC-02.1–AC-02.11 deterministic replay implementation and verification (PR #1216)

The AC-02.1 implementation adds a pure, read-only replay engine over validated replay_facts_json and immutable movement IDs. It does not change this ADR's append-only correction model and does not enable a posted-event correction by itself.

1. Replay order is strictly increasing immutable movement ID, which represents recorded application sequence. Effective dates remain facts for reporting and period policy; they do not reorder the operational costing replay.
2. FIFO replay reconstructs source-linked receipt layers, consumes the oldest available layer for each issue, recalculates ordered layer allocations and carrying amounts, and returns the remaining layer projection. The existing per-layer integer-cent rounding and final-depletion residual rule are applied deterministically.
3. Moving weighted-average replay recalculates carrying value and quantity after each receipt, then prices each issue at the moving average immediately before that issue. Full depletion absorbs the final cent residual so the carrying value returns to zero.
4. A historical correction preview applies a validated in-memory override to one original movement and replays every later movement. It returns each affected issue's immutable posted amount, recalculated amount and signed cent delta, together with the ending quantity/value. A changed receipt price or quantity can therefore alter later FIFO allocations or moving-average issue costs without rewriting the original facts.
5. Replay rejects missing/malformed evidence, a costing-method mismatch, a non-monotonic movement sequence, a negative balance, an unfulfillable downstream issue, invalid reversal lineage or a FIFO layer/value reconciliation failure. It does not invent legacy layers or allocations.
6. The normal replay operation also compares the reconstructed ending quantity, value and FIFO layer identities/quantities/costs against the current Stock item projection. A mismatch is a conflict, not an invitation to repair or overwrite either side automatically.
7. Replay is a calculation only. It does not mutate Stock movements, snapshots, replay facts, normalized FIFO layer/allocation rows, outbox events, Books inbox events or journals. AC-03.1 owns the typed STOCK_INVENTORY_COST_REVALUED event, independent Books validation, compensating journal and delivery/recovery lifecycle.

The implementation and focused fixtures are in [PR #1216](https://github.com/chrissherlock/entry/pull/1216). The implementation head `993ad63` passed the focused replay unit and service-integration tests (23/23), Stock specialist suite (78/78), cross-module contract suite (85/85), compatibility gate (13/13), Books & Accounting suite (196/196), dedicated accounting gate (8/8), and full `npm test` suite (1,750 passed, 0 failed, 7 skipped). Full PR CI run [#52953715801](https://github.com/chrissherlock/entry/actions/runs/52953715801) passed 22/22 jobs. The full-depletion FIFO reversal regression is included. This is still a read-only replay/preview capability: it does not enable historical correction dispatch or Books compensation, which remain AC-03 and later work.


## Consequences

- Stock no longer knows or reads Books account names/codes at runtime. Books is the final authority for account existence, type, active state and ownership. Invalid account references are rejected at the Books boundary and become visible delivery exceptions.
- Stock and Books may be temporarily out of sync while a durable event is pending. This is explicit and recoverable, not a claim of cross-database atomic commit.
- The control-balance reconciliation path must account for pending/dead-lettered Stock movements and must not silently present them as fully posted.
- The initiating human/integration actor remains a separate concern from the signed module producer identity. The #1102/#1103/#1104 provenance and trust contracts remain authoritative.

## Rejected alternatives

- **Keep direct in-process Books calls and wrap both operations in Stock's transaction:** rejected because a Stock transaction cannot atomically commit Books' separate SQLite database.
- **Use a direct HTTP call after mutating Stock without an outbox:** rejected because a process crash or lost response can strand an unidentifiable cross-database outcome.
- **Reuse the consumables outbox/events:** rejected because consumables and perpetual inventory have different operational facts, cost semantics and Books posting contracts.
- **Send arbitrary journal lines from Stock:** rejected because Books must own journal construction and control-account enforcement.
- **Use `journal.post_external` with caller-supplied lines:** rejected because it is a general command requiring `journal.create` and would weaken the trusted module event boundary for Stock control-account postings.

## Implementation and acceptance

Base posting-boundary implementation is tracked by #1110 and merged in PR #1199. Posted-event compensation is tracked by child issue #1202. This ADR is not accepted as fully implemented until the Stock and Books compensation paths, costing evidence, API delivery, retry/recovery, fault injection, reconciliation and initiating-principal evidence have all been verified and the dependent specifications updated.


## Posted movement correction and reversal contract

This section governs a correction to a Stock perpetual-inventory movement after Books has acknowledged and posted its original event. It is distinct from dead-letter replay and from correction of a request that Books has not posted.

### Non-negotiable invariants

1. **Append-only history.** A posted Stock movement, its outbox event, Books inbox event and Books journal are immutable. No correction may edit/delete the original payload, movement quantity/value, provenance, delivery key, acknowledgement IDs or journal.
2. **Replay is not correction.** Replay is permitted only for an unchanged immutable event that has not been acknowledged as posted. A posted event cannot be replayed, re-keyed or resent as a new posting.
3. **Linked compensation.** A correction begins with a new Stock compensating movement that exactly reverses the original movement's quantity and carrying-value effect. The compensation is a new movement and a new Books event, linked to the original Stock movement and original Books event/journal. The original remains visible and posted.
4. **Correction means reverse then replace.** Where the business intent is to replace the original with different facts, the workflow consists of (a) the exact linked reversal and (b) a separately authorised replacement movement with its own identity, idempotency key, payload, provenance and Books acknowledgement. The replacement must not be emitted until the reversal has been durably acknowledged by Books. There is no in-place edit or combined opaque mutation.
5. **Single reversal.** An original posted movement may have at most one successful full reversal. Enforce this with a database uniqueness invariant scoped to entity, ledger and original movement, plus a transactional state check. Partial reversal is not part of this contract; it requires a separately specified allocation model.
6. **Books owns journal compensation.** Stock sends a typed business reversal fact referencing the original source movement and Books event/journal identifiers. It does not send journal lines. Books verifies that the original is a Stock-owned posted event, is in the same entity/ledger, is not already reversed, and that the reversing event's amount, currency and account-role mapping are consistent with the original posting. Books constructs the immutable reversing journal under the existing control-account and period-lock rules.
7. **No generic journal void bypass.** Stock must not call a generic journal void endpoint or use a privileged manual override to reverse a subledger-owned control-account posting. The reversal is a typed Stock domain event handled by Books' trusted module event receiver.
8. **Independent identity and audit.** The reversal has its own initiating principal, action timestamp, source action/record/event references and delivery idempotency key. It also carries a durable parent reference to the original event. The original initiating actor is not copied as the reversal initiator; the dispatcher/replayer is not substituted for either business actor.
9. **Idempotency and concurrency.** Repeated requests with the same command key and payload return the same reversal result. Reuse of a key with a different payload conflicts. Concurrent attempts to reverse the same original movement must yield exactly one accepted reversal; all others receive a stable already-reversed conflict. A lost Books acknowledgement is recovered by retrying the exact same immutable reversal event and delivery key.
10. **Period controls.** Books applies the effective date and period-lock policy to the reversal. A locked/closed period rejection remains a visible dead-lettered outcome. The system must not silently change the date, reopen a period, use an override or post into a later period. Any permitted period adjustment requires an explicit separately authorised Books control workflow and a newly linked immutable correction event with reason and provenance.
11. **Pending/failed compensation.** Until Books acknowledges the reversal, Stock must expose the correction as pending or failed and must not present the original as reversed or release a replacement movement. After acknowledgement, Stock records the Books event/journal IDs and atomically finalises the reversal state. If Books commits but the response is lost, idempotent retry returns the original IDs.
12. **Reconciliation lineage.** Stock-to-Books reconciliation must report the original and compensating movements separately and pair them through durable source/Books references. The net balance must be computed from the immutable movement chain; missing, duplicate, mismatched or unacknowledged compensation is an exception, never an in-balance zero.

### Accounting-framework alignment

The costing policy implements the permitted inventory cost formulas in **IAS 2 / AASB 102**: FIFO and weighted average for ordinarily interchangeable inventory. Entry's weighted-average implementation is the **perpetual moving-average** form, recalculated as receipts enter the inventory sequence; it is not a periodic end-of-period average. IAS 2 / AASB 102 defines the cost formula, while the replay and compensating-event mechanics below define how Entry preserves immutable posted history when a source movement is corrected. Any material prior-period error or reporting adjustment remains subject to **IAS 8 / AASB 108** and the entity's authorised accounting policy; the Stock costing engine cannot override that treatment.

### Costing-method rules for posted movement correction

A full reversal is not permission to subtract the original movement's stored amount from the current item balance. The costing method must be replayed from the original movement's position in the item's effective movement sequence, and all resulting effects must remain append-only. The replay is a deterministic calculation over immutable source movements; it does not rewrite an already posted movement, outbox event, Books event or journal.

#### Common correction rules

1. Corrections are evaluated within the original item's entity, ledger and costing-method history. The effective-date ordering and deterministic tie-breaker for movements must be stable and persisted; a correction must not silently reorder unrelated movements.
2. Reconstruct the costing state immediately before the original movement, apply the proposed inverse/corrected facts, then replay every subsequent movement for that item in sequence.
3. Validate every replayed issue/dispatch against available quantity and value. If the corrected history would make any later issue impossible (including negative quantity or an unavailable FIFO layer), reject the correction until the affected downstream movements have been separately reversed/corrected in a valid sequence. Never manufacture negative stock or zero-cost stock to make replay pass.
4. When a downstream issue has a later posted reversal, replay the issue using corrected historical costs and restore the reversal from that issue's recalculated replay result, not its immutable pre-correction cost/allocation snapshot. The issue/reversal pair must remain net zero in replayed quantity and carrying value. The original issue and reversal evidence remain immutable, and a reversed issue is not an active downstream cost-revaluation candidate. Replay must verify the reversal movement, correction relationship and outbox are all posted, with positive matching Books event/journal acknowledgement IDs; a pending, dead-lettered or mismatched reversal fails closed.
5. Compare each replayed movement's recalculated cost effect with the immutable amount already posted. Preserve the original posting and emit linked, append-only valuation/COGS compensation events for each changed downstream financial effect, plus any resulting on-hand inventory valuation delta. Books constructs the compensating journals from typed Stock facts; Stock never sends journal lines.
6. Do not mark the original reversal complete, or release a replacement transaction, until the complete set of required compensation events is durably accepted by Books. A partial set remains pending/failed and is visible as an exception.
7. Preserve links among the original movement, reversal/correction command, affected downstream movements, valuation adjustments, Books events and journals. Reconciliation reports the gross immutable entries and their linked net effect.
8. Use integer minor units and the existing deterministic rounding policy at every movement boundary. Replaying the sequence must be deterministic and reproduce the same cents on repeated execution. Any rounding residual is assigned only by the documented method rule; it must not be silently discarded.

#### FIFO (first-in, first-out)

- Each receipt creates an immutable cost layer identified by its source movement, with original quantity and unit cost/landed-cost basis.
- Each issue records the exact layer allocations consumed (layer identity, quantity and carrying amount), not merely a blended movement total. Those allocations are required audit data and must be immutable.
- A receipt reversal removes the unconsumed remainder of its original layer and replays later layer allocations from the correction point. A price/basis correction re-costs only the downstream issues that consumed that layer, together with any remaining quantity in that layer.
- If the original layer has already been consumed, its reversal/correction is not performed by pretending the layer still exists. Replay must calculate whether later issues can be fulfilled from the remaining eligible layers. If not, reject until the affected issues are reversed/corrected.
- Recalculated COGS differences for affected issues and the on-hand inventory valuation difference are recorded as separate linked compensating financial effects. The historical allocations and posted journals remain unchanged.
- A reversal of an issue restores the exact layer quantities and the carrying amounts recalculated for that issue in the current replay; it does not restore stale pre-correction carrying amounts or create a new receipt layer at today's cost.

#### Moving weighted-average (perpetual weighted average)

- After each receipt, calculate the moving average from the total carrying value and quantity immediately before the receipt plus the receipt's capitalised cost and quantity. Each subsequent issue is costed at the moving average in force immediately before that issue.
- A correction to a receipt or issue requires replaying the moving-average calculation from that point through every subsequent movement for the item. Do not reverse an old receipt by subtracting its original cost from today's balance, and do not value the correction using today's average.
- Recalculate each subsequent issue's cost using the corrected moving average. Compare it with the immutable amount originally posted and emit a separate linked COGS/inventory valuation compensation for the difference. Also record any difference in the ending on-hand inventory valuation.
- If replay makes a later issue exceed available quantity, reject the correction until the affected issue chain is corrected. If only costs change, keep the original issues and journals immutable and post the calculated delta through compensating events.
- Apply the existing symmetric half-away-from-zero rounding rule at each movement boundary. When quantity reaches zero, absorb the final-unit rounding remainder so the inventory carrying value returns to exactly zero cents. Replaying the same movement sequence must produce identical results.
- A reversal of an issue restores the exact quantity and carrying-value effect of that issue as recalculated in the current replay; it is not priced at the current average or restored from stale pre-correction carrying amounts.

#### Period and reporting treatment

The costing replay determines the operational and subledger valuation effects; it does not override Books' accounting-period controls. Books must apply the original and compensating events' effective dates and period-lock rules. A correction affecting a closed/prior reporting period must follow the applicable accounting policy and authorised prior-period correction workflow; it must not silently backdate, shift to the current period or bypass a lock. Material prior-period error treatment is governed by the applicable reporting framework and accounting policy, not by the Stock costing algorithm.

### Canonical reversal event

The Books receiver contract will add a dedicated event type, `STOCK_INVENTORY_MOVEMENT_REVERSED`. Its minimum business payload is:

| Field | Requirement |
|---|---|
| `originalMovementId` | Positive Stock movement ID being fully reversed. |
| `originalBooksEventId` | Books event ID acknowledged for the original movement. |
| `originalJournalEntryId` | Books journal ID acknowledged for the original movement. |
| `reversalMovementId` | New Stock movement ID representing the exact inverse. |
| `originalEventType` | One of the three supported original Stock perpetual-inventory event types. |
| `amountCents` | Exact positive integer-cent carrying value reversed. |
| `quantity` | Exact original quantity magnitude; direction is derived from and validated against the original event. |
| `parentEventRef` | Durable link to the original source/Books event; not a trace ID. |
| `reason` | Required human-readable business reason, 10–1000 characters. |

The authenticated Books receiver must load the original trusted event/journal and validate all original facts; it must not trust Stock-supplied account IDs or journal lines as proof of the original posting. If the Books inbox does not retain enough immutable original event facts to validate the reversal, that receiver-side persistence must be added before the event is enabled.



### Costing replay adjustment event

Where replay changes the carrying cost of an active, unreversed downstream issue that has already been posted, Stock emits one separate typed `STOCK_INVENTORY_COST_REVALUED` v1 event for that affected issue movement. The corrected source movement itself is not a downstream issue and is handled by its own reverse-and-replace workflow. This event records the difference between the immutable posted issue cost and the recalculated cost; the original affected issue event and journal remain unchanged.

The canonical v1 payload is defined by [#1205 AC-03.1](https://github.com/chrissherlock/entry/issues/1205) and schema `entry://schemas/books/ledger-event/stock.inventory.cost.revalued/v1`:

| Field | Requirement |
|---|---|
| `correctionId` | Positive immutable Stock correction identity. |
| `replayId` | UUID identifying the deterministic replay run. |
| `itemId` | Positive Stock item identity. |
| `correctedMovementId` | Immutable source movement being corrected. |
| `affectedIssueMovementId` | One active, unreversed posted downstream issue whose cost changed. |
| `correctedMovementBooksEventId` / `correctedMovementJournalEntryId` | Original Books event and journal for the corrected source movement. |
| `affectedIssueBooksEventId` / `affectedIssueJournalEntryId` | Original Books event and journal for the affected issue. |
| `correctedMovementEventType` | Original source event type: purchase, sale or count adjustment. |
| `affectedIssueEventType` | Original issue event type: sale or count adjustment. |
| `costingMethod` | `fifo` or `weighted_average`; must match the item's immutable costing method. |
| `recordedCostCents` / `recalculatedCostCents` | Non-negative integer-cent amounts for the affected issue. |
| `costDeltaCents` | Signed integer-cent difference, exactly `recalculatedCostCents - recordedCostCents`; zero is forbidden. |

All amounts are in the authenticated Books ledger's functional currency. Currency is deliberately absent from the payload: Books derives it from the resolved ledger, and Stock must not guess it from module defaults or accept a caller-supplied assertion. The envelope idempotency key is exactly `stock:cost-revalue:<correctionId>:<replayId>:<affectedIssueMovementId>`. Entity, ledger and Stock module-instance identity come from authenticated Books request context and signed producer proof, not payload claims. Before a fact is constructed, Stock resolves each original posting from exactly one acknowledged `stock_inventory_outbox` row and the immutable movement journal reference. The movement and outbox must both be `posted`, the outbox event type must match the immutable replay event type, the outbox entity must match the Stock entity context, the movement must belong to the resolved item/ledger, the Books event/journal IDs must be positive, and the outbox journal ID must equal the movement journal ID. Missing, duplicate or inconsistent evidence fails closed; Stock does not query the Books database.

Books must load both original trusted event/journal pairs, verify Stock source identity, entity/ledger, costing method, original affected-issue amount and exact signed delta, and construct the balanced compensating journal using the original issue event's validated account roles. Stock must not provide journal lines or choose a different account mapping. Duplicate adjustment events are idempotent; the same affected issue and correction/replay lineage cannot be adjusted twice. Reconciliation must pair the original posting and every adjustment separately.

#### AC-03.2 Stock-side fact derivation and conservation

Stock derives the v1 facts from immutable movement evidence and the baseline/corrected deterministic replay outputs. The derivation is read-only and requires the caller's durable correction ID and replay UUID; it does not allocate an ID, persist an event, enqueue delivery or contact Books.

Original posting lineage is resolved through the canonical Stock lineage resolver defined by AC-01. That resolver requires exactly one acknowledged outbox row for the corrected source and each affected issue, verifies entity/item/ledger scope, requires movement and outbox status `posted`, matches the outbox event type to immutable replay facts, requires positive Books event/journal IDs and requires the outbox journal ID to equal the movement's persisted journal ID. Missing, duplicate or inconsistent evidence fails closed.

The corrected source movement itself, movements before it, reversed issues and zero-delta issues never produce revaluation facts. Only active, unreversed, already-posted downstream issues with a non-zero delta produce one fact each. An unposted issue does not produce a Books fact; its replayed issue delta still participates in aggregate conservation. Reversed issue/reversal pairs are netted by the replay engine and do not become active issue facts.

Each fact carries the exact canonical v1 payload and idempotency key. The signed amount is always `recalculatedCostCents - recordedCostCents`: positive means the posted issue cost increases; negative means it decreases. Facts are returned in immutable movement-ID order, so repeated derivation from identical inputs is deterministic.

For both FIFO and perpetual moving weighted average, Stock proves the following integer-cent conservation identity before returning any facts:

`sum(all downstream active issue cost deltas) + ending inventory value delta = sign(corrected source quantity delta) × corrected source movement cost delta`.

The sum includes all active downstream issue deltas from replay, including unposted issues, because those movements still affect the ending Stock valuation. The returned Books facts remain limited to changed, posted issues. FIFO layer allocation and moving-average rounding are already resolved by the costing replay; the derivation layer does not recalculate either method or round the resulting deltas. Any non-integer-cent input, inconsistent lineage, duplicate issue result or conservation mismatch fails closed. This boundary implements #1205 AC-03.2; immutable event persistence and delivery remain AC-03.3.

### State and sequencing

- Original Stock movement: `posted` → remains `posted` and immutable.
- Reversal Stock movement: new row, `pending` → `posted` only after Books acknowledgement; permanent rejection remains visibly `dead_letter`.
- Original reversal marker: append-only linked status/reference, set only in the same Stock transaction that persists the acknowledged reversal identifiers; uniqueness prevents a second accepted reversal.
- Replacement movement: may be created only after the reversal is acknowledged. It has a new movement ID, command idempotency key, outbox delivery key and initiating-principal envelope.
- A pending/dead-lettered reversal blocks the replacement. Recovery of a reversal reuses its original immutable payload/key; it never creates a second reversal event.

### Explicitly unsupported in this version

Partial reversals, netted corrections, multiple reversals of one original, cross-ledger/entity corrections, changing the original effective date in place, retroactive bypass of closed periods, and corrections that cannot reproduce the exact original quantity/value effect are rejected and require a separately approved contract.

### Stock-to-Books final control-balance reconciliation — #1205 AC-04.7

A historical correction is not reconciled merely because its revaluation events were accepted. After the corrected source-movement contribution and every affected-issue compensation journal are durably posted, Books must compare its `INVENTORY_ASSET` control-account balance with the Stock `GET /api/v1/reconciliation/control-balances` response for the same entity, ledger, module instance and as-of date.

For each costing method, Stock proves in integer cents:

`sum(all downstream active issue cost deltas) + ending inventory value delta = corrected source movement cost contribution`.

Books posts the source-movement correction contribution and the signed issue-cost compensations. Therefore the resulting Inventory Asset GL change is:

`source movement cost contribution − sum(downstream issue cost deltas) = ending inventory value delta`.

The final Books GL balance must equal the final Stock `INVENTORY_ASSET` subledger balance exactly. FIFO and perpetual moving weighted average are verified independently; one method's proof cannot stand in for the other. The Stock endpoint's own replay/projection validation, exact ledger/entity scope and unsupported-as-of fail-closed behaviour remain prerequisites to accepting its response.

A missing response, stale as-of date, wrong module key/GUID, wrong ledger, unavailable endpoint, invalid ownership or non-zero cent variance is not reconciled. Nor does a matching balance complete a correction whose revaluation batch/outbox still has pending, rejected or dead-lettered work. Books' `overallStatus` and Stock's correction-operation state must both be terminal and acceptable before the correction is reported complete. The Books API-only bridge is defined by #1119; the Stock balance source is defined by #1036 AC-07.1.
