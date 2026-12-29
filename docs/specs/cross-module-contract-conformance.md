# Cross-Module Contract Conformance Specification

This specification defines Entry's cross-module contract registry, versioned event envelope rules, producer trust boundaries, and CI conformance suite (`#129`).

## 1. Canonical Module Contract Registry

`src/models/shared/cross-module-contracts.js` declares one authoritative contract record for every module registered in `MODULE_ROLE_CATALOG`:

- **`consumer`:** `books` (`POST /api/v1/ledger-events` and `src/models/accounting/commands.js`).
- **`trusted_events`:** `receivables`, `payables`, `leases`, `loans`, `treasury`, `assets`, `projects`, `investments` — each writes business state and its event-queue row atomically inside one SQLite transaction and dispatches through `packages/shared-outbox/index.js`.
- **`hybrid`:** `stock` (core inventory posting currently calls the injected Books ledger facade in-process while consumables use the outbox queue) and `payroll` (durable posting intent currently invokes the injected Books accounting-command service in-process while Leasing acknowledgements use an API-backed outbox). These are mixed business workflows, not an accepted transport pattern; the in-process Books calls violate the API-only module boundary and are tracked by #1110 and #1035. The target is published Books API endpoints for all cross-module commands and queries.
- **`none`:** `tax` (read-only statutory workpaper analytics).

`validateCrossModuleContractRegistry()` enforces 100% parity with `MODULE_ROLE_CATALOG` in CI so no module can be added without declaring its contract.

### 1.1 Module API boundary

The contract registry classifies business interaction types and delivery state; it does not permit direct in-process module calls. Every module-to-module query, command or event ingestion MUST cross the receiver's published API endpoint regardless of whether the caller and receiver share a process. Direct service/router injection, private business implementation imports and routine cross-module database access are prohibited. See ADR-0001, ADR-0003, ADR-0008 and the normative API-only rule in #1104 AC-08 / catalogue §2.2.

## 2. Versioned Event Envelope and Producer Trust

- Every cross-module event envelope must pass `validateEventEnvelope()`: supported `schemaVersion` (`1`, `1.0`, `2`), canonical uppercase `eventType`, valid `sourceSystem` (`entry.*`), stable non-empty `idempotencyKey`, positive `ledgerId`, `YYYY-MM-DD` `effectiveDate`, and plain-object `payload`.
- Caller-supplied trust attributes (`trustedProducer`, `verifiedSignature`, `bypassAuth`) are rejected fail-closed.
- Server-signed HMAC dispatch headers (`signModuleDispatchHeader` / `verifyModuleDispatchHeader` in `packages/shared-config/trusted-url.js`) authenticate producer identity. Callers cannot override reserved signature headers.

## 3. Delivery, Recovery, and Conformance Gate

- **Atomic persistence:** Business mutations and queued event rows commit or roll back inside one `withTransaction` block.
- **Two-identifier acknowledgement:** Books acknowledgements must return both `ledgerEventId` and `journalEntryId`. Malformed acknowledgements never mark an event posted.
- **Permanent vs. transient errors:** Permanent `4xx` rejections move immediately to `dead_letter`. Transient `5xx` and timeout-after-commit failures retry safely using the stable idempotency key without duplicate postings.
- **CI release gate:** `npm run check:compatibility` runs `test/contracts/events/cross-module-conformance.test.js` (including the full Payables adapter lifecycle and deliberate fault-injection tests) alongside `compatibility-matrix-drift.test.js` on every push and pull request.

## 4. Open Module-Specific Follow-Ups

Module-specific gaps remain owned by their dedicated issues and are tracked in `openFollowUps` inside `CROSS_MODULE_CONTRACT_REGISTRY`:

- `#131` (Payroll full accounting lifecycle), `#141` (Stock), `#183` (Receivables negative posting roles), `#232`/`#233` (Projects/Investments deterministic keys), and `#248` (Loan HTTP endpoint permission).


## 5. Business interaction catalogue

The technical module-role registry and event-envelope validator do not, by themselves, define the business meaning or ownership of every cross-module interaction. The canonical business-facing source of truth is now proposed in [`docs/specs/cross-module-interaction-catalogue.md`](cross-module-interaction-catalogue.md), tracked by [#1109](https://github.com/chrissherlock/entry/issues/1109).

The catalogue distinguishes business events, commands, queries, acknowledgements/results and transport/security envelopes. Each interaction must identify its business meaning, producer, consumer, contract owner, required facts, preconditions, producer and receiver responsibilities, authority requirements, idempotency/delivery semantics, outcome and lifecycle.

This technical specification remains authoritative for the technical envelope and conformance behaviour. The catalogue is authoritative for business meaning and interaction ownership. The two must map to one another; neither substitutes for the other. The current catalogue is explicitly incomplete pending the source-backed inventory and reconciliation in #1109.
