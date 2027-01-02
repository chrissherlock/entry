# Cross-Module Contract Conformance Specification

This specification defines Entry's cross-module contract registry, versioned event envelope rules, producer trust boundaries, and CI conformance suite (`#129`).

## 1. Canonical Module Contract Registry

`src/models/shared/cross-module-contracts.js` declares one authoritative contract record for every module registered in `MODULE_ROLE_CATALOG`:

- **`consumer`:** `books` (`POST /api/v1/ledger-events` and `src/models/accounting/commands.js`).
- **`trusted_events`:** `receivables`, `payables`, `leases`, `loans`, `treasury`, `assets`, `projects`, `investments`, and Stock core perpetual inventory — each writes business state and its event-queue row atomically inside one SQLite transaction and dispatches through `packages/shared-outbox/index.js`. Stock consumables use their separate event table; they are not merged with perpetual-inventory events.
- **`hybrid`:** `payroll` (durable posting intent currently invokes the injected Books accounting-command service in-process while Leasing acknowledgements use an API-backed outbox; tracked by #1035). Stock's core perpetual inventory and consumables now use distinct Books API outboxes; their domain contracts remain separate.
- **`none`:** `tax` (read-only statutory workpaper analytics).

`validateCrossModuleContractRegistry()` enforces 100% parity with `MODULE_ROLE_CATALOG` in CI so no module can be added without declaring its contract.

## Payables-to-Projects supplier invoice cost attribution — #1115

- **Source:** Payables invoice capture accepts lines with net/tax and optional project/WBS split allocations. Each allocation is persisted pending with stable source IDs `ap_cost_<id>` / `ap_rev_<id>`, book/ledger scope, gross amount, currency, tax treatment, effective date and abnormal-rework flag. `GET /payables/api/v1/invoices/:id/lines` and `GET /payables/api/v1/project-cost-allocations` expose durable state.
- **Delivery:** Mounted `POST /payables/api/v1/project-cost-allocations/dispatch` resolves the tenant Projects service and calls `receiveSupplierInvoiceCost` with source invoice/line/Books event identity, project/WBS, book/ledger, gross amount, currency, tax treatment, effective date and abnormal-rework flag. Approval/waived and Books posting are preconditions; unapproved or unposted invoices stay pending with durable attempts/last_error. `src/app.js` injects `resolveProjectsService` into Payables.
- **Receiver:** Projects rejects closed/cancelled projects, closed/commissioned WBS, failed CapEx gates and book/ledger mismatches; records abnormal rework as `EXPENSE_IMMEDIATE`; creates one idempotent source-linked cost entry in `project_cost_entries` and `PROJECT_COST_ALLOCATED` v2 event in `project_events_outbox`, linked through `project_supplier_cost_links`. Duplicate/lost-response delivery returns the same cost entry/outbox. Reversal creates a separate reversal allocation and Projects correction cost entry/event referencing the original outbox event and marks the link/cost entry reversed.
- **Books:** `PROJECT_COST_ALLOCATED` v2 validates the accepted Payables invoice posting source and the cumulative signed allocation cap against recognised gross supplier cost, allowing split allocations. For taxable Payables costs, the gross allocation reclassification credits the source expense and related input-tax asset lines in source order. Reversal corrections swap the original journal directions. AP posting and the single AP liability remain unchanged.
- **Status:** VERIFIED under #1115 AC-03.1/AC-04.1 by `test/integration/cross-module/payables-projects-cost-attribution.test.js` (mounted split allocation, duplicate and timeout-after-commit replay, reversal, closed/commissioned WBS, failed gate, book/ledger mismatch, unposted invoice failure state, abnormal rework, over-allocation rejection and cent-exact invoice-allocation-project-Books reconciliation).

## Projects-to-Receivables billable WIP invoicing contract — #1117

- **Command contract:** `PROJECT_BILLING_CONTRACT_VERSION = 1.0` defines `PROJECT_BILLING_INVOICE_REQUESTED` (WIP/time/expense/approved milestone lines) and `PROJECT_BILLING_CREDIT_NOTE_REQUESTED`, validated with forbidden-key rejection, source/line uniqueness, customer/project/entity/ledger/date/tax fields and positive cents. Projects reserves selected sources via `billing_request_id`; sources stay UNBILLED while pending.
- **Signed delivery and receiver:** Projects dispatches signed HMAC + v2 envelope (`producer entry.projects`, `recipient entry.books.ar`, capability `receivables:wip_invoice:create`) to Receivables `POST /api/v1/internal/project-billing-requests`. Receivables validates authority, recipient capability, ledger/entity scope, metadata-derived tax treatment, customer and idempotency; persists `ar_project_billing_receipts`, creates the authoritative AR invoice or full credit memo and returns durable AR document identity. Equal replay returns same identity; conflicting payloads fail closed.
- **Acknowledgement-gated state:** Invoice acknowledgement marks each reserved source BILLED with authoritative AR invoice number and increments invoiced revenue exactly once. Lost-ack retry replays same invoice. Rejection clears reservation without changing billed state. Credit-note acknowledgement marks original request REVERSED, restores sources UNBILLED and reverses invoiced revenue for reissue; duplicate pending/delivered credits and credit before original Books posting fail closed.
- **Separation and reconciliation:** AR invoice/credit-memo creation does not emit Books project revenue recognition events. `PROJECT_BILLABLE_WIP_*` and `PROJECT_POC_REVALUED` remain a separate Projects-to-Books contract. Source time/expense/milestone subtotal equals AR invoice line total cent-exactly; request/receipt rows reconcile one-to-one with no duplicate AR documents.
- **Status:** VERIFIED under #1117 AC-02.1/AC-03.1/AC-03.2/AC-04.1 by `test/integration/cross-module/projects-receivables-billing-handoff.test.js` and updated `projects-profitability-service.test.js`.

## Receivables-to-Books metadata API and reversal contract — #1031

- **Published metadata API (AC-08.1):** Books exposes authenticated `POST /api/v1/module-metadata/resolve`, requiring Receivables HMAC + v2 security envelope with producer `entry.books.ar`, recipient `entry.books`, capability `books:metadata:read`, explicit ledger/entity/effective-date/tax-code scope. Receivables calls it through `apps/receivables/books-metadata-client.js`; runtime composition deletes `resolveEntryLedger`/`resolveEntryTax` and passes no Books model object. Wrong HMAC, audience/capability, ledger/entity scope, invalid dates, unavailable/malformed responses fail closed.
- **Receipt/application reversal (AC-03.2):** `AR_CASH_APPLICATION_REVERSED` posts Dr AR / Cr Unapplied Cash; `AR_CASH_RECEIPT_REVERSED` posts Dr Unapplied Cash / Cr AR Cash Clearing. Receivables requires reason/date and posted active state, records audit/provenance, updates local balances/state only after Books acknowledgement, supports reapplication after application reversal and requires all applications reversed/fully unapplied before receipt reversal.
- **Workflow closure (AC-04/AC-05/AC-07):** Dunning schedules/run/escalation create durable communications and collection follow-ups; delivery outcomes are recorded. Dispute/deduction communication delivery is tracked. Statements calculate opening/invoiced/adjustments/receipts/closing/aging/lines and delivery status. Payment plans record paid/missed installments, default, independent adjustment and completion. Metrics expose ageing, DSO, best-possible DSO, BQI, CEI and collection performance.
- **Status:** VERIFIED under #1031 by `receivables-books-metadata-api.test.js`, `receivables-lifecycle-completion.test.js`, `receivables-http.test.js`, `receivables-books-reconciliation-tenant.test.js` and schema/route authority contracts.

## Projects-to-Stock material request and actual consumption — #1116

- **Contract:** `PROJECT_STOCK_MATERIAL_CONTRACT_VERSION = '1.0'` defines separate `PROJECT_MATERIAL_REQUESTED` (Projects producer, Stock receiver, capability `stock:material_request:consume`) and `STOCK_PROJECT_MATERIAL_ISSUED` / `STOCK_PROJECT_MATERIAL_RETURNED` (Stock producer, Projects receiver, capability `projects:cost:attribute`) payloads. Validators reject unsupported versions, missing scope/identity/amount fields, non-calendar dates, duplicate line/SKU requests, non-positive quantities, invalid costing methods and investor/GL-line injection keys.
- **Projects→Stock delivery:** Projects persists `project_material_requests`/`project_material_request_lines` with stable `Idempotency-Key`, validates mutable project, ledger, WBS ownership and commissioned WBS, and dispatches signed HTTP with HMAC and v2 envelope to `POST /stock/api/v1/internal/project-material-requests`. Stock validates `entry.projects` producer grant, idempotency hash, active SKU/ledger and warehouse code, persists `stock_project_material_requests`/`lines` and returns the same `stockRequestId` on replay. Permanent 4xx marks request `REJECTED`; transient/lost acknowledgement remains `FAILED` with attempts/last_error and retries idempotently.
- **Stock actual consumption/return:** `recordInventorySale` with `projectMaterial` validates the active request/line, SKU/warehouse and remaining requested quantity before consuming inventory. The Stock movement, Books `STOCK_INVENTORY_SOLD` outbox intent and `stock_project_material_attributions` row commit atomically. `reverseInventoryMovement` creates a linked return attribution and restores requested line quantity. Stock owns physical quantity and actual FIFO/WAC cost and continues to post through its existing signed Books outbox; no direct Stock→Books in-process call is added.
- **Stock→Projects delivery and receiver:** `POST /stock/api/v1/project-material-costs/dispatch` reads the acknowledged Stock Books event/journal ID and sends the signed actual-cost event to `POST /projects/api/v1/internal/stock-material-costs`. Projects validates contract, producer grant, project mutability, book/ledger, WBS ownership, commissioned status and CapEx gate, creates `project_stock_cost_links`, one source-linked cost entry and one `PROJECT_COST_ALLOCATED` v2 event. Equal/lost-ack replay returns the same cost entry; returns require an active original link, create one reversal event referencing the original outbox identity and mark the link/entry reversed.
- **Books:** Books accepts `STOCK_INVENTORY_SOLD` as a `PROJECT_COST_ALLOCATED` v2 source, enforces cumulative signed allocation against recognised Stock COGS and reclassifies COGS to project CIP/WIP/expense without a second inventory credit. Stock return corrections swap the original project-cost journal lines; source Stock sold/reversal events remain single inventory movements.
- **Status:** VERIFIED under #1116 AC-02.1/AC-03.1–AC-04.1 by `test/integration/cross-module/projects-stock-material-attribution.test.js` covering contract validators, mounted request and lost-ack replay, partial and second-warehouse issues, over-issue, insufficient stock, closed project, commissioned WBS, book/ledger mismatch, return/reversal, restart durability and exact Stock quantity/value to Projects WBS and Books Inventory/COGS reconciliation.

### 1.1 Module API boundary

The contract registry classifies business interaction types and delivery state; it does not permit direct in-process module calls. Every module-to-module query, command or event ingestion MUST cross the receiver's published API endpoint regardless of whether the caller and receiver share a process. Direct service/router injection, private business implementation imports and routine cross-module database access are prohibited. See ADR-0001, ADR-0003, ADR-0008 and the normative API-only rule in #1104 AC-08 / catalogue §2.2.

## 2. Versioned Event Envelope and Producer Trust

- **Target contract requirement:** every active cross-module event must have a versioned, typed business payload contract and be validated at both producer and receiver boundaries. `validateLiveLedgerEventContract()` (`src/models/shared/contract-schema-validator.js`, re-exported from `src/models/shared/cross-module-contracts.js`) is the sole authoritative event-envelope and payload validator for both live runtime enforcement and contract conformance tests. The superseded `#129` `validateEventEnvelope()` helper (`schemaVersion` / uppercase-only shape) has been retired (`#1206`).
- Caller-supplied trust attributes (`trustedProducer`, `verifiedSignature`, `bypassAuth`) are rejected fail-closed.
- **Live Books wire-format distinction:** `POST /api/v1/ledger-events` accepts `eventVersion` (supported set `[1, 2, 3]`), `eventType`, `sourceSystem`, `entityId`, `ledgerId`, `effectiveDate`, `externalRef`, `description`, `payload` and idempotency/request context. Event names include uppercase and lower-case forms. This is not the generic helper's `schemaVersion`/uppercase-only shape; do not claim or implement the helper as a production validator without an explicit schema/version/namespace migration decision.
- **Receiver authority:** Books independently authenticates the request, verifies first-party module dispatch proof and canonical source identity for trusted event namespaces, and applies its own domain/posting validation. Producer-side schema validation supplements but never replaces receiver validation.
- **Stock historical-cost revaluation contract (#1205):** `STOCK_INVENTORY_COST_REVALUED` is a distinct Stock-to-Books event, not a reversal alias. Its canonical payload schema is `entry://schemas/books/ledger-event/stock.inventory.cost.revalued/v1`, carried inside live Books envelope `eventVersion: 1`. The Stock module owns correction/replay facts and producer payload; Books owns independent receiver validation and compensation-journal construction. One event represents one affected posted issue movement and links the correction ID, replay UUID and both movement identities, with separate original Books event/journal pairs for the corrected source movement and the affected issue movement. The payload carries the costing method, recorded and recalculated integer-cent amounts, and a signed delta that must equal recalculated minus recorded; all cost amounts are denominated in the authenticated Books ledger's functional currency, which Books derives from the ledger rather than accepting from Stock (positive increases issue cost; negative decreases it); zero deltas are rejected. The envelope idempotency key is bound to correction ID, replay UUID and affected issue movement ID using `stock:cost-revalue:<correctionId>:<replayId>:<affectedIssueMovementId>`. The envelope's authenticated `sourceSystem` and `ledgerId`, plus Books-verified entity and module-instance context, establish scope. Entity IDs, module GUIDs, journal lines, account IDs and trust assertions are not caller-controlled payload fields. Books receiver validation and compensation posting are implemented under #1205 AC-03.4–AC-03.8. Stock persists immutable batch/event intents, while the production dispatcher keeps this event excluded by default and requires explicit `enableCostRevaluationDelivery: true`. Final correction acceptance additionally requires the exact-cent Stock-to-Books Inventory Asset tie-out under #1205 AC-04.7.
- **Provenance distinction:** technical producer authentication is not proof of the initiating human actor or delegated authority. Those identities and their audit continuity are separate contract fields, governed by #1104, #1102 and #1103.
- Server-signed HMAC dispatch headers (`signModuleDispatchHeader` / `verifyModuleDispatchHeader` in `packages/shared-config/trusted-url.js`) authenticate producer identity. Callers cannot override reserved signature headers.


### 2.0 Explicit Books/ERP protocol version fields (#1207)

| Protocol boundary | Explicit request field | Supported values and default | Fail-closed error | Owner and runtime enforcement |
|---|---|---|---|---|
| Ledger events (`POST /api/v1/ledger-events`) | `eventVersion` | Supported set `SUPPORTED_LEDGER_EVENT_VERSIONS = [1, 2, 3]`; omitted defaults to `1` in the controller; exact `(eventType, eventVersion)` selects payload schema | `400 UNSUPPORTED_EVENT_VERSION` | Books receiver controller + canonical validator |
| Accounting commands (`POST /api/v1/accounting/commands`) | `commandVersion` | Supported set `SUPPORTED_ACCOUNTING_COMMAND_VERSIONS = [1]`; omitted defaults to `1`; integer only, no coercion | `400 UNSUPPORTED_COMMAND_VERSION` with zero `accounting_command_log` mutation | Books command controller + `executeCommand()` + response/request schema metadata |
| Books-to-ERP governance audit | `schemaVersion` | Fixed integer `2` (`GOVERNANCE_AUDIT_SCHEMA_VERSION`) | `GOVERNANCE_AUDIT_UNSUPPORTED_VERSION` | Governance audit contract producer/receiver validator |

### 2.1 Source-audited current version fields and ownership (#1265 AC-01)

The following inventory records the current runtime contract. These fields are not interchangeable, even where their names or numeric values happen to match.

| Version field / identifier | Current meaning and value | Runtime validation / propagation | Accountable contract owner and source of truth |
|---|---|---|---|
| Books ledger-event `eventVersion` | Business-event version scoped to one `eventType`; the only live supported value is integer `1`. The contract identity is `(eventType, eventVersion)`, not a global version or the transport-security proof. | `POST /api/v1/ledger-events` defaults an omitted body field to exactly `1`; a supplied value must be a positive safe JSON integer in `SUPPORTED_LEDGER_EVENT_VERSIONS = [1]`. Strings, booleans, fractional values, null and other coercible values return `400 UNSUPPORTED_EVENT_VERSION` without coercion. The raw integer is passed unchanged into the canonical validator and model, which select the payload schema for the exact `(eventType, eventVersion)` pair. **Current persistence gap:** `processLedgerEvent()` does not persist eventVersion in `ledger_events_inbox` or include it in the idempotency fingerprint; the shared outbox adapter also omits it and relies on the controller's v1 compatibility default. | Books owns the receiver boundary and canonical validator; the accountable business owner for each event remains the owning producer/domain recorded per interaction. Sources: `src/controllers/ledger-events.js`, `src/models/shared/compatibility.js`, `src/models/accounting/ledger-events.js`, `src/models/shared/contract-schema-validator.js`, `packages/shared-outbox/index.js`. |
| Event payload schema identifier | Identifies the immutable payload schema for one exact `(eventType, eventVersion)` pair. All 75 currently registered exact event/version pairs now have stable schema IDs and source-controlled artifacts in `src/models/shared/books-ledger-event-schema-registry.js`. | The AC-02 registry composes the five domain artifacts, checks exact 75-pair parity, uniqueness, schema `$id`, canonical SHA-256 digest and immutable metadata. `buildLedgerEventPayloadSchema()` now returns a schema only on an exact ACTIVE registry match; it does not trim, case-fold, alias or fall back by version. Unregistered pairs fail as non-retryable `400 EVENT_SCHEMA_VALIDATION_FAILED` before inbox/journal mutation. Posting Rule resolution remains a separate later accounting control. | Books owns registry publication and receiver enforcement; each producer/domain owner owns business meaning. Source: `src/models/shared/books-ledger-event-schema-registry.js`; ADR-0038. |
| Cross-module security envelope | Logical security-envelope version is `contractVersion`; current wire form is `v2.<payload>.<signature>` with signed payload member `v: 2`. The prefix and member are the compact wire representation of logical `contractVersion: 2`, not a `schemaVersion` property. | `signCrossModuleEnvelope()` emits `v: 2`; `verifyCrossModuleEnvelope()` requires the `v2.` prefix and decoded `v === 2`, then validates expiry, recipient, capability, producer, tenant/ledger scope, idempotency and provenance constraints. The Books ledger-event route evaluates this envelope through the cross-module authority policy. | #1104 owns security semantics; implementation is `packages/shared-config/trusted-url.js` and receiver policy is `src/models/shared/cross-module-security.js`. The logical-to-wire mapping is specified by [ADR-0037](../adr/0037-independent-business-event-and-security-envelope-versioning.md); the live wire format is unchanged. |
| Module-dispatch HMAC proof | Its textual proof format is `v1.<mac>`; it authenticates the first-party dispatcher identity and idempotency tuple. The `v1` prefix is a proof-format marker, not the event payload version. | `signModuleDispatchHeader()` and `verifyModuleDispatchHeader()` use the `v1` prefix and HMAC over module key, module GUID and idempotency key. Books verifies it separately from the signed cross-module envelope. **Current persistence gap:** the verified sourceModuleGuid is not included in the Books inbox idempotency fingerprint, so the authenticated producer-instance boundary is not represented in deduplication identity. | Shared producer-authentication primitive: `packages/shared-config/trusted-url.js`; security ownership and any convergence/retirement decision remain with #1104 / ADR-0032. |
| Per-interaction business `contractVersion` | Version fields scoped to individual interaction payloads, not a global event or envelope version. Examples include Payables-to-Assets capital-purchase `1.0`, Stock-to-Payables goods-receipt `1.0`, and Treasury-to-Books settlement/return `1`. | Each interaction's own validator checks its value (for example, `validatePayablesCapitalPurchaseRequest()`, `validateStockGoodsReceiptConfirmation()` and the Books Treasury settlement handlers). These values travel inside the business payload and do not replace the outer Books `eventVersion`. | The accountable owner and receiver are the specific interaction owners in the interaction catalogue/registry; sources include `src/models/shared/cross-module-contracts.js`, `apps/stock/payables-receipt-bridge.js`, `apps/treasury/service.js` and `src/models/accounting/ledger-events.js`. |
| Shared cross-module audit contract | `AUDIT_CONTRACT_VERSION = 1`; the canonical cross-module audit projection uses `contractVersion: 1`. This is the audit-record contract, not the security envelope or business-event version. | The shared audit contract and module adapters validate/project the audit record shape independently of the originating event version. | Shared audit contract owner: #1103; source: `src/models/shared/cross-module-audit-contract.js` and `docs/specs/cross-module-audit-provenance-contract.md`. |
| Initiating-principal provenance `contractVersion` | Provenance object contract version; current supported value is integer `1`. It is neither the event version nor the security-envelope version. | `normalizeProvenanceEnvelope()` defaults an omitted value to `1` and rejects values other than `1`; the outbox persists and signs this provenance separately. | Provenance contract is governed by #1102; shared implementation: `packages/shared-config/trusted-url.js`. |
| Books accounting command version | Explicit integer `commandVersion`; current supported set `SUPPORTED_ACCOUNTING_COMMAND_VERSIONS = [1]`, omitted defaults to `1`. Command identity remains `commandType` plus payload schema `$id` ending `/v1`; `commandVersion` is the request/response-level negotiation and idempotency field. | `POST /api/v1/accounting/commands` and `executeCommand()` reject unsupported types/values (`2`, `0`, `"abc"`, null, booleans, fractions) with `400 UNSUPPORTED_COMMAND_VERSION` before mutation. Request hash includes normalized `commandVersion`; replay accepts legacy v1 hashes and omitted/explicit v1 interchangeably; response metadata and `accounting_command_log.command_version` record it. All six interaction-registry command records carry `version: '1'`. | Books owns the command boundary and command payload schemas. Sources: `src/controllers/accounting-commands.js`, `src/models/accounting/commands.js`, `src/models/shared/compatibility.js`, `src/models/shared/contract-schema-validator.js`, `src/models/shared/interaction-contract-registry.js`. Implemented under #1207. |
| Books-to-ERP governance-audit `schemaVersion` | Governance-audit envelope schema version; current value is integer `2`. This is a separate interaction contract and must not be read as the cross-module security envelope version. | `GOVERNANCE_AUDIT_SCHEMA_VERSION = 2`; the Books producer writes `schemaVersion: 2`; the shared validator and ERP receiver reject any other value with `GOVERNANCE_AUDIT_UNSUPPORTED_VERSION`. | Shared contract owner: `src/models/shared/governance-audit-contract.js`; Books producer and ERP receiver consume it independently. |
| Catalog audit-chain `eventVersion` | Version of the Catalog-local append-only audit record/hash representation; the current writer emits integer `2`. This is unrelated to Books ledger-event `eventVersion`. | `createCatalogAuditEvents().record()` writes version `2` and includes the record ID in the v2 hash payload. `verify()` accepts historical versions `1` and `2`, reconstructing the v1 and v2 hash inputs according to their respective formats. The table column's SQL default is `1`, but the current writer explicitly supplies `2`. | Catalog owns this local audit-chain representation: `src/models/catalog/audit-events.js`; historical v1 compatibility is internal to its verifier. |
| Legacy generic event-helper `schemaVersion` | **RETIRED (`#1206`).** Previously accepted string `schemaVersion` and uppercase-only event names in a test-only `#129` helper; not the live Books ledger-event wire shape. | Removed from `src/models/shared/cross-module-contracts.js`; all conformance tests now exercise `validateLiveLedgerEventContract()` against live `eventVersion` envelopes. | Retired under `#1206`; `validateLiveLedgerEventContract()` in `src/models/shared/contract-schema-validator.js` is the sole authoritative event-envelope validator. |
| Contract-registry metadata versions | `INTERACTION_CONTRACT_REGISTRY_VERSION = '2.1.0'` versions the interaction inventory; `CROSS_MODULE_CONTRACT_VERSION = '1.0.0'` versions the coarse module-role registry. Neither versions a business event, command or security envelope. | These constants are reported/checked by their respective registry and conformance tests. Interaction records separately carry event version `'1'`, command version `null` and governance-audit version `'2'`. | Registry stewards own inventory completeness; business meaning remains with each interaction's accountable domain owner. Sources: `src/models/shared/interaction-contract-registry.js`, `src/models/shared/cross-module-contracts.js`. |
| Books API / database versions | Books API capability is `1.2`; live API path is `/api/v1/*`; Books database schema is `9`. These version the API surface and persisted database schema, not a ledger-event payload or security proof. | Published by `MODULE_MANIFESTS.books` and documented in the Books compatibility matrix. | Books platform compatibility owner; source: `src/models/shared/compatibility.js` and `docs/specs/books-api-and-db-compatibility-matrix.md`. |

#### Complete live Books event inventory — AC-01.1 source audit (#1269)

The runtime vocabulary contains **89 event-type names** with exact versions 1, 2 and 3 registrations. This is an inventory of the receiver's declared vocabulary, not a claim that all 89 are production-emitted. Producer/disposition data is reconciled from `EVENT_PRODUCER_TRACE` in `src/models/shared/interaction-contract-registry.js`; receiver boundary is `POST /api/v1/ledger-events` in `src/controllers/ledger-events.js`, with processing in `src/models/accounting/ledger-events.js::processLedgerEvent()`.

Historical runtime classification (before #1269 AC-03.1): the builder had dedicated branches for selected event types and generic fallback paths for others. The current runtime resolves all 92 exact event/version registrations from the canonical aggregate registry. A generated slug-based `$id` alone is not evidence of an event-specific contract; the source-controlled registration, schema artifact and pinned digest are. Posting Rule lookup remains a separate accounting control.

| Event type | Producer / outbox (source-audited registry) | Current disposition | Follow-up | Current payload-schema behaviour |
|---|---|---|---|---|
| `lease.accepted` | apps/leasing/app.js · shared /api/v1/contracts/:id/events route → outbox_events | IMPLEMENTED | — | immutable v1 artifact — exact-pair runtime selection enforced |
| `lease.commenced` | apps/leasing/app.js · shared /api/v1/contracts/:id/events route → outbox_events | IMPLEMENTED | — | immutable v1 artifact — exact-pair runtime selection enforced |
| `lease.schedule_posted` | apps/leasing/public/leasing-app.js → apps/leasing/app.js shared event route → outbox_events | IMPLEMENTED | — | immutable v1 artifact — exact-pair runtime selection enforced |
| `lease.modified` | apps/leasing/app.js · shared /api/v1/contracts/:id/events route → outbox_events | IMPLEMENTED | — | immutable v1 artifact — exact-pair runtime selection enforced |
| `lease.rate_adjusted` | apps/leasing/app.js · outbox_events | IMPLEMENTED | — | immutable v1 artifact — exact-pair runtime selection enforced |
| `lease.casualty_settled` | apps/leasing/app.js · outbox_events | IMPLEMENTED | — | immutable v1 artifact — exact-pair runtime selection enforced |
| `lease.terminated_early` | apps/leasing/app.js · outbox_events | IMPLEMENTED | — | immutable v1 artifact — exact-pair runtime selection enforced |
| `lease.expired` | apps/leasing/app.js · outbox_events | IMPLEMENTED | — | immutable v1 artifact — exact-pair runtime selection enforced |
| `lease.asset_disposed` | apps/leasing/app.js · outbox_events | IMPLEMENTED | — | immutable v1 artifact — exact-pair runtime selection enforced |
| `LEASE_COMMENCED` | apps/leasing/app.js · shared /api/v1/contracts/:id/events route → outbox_events (replaces deprecated `lease.commenced`, ADR-0043 / #1208) | IMPLEMENTED | — | immutable v1 artifact — exact-pair runtime selection enforced |
| `LEASE_RENT_BILLED` | — (handler/vocabulary only) | DECLARED_ONLY | #1208 | immutable v1 artifact — exact-pair runtime selection enforced |
| `LEASE_PERIOD_ACCRUAL` | — (handler/vocabulary only) | DECLARED_ONLY | #1208 | immutable v1 artifact — exact-pair runtime selection enforced |
| `LEASE_PAYMENT_SETTLED` | — (handler/vocabulary only) | DECLARED_ONLY | #1208 | immutable v1 artifact — exact-pair runtime selection enforced |
| `LEASE_MODIFIED_OR_REMEASURED` | apps/leasing/enterprise-service.js · outbox_events | IMPLEMENTED | — | immutable v1 artifact — exact-pair runtime selection enforced |
| `LEASE_LIABILITY_RECLASSIFIED` | apps/leasing/enterprise-service.js · outbox_events | IMPLEMENTED | — | immutable v1 artifact — exact-pair runtime selection enforced |
| `LEASE_CASUALTY_OR_TERMINATED` | apps/leasing/enterprise-service.js · outbox_events | IMPLEMENTED | — | immutable v1 artifact — exact-pair runtime selection enforced |
| `LEASE_RESIDUAL_DISPOSED` | — (handler/vocabulary only) | DECLARED_ONLY | #1208 | immutable v1 artifact — exact-pair runtime selection enforced |
| `LEASE_CREDIT_ADJUSTMENT` | — (handler/vocabulary only) | DECLARED_ONLY | #1208 | immutable v1 artifact — exact-pair runtime selection enforced |
| `LEASE_NOVATED_OPENING_RECORDED` | apps/leasing/novated-opening.js · outbox_events | IMPLEMENTED | — | immutable v1 artifact — exact-pair runtime selection enforced |
| `LEASE_NOVATED_OPENING_REVERSED` | apps/leasing/novated-opening.js · outbox_events | IMPLEMENTED | — | immutable v1 artifact — exact-pair runtime selection enforced |
| `TREASURY_OPENING_RECORDED` | apps/treasury/service.js · treasury_events_outbox | PARTIAL | #1133 | immutable v1 artifact — exact-pair runtime selection enforced |
| `TREASURY_TRANSFER_SETTLED` | apps/treasury/service.js · treasury_events_outbox | IMPLEMENTED | — | immutable v1 artifact — exact-pair runtime selection enforced |
| `TREASURY_AR_RECEIPT_SETTLED` | apps/treasury/service.js · treasury_events_outbox | PARTIAL | #1042 | immutable v1 artifact — exact-pair runtime selection enforced |
| `TREASURY_AP_PAYMENT_SETTLED` | apps/treasury/service.js::settlePayablesPaymentWithBankEvidence() → injected booksEventPoster callback (no outbox; not mounted) | PARTIAL | #1042 | immutable v1 artifact — exact-pair runtime selection enforced |
| `TREASURY_AP_PAYMENT_RETURNED` | apps/treasury/service.js::returnSettledPayablesPaymentWithBankEvidence() → injected booksEventPoster callback (no outbox; not mounted) | PARTIAL | #1042 | immutable v1 artifact — exact-pair runtime selection enforced |
| `TREASURY_PROVIDER_PAYMENT_POSTED` | apps/treasury/service.js::enqueueStatementBackedEvent() · treasury_events_outbox | IMPLEMENTED | — | immutable v1 artifact — exact-pair runtime selection enforced |
| `TREASURY_BANK_FEE_POSTED` | apps/treasury/service.js · treasury_events_outbox | IMPLEMENTED | — | immutable v1 artifact — exact-pair runtime selection enforced |
| `TREASURY_INTEREST_EARNED` | apps/treasury/service.js · treasury_events_outbox | IMPLEMENTED | — | immutable v1 artifact — exact-pair runtime selection enforced |
| `TREASURY_DEPOSIT_PLACED` | — (handler/vocabulary only) | DECLARED_ONLY | #1133 | immutable v1 artifact — exact-pair runtime selection enforced |
| `TREASURY_DEPOSIT_MATURED` | — (handler/vocabulary only) | DECLARED_ONLY | #1133 | immutable v1 artifact — exact-pair runtime selection enforced |
| `LOAN_OPENING_RECORDED` | apps/loans/corporate-debt-service.js · loan_events_outbox | PARTIAL | #1033 | immutable v1 artifact — exact-pair runtime selection enforced |
| `LOAN_INTEREST_ACCRUED` | apps/loans/corporate-debt-service.js · loan_events_outbox | PARTIAL | #1033 | immutable v1 artifact — exact-pair runtime selection enforced |
| `LOAN_REPAYMENT_POSTED` | apps/loans/corporate-debt-service.js · loan_events_outbox | PARTIAL | #1033 | immutable v1 artifact — exact-pair runtime selection enforced |
| `LOAN_INTEREST_ADJUSTED` | — (handler/vocabulary only) | DECLARED_ONLY | #1033 | immutable v1 artifact — exact-pair runtime selection enforced |
| `LOAN_LIABILITY_RECLASSIFIED` | apps/loans/corporate-debt-service.js · loan_events_outbox | IMPLEMENTED | — | immutable v1 artifact — exact-pair runtime selection enforced |
| `LOAN_MODIFIED_OR_EXTINGUISHED` | apps/loans/corporate-debt-service.js · loan_events_outbox | IMPLEMENTED | — | immutable v1/v2/v3 artifacts — exact-pair runtime selection enforced |
| `PAYABLES_INVOICE_POSTED` | apps/payables/service.js · payables_events_outbox | IMPLEMENTED | — | immutable v1 schema |
| `PAYABLES_PAYMENT_DISPATCHED` | — (handler/vocabulary only) | DECLARED_ONLY | #1030 | immutable v1 schema |
| `AR_INVOICE_POSTED` | apps/receivables/service.js · ar_events_outbox | IMPLEMENTED | — | immutable v1 schema |
| `AR_CREDIT_MEMO_POSTED` | apps/receivables/service.js · ar_events_outbox | IMPLEMENTED | — | immutable v1 schema |
| `AR_DEBIT_MEMO_POSTED` | apps/receivables/service.js · ar_events_outbox | IMPLEMENTED | — | immutable v1 schema |
| `AR_LATE_FEE_POSTED` | apps/receivables/service.js · ar_events_outbox | IMPLEMENTED | — | immutable v1 schema |
| `AR_CASH_RECEIVED` | apps/receivables/service.js · ar_events_outbox | IMPLEMENTED | — | immutable v1 schema |
| `AR_CASH_APPLIED` | apps/receivables/service.js · ar_events_outbox | IMPLEMENTED | — | immutable v1 schema |
| `AR_CASH_APPLICATION_REVERSED` | apps/receivables/service.js · ar_events_outbox | IMPLEMENTED | — | immutable v1 schema; compensating Books journal (#1031 AC-03.2) |
| `AR_CASH_RECEIPT_REVERSED` | apps/receivables/service.js · ar_events_outbox | IMPLEMENTED | — | immutable v1 schema; compensating Books journal (#1031 AC-03.2) |
| `AR_BAD_DEBT_PROVISION` | apps/receivables/service.js · ar_events_outbox | IMPLEMENTED | — | immutable v1 schema |
| `AR_WRITE_OFF` | apps/receivables/service.js · ar_events_outbox | IMPLEMENTED | — | immutable v1 schema |
| `STOCK_CONSUMABLE_PURCHASED` | apps/stock/consumables.js · stock_outbox | IMPLEMENTED | — | immutable v1 schema artifact |
| `STOCK_CONSUMABLE_CONSUMED` | apps/stock/consumables.js · stock_outbox | IMPLEMENTED | — | immutable v1 schema artifact |
| `STOCK_CONSUMABLE_ADJUSTED` | apps/stock/consumables.js · stock_outbox | IMPLEMENTED | — | immutable v1 schema artifact |
| `STOCK_INVENTORY_PURCHASED` | apps/stock/inventory-service.js · stock_inventory_outbox | PARTIAL | #1110 | immutable v1 schema artifact |
| `STOCK_INVENTORY_SOLD` | apps/stock/inventory-service.js · stock_inventory_outbox | PARTIAL | #1110 | immutable v1 schema artifact |
| `STOCK_INVENTORY_COUNT_ADJUSTED` | apps/stock/inventory-service.js · stock_inventory_outbox | PARTIAL | #1110 | immutable v1 schema artifact |
| `STOCK_INVENTORY_MOVEMENT_REVERSED` | apps/stock/inventory-service.js · stock_inventory_outbox | PARTIAL | #1202 | dedicated v1 |
| `STOCK_INVENTORY_COST_REVALUED` | — (contract-only; no producer) | DECLARED_ONLY | #1205 | dedicated v1 |
| `PROJECT_COST_ALLOCATED` | `apps/projects/service.js` · `project_events_outbox` | IMPLEMENTED | — | dedicated v1 legacy + v2 source-linked |
| `PROJECT_BILLABLE_WIP_ACCUMULATED` | `apps/projects/service.js` · `project_events_outbox` | IMPLEMENTED | — | dedicated v1 |
| `PROJECT_BILLABLE_WIP_RELEASED` | `apps/projects/service.js` · `project_events_outbox` | IMPLEMENTED | — | dedicated v1 |
| `PROJECT_POC_REVALUED` | `apps/projects/service.js` · `project_events_outbox` | IMPLEMENTED | — | dedicated v1 |
| `PROJECT_WIP_RECOGNIZED` | — (retired receiver declaration only) | DECLARED_ONLY | #1181 | dedicated v1; receiver rejects `PROJECT_EVENT_TYPE_RETIRED` |
| `PROJECT_ASSET_CAPITALIZED` | — (handler/vocabulary only) | DECLARED_ONLY | #1114 | dedicated v1 |
| `INVESTMENT_TRADE_SETTLED` | — (handler/vocabulary only) | DECLARED_ONLY | #1040 | dedicated v1 |
| `investment.trade_buy` | `apps/investments/service.js` · `investment_events_outbox` | IMPLEMENTED | — | dedicated v1 |
| `investment.trade_sell` | `apps/investments/service.js` · `investment_events_outbox` | IMPLEMENTED | — | dedicated v1 |
| `investment.dividend_received` | — (handler/vocabulary only) | DECLARED_ONLY | #1040 | dedicated v1 |
| `investment.realized_gain` | — (handler/vocabulary only) | DECLARED_ONLY | #1040 | dedicated v1 |
| `ASSET_CAPITALIZED` | `apps/assets/service.js` · `asset_events_outbox` (direct + Payables acquisition capitalisation) | IMPLEMENTED | — | dedicated v1 |
| `ASSET_DEPRECIATION_POSTED` | `apps/assets/service.js` · `asset_events_outbox` | IMPLEMENTED | — | dedicated v1 |
| `ASSET_DISPOSED` | `apps/assets/service.js` · `asset_events_outbox` | IMPLEMENTED | — | dedicated v1 with reversal linkage |
| `ASSET_IMPAIRED` | `apps/assets/service.js` · `asset_events_outbox` | IMPLEMENTED | — | dedicated v1 with reversal linkage |
| `operational.expense` | — (Books/API caller; no first-party satellite producer) | DECLARED_ONLY | #1131 | dedicated v1 |
| `operational.revenue` | — (Books/API caller; no first-party satellite producer) | DECLARED_ONLY | #1131 | dedicated v1 |
| `operational.transfer` | — (Books/API caller; no first-party satellite producer) | DECLARED_ONLY | #1131 | dedicated v1 |

#### AC-02.2 published immutable schema artifacts — Stock

The Stock domain child #1277 publishes eight source-controlled v1 schema registrations in `src/models/shared/books-ledger-event-schemas/stock.js`. These artifacts have stable contract/schema IDs and pinned SHA-256 digests. They are selected by the live validator through the aggregate registry's exact-pair lookup.

| Event type | Schema ID | Implementation status | Producer |
|---|---|---|---|
| `STOCK_CONSUMABLE_PURCHASED` | `entry://schemas/books/ledger-event/stock.consumable.purchased/v1` | IMPLEMENTED | `apps/stock/consumables.js` |
| `STOCK_CONSUMABLE_CONSUMED` | `entry://schemas/books/ledger-event/stock.consumable.consumed/v1` | IMPLEMENTED | `apps/stock/consumables.js` |
| `STOCK_CONSUMABLE_ADJUSTED` | `entry://schemas/books/ledger-event/stock.consumable.adjusted/v1` | IMPLEMENTED | `apps/stock/consumables.js` |
| `STOCK_INVENTORY_PURCHASED` | `entry://schemas/books/ledger-event/stock.inventory.purchased/v1` | PARTIAL | `apps/stock/inventory-service.js` |
| `STOCK_INVENTORY_SOLD` | `entry://schemas/books/ledger-event/stock.inventory.sold/v1` | PARTIAL | `apps/stock/inventory-service.js` |
| `STOCK_INVENTORY_COUNT_ADJUSTED` | `entry://schemas/books/ledger-event/stock.inventory.count.adjusted/v1` | PARTIAL | `apps/stock/inventory-service.js` |
| `STOCK_INVENTORY_MOVEMENT_REVERSED` | `entry://schemas/books/ledger-event/stock.inventory.movement.reversed/v1` | PARTIAL | `apps/stock/inventory-service.js` |
| `STOCK_INVENTORY_COST_REVALUED` | `entry://schemas/books/ledger-event/stock.inventory.cost.revalued/v1` | DECLARED_ONLY | No production producer; delivery remains opt-in/excluded |

The consumables schemas preserve the producer's distinct `CONSUME_OUT` and `WASTE_OR_SPOILAGE` event meanings. Core inventory schemas preserve quantity, unit-cost, costing-method and account-identity fields. The movement-reversal and cost-revaluation schemas retain the existing dedicated v1 payload shapes; cost-revaluation remains declared-only at the producer boundary and is not enabled for normal Stock dispatch.

#### Producer payload semantics — source reconciliation

The following field inventories are taken from the producer-side payload constructors (not from Books posting handlers). They describe the current v1 payloads as emitted in source. Fields in the outbox envelope/columns (`entityId`, `ledgerId`, `effectiveDate`, `externalRef`, `idempotencyKey`, `sourceSystem`) are separate from the JSON `payload` unless the producer explicitly repeats them.

| Event type(s) | Verified producer payload fields | Producer-side semantics / qualifications |
|---|---|---|
| `TREASURY_OPENING_RECORDED`, `TREASURY_BANK_FEE_POSTED`, `TREASURY_INTEREST_EARNED`, `TREASURY_TRANSFER_SETTLED` | `accountId`, `transactionId`, `amountCents`; optional `debitAccountId`, `creditAccountId` | Shared Treasury transaction producer maps OPENING/FEE/INTEREST_CREDIT/TRANSFER_OUT/TRANSFER_IN/SWEEP to these event types. Statement-backed fee/interest path emits only `accountId`, `transactionId`, `amountCents`. Amount is absolute cents; direction/type is conveyed by event type and transaction source facts, not a universal payload `direction` field. |
| `TREASURY_AR_RECEIPT_SETTLED` | `transactionId`, `treasuryTransactionId`, `treasuryAccountId`, `bankGlAccountId`, `statementLineId`, `statementImportId`, `statementFileSha256`, `sourceArReceiptEventId`, `amountCents`, `currency` | Statement-backed settlement links an existing AR receipt event to a matched bank statement line; this is not an AR receipt creation event. |
| `TREASURY_PROVIDER_PAYMENT_POSTED` | `contractVersion`, `paymentId`, `sourceAccountId`, `bankGlAccountId`, `transactionId`, `statementImportId`, `statementFileSha256`, `sourceFormat`, `parserVersion`, `statementLineId`, `lineNumber`, `parsedRecordSha256`, `externalReference`, `signedAmountCents`, `amountCents`, `currency`, `valueDate`, `postedDate`, `counterpartyName`, `description` | Emitted for a cleared negative `PAYMENT` transaction that uniquely matches a released provider payment with fully allocated components. Books requires a posting rule for the debit account and credits the mapped Treasury bank control account. |
| `TREASURY_AP_PAYMENT_SETTLED` | `contractVersion`, `bankGlAccountId`, `payables{paymentBatchId,paymentItemId,invoiceId,supplierId,paymentItemIdempotencyKey,handoffEventId,handoffPayloadSha256}`, `booksInvoice{ledgerEventId,journalEntryId,amountCents,currency}`, `treasuryPayment{paymentId,treasuryAccountId,executionReference,executionRecordedAt}`, `treasuryTransaction{transactionId,amountCents,currency,externalReference,valueDate}`, `statementEvidence{statementImportId,statementFileSha256,sourceFormat,parserVersion,statementLineId,lineNumber,parsedRecordSha256,signedAmountCents,currency,externalReference,valueDate}` | Bank-evidenced settlement is assembled from Payables handoff, Books invoice posting, Treasury payment execution, outgoing transaction and imported statement evidence. This is a nested v1 contract, not a simple `{amountCents}` event. |
| `LOAN_OPENING_RECORDED` | `facilityId`, `trancheId`, `trancheCode`, `amountCents`, `establishmentFeeCents`, `originalEirAnnual` | Tranche drawdown/opening; fee and original effective-interest rate are explicit producer facts. |
| `LOAN_REPAYMENT_POSTED` | `facilityId`, `trancheId`, `amountCents`, `principalCents`, `interestCents` | Repayment splits total cash into principal and interest. |
| `LOAN_INTEREST_ACCRUED` | `facilityId`, `amountCents`, `days`, `undrawnLimitCents` | Current verified producer is undrawn commitment-fee accrual; `amountCents` is the fee, not a general interest schedule. |
| `LOAN_LIABILITY_RECLASSIFIED` | `asOfDate`, `autoReverseDate`, `amountCents`, `totalCarryingCents`, `totalCurrentCents`, `totalNonCurrentCents`, `covenantBreachReclassifiedCount`, `journalLinesSpec[]` | Reclassification includes two producer-supplied role/side/amount line descriptors. This is an existing payload shape; whether journal instructions belong in the domain event is not re-decided in AC-01. |
| `LOAN_MODIFIED_OR_EXTINGUISHED` | `trancheId`, `modificationType`, `isSubstantialModification`, `pvDeltaPct`, `amountCents`, `pnlGainLossCents`, `breakCostCents`, `feeWriteoffCents` | Modification/extinguishment producer facts; preserve current semantics in v1 schema. |
| `PAYABLES_INVOICE_POSTED` | `invoiceId`, `supplierId`, `subtotalCents`, `taxCents`, `taxTreatment`, `amountCents` | Emitted only on the matched invoice path (`emitOutboxOnMatch && matchStatus === 'MATCHED'`). The separate Payables-to-Treasury batch handoff and Payables-to-Assets capital-purchase request are different interactions, not additional Books ledger-event payloads. |
| `PAYABLES_PAYMENT_DISPATCHED` | Receiver-observed `debitAccountId`, `creditAccountId`, `amountCents` | Books handler-only declaration; empty producer list and `DECLARED_ONLY`. Current Payables batch handoff is a separate Treasury interaction. |
| `AR_INVOICE_POSTED` | `amountCents`, `subtotalCents`, `taxCents`, `taxTreatment: TAX_EXCLUSIVE`, `lines[]` (`sourceLineId`, `lineNumber`, `amountCents`, `taxCode`, optional tax-code/version/rate/applicability/recoverability/report snapshots), `invoiceId`, `invoiceType: INVOICE`, `invoiceNumber`, `customerId`, `currency` | Invoice producer does not emit quantity/unit-price fields in this event payload. Tax snapshot fields are included when a source line has a tax-code version; the Books schema preserves that optional variant. |
| `AR_DEBIT_MEMO_POSTED`, `AR_LATE_FEE_POSTED` | `amountCents`, `subtotalCents`, `taxCents`, `taxTreatment`, `lines[]`, `invoiceId`, `relatedInvoiceId`, `invoiceType`, `invoiceNumber`, `customerId` | Same adjustment producer branches by fixed `invoiceType`; each line requires positive quantity/unit price and the complete tax-code/version/rate/applicability/recoverability/report-category snapshot. Tax applicability preserves `both` and `sales`. |
| `AR_CASH_RECEIVED` | `amountCents`, `receiptId`, `customerId`, `receiptReference`, `method` | Receipt creation. `customerId` may be absent or null; `receiptReference` may be empty; method is constrained to ACH/EFT/CHECK/CARD/WIRE/CASH/OTHER. |
| `AR_CASH_APPLIED` | `amountCents`, `receiptId`, `invoiceId`, `applicationId`, `customerId` | Application of a receipt to one invoice; one event per resolved application. |
| `AR_CASH_APPLICATION_REVERSED` | `amountCents`, `receiptId`, `invoiceId`, `applicationId`, `reversalId`, `customerId` | Reverses one posted receipt application; restores AR balance and unapplied cash after Books acknowledgement. |
| `AR_CASH_RECEIPT_REVERSED` | `amountCents`, `receiptId`, `reversalId`, `customerId` (nullable/optional) | Reverses a fully unapplied posted receipt; restores AR Cash Clearing against Unapplied Customer Cash. |
| `AR_CREDIT_MEMO_POSTED` | `amountCents`, `subtotalCents`, `taxCents`, `taxTreatment: TAX_EXCLUSIVE`, `lines[]` (`sourceLineId`, `lineNumber`, `amountCents`, `taxCode`, optional tax snapshots), `invoiceId`, `originalInvoiceId`, `invoiceType: CREDIT_MEMO`, `invoiceNumber`, `customerId` | Credit memo lines preserve original source-line identity and do not include adjustment-only quantity/unit-price fields. |
| `AR_WRITE_OFF` | `amountCents`, `invoiceId`, `writeOffId` | Emitted after approval; preparer/approver separation is enforced in the producer workflow, while actor provenance is attached separately to the outbox record. |
| `AR_BAD_DEBT_PROVISION` | `amountCents`, `provisionId`, `period`, `riskClass`, `customerId` | Period is `YYYY-MM`; risk class may be absent/empty or `LOW`, `STANDARD`, `ELEVATED`, `HIGH`, `UNRATED`; customer scope may be absent or null. |
| `STOCK_CONSUMABLE_PURCHASED` | `itemId`, `batchId`, `units`, `amountCents` | Consumable purchase from `stock_consumable_movements`; amount is converted total cost in cents. |
| `STOCK_CONSUMABLE_CONSUMED`, `STOCK_CONSUMABLE_ADJUSTED` | `itemId`, `units`, `amountCents`, `movementType` | Shared depletion path; `movementType` distinguishes `CONSUME_OUT` from `WASTE_OR_SPOILAGE`. |
| `STOCK_INVENTORY_PURCHASED` | `movementId`, `itemId`, `sku`, `quantity`, `unitCostCents`, `amountCents`, `inventoryAccountId`, `offsetAccountId` | Purchase movement facts; quantity and unit cost are separate from extended amount. |
| `STOCK_INVENTORY_SOLD` | `movementId`, `itemId`, `sku`, `quantity`, `amountCents`, `costingMethod`, `cogsAccountId`, `inventoryAccountId` | `amountCents` is COGS, not sales proceeds. |
| `STOCK_INVENTORY_COUNT_ADJUSTED` | `movementId`, `itemId`, `sku`, `quantityDelta`, `adjustmentDirection`, `amountCents`, `shrinkageAccountId`, `inventoryAccountId` | Count adjustment is signed by `quantityDelta`; direction is also explicitly emitted. |
| `STOCK_INVENTORY_MOVEMENT_REVERSED` | `originalMovementId`, `originalBooksEventId`, `originalJournalEntryId`, `compensatingMovementId`, `originalEventType`, `reason`, `reversalDate` | Reversal references both the original Stock movement and its Books event/journal, plus the compensating movement. |
| `STOCK_INVENTORY_COST_REVALUED` | `correctionId`, `replayId`, `itemId`, `correctedMovementId`, `affectedIssueMovementId`, corrected/affected Books event and journal IDs, `correctedMovementEventType`, `affectedIssueEventType`, `costingMethod`, `recordedCostCents`, `recalculatedCostCents`, `costDeltaCents` | Source-derived by `apps/stock/inventory-revaluation-facts.js` and persisted by `apps/stock/inventory-revaluation-persistence.js`; delivery remains opt-in. The exact canonical constraints are already documented in the Stock/Books API specifications and covered by the dedicated schema branch. |
| `PROJECT_COST_ALLOCATED` (v2) | `projectId`, `wbsElementId`, `costEntryId`, `costType`, `effectiveTreatment`, `amountCents`, `currency`, `effectiveDate`, `sourceModuleKey`, `sourceRecordRef`, `sourceBooksEventId`, `allocationIdentity`, `allocationRevision` (optional correction link) | Source-linked attribution/reclassification of an already-recognised source posting; Books validates source posting/amount and does not credit cash/AP/inventory/payroll again. v1 remains legacy-only. |
| `PROJECT_BILLABLE_WIP_ACCUMULATED` / `PROJECT_BILLABLE_WIP_RELEASED` / `PROJECT_POC_REVALUED` | Scoped project/WBS/source-cost/WIP facts; PoC carries cumulative earned revenue, billings and contract asset/liability with period/revision | Distinct approved facts; AC-03 production producer/receiver paths verified in PR #1308 (`4a37d79d`). |
| `investment.trade_buy` | `tradeId`, `securityId`, `side: 'BUY'`, `amountCents`, `costBasisCents` | Buy event carries net settlement as both amount and cost basis. |
| `investment.trade_sell` | `tradeId`, `securityId`, `side: 'SELL'`, `amountCents`, `netSettlementCents`, `grossProceedsCents`, `feeCents`, `costBasisCents`, `realizedGainCents` | Sell event preserves gross proceeds, fees, net settlement, cost basis and realised gain separately. |
| `ASSET_CAPITALIZED` | `assetId`, `sourceProjectId`, `amountCents` (manual path); or `assetId`, `amountCents`, `acquisitionRequestId`, `sourceSystem`, `sourceInvoiceId`, `sourceInvoiceLineId`, `invoiceNumber` (Payables acquisition path) | Two real producer paths currently emit different payload shapes under the same event type. The schema must preserve both legitimate variants (or a precisely equivalent union) and must not assume `sourceProjectId` is always present. |
| `ASSET_DEPRECIATION_POSTED` | `assetId`, `periodDate`, `amountCents` | Monthly depreciation run. |
| `ASSET_DISPOSED` | `assetId`, `costCents`, `accumulatedDepreciationCents`, `proceedsCents`, `disposalCostsCents`, `netBookValueCents`, `gainLossCents`, `amountCents` | Disposal carries the gross asset cost, accumulated depreciation, proceeds, costs and NBV separately. |
| `LEASE_LIABILITY_RECLASSIFIED` | `asOfDate`, `autoReverseDate`, `amountCents`, `totalCarryingCents`, `totalCurrentCents`, `totalNonCurrentCents`, `contractCount`, `journalLinesSpec[]` | Producer includes two role/side/amount line descriptors. |
| `LEASE_MODIFIED_OR_REMEASURED` | Modification path: `contractId`, `modificationType`, `scheduleVersion`, `amountCents`, `liabilityAdjustmentCents`, `rouAdjustmentCents`, `pnlGainLossCents`; FX path: `contractId`, `aasb121FxRemeasurement`, `leaseCurrency`, `functionalCurrency`, `historicalFxRate`, `closingFxRate`, `amountCents`, `unrealizedFxGainLossCents`; CPI path: `accountingStandard`, `remeasured`, `liabilityAdjustmentCents`, `newLiabilityCents`, `newRouAssetCents`, `variableLeaseExpenseDeltaPerPeriodCents` | The CPI result shape is defined by `apps/leasing/accounting-engine.js::applyCpiRentReset()`. CPI only emits when `remeasured` is true. This event name has materially different producer variants; the immutable schema must represent each explicit variant without broadening to arbitrary objects. |
| `LEASE_CASUALTY_OR_TERMINATED` | `contractId`, `modificationType`, `scheduleVersion`, `amountCents`, `liabilityAdjustmentCents`, `rouAdjustmentCents`, `pnlGainLossCents` | Current modification producer selects this event for `EARLY_TERMINATION`. |
| `lease.accepted`, `lease.commenced`, `lease.schedule_posted`, `lease.modified`, `lease.rate_adjusted`, `lease.casualty_settled`, `lease.terminated_early`, `lease.expired`, `lease.asset_disposed` | `amountCents` (required); `debitAccountId`, `creditAccountId` (optional); `taxTreatment` (optional when contract configured); arbitrary additional properties from request `payload` | All nine legacy event names are emitted through `POST /api/v1/contracts/:id/events` → `transitionAndEmitEvent()`. The public schedule UI supplies `amountCents` and `description`; the route spreads request `payload` into the event. This is intentionally recorded as a weak/distributed current contract, not a strict producer schema. The event names do not each have a separate domain-specific producer constructor. |
| `LEASE_NOVATED_OPENING_RECORDED` | `profileId`, `openingVersion`, `openingPoolCents`, `poolAssetAccountId`, `openingBalanceEquityAccountId`, `deeds[]` (`deedId`, `residualSavingsCents`, `residualAssetAccountId`) | `deeds[].asOfDate` is used to establish a single common envelope effective date but is intentionally omitted from the persisted payload array. |
| `LEASE_NOVATED_OPENING_REVERSED` | `profileId`, `openingVersion`, `originalEventId`, `reason` | Reversal payload from the Novated opening workflow. |

**Payload-shape exceptions preserved by the published AC-02.2 artifacts**

- `ASSET_CAPITALIZED` retains both source-backed payload variants (manual and Payables acquisition) in its immutable schema.
- `LEASE_MODIFIED_OR_REMEASURED` retains the CPI, modification and FX variants as explicit schema alternatives; do not treat the payload as an unconstrained generic object.
- `LEASE_LIABILITY_RECLASSIFIED` and `LOAN_LIABILITY_RECLASSIFIED` retain their exact `journalLinesSpec[]` item shapes in their published artifacts.
- The source inventory's historical Leasing producer trace should be read alongside the domain artifact's evidence: the shared route is `apps/leasing/app.js::POST /api/v1/contracts/:id/events` → `apps/leasing/service.js::transitionAndEmitEvent()`. The published schemas intentionally preserve the currently observed extensible legacy payload boundary; they do not claim a stricter producer contract than the source supports.
- `LEASE_NOVATED_OPENING_RECORDED` is source-traced to `apps/leasing/novated-opening.js::postOpeningBalance()`; its exact payload constructor is recorded in the table above. `LEASE_NOVATED_OPENING_REVERSED` has its own smaller reversal shape.
- The interaction registry now sources each Books event's `payloadSchema`, stable `contractId`, `schemaId`, artifact locator and digest from the canonical immutable registration. Its `currentValidation` text records that the live receiver resolves the exact ACTIVE pair before inbox/journal mutation.

**Custom Posting Rule event types**

`posting_rules.event_type` is data-defined, not a closed source-code enum. `createPostingRule()` normalizes it to lowercase and accepts any 1–100 character value matching `[a-z0-9._:-]+`; it does not require membership in `SUPPORTED_LEDGER_EVENT_TYPES` or an event-schema registration. Therefore there is no finite, repository-only list of custom event names to enumerate. No deployed ledger database was available to this source audit, so the current active persisted custom-rule values cannot be asserted. For this alpha repository, the auditable runtime policy is that custom names are rejected unless an ACTIVE exact-pair source-controlled registration exists. No deployed ledger database was available to enumerate any persisted custom-rule values. Do not treat Posting Rule rows as event-schema registrations.

**Inventory interpretation and limitations**

- **89 declared names ≠ 92 registrations or active producers.** The source registry records verified producer paths for active/partial paths; `DECLARED_ONLY` rows are handler/vocabulary declarations or contract-only/API-level entries and must not be counted as live producer emissions.
- **Payload semantics are producer-owned.** For rows with a producer path, the producer service and outbox construction are the source of business facts; Books receiver handlers and Posting Rules derive accounting effects. The inventory identifies the authoritative producer file and transport table, but the 92 immutable versioned artifacts record the source-backed required-field, enum, units, ownership and cross-field contract details. Those payload details have been transcribed into the immutable artifacts published under AC-02.2; do not infer them from event names or the event-discovery list.
- **Custom Posting Rule event types are not a second supported-event vocabulary.** `SUPPORTED_LEDGER_EVENT_TYPES` is the 89-name receiver vocabulary; Posting Rule records separately map configured event types to accounting rules. The validator resolves the exact event name and version against the aggregate registry and does not generate schemas for arbitrary names. Custom names require their own source-controlled ACTIVE registration. Posting Rule resolution remains a separate accounting control.
- **Receiver:** every row is delivered to `POST /api/v1/ledger-events`; the service dispatches to Books-owned event handlers and Posting Rule resolution. `entry.books` is the receiver/schema enforcement owner. The producer/domain owner is the namespace owner where `resolveEventNamespaceOwner()` identifies one; generic operational events are external/Books-internal.
- **Published schema coverage:** all 89 supported event names and 92 exact registrations have explicit immutable schema registrations in the aggregate registry. Some legacy Leasing schemas intentionally preserve their observed open-object extension boundary, and producerless declarations remain `DECLARED_ONLY`; neither is a generic schema fallback. These artifacts are selected at runtime by exact pair.
- **Supported versions:** exact versions `1`, `2` and `3` are registered for their declared event pairs. The omitted-field default remains `1`; unregistered pairs fail closed and no generic version fallback exists.

**Source references:** `src/models/accounting/ledger-events.js` (`SUPPORTED_LEDGER_EVENT_TYPES`, `resolveEventNamespaceOwner()`); `src/models/shared/interaction-contract-registry.js` (`EVENT_PRODUCER_TRACE`, `eventRecords`); `src/models/shared/contract-schema-validator.js` (`buildLedgerEventPayloadSchema()`, `validateLiveLedgerEventContract()`); `src/controllers/ledger-events.js` (`POST /ledger-events`); Books posting-rule resolution in `src/models/accounting/ledger-events.js` and `src/models/accounting/posting-rules.js`.

### 2.3 Treasury and Loans immutable v1 payload artifacts (#1275)

Issue #1275 publishes fifteen explicit `(eventType, eventVersion: 1)` schema registrations in `src/models/shared/books-ledger-event-schemas/treasury-and-loans.js`. Each has a unique contract ID and schema ID, pinned SHA-256 digest, business owner, Books receiver boundary, producer evidence and truthful implementation disposition. The live validator selects these artifacts through exact-pair registry lookup.

| Event | Schema ID suffix | Producer disposition | Payload contract boundary |
|---|---|---|---|
| `TREASURY_OPENING_RECORDED` | `treasury.opening.recorded/v1` | source-backed producer; status in artifact | Explicit event-specific v1 schema; see artifact |
| `TREASURY_TRANSFER_SETTLED` | `treasury.transfer.settled/v1` | source-backed producer; status in artifact | Explicit event-specific v1 schema; see artifact |
| `TREASURY_AR_RECEIPT_SETTLED` | `treasury.ar.receipt.settled/v1` | source-backed producer; status in artifact | Explicit event-specific v1 schema; see artifact |
| `TREASURY_AP_PAYMENT_SETTLED` | `treasury.ap.payment.settled/v1` | source-backed producer; status in artifact | Explicit event-specific v1 schema; see artifact |
| `TREASURY_AP_PAYMENT_RETURNED` | `treasury.ap.payment.returned/v1` | source-backed producer; status in artifact | Explicit event-specific v1 schema; see artifact |
| `TREASURY_PROVIDER_PAYMENT_POSTED` | `treasury.provider.payment.posted/v1` | source-backed producer; status in artifact | Explicit event-specific v1 schema; see artifact |
| `TREASURY_BANK_FEE_POSTED` | `treasury.bank.fee.posted/v1` | source-backed producer; status in artifact | Explicit event-specific v1 schema; see artifact |
| `TREASURY_INTEREST_EARNED` | `treasury.interest.earned/v1` | source-backed producer; status in artifact | Explicit event-specific v1 schema; see artifact |
| `TREASURY_DEPOSIT_PLACED` | `treasury.deposit.placed/v1` | DECLARED_ONLY; no verified producer | Explicit event-specific v1 schema; see artifact |
| `TREASURY_DEPOSIT_MATURED` | `treasury.deposit.matured/v1` | DECLARED_ONLY; no verified producer | Explicit event-specific v1 schema; see artifact |
| `LOAN_OPENING_RECORDED` | `loan.opening.recorded/v1` | source-backed producer; status in artifact | Explicit event-specific v1 schema; see artifact |
| `LOAN_INTEREST_ACCRUED` | `loan.interest.accrued/v1` | source-backed producer; status in artifact | Explicit event-specific v1 schema; see artifact |
| `LOAN_REPAYMENT_POSTED` | `loan.repayment.posted/v1` | source-backed producer; status in artifact | Explicit event-specific v1 schema; see artifact |
| `LOAN_INTEREST_ADJUSTED` | `loan.interest.adjusted/v1` | DECLARED_ONLY; no verified producer | Explicit event-specific v1 schema; see artifact |
| `LOAN_LIABILITY_RECLASSIFIED` | `loan.liability.reclassified/v1` | source-backed producer; status in artifact | Explicit event-specific v1 schema; see artifact |
| `LOAN_MODIFIED_OR_EXTINGUISHED` | `loan.modified.or.extinguished/v1` | source-backed producer; status in artifact | Explicit event-specific v1 schema; see artifact |

**Treasury producer facts and qualifications**

- `TREASURY_OPENING_RECORDED`, `TREASURY_BANK_FEE_POSTED`, `TREASURY_INTEREST_EARNED` and `TREASURY_TRANSFER_SETTLED` share the current `recordTransaction()` constructor: required `accountId`, `transactionId`, `amountCents`, with optional `debitAccountId` and `creditAccountId`. The amount is absolute cents. Statement-backed fee/interest emission supplies only the common three fields.
- `TREASURY_AR_RECEIPT_SETTLED` links an existing AR receipt to matched bank-statement evidence; it is not an AR receipt creation event.
- `TREASURY_AP_PAYMENT_SETTLED` retains nested Payables handoff, Books invoice, Treasury execution, outgoing transaction and statement-evidence lineage.
- `TREASURY_AP_PAYMENT_RETURNED` retains original settlement references and independently matched return evidence, including match decision and approver. It is a compensating event, not mutation of the original settlement.
- `TREASURY_DEPOSIT_PLACED` and `TREASURY_DEPOSIT_MATURED` have no verified current producer. They are `DECLARED_ONLY`, have empty producer lists and no invented required payload fields; follow-up #1133 owns producer/domain completion.

**Loan producer facts and qualifications**

- `LOAN_OPENING_RECORDED` is the tranche drawdown payload: facility/tranche identity, tranche code, principal amount, establishment fee and original EIR.
- `LOAN_INTEREST_ACCRUED` currently represents the verified undrawn commitment-fee accrual producer. `amountCents` is that fee; `days` and `undrawnLimitCents` are explicit facts, not a general interest schedule.
- `LOAN_REPAYMENT_POSTED` carries total cash plus its principal/interest split.
- `LOAN_LIABILITY_RECLASSIFIED` carries reporting dates, carrying/current/non-current totals, covenant-breach count and the existing two role/side/amount `journalLinesSpec[]` descriptors. Those descriptors remain producer facts, not Books journal authority; Books derives the journal from totals and canonical borrowing roles.
- `LOAN_MODIFIED_OR_EXTINGUISHED` uses immutable v3 maturity-split business facts with current and non-current derecognition/recognition amounts, settlement consideration and P&L gain/loss. v2 remains legacy compatibility; v1 is rejected.
- `LOAN_INTEREST_ADJUSTED` has no verified producer and remains `DECLARED_ONLY` with an empty producer list. #1112 confirmed the handler-only classification; broader Loan lifecycle tracking remains under #1033.

The three producerless declarations do not imply producer implementation or activation. Artifact publication does not alter producer behaviour, posting rules, accounting treatment, event vocabulary or live runtime validation.
### 2.2 Approved independent versioning model (#1265 AC-02)

The normative versioning decision is [ADR-0037 — Independent Business-Event and Security-Envelope Versioning](../adr/0037-independent-business-event-and-security-envelope-versioning.md). PR #1268 enforces strict raw event-version typing and preserves the omitted-field v1 default. AC-02 now publishes the exact-pair immutable schema registry; #1269 AC-03.1 now enforces exact ACTIVE registry lookup in the live receiver and removes generic schema synthesis.

**Independent identities and ownership**

- A Books business-event contract is identified by the exact pair `(eventType, eventVersion)`. `eventVersion` is a positive integer scoped to that event type; it is not a global version shared by all event types.
- The logical security-envelope version is `contractVersion`, owned by #1104. The current wire encoding maps both the `v2.` prefix and signed payload `v: 2` to logical `contractVersion: 2`. Both wire markers must agree. The accepted security specification allows the logical contract to be grouped/encoded differently; a literal `contractVersion` JSON property is not required in the current representation.
- These two versions evolve independently. Envelope version changes do not select or reinterpret business payload schemas; event version changes do not alter envelope validation or security authority.
- The producer/domain owns event meaning and proposes its event version. Books owns receiver-side support policy, schema selection and validation before posting. #1104 owns security-envelope semantics; shared platform code implements signing and verification.

**Compatibility and rollout**

- Receiver support is explicit and independent for envelope versions and each `(eventType, eventVersion)` pair. No version is inferred from a successful authentication, registry membership, API path, another version field or a “latest” default.
- Deploy and verify receiver support before enabling producers to emit a new version. During a bounded rollout, retain the prior version only where rollback requires it and both versions are independently validated.
- Unsupported versions and unknown event/version pairs fail closed before mutation or posting. No automatic downgrade, coercion, schema guessing or silent transformation is allowed.
- Existing Books v1 API behaviour that defaults an omitted `eventVersion` to 1 is preserved for compatibility. Omission means exactly v1, never latest; any producer introducing a later version must send it explicitly. Supplied values must be positive safe JSON integers; strings, booleans, fractions, null, zero, negative and unsupported integers are rejected without coercion.
- Retire a version only after producers have stopped emitting it and owners verify that no eligible queued, retryable, replayable or correction-dependent durable work requires it. Historical records remain immutable. No arbitrary grace period is assumed.

**Event-specific schema selection and immutability**

- Books must resolve the exact schema for `(eventType, eventVersion)`; it must not select a schema by event type alone or fall back to a generic/latest schema.
- Canonical payload schema identifiers use `entry://schemas/books/ledger-event/<event-type-slug>/v<eventVersion>`. The registry must expose the schema identifier, accountable producer, receiver, supported status and deprecation state for each pair.
- Unknown event types, unknown version pairs, malformed/non-integer versions and payloads that fail the selected schema are rejected before side effects.
- A published pair is immutable. Changes to field meaning, units/currency/sign, requiredness, type, enum domain, ownership, idempotency or correction/reversal semantics require a new version. A genuinely different business fact requires a new event type.
- An additive optional field may stay within an existing version only when that version explicitly defines a safe extension point and old receivers are required to ignore it. A permissive validator alone does not establish such an extension policy.

**Current event-type/version inventory and target schema key**

The current runtime supports event versions `1`, `2` and `3`. The Books controller validates the raw version and passes it unchanged; the Books service preserves the exact event name. AC-02 has published complete immutable artifact coverage for all 92 exact registrations, and the production receiver selects those artifacts by exact pair. The rows below are representative, not the registry itself.

| Event type | Current supported version | Current schema identifier | Approved target lookup |
|---|---:|---|---|
| `PROJECT_COST_ALLOCATED` | `1` (legacy) / `2` (source-linked current contract) | `v1` legacy / `entry://schemas/books/ledger-event/project.cost.allocated/v2` | `(PROJECT_COST_ALLOCATED, 2)` for v2 source-linked; v1 compatibility only |
| `PROJECT_BILLABLE_WIP_ACCUMULATED` | `1` | `entry://schemas/books/ledger-event/project.billable.wip.accumulated/v1` | `(PROJECT_BILLABLE_WIP_ACCUMULATED, 1)` |
| `PROJECT_BILLABLE_WIP_RELEASED` | `1` | `entry://schemas/books/ledger-event/project.billable.wip.released/v1` | `(PROJECT_BILLABLE_WIP_RELEASED, 1)` |
| `PROJECT_POC_REVALUED` | `1` | `entry://schemas/books/ledger-event/project.poc.revalued/v1` | `(PROJECT_POC_REVALUED, 1)` |
| `STOCK_INVENTORY_MOVEMENT_REVERSED` | `1` | `entry://schemas/books/ledger-event/stock.inventory.movement.reversed/v1` | `(STOCK_INVENTORY_MOVEMENT_REVERSED, 1)` |
| `STOCK_INVENTORY_COST_REVALUED` | `1` | `entry://schemas/books/ledger-event/stock.inventory.cost.revalued/v1` | `(STOCK_INVENTORY_COST_REVALUED, 1)` |
| Event type without an ACTIVE exact schema registration | `1` | No payload schema ID; no fallback is generated | Reject as `400 EVENT_SCHEMA_VALIDATION_FAILED` before inbox/journal mutation; durable rejection is recorded. |
| A registered event type with an unregistered version | — | No schema for that pair | Reject; do not select the nearest/latest schema |

**Receiver validation decision matrix**

| Condition | Required receiver outcome |
|---|---|
| Security envelope has unsupported/malformed logical `contractVersion`, or its wire prefix and signed `v` disagree | Reject before trusting envelope claims or performing side effects. |
| Security envelope is valid, but `eventType` is unknown | Reject; do not infer a schema from payload shape. |
| `eventVersion` is malformed or unsupported | Reject with `400 UNSUPPORTED_EVENT_VERSION`; do not coerce, default to latest or select another version. The existing omitted-field v1 route default is the explicit legacy exception. |
| Exact event-type/version pair is supported, but payload fails its immutable schema | Reject before mutation/posting and record the non-retryable schema rejection. |
| Event schema is valid, but producer authority, tenant/ledger scope, idempotency or Books business/accounting controls fail | Reject under the independent failing control; schema validity is not authorisation or posting approval. |
| Envelope and exact event schema both validate and all independent authority/scope/business controls pass | Continue to the receiver-owned business handler and posting lifecycle. |

The Books controller enforces positive safe integer eventVersion values `1`, `2` and `3` (with the explicit omitted-field default), and unsupported HTTP event versions fail closed as `400 UNSUPPORTED_EVENT_VERSION`. The canonical registry contains all 92 exact pairs, and the live receiver selects only an ACTIVE exact registry pair. Posting Rule mapping remains a separate accounting control and does not register custom event types. The signed security-envelope verifier independently enforces the current v2 wire representation; its version lifecycle remains owned by #1104.

**Separate protocol domains**

Accounting command `commandVersion` (implemented under #1207), governance-audit `schemaVersion`, Catalog audit-chain `eventVersion`, provenance and shared-audit `contractVersion`, per-interaction contract versions, Books API/OpenAPI versions, registry metadata and database schema versions retain their existing independent owners. The ADR itself did not implement them; #1206 and #1207 delivered the follow-up contract changes separately.

#### End-to-end live Books event path (observed)

1. A shared Books outbox producer validates its event type, source system, idempotency key, ledger, effective date and payload before dispatch. The adapter signs the module-dispatch HMAC and v2 cross-module security envelope, then POSTs the event body. The JSON body includes `eventVersion` when the outbox row stores `event_version` greater than `1`; otherwise the receiver applies the omitted-field v1 default.
2. The Books HTTP controller reads `body.eventVersion`; if absent it defaults to `1`. It rejects any value outside `SUPPORTED_LEDGER_EVENT_VERSIONS` before calling the model.
3. The controller verifies the security envelope and module-dispatch proof as separate controls. It does not translate the envelope's `v: 2` into a business-event version.
4. The controller passes the validated raw `eventVersion` through to `processLedgerEvent()`. The service preserves the original event name, and `validateLiveLedgerEventContract()` resolves only the exact ACTIVE `(eventType, eventVersion)` registration. There is no generic schema synthesis, case/whitespace aliasing or version fallback.
5. A schema failure is rejected as non-retryable `400 EVENT_SCHEMA_VALIDATION_FAILED` and recorded in `ledger_events_rejections`; unsupported HTTP event versions are rejected earlier as `400 UNSUPPORTED_EVENT_VERSION`.

The completed historical plan `devdocs/plans/completed/2026-12-08-versioning-and-compatibility-matrix-plan.md` describes outbox messages carrying `eventVersion` and overlapping Books support for v1/v2. That is not the current implementation: the shared Books adapter persists and sends explicit event versions, the controller defaults omitted values to v1, and the supported set is `[1, 2, 3]`. Treat the plan's v1/v2 text as historical planning, not a live compatibility guarantee. PR #1268 reconciles the OpenAPI integer declaration with strict controller validation; #1269 AC-03.1 now enforces exact registry lookup with no generic fallback.

The runtime supports registered Books ledger-event versions `1`, `2` and `3`. `LOAN_MODIFIED_OR_EXTINGUISHED` uses v2/v3 and `PROJECT_COST_ALLOCATED` uses v1/v2. Strict version typing and exact version rejection are implemented, and the schema builder receives the exact pair. The validator resolves the exact pair from the immutable registry; event names are case-sensitive and are not trimmed or normalised before lookup. Unknown names, unregistered versions and custom Posting Rule names without an explicit ACTIVE schema registration fail closed. Extending the global supported-version list alone is not sufficient.

#### Evidence and test coverage

- Runtime source: `src/controllers/ledger-events.js` (HTTP default and supported-version rejection); `src/models/accounting/ledger-events.js::processLedgerEvent` (receiver-side v1 validation); `packages/shared-outbox/index.js::createBooksOutboxAdapter` (producer pre-validation, security envelope and body); `packages/shared-config/trusted-url.js` (security proof formats and provenance); `src/models/shared/contract-schema-validator.js` (live event, command and legacy schemas); `src/models/shared/governance-audit-contract.js` (governance schema v2).
- Contract tests: `test/contracts/events/runtime-schema-enforcement.test.js` verifies live v1 event validation, rejects malformed/unsupported event versions at the canonical validator, asserts rejected event versions create no inbox or journal rows, verifies command payload-schema rejection before mutation, and exercises the governance-audit validator. `test/contracts/events/independent-versioning.test.js` proves event v1 and security-envelope v2 are independently validated. `test/contracts/events/cross-module-conformance.test.js` covers the legacy helper and HMAC dispatch proof. `test/contracts/manifests/compatibility-matrix-drift.test.js` checks the published Books compatibility matrix and supported ledger-event version declaration. `test/integration/catalog/catalog-audit-hardening-744.test.js` exercises the Catalog audit-chain v2 record format and hash verification.
- Coverage limitation: the current tests exercise the canonical validator/service and independent envelope verifier, but do not provide a mounted HTTP-controller test proving the omitted-version default and `400 UNSUPPORTED_EVENT_VERSION` response for malformed raw JSON values. The explicit schema-registry follow-up #1269 includes receiver integration coverage for registered and unregistered pairs.


## 3. Delivery, Recovery, and Conformance Gate

### 3.1 Canonical delivery and idempotency identity (AC-02.1)

A Books ledger event has two related but distinct identities:

- **Contract identity:** the exact, case-sensitive pair (eventType, eventVersion).
- **Operation/delivery identity:** the stable producer idempotency key, scoped to the authenticated producer instance (sourceSystem + sourceModuleGuid), Books entity and ledger, and the business operation.

For one operation key, the receiver must calculate a canonical fingerprint over the exact event contract pair, authenticated producer instance, entity/ledger scope, effective date, external reference, canonical business payload, provenance digest, and every other accepted field that can alter the resulting journal or durable audit record. The contract must explicitly classify top-level description and processing flags that affect journal construction; transport-only request IDs, trace IDs, dispatcher-worker identity, envelope signature and expiry are not business-event identity.

- Same operation key + same canonical fingerprint returns the original durable Books event and journal identifiers without creating another inbox row or journal.
- Same operation key + any different business-significant fingerprint value (including eventVersion or authenticated producer instance) returns a permanent conflict (409 IDEMPOTENCY_KEY_CONFLICT) before a second journal or side effect.
- Producer outboxes persist the selected eventVersion and the shared Books adapter sends it explicitly. The Books inbox persists eventVersion and authenticated producer instance with the idempotency fingerprint so the accepted contract can be reconstructed from the durable record.
- A retry after timeout-after-commit reuses the original operation key and fingerprint. A genuinely new business operation receives a new key. A correction/reversal is a new linked business event, not mutation of the original key or payload.

### 3.2 Current implementation evidence and deviations (reconciled 2027-01-03)

The following baseline behaviour is verified by source and tests:

- The shared SQLite outbox claims rows transactionally with a lease token, fences subsequent writes by that token, preserves per-aggregate ordering, applies bounded retry/backoff, and validates Books acknowledgements before marking source rows posted.
- Books serializes inbox idempotency with a transaction and unique key. Existing tests prove same-key/same-payload replay, changed-payload conflict (409), and concurrent different-payload requests producing one inbox row and one journal.
- The shared Books adapter signs the module-dispatch HMAC and v2 security envelope. The Books receiver validates both proofs independently.
- The shared adapter forwards `eventVersion` when a row stores `event_version` greater than `1`. Assets, Loans and Projects outboxes persist that column for versioned producers.
- Loan outbox enqueue requires an explicit operation key where configured. It compares the stored event type, scope, external reference and payload fingerprint before returning a replay.
- Shared outbox rejection classification treats HTTP `409` and `IDEMPOTENCY_KEY_CONFLICT` as permanent dead-letter outcomes.
- The Loans recovery-list route uses `mapOutboxRecoveryRows()` to project stored rows. The shared recovery helper is covered by contract tests.

Remaining implementation deviations recorded for transparency:

1. The shared outbox schema helper does not add `event_version`. Versioned module outboxes own that column. The receiver keeps the omitted-field v1 default.
2. The Books inbox has no `event_version` column. Its idempotency fingerprint omits `eventVersion` and authenticated `sourceModuleGuid`.
3. The shared event queue has no generic dead-letter replay operation. Explicit replay or correction remains module-specific. Owners define authorised recovery workflows.

These are implementation boundaries, not alternate contract semantics. The acceptance requirement below remains normative.

- **Atomic persistence:** Business mutations and queued event rows commit or roll back inside one withTransaction block.
- **Two-identifier acknowledgement:** Books acknowledgements must return both ledgerEventId and journalEntryId. Malformed acknowledgements never mark an event posted.
- **Permanent vs. transient errors:** Permanent 4xx rejections, including 409 idempotency conflicts, move immediately to dead_letter. Transient 408/429/5xx and timeout-after-commit failures retry safely using the stable idempotency key without duplicate postings.
- **CI release gate:** npm run check:compatibility runs test/contracts/events/cross-module-conformance.test.js (including the full Payables adapter lifecycle and deliberate fault-injection tests) alongside compatibility-matrix-drift.test.js on every push and pull request.
- **Atomic persistence:** Business mutations and queued event rows commit or roll back inside one `withTransaction` block.
- **Two-identifier acknowledgement:** Books acknowledgements must return both `ledgerEventId` and `journalEntryId`. Malformed acknowledgements never mark an event posted.
- **Permanent vs. transient errors:** Permanent `4xx` rejections move immediately to `dead_letter`. Transient `5xx` and timeout-after-commit failures retry safely using the stable idempotency key without duplicate postings.
- **CI release gate:** `npm run check:compatibility` runs `test/contracts/events/cross-module-conformance.test.js` (including the full Payables adapter lifecycle and deliberate fault-injection tests) alongside `compatibility-matrix-drift.test.js` on every push and pull request.

## 4. Open Module-Specific Follow-Ups

The issue references below are historical from the initial conformance audit and are not the current owner list. Current active status and ownership are maintained in parent #1041, its linked module issues and `openFollowUps` in `CROSS_MODULE_CONTRACT_REGISTRY`. Do not treat the historical #131/#141/#183/#232/#233/#248 list as a current completion checklist.


## 5. Business interaction catalogue

The technical module-role registry and event-envelope validator do not, by themselves, define the business meaning or ownership of every cross-module interaction. The canonical business-facing source of truth is in [`docs/specs/cross-module-interaction-catalogue.md`](cross-module-interaction-catalogue.md), tracked by [#1109](https://github.com/chrissherlock/entry/issues/1109).

The catalogue distinguishes business events, commands, queries, acknowledgements/results and transport/security envelopes. Each interaction must identify its business meaning, producer, consumer, contract owner, required facts, preconditions, producer and receiver responsibilities, authority requirements, idempotency/delivery semantics, outcome and lifecycle.

This technical specification remains authoritative for the technical envelope and conformance behaviour. The catalogue is authoritative for business meaning and interaction ownership. The two must map to one another; neither substitutes for the other.

## 6. AC-03.1 reconciliation status

The business catalogue's AC-03.1 reconciliation (§13) is authoritative for the mapping between module identity, module roles, coarse contract registry, compatibility manifests, Books commands/events, OpenAPI, module specifications, producer/receiver source paths and tests.

The following are explicit conformance limitations, not implied successes:

- `CROSS_MODULE_CONTRACT_REGISTRY` covers 12 module declarations; per-interaction schemas and lifecycle metadata live in `src/models/shared/interaction-contract-registry.js` (`v2.4.0`, 109 interactions across 6 commands, 89 ledger events, and 14 non-posting interactions, `schemaGaps: 0`) backed by `src/models/shared/contract-schema-validator.js` and `src/models/shared/books-ledger-event-schema-registry.js` (92 exact immutable registrations).
- **Canonical event naming & bounded dual-acceptance ([ADR-0043](../adr/0043-canonical-ledger-event-naming-and-deprecation-migration.md), `#1208`):** Active Leasing (`apps/leasing/`) and Investments (`apps/investments/`) producers now emit canonical `UPPER_SNAKE_CASE` names (`LEASE_ACCEPTED`..`LEASE_ASSET_DISPOSED`, `INVESTMENT_TRADE_BUY`, `INVESTMENT_TRADE_SELL`). All 16 legacy `dot.lowercase` aliases remain ACTIVE in `BOOKS_LEDGER_EVENT_SCHEMA_REGISTRY` for receiver-side dual-acceptance replay and are explicitly marked `lifecycle.status = 'deprecated'` with `replacedByEventType`, `replacedByContractId`, and `sunsetCriteria` in `interaction-contract-registry.js`. Books Posting Rule lookup (`resolvePostingRule()`) resolves across canonical and deprecated-alias pairs transparently.
- `validateLiveLedgerEventContract()` is the sole authoritative event-envelope and payload validator for both runtime enforcement and contract conformance tests (the legacy `#129` `validateEventEnvelope()` helper was retired in `#1206`). It resolves the exact ACTIVE immutable registry pair inside `src/models/accounting/ledger-events.js::processLedgerEvent()` and producer-side pre-dispatch validation inside `packages/shared-outbox/index.js::createBooksOutboxAdapter`.
- Books accounting commands enforce explicit `commandVersion` (`SUPPORTED_ACCOUNTING_COMMAND_VERSIONS = [1]`, omitted defaults to `1`, unsupported returns `400 UNSUPPORTED_COMMAND_VERSION` before mutation) and machine-readable per-command payload schemas via `validateAccountingCommandPayload()` inside `src/models/accounting/commands.js::executeCommand()` before opening a mutation transaction (`400 COMMAND_SCHEMA_VALIDATION_FAILED`), and publish `payloadSchema` on `GET /api/v1/accounting/commands/contracts`.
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

For Books ledger events, #1269 / ADR-0038 defines the stricter registry contract: one source-controlled immutable schema artifact for each exact `(eventType, eventVersion)` pair, with a stable contract ID, unique schema ID, schema digest, accountable business owner, producer evidence, receiver boundary, lifecycle state, implementation disposition and supporting evidence. Registry identity is exact and case-sensitive; array position, generated generic schemas and database Posting Rule rows are not schema registrations.

Custom Posting Rule event names require an explicit source-controlled event/schema registration before use. The required namespace is `custom.<canonical-module-id>.<event-name>`. A Posting Rule only maps a registered business event to Books accounting treatment; it cannot create or activate an event contract. Schema acceptance and Posting Rule resolution remain separate receiver controls. See [ADR-0038](../adr/0038-books-ledger-event-schema-registration-and-custom-event-policy.md) and catalogue §9.2.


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

The existing `npm run check:compatibility` runs the cross-module contract suite and compatibility drift tests against `validateLiveLedgerEventContract()` and the canonical interaction registry. Current tests check module-role parity, live event-envelope enforcement, and selected contract mechanisms, but do not by themselves prove complete end-to-end runtime coverage for every declared interaction.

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


## Leasing immutable v1 payload-schema registrations — #1274

The twenty Leasing-owned Books event names now have explicit source-controlled v1 registrations in `src/models/shared/books-ledger-event-schemas/leasing.js`. The registrations are keyed by the exact case-sensitive `(eventType, eventVersion: 1)` pair, use collision-safe stable contract/schema IDs, pin SHA-256 over canonical schema JSON, and identify the owning module, receiver boundary, producer disposition and evidence. The live validator selects these artifacts through the aggregate registry's exact-pair lookup.

| Event type | Contract ID | Schema ID | SHA-256 | Producer disposition |
|---|---|---|---|---|
| `lease.accepted` | `books.event.leasing.legacy.lease.accepted.v1` | `entry://schemas/books/ledger-event/leasing/legacy/lease.accepted/v1` | `c4fe80fd24b29df64ad85a33f59c0ac0097ab91e3833253a630ae21f1815660b` | IMPLEMENTED |
| `lease.commenced` | `books.event.leasing.legacy.lease.commenced.v1` | `entry://schemas/books/ledger-event/leasing/legacy/lease.commenced/v1` | `8ffc31323825cca5e24b4e1cc948238edccada903ed76ffe206a4d913d6a0c17` | IMPLEMENTED |
| `lease.schedule_posted` | `books.event.leasing.legacy.lease.schedule_posted.v1` | `entry://schemas/books/ledger-event/leasing/legacy/lease.schedule_posted/v1` | `cdb053254cc1edb40b2f53d7daad91367421dbe61be98bc972c98b0d5bdd58d5` | IMPLEMENTED |
| `lease.modified` | `books.event.leasing.legacy.lease.modified.v1` | `entry://schemas/books/ledger-event/leasing/legacy/lease.modified/v1` | `1732925cadecaacadc8466f1bed657ff1a79d5fd12ed611437ccf767111bd62d` | IMPLEMENTED |
| `lease.rate_adjusted` | `books.event.leasing.legacy.lease.rate_adjusted.v1` | `entry://schemas/books/ledger-event/leasing/legacy/lease.rate_adjusted/v1` | `c937629b9d021e4c31c2cb93090959077bfe2a4b235191d02a2418b242c3ce58` | IMPLEMENTED |
| `lease.casualty_settled` | `books.event.leasing.legacy.lease.casualty_settled.v1` | `entry://schemas/books/ledger-event/leasing/legacy/lease.casualty_settled/v1` | `cd89b5fed9d8e9c8b9ecdd6e51491067adc44b33c78918419ee75bd7f40fcd1a` | IMPLEMENTED |
| `lease.terminated_early` | `books.event.leasing.legacy.lease.terminated_early.v1` | `entry://schemas/books/ledger-event/leasing/legacy/lease.terminated_early/v1` | `e0b9b5cfd0045610de48871fd98d618fce26d13da0b8b3a6e82a67e46e4ae872` | IMPLEMENTED |
| `lease.expired` | `books.event.leasing.legacy.lease.expired.v1` | `entry://schemas/books/ledger-event/leasing/legacy/lease.expired/v1` | `34a66b9bd9e47e378c225074fdaf56d0a0009ec7d28fc9f1a0345f2c5e782adb` | IMPLEMENTED |
| `lease.asset_disposed` | `books.event.leasing.legacy.lease.asset_disposed.v1` | `entry://schemas/books/ledger-event/leasing/legacy/lease.asset_disposed/v1` | `065d1b9abc8c9694d7fb29bb7ff264501f6015b188e9efaa1433ba4227d0b297` | IMPLEMENTED |
| `LEASE_COMMENCED` | `books.event.leasing.declared.lease_commenced.v1` | `entry://schemas/books/ledger-event/leasing/declared/LEASE_COMMENCED/v1` | `b51fdacb81798f7b1c93a5b857d8aea6858a67d836f8462280fc8337ab517551` | DECLARED_ONLY |
| `LEASE_RENT_BILLED` | `books.event.leasing.declared.lease_rent_billed.v1` | `entry://schemas/books/ledger-event/leasing/declared/LEASE_RENT_BILLED/v1` | `cd7d8c1184824b5bd978c7879da93c25b6885b87ecc3f8c8781004e9a0db9dd4` | DECLARED_ONLY |
| `LEASE_PERIOD_ACCRUAL` | `books.event.leasing.declared.lease_period_accrual.v1` | `entry://schemas/books/ledger-event/leasing/declared/LEASE_PERIOD_ACCRUAL/v1` | `470a340b3f9508d440fac9c15ba852aeec23fb762320389d9cc5992987453fc9` | DECLARED_ONLY |
| `LEASE_PAYMENT_SETTLED` | `books.event.leasing.declared.lease_payment_settled.v1` | `entry://schemas/books/ledger-event/leasing/declared/LEASE_PAYMENT_SETTLED/v1` | `5b5dd0cef9efaad0331052cd74afc998c09b076474e2c596e5084e367dedb39d` | DECLARED_ONLY |
| `LEASE_RESIDUAL_DISPOSED` | `books.event.leasing.declared.lease_residual_disposed.v1` | `entry://schemas/books/ledger-event/leasing/declared/LEASE_RESIDUAL_DISPOSED/v1` | `b1a80a256a4f0abb1db6bcb13516c0a0e18b22efb23448292866bdd211a369fb` | DECLARED_ONLY |
| `LEASE_CREDIT_ADJUSTMENT` | `books.event.leasing.declared.lease_credit_adjustment.v1` | `entry://schemas/books/ledger-event/leasing/declared/LEASE_CREDIT_ADJUSTMENT/v1` | `0e7f6f45915cc4a2f0423290c024a6f27ff1cfae188805ef0342c2db7a8f5316` | DECLARED_ONLY |
| `LEASE_MODIFIED_OR_REMEASURED` | `books.event.leasing.remeasurement.lease_modified_or_remeasured.v1` | `entry://schemas/books/ledger-event/leasing/remeasurement/LEASE_MODIFIED_OR_REMEASURED/v1` | `c6c9d52b52aaff80e25a2d79c982c0da991e95c205aadcaffe85d815d09c478d` | IMPLEMENTED |
| `LEASE_LIABILITY_RECLASSIFIED` | `books.event.leasing.reclassification.lease_liability_reclassified.v1` | `entry://schemas/books/ledger-event/leasing/reclassification/LEASE_LIABILITY_RECLASSIFIED/v1` | `0b80221caa599b0b7ef100fee361af15098f432780f4ca2f4e29cad765cc48f5` | IMPLEMENTED |
| `LEASE_CASUALTY_OR_TERMINATED` | `books.event.leasing.modification.lease_casualty_or_terminated.v1` | `entry://schemas/books/ledger-event/leasing/modification/LEASE_CASUALTY_OR_TERMINATED/v1` | `c925db502f3b59bbe3372f90b913df5c763f68f20e1d290820ff58b1ff63b1ff` | IMPLEMENTED |
| `LEASE_NOVATED_OPENING_RECORDED` | `books.event.leasing.novated.lease_novated_opening_recorded.v1` | `entry://schemas/books/ledger-event/leasing/novated/LEASE_NOVATED_OPENING_RECORDED/v1` | `7e70202c4efe7f3844509403e7a1d7e33cd2a60255313fc84c26b571cd039ffa` | IMPLEMENTED |
| `LEASE_NOVATED_OPENING_REVERSED` | `books.event.leasing.novated.lease_novated_opening_reversed.v1` | `entry://schemas/books/ledger-event/leasing/novated/LEASE_NOVATED_OPENING_REVERSED/v1` | `1cd2fb3b2638006626f4be10c1f1fd3d1f51dd565e33c613480534b23baa1035` | IMPLEMENTED |

### Payload semantics preserved

- **Nine legacy `lease.*` events:** all use `POST /api/v1/contracts/:id/events` → `transitionAndEmitEvent()` → `enqueueOutboxEvent()`. The route requires positive integer `amountCents`, resolves optional debit/credit account IDs from the request or contract, adds contract `role`, `leaseType`, `contractId` and `contractNumber`, may add `taxTreatment`, and spreads arbitrary request `payload` properties into the root outbox payload. Their schema therefore deliberately allows additional properties while typing known fields and forbidding raw journal/posting and trust-spoof fields. It does not pretend the nine names have nine independent closed producer constructors. `lease.schedule_posted` is the public schedule-payment UI caller of the same route.
- **`LEASE_MODIFIED_OR_REMEASURED`:** the single event has three closed variants: modification (`contractId`, `modificationType`, `scheduleVersion`, `amountCents`, and the three adjustment facts); CPI remeasurement (the exact `applyCpiRentReset()` result); and FX remeasurement (currency/rate facts, amount and unrealised FX difference). The CPI producer emits only when the adjustment is non-zero. Books derives the CPI journal from `liabilityAdjustmentCents` and applies fixed Books-owned handlers for all three variants; configurable posting rules cannot override them (#1178).
- **`LEASE_LIABILITY_RECLASSIFIED`:** the producer sends `asOfDate`, `autoReverseDate`, carrying/current/non-current totals, `contractCount`, `amountCents`, and exactly two `journalLinesSpec[]` descriptors: `{ role, side, amountCents }`, with roles `LEASE_LIABILITY_NON_CURRENT` / `LEASE_LIABILITY_CURRENT` and sides `DEBIT` / `CREDIT`. Books ignores `journalLinesSpec` for account selection and derives the two lines from its own Entry.Lease-owned current and non-current lease liability control accounts; those descriptors remain producer facts, not permission for Leasing to prescribe Books journal lines (#1178).
- **`LEASE_CASUALTY_OR_TERMINATED`:** currently emitted by the modification producer only for `modificationType: EARLY_TERMINATION`, with the modification amount and liability/ROU/P&L adjustment facts.
- **Novated opening and reversal:** exact structured payloads are matched to `buildNovatedOpeningBalancePosting()` and `buildNovatedOpeningBalanceReversal()`; the two event types retain their dedicated Books-owned posting handlers and are marked IMPLEMENTED.
- **Six receiver-only names:** `LEASE_COMMENCED`, `LEASE_RENT_BILLED`, `LEASE_PERIOD_ACCRUAL`, `LEASE_PAYMENT_SETTLED`, `LEASE_RESIDUAL_DISPOSED` and `LEASE_CREDIT_ADJUSTMENT` have empty producer lists and `DECLARED_ONLY` status. Their schemas preserve the current receiver-observed generic payload surface; no unverified producer fields are invented.

Schema artifacts and positive/negative tests are in `src/models/shared/books-ledger-event-schemas/leasing.js` and `test/contracts/events/leasing-ledger-event-schema-artifacts.test.js`. This publication does not change producer code, Posting Rules, accounting treatment, event delivery, or runtime validation.

## Projects-to-Assets CIP commissioning contract — #1114

- **Request/approval:** `POST /projects/api/v1/projects/:id/cip-commissionings` validates approved CAPITALIZE_TO_CIP WBS and costs, snapshots source cost ids/hash/version and records request facts. A different approver approves through `POST /projects/api/v1/cip-commissionings/:id/approve`; `reject` records a reason. Approval fails if source costs changed (stale snapshot).
- **Dispatch:** `POST /projects/api/v1/cip-commissionings/dispatch` invokes the mounted tenant Assets service `capitalizeProjectCipAsset` with stable `entry.projects / project_cip:<projectId>` identity and source version. Assets creates or replays one sourced fixed asset (`source_project_id`, cost, in-service date, life) and emits no `asset_events_outbox` event.
- **Project acknowledgement:** Projects persists `linked_asset_id`, marks project CAPITALIZED and selected WBS COMMISSIONED, and enqueues exactly one `PROJECT_ASSET_CAPITALIZED` outbox event (`Dr PPE / Cr CIP`) with idempotency key tied to the commissioning.
- **Accounting boundary:** retries must not create a second asset, outbox event or Books journal. Books handler transfers project CIP to fixed-asset control; source cost entries remain unchanged. Recovery retains approved commissioning with attempts/last_error after Assets/Books failures.
- **Evidence:** `test/integration/cross-module/projects-assets-cip-commissioning.test.js` proves mounted approval, duplicate/lost-response replay, process restart, invalid project/WBS, rejection, stale cost snapshot, scope mismatch and full main-`createApp` reconciliation: CIP balance 120000 becomes zero and fixed-asset control becomes 120000 with one balanced journal, one `PROJECT_ASSET_CAPITALIZED` event, one fixed asset and zero Assets outbox rows.

## Leasing-to-Assets ROU register contract — #1113

- **Contract:** `POST /leasing/api/v1/assets-sync/dispatch` invokes the in-process tenant Assets service `syncRouAsset` for durable `lease_asset_sync_events` (`lease.activated`, `lease.modified`, `lease.terminated`).
- **Identity/version:** The contract uses `source_system='entry.lease'` and `source_record_id='lease_contract:<contractId>'`. The source version comes from the lease accounting schedule version. The stable asset code is `asset_code='ROU-<contractId>'`. Book and ledger scope come from the lease contract.
- **Receiver validation:** Assets enforces unique source identity and equal-version replay. It rejects stale versions and book/ledger scope mismatches. It requires an existing asset for modification or termination. It emits no `asset_events_outbox` rows.
- **Recovery/evidence:** Leasing persists attempts, last_error, synced_asset_id and synced_at. Failed events remain pending for retry after lost response or restart. `test/integration/cross-module/leasing-rou-assets-production-sync.test.js` proves mounted activation, modification, termination, duplicate and lost-response replay, process restart and main `createApp` composition. It also proves missing-asset, stale-version and scope-mismatch failures with zero Assets emission records. Reconciliation assertions confirm one Assets asset keeps the lease source identity, ROU carrying amount, in-service date, useful life, source version and termination state. Dispatch creates no additional Leasing Books outbox rows and no Assets Books outbox rows.

## Leasing-to-Books posting boundary verification — #1178

The Leasing-to-Books boundary now has fixed Books-owned posting handlers. They cover `LEASE_MODIFIED_OR_REMEASURED` (modification, CPI and AASB 121 FX variants), `LEASE_LIABILITY_RECLASSIFIED`, and `LEASE_CASUALTY_OR_TERMINATED`. The existing legacy `lease.*` and Novated opening/reversal handlers remain in place.

- **Receiver validation:** Books verifies the signed `entry.lease` module producer identity, the immutable exact-pair schema registration, and event-specific fact invariants. Caller-supplied journal lines are rejected by schema validation. Configurable posting rules cannot override the fixed lease handlers.
- **Journal derivation:** modification/CPI/FX remeasurement journals are derived from signed adjustment facts against Entry.Lease-owned ROU and lease liability control accounts plus Books-selected P&L accounts. Reclassification posts between distinct current and non-current lease liability control accounts. Early termination derecognises the ROU asset and lease liability, recognises the net gain/loss and credits the Books-selected settlement account for any implied termination penalty.
- **Fail-closed outcomes:** inconsistent adjustment identities, unsupported modification types, zero-effect remeasurements, missing or ambiguous lease control accounts, and untrusted producers reject before journal creation with non-retryable error codes.
- **Reconciliation:** `GET /leasing/api/v1/reconciliation/control-balances` returns `LEASE_LIABILITY`, optional `LEASE_LIABILITY_CURRENT` / `LEASE_LIABILITY_NON_CURRENT`, `ROU_ASSET` and `NOVATED_PACKAGING_POOL` balances with per-role pending outbox net. It includes `ledgerId`, `entityId` and validated `moduleGuid`/`asOf` scope, and translates foreign-currency liability balances to the functional carrying amount. Books tie-out yields `IN_BALANCE` and `TIMING_DIFFERENCE` with zero unexplained variance for the covered lease facts.
- **Reversal and residual boundary:** legacy `lease.*` events support source-linked outbox reversal through `POST /api/v1/contracts/:id/events/:outboxId/reverse`. The fixed enterprise events currently have no source-linked reversal API; corrections are expressed as subsequent lease lifecycle facts. Novated operational pool movements remain outside this reconciliation contract. The six declared-only names remain receiver vocabulary with no producer and are tracked with event-name standardisation under #1208.
- **Evidence:** `test/integration/books/leasing-enterprise-ledger-events.test.js` and `test/integration/cross-module/leasing-books-posting-contract-e2e.test.js`.


## Payables and Receivables immutable v1 payload-schema registrations — #1276

Ten explicit source-controlled Books schema registrations are published in `src/models/shared/books-ledger-event-schemas/payables-and-receivables.js`. Each is keyed by the exact case-sensitive `(eventType, eventVersion: 1)` pair and carries a stable contract ID, schema ID, pinned SHA-256 digest, business owner, producer evidence and Books receiver boundary. Positive/negative fixtures are in `test/contracts/events/payables-and-receivables-ledger-event-schema-artifacts.test.js`.

| Event type | Contract ID | Schema ID | SHA-256 | Producer disposition |
|---|---|---|---|---|
| `PAYABLES_INVOICE_POSTED` | `books.event.payables.invoice.posted.v1` | `entry://schemas/books/ledger-event/payables.invoice.posted/v1` | `4c002790ad1ccf6181a5a58f62ed52f9326822569d0954ae8a8026a0a7779ed6` | IMPLEMENTED |
| `PAYABLES_PAYMENT_DISPATCHED` | `books.event.payables.payment.dispatched.v1` | `entry://schemas/books/ledger-event/payables.payment.dispatched/v1` | `7e0565eaa939b29f4b541de09c5bb48dfc2c466f149acd861f0214ee2531ed50` | DECLARED_ONLY |
| `AR_INVOICE_POSTED` | `books.event.ar.invoice.posted.v1` | `entry://schemas/books/ledger-event/ar.invoice.posted/v1` | `e6d69ecba878893bb94117b370f421f0987301b86557af08399868696d063b64` | IMPLEMENTED |
| `AR_CREDIT_MEMO_POSTED` | `books.event.ar.credit.memo.posted.v1` | `entry://schemas/books/ledger-event/ar.credit.memo.posted/v1` | `e6ff3a19d30d0587dc5800a9d6a6a569d70ded668380351e978c24e4644cce70` | IMPLEMENTED |
| `AR_DEBIT_MEMO_POSTED` | `books.event.ar.debit.memo.posted.v1` | `entry://schemas/books/ledger-event/ar.debit.memo.posted/v1` | `9095e7b93ec0628cd351870f0f94a0670d21b0427df3201b58bbbf04264fdf3a` | IMPLEMENTED |
| `AR_LATE_FEE_POSTED` | `books.event.ar.late.fee.posted.v1` | `entry://schemas/books/ledger-event/ar.late.fee.posted/v1` | `0b484e1b028b62e1f36d7b0d455c81c98805a66d66d8714896fe197821cb2dff` | IMPLEMENTED |
| `AR_CASH_RECEIVED` | `books.event.ar.cash.received.v1` | `entry://schemas/books/ledger-event/ar.cash.received/v1` | `2632468eef90bb885b690699bb95fdd1a09c1ef9d4cca4d96395e4ddaff5a002` | IMPLEMENTED |
| `AR_CASH_APPLIED` | `books.event.ar.cash.applied.v1` | `entry://schemas/books/ledger-event/ar.cash.applied/v1` | `1965a0662c5b58fbb77f2ae46830241675e47eb7b98dd77aa9976265fb7bafbe4` | IMPLEMENTED |
| `AR_CASH_APPLICATION_REVERSED` | `books.event.ar.cash.application.reversed.v1` | `entry://schemas/books/ledger-event/ar.cash.application.reversed/v1` | `041ceb76baec5101a72a1423bbcc5f574205631ff4aac95ee90446377a68a54e` | IMPLEMENTED |
| `AR_CASH_RECEIPT_REVERSED` | `books.event.ar.cash.receipt.reversed.v1` | `entry://schemas/books/ledger-event/ar.cash.receipt.reversed/v1` | `a12f49ac3fc04de1c0d85996fed984355646a8bc089493764193893480dff04e` | IMPLEMENTED |
| `AR_BAD_DEBT_PROVISION` | `books.event.ar.bad.debt.provision.v1` | `entry://schemas/books/ledger-event/ar.bad.debt.provision/v1` | `15ed757547054f93f038ed601dff6a53fe98599af493844953b3027537c3429b` | IMPLEMENTED |
| `AR_WRITE_OFF` | `books.event.ar.write.off.v1` | `entry://schemas/books/ledger-event/ar.write.off/v1` | `2dcc978145110d346c27cb0a30fbf332fb559351990a3eab8b0d4e2981df7823` | IMPLEMENTED |

### Payload semantics preserved

- `PAYABLES_INVOICE_POSTED` is emitted only for the matched supplier-invoice path. Its live payload uses `amountCents` for gross total (not `totalCents`); payment-batch handoff to Treasury is a separate interaction.
- `PAYABLES_PAYMENT_DISPATCHED` remains `DECLARED_ONLY` with an empty producer list; its schema records only the receiver-observed `debitAccountId`, `creditAccountId` and `amountCents` fields. Payables' current payment handoff is not a Books ledger event.
- Receivables invoice lines preserve source-line ID, line number, amount and tax code, plus optional immutable tax-code/version/rate/applicability/recoverability/report snapshots. The invoice event does not invent quantity/unit-price fields.
- Credit memos require `originalInvoiceId`; debit memos and late fees require `relatedInvoiceId` and retain their distinct `invoiceType` values. Invoice and credit-memo lines exclude quantity/unit-price fields; debit-memo and late-fee lines require both because those producers emit them. Tax applicability preserves the source tax-code values `both` and `sales`; adjustment quantity, unit price and all six emitted tax-provenance fields are required, with positive quantity/unit price.
- Receipt and bad-debt provision `customerId` values are nullable. Receipt methods and bad-debt risk classes retain producer allow-lists.
- Cash application, provision and write-off schemas preserve their exact source record IDs and integer-cent amount fields. Nullable/optional customer scope and the empty default risk class remain valid source variants.

Publication does not change producer code, Posting Rules, accounting treatment, delivery or runtime validation. Runtime exact-pair lookup and generic-fallback removal are now implemented and verified under #1269 AC-03.1.

#### AC-02.2 published immutable schema artifacts — Payroll, Projects, Investments, Assets and operational

Issue #1278 publishes fifteen immutable source-controlled (eventType, eventVersion: 1) registrations in `src/models/shared/books-ledger-event-schemas/payroll-projects-investments-assets-operational.js`. The artifacts have unique contract/schema IDs, pinned SHA-256 digests, domain ownership, Books receiver evidence and truthful producer dispositions. The matching contract test is `test/contracts/events/payroll-projects-investments-assets-operational-ledger-event-schema-artifacts.test.js`.

| Event type | Schema ID | Implementation status | Producer |
|---|---|---|---|
| `PAYROLL_RUN_POSTED` | retired event declaration (#1179) | RETIRED | Payroll uses the canonical durable `payroll_posting_operations` + Books `journal.post_external` command path; receiver rejects with `PAYROLL_EVENT_TYPE_RETIRED` |
| `PROJECT_COST_ALLOCATED` v2 | `entry://schemas/books/ledger-event/project.cost.allocated/v2` | IMPLEMENTED | `apps/projects/service.js::recordCostEntry()` (legacy v1 remains compatibility-only) |
| `PROJECT_BILLABLE_WIP_ACCUMULATED` | `entry://schemas/books/ledger-event/project.billable.wip.accumulated/v1` | IMPLEMENTED | `apps/projects/service.js::accumulateBillableWip()` |
| `PROJECT_BILLABLE_WIP_RELEASED` | `entry://schemas/books/ledger-event/project.billable.wip.released/v1` | IMPLEMENTED | `apps/projects/service.js::releaseBillableWip()` |
| `PROJECT_POC_REVALUED` | `entry://schemas/books/ledger-event/project.poc.revalued/v1` | IMPLEMENTED | `apps/projects/service.js::revaluePercentageOfCompletion()` |
| `PROJECT_WIP_RECOGNIZED` | `entry://schemas/books/ledger-event/project.wip.recognized/v1` (legacy declared) | DECLARED_ONLY | None; Books rejects as retired |
| `PROJECT_ASSET_CAPITALIZED` | `entry://schemas/books/ledger-event/projects.asset.capitalized/v1` | DECLARED_ONLY | None verified |
| `INVESTMENT_TRADE_SETTLED` | `entry://schemas/books/ledger-event/investments.trade.settled/v1` | DECLARED_ONLY | None verified |
| `investment.trade_buy` | `entry://schemas/books/ledger-event/investments.trade.buy/v1` | IMPLEMENTED | `apps/investments/service.js` |
| `investment.trade_sell` | `entry://schemas/books/ledger-event/investments.trade.sell/v1` | IMPLEMENTED | `apps/investments/service.js` |
| `investment.dividend_received` | `entry://schemas/books/ledger-event/investments.dividend.received/v1` | DECLARED_ONLY | None verified |
| `investment.realized_gain` | `entry://schemas/books/ledger-event/investments.realized.gain/v1` | DECLARED_ONLY | None verified |
| `ASSET_CAPITALIZED` | `entry://schemas/books/ledger-event/assets.capitalized/v1` | IMPLEMENTED | Direct Assets capitalisation and Payables-originated acquisition capitalisation |
| `ASSET_IMPAIRED` | `entry://schemas/books/ledger-event/assets.impaired/v1` | IMPLEMENTED | `apps/assets/service.js::impairAsset()`; reversal linked via `reversalOfLedgerEventId` |
| `ASSET_DEPRECIATION_POSTED` | `entry://schemas/books/ledger-event/assets.depreciation.posted/v1` | IMPLEMENTED | `apps/assets/service.js` |
| `ASSET_DISPOSED` | `entry://schemas/books/ledger-event/assets.disposed/v1` | IMPLEMENTED | `apps/assets/service.js` |
| `operational.expense` | `entry://schemas/books/ledger-event/operational.expense/v1` | DECLARED_ONLY | Books/API caller only |
| `operational.revenue` | `entry://schemas/books/ledger-event/operational.revenue/v1` | DECLARED_ONLY | Books/API caller only |
| `operational.transfer` | `entry://schemas/books/ledger-event/operational.transfer/v1` | DECLARED_ONLY | Books/API caller only |

The two distinct `ASSET_CAPITALIZED` producers are preserved in one schema because both emit the same event name and compatible required core fields; the acquisition-request variant retains its Payables invoice/source references. The Investments sell contract retains signed net settlement, gross proceeds, fees, cost basis and realised gain facts. Producerless declarations keep an open payload boundary with no invented required producer fields; only optional account identifiers read by the Books handlers are described.

Publication does not alter producer code, Posting Rules, accounting treatment, delivery or runtime validation. Exact-pair runtime lookup and generic-fallback removal are now implemented and verified under #1269 AC-03.1.

## 12. Canonical immutable Books event-schema registry — AC-02

The canonical aggregate is `src/models/shared/books-ledger-event-schema-registry.js`. It composes the five immutable domain artifacts and exposes an exact `(eventType, eventVersion)` pair-keyed registry. Its integrity validator verifies all 92 exact event/version pairs, global contract/schema ID uniqueness, schema `$id` parity, canonical SHA-256 digests, artifact paths, immutable registration/schema objects, lifecycle and implementation status, owner/receiver metadata, and producer evidence. The interaction traceability registry now references these same records rather than synthesising payload schemas through the generic builder.

| Domain artifact | Registrations |
|---|---:|
| Leasing | 20 |
| Treasury and Loans | 17 |
| Payables and Receivables | 10 |
| Stock | 8 |
| Payroll, Projects, Investments, Assets and operational | 16 |
| **Total** | **75** |

All five domain artifact suites and the aggregate registry suite are required evidence for AC-02 publication. AC-03.1 imports the aggregate registry through the canonical validator and uses exact ACTIVE pair lookup in `processLedgerEvent()` before inbox/journal mutation.

## 13. AC-03 exact Books receiver enforcement (#1269)

The production validator imports the canonical aggregate registry. `buildLedgerEventPayloadSchema(eventType, eventVersion)` returns a schema only when the original event name and positive safe-integer version identify an ACTIVE registration; it returns the immutable artifact object itself. There is no generated generic schema, latest/nearest-version fallback, case folding, whitespace trimming or Posting Rule-derived registration. The supported built-in event-name vocabulary is held in `src/models/shared/books-ledger-event-types.js` and re-exported by the Books event service, avoiding a validator/service import cycle. A source-registered custom name must follow `custom.<businessOwner>.<lower-case-name>`; producer ownership is resolved from that exact ACTIVE registration and its producer evidence, never from an unregistered Posting Rule.

The Books service preserves the exact event name received at its boundary before validation. The HTTP controller continues to reject malformed/unsupported versions as `400 UNSUPPORTED_EVENT_VERSION`; omission still means exactly v1 for compatibility. For a well-formed request whose exact pair is not registered—including an unregistered custom Posting Rule name—the validator returns a non-retryable `400 EVENT_SCHEMA_VALIDATION_FAILED`. The service records the rejection in `ledger_events_rejections` before entering the inbox/journal transaction. The rejection audit is the only intended durable write: tests assert zero `ledger_events_inbox` and `journal_entries` rows.

Evidence:
- `test/contracts/events/runtime-schema-enforcement.test.js`: every supported event name resolves to v1; unregistered custom, case-variant, whitespace-variant and unsupported-version pairs return no schema; a synthetic ACTIVE custom registration proves producer ownership resolves only for the exact event/version and matching producer module; service rejection persists the rejection audit and leaves inbox/journal empty.
- `test/integration/books/ledger-event-idempotency-tracing.test.js`: real HTTP receiver rejects unregistered custom and non-canonical event names with `400 EVENT_SCHEMA_VALIDATION_FAILED`, records durable rejections and leaves inbox/journal empty.
- `test/contracts/events/books-ledger-event-schema-registry.test.js` and the five domain artifact suites continue to verify the immutable 75-pair registry and artifact integrity.
- `test/contracts/events/interaction-contract-registry.test.js` verifies the interaction catalogue advertises the enforced exact-pair receiver behaviour.

This gate does not change event payload semantics, producer behaviour, Posting Rule matching, the versioned event policy, security-envelope versioning or Books accounting treatment. AC-04 owns the broader API/OpenAPI/catalogue reconciliation.

## Projects-to-Books cost/WIP business contract — #1181 AC-02

Normative contract: [Projects-to-Books Project Cost and WIP Business Contract](projects-books-cost-wip-business-contract.md).

AC-03 production conformance is verified in PR #1308 (merged `4a37d79d`; exact-head CI 53117057261 22/22, post-merge CI 53117914381 success):
- `PROJECT_COST_ALLOCATED` v2 is source-linked and Books validates the authoritative source posting/amount before reclassification; v1 remains legacy compatibility only.
- `PROJECT_WIP_RECOGNIZED` is retired (`PROJECT_EVENT_TYPE_RETIRED`).
- `PROJECT_BILLABLE_WIP_ACCUMULATED`, `PROJECT_BILLABLE_WIP_RELEASED` and `PROJECT_POC_REVALUED` are implemented, registered and receiver-validated.
- `test/integration/cross-module/projects-books-ac03-production-boundary.test.js` proves the mounted producer→outbox→Books path, acknowledgements, idempotency/conflicts, corrections and fail-closed validation.
- `test/integration/cross-module/projects-books-control-balance-reconciliation.test.js` proves exact PROJECT_WIP/PROJECT_CONTRACT_LIABILITY tie-out for normal, pending, rejected, corrected and reversed facts plus stale/scope/unavailable fail-closed cases.

## Payables-to-Treasury production hand-off boundary — #1111

The accepted service-level hand-off in #588 is now production-reachable through an explicit signed HTTP boundary. It is not a Books ledger-event contract and does not post a Books journal.

- **Payables ingress:** `POST /payables/api/v1/payment-batches/:id/treasury-handoffs` requires `payables:batch:releaser`, authenticated actor context, separation from the batch preparer and an authorized ledger. It creates a durable `pending` hand-off with entity scope from the batch or authorized `X-Entity-Id`.
- **Payables delivery:** `POST /payables/api/v1/treasury-handoffs/dispatch` requires `payables:outbox:releaser` and an authorized ledger. It resolves a trusted Treasury origin from `ENTRY_TREASURY_BASE_URL`, server configuration or the local self-origin. It signs `X-Entry-Module-Key: entry.books.ap`, `X-Module-Guid`, `X-Idempotency-Key` and `X-Entry-Module-Auth`. Untrusted caller URLs fail with `400 UNTRUSTED_SERVICE_URL`.
- **Treasury receiver:** `POST /treasury/api/v1/payables-handoffs` verifies the signed producer, idempotency header/body match and trusted Catalog payables module identity. It validates the delivery envelope, payload digest, entity and ledger scope, currency and one active `OPERATING_TRANSACTION` source account. The route requires the forwarded principal session but not foreign Treasury app permission. Duplicate valid delivery returns the original `treasuryPaymentId`.
- **Lifecycle boundary:** Payables records `HANDED_TO_TREASURY` only after a valid acknowledgement. Treasury creates an `APPROVED` payment and an `ACCEPTED` hand-off link. Hand-off acceptance is not bank execution or Books settlement. Treasury-to-Payables settlement/return state propagation remains under #1042.
- **Retry and recovery:** A timeout after Treasury commit leaves the Payables hand-off `failed`. Retry reuses the same idempotency key and returns the original Treasury payment without creating another payment, link or Books journal. A permanent 4xx receiver rejection becomes `dead_letter` and is not retried.
- **Evidence:** `test/integration/cross-module/payables-treasury-production-handoff.test.js` covers mounted authority, receiver validation, lifecycle separation, timeout-after-commit retry, dead-letter rejection and identity reconciliation. `test/integration/cross-module/payables-treasury-books-settlement-return.test.js` retains the service-level settlement and return lifecycle evidence.

## Investments scoped control-balance reconciliation — #1126

`GET /investments/api/v1/reconciliation/control-balances` requires an authorized book/entity scope and ledger scope. Investments `book_id` maps to response `bookId` and `entityId`; `ledgerId` scopes trades, tax lots, disposals and pending outbox rows. The service rejects missing, invalid, forbidden or mismatched scope. Cost basis is reconstructed as of the requested date in ledger functional currency. Pending outbox projection uses the same book/ledger/entity scope and as-of date.

The Books subledger bridge sends `bookId` and `X-Entity-Id` for Investments and validates returned module, ledger, entity and as-of scope. A wrong scope, stale response, unavailable endpoint or malformed payload fails closed and cannot produce `IN_BALANCE`.

Books tie-out responses include `SCOPE_MISMATCH`, `STALE_DATA` and `SUBLEDGER_UNAVAILABLE` statuses as applicable. Evidence: `test/integration/modules/investments/investments-control-balance-scope.test.js` covers multi-book/ledger service calculations, mounted route errors, and Books bridge success/failure paths; `test/integration/modules/investments/investments-stage1-mvp.test.js` and `test/integration/cross-module/tieout-and-investments-accounting.test.js` retain the existing scoped regression evidence.

## Payables scoped control-balance reconciliation (#1125)

`GET /payables/api/v1/reconciliation/control-balances` requires an authorized book or entity scope and an authorized ledger scope. Payables maps `book_id` to response `bookId` and `entityId`. `ledgerId` scopes invoices, payment batches, payment items, returns and `payables_events_outbox` rows.

Approved non-reversed invoices with `invoice_date <= asOfDate` form the AP population. `UNPOSTED` and `POSTED` invoices count. Only `SETTLED` payments reduce the liability. A `RETURNED` settlement restores the liability from its return `posting_date`. `RESERVED` and `HANDED_TO_TREASURY` payments do not reduce the liability.

Pending and failed `payables_events_outbox` rows report scoped count and net cents. Dead-letter rows set `completeness.status` to `INCOMPLETE` with reason `PAYABLES_OUTBOX_DEAD_LETTER`. Payables reports `completeness.creditNotes` as `UNSUPPORTED` because no supplier credit-note model exists. A mixed-currency scope fails closed with `PAYABLES_CONTROL_BALANCE_CURRENCY_UNSUPPORTED`.

The Books bridge sends `bookId` and `X-Entity-Id` for Payables. It validates returned module, ledger, entity and as-of scope. A wrong scope, stale response, unavailable endpoint or malformed payload fails closed and cannot produce `IN_BALANCE`.

Books tie-out responses include `SCOPE_MISMATCH`, `STALE_DATA` and `SUBLEDGER_UNAVAILABLE` statuses as applicable. Evidence: `test/integration/modules/payables/payables-control-balance-scope.test.js` covers multi-book and multi-ledger service calculations, settlement and return state, pending delivery projection, mounted route errors and Books bridge success and failure paths.

## #1045 reconciliation evidence inventory — 2027-01-02 (re-verified 2027-01-03)

| Gate | Evidence |
|---|---|
| AC-01 | Claim inventory covers module registry, posting-rules register, assurance record and module specifications. Each candidate claim is classified as stale documentation or verified boundary. |
| AC-03 | `apps/projects/service.js` emits source-linked cost and WIP/PoC facts; `test/integration/cross-module/projects-books-ac03-production-boundary.test.js` and reconciliation tests pass. CIP commissioning is verified and closed under #1114; billable WIP invoicing is verified under #1117. |
| AC-05 | Current module registry records Receivables, Payables, Lease, Loan, Stock, Assets and Projects as implemented/verified. Core, Books, Payroll, Treasury, Tax and Investments remain partial/unverified with their evidence owners. Control-role catalogue explicitly excludes Stock, Investments, Projects, Assets and Tax candidates. |
| AC-06 | Posting-rules register and this conformance record carry exact evidence and current counts: 89 event names and 92 exact registrations after #1208 and PR #1454. Canonical module registry reflects evidence-backed status changes. |
| AC-07 | Residual gaps map uniquely to #1349 (Projects borrowing-cost capitalisation), #1040 (Investments), #1037 (Tax), #1427 (Projects cost correction/reversal) and #1436 (conformance). #1114, #1116, #1117 and #1039 are verified/closed. No duplicate gap issue was created. |

## #1041 cross-module posting and reconciliation assurance verification — 2027-01-02

**Verification run:** `node --test` across the named Books, cross-module, contract, posting-rules, idempotency, correction and reconciliation suites passed **63 / 63 tests** on commit `cd11cd4b73321a43b2986411c06098cd9c302664` plus the merged #1368/#1370 baseline. No source code changed in this verification pass.

| Gate | Disposition | Executed evidence and residual owners |
|---|---|---|
| AC-01 Contract inventory | VERIFIED | Canonical interaction catalogue (#1109 closed), posting-rules register and schema registry (#1045 closed, PR #1370) inventory all 89 supported event types and 92 exact registrations across module boundaries, reconciled 2027-01-03 after #1208. |
| AC-02 Delivery integrity | VERIFIED | `outbox-webhooks.test.js` verifies transactional persistence, HMAC signatures, retries, dead-letter and replay. `ledger-event-idempotency-replay.test.js`, `ledger-event-idempotency-tracing.test.js`, `ledger-event-provenance.test.js`, `cross-module-provenance-e2e.test.js`, `books-outbox-dispatch-authority-conformance.test.js` and `governance-audit-outbox.test.js` verify inbox replay/conflict, provenance, dispatch authority and observability. Residual hardening remains owned by #1122 (webhook egress), #1129 (trace propagation), #1137 (action route authority), #1257 (messaging ADR) and #1208 (event-naming follow-up); #1206 and #1207 are implemented. |
| AC-03 Accounting semantics | VERIFIED | `accounting-correctness-suite.test.js`, `posting-rules-engine.test.js`, `leasing-books-posting-contract-e2e.test.js`, `projects-books-ac03-production-boundary.test.js`, `projects-stock-material-attribution.test.js`, `loan-books-posting-contract.test.js`, `wave3-assets-stock-lifecycle.test.js`, `investments-posting.test.js` and `payables-treasury-production-handoff.test.js` verify account roles, effective dates, source-linked amounts, balanced journals, period controls and rounding for implemented Books contracts. Future module-to-module handoffs remain with #1113, #1114 and #1115. |
| AC-04 Corrections and reversals | VERIFIED | `ledger-event-idempotency-replay.test.js`, `period-lock-reversal-commands.test.js`, `stock-cost-revaluation-compensation.test.js`, Projects correction-linkage tests and Loan replay/conflict tests verify correction, reversal, replay and failure-atomic behavior without duplicate or orphan postings. |
| AC-05 Subledger reconciliation | VERIFIED | Closed #1119 completed Books subledger bridge coverage; closed #1125 and #1126 corrected Payables and Investments scope semantics. `control-balance-tieout-bridge.test.js`, `projects-books-control-balance-reconciliation.test.js`, `receivables-books-reconciliation-tenant.test.js` and `tieout-and-investments-accounting.test.js` pass. |
| AC-06 Evidence and register reconciliation | VERIFIED | Closed #1045 (PR #1370, merge `bd85ffba`) reconciled the module registry, posting-rules register, conformance record and interaction catalogue. This section records the final #1041 assurance evidence. |
| AC-07 End-to-end assurance | VERIFIED | `layer2-treasury-loan-lease-integration.test.js`, `layer3-commercial-payroll-stock-tax-integration.test.js`, `layer4-projects-investments-assets-integration.test.js`, `payables-assets-capital-purchase.test.js`, `payables-treasury-production-handoff.test.js` and the module posting/reconciliation suites verify representative end-to-end document, subledger, journal and control-account paths. Residual unimplemented handoffs remain owned by #1113, #1114 and #1124/#1127. |

| Business action lineage and report contract | `business_action_evidence.publish.v1` and `business_actions`/`business_action_evidence` registry pointers (#1127). | Module request/audit middleware publishes durable pointers; report engine reads registry only and filters by module capability and access tier. | `business-action-lineage-report.test.js`; ADR-0041. |
