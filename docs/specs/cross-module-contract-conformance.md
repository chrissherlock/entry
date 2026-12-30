# Cross-Module Contract Conformance Specification

This specification defines Entry's cross-module contract registry, versioned event envelope rules, producer trust boundaries, and CI conformance suite (`#129`).

## 1. Canonical Module Contract Registry

`src/models/shared/cross-module-contracts.js` declares one authoritative contract record for every module registered in `MODULE_ROLE_CATALOG`:

- **`consumer`:** `books` (`POST /api/v1/ledger-events` and `src/models/accounting/commands.js`).
- **`trusted_events`:** `receivables`, `payables`, `leases`, `loans`, `treasury`, `assets`, `projects`, `investments` — each writes business state and its event-queue row atomically inside one SQLite transaction and dispatches through `packages/shared-outbox/index.js`.
- **`hybrid`:** `stock` (direct Books inventory command + consumables queue) and `payroll` (durable Books posting command + Leasing acknowledgement queue).
- **`none`:** `tax` (read-only statutory workpaper analytics).

`validateCrossModuleContractRegistry()` enforces 100% parity with `MODULE_ROLE_CATALOG` in CI so no module can be added without declaring its contract.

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


## 5. Relationship to the business interaction catalogue

`docs/specs/cross-module-interaction-catalogue.md` is authoritative for business meaning, interaction type, contract ownership, required business facts, producer/receiver obligations and observable business outcomes. This conformance specification is subordinate: it defines technical envelope, trust-proof and delivery checks for catalogue entries; it MUST NOT redefine their business meaning or replace their producer/receiver responsibility matrix.

For every technical registry record and conformance test, maintain a link to the canonical `interactionId` (or an explicit **unmapped** disposition pending catalogue reconciliation). A coarse module role such as `trusted_events`, `hybrid` or `consumer` is not itself a business contract and MUST NOT be used as evidence that all interactions for that module are conformant.

Technical conformance is evaluated in addition to, not instead of, business-contract conformance:

- **Envelope validation** checks transport shape and supported envelope version; it does not prove the business facts are true or complete.
- **Producer trust proof** authenticates the technical producer under the applicable security architecture; it does not by itself identify the initiating human or prove delegated authority. Refer to #1104 and #1102.
- **Receiver enforcement** must validate the requested operation and resource scope, independently validate business facts and preconditions, and record its own decision. A shared HMAC or successful dispatch is not a substitute.
- **Idempotency and delivery** must implement the business contract's key scope, payload-conflict, ordering, acknowledgement and recovery rules. Generic transport defaults cannot silently weaken the catalogue contract.
- **Acknowledgements** must distinguish transport receipt, business acceptance, committed receiver effect and any later settlement/reconciliation fact.
- **Registry parity** proves only that module declarations exist. It does not prove that each supported interaction is enumerated, reachable, correctly validated or reconciled.

The registry/conformance suite must therefore report, per catalogue interaction, its producer mapping, receiver mapping, schema/envelope mapping, enforcement tests, lifecycle tests and explicit gap/disposition. Missing mappings fail the relevant conformance gate; a declared interaction without a runtime path remains DECLARED ONLY or DEFERRED as defined by #1109, not IMPLEMENTED.
