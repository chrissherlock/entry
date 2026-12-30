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
