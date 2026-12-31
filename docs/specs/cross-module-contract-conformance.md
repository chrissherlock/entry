# Cross-Module Contract Conformance Specification

This specification defines Entry's cross-module contract registry, versioned event envelope rules, producer trust boundaries, and CI conformance suite (`#129`).

## 1. Canonical Module Contract Registry

`src/models/shared/cross-module-contracts.js` declares one authoritative contract record for every module registered in `MODULE_ROLE_CATALOG`:

- **`consumer`:** `books` (`POST /api/v1/ledger-events` and `src/models/accounting/commands.js`).
- **`trusted_events`:** `receivables`, `payables`, `leases`, `loans`, `treasury`, `assets`, `projects`, `investments`, and Stock core perpetual inventory — each writes business state and its event-queue row atomically inside one SQLite transaction and dispatches through `packages/shared-outbox/index.js`. Stock consumables use their separate event table; they are not merged with perpetual-inventory events.
- **`hybrid`:** `payroll` (durable posting intent currently invokes the injected Books accounting-command service in-process while Leasing acknowledgements use an API-backed outbox; tracked by #1035). Stock's core perpetual inventory and consumables now use distinct Books API outboxes; their domain contracts remain separate.
- **`none`:** `tax` (read-only statutory workpaper analytics).

`validateCrossModuleContractRegistry()` enforces 100% parity with `MODULE_ROLE_CATALOG` in CI so no module can be added without declaring its contract.

### 1.1 Module API boundary

The contract registry classifies business interaction types and delivery state; it does not permit direct in-process module calls. Every module-to-module query, command or event ingestion MUST cross the receiver's published API endpoint regardless of whether the caller and receiver share a process. Direct service/router injection, private business implementation imports and routine cross-module database access are prohibited. See ADR-0001, ADR-0003, ADR-0008 and the normative API-only rule in #1104 AC-08 / catalogue §2.2.

## 2. Versioned Event Envelope and Producer Trust

- **Target contract requirement:** every active cross-module event must have a versioned, typed business payload contract and be validated at both producer and receiver boundaries. The generic `validateEventEnvelope()` helper currently validates a separate envelope shape (`schemaVersion`, uppercase event type, `sourceSystem`, idempotency key, positive `ledgerId`, `effectiveDate` and object payload), but source review found it called only by `test/contracts/events/cross-module-conformance.test.js`; no production route, dispatcher or receiver call site was found. It is not evidence of production enforcement.
- Caller-supplied trust attributes (`trustedProducer`, `verifiedSignature`, `bypassAuth`) are rejected fail-closed.
- **Live Books wire-format distinction:** `POST /api/v1/ledger-events` currently accepts `eventVersion` (supported set `[1]`), `eventType`, `sourceSystem`, `entityId`, `ledgerId`, `effectiveDate`, `externalRef`, `description`, `payload` and idempotency/request context. Event names include uppercase and lower-case forms. This is not the generic helper's `schemaVersion`/uppercase-only shape; do not claim or implement the helper as a production validator without an explicit schema/version/namespace migration decision.
- **Receiver authority:** Books independently authenticates the request, verifies first-party module dispatch proof and canonical source identity for trusted event namespaces, and applies its own domain/posting validation. Producer-side schema validation supplements but never replaces receiver validation.
- **Stock historical-cost revaluation contract (#1205):** `STOCK_INVENTORY_COST_REVALUED` is a distinct Stock-to-Books event, not a reversal alias. Its canonical payload schema is `entry://schemas/books/ledger-event/stock.inventory.cost.revalued/v1`, carried inside live Books envelope `eventVersion: 1`. The Stock module owns correction/replay facts and producer payload; Books owns independent receiver validation and compensation-journal construction. One event represents one affected posted issue movement and links the correction ID, replay UUID and both movement identities, with separate original Books event/journal pairs for the corrected source movement and the affected issue movement. The payload carries the costing method, recorded and recalculated integer-cent amounts, and a signed delta that must equal recalculated minus recorded; all cost amounts are denominated in the authenticated Books ledger's functional currency, which Books derives from the ledger rather than accepting from Stock (positive increases issue cost; negative decreases it); zero deltas are rejected. The envelope idempotency key is bound to correction ID, replay UUID and affected issue movement ID using `stock:cost-revalue:<correctionId>:<replayId>:<affectedIssueMovementId>`. The envelope's authenticated `sourceSystem` and `ledgerId`, plus Books-verified entity and module-instance context, establish scope. Entity IDs, module GUIDs, journal lines, account IDs and trust assertions are not caller-controlled payload fields. Books receiver validation and compensation posting are implemented under #1205 AC-03.4–AC-03.8. Stock persists immutable batch/event intents, while the production dispatcher keeps this event excluded by default and requires explicit `enableCostRevaluationDelivery: true`. Final correction acceptance additionally requires the exact-cent Stock-to-Books Inventory Asset tie-out under #1205 AC-04.7.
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


## 5. Business interaction catalogue

The technical module-role registry and event-envelope validator do not, by themselves, define the business meaning or ownership of every cross-module interaction. The canonical business-facing source of truth is in [`docs/specs/cross-module-interaction-catalogue.md`](cross-module-interaction-catalogue.md), tracked by [#1109](https://github.com/chrissherlock/entry/issues/1109).

The catalogue distinguishes business events, commands, queries, acknowledgements/results and transport/security envelopes. Each interaction must identify its business meaning, producer, consumer, contract owner, required facts, preconditions, producer and receiver responsibilities, authority requirements, idempotency/delivery semantics, outcome and lifecycle.

This technical specification remains authoritative for the technical envelope and conformance behaviour. The catalogue is authoritative for business meaning and interaction ownership. The two must map to one another; neither substitutes for the other.

## 6. AC-03.1 reconciliation status

The business catalogue's AC-03.1 reconciliation (§13) is authoritative for the mapping between module identity, module roles, coarse contract registry, compatibility manifests, Books commands/events, OpenAPI, module specifications, producer/receiver source paths and tests.

The following are explicit conformance limitations, not implied successes:

- `CROSS_MODULE_CONTRACT_REGISTRY` covers 12 module declarations; per-interaction schemas and lifecycle metadata live in `src/models/shared/interaction-contract-registry.js` (`v2.1.0`, 83 interactions, `schemaGaps: 0`) backed by `src/models/shared/contract-schema-validator.js`.
- `validateEventEnvelope()` remains a legacy generic helper covered by `#129` unit tests; live Books event runtime enforcement uses `validateLiveLedgerEventContract()` (preserving `eventVersion: 1` and the mixed-case `SUPPORTED_LEDGER_EVENT_TYPES` vocabulary) inside `src/models/accounting/ledger-events.js::processLedgerEvent()` and producer-side pre-dispatch validation inside `packages/shared-outbox/index.js::createBooksOutboxAdapter`.
- Books accounting commands enforce machine-readable per-command payload schemas via `validateAccountingCommandPayload()` inside `src/models/accounting/commands.js::executeCommand()` before opening a mutation transaction (`400 COMMAND_SCHEMA_VALIDATION_FAILED`) and publish `payloadSchema` on `GET /api/v1/accounting/commands/contracts`.
- Books-to-ERP governance audit v2 contract ownership is extracted into `src/models/shared/governance-audit-contract.js`, consumed independently by Books and the ERP receiver with zero Books-to-ERP-receiver imports.
- A Books handler without a verified producer remains handler-only (`DECLARED_ONLY`); a module-specification target without a runtime path remains declared/target-only.
- Stock's core perpetual-inventory path is implemented in main through a dedicated ledger-scoped `stock_inventory_outbox` and signed Books API events (`STOCK_INVENTORY_PURCHASED`, `STOCK_INVENTORY_SOLD`, `STOCK_INVENTORY_COUNT_ADJUSTED`). Consumables remain on the separate `stock_outbox`. Retry/replay, restart recovery and real-HTTP initiating-actor provenance tests pass; AC-04.1 correction/reversal disposition and full control-balance reconciliation remain open under #1110.

`#1131` delivers the canonical v2.0.0 schema registry, runtime Books/outbox schema enforcement, shared governance audit contract ownership, and CI drift checks (`npm run check:compatibility`). `#1118` owns Leasing producer validation; `#1110` owns Stock boundary/path remediation. Module-specific event gaps remain with the existing issues named in catalogue §13.4. Technical conformance must not be promoted beyond the evidence for each individual interaction.

## 7. Contract lifecycle, ownership and change governance

The canonical interaction catalogue defines the business lifecycle and change policy in [§9](cross-module-interaction-catalogue.md#9-contract-lifecycle-ownership-and-change-control). This section defines the technical obligations.

### 7.1 Separate authorities

| Authority | Owns | Does not establish |
|---|---|---|
| Interaction catalogue | Business meaning, owner, producer, receiver and lifecycle. | Runtime enforcement or successful delivery. |
| Module identity registry | Stable module identity and namespace. | SoD role or payload validity. |
| Module-role / SoD catalogue | Role and separation-of-duties metadata. | Module identity or interaction coverage. |
| Contract registry and schemas | Contract ID, version, boundaries, schemas and compatibility. | Business authority or accounting policy. |
| Compatibility manifests | Supported provider and consumer versions. | Payload validity unless linked to schemas. |
| Producer and receiver runtime | Independent validation and execution. | Approval to change contract meaning. |
| Books posting rules | Books-owned accounting and posting controls. | Producer-owned business facts. |

The business owner is accountable for meaning and lifecycle. Producer and receiver owners are responsible for their boundaries. The registry steward owns technical completeness, not domain meaning. Architecture approval is required for cross-module and breaking changes.

Security and identity remain with #1104. Initiating-principal provenance remains with #1102. Shared audit and provenance remain with #1103.

### 7.2 Lifecycle and versioning

Use PROPOSED, APPROVED, ACTIVE, DEPRECATED, RETIRED, DEFERRED and UNSUPPORTED as defined in catalogue §9.2. Keep lifecycle separate from implementation status and VERIFIED evidence.

Keep contract, payload schema, transport/API, module/database and release versions distinct. Link each relevant version. A patch preserves the accepted message set and business meaning. A minor change adds optional capability while preserving compatibility. A major change covers incompatible fields, types, meaning, authority, scope or lifecycle behaviour.

The exact machine-readable version form belongs to #1131. Do not silently change an existing wire format.

A deprecation requires an owner, replacement or rationale, affected producers and receivers, migration plan, effective date and sunset gate. Bound dual acceptance. Retire only after migration and recovery obligations are complete.

### 7.3 Required change evidence

A change that adds or modifies an interaction must update these records, where applicable:

- Catalogue entry, owner, producer, receiver, lifecycle and status.
- Machine-readable registry and payload/request/response schemas.
- Compatibility declarations and supported version ranges.
- Producer and receiver runtime validation.
- OpenAPI and affected module/API specifications.
- Positive and negative contract tests.
- Retry, replay, idempotency and recovery tests.
- Release order, migration and retirement steps.
- Links to security, principal provenance and audit contracts.

Map each supported interaction to one canonical contract ID and version. Otherwise, record an explicit unsupported, deferred or retired disposition. Include its owner and reason.

Producer and receiver validation are independent. A producer check or HMAC does not replace receiver authorisation. A test-only helper does not prove runtime enforcement.

### 7.4 CI drift and release requirements

The target CI gate must fail when:

1. A catalogue entry has no registry mapping or a registry row has no disposition.
2. An active contract lacks an owner, producer, receiver, schema or version.
3. A production boundary changes without a registry update.
4. Producer, receiver, compatibility or OpenAPI definitions disagree.
5. A breaking change reuses an existing version.
6. A deprecated or retired version is still emitted.
7. Required runtime validation or boundary tests are absent.
8. A conformance exception expires or loses its owner.

The existing `npm run check:compatibility` runs the cross-module contract suite and compatibility drift tests. Current tests check module-role parity and selected contract mechanisms. They do not prove complete interaction coverage. They do not prove production use of `validateEventEnvelope()` or schema parity for every producer and receiver.

#129 owns the existing CI test foundation. #1131 owns the machine-readable registry, runtime enforcement and automated drift checks. These requirements are not claims of completed implementation.

### 7.5 Exception control

Record an owner, interaction/version, reason and risk for every temporary exception. Record its compensating control, approver, expiry and tracking issue. CI exceptions must be explicit and time-bounded. An exception cannot convert PARTIAL, TEST-ONLY or DECLARED ONLY into IMPLEMENTED or VERIFIED.

---

## 8. Trusted Inter-Module Reference Pickers (ADR-0036)

Per [ADR-0036](../adr/0036-module-scoped-permission-isolation-and-inter-module-trust.md) (`#1213`), human RBAC prerequisites are strictly intra-module. Cross-module form dropdowns and reference lookups are served via the trusted module-owned picker boundary (`GET /api/v1/modules/:module/pickers/:pickerKey`, implemented in `src/models/auth/reference-pickers.js`):

- **Allow-list enforcement:** Only `(consumerModule, pickerKey)` pairs declared in `INTER_MODULE_REFERENCE_PICKERS` (`src/models/auth/permission-graph.js`) are permitted (`403 UNDECLARED_INTER_MODULE_PICKER`).
- **Consumer-module-only authorisation:** Access is authorised strictly by a matching consumer-module capability/subrole (`403 MISSING_MODULE_CAPABILITY`) and never requires foreign-module user permissions; Admin Duty sessions are blocked fail-closed (`403 ADMIN_DUTY_OPERATIONAL_BLOCK`).
- **Minimal non-sensitive projection:** Pickers (`books:tax_code`, `treasury:account`, `projects:project`, `stock:item`) expose only minimal reference metadata (`id`, `code`, `label`, `active`, plus `rate` for tax codes and `currency` for bank accounts) and never balances, BSB/account numbers, unit costs, margins, or ADR-0034 Sensitive Field Groups.
- **Optional-module resilience:** Disabled or unconfigured optional modules (e.g., Projects or Stock) return `{ items: [], optionalModuleAvailable: false }` without blocking local workflows.

---

## 9. Payables-to-Assets Capital Purchase Hand-Off (`#1183`)

- **Contract version & validator:** `PAYABLES_CAPITAL_PURCHASE_CONTRACT_VERSION = '1.0'` and `validatePayablesCapitalPurchaseRequest()` in `src/models/shared/cross-module-contracts.js` (`PAYABLES_CAPITAL_PURCHASE_REQUESTED`, `PAYABLES_CAPITAL_PURCHASE_REVERSED`).
- **Producer & receiver:** Payables (`apps/payables/service.js` `requestCapitalPurchaseForAsset` / `dispatchCapitalPurchaseOutbox`, `payables_capital_purchase_outbox`) dispatches HMAC-signed requests (`X-Entry-Module-Auth`) to Assets (`POST /assets/api/v1/capital-purchase-requests`, `apps/assets/service.js` `receiveCapitalPurchaseRequest` / `capitalizeAcquisitionRequest` / `rejectAcquisitionRequest`).
- **Ownership boundary:** Payables supplies approved invoice-line facts and explicit `CAPITAL` classification; Assets owns acquisition-request validation, fixed-asset identity (`fixed_assets`, `asset_source_links`), and capitalisation; Books owns downstream journal posting via `ASSET_CAPITALIZED` outbox events carrying durable `sourceInvoiceId`, `sourceInvoiceLineId`, and `acquisitionRequestId`.
- **Verification:** `test/integration/cross-module/payables-assets-capital-purchase.test.js`.
