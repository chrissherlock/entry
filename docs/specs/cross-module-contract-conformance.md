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

- **Target contract requirement:** every active cross-module event must have a versioned, typed business payload contract and be validated at both producer and receiver boundaries. The generic `validateEventEnvelope()` helper currently validates a separate envelope shape (`schemaVersion`, uppercase event type, `sourceSystem`, idempotency key, positive `ledgerId`, `effectiveDate` and object payload), but source review found it called only by `test/contracts/events/cross-module-conformance.test.js`; no production route, dispatcher or receiver call site was found. It is not evidence of production enforcement.
- Caller-supplied trust attributes (`trustedProducer`, `verifiedSignature`, `bypassAuth`) are rejected fail-closed.
- **Live Books wire-format distinction:** `POST /api/v1/ledger-events` currently accepts `eventVersion` (supported set `[1]`), `eventType`, `sourceSystem`, `entityId`, `ledgerId`, `effectiveDate`, `externalRef`, `description`, `payload` and idempotency/request context. Event names include uppercase and lower-case forms. This is not the generic helper's `schemaVersion`/uppercase-only shape; do not claim or implement the helper as a production validator without an explicit schema/version/namespace migration decision.
- **Receiver authority:** Books independently authenticates the request, verifies first-party module dispatch proof and canonical source identity for trusted event namespaces, and applies its own domain/posting validation. Producer-side schema validation supplements but never replaces receiver validation.
- **Provenance distinction:** technical producer authentication is not proof of the initiating human actor or delegated authority. Those identities and their audit continuity are separate contract fields, governed by #1104, #1102 and #1103.
- Server-signed HMAC dispatch headers (`signModuleDispatchHeader` / `verifyModuleDispatchHeader` in `packages/shared-config/trusted-url.js`) authenticate producer identity. Callers cannot override reserved signature headers.

## 3. Delivery, Recovery, and Conformance Gate

- **Atomic persistence:** Business mutations and queued event rows commit or roll back inside one `withTransaction` block.
- **Two-identifier acknowledgement:** Books acknowledgements must return both `ledgerEventId` and `journalEntryId`. Malformed acknowledgements never mark an event posted.
- **Permanent vs. transient errors:** Permanent `4xx` rejections move immediately to `dead_letter`. Transient `5xx` and timeout-after-commit failures retry safely using the stable idempotency key without duplicate postings.
- **CI release gate:** `npm run check:compatibility` runs `test/contracts/events/cross-module-conformance.test.js` (including the full Payables adapter lifecycle and deliberate fault-injection tests) alongside `compatibility-matrix-drift.test.js` on every push and pull request.

## 4. Open Module-Specific Follow-Ups

Module-specific gaps remain owned by their dedicated issues and are tracked in `openFollowUps` inside `CROSS_MODULE_CONTRACT_REGISTRY`:

- `#131` (Payroll full accounting lifecycle), `#141` (Stock), `#183` (Receivables negative posting roles), `#232`/`#233` (Projects/Investments deterministic keys), and `#248` (Loan HTTP endpoint permission).


## 6. AC-03.1 reconciliation status

The business catalogue's AC-03.1 reconciliation (§13) is authoritative for the mapping between module identity, module roles, coarse contract registry, compatibility manifests, Books commands/events, OpenAPI, module specifications, producer/receiver source paths and tests.

The following are explicit conformance limitations, not implied successes:

- Registry parity covers 12 module declarations, not all individual interaction contracts.
- `validateEventEnvelope()` remains test-only and is not the live Books event validator.
- Live Books ingestion uses `eventVersion` and its existing mixed-case event vocabulary; do not substitute the helper's `schemaVersion`/uppercase-only shape without an approved #1131 migration.
- `SUPPORTED_LEDGER_EVENT_TYPES` is not a per-event payload-schema registry.
- `ACCOUNTING_COMMAND_CONTRACTS.requiredFields` is descriptive metadata; it is not a centrally enforced schema.
- A Books handler without a verified producer remains handler-only; a module-specification target without a runtime path remains declared/target-only.
- Stock's in-process Books journal path and consumables outbox are separate interactions; the former violates the API-only boundary and the registry's declared outbox table differs from the actual source table.

#1131 owns cross-cutting machine-readable schema/registry/runtime reconciliation; #1118 owns Leasing producer validation; #1110 owns Stock boundary/path remediation. Module-specific event gaps remain with the existing issues named in catalogue §13.4. Technical conformance must not be promoted beyond the evidence for each individual interaction.
